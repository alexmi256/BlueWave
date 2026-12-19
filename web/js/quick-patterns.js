/**
 * One-click "Quick patterns" presets for the sequence editor (issues #70/#72).
 *
 * `QUICK_PATTERN_CONFIGS` is the single source of truth for every preset: the
 * descriptive text, the one-click action, the Generate-pattern prefill for
 * Customize… and the tests all derive from the same config object. Every
 * preset is validated through the protocol/sequence codec before it can reach
 * the editor or device.
 *
 * Looping presets use Pulse waveform, 50 % requested amplitude (the safe
 * continuous production level; firmware still applies its >50 % / >75 %
 * time limits when customized higher), 20–250 Hz UI frequencies, 50 ms ramps
 * and loop mode FOREVER / loop_count 0. Swell stays inside 5–50 % (depth
 * 90 %). The separate Max amplitude test is a ONCE one-shot whose amplitude
 * is read dynamically from the connected device's reported
 * `INFO.max_amplitude_pct`; it is never a looping preset and never hardcodes
 * 100 %.
 */

import {
  LOOP_MODE,
  PATTERN_ENV_SHAPE,
  PATTERN_FLAG,
  PATTERN_KIND as FIRMWARE_PATTERN_KIND,
  WAVEFORM,
  normalizePatternParams,
} from './protocol.js';
import {
  PATTERN_KIND,
  PatternValidationError,
  generateHeartbeatPattern,
  generatePattern,
  resolvePatternLimits,
} from './pattern-generator.js';
import { validateSequence } from './sequence-model.js';

export const QUICK_PATTERN_IDS = Object.freeze({
  PULSE_BUZZ: 'pulse_buzz',
  TWO_TONE_BEAT: 'two_tone_beat',
  PING_TAP: 'ping_tap',
  // Chug keeps the original id for config/state compatibility.
  PULSE_TRAIN_THROB: 'pulse_train_throb',
  CHUG: 'pulse_train_throb',
  SLOW_THROB: 'slow_throb',
  SWELL: 'swell',
  HEARTBEAT: 'heartbeat',
  RUMBLE: 'rumble',
  STUTTER: 'stutter',
  MAX_AMP_TEST: 'max_amp_test',
});

export const QUICK_PATTERN_ACTION_LABEL = 'Try loop';
export const QUICK_PATTERN_ONE_SHOT_ACTION_LABEL = 'Run one-shot';
export const QUICK_PATTERN_CUSTOMIZE_LABEL = 'Customize…';

const ALL_MOTORS = Object.freeze([true, true, true]);

function loopingConfig(config) {
  return Object.freeze({
    motors: ALL_MOTORS,
    waveform: WAVEFORM.PULSE,
    phase_deg: 0,
    ramp_ms: 50,
    loop_mode: LOOP_MODE.FOREVER,
    loop_count: 0,
    ...config,
  });
}

