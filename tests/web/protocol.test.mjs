import test from 'node:test';
import assert from 'node:assert/strict';

import * as p from '../../web/js/protocol.js';

const { OPCODE, WAVEFORM, MODE, LOOP_MODE, STATUS_FLAG, FRAME_TYPE } = p;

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

const DEFAULT_MOTOR = Object.freeze({
  waveform: WAVEFORM.OFF,
  frequency_hz: 200,
  amplitude_pct: 0,
  phase_deg: 0,
  ramp_ms: 50,
});

const SILENT_STEP_MOTOR = Object.freeze({
  waveform: WAVEFORM.OFF,
  frequency_hz: 0,
  amplitude_pct: 0,
  phase_deg: 0,
  ramp_ms: 50,
});

const LIVE_MOTOR_1 = Object.freeze({
  waveform: WAVEFORM.SINE,
  frequency_hz: 200,
  amplitude_pct: 20,
  phase_deg: 90,
  ramp_ms: 50,
});

const STEP_F9 = Object.freeze({
  duration_ms: 1000,
  motors: Object.freeze([
    Object.freeze({
      waveform: WAVEFORM.SINE,
      frequency_hz: 200,
      amplitude_pct: 20,
      phase_deg: 0,
      ramp_ms: 50,
    }),
    SILENT_STEP_MOTOR,
    SILENT_STEP_MOTOR,
  ]),
});

const INFO_FIXTURE = Object.freeze({
  protocol_version: 1,
  fw_major: 0,
  fw_minor: 1,
  fw_patch: 0,
  name: 'BlueWave',
  sample_rate_hz: 16000,
  active_mask: 0x07,
  max_amplitude_pct: 10,
  min_frequency_hz: 20,
  max_frequency_hz: 1000,
  min_ramp_ms: 20,
  max_ramp_ms: 5000,
  max_sequence_steps: 128,
  max_presets: 16,
  max_preset_name_len: 24,
  lease_timeout_ms: 3000,
  silence_ramp_ms: 300,
});

const STATUS_BOOT = Object.freeze({
  mode: MODE.IDLE,
  flags: STATUS_FLAG.RUN_LATCH | STATUS_FLAG.LEASE_ACTIVE,
  active_mask: 0x07,
  master_amplitude_pct: 100,
  error_code: p.ERR_OK,
  seq_loop_mode: LOOP_MODE.ONCE,
  seq_loop_count: 0,
  seq_step_count: 0,
  seq_current_step: 0xffff,
  seq_loops_completed: 0,
  lease_remaining_ms: 3000,
  motors: [DEFAULT_MOTOR, DEFAULT_MOTOR, DEFAULT_MOTOR],
});

const STATUS_AFTER_F4 = Object.freeze({
  ...STATUS_BOOT,
  mode: MODE.LIVE,
  motors: [LIVE_MOTOR_1, DEFAULT_MOTOR, DEFAULT_MOTOR],
});

const SEQ_STATUS_F13 = Object.freeze({
  play_state: 0,
  loop_mode: LOOP_MODE.FOREVER,
  loop_count: 0,
  staging_step_count: 0,
  active_step_count: 1,
  current_step: 0xffff,
  step_elapsed_ms: 0,
  loops_completed: 0,
});

const LIST_EMPTY = Object.freeze({
  count: 0,
  autoplay_enabled: 0,
  autoplay_name: '',
  names: [],
});

test('F1 PING request and response', () => {
  const req = hex('01 01 01 00 01 00 01 4f 81');
  const decoded = p.decodeCommandFrame(req);
  assert.equal(decoded.seq, 1);
  assert.equal(decoded.opcode, OPCODE.PING);
  assert.deepEqual(decoded.args, {});
  assertHex(p.encodeCommandFrame(1, OPCODE.PING), '01 01 01 00 01 00 01 4f 81');
  assertHex(p.splitChunks(req)[0], '00 00 01 01 01 00 01 00 01 4f 81');

  const resp = hex('01 02 01 00 06 00 01 00 40 e2 01 00 ed 1e');
  const decodedResp = p.decodeResponseFrame(resp);
  assert.equal(decodedResp.seq, 1);
  assert.equal(decodedResp.opcode, OPCODE.PING);
  assert.equal(decodedResp.result, p.ERR_OK);
  assert.equal(decodedResp.value.uptime_ms, 123456);
  assertHex(
    p.encodeResponseFrame(1, OPCODE.PING, p.ERR_OK, { uptime_ms: 123456 }),
    '01 02 01 00 06 00 01 00 40 e2 01 00 ed 1e',
  );
});

test('F2 INFO request and response', () => {
  assertHex(p.encodeCommandFrame(2, OPCODE.INFO), '01 01 02 00 01 00 02 fe 5f');
  const req = p.decodeCommandFrame(hex('01 01 02 00 01 00 02 fe 5f'));
  assert.equal(req.seq, 2);
  assert.deepEqual(req.args, {});

  const dataHex = '01 00 01 00 42 6c 75 65 57 61 76 65 00 00 00 00 00 00 00 00 80 3e 00 00 07 0a 14 00 e8 03 14 00 88 13 80 00 10 18 b8 0b 2c 01';
  const resp = hex('01 02 02 00 2c 00 02 00 01 00 01 00 42 6c 75 65 57 61 76 65 00 00 00 00 00 00 00 00 80 3e 00 00 07 0a 14 00 e8 03 14 00 88 13 80 00 10 18 b8 0b 2c 01 8a 5e');
  const decoded = p.decodeResponseFrame(resp);
  assert.equal(decoded.opcode, OPCODE.INFO);
  assert.equal(decoded.result, p.ERR_OK);
  assert.deepEqual(decoded.value, INFO_FIXTURE);
  assert.equal('nameBytes' in decoded.value, false);
  assertHex(p.encodeDeviceInfo(INFO_FIXTURE), dataHex);
  assertHex(p.encodeResponseFrame(2, OPCODE.INFO, p.ERR_OK, INFO_FIXTURE), hexStr(resp));

  const chunks = p.splitChunks(resp);
  assert.equal(chunks.length, 3);
  assertHex(chunks[0], '00 00 01 02 02 00 2c 00 02 00 01 00 01 00 42 6c 75 65 57 61');
  assertHex(chunks[1], '12 00 76 65 00 00 00 00 00 00 00 00 80 3e 00 00 07 0a 14 00');
  assertHex(chunks[2], '24 00 e8 03 14 00 88 13 80 00 10 18 b8 0b 2c 01 8a 5e');
  assertHex(p.reassembleChunks(chunks), hexStr(resp));
});

test('F3 GET_STATUS boot/idle request and response', () => {
  assertHex(p.encodeCommandFrame(3, OPCODE.GET_STATUS), '01 01 03 00 01 00 03 8e e5');
  const decodedReq = p.decodeCommandFrame(hex('01 01 03 00 01 00 03 8e e5'));
  assert.equal(decodedReq.seq, 3);
  assert.equal(decodedReq.opcode, OPCODE.GET_STATUS);

  const statusHex = '00 09 07 64 00 00 00 00 00 00 ff ff 00 00 00 00 b8 0b 00 00 00 c8 00 00 00 00 32 00 00 c8 00 00 00 00 32 00 00 c8 00 00 00 00 32 00';
  assert.deepEqual(p.decodeStatus(hex(statusHex)), STATUS_BOOT);
  assertHex(p.encodeStatus(STATUS_BOOT), statusHex);

  const resp = hex('01 02 03 00 2e 00 03 00 00 09 07 64 00 00 00 00 00 00 ff ff 00 00 00 00 b8 0b 00 00 00 c8 00 00 00 00 32 00 00 c8 00 00 00 00 32 00 00 c8 00 00 00 00 32 00 79 69');
  const decoded = p.decodeResponseFrame(resp);
  assert.equal(decoded.opcode, OPCODE.GET_STATUS);
  assert.equal(decoded.result, p.ERR_OK);
  assert.deepEqual(decoded.value, STATUS_BOOT);
  assertHex(p.encodeResponseFrame(3, OPCODE.GET_STATUS, p.ERR_OK, STATUS_BOOT), hexStr(resp));

  const chunks = p.splitChunks(resp);
  assert.equal(chunks.length, 3);
  assertHex(chunks[0], '00 00 01 02 03 00 2e 00 03 00 00 09 07 64 00 00 00 00 00 00');
  assertHex(chunks[1], '12 00 ff ff 00 00 00 00 b8 0b 00 00 00 c8 00 00 00 00 32 00');
  assertHex(chunks[2], '24 00 00 c8 00 00 00 00 32 00 00 c8 00 00 00 00 32 00 79 69');
  assertHex(p.reassembleChunks(chunks), hexStr(resp));
});

