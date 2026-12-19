/**
 * BlueWave Web Bluetooth connection and chunked GATT transport.
 *
 * Browser-only code lives here, but the chunking/ACK/timeout/retry/heartbeat
 * logic has a pure boundary: `BleTransport` accepts a characteristic-like
 * writer (and injectable timers/clock) so Node tests can drive it with a mock
 * characteristic. All frame/chunk bytes come from `protocol.js`.
 */

import {
  COMMAND_RX_UUID,
  ERR_OK,
  FRAME_TYPE,
  HEARTBEAT_RECOMMENDED_MS,
  LEASE_TIMEOUT_MS,
  OPCODE,
  SERVICE_UUID,
  STATUS_TX_UUID,
  ChunkAssembler,
  ProtocolError,
  decodeFrame,
  decodeNotificationFrame,
  decodeResponseFrame,
  encodeCommandPayload,
  encodeFrame,
  errorCodeName,
  splitChunks,
} from './protocol.js';

export const DEFAULT_RESPONSE_TIMEOUT_MS = 1000;
export const DEFAULT_MAX_WRITE_ATTEMPTS = 3;
export const DEFAULT_MAX_FRAME_ATTEMPTS = 3;
// Older aliases kept for callers that used the first draft names.
export const DEFAULT_WRITE_ATTEMPTS = DEFAULT_MAX_WRITE_ATTEMPTS;
export const DEFAULT_FRAME_ATTEMPTS = DEFAULT_MAX_FRAME_ATTEMPTS;
export const DEFAULT_MAX_QUEUE_LENGTH = 8;

/**
 * Commands safe to retransmit from offset 0 after a complete-frame response
 * timeout (docs/protocol.md §4.1 rule 4). Non-listed commands are rejected
 * with a timeout error so callers can resync (e.g. SEQ_STATUS for SEQ_APPEND)
 * before retrying.
 */
export const WHOLE_FRAME_RETRY_SAFE_OPCODES = Object.freeze(
  new Set([
    OPCODE.PING,
    OPCODE.INFO,
    OPCODE.GET_STATUS,
    OPCODE.SET_MOTOR,
    OPCODE.SET_RUN,
    OPCODE.SET_GLOBAL,
    OPCODE.ALL_STOP,
    OPCODE.SEQ_CLEAR,
    OPCODE.SEQ_START,
    OPCODE.SEQ_STATUS,
    OPCODE.LIST_PRESETS,
    OPCODE.SET_AUTOPLAY,
  ]),
);

/** @param {number} opcode */
export function isWholeFrameRetrySafe(opcode) {
  return WHOLE_FRAME_RETRY_SAFE_OPCODES.has(opcode);
}

/**
 * Typed error surfaced by the transport. Device rejections become
 * `DeviceError` (carrying the numeric protocol code); local transport
 * failures carry `kind` such as `timeout`, `disconnected`, `write-failed`,
 * `queue-full`, `protocol`, `gatt`, `cancelled`, `permission`,
 * `notifications-failed`, `insecure-context`, `unsupported`, `configuration`.
 */
export class TransportError extends Error {
  constructor(kind, message, details = {}) {
    super(message);
    this.name = 'TransportError';
    this.kind = kind;
    this.code = details.code ?? null;
    this.codeName =
      details.codeName ??
      (typeof this.code === 'number' ? errorCodeName(this.code) : null);
    if (details.opcode !== undefined) this.opcode = details.opcode;
    if (details.seq !== undefined) this.seq = details.seq;
    if (details.attempts !== undefined) this.attempts = details.attempts;
    if (details.cause !== undefined) this.cause = details.cause;
  }
}

export class BleTransportError extends TransportError {
  constructor(kind, message, details = {}) {
    super(kind, message, details);
    this.name = 'BleTransportError';
  }
}

/** A valid RESPONSE frame whose result code is non-zero. */
export class DeviceError extends BleTransportError {
  constructor(code, message, details = {}) {
    super('protocol', message, {
      ...details,
      code,
      codeName: details.codeName ?? errorCodeName(code),
    });
    this.name = 'DeviceError';
  }
}

function protocolErrorToTransport(err, fallbackKind = 'protocol-error') {
  if (err instanceof TransportError) return err;
  if (err instanceof ProtocolError) {
    const details = { code: err.code, codeName: err.codeName, cause: err };
    if (err.opcode !== undefined) details.opcode = err.opcode;
    if (err.seq !== undefined) details.seq = err.seq;
    return new BleTransportError(fallbackKind, err.message, details);
  }
  return new BleTransportError(
    fallbackKind,
    err && err.message ? err.message : String(err),
    { cause: err },
  );
}

/**
 * Pick the heartbeat cadence for a device-reported lease timeout. The
 * protocol recommends ~1000 ms; one third of the lease is a safety bound for
 * shorter leases.
 * @param {number} leaseTimeoutMs
 * @returns {number}
 */
