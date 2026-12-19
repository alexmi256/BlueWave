/**
 * Pure motor-panel control logic and live-update coalescing.
 *
 * This module has no DOM or Web Bluetooth dependencies so it runs unchanged
 * in the browser and in Node's built-in test runner. It owns:
 * - control ranges derived from device INFO (with protocol defaults);
 * - clamping/normalisation for the panel's numeric controls;
 * - building the protocol's SET_MOTOR / SET_RUN command arguments;
 * - the per-motor latest-wins coalescer (<= 20 Hz, one in-flight update and
 *   at most one pending latest value per motor).
 */

import {
  AMPLITUDE_CEILING_DEFAULT_PCT,
  AMPLITUDE_MAX_PCT,
  DEFAULT_MOTOR_PARAMS,
  FREQ_MIN_HZ,
  MOTOR_COUNT,
  OPCODE,
  PHASE_MAX_DEG,
  RAMP_MAX_MS,
  RAMP_MIN_MS,
  WAVEFORM,
} from './protocol.js';

/**
 * UI tactile-band frequency ceiling (issue #66). The protocol/firmware still
 * accept 20..DeviceInfo.max_frequency_hz (currently 1000 Hz); above ~250 Hz the
 * FOSTER 643235 moves out of the tactile band and only produces sound, so every
 * interactive UI path clamps to min(250 Hz, device-reported maximum).
 */
export const UI_FREQ_MAX_HZ = 250;

/** Maximum live update rate (docs/protocol.md §6.2 heartbeat cadence is separate). */
export const MAX_LIVE_UPDATE_RATE_HZ = 20;
export const MIN_LIVE_UPDATE_INTERVAL_MS = 1000 / MAX_LIVE_UPDATE_RATE_HZ; // 50 ms

/**
 * Increment for every UI range slider (issue #80): 5 units per arrow-key or
 * thumb movement. Paired number inputs stay at step 1 for fine entry.
 */
export const UI_SLIDER_STEP = 5;

export const CONTROL_LIMITS_DEFAULT = Object.freeze({
  frequency_min_hz: FREQ_MIN_HZ,
  frequency_max_hz: UI_FREQ_MAX_HZ,
  amplitude_min_pct: 0,
  amplitude_max_pct: AMPLITUDE_MAX_PCT,
  amplitude_ceiling_pct: AMPLITUDE_CEILING_DEFAULT_PCT,
  phase_min_deg: 0,
  phase_max_deg: PHASE_MAX_DEG,
  ramp_min_ms: RAMP_MIN_MS,
  ramp_max_ms: RAMP_MAX_MS,
});

function intInRange(value, min, max, fallback) {
  if (!Number.isInteger(value) || value < min || value > max) return fallback;
  return value;
}

/**
 * Derive the panel's input ranges from a decoded DeviceInfo (§7.1.2), falling
 * back to the protocol v1 defaults when INFO has not been read yet.
 * @param {object|null} info
 */
export function controlLimitsFromInfo(info) {
  if (!info || typeof info !== 'object') return { ...CONTROL_LIMITS_DEFAULT };
  const base = CONTROL_LIMITS_DEFAULT;
  let frequency_min_hz = intInRange(
    info.min_frequency_hz,
    FREQ_MIN_HZ,
    0xffff,
    base.frequency_min_hz,
  );
  let frequency_max_hz = intInRange(
    info.max_frequency_hz,
    FREQ_MIN_HZ,
    0xffff,
    base.frequency_max_hz,
  );
  // The reported device maximum is an upper bound only; the UI never exposes
  // or sends frequencies above its tactile-band ceiling.
  if (frequency_max_hz > UI_FREQ_MAX_HZ) {
    frequency_max_hz = UI_FREQ_MAX_HZ;
  }
  if (frequency_max_hz < frequency_min_hz) {
    frequency_min_hz = base.frequency_min_hz;
    frequency_max_hz = base.frequency_max_hz;
  }
  let ramp_min_ms = intInRange(
    info.min_ramp_ms,
    RAMP_MIN_MS,
    RAMP_MAX_MS,
    base.ramp_min_ms,
  );
  let ramp_max_ms = intInRange(
    info.max_ramp_ms,
    RAMP_MIN_MS,
    RAMP_MAX_MS,
    base.ramp_max_ms,
  );
  if (ramp_max_ms < ramp_min_ms) {
    ramp_min_ms = base.ramp_min_ms;
    ramp_max_ms = base.ramp_max_ms;
  }
  return {
    frequency_min_hz,
    frequency_max_hz,
    amplitude_min_pct: 0,
    amplitude_max_pct: AMPLITUDE_MAX_PCT,
    amplitude_ceiling_pct: intInRange(
      info.max_amplitude_pct,
      0,
      AMPLITUDE_MAX_PCT,
      base.amplitude_ceiling_pct,
    ),
    phase_min_deg: 0,
    phase_max_deg: PHASE_MAX_DEG,
    ramp_min_ms,
    ramp_max_ms,
  };
}