test('F4 live SET_MOTOR request and response', () => {
  const req = hex('01 01 04 00 0a 00 10 01 01 c8 00 14 5a 00 32 00 d0 a2');
  const decoded = p.decodeCommandFrame(req);
  assert.equal(decoded.seq, 4);
  assert.equal(decoded.opcode, OPCODE.SET_MOTOR);
  assert.deepEqual(decoded.args, { motor_index: 1, params: LIVE_MOTOR_1 });
  assertHex(
    p.encodeCommandFrame(4, OPCODE.SET_MOTOR, { motor_index: 1, params: LIVE_MOTOR_1 }),
    '01 01 04 00 0a 00 10 01 01 c8 00 14 5a 00 32 00 d0 a2',
  );
  const chunks = p.splitChunks(req);
  assert.equal(chunks.length, 1);
  assertHex(chunks[0], '00 00 01 01 04 00 0a 00 10 01 01 c8 00 14 5a 00 32 00 d0 a2');

  const resp = hex('01 02 04 00 02 00 10 00 b4 fe');
  const decodedResp = p.decodeResponseFrame(resp);
  assert.equal(decodedResp.seq, 4);
  assert.equal(decodedResp.opcode, OPCODE.SET_MOTOR);
  assert.equal(decodedResp.result, p.ERR_OK);
  assert.equal(decodedResp.data.length, 0);
  assert.equal(decodedResp.value, null);
  assertHex(p.encodeResponseFrame(4, OPCODE.SET_MOTOR, p.ERR_OK), hexStr(resp));
  assertHex(p.splitChunks(resp)[0], '00 00 01 02 04 00 02 00 10 00 b4 fe');
});

test('N1 STATUS notification after F4', () => {
  const frame = hex('01 03 00 00 2d 00 70 01 09 07 64 00 00 00 00 00 00 ff ff 00 00 00 00 b8 0b 00 00 01 c8 00 14 5a 00 32 00 00 c8 00 00 00 00 32 00 00 c8 00 00 00 00 32 00 09 19');
  const decoded = p.decodeNotificationFrame(frame);
  assert.equal(decoded.type, FRAME_TYPE.NOTIFICATION);
  assert.equal(decoded.seq, 0);
  assert.equal(decoded.opcode, OPCODE.STATUS_NOTIFY);
  assert.deepEqual(decoded.status, STATUS_AFTER_F4);
  assertHex(p.encodeStatusNotificationFrame(0, STATUS_AFTER_F4), hexStr(frame));

  const chunks = p.splitChunks(frame);
  assert.equal(chunks.length, 3);
  assertHex(chunks[0], '00 00 01 03 00 00 2d 00 70 01 09 07 64 00 00 00 00 00 00 ff');
  assertHex(chunks[1], '12 00 ff 00 00 00 00 b8 0b 00 00 01 c8 00 14 5a 00 32 00 00');
  assertHex(chunks[2], '24 00 c8 00 00 00 00 32 00 00 c8 00 00 00 00 32 00 09 19');
  const assembler = new p.ChunkAssembler();
  assert.equal(assembler.feed(chunks[0]), null);
  assert.equal(assembler.feed(chunks[1]), null);
  assertHex(assembler.feed(chunks[2]), hexStr(frame));
  assert.equal(assembler.hasPartial, false);
});

test('F5 SET_RUN request and response', () => {
  const req = hex('01 01 05 00 04 00 11 01 64 00 8d b6');
  assert.deepEqual(p.decodeCommandFrame(req).args, { run: 1, ramp_ms: 100 });
  assertHex(p.encodeCommandFrame(5, OPCODE.SET_RUN, { run: 1, ramp_ms: 100 }), hexStr(req));
  const resp = hex('01 02 05 00 02 00 11 00 25 88');
  assert.equal(p.decodeResponseFrame(resp).result, p.ERR_OK);
  assertHex(p.encodeResponseFrame(5, OPCODE.SET_RUN, p.ERR_OK), hexStr(resp));
});

test('F6 SET_GLOBAL request and response', () => {
  const req = hex('01 01 06 00 05 00 12 50 00 64 00 20 b2');
  assert.deepEqual(p.decodeCommandFrame(req).args, {
    master_amplitude_pct: 80,
    mute: 0,
    ramp_ms: 100,
  });
  assertHex(
    p.encodeCommandFrame(6, OPCODE.SET_GLOBAL, {
      master_amplitude_pct: 80,
      mute: 0,
      ramp_ms: 100,
    }),
    hexStr(req),
  );
  const resp = hex('01 02 06 00 02 00 12 00 96 13');
  assert.equal(p.decodeResponseFrame(resp).result, p.ERR_OK);
  assertHex(p.encodeResponseFrame(6, OPCODE.SET_GLOBAL, p.ERR_OK), hexStr(resp));
});

test('F7 ALL_STOP request and response', () => {
  const req = hex('01 01 07 00 03 00 13 2c 01 8d 0a');
  assert.deepEqual(p.decodeCommandFrame(req).args, { ramp_ms: 300 });
  assertHex(p.encodeCommandFrame(7, OPCODE.ALL_STOP, { ramp_ms: 300 }), hexStr(req));
  const resp = hex('01 02 07 00 02 00 13 00 07 65');
  assert.equal(p.decodeResponseFrame(resp).result, p.ERR_OK);
  assertHex(p.encodeResponseFrame(7, OPCODE.ALL_STOP, p.ERR_OK), hexStr(resp));
});

test('F8 SEQ_CLEAR request and response', () => {
  const req = hex('01 01 08 00 01 00 20 70 1d');
  assert.equal(p.decodeCommandFrame(req).opcode, OPCODE.SEQ_CLEAR);
  assertHex(p.encodeCommandFrame(8, OPCODE.SEQ_CLEAR), hexStr(req));
  const resp = hex('01 02 08 00 02 00 20 00 c2 f0');
  assert.equal(p.decodeResponseFrame(resp).result, p.ERR_OK);
  assertHex(p.encodeResponseFrame(8, OPCODE.SEQ_CLEAR, p.ERR_OK), hexStr(resp));
});

test('F9 SEQ_APPEND request, step bytes, chunks and response', () => {
  const stepHex = 'e8 03 01 c8 00 14 00 00 32 00 00 00 00 00 00 00 32 00 00 00 00 00 00 00 32 00';
  assertHex(p.encodeSequenceStep(STEP_F9), stepHex);
  assert.deepEqual(p.decodeSequenceStep(hex(stepHex)), STEP_F9);

  const req = hex('01 01 09 00 1d 00 21 00 01 e8 03 01 c8 00 14 00 00 32 00 00 00 00 00 00 00 32 00 00 00 00 00 00 00 32 00 f2 cd');
  const decoded = p.decodeCommandFrame(req);
  assert.equal(decoded.seq, 9);
  assert.equal(decoded.opcode, OPCODE.SEQ_APPEND);
  assert.deepEqual(decoded.args, { start_index: 0, step_count: 1, steps: [STEP_F9] });
  assertHex(
    p.encodeCommandFrame(9, OPCODE.SEQ_APPEND, { start_index: 0, steps: [STEP_F9] }),
    hexStr(req),
  );

  const chunks = p.splitChunks(req);
  assert.equal(chunks.length, 3);
  assertHex(chunks[0], '00 00 01 01 09 00 1d 00 21 00 01 e8 03 01 c8 00 14 00 00 32');
  assertHex(chunks[1], '12 00 00 00 00 00 00 00 00 32 00 00 00 00 00 00 00 32 00 f2');
  assertHex(chunks[2], '24 00 cd');
  assertHex(p.reassembleChunks(chunks), hexStr(req));

  const resp = hex('01 02 09 00 02 00 21 00 53 86');
  assert.equal(p.decodeResponseFrame(resp).result, p.ERR_OK);
  assertHex(p.encodeResponseFrame(9, OPCODE.SEQ_APPEND, p.ERR_OK), hexStr(resp));
});

test('F10 SEQ_COMMIT request and response', () => {
  const req = hex('01 01 0a 00 04 00 22 02 00 00 c4 46');
  assert.deepEqual(p.decodeCommandFrame(req).args, {
    loop_mode: LOOP_MODE.FOREVER,
    loop_count: 0,
  });
  assertHex(
    p.encodeCommandFrame(10, OPCODE.SEQ_COMMIT, {
      loop_mode: LOOP_MODE.FOREVER,
      loop_count: 0,
    }),
    hexStr(req),
  );
  const resp = hex('01 02 0a 00 02 00 22 00 e0 1d');
  assert.equal(p.decodeResponseFrame(resp).result, p.ERR_OK);
  assertHex(p.encodeResponseFrame(10, OPCODE.SEQ_COMMIT, p.ERR_OK), hexStr(resp));
});

