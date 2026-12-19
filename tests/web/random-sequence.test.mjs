import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import * as p from '../../web/js/protocol.js';
import {
  DEFAULT_RANDOM_PARAMS,
  RANDOM_SEQUENCE_BANNER_TEXT,
  RANDOM_SEQUENCE_DEFAULTS,
  RANDOM_SEQUENCE_ID,
  RANDOM_SEQUENCE_INFO,
  RANDOM_SEQUENCE_NAME,
  RANDOM_SEQUENCE_PATTERN_ID,
  RANDOM_SEQUENCE_UNSUPPORTED_NOTE,
  defaultRandomParams,
  describeRandomParams,
  describeRandomPatternParams,
  randomPatternSupportedFromFeatures,
  resolveRandomPatternParams,
  resolveRandomSequenceParams,
} from '../../web/js/random-patterns.js';
import {
  QUICK_PATTERN_INFO,
  QUICK_PATTERN_IDS,
  getQuickPatternInfo,
} from '../../web/js/quick-patterns.js';
import {
  buildSequenceViewModel,
  createIdleUploadState,
} from '../../web/js/sequence-device.js';
import {
  mountSequenceEditor,
  quickPatternButtonId,
  quickPatternCustomizeButtonId,
  quickPatternDescriptionId,
} from '../../web/js/sequence-editor.js';
import { createStore } from '../../web/js/store.js';
import { initApp } from '../../web/js/app.js';
import { createInitialMotors } from '../../web/js/motor-controls.js';
import {
  createInitialSequence,
  sequenceLimitsFromInfo,
} from '../../web/js/sequence-model.js';
import { FakeElement, createFakeSequenceTemplate } from './fake-dom.mjs';

const { LOOP_MODE, MODE, OPCODE, PATTERN_KIND, WAVEFORM } = p;

const INFO = Object.freeze({
  protocol_version: 1,
  fw_major: 0,
  fw_minor: 1,
  fw_patch: 0,
  name: 'BlueWave',
  sample_rate_hz: 16000,
  active_mask: 0x07,
  max_amplitude_pct: 10,
  min_frequency_hz: 20,
  max_frequency_hz: 1000,
  min_ramp_ms: 20,
  max_ramp_ms: 5000,
  max_sequence_steps: 128,
  max_presets: 16,
  max_preset_name_len: 24,
  lease_timeout_ms: 3000,
  silence_ramp_ms: 300,
});

function motor(overrides = {}) {
  return {
    waveform: WAVEFORM.PULSE,
    frequency_hz: 65,
    amplitude_pct: 10,
    phase_deg: 0,
    ramp_ms: 50,
    ...overrides,
  };
}

function status(overrides = {}) {
  return {
    mode: MODE.IDLE,
    flags: 0x09,
    active_mask: 0x07,
    master_amplitude_pct: 100,
    error_code: 0,
    seq_loop_mode: LOOP_MODE.ONCE,
    seq_loop_count: 0,
    seq_step_count: 0,
    seq_current_step: 0xffff,
    seq_loops_completed: 0,
    lease_remaining_ms: 3000,
    motors: [motor(), motor(), motor()],
    ...overrides,
  };
}

function inactivePattern(mode = MODE.IDLE) {
  return { active: 0, mode, params: null };
}