export function heartbeatIntervalForLease(leaseTimeoutMs) {
  if (
    typeof leaseTimeoutMs !== 'number' ||
    !Number.isFinite(leaseTimeoutMs) ||
    leaseTimeoutMs < 1
  ) {
    throw new RangeError('leaseTimeoutMs must be a finite number >= 1');
  }
  const third = Math.max(1, Math.floor(leaseTimeoutMs / 3));
  return Math.min(HEARTBEAT_RECOMMENDED_MS, third);
}

function defaultSetTimer(fn, ms) {
  return globalThis.setTimeout(fn, ms);
}

function defaultClearTimer(id) {
  globalThis.clearTimeout(id);
}

function normalizeSetTimer(options) {
  if (typeof options.setTimer === 'function') return options.setTimer;
  if (typeof options.setTimeout === 'function') return options.setTimeout;
  return defaultSetTimer;
}

function normalizeClearTimer(options) {
  if (typeof options.clearTimer === 'function') return options.clearTimer;
  if (typeof options.clearTimeout === 'function') return options.clearTimeout;
  return defaultClearTimer;
}

function makeCancelSignal() {
  let cancelFn;
  const promise = new Promise((_, reject) => {
    cancelFn = reject;
  });
  // A cancellation is always observed by an in-flight race or checked before
  // use; swallow late rejections so aborting a job never becomes unhandled.
  promise.catch(() => {});
  return { promise, cancel: (err) => cancelFn(err) };
}

function isCancelError(err) {
  return err instanceof TransportError && err.kind === 'disconnected';
}

/**
 * Heartbeat / lease-refresh timer. Sends PING on a cadence derived from the
 * device-reported lease timeout, tracks lease remaining time and signals
 * lease expiry once.
 */
export class HeartbeatTimer {
  /**
   * @param {object} options
   * @param {() => Promise<void>} options.sendPing
   * @param {number} [options.leaseTimeoutMs=LEASE_TIMEOUT_MS]
   * @param {number} [options.heartbeatMs=HEARTBEAT_RECOMMENDED_MS]
   * @param {() => number} [options.now]
   * @param {(fn: Function, ms: number) => any} [options.setTimer]
   * @param {(id: any) => void} [options.clearTimer]
   * @param {(err: Error) => void} [options.onError]
   * @param {() => void} [options.onLeaseExpired]
   */
  constructor(options = {}) {
    if (typeof options.sendPing !== 'function') {
      throw new TypeError('HeartbeatTimer requires sendPing()');
    }
    const leaseTimeoutMs = options.leaseTimeoutMs ?? LEASE_TIMEOUT_MS;
    if (
      typeof leaseTimeoutMs !== 'number' ||
      !Number.isFinite(leaseTimeoutMs) ||
      leaseTimeoutMs < 1
    ) {
      throw new RangeError('leaseTimeoutMs must be a finite number >= 1');
    }
    const heartbeatMs = options.heartbeatMs ?? HEARTBEAT_RECOMMENDED_MS;
    if (
      typeof heartbeatMs !== 'number' ||
      !Number.isFinite(heartbeatMs) ||
      heartbeatMs <= 0
    ) {
      throw new RangeError('heartbeatMs must be a positive number');
    }
    this._sendPing = options.sendPing;
    this.leaseTimeoutMs = leaseTimeoutMs;
    this.heartbeatMs = heartbeatMs;
    this.intervalMs = Math.min(
      heartbeatMs,
      Math.max(1, Math.floor(leaseTimeoutMs / 3)),
    );
    this._now = typeof options.now === 'function' ? options.now : () => Date.now();
    this._setTimer = normalizeSetTimer(options);
    this._clearTimer = normalizeClearTimer(options);
    this._onError = typeof options.onError === 'function' ? options.onError : null;
    this._onLeaseExpired =
      typeof options.onLeaseExpired === 'function' ? options.onLeaseExpired : null;
    this.running = false;
    this._timerId = null;
    this._lastRefreshAt = 0;
    this._expiredNotified = false;
  }

  start() {
    if (this.running) return;
    this.running = true;
    this._lastRefreshAt = this._now();
    this._expiredNotified = false;
    this._schedule();
  }

  stop() {
    this.running = false;
    if (this._timerId !== null) {
      this._clearTimer(this._timerId);
      this._timerId = null;
    }
  }

  /** Any valid command resets the lease and pushes the next PING out. */
  noteRefresh() {
    this._lastRefreshAt = this._now();
    this._expiredNotified = false;
    if (this.running) this._schedule();
  }

  remainingMs() {
    if (!this.running) return 0;
    const elapsed = Math.max(0, this._now() - this._lastRefreshAt);
    return Math.max(0, this.leaseTimeoutMs - elapsed);
  }

  _schedule() {
    if (!this.running) return;
    if (this._timerId !== null) {
      this._clearTimer(this._timerId);
      this._timerId = null;
    }
    this._timerId = this._setTimer(() => {
      this._timerId = null;
      if (this.running) return this._tick();
      return undefined;
    }, this.intervalMs);
  }

