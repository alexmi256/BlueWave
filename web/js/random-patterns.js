/**
 * Random Sequence (firmware pattern kind 5, docs/protocol.md §7.6.1a)
 * defaults, validation, feature-flag and description helpers shared by the
 * web UI and Node tests. All wire validation stays in `protocol.js`.
 */

import {
  FEATURE_RANDOM_PATTERN,
  PATTERN_KIND,
  PATTERN_KIND_MASK,
  normalizeRandomParams,
} from './protocol.js';

export const RANDOM_SEQUENCE_ID = 'random_sequence';
export const RANDOM_SEQUENCE_PATTERN_ID = RANDOM_SEQUENCE_ID;
export const RANDOM_SEQUENCE_CARD_ID = RANDOM_SEQUENCE_ID;
export const RANDOM_SEQUENCE_NAME = 'Random Sequence';
export const RANDOM_SEQUENCE_ACTION_LABEL = 'Try loop';
export const RANDOM_SEQUENCE_CUSTOMIZE_LABEL = 'Customize…';

export const RANDOM_SEQUENCE_DEFAULTS = Object.freeze({
  kind: PATTERN_KIND.RANDOM,
  kind_mask: 0x0f,
  waveform_mask: 0x07,
  envelope_mask: 0x07,
  duration_min_s: 1,
  duration_max_s: 30,
  frequency_min_10hz: 2,
  frequency_max_10hz: 25,
  rate_min_half_hz: 1,
  rate_max_half_hz: 16,
  duty_min_pct: 20,
  duty_max_pct: 70,
  depth_min_pct: 30,
  depth_max_pct: 100,
  amplitude_min_pct: 10,
  amplitude_max_pct: 50,
});

export const RANDOM_SEQUENCE_UNSUPPORTED_NOTE =
  'Random Sequence requires updated firmware (GET_FEATURES bit 0 RANDOM_PATTERN is not supported); this card has no sequence-upload fallback.';

export const RANDOM_SEQUENCE_PROBE_PENDING_NOTE =
  'Checking Random Sequence firmware support (GET_FEATURES)…';

export const RANDOM_SEQUENCE_BANNER_TEXT =
  'Firmware pattern active — Random Sequence (live lease); Stop pattern sends PATTERN_OFF. Runs while connected; disconnect or lease expiry ramps to silence.';

/** Validation/availability error for Random Sequence configuration. */
export class RandomSequenceError extends Error {
  constructor(message, details = {}) {
    super(message);
    this.name = 'RandomSequenceError';
    this.field = details.field ?? null;
    this.unavailable = Boolean(details.unavailable);
  }
}

/**
 * Extract Random Sequence support from a GET_FEATURES response/value.
 * Accepts `{ feature_flags }`, a raw u32, or a 4-byte LE buffer. Any other
 * shape (or a missing bit0) is unsupported.
 */
export function randomPatternSupportedFromFeatures(value) {
  let flags = null;
  if (typeof value === 'number') {
    flags = value;
  } else if (value && typeof value === 'object') {
    if (typeof value.feature_flags === 'number') {
      flags = value.feature_flags;
    } else if (
      value.value &&
      typeof value.value === 'object' &&
      typeof value.value.feature_flags === 'number'
    ) {
      flags = value.value.feature_flags;
    } else if (ArrayBuffer.isView(value)) {
      if (value.byteLength >= 4) {
        const bytes = new Uint8Array(
          value.buffer,
          value.byteOffset,
          value.byteLength,
        );
        flags =
          (bytes[0] |
            (bytes[1] << 8) |
            (bytes[2] << 16) |
            (bytes[3] << 24)) >>>
          0;
      }
    } else if (value instanceof ArrayBuffer) {
      if (value.byteLength >= 4) {
        const bytes = new Uint8Array(value);
        flags =
          (bytes[0] |
            (bytes[1] << 8) |
            (bytes[2] << 16) |
            (bytes[3] << 24)) >>>
          0;
      }
    }
  }
  if (!Number.isInteger(flags) || flags < 0) return false;
  return (flags & FEATURE_RANDOM_PATTERN) !== 0;
}

function fittedMask(options = {}) {
  if (
    options &&
    Number.isInteger(options.motor_mask) &&
    options.motor_mask >= 1 &&
    (options.motor_mask & ~0x07) === 0
  ) {
    return options.motor_mask;
  }
  const info = options && options.deviceInfo;
  const status = options && options.status;
  let mask = null;
  if (info && Number.isInteger(info.active_mask)) mask = info.active_mask;
  else if (status && Number.isInteger(status.active_mask)) mask = status.active_mask;
  if (mask === null) return 0x07;
  mask &= 0x07;
  if (mask === 0) {
    throw new RandomSequenceError(
      'Random Sequence is unavailable: active_mask reports no fitted motors (0x00).',
      { field: 'motor_mask', unavailable: true },
    );
  }
  return mask;
}

/** Resolve the nonzero fitted motor mask for a Random Sequence config. */
export function randomSequenceMotorMask(options = {}) {
  return fittedMask(options);
}

/** Build the default normalized RandomParams for the fitted motor mask. */
export function defaultRandomParams(options = {}) {
  const motor_mask = fittedMask(options);
  return normalizeRandomParams({
    ...RANDOM_SEQUENCE_DEFAULTS,
    motor_mask,
  });
}