function sleepMs(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitUntil(predicate, message = 'condition', timeoutMs = 3500) {
  const start = Date.now();
  for (;;) {
    const value = await predicate();
    if (value) return value;
    if (Date.now() - start > timeoutMs) {
      throw new Error(`timed out waiting for ${message}`);
    }
    await sleepMs(5);
  }
}

// ---------------------------------------------------------------------------
// Pure defaults, feature parsing and validation
// ---------------------------------------------------------------------------

test('Random Sequence defaults produce exact 26-byte RandomParams and description', () => {
  const params = defaultRandomParams({ deviceInfo: INFO });
  assert.deepEqual(params, {
    kind: 5,
    motor_mask: 0x07,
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
  assert.deepEqual(params, DEFAULT_RANDOM_PARAMS);
  assert.deepEqual(
    Array.from(p.encodePatternParams(params)),
    [
      0x05, 0x07, 0x0f, 0x07, 0x07, 0x01, 0x1e, 0x02, 0x19, 0x01, 0x10, 0x14,
      0x46, 0x1e, 0x64, 0x0a, 0x32, 0, 0, 0, 0, 0, 0, 0, 0, 0,
    ],
  );
  const bytes = p.encodePatternParams(params);
  assert.deepEqual(p.decodePatternParams(bytes), params);
  assert.deepEqual(p.decodeCommandFrame(
    p.encodeCommandFrame(29, OPCODE.SET_PATTERN, { params }),
  ).args.params, params);
  assert.equal(RANDOM_SEQUENCE_ID, 'random_sequence');
  assert.equal(RANDOM_SEQUENCE_PATTERN_ID, RANDOM_SEQUENCE_ID);
  assert.equal(RANDOM_SEQUENCE_NAME, 'Random Sequence');
  assert.equal(RANDOM_SEQUENCE_INFO.id, RANDOM_SEQUENCE_ID);
  assert.equal(RANDOM_SEQUENCE_INFO.oneShot, false);
  assert.equal(describeRandomParams(params), RANDOM_SEQUENCE_INFO.description);
  assert.equal(describeRandomPatternParams(params), RANDOM_SEQUENCE_INFO.description);
  assert.match(RANDOM_SEQUENCE_INFO.description, /1–30 s/);
  assert.match(RANDOM_SEQUENCE_INFO.description, /20–250 Hz/);
  assert.match(RANDOM_SEQUENCE_INFO.description, /0\.5–8\.0 Hz/);
  assert.match(RANDOM_SEQUENCE_INFO.description, /duty 20–70 %/);
  assert.match(RANDOM_SEQUENCE_INFO.description, /depth 30–100 %/);
  assert.match(RANDOM_SEQUENCE_INFO.description, /amplitude 10–50 %/);
  assert.match(RANDOM_SEQUENCE_INFO.description, /GATE, PING, SWELL, BEAT/);
  assert.match(RANDOM_SEQUENCE_INFO.description, /Sine, Triangle, Pulse/);
  assert.match(RANDOM_SEQUENCE_INFO.description, /Sine, Triangle, Ramp/);
});

test('Random Sequence defaults use the fitted motor mask and reject invalid configs', () => {
  assert.equal(defaultRandomParams({ deviceInfo: { ...INFO, active_mask: 0x01 } }).motor_mask, 0x01);
  assert.equal(defaultRandomParams({ deviceInfo: { ...INFO, active_mask: 0x05 } }).motor_mask, 0x05);
  assert.equal(resolveRandomPatternParams({ deviceInfo: { ...INFO, active_mask: 0x02 } }).motor_mask, 0x02);
  assert.equal(
    resolveRandomPatternParams({
      deviceInfo: { ...INFO, active_mask: 0x01 },
      override: { ...DEFAULT_RANDOM_PARAMS, motor_mask: 0x07 },
    }).motor_mask,
    0x01,
  );
  assert.throws(
    () => defaultRandomParams({ deviceInfo: { ...INFO, active_mask: 0 } }),
    /no fitted motors/i,
  );
  const bads = [
    [{ ...DEFAULT_RANDOM_PARAMS, kind: 4 }, /kind must be 5/i],
    [{ ...DEFAULT_RANDOM_PARAMS, motor_mask: 0 }, /motor_mask/i],
    [{ ...DEFAULT_RANDOM_PARAMS, motor_mask: 0x08 }, /motor_mask/i],
    [{ ...DEFAULT_RANDOM_PARAMS, kind_mask: 0 }, /kind_mask/i],
    [{ ...DEFAULT_RANDOM_PARAMS, waveform_mask: 0 }, /waveform_mask/i],
    [{ ...DEFAULT_RANDOM_PARAMS, envelope_mask: 0 }, /envelope_mask/i],
    [{ ...DEFAULT_RANDOM_PARAMS, duration_min_s: 0 }, /duration/i],
    [{ ...DEFAULT_RANDOM_PARAMS, duration_max_s: 31 }, /duration/i],
    [{ ...DEFAULT_RANDOM_PARAMS, duration_min_s: 10, duration_max_s: 5 }, /duration/i],
    [{ ...DEFAULT_RANDOM_PARAMS, frequency_min_10hz: 1 }, /frequency range/i],
    [{ ...DEFAULT_RANDOM_PARAMS, frequency_max_10hz: 26 }, /frequency range/i],
    [{ ...DEFAULT_RANDOM_PARAMS, frequency_min_10hz: 20, frequency_max_10hz: 19 }, /frequency range/i],
    [{ ...DEFAULT_RANDOM_PARAMS, rate_min_half_hz: 0 }, /rate range/i],
    [{ ...DEFAULT_RANDOM_PARAMS, rate_max_half_hz: 21 }, /rate range/i],
    [{ ...DEFAULT_RANDOM_PARAMS, rate_min_half_hz: 10, rate_max_half_hz: 9 }, /rate range/i],
    [{ ...DEFAULT_RANDOM_PARAMS, duty_min_pct: 22 }, /duty/i],
    [{ ...DEFAULT_RANDOM_PARAMS, duty_max_pct: 100 }, /duty/i],
    [{ ...DEFAULT_RANDOM_PARAMS, depth_min_pct: 33 }, /depth/i],
    [{ ...DEFAULT_RANDOM_PARAMS, depth_max_pct: 20, depth_min_pct: 30 }, /depth/i],
    [{ ...DEFAULT_RANDOM_PARAMS, amplitude_min_pct: 11 }, /amplitude/i],
    [{ ...DEFAULT_RANDOM_PARAMS, amplitude_max_pct: 101 }, /amplitude/i],
    [{ ...DEFAULT_RANDOM_PARAMS, frequency_min_10hz: 5, frequency_max_10hz: 5 }, /BEAT.*distinct/i],
    [{ ...DEFAULT_RANDOM_PARAMS, rate_min_half_hz: 1, rate_max_half_hz: 1 }, /GATE.*1 Hz/i],
  ];
  for (const [raw, re] of bads) {
    assert.throws(() => p.normalizeRandomParams(raw), re, JSON.stringify(raw));
  }
  const noBeat = p.normalizeRandomParams({
    ...DEFAULT_RANDOM_PARAMS,
    kind_mask: 0x07,
    frequency_min_10hz: 5,
    frequency_max_10hz: 5,
  });
  assert.equal(noBeat.frequency_min_10hz, 5);
  const noGate = p.normalizeRandomParams({
    ...DEFAULT_RANDOM_PARAMS,
    kind_mask: 0x0e,
    rate_max_half_hz: 1,
  });
  assert.equal(noGate.rate_max_half_hz, 1);
  assert.throws(
    () => resolveRandomPatternParams({ override: { ...DEFAULT_RANDOM_PARAMS, duty_max_pct: 12 } }),
    /Random Sequence parameters are invalid/i,
  );
});

test('GET_FEATURES bit0 feature parser handles response objects, raw flags and failures', () => {
  assert.equal(randomPatternSupportedFromFeatures({ feature_flags: 0x01 }), true);
  assert.equal(randomPatternSupportedFromFeatures({ feature_flags: 0 }), false);
  assert.equal(randomPatternSupportedFromFeatures(0x01), true);
  assert.equal(randomPatternSupportedFromFeatures(0), false);
  assert.equal(randomPatternSupportedFromFeatures(new Uint8Array([1, 0, 0, 0])), true);
  assert.equal(randomPatternSupportedFromFeatures(new Uint8Array([0, 0, 0, 0])), false);
  assert.equal(randomPatternSupportedFromFeatures(null), false);
  assert.equal(randomPatternSupportedFromFeatures({}), false);
  assert.equal(randomPatternSupportedFromFeatures({ feature_flags: '1' }), false);
});

test('view model gates Random Sequence on GET_FEATURES support and describes kind5 live lease', () => {
  const base = {
    connection: 'connected',
    deviceInfo: INFO,
    status: status(),
    sequence: createInitialSequence(),
    sequenceUpload: createIdleUploadState(),
    patternSupport: 'supported',
  };
  const pending = buildSequenceViewModel({
    ...base,
    randomPatternSupported: false,
    randomPatternProbePending: true,
  });
  assert.equal(pending.randomPatternProbePending, true);
  assert.equal(pending.canRunRandomSequence, false);
  assert.match(pending.randomSequenceDisabledReason, /Checking Random Sequence/i);
  assert.match(pending.randomSequenceNoteText, /Checking Random Sequence/i);

  const unsupported = buildSequenceViewModel({
    ...base,
    randomPatternSupported: false,
    randomPatternProbePending: false,
  });
  assert.equal(unsupported.randomPatternSupported, false);
  assert.equal(unsupported.canRunRandomSequence, false);
  assert.equal(unsupported.randomSequenceDisabledCode, 'random-unsupported');
  assert.match(unsupported.randomSequenceDisabledReason, /requires updated firmware/i);
  assert.match(unsupported.randomSequenceNoteText, /requires updated firmware/i);

  const supported = buildSequenceViewModel({
    ...base,
    randomPatternSupported: true,
    randomPatternProbePending: false,
  });
  assert.equal(supported.randomPatternSupported, true);
  assert.equal(supported.canRunRandomSequence, true);
  assert.equal(supported.randomSequenceNoteText, '');
  assert.equal(supported.canRunQuickPattern, true);

  const randomParams = defaultRandomParams({ deviceInfo: INFO });
  const active = buildSequenceViewModel({
    ...base,
    randomPatternSupported: true,
    status: status({ mode: MODE.LIVE }),
    patternStatus: { active: 1, mode: MODE.LIVE, params: randomParams },
  });
  assert.equal(active.firmwareRandomPatternActive, true);
  assert.equal(active.playingBannerText, RANDOM_SEQUENCE_BANNER_TEXT);
  assert.doesNotMatch(active.playingBannerText, /safe to close this page/i);
  assert.match(active.playingBannerText, /Random Sequence/);
  assert.match(active.playingBannerText, /live lease/i);
  assert.match(active.playingBannerText, /PATTERN_OFF/);
  assert.equal(active.liveVsSequenceText.includes('Random Sequence'), true);
  assert.equal(active.canStopPattern, true);

  const otherActive = buildSequenceViewModel({
    ...base,
    status: status({ mode: MODE.LIVE }),
    patternStatus: {
      active: 1,
      mode: MODE.LIVE,
      params: p.normalizePatternParams({
        kind: 1,
        motor_mask: 7,
        waveform: 3,
        flags: 0,
        phase_deg: 0,
        phase_spread_deg: 0,
        frequency_a_hz: 40,
        frequency_b_hz: 0,
        rate_mhz: 4000,
        envelope_shape: 0,
        duty_pct: 50,
        depth_pct: 0,
        amplitude_pct: 50,
        attack_ms: 4,
        sustain_ms: 0,
        decay_ms: 0,
        ramp_ms: 50,
      }),
    },
  });
  assert.equal(otherActive.firmwareRandomPatternActive, false);
  assert.notEqual(otherActive.playingBannerText, RANDOM_SEQUENCE_BANNER_TEXT);
  assert.match(otherActive.playingBannerText, /Firmware pattern active/);
});

// ---------------------------------------------------------------------------
// DOM helpers
// ---------------------------------------------------------------------------

function buildDom({ withRandom = true } = {}) {
  const elements = new Map();
  const add = (id, tag = 'p', attrs = {}) => {
    const el = new FakeElement(tag, { id, ...attrs });
    elements.set(id, el);
    return el;
  };
  for (const id of [
    'environment-notice',
    'connection-status',
    'connection-notice',
    'error-message',
    'device-name',
    'firmware-version',
    'protocol-version',
    'fitted-motors',
    'amplitude-ceiling',
    'frequency-range',
    'ramp-range',
    'lease-timeout',
    'sequence-limit',
    'device-mode',
    'run-latch',
    'lease-remaining',
    'device-error-code',
  ]) {
    add(id);
  }
  add('connect-button', 'button');
  add('disconnect-button', 'button');
  add('sequence-playing-banner', 'p', { hidden: '' });
  add('sequence-firmware-pattern-status', 'p');
  add('sequence-mode-indicator', 'p');
  add('sequence-device-status', 'p');
  add('sequence-preemption-hint', 'p');
  add('sequence-summary', 'p');
  add('sequence-validation', 'p');
  const loopMode = add('sequence-loop-mode', 'select');
  for (const [value, text] of [
    [0, 'ONCE'],
    [1, 'REPEAT'],
    [2, 'FOREVER'],
  ]) {
    const option = new FakeElement('option', { value: String(value) });
    option.textContent = text;
    loopMode.appendChild(option);
  }
  add('sequence-loop-count', 'input', { type: 'number', value: '0' });
  add('sequence-loop-hint', 'p');
  add('sequence-add-step', 'button');
  add('sequence-upload-button', 'button');
  add('sequence-upload-cancel', 'button', { hidden: '' });
  add('sequence-upload-progress-wrap', 'div', { hidden: '' });
  add('sequence-upload-progress', 'progress');
  add('sequence-upload-progress-text', 'p');
  add('sequence-play-button', 'button');
  add('sequence-stop-button', 'button');
  add('sequence-pattern-stop-button', 'button', { hidden: '' });
  add('sequence-import-button', 'button');
  add('sequence-import-file', 'input', { type: 'file' });
  add('sequence-export-button', 'button');
  add('sequence-quick-pattern-hint', 'p');
  add('sequence-max-amp-hint', 'p');
  const quickContainer = add('sequence-quick-patterns', 'div');
  const maxAmpContainer = add('sequence-max-amp-test', 'div');
  for (const info of QUICK_PATTERN_INFO) {
    const container = info.oneShot ? maxAmpContainer : quickContainer;
    const card = new FakeElement('article');
    const description = new FakeElement('p', {
      id: quickPatternDescriptionId(info.id),
      'data-quick-pattern-description': info.id,
    });
    card.appendChild(description);
    elements.set(description.id, description);
    const customize = new FakeElement('button', {
      id: quickPatternCustomizeButtonId(info.id),
      'data-quick-pattern-customize': info.id,
    });
    card.appendChild(customize);
    elements.set(customize.id, customize);
    const button = new FakeElement('button', {
      id: quickPatternButtonId(info.id),
      'data-quick-pattern-action': info.id,
    });
    card.appendChild(button);
    container.appendChild(card);
    elements.set(button.id, button);
  }
  if (withRandom) {
    add(quickPatternDescriptionId(RANDOM_SEQUENCE_ID), 'p', {
      'data-quick-pattern-description': RANDOM_SEQUENCE_ID,
    }).textContent = RANDOM_SEQUENCE_INFO.description;
    add('sequence-quick-pattern-random-sequence-note', 'p');
    add(quickPatternButtonId(RANDOM_SEQUENCE_ID), 'button', {
      'data-quick-pattern-action': RANDOM_SEQUENCE_ID,
    }).textContent = 'Try loop';
    add(quickPatternCustomizeButtonId(RANDOM_SEQUENCE_ID), 'button', {
      'data-quick-pattern-customize': RANDOM_SEQUENCE_ID,
    }).textContent = 'Customize…';
  }
  add('sequence-quick-pattern-result', 'div', { hidden: '' });
  add('sequence-quick-pattern-result-text', 'p');
  add('sequence-quick-pattern-restore-button', 'button', { hidden: '' });
  add('sequence-quick-pattern-confirm-dialog', 'dialog', { hidden: '' });
  add('sequence-quick-pattern-confirm-title', 'h3');
  add('sequence-quick-pattern-confirm-text', 'p');
  add('sequence-quick-pattern-confirm-button', 'button');
  add('sequence-quick-pattern-confirm-cancel-button', 'button');

  add('sequence-generate-pattern-button', 'button');
  add('sequence-pattern-result', 'div', { hidden: '' });
  add('sequence-pattern-result-text', 'p');
  add('sequence-pattern-remove-button', 'button', { hidden: '' });
  add('sequence-pattern-undo-button', 'button', { hidden: '' });
  add('sequence-pattern-dialog', 'dialog', { hidden: '' });
  add('sequence-pattern-close-button', 'button');
  add('sequence-pattern-cancel-button', 'button');
  add('sequence-pattern-insert-button', 'button');
  const patternTemplate = add('sequence-pattern-template', 'select', { value: 'two_tone' });
  add('sequence-pattern-description', 'p');
  add('sequence-pattern-motor-1', 'input', { type: 'checkbox', checked: '' });
  add('sequence-pattern-motor-2', 'input', { type: 'checkbox', checked: '' });
  add('sequence-pattern-motor-3', 'input', { type: 'checkbox', checked: '' });
  add('sequence-pattern-fields-two-tone', 'div');
  add('sequence-pattern-fields-ping', 'div', { hidden: '' });
  add('sequence-pattern-fields-pulse-train', 'div', { hidden: '' });
  add('sequence-pattern-fields-heartbeat', 'div', { hidden: '' });
  add('sequence-pattern-fields-swell', 'div', { hidden: '' });
  add('sequence-pattern-tone-a-hz', 'input', { type: 'number', value: '60' });
  add('sequence-pattern-tone-b-hz', 'input', { type: 'number', value: '70' });
  add('sequence-pattern-switch-ms', 'input', { type: 'number', value: '100' });
  add('sequence-pattern-two-tone-steps', 'input', { type: 'number', value: '20' });
  add('sequence-pattern-ping-frequency-hz', 'input', { type: 'number', value: '65' });
  add('sequence-pattern-ping-on-ms', 'input', { type: 'number', value: '80' });
  add('sequence-pattern-ping-off-ms', 'input', { type: 'number', value: '220' });
  add('sequence-pattern-ping-cycles', 'input', { type: 'number', value: '8' });
  add('sequence-pattern-pulse-frequency-hz', 'input', { type: 'number', value: '65' });
  add('sequence-pattern-pulse-on-ms', 'input', { type: 'number', value: '80' });
  add('sequence-pattern-pulse-off-ms', 'input', { type: 'number', value: '40' });
  add('sequence-pattern-pulse-cycles', 'input', { type: 'number', value: '20' });
  add('sequence-pattern-heartbeat-frequency-hz', 'input', { type: 'number', value: '65' });
  add('sequence-pattern-heartbeat-on-ms', 'input', { type: 'number', value: '60' });
  add('sequence-pattern-heartbeat-gap-ms', 'input', { type: 'number', value: '80' });
  add('sequence-pattern-heartbeat-rest-ms', 'input', { type: 'number', value: '350' });
  add('sequence-pattern-heartbeat-cycles', 'input', { type: 'number', value: '6' });
  add('sequence-pattern-swell-freq-low-hz', 'input', { type: 'number', value: '65' });
  add('sequence-pattern-swell-freq-high-hz', 'input', { type: 'number', value: '65' });
  add('sequence-pattern-swell-up-ms', 'input', { type: 'number', value: '800' });
  add('sequence-pattern-swell-down-ms', 'input', { type: 'number', value: '800' });
  add('sequence-pattern-swell-steps-up', 'input', { type: 'number', value: '8' });
  add('sequence-pattern-swell-steps-down', 'input', { type: 'number', value: '8' });
  add('sequence-pattern-swell-amp-min', 'input', { type: 'number', value: '20' });
  add('sequence-pattern-swell-amp-max', 'input', { type: 'number', value: '80' });
  add('sequence-pattern-waveform', 'select', { value: '3' });
  add('sequence-pattern-amplitude', 'input', { type: 'number', value: '10' });
  add('sequence-pattern-phase', 'input', { type: 'number', value: '0' });
  add('sequence-pattern-ramp', 'input', { type: 'number', value: '50' });
  add('sequence-pattern-position', 'select', { value: '' });
  add('sequence-pattern-summary', 'p');
  add('sequence-pattern-warnings', 'p');
  add('sequence-pattern-preview-list', 'ol');
  add('sequence-pattern-message', 'p');
  add('sequence-pattern-amplitude-hint', 'p');

  if (withRandom) {
    add('sequence-random-pattern-dialog', 'dialog', { hidden: '' });
    add('sequence-random-pattern-title', 'h3');
    add('sequence-random-pattern-close-button', 'button');
    add('sequence-random-pattern-cancel-button', 'button');
    add('sequence-random-pattern-apply-button', 'button').textContent = 'Apply & run';
    add('sequence-random-pattern-save-button', 'button').textContent = 'Save';
    add('sequence-random-pattern-message', 'p');
    add('sequence-random-pattern-summary', 'p');
    add('sequence-random-pattern-motor-1', 'input', { type: 'checkbox', checked: '' });
    add('sequence-random-pattern-motor-2', 'input', { type: 'checkbox', checked: '' });
    add('sequence-random-pattern-motor-3', 'input', { type: 'checkbox', checked: '' });
    add('sequence-random-pattern-kind-gate', 'input', { type: 'checkbox', checked: '' });
    add('sequence-random-pattern-kind-ping', 'input', { type: 'checkbox', checked: '' });
    add('sequence-random-pattern-kind-swell', 'input', { type: 'checkbox', checked: '' });
    add('sequence-random-pattern-kind-beat', 'input', { type: 'checkbox', checked: '' });
    add('sequence-random-pattern-waveform-sine', 'input', { type: 'checkbox', checked: '' });
    add('sequence-random-pattern-waveform-triangle', 'input', { type: 'checkbox', checked: '' });
    add('sequence-random-pattern-waveform-pulse', 'input', { type: 'checkbox', checked: '' });
    add('sequence-random-pattern-envelope-sine', 'input', { type: 'checkbox', checked: '' });
    add('sequence-random-pattern-envelope-triangle', 'input', { type: 'checkbox', checked: '' });
    add('sequence-random-pattern-envelope-ramp', 'input', { type: 'checkbox', checked: '' });
    add('sequence-random-pattern-duration-min', 'input', { type: 'number', value: '1' });
    add('sequence-random-pattern-duration-max', 'input', { type: 'number', value: '30' });
    add('sequence-random-pattern-frequency-min', 'input', { type: 'number', value: '20' });
    add('sequence-random-pattern-frequency-max', 'input', { type: 'number', value: '250' });
    add('sequence-random-pattern-rate-min', 'input', { type: 'number', value: '0.5' });
    add('sequence-random-pattern-rate-max', 'input', { type: 'number', value: '8' });
    add('sequence-random-pattern-duty-min', 'input', { type: 'number', value: '20' });
    add('sequence-random-pattern-duty-max', 'input', { type: 'number', value: '70' });
    add('sequence-random-pattern-depth-min', 'input', { type: 'number', value: '30' });
    add('sequence-random-pattern-depth-max', 'input', { type: 'number', value: '100' });
    add('sequence-random-pattern-amplitude-min', 'input', { type: 'number', value: '10' });
    add('sequence-random-pattern-amplitude-max', 'input', { type: 'number', value: '50' });
  }

  add('sequence-steps', 'div');
  const steps = elements.get('sequence-steps');
  const template = createFakeSequenceTemplate();
  elements.set('sequence-step-template', template);
  const doc = {
    defaultView: {
      isSecureContext: true,
      navigator: null,
      confirm: () => false,
    },
    getElementById(id) {
      return elements.get(id) ?? null;
    },
    createElement(tag) {
      const node = new FakeElement(tag);
      node.style = {};
      return node;
    },
    body: new FakeElement('body'),
  };
  return { doc, elements, quickContainer, maxAmpContainer, steps };
}

function setInput(elements, id, value, event = 'change') {
  const el = elements.get(id);
  el.value = String(value);
  el.dispatch(event);
}

function makeRandomEditorHarness(initial = {}, options = {}) {
  const { doc, elements } = buildDom();
  const store = createStore({
    connection: 'connected',
    deviceInfo: INFO,
    status: status(),
    error: null,
    motors: createInitialMotors(),
    sequence: createInitialSequence(),
    sequenceUpload: createIdleUploadState(),
    patternSupport: 'supported',
    patternStatus: inactivePattern(),
    patternBusy: false,
    patternNotice: '',
    randomPatternSupported: true,
    randomPatternProbePending: false,
    quickPatternConfigs: {},
    presetLibrary: { busy: null, loading: false },
    ...initial,
  });
  const requests = [];
  const stopRequests = [];
  let resolveNext = null;
  const editor = mountSequenceEditor({
    doc,
    store,
    onQuickPattern: (request) => {
      requests.push(request);
      if (resolveNext) {
        const resolver = resolveNext;
        resolveNext = null;
        return new Promise((resolve) => {
          resolver(resolve);
        });
      }
      if (typeof options.quickResult === 'function') {
        return options.quickResult(request);
      }
      return options.quickResult ?? { ok: true, message: `confirmed ${request.name}` };
    },
    onStopPattern: () => {
      stopRequests.push(true);
      return true;
    },
    download: () => {},
  });
  assert.ok(editor);
  const unsubscribe = store.subscribe((state) => editor.render(state));
  return {
    doc,
    elements,
    store,
    editor,
    requests,
    stopRequests,
    unsubscribe,
    resolveNext: (fn) => {
      resolveNext = fn;
    },
  };
}

// ---------------------------------------------------------------------------
// Card, Try loop, Customize… UI
// ---------------------------------------------------------------------------

test('Random Sequence card stays visible with clear unsupported note and sends zero commands', async () => {
  const h = makeRandomEditorHarness({
    randomPatternSupported: false,
    randomPatternProbePending: false,
  });
  try {
    const button = h.elements.get(quickPatternButtonId(RANDOM_SEQUENCE_ID));
    const customize = h.elements.get(quickPatternCustomizeButtonId(RANDOM_SEQUENCE_ID));
    const description = h.elements.get(quickPatternDescriptionId(RANDOM_SEQUENCE_ID));
    assert.match(description.textContent, /1–30 s/);
    assert.match(description.textContent, /20–250 Hz/);
    assert.equal(button.disabled, true);
    assert.match(button.title, /requires updated firmware/i);
    assert.match(
      h.elements.get('sequence-quick-pattern-random-sequence-note').textContent,
      /requires updated firmware/i,
    );
    assert.equal(customize.disabled, false);
    const start = h.requests.length;
    button.dispatch('click');
    assert.equal(h.requests.length, start);
    assert.equal(h.store.getState().sequence.steps.length, 0);
    // Customize still opens locally with Save available for local bounds.
    customize.dispatch('click');
    assert.equal(h.elements.get('sequence-random-pattern-dialog').hidden, false);
    assert.equal(h.elements.get('sequence-random-pattern-apply-button').disabled, true);
    assert.match(
      h.elements.get('sequence-random-pattern-apply-button').title,
      /requires updated firmware/i,
    );
    assert.equal(h.elements.get('sequence-random-pattern-save-button').disabled, false);
  } finally {
    h.unsubscribe();
  }
});

test('Try loop sends one Random Sequence SET_PATTERN request with default params and no sequence edit', async () => {
  const original = createInitialSequence();
  const h = makeRandomEditorHarness({ sequence: original });
  try {
    const button = h.elements.get(quickPatternButtonId(RANDOM_SEQUENCE_ID));
    assert.equal(button.disabled, false);
    assert.match(button.title, /SET_PATTERN \(kind 5\)/);
    await h.editor.tryQuickPattern(RANDOM_SEQUENCE_ID);
    assert.equal(h.requests.length, 1);
    const request = h.requests[0];
    assert.equal(request.id, RANDOM_SEQUENCE_ID);
    assert.equal(request.name, RANDOM_SEQUENCE_NAME);
    assert.equal(request.firmwarePattern, true);
    assert.equal(request.randomPattern, true);
    assert.equal(request.oneShot, false);
    assert.equal(request.sequence, undefined);
    assert.deepEqual(request.params, defaultRandomParams({ deviceInfo: INFO }));
    assert.equal(request.params.kind, PATTERN_KIND.RANDOM);
    assert.deepEqual(p.encodePatternParams(request.params), new Uint8Array([
      0x05, 0x07, 0x0f, 0x07, 0x07, 0x01, 0x1e, 0x02, 0x19, 0x01, 0x10, 0x14,
      0x46, 0x1e, 0x64, 0x0a, 0x32, 0, 0, 0, 0, 0, 0, 0, 0, 0,
    ]));
    assert.deepEqual(h.store.getState().sequence, original);
    assert.equal(h.editor.getQuickPatternUndo(), null);
    assert.match(
      h.elements.get('sequence-quick-pattern-result-text').textContent,
      /Random Sequence/,
    );
  } finally {
    h.unsubscribe();
  }
});

test('Random Sequence Try loop confirms preemption when a sequence is playing and cancel sends nothing', async () => {
  const h = makeRandomEditorHarness({
    status: status({ mode: MODE.SEQUENCE, seq_step_count: 2, seq_current_step: 0 }),
  });
  try {
    const pending = await h.editor.tryQuickPattern(RANDOM_SEQUENCE_ID);
    assert.equal(pending.pending, true);
    const dialog = h.elements.get('sequence-quick-pattern-confirm-dialog');
    assert.equal(dialog.open, true);
    assert.match(
      h.elements.get('sequence-quick-pattern-confirm-text').textContent,
      /SET_PATTERN.*Random Sequence.*preempt/i,
    );
    h.editor.cancelQuickPattern();
    assert.equal(h.requests.length, 0);
    assert.equal(h.store.getState().sequence.steps.length, 0);
    h.editor.tryQuickPattern(RANDOM_SEQUENCE_ID);
    h.elements.get('sequence-quick-pattern-confirm-button').dispatch('click');
    await waitUntil(() => h.requests.length === 1, 'random request after confirm');
    assert.equal(h.requests[0].randomPattern, true);
  } finally {
    h.unsubscribe();
  }
});

test('Random Sequence Customize validation covers bounds, grids, masks, BEAT/GATE, Save/Apply/Cancel', async () => {
  const h = makeRandomEditorHarness();
  try {
    h.elements
      .get(quickPatternCustomizeButtonId(RANDOM_SEQUENCE_ID))
      .dispatch('click');
    const dialog = h.elements.get('sequence-random-pattern-dialog');
    const el = (suffix) => h.elements.get(`sequence-random-pattern-${suffix}`);
    const defaults = {
      'duration-min': '1',
      'duration-max': '30',
      'frequency-min': '20',
      'frequency-max': '250',
      'rate-min': '0.5',
      'rate-max': '8',
      'duty-min': '20',
      'duty-max': '70',
      'depth-min': '30',
      'depth-max': '100',
      'amplitude-min': '10',
      'amplitude-max': '50',
    };
    const checkboxes = [
      'kind-gate', 'kind-ping', 'kind-swell', 'kind-beat',
      'waveform-sine', 'waveform-triangle', 'waveform-pulse',
      'envelope-sine', 'envelope-triangle', 'envelope-ramp',
    ];
    const reset = () => {
      for (const [suffix, value] of Object.entries(defaults)) {
        el(suffix).value = value;
        el(suffix).dispatch('change');
      }
      for (const suffix of checkboxes) {
        el(suffix).checked = true;
        el(suffix).dispatch('change');
      }
    };
    const invalid = (suffix, value, re) => {
      reset();
      el(suffix).value = String(value);
      el(suffix).dispatch('change');
      assert.equal(el('apply-button').disabled, true, `${suffix}=${value}`);
      assert.equal(el('save-button').disabled, true, `${suffix}=${value}`);
      assert.match(el('message').textContent, re, `${suffix}=${value}`);
      assert.equal(h.editor.saveRandomPatternDialog(), null);
      assert.equal(h.editor.applyRandomPatternDialog(), null);
      assert.equal(h.requests.length, 0);
    };

    invalid('duration-min', 0, /1\.\.30/);
    invalid('duration-max', 31, /1\.\.30/);
    invalid('duration-min', 1.5, /integer/);
    invalid('frequency-min', 15, /20\.\.250/);
    invalid('frequency-max', 260, /20\.\.250/);
    invalid('frequency-min', 25, /grid/);
    invalid('rate-min', 0.3, /0\.5\.\.10|grid/);
    invalid('rate-min', 0.7, /grid/);
    invalid('rate-max', 10.5, /0\.5\.\.10/);
    reset();
    el('duty-min').value = '22';
    el('duty-min').dispatch('change');
    assert.equal(el('apply-button').disabled, true);
    assert.match(el('message').textContent, /grid/);
    invalid('duty-max', 100, /5\.\.95/);
    invalid('depth-min', 33, /grid/);
    invalid('depth-max', 105, /0\.\.100/);
    invalid('amplitude-min', 11, /grid/);
    invalid('amplitude-max', 110, /0\.\.100/);

    // min > max for each pair.
    for (const [minSuffix, maxSuffix, a, b] of [
      ['duration-min', 'duration-max', '10', '5'],
      ['frequency-min', 'frequency-max', '100', '50'],
      ['rate-min', 'rate-max', '4', '2'],
      ['duty-min', 'duty-max', '80', '60'],
      ['depth-min', 'depth-max', '90', '60'],
      ['amplitude-min', 'amplitude-max', '90', '60'],
    ]) {
      reset();
      el(minSuffix).value = a;
      el(minSuffix).dispatch('change');
      el(maxSuffix).value = b;
      el(maxSuffix).dispatch('change');
      assert.equal(el('apply-button').disabled, true, `${minSuffix}>${maxSuffix}`);
      assert.match(el('message').textContent, /max >= min|max.*min/i);
    }

    // Nonzero masks.
    for (const [group, labels, re] of [
      ['kind', ['kind-gate', 'kind-ping', 'kind-swell', 'kind-beat'], /kind/i],
      ['waveform', ['waveform-sine', 'waveform-triangle', 'waveform-pulse'], /waveform/i],
      ['envelope', ['envelope-sine', 'envelope-triangle', 'envelope-ramp'], /envelope/i],
    ]) {
      reset();
      for (const label of labels) el(label).checked = false;
      el(labels[0]).dispatch('change');
      assert.equal(el('apply-button').disabled, true, group);
      assert.match(el('message').textContent, re);
    }

    // BEAT requires two distinct 10 Hz tones.
    reset();
    el('kind-gate').checked = false;
    el('kind-ping').checked = false;
    el('kind-swell').checked = false;
    el('kind-beat').checked = true;
    el('frequency-min').value = '50';
    el('frequency-min').dispatch('change');
    el('frequency-max').value = '50';
    el('frequency-max').dispatch('change');
    assert.equal(el('apply-button').disabled, true);
    assert.match(el('message').textContent, /BEAT.*distinct 10 Hz/i);
    el('frequency-max').value = '60';
    el('frequency-max').dispatch('change');
    assert.equal(el('apply-button').disabled, false);

    // GATE requires a rate >= 1.0 Hz available.
    reset();
    el('kind-ping').checked = false;
    el('kind-swell').checked = false;
    el('kind-beat').checked = false;
    el('rate-min').value = '0.5';
    el('rate-min').dispatch('change');
    el('rate-max').value = '0.5';
    el('rate-max').dispatch('change');
    assert.equal(el('apply-button').disabled, true);
    assert.match(el('message').textContent, /GATE.*1 Hz/i);
    el('rate-max').value = '1';
    el('rate-max').dispatch('change');
    assert.equal(el('apply-button').disabled, false);

    // Save validates and persists locally with zero device commands and
    // updates the card description + prefill; Try loop uses the saved bounds.
    reset();
    el('duration-min').value = '2';
    el('duration-min').dispatch('change');
    el('duration-max').value = '12';
    el('duration-max').dispatch('change');
    el('frequency-min').value = '30';
    el('frequency-min').dispatch('change');
    el('frequency-max').value = '90';
    el('frequency-max').dispatch('change');
    el('rate-min').value = '1';
    el('rate-min').dispatch('change');
    el('rate-max').value = '4';
    el('rate-max').dispatch('change');
    el('duty-min').value = '10';
    el('duty-min').dispatch('change');
    el('duty-max').value = '85';
    el('duty-max').dispatch('change');
    el('depth-min').value = '5';
    el('depth-min').dispatch('change');
    el('depth-max').value = '95';
    el('depth-max').dispatch('change');
    el('amplitude-min').value = '5';
    el('amplitude-min').dispatch('change');
    el('amplitude-max').value = '100';
    el('amplitude-max').dispatch('change');
    el('kind-gate').checked = true;
    el('kind-ping').checked = false;
    el('kind-ping').dispatch('change');
    el('kind-swell').checked = true;
    el('kind-beat').checked = true;
    el('waveform-sine').checked = false;
    el('waveform-sine').dispatch('change');
    el('waveform-triangle').checked = true;
    el('waveform-pulse').checked = true;
    el('envelope-sine').checked = true;
    el('envelope-triangle').checked = false;
    el('envelope-triangle').dispatch('change');
    el('envelope-ramp').checked = true;
    const saved = h.editor.saveRandomPatternDialog();
    assert.ok(saved);
    assert.equal(saved.duration_min_s, 2);
    assert.equal(saved.duration_max_s, 12);
    assert.equal(saved.frequency_min_10hz, 3);
    assert.equal(saved.frequency_max_10hz, 9);
    assert.equal(saved.rate_min_half_hz, 2);
    assert.equal(saved.rate_max_half_hz, 8);
    assert.equal(saved.duty_min_pct, 10);
    assert.equal(saved.duty_max_pct, 85);
    assert.equal(saved.depth_min_pct, 5);
    assert.equal(saved.depth_max_pct, 95);
    assert.equal(saved.amplitude_min_pct, 5);
    assert.equal(saved.amplitude_max_pct, 100);
    assert.equal(saved.kind_mask, 0x0d);
    assert.equal(saved.waveform_mask, 0x06);
    assert.equal(saved.envelope_mask, 0x05);
    assert.equal(h.requests.length, 0);
    assert.equal(dialog.hidden, true);
    assert.deepEqual(
      h.store.getState().quickPatternConfigs[RANDOM_SEQUENCE_ID],
      saved,
    );
    assert.match(
      h.elements.get(quickPatternDescriptionId(RANDOM_SEQUENCE_ID)).textContent,
      /2–12 s segments/,
    );
    assert.match(
      h.elements.get(quickPatternDescriptionId(RANDOM_SEQUENCE_ID)).textContent,
      /30–90 Hz carrier/,
    );
    await h.editor.tryQuickPattern(RANDOM_SEQUENCE_ID);
    assert.equal(h.requests.length, 1);
    assert.deepEqual(h.requests[0].params, saved);

    // Reopen prefills saved bounds, then Cancel/Escape discards edits.
    h.elements
      .get(quickPatternCustomizeButtonId(RANDOM_SEQUENCE_ID))
      .dispatch('click');
    assert.equal(el('duration-min').value, '2');
    assert.equal(el('kind-ping').checked, false);
    assert.equal(el('waveform-sine').checked, false);
    el('duration-min').value = '7';
    el('duration-min').dispatch('change');
    el('cancel-button').dispatch('click');
    assert.equal(dialog.hidden, true);
    assert.equal(h.store.getState().quickPatternConfigs[RANDOM_SEQUENCE_ID].duration_min_s, 2);
    h.elements
      .get(quickPatternCustomizeButtonId(RANDOM_SEQUENCE_ID))
      .dispatch('click');
    el('duration-max').value = '20';
    el('duration-max').dispatch('change');
    dialog.dispatch('cancel');
    assert.equal(dialog.hidden, true);
    assert.equal(h.store.getState().quickPatternConfigs[RANDOM_SEQUENCE_ID].duration_max_s, 12);
    assert.equal(h.requests.length, 1);

    // Apply & run sends one updated request after validation/saving, closes
    // only after confirmation, and keeps the dialog open on failure.
    h.elements
      .get(quickPatternCustomizeButtonId(RANDOM_SEQUENCE_ID))
      .dispatch('click');
    el('amplitude-max').value = '75';
    el('amplitude-max').dispatch('change');
    const applyOutcome = await h.editor.applyRandomPatternDialog();
    assert.equal(applyOutcome.ok, true);
    assert.equal(h.requests.length, 2);
    assert.equal(h.requests[1].randomPattern, true);
    assert.equal(h.requests[1].params.amplitude_max_pct, 75);
    assert.equal(
      h.store.getState().quickPatternConfigs[RANDOM_SEQUENCE_ID].amplitude_max_pct,
      75,
    );
    assert.equal(dialog.hidden, true);

  } finally {
    h.unsubscribe();
  }
});

test('Random Sequence Apply & run stays truthful on rejection and is disabled while disconnected/pending/busy', async () => {
  for (const variant of [
    { label: 'disconnected', initial: { connection: 'disconnected', deviceInfo: null, status: null } },
    { label: 'unsupported', initial: { randomPatternSupported: false, randomPatternProbePending: false } },
    { label: 'probe-pending', initial: { randomPatternSupported: false, randomPatternProbePending: true } },
    { label: 'busy', initial: { patternBusy: true } },
  ]) {
    const h = makeRandomEditorHarness(variant.initial);
    try {
      h.elements
        .get(quickPatternCustomizeButtonId(RANDOM_SEQUENCE_ID))
        .dispatch('click');
      const apply = h.elements.get('sequence-random-pattern-apply-button');
      const save = h.elements.get('sequence-random-pattern-save-button');
      assert.equal(apply.disabled, true, variant.label);
      assert.equal(save.disabled, false, variant.label);
      assert.ok(apply.title.length > 0, variant.label);
      const saved = h.editor.saveRandomPatternDialog();
      assert.ok(saved, variant.label);
      assert.equal(h.requests.length, 0, variant.label);
      assert.equal(
        h.store.getState().quickPatternConfigs[RANDOM_SEQUENCE_ID].kind,
        PATTERN_KIND.RANDOM,
        variant.label,
      );
    } finally {
      h.unsubscribe();
    }
  }

  // Device rejection after Apply & run keeps the dialog open with a clear error.
  const h = makeRandomEditorHarness({}, {
    quickResult: { ok: false, message: 'Random Sequence rejected by device.' },
  });
  try {
    h.elements
      .get(quickPatternCustomizeButtonId(RANDOM_SEQUENCE_ID))
      .dispatch('click');
    const dialog = h.elements.get('sequence-random-pattern-dialog');
    setInput(h.elements, 'sequence-random-pattern-duration-max', '10');
    const outcome = await h.editor.applyRandomPatternDialog();
    assert.equal(outcome.ok, false);
    assert.equal(dialog.hidden, false);
    assert.match(
      h.elements.get('sequence-random-pattern-message').textContent,
      /rejected|not confirmed/i,
    );
    assert.equal(h.requests.length, 1);
  } finally {
    h.unsubscribe();
  }
});

// ---------------------------------------------------------------------------
// Fake GATT + app end-to-end
// ---------------------------------------------------------------------------

function makeFakeGatt({
  info = INFO,
  featureMode = 'supported',
  patternMode = 'supported',
  initialStatus = status(),
} = {}) {
  const commands = [];
  const state = {
    info,
    featureMode,
    patternMode,
    patternStatus: inactivePattern(initialStatus.mode),
    status: initialStatus,
    active: { steps: [], loop_mode: LOOP_MODE.ONCE, loop_count: 0 },
    staging: [],
    failNextSetPattern: null,
    delayOnceMs: {},
    ignoreFeatureProbe: false,
    notificationSeq: 0,
  };
  const assembler = new p.ChunkAssembler();
  const txListeners = new Set();
  const tx = {
    value: null,
    addEventListener(type, fn) {
      if (type === 'characteristicvaluechanged') txListeners.add(fn);
    },
    removeEventListener(type, fn) {
      if (type === 'characteristicvaluechanged') txListeners.delete(fn);
    },
    async startNotifications() {
      return this;
    },
    emit(chunk) {
      this.value = chunk;
      for (const fn of [...txListeners]) fn({ target: this });
    },
  };
  const rx = {
    async writeValueWithResponse(data) {
      const frameBytes = assembler.feed(data);
      if (!frameBytes) return;
      const command = p.decodeCommandFrame(frameBytes);
      commands.push(command);
      const delayMs = state.delayOnceMs[command.opcode] ?? 0;
      if (delayMs > 0) delete state.delayOnceMs[command.opcode];
      const sendResponse = (result, value = null) => {
        const frame = p.encodeResponseFrame(
          command.seq,
          command.opcode,
          result,
          value,
          { maxFrequencyHz: state.info.max_frequency_hz },
        );
        const emit = () => {
          for (const chunk of p.splitChunks(frame)) tx.emit(chunk);
        };
        if (delayMs > 0) setTimeout(emit, delayMs);
        else emit();
      };
      switch (command.opcode) {
        case OPCODE.PING:
          sendResponse(p.ERR_OK, { uptime_ms: 123456 });
          return;
        case OPCODE.INFO:
          sendResponse(p.ERR_OK, state.info);
          return;
        case OPCODE.GET_STATUS:
          sendResponse(p.ERR_OK, state.status);
          return;
        case OPCODE.LIST_PRESETS:
          sendResponse(p.ERR_OK, {
            count: 0,
            autoplay_enabled: 0,
            autoplay_name: '',
            names: [],
          });
          return;
        case OPCODE.GET_FEATURES:
          if (state.ignoreFeatureProbe) return;
          if (state.featureMode === 'unknown-opcode') {
            sendResponse(p.ERR_UNKNOWN_OPCODE);
            return;
          }
          if (state.featureMode === 'error') {
            sendResponse(p.ERR_OUT_OF_RANGE);
            return;
          }
          if (state.featureMode === 'clear') {
            sendResponse(p.ERR_OK, { feature_flags: 0 });
            return;
          }
          sendResponse(p.ERR_OK, { feature_flags: 1 });
          return;
        case OPCODE.GET_PATTERN:
          if (state.patternMode === 'unknown-opcode') {
            sendResponse(p.ERR_UNKNOWN_OPCODE);
            return;
          }
          if (state.patternMode === 'error') {
            sendResponse(p.ERR_OUT_OF_RANGE);
            return;
          }
          sendResponse(p.ERR_OK, state.patternStatus);
          return;
        case OPCODE.SET_PATTERN: {
          if (state.patternMode !== 'supported') {
            sendResponse(p.ERR_UNKNOWN_OPCODE);
            return;
          }
          if (state.failNextSetPattern !== null) {
            const code = state.failNextSetPattern;
            state.failNextSetPattern = null;
            sendResponse(code);
            return;
          }
          const params = p.normalizePatternParams(command.args.params, {
            maxFrequencyHz: state.info.max_frequency_hz,
          });
          if (params.kind === PATTERN_KIND.RANDOM && state.featureMode !== 'supported') {
            sendResponse(p.ERR_OUT_OF_RANGE);
            return;
          }
          state.patternStatus = { active: 1, mode: MODE.LIVE, params };
          state.status = {
            ...state.status,
            mode: MODE.LIVE,
            flags: state.status.flags | 0x01,
          };
          sendResponse(p.ERR_OK);
          return;
        }
        case OPCODE.PATTERN_OFF:
          if (state.patternMode !== 'supported') {
            sendResponse(p.ERR_UNKNOWN_OPCODE);
            return;
          }
          if (state.patternStatus.active === 1) {
            state.patternStatus = inactivePattern(MODE.IDLE);
            if (state.status.mode === MODE.LIVE) {
              state.status = { ...state.status, mode: MODE.IDLE };
            }
          }
          sendResponse(p.ERR_OK);
          return;
        case OPCODE.SEQ_CLEAR:
          state.staging = [];
          sendResponse(p.ERR_OK);
          return;
        case OPCODE.SEQ_APPEND:
          state.staging.push(...command.args.steps);
          sendResponse(p.ERR_OK);
          return;
        case OPCODE.SEQ_COMMIT:
          state.active = {
            steps: state.staging.slice(),
            loop_mode: command.args.loop_mode,
            loop_count: command.args.loop_count,
          };
          state.staging = [];
          state.status = {
            ...state.status,
            seq_step_count: state.active.steps.length,
            seq_loop_mode: state.active.loop_mode,
            seq_loop_count: state.active.loop_count,
          };
          sendResponse(p.ERR_OK);
          return;
        case OPCODE.SEQ_START:
          if (state.active.steps.length < 1) {
            sendResponse(p.ERR_INVALID_STATE);
            return;
          }
          state.status = {
            ...state.status,
            mode: MODE.SEQUENCE,
            seq_current_step: 0,
            seq_loops_completed: 0,
            seq_step_count: state.active.steps.length,
            seq_loop_mode: state.active.loop_mode,
            seq_loop_count: state.active.loop_count,
          };
          sendResponse(p.ERR_OK);
          return;
        case OPCODE.SEQ_STOP:
          if (state.status.mode === MODE.SEQUENCE) {
            state.status = {
              ...state.status,
              mode: MODE.IDLE,
              seq_current_step: 0xffff,
            };
          }
          sendResponse(p.ERR_OK);
          return;
        default:
          sendResponse(p.ERR_UNKNOWN_OPCODE);
      }
    },
  };
  const device = {
    name: 'BlueWave',
    gatt: null,
    listeners: new Map(),
    addEventListener(type, fn) {
      if (!this.listeners.has(type)) this.listeners.set(type, new Set());
      this.listeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      this.listeners.get(type)?.delete(fn);
    },
    emit(type) {
      for (const fn of [...(this.listeners.get(type) ?? [])]) fn();
    },
  };
  let connected = false;
  const service = {
    async getCharacteristic(uuid) {
      if (uuid === p.COMMAND_RX_UUID) return rx;
      if (uuid === p.STATUS_TX_UUID) return tx;
      throw new Error('unknown characteristic');
    },
  };
  device.gatt = {
    get connected() {
      return connected;
    },
    async connect() {
      connected = true;
      return {
        async getPrimaryService() {
          return service;
        },
      };
    },
    disconnect() {
      if (!connected) return;
      connected = false;
      device.emit('gattserverdisconnected');
    },
  };
  const navigatorObj = {
    bluetooth: {
      async requestDevice() {
        return device;
      },
    },
  };
  const notifyStatus = (nextStatus) => {
    state.status = nextStatus;
    const frame = p.encodeStatusNotificationFrame(
      state.notificationSeq,
      nextStatus,
      { maxFrequencyHz: state.info.max_frequency_hz },
    );
    state.notificationSeq = (state.notificationSeq + 1) & 0xffff;
    for (const chunk of p.splitChunks(frame)) tx.emit(chunk);
  };
  return { commands, state, navigatorObj, notifyStatus };
}

async function connectApp(fake) {
  const { doc, elements } = buildDom();
  doc.defaultView.navigator = fake.navigatorObj;
  const app = initApp(doc);
  elements.get('connect-button').dispatch('click');
  await waitUntil(
    () =>
      app.store.getState().connection === 'connected' &&
      app.store.getState().status !== null &&
      app.store.getState().deviceInfo !== null &&
      app.store.getState().patternSupport !== 'unknown' &&
      app.store.getState().randomPatternProbePending === false,
    'connected and feature-probed app',
  );
  return { app, elements, doc };
}

async function cleanupApp(app) {
  const current = app.getSession();
  if (current) await current.disconnect();
}

function opcodesSince(fake, startIndex) {
  return fake.commands
    .slice(startIndex)
    .map((command) => command.opcode)
    .filter((opcode) => opcode !== OPCODE.PING);
}

test('initApp probes GET_FEATURES, Random Sequence Try loop sends one SET_PATTERN kind5 and Stop sends PATTERN_OFF', async () => {
  const fake = makeFakeGatt({ featureMode: 'supported' });
  const { app, elements } = await connectApp(fake);
  try {
    assert.equal(app.store.getState().randomPatternSupported, true);
    assert.equal(app.store.getState().randomPatternProbePending, false);
    assert.equal(app.store.getState().patternSupport, 'supported');
    const probes = fake.commands.slice(0, 6).map((command) => command.opcode);
    assert.ok(probes.includes(OPCODE.GET_FEATURES), 'GET_FEATURES probe sent');
    assert.ok(probes.includes(OPCODE.GET_PATTERN), 'GET_PATTERN probe kept');
    const randomButton = elements.get(quickPatternButtonId(RANDOM_SEQUENCE_ID));
    assert.equal(randomButton.disabled, false);
    assert.match(
      elements.get(quickPatternDescriptionId(RANDOM_SEQUENCE_ID)).textContent,
      /1–30 s/,
    );
    assert.equal(
      elements.get('sequence-quick-pattern-random-sequence-note').textContent,
      '',
    );
    const originalSequence = app.store.getState().sequence;
    const start = fake.commands.length;
    randomButton.dispatch('click');
    await waitUntil(
      () =>
        app.store.getState().patternStatus.active === 1 &&
        app.store.getState().patternStatus.params?.kind === PATTERN_KIND.RANDOM &&
        app.store.getState().patternBusy === false &&
        app.store.getState().status.mode === MODE.LIVE,
      'Random Sequence active',
    );
    const issued = opcodesSince(fake, start);
    assert.deepEqual(issued.slice(0, 3), [
      OPCODE.SET_PATTERN,
      OPCODE.GET_PATTERN,
      OPCODE.GET_STATUS,
    ]);
    for (const forbidden of [
      OPCODE.SEQ_CLEAR,
      OPCODE.SEQ_APPEND,
      OPCODE.SEQ_COMMIT,
      OPCODE.SEQ_START,
    ]) {
      assert.equal(issued.includes(forbidden), false, `no ${forbidden}`);
    }
    const setPattern = fake.commands
      .slice(start)
      .find((command) => command.opcode === OPCODE.SET_PATTERN);
    assert.deepEqual(
      setPattern.args.params,
      defaultRandomParams({ deviceInfo: INFO }),
    );
    assert.deepEqual(
      Array.from(p.encodePatternParams(setPattern.args.params)),
      [
        0x05, 0x07, 0x0f, 0x07, 0x07, 0x01, 0x1e, 0x02, 0x19, 0x01, 0x10, 0x14,
        0x46, 0x1e, 0x64, 0x0a, 0x32, 0, 0, 0, 0, 0, 0, 0, 0, 0,
      ],
    );
    assert.deepEqual(app.store.getState().sequence, originalSequence);
    assert.equal(app.store.getState().error, null);
    const banner = elements.get('sequence-playing-banner');
    assert.equal(banner.hidden, false);
    assert.match(banner.textContent, /Random Sequence/);
    assert.match(banner.textContent, /live lease/i);
    assert.match(banner.textContent, /PATTERN_OFF/);
    assert.doesNotMatch(banner.textContent, /safe to close this page/i);
    assert.match(
      elements.get('sequence-firmware-pattern-status').textContent,
      /Random Sequence/,
    );
    assert.equal(elements.get('sequence-pattern-stop-button').hidden, false);
    assert.equal(elements.get('sequence-pattern-stop-button').disabled, false);

    const stopStart = fake.commands.length;
    elements.get('sequence-pattern-stop-button').dispatch('click');
    await waitUntil(
      () =>
        app.store.getState().patternStatus.active === 0 &&
        app.store.getState().patternBusy === false &&
        app.store.getState().status.mode === MODE.IDLE,
      'Random Sequence stopped',
    );
    const stopIssued = opcodesSince(fake, stopStart);
    assert.deepEqual(stopIssued.slice(0, 3), [
      OPCODE.PATTERN_OFF,
      OPCODE.GET_PATTERN,
      OPCODE.GET_STATUS,
    ]);
    const off = fake.commands
      .slice(stopStart)
      .find((command) => command.opcode === OPCODE.PATTERN_OFF);
    assert.equal(off.args.ramp_ms, 50);
    assert.equal(app.store.getState().error, null);
    assert.equal(elements.get('sequence-playing-banner').hidden, true);
    assert.equal(elements.get('sequence-pattern-stop-button').disabled, true);
    assert.deepEqual(app.store.getState().sequence, originalSequence);
  } finally {
    await cleanupApp(app);
  }
});

test('unsupported GET_FEATURES disables Random Sequence with a note, no fallback, while other quick patterns stay unchanged', async () => {
  for (const featureMode of ['unknown-opcode', 'clear', 'error', 'timeout']) {
    const fake = makeFakeGatt({ featureMode });
    if (featureMode === 'timeout') fake.state.ignoreFeatureProbe = true;
    const { app, elements } = await connectApp(fake);
    try {
      assert.equal(app.store.getState().randomPatternSupported, false, featureMode);
      assert.equal(app.store.getState().randomPatternProbePending, false, featureMode);
      assert.equal(app.store.getState().error, null, featureMode);
      assert.equal(app.store.getState().patternSupport, 'supported', featureMode);
      const randomButton = elements.get(quickPatternButtonId(RANDOM_SEQUENCE_ID));
      assert.equal(randomButton.disabled, true, featureMode);
      assert.match(randomButton.title, /requires updated firmware/i, featureMode);
      assert.match(
        elements.get('sequence-quick-pattern-random-sequence-note').textContent,
        /requires updated firmware/i,
        featureMode,
      );
      const start = fake.commands.length;
      randomButton.dispatch('click');
      assert.equal(opcodesSince(fake, start).length, 0, featureMode);
      assert.equal(app.store.getState().patternStatus.active, 0, featureMode);
      // The other nine looping quick patterns still use firmware SET_PATTERN.
      elements
        .get(quickPatternButtonId(QUICK_PATTERN_IDS.PULSE_BUZZ))
        .dispatch('click');
      await waitUntil(
        () =>
          app.store.getState().patternStatus.active === 1 &&
          app.store.getState().patternStatus.params?.kind === PATTERN_KIND.SWELL &&
          app.store.getState().patternBusy === false,
        `other quick pattern works (${featureMode})`,
      );
      const issued = opcodesSince(fake, start);
      assert.deepEqual(issued.slice(0, 3), [
        OPCODE.SET_PATTERN,
        OPCODE.GET_PATTERN,
        OPCODE.GET_STATUS,
      ]);
    } finally {
      await cleanupApp(app);
    }
  }
});

test('initApp Random Sequence preemption confirm, Customize Apply & run, reconnect clear and STATUS sync', async () => {
  const fake = makeFakeGatt({
    featureMode: 'supported',
    initialStatus: status({
      mode: MODE.SEQUENCE,
      seq_step_count: 1,
      seq_current_step: 0,
      seq_loop_mode: LOOP_MODE.FOREVER,
    }),
  });
  fake.state.active = {
    steps: [{ duration_ms: 1000, motors: [motor(), motor(), motor()] }],
    loop_mode: LOOP_MODE.FOREVER,
    loop_count: 0,
  };
  const { app, elements } = await connectApp(fake);
  try {
    const originalSequence = app.store.getState().sequence;
    const start = fake.commands.length;
    elements.get(quickPatternButtonId(RANDOM_SEQUENCE_ID)).dispatch('click');
    const confirm = elements.get('sequence-quick-pattern-confirm-dialog');
    assert.equal(confirm.open, true);
    assert.match(
      elements.get('sequence-quick-pattern-confirm-text').textContent,
      /SET_PATTERN.*Random Sequence.*preempt/i,
    );
    elements.get('sequence-quick-pattern-confirm-cancel-button').dispatch('click');
    assert.equal(confirm.open, false);
    assert.equal(opcodesSince(fake, start).length, 0);

    elements.get(quickPatternButtonId(RANDOM_SEQUENCE_ID)).dispatch('click');
    elements.get('sequence-quick-pattern-confirm-button').dispatch('click');
    await waitUntil(
      () =>
        app.store.getState().patternStatus.active === 1 &&
        app.store.getState().patternStatus.params?.kind === PATTERN_KIND.RANDOM &&
        app.store.getState().status.mode === MODE.LIVE &&
        app.store.getState().patternBusy === false,
      'random preempts sequence',
    );
    const issued = opcodesSince(fake, start);
    assert.deepEqual(issued, [
      OPCODE.SET_PATTERN,
      OPCODE.GET_PATTERN,
      OPCODE.GET_STATUS,
    ]);
    assert.equal(fake.state.active.steps.length, 1, 'sequence table preserved');
    assert.deepEqual(app.store.getState().sequence, originalSequence);
    assert.doesNotMatch(
      elements.get('sequence-playing-banner').textContent,
      /safe to close this page/,
    );

    // Customize Apply & run saves edited bounds and sends updated kind5 bytes.
    elements
      .get(quickPatternCustomizeButtonId(RANDOM_SEQUENCE_ID))
      .dispatch('click');
    const dialog = elements.get('sequence-random-pattern-dialog');
    assert.equal(dialog.hidden, false);
    setInput(elements, 'sequence-random-pattern-duration-min', '5');
    setInput(elements, 'sequence-random-pattern-duration-max', '10');
    setInput(elements, 'sequence-random-pattern-frequency-min', '30');
    setInput(elements, 'sequence-random-pattern-frequency-max', '60');
    const applyStart = fake.commands.length;
    elements.get('sequence-random-pattern-apply-button').dispatch('click');
    await waitUntil(
      () =>
        dialog.hidden === true &&
        app.store.getState().patternBusy === false &&
        app.store.getState().patternStatus.active === 1 &&
        app.store.getState().patternStatus.params?.duration_max_s === 10,
      'customized Random Sequence applied',
    );
    const applySet = fake.commands
      .slice(applyStart)
      .find((command) => command.opcode === OPCODE.SET_PATTERN);
    assert.equal(applySet.args.params.duration_min_s, 5);
    assert.equal(applySet.args.params.duration_max_s, 10);
    assert.equal(applySet.args.params.frequency_min_10hz, 3);
    assert.equal(applySet.args.params.frequency_max_10hz, 6);
    assert.equal(
      app.store.getState().quickPatternConfigs[RANDOM_SEQUENCE_ID].duration_max_s,
      10,
    );
    assert.match(
      elements.get(quickPatternDescriptionId(RANDOM_SEQUENCE_ID)).textContent,
      /5–10 s segments/,
    );

    // Failed Apply & run keeps dialog open and reports error truthfully.
    fake.state.failNextSetPattern = p.ERR_OUT_OF_RANGE;
    elements
      .get(quickPatternCustomizeButtonId(RANDOM_SEQUENCE_ID))
      .dispatch('click');
    setInput(elements, 'sequence-random-pattern-duration-min', '6');
    elements.get('sequence-random-pattern-apply-button').dispatch('click');
    await waitUntil(
      () =>
        app.store.getState().error &&
        app.store.getState().error.code === p.ERR_OUT_OF_RANGE &&
        app.store.getState().patternBusy === false,
      'random apply rejection surfaced',
    );
    assert.equal(dialog.hidden, false);
    assert.match(
      app.store.getState().patternNotice,
      /Random Sequence.*not confirmed running|not confirmed running/i,
    );
    elements.get('sequence-random-pattern-cancel-button').dispatch('click');
    assert.equal(dialog.hidden, true);

    // STATUS notification that leaves LIVE clears active banner/state.
    elements
      .get(quickPatternButtonId(RANDOM_SEQUENCE_ID))
      .dispatch('click');
    await waitUntil(
      () =>
        app.store.getState().patternStatus.active === 1 &&
        app.store.getState().patternBusy === false,
      'random active before status notification',
    );
    fake.notifyStatus(status({ mode: MODE.IDLE }));
    await waitUntil(
      () => app.store.getState().patternStatus.active === 0,
      'non-live notification clears pattern',
    );
    assert.equal(elements.get('sequence-playing-banner').hidden, true);

    // Reconnect clears pattern/feature state and re-probes GET_FEATURES; it
    // never resumes or re-sends SET_PATTERN.
    elements
      .get(quickPatternButtonId(RANDOM_SEQUENCE_ID))
      .dispatch('click');
    await waitUntil(
      () => app.store.getState().patternStatus.active === 1,
      'random active before reconnect',
    );
    fake.state.patternStatus = inactivePattern(MODE.IDLE);
    fake.state.status = status({ mode: MODE.IDLE });
    elements.get('disconnect-button').dispatch('click');
    await waitUntil(
      () => app.store.getState().connection === 'disconnected',
      'disconnected',
    );
    assert.equal(app.store.getState().patternStatus.active, 0);
    assert.equal(app.store.getState().randomPatternSupported, false);
    assert.equal(app.store.getState().randomPatternProbePending, false);
    assert.equal(elements.get('sequence-playing-banner').hidden, true);
    const beforeReconnect = fake.commands.length;
    elements.get('connect-button').dispatch('click');
    await waitUntil(
      () =>
        app.store.getState().connection === 'connected' &&
        app.store.getState().patternSupport === 'supported' &&
        app.store.getState().randomPatternSupported === true &&
        app.store.getState().randomPatternProbePending === false,
      'reconnected and re-probed features',
    );
    const reconnectIssued = opcodesSince(fake, beforeReconnect);
    assert.ok(reconnectIssued.includes(OPCODE.GET_FEATURES));
    assert.ok(reconnectIssued.includes(OPCODE.GET_PATTERN));
    assert.equal(reconnectIssued.includes(OPCODE.SET_PATTERN), false);
    assert.equal(app.store.getState().patternStatus.active, 0);
    assert.equal(elements.get('sequence-playing-banner').hidden, true);
  } finally {
    await cleanupApp(app);
  }
});

test('GET_PATTERN probe failure/pending blocks Random Sequence start even when GET_FEATURES reports supported', async () => {
  const fake = makeFakeGatt({
    featureMode: 'supported',
    patternMode: 'error',
  });
  const { app, elements } = await connectApp(fake);
  try {
    assert.equal(app.store.getState().patternSupport, 'error');
    assert.equal(app.store.getState().randomPatternSupported, true);
    assert.equal(app.store.getState().randomPatternProbePending, false);
    const randomButton = elements.get(quickPatternButtonId(RANDOM_SEQUENCE_ID));
    assert.equal(randomButton.disabled, true);
    assert.match(randomButton.title, /probe failed|pattern support/i);
    const start = fake.commands.length;
    randomButton.dispatch('click');
    assert.equal(opcodesSince(fake, start).length, 0);
    assert.equal(app.store.getState().patternStatus.active, 0);
    assert.equal(app.store.getState().status.mode, MODE.IDLE);
    assert.equal(elements.get('sequence-playing-banner').hidden, true);
  } finally {
    await cleanupApp(app);
  }

  const pendingView = buildSequenceViewModel({
    connection: 'connected',
    deviceInfo: INFO,
    status: status(),
    sequence: createInitialSequence(),
    sequenceUpload: createIdleUploadState(),
    patternSupport: 'unknown',
    randomPatternSupported: true,
    randomPatternProbePending: false,
  });
  assert.equal(pendingView.canRunRandomSequence, false);
  assert.equal(pendingView.firmwarePatternSupported, false);
});

test('another Quick pattern preempts an active Random Sequence and replaces the kind-5 banner without sequence uploads', async () => {
  const fake = makeFakeGatt({ featureMode: 'supported' });
  const { app, elements } = await connectApp(fake);
  try {
    const randomButton = elements.get(quickPatternButtonId(RANDOM_SEQUENCE_ID));
    const pulseButton = elements.get(quickPatternButtonId(QUICK_PATTERN_IDS.PULSE_BUZZ));
    randomButton.dispatch('click');
    await waitUntil(
      () =>
        app.store.getState().patternStatus.active === 1 &&
        app.store.getState().patternStatus.params?.kind === PATTERN_KIND.RANDOM &&
        app.store.getState().patternBusy === false,
      'Random Sequence active before other quick pattern',
    );
    assert.match(
      elements.get('sequence-playing-banner').textContent,
      /Random Sequence/,
    );

    const start = fake.commands.length;
    pulseButton.dispatch('click');
    await waitUntil(
      () =>
        app.store.getState().patternStatus.active === 1 &&
        app.store.getState().patternStatus.params?.kind === PATTERN_KIND.SWELL &&
        app.store.getState().patternBusy === false,
      'Pulse buzz preempts Random Sequence',
    );
    const issued = opcodesSince(fake, start);
    assert.deepEqual(issued.slice(0, 3), [
      OPCODE.SET_PATTERN,
      OPCODE.GET_PATTERN,
      OPCODE.GET_STATUS,
    ]);
    assert.equal(issued.includes(OPCODE.SEQ_CLEAR), false);
    assert.equal(issued.includes(OPCODE.SEQ_APPEND), false);
    assert.equal(issued.includes(OPCODE.SEQ_COMMIT), false);
    assert.equal(issued.includes(OPCODE.SEQ_START), false);
    assert.equal(app.store.getState().error, null);
    const banner = elements.get('sequence-playing-banner').textContent;
    assert.doesNotMatch(banner, /Random Sequence/);
    assert.match(banner, /Firmware pattern active/);
    assert.doesNotMatch(banner, /safe to close this page/);

    // Switching back to Random Sequence replaces the other pattern's state.
    const backStart = fake.commands.length;
    randomButton.dispatch('click');
    await waitUntil(
      () =>
        app.store.getState().patternStatus.active === 1 &&
        app.store.getState().patternStatus.params?.kind === PATTERN_KIND.RANDOM &&
        app.store.getState().patternBusy === false,
      'Random Sequence preempts Pulse buzz',
    );
    assert.deepEqual(opcodesSince(fake, backStart).slice(0, 3), [
      OPCODE.SET_PATTERN,
      OPCODE.GET_PATTERN,
      OPCODE.GET_STATUS,
    ]);
    assert.match(
      elements.get('sequence-playing-banner').textContent,
      /Random Sequence/,
    );
  } finally {
    await cleanupApp(app);
  }
});

test('index.html Random Sequence dialog inputs expose the required min/max/step attributes', () => {
  const html = readFileSync(new URL('../../web/index.html', import.meta.url), 'utf8');
  const expected = {
    'duration-min': { min: '1', max: '30', step: '1' },
    'duration-max': { min: '1', max: '30', step: '1' },
    'frequency-min': { min: '20', max: '250', step: '10' },
    'frequency-max': { min: '20', max: '250', step: '10' },
    'rate-min': { min: '0.5', max: '10', step: '0.5' },
    'rate-max': { min: '0.5', max: '10', step: '0.5' },
    'duty-min': { min: '5', max: '95', step: '5' },
    'duty-max': { min: '5', max: '95', step: '5' },
    'depth-min': { min: '0', max: '100', step: '5' },
    'depth-max': { min: '0', max: '100', step: '5' },
    'amplitude-min': { min: '0', max: '100', step: '5' },
    'amplitude-max': { min: '0', max: '100', step: '5' },
  };
  for (const [suffix, attrs] of Object.entries(expected)) {
    const id = `sequence-random-pattern-${suffix}`;
    const tag = html.match(new RegExp(`<input[^>]*id="${id}"[^>]*>`))?.[0];
    assert.ok(tag, id);
    for (const [attr, value] of Object.entries(attrs)) {
      assert.match(tag, new RegExp(`${attr}="${value.replace('.', '\\.')}"`), `${id} ${attr}`);
    }
  }
  for (const suffix of [
    'kind-gate', 'kind-ping', 'kind-swell', 'kind-beat',
    'waveform-sine', 'waveform-triangle', 'waveform-pulse',
    'envelope-sine', 'envelope-triangle', 'envelope-ramp',
  ]) {
    assert.match(
      html,
      new RegExp(`type="checkbox" id="sequence-random-pattern-${suffix}" checked`),
      suffix,
    );
  }
  assert.match(html, /data-quick-pattern-card="random_sequence"/);
  assert.match(html, /Random Sequence requires updated firmware/);
});