  async _tick() {
    if (!this.running) return;
    try {
      await this._sendPing();
      if (!this.running) return;
      this.noteRefresh();
    } catch (err) {
      if (!this.running) return;
      if (this._onError) {
        try {
          this._onError(err);
        } catch {
          // Reporting callback errors must not break the heartbeat loop.
        }
      }
      const elapsed = Math.max(0, this._now() - this._lastRefreshAt);
      if (elapsed >= this.leaseTimeoutMs && !this._expiredNotified) {
        this._expiredNotified = true;
        if (this._onLeaseExpired) {
          try {
            this._onLeaseExpired();
          } catch {
            // Lease-expiry callback errors must not break the heartbeat loop.
          }
        }
      }
      this._schedule();
    }
  }
}

/**
 * Write one chunk to a characteristic-like object using Write With Response
 * (required for multi-chunk frames; also used for single-chunk frames so ATT
 * acknowledges every write). Falls back to legacy `writeValue` when the
 * Web Bluetooth implementation predates `writeValueWithResponse`.
 * @param {object} characteristic
 * @param {Uint8Array} chunk
 * @param {{withResponse?: boolean}} [options]
 */
export async function writeCharacteristicChunk(
  characteristic,
  chunk,
  options = {},
) {
  const { withResponse = true } = options;
  if (!characteristic) {
    throw new BleTransportError(
      'configuration',
      'No command RX characteristic is available.',
    );
  }
  const data = chunk instanceof Uint8Array ? chunk : new Uint8Array(chunk);
  if (withResponse) {
    if (typeof characteristic.writeValueWithResponse === 'function') {
      return characteristic.writeValueWithResponse(data);
    }
    if (typeof characteristic.writeValue === 'function') {
      return characteristic.writeValue(data);
    }
    throw new BleTransportError(
      'unsupported',
      'The command RX characteristic does not support Write With Response.',
    );
  }
  if (typeof characteristic.writeValueWithoutResponse === 'function') {
    return characteristic.writeValueWithoutResponse(data);
  }
  if (typeof characteristic.writeValue === 'function') {
    return characteristic.writeValue(data);
  }
  throw new BleTransportError(
    'unsupported',
    'The command RX characteristic does not support writes.',
  );
}

/**
 * Create a writer function from a characteristic-like object. Supports
 * `writeValueWithResponse` and legacy `writeValue`; fails early with a typed
 * error if neither is present.
 * @param {object} characteristic
 * @returns {(chunk: Uint8Array) => Promise<void>}
 */
export function makeCharacteristicWriter(characteristic) {
  if (!characteristic) {
    throw new TransportError(
      'configuration',
      'makeCharacteristicWriter requires a characteristic object.',
    );
  }
  const hasWithResponse =
    typeof characteristic.writeValueWithResponse === 'function';
  const hasLegacy = typeof characteristic.writeValue === 'function';
  if (!hasWithResponse && !hasLegacy) {
    throw new TransportError(
      'unsupported',
      'Characteristic supports neither writeValueWithResponse nor writeValue.',
    );
  }
  return (chunk) =>
    writeCharacteristicChunk(characteristic, chunk, { withResponse: true });
}

/**
 * Chunked GATT transport for protocol v1.
 *
 * Serializes one command frame at a time (bounded FIFO), writes its chunks
 * sequentially with Write With Response, retries failed writes at the same
 * offset, reassembles notifications and matches RESPONSE frames by seq.
 */
export class BleTransport {
  /**
   * @param {object} options
   * @param {object} [options.characteristic] Command RX characteristic-like object.
   * @param {(chunk: Uint8Array, meta: {withResponse: boolean}) => Promise<void>} [options.writeChunk]
   *   Override writer (primarily for tests); defaults to the characteristic.
   * @param {number} [options.responseTimeoutMs]
   * @param {number} [options.maxWriteAttempts]
   * @param {number} [options.maxFrameAttempts]
   * @param {number} [options.maxQueueLength]
   * @param {number} [options.leaseTimeoutMs]
   * @param {number} [options.heartbeatIntervalMs] Optional fixed override for tests.
   * @param {() => number} [options.now] Monotonic clock in ms (assembler timeout).
   * @param {(fn: Function, ms: number) => any} [options.setTimer]
   * @param {(id: any) => void} [options.clearTimer]
   * @param {(status: object, frame: object) => void} [options.onStatus]
   * @param {(frame: object) => void} [options.onNotification]
   * @param {(error: Error) => void} [options.onError]
   * @param {object} [options.protocolOptions] Codec options such as maxFrequencyHz.
   */
  constructor(options = {}) {
    this._characteristic = options.characteristic ?? null;
    if (typeof options.writeChunk === 'function') {
      this._writeChunkFn = options.writeChunk;
    } else if (this._characteristic) {
      try {
        this._writeChunkFn = makeCharacteristicWriter(this._characteristic);
      } catch {
        this._writeChunkFn = (chunk, meta) =>
          writeCharacteristicChunk(this._characteristic, chunk, meta);
      }
    } else {
      this._writeChunkFn = (chunk, meta) =>
        writeCharacteristicChunk(this._characteristic, chunk, meta);
    }
    this._responseTimeoutMs =
      options.responseTimeoutMs ?? DEFAULT_RESPONSE_TIMEOUT_MS;
    this._writeAttempts =
      options.maxWriteAttempts ??
      options.writeAttempts ??
      DEFAULT_MAX_WRITE_ATTEMPTS;
    this._frameAttempts =
      options.maxFrameAttempts ??
      options.frameAttempts ??
      DEFAULT_MAX_FRAME_ATTEMPTS;
    this._maxQueueLength = options.maxQueueLength ?? DEFAULT_MAX_QUEUE_LENGTH;
    this._leaseTimeoutMs = options.leaseTimeoutMs ?? LEASE_TIMEOUT_MS;
    this._heartbeatIntervalOverride =
      options.heartbeatIntervalMs === undefined
        ? null
        : options.heartbeatIntervalMs;
    this._now = typeof options.now === 'function' ? options.now : () => Date.now();
    this._setTimer = normalizeSetTimer(options);
    this._clearTimer = normalizeClearTimer(options);
    this._onStatus = typeof options.onStatus === 'function' ? options.onStatus : null;
    this._onNotification =
      typeof options.onNotification === 'function'
        ? options.onNotification
        : null;
    this._onError = typeof options.onError === 'function' ? options.onError : null;
    this._protocolOptions = { ...(options.protocolOptions ?? {}) };

    this._assembler = new ChunkAssembler();
    this._nextSeq = 1;
    this._queue = [];
    this._active = null;
    this._disconnected = false;

    this._heartbeatActive = false;
    this._heartbeatTimer = null;
    this._heartbeatIntervalMs = this._computeHeartbeatInterval();
  }

