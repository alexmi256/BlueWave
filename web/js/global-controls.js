/**
 * Pure global-control and phase-link logic (issue W6).
 *
 * No DOM or Web Bluetooth dependencies: this module runs unchanged in the
 * browser and in Node's built-in test runner. It owns:
 * - global master amplitude/mute/ramp state derived from device INFO/status;
 * - multiplicative master scaling and effective-amplitude display values
 *   (stored per-motor targets are never mutated by master changes);
 * - protocol argument builders for SET_GLOBAL, ALL_STOP and SET_RUN(1);
 * - relative-phase linking math (same delta on every fitted motor while
 *   preserving offsets, explicit unlock, rotate-all, single-motor disabling);
 * - a latest-wins <=20 Hz coalescer slot for global SET_GLOBAL updates.
 *
 * Only commands defined in docs/protocol.md are built here (SET_MOTOR,
 * SET_RUN, SET_GLOBAL, ALL_STOP); no undocumented bytes are produced.
 */

import {
  AMPLITUDE_MAX_PCT,
  DEFAULT_MOTOR_PARAMS,
  MODE,
  MOTOR_COUNT,
  OPCODE,
  PHASE_MAX_DEG,
  STATUS_FLAG,
} from './protocol.js';
import {
  CONTROL_LIMITS_DEFAULT,
  buildSetRunCommand,
  clampControlValue,
  controlLimitsFromInfo,
  createLiveUpdateCoalescer,
  normalizePanelMotor,
  parseControlValue,
} from './motor-controls.js';

/** Protocol default glide for global commands when no ramp is stored yet. */
export const DEFAULT_GLOBAL_RAMP_MS = 50;
export const MIN_PHASE_LINK_MOTORS = 2;

/**
 * Rotate-all dial bounds (issue #80). 355° is the largest multiple of the
 * 5-unit slider step <= 359°, so every range step lands on the 5° grid;
 * 360° remains equivalent to 0° on the device. The paired 1-unit number
 * input uses the same 0..355° range.
 */
export const ROTATE_ALL_MIN_DEG = 0;
export const ROTATE_ALL_MAX_DEG = 355;

export const DEFAULT_GLOBAL_CONTROLS = Object.freeze({
  master_amplitude_pct: 100,
  mute: false,
  ramp_ms: DEFAULT_GLOBAL_RAMP_MS,
  phase_locked: false,
});

export const MODE_LABELS = Object.freeze({
  [MODE.IDLE]: 'Idle',
  [MODE.LIVE]: 'Live',
  [MODE.SEQUENCE]: 'Sequence',
  [MODE.STOPPED]: 'Stopped',
});

function clampInt(value, min, max, fallback) {
  const parsed =
    typeof value === 'number'
      ? value
      : typeof value === 'string'
        ? parseControlValue(value)
        : null;
  if (parsed === null || !Number.isFinite(parsed)) return fallback;
  return Math.min(max, Math.max(min, Math.round(parsed)));
}

/**
 * Normalise the UI's global control state against device-derived limits.
 */
export function normalizeGlobalControls(
  input,
  limits = CONTROL_LIMITS_DEFAULT,
) {
  const source = input && typeof input === 'object' ? input : {};
  const safeLimits =
    limits && typeof limits === 'object' ? limits : CONTROL_LIMITS_DEFAULT;
  const rampDefault = clampInt(
    DEFAULT_GLOBAL_RAMP_MS,
    safeLimits.ramp_min_ms,
    safeLimits.ramp_max_ms,
    safeLimits.ramp_min_ms,
  );
  const mute =
    typeof source.mute === 'boolean'
      ? source.mute
      : source.mute === 1 || source.mute === '1' || source.mute === 'true';
  return {
    master_amplitude_pct: clampInt(
      source.master_amplitude_pct,
      0,
      AMPLITUDE_MAX_PCT,
      DEFAULT_GLOBAL_CONTROLS.master_amplitude_pct,
    ),
    mute,
    ramp_ms: clampInt(
      source.ramp_ms,
      safeLimits.ramp_min_ms,
      safeLimits.ramp_max_ms,
      rampDefault,
    ),
    phase_locked: Boolean(source.phase_locked),
  };
}