export const QUICK_PATTERN_CONFIGS = Object.freeze({
  [QUICK_PATTERN_IDS.PULSE_BUZZ]: loopingConfig({
    kind: PATTERN_KIND.PULSE_TRAIN,
    frequency_hz: 65,
    on_ms: 500,
    off_ms: 0,
    cycles: 1,
    amplitude_pct: 50,
    firmware_kind: FIRMWARE_PATTERN_KIND.SWELL,
    rate_mhz: 2000,
    envelope_shape: PATTERN_ENV_SHAPE.SINE,
    depth_pct: 0,
  }),
  [QUICK_PATTERN_IDS.TWO_TONE_BEAT]: loopingConfig({
    kind: PATTERN_KIND.TWO_TONE,
    tone_a_hz: 48,
    tone_b_hz: 54,
    switch_ms: 150,
    steps: 16,
    amplitude_pct: 50,
    firmware_kind: FIRMWARE_PATTERN_KIND.BEAT,
  }),
  [QUICK_PATTERN_IDS.PING_TAP]: loopingConfig({
    kind: PATTERN_KIND.PING,
    frequency_hz: 70,
    on_ms: 25,
    off_ms: 375,
    cycles: 8,
    amplitude_pct: 50,
    firmware_kind: FIRMWARE_PATTERN_KIND.PING,
    rate_mhz: 2500,
    attack_ms: 2,
    sustain_ms: 20,
    decay_ms: 3,
  }),
  [QUICK_PATTERN_IDS.PULSE_TRAIN_THROB]: loopingConfig({
    kind: PATTERN_KIND.PULSE_TRAIN,
    frequency_hz: 40,
    on_ms: 125,
    off_ms: 125,
    cycles: 8,
    amplitude_pct: 50,
    firmware_kind: FIRMWARE_PATTERN_KIND.GATE,
    rate_mhz: 4000,
    duty_pct: 50,
    attack_ms: 4,
  }),
  [QUICK_PATTERN_IDS.SLOW_THROB]: loopingConfig({
    kind: PATTERN_KIND.PULSE_TRAIN,
    frequency_hz: 55,
    waveform: WAVEFORM.TRIANGLE,
    on_ms: 233,
    off_ms: 434,
    cycles: 8,
    amplitude_pct: 50,
    firmware_kind: FIRMWARE_PATTERN_KIND.GATE,
    rate_mhz: 1500,
    duty_pct: 35,
    attack_ms: 8,
  }),
  [QUICK_PATTERN_IDS.SWELL]: loopingConfig({
    kind: PATTERN_KIND.SWELL,
    frequency_low_hz: 65,
    frequency_high_hz: 65,
    up_ms: 416,
    down_ms: 417,
    steps_up: 8,
    steps_down: 8,
    amp_min_pct: 5,
    amp_max_pct: 50,
    amplitude_pct: 50,
    firmware_kind: FIRMWARE_PATTERN_KIND.SWELL,
    rate_mhz: 1200,
    envelope_shape: PATTERN_ENV_SHAPE.TRIANGLE,
    depth_pct: 90,
  }),
  [QUICK_PATTERN_IDS.HEARTBEAT]: loopingConfig({
    kind: PATTERN_KIND.HEARTBEAT,
    frequency_hz: 45,
    on_ms: 85,
    gap_ms: 290,
    rest_ms: 290,
    cycles: 6,
    amplitude_pct: 50,
    firmware_kind: FIRMWARE_PATTERN_KIND.PING,
    firmware_flags: PATTERN_FLAG.DOUBLE_TAP,
    rate_mhz: 1333,
    attack_ms: 5,
    sustain_ms: 70,
    decay_ms: 10,
  }),
  [QUICK_PATTERN_IDS.RUMBLE]: loopingConfig({
    kind: PATTERN_KIND.PULSE_TRAIN,
    frequency_hz: 28,
    waveform: WAVEFORM.TRIANGLE,
    on_ms: 1000,
    off_ms: 0,
    cycles: 1,
    amplitude_pct: 50,
    firmware_kind: FIRMWARE_PATTERN_KIND.SWELL,
    rate_mhz: 1000,
    envelope_shape: PATTERN_ENV_SHAPE.SINE,
    depth_pct: 0,
  }),
  [QUICK_PATTERN_IDS.STUTTER]: loopingConfig({
    kind: PATTERN_KIND.PULSE_TRAIN,
    frequency_hz: 90,
    on_ms: 20,
    off_ms: 80,
    cycles: 10,
    amplitude_pct: 50,
    firmware_kind: FIRMWARE_PATTERN_KIND.GATE,
    rate_mhz: 10000,
    duty_pct: 20,
    attack_ms: 2,
  }),
  [QUICK_PATTERN_IDS.MAX_AMP_TEST]: Object.freeze({
    kind: PATTERN_KIND.PULSE_TRAIN,
    motors: ALL_MOTORS,
    waveform: WAVEFORM.PULSE,
    frequency_hz: 65,
    on_ms: 1000,
    off_ms: 0,
    cycles: 1,
    amplitude_pct: null,
    amplitude_source: 'device_ceiling',
    phase_deg: 0,
    ramp_ms: 50,
    loop_mode: LOOP_MODE.ONCE,
    loop_count: 0,
  }),
});