test('F11 SEQ_START request and response', () => {
  const req = hex('01 01 0b 00 01 00 23 c1 c3');
  assert.equal(p.decodeCommandFrame(req).opcode, OPCODE.SEQ_START);
  assertHex(p.encodeCommandFrame(11, OPCODE.SEQ_START), hexStr(req));
  const resp = hex('01 02 0b 00 02 00 23 00 71 6b');
  assert.equal(p.decodeResponseFrame(resp).result, p.ERR_OK);
  assertHex(p.encodeResponseFrame(11, OPCODE.SEQ_START, p.ERR_OK), hexStr(resp));
});

test('F12 SEQ_STOP request and response', () => {
  const req = hex('01 01 0c 00 01 00 24 f2 d4');
  assert.equal(p.decodeCommandFrame(req).opcode, OPCODE.SEQ_STOP);
  assertHex(p.encodeCommandFrame(12, OPCODE.SEQ_STOP), hexStr(req));
  const resp = hex('01 02 0c 00 02 00 24 00 a7 3a');
  assert.equal(p.decodeResponseFrame(resp).result, p.ERR_OK);
  assertHex(p.encodeResponseFrame(12, OPCODE.SEQ_STOP, p.ERR_OK), hexStr(resp));
});

test('F13 SEQ_STATUS request, data, chunks and response', () => {
  const req = hex('01 01 0d 00 01 00 25 82 6e');
  assert.equal(p.decodeCommandFrame(req).opcode, OPCODE.SEQ_STATUS);
  assertHex(p.encodeCommandFrame(13, OPCODE.SEQ_STATUS), hexStr(req));

  const dataHex = '00 02 00 00 00 00 01 00 ff ff 00 00 00 00 00 00';
  assert.deepEqual(p.decodeSequenceStatus(hex(dataHex)), SEQ_STATUS_F13);
  assertHex(p.encodeSequenceStatus(SEQ_STATUS_F13), dataHex);

  const resp = hex('01 02 0d 00 12 00 25 00 00 02 00 00 00 00 01 00 ff ff 00 00 00 00 00 00 7b 60');
  const decoded = p.decodeResponseFrame(resp);
  assert.equal(decoded.result, p.ERR_OK);
  assert.deepEqual(decoded.value, SEQ_STATUS_F13);
  assertHex(p.encodeResponseFrame(13, OPCODE.SEQ_STATUS, p.ERR_OK, SEQ_STATUS_F13), hexStr(resp));

  const chunks = p.splitChunks(resp);
  assert.equal(chunks.length, 2);
  assertHex(chunks[0], '00 00 01 02 0d 00 12 00 25 00 00 02 00 00 00 00 01 00 ff ff');
  assertHex(chunks[1], '12 00 00 00 00 00 00 00 7b 60');
  assertHex(p.reassembleChunks(chunks), hexStr(resp));
});

test('F14 SAVE_PRESET request and response', () => {
  const req = hex('01 01 0e 00 06 00 30 04 64 65 6d 6f f7 43');
  assert.deepEqual(p.decodeCommandFrame(req).args, { name: 'demo' });
  assertHex(p.encodeCommandFrame(14, OPCODE.SAVE_PRESET, { name: 'demo' }), hexStr(req));
  const resp = hex('01 02 0e 00 02 00 30 00 50 7e');
  assert.equal(p.decodeResponseFrame(resp).result, p.ERR_OK);
  assertHex(p.encodeResponseFrame(14, OPCODE.SAVE_PRESET, p.ERR_OK), hexStr(resp));
});

test('F15 LOAD_PRESET request and response', () => {
  const req = hex('01 01 0f 00 06 00 31 04 64 65 6d 6f 12 69');
  assert.deepEqual(p.decodeCommandFrame(req).args, { name: 'demo' });
  assertHex(p.encodeCommandFrame(15, OPCODE.LOAD_PRESET, { name: 'demo' }), hexStr(req));
  const resp = hex('01 02 0f 00 02 00 31 00 c1 08');
  assert.equal(p.decodeResponseFrame(resp).result, p.ERR_OK);
  assertHex(p.encodeResponseFrame(15, OPCODE.LOAD_PRESET, p.ERR_OK), hexStr(resp));
});

test('F16 DELETE_PRESET request and response', () => {
  const req = hex('01 01 10 00 06 00 32 04 64 65 6d 6f d5 65');
  assert.deepEqual(p.decodeCommandFrame(req).args, { name: 'demo' });
  assertHex(p.encodeCommandFrame(16, OPCODE.DELETE_PRESET, { name: 'demo' }), hexStr(req));
  const resp = hex('01 02 10 00 02 00 32 00 15 82');
  assert.equal(p.decodeResponseFrame(resp).result, p.ERR_OK);
  assertHex(p.encodeResponseFrame(16, OPCODE.DELETE_PRESET, p.ERR_OK), hexStr(resp));
});

test('F17 LIST_PRESETS empty request and response', () => {
  const req = hex('01 01 11 00 01 00 33 04 93');
  assert.equal(p.decodeCommandFrame(req).opcode, OPCODE.LIST_PRESETS);
  assertHex(p.encodeCommandFrame(17, OPCODE.LIST_PRESETS), hexStr(req));

  assert.deepEqual(p.decodePresetList(hex('00 00 00')), LIST_EMPTY);
  assertHex(
    p.encodePresetList({ autoplay_enabled: 0, autoplay_name: '', names: [] }),
    '00 00 00',
  );

  const resp = hex('01 02 11 00 05 00 33 00 00 00 00 8a f1');
  const decoded = p.decodeResponseFrame(resp);
  assert.equal(decoded.result, p.ERR_OK);
  assert.deepEqual(decoded.value, LIST_EMPTY);
  assertHex(
    p.encodeResponseFrame(17, OPCODE.LIST_PRESETS, p.ERR_OK, {
      autoplay_enabled: 0,
      autoplay_name: '',
      names: [],
    }),
    hexStr(resp),
  );
});

test('F18 SET_AUTOPLAY request and response', () => {
  const req = hex('01 01 12 00 07 00 34 01 04 64 65 6d 6f 55 7d');
  assert.deepEqual(p.decodeCommandFrame(req).args, { enabled: 1, name: 'demo' });
  assertHex(
    p.encodeCommandFrame(18, OPCODE.SET_AUTOPLAY, { enabled: 1, name: 'demo' }),
    hexStr(req),
  );
  const resp = hex('01 02 12 00 02 00 34 00 f3 a3');
  assert.equal(p.decodeResponseFrame(resp).result, p.ERR_OK);
  assertHex(p.encodeResponseFrame(18, OPCODE.SET_AUTOPLAY, p.ERR_OK), hexStr(resp));
});

test('F19 malformed CRC frame is rejected and error response asserted', () => {
  const badReq = hex('01 01 13 00 0a 00 10 01 01 c8 00 14 5a 00 32 00 de eb');
  assert.equal(p.crc16CcittFalse(badReq.subarray(0, badReq.length - 2)), 0x1421);
  expectProtocolError(() => p.decodeFrame(badReq), 'ERR_BAD_FRAME');
  expectProtocolError(() => p.decodeCommandFrame(badReq), 'ERR_BAD_FRAME');
  const fixed = hex('01 01 13 00 0a 00 10 01 01 c8 00 14 5a 00 32 00 21 14');
  assert.equal(p.decodeCommandFrame(fixed).seq, 19);
  const resp = hex('01 02 13 00 02 00 10 01 50 3c');
  const decoded = p.decodeResponseFrame(resp);
  assert.equal(decoded.result, p.ERR_BAD_FRAME);
  assert.equal(decoded.resultName, 'ERR_BAD_FRAME');
  assert.equal(decoded.data.length, 0);
  assert.equal(decoded.value, undefined);
  assertHex(p.encodeResponseFrame(19, OPCODE.SET_MOTOR, p.ERR_BAD_FRAME), hexStr(resp));
});

test('F20 out-of-range amplitude is rejected and error response asserted', () => {
  const req = hex('01 01 14 00 0a 00 10 01 01 c8 00 96 00 00 32 00 e4 1f');
  expectProtocolError(() => p.decodeCommandFrame(req), 'ERR_OUT_OF_RANGE');
  expectProtocolError(
    () => p.encodeCommandFrame(20, OPCODE.SET_MOTOR, {
      motor_index: 1,
      params: { waveform: 1, frequency_hz: 200, amplitude_pct: 150, phase_deg: 0, ramp_ms: 50 },
    }),
    'ERR_OUT_OF_RANGE',
  );
  const resp = hex('01 02 14 00 02 00 10 04 b4 a4');
  const decoded = p.decodeResponseFrame(resp);
  assert.equal(decoded.result, p.ERR_OUT_OF_RANGE);
  assert.equal(decoded.resultName, 'ERR_OUT_OF_RANGE');
  assertHex(p.encodeResponseFrame(20, OPCODE.SET_MOTOR, p.ERR_OUT_OF_RANGE), hexStr(resp));
});