/** Create a fresh global-controls snapshot (protocol v1 defaults). */
export function createInitialGlobalControls(limits = CONTROL_LIMITS_DEFAULT) {
  return normalizeGlobalControls(DEFAULT_GLOBAL_CONTROLS, limits);
}

/** Clamp a raw master-amplitude input to the wire range 0..100 %. */
export function clampGlobalMasterAmplitude(raw) {
  return clampControlValue('amplitude_pct', raw, CONTROL_LIMITS_DEFAULT);
}

/** Clamp a raw global ramp input to the reported ramp range. */
export function clampGlobalRampMs(raw, limits = CONTROL_LIMITS_DEFAULT) {
  return clampControlValue('ramp_ms', raw, limits);
}

/**
 * Extract the device-owned global fields (master amplitude and mute) from a
 * GET_STATUS response / STATUS notification.
 */
export function globalFromStatus(status, limits = CONTROL_LIMITS_DEFAULT) {
  const base = createInitialGlobalControls(limits);
  if (!status || typeof status !== 'object') return base;
  const flags = Number.isInteger(status.flags) ? status.flags : 0;
  return {
    ...base,
    master_amplitude_pct: clampInt(
      status.master_amplitude_pct,
      0,
      AMPLITUDE_MAX_PCT,
      base.master_amplitude_pct,
    ),
    mute: (flags & STATUS_FLAG.MUTE) !== 0,
  };
}

// ---------------------------------------------------------------------------
// Master scaling / effective values
// ---------------------------------------------------------------------------

/**
 * Raw multiplicative scaling before the firmware safety ceiling:
 * `motor_amplitude_pct * master_amplitude_pct / 100`, or 0 while muted.
 */
export function scaleAmplitudePct(
  motorAmplitudePct,
  masterAmplitudePct = AMPLITUDE_MAX_PCT,
  options = {},
) {
  const muted = Boolean(options.muted ?? options.mute ?? false);
  if (muted) return 0;
  const motor = Math.min(
    AMPLITUDE_MAX_PCT,
    Math.max(0, Number.isFinite(motorAmplitudePct) ? motorAmplitudePct : 0),
  );
  const master = Math.min(
    AMPLITUDE_MAX_PCT,
    Math.max(0, Number.isFinite(masterAmplitudePct) ? masterAmplitudePct : 0),
  );
  return (motor * master) / AMPLITUDE_MAX_PCT;
}

/**
 * Effective amplitude after master scaling, mute and the reported firmware
 * amplitude ceiling (docs/protocol.md §5.3).
 */
export function effectiveAmplitudePct(
  motorAmplitudePct,
  masterAmplitudePct = AMPLITUDE_MAX_PCT,
  options = {},
) {
  let value = scaleAmplitudePct(motorAmplitudePct, masterAmplitudePct, options);
  if (Number.isFinite(options.ceilingPct)) {
    value = Math.min(value, Math.max(0, options.ceilingPct));
  }
  return value;
}

/** Detailed effective-amplitude breakdown for one motor panel. */
export function effectiveAmplitudeDetails(
  motor,
  globalState,
  limits = CONTROL_LIMITS_DEFAULT,
) {
  const normalizedMotor = normalizePanelMotor(motor, limits);
  const globalControls = normalizeGlobalControls(globalState, limits);
  const scaled_pct = scaleAmplitudePct(
    normalizedMotor.amplitude_pct,
    globalControls.master_amplitude_pct,
    { muted: globalControls.mute },
  );
  const ceiling_pct = limits.amplitude_ceiling_pct;
  const effective = Math.min(scaled_pct, ceiling_pct);
  return {
    stored_amplitude_pct: normalizedMotor.amplitude_pct,
    master_amplitude_pct: globalControls.master_amplitude_pct,
    muted: globalControls.mute,
    ceiling_pct,
    scaled_pct,
    effective_pct: effective,
    capped: scaled_pct > ceiling_pct,
  };
}

function formatPercent(value) {
  return `${(Math.round(value * 10) / 10).toFixed(1)}%`;
}