const QUICK_PATTERN_META = Object.freeze([
  Object.freeze({
    id: QUICK_PATTERN_IDS.PULSE_BUZZ,
    name: 'Pulse buzz',
    actionLabel: QUICK_PATTERN_ACTION_LABEL,
    oneShot: false,
  }),
  Object.freeze({
    id: QUICK_PATTERN_IDS.TWO_TONE_BEAT,
    name: 'Two-tone beat',
    actionLabel: QUICK_PATTERN_ACTION_LABEL,
    oneShot: false,
  }),
  Object.freeze({
    id: QUICK_PATTERN_IDS.PING_TAP,
    name: 'Ping / tap',
    actionLabel: QUICK_PATTERN_ACTION_LABEL,
    oneShot: false,
  }),
  Object.freeze({
    id: QUICK_PATTERN_IDS.PULSE_TRAIN_THROB,
    name: 'Chug',
    actionLabel: QUICK_PATTERN_ACTION_LABEL,
    oneShot: false,
  }),
  Object.freeze({
    id: QUICK_PATTERN_IDS.SLOW_THROB,
    name: 'Slow throb',
    actionLabel: QUICK_PATTERN_ACTION_LABEL,
    oneShot: false,
  }),
  Object.freeze({
    id: QUICK_PATTERN_IDS.SWELL,
    name: 'Swell',
    actionLabel: QUICK_PATTERN_ACTION_LABEL,
    oneShot: false,
  }),
  Object.freeze({
    id: QUICK_PATTERN_IDS.HEARTBEAT,
    name: 'Heartbeat',
    actionLabel: QUICK_PATTERN_ACTION_LABEL,
    oneShot: false,
  }),
  Object.freeze({
    id: QUICK_PATTERN_IDS.RUMBLE,
    name: 'Rumble',
    actionLabel: QUICK_PATTERN_ACTION_LABEL,
    oneShot: false,
  }),
  Object.freeze({
    id: QUICK_PATTERN_IDS.STUTTER,
    name: 'Stutter',
    actionLabel: QUICK_PATTERN_ACTION_LABEL,
    oneShot: false,
  }),
  Object.freeze({
    id: QUICK_PATTERN_IDS.MAX_AMP_TEST,
    name: 'Max amplitude test',
    actionLabel: QUICK_PATTERN_ONE_SHOT_ACTION_LABEL,
    oneShot: true,
  }),
]);

/** Extract the reported device ceiling from INFO; null when unavailable. */
export function reportedMaxAmplitudePct(deviceInfo) {
  if (!deviceInfo || typeof deviceInfo !== 'object') return null;
  const ceiling = deviceInfo.max_amplitude_pct;
  if (!Number.isInteger(ceiling) || ceiling < 1 || ceiling > 100) return null;
  return ceiling;
}

/** Looping quick presets (everything except the one-shot max-amplitude test). */
export const QUICK_PATTERN_LOOP_IDS = Object.freeze(
  QUICK_PATTERN_META.filter((entry) => !entry.oneShot).map((entry) => entry.id),
);

export const QUICK_PATTERN_ONE_SHOT_IDS = Object.freeze(
  QUICK_PATTERN_META.filter((entry) => entry.oneShot).map((entry) => entry.id),
);

function waveformName(waveform) {
  if (waveform === WAVEFORM.TRIANGLE) return 'Triangle';
  if (waveform === WAVEFORM.SINE) return 'Sine';
  return 'Pulse';
}