/**
 * Parse a number input's raw text/value. Returns null for empty, non-numeric
 * or non-finite input so the caller can wait for a complete entry.
 * @param {string|number} raw
 * @returns {number|null}
 */
export function parseControlValue(raw) {
  if (typeof raw === 'number') {
    return Number.isFinite(raw) ? raw : null;
  }
  if (typeof raw !== 'string') return null;
  const text = raw.trim();
  if (text === '') return null;
  if (!/^[+-]?(?:\d+\.?\d*|\.\d+)$/.test(text)) return null;
  const value = Number(text);
  return Number.isFinite(value) ? value : null;
}

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

function controlFieldRange(field, limits) {
  switch (field) {
    case 'frequency_hz':
      return { min: limits.frequency_min_hz, max: limits.frequency_max_hz };
    case 'amplitude_pct':
      return { min: limits.amplitude_min_pct, max: limits.amplitude_max_pct };
    case 'phase_deg':
      return { min: limits.phase_min_deg, max: limits.phase_max_deg };
    case 'ramp_ms':
      return { min: limits.ramp_min_ms, max: limits.ramp_max_ms };
    default:
      return null;
  }
}

/**
 * Snap an integer value to the nearest step on the grid anchored at `min`
 * (`min + n * step`), clamped inside `[min, max]`. If `max` is not aligned to
 * the grid, the highest reachable grid value <= `max` is used.
 * @param {number} value
 * @param {number} min
 * @param {number} max
 * @param {number} [step]
 * @returns {number|null}
 */
export function snapIntToStep(value, min, max, step = UI_SLIDER_STEP) {
  if (
    !Number.isFinite(value) ||
    !Number.isFinite(min) ||
    !Number.isFinite(max) ||
    !Number.isFinite(step) ||
    step <= 0 ||
    max < min
  ) {
    return null;
  }
  const clamped = clamp(Math.round(value), min, max);
  const gridStep = Math.floor((clamped - min) / step);
  let snapped = min + Math.round((clamped - min) / step) * step;
  if (snapped > max) {
    snapped = min + Math.max(0, gridStep) * step;
  }
  if (snapped < min) snapped = min;
  return Math.round(snapped);
}

/**
 * Clamp and snap one slider field to the 5-unit UI grid. Slider events use
 * this so simulated/keyboard movement always yields a step-aligned value
 * inside the min/max bounds; number inputs keep fine 1-unit values.
 * @param {'waveform'|'frequency_hz'|'amplitude_pct'|'phase_deg'|'ramp_ms'} field
 * @param {string|number} raw
 * @param {object} [limits]
 * @param {number} [step]
 * @returns {number|null}
 */
export function snapControlValueToStep(
  field,
  raw,
  limits = CONTROL_LIMITS_DEFAULT,
  step = UI_SLIDER_STEP,
) {
  const clamped = clampControlValue(field, raw, limits);
  if (clamped === null) return null;
  const range = controlFieldRange(field, limits);
  if (!range) return clamped;
  return snapIntToStep(clamped, range.min, range.max, step);
}

