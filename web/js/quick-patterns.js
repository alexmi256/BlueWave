/**
 * One-click looping "Quick patterns" presets for the sequence editor (issue #70).
 *
 * Each preset is a complete FOREVER sequence built from the existing pure
 * pattern generators (no firmware or protocol changes) and validated through
 * the protocol/sequence codec before it can reach the editor or device.
 *
 * All presets use Pulse waveform, the default 10 % requested amplitude
 * (within both the production 10 % ceiling and the bench 50 % firmware),
 * 20–250 Hz UI frequencies, a 50 ms ramp, and loop mode FOREVER / loop_count 0.
 * The swell preset stays inside 2–10 % so it is audible/tactile on production
 * firmware without ever requesting more than the default ceiling.
 */

import { LOOP_MODE, WAVEFORM } from './protocol.js';
import {
  PatternValidationError,
  generatePingPattern,
  generatePulseTrainPattern,
  generateSwellPattern,
  generateTwoTonePattern,
  resolvePatternLimits,
} from './pattern-generator.js';
import { validateSequence } from './sequence-model.js';

export const QUICK_PATTERN_IDS = Object.freeze({
  PULSE_BUZZ: 'pulse_buzz',
  TWO_TONE_BEAT: 'two_tone_beat',
  PING_TAP: 'ping_tap',
  PULSE_TRAIN_THROB: 'pulse_train_throb',
  SWELL: 'swell',
});

export const QUICK_PATTERN_ACTION_LABEL = 'Try loop';

export const QUICK_PATTERN_INFO = Object.freeze([
  Object.freeze({
    id: QUICK_PATTERN_IDS.PULSE_BUZZ,
    name: 'Pulse buzz',
    description:
      '65 Hz Pulse at 10 % for 500 ms, looping continuously until stopped.',
    actionLabel: QUICK_PATTERN_ACTION_LABEL,
  }),
  Object.freeze({
    id: QUICK_PATTERN_IDS.TWO_TONE_BEAT,
    name: 'Two-tone beat',
    description:
      '60/70 Hz Pulse alternating every 100 ms (20 steps) for a ~10 Hz beat.',
    actionLabel: QUICK_PATTERN_ACTION_LABEL,
  }),
  Object.freeze({
    id: QUICK_PATTERN_IDS.PING_TAP,
    name: 'Ping / tap',
    description:
      '65 Hz Pulse 80 ms on / 220 ms off for 8 cycles — a distinct tap.',
    actionLabel: QUICK_PATTERN_ACTION_LABEL,
  }),
  Object.freeze({
    id: QUICK_PATTERN_IDS.PULSE_TRAIN_THROB,
    name: 'Pulse train / throb',
    description:
      '65 Hz Pulse 80 ms on / 40 ms off for 20 cycles — a dense throb.',
    actionLabel: QUICK_PATTERN_ACTION_LABEL,
  }),
  Object.freeze({
    id: QUICK_PATTERN_IDS.SWELL,
    name: 'Swell',
    description:
      '65 Hz Pulse swelling 2 %→10 %→2 % over 800 ms up / 800 ms down (16 steps).',
    actionLabel: QUICK_PATTERN_ACTION_LABEL,
  }),
]);

const ALL_MOTORS = Object.freeze([true, true, true]);

export const QUICK_PATTERN_CONFIGS = Object.freeze({
  [QUICK_PATTERN_IDS.PULSE_BUZZ]: Object.freeze({
    kind: 'pulse_buzz',
    motors: ALL_MOTORS,
    waveform: WAVEFORM.PULSE,
    frequency_hz: 65,
    on_ms: 500,
    off_ms: 0,
    cycles: 1,
    amplitude_pct: 10,
    phase_deg: 0,
    ramp_ms: 50,
  }),
  [QUICK_PATTERN_IDS.TWO_TONE_BEAT]: Object.freeze({
    kind: 'two_tone',
    motors: ALL_MOTORS,
    waveform: WAVEFORM.PULSE,
    tone_a_hz: 60,
    tone_b_hz: 70,
    switch_ms: 100,
    steps: 20,
    amplitude_pct: 10,
    phase_deg: 0,
    ramp_ms: 50,
  }),
  [QUICK_PATTERN_IDS.PING_TAP]: Object.freeze({
    kind: 'ping',
    motors: ALL_MOTORS,
    waveform: WAVEFORM.PULSE,
    frequency_hz: 65,
    on_ms: 80,
    off_ms: 220,
    cycles: 8,
    amplitude_pct: 10,
    phase_deg: 0,
    ramp_ms: 50,
  }),
  [QUICK_PATTERN_IDS.PULSE_TRAIN_THROB]: Object.freeze({
    kind: 'pulse_train',
    motors: ALL_MOTORS,
    waveform: WAVEFORM.PULSE,
    frequency_hz: 65,
    on_ms: 80,
    off_ms: 40,
    cycles: 20,
    amplitude_pct: 10,
    phase_deg: 0,
    ramp_ms: 50,
  }),
  [QUICK_PATTERN_IDS.SWELL]: Object.freeze({
    kind: 'swell',
    motors: ALL_MOTORS,
    waveform: WAVEFORM.PULSE,
    frequency_low_hz: 65,
    frequency_high_hz: 65,
    up_ms: 800,
    down_ms: 800,
    steps_up: 8,
    steps_down: 8,
    amp_min_pct: 2,
    amp_max_pct: 10,
    amplitude_pct: 10,
    phase_deg: 0,
    ramp_ms: 50,
  }),
});