function describeQuickPattern(id, config, ceilingPct) {
  switch (id) {
    case QUICK_PATTERN_IDS.PULSE_BUZZ:
      return `${config.frequency_hz} Hz Pulse continuous carrier (SWELL depth 0 %, ${config.rate_mhz} mHz) for ${config.on_ms} ms at ${config.amplitude_pct} %, looping continuously until stopped.`;
    case QUICK_PATTERN_IDS.TWO_TONE_BEAT: {
      const delta = Math.abs(config.tone_b_hz - config.tone_a_hz);
      return `${config.tone_a_hz}/${config.tone_b_hz} Hz Pulse alternating every ${config.switch_ms} ms (${config.steps} steps, Δ${delta} Hz; firmware simultaneous true beat) at ${config.amplitude_pct} %, looping until stopped.`;
    }
    case QUICK_PATTERN_IDS.PING_TAP: {
      const period = config.on_ms + config.off_ms;
      return `${config.frequency_hz} Hz Pulse ${config.on_ms} ms on / ${config.off_ms} ms off (${period} ms period) for ${config.cycles} cycles (${config.cycles * 2} steps) at ${config.amplitude_pct} % — a crisp tick (firmware PING ${config.rate_mhz} mHz, attack ${config.attack_ms} / sustain ${config.sustain_ms} / decay ${config.decay_ms} ms).`;
    }
    case QUICK_PATTERN_IDS.PULSE_TRAIN_THROB: {
      const period = config.on_ms + config.off_ms;
      const duty = Math.round((config.on_ms / period) * 100);
      return `${config.frequency_hz} Hz Pulse ${config.on_ms} ms on / ${config.off_ms} ms off (${duty} % duty, ${period} ms period) for ${config.cycles} cycles (${config.cycles * 2} steps) at ${config.amplitude_pct} % — a deep slow chug (firmware GATE ${config.rate_mhz} mHz, edge ${config.attack_ms} ms).`;
    }
    case QUICK_PATTERN_IDS.SLOW_THROB: {
      const period = config.off_ms + config.on_ms;
      const duty = Math.round((config.on_ms / period) * 100);
      return `${config.frequency_hz} Hz ${waveformName(config.waveform)} ${config.on_ms} ms on / ${config.off_ms} ms off (${duty} % duty, ${period} ms period) for ${config.cycles} cycles (${config.cycles * 2} steps) at ${config.amplitude_pct} % — a softer lower throb (firmware GATE ${config.rate_mhz} mHz, edge ${config.attack_ms} ms).`;
    }
    case QUICK_PATTERN_IDS.HEARTBEAT: {
      const period = config.on_ms * 2 + config.gap_ms + config.rest_ms;
      return `${config.frequency_hz} Hz Pulse double tap ${config.on_ms} ms on / ${config.gap_ms} ms gap / ${config.on_ms} ms on / ${config.rest_ms} ms rest (${period} ms period) for ${config.cycles} cycles (${config.cycles * 4} steps) at ${config.amplitude_pct} % — low-frequency lub-dub (firmware PING ${config.rate_mhz} mHz, attack ${config.attack_ms} / sustain ${config.sustain_ms} / decay ${config.decay_ms} ms, ${Math.round(period / 2)} ms half-period).`;
    }
    case QUICK_PATTERN_IDS.SWELL: {
      const freq =
        config.frequency_low_hz === config.frequency_high_hz
          ? `${config.frequency_low_hz} Hz`
          : `${config.frequency_low_hz}→${config.frequency_high_hz}→${config.frequency_low_hz} Hz`;
      return `${freq} Pulse swelling ${config.amp_min_pct} %→${config.amp_max_pct} %→${config.amp_min_pct} % over ${config.up_ms} ms up / ${config.down_ms} ms down (${config.steps_up + config.steps_down} steps) — deeper breathing surge (firmware SWELL ${config.rate_mhz} mHz, triangle, depth ${config.depth_pct} %).`;
    }
    case QUICK_PATTERN_IDS.RUMBLE:
      return `${config.frequency_hz} Hz Triangle continuous low-frequency carrier (SWELL depth 0, ${config.rate_mhz} mHz, ${config.on_ms} ms fallback step) at ${config.amplitude_pct} %, looping until stopped — tactile rumble.`;
    case QUICK_PATTERN_IDS.STUTTER: {
      const period = config.on_ms + config.off_ms;
      const duty = Math.round((config.on_ms / period) * 100);
      return `${config.frequency_hz} Hz Pulse gated ${config.on_ms} ms on / ${config.off_ms} ms off (${duty} % duty, ${period} ms period) for ${config.cycles} cycles (${config.cycles * 2} steps) at ${config.amplitude_pct} % — rapid stutter bursts (firmware GATE ${config.rate_mhz} mHz, edge ${config.attack_ms} ms).`;
    }
    case QUICK_PATTERN_IDS.MAX_AMP_TEST:
      if (Number.isInteger(ceilingPct) && ceilingPct >= 1) {
        return `Pulse ${config.frequency_hz} Hz, ${config.on_ms / 1000} s one-shot at device ceiling ${ceilingPct} % (ONCE — stops automatically after the step; not a loop).`;
      }
      return `Pulse ${config.frequency_hz} Hz, ${config.on_ms / 1000} s one-shot at device ceiling — unavailable: device INFO.max_amplitude_pct has not been read.`;
    default:
      return '';
  }
}