/**
 * Clamp and round one panel field to the accepted range.
 * @param {'waveform'|'frequency_hz'|'amplitude_pct'|'phase_deg'|'ramp_ms'} field
 * @param {string|number} raw
 * @param {object} [limits]
 * @returns {number|null} integer value, or null when the input is not numeric
 */
export function clampControlValue(
  field,
  raw,
  limits = CONTROL_LIMITS_DEFAULT,
) {
  const parsed = parseControlValue(raw);
  if (parsed === null) return null;
  const rounded = Math.round(parsed);
  switch (field) {
    case 'waveform':
      return intInRange(rounded, WAVEFORM.OFF, WAVEFORM.PULSE, null);
    case 'frequency_hz':
      return clamp(
        rounded,
        limits.frequency_min_hz,
        limits.frequency_max_hz,
      );
    case 'amplitude_pct':
      return clamp(rounded, limits.amplitude_min_pct, limits.amplitude_max_pct);
    case 'phase_deg':
      return clamp(rounded, limits.phase_min_deg, limits.phase_max_deg);
    case 'ramp_ms':
      return clamp(rounded, limits.ramp_min_ms, limits.ramp_max_ms);
    default:
      return null;
  }
}

/**
 * Return a clean 5-field motor snapshot clamped to the active UI limits.
 * @param {object} motor
 * @param {object} [limits]
 */
export function normalizePanelMotor(motor, limits = CONTROL_LIMITS_DEFAULT) {
  const source = motor && typeof motor === 'object' ? motor : {};
  const waveform = clampControlValue(
    'waveform',
    source.waveform ?? DEFAULT_MOTOR_PARAMS.waveform,
    limits,
  );
  return {
    waveform:
      waveform === null ? DEFAULT_MOTOR_PARAMS.waveform : waveform,
    frequency_hz:
      clampControlValue(
        'frequency_hz',
        source.frequency_hz ?? DEFAULT_MOTOR_PARAMS.frequency_hz,
        limits,
      ) ?? limits.frequency_min_hz,
    amplitude_pct:
      clampControlValue(
        'amplitude_pct',
        source.amplitude_pct ?? DEFAULT_MOTOR_PARAMS.amplitude_pct,
        limits,
      ) ?? 0,
    phase_deg:
      clampControlValue(
        'phase_deg',
        source.phase_deg ?? DEFAULT_MOTOR_PARAMS.phase_deg,
        limits,
      ) ?? 0,
    ramp_ms:
      clampControlValue(
        'ramp_ms',
        source.ramp_ms ?? DEFAULT_MOTOR_PARAMS.ramp_ms,
        limits,
      ) ?? limits.ramp_min_ms,
  };
}

/** Create the store's 3-motor default state (ADR 0005). */
export function createInitialMotors() {
  return Array.from({ length: MOTOR_COUNT }, () => ({
    ...DEFAULT_MOTOR_PARAMS,
  }));
}

/**
 * True when the device-reported active mask says this motor's slot is fitted.
 * Without device info nothing is assumed fitted (W5/R7).
 * @param {object|null} info Decoded DeviceInfo (or null before INFO is read)
 * @param {number} motorIndex 0-based (motor 1 = index 0 = TDM slot 0)
 */
export function isMotorFitted(info, motorIndex) {
  if (
    !Number.isInteger(motorIndex) ||
    motorIndex < 0 ||
    motorIndex >= MOTOR_COUNT
  ) {
    throw new RangeError(
      `motorIndex must be an integer in 0..${MOTOR_COUNT - 1}`,
    );
  }
  if (
    !info ||
    typeof info !== 'object' ||
    !Number.isInteger(info.active_mask)
  ) {
    return false;
  }
  return (info.active_mask & (1 << motorIndex)) !== 0;
}

/**
 * Map a GET_STATUS/notification status snapshot to the 3-motor UI state.
 * @param {object|null} status
 * @param {object} [limits]
 */
export function motorsFromStatus(status, limits = CONTROL_LIMITS_DEFAULT) {
  const defaults = createInitialMotors();
  if (!status || !Array.isArray(status.motors)) return defaults;
  return defaults.map((fallback, index) => {
    const reported = status.motors[index];
    return reported ? normalizePanelMotor(reported, limits) : fallback;
  });
}