  _computeHeartbeatInterval() {
    if (this._heartbeatIntervalOverride !== null) {
      if (
        typeof this._heartbeatIntervalOverride !== 'number' ||
        !Number.isFinite(this._heartbeatIntervalOverride) ||
        this._heartbeatIntervalOverride <= 0
      ) {
        throw new RangeError('heartbeatIntervalMs must be a positive number');
      }
      return this._heartbeatIntervalOverride;
    }
    return heartbeatIntervalForLease(this._leaseTimeoutMs);
  }

  /** Merge codec options (e.g. maxFrequencyHz reported by INFO). */
  setProtocolOptions(options = {}) {
    this._protocolOptions = { ...this._protocolOptions, ...options };
  }

  /** Current heartbeat cadence in ms. */
  get heartbeatIntervalMs() {
    return this._heartbeatIntervalMs;
  }

  get connected() {
    return !this._disconnected;
  }

  get isDisconnected() {
    return this._disconnected;
  }

  get hasActiveCommand() {
    return this._active !== null;
  }

  get queuedCommandCount() {
    return this._queue.length;
  }

  /** In-flight plus queued command count. */
  get pendingCount() {
    return (this._active ? 1 : 0) + this._queue.length;
  }

  _nextSequence() {
    const seq = this._nextSeq;
    this._nextSeq = (seq + 1) & 0xffff;
    return seq;
  }

  /**
   * Queue and send a protocol command frame.
   * @param {number} opcode
   * @param {object} [args]
   * @returns {Promise<object>} Decoded RESPONSE frame (result === OK).
   */
  sendCommand(opcode, args = {}) {
    if (this._disconnected) {
      return Promise.reject(
        new BleTransportError(
          'disconnected',
          'The Bluetooth link is disconnected.',
        ),
      );
    }
    let seq;
    let payload;
    let frame;
    try {
      const protocolOptions = { ...this._protocolOptions };
      payload = encodeCommandPayload(opcode, args, protocolOptions);
      seq = this._nextSequence();
      frame = encodeFrame({ type: FRAME_TYPE.COMMAND, seq, payload });
    } catch (err) {
      return Promise.reject(err);
    }
    if (this._queue.length >= this._maxQueueLength) {
      return Promise.reject(
        new BleTransportError(
          'queue-full',
          `Command queue is full (${this._maxQueueLength} pending); wait for responses before sending more.`,
          { opcode, seq },
        ),
      );
    }
    return new Promise((resolve, reject) => {
      const job = {
        opcode,
        payload,
        seq,
        frame,
        resolve,
        reject,
        finished: false,
        response: null,
        responseTimer: null,
        earlyResponse: null,
        staleSeqs: new Set(),
        cancelSignal: makeCancelSignal(),
      };
      this._queue.push(job);
      this._pump();
    });
  }

  _pump() {
    if (this._active || this._disconnected) return;
    const job = this._queue.shift();
    if (!job) return;
    this._active = job;
    this._executeJob(job).then(
      (response) => this._finishJob(job, null, response),
      (error) => this._finishJob(job, error),
    );
  }

  _finishJob(job, error, response) {
    if (job.finished) return;
    job.finished = true;
    if (job.responseTimer !== null) {
      this._clearTimer(job.responseTimer);
      job.responseTimer = null;
    }
    if (this._active === job) this._active = null;
    if (error) job.reject(error);
    else job.resolve(response);
    if (!this._disconnected) {
      this._noteActivity();
      this._pump();
    }
  }