/** Plain-language effective-amplitude line for a motor panel/global bar. */
export function formatEffectiveAmplitude(details) {
  if (!details || typeof details !== 'object') return '';
  if (details.muted) {
    return `stored ${details.stored_amplitude_pct}% → effective 0.0% (muted)`;
  }
  if (details.capped) {
    return `stored ${details.stored_amplitude_pct}% × master ${details.master_amplitude_pct}% = ${formatPercent(details.scaled_pct)} scaled, capped to ${formatPercent(details.effective_pct)} ceiling`;
  }
  return `stored ${details.stored_amplitude_pct}% × master ${details.master_amplitude_pct}% = ${formatPercent(details.effective_pct)} effective (ceiling ${formatPercent(details.ceiling_pct)})`;
}

// ---------------------------------------------------------------------------
// Protocol command builders (existing v1 opcodes only)
// ---------------------------------------------------------------------------

/** Build SET_GLOBAL from the full global-controls snapshot. */
export function buildSetGlobalCommand(
  globalState,
  limits = CONTROL_LIMITS_DEFAULT,
) {
  const globalControls = normalizeGlobalControls(globalState, limits);
  return {
    opcode: OPCODE.SET_GLOBAL,
    args: {
      master_amplitude_pct: globalControls.master_amplitude_pct,
      mute: globalControls.mute ? 1 : 0,
      ramp_ms: globalControls.ramp_ms,
    },
  };
}

/** Build ALL_STOP (ramp all motors to silence and latch STOPPED). */
export function buildAllStopCommand(
  rampMs,
  limits = CONTROL_LIMITS_DEFAULT,
) {
  const ramp_ms = clampGlobalRampMs(rampMs, limits) ?? limits.ramp_min_ms;
  return {
    opcode: OPCODE.ALL_STOP,
    args: { ramp_ms },
  };
}

/** Build the explicit restart command SET_RUN(1, ramp_ms). */
export function buildRestartLiveCommand(
  rampMs,
  limits = CONTROL_LIMITS_DEFAULT,
) {
  const ramp_ms = clampGlobalRampMs(rampMs, limits) ?? limits.ramp_min_ms;
  return buildSetRunCommand(1, ramp_ms, limits);
}

// ---------------------------------------------------------------------------
// Phase linking math
// ---------------------------------------------------------------------------

/** Normalise an angle to the protocol's canonical 0..359 degrees. */
export function wrapPhaseDegrees(value) {
  if (!Number.isFinite(value)) return 0;
  const rounded = Math.round(value);
  const wrapped = ((rounded % PHASE_MAX_DEG) + PHASE_MAX_DEG) % PHASE_MAX_DEG;
  return wrapped === 0 ? 0 : wrapped;
}

/** Indices of fitted motors from DeviceInfo/Status.active_mask (bits 0..2). */
export function fittedMotorIndices(activeMask) {
  if (!Number.isInteger(activeMask)) return [];
  const indices = [];
  for (let index = 0; index < MOTOR_COUNT; index += 1) {
    if ((activeMask & (1 << index)) !== 0) indices.push(index);
  }
  return indices;
}

/** True when at least two motors are reported fitted (linking available). */
export function canLinkPhase(activeMask) {
  return fittedMotorIndices(activeMask).length >= MIN_PHASE_LINK_MOTORS;
}

function ensureMotors(motors, limits) {
  return Array.from({ length: MOTOR_COUNT }, (_, index) =>
    normalizePanelMotor(
      Array.isArray(motors) ? motors[index] : null,
      limits,
    ),
  );
}

/**
 * Relative phase offsets for all motors, relative to the first fitted motor
 * (0..359 degrees modulo 360). Unfitted slots report offset_deg null.
 */