/**
 * Quick-pattern info list. Descriptions derive from the config source of
 * truth; max-amplitude entries can be refreshed with `options.deviceInfo`.
 */
export const QUICK_PATTERN_INFO = Object.freeze(
  QUICK_PATTERN_META.map((meta) =>
    Object.freeze({
      ...meta,
      description: describeQuickPattern(
        meta.id,
        QUICK_PATTERN_CONFIGS[meta.id],
        null,
      ),
    }),
  ),
);

/** Validation/availability error for a quick-pattern preset. */
export class QuickPatternError extends Error {
  constructor(message, details = {}) {
    super(message);
    this.name = 'QuickPatternError';
    this.field = details.field ?? null;
    this.patternId = details.patternId ?? null;
    this.errors = Array.isArray(details.errors) ? details.errors : [];
    this.unavailable = Boolean(details.unavailable);
  }
}

function resolveCeilingOption(options = {}) {
  if (!options || typeof options !== 'object') return null;
  if (Object.prototype.hasOwnProperty.call(options, 'ceilingPct')) {
    const value = options.ceilingPct;
    return Number.isInteger(value) && value >= 1 && value <= 100 ? value : null;
  }
  if (Object.prototype.hasOwnProperty.call(options, 'deviceInfo')) {
    return reportedMaxAmplitudePct(options.deviceInfo);
  }
  return undefined;
}

/** Resolve a quick pattern's effective config (ceiling applied for max amp test). */
export function resolveQuickPatternConfig(id, options = {}) {
  const base = QUICK_PATTERN_CONFIGS[id];
  if (!base) {
    throw new QuickPatternError(`Unknown quick pattern ${JSON.stringify(id)}.`, {
      field: 'pattern',
      patternId: id,
    });
  }
  if (id !== QUICK_PATTERN_IDS.MAX_AMP_TEST) return base;
  const ceiling = resolveCeilingOption(options);
  if (ceiling === null || ceiling === undefined) {
    throw new QuickPatternError(
      'Max amplitude test is unavailable: device INFO.max_amplitude_pct / ceiling is not available. Connect and read device info before running the one-shot burst.',
      { field: 'amplitude_pct', patternId: id, unavailable: true },
    );
  }
  return Object.freeze({ ...base, amplitude_pct: ceiling });
}

