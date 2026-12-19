/**
 * Pure chirp/sweep step generator for the sequence editor (issue W7c).
 *
 * Generates ordinary sequence steps (docs/protocol.md §7.3.1) with no
 * firmware or wire-format changes. Everything here is dependency-free ES2020
 * so the browser and Node's built-in test runner execute the same code.
 *
 * Documented rules:
 * - Frequency endpoints are rounded to the nearest integer Hz, clamped to the
 *   device/protocol range [frequency_min_hz, frequency_max_hz], and the first
 *   and last sweep steps use those clamped endpoints exactly. Intermediate
 *   linear/log frequencies are rounded with Math.round (ties toward +∞) and
 *   clamped. A one-step sweep uses the clamped start frequency.
 * - Linear: f(t) = start + (end - start) * t.
 *   Logarithmic: f(t) = start * (end / start) ** t (start/end > 0, guaranteed
 *   by the 20 Hz protocol floor), with t = i / (count - 1).
 * - Durations are distributed so the requested total duration is exact:
 *   base = floor(total / count), remainder = total - base * count, and the
 *   first `remainder` steps get +1 ms. Total duration is clamped to
 *   [count * 1 ms, count * 65535 ms] and step count to 1..max_steps.
 * - Timing basis "count" uses step_count and total_duration_ms.
 *   Timing basis "duration" clamps step_duration_ms, derives
 *   count = clamp(ceil(total / step_duration), 1, max sweep steps), uses the
 *   requested step duration for every step except the last, and puts the
 *   remaining 1..step_duration ms on the final step so the total is exact.
 * - Selected motors all sweep together through the same frequencies with the
 *   configured waveform/amplitude/phase/ramp. Unselected motors are written
 *   explicitly Off/silent: waveform=0, frequency_hz=0, amplitude_pct=0,
 *   phase_deg=0, ramp_ms=the configured clamp.
 * - Optional hold_ms appends one extra step (after the sweep steps) at the
 *   clamped end frequency. hold_ms = 0 adds no step; the hold is additional
 *   to total_duration_ms (sweepDurationMs + holdDurationMs = totalDurationMs)
 *   and counts toward max_steps: an active hold reserves one slot so the
 *   sweep count is clamped to max_steps - 1 (if max_steps is 1 the hold is
 *   omitted with a warning so at least one sweep step remains).
 */

import {
  FREQ_MIN_HZ,
  MAX_SEQUENCE_STEPS,
  MOTOR_COUNT,
  PHASE_MAX_DEG,
  RAMP_MAX_MS,
  RAMP_MIN_MS,
  STEP_MAX_MS,
  STEP_MIN_MS,
  WAVEFORM,
  ProtocolError,
  normalizeSequenceStep,
} from './protocol.js';
import {
  SEQUENCE_LIMITS_DEFAULT,
  cloneSequence,
} from './sequence-model.js';
import { UI_FREQ_MAX_HZ } from './motor-controls.js';

export const SWEEP_PROGRESSION = Object.freeze({
  LINEAR: 'linear',
  LOG: 'log',
});

export const SWEEP_TIMING_MODE = Object.freeze({
  STEP_COUNT: 'count',
  STEP_DURATION: 'duration',
});

export const SWEEP_DEFAULTS = Object.freeze({
  motors: Object.freeze([true, true, true]),
  waveform: WAVEFORM.SINE,
  progression: SWEEP_PROGRESSION.LINEAR,
  timing_mode: SWEEP_TIMING_MODE.STEP_COUNT,
  start_hz: FREQ_MIN_HZ,
  end_hz: UI_FREQ_MAX_HZ,
  total_duration_ms: 20000,
  step_count: 40,
  step_duration_ms: 500,
  amplitude_pct: 10,
  phase_deg: 0,
  ramp_ms: 50,
  hold_ms: 0,
});