function requireMotorIndex(motorIndex) {
  if (
    !Number.isInteger(motorIndex) ||
    motorIndex < 0 ||
    motorIndex >= MOTOR_COUNT
  ) {
    throw new RangeError(
      `motorIndex must be an integer in 0..${MOTOR_COUNT - 1}`,
    );
  }
}

function ensureMotors(motors, limits) {
  const fallback = createInitialMotors();
  return fallback.map((defaults, index) => {
    const current = Array.isArray(motors) ? motors[index] : null;
    return current ? normalizePanelMotor(current, limits) : defaults;
  });
}

/**
 * The exact MotorParams object sent with SET_MOTOR (§5.1).
 * @param {object} motor
 * @param {object} [limits]
 */
export function motorParamsForCommand(
  motor,
  limits = CONTROL_LIMITS_DEFAULT,
) {
  const normalized = normalizePanelMotor(motor, limits);
  return {
    waveform: normalized.waveform,
    frequency_hz: normalized.frequency_hz,
    amplitude_pct: normalized.amplitude_pct,
    phase_deg: normalized.phase_deg,
    ramp_ms: normalized.ramp_ms,
  };
}

/**
 * Build the SET_MOTOR command as {opcode, args} ready for transport.sendCommand.
 * @param {number} motorIndex 0-based (motor 1 = index 0 = TDM slot 0)
 * @param {object} motor
 * @param {object} [limits]
 */
export function buildSetMotorCommand(
  motorIndex,
  motor,
  limits = CONTROL_LIMITS_DEFAULT,
) {
  requireMotorIndex(motorIndex);
  return {
    opcode: OPCODE.SET_MOTOR,
    args: {
      motor_index: motorIndex + 1,
      params: motorParamsForCommand(motor, limits),
    },
  };
}

/**
 * Build the SET_RUN command as {opcode, args}.
 * @param {boolean|number} run
 * @param {number} rampMs
 * @param {object} [limits]
 */
export function buildSetRunCommand(
  run,
  rampMs,
  limits = CONTROL_LIMITS_DEFAULT,
) {
  const ramp_ms =
    clampControlValue('ramp_ms', rampMs, limits) ?? limits.ramp_min_ms;
  return {
    opcode: OPCODE.SET_RUN,
    args: { run: run ? 1 : 0, ramp_ms },
  };
}

/**
 * Apply one numeric control edit to the 3-motor array. Only the bound motor
 * changes; the returned array is a fresh copy.
 * @returns {{motors: object[], motor: object, value: number|null, changed: boolean}}
 */
export function applyMotorControl(
  motors,
  motorIndex,
  field,
  rawValue,
  limits = CONTROL_LIMITS_DEFAULT,
) {
  requireMotorIndex(motorIndex);
  const next = ensureMotors(motors, limits);
  const clamped = clampControlValue(field, rawValue, limits);
  if (clamped === null) {
    return {
      motors: next,
      motor: next[motorIndex],
      value: null,
      changed: false,
    };
  }
  const before = next[motorIndex];
  const changed = before[field] !== clamped;
  if (changed) {
    next[motorIndex] = { ...before, [field]: clamped };
  }
  return {
    motors: next,
    motor: next[motorIndex],
    value: clamped,
    changed,
  };
}

/**
 * Enable/disable a motor from the panel's checkbox.
 * - enabling keeps the current non-off waveform (or restores the remembered
 *   one, defaulting to sine) and asks the caller to send SET_RUN(1);
 * - disabling sets waveform=OFF, retaining frequency/amplitude/phase/ramp.
 */
export function updateMotorEnabled(
  motors,
  motorIndex,
  enabled,
  lastWaveform = WAVEFORM.SINE,
  limits = CONTROL_LIMITS_DEFAULT,
) {
  requireMotorIndex(motorIndex);
  const next = ensureMotors(motors, limits);
  const current = next[motorIndex];
  let waveform;
  if (!enabled) {
    waveform = WAVEFORM.OFF;
  } else if (current.waveform !== WAVEFORM.OFF) {
    waveform = current.waveform;
  } else {
    const remembered = clampControlValue('waveform', lastWaveform, limits);
    waveform =
      remembered !== null && remembered !== WAVEFORM.OFF
        ? remembered
        : WAVEFORM.SINE;
  }
  next[motorIndex] = { ...current, waveform };
  return {
    motors: next,
    motor: next[motorIndex],
    waveform,
    ensureRun: Boolean(enabled && waveform !== WAVEFORM.OFF),
  };
}