test('F21 unknown opcode is rejected and error response asserted', () => {
  const req = hex('01 01 15 00 01 00 7e 6b 83');
  expectProtocolError(() => p.decodeCommandFrame(req), 'ERR_UNKNOWN_OPCODE');
  expectProtocolError(() => p.encodeCommandFrame(21, 0x7e), 'ERR_UNKNOWN_OPCODE');
  expectProtocolError(
    () => p.encodeCommandFrame(21, OPCODE.STATUS_NOTIFY),
    'ERR_UNKNOWN_OPCODE',
  );
  const resp = hex('01 02 15 00 02 00 7e 03 d6 b9');
  const decoded = p.decodeResponseFrame(resp);
  assert.equal(decoded.result, p.ERR_UNKNOWN_OPCODE);
  assert.equal(decoded.opcode, 0x7e);
  assert.equal(decoded.value, undefined);
  assertHex(p.encodeResponseFrame(21, 0x7e, p.ERR_UNKNOWN_OPCODE), hexStr(resp));
});

test('F22 unsupported version is rejected and error response asserted', () => {
  const req = hex('02 01 16 00 01 00 01 43 3a');
  expectProtocolError(() => p.decodeFrame(req), 'ERR_UNSUPPORTED_VERSION');
  expectProtocolError(() => p.decodeCommandFrame(req), 'ERR_UNSUPPORTED_VERSION');
  expectProtocolError(
    () => p.encodeFrame({ version: 2, type: FRAME_TYPE.COMMAND, seq: 22, payload: Uint8Array.of(1) }),
    'ERR_UNSUPPORTED_VERSION',
  );
  const resp = hex('01 02 16 00 02 00 01 02 70 7f');
  const decoded = p.decodeResponseFrame(resp);
  assert.equal(decoded.seq, 22);
  assert.equal(decoded.opcode, OPCODE.PING);
  assert.equal(decoded.result, p.ERR_UNSUPPORTED_VERSION);
  assertHex(
    p.encodeResponseFrame(22, OPCODE.PING, p.ERR_UNSUPPORTED_VERSION),
    hexStr(resp),
  );
});

test('F23 bad argument is rejected and error response asserted', () => {
  const req = hex('01 01 17 00 0a 00 10 00 01 c8 00 14 5a 00 32 00 a7 02');
  expectProtocolError(() => p.decodeCommandFrame(req), 'ERR_BAD_ARGUMENT');
  expectProtocolError(
    () => p.encodeCommandFrame(23, OPCODE.SET_MOTOR, { motor_index: 0, params: LIVE_MOTOR_1 }),
    'ERR_BAD_ARGUMENT',
  );
  const resp = hex('01 02 17 00 02 00 10 05 75 7a');
  const decoded = p.decodeResponseFrame(resp);
  assert.equal(decoded.result, p.ERR_BAD_ARGUMENT);
  assertHex(p.encodeResponseFrame(23, OPCODE.SET_MOTOR, p.ERR_BAD_ARGUMENT), hexStr(resp));
});


test('Preset NVS blob example round-trips and malformed blobs are rejected', () => {
  const blobHex = '42 57 50 31 01 02 00 00 01 00 40 00 64 65 6d 6f 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 e8 03 01 c8 00 14 00 00 32 00 00 00 00 00 00 00 32 00 00 00 00 00 00 00 32 00 fc 31';
  const blob = p.decodePresetBlob(hex(blobHex));
  assert.equal(blob.blob_version, 1);
  assert.equal(blob.loop_mode, LOOP_MODE.FOREVER);
  assert.equal(blob.loop_count, 0);
  assert.equal(blob.name, 'demo');
  assert.deepEqual(blob.steps, [STEP_F9]);
  assertHex(
    p.encodePresetBlob({ name: 'demo', loop_mode: LOOP_MODE.FOREVER, loop_count: 0, steps: [STEP_F9] }),
    blobHex,
  );

  const badCrc = hex(blobHex);
  badCrc[badCrc.length - 1] ^= 0xff;
  expectProtocolError(() => p.decodePresetBlob(badCrc), 'ERR_PRESET_INVALID');

  const badMagic = hex(blobHex);
  badMagic[0] = 0x00;
  expectProtocolError(() => p.decodePresetBlob(badMagic), 'ERR_PRESET_INVALID');

  const badVersion = hex(blobHex);
  badVersion[4] = 2;
  expectProtocolError(() => p.decodePresetBlob(badVersion), 'ERR_PRESET_INVALID');

  const badCount = hex(blobHex);
  badCount[8] = 0;
  expectProtocolError(() => p.decodePresetBlob(badCount), 'ERR_PRESET_INVALID');

  expectProtocolError(() => p.decodePresetBlob(hex(blobHex).subarray(0, 20)), 'ERR_PRESET_INVALID');
  expectProtocolError(() => p.decodePresetBlob(hex(blobHex).slice(0, 63)), 'ERR_PRESET_INVALID');
});

test('CRC-16/CCITT-FALSE check value', () => {
  assert.equal(p.crc16CcittFalse(new TextEncoder().encode('123456789')), 0x29b1);
  assert.equal(p.crc16, p.crc16CcittFalse);
});

test('Frame encode/decode boundaries and malformed frames', () => {
  const payload = new Uint8Array(504);
  for (let i = 0; i < payload.length; i += 1) payload[i] = (i * 37) & 0xff;
  payload[0] = OPCODE.PING;
  const frame = p.encodeFrame({ type: FRAME_TYPE.COMMAND, seq: 0x1234, payload });
  assert.equal(frame.length, 512);
  const decoded = p.decodeFrame(frame);
  assert.equal(decoded.seq, 0x1234);
  assert.equal(decoded.payload.length, 504);
  assertHex(decoded.payload, hexStr(payload));

  expectProtocolError(
    () => p.encodeFrame({ type: FRAME_TYPE.COMMAND, seq: 1, payload: new Uint8Array(505) }),
    'ERR_FRAME_TOO_LARGE',
  );
  expectProtocolError(
    () => p.encodeFrame({ type: FRAME_TYPE.COMMAND, seq: 1, payload: new Uint8Array(0) }),
    'ERR_BAD_FRAME',
  );
  expectProtocolError(
    () => p.encodeFrame({ type: 0, seq: 1, payload: Uint8Array.of(1) }),
    'ERR_BAD_FRAME',
  );
  expectProtocolError(
    () => p.encodeFrame({ type: 4, seq: 1, payload: Uint8Array.of(1) }),
    'ERR_BAD_FRAME',
  );
  expectProtocolError(
    () => p.encodeFrame({ type: FRAME_TYPE.COMMAND, seq: 65536, payload: Uint8Array.of(1) }),
    'ERR_OUT_OF_RANGE',
  );

  const valid = p.encodeCommandFrame(7, OPCODE.PING);
  expectProtocolError(() => p.decodeFrame(valid.subarray(0, 5)), 'ERR_BAD_FRAME');
  expectProtocolError(() => p.decodeFrame(valid.subarray(0, valid.length - 1)), 'ERR_BAD_FRAME');
  const trailing = new Uint8Array(valid.length + 1);
  trailing.set(valid);
  expectProtocolError(() => p.decodeFrame(trailing), 'ERR_BAD_FRAME');
  expectProtocolError(() => p.decodeFrame(hex('00 01 01 00 01 00 01 4f 81')), 'ERR_UNSUPPORTED_VERSION');
  expectProtocolError(() => p.decodeFrame(hex('01 00 01 00 01 00 01 4f 81')), 'ERR_BAD_FRAME');

  const emptyHeader = new Uint8Array(8);
  emptyHeader[0] = 1;
  emptyHeader[1] = FRAME_TYPE.COMMAND;
  emptyHeader[2] = 1;
  emptyHeader[4] = 0;
  const crc = p.crc16CcittFalse(emptyHeader.subarray(0, 6));
  emptyHeader[6] = crc & 0xff;
  emptyHeader[7] = crc >>> 8;
  expectProtocolError(() => p.decodeFrame(emptyHeader), 'ERR_BAD_FRAME');
});

test('splitChunks max frame, custom chunk size and invalid input', () => {
  const payload = new Uint8Array(504);
  for (let i = 0; i < payload.length; i += 1) payload[i] = i & 0xff;
  payload[0] = OPCODE.PING;
  const frame = p.encodeFrame({ type: FRAME_TYPE.COMMAND, seq: 9, payload });
  const chunks = p.splitChunks(frame);
  assert.equal(chunks.length, 29);
  for (const chunk of chunks) {
    assert.ok(chunk.length >= 3 && chunk.length <= 20);
  }
  assert.equal(chunks[28].length, 10); // 2 offset + 8 bytes (512 - 504)
  assertHex(p.reassembleChunks(chunks), hexStr(frame));

  const custom = p.splitChunks(frame, 10);
  assert.equal(custom[0].length, 12);
  assertHex(custom[1].subarray(0, 2), '0a 00');
  assertHex(p.reassembleChunks(custom), hexStr(frame));

  expectProtocolError(() => p.splitChunks(new Uint8Array(0)), 'ERR_BAD_ARGUMENT');
  expectProtocolError(() => p.splitChunks(new Uint8Array(513)), 'ERR_FRAME_TOO_LARGE');
  expectProtocolError(() => p.splitChunks(frame, 0), 'ERR_OUT_OF_RANGE');
  expectProtocolError(() => p.splitChunks(frame, 19), 'ERR_OUT_OF_RANGE');
  expectProtocolError(
    () => p.splitChunks(hex('00 00 01 01 01 00 01 00 01 4f 81'), 0),
    'ERR_OUT_OF_RANGE',
  );
});