export function relativePhaseOffsets(motors, activeMask = 0x07) {
  const source = Array.isArray(motors) ? motors : [];
  const fittedIndices = fittedMotorIndices(activeMask);
  const referenceIndex = fittedIndices.length > 0 ? fittedIndices[0] : 0;
  const referencePhase = wrapPhaseDegrees(
    source[referenceIndex]?.phase_deg ?? DEFAULT_MOTOR_PARAMS.phase_deg,
  );
  const offsets = Array.from({ length: MOTOR_COUNT }, (_, index) => {
    const fitted = fittedIndices.includes(index);
    const phase_deg = wrapPhaseDegrees(
      source[index]?.phase_deg ?? DEFAULT_MOTOR_PARAMS.phase_deg,
    );
    return {
      index,
      motorNumber: index + 1,
      fitted,
      reference: fitted && index === referenceIndex,
      phase_deg,
      offset_deg: fitted
        ? (phase_deg - referencePhase + PHASE_MAX_DEG) % PHASE_MAX_DEG
        : null,
    };
  });
  return {
    referenceIndex,
    referenceMotorNumber: referenceIndex + 1,
    fittedIndices,
    offsets,
  };
}

/**
 * Apply one motor's phase edit with optional relative-phase locking. When
 * `linked` is true and at least two motors are fitted, the same delta is
 * applied to every fitted motor so relative offsets are preserved modulo 360.
 */
export function applyPhaseLinkChange(
  motors,
  motorIndex,
  rawPhase,
  options = {},
) {
  if (
    !Number.isInteger(motorIndex) ||
    motorIndex < 0 ||
    motorIndex >= MOTOR_COUNT
  ) {
    throw new RangeError(
      `motorIndex must be an integer in 0..${MOTOR_COUNT - 1}`,
    );
  }
  const limits = options.limits ?? CONTROL_LIMITS_DEFAULT;
  const activeMask =
    options.activeMask === undefined ? 0x07 : options.activeMask;
  const linked = options.linked === true;
  const normalized = ensureMotors(motors, limits);
  const clamped = clampControlValue('phase_deg', rawPhase, limits);
  if (clamped === null) {
    return {
      motors: normalized,
      changes: [],
      value: null,
      delta_deg: 0,
      linked: false,
      appliedTo: [],
    };
  }
  const targetPhase = wrapPhaseDegrees(clamped);
  const before = normalized.map((motor) => wrapPhaseDegrees(motor.phase_deg));
  const oldTarget = before[motorIndex];
  const delta = targetPhase - oldTarget;
  const fitted = fittedMotorIndices(activeMask);
  const coupling = linked && canLinkPhase(activeMask);
  const appliedTo = coupling
    ? fitted.includes(motorIndex)
      ? [...fitted]
      : [...fitted, motorIndex]
    : [motorIndex];
  const next = normalized.map((motor) => ({ ...motor }));
  const changes = [];
  for (const index of appliedTo) {
    const newPhase =
      index === motorIndex
        ? targetPhase
        : wrapPhaseDegrees(before[index] + delta);
    if (next[index].phase_deg !== newPhase) {
      const previous = next[index].phase_deg;
      next[index] = { ...next[index], phase_deg: newPhase };
      changes.push({
        index,
        motor: next[index],
        previous_phase_deg: previous,
        phase_deg: newPhase,
      });
    }
  }
  return {
    motors: next,
    changes,
    value: targetPhase,
    delta_deg: delta,
    linked: coupling,
    appliedTo,
  };
}

/**
 * Rotate every fitted motor's phase by the same delta (relative offsets are
 * preserved). Disabled when fewer than two motors are fitted.
 */
export function rotateAllPhases(motors, deltaDeg, options = {}) {
  if (!Number.isFinite(deltaDeg)) {
    throw new TypeError('deltaDeg must be a finite number');
  }
  const limits = options.limits ?? CONTROL_LIMITS_DEFAULT;
  const activeMask =
    options.activeMask === undefined ? 0x07 : options.activeMask;
  const normalized = ensureMotors(motors, limits);
  if (!canLinkPhase(activeMask)) {
    return {
      motors: normalized,
      changes: [],
      delta_deg: deltaDeg,
      appliedTo: [],
    };
  }
  const appliedTo = fittedMotorIndices(activeMask);
  const next = normalized.map((motor) => ({ ...motor }));
  const changes = [];
  for (const index of appliedTo) {
    const previous = wrapPhaseDegrees(normalized[index].phase_deg);
    const phase = wrapPhaseDegrees(previous + deltaDeg);
    if (next[index].phase_deg !== phase) {
      next[index] = { ...next[index], phase_deg: phase };
      changes.push({
        index,
        motor: next[index],
        previous_phase_deg: previous,
        phase_deg: phase,
      });
    }
  }
  return {
    motors: next,
    changes,
    delta_deg: deltaDeg,
    appliedTo,
  };
}

