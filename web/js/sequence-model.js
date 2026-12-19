/**
 * Pure sequence-editor model, limits, validation and JSON document format.
 *
 * Field names, ranges and normalisation follow docs/protocol.md §5.1, §7.3.1
 * and §7.3.4. This module has no DOM/Web Bluetooth dependencies so the same
 * code runs in the browser and in Node's built-in test runner.
 */

import {
  AMPLITUDE_CEILING_DEFAULT_PCT,
  AMPLITUDE_MAX_PCT,
  DEFAULT_MOTOR_PARAMS,
  FREQ_MIN_HZ,
  LOOP_MODE,
  MAX_SEQUENCE_STEPS,
  MOTOR_COUNT,
  PHASE_MAX_DEG,
  RAMP_MAX_MS,
  RAMP_MIN_MS,
  STEP_MAX_MS,
  STEP_MIN_MS,
  WAVEFORM,
  ProtocolError,
  normalizeMotorParams,
  normalizeSequenceStep,
} from './protocol.js';
import {
  UI_FREQ_MAX_HZ,
  clampControlValue,
  controlLimitsFromInfo,
  normalizePanelMotor,
  parseControlValue,
} from './motor-controls.js';

export const SEQUENCE_JSON_FORMAT = 'bluewave-sequence';
export const SEQUENCE_JSON_VERSION = 1;
export const LOOP_COUNT_MIN = 1;
export const LOOP_COUNT_MAX = 65535;
export const DEFAULT_STEP_DURATION_MS = 1000;

export const SEQUENCE_LIMITS_DEFAULT = Object.freeze({
  frequency_min_hz: FREQ_MIN_HZ,
  frequency_max_hz: UI_FREQ_MAX_HZ,
  amplitude_min_pct: 0,
  amplitude_max_pct: AMPLITUDE_MAX_PCT,
  amplitude_ceiling_pct: AMPLITUDE_CEILING_DEFAULT_PCT,
  phase_min_deg: 0,
  phase_max_deg: PHASE_MAX_DEG,
  ramp_min_ms: RAMP_MIN_MS,
  ramp_max_ms: RAMP_MAX_MS,
  max_steps: MAX_SEQUENCE_STEPS,
  duration_min_ms: STEP_MIN_MS,
  duration_max_ms: STEP_MAX_MS,
});