  _disconnectedForJob(job) {
    return new BleTransportError(
      'disconnected',
      'The Bluetooth link is disconnected.',
      { opcode: job.opcode, seq: job.seq },
    );
  }

  async _executeJob(job) {
    let frameAttempt = 0;
    for (;;) {
      if (job.finished || this._disconnected) {
        throw this._disconnectedForJob(job);
      }
      frameAttempt += 1;
      if (frameAttempt > 1) {
        // Whole-frame retransmit is a new transaction with a fresh seq.
        job.staleSeqs.add(job.seq);
        job.seq = this._nextSequence();
        job.frame = encodeFrame({
          type: FRAME_TYPE.COMMAND,
          seq: job.seq,
          payload: job.payload,
        });
      }
      const chunks = splitChunks(job.frame);
      job.earlyResponse = null;
      for (const chunk of chunks) {
        await this._writeChunkWithRetry(job, chunk);
        if (job.finished || this._disconnected) {
          throw this._disconnectedForJob(job);
        }
      }
      let response;
      try {
        response = await this._waitForResponse(job);
      } catch (err) {
        if (err && err.kind === 'timeout') {
          if (
            frameAttempt < this._frameAttempts &&
            isWholeFrameRetrySafe(job.opcode)
          ) {
            continue;
          }
          throw err;
        }
        throw err;
      }
      if (response.result !== ERR_OK) {
        throw new DeviceError(
          response.result,
          `Device rejected opcode 0x${response.opcode
            .toString(16)
            .padStart(2, '0')} with ${response.resultName} (0x${response.result
            .toString(16)
            .padStart(2, '0')})`,
          {
            codeName: response.resultName,
            opcode: response.opcode,
            seq: response.seq,
          },
        );
      }
      return response;
    }
  }

  async _writeChunkWithRetry(job, chunk) {
    let lastError = null;
    for (let attempt = 1; attempt <= this._writeAttempts; attempt += 1) {
      if (job.finished || this._disconnected) {
        throw this._disconnectedForJob(job);
      }
      try {
        const writePromise = this._writeChunkFn(chunk, { withResponse: true });
        await Promise.race([
          Promise.resolve(writePromise),
          job.cancelSignal.promise,
        ]);
        return;
      } catch (err) {
        if (isCancelError(err) || this._disconnected) {
          throw this._disconnectedForJob(job);
        }
        lastError = err;
      }
    }
    throw new BleTransportError(
      'write-failed',
      `Bluetooth write failed after ${this._writeAttempts} attempts: ${
        lastError && lastError.message ? lastError.message : String(lastError)
      }`,
      {
        opcode: job.opcode,
        seq: job.seq,
        attempts: this._writeAttempts,
        cause: lastError,
      },
    );
  }

  _waitForResponse(job) {
    return new Promise((resolve, reject) => {
      if (job.finished || this._disconnected) {
        reject(this._disconnectedForJob(job));
        return;
      }
      if (job.earlyResponse !== null) {
        const early = job.earlyResponse;
        job.earlyResponse = null;
        if (early.error) reject(early.error);
        else resolve(early.response);
        return;
      }
      const waiter = { resolve, reject };
      job.response = waiter;
      job.responseTimer = this._setTimer(() => {
        if (job.response !== waiter) return;
        job.response = null;
        job.responseTimer = null;
        reject(
          new BleTransportError(
            'timeout',
            `Timed out after ${this._responseTimeoutMs} ms waiting for a response to opcode 0x${job.opcode
              .toString(16)
              .padStart(2, '0')}.`,
            { opcode: job.opcode, seq: job.seq },
          ),
        );
      }, this._responseTimeoutMs);
    });
  }

  _deliverResponse(job, response, error = null) {
    if (job.finished) return;
    if (job.responseTimer !== null) {
      this._clearTimer(job.responseTimer);
      job.responseTimer = null;
    }
    const waiter = job.response;
    if (waiter) {
      job.response = null;
      if (error) waiter.reject(error);
      else waiter.resolve(response);
    } else {
      job.earlyResponse = { response, error };
    }
  }

  /**
   * Feed one Status TX notification chunk with an explicit timestamp.
   * @param {ArrayBuffer|ArrayBufferView|Uint8Array|number[]} chunk
   * @param {number} [nowMs]
   * @returns {object|null} Decoded NOTIFICATION frame when one completes.
   */
  feedNotification(chunk, nowMs = this._now()) {
    if (this._disconnected) return null;
    let frameBytes;
    try {
      frameBytes = this._assembler.feed(chunk, nowMs);
    } catch (err) {
      if (err instanceof ProtocolError) {
        if (
          this._active &&
          typeof err.seq === 'number' &&
          err.seq === this._active.seq
        ) {
          this._deliverResponse(
            this._active,
            null,
            protocolErrorToTransport(err, 'protocol-error'),
          );
        }
        this._emitError(err);
      } else {
        this._emitError(protocolErrorToTransport(err, 'protocol-error'));
      }
      return null;
    }
    if (frameBytes === null) return null;
    return this._handleFrame(frameBytes);
  }