// ---------------------------------------------------------------------------
// Global latest-wins coalescer (<=20 Hz, one in-flight + one pending)
// ---------------------------------------------------------------------------

/**
 * Reuse the per-motor latest-wins coalescer with a single global slot.
 * `send(update)` receives only the latest pending global snapshot.
 */
export function createGlobalUpdateCoalescer(options = {}) {
  const { send, onError, ...rest } = options;
  if (typeof send !== 'function') {
    throw new TypeError('createGlobalUpdateCoalescer requires a send function');
  }
  const inner = createLiveUpdateCoalescer({
    ...rest,
    motorCount: 1,
    send: (_slot, update) => send(update),
    onError:
      typeof onError === 'function' ? (error) => onError(error) : null,
  });
  return {
    queue(update) {
      inner.queue(0, update);
    },
    isIdle() {
      return inner.isIdle(0);
    },
    hasPending() {
      return inner.hasPending(0);
    },
    pendingUpdate() {
      const pending = inner.pendingUpdate(0);
      return pending ? { ...pending } : null;
    },
    isInFlight() {
      return inner.isInFlight(0);
    },
    inFlightCount() {
      return inner.inFlightCount();
    },
    pendingCount() {
      return inner.pendingCount();
    },
    timerCount() {
      return inner.timerCount();
    },
    stats() {
      return inner.stats();
    },
    cancel() {
      inner.cancel(0);
    },
    cancelAll() {
      inner.cancel(0);
    },
  };
}

// ---------------------------------------------------------------------------
// Pure view model for the global controls bar
// ---------------------------------------------------------------------------

