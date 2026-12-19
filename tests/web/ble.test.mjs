import test from 'node:test';
import assert from 'node:assert/strict';

import * as p from '../../web/js/protocol.js';
import * as ble from '../../web/js/ble.js';
import {
  PROTOCOL_ERROR_MESSAGES,
  describeError,
  formatErrorForDisplay,
} from '../../web/js/errors.js';
import { createStore } from '../../web/js/store.js';
import {
  createAppStore,
  initApp,
  DISCONNECT_NOTE,
  INITIAL_APP_STATE,
} from '../../web/js/app.js';
import {
  createFakeContainer,
  createFakeTemplate,
} from './fake-dom.mjs';

const {
  OPCODE,
  WAVEFORM,
  MODE,
  LOOP_MODE,
  STATUS_FLAG,
  SERVICE_UUID,
  COMMAND_RX_UUID,
  STATUS_TX_UUID,
  ERR_OK,
  ERR_OUT_OF_RANGE,
  ERR_CHUNK_ORDER,
} = p;

const hex = (text) => {
  const clean = text.replace(/\s+/g, '');
  const out = new Uint8Array(clean.length / 2);
  for (let i = 0; i < out.length; i += 1) {
    out[i] = Number.parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
};

const hexStr = (bytes) =>
  Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join(' ');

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

const STATUS_AFTER_F4 = Object.freeze({
  mode: MODE.LIVE,
  flags: STATUS_FLAG.RUN_LATCH | STATUS_FLAG.LEASE_ACTIVE,
  active_mask: 0x07,
  master_amplitude_pct: 100,
  error_code: ERR_OK,
  seq_loop_mode: LOOP_MODE.ONCE,
  seq_loop_count: 0,
  seq_step_count: 0,
  seq_current_step: 0xffff,
  seq_loops_completed: 0,
  lease_remaining_ms: 3000,
  motors: [
    {
      waveform: WAVEFORM.SINE,
      frequency_hz: 200,
      amplitude_pct: 20,
      phase_deg: 90,
      ramp_ms: 50,
    },
    DEFAULT_MOTOR,
    DEFAULT_MOTOR,
  ],
});

const N1_FRAME = hex(
  '01 03 00 00 2d 00 70 01 09 07 64 00 00 00 00 00 00 ff ff 00 00 00 00 ' +
    'b8 0b 00 00 01 c8 00 14 5a 00 32 00 00 c8 00 00 00 00 32 00 00 c8 00 ' +
    '00 00 00 32 00 09 19',
);

const PING_RESPONSE = hex('01 02 01 00 06 00 01 00 40 e2 01 00 ed 1e');

function feedFrame(transport, frame, { asDataView = false } = {}) {
  for (const chunk of p.splitChunks(frame)) {
    const input = asDataView
      ? new DataView(chunk.buffer, chunk.byteOffset, chunk.byteLength)
      : chunk;
    transport.handleNotificationChunk(input);
  }
}

function makeManualTimers() {
  let now = 0;
  let nextId = 1;
  const timers = new Map();
  return {
    now: () => now,
    setTimeout(fn, ms) {
      const id = nextId;
      nextId += 1;
      timers.set(id, { at: now + ms, fn });
      return id;
    },
    clearTimeout(id) {
      timers.delete(id);
    },
    advance(ms) {
      const target = now + ms;
      for (;;) {
        let earliest = null;
        for (const [id, timer] of timers) {
          if (
            timer.at <= target &&
            (earliest === null ||
              timer.at < earliest.timer.at ||
              (timer.at === earliest.timer.at && id < earliest.id))
          ) {
            earliest = { id, timer };
          }
        }
        if (earliest === null) break;
        timers.delete(earliest.id);
        now = earliest.timer.at;
        earliest.timer.fn();
      }
      now = target;
    },
    pendingCount() {
      return timers.size;
    },
  };
}

async function flush() {
  for (let i = 0; i < 6; i += 1) {
    await new Promise((resolve) => setImmediate(resolve));
  }
}

class MockCharacteristic {
  constructor() {
    this.writes = [];
    this.writeWithoutResponseCalls = 0;
    this.onWrite = null;
  }

  async writeValueWithResponse(data) {
    const copy = Uint8Array.from(data);
    this.writes.push(copy);
    if (this.onWrite) await this.onWrite(copy, this.writes.length);
  }

  async writeValueWithoutResponse() {
    this.writeWithoutResponseCalls += 1;
    throw new Error('Write Without Response must not be used by the transport');
  }

  async writeValue() {
    throw new Error('legacy writeValue must not be used when writeValueWithResponse exists');
  }
}

function makeTransport(overrides = {}) {
  const timers = overrides.timers ?? makeManualTimers();
  const characteristic = overrides.characteristic ?? new MockCharacteristic();
  const transport = new ble.BleTransport({
    characteristic,
    now: timers.now,
    setTimeout: timers.setTimeout,
    clearTimeout: timers.clearTimeout,
    responseTimeoutMs: 1000,
    writeAttempts: 3,
    frameAttempts: 3,
    ...overrides.options,
  });
  return { transport, characteristic, timers };
}

test('environment check gates Connect on secure context and Web Bluetooth', () => {
  const insecure = ble.checkEnvironment({
    isSecureContext: false,
    navigator: { bluetooth: { requestDevice() {} } },
  });
  assert.equal(insecure.ok, false);
  assert.equal(insecure.reason, 'insecure-context');
  assert.match(insecure.message, /HTTPS|localhost/i);

  const unsupported = ble.checkEnvironment({
    isSecureContext: true,
    navigator: {},
  });
  assert.equal(unsupported.ok, false);
  assert.equal(unsupported.reason, 'unsupported');
  assert.match(unsupported.message, /Chrome|Edge|Web Bluetooth/i);

  const ready = ble.checkEnvironment({
    isSecureContext: true,
    navigator: { bluetooth: { requestDevice() {} } },
  });
  assert.equal(ready.ok, true);
  assert.equal(ready.secureContext, true);
  assert.equal(ready.bluetoothSupported, true);
  assert.equal(ready.reason, null);
  assert.equal(ready.message, '');
});

test('transport sends PING chunk and decodes the response by seq', async () => {
  const { transport, characteristic } = makeTransport();
  const pending = transport.sendCommand(OPCODE.PING);
  await flush();
  assert.equal(characteristic.writes.length, 1);
  assert.equal(characteristic.writeWithoutResponseCalls, 0);
  assert.equal(
    hexStr(characteristic.writes[0]),
    '00 00 01 01 01 00 01 00 01 4f 81',
  );
  assert.ok(characteristic.writes[0].length <= 20);

  feedFrame(transport, PING_RESPONSE, { asDataView: true });
  const decoded = await pending;
  assert.equal(decoded.seq, 1);
  assert.equal(decoded.opcode, OPCODE.PING);
  assert.equal(decoded.result, ERR_OK);
  assert.equal(decoded.value.uptime_ms, 123456);
});

test('transport reassembles multi-chunk INFO response into a decoded frame', async () => {
  const { transport, characteristic } = makeTransport();
  const pending = transport.sendCommand(OPCODE.INFO);
  await flush();
  assert.equal(characteristic.writes.length, 1);
  assert.equal(hexStr(characteristic.writes[0]), hexStr(p.splitChunks(p.encodeCommandFrame(1, OPCODE.INFO))[0]));

  const response = p.encodeResponseFrame(1, OPCODE.INFO, ERR_OK, INFO_FIXTURE);
  const chunks = p.splitChunks(response);
  assert.equal(chunks.length, 3);
  for (const chunk of chunks) {
    assert.ok(chunk.length <= 20);
    transport.handleNotificationChunk(
      new DataView(chunk.buffer, chunk.byteOffset, chunk.byteLength),
    );
  }
  const decoded = await pending;
  assert.equal(decoded.opcode, OPCODE.INFO);
  assert.deepEqual(decoded.value, INFO_FIXTURE);
});

test('multi-chunk SEQ_APPEND writes sequential <=20-byte chunks with response mode', async () => {
  const { transport, characteristic } = makeTransport();
  const args = { start_index: 0, steps: [STEP_F9] };
  const expectedFrame = p.encodeCommandFrame(1, OPCODE.SEQ_APPEND, args);
  const expectedChunks = p.splitChunks(expectedFrame);
  assert.ok(expectedChunks.length > 1);

  let concurrent = 0;
  let maxConcurrent = 0;
  characteristic.onWrite = async () => {
    concurrent += 1;
    maxConcurrent = Math.max(maxConcurrent, concurrent);
    await Promise.resolve();
    concurrent -= 1;
  };

  const pending = transport.sendCommand(OPCODE.SEQ_APPEND, args);
  await flush();
  assert.equal(maxConcurrent, 1);
  assert.equal(characteristic.writeWithoutResponseCalls, 0);
  assert.equal(characteristic.writes.length, expectedChunks.length);
  for (let i = 0; i < expectedChunks.length; i += 1) {
    const wrote = characteristic.writes[i];
    assert.equal(wrote.length, expectedChunks[i].length);
    assert.ok(wrote.length >= 3 && wrote.length <= 20);
    assert.equal(hexStr(wrote), hexStr(expectedChunks[i]));
  }
  assert.equal(
    hexStr(p.reassembleChunks(characteristic.writes)),
    hexStr(expectedFrame),
  );

  feedFrame(transport, p.encodeResponseFrame(1, OPCODE.SEQ_APPEND, ERR_OK));
  const decoded = await pending;
  assert.equal(decoded.result, ERR_OK);
});

test('failed write retries the same chunk at the same offset up to the bound', async () => {
  const { transport, characteristic } = makeTransport();
  const args = { start_index: 0, steps: [STEP_F9] };
  const seenOffsets = [];
  let failuresLeft = 2;
  characteristic.onWrite = async (data) => {
    const offset = data[0] | (data[1] << 8);
    seenOffsets.push(offset);
    if (offset === 18 && failuresLeft > 0) {
      failuresLeft -= 1;
      throw new Error('ATT write busy');
    }
  };
  const pending = transport.sendCommand(OPCODE.SEQ_APPEND, args);
  await flush();
  assert.deepEqual(seenOffsets, [0, 18, 18, 18, 36]);
  feedFrame(transport, p.encodeResponseFrame(1, OPCODE.SEQ_APPEND, ERR_OK));
  const decoded = await pending;
  assert.equal(decoded.result, ERR_OK);
});

test('write exhaustion rejects with bounded attempts and typed write-failed error', async () => {
  const { transport, characteristic, timers } = makeTransport({
    options: { writeAttempts: 2 },
  });
  characteristic.onWrite = async () => {
    throw new Error('link busy');
  };
  const pending = transport.sendCommand(OPCODE.PING);
  await assert.rejects(pending, (err) => {
    assert.ok(err instanceof ble.BleTransportError);
    assert.equal(err.kind, 'write-failed');
    assert.equal(err.attempts, 2);
    assert.equal(err.opcode, OPCODE.PING);
    assert.equal(err.seq, 1);
    return true;
  });
  assert.equal(characteristic.writes.length, 2);
  assert.equal(timers.pendingCount(), 0);
  assert.equal(transport.hasActiveCommand, false);
});

test('a non-settling characteristic write times out each attempt and rejects write-failed', async () => {
  const { transport, characteristic, timers } = makeTransport({
    options: { writeAttempts: 2, responseTimeoutMs: 1000 },
  });
  characteristic.onWrite = () => new Promise(() => {});
  const pending = transport.sendCommand(OPCODE.PING);
  const assertion = assert.rejects(pending, (err) => {
    assert.ok(err instanceof ble.BleTransportError);
    assert.equal(err.kind, 'write-failed');
    assert.equal(err.attempts, 2);
    assert.equal(err.cause.kind, 'timeout');
    return true;
  });

  await flush();
  assert.equal(characteristic.writes.length, 1);
  assert.equal(timers.pendingCount(), 1);
  timers.advance(1000);
  await flush();
  assert.equal(characteristic.writes.length, 2);
  assert.equal(transport.hasActiveCommand, true);
  assert.equal(timers.pendingCount(), 1);
  timers.advance(1000);
  await flush();
  await assertion;
  assert.equal(characteristic.writes.length, 2);
  assert.equal(transport.hasActiveCommand, false);
  assert.equal(timers.pendingCount(), 0);
});

test('idempotent command retries the whole frame on response timeout, then fails bounded', async () => {
  const { transport, characteristic, timers } = makeTransport({
    options: { frameAttempts: 3, responseTimeoutMs: 1000 },
  });
  const pending = transport.sendCommand(OPCODE.PING);
  const assertion = assert.rejects(pending, (err) => {
    assert.ok(err instanceof ble.BleTransportError);
    assert.equal(err.kind, 'timeout');
    assert.equal(err.opcode, OPCODE.PING);
    assert.equal(err.seq, 3);
    assert.equal(err.code, null);
    return true;
  });

  await flush();
  assert.equal(characteristic.writes.length, 1);
  timers.advance(1000);
  await flush();
  assert.equal(characteristic.writes.length, 2);
  assert.notEqual(
    hexStr(characteristic.writes[1]),
    hexStr(characteristic.writes[0]),
  );

  timers.advance(1000);
  await flush();
  assert.equal(characteristic.writes.length, 3);

  timers.advance(1000);
  await flush();
  await assertion;
  assert.deepEqual(
    characteristic.writes.map(
      (chunk) => p.decodeCommandFrame(chunk.subarray(2)).seq,
    ),
    [1, 2, 3],
  );
  assert.equal(characteristic.writes.length, 3);
  assert.equal(transport.hasActiveCommand, false);
});

test('a response during a retry window resolves the original command', async () => {
  const { transport, characteristic, timers } = makeTransport();
  const pending = transport.sendCommand(OPCODE.PING);
  await flush();
  timers.advance(1000);
  await flush();
  assert.equal(characteristic.writes.length, 2);
  feedFrame(
    transport,
    p.encodeResponseFrame(2, OPCODE.PING, ERR_OK, { uptime_ms: 123456 }),
  );
  const decoded = await pending;
  assert.equal(decoded.value.uptime_ms, 123456);
  assert.equal(characteristic.writes.length, 2);
});

test('SEQ_APPEND is not whole-frame retried on timeout (resync with SEQ_STATUS first)', async () => {
  const { transport, characteristic, timers } = makeTransport();
  const pending = transport.sendCommand(OPCODE.SEQ_APPEND, {
    start_index: 0,
    steps: [STEP_F9],
  });
  const assertion = assert.rejects(pending, (err) => {
    assert.equal(err.kind, 'timeout');
    assert.equal(err.opcode, OPCODE.SEQ_APPEND);
    return true;
  });
  await flush();
  const chunkCount = characteristic.writes.length;
  assert.ok(chunkCount > 1);
  timers.advance(1000);
  await flush();
  await assertion;
  assert.equal(characteristic.writes.length, chunkCount);
});

test('response arriving before the response waiter attaches is buffered', async () => {
  const { transport, characteristic } = makeTransport();
  characteristic.onWrite = async () => {
    if (characteristic.writes.length === 1) {
      feedFrame(transport, PING_RESPONSE);
    }
  };
  const decoded = await transport.sendCommand(OPCODE.PING);
  assert.equal(decoded.value.uptime_ms, 123456);
});

test('device error response surfaces typed protocol code and does not retry', async () => {
  const { transport, characteristic } = makeTransport();
  const params = {
    waveform: WAVEFORM.SINE,
    frequency_hz: 200,
    amplitude_pct: 150,
    phase_deg: 0,
    ramp_ms: 50,
  };
  const pending = transport.sendCommand(OPCODE.SET_MOTOR, {
    motor_index: 1,
    params,
  });
  // Encoding validates locally: invalid amplitude refuses before any write.
  await assert.rejects(pending, (err) => {
    assert.ok(err instanceof p.ProtocolError);
    assert.equal(err.code, ERR_OUT_OF_RANGE);
    assert.equal(err.codeName, 'ERR_OUT_OF_RANGE');
    return true;
  });
  assert.equal(characteristic.writes.length, 0);

  const validParams = {
    waveform: WAVEFORM.SINE,
    frequency_hz: 200,
    amplitude_pct: 20,
    phase_deg: 0,
    ramp_ms: 50,
  };
  const validPending = transport.sendCommand(OPCODE.SET_MOTOR, {
    motor_index: 1,
    params: validParams,
  });
  const assertion = assert.rejects(validPending, (err) => {
    assert.ok(err instanceof ble.BleTransportError);
    assert.equal(err.kind, 'protocol');
    assert.equal(err.code, ERR_OUT_OF_RANGE);
    assert.equal(err.codeName, 'ERR_OUT_OF_RANGE');
    assert.equal(err.opcode, OPCODE.SET_MOTOR);
    assert.equal(err.seq, 1);
    return true;
  });
  await flush();
  assert.equal(characteristic.writes.length, 1);
  feedFrame(
    transport,
    p.encodeResponseFrame(1, OPCODE.SET_MOTOR, ERR_OUT_OF_RANGE),
  );
  await assertion;
  assert.equal(characteristic.writes.length, 1);

  const described = describeError(new p.ProtocolError(ERR_OUT_OF_RANGE, 'range'));
  assert.equal(described.code, ERR_OUT_OF_RANGE);
  assert.equal(described.codeName, 'ERR_OUT_OF_RANGE');
  assert.equal(described.codeLabel, '0x04');
  assert.equal(described.message, PROTOCOL_ERROR_MESSAGES[ERR_OUT_OF_RANGE]);
  assert.match(
    formatErrorForDisplay({ code: ERR_OUT_OF_RANGE, codeName: 'ERR_OUT_OF_RANGE' }),
    /ERR_OUT_OF_RANGE \(0x04\)/,
  );
  assert.match(described.message, /range/i);
});

test('STATUS notification chunks reassemble (duplicate retransmit ignored) and decode', async () => {
  const statuses = [];
  const { transport } = makeTransport({
    options: {
      onStatus: (status, frame) => statuses.push({ status, frame }),
    },
  });
  const chunks = p.splitChunks(N1_FRAME);
  assert.equal(chunks.length, 3);
  transport.handleNotificationChunk(chunks[0]);
  transport.handleNotificationChunk(chunks[1]);
  transport.handleNotificationChunk(chunks[1]); // duplicate retransmit
  assert.equal(statuses.length, 0);
  transport.handleNotificationChunk(chunks[2]);
  assert.equal(statuses.length, 1);
  assert.equal(statuses[0].frame.seq, 0);
  assert.equal(statuses[0].frame.opcode, OPCODE.STATUS_NOTIFY);
  assert.deepEqual(statuses[0].status, STATUS_AFTER_F4);
});

test('out-of-order TX chunks surface ERR_CHUNK_ORDER and recover for the next frame', async () => {
  const errors = [];
  const statuses = [];
  const { transport } = makeTransport({
    options: {
      onError: (err) => errors.push(err),
      onStatus: (status) => statuses.push(status),
    },
  });
  const chunks = p.splitChunks(N1_FRAME);
  transport.handleNotificationChunk(chunks[0]);
  transport.handleNotificationChunk(chunks[2]);
  assert.equal(errors.length, 1);
  assert.ok(errors[0] instanceof p.ProtocolError);
  assert.equal(errors[0].code, ERR_CHUNK_ORDER);
  assert.equal(errors[0].codeName, 'ERR_CHUNK_ORDER');

  // Assembler reset; a full notification now decodes cleanly.
  for (const chunk of chunks) transport.handleNotificationChunk(chunk);
  assert.equal(statuses.length, 1);
  assert.deepEqual(statuses[0], STATUS_AFTER_F4);
});

test('notification interleaved with a pending response does not disturb response matching', async () => {
  const statuses = [];
  const { transport, characteristic } = makeTransport({
    options: { onStatus: (status) => statuses.push(status) },
  });
  const pending = transport.sendCommand(OPCODE.PING);
  await flush();
  feedFrame(transport, N1_FRAME);
  assert.equal(statuses.length, 1);
  feedFrame(transport, PING_RESPONSE);
  const decoded = await pending;
  assert.equal(decoded.value.uptime_ms, 123456);
  assert.equal(characteristic.writes.length, 1);
});

test('command queue is serialized and bounded', async () => {
  const { transport, characteristic } = makeTransport({
    options: { maxQueueLength: 1 },
  });
  const first = transport.sendCommand(OPCODE.PING);
  await flush();
  assert.equal(characteristic.writes.length, 1);
  const second = transport.sendCommand(OPCODE.GET_STATUS);
  const third = transport.sendCommand(OPCODE.PING);
  await assert.rejects(third, (err) => {
    assert.ok(err instanceof ble.BleTransportError);
    assert.equal(err.kind, 'queue-full');
    return true;
  });

  feedFrame(transport, PING_RESPONSE);
  await first;
  await flush();
  assert.equal(characteristic.writes.length, 2);

  const statusResp = p.encodeResponseFrame(2, OPCODE.GET_STATUS, ERR_OK, STATUS_AFTER_F4);
  feedFrame(transport, statusResp);
  const decoded = await second;
  assert.deepEqual(decoded.value, STATUS_AFTER_F4);
});

test('heartbeat cadence stays strictly inside the device lease timeout', () => {
  assert.equal(ble.heartbeatIntervalForLease(3000), 1000);
  assert.equal(ble.heartbeatIntervalForLease(1500), 500);
  assert.equal(ble.heartbeatIntervalForLease(600), 200);
  assert.equal(ble.heartbeatIntervalForLease(30000), 1000);
  for (const lease of [3000, 1500, 600, 30000]) {
    assert.ok(ble.heartbeatIntervalForLease(lease) < lease);
  }
  assert.equal(
    ble.heartbeatIntervalForLease(3000),
    p.HEARTBEAT_RECOMMENDED_MS,
  );
  assert.throws(() => ble.heartbeatIntervalForLease(0), RangeError);
});

test('heartbeat sends PING on cadence, skips while busy, and stops cleanly', async () => {
  // Keep the response timeout longer than the heartbeat tick so advancing to
  // the 1000 ms heartbeat does not also time out the in-flight GET_STATUS.
  const { transport, characteristic, timers } = makeTransport({
    options: { responseTimeoutMs: 1500 },
  });
  const interval = transport.startHeartbeat(3000);
  assert.equal(interval, 1000);
  assert.equal(transport.heartbeatIntervalMs, 1000);

  timers.advance(999);
  await flush();
  assert.equal(characteristic.writes.length, 0);

  timers.advance(1);
  await flush();
  assert.equal(characteristic.writes.length, 1);
  assert.equal(hexStr(characteristic.writes[0]), hexStr(p.splitChunks(p.encodeCommandFrame(1, OPCODE.PING))[0]));
  feedFrame(
    transport,
    p.encodeResponseFrame(1, OPCODE.PING, ERR_OK, { uptime_ms: 1000 }),
  );
  await flush();
  assert.equal(transport.hasActiveCommand, false);

  // A user command in flight suppresses a heartbeat tick; the next heartbeat
  // is scheduled after that command completes.
  const statusPending = transport.sendCommand(OPCODE.GET_STATUS);
  await flush();
  assert.equal(characteristic.writes.length, 2);
  timers.advance(1000);
  await flush();
  assert.equal(characteristic.writes.length, 2);
  feedFrame(transport, p.encodeResponseFrame(2, OPCODE.GET_STATUS, ERR_OK, STATUS_AFTER_F4));
  await statusPending;
  assert.equal(transport.hasActiveCommand, false);

  // The GET_STATUS completion rescheduled the 1000 ms heartbeat timer.
  timers.advance(999);
  await flush();
  assert.equal(characteristic.writes.length, 2);
  timers.advance(1);
  await flush();
  assert.equal(characteristic.writes.length, 3); // heartbeat PING seq 3
  assert.equal(hexStr(characteristic.writes[2]), hexStr(p.splitChunks(p.encodeCommandFrame(3, OPCODE.PING))[0]));
  feedFrame(
    transport,
    p.encodeResponseFrame(3, OPCODE.PING, ERR_OK, { uptime_ms: 2000 }),
  );
  await flush();

  transport.stopHeartbeat();
  timers.advance(5000);
  await flush();
  assert.equal(characteristic.writes.length, 3);
  assert.equal(timers.pendingCount(), 0);
});

test('disconnect aborts active and queued commands, stops heartbeat, and rejects later sends', async () => {
  const errors = [];
  const { transport, characteristic, timers } = makeTransport({
    options: { onError: (err) => errors.push(err) },
  });
  transport.startHeartbeat(3000);
  timers.advance(1000);
  await flush();
  assert.equal(characteristic.writes.length, 1);
  const active = transport.sendCommand(OPCODE.GET_STATUS);
  // Active job is the heartbeat PING; GET_STATUS sits in the queue.
  const queued = transport.sendCommand(OPCODE.PING);
  const activeAssertion = assert.rejects(active, (err) => {
    assert.equal(err.kind, 'disconnected');
    return true;
  });
  const queuedAssertion = assert.rejects(queued, (err) => {
    assert.equal(err.kind, 'disconnected');
    return true;
  });

  transport.handleDisconnected();
  await flush();
  // The heartbeat PING was active; its rejection is observed by heartbeat and
  // not emitted as an error callback.
  await activeAssertion;
  await queuedAssertion;
  assert.equal(errors.length, 0);
  assert.equal(transport.isDisconnected, true);
  assert.equal(timers.pendingCount(), 0);
  assert.equal(transport.hasActiveCommand, false);

  await assert.rejects(transport.sendCommand(OPCODE.PING), (err) => {
    assert.equal(err.kind, 'disconnected');
    return true;
  });
  timers.advance(5000);
  await flush();
  assert.equal(characteristic.writes.length, 1);
});

test('disconnect rejects an in-flight command promise directly', async () => {
  const { transport, characteristic, timers } = makeTransport();
  const pending = transport.sendCommand(OPCODE.PING);
  await flush();
  assert.equal(characteristic.writes.length, 1);
  const assertion = assert.rejects(pending, (err) => {
    assert.ok(err instanceof ble.BleTransportError);
    assert.equal(err.kind, 'disconnected');
    return true;
  });
  transport.handleDisconnected();
  await assertion;
  assert.equal(timers.pendingCount(), 0);
});

function makeFakeWebBluetooth({ cancel = false, emitOnDisconnect = true } = {}) {
  const calls = {
    requestDevice: [],
    connect: 0,
    getPrimaryService: [],
    getCharacteristic: [],
    startNotifications: 0,
    gattDisconnect: 0,
  };
  const writes = [];
  const deviceListeners = new Map();
  const txListeners = new Map();
  let startNotificationsCalled = false;

  const rx = {
    async writeValueWithResponse(data) {
      writes.push(Uint8Array.from(data));
    },
    async writeValueWithoutResponse() {
      throw new Error('Write Without Response should not be used');
    },
  };

  const tx = {
    value: null,
    async startNotifications() {
      calls.startNotifications += 1;
      startNotificationsCalled = true;
    },
    addEventListener(type, fn) {
      if (!txListeners.has(type)) txListeners.set(type, new Set());
      txListeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      if (txListeners.has(type)) txListeners.get(type).delete(fn);
    },
    emitValue(bytes) {
      this.value = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
      for (const fn of Array.from(txListeners.get('characteristicvaluechanged') ?? [])) {
        fn({ target: this });
      }
    },
  };

  const service = {
    async getCharacteristic(uuid) {
      calls.getCharacteristic.push(uuid);
      if (uuid === COMMAND_RX_UUID) return rx;
      if (uuid === STATUS_TX_UUID) return tx;
      throw new Error(`unexpected characteristic ${uuid}`);
    },
  };

  const server = {
    async getPrimaryService(uuid) {
      calls.getPrimaryService.push(uuid);
      if (uuid === SERVICE_UUID) return service;
      throw new Error(`unexpected service ${uuid}`);
    },
  };

  const gatt = {
    connected: false,
    async connect() {
      calls.connect += 1;
      this.connected = true;
      return server;
    },
    disconnect() {
      calls.gattDisconnect += 1;
      this.connected = false;
      if (emitOnDisconnect) emitDevice('gattserverdisconnected');
    },
  };

  function emitDevice(type) {
    for (const fn of Array.from(deviceListeners.get(type) ?? [])) {
      fn({ target: device });
    }
  }

  const device = {
    name: 'BlueWave',
    gatt,
    addEventListener(type, fn) {
      if (!deviceListeners.has(type)) deviceListeners.set(type, new Set());
      deviceListeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      if (deviceListeners.has(type)) deviceListeners.get(type).delete(fn);
    },
  };

  const bluetooth = {
    calls,
    async requestDevice(options) {
      calls.requestDevice.push(options);
      if (cancel) {
        const err = new Error('User cancelled the requestDevice() chooser.');
        err.name = 'NotFoundError';
        throw err;
      }
      return device;
    },
  };

  return {
    bluetooth,
    device,
    tx,
    rx,
    writes,
    calls,
    get startNotificationsCalled() {
      return startNotificationsCalled;
    },
    emitDevice,
  };
}

test('connectBlueWave filters by service UUID, subscribes, and wires notifications', async () => {
  const fake = makeFakeWebBluetooth();
  const timers = makeManualTimers();
  const statuses = [];
  const errors = [];
  let disconnectCount = 0;
  const session = await ble.connectBlueWave(fake.bluetooth, {
    autoHeartbeat: false,
    onStatus: (status) => statuses.push(status),
    onError: (err) => errors.push(err),
    onDisconnected: () => {
      disconnectCount += 1;
    },
    transportOptions: {
      now: timers.now,
      setTimeout: timers.setTimeout,
      clearTimeout: timers.clearTimeout,
    },
  });

  assert.deepEqual(fake.calls.requestDevice, [
    { filters: [{ services: [SERVICE_UUID] }] },
  ]);
  assert.equal(fake.calls.connect, 1);
  assert.deepEqual(fake.calls.getPrimaryService, [SERVICE_UUID]);
  assert.deepEqual(fake.calls.getCharacteristic, [
    COMMAND_RX_UUID,
    STATUS_TX_UUID,
  ]);
  assert.equal(fake.calls.startNotifications, 1);
  assert.equal(fake.startNotificationsCalled, true);
  assert.equal(session.connected, true);

  const pending = session.transport.sendCommand(OPCODE.PING);
  await flush();
  assert.equal(fake.writes.length, 1);
  assert.equal(
    hexStr(fake.writes[0]),
    '00 00 01 01 01 00 01 00 01 4f 81',
  );
  fake.tx.emitValue(p.splitChunks(PING_RESPONSE)[0]);
  const response = await pending;
  assert.equal(response.value.uptime_ms, 123456);

  fake.tx.emitValue(p.splitChunks(N1_FRAME)[0]);
  fake.tx.emitValue(p.splitChunks(N1_FRAME)[1]);
  fake.tx.emitValue(p.splitChunks(N1_FRAME)[2]);
  assert.equal(statuses.length, 1);
  assert.deepEqual(statuses[0], STATUS_AFTER_F4);
  assert.equal(errors.length, 0);

  fake.emitDevice('gattserverdisconnected');
  assert.equal(disconnectCount, 1);
  assert.equal(session.connected, false);
  assert.equal(session.transport.isDisconnected, true);

  // Duplicate disconnect notifications/cleanup do not call onDisconnected twice.
  fake.emitDevice('gattserverdisconnected');
  await session.disconnect();
  assert.equal(disconnectCount, 1);
  assert.equal(timers.pendingCount(), 0);
});

test('connectBlueWave disconnect() calls gatt.disconnect even without an event', async () => {
  const fake = makeFakeWebBluetooth({ emitOnDisconnect: false });
  let disconnectCount = 0;
  const session = await ble.connectBlueWave(fake.bluetooth, {
    autoHeartbeat: false,
    onDisconnected: () => {
      disconnectCount += 1;
    },
  });
  await session.disconnect();
  assert.equal(fake.calls.gattDisconnect, 1);
  assert.equal(disconnectCount, 1);
  assert.equal(session.connected, false);
  assert.equal(session.transport.isDisconnected, true);
});

test('connectBlueWave maps cancellation and unsupported contexts to typed errors', async () => {
  const cancelledFake = makeFakeWebBluetooth({ cancel: true });
  await assert.rejects(
    ble.connectBlueWave(cancelledFake.bluetooth),
    (err) => {
      assert.ok(err instanceof ble.BleTransportError);
      assert.equal(err.kind, 'cancelled');
      return true;
    },
  );

  await assert.rejects(
    ble.connectBlueWave({
      navigatorObj: { bluetooth: null },
      isSecureContext: true,
    }),
    (err) => {
      assert.ok(err instanceof ble.BleTransportError);
      assert.equal(err.kind, 'unsupported');
      return true;
    },
  );

  await assert.rejects(
    ble.connectBlueWave({
      navigatorObj: { bluetooth: { requestDevice: async () => null } },
      isSecureContext: false,
    }),
    (err) => {
      assert.ok(err instanceof ble.BleTransportError);
      assert.equal(err.kind, 'insecure-context');
      return true;
    },
  );
});

test('page state store holds connection/device-info state and notifies subscribers', () => {
  const store = createAppStore({ environment: { ok: true } });
  assert.equal(store.getState().connection, 'disconnected');
  assert.equal(INITIAL_APP_STATE.status, null);
  const seen = [];
  const unsubscribe = store.subscribe((state) => seen.push(state.connection));
  store.setState({ connection: 'connected', deviceName: 'BlueWave' });
  store.setState({ connection: 'disconnected' });
  unsubscribe();
  store.setState({ connection: 'connecting' });
  assert.deepEqual(seen, ['connected', 'disconnected']);
  assert.equal(store.getState().deviceName, 'BlueWave');

  const plain = createStore({ count: 1 });
  plain.setState({ count: 2 });
  assert.equal(plain.getState().count, 2);
  assert.throws(() => plain.subscribe('nope'), TypeError);
});

function makeFakeAppDocument({
  isSecureContext = true,
  navigatorObj = {},
  withPanel = false,
} = {}) {
  const ids = [
    'environment-notice',
    'connect-button',
    'disconnect-button',
    'connection-status',
    'connection-notice',
    'error-message',
    'device-name',
    'firmware-version',
    'protocol-version',
    'fitted-motors',
    'amplitude-ceiling',
    'frequency-range',
    'ramp-range',
    'lease-timeout',
    'sequence-limit',
    'device-mode',
    'lease-remaining',
    'device-error-code',
  ];
  const elements = new Map();
  if (withPanel) {
    ids.push('motor-panels', 'motor-panel-template');
  }
  for (const id of ids) {
    if (withPanel && id === 'motor-panels') {
      elements.set(id, createFakeContainer());
      continue;
    }
    if (withPanel && id === 'motor-panel-template') {
      elements.set(id, createFakeTemplate());
      continue;
    }
    const listeners = new Map();
    elements.set(id, {
      id,
      textContent: '',
      hidden: false,
      disabled: false,
      dataset: {},
      attrs: {},
      setAttribute(name, value) {
        this.attrs[name] = String(value);
      },
      addEventListener(type, fn) {
        if (!listeners.has(type)) listeners.set(type, new Set());
        listeners.get(type).add(fn);
      },
      removeEventListener(type, fn) {
        listeners.get(type)?.delete(fn);
      },
      dispatch(type, event = {}) {
        for (const fn of [...(listeners.get(type) ?? [])]) {
          fn({ target: this, ...event });
        }
      },
    });
  }
  return {
    doc: {
      defaultView: { isSecureContext, navigator: navigatorObj },
      getElementById(id) {
        return elements.get(id) ?? null;
      },
    },
    elements,
  };
}

function wireAutoResponder(fake, responseFor) {
  const assembler = new p.ChunkAssembler();
  fake.rx.writeValueWithResponse = async (data) => {
    const frame = assembler.feed(data);
    if (!frame) return;
    const command = p.decodeCommandFrame(frame);
    const response = responseFor(command);
    if (!response) return;
    for (const chunk of p.splitChunks(response)) fake.tx.emitValue(chunk);
  };
}

test('initApp gates Connect on secure context and Web Bluetooth support', () => {
  const unsupported = makeFakeAppDocument({
    isSecureContext: true,
    navigatorObj: {},
  });
  const unsupportedApp = initApp(unsupported.doc);
  assert.equal(unsupported.elements.get('connect-button').disabled, true);
  assert.equal(
    unsupported.elements.get('environment-notice').dataset.state,
    'blocked',
  );
  assert.match(
    unsupported.elements.get('environment-notice').textContent,
    /Web Bluetooth/,
  );
  unsupported.elements.get('connect-button').dispatch('click');
  assert.equal(unsupportedApp.store.getState().connection, 'disconnected');
  assert.equal(unsupportedApp.store.getState().error, null);

  let requestCalls = 0;
  const insecure = makeFakeAppDocument({
    isSecureContext: false,
    navigatorObj: {
      bluetooth: {
        async requestDevice() {
          requestCalls += 1;
          return null;
        },
      },
    },
  });
  initApp(insecure.doc);
  assert.equal(insecure.elements.get('connect-button').disabled, true);
  assert.match(
    insecure.elements.get('environment-notice').textContent,
    /HTTPS|localhost/,
  );
  insecure.elements.get('connect-button').dispatch('click');
  assert.equal(requestCalls, 0);
});

test('initApp connects on click, loads INFO/GET_STATUS, applies notifications and renders errors', async () => {
  const fake = makeFakeWebBluetooth();
  wireAutoResponder(fake, (command) => {
    switch (command.opcode) {
      case OPCODE.INFO:
        return p.encodeResponseFrame(
          command.seq,
          command.opcode,
          ERR_OK,
          INFO_FIXTURE,
        );
      case OPCODE.GET_STATUS:
        return p.encodeResponseFrame(
          command.seq,
          command.opcode,
          ERR_OK,
          STATUS_AFTER_F4,
        );
      case OPCODE.PING:
        return p.encodeResponseFrame(command.seq, command.opcode, ERR_OK, {
          uptime_ms: 123456,
        });
      case OPCODE.LIST_PRESETS:
        return p.encodeResponseFrame(command.seq, command.opcode, ERR_OK, {
          count: 0,
          autoplay_enabled: 0,
          autoplay_name: '',
          names: [],
        });
      default:
        return p.encodeResponseFrame(
          command.seq,
          command.opcode,
          p.ERR_NOT_READY,
        );
    }
  });

  const { doc, elements } = makeFakeAppDocument({
    isSecureContext: true,
    navigatorObj: { bluetooth: fake.bluetooth },
  });
  const app = initApp(doc);
  assert.equal(elements.get('connect-button').disabled, false);
  assert.equal(fake.calls.requestDevice.length, 0);

  elements.get('connect-button').dispatch('click');
  await flush();

  assert.equal(fake.calls.requestDevice.length, 1);
  assert.deepEqual(fake.calls.requestDevice[0], {
    filters: [{ services: [SERVICE_UUID] }],
  });
  assert.equal(fake.startNotificationsCalled, true);
  const state = app.store.getState();
  assert.equal(state.connection, 'connected');
  assert.deepEqual(state.deviceInfo, INFO_FIXTURE);
  assert.deepEqual(state.status, STATUS_AFTER_F4);
  assert.equal(
    elements.get('frequency-range').textContent,
    '20–250 Hz UI tactile range (device reports 20–1000 Hz)',
  );
  // The store keeps the 3-motor model and renders defaults from GET_STATUS.
  assert.equal(state.motors.length, 3);
  assert.equal(state.motors[0].waveform, WAVEFORM.SINE);
  assert.equal(state.motors[0].frequency_hz, 200);
  assert.equal(state.motors[0].amplitude_pct, 20);
  assert.equal(state.motors[1].waveform, WAVEFORM.OFF);
  assert.equal(state.motors[2].waveform, WAVEFORM.OFF);
  assert.equal(elements.get('device-name').textContent, 'BlueWave');
  assert.equal(elements.get('firmware-version').textContent, '0.1.0');
  assert.equal(elements.get('device-mode').textContent, 'Live');
  assert.equal(elements.get('lease-timeout').textContent, '3000 ms');
  assert.equal(elements.get('error-message').hidden, true);

  const updatedStatus = {
    ...STATUS_AFTER_F4,
    mode: MODE.IDLE,
    lease_remaining_ms: 2500,
  };
  for (const chunk of p.splitChunks(
    p.encodeStatusNotificationFrame(1, updatedStatus),
  )) {
    fake.tx.emitValue(chunk);
  }
  assert.equal(app.store.getState().status.mode, MODE.IDLE);
  assert.equal(elements.get('device-mode').textContent, 'Idle');
  assert.equal(elements.get('lease-remaining').textContent, '2500 ms');

  // Out-of-order notification chunk surfaces a typed protocol error in the page.
  fake.tx.emitValue(Uint8Array.of(18, 0, 1));
  assert.equal(elements.get('error-message').hidden, false);
  assert.match(elements.get('error-message').textContent, /ERR_CHUNK_ORDER/);

  elements.get('disconnect-button').dispatch('click');
  await flush();
  assert.equal(fake.calls.gattDisconnect, 1);
  assert.equal(app.store.getState().connection, 'disconnected');
  // Disconnect clears device/status but preserves the last motor values.
  assert.equal(app.store.getState().deviceInfo, null);
  assert.equal(app.store.getState().status, null);
  assert.equal(app.store.getState().motors.length, 3);
  assert.equal(app.store.getState().motors[0].waveform, WAVEFORM.SINE);
  assert.equal(app.store.getState().motors[0].frequency_hz, 200);
  assert.equal(app.store.getState().error, null);
  assert.equal(elements.get('error-message').hidden, true);
  assert.equal(elements.get('connection-status').textContent, 'Disconnected');
  assert.equal(elements.get('connection-notice').textContent, DISCONNECT_NOTE);
  assert.equal(elements.get('device-name').textContent, 'Not connected');
});

test('initApp keeps heartbeat running if INFO fails on a connected link', async () => {
  const fake = makeFakeWebBluetooth();
  wireAutoResponder(fake, (command) =>
    p.encodeResponseFrame(command.seq, command.opcode, p.ERR_NOT_READY),
  );
  const { doc, elements } = makeFakeAppDocument({
    isSecureContext: true,
    navigatorObj: { bluetooth: fake.bluetooth },
  });
  const app = initApp(doc);
  elements.get('connect-button').dispatch('click');
  await flush();

  assert.equal(app.store.getState().connection, 'connected');
  assert.equal(app.store.getState().deviceInfo, null);
  assert.ok(app.store.getState().error);
  const session = app.getSession();
  assert.ok(session);
  assert.equal(session.transport.heartbeatActive, true);
  assert.equal(elements.get('error-message').hidden, false);
  assert.match(elements.get('error-message').textContent, /ERR_NOT_READY/);

  await session.disconnect();
  await flush();
  assert.equal(app.getSession(), null);
  assert.equal(app.store.getState().connection, 'disconnected');
});



function waitMs(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function wireLiveResponder(fake, { shouldFailSetMotor = () => false } = {}) {
  const commands = [];
  wireAutoResponder(fake, (command) => {
    commands.push(command);
    switch (command.opcode) {
      case OPCODE.INFO:
        return p.encodeResponseFrame(
          command.seq,
          command.opcode,
          ERR_OK,
          INFO_FIXTURE,
        );
      case OPCODE.GET_STATUS:
        return p.encodeResponseFrame(
          command.seq,
          command.opcode,
          ERR_OK,
          STATUS_AFTER_F4,
        );
      case OPCODE.PING:
        return p.encodeResponseFrame(command.seq, command.opcode, ERR_OK, {
          uptime_ms: 1000,
        });
      case OPCODE.LIST_PRESETS:
        return p.encodeResponseFrame(command.seq, command.opcode, ERR_OK, {
          count: 0,
          autoplay_enabled: 0,
          autoplay_name: '',
          names: [],
        });
      case OPCODE.SET_MOTOR:
        return p.encodeResponseFrame(
          command.seq,
          command.opcode,
          shouldFailSetMotor(command) ? p.ERR_OUT_OF_RANGE : ERR_OK,
        );
      case OPCODE.SET_RUN:
        return p.encodeResponseFrame(command.seq, command.opcode, ERR_OK);
      default:
        return p.encodeResponseFrame(
          command.seq,
          command.opcode,
          p.ERR_NOT_READY,
        );
    }
  });
  return commands;
}

test('initApp mounts motor panel and wires waveform/slider events to SET_MOTOR and SET_RUN', async () => {
  const fake = makeFakeWebBluetooth();
  const commands = wireLiveResponder(fake);
  const { doc, elements } = makeFakeAppDocument({
    isSecureContext: true,
    navigatorObj: { bluetooth: fake.bluetooth },
    withPanel: true,
  });
  const app = initApp(doc);
  try {
    assert.ok(app.panel);
    assert.equal(app.panel.root.dataset.motorIndex, '0');
    elements.get('connect-button').dispatch('click');
    await flush();
    assert.equal(app.store.getState().connection, 'connected');
    assert.equal(
      app.panel.root.querySelector('[data-role="fieldset"]').disabled,
      false,
    );
    assert.deepEqual(
      commands.slice(0, 3).map((command) => command.opcode),
      [OPCODE.INFO, OPCODE.GET_STATUS, OPCODE.LIST_PRESETS],
    );

    const root = app.panel.root;
    const waveform = root.querySelector('[data-control="waveform"]');
    waveform.value = String(WAVEFORM.TRIANGLE);
    waveform.dispatch('change');
    await flush();
    const afterWaveform = commands
      .slice(3)
      .map((command) => command.opcode)
      .filter(
        (opcode) =>
          opcode !== OPCODE.GET_PATTERN && opcode !== OPCODE.GET_FEATURES,
      );
    assert.deepEqual(afterWaveform, [OPCODE.SET_MOTOR, OPCODE.SET_RUN]);
    const setMotor = commands.at(-2);
    assert.equal(setMotor.args.motor_index, 1);
    assert.equal(setMotor.args.params.waveform, WAVEFORM.TRIANGLE);
    const setRun = commands.at(-1);
    assert.equal(setRun.args.run, 1);
    assert.equal(setRun.args.ramp_ms, 50);

    const frequencyNumber = root.querySelector(
      '[data-field="frequency_hz"][data-kind="number"]',
    );
    const beforeSlider = commands.length;
    frequencyNumber.value = '1500';
    frequencyNumber.dispatch('change');
    assert.equal(app.store.getState().motors[0].frequency_hz, 250);
    assert.equal(frequencyNumber.value, '250');
    await waitMs(70);
    await flush();
    assert.equal(commands.length, beforeSlider + 1);
    assert.equal(commands.at(-1).opcode, OPCODE.SET_MOTOR);
    assert.equal(commands.at(-1).args.params.frequency_hz, 250);
  } finally {
    const session = app.getSession();
    if (session) await session.disconnect();
    await flush();
  }
  assert.equal(app.panel.root.querySelector('[data-role="fieldset"]').disabled, true);
  assert.equal(app.store.getState().error, null);
});

test('failed live update rolls back the panel motor and reports the device error', async () => {
  const fake = makeFakeWebBluetooth();
  let rejectNext = true;
  const commands = wireLiveResponder(fake, {
    shouldFailSetMotor: () => {
      const fail = rejectNext;
      rejectNext = false;
      return fail;
    },
  });
  const { doc, elements } = makeFakeAppDocument({
    isSecureContext: true,
    navigatorObj: { bluetooth: fake.bluetooth },
    withPanel: true,
  });
  const app = initApp(doc);
  try {
    elements.get('connect-button').dispatch('click');
    await flush();
    assert.equal(app.store.getState().motors[0].frequency_hz, 200);
    const root = app.panel.root;
    const frequencyNumber = root.querySelector(
      '[data-field="frequency_hz"][data-kind="number"]',
    );

    // Rejected SET_MOTOR: optimistic 240 is rolled back to confirmed 200.
    frequencyNumber.value = '240';
    frequencyNumber.dispatch('input');
    await flush();
    assert.equal(app.store.getState().motors[0].frequency_hz, 200);
    assert.equal(frequencyNumber.value, '200');
    assert.equal(app.store.getState().error.code, p.ERR_OUT_OF_RANGE);
    assert.equal(app.store.getState().error.codeName, 'ERR_OUT_OF_RANGE');
    assert.equal(elements.get('error-message').hidden, false);
    assert.match(
      elements.get('error-message').textContent,
      /ERR_OUT_OF_RANGE/,
    );

    // Accepted SET_MOTOR clears the error and advances confirmed state.
    frequencyNumber.value = '220';
    frequencyNumber.dispatch('change');
    assert.equal(app.store.getState().motors[0].frequency_hz, 220);
    await waitMs(70);
    await flush();
    assert.equal(app.store.getState().motors[0].frequency_hz, 220);
    assert.equal(frequencyNumber.value, '220');
    assert.equal(app.store.getState().error, null);
    assert.equal(elements.get('error-message').hidden, true);

    // A later failure rolls back to the newly confirmed 220, not the initial 200.
    rejectNext = true;
    frequencyNumber.value = '230';
    frequencyNumber.dispatch('change');
    await waitMs(70);
    await flush();
    assert.equal(app.store.getState().motors[0].frequency_hz, 220);
    assert.equal(frequencyNumber.value, '220');
    assert.equal(app.store.getState().error.code, p.ERR_OUT_OF_RANGE);
    assert.ok(commands.some((command) => command.opcode === OPCODE.SET_MOTOR));
  } finally {
    const session = app.getSession();
    if (session) await session.disconnect();
    await flush();
  }
});