test('ChunkAssembler duplicates, restart, gaps, overlap and wrong data', () => {
  const f2 = hex('01 02 02 00 2c 00 02 00 01 00 01 00 42 6c 75 65 57 61 76 65 00 00 00 00 00 00 00 00 80 3e 00 00 07 0a 14 00 e8 03 14 00 88 13 80 00 10 18 b8 0b 2c 01 8a 5e');
  const chunks = p.splitChunks(f2);
  assert.equal(chunks.length, 3);

  const dup = new p.ChunkAssembler();
  assert.equal(dup.feed(chunks[0]), null);
  assert.equal(dup.feed(chunks[1]), null);
  assert.equal(dup.partialLength, 36);
  assert.equal(dup.feed(chunks[1]), null);
  assert.equal(dup.partialLength, 36);
  assertHex(dup.feed(chunks[2]), hexStr(f2));
  assert.equal(dup.hasPartial, false);

  const restart = new p.ChunkAssembler();
  assert.equal(restart.feed(chunks[0]), null);
  assert.equal(restart.feed(chunks[0], 10), null);
  assert.equal(restart.partialLength, 18);
  const f1Chunk = hex('00 00 01 01 01 00 01 00 01 4f 81');
  assertHex(restart.feed(f1Chunk), '01 01 01 00 01 00 01 4f 81');

  const gap = new p.ChunkAssembler();
  assert.equal(gap.feed(chunks[0]), null);
  assert.throws(
    () => gap.feed(chunks[2]),
    (err) => {
      assert.ok(err instanceof p.ProtocolError);
      assert.equal(err.code, p.ERR_CHUNK_ORDER);
      assert.equal(err.seq, 2);
      assert.equal(err.opcode, 2);
      return true;
    },
  );
  assert.equal(gap.hasPartial, false);

  const wrong = new p.ChunkAssembler();
  assert.equal(wrong.feed(chunks[0]), null);
  assert.equal(wrong.feed(chunks[1]), null);
  const altered = chunks[1].slice();
  altered[altered.length - 1] ^= 0xff;
  expectProtocolError(() => wrong.feed(altered), 'ERR_CHUNK_ORDER');
  assert.equal(wrong.hasPartial, false);

  const overlap = new p.ChunkAssembler();
  assert.equal(overlap.feed(chunks[0]), null);
  const overlapChunk = new Uint8Array(chunks[0].length);
  overlapChunk[0] = 10;
  expectProtocolError(() => overlap.feed(overlapChunk), 'ERR_CHUNK_ORDER');

  const noStart = new p.ChunkAssembler();
  expectProtocolError(() => noStart.feed(chunks[1]), 'ERR_CHUNK_ORDER');

  expectProtocolError(() => noStart.feed(new Uint8Array(0)), 'ERR_BAD_FRAME');
  expectProtocolError(() => noStart.feed(new Uint8Array(2)), 'ERR_BAD_FRAME');
  expectProtocolError(() => noStart.feed(new Uint8Array(21)), 'ERR_BAD_FRAME');
});

test('ChunkAssembler timeout, oversized frames and incomplete reassembly', () => {
  const f2 = hex('01 02 02 00 2c 00 02 00 01 00 01 00 42 6c 75 65 57 61 76 65 00 00 00 00 00 00 00 00 80 3e 00 00 07 0a 14 00 e8 03 14 00 88 13 80 00 10 18 b8 0b 2c 01 8a 5e');
  const chunks = p.splitChunks(f2);

  const timeout = new p.ChunkAssembler();
  assert.equal(timeout.feed(chunks[0], 0), null);
  assert.equal(timeout.expire(1000), false);
  assert.equal(timeout.expire(1001), true);
  assert.equal(timeout.hasPartial, false);

  const timedOut = new p.ChunkAssembler();
  assert.equal(timedOut.feed(chunks[0], 0), null);
  expectProtocolError(() => timedOut.feed(chunks[1], 1001), 'ERR_CHUNK_ORDER');
  assert.equal(timedOut.feed(chunks[0], 1002), null);
  assert.equal(timedOut.feed(chunks[1], 1003), null);
  assertHex(timedOut.feed(chunks[2], 1004), hexStr(f2));
  expectProtocolError(() => timeout.expire(Number.NaN), 'ERR_BAD_ARGUMENT');

  const badHeader = new Uint8Array(20);
  badHeader[0] = 0;
  badHeader[1] = 0;
  badHeader[2] = 1;
  badHeader[3] = 1;
  badHeader[4] = 1;
  badHeader[5] = 0;
  badHeader[6] = 0xf9; // payload_len = 0x01f9 = 505
  badHeader[7] = 0x01;
  const headerAssembler = new p.ChunkAssembler();
  expectProtocolError(() => headerAssembler.feed(badHeader), 'ERR_FRAME_TOO_LARGE');
  assert.equal(headerAssembler.hasPartial, false);

  const overlong = new Uint8Array(20);
  overlong[2] = 1;
  overlong[3] = FRAME_TYPE.COMMAND;
  overlong[4] = 1;
  overlong[5] = 0;
  overlong[6] = 1; // payload_len = 1 -> expected frame length 9
  overlong[7] = 0;
  const overAssembler = new p.ChunkAssembler();
  expectProtocolError(() => overAssembler.feed(overlong), 'ERR_BAD_FRAME');
  assert.equal(overAssembler.hasPartial, false);

  const maxPayload = new Uint8Array(504);
  maxPayload[0] = OPCODE.PING;
  const maxFrame = p.encodeFrame({ type: FRAME_TYPE.COMMAND, seq: 1, payload: maxPayload });
  const maxChunks = p.splitChunks(maxFrame);
  const cumulative = new p.ChunkAssembler();
  for (let i = 0; i < maxChunks.length - 1; i += 1) {
    assert.equal(cumulative.feed(maxChunks[i]), null);
  }
  const extraChunk = new Uint8Array(20);
  extraChunk[0] = 0xf8; // offset = 504 (0x01f8)
  extraChunk[1] = 0x01;
  expectProtocolError(() => cumulative.feed(extraChunk), 'ERR_FRAME_TOO_LARGE');
  assert.equal(cumulative.hasPartial, false);

  assert.equal(p.reassembleChunks(chunks.slice(0, 2)), null);
  const f1Chunk = hex('00 00 01 01 01 00 01 00 01 4f 81');
  expectProtocolError(
    () => p.reassembleChunks([f1Chunk, f1Chunk]),
    'ERR_BAD_ARGUMENT',
  );
});

