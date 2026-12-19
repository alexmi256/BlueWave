/**
 * Mapping between the Quick pattern presets and the firmware pattern
 * primitives defined in docs/protocol.md §7.6.
 *
 * `quick-patterns.js` remains the single source of truth for the preset
 * values; this module derives a valid, normalized 26-byte `PatternParams`
 * record from those configs (and from per-card user overrides) so the web UI
 * can feature-detect `GET_PATTERN` and send one `SET_PATTERN` command instead
 * of uploading a multi-step sequence. The sequence generators in
 * `quick-patterns.js` remain unchanged as the fallback for older firmware.
 *
 * The one-shot Max amplitude test is intentionally not mapped here: it stays
 * an autonomous ONCE sequence upload at `INFO.max_amplitude_pct`.
 */

import {
  FREQ_MAX_HZ_DEFAULT,
  PATTERN_ENV_SHAPE,
  PATTERN_FLAG,
  PATTERN_KIND,
  PATTERN_RATE_SWELL_MIN_MHZ,
  WAVEFORM,
  normalizePatternParams,
} from './protocol.js';
import { UI_FREQ_MAX_HZ } from './motor-controls.js';
import {
  QUICK_PATTERN_CONFIGS,
  QUICK_PATTERN_IDS,
  QuickPatternError,
} from './quick-patterns.js';

/** Pattern kinds exposed as one-click firmware patterns. */
export const FIRMWARE_QUICK_PATTERN_IDS = Object.freeze(
  Object.values(QUICK_PATTERN_IDS).filter(
    (id) => id !== QUICK_PATTERN_IDS.MAX_AMP_TEST,
  ),
);

export const FIRMWARE_PATTERN_BANNER_TEXT =
  'Firmware pattern active — runs while connected (live lease); Stop pattern sends PATTERN_OFF. Disconnect or lease expiry ramps to silence.';

export const FIRMWARE_PATTERN_UNSUPPORTED_NOTE =
  'Firmware patterns are unavailable on this firmware; Quick patterns use the sequence upload fallback.';

export const FIRMWARE_PATTERN_PROBE_FAILED_NOTE =
  'Firmware pattern support probe failed; Quick patterns are unavailable.';

const PING_ATTACK_MS = 5;
const PING_DECAY_MS = 5;
const GATE_EDGE_MS = 5;

const WAVEFORM_LABELS = Object.freeze({
  [WAVEFORM.SINE]: 'Sine',
  [WAVEFORM.TRIANGLE]: 'Triangle',
  [WAVEFORM.PULSE]: 'Pulse',
});

const ENVELOPE_SHAPE_LABELS = Object.freeze({
  [PATTERN_ENV_SHAPE.SINE]: 'sine',
  [PATTERN_ENV_SHAPE.TRIANGLE]: 'triangle',
  [PATTERN_ENV_SHAPE.RAMP]: 'ramp',
});

/** True for looping quick presets that have a firmware pattern mapping. */
export function isFirmwareQuickPatternId(id) {
  return FIRMWARE_QUICK_PATTERN_IDS.includes(id);
}

/** True when the connected/probed device reported firmware pattern support. */
export function patternSupportAvailable(state) {
  return Boolean(state && state.patternSupport === 'supported');
}

/** Build the zero/inactive PatternStatus snapshot. */
export function createInactivePatternStatus(mode = 0) {
  return { active: 0, mode, params: null };
}

/** Device-derived frequency ceiling for the editor (UI tactile band). */
export function firmwarePatternUiMaxFrequencyHz(deviceInfo) {
  const deviceMax =
    deviceInfo && Number.isInteger(deviceInfo.max_frequency_hz)
      ? deviceInfo.max_frequency_hz
      : FREQ_MAX_HZ_DEFAULT;
  return Math.min(UI_FREQ_MAX_HZ, deviceMax);
}

function deviceMaxFrequencyHz(options = {}) {
  if (
    options &&
    Number.isInteger(options.maxFrequencyHz) &&
    options.maxFrequencyHz > 0
  ) {
    return options.maxFrequencyHz;
  }
  const info = options && options.deviceInfo;
  if (info && Number.isInteger(info.max_frequency_hz)) {
    return info.max_frequency_hz;
  }
  return FREQ_MAX_HZ_DEFAULT;
}