export function getQuickPatternInfo(id, options = {}) {
  const meta = QUICK_PATTERN_META.find((entry) => entry.id === id);
  if (!meta) return null;
  const config = QUICK_PATTERN_CONFIGS[id];
  const ceiling =
    id === QUICK_PATTERN_IDS.MAX_AMP_TEST
      ? resolveCeilingOption(options) ?? null
      : null;
  return Object.freeze({
    ...meta,
    description: describeQuickPattern(id, config, ceiling),
  });
}

function fittedMotorMask(options = {}) {
  const info = options && options.deviceInfo;
  const status = options && options.status;
  let mask = null;
  if (info && Number.isInteger(info.active_mask)) mask = info.active_mask;
  else if (status && Number.isInteger(status.active_mask)) mask = status.active_mask;
  return mask === null ? 0x07 : mask & 0x07;
}

/**
 * Convert a saved firmware PatternParams override back into a validated
 * sequence-fallback config so Try loop and fallback Customize… on
 * unsupported/older firmware still reflect the card customization.
 */
function fallbackConfigFromFirmwareOverride(base, override, fittedMask = 0x07) {
  const p = normalizePatternParams(override);
  const mask = p.motor_mask & fittedMask;
  if (mask === 0) {
    throw new QuickPatternError(
      'Saved firmware pattern motor mask selects no fitted motors for this device (active_mask).',
      { field: 'motor_mask', unavailable: true },
    );
  }
  const shared = {
    motors: [Boolean(mask & 0x01), Boolean(mask & 0x02), Boolean(mask & 0x04)],
    waveform: p.waveform,
    phase_deg: p.phase_deg,
    ramp_ms: p.ramp_ms,
    amplitude_pct: p.amplitude_pct,
  };
  switch (p.kind) {
    case FIRMWARE_PATTERN_KIND.GATE: {
      const periodMs = 1_000_000 / p.rate_mhz;
      const totalMs = Math.max(1, Math.round(periodMs));
      const onMs = Math.min(
        totalMs,
        Math.max(1, Math.round((periodMs * p.duty_pct) / 100)),
      );
      return {
        ...base,
        ...shared,
        kind: PATTERN_KIND.PULSE_TRAIN,
        frequency_hz: p.frequency_a_hz,
        on_ms: onMs,
        off_ms: Math.max(0, totalMs - onMs),
        cycles: base.cycles ?? 8,
      };
    }
    case FIRMWARE_PATTERN_KIND.PING: {
      const periodMs = 1_000_000 / p.rate_mhz;
      const burstMs = Math.max(
        1,
        Math.round(p.attack_ms + p.sustain_ms + p.decay_ms),
      );
      if ((p.flags & PATTERN_FLAG.DOUBLE_TAP) !== 0) {
        const totalMs = Math.max(1, Math.round(periodMs));
        const halfMs = Math.max(1, Math.round(periodMs / 2));
        const onMs = Math.min(halfMs, burstMs);
        return {
          ...base,
          ...shared,
          kind: PATTERN_KIND.HEARTBEAT,
          frequency_hz: p.frequency_a_hz,
          on_ms: onMs,
          gap_ms: Math.max(0, halfMs - onMs),
          rest_ms: Math.max(0, totalMs - halfMs - onMs),
          cycles: base.cycles ?? 6,
        };
      }
      const totalMs = Math.max(burstMs, Math.round(periodMs));
      return {
        ...base,
        ...shared,
        kind: PATTERN_KIND.PING,
        frequency_hz: p.frequency_a_hz,
        on_ms: burstMs,
        off_ms: Math.max(0, totalMs - burstMs),
        cycles: base.cycles ?? 8,
      };
    }
    case FIRMWARE_PATTERN_KIND.SWELL: {
      if (p.depth_pct === 0) {
        const totalMs = Math.max(1, Math.round(1_000_000 / p.rate_mhz));
        return {
          ...base,
          ...shared,
          kind: PATTERN_KIND.PULSE_TRAIN,
          frequency_hz: p.frequency_a_hz,
          on_ms: totalMs,
          off_ms: 0,
          cycles: 1,
        };
      }
      const periodMs = 1_000_000 / p.rate_mhz;
      const totalMs = Math.max(2, Math.round(periodMs));
      const upMs = Math.max(1, Math.round(periodMs / 2));
      const downMs = Math.max(1, totalMs - upMs);
      const ampMax = Math.max(0, p.amplitude_pct);
      const ampMin = Math.max(
        0,
        Math.min(ampMax, Math.round(ampMax * (1 - p.depth_pct / 100))),
      );
      return {
        ...base,
        ...shared,
        kind: PATTERN_KIND.SWELL,
        frequency_low_hz: p.frequency_a_hz,
        frequency_high_hz: p.frequency_a_hz,
        up_ms: upMs,
        down_ms: downMs,
        steps_up: base.steps_up ?? 8,
        steps_down: base.steps_down ?? 8,
        amp_min_pct: ampMin,
        amp_max_pct: ampMax,
      };
    }
    case FIRMWARE_PATTERN_KIND.BEAT:
      return {
        ...base,
        ...shared,
        kind: PATTERN_KIND.TWO_TONE,
        tone_a_hz: p.frequency_a_hz,
        tone_b_hz: p.frequency_b_hz,
        switch_ms: base.switch_ms ?? 150,
        steps: base.steps ?? 16,
      };
    default:
      return base;
  }
}