test('MotorParams boundary values and normalization', () => {
  const base = { waveform: 1, frequency_hz: 200, amplitude_pct: 20, phase_deg: 0, ramp_ms: 50 };
  const at = (over) => p.normalizeMotorParams({ ...base, ...over });

  assert.equal(at({ amplitude_pct: 0 }).amplitude_pct, 0);
  assert.equal(at({ amplitude_pct: 100 }).amplitude_pct, 100);
  expectProtocolError(() => at({ amplitude_pct: 101 }), 'ERR_OUT_OF_RANGE');
  expectProtocolError(() => at({ amplitude_pct: -1 }), 'ERR_OUT_OF_RANGE');

  assert.equal(at({ phase_deg: 0 }).phase_deg, 0);
  assert.equal(at({ phase_deg: 360 }).phase_deg, 0);
  assert.equal(at({ phase_deg: 359 }).phase_deg, 359);
  expectProtocolError(() => at({ phase_deg: 361 }), 'ERR_OUT_OF_RANGE');

  assert.equal(at({ frequency_hz: 0 }).frequency_hz, 0);
  assert.equal(at({ frequency_hz: 0 }).waveform, WAVEFORM.OFF);
  assert.equal(at({ frequency_hz: 20 }).frequency_hz, 20);
  assert.equal(at({ frequency_hz: 1000 }).frequency_hz, 1000);
  expectProtocolError(() => at({ frequency_hz: 1 }), 'ERR_OUT_OF_RANGE');
  expectProtocolError(() => at({ frequency_hz: 19 }), 'ERR_OUT_OF_RANGE');
  expectProtocolError(() => at({ frequency_hz: 1001 }), 'ERR_OUT_OF_RANGE');
  assert.equal(
    p.normalizeMotorParams({ ...base, frequency_hz: 2000 }, { maxFrequencyHz: 2000 }).frequency_hz,
    2000,
  );
  expectProtocolError(
    () => p.normalizeMotorParams({ ...base, frequency_hz: 2001 }, { maxFrequencyHz: 2000 }),
    'ERR_OUT_OF_RANGE',
  );

  for (const waveform of [0, 1, 2, 3]) {
    assert.equal(at({ waveform }).waveform, waveform);
  }
  expectProtocolError(() => at({ waveform: 4 }), 'ERR_OUT_OF_RANGE');
  expectProtocolError(() => at({ waveform: 255 }), 'ERR_OUT_OF_RANGE');

  assert.equal(at({ ramp_ms: 0 }).ramp_ms, 20);
  assert.equal(at({ ramp_ms: 19 }).ramp_ms, 20);
  assert.equal(at({ ramp_ms: 20 }).ramp_ms, 20);
  assert.equal(at({ ramp_ms: 5000 }).ramp_ms, 5000);
  expectProtocolError(() => at({ ramp_ms: 5001 }), 'ERR_OUT_OF_RANGE');

  const normalizedBytes = p.encodeMotorParams({ ...base, phase_deg: 360, ramp_ms: 0 });
  assert.equal(normalizedBytes.length, 8);
  assert.equal(normalizedBytes[4] | (normalizedBytes[5] << 8), 0);
  assert.equal(normalizedBytes[6] | (normalizedBytes[7] << 8), 20);
  assert.deepEqual(
    p.decodeMotorParams(hex('01 c8 00 14 68 01 00 00')),
    { waveform: 1, frequency_hz: 200, amplitude_pct: 20, phase_deg: 0, ramp_ms: 20 },
  );
  expectProtocolError(() => p.decodeMotorParams(new Uint8Array(7)), 'ERR_BAD_ARGUMENT');
  expectProtocolError(() => p.normalizeMotorParams({ waveform: 1 }), 'ERR_BAD_ARGUMENT');
});

test('Sequence step duration bounds and shape', () => {
  const step = (duration_ms) => ({ duration_ms, motors: STEP_F9.motors });
  assert.equal(p.encodeSequenceStep(step(1)).length, 26);
  assert.equal(p.encodeSequenceStep(step(65535)).length, 26);
  p.decodeSequenceStep(p.encodeSequenceStep(step(65535)));
  expectProtocolError(() => p.encodeSequenceStep(step(0)), 'ERR_OUT_OF_RANGE');
  expectProtocolError(() => p.encodeSequenceStep(step(65536)), 'ERR_OUT_OF_RANGE');
  expectProtocolError(
    () => p.normalizeSequenceStep({ duration_ms: 1, motors: [DEFAULT_MOTOR, DEFAULT_MOTOR] }),
    'ERR_BAD_ARGUMENT',
  );
  expectProtocolError(
    () => p.normalizeSequenceStep({ duration_ms: 1, motors: [DEFAULT_MOTOR, DEFAULT_MOTOR, { ...DEFAULT_MOTOR, waveform: 4 }] }),
    'ERR_OUT_OF_RANGE',
  );
  expectProtocolError(() => p.decodeSequenceStep(new Uint8Array(25)), 'ERR_BAD_ARGUMENT');
});

test('Live command argument bounds and normalization', () => {
  for (const run of [0, 1]) {
    assert.equal(p.decodeCommandPayload(p.encodeCommandPayload(OPCODE.SET_RUN, { run, ramp_ms: 100 })).args.run, run);
  }
  expectProtocolError(
    () => p.encodeCommandPayload(OPCODE.SET_RUN, { run: 2, ramp_ms: 100 }),
    'ERR_OUT_OF_RANGE',
  );
  assertHex(
    p.encodeCommandPayload(OPCODE.SET_RUN, { run: 0, ramp_ms: 0 }),
    '11 00 14 00',
  );
  assert.deepEqual(
    p.decodeCommandPayload(hex('11 01 00 00')).args,
    { run: 1, ramp_ms: 20 },
  );
  expectProtocolError(
    () => p.encodeCommandPayload(OPCODE.SET_RUN, { run: 1, ramp_ms: 5001 }),
    'ERR_OUT_OF_RANGE',
  );

  for (const master of [0, 100]) {
    assert.equal(
      p.decodeCommandPayload(
        p.encodeCommandPayload(OPCODE.SET_GLOBAL, {
          master_amplitude_pct: master,
          mute: 0,
          ramp_ms: 50,
        }),
      ).args.master_amplitude_pct,
      master,
    );
  }
  expectProtocolError(
    () => p.encodeCommandPayload(OPCODE.SET_GLOBAL, { master_amplitude_pct: 101, mute: 0, ramp_ms: 50 }),
    'ERR_OUT_OF_RANGE',
  );
  expectProtocolError(
    () => p.encodeCommandPayload(OPCODE.SET_GLOBAL, { master_amplitude_pct: 50, mute: 2, ramp_ms: 50 }),
    'ERR_OUT_OF_RANGE',
  );
  expectProtocolError(
    () => p.encodeCommandPayload(OPCODE.SET_GLOBAL, { master_amplitude_pct: 50, mute: 0, ramp_ms: 5001 }),
    'ERR_OUT_OF_RANGE',
  );
  assert.equal(p.decodeCommandPayload(hex('12 64 01 00 00')).args.ramp_ms, 20);
  assert.equal(p.decodeCommandPayload(hex('13 00 00')).args.ramp_ms, 20);
  assert.equal(p.decodeCommandPayload(hex('13 88 13')).args.ramp_ms, 5000);
  expectProtocolError(() => p.encodeCommandPayload(OPCODE.ALL_STOP, { ramp_ms: 5001 }), 'ERR_OUT_OF_RANGE');

  for (const motor_index of [1, 2, 3]) {
    assert.equal(
      p.decodeCommandPayload(
        p.encodeCommandPayload(OPCODE.SET_MOTOR, { motor_index, params: DEFAULT_MOTOR }),
      ).args.motor_index,
      motor_index,
    );
  }
  expectProtocolError(
    () => p.encodeCommandPayload(OPCODE.SET_MOTOR, { motor_index: 0, params: DEFAULT_MOTOR }),
    'ERR_BAD_ARGUMENT',
  );
  expectProtocolError(
    () => p.encodeCommandPayload(OPCODE.SET_MOTOR, { motor_index: 4, params: DEFAULT_MOTOR }),
    'ERR_BAD_ARGUMENT',
  );
  expectProtocolError(
    () => p.encodeCommandPayload(OPCODE.PING, { extra: 1 }),
    'ERR_BAD_ARGUMENT',
  );
});

test('Sequence commands: 128-step limit, max SEQ_APPEND and loop metadata', () => {
  const eightSteps = Array.from({ length: 8 }, () => STEP_F9);
  const maxAppend = p.encodeCommandFrame(1, OPCODE.SEQ_APPEND, {
    start_index: 120,
    steps: eightSteps,
  });
  assert.equal(maxAppend.length, 219);
  const decoded = p.decodeCommandFrame(maxAppend);
  assert.equal(decoded.args.start_index, 120);
  assert.equal(decoded.args.step_count, 8);
  assert.equal(decoded.args.steps.length, 8);

  expectProtocolError(
    () => p.encodeCommandFrame(1, OPCODE.SEQ_APPEND, { start_index: 121, steps: eightSteps }),
    'ERR_SEQUENCE_TOO_LARGE',
  );
  expectProtocolError(
    () => p.encodeCommandFrame(1, OPCODE.SEQ_APPEND, { start_index: 128, steps: [STEP_F9] }),
    'ERR_SEQUENCE_TOO_LARGE',
  );
  expectProtocolError(
    () => p.encodeCommandFrame(1, OPCODE.SEQ_APPEND, { start_index: 0, steps: [] }),
    'ERR_BAD_ARGUMENT',
  );
  expectProtocolError(
    () => p.encodeCommandFrame(1, OPCODE.SEQ_APPEND, {
      start_index: 0,
      steps: Array.from({ length: 9 }, () => STEP_F9),
    }),
    'ERR_BAD_ARGUMENT',
  );
  expectProtocolError(
    () => p.encodeCommandFrame(1, OPCODE.SEQ_APPEND, {
      start_index: 0,
      steps: [STEP_F9],
      step_count: 2,
    }),
    'ERR_BAD_ARGUMENT',
  );
  expectProtocolError(
    () => p.encodeCommandFrame(1, OPCODE.SEQ_APPEND, { start_index: 256, steps: [STEP_F9] }),
    'ERR_BAD_ARGUMENT',
  );

  const commit = (loop_mode, loop_count) =>
    p.encodeCommandPayload(OPCODE.SEQ_COMMIT, { loop_mode, loop_count });
  assertHex(commit(LOOP_MODE.ONCE, 0), '22 00 00 00');
  assertHex(commit(LOOP_MODE.REPEAT, 1), '22 01 01 00');
  assertHex(commit(LOOP_MODE.REPEAT, 65535), '22 01 ff ff');
  assertHex(commit(LOOP_MODE.FOREVER, 0), '22 02 00 00');
  expectProtocolError(() => commit(LOOP_MODE.ONCE, 1), 'ERR_OUT_OF_RANGE');
  expectProtocolError(() => commit(LOOP_MODE.REPEAT, 0), 'ERR_OUT_OF_RANGE');
  expectProtocolError(() => commit(LOOP_MODE.FOREVER, 1), 'ERR_OUT_OF_RANGE');
  expectProtocolError(() => commit(3, 0), 'ERR_OUT_OF_RANGE');
  expectProtocolError(() => commit(255, 0), 'ERR_OUT_OF_RANGE');
  expectProtocolError(() => p.decodeCommandPayload(hex('22 01 00 00')), 'ERR_OUT_OF_RANGE');
});

