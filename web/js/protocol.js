/**
 * BlueWave protocol v1 codec (docs/protocol.md).
 *
 * Zero-dependency ES2020 module. It runs unchanged in the browser and in Node's
 * built-in test runner; it imports nothing, uses no DOM or Web Bluetooth APIs,
 * and allocates only while encoding/decoding messages, never in callers' loops.
 *
 * All multi-byte integers are little-endian. Argument validation rejects
 * out-of-range values, unknown enum values, reserved bits/fields and malformed
 * frames with a ProtocolError carrying a numeric protocol error code.
 */

// ---------------------------------------------------------------------------
// Constants (docs/protocol.md §2, §3, §5, §6, §7, §8)
// ---------------------------------------------------------------------------

export const PROTOCOL_VERSION = 1;

export const DEVICE_NAME = 'BlueWave';
export const SERVICE_UUID = 'b1e0a7c4-3d2f-4e8a-9c61-5f0d2b8e7a00';
export const COMMAND_RX_UUID = 'b1e0a7c4-3d2f-4e8a-9c61-5f0d2b8e7a01';
export const STATUS_TX_UUID = 'b1e0a7c4-3d2f-4e8a-9c61-5f0d2b8e7a02';

export const FRAME_TYPE = Object.freeze({
  COMMAND: 0x01,
  RESPONSE: 0x02,
  NOTIFICATION: 0x03,
});

export const FRAME_HEADER_LEN = 6;
export const CRC16_LEN = 2;
export const FRAME_OVERHEAD = FRAME_HEADER_LEN + CRC16_LEN; // 8
export const MAX_FRAME_LEN = 512;
export const MAX_PAYLOAD_LEN = 504;
export const ATT_SAFE_PAYLOAD = 20;
export const CHUNK_OFFSET_LEN = 2;
export const CHUNK_DATA_MAX = 18;
export const CHUNK_DATA_MIN = 1;
export const CHUNK_MIN_LEN = CHUNK_OFFSET_LEN + CHUNK_DATA_MIN; // 3
export const CHUNK_MAX_LEN = CHUNK_OFFSET_LEN + CHUNK_DATA_MAX; // 20
export const MAX_CHUNKS_PER_FRAME = 29;
export const CHUNK_TIMEOUT_MS = 1000;

export const SAMPLE_RATE_HZ = 16000;
export const FREQ_MIN_HZ = 20;
export const FREQ_MAX_HZ_DEFAULT = 1000;
export const AMPLITUDE_MAX_PCT = 100;
export const AMPLITUDE_CEILING_DEFAULT_PCT = 10;
export const PHASE_MAX_DEG = 360;
export const RAMP_MIN_MS = 20;
export const RAMP_MAX_MS = 5000;
export const STEP_MIN_MS = 1;
export const STEP_MAX_MS = 65535;
export const MAX_SEQUENCE_STEPS = 128;
export const MAX_STEPS_PER_APPEND = 8;
export const MAX_PRESETS = 16;
export const MAX_PRESET_NAME_LEN = 24;
export const LEASE_TIMEOUT_MS = 3000;
export const HEARTBEAT_RECOMMENDED_MS = 1000;
export const SILENCE_RAMP_MS = 300;
export const STATUS_MIN_INTERVAL_MS = 100;
export const SEQ_PROGRESS_INTERVAL_MS = 500;

export const MOTOR_COUNT = 3;
export const MOTOR_PARAMS_LEN = 8;
export const SEQUENCE_STEP_LEN = 26;
export const DEVICE_INFO_LEN = 42;
export const STATUS_LEN = 44;
export const SEQUENCE_STATUS_LEN = 16;
export const PATTERN_PARAMS_LEN = 26;
export const RANDOM_PARAMS_LEN = 26;
export const PATTERN_STATUS_LEN = 28;
export const FEATURES_LEN = 4;
export const MAX_PRESET_LIST_LEN = 427;
export const PRESET_BLOB_MAGIC = Object.freeze([0x42, 0x57, 0x50, 0x31]); // "BWP1"
export const PRESET_BLOB_VERSION = 1;
export const PRESET_BLOB_HEADER_LEN = 36;
export const PRESET_BLOB_OVERHEAD = 38; // header 36 + CRC 2
export const MAX_PRESET_BLOB_LEN =
  PRESET_BLOB_OVERHEAD + MAX_SEQUENCE_STEPS * SEQUENCE_STEP_LEN; // 3366

export const WAVEFORM = Object.freeze({
  OFF: 0,
  SINE: 1,
  TRIANGLE: 2,
  PULSE: 3,
});

export const MODE = Object.freeze({
  IDLE: 0,
  LIVE: 1,
  SEQUENCE: 2,
  STOPPED: 3,
});

export const LOOP_MODE = Object.freeze({
  ONCE: 0,
  REPEAT: 1,
  FOREVER: 2,
});

export const PATTERN_KIND = Object.freeze({
  GATE: 1,
  PING: 2,
  SWELL: 3,
  BEAT: 4,
  RANDOM: 5,
});

export const PATTERN_KIND_MASK = Object.freeze({
  GATE: 0x01,
  PING: 0x02,
  SWELL: 0x04,
  BEAT: 0x08,
});

export const WAVEFORM_MASK = Object.freeze({
  SINE: 0x01,
  TRIANGLE: 0x02,
  PULSE: 0x04,
});

export const ENVELOPE_MASK = Object.freeze({
  SINE: 0x01,
  TRIANGLE: 0x02,
  RAMP: 0x04,
});

export const FEATURE_FLAG = Object.freeze({
  RANDOM_PATTERN: 0x01,
});

export const FEATURE_RANDOM_PATTERN = 0x01;

export const PATTERN_ENV_SHAPE = Object.freeze({
  SINE: 0,
  TRIANGLE: 1,
  RAMP: 2,
});

export const PATTERN_FLAG = Object.freeze({
  DOUBLE_TAP: 0x01,
});

export const PATTERN_RATE_GATE_MIN_MHZ = 1000;
export const PATTERN_RATE_GATE_MAX_MHZ = 50000;
export const PATTERN_RATE_PING_MIN_MHZ = 100;
export const PATTERN_RATE_PING_MAX_MHZ = 20000;
export const PATTERN_RATE_SWELL_MIN_MHZ = 50;
export const PATTERN_RATE_SWELL_MAX_MHZ = 20000;
export const PATTERN_DUTY_MIN_PCT = 5;
export const PATTERN_DUTY_MAX_PCT = 95;
export const PATTERN_EDGE_MIN_MS = 1;
export const PATTERN_ENV_MAX_MS = 5000;

export const STATUS_FLAG = Object.freeze({
  RUN_LATCH: 0x01,
  MUTE: 0x02,
  AUTOPLAY_ENABLED: 0x04,
  LEASE_ACTIVE: 0x08,
});

export const OPCODE = Object.freeze({
  PING: 0x01,
  INFO: 0x02,
  GET_STATUS: 0x03,
  SET_MOTOR: 0x10,
  SET_RUN: 0x11,
  SET_GLOBAL: 0x12,
  ALL_STOP: 0x13,
  SET_PATTERN: 0x14,
  PATTERN_OFF: 0x15,
  GET_PATTERN: 0x16,
  GET_FEATURES: 0x17,
  SEQ_CLEAR: 0x20,
  SEQ_APPEND: 0x21,
  SEQ_COMMIT: 0x22,
  SEQ_START: 0x23,
  SEQ_STOP: 0x24,
  SEQ_STATUS: 0x25,
  SAVE_PRESET: 0x30,
  LOAD_PRESET: 0x31,
  DELETE_PRESET: 0x32,
  LIST_PRESETS: 0x33,
  SET_AUTOPLAY: 0x34,
  STATUS_NOTIFY: 0x70,
});

export const ERR_OK = 0x00;
export const ERR_BAD_FRAME = 0x01;
export const ERR_UNSUPPORTED_VERSION = 0x02;
export const ERR_UNKNOWN_OPCODE = 0x03;
export const ERR_OUT_OF_RANGE = 0x04;
export const ERR_BAD_ARGUMENT = 0x05;
export const ERR_INVALID_STATE = 0x06;
export const ERR_SEQUENCE_CHUNK = 0x07;
export const ERR_SEQUENCE_INVALID = 0x08;
export const ERR_SEQUENCE_TOO_LARGE = 0x09;
export const ERR_NOT_READY = 0x0a;
export const ERR_PRESET_NOT_FOUND = 0x0b;
export const ERR_PRESET_INVALID = 0x0c;
export const ERR_STORAGE_FULL = 0x0d;
export const ERR_STORAGE_IO = 0x0e;
export const ERR_FRAME_TOO_LARGE = 0x0f;
export const ERR_CHUNK_ORDER = 0x10;
export const ERR_BUSY = 0x11;

export const ERROR_CODE = Object.freeze({
  OK: ERR_OK,
  BAD_FRAME: ERR_BAD_FRAME,
  UNSUPPORTED_VERSION: ERR_UNSUPPORTED_VERSION,
  UNKNOWN_OPCODE: ERR_UNKNOWN_OPCODE,
  OUT_OF_RANGE: ERR_OUT_OF_RANGE,
  BAD_ARGUMENT: ERR_BAD_ARGUMENT,
  INVALID_STATE: ERR_INVALID_STATE,
  SEQUENCE_CHUNK: ERR_SEQUENCE_CHUNK,
  SEQUENCE_INVALID: ERR_SEQUENCE_INVALID,
  SEQUENCE_TOO_LARGE: ERR_SEQUENCE_TOO_LARGE,
  NOT_READY: ERR_NOT_READY,
  PRESET_NOT_FOUND: ERR_PRESET_NOT_FOUND,
  PRESET_INVALID: ERR_PRESET_INVALID,
  STORAGE_FULL: ERR_STORAGE_FULL,
  STORAGE_IO: ERR_STORAGE_IO,
  FRAME_TOO_LARGE: ERR_FRAME_TOO_LARGE,
  CHUNK_ORDER: ERR_CHUNK_ORDER,
  BUSY: ERR_BUSY,
});

export const ERROR_NAME_BY_CODE = Object.freeze({
  [ERR_OK]: 'OK',
  [ERR_BAD_FRAME]: 'ERR_BAD_FRAME',
  [ERR_UNSUPPORTED_VERSION]: 'ERR_UNSUPPORTED_VERSION',
  [ERR_UNKNOWN_OPCODE]: 'ERR_UNKNOWN_OPCODE',
  [ERR_OUT_OF_RANGE]: 'ERR_OUT_OF_RANGE',
  [ERR_BAD_ARGUMENT]: 'ERR_BAD_ARGUMENT',
  [ERR_INVALID_STATE]: 'ERR_INVALID_STATE',
  [ERR_SEQUENCE_CHUNK]: 'ERR_SEQUENCE_CHUNK',
  [ERR_SEQUENCE_INVALID]: 'ERR_SEQUENCE_INVALID',
  [ERR_SEQUENCE_TOO_LARGE]: 'ERR_SEQUENCE_TOO_LARGE',
  [ERR_NOT_READY]: 'ERR_NOT_READY',
  [ERR_PRESET_NOT_FOUND]: 'ERR_PRESET_NOT_FOUND',
  [ERR_PRESET_INVALID]: 'ERR_PRESET_INVALID',
  [ERR_STORAGE_FULL]: 'ERR_STORAGE_FULL',
  [ERR_STORAGE_IO]: 'ERR_STORAGE_IO',
  [ERR_FRAME_TOO_LARGE]: 'ERR_FRAME_TOO_LARGE',
  [ERR_CHUNK_ORDER]: 'ERR_CHUNK_ORDER',
  [ERR_BUSY]: 'ERR_BUSY',
});

export const DEFAULT_MOTOR_PARAMS = Object.freeze({
  waveform: WAVEFORM.OFF,
  frequency_hz: 200,
  amplitude_pct: 0,
  phase_deg: 0,
  ramp_ms: 50,
});

const COMMAND_OPCODES = new Set(Object.values(OPCODE).filter((op) => op !== OPCODE.STATUS_NOTIFY));

/** @param {number} code @returns {string} */
export function errorCodeName(code) {
  return ERROR_NAME_BY_CODE[code] ?? 'UNKNOWN';
}

/** Typed codec error carrying a protocol result code. */
export class ProtocolError extends Error {
  /**
   * @param {number} code Protocol error code (0x00..0x11).
   * @param {string} message Human-readable detail.
   * @param {object} [details] Extra metadata (field, seq, opcode, reason, cause).
   */
  constructor(code, message, details = {}) {
    super(message);
    this.name = 'ProtocolError';
    this.code = code;
    this.codeName = errorCodeName(code);
    for (const [key, value] of Object.entries(details)) {
      if (value !== undefined) this[key] = value;
    }
  }
}

// ---------------------------------------------------------------------------
// Low-level helpers
// ---------------------------------------------------------------------------