/**
 * Change the waveform select. Selecting a non-off waveform asks the caller to
 * send SET_RUN(1) so a latched STOPPED device resumes live output.
 */
export function updateMotorWaveform(
  motors,
  motorIndex,
  rawWaveform,
  limits = CONTROL_LIMITS_DEFAULT,
) {
  requireMotorIndex(motorIndex);
  const next = ensureMotors(motors, limits);
  const current = next[motorIndex];
  const waveform = clampControlValue('waveform', rawWaveform, limits);
  if (waveform === null) {
    return {
      motors: next,
      motor: current,
      waveform: current.waveform,
      ensureRun: false,
      changed: false,
    };
  }
  next[motorIndex] = { ...current, waveform };
  return {
    motors: next,
    motor: next[motorIndex],
    waveform,
    ensureRun: waveform !== WAVEFORM.OFF,
    changed: current.waveform !== waveform,
  };
}

/**
 * Per-motor, latest-wins live-update coalescer.
 *
 * Guarantees per motor:
 * - at most one update in flight (`send` call pending);
 * - at most one pending update; newer updates overwrite older pending values;
 * - send starts are spaced by at least `minIntervalMs` (default 50 ms = 20 Hz);
 * - no unbounded queue/array grows with input events.
 *
 * Different motors have independent slots, so simultaneous edits to different
 * motors do not overwrite each other (W5).
 *
 * @param {object} options
 * @param {(motorIndex:number, update:object) => any} options.send
 * @param {() => number} [options.now]
 * @param {(fn: Function, ms: number) => any} [options.setTimer]
 * @param {(id: any) => void} [options.clearTimer]
 * @param {(error: unknown, motorIndex: number) => void} [options.onError]
 * @param {number} [options.minIntervalMs=50]
 * @param {number} [options.motorCount=3]
 */