/** Saved-bound base defaults without a device mask override. */
export const DEFAULT_RANDOM_PARAMS = Object.freeze(defaultRandomParams());

/**
 * Resolve and validate RandomParams from the default bounds or a saved card
 * override, applying the current fitted motor mask.
 */
export function resolveRandomPatternParams(options = {}) {
  const fitted = fittedMask(options);
  const override =
    options && options.override && typeof options.override === 'object'
      ? options.override
      : null;
  let raw;
  if (override) {
    const overrideMask =
      Number.isInteger(override.motor_mask)
        ? override.motor_mask & fitted
        : fitted;
    raw = {
      ...RANDOM_SEQUENCE_DEFAULTS,
      ...override,
      kind: PATTERN_KIND.RANDOM,
      motor_mask: overrideMask,
    };
  } else {
    raw = {
      ...RANDOM_SEQUENCE_DEFAULTS,
      kind: PATTERN_KIND.RANDOM,
      motor_mask: fitted,
    };
  }
  try {
    return normalizeRandomParams(raw);
  } catch (err) {
    throw new RandomSequenceError(
      `Random Sequence parameters are invalid: ${
        err && err.message ? err.message : String(err)
      }`,
      { field: err && err.field ? err.field : 'params' },
    );
  }
}

export const resolveRandomSequenceParams = resolveRandomPatternParams;
export const resolveRandomSequencePatternParams = resolveRandomPatternParams;

const KIND_BITS = Object.freeze([
  [PATTERN_KIND_MASK.GATE, 'GATE'],
  [PATTERN_KIND_MASK.PING, 'PING'],
  [PATTERN_KIND_MASK.SWELL, 'SWELL'],
  [PATTERN_KIND_MASK.BEAT, 'BEAT'],
]);

const WAVEFORM_BITS = Object.freeze([
  [0x01, 'Sine'],
  [0x02, 'Triangle'],
  [0x04, 'Pulse'],
]);

const ENVELOPE_BITS = Object.freeze([
  [0x01, 'Sine'],
  [0x02, 'Triangle'],
  [0x04, 'Ramp'],
]);

function maskLabels(mask, bits, fallback) {
  const labels = bits.filter(([bit]) => (mask & bit) !== 0).map(([, label]) => label);
  return labels.length > 0 ? labels.join(', ') : fallback;
}

function motorLabels(mask) {
  const motors = [];
  for (let i = 0; i < 3; i += 1) {
    if (mask & (1 << i)) motors.push(String(i + 1));
  }
  return motors.length > 0 ? motors.join(', ') : 'none';
}

function formatHalfHz(halfHz) {
  return (halfHz / 2).toFixed(1);
}

/** Human-readable summary of the normalized RandomParams bounds. */
export function describeRandomPatternParams(params) {
  if (!params || typeof params !== 'object') return '';
  if (params.kind !== PATTERN_KIND.RANDOM) return '';
  let p;
  try {
    p = normalizeRandomParams(params);
  } catch {
    return '';
  }
  const kinds = maskLabels(p.kind_mask, KIND_BITS, 'none');
  const waveforms = maskLabels(p.waveform_mask, WAVEFORM_BITS, 'none');
  const envelopes = maskLabels(p.envelope_mask, ENVELOPE_BITS, 'none');
  return `Random Sequence: ${p.duration_min_s}–${p.duration_max_s} s segments; ${p.frequency_min_10hz * 10}–${p.frequency_max_10hz * 10} Hz carrier (10 Hz grid); ${formatHalfHz(p.rate_min_half_hz)}–${formatHalfHz(p.rate_max_half_hz)} Hz modulation (0.5 Hz grid); duty ${p.duty_min_pct}–${p.duty_max_pct} %; depth ${p.depth_min_pct}–${p.depth_max_pct} %; amplitude ${p.amplitude_min_pct}–${p.amplitude_max_pct} %; kinds ${kinds}; waveforms ${waveforms}; swell envelopes ${envelopes}; motors ${motorLabels(p.motor_mask)}; live-leased looping until stopped.`;
}

export const describeRandomParams = describeRandomPatternParams;
export const describeRandomSequenceParams = describeRandomPatternParams;

/** Card metadata with the current bounds description. */
export function getRandomSequenceCardInfo(options = {}) {
  let description = '';
  let error = null;
  try {
    description = describeRandomPatternParams(resolveRandomPatternParams(options));
  } catch (err) {
    error = err;
    description = `Random Sequence configuration unavailable: ${
      err && err.message ? err.message : String(err)
    }`;
  }
  return Object.freeze({
    id: RANDOM_SEQUENCE_ID,
    name: RANDOM_SEQUENCE_NAME,
    actionLabel: RANDOM_SEQUENCE_ACTION_LABEL,
    oneShot: false,
    description,
    error,
  });
}

/** Description for the current bounds/defaults. */
export function describeRandomSequence(options = {}) {
  return describeRandomPatternParams(resolveRandomPatternParams(options));
}

export const RANDOM_SEQUENCE_INFO = Object.freeze(getRandomSequenceCardInfo());

export { formatHalfHz };