test('Preset command names and SET_AUTOPLAY validation', () => {
  const name24 = 'A'.repeat(24);
  assert.equal(p.encodeCommandPayload(OPCODE.SAVE_PRESET, { name: 'x' }).length, 3);
  assert.equal(p.encodeCommandPayload(OPCODE.LOAD_PRESET, { name: name24 }).length, 26);
  assert.equal(p.decodeCommandPayload(p.encodeCommandPayload(OPCODE.DELETE_PRESET, { name: name24 })).args.name, name24);
  for (const badName of ['', 'A'.repeat(25), 'a\u001f', 'a\u007f', 'caf\u00e9']) {
    expectProtocolError(
      () => p.encodeCommandPayload(OPCODE.SAVE_PRESET, { name: badName }),
      'ERR_BAD_ARGUMENT',
    );
  }
  expectProtocolError(() => p.decodeCommandPayload(hex('30 04 64 65')), 'ERR_BAD_ARGUMENT');
  expectProtocolError(() => p.decodeCommandPayload(hex('30 00')), 'ERR_BAD_ARGUMENT');
  expectProtocolError(() => p.decodeCommandPayload(hex('30')), 'ERR_BAD_ARGUMENT');

  assertHex(p.encodeCommandPayload(OPCODE.SET_AUTOPLAY, { enabled: 0 }), '34 00 00');
  assertHex(p.encodeCommandPayload(OPCODE.SET_AUTOPLAY, { enabled: 0, name: '' }), '34 00 00');
  assert.deepEqual(
    p.decodeCommandPayload(hex('34 00 00')).args,
    { enabled: 0, name: '' },
  );
  expectProtocolError(
    () => p.encodeCommandPayload(OPCODE.SET_AUTOPLAY, { enabled: 0, name: 'demo' }),
    'ERR_BAD_ARGUMENT',
  );
  expectProtocolError(
    () => p.encodeCommandPayload(OPCODE.SET_AUTOPLAY, { enabled: 2, name: 'demo' }),
    'ERR_OUT_OF_RANGE',
  );
  expectProtocolError(
    () => p.encodeCommandPayload(OPCODE.SET_AUTOPLAY, { enabled: 1, name: '' }),
    'ERR_BAD_ARGUMENT',
  );
  expectProtocolError(() => p.decodeCommandPayload(hex('34 00 01 64')), 'ERR_BAD_ARGUMENT');
  expectProtocolError(() => p.decodeCommandPayload(hex('34 01 00')), 'ERR_BAD_ARGUMENT');
  expectProtocolError(() => p.decodeCommandPayload(hex('34 02 00 00')), 'ERR_OUT_OF_RANGE');
});

test('DeviceInfo reserved fields and malformed structures', () => {
  const good = p.encodeDeviceInfo(INFO_FIXTURE);
  const mutated = (fn) => {
    const b = good.slice();
    fn(b);
    return b;
  };
  expectProtocolError(() => p.decodeDeviceInfo(good.subarray(0, 41)), 'ERR_BAD_ARGUMENT');
  expectProtocolError(() => p.decodeDeviceInfo(mutated((b) => { b[0] = 2; })), 'ERR_UNSUPPORTED_VERSION');
  expectProtocolError(() => p.decodeDeviceInfo(mutated((b) => { b[24] = 0x0f; })), 'ERR_BAD_FRAME');
  expectProtocolError(() => p.decodeDeviceInfo(mutated((b) => { b[13] = 0x41; })), 'ERR_BAD_FRAME');
  expectProtocolError(() => p.decodeDeviceInfo(mutated((b) => { b[5] = 0x01; })), 'ERR_BAD_FRAME');
  expectProtocolError(() => p.decodeDeviceInfo(mutated((b) => { b[25] = 101; })), 'ERR_OUT_OF_RANGE');
  expectProtocolError(() => p.decodeDeviceInfo(mutated((b) => { b[26] = 19; })), 'ERR_OUT_OF_RANGE');
  expectProtocolError(() => p.decodeDeviceInfo(mutated((b) => { b[32] = 0x89; b[33] = 0x13; })), 'ERR_OUT_OF_RANGE');
  expectProtocolError(() => p.decodeDeviceInfo(mutated((b) => { b[34] = 129; })), 'ERR_OUT_OF_RANGE');
  expectProtocolError(() => p.decodeDeviceInfo(mutated((b) => { b[36] = 17; })), 'ERR_OUT_OF_RANGE');
  expectProtocolError(() => p.decodeDeviceInfo(mutated((b) => { b[37] = 25; })), 'ERR_OUT_OF_RANGE');
  expectProtocolError(() => p.decodeDeviceInfo(mutated((b) => { b[40] = 0xf5; b[41] = 0x01; })), 'ERR_OUT_OF_RANGE');
  expectProtocolError(
    () => p.encodeDeviceInfo({ ...INFO_FIXTURE, active_mask: 0x08 }),
    'ERR_BAD_FRAME',
  );
});

test('Status and SequenceStatus validation and malformed structs', () => {
  expectProtocolError(
    () => p.encodeStatus({ ...STATUS_BOOT, flags: STATUS_BOOT.flags | 0x10 }),
    'ERR_BAD_FRAME',
  );
  expectProtocolError(() => p.encodeStatus({ ...STATUS_BOOT, active_mask: 0x08 }), 'ERR_BAD_FRAME');
  expectProtocolError(() => p.encodeStatus({ ...STATUS_BOOT, mode: 4 }), 'ERR_OUT_OF_RANGE');
  expectProtocolError(
    () => p.encodeStatus({ ...STATUS_BOOT, master_amplitude_pct: 101 }),
    'ERR_OUT_OF_RANGE',
  );
  expectProtocolError(() => p.encodeStatus({ ...STATUS_BOOT, error_code: 0x12 }), 'ERR_OUT_OF_RANGE');
  expectProtocolError(() => p.encodeStatus({ ...STATUS_BOOT, seq_loop_mode: 3 }), 'ERR_OUT_OF_RANGE');
  expectProtocolError(
    () => p.encodeStatus({ ...STATUS_BOOT, seq_loop_mode: LOOP_MODE.FOREVER, seq_loop_count: 1 }),
    'ERR_OUT_OF_RANGE',
  );
  expectProtocolError(() => p.encodeStatus({ ...STATUS_BOOT, seq_step_count: 129 }), 'ERR_OUT_OF_RANGE');
  expectProtocolError(() => p.encodeStatus({ ...STATUS_BOOT, seq_current_step: 128 }), 'ERR_OUT_OF_RANGE');
  expectProtocolError(
    () => p.encodeStatus({ ...STATUS_BOOT, seq_loop_mode: LOOP_MODE.FOREVER, seq_loop_count: 0 }),
    'ERR_OUT_OF_RANGE',
  );
  expectProtocolError(() => p.encodeStatus({ ...STATUS_BOOT, reserved: 1 }), 'ERR_BAD_FRAME');
  expectProtocolError(
    () => p.encodeStatus({ ...STATUS_BOOT, motors: [DEFAULT_MOTOR, DEFAULT_MOTOR] }),
    'ERR_BAD_ARGUMENT',
  );
  expectProtocolError(
    () => p.encodeStatus({ ...STATUS_BOOT, motors: [{ ...DEFAULT_MOTOR, amplitude_pct: 101 }, DEFAULT_MOTOR, DEFAULT_MOTOR] }),
    'ERR_OUT_OF_RANGE',
  );

  const goodStatus = p.encodeStatus(STATUS_BOOT);
  const statusMut = (fn) => {
    const b = goodStatus.slice();
    fn(b);
    return b;
  };
  expectProtocolError(() => p.decodeStatus(goodStatus.subarray(0, 43)), 'ERR_BAD_ARGUMENT');
  expectProtocolError(() => p.decodeStatus(statusMut((b) => { b[18] = 1; })), 'ERR_BAD_FRAME');
  expectProtocolError(() => p.decodeStatus(statusMut((b) => { b[1] |= 0x10; })), 'ERR_BAD_FRAME');
  expectProtocolError(() => p.decodeStatus(statusMut((b) => { b[0] = 4; })), 'ERR_OUT_OF_RANGE');
  expectProtocolError(() => p.decodeStatus(statusMut((b) => { b[4] = 0x12; })), 'ERR_OUT_OF_RANGE');
  expectProtocolError(() => p.decodeStatus(statusMut((b) => { b[5] = 3; })), 'ERR_OUT_OF_RANGE');

  const seqBase = SEQ_STATUS_F13;
  expectProtocolError(() => p.encodeSequenceStatus({ ...seqBase, play_state: 2 }), 'ERR_OUT_OF_RANGE');
  expectProtocolError(() => p.encodeSequenceStatus({ ...seqBase, loop_mode: 3 }), 'ERR_OUT_OF_RANGE');
  expectProtocolError(
    () => p.encodeSequenceStatus({ ...seqBase, loop_mode: LOOP_MODE.REPEAT, loop_count: 0 }),
    'ERR_OUT_OF_RANGE',
  );
  expectProtocolError(() => p.encodeSequenceStatus({ ...seqBase, staging_step_count: 129 }), 'ERR_OUT_OF_RANGE');
  expectProtocolError(() => p.encodeSequenceStatus({ ...seqBase, active_step_count: 129 }), 'ERR_OUT_OF_RANGE');
  expectProtocolError(() => p.encodeSequenceStatus({ ...seqBase, current_step: 128 }), 'ERR_OUT_OF_RANGE');
  expectProtocolError(
    () => p.encodeSequenceStatus({ ...seqBase, loops_completed: 0x100000000 }),
    'ERR_OUT_OF_RANGE',
  );
  const goodSeq = p.encodeSequenceStatus(seqBase);
  expectProtocolError(() => p.decodeSequenceStatus(goodSeq.subarray(0, 15)), 'ERR_BAD_ARGUMENT');
  const seqMut = goodSeq.slice();
  seqMut[0] = 2;
  expectProtocolError(() => p.decodeSequenceStatus(seqMut), 'ERR_OUT_OF_RANGE');
});