  /** Feed one Status TX notification chunk using the transport's clock. */
  handleNotificationChunk(input) {
    return this.feedNotification(input, this._now());
  }

  _handleFrame(frameBytes) {
    let frame;
    try {
      frame = decodeFrame(frameBytes);
    } catch (err) {
      this._emitError(
        err instanceof ProtocolError
          ? err
          : protocolErrorToTransport(err, 'protocol-error'),
      );
      return null;
    }
    if (frame.type === FRAME_TYPE.RESPONSE) {
      this._handleResponseFrame(frameBytes, frame);
      return null;
    }
    if (frame.type === FRAME_TYPE.NOTIFICATION) {
      let note;
      try {
        note = decodeNotificationFrame(frameBytes, this._protocolOptions);
      } catch (err) {
        this._emitError(
          err instanceof ProtocolError
            ? err
            : protocolErrorToTransport(err, 'protocol-error'),
        );
        return null;
      }
      this._notify(note);
      return note;
    }
    this._emitError(
      new BleTransportError(
        'protocol',
        `Unexpected frame type 0x${frame.type.toString(16)} received from device.`,
        { seq: frame.seq },
      ),
    );
    return null;
  }

  _handleResponseFrame(frameBytes, frame) {
    let response;
    try {
      response = decodeResponseFrame(frameBytes, this._protocolOptions);
    } catch (err) {
      this._emitError(
        err instanceof ProtocolError
          ? err
          : protocolErrorToTransport(err, 'protocol-error'),
      );
      if (this._active && this._active.seq === frame.seq) {
        this._deliverResponse(
          this._active,
          null,
          protocolErrorToTransport(err, 'protocol-error'),
        );
      }
      return;
    }
    const active = this._active;
    if (!active || active.seq !== response.seq) {
      if (active && active.staleSeqs.has(response.seq)) return;
      this._emitError(
        new BleTransportError(
          'protocol',
          `Unexpected response with seq ${response.seq} (opcode 0x${response.opcode
            .toString(16)
            .padStart(2, '0')}); no matching command is in flight.`,
          { opcode: response.opcode, seq: response.seq },
        ),
      );
      return;
    }
    if (response.opcode !== active.opcode) {
      const error = new BleTransportError(
        'protocol',
        `Response opcode 0x${response.opcode
          .toString(16)
          .padStart(2, '0')} does not match request opcode 0x${active.opcode
          .toString(16)
          .padStart(2, '0')}.`,
        {
          opcode: active.opcode,
          seq: active.seq,
        },
      );
      this._deliverResponse(active, null, error);
      this._emitError(error);
      return;
    }
    this._deliverResponse(active, response);
  }

  _notify(frame) {
    if (this._onNotification) {
      try {
        this._onNotification(frame);
      } catch (err) {
        this._emitError(
          new BleTransportError(
            'handler',
            `onNotification callback failed: ${
              err && err.message ? err.message : String(err)
            }`,
            { cause: err },
          ),
        );
      }
    }
    if (this._onStatus) {
      try {
        this._onStatus(frame.status, frame);
      } catch (err) {
        this._emitError(
          new BleTransportError(
            'handler',
            `onStatus callback failed: ${
              err && err.message ? err.message : String(err)
            }`,
            { cause: err },
          ),
        );
      }
    }
  }

  _emitError(error) {
    if (!this._onError) return;
    try {
      this._onError(error);
    } catch {
      // UI/reporting callbacks must not destabilize transport delivery.
    }
  }

  startHeartbeat(leaseTimeoutMs = this._leaseTimeoutMs) {
    if (this._disconnected) return this._heartbeatIntervalMs;
    this._leaseTimeoutMs = leaseTimeoutMs;
    this._heartbeatIntervalMs = this._computeHeartbeatInterval();
    this._heartbeatActive = true;
    this._scheduleHeartbeat();
    return this._heartbeatIntervalMs;
  }

  stopHeartbeat() {
    this._heartbeatActive = false;
    this._clearHeartbeatTimer();
  }

  _clearHeartbeatTimer() {
    if (this._heartbeatTimer !== null) {
      this._clearTimer(this._heartbeatTimer);
      this._heartbeatTimer = null;
    }
  }

  _scheduleHeartbeat() {
    this._clearHeartbeatTimer();
    if (!this._heartbeatActive || this._disconnected) return;
    this._heartbeatTimer = this._setTimer(() => {
      this._heartbeatTimer = null;
      this._heartbeatTick();
    }, this._heartbeatIntervalMs);
  }

  _heartbeatTick() {
    if (!this._heartbeatActive || this._disconnected) return;
    if (this._active || this._queue.length > 0) {
      this._scheduleHeartbeat();
      return;
    }
    Promise.resolve()
      .then(() => this.sendCommand(OPCODE.PING))
      .catch((err) => {
        if (!this._disconnected && !isCancelError(err)) this._emitError(err);
      })
      .finally(() => {
        if (
          this._heartbeatActive &&
          !this._disconnected &&
          this._heartbeatTimer === null
        ) {
          this._scheduleHeartbeat();
        }
      });
  }