function fittedMask(options = {}) {
  const info = options && options.deviceInfo;
  const status = options && options.status;
  let mask = null;
  if (info && Number.isInteger(info.active_mask)) mask = info.active_mask;
  else if (status && Number.isInteger(status.active_mask)) mask = status.active_mask;
  if (mask === null) {
    throw new QuickPatternError(
      'Firmware pattern mask unavailable: device INFO.active_mask has not been read.',
      { field: 'motor_mask', unavailable: true },
    );
  }
  mask &= 0x07;
  if (mask === 0) {
    throw new QuickPatternError(
      'Firmware pattern unavailable: active_mask reports no fitted motors (0x00).',
      { field: 'motor_mask', unavailable: true },
    );
  }
  return mask;
}

function pingSustainMs(onMs) {
  return Math.max(0, onMs - PING_ATTACK_MS - PING_DECAY_MS);
}

function basePatternParams(config, motorMask) {
  return {
    kind: PATTERN_KIND.GATE,
    motor_mask: motorMask,
    waveform: config.waveform,
    flags: 0,
    phase_deg: config.phase_deg,
    phase_spread_deg: 0,
    frequency_a_hz: config.frequency_hz ?? config.tone_a_hz ?? config.frequency_low_hz ?? 65,
    frequency_b_hz: 0,
    rate_mhz: 0,
    envelope_shape: PATTERN_ENV_SHAPE.SINE,
    duty_pct: 0,
    depth_pct: 0,
    amplitude_pct: config.amplitude_pct,
    attack_ms: 0,
    sustain_ms: 0,
    decay_ms: 0,
    ramp_ms: config.ramp_ms,
  };
}

function rawParamsFromQuickConfig(id, config, motorMask) {
  const base = basePatternParams(config, motorMask);
  switch (id) {
    case QUICK_PATTERN_IDS.PULSE_BUZZ:
      // Continuous carrier: SWELL with depth 0 is a flat envelope.
      return {
        ...base,
        kind: PATTERN_KIND.SWELL,
        frequency_a_hz: config.frequency_hz,
        rate_mhz: Math.max(
          PATTERN_RATE_SWELL_MIN_MHZ,
          Math.round(1_000_000 / config.on_ms),
        ),
        envelope_shape: PATTERN_ENV_SHAPE.SINE,
        depth_pct: 0,
      };
    case QUICK_PATTERN_IDS.TWO_TONE_BEAT:
      return {
        ...base,
        kind: PATTERN_KIND.BEAT,
        frequency_a_hz: config.tone_a_hz,
        frequency_b_hz: config.tone_b_hz,
        rate_mhz: 0,
        envelope_shape: 0,
      };
    case QUICK_PATTERN_IDS.PING_TAP:
      return {
        ...base,
        kind: PATTERN_KIND.PING,
        frequency_a_hz: config.frequency_hz,
        flags: 0,
        rate_mhz: Math.round(1_000_000 / (config.on_ms + config.off_ms)),
        envelope_shape: 0,
        attack_ms: PING_ATTACK_MS,
        sustain_ms: pingSustainMs(config.on_ms),
        decay_ms: PING_DECAY_MS,
      };
    case QUICK_PATTERN_IDS.PULSE_TRAIN_THROB:
    case QUICK_PATTERN_IDS.SLOW_THROB: {
      const periodMs = config.on_ms + config.off_ms;
      return {
        ...base,
        kind: PATTERN_KIND.GATE,
        frequency_a_hz: config.frequency_hz,
        rate_mhz: Math.round(1_000_000 / periodMs),
        duty_pct: Math.round((config.on_ms / periodMs) * 100),
        envelope_shape: 0,
        attack_ms: GATE_EDGE_MS,
      };
    }
    case QUICK_PATTERN_IDS.SWELL: {
      const periodMs = config.up_ms + config.down_ms;
      const maxAmp = config.amp_max_pct > 0 ? config.amp_max_pct : 100;
      const depth = Math.round(
        (1 - Math.min(config.amp_min_pct, maxAmp) / maxAmp) * 100,
      );
      return {
        ...base,
        kind: PATTERN_KIND.SWELL,
        frequency_a_hz: config.frequency_low_hz,
        rate_mhz: Math.round(1_000_000 / periodMs),
        envelope_shape: PATTERN_ENV_SHAPE.TRIANGLE,
        depth_pct: Math.max(0, Math.min(100, depth)),
        amplitude_pct: config.amp_max_pct,
      };
    }
    case QUICK_PATTERN_IDS.HEARTBEAT: {
      const cycleMs =
        config.on_ms * 2 + config.gap_ms + config.rest_ms;
      return {
        ...base,
        kind: PATTERN_KIND.PING,
        frequency_a_hz: config.frequency_hz,
        flags: PATTERN_FLAG.DOUBLE_TAP,
        rate_mhz: Math.round(1_000_000 / cycleMs),
        envelope_shape: 0,
        attack_ms: PING_ATTACK_MS,
        sustain_ms: pingSustainMs(config.on_ms),
        decay_ms: PING_DECAY_MS,
      };
    }
    default:
      throw new QuickPatternError(
        `Quick pattern ${JSON.stringify(id)} has no firmware pattern mapping.`,
        { field: 'kind', patternId: id, unavailable: true },
      );
  }
}