/** Validation error for malformed sweep configuration or insertion requests. */
export class SweepValidationError extends Error {
  constructor(message, details = {}) {
    super(message);
    this.name = 'SweepValidationError';
    this.field = details.field ?? null;
    this.available = details.available;
    this.needed = details.needed;
    this.maxSteps = details.maxSteps;
  }
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

function intIn(value, min, max, fallback) {
  return Number.isInteger(value) && value >= min && value <= max ? value : fallback;
}

/** Resolve partial limits against protocol defaults and hard caps. */
export function resolveSweepLimits(limits) {
  const source = isPlainObject(limits) ? limits : {};
  const merged = { ...SEQUENCE_LIMITS_DEFAULT, ...source };
  let frequency_min_hz = Math.trunc(Number(merged.frequency_min_hz));
  let frequency_max_hz = Math.trunc(Number(merged.frequency_max_hz));
  if (!Number.isFinite(frequency_min_hz) || frequency_min_hz < FREQ_MIN_HZ) {
    frequency_min_hz = FREQ_MIN_HZ;
  }
  if (!Number.isFinite(frequency_max_hz) || frequency_max_hz < frequency_min_hz) {
    frequency_max_hz = Math.max(frequency_min_hz, UI_FREQ_MAX_HZ);
  }
  if (frequency_max_hz > 0xffff) frequency_max_hz = 0xffff;
  if (frequency_max_hz > UI_FREQ_MAX_HZ) frequency_max_hz = UI_FREQ_MAX_HZ;
  if (frequency_max_hz < frequency_min_hz) {
    frequency_min_hz = FREQ_MIN_HZ;
    frequency_max_hz = UI_FREQ_MAX_HZ;
  }
  let ramp_min_ms = Math.trunc(Number(merged.ramp_min_ms));
  let ramp_max_ms = Math.trunc(Number(merged.ramp_max_ms));
  if (!Number.isFinite(ramp_min_ms) || ramp_min_ms < RAMP_MIN_MS) {
    ramp_min_ms = RAMP_MIN_MS;
  }
  if (!Number.isFinite(ramp_max_ms) || ramp_max_ms > RAMP_MAX_MS) {
    ramp_max_ms = RAMP_MAX_MS;
  }
  if (ramp_max_ms < ramp_min_ms) {
    ramp_min_ms = RAMP_MIN_MS;
    ramp_max_ms = RAMP_MAX_MS;
  }
  const amplitude_max_pct = intIn(Math.trunc(Number(merged.amplitude_max_pct)), 0, 100, 100);
  const amplitude_ceiling_pct = intIn(
    Math.trunc(Number(merged.amplitude_ceiling_pct)),
    0,
    100,
    10,
  );
  const requestedMaxSteps = Math.trunc(Number(merged.max_steps));
  const max_steps = intIn(requestedMaxSteps, 1, MAX_SEQUENCE_STEPS, MAX_SEQUENCE_STEPS);
  return {
    frequency_min_hz,
    frequency_max_hz,
    amplitude_min_pct: 0,
    amplitude_max_pct,
    amplitude_ceiling_pct,
    phase_min_deg: 0,
    phase_max_deg: PHASE_MAX_DEG,
    ramp_min_ms,
    ramp_max_ms,
    max_steps,
    duration_min_ms: STEP_MIN_MS,
    duration_max_ms: STEP_MAX_MS,
  };
}

function parseNumberInput(value, field, label) {
  if (typeof value === 'number') {
    if (Number.isFinite(value)) return value;
  } else if (typeof value === 'string') {
    const text = value.trim();
    if (text !== '' && /^[+-]?(?:\d+\.?\d*|\.\d+)$/.test(text)) {
      const parsed = Number(text);
      if (Number.isFinite(parsed)) return parsed;
    }
  }
  throw new SweepValidationError(`${label} must be a number.`, { field });
}

function parseOptionalNumberInput(value, field, label, fallback) {
  if (value === undefined || value === null) return fallback;
  if (typeof value === 'string' && value.trim() === '') return fallback;
  return parseNumberInput(value, field, label);
}

function normalizeMotors(motors) {
  if (!Array.isArray(motors) || motors.length !== MOTOR_COUNT) {
    throw new SweepValidationError(
      `Select motors as an array of ${MOTOR_COUNT} booleans (true = sweep).`,
      { field: 'motors' },
    );
  }
  const selected = motors.map((entry, index) => {
    if (entry === true || entry === 1) return true;
    if (entry === false || entry === 0) return false;
    throw new SweepValidationError(`motors[${index}] must be true or false.`, {
      field: `motors[${index}]`,
    });
  });
  if (!selected.some(Boolean)) {
    throw new SweepValidationError('Select at least one motor to sweep.', {
      field: 'motors',
    });
  }
  return selected;
}

function normalizeProgression(value) {
  if (value === SWEEP_PROGRESSION.LINEAR || value === 'lin') {
    return SWEEP_PROGRESSION.LINEAR;
  }
  if (value === SWEEP_PROGRESSION.LOG || value === 'logarithmic') {
    return SWEEP_PROGRESSION.LOG;
  }
  throw new SweepValidationError('Progression must be "linear" or "log".', {
    field: 'progression',
  });
}

function normalizeTimingMode(value) {
  if (value === SWEEP_TIMING_MODE.STEP_COUNT || value === 'step_count') {
    return SWEEP_TIMING_MODE.STEP_COUNT;
  }
  if (value === SWEEP_TIMING_MODE.STEP_DURATION || value === 'step_duration') {
    return SWEEP_TIMING_MODE.STEP_DURATION;
  }
  throw new SweepValidationError('Timing basis must be "count" or "duration".', {
    field: 'timing_mode',
  });
}

function normalizeWaveform(value) {
  const waveform = typeof value === 'string' && value.trim() !== '' ? Number(value) : value;
  if (!Number.isInteger(waveform) || waveform < WAVEFORM.SINE || waveform > WAVEFORM.PULSE) {
    throw new SweepValidationError(
      'Waveform must be sine (1), triangle (2) or pulse (3).',
      { field: 'waveform' },
    );
  }
  return waveform;
}

/** Fill a full sweep config from defaults (copies the motor array). */
export function createDefaultSweepConfig(overrides = {}) {
  const source = isPlainObject(overrides) ? overrides : {};
  const merged = { ...SWEEP_DEFAULTS, ...source };
  const motors = Array.isArray(source.motors)
    ? [...source.motors]
    : [...SWEEP_DEFAULTS.motors];
  return {
    motors,
    waveform: merged.waveform,
    progression: merged.progression,
    timing_mode: merged.timing_mode,
    start_hz: merged.start_hz,
    end_hz: merged.end_hz,
    total_duration_ms: merged.total_duration_ms,
    step_count: merged.step_count,
    step_duration_ms: merged.step_duration_ms,
    amplitude_pct: merged.amplitude_pct,
    phase_deg: merged.phase_deg,
    ramp_ms: merged.ramp_ms,
    hold_ms: merged.hold_ms,
  };
}

/** Raw (unrounded) linear frequency at normalised position t in [0, 1]. */
export function linearFrequencyHz(start_hz, end_hz, t) {
  return start_hz + (end_hz - start_hz) * t;
}

/** Raw (unrounded) logarithmic frequency at normalised position t in [0, 1]. */
export function logarithmicFrequencyHz(start_hz, end_hz, t) {
  if (!(start_hz > 0) || !(end_hz > 0)) {
    throw new SweepValidationError(
      'Logarithmic sweeps require positive start and end frequencies.',
      { field: 'progression' },
    );
  }
  return start_hz * Math.pow(end_hz / start_hz, t);
}

/** Raw frequency for step `index` of `step_count` (one step uses start_hz). */
export function sweepFrequencyRaw(
  start_hz,
  end_hz,
  index,
  step_count,
  progression,
) {
  if (step_count <= 1) return start_hz;
  const t = index / (step_count - 1);
  if (normalizeProgression(progression) === SWEEP_PROGRESSION.LOG) {
    return logarithmicFrequencyHz(start_hz, end_hz, t);
  }
  return linearFrequencyHz(start_hz, end_hz, t);
}

/**
 * Compute the rounded/clamped integer sweep frequencies. Endpoints are exact
 * (after clamping), intermediate values use Math.round then clamp.
 */
export function computeSweepFrequencies({
  start_hz,
  end_hz,
  step_count,
  progression,
  frequency_min_hz = FREQ_MIN_HZ,
  frequency_max_hz = UI_FREQ_MAX_HZ,
}) {
  let min = Math.max(FREQ_MIN_HZ, Math.trunc(Number(frequency_min_hz)));
  if (!Number.isFinite(min) || min > UI_FREQ_MAX_HZ) min = FREQ_MIN_HZ;
  let max = Math.trunc(Number(frequency_max_hz));
  if (!Number.isFinite(max)) max = UI_FREQ_MAX_HZ;
  if (max > UI_FREQ_MAX_HZ) max = UI_FREQ_MAX_HZ;
  if (max < min) {
    min = FREQ_MIN_HZ;
    max = UI_FREQ_MAX_HZ;
  }
  const count = Math.trunc(Number(step_count));
  if (!Number.isInteger(count) || count < 1) {
    throw new SweepValidationError('Step count must be at least 1.', {
      field: 'step_count',
    });
  }
  const mode = normalizeProgression(progression);
  const start = clamp(Math.round(Number(start_hz)), min, max);
  const end = clamp(Math.round(Number(end_hz)), min, max);
  const frequencies = new Array(count);
  for (let index = 0; index < count; index += 1) {
    if (index === 0) {
      frequencies[index] = start;
    } else if (index === count - 1) {
      frequencies[index] = end;
    } else {
      const t = index / (count - 1);
      const raw =
        mode === SWEEP_PROGRESSION.LOG
          ? logarithmicFrequencyHz(start, end, t)
          : linearFrequencyHz(start, end, t);
      frequencies[index] = clamp(Math.round(raw), min, max);
    }
  }
  return frequencies;
}

/** Split totalMs into count integer durations (1..65535) summing exactly. */
export function distributeDurations(totalMs, count) {
  const total = Math.trunc(totalMs);
  const n = Math.trunc(count);
  if (!Number.isInteger(n) || n < 1) {
    throw new SweepValidationError('Step count must be at least 1.', {
      field: 'step_count',
    });
  }
  const base = Math.floor(total / n);
  const remainder = total - base * n;
  const durations = new Array(n);
  for (let index = 0; index < n; index += 1) {
    durations[index] = base + (index < remainder ? 1 : 0);
  }
  return durations;
}

/**
 * Generate sweep steps in the existing protocol sequence step schema.
 *
 * @param {object} rawConfig
 * @param {object} [limits] Partial or full sequenceLimitsFromInfo object.
 */
export function generateSweep(rawConfig = {}, limits) {
  const lim = resolveSweepLimits(limits);
  if (!isPlainObject(rawConfig)) {
    throw new SweepValidationError('Sweep configuration must be an object.', {
      field: 'config',
    });
  }
  const warnings = [];

  const motors = normalizeMotors(rawConfig.motors ?? SWEEP_DEFAULTS.motors);
  const waveform = normalizeWaveform(rawConfig.waveform ?? SWEEP_DEFAULTS.waveform);
  const progression = normalizeProgression(
    rawConfig.progression ?? SWEEP_DEFAULTS.progression,
  );
  const timingMode = normalizeTimingMode(
    rawConfig.timing_mode ?? SWEEP_DEFAULTS.timing_mode,
  );

  // --- Frequencies ---------------------------------------------------------
  const startRaw = parseNumberInput(
    rawConfig.start_hz ?? SWEEP_DEFAULTS.start_hz,
    'start_hz',
    'Start frequency',
  );
  const endRaw = parseNumberInput(
    rawConfig.end_hz ?? SWEEP_DEFAULTS.end_hz,
    'end_hz',
    'End frequency',
  );
  const startHz = clamp(
    Math.round(startRaw),
    lim.frequency_min_hz,
    lim.frequency_max_hz,
  );
  const endHz = clamp(
    Math.round(endRaw),
    lim.frequency_min_hz,
    lim.frequency_max_hz,
  );
  if (startHz !== Math.round(startRaw)) {
    warnings.push(
      `Start frequency clamped from ${startRaw} Hz to ${startHz} Hz (allowed ${lim.frequency_min_hz}–${lim.frequency_max_hz} Hz).`,
    );
  }
  if (endHz !== Math.round(endRaw)) {
    warnings.push(
      `End frequency clamped from ${endRaw} Hz to ${endHz} Hz (allowed ${lim.frequency_min_hz}–${lim.frequency_max_hz} Hz).`,
    );
  }

  // --- Optional end hold (reserve its step slot before clamping count) ------
  const holdRaw = parseOptionalNumberInput(
    rawConfig.hold_ms ?? SWEEP_DEFAULTS.hold_ms,
    'hold_ms',
    'Hold duration',
    SWEEP_DEFAULTS.hold_ms,
  );
  let holdDurationMs = clamp(Math.round(holdRaw), 0, lim.duration_max_ms);
  let holdWarning = '';
  if (holdDurationMs !== Math.round(holdRaw)) {
    holdWarning =
      `Hold duration clamped from ${holdRaw} ms to ${holdDurationMs} ms (allowed 0–${lim.duration_max_ms} ms).`;
  }
  if (holdDurationMs > 0 && lim.max_steps < 2) {
    holdWarning =
      `Hold step omitted because the device maximum is ${lim.max_steps} step(s); the sweep keeps its step.`;
    holdDurationMs = 0;
  }
  const holdStepCount = holdDurationMs > 0 ? 1 : 0;
  const maxSweepSteps = lim.max_steps - holdStepCount;

  // --- Step count and exact total duration ---------------------------------
  const totalRaw = parseNumberInput(
    rawConfig.total_duration_ms ?? SWEEP_DEFAULTS.total_duration_ms,
    'total_duration_ms',
    'Total sweep duration',
  );
  let sweepStepCount;
  let requestedStepDurationMs = null;
  let sweepDurationMs;
  let sweepDurations;
  if (timingMode === SWEEP_TIMING_MODE.STEP_COUNT) {
    const countRaw = parseNumberInput(
      rawConfig.step_count ?? SWEEP_DEFAULTS.step_count,
      'step_count',
      'Step count',
    );
    const roundedCount = Math.round(countRaw);
    sweepStepCount = clamp(roundedCount, 1, maxSweepSteps);
    if (sweepStepCount !== roundedCount) {
      warnings.push(
        `Step count clamped from ${roundedCount} to ${sweepStepCount} (allowed 1–${maxSweepSteps}).`,
      );
    }
    const minSweepTotal = sweepStepCount * lim.duration_min_ms;
    const maxSweepTotal = sweepStepCount * lim.duration_max_ms;
    sweepDurationMs = clamp(Math.round(totalRaw), minSweepTotal, maxSweepTotal);
    if (sweepDurationMs !== Math.round(totalRaw)) {
      warnings.push(
        `Total duration clamped from ${totalRaw} ms to ${sweepDurationMs} ms for ${sweepStepCount} step(s) (allowed ${minSweepTotal}–${maxSweepTotal} ms).`,
      );
    }
    sweepDurations = distributeDurations(sweepDurationMs, sweepStepCount);
  } else {
    const stepDurationRaw = parseNumberInput(
      rawConfig.step_duration_ms ?? SWEEP_DEFAULTS.step_duration_ms,
      'step_duration_ms',
      'Step duration',
    );
    const stepDuration = clamp(
      Math.round(stepDurationRaw),
      lim.duration_min_ms,
      lim.duration_max_ms,
    );
    if (stepDuration !== Math.round(stepDurationRaw)) {
      warnings.push(
        `Step duration clamped from ${stepDurationRaw} ms to ${stepDuration} ms (allowed ${lim.duration_min_ms}–${lim.duration_max_ms} ms).`,
      );
    }
    requestedStepDurationMs = stepDuration;
    const roundedTotal = Math.round(totalRaw);
    const maxSweepTotal = maxSweepSteps * stepDuration;
    sweepDurationMs = clamp(roundedTotal, lim.duration_min_ms, maxSweepTotal);
    if (sweepDurationMs !== roundedTotal) {
      warnings.push(
        `Total duration clamped from ${totalRaw} ms to ${sweepDurationMs} ms (allowed ${lim.duration_min_ms}–${maxSweepTotal} ms at ${stepDuration} ms per step).`,
      );
    }
    const rawCount = Math.max(1, Math.ceil(roundedTotal / stepDuration));
    sweepStepCount = clamp(rawCount, 1, maxSweepSteps);
    if (sweepStepCount !== rawCount) {
      warnings.push(
        `Step count clamped from ${rawCount} to ${sweepStepCount} (allowed 1–${maxSweepSteps}).`,
      );
    }
    sweepDurations = new Array(sweepStepCount).fill(stepDuration);
    sweepDurations[sweepStepCount - 1] =
      sweepDurationMs - stepDuration * (sweepStepCount - 1);
  }

  // --- Other motor parameters ---------------------------------------------
  const amplitudeRaw = parseNumberInput(
    rawConfig.amplitude_pct ?? SWEEP_DEFAULTS.amplitude_pct,
    'amplitude_pct',
    'Amplitude',
  );
  const amplitudePct = clamp(
    Math.round(amplitudeRaw),
    lim.amplitude_min_pct,
    lim.amplitude_max_pct,
  );
  if (amplitudePct !== Math.round(amplitudeRaw)) {
    warnings.push(
      `Amplitude clamped from ${amplitudeRaw}% to ${amplitudePct}% (allowed ${lim.amplitude_min_pct}–${lim.amplitude_max_pct}%).`,
    );
  } else if (amplitudePct > lim.amplitude_ceiling_pct) {
    warnings.push(
      `Amplitude ${amplitudePct}% is above the reported ${lim.amplitude_ceiling_pct}% firmware ceiling; the device will cap effective output.`,
    );
  }

  const phaseRaw = parseNumberInput(
    rawConfig.phase_deg ?? SWEEP_DEFAULTS.phase_deg,
    'phase_deg',
    'Phase',
  );
  const phaseClamped = clamp(
    Math.round(phaseRaw),
    lim.phase_min_deg,
    lim.phase_max_deg,
  );
  if (phaseClamped !== Math.round(phaseRaw)) {
    warnings.push(
      `Phase clamped from ${phaseRaw}° to ${phaseClamped}° (allowed ${lim.phase_min_deg}–${lim.phase_max_deg}°).`,
    );
  }
  const phaseDeg = phaseClamped === PHASE_MAX_DEG ? 0 : phaseClamped;

  const rampRaw = parseNumberInput(
    rawConfig.ramp_ms ?? SWEEP_DEFAULTS.ramp_ms,
    'ramp_ms',
    'Ramp',
  );
  const rampMs = clamp(
    Math.round(rampRaw),
    lim.ramp_min_ms,
    lim.ramp_max_ms,
  );
  if (rampMs !== Math.round(rampRaw)) {
    warnings.push(
      `Ramp clamped from ${rampRaw} ms to ${rampMs} ms (allowed ${lim.ramp_min_ms}–${lim.ramp_max_ms} ms).`,
    );
  }

  if (holdWarning) warnings.push(holdWarning);

  // --- Frequencies and steps ----------------------------------------------
  const frequencies = computeSweepFrequencies({
    start_hz: startHz,
    end_hz: endHz,
    step_count: sweepStepCount,
    progression,
    frequency_min_hz: lim.frequency_min_hz,
    frequency_max_hz: lim.frequency_max_hz,
  });

  const selectedMotor = (frequencyHz) => ({
    waveform,
    frequency_hz: frequencyHz,
    amplitude_pct: amplitudePct,
    phase_deg: phaseDeg,
    ramp_ms: rampMs,
  });
  const offMotor = () => ({
    waveform: WAVEFORM.OFF,
    frequency_hz: 0,
    amplitude_pct: 0,
    phase_deg: 0,
    ramp_ms: rampMs,
  });
  const makeStep = (durationMs, frequencyHz) => {
    const motorList = motors.map((isSelected) =>
      isSelected ? selectedMotor(frequencyHz) : offMotor(),
    );
    try {
      return normalizeSequenceStep(
        { duration_ms: durationMs, motors: motorList },
        { maxFrequencyHz: lim.frequency_max_hz },
      );
    } catch (err) {
      if (err instanceof ProtocolError) {
        throw new SweepValidationError(
          `Generated sweep step is invalid: ${err.message}`,
          { field: err.field ?? 'steps' },
        );
      }
      throw err;
    }
  };

  const steps = frequencies.map((frequencyHz, index) =>
    makeStep(sweepDurations[index], frequencyHz),
  );
  let holdFrequencyHz = null;
  if (holdDurationMs > 0) {
    holdFrequencyHz = frequencies[frequencies.length - 1];
    steps.push(makeStep(holdDurationMs, holdFrequencyHz));
  }

  return {
    steps,
    frequencies,
    holdFrequencyHz,
    sweepStepCount,
    holdStepCount,
    stepCount: steps.length,
    sweepDurationMs,
    holdDurationMs,
    totalDurationMs: sweepDurationMs + holdDurationMs,
    config: {
      motors,
      waveform,
      progression,
      timing_mode: timingMode,
      start_hz: startHz,
      end_hz: endHz,
      total_duration_ms: sweepDurationMs,
      step_count: sweepStepCount,
      step_duration_ms: requestedStepDurationMs,
      amplitude_pct: amplitudePct,
      phase_deg: phaseClamped,
      ramp_ms: rampMs,
      hold_ms: holdDurationMs,
    },
    warnings,
  };
}

function extractSteps(stepsOrResult) {
  if (Array.isArray(stepsOrResult)) return stepsOrResult;
  if (isPlainObject(stepsOrResult) && Array.isArray(stepsOrResult.steps)) {
    return stepsOrResult.steps;
  }
  return null;
}

/**
 * Insert generated steps into a sequence at a 0-based index (0 = before first
 * step, steps.length = at end). Rejects the whole insert with a clear
 * SweepValidationError when the 128-step/max_steps cap would be exceeded or
 * any step is invalid; never returns a partial insert and never mutates the
 * input sequence.
 */
export function insertSweepSteps(sequence, stepsOrResult, index, limits) {
  const lim = resolveSweepLimits(limits);
  const source = cloneSequence(sequence);
  const existing = source.steps;
  const rawSteps = extractSteps(stepsOrResult);
  if (!rawSteps || rawSteps.length < 1) {
    throw new SweepValidationError('No sweep steps to insert.', { field: 'steps' });
  }
  if (!Number.isInteger(index) || index < 0 || index > existing.length) {
    throw new SweepValidationError(
      `Insert position must be an integer 0..${existing.length}.`,
      { field: 'insert_index' },
    );
  }
  const needed = rawSteps.length;
  if (existing.length + needed > lim.max_steps) {
    const available = Math.max(0, lim.max_steps - existing.length);
    throw new SweepValidationError(
      `Cannot insert ${needed} sweep step(s): the sequence has ${existing.length} of ${lim.max_steps} steps (${available} free). Remove steps or reduce the sweep; nothing was inserted.`,
      {
        field: 'steps',
        available,
        needed,
        maxSteps: lim.max_steps,
      },
    );
  }
  const normalizedSteps = rawSteps.map((step) => {
    let normalized;
    try {
      normalized = normalizeSequenceStep(step, {
        maxFrequencyHz: lim.frequency_max_hz,
      });
    } catch (err) {
      if (err instanceof ProtocolError) {
        throw new SweepValidationError(
          `Sweep step is invalid: ${err.message}`,
          { field: err.field ?? 'steps' },
        );
      }
      throw err;
    }
    for (const motor of normalized.motors) {
      if (motor.ramp_ms < lim.ramp_min_ms || motor.ramp_ms > lim.ramp_max_ms) {
        throw new SweepValidationError(
          `Sweep step ramp must be ${lim.ramp_min_ms}–${lim.ramp_max_ms} ms.`,
          { field: 'ramp_ms' },
        );
      }
      if (
        motor.amplitude_pct < lim.amplitude_min_pct ||
        motor.amplitude_pct > lim.amplitude_max_pct
      ) {
        throw new SweepValidationError(
          `Sweep step amplitude must be ${lim.amplitude_min_pct}–${lim.amplitude_max_pct}%.`,
          { field: 'amplitude_pct' },
        );
      }
    }
    return normalized;
  });
  source.steps.splice(index, 0, ...normalizedSteps);
  return source;
}

/** Remove `count` contiguous steps starting at 0-based `startIndex`. */
export function removeSweepSteps(sequence, startIndex, count) {
  const source = cloneSequence(sequence);
  const length = source.steps.length;
  if (!Number.isInteger(startIndex) || startIndex < 0 || startIndex >= length) {
    throw new SweepValidationError(
      `Remove start index must be an integer 0..${Math.max(0, length - 1)}.`,
      { field: 'start_index' },
    );
  }
  if (!Number.isInteger(count) || count < 1) {
    throw new SweepValidationError('Remove count must be a positive integer.', {
      field: 'count',
    });
  }
  if (startIndex + count > length) {
    throw new SweepValidationError(
      `Cannot remove ${count} step(s) from index ${startIndex}; sequence has ${length} step(s).`,
      { field: 'count' },
    );
  }
  source.steps.splice(startIndex, count);
  return source;
}