  _noteActivity() {
    if (this._heartbeatActive && !this._disconnected) {
      this._scheduleHeartbeat();
    }
  }

  /** Abort the active command, reject queued jobs and clear timers. */
  handleDisconnected(reason = null) {
    if (this._disconnected) return;
    this._disconnected = true;
    this._heartbeatActive = false;
    this._clearHeartbeatTimer();
    this._assembler.reset();
    const active = this._active;
    if (active) {
      this._active = null;
      this._abortJob(active, reason);
    }
    const queued = this._queue.splice(0);
    for (const job of queued) this._abortJob(job, reason);
  }

  handleDisconnect(reason = null) {
    this.handleDisconnected(reason);
  }

  _abortJob(job, reason) {
    if (job.finished) return;
    job.finished = true;
    if (job.responseTimer !== null) {
      this._clearTimer(job.responseTimer);
      job.responseTimer = null;
    }
    const error = new BleTransportError(
      'disconnected',
      reason
        ? `The Bluetooth link is disconnected (${reason}).`
        : 'The Bluetooth link is disconnected.',
      { opcode: job.opcode, seq: job.seq },
    );
    const waiter = job.response;
    job.response = null;
    job.cancelSignal.cancel(error);
    if (waiter) waiter.reject(error);
    job.reject(error);
  }
}

/**
 * Check secure-context and Web Bluetooth availability. Supports two calling
 * styles:
 *   checkEnvironment(navigatorObj, isSecureContext)  (tests/legacy)
 *   checkEnvironment(windowLikeObject)               (page bootstrap)
 * Returns `{ok, reason, message, secureContext, bluetoothSupported}`.
 * Never calls requestDevice.
 */
export function checkEnvironment(navigatorOrWindow, isSecureContextArg) {
  let navigatorObj;
  let secureContext;
  if (arguments.length >= 2) {
    navigatorObj = navigatorOrWindow;
    secureContext = isSecureContextArg === true;
  } else {
    const env = navigatorOrWindow;
    secureContext = Boolean(env && env.isSecureContext === true);
    navigatorObj = env && env.navigator ? env.navigator : env;
  }
  const bluetooth =
    navigatorObj && navigatorObj.bluetooth ? navigatorObj.bluetooth : null;
  const bluetoothSupported = Boolean(
    bluetooth && typeof bluetooth.requestDevice === 'function',
  );
  if (!secureContext) {
    return Object.freeze({
      ok: false,
      secureContext,
      bluetoothSupported,
      reason: 'insecure-context',
      message:
        'BlueWave needs a secure context for Web Bluetooth. Open it over HTTPS (the GitHub Pages URL) or http://localhost during development.',
    });
  }
  if (!bluetoothSupported) {
    return Object.freeze({
      ok: false,
      secureContext,
      bluetoothSupported,
      reason: 'unsupported',
      message:
        'This browser does not support Web Bluetooth. Use Chrome or Edge on desktop or Android over HTTPS or localhost. Connect stays disabled.',
    });
  }
  return Object.freeze({
    ok: true,
    secureContext,
    bluetoothSupported,
    reason: null,
    message: '',
  });
}

function wrapRequestDeviceError(err) {
  if (err instanceof TransportError) return err;
  const name = err && err.name ? err.name : 'Error';
  if (name === 'NotFoundError') {
    return new BleTransportError(
      'cancelled',
      'No Bluetooth device was selected. Click Connect to try again.',
      { cause: err },
    );
  }
  if (name === 'NotAllowedError' || name === 'SecurityError') {
    return new BleTransportError(
      'permission',
      'Bluetooth access was blocked. Click Connect directly on a secure page and allow Bluetooth access.',
      { cause: err },
    );
  }
  return new BleTransportError(
    'gatt',
    `Could not request the BlueWave device (${name}): ${
      err && err.message ? err.message : String(err)
    }`,
    { cause: err },
  );
}

function wrapGattError(err, context) {
  if (err instanceof TransportError) return err;
  const name = err && err.name ? err.name : 'Error';
  const message = err && err.message ? err.message : String(err);
  return new BleTransportError(
    'gatt',
    `${context} (${name}): ${message}`,
    { cause: err },
  );
}

function valueToBytes(value) {
  if (!value) return null;
  if (value instanceof Uint8Array) return value;
  if (value instanceof ArrayBuffer) return new Uint8Array(value);
  if (ArrayBuffer.isView(value)) {
    return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
  }
  if (typeof value.length === 'number') {
    return Uint8Array.from(value);
  }
  return null;
}

/**
 * Connect to a BlueWave device per docs/protocol.md §2.
 *
 * Preferred call style:
 *   connectBlueWave({ navigatorObj, isSecureContext, onNotification, onStatus,
 *                     onError, onDisconnected, transportOptions, autoHeartbeat })
 *
 * Also accepts `(bluetooth, options)` for direct tests/callers. Capability and
 * secure-context are checked before calling `requestDevice`; `requestDevice`
 * is called synchronously inside the initiating user gesture and filtered by
 * the BlueWave service UUID. No pairing/encryption options are requested.
 */