function configWithFirmwareOverride(id, options) {
  const base = resolveQuickPatternConfig(id, options);
  if (
    id === QUICK_PATTERN_IDS.MAX_AMP_TEST ||
    !options ||
    !options.override ||
    typeof options.override !== 'object'
  ) {
    return base;
  }
  try {
    return fallbackConfigFromFirmwareOverride(
      base,
      options.override,
      fittedMotorMask(options),
    );
  } catch (err) {
    const info = getQuickPatternInfo(id, options);
    throw new QuickPatternError(
      `Quick pattern “${info ? info.name : id}” saved firmware parameters are invalid: ${
        err && err.message ? err.message : String(err)
      }`,
      { field: err && err.field ? err.field : 'params', patternId: id },
    );
  }
}

function generatePresetPattern(config, limits) {
  switch (config.kind) {
    case PATTERN_KIND.PULSE_TRAIN:
    case PATTERN_KIND.PING:
    case PATTERN_KIND.TWO_TONE:
    case PATTERN_KIND.SWELL:
      return generatePattern(config.kind, config, limits);
    case PATTERN_KIND.HEARTBEAT:
      return generateHeartbeatPattern(config, limits);
    default:
      throw new PatternValidationError(
        `Unknown quick pattern kind ${JSON.stringify(config.kind)}.`,
        { field: 'kind' },
      );
  }
}

/**
 * Build and validate a complete quick-pattern sequence. Looping presets use
 * FOREVER / loop_count 0; the max-amplitude test uses ONCE / loop_count 0 and
 * reads its amplitude from the reported device info/ceiling (never fixed).
 */