function clonePatternParams(params) {
  return {
    kind: params.kind,
    motor_mask: params.motor_mask,
    waveform: params.waveform,
    flags: params.flags,
    phase_deg: params.phase_deg,
    phase_spread_deg: params.phase_spread_deg,
    frequency_a_hz: params.frequency_a_hz,
    frequency_b_hz: params.frequency_b_hz,
    rate_mhz: params.rate_mhz,
    envelope_shape: params.envelope_shape,
    duty_pct: params.duty_pct,
    depth_pct: params.depth_pct,
    amplitude_pct: params.amplitude_pct,
    attack_ms: params.attack_ms,
    sustain_ms: params.sustain_ms,
    decay_ms: params.decay_ms,
    ramp_ms: params.ramp_ms,
  };
}

/**
 * Resolve and validate firmware PatternParams for a quick preset. `override`
 * is an already-applied per-card customization from `state.quickPatternConfigs`;
 * otherwise the values derive from `QUICK_PATTERN_CONFIGS`.
 */
export function resolveQuickPatternFirmwareParams(id, options = {}) {
  if (!isFirmwareQuickPatternId(id)) {
    throw new QuickPatternError(
      id === QUICK_PATTERN_IDS.MAX_AMP_TEST
        ? 'Max amplitude test is a sequence one-shot (ONCE) and does not use firmware pattern primitives.'
        : `Unknown quick pattern ${JSON.stringify(id)}.`,
      { field: 'pattern', patternId: id, unavailable: id === QUICK_PATTERN_IDS.MAX_AMP_TEST },
    );
  }
  const fitted = fittedMask(options);
  const normalizeOptions = { maxFrequencyHz: deviceMaxFrequencyHz(options) };
  let raw;
  if (options.override && typeof options.override === 'object') {
    raw = {
      ...clonePatternParams(options.override),
      motor_mask: (options.override.motor_mask ?? 0) & fitted,
    };
  } else {
    const config = QUICK_PATTERN_CONFIGS[id];
    if (!config) {
      throw new QuickPatternError(`Unknown quick pattern ${JSON.stringify(id)}.`, {
        field: 'pattern',
        patternId: id,
        unavailable: true,
      });
    }
    raw = rawParamsFromQuickConfig(id, config, fitted);
  }
  try {
    return normalizePatternParams(raw, normalizeOptions);
  } catch (err) {
    throw new QuickPatternError(
      `Quick pattern firmware parameters are invalid: ${err && err.message ? err.message : String(err)}`,
      { field: err && err.field ? err.field : 'params', patternId: id },
    );
  }
}

/** Normalize edited PatternParams from the firmware editor (UI frequency cap). */
export function normalizeFirmwarePatternEdit(params, options = {}) {
  const info = options.deviceInfo;
  const uiCap = firmwarePatternUiMaxFrequencyHz(info);
  const maxFrequencyHz =
    options.maxFrequencyHz === undefined
      ? uiCap
      : Math.min(uiCap, options.maxFrequencyHz);
  return normalizePatternParams(params, { maxFrequencyHz });
}