export function buildGlobalControlsViewModel(state) {
  const safeState = state && typeof state === 'object' ? state : {};
  const info = safeState.deviceInfo ?? null;
  const status = safeState.status ?? null;
  const connection = safeState.connection ?? 'disconnected';
  const limits = controlLimitsFromInfo(info);
  const globalControls = normalizeGlobalControls(safeState.global, limits);
  const connected = connection === 'connected';
  const ready = connected && Boolean(info) && Boolean(status);
  const activeMask =
    info && typeof info.active_mask === 'number' ? info.active_mask : null;
  const fittedIndices = fittedMotorIndices(activeMask ?? 0);
  const canLink = canLinkPhase(activeMask);
  const phaseLocked = Boolean(globalControls.phase_locked);
  const phaseLinkActive = phaseLocked && canLink;
  const phaseSectionHidden = activeMask !== null && !canLink;

  const sourceMotors = Array.isArray(safeState.motors) ? safeState.motors : [];
  const motors = Array.from({ length: MOTOR_COUNT }, (_, index) =>
    normalizePanelMotor(sourceMotors[index] ?? DEFAULT_MOTOR_PARAMS, limits),
  );
  const effective = motors.map((motor, index) => {
    const details = effectiveAmplitudeDetails(motor, globalControls, limits);
    const fitted = fittedIndices.includes(index);
    return {
      index,
      motorNumber: index + 1,
      fitted,
      ...details,
      text: fitted
        ? formatEffectiveAmplitude(details)
        : `Motor ${index + 1}: not fitted (stored ${details.stored_amplitude_pct}%)`,
    };
  });

  const offsets = relativePhaseOffsets(motors, activeMask ?? 0x07);
  const offsetLines = offsets.offsets.map((entry) => {
    if (!entry.fitted) {
      return { ...entry, text: `Motor ${entry.motorNumber}: not fitted` };
    }
    const offsetLabel =
      entry.offset_deg === 0 ? '0°' : `+${entry.offset_deg}°`;
    return {
      ...entry,
      text: `Motor ${entry.motorNumber}: ${entry.phase_deg}° phase · ${offsetLabel} relative to Motor ${offsets.referenceMotorNumber}`,
    };
  });

  const runLatch = status
    ? (status.flags & STATUS_FLAG.RUN_LATCH) !== 0
    : true;
  const stopped =
    Boolean(status) && (status.mode === MODE.STOPPED || !runLatch);

  let statusText;
  if (connection === 'connecting') {
    statusText =
      'Connecting… global controls stay locked until device status is loaded.';
  } else if (!connected) {
    statusText = 'Disconnected — global controls locked; last values kept.';
  } else if (!info) {
    statusText = 'Connected — waiting for device info.';
  } else if (!status) {
    statusText = 'Connected — waiting for device status.';
  } else if (stopped) {
    statusText =
      'Device is STOPPED (run latch off): all-stop ramped all motors to silence and latched stopped. Use Restart live output or start a sequence to resume.';
  } else {
    const modeLabel =
      MODE_LABELS[status.mode] ?? `Unknown mode (${status.mode})`;
    statusText = `Device running — ${modeLabel} (run latch on). Master amplitude/mute use SET_GLOBAL with a glide; all-stop uses ALL_STOP and latches stopped.`;
  }

  let phaseLinkStatus;
  if (connection === 'connecting') {
    phaseLinkStatus =
      'Connecting… phase linking stays locked until the fitted motor mask is loaded.';
  } else if (!connected) {
    phaseLinkStatus =
      'Disconnected — phase locking and rotate-all are locked; last offsets kept.';
  } else if (!info) {
    phaseLinkStatus =
      'Connected — waiting for device info to check fitted motors.';
  } else if (!canLink) {
    phaseLinkStatus = `Phase linking disabled: ${fittedIndices.length} fitted motor${
      fittedIndices.length === 1 ? '' : 's'
    } reported (active_mask 0x${(activeMask ?? 0)
      .toString(16)
      .padStart(2, '0')}); relative phase linking needs at least ${MIN_PHASE_LINK_MOTORS} fitted motors.`;
  } else if (phaseLinkActive) {
    phaseLinkStatus =
      'Relative phase locked: changing any fitted motor’s phase rotates the other fitted motors by the same delta and keeps their offsets. Use Unlock relative phase to stop coupling.';
  } else {
    phaseLinkStatus =
      'Relative phase unlocked: each fitted motor’s phase changes independently. Lock relative phase to couple the motors and preserve offsets.';
  }

  const amplitudeHint = `0–${limits.amplitude_max_pct} % requested; multiplicative on top of each motor’s stored amplitude without changing it. Effective output is capped at ${limits.amplitude_ceiling_pct} % by the device (${info ? 'from device info' : 'protocol defaults'}).`;
  const rampHint = `${limits.ramp_min_ms}–${limits.ramp_max_ms} ms glide for SET_GLOBAL and ALL_STOP (${info ? 'from device info' : 'protocol defaults'}).`;
  const rotateHint = `${ROTATE_ALL_MIN_DEG}–${ROTATE_ALL_MAX_DEG}° dial in 5° steps (number entry accepts 1° text and snaps visibly to the grid on change; 360° is equivalent to 0°): moving it rotates all ${fittedIndices.length} fitted motor${
    fittedIndices.length === 1 ? '' : 's'
  } by the change since the previous dial value, keeping offsets.`;

  return {
    connection,
    connected,
    ready,
    info,
    status,
    limits,
    global: globalControls,
    masterAmplitudePct: globalControls.master_amplitude_pct,
    mute: globalControls.mute,
    rampMs: globalControls.ramp_ms,
    disabled: !ready,
    stopped,
    runLatch,
    statusText,
    effective,
    offsets,
    offsetLines,
    activeMask,
    fittedIndices,
    canLink,
    phaseLocked,
    phaseLinkActive,
    phaseSectionHidden,
    phaseDisabled: !ready || !canLink,
    phaseLinkStatus,
    rotateDisabled: !ready || !canLink,
    allStopDisabled: !ready || stopped,
    restartDisabled: !ready || !stopped,
    amplitudeHint,
    rampHint,
    rotateHint,
  };
}