function fail(code, message, details) {
  throw new ProtocolError(code, message, details);
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function assertObject(value, label) {
  if (!isPlainObject(value)) {
    fail(ERR_BAD_ARGUMENT, `${label} must be an object`, { field: label });
  }
  return value;
}

function requireField(obj, key, label = 'arguments') {
  assertObject(obj, label);
  if (!Object.prototype.hasOwnProperty.call(obj, key) || obj[key] === undefined) {
    fail(ERR_BAD_ARGUMENT, `${label}.${key} is required`, { field: key });
  }
  return obj[key];
}

function assertIntRange(value, min, max, field, code = ERR_OUT_OF_RANGE, context = '') {
  if (!Number.isInteger(value) || value < min || value > max) {
    const where = context ? `${context}: ` : '';
    fail(code, `${where}${field} must be an integer in ${min}..${max}`, { field });
  }
  return value;
}

function uintField(obj, key, bits, label = 'argument') {
  const value = requireField(obj, key, label);
  return assertIntRange(value, 0, bits === 32 ? 0xffffffff : (2 ** bits) - 1, key);
}

function enumField(obj, key, allowed, label = 'argument') {
  const value = requireField(obj, key, label);
  if (!Number.isInteger(value) || !allowed.includes(value)) {
    fail(ERR_OUT_OF_RANGE, `${label}.${key} must be one of ${allowed.join(', ')}`, {
      field: key,
    });
  }
  return value;
}

function readU16(bytes, offset) {
  return bytes[offset] | (bytes[offset + 1] << 8);
}

function readU32(bytes, offset) {
  return (
    (bytes[offset] |
      (bytes[offset + 1] << 8) |
      (bytes[offset + 2] << 16) |
      (bytes[offset + 3] << 24)) >>>
    0
  );
}

function writeU16(bytes, offset, value) {
  bytes[offset] = value & 0xff;
  bytes[offset + 1] = (value >>> 8) & 0xff;
}

function writeU32(bytes, offset, value) {
  bytes[offset] = value & 0xff;
  bytes[offset + 1] = (value >>> 8) & 0xff;
  bytes[offset + 2] = (value >>> 16) & 0xff;
  bytes[offset + 3] = (value >>> 24) & 0xff;
}

function bytesOf(input, code, label = 'bytes') {
  if (input instanceof Uint8Array) return input;
  if (input instanceof ArrayBuffer) return new Uint8Array(input);
  if (ArrayBuffer.isView(input)) {
    return new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
  }
  if (Array.isArray(input)) {
    const out = new Uint8Array(input.length);
    for (let i = 0; i < input.length; i++) {
      const value = input[i];
      if (!Number.isInteger(value) || value < 0 || value > 255) {
        fail(code, `${label}[${i}] must be a byte 0..255`, { field: label });
      }
      out[i] = value;
    }
    return out;
  }
  fail(code, `${label} must be a byte array, ArrayBuffer or DataView`, { field: label });
}

function copyBytes(input, code, label = 'bytes') {
  return bytesOf(input, code, label).slice();
}

function bytesEqual(a, b) {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

function requireLength(bytes, expected, label, code = ERR_BAD_ARGUMENT) {
  if (bytes.length !== expected) {
    fail(code, `${label} must be ${expected} bytes, got ${bytes.length}`, {
      field: label,
      expected,
      actual: bytes.length,
    });
  }
}

// ---------------------------------------------------------------------------
// CRC-16/CCITT-FALSE and framing (§3, §4.2)
// ---------------------------------------------------------------------------

/**
 * CRC-16/CCITT-FALSE: poly 0x1021, init 0xFFFF, no reflection, xorout 0.
 * Check value for ASCII "123456789" is 0x29B1.
 * @param {Uint8Array|ArrayBuffer|ArrayBufferView|number[]} input
 * @returns {number}
 */
export function crc16CcittFalse(input) {
  const bytes = bytesOf(input, ERR_BAD_ARGUMENT, 'crc input');
  let crc = 0xffff;
  for (let i = 0; i < bytes.length; i++) {
    crc ^= bytes[i] << 8;
    for (let bit = 0; bit < 8; bit++) {
      crc = (crc & 0x8000) !== 0 ? ((crc << 1) ^ 0x1021) : (crc << 1);
      crc &= 0xffff;
    }
  }
  return crc & 0xffff;
}

export const crc16 = crc16CcittFalse;

/**
 * Encode a complete frame: version/type/seq/payload_len/CRC-16.
 * @param {{version?: number, type: number, seq: number, payload: Uint8Array|number[]}} frame
 * @returns {Uint8Array}
 */
export function encodeFrame(frame) {
  assertObject(frame, 'frame');
  const version = frame.version === undefined ? PROTOCOL_VERSION : frame.version;
  if (version !== PROTOCOL_VERSION) {
    fail(
      ERR_UNSUPPORTED_VERSION,
      `frame version must be ${PROTOCOL_VERSION}, got ${version}`,
      { field: 'version' },
    );
  }
  const type = frame.type;
  if (!Number.isInteger(type) || !Object.values(FRAME_TYPE).includes(type)) {
    fail(ERR_BAD_FRAME, `frame type ${String(type)} is reserved/invalid`, { field: 'type' });
  }
  const seq = requireField(frame, 'seq', 'frame');
  assertIntRange(seq, 0, 0xffff, 'seq', ERR_OUT_OF_RANGE, 'frame');
  const payload =
    frame.payload === undefined
      ? new Uint8Array(0)
      : copyBytes(frame.payload, ERR_BAD_ARGUMENT, 'frame.payload');
  if (payload.length < 1) {
    fail(ERR_BAD_FRAME, 'frame payload must contain at least the opcode byte', {
      field: 'payload',
    });
  }
  if (payload.length > MAX_PAYLOAD_LEN) {
    fail(
      ERR_FRAME_TOO_LARGE,
      `payload length ${payload.length} exceeds ${MAX_PAYLOAD_LEN}`,
      { field: 'payload' },
    );
  }
  const out = new Uint8Array(FRAME_OVERHEAD + payload.length);
  out[0] = version;
  out[1] = type;
  writeU16(out, 2, seq);
  writeU16(out, 4, payload.length);
  out.set(payload, FRAME_HEADER_LEN);
  const crc = crc16CcittFalse(out.subarray(0, out.length - CRC16_LEN));
  writeU16(out, out.length - CRC16_LEN, crc);
  return out;
}

/**
 * Decode and validate a complete frame.
 * Frame-level rejection order follows docs/protocol.md §4.3:
 * version → type → payload_len → actual length → CRC.
 * @param {Uint8Array|ArrayBuffer|ArrayBufferView|number[]} input
 * @returns {{version:number,type:number,seq:number,payload_len:number,payload:Uint8Array,crc16:number}}
 */
export function decodeFrame(input) {
  const bytes = bytesOf(input, ERR_BAD_FRAME, 'frame');
  if (bytes.length < FRAME_HEADER_LEN) {
    fail(ERR_BAD_FRAME, `frame header truncated (${bytes.length} bytes)`, {
      reason: 'truncated',
    });
  }
  const version = bytes[0];
  if (version !== PROTOCOL_VERSION) {
    fail(
      ERR_UNSUPPORTED_VERSION,
      `unsupported frame version ${version}`,
      { reason: 'version' },
    );
  }
  const type = bytes[1];
  if (!Object.values(FRAME_TYPE).includes(type)) {
    fail(ERR_BAD_FRAME, `reserved/invalid frame type 0x${type.toString(16)}`, {
      reason: 'type',
    });
  }
  const seq = readU16(bytes, 2);
  const payloadLen = readU16(bytes, 4);
  if (payloadLen > MAX_PAYLOAD_LEN) {
    fail(
      ERR_FRAME_TOO_LARGE,
      `declared payload length ${payloadLen} exceeds ${MAX_PAYLOAD_LEN}`,
      { reason: 'payload_len' },
    );
  }
  const expected = FRAME_OVERHEAD + payloadLen;
  if (bytes.length !== expected) {
    fail(
      ERR_BAD_FRAME,
      bytes.length < expected
        ? `frame truncated: expected ${expected} bytes, got ${bytes.length}`
        : `frame has ${bytes.length - expected} trailing byte(s)`,
      { reason: bytes.length < expected ? 'truncated' : 'trailing' },
    );
  }
  const storedCrc = readU16(bytes, expected - CRC16_LEN);
  const computedCrc = crc16CcittFalse(bytes.subarray(0, expected - CRC16_LEN));
  if (storedCrc !== computedCrc) {
    fail(
      ERR_BAD_FRAME,
      `CRC mismatch: frame has 0x${storedCrc.toString(16).padStart(4, '0')}, ` +
        `computed 0x${computedCrc.toString(16).padStart(4, '0')}`,
      { reason: 'crc' },
    );
  }
  if (payloadLen < 1) {
    fail(ERR_BAD_FRAME, 'frame payload is empty (no opcode byte)', {
      reason: 'payload',
    });
  }
  return {
    version,
    type,
    seq,
    payload_len: payloadLen,
    payload: bytes.slice(FRAME_HEADER_LEN, FRAME_HEADER_LEN + payloadLen),
    crc16: storedCrc,
  };
}

// ---------------------------------------------------------------------------
// Chunking and reassembly (§4.1)
// ---------------------------------------------------------------------------

/**
 * Split a complete frame into GATT-safe chunk envelopes
 * ([offset u16 LE][1..18 data bytes], total 3..20 bytes).
 * @param {Uint8Array|ArrayBuffer|ArrayBufferView|number[]} frame
 * @param {number} [chunkDataMax=18] 1..18 data bytes per chunk (sender default 18)
 * @returns {Uint8Array[]}
 */
export function splitChunks(frame, chunkDataMax = CHUNK_DATA_MAX) {
  const bytes = bytesOf(frame, ERR_BAD_ARGUMENT, 'frame');
  if (bytes.length < 1) {
    fail(ERR_BAD_ARGUMENT, 'cannot chunk an empty frame');
  }
  if (bytes.length > MAX_FRAME_LEN) {
    fail(ERR_FRAME_TOO_LARGE, `frame length ${bytes.length} exceeds ${MAX_FRAME_LEN}`);
  }
  assertIntRange(chunkDataMax, CHUNK_DATA_MIN, CHUNK_DATA_MAX, 'chunkDataMax');
  const chunks = [];
  for (let offset = 0; offset < bytes.length; offset += chunkDataMax) {
    const size = Math.min(chunkDataMax, bytes.length - offset);
    const chunk = new Uint8Array(CHUNK_OFFSET_LEN + size);
    writeU16(chunk, 0, offset);
    chunk.set(bytes.subarray(offset, offset + size), CHUNK_OFFSET_LEN);
    chunks.push(chunk);
  }
  return chunks;
}

/**
 * Stateful chunk reassembler matching docs/protocol.md §4.1:
 * - offset 0 starts a new frame;
 * - exact duplicate of the last accepted chunk is ignored silently;
 * - gaps/overlaps/wrong bytes throw ERR_CHUNK_ORDER and clear partial;
 * - chunks extending past 512 or declaring payload_len > 504 throw
 *   ERR_FRAME_TOO_LARGE and clear partial;
 * - a partial frame times out after CHUNK_TIMEOUT_MS of inactivity when
 *   explicit timestamps are supplied.
 */
export class ChunkAssembler {
  constructor() {
    this.reset();
  }

  /** Discard any partial frame and duplicate history. */
  reset() {
    this._buffer = new Uint8Array(0);
    this._lastOffset = -1;
    this._lastData = null;
    this._lastAt = null;
  }

  /** Number of frame bytes reassembled so far. */
  get partialLength() {
    return this._buffer.length;
  }

  /** True when a partial frame is being assembled. */
  get hasPartial() {
    return this._buffer.length > 0;
  }

  _meta() {
    const meta = {};
    if (this._buffer.length >= 2 && this._buffer.length >= FRAME_HEADER_LEN) {
      meta.seq = readU16(this._buffer, 2);
    }
    if (this._buffer.length >= FRAME_HEADER_LEN + 1) {
      meta.opcode = this._buffer[FRAME_HEADER_LEN];
    }
    return meta;
  }

  _failAndReset(code, message, extra = {}) {
    const details = { ...this._meta(), ...extra };
    this.reset();
    fail(code, message, details);
  }

  /**
   * Drop a timed-out partial frame. Returns true if a partial was dropped.
   * @param {number} nowMs Monotonic client timestamp in ms.
   */
  expire(nowMs) {
    if (typeof nowMs !== 'number' || !Number.isFinite(nowMs)) {
      fail(ERR_BAD_ARGUMENT, 'nowMs must be a finite number', { field: 'nowMs' });
    }
    if (
      this._buffer.length > 0 &&
      this._lastAt !== null &&
      nowMs - this._lastAt > CHUNK_TIMEOUT_MS
    ) {
      this.reset();
      return true;
    }
    return false;
  }

  /**
   * Feed one chunk envelope.
   * @param {Uint8Array|ArrayBuffer|ArrayBufferView|number[]} chunk
   * @param {number} [nowMs] Optional monotonic timestamp for timeout handling.
   * @returns {Uint8Array|null} Complete frame bytes when the last chunk arrives,
   *   otherwise null.
   */
  feed(chunk, nowMs) {
    const bytes = bytesOf(chunk, ERR_BAD_FRAME, 'chunk');
    if (bytes.length < CHUNK_MIN_LEN || bytes.length > CHUNK_MAX_LEN) {
      this._failAndReset(
        ERR_BAD_FRAME,
        `chunk length must be ${CHUNK_MIN_LEN}..${CHUNK_MAX_LEN} bytes, got ${bytes.length}`,
      );
    }
    if (nowMs !== undefined) {
      if (typeof nowMs !== 'number' || !Number.isFinite(nowMs)) {
        fail(ERR_BAD_ARGUMENT, 'nowMs must be a finite number', { field: 'nowMs' });
      }
      this.expire(nowMs);
    }

    const offset = readU16(bytes, 0);
    const data = bytes.subarray(CHUNK_OFFSET_LEN);

    if (offset === 0) {
      this.reset();
      this._buffer = data.slice();
      this._lastOffset = 0;
      this._lastData = data.slice();
      if (nowMs !== undefined) this._lastAt = nowMs;
      return this._afterAppend();
    }

    // Duplicate retransmit of the immediately preceding accepted chunk.
    if (
      this._buffer.length > 0 &&
      this._lastOffset === offset &&
      this._lastData !== null &&
      bytesEqual(this._lastData, data)
    ) {
      return null;
    }

    if (this._buffer.length === 0 || offset !== this._buffer.length) {
      this._failAndReset(
        ERR_CHUNK_ORDER,
        `chunk offset ${offset} does not match expected offset ${this._buffer.length}`,
      );
    }

    if (this._buffer.length + data.length > MAX_FRAME_LEN) {
      this._failAndReset(
        ERR_FRAME_TOO_LARGE,
        `chunk would extend frame past ${MAX_FRAME_LEN} bytes`,
      );
    }

    const merged = new Uint8Array(this._buffer.length + data.length);
    merged.set(this._buffer, 0);
    merged.set(data, this._buffer.length);
    this._buffer = merged;
    this._lastOffset = offset;
    this._lastData = data.slice();
    if (nowMs !== undefined) this._lastAt = nowMs;
    return this._afterAppend();
  }

  _afterAppend() {
    if (this._buffer.length >= FRAME_HEADER_LEN) {
      const payloadLen = readU16(this._buffer, 4);
      if (payloadLen > MAX_PAYLOAD_LEN) {
        this._failAndReset(
          ERR_FRAME_TOO_LARGE,
          `header declares payload_len ${payloadLen} > ${MAX_PAYLOAD_LEN}`,
        );
      }
      const expected = FRAME_OVERHEAD + payloadLen;
      if (this._buffer.length > expected) {
        this._failAndReset(
          ERR_BAD_FRAME,
          `chunk data exceeds declared frame length ${expected}`,
        );
      }
      if (this._buffer.length === expected) {
        const frame = this._buffer.slice();
        this.reset();
        return frame;
      }
    }
    return null;
  }
}

/**
 * Convenience one-shot reassembly. Returns null if the chunks do not complete a
 * frame; throws ProtocolError on ordering/size errors.
 * @param {Iterable<Uint8Array|number[]>} chunks
 * @returns {Uint8Array|null}
 */
export function reassembleChunks(chunks) {
  const assembler = new ChunkAssembler();
  let frame = null;
  for (const chunk of chunks) {
    const result = assembler.feed(chunk);
    if (result !== null) {
      if (frame !== null) {
        fail(ERR_BAD_ARGUMENT, 'multiple complete frames supplied');
      }
      frame = result;
    }
  }
  return frame;
}

// ---------------------------------------------------------------------------
// MotorParams and sequence steps (§5.1, §7.3.1)
// ---------------------------------------------------------------------------

function maxFrequencyOption(options) {
  if (options === undefined || options === null) return FREQ_MAX_HZ_DEFAULT;
  assertObject(options, 'options');
  if (options.maxFrequencyHz === undefined) return FREQ_MAX_HZ_DEFAULT;
  return assertIntRange(
    options.maxFrequencyHz,
    FREQ_MIN_HZ,
    0xffff,
    'maxFrequencyHz',
    ERR_BAD_ARGUMENT,
    'options',
  );
}

function rampValue(value, field = 'ramp_ms') {
  assertIntRange(value, 0, RAMP_MAX_MS, field);
  return Math.max(value, RAMP_MIN_MS);
}

function validateName(name, field = 'name', maxLength = MAX_PRESET_NAME_LEN) {
  if (typeof name !== 'string') {
    fail(ERR_BAD_ARGUMENT, `${field} must be a string`, { field });
  }
  if (name.length < 1 || name.length > maxLength) {
    fail(
      ERR_BAD_ARGUMENT,
      `${field} length must be 1..${maxLength}, got ${name.length}`,
      { field },
    );
  }
  const bytes = new Uint8Array(name.length);
  for (let i = 0; i < name.length; i++) {
    const code = name.charCodeAt(i);
    if (code < 0x20 || code > 0x7e) {
      fail(
        ERR_BAD_ARGUMENT,
        `${field} must contain printable ASCII 0x20..0x7E only`,
        { field },
      );
    }
    bytes[i] = code;
  }
  return { name, bytes };
}

/**
 * Validate a preset name (1..maxLength printable ASCII 0x20..0x7E bytes,
 * case-sensitive, no NUL) per docs/protocol.md §7.4. The caller may pass the
 * device-reported `maxNameLength` (`DeviceInfo.max_preset_name_len`).
 * @param {unknown} name
 * @param {{maxNameLength?: number}} [options]
 * @returns {{name: string, bytes: Uint8Array, length: number}}
 */
export function validatePresetName(name, options = {}) {
  let maxLength = MAX_PRESET_NAME_LEN;
  if (options !== undefined && options !== null) {
    assertObject(options, 'options');
    if (options.maxNameLength !== undefined) {
      maxLength = assertIntRange(
        options.maxNameLength,
        0,
        MAX_PRESET_NAME_LEN,
        'maxNameLength',
        ERR_BAD_ARGUMENT,
        'options',
      );
    }
  }
  if (typeof name !== 'string') {
    fail(ERR_BAD_ARGUMENT, 'name must be a string', { field: 'name' });
  }
  if (maxLength < 1) {
    fail(ERR_BAD_ARGUMENT, 'preset names are not supported by this device', {
      field: 'max_preset_name_len',
    });
  }
  const validated = validateName(name, 'name', maxLength);
  return { name: validated.name, bytes: validated.bytes, length: validated.bytes.length };
}

function decodeNameBytes(bytes, offset, length, options = {}) {
  const { field = 'name', code = ERR_BAD_ARGUMENT } = options;
  if (length < 1 || length > MAX_PRESET_NAME_LEN) {
    fail(
      code,
      `${field} length must be 1..${MAX_PRESET_NAME_LEN}, got ${length}`,
      { field },
    );
  }
  let name = '';
  for (let i = 0; i < length; i++) {
    const c = bytes[offset + i];
    if (c < 0x20 || c > 0x7e) {
      fail(code, `${field} must contain printable ASCII 0x20..0x7E only`, {
        field,
      });
    }
    name += String.fromCharCode(c);
  }
  return name;
}

function encodeFixedAscii(value, maxLen, field, code = ERR_BAD_ARGUMENT) {
  if (typeof value !== 'string') {
    fail(code, `${field} must be a string`, { field });
  }
  if (value.length < 1 || value.length > maxLen) {
    fail(code, `${field} length must be 1..${maxLen}, got ${value.length}`, {
      field,
    });
  }
  const bytes = new Uint8Array(maxLen);
  for (let i = 0; i < value.length; i++) {
    const c = value.charCodeAt(i);
    if (c < 0x20 || c > 0x7e) {
      fail(code, `${field} must contain printable ASCII 0x20..0x7E only`, {
        field,
      });
    }
    bytes[i] = c;
  }
  return bytes;
}

function decodeFixedAscii(bytes, offset, maxLen, field, code = ERR_BAD_FRAME) {
  let end = maxLen;
  for (let i = 0; i < maxLen; i++) {
    if (bytes[offset + i] === 0) {
      end = i;
      break;
    }
  }
  for (let i = end; i < maxLen; i++) {
    if (bytes[offset + i] !== 0) {
      fail(code, `${field} has non-zero bytes after NUL padding`, { field });
    }
  }
  if (end < 1 || end > maxLen) {
    fail(code, `${field} length must be 1..${maxLen}`, { field });
  }
  let value = '';
  for (let i = 0; i < end; i++) {
    const c = bytes[offset + i];
    if (c < 0x20 || c > 0x7e) {
      fail(code, `${field} must contain printable ASCII 0x20..0x7E only`, {
        field,
      });
    }
    value += String.fromCharCode(c);
  }
  return value;
}

/**
 * Validate and canonicalise a MotorParams object:
 * - waveform 0..3; frequency 0 or 20..maxFrequencyHz (default 1000);
 * - amplitude 0..100; phase 0..360 (360 normalises to 0);
 * - ramp 0..5000 (values below 20 clamp to 20);
 * - frequency 0 forces waveform 0 and frequency 0.
 * @param {object} params
 * @param {{maxFrequencyHz?: number}} [options]
 * @returns {{waveform:number,frequency_hz:number,amplitude_pct:number,phase_deg:number,ramp_ms:number}}
 */
export function normalizeMotorParams(params, options = {}) {
  assertObject(params, 'MotorParams');
  const maxFrequencyHz = maxFrequencyOption(options);
  const waveformRaw = uintField(params, 'waveform', 8, 'MotorParams');
  const frequencyRaw = uintField(params, 'frequency_hz', 16, 'MotorParams');
  const amplitude = uintField(params, 'amplitude_pct', 8, 'MotorParams');
  const phaseRaw = uintField(params, 'phase_deg', 16, 'MotorParams');
  const rampRaw = uintField(params, 'ramp_ms', 16, 'MotorParams');

  if (waveformRaw > WAVEFORM.PULSE) {
    fail(ERR_OUT_OF_RANGE, `MotorParams.waveform ${waveformRaw} is reserved/invalid`, {
      field: 'waveform',
    });
  }
  if (
    frequencyRaw !== 0 &&
    (frequencyRaw < FREQ_MIN_HZ || frequencyRaw > maxFrequencyHz)
  ) {
    fail(
      ERR_OUT_OF_RANGE,
      `MotorParams.frequency_hz must be 0 or ${FREQ_MIN_HZ}..${maxFrequencyHz}`,
      { field: 'frequency_hz' },
    );
  }
  if (amplitude > AMPLITUDE_MAX_PCT) {
    fail(ERR_OUT_OF_RANGE, `MotorParams.amplitude_pct must be 0..100`, {
      field: 'amplitude_pct',
    });
  }
  if (phaseRaw > PHASE_MAX_DEG) {
    fail(ERR_OUT_OF_RANGE, `MotorParams.phase_deg must be 0..360`, {
      field: 'phase_deg',
    });
  }
  if (rampRaw > RAMP_MAX_MS) {
    fail(ERR_OUT_OF_RANGE, `MotorParams.ramp_ms must be 0..5000`, {
      field: 'ramp_ms',
    });
  }

  const frequency_hz = frequencyRaw === 0 ? 0 : frequencyRaw;
  const waveform = frequency_hz === 0 ? WAVEFORM.OFF : waveformRaw;
  return {
    waveform,
    frequency_hz,
    amplitude_pct: amplitude,
    phase_deg: phaseRaw === PHASE_MAX_DEG ? 0 : phaseRaw,
    ramp_ms: Math.max(rampRaw, RAMP_MIN_MS),
  };
}

/** Encode MotorParams to 8 bytes. */
export function encodeMotorParams(params, options = {}) {
  const p = normalizeMotorParams(params, options);
  const out = new Uint8Array(MOTOR_PARAMS_LEN);
  out[0] = p.waveform;
  writeU16(out, 1, p.frequency_hz);
  out[3] = p.amplitude_pct;
  writeU16(out, 4, p.phase_deg);
  writeU16(out, 6, p.ramp_ms);
  return out;
}

/** Decode 8-byte MotorParams, returning the normalised stored values. */
export function decodeMotorParams(input, options = {}) {
  const bytes = bytesOf(input, ERR_BAD_FRAME, 'MotorParams');
  requireLength(bytes, MOTOR_PARAMS_LEN, 'MotorParams');
  return normalizeMotorParams(
    {
      waveform: bytes[0],
      frequency_hz: readU16(bytes, 1),
      amplitude_pct: bytes[3],
      phase_deg: readU16(bytes, 4),
      ramp_ms: readU16(bytes, 6),
    },
    options,
  );
}

/**
 * Validate and canonicalise a sequence step:
 * { duration_ms: 1..65535, motors: [MotorParams, MotorParams, MotorParams] }.
 */
export function normalizeSequenceStep(step, options = {}) {
  assertObject(step, 'sequence step');
  const duration_ms = uintField(step, 'duration_ms', 16, 'sequence step');
  if (duration_ms < STEP_MIN_MS) {
    fail(ERR_OUT_OF_RANGE, `sequence step duration_ms must be 1..65535`, {
      field: 'duration_ms',
    });
  }
  const motors = requireField(step, 'motors', 'sequence step');
  if (!Array.isArray(motors) || motors.length !== MOTOR_COUNT) {
    fail(ERR_BAD_ARGUMENT, `sequence step motors must be an array of 3`, {
      field: 'motors',
    });
  }
  return {
    duration_ms,
    motors: motors.map((m) => normalizeMotorParams(m, options)),
  };
}

/** Encode a sequence step to its 26-byte wire encoding. */
export function encodeSequenceStep(step, options = {}) {
  const s = normalizeSequenceStep(step, options);
  const out = new Uint8Array(SEQUENCE_STEP_LEN);
  writeU16(out, 0, s.duration_ms);
  for (let i = 0; i < MOTOR_COUNT; i++) {
    out.set(encodeMotorParams(s.motors[i], options), 2 + i * MOTOR_PARAMS_LEN);
  }
  return out;
}

/** Decode a 26-byte sequence step. */
export function decodeSequenceStep(input, options = {}) {
  const bytes = bytesOf(input, ERR_BAD_FRAME, 'sequence step');
  requireLength(bytes, SEQUENCE_STEP_LEN, 'sequence step');
  const duration_ms = readU16(bytes, 0);
  const motors = [];
  for (let i = 0; i < MOTOR_COUNT; i++) {
    const start = 2 + i * MOTOR_PARAMS_LEN;
    motors.push(decodeMotorParams(bytes.subarray(start, start + MOTOR_PARAMS_LEN), options));
  }
  return normalizeSequenceStep({ duration_ms, motors }, options);
}

// ---------------------------------------------------------------------------
// DeviceInfo, Status, SequenceStatus, PresetList (§7)
// ---------------------------------------------------------------------------

function normalizeDeviceInfo(info) {
  assertObject(info, 'DeviceInfo');
  const protocol_version = uintField(info, 'protocol_version', 8, 'DeviceInfo');
  if (protocol_version !== PROTOCOL_VERSION) {
    fail(
      ERR_UNSUPPORTED_VERSION,
      `DeviceInfo.protocol_version must be ${PROTOCOL_VERSION}`,
      { field: 'protocol_version' },
    );
  }
  const fw_major = uintField(info, 'fw_major', 8, 'DeviceInfo');
  const fw_minor = uintField(info, 'fw_minor', 8, 'DeviceInfo');
  const fw_patch = uintField(info, 'fw_patch', 8, 'DeviceInfo');
  const nameValue = requireField(info, 'name', 'DeviceInfo');
  const nameBytes = encodeFixedAscii(nameValue, 16, 'name');
  const sample_rate_hz = uintField(info, 'sample_rate_hz', 32, 'DeviceInfo');
  const active_mask = uintField(info, 'active_mask', 8, 'DeviceInfo');
  if ((active_mask & ~0x07) !== 0) {
    fail(ERR_BAD_FRAME, 'DeviceInfo.active_mask reserved bits must be zero', {
      field: 'active_mask',
    });
  }
  const max_amplitude_pct = uintField(info, 'max_amplitude_pct', 8, 'DeviceInfo');
  if (max_amplitude_pct > AMPLITUDE_MAX_PCT) {
    fail(ERR_OUT_OF_RANGE, 'DeviceInfo.max_amplitude_pct must be 0..100', {
      field: 'max_amplitude_pct',
    });
  }
  const min_frequency_hz = uintField(info, 'min_frequency_hz', 16, 'DeviceInfo');
  const max_frequency_hz = uintField(info, 'max_frequency_hz', 16, 'DeviceInfo');
  if (min_frequency_hz < FREQ_MIN_HZ || max_frequency_hz < min_frequency_hz) {
    fail(
      ERR_OUT_OF_RANGE,
      `DeviceInfo frequency limits must satisfy ${FREQ_MIN_HZ} <= min <= max`,
      { field: 'max_frequency_hz' },
    );
  }
  const min_ramp_ms = uintField(info, 'min_ramp_ms', 16, 'DeviceInfo');
  const max_ramp_ms = uintField(info, 'max_ramp_ms', 16, 'DeviceInfo');
  if (
    min_ramp_ms < RAMP_MIN_MS ||
    max_ramp_ms > RAMP_MAX_MS ||
    max_ramp_ms < min_ramp_ms
  ) {
    fail(
      ERR_OUT_OF_RANGE,
      `DeviceInfo ramp limits must satisfy ${RAMP_MIN_MS} <= min <= max <= ${RAMP_MAX_MS}`,
      { field: 'max_ramp_ms' },
    );
  }
  const max_sequence_steps = uintField(info, 'max_sequence_steps', 16, 'DeviceInfo');
  if (max_sequence_steps < 1 || max_sequence_steps > MAX_SEQUENCE_STEPS) {
    fail(ERR_OUT_OF_RANGE, `DeviceInfo.max_sequence_steps must be 1..128`, {
      field: 'max_sequence_steps',
    });
  }
  const max_presets = uintField(info, 'max_presets', 8, 'DeviceInfo');
  if (max_presets > MAX_PRESETS) {
    fail(ERR_OUT_OF_RANGE, `DeviceInfo.max_presets must be 0..16`, {
      field: 'max_presets',
    });
  }
  const max_preset_name_len = uintField(info, 'max_preset_name_len', 8, 'DeviceInfo');
  if (max_preset_name_len > MAX_PRESET_NAME_LEN) {
    fail(ERR_OUT_OF_RANGE, `DeviceInfo.max_preset_name_len must be 0..24`, {
      field: 'max_preset_name_len',
    });
  }
  const lease_timeout_ms = uintField(info, 'lease_timeout_ms', 16, 'DeviceInfo');
  if (lease_timeout_ms < 1) {
    fail(ERR_OUT_OF_RANGE, `DeviceInfo.lease_timeout_ms must be 1..65535`, {
      field: 'lease_timeout_ms',
    });
  }
  const silence_ramp_ms = uintField(info, 'silence_ramp_ms', 16, 'DeviceInfo');
  if (silence_ramp_ms > 500) {
    fail(ERR_OUT_OF_RANGE, `DeviceInfo.silence_ramp_ms must be 0..500`, {
      field: 'silence_ramp_ms',
    });
  }
  return {
    protocol_version,
    fw_major,
    fw_minor,
    fw_patch,
    name: nameValue,
    sample_rate_hz,
    active_mask,
    max_amplitude_pct,
    min_frequency_hz,
    max_frequency_hz,
    min_ramp_ms,
    max_ramp_ms,
    max_sequence_steps,
    max_presets,
    max_preset_name_len,
    lease_timeout_ms,
    silence_ramp_ms,
  };
}

/** Encode DeviceInfo to 42 bytes. */
export function encodeDeviceInfo(info) {
  const d = normalizeDeviceInfo(info);
  const nameBytes = encodeFixedAscii(d.name, 16, 'name');
  const out = new Uint8Array(DEVICE_INFO_LEN);
  out[0] = d.protocol_version;
  out[1] = d.fw_major;
  out[2] = d.fw_minor;
  out[3] = d.fw_patch;
  out.set(nameBytes, 4);
  writeU32(out, 20, d.sample_rate_hz);
  out[24] = d.active_mask;
  out[25] = d.max_amplitude_pct;
  writeU16(out, 26, d.min_frequency_hz);
  writeU16(out, 28, d.max_frequency_hz);
  writeU16(out, 30, d.min_ramp_ms);
  writeU16(out, 32, d.max_ramp_ms);
  writeU16(out, 34, d.max_sequence_steps);
  out[36] = d.max_presets;
  out[37] = d.max_preset_name_len;
  writeU16(out, 38, d.lease_timeout_ms);
  writeU16(out, 40, d.silence_ramp_ms);
  return out;
}

/** Decode 42-byte DeviceInfo. */
export function decodeDeviceInfo(input) {
  const bytes = bytesOf(input, ERR_BAD_FRAME, 'DeviceInfo');
  requireLength(bytes, DEVICE_INFO_LEN, 'DeviceInfo');
  let name;
  try {
    name = decodeFixedAscii(bytes, 4, 16, 'name', ERR_BAD_FRAME);
  } catch (err) {
    if (err instanceof ProtocolError) throw err;
    throw new ProtocolError(ERR_BAD_FRAME, 'invalid DeviceInfo.name');
  }
  return normalizeDeviceInfo({
    protocol_version: bytes[0],
    fw_major: bytes[1],
    fw_minor: bytes[2],
    fw_patch: bytes[3],
    name,
    sample_rate_hz: readU32(bytes, 20),
    active_mask: bytes[24],
    max_amplitude_pct: bytes[25],
    min_frequency_hz: readU16(bytes, 26),
    max_frequency_hz: readU16(bytes, 28),
    min_ramp_ms: readU16(bytes, 30),
    max_ramp_ms: readU16(bytes, 32),
    max_sequence_steps: readU16(bytes, 34),
    max_presets: bytes[36],
    max_preset_name_len: bytes[37],
    lease_timeout_ms: readU16(bytes, 38),
    silence_ramp_ms: readU16(bytes, 40),
  });
}

function validateLoopFields(loop_mode, loop_count) {
  if (!Number.isInteger(loop_mode) || loop_mode < 0 || loop_mode > 2) {
    fail(ERR_OUT_OF_RANGE, 'loop_mode must be 0 (ONCE), 1 (REPEAT) or 2 (FOREVER)', {
      field: 'loop_mode',
    });
  }
  if (!Number.isInteger(loop_count) || loop_count < 0 || loop_count > 0xffff) {
    fail(ERR_OUT_OF_RANGE, 'loop_count must be an integer 0..65535', {
      field: 'loop_count',
    });
  }
  if (loop_mode === LOOP_MODE.REPEAT) {
    if (loop_count < 1) {
      fail(ERR_OUT_OF_RANGE, 'REPEAT loop_count must be 1..65535', {
        field: 'loop_count',
      });
    }
  } else if (loop_count !== 0) {
    fail(ERR_OUT_OF_RANGE, 'ONCE/FOREVER loop_count must be 0', {
      field: 'loop_count',
    });
  }
  return { loop_mode, loop_count };
}

function normalizeStatus(status, options = {}) {
  assertObject(status, 'Status');
  if (status.reserved !== undefined && status.reserved !== 0) {
    fail(ERR_BAD_FRAME, 'Status.reserved field must be zero', { field: 'reserved' });
  }
  const mode = uintField(status, 'mode', 8, 'Status');
  if (mode > MODE.STOPPED) {
    fail(ERR_OUT_OF_RANGE, `Status.mode ${mode} is reserved/invalid`, { field: 'mode' });
  }
  const flags = uintField(status, 'flags', 8, 'Status');
  if ((flags & 0xf0) !== 0) {
    fail(ERR_BAD_FRAME, 'Status.flags reserved bits 4..7 must be zero', {
      field: 'flags',
    });
  }
  const active_mask = uintField(status, 'active_mask', 8, 'Status');
  if ((active_mask & ~0x07) !== 0) {
    fail(ERR_BAD_FRAME, 'Status.active_mask reserved bits must be zero', {
      field: 'active_mask',
    });
  }
  const master_amplitude_pct = uintField(status, 'master_amplitude_pct', 8, 'Status');
  if (master_amplitude_pct > AMPLITUDE_MAX_PCT) {
    fail(ERR_OUT_OF_RANGE, 'Status.master_amplitude_pct must be 0..100', {
      field: 'master_amplitude_pct',
    });
  }
  const error_code = uintField(status, 'error_code', 8, 'Status');
  if (error_code > ERR_BUSY) {
    fail(ERR_OUT_OF_RANGE, `Status.error_code 0x${error_code.toString(16)} is reserved`, {
      field: 'error_code',
    });
  }
  const { loop_mode, loop_count } = validateLoopFields(
    uintField(status, 'seq_loop_mode', 8, 'Status'),
    uintField(status, 'seq_loop_count', 16, 'Status'),
  );
  const seq_step_count = uintField(status, 'seq_step_count', 16, 'Status');
  if (seq_step_count > MAX_SEQUENCE_STEPS) {
    fail(ERR_OUT_OF_RANGE, 'Status.seq_step_count must be 0..128', {
      field: 'seq_step_count',
    });
  }
  const seq_current_step = uintField(status, 'seq_current_step', 16, 'Status');
  if (seq_current_step !== 0xffff && seq_current_step > MAX_SEQUENCE_STEPS - 1) {
    fail(
      ERR_OUT_OF_RANGE,
      'Status.seq_current_step must be 0..127 or 0xFFFF',
      { field: 'seq_current_step' },
    );
  }
  if (seq_step_count === 0 && loop_mode !== LOOP_MODE.ONCE) {
    fail(ERR_OUT_OF_RANGE, 'Status.seq_loop_mode must be 0 when no active table', {
      field: 'seq_loop_mode',
    });
  }
  const seq_loops_completed = uintField(status, 'seq_loops_completed', 32, 'Status');
  const lease_remaining_ms = uintField(status, 'lease_remaining_ms', 16, 'Status');
  const motors = requireField(status, 'motors', 'Status');
  if (!Array.isArray(motors) || motors.length !== MOTOR_COUNT) {
    fail(ERR_BAD_ARGUMENT, 'Status.motors must be an array of 3', {
      field: 'motors',
    });
  }
  return {
    mode,
    flags,
    active_mask,
    master_amplitude_pct,
    error_code,
    seq_loop_mode: loop_mode,
    seq_loop_count: loop_count,
    seq_step_count,
    seq_current_step,
    seq_loops_completed,
    lease_remaining_ms,
    motors: motors.map((m) => normalizeMotorParams(m, options)),
  };
}

/** Encode Status to 44 bytes. */
export function encodeStatus(status, options = {}) {
  const s = normalizeStatus(status, options);
  const out = new Uint8Array(STATUS_LEN);
  out[0] = s.mode;
  out[1] = s.flags;
  out[2] = s.active_mask;
  out[3] = s.master_amplitude_pct;
  out[4] = s.error_code;
  out[5] = s.seq_loop_mode;
  writeU16(out, 6, s.seq_loop_count);
  writeU16(out, 8, s.seq_step_count);
  writeU16(out, 10, s.seq_current_step);
  writeU32(out, 12, s.seq_loops_completed);
  writeU16(out, 16, s.lease_remaining_ms);
  // bytes 18..19 are reserved zero
  for (let i = 0; i < MOTOR_COUNT; i++) {
    out.set(
      encodeMotorParams(s.motors[i], options),
      20 + i * MOTOR_PARAMS_LEN,
    );
  }
  return out;
}

/** Decode 44-byte Status. */
export function decodeStatus(input, options = {}) {
  const bytes = bytesOf(input, ERR_BAD_FRAME, 'Status');
  requireLength(bytes, STATUS_LEN, 'Status');
  if (readU16(bytes, 18) !== 0) {
    fail(ERR_BAD_FRAME, 'Status.reserved field must be zero', {
      field: 'reserved',
    });
  }
  const motors = [];
  for (let i = 0; i < MOTOR_COUNT; i++) {
    const start = 20 + i * MOTOR_PARAMS_LEN;
    motors.push(
      decodeMotorParams(bytes.subarray(start, start + MOTOR_PARAMS_LEN), options),
    );
  }
  return normalizeStatus(
    {
      mode: bytes[0],
      flags: bytes[1],
      active_mask: bytes[2],
      master_amplitude_pct: bytes[3],
      error_code: bytes[4],
      seq_loop_mode: bytes[5],
      seq_loop_count: readU16(bytes, 6),
      seq_step_count: readU16(bytes, 8),
      seq_current_step: readU16(bytes, 10),
      seq_loops_completed: readU32(bytes, 12),
      lease_remaining_ms: readU16(bytes, 16),
      motors,
    },
    options,
  );
}

function normalizeSequenceStatus(status) {
  assertObject(status, 'SequenceStatus');
  const play_state = uintField(status, 'play_state', 8, 'SequenceStatus');
  if (play_state > 1) {
    fail(ERR_OUT_OF_RANGE, 'SequenceStatus.play_state must be 0 or 1', {
      field: 'play_state',
    });
  }
  const { loop_mode, loop_count } = validateLoopFields(
    uintField(status, 'loop_mode', 8, 'SequenceStatus'),
    uintField(status, 'loop_count', 16, 'SequenceStatus'),
  );
  const staging_step_count = uintField(status, 'staging_step_count', 16, 'SequenceStatus');
  const active_step_count = uintField(status, 'active_step_count', 16, 'SequenceStatus');
  if (staging_step_count > MAX_SEQUENCE_STEPS) {
    fail(ERR_OUT_OF_RANGE, 'SequenceStatus.staging_step_count must be 0..128', {
      field: 'staging_step_count',
    });
  }
  if (active_step_count > MAX_SEQUENCE_STEPS) {
    fail(ERR_OUT_OF_RANGE, 'SequenceStatus.active_step_count must be 0..128', {
      field: 'active_step_count',
    });
  }
  const current_step = uintField(status, 'current_step', 16, 'SequenceStatus');
  if (current_step !== 0xffff && current_step > MAX_SEQUENCE_STEPS - 1) {
    fail(
      ERR_OUT_OF_RANGE,
      'SequenceStatus.current_step must be 0..127 or 0xFFFF',
      { field: 'current_step' },
    );
  }
  const step_elapsed_ms = uintField(status, 'step_elapsed_ms', 16, 'SequenceStatus');
  const loops_completed = uintField(status, 'loops_completed', 32, 'SequenceStatus');
  return {
    play_state,
    loop_mode,
    loop_count,
    staging_step_count,
    active_step_count,
    current_step,
    step_elapsed_ms,
    loops_completed,
  };
}

/** Encode SequenceStatus to 16 bytes. */
export function encodeSequenceStatus(status) {
  const s = normalizeSequenceStatus(status);
  const out = new Uint8Array(SEQUENCE_STATUS_LEN);
  out[0] = s.play_state;
  out[1] = s.loop_mode;
  writeU16(out, 2, s.loop_count);
  writeU16(out, 4, s.staging_step_count);
  writeU16(out, 6, s.active_step_count);
  writeU16(out, 8, s.current_step);
  writeU16(out, 10, s.step_elapsed_ms);
  writeU32(out, 12, s.loops_completed);
  return out;
}

/** Decode 16-byte SequenceStatus. */
export function decodeSequenceStatus(input) {
  const bytes = bytesOf(input, ERR_BAD_FRAME, 'SequenceStatus');
  requireLength(bytes, SEQUENCE_STATUS_LEN, 'SequenceStatus');
  return normalizeSequenceStatus({
    play_state: bytes[0],
    loop_mode: bytes[1],
    loop_count: readU16(bytes, 2),
    staging_step_count: readU16(bytes, 4),
    active_step_count: readU16(bytes, 6),
    current_step: readU16(bytes, 8),
    step_elapsed_ms: readU16(bytes, 10),
    loops_completed: readU32(bytes, 12),
  });
}

function normalizePresetList(list) {
  assertObject(list, 'preset list');
  const autoplay_enabled = uintField(list, 'autoplay_enabled', 8, 'preset list');
  if (autoplay_enabled > 1) {
    fail(ERR_OUT_OF_RANGE, 'preset list autoplay_enabled must be 0 or 1', {
      field: 'autoplay_enabled',
    });
  }
  const rawAutoplayName = list.autoplay_name === undefined ? '' : list.autoplay_name;
  if (typeof rawAutoplayName !== 'string') {
    fail(ERR_BAD_ARGUMENT, 'preset list autoplay_name must be a string', {
      field: 'autoplay_name',
    });
  }
  let autoplayName = '';
  let autoplayBytes = new Uint8Array(0);
  if (autoplay_enabled === 1) {
    const validated = validateName(rawAutoplayName, 'autoplay_name');
    autoplayName = validated.name;
    autoplayBytes = validated.bytes;
  } else if (rawAutoplayName.length !== 0) {
    fail(
      ERR_BAD_ARGUMENT,
      'preset list autoplay_name must be empty when autoplay_enabled is 0',
      { field: 'autoplay_name' },
    );
  }
  const namesInput = requireField(list, 'names', 'preset list');
  if (!Array.isArray(namesInput) || namesInput.length > MAX_PRESETS) {
    fail(ERR_BAD_ARGUMENT, 'preset list names must be an array of at most 16', {
      field: 'names',
    });
  }
  const names = namesInput.map((n, i) => validateName(n, `names[${i}]`).name);
  for (let i = 1; i < names.length; i++) {
    if (!(names[i - 1] < names[i])) {
      fail(
        ERR_BAD_ARGUMENT,
        'preset list names must be unique and sorted ascending by ASCII bytes',
        { field: 'names' },
      );
    }
  }
  if (list.count !== undefined) {
    const count = assertIntRange(list.count, 0, MAX_PRESETS, 'count', ERR_OUT_OF_RANGE, 'preset list');
    if (count !== names.length) {
      fail(ERR_BAD_ARGUMENT, 'preset list count must equal names.length', {
        field: 'count',
      });
    }
  }
  const totalLen =
    3 + autoplayBytes.length + names.reduce((sum, n) => sum + 1 + n.length, 0);
  if (totalLen > MAX_PRESET_LIST_LEN) {
    fail(ERR_BAD_FRAME, 'preset list encoding exceeds 427 bytes');
  }
  return {
    count: names.length,
    autoplay_enabled: autoplay_enabled,
    autoplay_name: autoplayName,
    autoplayBytes,
    names,
  };
}

/** Encode LIST_PRESETS response data (variable length, max 427 bytes). */
export function encodePresetList(list) {
  const p = normalizePresetList(list);
  const out = new Uint8Array(
    3 + p.autoplayBytes.length + p.names.reduce((sum, n) => sum + 1 + n.length, 0),
  );
  let offset = 0;
  out[offset++] = p.count;
  out[offset++] = p.autoplay_enabled;
  out[offset++] = p.autoplayBytes.length;
  out.set(p.autoplayBytes, offset);
  offset += p.autoplayBytes.length;
  for (const name of p.names) {
    out[offset++] = name.length;
    for (let i = 0; i < name.length; i++) out[offset++] = name.charCodeAt(i);
  }
  return out;
}

/** Decode LIST_PRESETS response data. */
export function decodePresetList(input) {
  const bytes = bytesOf(input, ERR_BAD_FRAME, 'preset list');
  if (bytes.length < 3) {
    fail(ERR_BAD_FRAME, 'preset list truncated', { reason: 'truncated' });
  }
  if (bytes.length > MAX_PRESET_LIST_LEN) {
    fail(ERR_BAD_FRAME, 'preset list exceeds 427 bytes');
  }
  const count = bytes[0];
  const autoplay_enabled = bytes[1];
  const autoplayLen = bytes[2];
  if (count > MAX_PRESETS) {
    fail(ERR_OUT_OF_RANGE, 'preset list count must be 0..16', { field: 'count' });
  }
  if (autoplay_enabled > 1) {
    fail(ERR_OUT_OF_RANGE, 'preset list autoplay_enabled must be 0 or 1', {
      field: 'autoplay_enabled',
    });
  }
  let offset = 3;
  if (autoplay_enabled === 0 && autoplayLen !== 0) {
    fail(ERR_BAD_FRAME, 'preset list autoplay_name_len must be 0 when disabled', {
      field: 'autoplay_name_len',
    });
  }
  if (autoplay_enabled === 1 && (autoplayLen < 1 || autoplayLen > MAX_PRESET_NAME_LEN)) {
    fail(ERR_BAD_FRAME, 'preset list autoplay_name_len must be 1..24 when enabled', {
      field: 'autoplay_name_len',
    });
  }
  if (offset + autoplayLen > bytes.length) {
    fail(ERR_BAD_FRAME, 'preset list autoplay name truncated', { reason: 'truncated' });
  }
  const autoplay_name =
    autoplayLen === 0
      ? ''
      : decodeNameBytes(bytes, offset, autoplayLen, {
          field: 'autoplay_name',
          code: ERR_BAD_FRAME,
        });
  offset += autoplayLen;
  const names = [];
  for (let i = 0; i < count; i++) {
    if (offset >= bytes.length) {
      fail(ERR_BAD_FRAME, 'preset list name entry truncated', {
        reason: 'truncated',
      });
    }
    const len = bytes[offset++];
    if (len < 1 || len > MAX_PRESET_NAME_LEN) {
      fail(ERR_BAD_FRAME, `preset list name length ${len} out of range`, {
        field: `names[${i}]`,
      });
    }
    if (offset + len > bytes.length) {
      fail(ERR_BAD_FRAME, 'preset list name truncated', { reason: 'truncated' });
    }
    names.push(
      decodeNameBytes(bytes, offset, len, {
        field: `names[${i}]`,
        code: ERR_BAD_FRAME,
      }),
    );
    offset += len;
  }
  if (offset !== bytes.length) {
    fail(ERR_BAD_FRAME, 'preset list has trailing bytes');
  }
  for (let i = 1; i < names.length; i++) {
    if (!(names[i - 1] < names[i])) {
      fail(ERR_BAD_FRAME, 'preset list names are not sorted ascending');
    }
  }
  return {
    count,
    autoplay_enabled,
    autoplay_name,
    names,
  };
}

// ---------------------------------------------------------------------------
// Firmware pattern primitives (§7.6)
// ---------------------------------------------------------------------------

/**
 * Validate and canonicalise firmware PatternParams (docs/protocol.md §7.6):
 * kind-specific ranges, unused fields required zero, phase 360 -> 0,
 * ramp_ms clamped to >= RAMP_MIN_MS.
 * @param {object} params
 * @param {{maxFrequencyHz?: number}} [options]
 */
export function normalizePatternParams(params, options = {}) {
  assertObject(params, 'PatternParams');
  if (params.kind === PATTERN_KIND.RANDOM) {
    return normalizeRandomParams(params, options);
  }
  const maxFrequencyHz = maxFrequencyOption(options);
  const p = {
    kind: uintField(params, 'kind', 8, 'PatternParams'),
    motor_mask: uintField(params, 'motor_mask', 8, 'PatternParams'),
    waveform: uintField(params, 'waveform', 8, 'PatternParams'),
    flags: uintField(params, 'flags', 8, 'PatternParams'),
    phase_deg: uintField(params, 'phase_deg', 16, 'PatternParams'),
    phase_spread_deg: uintField(params, 'phase_spread_deg', 16, 'PatternParams'),
    frequency_a_hz: uintField(params, 'frequency_a_hz', 16, 'PatternParams'),
    frequency_b_hz: uintField(params, 'frequency_b_hz', 16, 'PatternParams'),
    rate_mhz: uintField(params, 'rate_mhz', 16, 'PatternParams'),
    envelope_shape: uintField(params, 'envelope_shape', 8, 'PatternParams'),
    duty_pct: uintField(params, 'duty_pct', 8, 'PatternParams'),
    depth_pct: uintField(params, 'depth_pct', 8, 'PatternParams'),
    amplitude_pct: uintField(params, 'amplitude_pct', 8, 'PatternParams'),
    attack_ms: uintField(params, 'attack_ms', 16, 'PatternParams'),
    sustain_ms: uintField(params, 'sustain_ms', 16, 'PatternParams'),
    decay_ms: uintField(params, 'decay_ms', 16, 'PatternParams'),
    ramp_ms: uintField(params, 'ramp_ms', 16, 'PatternParams'),
  };
  const failRange = (message, field) =>
    fail(ERR_OUT_OF_RANGE, message, { field });

  if (![PATTERN_KIND.GATE, PATTERN_KIND.PING, PATTERN_KIND.SWELL, PATTERN_KIND.BEAT].includes(p.kind)) {
    failRange(`PatternParams.kind ${p.kind} is reserved/invalid`, 'kind');
  }
  if (p.motor_mask < 1 || (p.motor_mask & ~0x07) !== 0) {
    failRange('PatternParams.motor_mask must select motors 1..3 (bits 0..2)', 'motor_mask');
  }
  if (p.waveform < WAVEFORM.SINE || p.waveform > WAVEFORM.PULSE) {
    failRange('PatternParams.waveform must be 1 (sine), 2 (triangle) or 3 (pulse)', 'waveform');
  }
  if ((p.flags & ~PATTERN_FLAG.DOUBLE_TAP) !== 0) {
    failRange('PatternParams.flags reserved bits must be zero', 'flags');
  }
  if (p.flags === PATTERN_FLAG.DOUBLE_TAP && p.kind !== PATTERN_KIND.PING) {
    failRange('PatternParams.flags double_tap is valid only for PING', 'flags');
  }
  if (p.phase_deg > PHASE_MAX_DEG) {
    failRange('PatternParams.phase_deg must be 0..360', 'phase_deg');
  }
  if (p.phase_spread_deg > PHASE_MAX_DEG) {
    failRange('PatternParams.phase_spread_deg must be 0..360', 'phase_spread_deg');
  }
  if (p.frequency_a_hz < FREQ_MIN_HZ || p.frequency_a_hz > maxFrequencyHz) {
    failRange(
      `PatternParams.frequency_a_hz must be ${FREQ_MIN_HZ}..${maxFrequencyHz}`,
      'frequency_a_hz',
    );
  }
  if (p.amplitude_pct > AMPLITUDE_MAX_PCT) {
    failRange('PatternParams.amplitude_pct must be 0..100', 'amplitude_pct');
  }
  if (p.ramp_ms > RAMP_MAX_MS) {
    failRange(`PatternParams.ramp_ms must be 0..${RAMP_MAX_MS}`, 'ramp_ms');
  }

  switch (p.kind) {
    case PATTERN_KIND.GATE:
      if (p.frequency_b_hz !== 0 || p.envelope_shape !== 0 || p.depth_pct !== 0 ||
          p.sustain_ms !== 0 || p.decay_ms !== 0) {
        failRange('GATE pattern requires frequency_b_hz/envelope_shape/depth_pct/sustain_ms/decay_ms = 0', 'kind');
      }
      if (p.rate_mhz < PATTERN_RATE_GATE_MIN_MHZ || p.rate_mhz > PATTERN_RATE_GATE_MAX_MHZ) {
        failRange('GATE rate_mhz must be 1000..50000 (1..50 Hz)', 'rate_mhz');
      }
      if (p.duty_pct < PATTERN_DUTY_MIN_PCT || p.duty_pct > PATTERN_DUTY_MAX_PCT) {
        failRange('GATE duty_pct must be 5..95', 'duty_pct');
      }
      if (p.attack_ms < PATTERN_EDGE_MIN_MS || p.attack_ms > PATTERN_ENV_MAX_MS) {
        failRange('GATE attack_ms (edge) must be 1..5000', 'attack_ms');
      }
      break;
    case PATTERN_KIND.PING: {
      if (p.frequency_b_hz !== 0 || p.envelope_shape !== 0 || p.duty_pct !== 0 || p.depth_pct !== 0) {
        failRange('PING pattern requires frequency_b_hz/envelope_shape/duty_pct/depth_pct = 0', 'kind');
      }
      if (p.rate_mhz < PATTERN_RATE_PING_MIN_MHZ || p.rate_mhz > PATTERN_RATE_PING_MAX_MHZ) {
        failRange('PING rate_mhz must be 100..20000 (0.1..20 Hz)', 'rate_mhz');
      }
      if (p.attack_ms < PATTERN_EDGE_MIN_MS || p.attack_ms > PATTERN_ENV_MAX_MS ||
          p.sustain_ms > PATTERN_ENV_MAX_MS ||
          p.decay_ms < PATTERN_EDGE_MIN_MS || p.decay_ms > PATTERN_ENV_MAX_MS) {
        failRange('PING attack_ms/decay_ms must be 1..5000 and sustain_ms 0..5000', 'attack_ms');
      }
      break;
    }
    case PATTERN_KIND.SWELL:
      if (p.frequency_b_hz !== 0 || p.duty_pct !== 0 || p.attack_ms !== 0 ||
          p.sustain_ms !== 0 || p.decay_ms !== 0) {
        failRange('SWELL pattern requires frequency_b_hz/duty_pct/attack_ms/sustain_ms/decay_ms = 0', 'kind');
      }
      if (p.rate_mhz < PATTERN_RATE_SWELL_MIN_MHZ || p.rate_mhz > PATTERN_RATE_SWELL_MAX_MHZ) {
        failRange('SWELL rate_mhz must be 50..20000 (0.05..20 Hz)', 'rate_mhz');
      }
      if (p.envelope_shape > PATTERN_ENV_SHAPE.RAMP) {
        failRange('SWELL envelope_shape must be 0 (sine), 1 (triangle) or 2 (ramp)', 'envelope_shape');
      }
      if (p.depth_pct > AMPLITUDE_MAX_PCT) {
        failRange('SWELL depth_pct must be 0..100', 'depth_pct');
      }
      break;
    case PATTERN_KIND.BEAT:
      if (p.envelope_shape !== 0 || p.duty_pct !== 0 || p.depth_pct !== 0 ||
          p.attack_ms !== 0 || p.sustain_ms !== 0 || p.decay_ms !== 0 ||
          p.rate_mhz !== 0) {
        failRange('BEAT pattern requires envelope_shape/duty_pct/depth_pct/attack_ms/sustain_ms/decay_ms/rate_mhz = 0', 'kind');
      }
      if (p.frequency_b_hz < FREQ_MIN_HZ || p.frequency_b_hz > maxFrequencyHz ||
          p.frequency_b_hz === p.frequency_a_hz) {
        failRange(
          `BEAT frequency_b_hz must be ${FREQ_MIN_HZ}..${maxFrequencyHz} and differ from frequency_a_hz`,
          'frequency_b_hz',
        );
      }
      break;
    default:
      break;
  }

  if (p.kind === PATTERN_KIND.PING) {
    const periodSamples = Math.floor((SAMPLE_RATE_HZ * 1000) / p.rate_mhz);
    const triggerSamples = (p.flags & PATTERN_FLAG.DOUBLE_TAP) !== 0
      ? Math.floor(periodSamples / 2)
      : periodSamples;
    const burstSamples = (p.attack_ms + p.sustain_ms + p.decay_ms) * (SAMPLE_RATE_HZ / 1000);
    if (burstSamples > triggerSamples) {
      failRange('PING attack+sustain+decay must fit within its repeat period', 'attack_ms');
    }
  }

  p.phase_deg = p.phase_deg === PHASE_MAX_DEG ? 0 : p.phase_deg;
  p.phase_spread_deg = p.phase_spread_deg === PHASE_MAX_DEG ? 0 : p.phase_spread_deg;
  p.ramp_ms = Math.max(p.ramp_ms, RAMP_MIN_MS);
  return p;
}

/**
 * Validate RandomParams (docs/protocol.md section 7.6, kind 5): stepped
 * grids, min<=max, nonzero masks with reserved bits zero, BEAT needs two
 * distinct 10 Hz tones, GATE needs a rate >= 1 Hz in range.
 * @param {object} params
 */
export function normalizeRandomParams(params) {
  assertObject(params, 'RandomParams');
  const p = {
    kind: uintField(params, 'kind', 8, 'RandomParams'),
    motor_mask: uintField(params, 'motor_mask', 8, 'RandomParams'),
    kind_mask: uintField(params, 'kind_mask', 8, 'RandomParams'),
    waveform_mask: uintField(params, 'waveform_mask', 8, 'RandomParams'),
    envelope_mask: uintField(params, 'envelope_mask', 8, 'RandomParams'),
    duration_min_s: uintField(params, 'duration_min_s', 8, 'RandomParams'),
    duration_max_s: uintField(params, 'duration_max_s', 8, 'RandomParams'),
    frequency_min_10hz: uintField(params, 'frequency_min_10hz', 8, 'RandomParams'),
    frequency_max_10hz: uintField(params, 'frequency_max_10hz', 8, 'RandomParams'),
    rate_min_half_hz: uintField(params, 'rate_min_half_hz', 8, 'RandomParams'),
    rate_max_half_hz: uintField(params, 'rate_max_half_hz', 8, 'RandomParams'),
    duty_min_pct: uintField(params, 'duty_min_pct', 8, 'RandomParams'),
    duty_max_pct: uintField(params, 'duty_max_pct', 8, 'RandomParams'),
    depth_min_pct: uintField(params, 'depth_min_pct', 8, 'RandomParams'),
    depth_max_pct: uintField(params, 'depth_max_pct', 8, 'RandomParams'),
    amplitude_min_pct: uintField(params, 'amplitude_min_pct', 8, 'RandomParams'),
    amplitude_max_pct: uintField(params, 'amplitude_max_pct', 8, 'RandomParams'),
  };
  const failRange = (message, field) =>
    fail(ERR_OUT_OF_RANGE, message, { field });
  const onGrid5 = (value) => value % 5 === 0;

  if (p.kind !== PATTERN_KIND.RANDOM) {
    failRange('RandomParams.kind must be 5 (RANDOM)', 'kind');
  }
  if (p.motor_mask < 1 || (p.motor_mask & ~0x07) !== 0) {
    failRange('RandomParams.motor_mask must select motors 1..3 (bits 0..2)', 'motor_mask');
  }
  if (p.kind_mask < 1 || (p.kind_mask & ~0x0f) !== 0) {
    failRange('RandomParams.kind_mask must be a nonzero bits 0..3 mask', 'kind_mask');
  }
  if (p.waveform_mask < 1 || (p.waveform_mask & ~0x07) !== 0) {
    failRange('RandomParams.waveform_mask must be a nonzero bits 0..2 mask', 'waveform_mask');
  }
  if (p.envelope_mask < 1 || (p.envelope_mask & ~0x07) !== 0) {
    failRange('RandomParams.envelope_mask must be a nonzero bits 0..2 mask', 'envelope_mask');
  }
  if (p.duration_min_s < 1 || p.duration_min_s > 30 ||
      p.duration_max_s < 1 || p.duration_max_s > 30 ||
      p.duration_max_s < p.duration_min_s) {
    failRange('RandomParams duration must be 1..30 s with max >= min', 'duration_min_s');
  }
  if (p.frequency_min_10hz < 2 || p.frequency_min_10hz > 25 ||
      p.frequency_max_10hz < 2 || p.frequency_max_10hz > 25 ||
      p.frequency_max_10hz < p.frequency_min_10hz) {
    failRange(
      'RandomParams frequency range must be 2..25 (20..250 Hz step 10) with max >= min',
      'frequency_min_10hz',
    );
  }
  if (p.rate_min_half_hz < 1 || p.rate_min_half_hz > 20 ||
      p.rate_max_half_hz < 1 || p.rate_max_half_hz > 20 ||
      p.rate_max_half_hz < p.rate_min_half_hz) {
    failRange(
      'RandomParams rate range must be 1..20 (0.5..10 Hz step 0.5) with max >= min',
      'rate_min_half_hz',
    );
  }
  if (p.duty_min_pct < 5 || p.duty_min_pct > 95 ||
      p.duty_max_pct < 5 || p.duty_max_pct > 95 ||
      p.duty_max_pct < p.duty_min_pct ||
      !onGrid5(p.duty_min_pct) || !onGrid5(p.duty_max_pct)) {
    failRange('RandomParams duty must be 5..95 % in steps of 5 with max >= min', 'duty_min_pct');
  }
  if (p.depth_min_pct > 100 || p.depth_max_pct > 100 ||
      p.depth_max_pct < p.depth_min_pct ||
      !onGrid5(p.depth_min_pct) || !onGrid5(p.depth_max_pct)) {
    failRange('RandomParams depth must be 0..100 % in steps of 5 with max >= min', 'depth_min_pct');
  }
  if (p.amplitude_min_pct > 100 || p.amplitude_max_pct > 100 ||
      p.amplitude_max_pct < p.amplitude_min_pct ||
      !onGrid5(p.amplitude_min_pct) || !onGrid5(p.amplitude_max_pct)) {
    failRange('RandomParams amplitude must be 0..100 % in steps of 5 with max >= min', 'amplitude_min_pct');
  }
  if ((p.kind_mask & PATTERN_KIND_MASK.BEAT) !== 0 &&
      p.frequency_max_10hz < p.frequency_min_10hz + 1) {
    failRange('RandomParams BEAT requires at least two distinct 10 Hz tones', 'frequency_max_10hz');
  }
  if ((p.kind_mask & PATTERN_KIND_MASK.GATE) !== 0 && p.rate_max_half_hz < 2) {
    failRange('RandomParams GATE requires rate_max_half_hz >= 2 (>= 1 Hz)', 'rate_max_half_hz');
  }
  return p;
}

/** Encode RandomParams to the 26-byte PatternParams envelope. */
export function encodeRandomParams(params) {
  const p = normalizeRandomParams(params);
  const out = new Uint8Array(RANDOM_PARAMS_LEN);
  out[0] = p.kind;
  out[1] = p.motor_mask;
  out[2] = p.kind_mask;
  out[3] = p.waveform_mask;
  out[4] = p.envelope_mask;
  out[5] = p.duration_min_s;
  out[6] = p.duration_max_s;
  out[7] = p.frequency_min_10hz;
  out[8] = p.frequency_max_10hz;
  out[9] = p.rate_min_half_hz;
  out[10] = p.rate_max_half_hz;
  out[11] = p.duty_min_pct;
  out[12] = p.duty_max_pct;
  out[13] = p.depth_min_pct;
  out[14] = p.depth_max_pct;
  out[15] = p.amplitude_min_pct;
  out[16] = p.amplitude_max_pct;
  return out;
}

/** Decode 26-byte RandomParams (reserved bytes 17..25 must be zero). */
export function decodeRandomParams(input) {
  const bytes = bytesOf(input, ERR_BAD_FRAME, 'RandomParams');
  requireLength(bytes, RANDOM_PARAMS_LEN, 'RandomParams');
  for (let i = 17; i < RANDOM_PARAMS_LEN; i += 1) {
    if (bytes[i] !== 0) {
      fail(ERR_OUT_OF_RANGE, 'RandomParams reserved bytes must be zero', {
        field: 'reserved',
        offset: i,
      });
    }
  }
  return normalizeRandomParams({
    kind: bytes[0],
    motor_mask: bytes[1],
    kind_mask: bytes[2],
    waveform_mask: bytes[3],
    envelope_mask: bytes[4],
    duration_min_s: bytes[5],
    duration_max_s: bytes[6],
    frequency_min_10hz: bytes[7],
    frequency_max_10hz: bytes[8],
    rate_min_half_hz: bytes[9],
    rate_max_half_hz: bytes[10],
    duty_min_pct: bytes[11],
    duty_max_pct: bytes[12],
    depth_min_pct: bytes[13],
    depth_max_pct: bytes[14],
    amplitude_min_pct: bytes[15],
    amplitude_max_pct: bytes[16],
  });
}

/** Encode PatternParams to 26 bytes (kind 5 dispatches to RandomParams). */
export function encodePatternParams(params, options = {}) {
  const p = normalizePatternParams(params, options);
  if (p.kind === PATTERN_KIND.RANDOM) {
    return encodeRandomParams(p);
  }
  const out = new Uint8Array(PATTERN_PARAMS_LEN);
  out[0] = p.kind;
  out[1] = p.motor_mask;
  out[2] = p.waveform;
  out[3] = p.flags;
  writeU16(out, 4, p.phase_deg);
  writeU16(out, 6, p.phase_spread_deg);
  writeU16(out, 8, p.frequency_a_hz);
  writeU16(out, 10, p.frequency_b_hz);
  writeU16(out, 12, p.rate_mhz);
  out[14] = p.envelope_shape;
  out[15] = p.duty_pct;
  out[16] = p.depth_pct;
  out[17] = p.amplitude_pct;
  writeU16(out, 18, p.attack_ms);
  writeU16(out, 20, p.sustain_ms);
  writeU16(out, 22, p.decay_ms);
  writeU16(out, 24, p.ramp_ms);
  return out;
}

/** Decode 26-byte PatternParams. */
export function decodePatternParams(input, options = {}) {
  const bytes = bytesOf(input, ERR_BAD_FRAME, 'PatternParams');
  requireLength(bytes, PATTERN_PARAMS_LEN, 'PatternParams');
  if (bytes[0] === PATTERN_KIND.RANDOM) {
    return decodeRandomParams(bytes);
  }
  return normalizePatternParams(
    {
      kind: bytes[0],
      motor_mask: bytes[1],
      waveform: bytes[2],
      flags: bytes[3],
      phase_deg: readU16(bytes, 4),
      phase_spread_deg: readU16(bytes, 6),
      frequency_a_hz: readU16(bytes, 8),
      frequency_b_hz: readU16(bytes, 10),
      rate_mhz: readU16(bytes, 12),
      envelope_shape: bytes[14],
      duty_pct: bytes[15],
      depth_pct: bytes[16],
      amplitude_pct: bytes[17],
      attack_ms: readU16(bytes, 18),
      sustain_ms: readU16(bytes, 20),
      decay_ms: readU16(bytes, 22),
      ramp_ms: readU16(bytes, 24),
    },
    options,
  );
}

function normalizePatternStatus(status, options = {}) {
  assertObject(status, 'PatternStatus');
  const active = uintField(status, 'active', 8, 'PatternStatus');
  if (active > 1) {
    fail(ERR_OUT_OF_RANGE, 'PatternStatus.active must be 0 or 1', { field: 'active' });
  }
  const mode = uintField(status, 'mode', 8, 'PatternStatus');
  if (mode > MODE.STOPPED) {
    fail(ERR_OUT_OF_RANGE, `PatternStatus.mode ${mode} is reserved/invalid`, { field: 'mode' });
  }
  if (active === 1) {
    if (mode !== MODE.LIVE) {
      fail(ERR_OUT_OF_RANGE, 'PatternStatus.mode must be LIVE when active', { field: 'mode' });
    }
    return {
      active,
      mode,
      params: normalizePatternParams(requireField(status, 'params', 'PatternStatus'), options),
    };
  }
  if (status.params !== undefined && status.params !== null) {
    fail(ERR_BAD_ARGUMENT, 'PatternStatus.params must be omitted when inactive', { field: 'params' });
  }
  return { active, mode, params: null };
}

/** Encode PatternStatus to 28 bytes. */
export function encodePatternStatus(status, options = {}) {
  const st = normalizePatternStatus(status, options);
  const out = new Uint8Array(PATTERN_STATUS_LEN);
  out[0] = st.active;
  out[1] = st.mode;
  if (st.active === 1) {
    out.set(encodePatternParams(st.params, options), 2);
  }
  return out;
}

/** Decode 28-byte PatternStatus. */
export function decodePatternStatus(input, options = {}) {
  const bytes = bytesOf(input, ERR_BAD_FRAME, 'PatternStatus');
  requireLength(bytes, PATTERN_STATUS_LEN, 'PatternStatus');
  const active = bytes[0];
  const mode = bytes[1];
  if (active > 1) {
    fail(ERR_OUT_OF_RANGE, 'PatternStatus.active must be 0 or 1', { field: 'active' });
  }
  if (mode > MODE.STOPPED) {
    fail(ERR_OUT_OF_RANGE, `PatternStatus.mode ${mode} is reserved/invalid`, { field: 'mode' });
  }
  if (active === 0) {
    for (let i = 2; i < PATTERN_STATUS_LEN; i += 1) {
      if (bytes[i] !== 0) {
        fail(ERR_BAD_FRAME, 'PatternStatus inactive params must be zero', { field: 'params' });
      }
    }
    return { active: 0, mode, params: null };
  }
  if (mode !== MODE.LIVE) {
    fail(ERR_OUT_OF_RANGE, 'PatternStatus.mode must be LIVE when active', { field: 'mode' });
  }
  return {
    active: 1,
    mode,
    params: decodePatternParams(bytes.subarray(2), options),
  };
}

// ---------------------------------------------------------------------------
// Command payloads / frames (§7)
// ---------------------------------------------------------------------------

function assertNoArgs(args, opcodeName) {
  if (args === undefined || args === null) return;
  if (!isPlainObject(args)) {
    fail(ERR_BAD_ARGUMENT, `${opcodeName} arguments must be an object`, {
      field: 'args',
    });
  }
  for (const [key, value] of Object.entries(args)) {
    if (value !== undefined) {
      fail(ERR_BAD_ARGUMENT, `${opcodeName} takes no arguments (unexpected ${key})`, {
        field: key,
      });
    }
  }
}

function validateMotorIndex(value) {
  if (!Number.isInteger(value) || value < 1 || value > MOTOR_COUNT) {
    fail(ERR_BAD_ARGUMENT, 'motor_index must be 1, 2 or 3', {
      field: 'motor_index',
    });
  }
  return value;
}

function validateStartIndex(value) {
  if (!Number.isInteger(value) || value < 0 || value > 0xff) {
    fail(ERR_BAD_ARGUMENT, 'SEQ_APPEND start_index must be an integer 0..255', {
      field: 'start_index',
    });
  }
  return value;
}

/**
 * Encode a command payload (opcode + arguments).
 * @param {number} opcode
 * @param {object} [args]
 * @param {{maxFrequencyHz?: number}} [options]
 * @returns {Uint8Array}
 */
export function encodeCommandPayload(opcode, args = {}, options = {}) {
  assertIntRange(opcode, 0, 0xff, 'opcode', ERR_OUT_OF_RANGE, 'command');
  if (!COMMAND_OPCODES.has(opcode)) {
    fail(ERR_UNKNOWN_OPCODE, `opcode 0x${opcode.toString(16)} is reserved/unknown`);
  }
  switch (opcode) {
    case OPCODE.PING:
    case OPCODE.INFO:
    case OPCODE.GET_STATUS:
    case OPCODE.SEQ_CLEAR:
    case OPCODE.SEQ_START:
    case OPCODE.SEQ_STOP:
    case OPCODE.SEQ_STATUS:
    case OPCODE.GET_PATTERN:
    case OPCODE.GET_FEATURES:
    case OPCODE.LIST_PRESETS: {
      assertNoArgs(args, Object.keys(OPCODE).find((k) => OPCODE[k] === opcode));
      return Uint8Array.of(opcode);
    }

    case OPCODE.SET_MOTOR: {
      const obj = assertObject(args, 'SET_MOTOR arguments');
      const motor_index = validateMotorIndex(requireField(obj, 'motor_index', 'SET_MOTOR'));
      const params = requireField(obj, 'params', 'SET_MOTOR');
      const out = new Uint8Array(1 + 1 + MOTOR_PARAMS_LEN);
      out[0] = opcode;
      out[1] = motor_index;
      out.set(encodeMotorParams(params, options), 2);
      return out;
    }

    case OPCODE.SET_RUN: {
      const obj = assertObject(args, 'SET_RUN arguments');
      const run = enumField(obj, 'run', [0, 1], 'SET_RUN');
      const ramp_ms = rampValue(requireField(obj, 'ramp_ms', 'SET_RUN'));
      const out = new Uint8Array(4);
      out[0] = opcode;
      out[1] = run;
      writeU16(out, 2, ramp_ms);
      return out;
    }

    case OPCODE.SET_GLOBAL: {
      const obj = assertObject(args, 'SET_GLOBAL arguments');
      const master = enumField(
        obj,
        'master_amplitude_pct',
        Array.from({ length: AMPLITUDE_MAX_PCT + 1 }, (_, i) => i),
        'SET_GLOBAL',
      );
      const mute = enumField(obj, 'mute', [0, 1], 'SET_GLOBAL');
      const ramp_ms = rampValue(requireField(obj, 'ramp_ms', 'SET_GLOBAL'));
      const out = new Uint8Array(5);
      out[0] = opcode;
      out[1] = master;
      out[2] = mute;
      writeU16(out, 3, ramp_ms);
      return out;
    }

    case OPCODE.ALL_STOP: {
      const obj = assertObject(args, 'ALL_STOP arguments');
      const ramp_ms = rampValue(requireField(obj, 'ramp_ms', 'ALL_STOP'));
      const out = new Uint8Array(3);
      out[0] = opcode;
      writeU16(out, 1, ramp_ms);
      return out;
    }

    case OPCODE.SET_PATTERN: {
      const obj = assertObject(args, 'SET_PATTERN arguments');
      const params = normalizePatternParams(
        requireField(obj, 'params', 'SET_PATTERN'),
        options,
      );
      const out = new Uint8Array(1 + PATTERN_PARAMS_LEN);
      out[0] = opcode;
      out.set(encodePatternParams(params, options), 1);
      return out;
    }

    case OPCODE.PATTERN_OFF: {
      const obj = assertObject(args, 'PATTERN_OFF arguments');
      const ramp_ms = rampValue(requireField(obj, 'ramp_ms', 'PATTERN_OFF'));
      const out = new Uint8Array(3);
      out[0] = opcode;
      writeU16(out, 1, ramp_ms);
      return out;
    }

    case OPCODE.SEQ_APPEND: {
      const obj = assertObject(args, 'SEQ_APPEND arguments');
      const start_index = validateStartIndex(
        requireField(obj, 'start_index', 'SEQ_APPEND'),
      );
      const steps = requireField(obj, 'steps', 'SEQ_APPEND');
      if (!Array.isArray(steps)) {
        fail(ERR_BAD_ARGUMENT, 'SEQ_APPEND.steps must be an array', {
          field: 'steps',
        });
      }
      const step_count =
        obj.step_count === undefined
          ? steps.length
          : assertIntRange(
              obj.step_count,
              1,
              MAX_STEPS_PER_APPEND,
              'step_count',
              ERR_BAD_ARGUMENT,
              'SEQ_APPEND',
            );
      if (
        !Number.isInteger(steps.length) ||
        steps.length < 1 ||
        steps.length > MAX_STEPS_PER_APPEND ||
        step_count !== steps.length
      ) {
        fail(
          ERR_BAD_ARGUMENT,
          `SEQ_APPEND needs 1..${MAX_STEPS_PER_APPEND} steps and step_count matching`,
          { field: 'steps' },
        );
      }
      if (start_index + step_count > MAX_SEQUENCE_STEPS) {
        fail(
          ERR_SEQUENCE_TOO_LARGE,
          `SEQ_APPEND ${start_index} + ${step_count} exceeds ${MAX_SEQUENCE_STEPS} steps`,
          { field: 'start_index' },
        );
      }
      const out = new Uint8Array(3 + step_count * SEQUENCE_STEP_LEN);
      out[0] = opcode;
      out[1] = start_index;
      out[2] = step_count;
      for (let i = 0; i < step_count; i++) {
        out.set(
          encodeSequenceStep(steps[i], options),
          3 + i * SEQUENCE_STEP_LEN,
        );
      }
      return out;
    }

    case OPCODE.SEQ_COMMIT: {
      const obj = assertObject(args, 'SEQ_COMMIT arguments');
      const loop_mode = requireField(obj, 'loop_mode', 'SEQ_COMMIT');
      const loop_count = requireField(obj, 'loop_count', 'SEQ_COMMIT');
      validateLoopFields(loop_mode, loop_count);
      const out = new Uint8Array(4);
      out[0] = opcode;
      out[1] = loop_mode;
      writeU16(out, 2, loop_count);
      return out;
    }

    case OPCODE.SAVE_PRESET:
    case OPCODE.LOAD_PRESET:
    case OPCODE.DELETE_PRESET: {
      const name = Object.keys(OPCODE).find((k) => OPCODE[k] === opcode);
      const obj = assertObject(args, `${name} arguments`);
      const { bytes } = validateName(requireField(obj, 'name', name), 'name');
      const out = new Uint8Array(2 + bytes.length);
      out[0] = opcode;
      out[1] = bytes.length;
      out.set(bytes, 2);
      return out;
    }

    case OPCODE.SET_AUTOPLAY: {
      const obj = assertObject(args, 'SET_AUTOPLAY arguments');
      const enabled = enumField(obj, 'enabled', [0, 1], 'SET_AUTOPLAY');
      if (enabled === 0) {
        if (
          obj.name !== undefined &&
          obj.name !== null &&
          typeof obj.name === 'string' &&
          obj.name.length !== 0
        ) {
          fail(ERR_BAD_ARGUMENT, 'SET_AUTOPLAY enabled=0 requires empty/no name', {
            field: 'name',
          });
        }
        if (obj.name !== undefined && obj.name !== null && typeof obj.name !== 'string') {
          fail(ERR_BAD_ARGUMENT, 'SET_AUTOPLAY.name must be a string', {
            field: 'name',
          });
        }
        return Uint8Array.of(opcode, 0, 0);
      }
      const { bytes } = validateName(requireField(obj, 'name', 'SET_AUTOPLAY'), 'name');
      const out = new Uint8Array(3 + bytes.length);
      out[0] = opcode;
      out[1] = 1;
      out[2] = bytes.length;
      out.set(bytes, 3);
      return out;
    }

    default:
      // All command opcodes are handled above; this is unreachable.
      fail(ERR_UNKNOWN_OPCODE, `opcode 0x${opcode.toString(16)} is reserved/unknown`);
  }
}

/**
 * Decode and validate a command payload (opcode + arguments).
 * @param {Uint8Array|ArrayBuffer|ArrayBufferView|number[]} input
 * @param {{maxFrequencyHz?: number}} [options]
 * @returns {{opcode:number,args:object}}
 */
export function decodeCommandPayload(input, options = {}) {
  const payload = bytesOf(input, ERR_BAD_FRAME, 'command payload');
  if (payload.length < 1) {
    fail(ERR_BAD_FRAME, 'command payload is empty');
  }
  const opcode = payload[0];
  if (!COMMAND_OPCODES.has(opcode)) {
    fail(ERR_UNKNOWN_OPCODE, `opcode 0x${opcode.toString(16)} is reserved/unknown`);
  }
  const name = Object.keys(OPCODE).find((k) => OPCODE[k] === opcode);
  const body = payload.subarray(1);
  const requirePayloadLength = (expected) => {
    if (payload.length !== expected) {
      fail(
        ERR_BAD_ARGUMENT,
        `${name} payload must be ${expected} bytes, got ${payload.length}`,
        { field: 'payload', expected, actual: payload.length },
      );
    }
  };

  switch (opcode) {
    case OPCODE.PING:
    case OPCODE.INFO:
    case OPCODE.GET_STATUS:
    case OPCODE.SEQ_CLEAR:
    case OPCODE.SEQ_START:
    case OPCODE.SEQ_STOP:
    case OPCODE.SEQ_STATUS:
    case OPCODE.GET_PATTERN:
    case OPCODE.GET_FEATURES:
    case OPCODE.LIST_PRESETS:
      requirePayloadLength(1);
      return { opcode, args: {} };

    case OPCODE.SET_MOTOR: {
      requirePayloadLength(1 + 1 + MOTOR_PARAMS_LEN);
      const motor_index = validateMotorIndex(body[0]);
      const params = decodeMotorParams(body.subarray(1, 9), options);
      return { opcode, args: { motor_index, params } };
    }

    case OPCODE.SET_RUN: {
      requirePayloadLength(4);
      const run = body[0];
      if (run !== 0 && run !== 1) {
        fail(ERR_OUT_OF_RANGE, 'SET_RUN.run must be 0 or 1', { field: 'run' });
      }
      const ramp_ms = rampValue(readU16(body, 1));
      return { opcode, args: { run, ramp_ms } };
    }

    case OPCODE.SET_GLOBAL: {
      requirePayloadLength(5);
      const master = body[0];
      if (master > AMPLITUDE_MAX_PCT) {
        fail(ERR_OUT_OF_RANGE, 'SET_GLOBAL.master_amplitude_pct must be 0..100', {
          field: 'master_amplitude_pct',
        });
      }
      const mute = body[1];
      if (mute !== 0 && mute !== 1) {
        fail(ERR_OUT_OF_RANGE, 'SET_GLOBAL.mute must be 0 or 1', {
          field: 'mute',
        });
      }
      const ramp_ms = rampValue(readU16(body, 2));
      return {
        opcode,
        args: { master_amplitude_pct: master, mute, ramp_ms },
      };
    }

    case OPCODE.ALL_STOP: {
      requirePayloadLength(3);
      const ramp_ms = rampValue(readU16(body, 0));
      return { opcode, args: { ramp_ms } };
    }

    case OPCODE.SET_PATTERN: {
      requirePayloadLength(1 + PATTERN_PARAMS_LEN);
      const params = decodePatternParams(body, options);
      return { opcode, args: { params } };
    }

    case OPCODE.PATTERN_OFF: {
      requirePayloadLength(3);
      const ramp_ms = rampValue(readU16(body, 0));
      return { opcode, args: { ramp_ms } };
    }

    case OPCODE.SEQ_APPEND: {
      if (payload.length < 3) {
        fail(ERR_BAD_ARGUMENT, 'SEQ_APPEND payload must be at least 3 bytes', {
          field: 'payload',
        });
      }
      const start_index = validateStartIndex(body[0]);
      const step_count = body[1];
      if (step_count < 1 || step_count > MAX_STEPS_PER_APPEND) {
        fail(
          ERR_BAD_ARGUMENT,
          `SEQ_APPEND step_count must be 1..${MAX_STEPS_PER_APPEND}`,
          { field: 'step_count' },
        );
      }
      const expected = 3 + step_count * SEQUENCE_STEP_LEN;
      if (payload.length !== expected) {
        fail(
          ERR_BAD_ARGUMENT,
          `SEQ_APPEND payload must be ${expected} bytes for ${step_count} steps, got ${payload.length}`,
          { field: 'payload', expected, actual: payload.length },
        );
      }
      if (start_index + step_count > MAX_SEQUENCE_STEPS) {
        fail(
          ERR_SEQUENCE_TOO_LARGE,
          `SEQ_APPEND ${start_index} + ${step_count} exceeds ${MAX_SEQUENCE_STEPS} steps`,
          { field: 'start_index' },
        );
      }
      const steps = [];
      for (let i = 0; i < step_count; i++) {
        const start = 2 + i * SEQUENCE_STEP_LEN;
        steps.push(
          decodeSequenceStep(
            body.subarray(start, start + SEQUENCE_STEP_LEN),
            options,
          ),
        );
      }
      return {
        opcode,
        args: { start_index, step_count, steps },
      };
    }

    case OPCODE.SEQ_COMMIT: {
      requirePayloadLength(4);
      const { loop_mode, loop_count } = validateLoopFields(
        body[0],
        readU16(body, 1),
      );
      return { opcode, args: { loop_mode, loop_count } };
    }

    case OPCODE.SAVE_PRESET:
    case OPCODE.LOAD_PRESET:
    case OPCODE.DELETE_PRESET: {
      if (payload.length < 2) {
        fail(ERR_BAD_ARGUMENT, `${name} payload is truncated`, {
          field: 'payload',
        });
      }
      const nameLen = body[0];
      if (body.length !== 1 + nameLen) {
        fail(
          ERR_BAD_ARGUMENT,
          `${name} name_len ${nameLen} does not match payload length`,
          { field: 'name_len' },
        );
      }
      const presetName = decodeNameBytes(body, 1, nameLen, { field: 'name' });
      return { opcode, args: { name: presetName } };
    }

    case OPCODE.SET_AUTOPLAY: {
      if (payload.length < 3) {
        fail(ERR_BAD_ARGUMENT, 'SET_AUTOPLAY payload must be at least 3 bytes', {
          field: 'payload',
        });
      }
      const enabled = body[0];
      if (enabled !== 0 && enabled !== 1) {
        fail(ERR_OUT_OF_RANGE, 'SET_AUTOPLAY.enabled must be 0 or 1', {
          field: 'enabled',
        });
      }
      const nameLen = body[1];
      if (enabled === 0) {
        if (nameLen !== 0 || body.length !== 2) {
          fail(
            ERR_BAD_ARGUMENT,
            'SET_AUTOPLAY enabled=0 requires name_len=0 and a 3-byte payload',
            { field: 'name_len' },
          );
        }
        return { opcode, args: { enabled: 0, name: '' } };
      }
      if (body.length !== 2 + nameLen) {
        fail(
          ERR_BAD_ARGUMENT,
          `SET_AUTOPLAY payload must be ${3 + nameLen} bytes`,
          { field: 'payload' },
        );
      }
      const presetName = decodeNameBytes(body, 2, nameLen, { field: 'name' });
      return { opcode, args: { enabled: 1, name: presetName } };
    }

    default:
      fail(ERR_UNKNOWN_OPCODE, `opcode 0x${opcode.toString(16)} is reserved/unknown`);
  }
}

/** Encode a complete COMMAND frame. */
export function encodeCommandFrame(seq, opcode, args = {}, options = {}) {
  return encodeFrame({
    type: FRAME_TYPE.COMMAND,
    seq,
    payload: encodeCommandPayload(opcode, args, options),
  });
}

/** Decode and validate a complete COMMAND frame. */
export function decodeCommandFrame(input, options = {}) {
  const frame = decodeFrame(input);
  if (frame.type !== FRAME_TYPE.COMMAND) {
    fail(ERR_BAD_FRAME, `expected COMMAND frame type, got ${frame.type}`, {
      reason: 'type',
    });
  }
  const { opcode, args } = decodeCommandPayload(frame.payload, options);
  return {
    ...frame,
    opcode,
    args,
  };
}

// ---------------------------------------------------------------------------
// Response payloads / frames (§4.3, §7)
// ---------------------------------------------------------------------------

function encodeResponseData(opcode, value, options) {
  switch (opcode) {
    case OPCODE.PING: {
      const obj = assertObject(value, 'PING response');
      const uptime_ms = uintField(obj, 'uptime_ms', 32, 'PING response');
      const out = new Uint8Array(4);
      writeU32(out, 0, uptime_ms);
      return out;
    }
    case OPCODE.INFO:
      return encodeDeviceInfo(value);
    case OPCODE.GET_STATUS:
      return encodeStatus(value, options);
    case OPCODE.SEQ_STATUS:
      return encodeSequenceStatus(value);
    case OPCODE.GET_PATTERN:
      return encodePatternStatus(value, options);
    case OPCODE.GET_FEATURES: {
      const obj = assertObject(value, 'GET_FEATURES response');
      const feature_flags = uintField(obj, 'feature_flags', 32, 'GET_FEATURES response');
      if ((feature_flags & 0xfffffffe) !== 0) {
        fail(ERR_OUT_OF_RANGE, 'GET_FEATURES reserved bits 1..31 must be zero', {
          field: 'feature_flags',
        });
      }
      const out = new Uint8Array(FEATURES_LEN);
      writeU32(out, 0, feature_flags);
      return out;
    }
    case OPCODE.LIST_PRESETS:
      return encodePresetList(value);
    case OPCODE.SET_MOTOR:
    case OPCODE.SET_RUN:
    case OPCODE.SET_GLOBAL:
    case OPCODE.ALL_STOP:
    case OPCODE.SET_PATTERN:
    case OPCODE.PATTERN_OFF:
    case OPCODE.SEQ_CLEAR:
    case OPCODE.SEQ_APPEND:
    case OPCODE.SEQ_COMMIT:
    case OPCODE.SEQ_START:
    case OPCODE.SEQ_STOP:
    case OPCODE.SAVE_PRESET:
    case OPCODE.LOAD_PRESET:
    case OPCODE.DELETE_PRESET:
    case OPCODE.SET_AUTOPLAY:
      if (value !== undefined && value !== null) {
        fail(ERR_BAD_ARGUMENT, `response for opcode 0x${opcode.toString(16)} has no data`, {
          field: 'value',
        });
      }
      return new Uint8Array(0);
    default:
      fail(ERR_UNKNOWN_OPCODE, `opcode 0x${opcode.toString(16)} is reserved/unknown`);
  }
}

function decodeResponseData(opcode, data, options) {
  const requireDataLength = (expected) => {
    if (data.length !== expected) {
      fail(
        ERR_BAD_ARGUMENT,
        `response data for opcode 0x${opcode.toString(16)} must be ${expected} bytes, got ${data.length}`,
        { field: 'data', expected, actual: data.length },
      );
    }
  };
  switch (opcode) {
    case OPCODE.PING:
      requireDataLength(4);
      return { uptime_ms: readU32(data, 0) };
    case OPCODE.INFO:
      requireDataLength(DEVICE_INFO_LEN);
      return decodeDeviceInfo(data);
    case OPCODE.GET_STATUS:
      requireDataLength(STATUS_LEN);
      return decodeStatus(data, options);
    case OPCODE.SEQ_STATUS:
      requireDataLength(SEQUENCE_STATUS_LEN);
      return decodeSequenceStatus(data);
    case OPCODE.GET_PATTERN:
      requireDataLength(PATTERN_STATUS_LEN);
      return decodePatternStatus(data, options);
    case OPCODE.GET_FEATURES: {
      requireDataLength(FEATURES_LEN);
      const feature_flags = readU32(data, 0);
      if ((feature_flags & 0xfffffffe) !== 0) {
        fail(ERR_OUT_OF_RANGE, 'GET_FEATURES reserved bits 1..31 must be zero', {
          field: 'feature_flags',
        });
      }
      return { feature_flags };
    }
    case OPCODE.LIST_PRESETS:
      return decodePresetList(data);
    case OPCODE.SET_MOTOR:
    case OPCODE.SET_RUN:
    case OPCODE.SET_GLOBAL:
    case OPCODE.ALL_STOP:
    case OPCODE.SET_PATTERN:
    case OPCODE.PATTERN_OFF:
    case OPCODE.SEQ_CLEAR:
    case OPCODE.SEQ_APPEND:
    case OPCODE.SEQ_COMMIT:
    case OPCODE.SEQ_START:
    case OPCODE.SEQ_STOP:
    case OPCODE.SAVE_PRESET:
    case OPCODE.LOAD_PRESET:
    case OPCODE.DELETE_PRESET:
    case OPCODE.SET_AUTOPLAY:
      requireDataLength(0);
      return null;
    default:
      fail(ERR_UNKNOWN_OPCODE, `opcode 0x${opcode.toString(16)} is reserved/unknown`);
  }
}

/**
 * Encode a response payload: [opcode, result, ...data].
 * For result=OK data is encoded from the structured value for that opcode;
 * for error results value must be null/undefined (data is empty).
 * @param {number} opcode
 * @param {number} [result=0]
 * @param {object|null} [value=null]
 * @param {{maxFrequencyHz?: number}} [options]
 * @returns {Uint8Array}
 */
export function encodeResponsePayload(opcode, result = ERR_OK, value = null, options = {}) {
  assertIntRange(opcode, 0, 0xff, 'opcode', ERR_OUT_OF_RANGE, 'response');
  assertIntRange(result, 0, ERR_BUSY, 'result', ERR_OUT_OF_RANGE, 'response');
  if (result !== ERR_OK) {
    if (value !== undefined && value !== null) {
      fail(ERR_BAD_ARGUMENT, 'error responses carry no data', { field: 'value' });
    }
    return Uint8Array.of(opcode, result);
  }
  const data = encodeResponseData(opcode, value, options);
  const out = new Uint8Array(2 + data.length);
  out[0] = opcode;
  out[1] = result;
  out.set(data, 2);
  return out;
}

/**
 * Decode a response payload. Device error results decode normally (result
 * non-zero, value undefined); malformed response payloads throw ProtocolError.
 * @param {Uint8Array|ArrayBuffer|ArrayBufferView|number[]} input
 * @param {{maxFrequencyHz?: number}} [options]
 */
export function decodeResponsePayload(input, options = {}) {
  const payload = bytesOf(input, ERR_BAD_FRAME, 'response payload');
  if (payload.length < 2) {
    fail(ERR_BAD_FRAME, 'response payload must have opcode and result bytes', {
      reason: 'truncated',
    });
  }
  const opcode = payload[0];
  const result = payload[1];
  if (result > ERR_BUSY) {
    fail(ERR_OUT_OF_RANGE, `response result 0x${result.toString(16)} is reserved`, {
      field: 'result',
    });
  }
  const data = payload.slice(2);
  if (result !== ERR_OK) {
    if (data.length !== 0) {
      fail(ERR_BAD_FRAME, 'error response must not carry data', {
        reason: 'data',
      });
    }
    return {
      opcode,
      result,
      resultName: errorCodeName(result),
      data,
      value: undefined,
    };
  }
  const value = decodeResponseData(opcode, data, options);
  return {
    opcode,
    result,
    resultName: errorCodeName(result),
    data,
    value,
  };
}

/** Encode a complete RESPONSE frame. */
export function encodeResponseFrame(
  seq,
  opcode,
  result = ERR_OK,
  value = null,
  options = {},
) {
  return encodeFrame({
    type: FRAME_TYPE.RESPONSE,
    seq,
    payload: encodeResponsePayload(opcode, result, value, options),
  });
}

/** Decode and validate a complete RESPONSE frame. */
export function decodeResponseFrame(input, options = {}) {
  const frame = decodeFrame(input);
  if (frame.type !== FRAME_TYPE.RESPONSE) {
    fail(ERR_BAD_FRAME, `expected RESPONSE frame type, got ${frame.type}`, {
      reason: 'type',
    });
  }
  const decoded = decodeResponsePayload(frame.payload, options);
  return {
    ...frame,
    ...decoded,
  };
}

// ---------------------------------------------------------------------------
// Notifications (§4.4, §7.5)
// ---------------------------------------------------------------------------

/** Encode a complete STATUS notification (type=NOTIFICATION, opcode 0x70). */
export function encodeStatusNotificationFrame(seq, status, options = {}) {
  const statusBytes = encodeStatus(status, options);
  const payload = new Uint8Array(1 + STATUS_LEN);
  payload[0] = OPCODE.STATUS_NOTIFY;
  payload.set(statusBytes, 1);
  return encodeFrame({
    type: FRAME_TYPE.NOTIFICATION,
    seq,
    payload,
  });
}

/** Decode a complete STATUS notification frame. */
export function decodeNotificationFrame(input, options = {}) {
  const frame = decodeFrame(input);
  if (frame.type !== FRAME_TYPE.NOTIFICATION) {
    fail(ERR_BAD_FRAME, `expected NOTIFICATION frame type, got ${frame.type}`, {
      reason: 'type',
    });
  }
  if (frame.payload.length < 1) {
    fail(ERR_BAD_FRAME, 'notification payload is empty');
  }
  const opcode = frame.payload[0];
  if (opcode !== OPCODE.STATUS_NOTIFY) {
    fail(ERR_UNKNOWN_OPCODE, `notification opcode 0x${opcode.toString(16)} is unknown`);
  }
  const data = frame.payload.subarray(1);
  if (data.length !== STATUS_LEN) {
    fail(
      ERR_BAD_ARGUMENT,
      `STATUS notification payload data must be ${STATUS_LEN} bytes, got ${data.length}`,
      { field: 'payload' },
    );
  }
  return {
    ...frame,
    opcode,
    status: decodeStatus(data, options),
  };
}

// ---------------------------------------------------------------------------
// Preset NVS blob envelope (§7.4.6) — serialization only, not a BLE message
// ---------------------------------------------------------------------------

/**
 * Encode a stored preset blob: BWP1 magic, version 1, loop metadata, step
 * count, blob length, 24-byte NUL-padded name, 26-byte steps and CRC-16.
 * @param {{name:string,loop_mode:number,loop_count:number,steps:object[]}} preset
 * @param {{maxFrequencyHz?: number}} [options]
 * @returns {Uint8Array}
 */
export function encodePresetBlob(preset, options = {}) {
  assertObject(preset, 'preset blob input');
  const loop_mode = requireField(preset, 'loop_mode', 'preset blob');
  const loop_count = requireField(preset, 'loop_count', 'preset blob');
  validateLoopFields(loop_mode, loop_count);
  const name = validateName(requireField(preset, 'name', 'preset blob'), 'name');
  const steps = requireField(preset, 'steps', 'preset blob');
  if (!Array.isArray(steps) || steps.length < 1 || steps.length > MAX_SEQUENCE_STEPS) {
    fail(
      ERR_BAD_ARGUMENT,
      `preset blob steps must contain 1..${MAX_SEQUENCE_STEPS} steps`,
      { field: 'steps' },
    );
  }
  const stepBytes = steps.map((step) => encodeSequenceStep(step, options));
  const blobLen = PRESET_BLOB_OVERHEAD + steps.length * SEQUENCE_STEP_LEN;
  if (blobLen > MAX_PRESET_BLOB_LEN) {
    fail(ERR_FRAME_TOO_LARGE, 'preset blob exceeds maximum size');
  }
  const out = new Uint8Array(blobLen);
  out.set(PRESET_BLOB_MAGIC, 0);
  out[4] = PRESET_BLOB_VERSION;
  out[5] = loop_mode;
  writeU16(out, 6, loop_count);
  writeU16(out, 8, steps.length);
  writeU16(out, 10, blobLen);
  out.set(encodeFixedAscii(name.name, MAX_PRESET_NAME_LEN, 'name'), 12);
  for (let i = 0; i < stepBytes.length; i++) {
    out.set(stepBytes[i], PRESET_BLOB_HEADER_LEN + i * SEQUENCE_STEP_LEN);
  }
  const crc = crc16CcittFalse(out.subarray(0, out.length - CRC16_LEN));
  writeU16(out, out.length - CRC16_LEN, crc);
  return out;
}

/**
 * Decode and validate a stored preset blob. Any corruption/wrong length/CRC/
 * invalid field throws ERR_PRESET_INVALID.
 * @param {Uint8Array|ArrayBuffer|ArrayBufferView|number[]} input
 * @param {{maxFrequencyHz?: number}} [options]
 */
export function decodePresetBlob(input, options = {}) {
  const failInvalid = (message, details) =>
    fail(ERR_PRESET_INVALID, message, details);
  let bytes;
  try {
    bytes = bytesOf(input, ERR_PRESET_INVALID, 'preset blob');
  } catch (err) {
    if (err instanceof ProtocolError) throw err;
    throw new ProtocolError(ERR_PRESET_INVALID, 'invalid preset blob input');
  }
  if (bytes.length < PRESET_BLOB_OVERHEAD) {
    failInvalid(`preset blob truncated (${bytes.length} bytes)`);
  }
  for (let i = 0; i < PRESET_BLOB_MAGIC.length; i++) {
    if (bytes[i] !== PRESET_BLOB_MAGIC[i]) {
      failInvalid('preset blob magic mismatch');
    }
  }
  if (bytes[4] !== PRESET_BLOB_VERSION) {
    failInvalid(`unsupported preset blob version ${bytes[4]}`);
  }
  const loop_mode = bytes[5];
  const loop_count = readU16(bytes, 6);
  try {
    validateLoopFields(loop_mode, loop_count);
  } catch {
    failInvalid('preset blob has invalid loop metadata');
  }
  const step_count = readU16(bytes, 8);
  if (step_count < 1 || step_count > MAX_SEQUENCE_STEPS) {
    failInvalid(`preset blob step_count ${step_count} out of range`);
  }
  const expectedLen = PRESET_BLOB_OVERHEAD + step_count * SEQUENCE_STEP_LEN;
  if (expectedLen > MAX_PRESET_BLOB_LEN) {
    failInvalid('preset blob step_count exceeds maximum');
  }
  const blob_len = readU16(bytes, 10);
  if (blob_len !== expectedLen) {
    failInvalid(
      `preset blob blob_len ${blob_len} does not match step_count (expected ${expectedLen})`,
    );
  }
  if (bytes.length !== expectedLen) {
    failInvalid(
      `preset blob length ${bytes.length} does not match blob_len ${blob_len}`,
    );
  }
  const storedCrc = readU16(bytes, expectedLen - CRC16_LEN);
  const computedCrc = crc16CcittFalse(bytes.subarray(0, expectedLen - CRC16_LEN));
  if (storedCrc !== computedCrc) {
    failInvalid('preset blob CRC mismatch');
  }
  let name;
  try {
    name = decodeFixedAscii(
      bytes,
      12,
      MAX_PRESET_NAME_LEN,
      'name',
      ERR_PRESET_INVALID,
    );
  } catch (err) {
    if (err instanceof ProtocolError) {
      throw new ProtocolError(ERR_PRESET_INVALID, `preset blob invalid name: ${err.message}`);
    }
    throw err;
  }
  const steps = [];
  for (let i = 0; i < step_count; i++) {
    const start = PRESET_BLOB_HEADER_LEN + i * SEQUENCE_STEP_LEN;
    try {
      steps.push(
        decodeSequenceStep(bytes.subarray(start, start + SEQUENCE_STEP_LEN), options),
      );
    } catch (err) {
      if (err instanceof ProtocolError) {
        throw new ProtocolError(
          ERR_PRESET_INVALID,
          `preset blob step ${i} invalid: ${err.message}`,
          { cause: err },
        );
      }
      throw err;
    }
  }
  return {
    blob_version: PRESET_BLOB_VERSION,
    loop_mode,
    loop_count,
    name,
    steps,
  };
}