export async function connectBlueWave(firstArg, legacyOptions = {}) {
  let options;
  let navigatorObj;
  let secureContext;

  if (firstArg && typeof firstArg.requestDevice === 'function') {
    options = legacyOptions;
    navigatorObj = { bluetooth: firstArg };
    secureContext =
      options.isSecureContext === undefined ? true : options.isSecureContext === true;
  } else {
    options = firstArg ?? {};
    navigatorObj = options.navigatorObj ?? options.navigator;
    secureContext = options.isSecureContext === true;
  }

  const environment = checkEnvironment(navigatorObj, secureContext);
  if (!environment.ok) {
    throw new BleTransportError(
      environment.reason,
      environment.message,
    );
  }
  const {
    onStatus = null,
    onNotification = null,
    onError = null,
    onDisconnected = null,
    transportOptions = {},
    autoHeartbeat = false,
  } = options;
  const bluetooth = navigatorObj.bluetooth;

  let device;
  try {
    device = await bluetooth.requestDevice({
      filters: [{ services: [SERVICE_UUID] }],
    });
  } catch (err) {
    throw wrapRequestDeviceError(err);
  }
  if (!device || !device.gatt) {
    throw new BleTransportError(
      'gatt',
      'The selected device does not expose a GATT server.',
    );
  }

  let server;
  let service;
  let commandCharacteristic;
  let statusCharacteristic;
  try {
    server = await device.gatt.connect();
    service = await server.getPrimaryService(SERVICE_UUID);
    commandCharacteristic = await service.getCharacteristic(COMMAND_RX_UUID);
    statusCharacteristic = await service.getCharacteristic(STATUS_TX_UUID);
  } catch (err) {
    try {
      if (device.gatt.connected) device.gatt.disconnect();
    } catch {
      // Ignore cleanup errors while reporting the original failure.
    }
    throw wrapGattError(err, 'Could not connect to the BlueWave GATT service');
  }

  const transport = new BleTransport({
    ...transportOptions,
    characteristic: commandCharacteristic,
    onStatus,
    onNotification,
    onError,
  });

  const handleValueChanged = (event) => {
    const value =
      event && event.target && event.target.value !== undefined
        ? event.target.value
        : statusCharacteristic.value;
    const bytes = valueToBytes(value);
    if (bytes) transport.handleNotificationChunk(bytes);
  };

  let disconnected = false;
  const handleGattDisconnected = () => {
    if (disconnected) return;
    disconnected = true;
    if (typeof device.removeEventListener === 'function') {
      device.removeEventListener('gattserverdisconnected', handleGattDisconnected);
    }
    if (typeof statusCharacteristic.removeEventListener === 'function') {
      statusCharacteristic.removeEventListener(
        'characteristicvaluechanged',
        handleValueChanged,
      );
    }
    transport.handleDisconnected();
    if (typeof onDisconnected === 'function') {
      try {
        onDisconnected();
      } catch {
        // UI callback errors must not surface as uncaught exceptions.
      }
    }
  };

  try {
    if (typeof statusCharacteristic.addEventListener === 'function') {
      statusCharacteristic.addEventListener(
        'characteristicvaluechanged',
        handleValueChanged,
      );
    }
    if (typeof device.addEventListener === 'function') {
      device.addEventListener('gattserverdisconnected', handleGattDisconnected);
    }
    await statusCharacteristic.startNotifications();
  } catch (err) {
    if (typeof statusCharacteristic.removeEventListener === 'function') {
      statusCharacteristic.removeEventListener(
        'characteristicvaluechanged',
        handleValueChanged,
      );
    }
    if (typeof device.removeEventListener === 'function') {
      device.removeEventListener('gattserverdisconnected', handleGattDisconnected);
    }
    try {
      if (device.gatt.connected) device.gatt.disconnect();
    } catch {
      // Ignore cleanup errors while reporting the original failure.
    }
    if (err instanceof TransportError) throw err;
    const name = err && err.name ? err.name : 'Error';
    const message = err && err.message ? err.message : String(err);
    throw new BleTransportError(
      'notifications-failed',
      `Could not enable Status TX notifications (${name}): ${message}`,
      { cause: err },
    );
  }

  if (autoHeartbeat) {
    transport.startHeartbeat(transportOptions.leaseTimeoutMs ?? LEASE_TIMEOUT_MS);
  }

  return {
    device,
    server,
    service,
    commandCharacteristic,
    statusCharacteristic,
    transport,
    get connected() {
      return !disconnected && device.gatt.connected !== false;
    },
    async disconnect() {
      if (disconnected) return;
      try {
        if (
          device.gatt &&
          device.gatt.connected &&
          typeof device.gatt.disconnect === 'function'
        ) {
          device.gatt.disconnect();
        }
      } catch {
        // The gattserverdisconnected handler still runs in finally below.
      } finally {
        handleGattDisconnected();
      }
    },
  };
}
