/**
 * Pure pattern-template generators for the sequence editor (issue #68).
 *
 * Four templates build ordinary sequence steps using the existing protocol
 * step schema (docs/protocol.md §7.3.1) — there are no firmware or protocol
 * wire changes. Every generated step is normalised through
 * `normalizeSequenceStep` so off steps are written explicitly
 * `waveform=0, frequency_hz=0, amplitude_pct=0, phase_deg=0, ramp_ms=...`.
 *
 * Templates:
 * - Two-tone beat (`two_tone`): alternates frequency A and B on consecutive
 *   steps (default 60/70 Hz every 100 ms → Δf = 10 Hz, 10 switches/s). This is
 *   step alternation, not a simultaneous dual-oscillator mixer.
 * - Ping / tap (`ping`): on-step at the tone + off-step (waveform off),
 *   repeated for the requested cycles (default 65 Hz, 80 ms on / 220 ms off).
 * - Pulse train / throb (`pulse_train`): same gated on/off core with a shorter
 *   off time (default 65 Hz, 80 ms on / 40 ms off).
 * - Heartbeat (`heartbeat`): double-tap gate (on, short gap, on, longer rest)
 *   repeated for the requested cycles (default 65 Hz, 60/80/60/350 ms, 6 cycles).
 * - Swell (`swell`): amplitude ramp-up then ramp-down with optional linear
 *   frequency sweep between low/high frequency (default 65 Hz fixed,
 *   20→80→20 %, 8 steps up + 8 steps down).
 *
 * Limits: frequencies clamp to 20..min(250, device max) Hz and ramp / step
 * fields clamp to the device-reported/protocol limits; clamped or omitted
 * values produce warnings. Generated step counts never exceed
 * min(128, DeviceInfo.max_sequence_steps). Insertion is all-or-nothing and
 * rejects a sequence whose remaining capacity is too small.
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
import { cloneSequence } from './sequence-model.js';
import { UI_FREQ_MAX_HZ } from './motor-controls.js';
import { distributeDurations, resolveSweepLimits } from './sweep-generator.js';

export const PATTERN_KIND = Object.freeze({
  TWO_TONE: 'two_tone',
  PING: 'ping',
  PULSE_TRAIN: 'pulse_train',
  HEARTBEAT: 'heartbeat',
  SWELL: 'swell',
});

export const PATTERN_TEMPLATE_INFO = Object.freeze([
  Object.freeze({
    kind: PATTERN_KIND.TWO_TONE,
    label: 'Two-tone beat',
    description:
      'Alternates frequency A and B on consecutive steps (e.g. 60/70 Hz every 100 ms → 10 Hz beat/throb).',
  }),
  Object.freeze({
    kind: PATTERN_KIND.PING,
    label: 'Ping / tap',
    description:
      'Repeats a tone burst followed by a longer silent gap (on-step + off-step per cycle).',
  }),
  Object.freeze({
    kind: PATTERN_KIND.PULSE_TRAIN,
    label: 'Pulse train / throb',
    description:
      'Repeats a tone burst with a short off gap for a more continuous throb (on-step + off-step per cycle).',
  }),
  Object.freeze({
    kind: PATTERN_KIND.HEARTBEAT,
    label: 'Heartbeat (double tap)',
    description:
      'Repeats a double tap: two short tone bursts separated by a brief gap, followed by a longer rest (four steps per cycle).',
  }),
  Object.freeze({
    kind: PATTERN_KIND.SWELL,
    label: 'Swell',
    description:
      'Ramps amplitude from minimum to maximum then back down; frequency can stay fixed or glide between low/high.',
  }),
]);

export const PATTERN_DEFAULTS = Object.freeze({
  [PATTERN_KIND.TWO_TONE]: Object.freeze({
    motors: Object.freeze([true, true, true]),
    waveform: WAVEFORM.PULSE,
    tone_a_hz: 60,
    tone_b_hz: 70,
    switch_ms: 100,
    steps: 20,
    amplitude_pct: 10,
    phase_deg: 0,
    ramp_ms: 50,
  }),
  [PATTERN_KIND.PING]: Object.freeze({
    motors: Object.freeze([true, true, true]),
    waveform: WAVEFORM.PULSE,
    frequency_hz: 65,
    on_ms: 80,
    off_ms: 220,
    cycles: 8,
    amplitude_pct: 10,
    phase_deg: 0,
    ramp_ms: 50,
  }),
  [PATTERN_KIND.PULSE_TRAIN]: Object.freeze({
    motors: Object.freeze([true, true, true]),
    waveform: WAVEFORM.PULSE,
    frequency_hz: 65,
    on_ms: 80,
    off_ms: 40,
    cycles: 20,
    amplitude_pct: 10,
    phase_deg: 0,
    ramp_ms: 50,
  }),
  [PATTERN_KIND.HEARTBEAT]: Object.freeze({
    motors: Object.freeze([true, true, true]),
    waveform: WAVEFORM.PULSE,
    frequency_hz: 65,
    on_ms: 60,
    gap_ms: 80,
    rest_ms: 350,
    cycles: 6,
    amplitude_pct: 10,
    phase_deg: 0,
    ramp_ms: 50,
  }),
  [PATTERN_KIND.SWELL]: Object.freeze({
    motors: Object.freeze([true, true, true]),
    waveform: WAVEFORM.PULSE,
    frequency_low_hz: 65,
    frequency_high_hz: 65,
    up_ms: 800,
    down_ms: 800,
    steps_up: 8,
    steps_down: 8,
    amp_min_pct: 20,
    amp_max_pct: 80,
    amplitude_pct: 10,
    phase_deg: 0,
    ramp_ms: 50,
  }),
});

/** Validation error for malformed pattern configuration or insertion requests. */
export class PatternValidationError extends Error {
  constructor(message, details = {}) {
    super(message);
    this.name = 'PatternValidationError';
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

/** Resolve partial limits against protocol defaults, device max and UI cap. */
export function resolvePatternLimits(limits) {
  return resolveSweepLimits(limits);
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
  throw new PatternValidationError(`${label} must be a number.`, { field });
}

function normalizeMotors(motors) {
  if (!Array.isArray(motors) || motors.length !== MOTOR_COUNT) {
    throw new PatternValidationError(
      `Select motors as an array of ${MOTOR_COUNT} booleans (true = on).`,
      { field: 'motors' },
    );
  }
  const selected = motors.map((entry, index) => {
    if (entry === true || entry === 1) return true;
    if (entry === false || entry === 0) return false;
    throw new PatternValidationError(`motors[${index}] must be true or false.`, {
      field: `motors[${index}]`,
    });
  });
  if (!selected.some(Boolean)) {
    throw new PatternValidationError('Select at least one motor for the pattern.', {
      field: 'motors',
    });
  }
  return selected;
}

function normalizeWaveform(value) {
  const waveform = typeof value === 'string' && value.trim() !== '' ? Number(value) : value;
  if (!Number.isInteger(waveform) || waveform < WAVEFORM.SINE || waveform > WAVEFORM.PULSE) {
    throw new PatternValidationError(
      'Waveform must be sine (1), triangle (2) or pulse (3).',
      { field: 'waveform' },
    );
  }
  return waveform;
}

function clampFrequency(raw, field, label, lim, warnings) {
  const parsed = parseNumberInput(raw, field, label);
  const rounded = Math.round(parsed);
  const clamped = clamp(rounded, lim.frequency_min_hz, lim.frequency_max_hz);
  if (clamped !== rounded) {
    warnings.push(
      `${label} clamped from ${raw} Hz to ${clamped} Hz (allowed ${lim.frequency_min_hz}–${lim.frequency_max_hz} Hz).`,
    );
  }
  return clamped;
}

function parseDurationMs(raw, field, label, lim, warnings, minMs = lim.duration_min_ms) {
  const parsed = parseNumberInput(raw, field, label);
  const rounded = Math.round(parsed);
  const clamped = clamp(rounded, minMs, lim.duration_max_ms);
  if (clamped !== rounded) {
    warnings.push(
      `${label} clamped from ${raw} ms to ${clamped} ms (allowed ${minMs}–${lim.duration_max_ms} ms).`,
    );
  }
  return clamped;
}

function parseShared(rawConfig, defaults, lim, warnings, { includeAmplitude = true } = {}) {
  const motors = normalizeMotors(rawConfig.motors ?? defaults.motors);
  const waveform = normalizeWaveform(rawConfig.waveform ?? defaults.waveform);

  let amplitudePct = 0;
  if (includeAmplitude) {
    const amplitudeRaw = parseNumberInput(
      rawConfig.amplitude_pct ?? defaults.amplitude_pct,
      'amplitude_pct',
      'Amplitude',
    );
    amplitudePct = clamp(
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
  }

  const phaseRaw = parseNumberInput(
    rawConfig.phase_deg ?? defaults.phase_deg,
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

  const rampRaw = parseNumberInput(
    rawConfig.ramp_ms ?? defaults.ramp_ms,
    'ramp_ms',
    'Ramp',
  );
  const rampMs = clamp(Math.round(rampRaw), lim.ramp_min_ms, lim.ramp_max_ms);
  if (rampMs !== Math.round(rampRaw)) {
    warnings.push(
      `Ramp clamped from ${rampRaw} ms to ${rampMs} ms (allowed ${lim.ramp_min_ms}–${lim.ramp_max_ms} ms).`,
    );
  }

  return {
    motors,
    waveform,
    amplitudePct,
    phaseClamped,
    phaseDeg: phaseClamped === PHASE_MAX_DEG ? 0 : phaseClamped,
    rampMs,
  };
}

function buildMotorList(
  shared,
  { frequencyHz = null, amplitudePct = shared.amplitudePct, allOff = false } = {},
) {
  return shared.motors.map((isSelected) => {
    if (allOff || !isSelected) {
      return {
        waveform: WAVEFORM.OFF,
        frequency_hz: 0,
        amplitude_pct: 0,
        phase_deg: 0,
        ramp_ms: shared.rampMs,
      };
    }
    return {
      waveform: shared.waveform,
      frequency_hz: frequencyHz,
      amplitude_pct: amplitudePct,
      phase_deg: shared.phaseDeg,
      ramp_ms: shared.rampMs,
    };
  });
}

function makeStep(durationMs, motors, lim) {
  try {
    return normalizeSequenceStep(
      { duration_ms: durationMs, motors },
      { maxFrequencyHz: lim.frequency_max_hz },
    );
  } catch (err) {
    if (err instanceof ProtocolError) {
      throw new PatternValidationError(
        `Generated pattern step is invalid: ${err.message}`,
        { field: err.field ?? 'steps' },
      );
    }
    throw err;
  }
}

/** Fill a complete pattern config from template defaults. */
export function createDefaultPatternConfig(kind, overrides = {}) {
  if (!Object.values(PATTERN_KIND).includes(kind)) {
    throw new PatternValidationError(
      `Unknown pattern template ${JSON.stringify(kind)}; expected two_tone, ping, pulse_train, heartbeat or swell.`,
      { field: 'template' },
    );
  }
  const defaults = PATTERN_DEFAULTS[kind];
  const source = isPlainObject(overrides) ? overrides : {};
  return {
    template: kind,
    ...defaults,
    ...source,
    motors: Array.isArray(source.motors) ? [...source.motors] : [...defaults.motors],
  };
}

// ---------------------------------------------------------------------------
// Two-tone beat
// ---------------------------------------------------------------------------

/**
 * Generate alternating frequency A/B steps. The first step is tone A, the
 * second tone B, and so on; an odd step count ends on tone A. `steps` is the
 * total step count (20 default = 10 A/B pairs); `cycles` is accepted as an
 * alias for steps = cycles × 2 when `steps` is absent.
 */
export function generateTwoTonePattern(rawConfig = {}, limits) {
  const lim = resolvePatternLimits(limits);
  if (!isPlainObject(rawConfig)) {
    throw new PatternValidationError('Two-tone configuration must be an object.', {
      field: 'config',
    });
  }
  const defaults = PATTERN_DEFAULTS[PATTERN_KIND.TWO_TONE];
  const warnings = [];
  const shared = parseShared(rawConfig, defaults, lim, warnings);

  const toneAHz = clampFrequency(
    rawConfig.tone_a_hz ?? defaults.tone_a_hz,
    'tone_a_hz',
    'Tone A frequency',
    lim,
    warnings,
  );
  const toneBHz = clampFrequency(
    rawConfig.tone_b_hz ?? defaults.tone_b_hz,
    'tone_b_hz',
    'Tone B frequency',
    lim,
    warnings,
  );
  const switchMs = parseDurationMs(
    rawConfig.switch_ms ?? rawConfig.step_duration_ms ?? rawConfig.interval_ms ?? defaults.switch_ms,
    'switch_ms',
    'Switch interval',
    lim,
    warnings,
  );

  let requestedSteps;
  if (rawConfig.steps !== undefined) {
    requestedSteps = parseNumberInput(rawConfig.steps, 'steps', 'Step count');
  } else if (rawConfig.cycles !== undefined) {
    requestedSteps =
      parseNumberInput(rawConfig.cycles, 'cycles', 'Cycle count') * 2;
  } else {
    requestedSteps = defaults.steps;
  }
  const roundedSteps = Math.round(requestedSteps);
  const stepCount = clamp(roundedSteps, 1, lim.max_steps);
  if (stepCount !== roundedSteps) {
    warnings.push(
      `Step count clamped from ${roundedSteps} to ${stepCount} (allowed 1–${lim.max_steps}).`,
    );
  }

  const frequencies = [];
  const toneSequence = [];
  const steps = [];
  for (let index = 0; index < stepCount; index += 1) {
    const isA = index % 2 === 0;
    const frequencyHz = isA ? toneAHz : toneBHz;
    frequencies.push(frequencyHz);
    toneSequence.push(isA ? 'A' : 'B');
    steps.push(
      makeStep(
        switchMs,
        buildMotorList(shared, { frequencyHz }),
        lim,
      ),
    );
  }

  const beatDifferenceHz = Math.abs(toneBHz - toneAHz);
  const switchRateHz = 1000 / switchMs;
  return {
    kind: PATTERN_KIND.TWO_TONE,
    steps,
    stepCount,
    totalDurationMs: stepCount * switchMs,
    frequencies,
    toneSequence,
    toneAHz,
    toneBHz,
    switchMs,
    beatDifferenceHz,
    switchRateHz,
    pairCount: Math.floor(stepCount / 2),
    config: {
      motors: shared.motors,
      waveform: shared.waveform,
      tone_a_hz: toneAHz,
      tone_b_hz: toneBHz,
      switch_ms: switchMs,
      steps: stepCount,
      amplitude_pct: shared.amplitudePct,
      phase_deg: shared.phaseClamped,
      ramp_ms: shared.rampMs,
    },
    warnings,
  };
}

// ---------------------------------------------------------------------------
// Ping / tap and pulse train / throb (shared on/off gate)
// ---------------------------------------------------------------------------

function generateGatedPattern(kind, rawConfig, limits) {
  const lim = resolvePatternLimits(limits);
  if (!isPlainObject(rawConfig)) {
    throw new PatternValidationError('Pattern configuration must be an object.', {
      field: 'config',
    });
  }
  const defaults = PATTERN_DEFAULTS[kind];
  const warnings = [];
  const shared = parseShared(rawConfig, defaults, lim, warnings);

  const frequencyHz = clampFrequency(
    rawConfig.frequency_hz ?? defaults.frequency_hz,
    'frequency_hz',
    'Tone frequency',
    lim,
    warnings,
  );
  const onMs = parseDurationMs(
    rawConfig.on_ms ?? defaults.on_ms,
    'on_ms',
    'On time',
    lim,
    warnings,
  );
  const offRaw = parseNumberInput(
    rawConfig.off_ms ?? defaults.off_ms,
    'off_ms',
    'Off time',
  );
  const roundedOff = Math.round(offRaw);
  let offMs = clamp(roundedOff, 0, lim.duration_max_ms);
  if (offMs !== roundedOff) {
    warnings.push(
      `Off time clamped from ${offRaw} ms to ${offMs} ms (allowed 0–${lim.duration_max_ms} ms).`,
    );
  }
  if (offMs > 0 && lim.max_steps < 2) {
    warnings.push(
      `Off step omitted because the device maximum is ${lim.max_steps} step; generated on-step only.`,
    );
    offMs = 0;
  }

  const stepsPerCycle = offMs > 0 ? 2 : 1;
  const maxCycles = Math.max(1, Math.floor(lim.max_steps / stepsPerCycle));
  const requestedCycles = parseNumberInput(
    rawConfig.cycles ?? defaults.cycles,
    'cycles',
    'Cycle count',
  );
  const roundedCycles = Math.round(requestedCycles);
  const cycles = clamp(roundedCycles, 1, maxCycles);
  if (cycles !== roundedCycles) {
    warnings.push(
      `Cycle count clamped from ${roundedCycles} to ${cycles} (allowed 1–${maxCycles} at ${stepsPerCycle} step(s) per cycle and a ${lim.max_steps}-step limit).`,
    );
  }

  const steps = [];
  for (let cycle = 0; cycle < cycles; cycle += 1) {
    steps.push(
      makeStep(
        onMs,
        buildMotorList(shared, { frequencyHz }),
        lim,
      ),
    );
    if (offMs > 0) {
      steps.push(makeStep(offMs, buildMotorList(shared, { allOff: true }), lim));
    }
  }

  const periodMs = onMs + offMs;
  return {
    kind,
    steps,
    stepCount: steps.length,
    totalDurationMs: cycles * periodMs,
    cycles,
    pulseCount: cycles,
    onMs,
    offMs,
    frequencyHz,
    periodMs,
    repetitionRateHz: 1000 / periodMs,
    config: {
      motors: shared.motors,
      waveform: shared.waveform,
      frequency_hz: frequencyHz,
      on_ms: onMs,
      off_ms: offMs,
      cycles,
      amplitude_pct: shared.amplitudePct,
      phase_deg: shared.phaseClamped,
      ramp_ms: shared.rampMs,
    },
    warnings,
  };
}

/** Generate ping/tap steps: one tone step + one off step per cycle. */
export function generatePingPattern(rawConfig = {}, limits) {
  return generateGatedPattern(PATTERN_KIND.PING, rawConfig, limits);
}

/** Generate pulse-train/throb steps using the gated on/off core. */
export function generatePulseTrainPattern(rawConfig = {}, limits) {
  return generateGatedPattern(PATTERN_KIND.PULSE_TRAIN, rawConfig, limits);
}

// ---------------------------------------------------------------------------
// Heartbeat (double tap)
// ---------------------------------------------------------------------------

function parseGapMs(raw, field, label, lim, warnings) {
  const parsed = parseNumberInput(raw, field, label);
  const rounded = Math.round(parsed);
  const clamped = clamp(rounded, 0, lim.duration_max_ms);
  if (clamped !== rounded) {
    warnings.push(
      `${label} clamped from ${raw} ms to ${clamped} ms (allowed 0–${lim.duration_max_ms} ms).`,
    );
  }
  return clamped;
}

/**
 * Generate a double-tap heartbeat: on, brief gap off, on, longer rest off,
 * repeated for the requested cycles. Both taps use `on_ms`.
 */
export function generateHeartbeatPattern(rawConfig = {}, limits) {
  const lim = resolvePatternLimits(limits);
  if (!isPlainObject(rawConfig)) {
    throw new PatternValidationError('Heartbeat configuration must be an object.', {
      field: 'config',
    });
  }
  const defaults = PATTERN_DEFAULTS[PATTERN_KIND.HEARTBEAT];
  const warnings = [];
  const shared = parseShared(rawConfig, defaults, lim, warnings);

  const frequencyHz = clampFrequency(
    rawConfig.frequency_hz ?? defaults.frequency_hz,
    'frequency_hz',
    'Tone frequency',
    lim,
    warnings,
  );
  const onMs = parseDurationMs(
    rawConfig.on_ms ?? defaults.on_ms,
    'on_ms',
    'Tap on time',
    lim,
    warnings,
  );
  const gapMs = parseGapMs(
    rawConfig.gap_ms ?? defaults.gap_ms,
    'gap_ms',
    'Gap between taps',
    lim,
    warnings,
  );
  const restMs = parseGapMs(
    rawConfig.rest_ms ?? defaults.rest_ms,
    'rest_ms',
    'Rest after double tap',
    lim,
    warnings,
  );

  const cycleSlots = [
    { on: true, durationMs: onMs },
    ...(gapMs > 0 ? [{ on: false, durationMs: gapMs }] : []),
    { on: true, durationMs: onMs },
    ...(restMs > 0 ? [{ on: false, durationMs: restMs }] : []),
  ];
  const stepsPerCycle = cycleSlots.length;
  const maxCycles = Math.max(1, Math.floor(lim.max_steps / stepsPerCycle));
  const requestedCycles = parseNumberInput(
    rawConfig.cycles ?? defaults.cycles,
    'cycles',
    'Cycle count',
  );
  const roundedCycles = Math.round(requestedCycles);
  const cycles = clamp(roundedCycles, 1, maxCycles);
  if (cycles !== roundedCycles) {
    warnings.push(
      `Cycle count clamped from ${roundedCycles} to ${cycles} (allowed 1–${maxCycles} at ${stepsPerCycle} step(s) per cycle and a ${lim.max_steps}-step limit).`,
    );
  }

  const steps = [];
  for (let cycle = 0; cycle < cycles; cycle += 1) {
    for (const slot of cycleSlots) {
      if (steps.length >= lim.max_steps) break;
      steps.push(
        makeStep(
          slot.durationMs,
          buildMotorList(
            shared,
            slot.on ? { frequencyHz } : { allOff: true },
          ),
          lim,
        ),
      );
    }
  }
  if (steps.length < cycles * stepsPerCycle) {
    warnings.push(
      `Heartbeat steps truncated to fit the ${lim.max_steps}-step limit.`,
    );
  }

  const periodMs = cycleSlots.reduce((total, slot) => total + slot.durationMs, 0);
  const totalDurationMs = steps.reduce((total, step) => total + step.duration_ms, 0);
  return {
    kind: PATTERN_KIND.HEARTBEAT,
    steps,
    stepCount: steps.length,
    totalDurationMs,
    cycles,
    pulseCount: cycles * 2,
    onMs,
    gapMs,
    restMs,
    frequencyHz,
    periodMs,
    cycleSlots: cycleSlots.map((slot) => (slot.on ? 'on' : 'off')),
    repetitionRateHz: periodMs > 0 ? 1000 / periodMs : 0,
    config: {
      motors: shared.motors,
      waveform: shared.waveform,
      frequency_hz: frequencyHz,
      on_ms: onMs,
      gap_ms: gapMs,
      rest_ms: restMs,
      cycles,
      amplitude_pct: shared.amplitudePct,
      phase_deg: shared.phaseClamped,
      ramp_ms: shared.rampMs,
    },
    warnings,
  };
}

// ---------------------------------------------------------------------------
// Swell
// ---------------------------------------------------------------------------

/**
 * Generate an amplitude ramp-up then ramp-down envelope. Up steps include
 * both `amp_min_pct` (first) and `amp_max_pct` (last); down steps start below
 * the peak and finish at `amp_min_pct`, so looping the sequence returns to the
 * minimum without a duplicated peak. Segment times are split across their
 * step counts with the earliest steps receiving any remainder milliseconds.
 */
export function generateSwellPattern(rawConfig = {}, limits) {
  const lim = resolvePatternLimits(limits);
  if (!isPlainObject(rawConfig)) {
    throw new PatternValidationError('Swell configuration must be an object.', {
      field: 'config',
    });
  }
  const defaults = PATTERN_DEFAULTS[PATTERN_KIND.SWELL];
  const warnings = [];
  const shared = parseShared(rawConfig, defaults, lim, warnings, {
    includeAmplitude: false,
  });

  const lowRaw =
    rawConfig.frequency_low_hz ?? rawConfig.frequency_hz ?? defaults.frequency_low_hz;
  const highRaw =
    rawConfig.frequency_high_hz ?? rawConfig.frequency_hz ?? defaults.frequency_high_hz;
  const frequencyLowHz = clampFrequency(
    lowRaw,
    'frequency_low_hz',
    'Low frequency',
    lim,
    warnings,
  );
  const frequencyHighHz = clampFrequency(
    highRaw,
    'frequency_high_hz',
    'High frequency',
    lim,
    warnings,
  );

  const ampMinRaw = parseNumberInput(
    rawConfig.amp_min_pct ?? rawConfig.amplitude_min_pct ?? defaults.amp_min_pct,
    'amp_min_pct',
    'Minimum amplitude',
  );
  let ampMinPct = clamp(
    Math.round(ampMinRaw),
    lim.amplitude_min_pct,
    lim.amplitude_max_pct,
  );
  if (ampMinPct !== Math.round(ampMinRaw)) {
    warnings.push(
      `Minimum amplitude clamped from ${ampMinRaw}% to ${ampMinPct}% (allowed ${lim.amplitude_min_pct}–${lim.amplitude_max_pct}%).`,
    );
  }
  const ampMaxRaw = parseNumberInput(
    rawConfig.amp_max_pct ?? rawConfig.amplitude_max_pct ?? defaults.amp_max_pct,
    'amp_max_pct',
    'Maximum amplitude',
  );
  let ampMaxPct = clamp(
    Math.round(ampMaxRaw),
    lim.amplitude_min_pct,
    lim.amplitude_max_pct,
  );
  if (ampMaxPct !== Math.round(ampMaxRaw)) {
    warnings.push(
      `Maximum amplitude clamped from ${ampMaxRaw}% to ${ampMaxPct}% (allowed ${lim.amplitude_min_pct}–${lim.amplitude_max_pct}%).`,
    );
  }
  if (ampMinPct > ampMaxPct) {
    warnings.push(
      `Minimum amplitude ${ampMinPct}% was greater than maximum ${ampMaxPct}%; swapped.`,
    );
    const swap = ampMinPct;
    ampMinPct = ampMaxPct;
    ampMaxPct = swap;
  }
  if (ampMaxPct > lim.amplitude_ceiling_pct) {
    warnings.push(
      `Amplitude ${ampMaxPct}% is above the reported ${lim.amplitude_ceiling_pct}% firmware ceiling; the device will cap effective output.`,
    );
  }

  const requestedUp = Math.round(
    parseNumberInput(
      rawConfig.steps_up ?? defaults.steps_up,
      'steps_up',
      'Up ramp steps',
    ),
  );
  const requestedDown = Math.round(
    parseNumberInput(
      rawConfig.steps_down ?? defaults.steps_down,
      'steps_down',
      'Down ramp steps',
    ),
  );
  let stepsUp;
  let stepsDown;
  if (lim.max_steps < 2) {
    stepsUp = 1;
    stepsDown = 0;
    if (requestedUp !== stepsUp || requestedDown !== stepsDown) {
      warnings.push(
        `Step counts clamped to fit the ${lim.max_steps}-step limit (1 up step, no down steps).`,
      );
    }
  } else {
    stepsUp = clamp(requestedUp, 1, lim.max_steps - 1);
    if (stepsUp !== requestedUp) {
      warnings.push(
        `Up ramp steps clamped from ${requestedUp} to ${stepsUp} (allowed 1–${lim.max_steps - 1}).`,
      );
    }
    stepsDown = clamp(requestedDown, 1, lim.max_steps - stepsUp);
    if (stepsDown !== requestedDown) {
      warnings.push(
        `Down ramp steps clamped from ${requestedDown} to ${stepsDown} (allowed 1–${lim.max_steps - stepsUp}).`,
      );
    }
  }

  const upTotalRaw = parseNumberInput(
    rawConfig.up_ms ?? defaults.up_ms,
    'up_ms',
    'Up ramp time',
  );
  const upMinTotal = stepsUp * lim.duration_min_ms;
  const upMaxTotal = stepsUp * lim.duration_max_ms;
  const upDurationMs = clamp(Math.round(upTotalRaw), upMinTotal, upMaxTotal);
  if (upDurationMs !== Math.round(upTotalRaw)) {
    warnings.push(
      `Up ramp time clamped from ${upTotalRaw} ms to ${upDurationMs} ms for ${stepsUp} step(s) (allowed ${upMinTotal}–${upMaxTotal} ms).`,
    );
  }
  const upDurations = distributeDurations(upDurationMs, stepsUp);

  const downTotalRaw = parseNumberInput(
    rawConfig.down_ms ?? defaults.down_ms,
    'down_ms',
    'Down ramp time',
  );
  let downDurationMs = 0;
  let downDurations = [];
  if (stepsDown > 0) {
    const downMinTotal = stepsDown * lim.duration_min_ms;
    const downMaxTotal = stepsDown * lim.duration_max_ms;
    downDurationMs = clamp(Math.round(downTotalRaw), downMinTotal, downMaxTotal);
    if (downDurationMs !== Math.round(downTotalRaw)) {
      warnings.push(
        `Down ramp time clamped from ${downTotalRaw} ms to ${downDurationMs} ms for ${stepsDown} step(s) (allowed ${downMinTotal}–${downMaxTotal} ms).`,
      );
    }
    downDurations = distributeDurations(downDurationMs, stepsDown);
  }

  const interpolateUp = (low, high, index, count) => {
    if (low === high) return low;
    if (count <= 1) return high;
    return Math.round(low + ((high - low) * index) / (count - 1));
  };
  const interpolateDown = (low, high, index, count) => {
    if (low === high) return low;
    const fraction = (index + 1) / count;
    return Math.round(high - (high - low) * fraction);
  };

  const amplitudes = [];
  const frequencies = [];
  const durations = [];
  const directions = [];
  for (let index = 0; index < stepsUp; index += 1) {
    amplitudes.push(
      stepsUp === 1
        ? ampMaxPct
        : interpolateUp(ampMinPct, ampMaxPct, index, stepsUp),
    );
    frequencies.push(
      clamp(
        interpolateUp(frequencyLowHz, frequencyHighHz, index, stepsUp),
        lim.frequency_min_hz,
        lim.frequency_max_hz,
      ),
    );
    durations.push(upDurations[index]);
    directions.push('up');
  }
  for (let index = 0; index < stepsDown; index += 1) {
    amplitudes.push(interpolateDown(ampMinPct, ampMaxPct, index, stepsDown));
    frequencies.push(
      clamp(
        interpolateDown(frequencyLowHz, frequencyHighHz, index, stepsDown),
        lim.frequency_min_hz,
        lim.frequency_max_hz,
      ),
    );
    durations.push(downDurations[index]);
    directions.push('down');
  }

  const steps = amplitudes.map((amplitudePct, index) =>
    makeStep(
      durations[index],
      buildMotorList(shared, {
        frequencyHz: frequencies[index],
        amplitudePct,
      }),
      lim,
    ),
  );

  return {
    kind: PATTERN_KIND.SWELL,
    steps,
    stepCount: steps.length,
    totalDurationMs: upDurationMs + downDurationMs,
    amplitudes,
    frequencies,
    durations,
    directions,
    upSteps: stepsUp,
    downSteps: stepsDown,
    upDurationMs,
    downDurationMs,
    amplitudeMinPct: ampMinPct,
    amplitudeMaxPct: ampMaxPct,
    frequencyLowHz,
    frequencyHighHz,
    config: {
      motors: shared.motors,
      waveform: shared.waveform,
      frequency_low_hz: frequencyLowHz,
      frequency_high_hz: frequencyHighHz,
      up_ms: upDurationMs,
      down_ms: downDurationMs,
      steps_up: stepsUp,
      steps_down: stepsDown,
      amp_min_pct: ampMinPct,
      amp_max_pct: ampMaxPct,
      phase_deg: shared.phaseClamped,
      ramp_ms: shared.rampMs,
    },
    warnings,
  };
}

// ---------------------------------------------------------------------------
// Dispatch
// ---------------------------------------------------------------------------

/** Generate a pattern by template kind with a consistent result shape. */
export function generatePattern(kind, rawConfig = {}, limits) {
  switch (kind) {
    case PATTERN_KIND.TWO_TONE:
      return generateTwoTonePattern(rawConfig, limits);
    case PATTERN_KIND.PING:
      return generatePingPattern(rawConfig, limits);
    case PATTERN_KIND.PULSE_TRAIN:
      return generatePulseTrainPattern(rawConfig, limits);
    case PATTERN_KIND.HEARTBEAT:
      return generateHeartbeatPattern(rawConfig, limits);
    case PATTERN_KIND.SWELL:
      return generateSwellPattern(rawConfig, limits);
    default:
      throw new PatternValidationError(
        `Unknown pattern template ${JSON.stringify(kind)}; expected two_tone, ping, pulse_train, heartbeat or swell.`,
        { field: 'template' },
      );
  }
}

// ---------------------------------------------------------------------------
// Insertion / removal (all-or-nothing within the step cap)
// ---------------------------------------------------------------------------

function extractSteps(stepsOrResult) {
  if (Array.isArray(stepsOrResult)) return stepsOrResult;
  if (isPlainObject(stepsOrResult) && Array.isArray(stepsOrResult.steps)) {
    return stepsOrResult.steps;
  }
  return null;
}

/**
 * Insert generated pattern steps into a sequence at a 0-based index (0 =
 * before first step, steps.length = at end). Rejects the whole insert with a
 * clear PatternValidationError when the max-steps cap would be exceeded or any
 * step is invalid; never returns a partial insert and never mutates the input.
 */
export function insertPatternSteps(sequence, stepsOrResult, index, limits) {
  const lim = resolvePatternLimits(limits);
  const source = cloneSequence(sequence);
  const existing = source.steps;
  const rawSteps = extractSteps(stepsOrResult);
  if (!rawSteps || rawSteps.length < 1) {
    throw new PatternValidationError('No pattern steps to insert.', { field: 'steps' });
  }
  if (
    !Number.isInteger(index) ||
    index < 0 ||
    index > existing.length
  ) {
    throw new PatternValidationError(
      `Insert position must be an integer 0..${existing.length}.`,
      { field: 'insert_index' },
    );
  }
  const needed = rawSteps.length;
  if (existing.length + needed > lim.max_steps) {
    const available = Math.max(0, lim.max_steps - existing.length);
    throw new PatternValidationError(
      `Cannot insert ${needed} pattern step(s): the sequence has ${existing.length} of ${lim.max_steps} steps (${available} free). Remove steps or reduce the pattern; nothing was inserted.`,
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
        throw new PatternValidationError(
          `Pattern step is invalid: ${err.message}`,
          { field: err.field ?? 'steps' },
        );
      }
      throw err;
    }
    for (const motor of normalized.motors) {
      if (motor.ramp_ms < lim.ramp_min_ms || motor.ramp_ms > lim.ramp_max_ms) {
        throw new PatternValidationError(
          `Pattern step ramp must be ${lim.ramp_min_ms}–${lim.ramp_max_ms} ms.`,
          { field: 'ramp_ms' },
        );
      }
      if (
        motor.amplitude_pct < lim.amplitude_min_pct ||
        motor.amplitude_pct > lim.amplitude_max_pct
      ) {
        throw new PatternValidationError(
          `Pattern step amplitude must be ${lim.amplitude_min_pct}–${lim.amplitude_max_pct}%.`,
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
export function removePatternSteps(sequence, startIndex, count) {
  const source = cloneSequence(sequence);
  const length = source.steps.length;
  if (!Number.isInteger(startIndex) || startIndex < 0 || startIndex >= length) {
    throw new PatternValidationError(
      `Remove start index must be an integer 0..${Math.max(0, length - 1)}.`,
      { field: 'start_index' },
    );
  }
  if (!Number.isInteger(count) || count < 1) {
    throw new PatternValidationError('Remove count must be a positive integer.', {
      field: 'count',
    });
  }
  if (startIndex + count > length) {
    throw new PatternValidationError(
      `Cannot remove ${count} step(s) from index ${startIndex}; sequence has ${length} step(s).`,
      { field: 'count' },
    );
  }
  source.steps.splice(startIndex, count);
  return source;
}

export const PATTERN_LIMITS_CAP = Object.freeze({
  max_steps_absolute: MAX_SEQUENCE_STEPS,
  frequency_min_hz: FREQ_MIN_HZ,
  frequency_max_ui_hz: UI_FREQ_MAX_HZ,
  phase_max_deg: PHASE_MAX_DEG,
  ramp_min_ms: RAMP_MIN_MS,
  ramp_max_ms: RAMP_MAX_MS,
  duration_min_ms: STEP_MIN_MS,
  duration_max_ms: STEP_MAX_MS,
});