/** Validation error for an unknown or invalid quick-pattern preset. */
export class QuickPatternError extends Error {
  constructor(message, details = {}) {
    super(message);
    this.name = 'QuickPatternError';
    this.field = details.field ?? null;
    this.patternId = details.patternId ?? null;
    this.errors = Array.isArray(details.errors) ? details.errors : [];
  }
}

export function getQuickPatternInfo(id) {
  return QUICK_PATTERN_INFO.find((entry) => entry.id === id) ?? null;
}

function generatePresetPattern(id, config, limits) {
  switch (id) {
    case QUICK_PATTERN_IDS.PULSE_BUZZ:
      // Reuse the gated generator with zero off-time and one cycle: exactly one
      // 500 ms on step, no implicit off step.
      return generatePulseTrainPattern(config, limits);
    case QUICK_PATTERN_IDS.TWO_TONE_BEAT:
      return generateTwoTonePattern(config, limits);
    case QUICK_PATTERN_IDS.PING_TAP:
      return generatePingPattern(config, limits);
    case QUICK_PATTERN_IDS.PULSE_TRAIN_THROB:
      return generatePulseTrainPattern(config, limits);
    case QUICK_PATTERN_IDS.SWELL:
      return generateSwellPattern(config, limits);
    default:
      throw new QuickPatternError(
        `Unknown quick pattern ${JSON.stringify(id)}.`,
        { field: 'pattern', patternId: id },
      );
  }
}

/**
 * Build and validate a complete quick-pattern sequence. Generation uses the
 * existing pattern generators and limits (clamping to device limits when
 * needed); the resulting sequence is always FOREVER / loop_count 0 and is
 * validated through `validateSequence` before being returned.
 */
export function generateQuickPattern(id, limits) {
  const info = getQuickPatternInfo(id);
  if (!info) {
    throw new QuickPatternError(
      `Unknown quick pattern ${JSON.stringify(id)}; expected pulse_buzz, two_tone_beat, ping_tap, pulse_train_throb or swell.`,
      { field: 'pattern', patternId: id },
    );
  }
  const config = QUICK_PATTERN_CONFIGS[id];
  const resolved = resolvePatternLimits(limits);
  let pattern;
  try {
    pattern = generatePresetPattern(id, config, limits);
  } catch (err) {
    if (err instanceof PatternValidationError) {
      throw new QuickPatternError(
        `Quick pattern “${info.name}” could not be generated: ${err.message}`,
        { field: err.field, patternId: id },
      );
    }
    throw err;
  }

  const sequence = {
    loop_mode: LOOP_MODE.FOREVER,
    loop_count: 0,
    steps: pattern.steps,
  };
  const validation = validateSequence(sequence, limits);
  if (!validation.valid) {
    const first = validation.errors[0];
    throw new QuickPatternError(
      `Quick pattern “${info.name}” is invalid: ${first ? first.message : 'validation failed'}`,
      {
        field: first?.field ?? 'sequence',
        patternId: id,
        errors: validation.errors,
      },
    );
  }
  const normalized = validation.normalized;
  if (normalized.loop_mode !== LOOP_MODE.FOREVER || normalized.loop_count !== 0) {
    throw new QuickPatternError(
      `Quick pattern “${info.name}” must use FOREVER loop mode with loop_count 0.`,
      { field: 'loop_mode', patternId: id },
    );
  }
  return {
    id,
    name: info.name,
    description: info.description,
    actionLabel: info.actionLabel,
    sequence: normalized,
    pattern,
    steps: normalized.steps,
    stepCount: normalized.steps.length,
    totalDurationMs: pattern.totalDurationMs,
    warnings: Array.isArray(pattern.warnings) ? [...pattern.warnings] : [],
    limits: resolved,
  };
}

/** Convenience: return just the validated FOREVER sequence for a preset. */
export function generateQuickPatternSequence(id, limits) {
  return generateQuickPattern(id, limits).sequence;
}