export function generateQuickPattern(id, limits, options = {}) {
  const info = getQuickPatternInfo(id, options);
  if (!info) {
    throw new QuickPatternError(
      `Unknown quick pattern ${JSON.stringify(id)}; expected pulse_buzz, two_tone_beat, ping_tap, chug/pulse_train_throb, slow_throb, swell, heartbeat, rumble, stutter or max_amp_test.`,
      { field: 'pattern', patternId: id },
    );
  }
  const resolved = resolvePatternLimits(limits);
  const config = configWithFirmwareOverride(id, options);
  let pattern;
  try {
    pattern = generatePresetPattern(config, limits);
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
    loop_mode: config.loop_mode,
    loop_count: config.loop_count,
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
  if (
    normalized.loop_mode !== config.loop_mode ||
    normalized.loop_count !== config.loop_count
  ) {
    throw new QuickPatternError(
      `Quick pattern “${info.name}” must use ${config.loop_mode === LOOP_MODE.ONCE ? 'ONCE' : 'FOREVER'} loop mode with loop_count 0.`,
      { field: 'loop_mode', patternId: id },
    );
  }
  const infoOptions =
    id === QUICK_PATTERN_IDS.MAX_AMP_TEST
      ? { ...options, ceilingPct: config.amplitude_pct }
      : options;
  const dynamicInfo = getQuickPatternInfo(id, infoOptions);
  return {
    id,
    name: info.name,
    description: dynamicInfo.description,
    actionLabel: info.actionLabel,
    oneShot: info.oneShot,
    sequence: normalized,
    pattern,
    config,
    steps: normalized.steps,
    stepCount: normalized.steps.length,
    totalDurationMs: pattern.totalDurationMs,
    warnings: Array.isArray(pattern.warnings) ? [...pattern.warnings] : [],
    limits: resolved,
  };
}

/** Convenience: return just the validated sequence for a preset. */
export function generateQuickPatternSequence(id, limits, options = {}) {
  return generateQuickPattern(id, limits, options).sequence;
}

/**
 * Exact Generate-pattern dialog prefill for a quick preset (Customize…).
 * Returns `{ template, config }` using the same source-of-truth config as the
 * one-click action and description.
 */
export function getQuickPatternCustomizePrefill(id, options = {}) {
  const info = getQuickPatternInfo(id, options);
  if (!info) {
    throw new QuickPatternError(`Unknown quick pattern ${JSON.stringify(id)}.`, {
      field: 'pattern',
      patternId: id,
    });
  }
  const config = configWithFirmwareOverride(id, options);
  const shared = {
    motors: [...config.motors],
    waveform: config.waveform,
    phase_deg: config.phase_deg,
    ramp_ms: config.ramp_ms,
  };
  switch (config.kind) {
    case PATTERN_KIND.TWO_TONE:
      return {
        template: config.kind,
        config: {
          ...shared,
          tone_a_hz: config.tone_a_hz,
          tone_b_hz: config.tone_b_hz,
          switch_ms: config.switch_ms,
          steps: config.steps,
          amplitude_pct: config.amplitude_pct,
        },
      };
    case PATTERN_KIND.PING:
      return {
        template: config.kind,
        config: {
          ...shared,
          frequency_hz: config.frequency_hz,
          on_ms: config.on_ms,
          off_ms: config.off_ms,
          cycles: config.cycles,
          amplitude_pct: config.amplitude_pct,
        },
      };
    case PATTERN_KIND.PULSE_TRAIN:
      return {
        template: config.kind,
        config: {
          ...shared,
          frequency_hz: config.frequency_hz,
          on_ms: config.on_ms,
          off_ms: config.off_ms,
          cycles: config.cycles,
          amplitude_pct: config.amplitude_pct,
        },
      };
    case PATTERN_KIND.HEARTBEAT:
      return {
        template: config.kind,
        config: {
          ...shared,
          frequency_hz: config.frequency_hz,
          on_ms: config.on_ms,
          gap_ms: config.gap_ms,
          rest_ms: config.rest_ms,
          cycles: config.cycles,
          amplitude_pct: config.amplitude_pct,
        },
      };
    case PATTERN_KIND.SWELL:
      return {
        template: config.kind,
        config: {
          ...shared,
          frequency_low_hz: config.frequency_low_hz,
          frequency_high_hz: config.frequency_high_hz,
          up_ms: config.up_ms,
          down_ms: config.down_ms,
          steps_up: config.steps_up,
          steps_down: config.steps_down,
          amp_min_pct: config.amp_min_pct,
          amp_max_pct: config.amp_max_pct,
          amplitude_pct: config.amplitude_pct,
        },
      };
    default:
      throw new QuickPatternError(
        `Quick pattern “${info.name}” has no Generate-pattern prefill.`,
        { field: 'template', patternId: id },
      );
  }
}