export function createLiveUpdateCoalescer(options = {}) {
  const {
    send,
    now = () => Date.now(),
    setTimer = (fn, ms) => setTimeout(fn, ms),
    clearTimer = (id) => clearTimeout(id),
    onError = null,
    minIntervalMs = MIN_LIVE_UPDATE_INTERVAL_MS,
    motorCount = MOTOR_COUNT,
  } = options;
  if (typeof send !== 'function') {
    throw new TypeError('createLiveUpdateCoalescer requires a send function');
  }
  if (
    typeof minIntervalMs !== 'number' ||
    !Number.isFinite(minIntervalMs) ||
    minIntervalMs <= 0
  ) {
    throw new RangeError('minIntervalMs must be a positive finite number');
  }
  if (!Number.isInteger(motorCount) || motorCount < 1) {
    throw new RangeError('motorCount must be a positive integer');
  }

  const slots = Array.from({ length: motorCount }, () => ({
    pending: null,
    inFlight: false,
    lastSendAt: -Infinity,
    timer: null,
    epoch: 0,
  }));
  const stats = { sends: 0, errors: 0 };

  function checkIndex(motorIndex) {
    if (
      !Number.isInteger(motorIndex) ||
      motorIndex < 0 ||
      motorIndex >= motorCount
    ) {
      throw new RangeError(
        `motorIndex must be an integer in 0..${motorCount - 1}`,
      );
    }
  }

  function clearSlotTimer(slot) {
    if (slot.timer !== null) {
      clearTimer(slot.timer);
      slot.timer = null;
    }
  }

  function mergePending(slot, update) {
    const previous = slot.pending;
    const merged = { ...(previous ?? {}), ...update };
    // A run request stays attached to the latest pending snapshot until sent,
    // even if a later slider update arrives in the same coalescing window.
    if (previous && previous.ensureRun === true) merged.ensureRun = true;
    if (update.ensureRun === true) merged.ensureRun = true;
    slot.pending = merged;
  }

  function schedule(motorIndex) {
    const slot = slots[motorIndex];
    if (slot.inFlight || slot.pending === null || slot.timer !== null) return;
    const elapsed = now() - slot.lastSendAt;
    const delay =
      elapsed >= minIntervalMs ? 0 : minIntervalMs - Math.max(0, elapsed);
    if (delay <= 0) {
      flush(motorIndex);
      return;
    }
    const epoch = slot.epoch;
    slot.timer = setTimer(() => {
      slot.timer = null;
      if (slot.epoch !== epoch) return;
      schedule(motorIndex);
    }, delay);
  }

  function finish(motorIndex, epoch, error) {
    const slot = slots[motorIndex];
    if (slot.epoch !== epoch) return;
    slot.inFlight = false;
    if (error !== null && error !== undefined) {
      stats.errors += 1;
      if (typeof onError === 'function') {
        try {
          onError(error, motorIndex);
        } catch {
          // UI error callbacks must not destabilize the coalescer.
        }
      }
    }
    if (slot.pending !== null) schedule(motorIndex);
  }

  function flush(motorIndex) {
    const slot = slots[motorIndex];
    if (slot.inFlight || slot.pending === null) return;
    const update = slot.pending;
    slot.pending = null;
    slot.inFlight = true;
    slot.lastSendAt = now();
    const epoch = slot.epoch;
    stats.sends += 1;
    let result;
    try {
      result = send(motorIndex, update);
    } catch (error) {
      result = Promise.reject(error);
    }
    Promise.resolve(result).then(
      () => finish(motorIndex, epoch, null),
      (error) => finish(motorIndex, epoch, error),
    );
  }

  return {
    /**
     * Queue the latest update for one motor. When called repeatedly only the
     * most recent pending update is kept.
     */
    queue(motorIndex, update) {
      checkIndex(motorIndex);
      if (!update || typeof update !== 'object') {
        throw new TypeError('update must be an object');
      }
      const slot = slots[motorIndex];
      mergePending(slot, update);
      schedule(motorIndex);
    },

    /** True when there is nothing pending, in flight or scheduled. */
    isIdle(motorIndex) {
      checkIndex(motorIndex);
      const slot = slots[motorIndex];
      return (
        slot.pending === null &&
        !slot.inFlight &&
        slot.timer === null
      );
    },

    hasPending(motorIndex) {
      checkIndex(motorIndex);
      return slots[motorIndex].pending !== null;
    },

    pendingUpdate(motorIndex) {
      checkIndex(motorIndex);
      const pending = slots[motorIndex].pending;
      return pending ? { ...pending } : null;
    },

    isInFlight(motorIndex) {
      checkIndex(motorIndex);
      return slots[motorIndex].inFlight;
    },

    inFlightCount() {
      return slots.reduce((n, slot) => n + (slot.inFlight ? 1 : 0), 0);
    },

    pendingCount() {
      return slots.reduce((n, slot) => n + (slot.pending !== null ? 1 : 0), 0);
    },

    timerCount() {
      return slots.reduce((n, slot) => n + (slot.timer !== null ? 1 : 0), 0);
    },

    stats() {
      return { ...stats };
    },

    /**
     * Cancel one motor's pending value/timer. An already in-flight send is
     * allowed to settle but its completion is ignored.
     */
    cancel(motorIndex) {
      checkIndex(motorIndex);
      const slot = slots[motorIndex];
      clearSlotTimer(slot);
      slot.pending = null;
      slot.inFlight = false;
      slot.lastSendAt = -Infinity;
      slot.epoch += 1;
    },

    /** Cancel all motors (used on disconnect so stale updates never send). */
    cancelAll() {
      for (let i = 0; i < slots.length; i += 1) {
        const slot = slots[i];
        clearSlotTimer(slot);
        slot.pending = null;
        slot.inFlight = false;
        slot.lastSendAt = -Infinity;
        slot.epoch += 1;
      }
    },
  };
}