/** Validation error surfaced before any sequence bytes are sent. */
export class SequenceValidationError extends Error {
  constructor(message, details = {}) {
    super(message);
    this.name = 'SequenceValidationError';
    this.field = details.field ?? null;
    this.errors = Array.isArray(details.errors) ? details.errors : [];
  }
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

/** Device-derived sequence limits from DeviceInfo, with protocol defaults. */
export function sequenceLimitsFromInfo(info) {
  const control = controlLimitsFromInfo(info);
  let maxSteps = MAX_SEQUENCE_STEPS;
  if (info && typeof info === 'object') {
    const reported = info.max_sequence_steps;
    if (Number.isInteger(reported) && reported >= 1) {
      maxSteps = Math.min(MAX_SEQUENCE_STEPS, reported);
    }
  }
  return {
    ...control,
    max_steps: maxSteps,
    duration_min_ms: STEP_MIN_MS,
    duration_max_ms: STEP_MAX_MS,
  };
}

function resolveLimits(limits) {
  const merged = {
    ...SEQUENCE_LIMITS_DEFAULT,
    ...(limits && typeof limits === 'object' ? limits : {}),
  };
  let frequency_min_hz = Number.isInteger(merged.frequency_min_hz)
    ? Math.max(FREQ_MIN_HZ, merged.frequency_min_hz)
    : SEQUENCE_LIMITS_DEFAULT.frequency_min_hz;
  let frequency_max_hz = Number.isInteger(merged.frequency_max_hz)
    ? merged.frequency_max_hz
    : SEQUENCE_LIMITS_DEFAULT.frequency_max_hz;
  if (frequency_max_hz > UI_FREQ_MAX_HZ) frequency_max_hz = UI_FREQ_MAX_HZ;
  if (frequency_max_hz < frequency_min_hz) {
    frequency_min_hz = SEQUENCE_LIMITS_DEFAULT.frequency_min_hz;
    frequency_max_hz = SEQUENCE_LIMITS_DEFAULT.frequency_max_hz;
  }
  return {
    ...merged,
    frequency_min_hz,
    frequency_max_hz,
  };
}

function protocolOptions(limits) {
  return { maxFrequencyHz: limits.frequency_max_hz };
}

export function createInitialSequence() {
  return {
    loop_mode: LOOP_MODE.ONCE,
    loop_count: 0,
    steps: [],
  };
}

function cloneStep(step) {
  if (!isPlainObject(step)) {
    return createDefaultSequenceStep(SEQUENCE_LIMITS_DEFAULT);
  }
  const motors = Array.isArray(step.motors) ? step.motors : [];
  const clonedMotors = Array.from({ length: MOTOR_COUNT }, (_, index) => {
    const source = isPlainObject(motors[index]) ? motors[index] : DEFAULT_MOTOR_PARAMS;
    return {
      waveform: source.waveform,
      frequency_hz: source.frequency_hz,
      amplitude_pct: source.amplitude_pct,
      phase_deg: source.phase_deg,
      ramp_ms: source.ramp_ms,
    };
  });
  return {
    duration_ms: step.duration_ms,
    motors: clonedMotors,
  };
}

/** Deep-enough clone of a sequence document (steps and motor arrays copied). */
export function cloneSequence(sequence) {
  const source = isPlainObject(sequence) ? sequence : createInitialSequence();
  const steps = Array.isArray(source.steps)
    ? source.steps.map((step) => cloneStep(step))
    : [];
  const loopMode = Number.isInteger(source.loop_mode) ? source.loop_mode : LOOP_MODE.ONCE;
  const loopCount = Number.isInteger(source.loop_count) ? source.loop_count : 0;
  return { loop_mode: loopMode, loop_count: loopCount, steps };
}

function normalizeTemplateMotor(template, index, limits) {
  let source = DEFAULT_MOTOR_PARAMS;
  if (Array.isArray(template)) {
    source =
      isPlainObject(template[index])
        ? template[index]
        : isPlainObject(template[0])
          ? template[0]
          : DEFAULT_MOTOR_PARAMS;
  } else if (isPlainObject(template)) {
    source = template;
  }
  return normalizePanelMotor(source, limits);
}

/**
 * Create a default editor step: 1000 ms, motors normalised to the limits.
 * A template (one motor object or a 3-motor array) seeds the motor values.
 */
export function createDefaultSequenceStep(limits, motorTemplate = null) {
  const lim = resolveLimits(limits);
  const duration = clamp(
    DEFAULT_STEP_DURATION_MS,
    lim.duration_min_ms,
    lim.duration_max_ms,
  );
  return {
    duration_ms: duration,
    motors: Array.from({ length: MOTOR_COUNT }, (_, index) =>
      normalizeTemplateMotor(motorTemplate, index, lim),
    ),
  };
}

function copySequenceWithSteps(sequence, steps) {
  const source = isPlainObject(sequence) ? sequence : createInitialSequence();
  return {
    loop_mode: Number.isInteger(source.loop_mode) ? source.loop_mode : LOOP_MODE.ONCE,
    loop_count: Number.isInteger(source.loop_count) ? source.loop_count : 0,
    steps,
  };
}

function requireStepIndex(sequence, index) {
  const length = Array.isArray(sequence?.steps) ? sequence.steps.length : 0;
  if (!Number.isInteger(index) || index < 0 || index >= length) {
    throw new RangeError(`step index must be an integer in 0..${Math.max(0, length - 1)}`);
  }
}

function requireMotorIndex(index) {
  if (!Number.isInteger(index) || index < 0 || index >= MOTOR_COUNT) {
    throw new RangeError(`motor index must be an integer in 0..${MOTOR_COUNT - 1}`);
  }
}

/** Parse and clamp a step duration to 1..65535 ms; null for non-numeric input. */
export function clampStepDurationValue(raw, limits) {
  const lim = resolveLimits(limits);
  const parsed = parseControlValue(raw);
  if (parsed === null) return null;
  return clamp(Math.round(parsed), lim.duration_min_ms, lim.duration_max_ms);
}

/** Parse and clamp one per-motor step field to the device/UI limits. */
export function clampStepMotorFieldValue(field, raw, limits) {
  const lim = resolveLimits(limits);
  return clampControlValue(field, raw, lim);
}

/** Clamp/parse a REPEAT loop count to 1..65535; null for non-numeric input. */
export function clampLoopCountValue(raw) {
  const parsed = parseControlValue(raw);
  if (parsed === null) return null;
  return clamp(Math.round(parsed), LOOP_COUNT_MIN, LOOP_COUNT_MAX);
}

export function setSequenceLoopMode(sequence, loopMode) {
  if (!Number.isInteger(loopMode) || loopMode < LOOP_MODE.ONCE || loopMode > LOOP_MODE.FOREVER) {
    throw new RangeError('loop_mode must be 0 (ONCE), 1 (REPEAT) or 2 (FOREVER)');
  }
  const source = sequence ?? createInitialSequence();
  const currentCount = Number.isInteger(source.loop_count) ? source.loop_count : 0;
  const loop_count =
    loopMode === LOOP_MODE.REPEAT
      ? currentCount >= LOOP_COUNT_MIN
        ? currentCount
        : 1
      : 0;
  return copySequenceWithSteps({ ...source, loop_mode: loopMode, loop_count }, Array.isArray(source.steps) ? [...source.steps] : []);
}

export function setSequenceLoopCount(sequence, rawValue) {
  const source = sequence ?? createInitialSequence();
  const steps = Array.isArray(source.steps) ? [...source.steps] : [];
  if (source.loop_mode !== LOOP_MODE.REPEAT) {
    return copySequenceWithSteps({ ...source, loop_count: 0 }, steps);
  }
  const parsed = clampLoopCountValue(rawValue);
  if (parsed === null) {
    return copySequenceWithSteps(source, steps);
  }
  return copySequenceWithSteps({ ...source, loop_count: parsed }, steps);
}

export function addSequenceStep(sequence, limits, motorTemplate = null) {
  const lim = resolveLimits(limits);
  const source = sequence ?? createInitialSequence();
  const steps = Array.isArray(source.steps) ? [...source.steps] : [];
  if (steps.length >= lim.max_steps) {
    throw new RangeError(`a sequence can have at most ${lim.max_steps} steps`);
  }
  steps.push(createDefaultSequenceStep(lim, motorTemplate ?? source.motors));
  return copySequenceWithSteps(source, steps);
}

export function removeSequenceStep(sequence, index) {
  requireStepIndex(sequence, index);
  const steps = [...sequence.steps];
  steps.splice(index, 1);
  return copySequenceWithSteps(sequence, steps);
}

export function duplicateSequenceStep(sequence, index, limits) {
  const lim = resolveLimits(limits);
  requireStepIndex(sequence, index);
  const steps = [...sequence.steps];
  if (steps.length >= lim.max_steps) {
    throw new RangeError(`a sequence can have at most ${lim.max_steps} steps`);
  }
  const original = sequence.steps[index];
  const duration = clamp(
    Math.round(Number(original.duration_ms)),
    lim.duration_min_ms,
    lim.duration_max_ms,
  );
  const motors = Array.from({ length: MOTOR_COUNT }, (_, motorIndex) => {
    const source = original.motors?.[motorIndex];
    if (!isPlainObject(source)) {
      return normalizePanelMotor(DEFAULT_MOTOR_PARAMS, lim);
    }
    return {
      waveform: source.waveform,
      frequency_hz: source.frequency_hz,
      amplitude_pct: source.amplitude_pct,
      phase_deg: source.phase_deg,
      ramp_ms: source.ramp_ms,
    };
  });
  steps.splice(index + 1, 0, { duration_ms: duration, motors });
  return copySequenceWithSteps(sequence, steps);
}

export function reorderSequenceStep(sequence, fromIndex, toIndex) {
  requireStepIndex(sequence, fromIndex);
  requireStepIndex(sequence, toIndex);
  const steps = [...sequence.steps];
  const [moved] = steps.splice(fromIndex, 1);
  steps.splice(toIndex, 0, moved);
  return copySequenceWithSteps(sequence, steps);
}

export function moveSequenceStep(sequence, index, delta) {
  requireStepIndex(sequence, index);
  const target = index + delta;
  if (!Number.isInteger(delta) || target < 0 || target >= sequence.steps.length) {
    return copySequenceWithSteps(sequence, [...sequence.steps]);
  }
  return reorderSequenceStep(sequence, index, target);
}

export function setStepDuration(sequence, index, value, limits) {
  const lim = resolveLimits(limits);
  requireStepIndex(sequence, index);
  const duration = clampStepDurationValue(value, lim);
  if (duration === null) {
    throw new RangeError('duration_ms must be numeric');
  }
  const steps = [...sequence.steps];
  steps[index] = { ...steps[index], duration_ms: duration };
  return copySequenceWithSteps(sequence, steps);
}

export function setStepMotorField(
  sequence,
  index,
  motorIndex,
  field,
  value,
  limits,
) {
  const lim = resolveLimits(limits);
  requireStepIndex(sequence, index);
  requireMotorIndex(motorIndex);
  const steps = [...sequence.steps];
  const step = steps[index];
  const motors = Array.from({ length: MOTOR_COUNT }, (_, i) => {
    const source = step.motors?.[i];
    if (!isPlainObject(source)) {
      return normalizePanelMotor(DEFAULT_MOTOR_PARAMS, lim);
    }
    return {
      waveform: source.waveform,
      frequency_hz: source.frequency_hz,
      amplitude_pct: source.amplitude_pct,
      phase_deg: source.phase_deg,
      ramp_ms: source.ramp_ms,
    };
  });
  const clamped = clampControlValue(field, value, lim);
  if (clamped === null) {
    throw new RangeError(`${field} must be numeric`);
  }
  const target = motors[motorIndex];
  target[field] = clamped;
  if (field === 'waveform' && clamped !== WAVEFORM.OFF && target.frequency_hz === 0) {
    target.frequency_hz = lim.frequency_min_hz;
  }
  steps[index] = { ...step, motors };
  return copySequenceWithSteps(sequence, steps);
}

export function setStepMotor(sequence, index, motorIndex, motor, limits) {
  const lim = resolveLimits(limits);
  requireStepIndex(sequence, index);
  requireMotorIndex(motorIndex);
  const steps = [...sequence.steps];
  const motors = Array.from({ length: MOTOR_COUNT }, (_, i) =>
    normalizePanelMotor(steps[index].motors?.[i] ?? DEFAULT_MOTOR_PARAMS, lim),
  );
  motors[motorIndex] = normalizePanelMotor(motor, lim);
  steps[index] = { ...steps[index], motors };
  return copySequenceWithSteps(sequence, steps);
}

export function sequenceTotalDurationMs(sequence) {
  if (!sequence || !Array.isArray(sequence.steps)) return 0;
  let total = 0;
  for (const step of sequence.steps) {
    const duration = Number(step?.duration_ms);
    if (Number.isFinite(duration) && duration > 0) total += Math.round(duration);
  }
  return total;
}

export function formatDurationMs(ms) {
  const value = Number.isFinite(ms) && ms > 0 ? Math.round(ms) : 0;
  if (value < 1000) return `${value} ms`;
  const seconds = value / 1000;
  const text = Number.isInteger(seconds)
    ? String(seconds)
    : seconds.toFixed(2).replace(/0+$/, '').replace(/\.$/, '');
  return `${text} s (${value} ms)`;
}

/**
 * Validate a sequence object against protocol limits and the device-reported
 * frequency/ramp/step limits. Never throws: returns {valid, errors, normalized}.
 * @returns {{valid:boolean, errors:Array<{field:string,message:string}>, normalized:object|null}}
 */
export function validateSequence(sequence, limits) {
  const lim = resolveLimits(limits);
  const errors = [];
  if (!isPlainObject(sequence)) {
    return {
      valid: false,
      errors: [{ field: '', message: 'Sequence must be an object.' }],
      normalized: null,
    };
  }
  const { loop_mode, loop_count, steps } = sequence;
  const modeValid =
    Number.isInteger(loop_mode) &&
    loop_mode >= LOOP_MODE.ONCE &&
    loop_mode <= LOOP_MODE.FOREVER;
  if (!modeValid) {
    errors.push({
      field: 'loop_mode',
      message: 'Loop mode must be ONCE (0), REPEAT (1) or FOREVER (2).',
    });
  }
  if (!Number.isInteger(loop_count) || loop_count < 0 || loop_count > LOOP_COUNT_MAX) {
    errors.push({
      field: 'loop_count',
      message: `Loop count must be an integer 0..${LOOP_COUNT_MAX}.`,
    });
  } else if (modeValid && loop_mode === LOOP_MODE.REPEAT) {
    if (loop_count < LOOP_COUNT_MIN) {
      errors.push({
        field: 'loop_count',
        message: `REPEAT loop count must be ${LOOP_COUNT_MIN}..${LOOP_COUNT_MAX} passes.`,
      });
    }
  } else if (modeValid && loop_count !== 0) {
    errors.push({
      field: 'loop_count',
      message: 'ONCE and FOREVER loop count must be 0.',
    });
  }
  if (!Array.isArray(steps)) {
    errors.push({ field: 'steps', message: 'Steps must be an array.' });
  } else if (steps.length < 1) {
    errors.push({ field: 'steps', message: 'Add at least one step.' });
  } else if (steps.length > lim.max_steps) {
    errors.push({
      field: 'steps',
      message: `A sequence can have at most ${lim.max_steps} steps.`,
    });
  }

  const normalizedSteps = [];
  if (Array.isArray(steps) && steps.length >= 1 && steps.length <= lim.max_steps) {
    for (let i = 0; i < steps.length; i += 1) {
      const rawStep = steps[i];
      const prefix = `steps[${i}]`;
      if (!isPlainObject(rawStep)) {
        errors.push({ field: prefix, message: `Step ${i + 1} must be an object.` });
        continue;
      }
      const duration = rawStep.duration_ms;
      if (
        !Number.isInteger(duration) ||
        duration < lim.duration_min_ms ||
        duration > lim.duration_max_ms
      ) {
        errors.push({
          field: `${prefix}.duration_ms`,
          message: `Step ${i + 1} duration must be ${lim.duration_min_ms}..${lim.duration_max_ms} ms.`,
        });
      }
      if (!Array.isArray(rawStep.motors) || rawStep.motors.length !== MOTOR_COUNT) {
        errors.push({
          field: `${prefix}.motors`,
          message: `Step ${i + 1} must have parameters for all 3 motors.`,
        });
        continue;
      }
      for (let m = 0; m < MOTOR_COUNT; m += 1) {
        const rawMotor = rawStep.motors[m];
        if (!isPlainObject(rawMotor)) {
          errors.push({
            field: `${prefix}.motors[${m}]`,
            message: `Step ${i + 1} motor ${m + 1} must be an object.`,
          });
          continue;
        }
        const rawFrequency = rawMotor.frequency_hz;
        if (Number.isInteger(rawFrequency) && rawFrequency > lim.frequency_max_hz) {
          const ceilingNote =
            lim.frequency_max_hz === UI_FREQ_MAX_HZ
              ? ' (UI tactile ceiling)'
              : '';
          errors.push({
            field: `${prefix}.motors[${m}].frequency_hz`,
            message: `Step ${i + 1} motor ${m + 1} frequency ${rawFrequency} Hz is above the ${lim.frequency_max_hz} Hz maximum${ceilingNote}; allowed ${lim.frequency_min_hz}–${lim.frequency_max_hz} Hz or 0 (off).`,
          });
          continue;
        }
        try {
          const normalized = normalizeMotorParams(rawMotor, protocolOptions(lim));
          if (normalized.ramp_ms > lim.ramp_max_ms) {
            errors.push({
              field: `${prefix}.motors[${m}].ramp_ms`,
              message: `Step ${i + 1} motor ${m + 1} ramp must be ${lim.ramp_min_ms}..${lim.ramp_max_ms} ms.`,
            });
          }
        } catch (err) {
          if (err instanceof ProtocolError) {
            errors.push({
              field: `${prefix}.motors[${m}].${err.field ?? 'params'}`,
              message: `Step ${i + 1} motor ${m + 1}: ${err.message}`,
            });
          } else {
            throw err;
          }
        }
      }
    }
  }

  let normalized = null;
  if (errors.length === 0) {
    try {
      normalized = {
        loop_mode,
        loop_count,
        steps: steps.map((step) => normalizeSequenceStep(step, protocolOptions(lim))),
      };
    } catch (err) {
      if (err instanceof ProtocolError) {
        errors.push({ field: err.field ?? 'sequence', message: err.message });
      } else {
        throw err;
      }
    }
  }
  return { valid: errors.length === 0, errors, normalized };
}

function assertExactKeys(obj, expectedKeys, path) {
  if (!isPlainObject(obj)) {
    throw new SequenceValidationError(`${path} must be an object.`, { field: path });
  }
  for (const key of expectedKeys) {
    if (!Object.prototype.hasOwnProperty.call(obj, key)) {
      throw new SequenceValidationError(
        `${path}.${key} is required in the sequence JSON schema.`,
        { field: `${path}.${key}` },
      );
    }
  }
  for (const key of Object.keys(obj)) {
    if (!expectedKeys.includes(key)) {
      throw new SequenceValidationError(
        `${path}.${key} is not part of the sequence JSON schema.`,
        { field: `${path}.${key}` },
      );
    }
  }
}

const MOTOR_KEYS = ['waveform', 'frequency_hz', 'amplitude_pct', 'phase_deg', 'ramp_ms'];

/**
 * Convert a validated sequence to the exported JSON document object. The steps
 * use the exact protocol step field names and canonical normalised values.
 */
export function sequenceToJsonObject(sequence, limits) {
  const result = validateSequence(sequence, limits);
  if (!result.valid) {
    const first = result.errors[0];
    throw new SequenceValidationError(
      first ? first.message : 'Sequence is invalid.',
      { field: first?.field ?? null, errors: result.errors },
    );
  }
  const normalized = result.normalized;
  return {
    format: SEQUENCE_JSON_FORMAT,
    version: SEQUENCE_JSON_VERSION,
    loop_mode: normalized.loop_mode,
    loop_count: normalized.loop_count,
    steps: normalized.steps.map((step) => ({
      duration_ms: step.duration_ms,
      motors: step.motors.map((motor) => ({
        waveform: motor.waveform,
        frequency_hz: motor.frequency_hz,
        amplitude_pct: motor.amplitude_pct,
        phase_deg: motor.phase_deg,
        ramp_ms: motor.ramp_ms,
      })),
    })),
  };
}

export function serializeSequenceJson(sequence, limits, options = {}) {
  const pretty = options.pretty !== false;
  const doc = sequenceToJsonObject(sequence, limits);
  return JSON.stringify(doc, null, pretty ? 2 : 0);
}

/**
 * Validate a parsed JSON document strictly against the sequence schema and
 * return the canonical sequence object.
 */
export function sequenceFromJsonObject(input, limits) {
  assertExactKeys(
    input,
    ['format', 'version', 'loop_mode', 'loop_count', 'steps'],
    'sequence',
  );
  if (input.format !== SEQUENCE_JSON_FORMAT) {
    throw new SequenceValidationError(
      `Unsupported sequence JSON format ${JSON.stringify(input.format)}; expected "${SEQUENCE_JSON_FORMAT}".`,
      { field: 'format' },
    );
  }
  if (input.version !== SEQUENCE_JSON_VERSION) {
    throw new SequenceValidationError(
      `Unsupported sequence JSON version ${JSON.stringify(input.version)}; expected ${SEQUENCE_JSON_VERSION}.`,
      { field: 'version' },
    );
  }
  if (!Array.isArray(input.steps)) {
    throw new SequenceValidationError('sequence.steps must be an array.', {
      field: 'steps',
    });
  }
  const lim = resolveLimits(limits);
  if (input.steps.length > lim.max_steps) {
    throw new SequenceValidationError(
      `Sequence JSON has ${input.steps.length} steps; maximum is ${lim.max_steps}.`,
      { field: 'steps' },
    );
  }
  for (let i = 0; i < input.steps.length; i += 1) {
    const step = input.steps[i];
    assertExactKeys(step, ['duration_ms', 'motors'], `steps[${i}]`);
    if (!Array.isArray(step.motors) || step.motors.length !== MOTOR_COUNT) {
      throw new SequenceValidationError(
        `steps[${i}].motors must contain exactly 3 motor objects.`,
        { field: `steps[${i}].motors` },
      );
    }
    for (let m = 0; m < MOTOR_COUNT; m += 1) {
      assertExactKeys(step.motors[m], MOTOR_KEYS, `steps[${i}].motors[${m}]`);
    }
  }
  const result = validateSequence(input, lim);
  if (!result.valid) {
    const first = result.errors[0];
    throw new SequenceValidationError(
      `Invalid sequence: ${first.field ? `${first.field}: ` : ''}${first.message}`,
      { field: first?.field ?? null, errors: result.errors },
    );
  }
  return result.normalized;
}

/** Parse and validate a JSON text document into a canonical sequence. */
export function parseSequenceJson(text, limits) {
  if (typeof text !== 'string' || text.trim() === '') {
    throw new SequenceValidationError('Sequence JSON file is empty.');
  }
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch (err) {
    throw new SequenceValidationError(
      `Sequence JSON could not be parsed: ${err && err.message ? err.message : String(err)}`,
    );
  }
  return sequenceFromJsonObject(parsed, limits);
}

export { WAVEFORM };
