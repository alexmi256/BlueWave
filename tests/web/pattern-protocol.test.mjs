import test from 'node:test';
import assert from 'node:assert/strict';

import * as p from '../../web/js/protocol.js';

const { OPCODE, PATTERN_KIND, PATTERN_ENV_SHAPE, PATTERN_FLAG, MODE, WAVEFORM } = p;

const hex = (text) => {
  const clean = text.replace(/\s+/g, '');
  assert.equal(clean.length % 2, 0);
  const out = new Uint8Array(clean.length / 2);
  for (let i = 0; i < out.length; i += 1) {
    out[i] = Number.parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
};

const hexStr = (bytes) =>
  Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join(' ');

function assertHex(actual, expected) {
  assert.equal(hexStr(actual), expected.trim().replace(/\s+/g, ' '));
}

function expectProtocolError(fn, codeName) {
  assert.throws(fn, (err) => {
    assert.ok(err instanceof p.ProtocolError, `expected ProtocolError, got ${err}`);
    assert.equal(err.name, 'ProtocolError');
    assert.equal(err.code, p[codeName]);
    assert.equal(err.codeName, codeName);
    return true;
  });
}

const GATE = Object.freeze({
  kind: PATTERN_KIND.GATE,
  motor_mask: 0x07,
  waveform: WAVEFORM.SINE,
  flags: 0,
  phase_deg: 0,
  phase_spread_deg: 0,
  frequency_a_hz: 200,
  frequency_b_hz: 0,
  rate_mhz: 5000,
  envelope_shape: PATTERN_ENV_SHAPE.SINE,
  duty_pct: 50,
  depth_pct: 0,
  amplitude_pct: 10,
  attack_ms: 5,
  sustain_ms: 0,
  decay_ms: 0,
  ramp_ms: 100,
});

const PING = Object.freeze({
  ...GATE,
  kind: PATTERN_KIND.PING,
  flags: 0,
  rate_mhz: 1000,
  envelope_shape: 0,
  duty_pct: 0,
  depth_pct: 0,
  attack_ms: 10,
  sustain_ms: 20,
  decay_ms: 30,
});

const SWELL = Object.freeze({
  ...GATE,
  kind: PATTERN_KIND.SWELL,
  rate_mhz: 1000,
  envelope_shape: PATTERN_ENV_SHAPE.SINE,
  duty_pct: 0,
  depth_pct: 100,
  attack_ms: 0,
  sustain_ms: 0,
  decay_ms: 0,
});

const BEAT = Object.freeze({
  ...GATE,
  kind: PATTERN_KIND.BEAT,
  frequency_b_hz: 210,
  rate_mhz: 0,
  envelope_shape: 0,
  duty_pct: 0,
  depth_pct: 0,
  attack_ms: 0,
  sustain_ms: 0,
  decay_ms: 0,
});

test('pattern opcodes and constants are defined in the reserved range', () => {
  assert.equal(OPCODE.SET_PATTERN, 0x14);
  assert.equal(OPCODE.PATTERN_OFF, 0x15);
  assert.equal(OPCODE.GET_PATTERN, 0x16);
  assert.equal(p.PATTERN_PARAMS_LEN, 26);
  assert.equal(p.PATTERN_STATUS_LEN, 28);
  assert.deepEqual(PATTERN_KIND, { GATE: 1, PING: 2, SWELL: 3, BEAT: 4 });
  assert.deepEqual(PATTERN_ENV_SHAPE, { SINE: 0, TRIANGLE: 1, RAMP: 2 });
  assert.equal(PATTERN_FLAG.DOUBLE_TAP, 0x01);
});

test('F24 SET_PATTERN gate request, chunks and response', () => {
  const reqHex =
    '01 01 18 00 1b 00 14 01 07 01 00 00 00 00 00 c8 00 00 00 88 13 00 ' +
    '32 00 0a 05 00 00 00 00 00 64 00 e2 cb';
  const encoded = p.encodeCommandFrame(24, OPCODE.SET_PATTERN, { params: GATE });
  assertHex(encoded, reqHex);
  const req = hex(reqHex);
  const decoded = p.decodeCommandFrame(req);
  assert.equal(decoded.seq, 24);
  assert.equal(decoded.opcode, OPCODE.SET_PATTERN);
  assert.deepEqual(decoded.args.params, GATE);

  const chunks = p.splitChunks(req);
  assert.equal(chunks.length, 2);
  assertHex(
    chunks[0],
    '00 00 01 01 18 00 1b 00 14 01 07 01 00 00 00 00 00 c8 00 00',
  );
  assertHex(
    chunks[1],
    '12 00 00 88 13 00 32 00 0a 05 00 00 00 00 00 64 00 e2 cb',
  );
  assertHex(p.reassembleChunks(chunks), reqHex);

  const resp = p.encodeResponseFrame(24, OPCODE.SET_PATTERN, p.ERR_OK);
  assertHex(resp, '01 02 18 00 02 00 14 00 17 23');
  const decodedResp = p.decodeResponseFrame(resp);
  assert.equal(decodedResp.result, p.ERR_OK);
  assert.equal(decodedResp.value, null);
});

test('F25 GET_PATTERN active response and status encoding', () => {
  const req = p.encodeCommandFrame(25, OPCODE.GET_PATTERN);
  assertHex(req, '01 01 19 00 01 00 16 ee e5');
  assert.deepEqual(p.decodeCommandFrame(req).args, {});

  const status = { active: 1, mode: MODE.LIVE, params: GATE };
  const statusBytes = p.encodePatternStatus(status);
  assertHex(
    statusBytes,
    '01 01 01 07 01 00 00 00 00 00 c8 00 00 00 88 13 00 32 00 0a 05 00 ' +
      '00 00 00 00 64 00',
  );
  assert.equal(statusBytes.length, p.PATTERN_STATUS_LEN);
  assert.deepEqual(p.decodePatternStatus(statusBytes), status);

  const resp = p.encodeResponseFrame(25, OPCODE.GET_PATTERN, p.ERR_OK, status);
  const respHex =
    '01 02 19 00 1e 00 16 00 01 01 01 07 01 00 00 00 00 00 c8 00 00 00 ' +
    '88 13 00 32 00 0a 05 00 00 00 00 00 64 00 34 93';
  assertHex(resp, respHex);
  const decoded = p.decodeResponseFrame(hex(respHex));
  assert.equal(decoded.opcode, OPCODE.GET_PATTERN);
  assert.equal(decoded.result, p.ERR_OK);
  assert.deepEqual(decoded.value, status);
  assert.equal(p.splitChunks(resp).length, 3);
});

test('F26 PATTERN_OFF request and response; ramp normalises to 20 ms', () => {
  const req = p.encodeCommandFrame(26, OPCODE.PATTERN_OFF, { ramp_ms: 100 });
  assertHex(req, '01 01 1a 00 03 00 15 64 00 18 f1');
  const decoded = p.decodeCommandFrame(hex('01 01 1a 00 03 00 15 64 00 18 f1'));
  assert.deepEqual(decoded.args, { ramp_ms: 100 });

  const resp = p.encodeResponseFrame(26, OPCODE.PATTERN_OFF, p.ERR_OK);
  assertHex(resp, '01 02 1a 00 02 00 15 00 66 9b');
  assert.equal(p.decodeResponseFrame(resp).value, null);

  assertHex(
    p.encodeCommandFrame(1, OPCODE.PATTERN_OFF, { ramp_ms: 0 }),
    hexStr(p.encodeCommandFrame(1, OPCODE.PATTERN_OFF, { ramp_ms: 20 })),
  );
  expectProtocolError(
    () => p.encodeCommandFrame(1, OPCODE.PATTERN_OFF, { ramp_ms: 5001 }),
    'ERR_OUT_OF_RANGE',
  );
});

test('F27 invalid kind fixture decodes to ERR_OUT_OF_RANGE response', () => {
  const req = hex(
    '01 01 1b 00 1b 00 14 09 07 01 00 00 00 00 00 c8 00 00 00 88 13 00 ' +
      '32 00 0a 05 00 00 00 00 00 64 00 15 7a',
  );
  expectProtocolError(() => p.decodeCommandFrame(req), 'ERR_OUT_OF_RANGE');
  const resp = hex('01 02 1b 00 02 00 14 04 73 ad');
  const decoded = p.decodeResponseFrame(resp);
  assert.equal(decoded.opcode, OPCODE.SET_PATTERN);
  assert.equal(decoded.result, p.ERR_OUT_OF_RANGE);
  assert.equal(decoded.value, undefined);
  assertHex(
    p.encodeResponseFrame(27, OPCODE.SET_PATTERN, p.ERR_OUT_OF_RANGE),
    '01 02 1b 00 02 00 14 04 73 ad',
  );
});

test('F28 GET_PATTERN inactive status has zero params', () => {
  const status = { active: 0, mode: MODE.IDLE, params: null };
  const bytes = p.encodePatternStatus(status);
  assertHex(
    bytes,
    '00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 ' +
      '00 00 00 00 00 00',
  );
  assert.deepEqual(p.decodePatternStatus(bytes), status);
  const req = p.encodeCommandFrame(28, OPCODE.GET_PATTERN);
  assertHex(req, '01 01 1c 00 01 00 16 b9 c6');
  const resp = p.encodeResponseFrame(28, OPCODE.GET_PATTERN, p.ERR_OK, status);
  assertHex(
    resp,
    '01 02 1c 00 1e 00 16 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 ad 8a',
  );
  assert.deepEqual(p.decodeResponseFrame(resp).value, status);
});

test('all four pattern kinds round-trip PatternParams', () => {
  for (const params of [GATE, PING, SWELL, BEAT]) {
    const bytes = p.encodePatternParams(params);
    assert.equal(bytes.length, p.PATTERN_PARAMS_LEN);
    assert.deepEqual(p.decodePatternParams(bytes), params);
    const frame = p.encodeCommandFrame(1, OPCODE.SET_PATTERN, { params });
    assert.deepEqual(p.decodeCommandFrame(frame).args.params, params);
    const status = { active: 1, mode: MODE.LIVE, params };
    assert.deepEqual(p.decodePatternStatus(p.encodePatternStatus(status)), status);
  }
  assert.deepEqual(
    p.normalizePatternParams({ ...GATE, phase_deg: 360, phase_spread_deg: 360, ramp_ms: 0 }),
    { ...GATE, phase_deg: 0, phase_spread_deg: 0, ramp_ms: 20 },
  );
  assert.deepEqual(
    p.normalizePatternParams({ ...PING, flags: PATTERN_FLAG.DOUBLE_TAP }),
    { ...PING, flags: PATTERN_FLAG.DOUBLE_TAP },
  );
  assert.deepEqual(
    p.normalizePatternParams(BEAT, { maxFrequencyHz: 300 }),
    BEAT,
  );
  expectProtocolError(
    () => p.normalizePatternParams({ ...BEAT, frequency_b_hz: 301 }, { maxFrequencyHz: 300 }),
    'ERR_OUT_OF_RANGE',
  );
});

test('pattern parameter validation rejects kind-specific invalid values', () => {
  const cases = [
    [{ ...GATE, kind: 0 }, 'ERR_OUT_OF_RANGE'],
    [{ ...GATE, kind: 5 }, 'ERR_OUT_OF_RANGE'],
    [{ ...GATE, motor_mask: 0 }, 'ERR_OUT_OF_RANGE'],
    [{ ...GATE, motor_mask: 0x08 }, 'ERR_OUT_OF_RANGE'],
    [{ ...GATE, waveform: 0 }, 'ERR_OUT_OF_RANGE'],
    [{ ...GATE, waveform: 4 }, 'ERR_OUT_OF_RANGE'],
    [{ ...GATE, flags: 0x02 }, 'ERR_OUT_OF_RANGE'],
    [{ ...GATE, flags: PATTERN_FLAG.DOUBLE_TAP }, 'ERR_OUT_OF_RANGE'],
    [{ ...GATE, phase_deg: 361 }, 'ERR_OUT_OF_RANGE'],
    [{ ...GATE, phase_spread_deg: 361 }, 'ERR_OUT_OF_RANGE'],
    [{ ...GATE, frequency_a_hz: 19 }, 'ERR_OUT_OF_RANGE'],
    [{ ...GATE, frequency_a_hz: 1001 }, 'ERR_OUT_OF_RANGE'],
    [{ ...GATE, frequency_b_hz: 200 }, 'ERR_OUT_OF_RANGE'],
    [{ ...GATE, amplitude_pct: 101 }, 'ERR_OUT_OF_RANGE'],
    [{ ...GATE, ramp_ms: 5001 }, 'ERR_OUT_OF_RANGE'],
    [{ ...GATE, rate_mhz: 999 }, 'ERR_OUT_OF_RANGE'],
    [{ ...GATE, rate_mhz: 50001 }, 'ERR_OUT_OF_RANGE'],
    [{ ...GATE, duty_pct: 4 }, 'ERR_OUT_OF_RANGE'],
    [{ ...GATE, duty_pct: 96 }, 'ERR_OUT_OF_RANGE'],
    [{ ...GATE, attack_ms: 0 }, 'ERR_OUT_OF_RANGE'],
    [{ ...GATE, sustain_ms: 1 }, 'ERR_OUT_OF_RANGE'],
    [{ ...GATE, decay_ms: 1 }, 'ERR_OUT_OF_RANGE'],
    [{ ...GATE, depth_pct: 1 }, 'ERR_OUT_OF_RANGE'],
    [{ ...GATE, envelope_shape: 1 }, 'ERR_OUT_OF_RANGE'],
    [{ ...PING, frequency_b_hz: 200 }, 'ERR_OUT_OF_RANGE'],
    [{ ...PING, duty_pct: 50 }, 'ERR_OUT_OF_RANGE'],
    [{ ...PING, depth_pct: 10 }, 'ERR_OUT_OF_RANGE'],
    [{ ...PING, envelope_shape: 1 }, 'ERR_OUT_OF_RANGE'],
    [{ ...PING, rate_mhz: 99 }, 'ERR_OUT_OF_RANGE'],
    [{ ...PING, rate_mhz: 20001 }, 'ERR_OUT_OF_RANGE'],
    [{ ...PING, attack_ms: 0 }, 'ERR_OUT_OF_RANGE'],
    [{ ...PING, decay_ms: 0 }, 'ERR_OUT_OF_RANGE'],
    [{ ...PING, rate_mhz: 20000, attack_ms: 1, sustain_ms: 24, decay_ms: 1, flags: PATTERN_FLAG.DOUBLE_TAP }, 'ERR_OUT_OF_RANGE'],
    [{ ...SWELL, frequency_b_hz: 200 }, 'ERR_OUT_OF_RANGE'],
    [{ ...SWELL, duty_pct: 50 }, 'ERR_OUT_OF_RANGE'],
    [{ ...SWELL, attack_ms: 1 }, 'ERR_OUT_OF_RANGE'],
    [{ ...SWELL, rate_mhz: 49 }, 'ERR_OUT_OF_RANGE'],
    [{ ...SWELL, rate_mhz: 20001 }, 'ERR_OUT_OF_RANGE'],
    [{ ...SWELL, envelope_shape: 3 }, 'ERR_OUT_OF_RANGE'],
    [{ ...SWELL, depth_pct: 101 }, 'ERR_OUT_OF_RANGE'],
    [{ ...BEAT, frequency_b_hz: 200 }, 'ERR_OUT_OF_RANGE'],
    [{ ...BEAT, frequency_b_hz: 19 }, 'ERR_OUT_OF_RANGE'],
    [{ ...BEAT, frequency_b_hz: 0 }, 'ERR_OUT_OF_RANGE'],
    [{ ...BEAT, rate_mhz: 1000 }, 'ERR_OUT_OF_RANGE'],
    [{ ...BEAT, duty_pct: 50 }, 'ERR_OUT_OF_RANGE'],
    [{ ...BEAT, depth_pct: 50 }, 'ERR_OUT_OF_RANGE'],
    [{ ...BEAT, attack_ms: 1 }, 'ERR_OUT_OF_RANGE'],
    [{ ...BEAT, envelope_shape: 1 }, 'ERR_OUT_OF_RANGE'],
  ];
  for (const [params, codeName] of cases) {
    expectProtocolError(() => p.normalizePatternParams(params), codeName);
  }

  /* Double-tap at 20 Hz: 25 ms period/2 fits exactly at 400 samples. */
  assert.doesNotThrow(() =>
    p.normalizePatternParams({
      ...PING,
      rate_mhz: 20000,
      attack_ms: 1,
      sustain_ms: 23,
      decay_ms: 1,
      flags: PATTERN_FLAG.DOUBLE_TAP,
    }),
  );
});

test('pattern status and command payload validation errors', () => {
  expectProtocolError(
    () => p.encodeCommandPayload(OPCODE.SET_PATTERN, {}),
    'ERR_BAD_ARGUMENT',
  );
  expectProtocolError(
    () => p.decodeCommandPayload(hex('14 01 07')),
    'ERR_BAD_ARGUMENT',
  );
  expectProtocolError(() => p.decodeCommandPayload(hex('15 64')), 'ERR_BAD_ARGUMENT');
  expectProtocolError(
    () => p.decodeCommandPayload(hex('15 89 13')),
    'ERR_OUT_OF_RANGE',
  );
  expectProtocolError(() => p.decodeCommandPayload(hex('16 00')), 'ERR_BAD_ARGUMENT');
  expectProtocolError(
    () => p.decodeCommandPayload(hex('17')),
    'ERR_UNKNOWN_OPCODE',
  );

  expectProtocolError(
    () =>
      p.encodePatternStatus({
        active: 1,
        mode: MODE.LIVE,
        params: { ...BEAT, frequency_b_hz: BEAT.frequency_a_hz },
      }),
    'ERR_OUT_OF_RANGE',
  );
  expectProtocolError(
    () => p.encodePatternStatus({ active: 1, mode: MODE.IDLE, params: GATE }),
    'ERR_OUT_OF_RANGE',
  );
  expectProtocolError(
    () => p.encodePatternStatus({ active: 0, mode: MODE.IDLE, params: GATE }),
    'ERR_BAD_ARGUMENT',
  );
  expectProtocolError(
    () => p.encodePatternStatus({ active: 2, mode: MODE.IDLE }),
    'ERR_OUT_OF_RANGE',
  );

  const activeIdle = new Uint8Array(p.PATTERN_STATUS_LEN);
  activeIdle[0] = 1;
  activeIdle[1] = MODE.IDLE;
  activeIdle.set(p.encodePatternParams(GATE), 2);
  expectProtocolError(() => p.decodePatternStatus(activeIdle), 'ERR_OUT_OF_RANGE');

  const inactiveNonzero = new Uint8Array(p.PATTERN_STATUS_LEN);
  inactiveNonzero[2] = 1;
  expectProtocolError(() => p.decodePatternStatus(inactiveNonzero), 'ERR_BAD_FRAME');
  expectProtocolError(() => p.decodePatternStatus(new Uint8Array(27)), 'ERR_BAD_ARGUMENT');

  /* Response data length checks for the new opcodes. */
  expectProtocolError(
    () => p.decodeResponsePayload(hex('16 00')),
    'ERR_BAD_ARGUMENT',
  );
  expectProtocolError(
    () => p.decodeResponsePayload(hex('14 00 00')),
    'ERR_BAD_ARGUMENT',
  );
  expectProtocolError(
    () => p.encodeResponsePayload(OPCODE.SET_PATTERN, p.ERR_OK, {}),
    'ERR_BAD_ARGUMENT',
  );
  assert.equal(
    p.decodeResponsePayload(p.encodeResponsePayload(OPCODE.SET_PATTERN, p.ERR_BAD_ARGUMENT)).resultName,
    'ERR_BAD_ARGUMENT',
  );
});