function waveformLabel(waveform) {
  return WAVEFORM_LABELS[waveform] ?? `waveform ${waveform}`;
}

function motorList(mask) {
  const motors = [];
  for (let i = 0; i < 3; i += 1) {
    if (mask & (1 << i)) motors.push(String(i + 1));
  }
  return motors.length > 0 ? `motors ${motors.join(', ')}` : 'no motors';
}

function periodMs(rateMhz) {
  if (!rateMhz) return null;
  return 1_000_000 / rateMhz;
}

function formatPeriodMs(rateMhz) {
  const ms = periodMs(rateMhz);
  if (ms === null) return '';
  return Number.isInteger(ms) ? `${ms} ms` : `${ms.toFixed(1)} ms`;
}

function formatRate(rateMhz) {
  const hz = rateMhz / 1000;
  const hzText = Number.isInteger(hz) ? `${hz} Hz` : `${hz.toFixed(3).replace(/0+$/, '').replace(/\.$/, '')} Hz`;
  return `${rateMhz} mHz (${hzText}, ${formatPeriodMs(rateMhz)} period)`;
}

/** Human-readable description of normalized firmware PatternParams. */
export function describeFirmwarePatternParams(params) {
  if (!params || typeof params !== 'object') return '';
  const wave = waveformLabel(params.waveform);
  const amp = `${params.amplitude_pct} %`;
  const phase = `phase ${params.phase_deg}° / spread ${params.phase_spread_deg}°`;
  const ramp = `ramp ${params.ramp_ms} ms`;
  const motors = motorList(params.motor_mask);
  switch (params.kind) {
    case PATTERN_KIND.GATE:
      return `${params.frequency_a_hz} Hz ${wave} gated at ${formatRate(params.rate_mhz)}, duty ${params.duty_pct} %, edge ${params.attack_ms} ms, ${amp}, ${phase}, ${ramp}, ${motors}.`;
    case PATTERN_KIND.PING: {
      const doubleTap = (params.flags & PATTERN_FLAG.DOUBLE_TAP) !== 0;
      const burst =
        params.attack_ms + params.sustain_ms + params.decay_ms;
      return `${params.frequency_a_hz} Hz ${wave} ${doubleTap ? 'double tap' : 'single tap'} at ${formatRate(params.rate_mhz)}, burst attack ${params.attack_ms} / sustain ${params.sustain_ms} / decay ${params.decay_ms} ms (${burst} ms), ${amp}, ${phase}, ${ramp}, ${motors}.`;
    }
    case PATTERN_KIND.SWELL: {
      const minPct = Math.round(
        params.amplitude_pct * (1 - params.depth_pct / 100),
      );
      const shape = ENVELOPE_SHAPE_LABELS[params.envelope_shape] ?? 'shape';
      if (params.depth_pct === 0) {
        return `${params.frequency_a_hz} Hz ${wave} continuous carrier (SWELL depth 0 %, ${formatRate(params.rate_mhz)}), ${amp}, ${phase}, ${ramp}, ${motors}.`;
      }
      return `${params.frequency_a_hz} Hz ${wave} ${shape} swell at ${formatRate(params.rate_mhz)}, depth ${params.depth_pct} % (${minPct}→${params.amplitude_pct}→${minPct} %), ${amp}, ${phase}, ${ramp}, ${motors}.`;
    }
    case PATTERN_KIND.BEAT: {
      const delta = Math.abs(params.frequency_b_hz - params.frequency_a_hz);
      return `${params.frequency_a_hz}/${params.frequency_b_hz} Hz ${wave} simultaneous true beat Δ${delta} Hz, ${amp}, ${phase}, ${ramp}, ${motors}.`;
    }
    default:
      return '';
  }
}

/** Resolve and describe a quick preset's current firmware params. */
export function describeQuickPatternFirmware(id, options = {}) {
  const params = resolveQuickPatternFirmwareParams(id, options);
  return describeFirmwarePatternParams(params);
}