test('Preset list limits, sorting and malformed data', () => {
  const list = { autoplay_enabled: 1, autoplay_name: 'demo', names: ['alpha', 'demo'] };
  const encoded = p.encodePresetList(list);
  assert.equal(encoded.length, 18);
  assert.deepEqual(p.decodePresetList(encoded), {
    count: 2,
    autoplay_enabled: 1,
    autoplay_name: 'demo',
    names: ['alpha', 'demo'],
  });
  assertHex(encoded.subarray(0, 8), '02 01 04 64 65 6d 6f 05');

  const maxNames = Array.from({ length: 16 }, (_, i) =>
    String.fromCharCode(65 + (i % 16)).repeat(20).padEnd(24, String.fromCharCode(97 + i)),
  ).sort();
  const maxEncoded = p.encodePresetList({
    autoplay_enabled: 1,
    autoplay_name: 'A'.repeat(24),
    names: maxNames,
  });
  assert.equal(maxEncoded.length, 427);
  assert.equal(p.decodePresetList(maxEncoded).count, 16);

  expectProtocolError(
    () => p.encodePresetList({ ...list, names: [...maxNames, 'zzzz'] }),
    'ERR_BAD_ARGUMENT',
  );
  expectProtocolError(() => p.encodePresetList({ ...list, autoplay_enabled: 2 }), 'ERR_OUT_OF_RANGE');
  expectProtocolError(() => p.encodePresetList({ ...list, autoplay_name: '' }), 'ERR_BAD_ARGUMENT');
  expectProtocolError(
    () => p.encodePresetList({ autoplay_enabled: 0, autoplay_name: 'demo', names: [] }),
    'ERR_BAD_ARGUMENT',
  );
  expectProtocolError(
    () => p.encodePresetList({ autoplay_enabled: 0, autoplay_name: '', names: ['demo', 'alpha'] }),
    'ERR_BAD_ARGUMENT',
  );
  expectProtocolError(
    () => p.encodePresetList({ autoplay_enabled: 0, autoplay_name: '', names: ['demo', 'demo'] }),
    'ERR_BAD_ARGUMENT',
  );
  expectProtocolError(
    () => p.encodePresetList({ autoplay_enabled: 0, autoplay_name: '', names: ['bad\u001f'] }),
    'ERR_BAD_ARGUMENT',
  );
  expectProtocolError(
    () => p.encodePresetList({ autoplay_enabled: 0, autoplay_name: '', names: [], count: 1 }),
    'ERR_BAD_ARGUMENT',
  );

  expectProtocolError(() => p.decodePresetList(hex('00 00')), 'ERR_BAD_FRAME');
  expectProtocolError(() => p.decodePresetList(hex('11 00 00')), 'ERR_OUT_OF_RANGE');
  expectProtocolError(() => p.decodePresetList(hex('00 02 00')), 'ERR_OUT_OF_RANGE');
  expectProtocolError(() => p.decodePresetList(hex('00 00 01 64')), 'ERR_BAD_FRAME');
  expectProtocolError(() => p.decodePresetList(hex('00 01 00')), 'ERR_BAD_FRAME');
  expectProtocolError(() => p.decodePresetList(hex('01 00 00 05 64 65 6d 6f')), 'ERR_BAD_FRAME');
  expectProtocolError(() => p.decodePresetList(hex('01 00 00 00')), 'ERR_BAD_FRAME');
  expectProtocolError(() => p.decodePresetList(hex('02 00 00 01 62 01 61')), 'ERR_BAD_FRAME');
  expectProtocolError(() => p.decodePresetList(hex('01 00 00 01 1f')), 'ERR_BAD_FRAME');
  expectProtocolError(() => p.decodePresetList(hex('00 00 00 00')), 'ERR_BAD_FRAME');
});

test('Response validation, reserved result codes and malformed payloads', () => {
  expectProtocolError(() => p.decodeResponsePayload(hex('01')), 'ERR_BAD_FRAME');
  expectProtocolError(() => p.decodeResponsePayload(hex('01 12')), 'ERR_OUT_OF_RANGE');
  expectProtocolError(() => p.decodeResponsePayload(hex('01 01 00')), 'ERR_BAD_FRAME');
  expectProtocolError(() => p.decodeResponsePayload(hex('01 00 01 00')), 'ERR_BAD_ARGUMENT');
  expectProtocolError(() => p.decodeResponsePayload(hex('7e 00')), 'ERR_UNKNOWN_OPCODE');
  expectProtocolError(() => p.decodeResponsePayload(hex('70 00')), 'ERR_UNKNOWN_OPCODE');
  expectProtocolError(
    () => p.encodeResponsePayload(OPCODE.PING, p.ERR_BAD_FRAME, { uptime_ms: 1 }),
    'ERR_BAD_ARGUMENT',
  );
  expectProtocolError(
    () => p.encodeResponsePayload(OPCODE.PING, 0x12),
    'ERR_OUT_OF_RANGE',
  );
  expectProtocolError(
    () => p.encodeResponsePayload(0x7e, p.ERR_OK),
    'ERR_UNKNOWN_OPCODE',
  );
  expectProtocolError(
    () => p.encodeResponsePayload(OPCODE.PING, p.ERR_OK, { uptime_ms: 1.5 }),
    'ERR_OUT_OF_RANGE',
  );
  const cmd = p.encodeCommandFrame(1, OPCODE.PING);
  expectProtocolError(() => p.decodeResponseFrame(cmd), 'ERR_BAD_FRAME');
  const notification = p.encodeStatusNotificationFrame(0, STATUS_BOOT);
  expectProtocolError(() => p.decodeCommandFrame(notification), 'ERR_BAD_FRAME');
  expectProtocolError(() => p.decodeNotificationFrame(cmd), 'ERR_BAD_FRAME');
});

test('Notification malformed frames and unknown opcode', () => {
  expectProtocolError(
    () => p.decodeNotificationFrame(p.encodeFrame({ type: FRAME_TYPE.NOTIFICATION, seq: 0, payload: Uint8Array.of(0x70) })),
    'ERR_BAD_ARGUMENT',
  );
  const unknownPayload = new Uint8Array(1 + p.STATUS_LEN);
  unknownPayload[0] = 0x71;
  expectProtocolError(
    () => p.decodeNotificationFrame(p.encodeFrame({ type: FRAME_TYPE.NOTIFICATION, seq: 0, payload: unknownPayload })),
    'ERR_UNKNOWN_OPCODE',
  );
});
