import test from 'node:test';
import assert from 'node:assert/strict';

import * as p from '../../web/js/protocol.js';
import {
  FIRMWARE_PATTERN_BANNER_TEXT,
  FIRMWARE_QUICK_PATTERN_IDS,
  describeFirmwarePatternParams,
  isFirmwareQuickPatternId,
  normalizeFirmwarePatternEdit,
  resolveQuickPatternFirmwareParams,
} from '../../web/js/firmware-patterns.js';
import {
  QUICK_PATTERN_IDS,
  QUICK_PATTERN_INFO,
  generateQuickPattern,
} from '../../web/js/quick-patterns.js';
import {
  PATTERN_KIND as GENERATOR_PATTERN_KIND,
  generatePattern,
} from '../../web/js/pattern-generator.js';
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
import {
  FakeElement,
  createFakeSequenceTemplate,
} from './fake-dom.mjs';

const { LOOP_MODE, MODE, OPCODE, PATTERN_ENV_SHAPE, PATTERN_FLAG, PATTERN_KIND, WAVEFORM } = p;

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

const BENCH_INFO = Object.freeze({ ...INFO, max_amplitude_pct: 100 });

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
// Pure mapping/defaults
// ---------------------------------------------------------------------------

test('all seven looping quick presets map to valid normalized firmware PatternParams', () => {
  assert.deepEqual(
    [...FIRMWARE_QUICK_PATTERN_IDS],
    [
      QUICK_PATTERN_IDS.PULSE_BUZZ,
      QUICK_PATTERN_IDS.TWO_TONE_BEAT,
      QUICK_PATTERN_IDS.PING_TAP,
      QUICK_PATTERN_IDS.PULSE_TRAIN_THROB,
      QUICK_PATTERN_IDS.SLOW_THROB,
      QUICK_PATTERN_IDS.HEARTBEAT,
      QUICK_PATTERN_IDS.SWELL,
    ],
  );
  assert.equal(isFirmwareQuickPatternId(QUICK_PATTERN_IDS.MAX_AMP_TEST), false);
  for (const id of FIRMWARE_QUICK_PATTERN_IDS) {
    const params = resolveQuickPatternFirmwareParams(id, { deviceInfo: INFO });
    assert.equal(params.motor_mask, 0x07);
    assert.equal(params.waveform, WAVEFORM.PULSE);
    assert.equal(params.amplitude_pct, 10);
    assert.equal(params.ramp_ms, 50);
    assert.equal(params.phase_deg, 0);
    assert.equal(params.phase_spread_deg, 0);
    // Round-trips through the protocol codec and SET_PATTERN payload.
    const bytes = p.encodePatternParams(params, { maxFrequencyHz: INFO.max_frequency_hz });
    assert.equal(bytes.length, p.PATTERN_PARAMS_LEN);
    assert.deepEqual(
      p.decodePatternParams(bytes, { maxFrequencyHz: INFO.max_frequency_hz }),
      params,
    );
    assert.deepEqual(
      p.decodeCommandFrame(
        p.encodeCommandFrame(1, OPCODE.SET_PATTERN, { params }, {
          maxFrequencyHz: INFO.max_frequency_hz,
        }),
      ).args.params,
      params,
    );
  }

  const buzz = resolveQuickPatternFirmwareParams(QUICK_PATTERN_IDS.PULSE_BUZZ, {
    deviceInfo: INFO,
  });
  assert.equal(buzz.kind, PATTERN_KIND.SWELL);
  assert.equal(buzz.depth_pct, 0);
  assert.equal(buzz.frequency_a_hz, 65);
  assert.equal(buzz.rate_mhz, 2000);
  assert.equal(buzz.envelope_shape, PATTERN_ENV_SHAPE.SINE);

  const beat = resolveQuickPatternFirmwareParams(QUICK_PATTERN_IDS.TWO_TONE_BEAT, {
    deviceInfo: INFO,
  });
  assert.equal(beat.kind, PATTERN_KIND.BEAT);
  assert.equal(beat.frequency_a_hz, 50);
  assert.equal(beat.frequency_b_hz, 80);
  assert.equal(beat.rate_mhz, 0);
  assert.match(describeFirmwarePatternParams(beat), /simultaneous true beat Δ30 Hz/);

  const ping = resolveQuickPatternFirmwareParams(QUICK_PATTERN_IDS.PING_TAP, {
    deviceInfo: INFO,
  });
  assert.equal(ping.kind, PATTERN_KIND.PING);
  assert.equal(ping.flags, 0);
  assert.equal(ping.rate_mhz, 3333);
  assert.equal(ping.attack_ms, 5);
  assert.equal(ping.sustain_ms, 70);
  assert.equal(ping.decay_ms, 5);

  const throb = resolveQuickPatternFirmwareParams(
    QUICK_PATTERN_IDS.PULSE_TRAIN_THROB,
    { deviceInfo: INFO },
  );
  assert.equal(throb.kind, PATTERN_KIND.GATE);
  assert.equal(throb.rate_mhz, 8333);
  assert.equal(throb.duty_pct, 67);
  assert.equal(throb.attack_ms, 5);

  const slow = resolveQuickPatternFirmwareParams(QUICK_PATTERN_IDS.SLOW_THROB, {
    deviceInfo: INFO,
  });
  assert.equal(slow.kind, PATTERN_KIND.GATE);
  assert.equal(slow.rate_mhz, 2222);
  assert.equal(slow.duty_pct, 44);
  assert.equal(slow.attack_ms, 5);

  const heartbeat = resolveQuickPatternFirmwareParams(QUICK_PATTERN_IDS.HEARTBEAT, {
    deviceInfo: INFO,
  });
  assert.equal(heartbeat.kind, PATTERN_KIND.PING);
  assert.equal(heartbeat.flags, PATTERN_FLAG.DOUBLE_TAP);
  assert.equal(heartbeat.rate_mhz, 1818);
  assert.equal(heartbeat.attack_ms, 5);
  assert.equal(heartbeat.sustain_ms, 50);
  assert.equal(heartbeat.decay_ms, 5);

  const swell = resolveQuickPatternFirmwareParams(QUICK_PATTERN_IDS.SWELL, {
    deviceInfo: INFO,
  });
  assert.equal(swell.kind, PATTERN_KIND.SWELL);
  assert.equal(swell.rate_mhz, 625);
  assert.equal(swell.envelope_shape, PATTERN_ENV_SHAPE.TRIANGLE);
  assert.equal(swell.depth_pct, 80);
  assert.equal(swell.amplitude_pct, 10);
});

test('firmware mapping uses reported active_mask, rejects invalid/one-shot cases and enforces UI limits', () => {
  const single = resolveQuickPatternFirmwareParams(QUICK_PATTERN_IDS.PULSE_BUZZ, {
    deviceInfo: { ...INFO, active_mask: 0x05 },
  });
  assert.equal(single.motor_mask, 0x05);
  assert.throws(
    () =>
      resolveQuickPatternFirmwareParams(QUICK_PATTERN_IDS.PULSE_BUZZ, {
        deviceInfo: { ...INFO, active_mask: 0 },
      }),
    /no fitted motors/i,
  );
  assert.throws(
    () =>
      resolveQuickPatternFirmwareParams(QUICK_PATTERN_IDS.MAX_AMP_TEST, {
        deviceInfo: INFO,
      }),
    /one-shot|ONCE/i,
  );
  assert.throws(
    () =>
      resolveQuickPatternFirmwareParams(QUICK_PATTERN_IDS.TWO_TONE_BEAT, {
        deviceInfo: { ...INFO, max_frequency_hz: 60 },
      }),
    /invalid/i,
  );
  const custom = resolveQuickPatternFirmwareParams(QUICK_PATTERN_IDS.TWO_TONE_BEAT, {
    deviceInfo: INFO,
    override: {
      kind: PATTERN_KIND.BEAT,
      motor_mask: 0x07,
      waveform: WAVEFORM.PULSE,
      flags: 0,
      phase_deg: 0,
      phase_spread_deg: 0,
      frequency_a_hz: 40,
      frequency_b_hz: 55,
      rate_mhz: 0,
      envelope_shape: 0,
      duty_pct: 0,
      depth_pct: 0,
      amplitude_pct: 10,
      attack_ms: 0,
      sustain_ms: 0,
      decay_ms: 0,
      ramp_ms: 50,
    },
  });
  assert.equal(custom.frequency_a_hz, 40);
  assert.equal(custom.frequency_b_hz, 55);
  assert.match(describeFirmwarePatternParams(custom), /Δ15 Hz/);
  assert.throws(
    () =>
      normalizeFirmwarePatternEdit(
        { ...custom, frequency_a_hz: 250, frequency_b_hz: 300 },
        { deviceInfo: INFO },
      ),
    /frequency_b_hz/,
  );
});

// ---------------------------------------------------------------------------
// View model
// ---------------------------------------------------------------------------

test('view model derives truthful firmware-pattern banner, stop and probe/hint states', () => {
  const activePattern = resolveQuickPatternFirmwareParams(
    QUICK_PATTERN_IDS.HEARTBEAT,
    { deviceInfo: INFO },
  );
  const base = {
    connection: 'connected',
    deviceInfo: INFO,
    status: status({ mode: MODE.LIVE }),
    sequence: createInitialSequence(),
    sequenceUpload: createIdleUploadState(),
    patternSupport: 'supported',
    patternStatus: {
      active: 1,
      mode: MODE.LIVE,
      params: activePattern,
    },
  };
  const active = buildSequenceViewModel(base);
  assert.equal(active.firmwarePatternSupported, true);
  assert.equal(active.firmwarePatternActive, true);
  assert.equal(active.playing, false);
  assert.equal(active.playingBannerVisible, true);
  assert.equal(active.playingBannerText, FIRMWARE_PATTERN_BANNER_TEXT);
  assert.doesNotMatch(active.playingBannerText, /safe to close/i);
  assert.match(active.playingBannerText, /live lease/);
  assert.match(active.playingBannerText, /PATTERN_OFF/);
  assert.equal(active.canStopPattern, true);
  assert.match(active.patternStatusText, /Firmware pattern active/);
  assert.match(active.liveVsSequenceText, /firmware pattern/i);

  const sequencePlay = buildSequenceViewModel({
    ...base,
    status: status({ mode: MODE.SEQUENCE }),
  });
  assert.equal(sequencePlay.firmwarePatternActive, false);
  assert.equal(sequencePlay.playingBannerText.includes('safe to close this page'), true);

  const busy = buildSequenceViewModel({ ...base, patternBusy: true });
  assert.equal(busy.canStopPattern, false);
  assert.match(busy.quickPatternDisabledReason, /pattern command/i);

  const unsupported = buildSequenceViewModel({
    ...base,
    patternSupport: 'unsupported',
    patternStatus: inactivePattern(),
    status: status(),
  });
  assert.equal(unsupported.firmwarePatternSupported, false);
  assert.match(unsupported.patternStatusText, /sequence upload fallback/i);
  assert.equal(unsupported.canStopPattern, false);

  const pending = buildSequenceViewModel({
    ...base,
    patternSupport: 'unknown',
    patternStatus: inactivePattern(),
    status: status(),
  });
  assert.equal(pending.patternProbePending, true);
  assert.equal(pending.canRunQuickPattern, false);
  assert.match(pending.quickPatternDisabledReason, /Checking firmware pattern support/);

  const failed = buildSequenceViewModel({
    ...base,
    patternSupport: 'error',
    patternProbeError: { message: 'probe timeout' },
    patternStatus: inactivePattern(),
    status: status(),
  });
  assert.equal(failed.canRunQuickPattern, false);
  assert.match(failed.quickPatternDisabledReason, /probe failed.*probe timeout/i);
  // The sequence one-shot remains available even when pattern primitives failed to probe.
  assert.equal(failed.canRunMaxAmpTest, true);
});

// ---------------------------------------------------------------------------
// DOM helpers
// ---------------------------------------------------------------------------

function createQuickAppDocument(navigatorObj, { firmwareDialog = true } = {}) {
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
  for (const info of QUICK_PATTERN_INFO) {
    add(quickPatternButtonId(info.id), 'button', {
      type: 'button',
      'data-quick-pattern-action': info.id,
    });
    add(quickPatternCustomizeButtonId(info.id), 'button', {
      type: 'button',
      'data-quick-pattern-customize': info.id,
    });
    add(quickPatternDescriptionId(info.id), 'p', {
      'data-quick-pattern-description': info.id,
    });
  }
  add('sequence-quick-pattern-result', 'div', { hidden: '' });
  add('sequence-quick-pattern-result-text', 'p');
  add('sequence-quick-pattern-restore-button', 'button', { hidden: '' });
  add('sequence-quick-pattern-confirm-dialog', 'dialog', { hidden: '' });
  add('sequence-quick-pattern-confirm-title', 'h3');
  add('sequence-quick-pattern-confirm-text', 'p');
  add('sequence-quick-pattern-confirm-button', 'button');
  add('sequence-quick-pattern-confirm-cancel-button', 'button');

  if (firmwareDialog) {
    add('sequence-firmware-pattern-dialog', 'dialog', { hidden: '' });
    add('sequence-firmware-pattern-title', 'h3');
    add('sequence-firmware-pattern-close-button', 'button');
    add('sequence-firmware-pattern-cancel-button', 'button');
    add('sequence-firmware-pattern-apply-button', 'button');
    add('sequence-firmware-pattern-message', 'p');
    add('sequence-firmware-pattern-summary', 'p');
    add('sequence-firmware-pattern-motor-1', 'input', { type: 'checkbox', checked: '' });
    add('sequence-firmware-pattern-motor-2', 'input', { type: 'checkbox', checked: '' });
    add('sequence-firmware-pattern-motor-3', 'input', { type: 'checkbox', checked: '' });
    add('sequence-firmware-pattern-frequency-a', 'input', { type: 'number', value: '65' });
    add('sequence-firmware-pattern-frequency-b', 'input', { type: 'number', value: '0' });
    add('sequence-firmware-pattern-waveform', 'select', { value: '3' });
    add('sequence-firmware-pattern-amplitude', 'input', { type: 'number', value: '10' });
    add('sequence-firmware-pattern-phase', 'input', { type: 'number', value: '0' });
    add('sequence-firmware-pattern-phase-spread', 'input', { type: 'number', value: '0' });
    add('sequence-firmware-pattern-ramp', 'input', { type: 'number', value: '50' });
    add('sequence-firmware-pattern-rate', 'input', { type: 'number', value: '1000' });
    add('sequence-firmware-pattern-duty', 'input', { type: 'number', value: '50' });
    add('sequence-firmware-pattern-envelope-shape', 'select', { value: '0' });
    add('sequence-firmware-pattern-depth', 'input', { type: 'number', value: '0' });
    add('sequence-firmware-pattern-attack', 'input', { type: 'number', value: '5' });
    add('sequence-firmware-pattern-sustain', 'input', { type: 'number', value: '0' });
    add('sequence-firmware-pattern-decay', 'input', { type: 'number', value: '5' });
    add('sequence-firmware-pattern-double-tap', 'input', { type: 'checkbox' });
    for (const field of [
      'frequency-b',
      'rate',
      'duty',
      'envelope-shape',
      'depth',
      'attack',
      'sustain',
      'decay',
      'double-tap',
    ]) {
      add(`sequence-firmware-pattern-field-${field}`, 'div');
    }
  }

  // Generate pattern dialog (used for Customize… on unsupported firmware / max amp).
  add('sequence-generate-pattern-button', 'button');
  add('sequence-pattern-result', 'div', { hidden: '' });
  add('sequence-pattern-result-text', 'p');
  add('sequence-pattern-result-actions', 'div', { hidden: '' });
  add('sequence-pattern-remove-button', 'button', { hidden: '' });
  add('sequence-pattern-undo-button', 'button', { hidden: '' });
  add('sequence-pattern-dialog', 'dialog', { hidden: '' });
  add('sequence-pattern-close-button', 'button');
  add('sequence-pattern-cancel-button', 'button');
  add('sequence-pattern-insert-button', 'button');
  const patternTemplate = add('sequence-pattern-template', 'select', { value: 'two_tone' });
  for (const kind of Object.values(GENERATOR_PATTERN_KIND)) {
    const option = new FakeElement('option', { value: kind });
    patternTemplate.appendChild(option);
  }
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
  add('sequence-pattern-amplitude-field', 'label');
  add('sequence-pattern-amplitude', 'input', { type: 'number', value: '10' });
  add('sequence-pattern-phase', 'input', { type: 'number', value: '0' });
  add('sequence-pattern-ramp', 'input', { type: 'number', value: '50' });
  add('sequence-pattern-position', 'select', { value: '' });
  add('sequence-pattern-summary', 'p');
  add('sequence-pattern-warnings', 'p');
  add('sequence-pattern-preview-list', 'ol');
  add('sequence-pattern-message', 'p');
  add('sequence-pattern-amplitude-hint', 'p');

  const steps = add('sequence-steps', 'div');
  const template = createFakeSequenceTemplate();
  elements.set('sequence-step-template', template);
  const doc = {
    defaultView: {
      isSecureContext: true,
      navigator: navigatorObj,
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
  return { doc, elements, steps };
}

function makeFakePatternGatt({
  info = INFO,
  patternMode = 'supported',
  initialPattern = null,
  initialStatus = status(),
} = {}) {
  const commands = [];
  const state = {
    info,
    patternMode,
    patternStatus: initialPattern ?? inactivePattern(initialStatus.mode),
    status: initialStatus,
    active: { steps: [], loop_mode: LOOP_MODE.ONCE, loop_count: 0 },
    staging: [],
    failNextsetPattern: null,
    failNextPatternOff: null,
    failNextGetPatternAfterSet: null,
    delayOnceMs: {},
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
        case OPCODE.GET_PATTERN:
          if (state.patternMode === 'unknown-opcode') {
            sendResponse(p.ERR_UNKNOWN_OPCODE);
            return;
          }
          if (state.patternMode === 'not-ready') {
            sendResponse(p.ERR_NOT_READY);
            return;
          }
          if (state.patternMode === 'probe-error') {
            sendResponse(p.ERR_OUT_OF_RANGE);
            return;
          }
          if (state.failNextGetPatternAfterSet !== null) {
            const code = state.failNextGetPatternAfterSet;
            state.failNextGetPatternAfterSet = null;
            sendResponse(code);
            return;
          }
          sendResponse(p.ERR_OK, state.patternStatus);
          return;
        case OPCODE.SET_PATTERN: {
          if (state.patternMode !== 'supported') {
            sendResponse(p.ERR_UNKNOWN_OPCODE);
            return;
          }
          if (state.failNextsetPattern !== null) {
            const code = state.failNextsetPattern;
            state.failNextsetPattern = null;
            sendResponse(code);
            return;
          }
          const params = p.normalizePatternParams(command.args.params, {
            maxFrequencyHz: state.info.max_frequency_hz,
          });
          state.patternStatus = {
            active: 1,
            mode: MODE.LIVE,
            params,
          };
          state.status = {
            ...state.status,
            mode: MODE.LIVE,
            flags: state.status.flags | 0x01,
          };
          sendResponse(p.ERR_OK);
          return;
        }
        case OPCODE.PATTERN_OFF: {
          if (state.patternMode !== 'supported') {
            sendResponse(p.ERR_UNKNOWN_OPCODE);
            return;
          }
          if (state.failNextPatternOff !== null) {
            const code = state.failNextPatternOff;
            state.failNextPatternOff = null;
            sendResponse(code);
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
        }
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
  const emitNotificationPattern = (nextPattern) => {
    state.patternStatus = nextPattern;
  };
  return {
    commands,
    state,
    navigatorObj,
    notifyStatus,
    emitNotificationPattern,
  };
}

async function connectApp(fake, { firmwareDialog = true } = {}) {
  const { doc, elements } = createQuickAppDocument(fake.navigatorObj, {
    firmwareDialog,
  });
  const app = initApp(doc);
  elements.get('connect-button').dispatch('click');
  await waitUntil(
    () =>
      app.store.getState().connection === 'connected' &&
      app.store.getState().status !== null &&
      app.store.getState().deviceInfo !== null &&
      app.store.getState().patternSupport !== 'unknown',
    'connected and pattern-probed app',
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

// ---------------------------------------------------------------------------
// Editor DOM: firmware customize dialog, confirmation, stop callback
// ---------------------------------------------------------------------------

function makeEditorHarness(initial = {}) {
  const fake = makeFakePatternGatt();
  const { doc, elements } = createQuickAppDocument(fake.navigatorObj);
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
    quickPatternConfigs: {},
    presetLibrary: { busy: null, loading: false },
    ...initial,
  });
  const requests = [];
  const stopRequests = [];
  const editor = mountSequenceEditor({
    doc,
    store,
    onQuickPattern: (request) => {
      requests.push(request);
      return { ok: true, message: `confirmed ${request.name}` };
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
  };
}

test('supported Try loop sends one firmware request with normalized params and leaves sequence steps untouched', async () => {
  const sequence = createInitialSequence();
  const h = makeEditorHarness({ sequence });
  try {
    const before = h.store.getState().sequence;
    const result = await h.editor.tryQuickPattern(QUICK_PATTERN_IDS.TWO_TONE_BEAT);
    assert.equal(result.ok, true);
    assert.notEqual(h.elements.get('sequence-quick-pattern-confirm-dialog').open, true);
    assert.equal(h.requests.length, 1);
    const request = h.requests[0];
    assert.equal(request.firmwarePattern, true);
    assert.equal(request.id, QUICK_PATTERN_IDS.TWO_TONE_BEAT);
    assert.deepEqual(
      request.params,
      resolveQuickPatternFirmwareParams(QUICK_PATTERN_IDS.TWO_TONE_BEAT, {
        deviceInfo: INFO,
      }),
    );
    assert.deepEqual(h.store.getState().sequence, before);
    assert.equal(h.editor.getQuickPatternUndo(), null);
    assert.match(
      h.elements.get(quickPatternDescriptionId(QUICK_PATTERN_IDS.TWO_TONE_BEAT))
        .textContent,
      /true beat Δ30 Hz/,
    );
    assert.match(
      h.elements.get('sequence-quick-pattern-result-text').textContent,
      /confirmed Two-tone beat/,
    );
    assert.match(
      h.elements.get('sequence-quick-pattern-hint').textContent,
      /one SET_PATTERN/,
    );

    // Existing sequence steps still do not trigger replace confirmation on the firmware path.
    h.store.setState({
      sequence: generateQuickPattern(QUICK_PATTERN_IDS.PING_TAP, sequenceLimitsFromInfo(INFO)).sequence,
    });
    const requestCount = h.requests.length;
    await h.editor.tryQuickPattern(QUICK_PATTERN_IDS.PULSE_BUZZ);
    assert.equal(h.requests.length, requestCount + 1);
    assert.notEqual(h.elements.get('sequence-quick-pattern-confirm-dialog').open, true);
  } finally {
    h.unsubscribe();
  }
});

test('supported Try loop confirms preemption only when a sequence is playing and Stop pattern calls PATTERN_OFF callback', async () => {
  const activePattern = resolveQuickPatternFirmwareParams(
    QUICK_PATTERN_IDS.SWEEP ?? QUICK_PATTERN_IDS.SWELL,
    { deviceInfo: INFO },
  );
  const h = makeEditorHarness({
    status: status({ mode: MODE.SEQUENCE }),
    patternStatus: { active: 1, mode: MODE.LIVE, params: activePattern },
  });
  try {
    // A playing sequence needs confirmation; virtual pattern status is ignored in SEQUENCE mode.
    const pending = await h.editor.tryQuickPattern(QUICK_PATTERN_IDS.PULSE_BUZZ);
    assert.equal(pending.pending, true);
    assert.equal(h.elements.get('sequence-quick-pattern-confirm-dialog').hidden, false);
    assert.match(
      h.elements.get('sequence-quick-pattern-confirm-text').textContent,
      /SET_PATTERN.*preempt/i,
    );
    assert.match(
      h.elements.get('sequence-quick-pattern-confirm-text').textContent,
      /editor steps are left untouched/i,
    );
    assert.equal(
      h.elements.get('sequence-quick-pattern-confirm-button').textContent,
      'Preempt and start pattern',
    );
    h.editor.cancelQuickPattern();
    assert.equal(h.requests.length, 0);
    assert.equal(h.store.getState().sequence.steps.length, 0);

    const pending2 = await h.editor.tryQuickPattern(QUICK_PATTERN_IDS.PULSE_BUZZ);
    assert.equal(pending2.pending, true);
    h.editor.confirmQuickPattern();
    await Promise.resolve();
    assert.equal(h.requests.length, 1);
    assert.equal(h.requests[0].firmwarePattern, true);

    // Truthful banner for active firmware pattern and Stop pattern wiring.
    h.store.setState({
      status: status({ mode: MODE.LIVE }),
      patternStatus: { active: 1, mode: MODE.LIVE, params: activePattern },
    });
    assert.equal(h.elements.get('sequence-playing-banner').hidden, false);
    assert.equal(
      h.elements.get('sequence-playing-banner').textContent,
      FIRMWARE_PATTERN_BANNER_TEXT,
    );
    assert.doesNotMatch(
      h.elements.get('sequence-playing-banner').textContent,
      /safe to close this page/,
    );
    const stopButton = h.elements.get('sequence-pattern-stop-button');
    assert.equal(stopButton.hidden, false);
    assert.equal(stopButton.disabled, false);
    stopButton.dispatch('click');
    assert.equal(h.stopRequests.length, 1);
  } finally {
    h.unsubscribe();
  }
});

test('Customize… on supported firmware opens the per-kind PatternParams editor, validates, applies and updates Try loop', async () => {
  const h = makeEditorHarness();
  try {
    // Heartbeat -> PING double-tap prefill.
    h.editor.quickCustomizeButtons
      .get(QUICK_PATTERN_IDS.HEARTBEAT)
      .dispatch('click');
    const dialog = h.elements.get('sequence-firmware-pattern-dialog');
    assert.equal(dialog.hidden, false);
    assert.equal(h.elements.get('sequence-firmware-pattern-frequency-a').value, '65');
    assert.equal(h.elements.get('sequence-firmware-pattern-rate').value, '1818');
    assert.equal(h.elements.get('sequence-firmware-pattern-attack').value, '5');
    assert.equal(h.elements.get('sequence-firmware-pattern-sustain').value, '50');
    assert.equal(h.elements.get('sequence-firmware-pattern-decay').value, '5');
    assert.equal(h.elements.get('sequence-firmware-pattern-double-tap').checked, true);
    assert.equal(h.elements.get('sequence-firmware-pattern-field-sustain').hidden, false);
    assert.equal(h.elements.get('sequence-firmware-pattern-field-duty').hidden, true);

    // Invalid period/double-tap constraint disables Apply and shows a plain message.
    const rate = h.elements.get('sequence-firmware-pattern-rate');
    rate.value = '20000'; // 50 ms period; double tap trigger is 25 ms, burst is 60 ms
    rate.dispatch('change');
    assert.equal(h.elements.get('sequence-firmware-pattern-apply-button').disabled, true);
    assert.match(
      h.elements.get('sequence-firmware-pattern-message').textContent,
      /fit within its repeat period/i,
    );
    assert.equal(h.editor.applyFirmwarePatternDialog(), null);
    assert.equal(h.store.getState().quickPatternConfigs.heartbeat, undefined);

    // Valid edit applies and Try loop sends the edited params.
    rate.value = '5000'; // 200 ms period
    rate.dispatch('change');
    assert.equal(h.editor.getFirmwarePatternPreview().valid, true);
    const applied = h.editor.applyFirmwarePatternDialog();
    assert.equal(applied.rate_mhz, 5000);
    assert.equal(dialog.hidden, true);
    assert.deepEqual(
      h.store.getState().quickPatternConfigs[QUICK_PATTERN_IDS.HEARTBEAT],
      applied,
    );
    assert.match(
      h.elements.get(quickPatternDescriptionId(QUICK_PATTERN_IDS.HEARTBEAT))
        .textContent,
      /5000 mHz/,
    );
    await h.editor.tryQuickPattern(QUICK_PATTERN_IDS.HEARTBEAT);
    assert.equal(h.requests.at(-1).firmwarePattern, true);
    assert.equal(h.requests.at(-1).params.rate_mhz, 5000);

    // Two-tone beat has frequency B + beat difference; Swell has shape/depth.
    h.editor.quickCustomizeButtons
      .get(QUICK_PATTERN_IDS.TWO_TONE_BEAT)
      .dispatch('click');
    assert.equal(h.elements.get('sequence-firmware-pattern-field-frequency-b').hidden, false);
    assert.equal(h.elements.get('sequence-firmware-pattern-field-rate').hidden, true);
    assert.equal(h.elements.get('sequence-firmware-pattern-frequency-b').value, '80');
    assert.match(
      h.elements.get('sequence-firmware-pattern-summary').textContent,
      /Δ30 Hz/,
    );
    // Equal A/B frequencies are invalid.
    const freqA = h.elements.get('sequence-firmware-pattern-frequency-a');
    freqA.value = '80';
    freqA.dispatch('change');
    assert.equal(h.elements.get('sequence-firmware-pattern-apply-button').disabled, true);
    assert.match(
      h.elements.get('sequence-firmware-pattern-message').textContent,
      /differ/i,
    );
    h.editor.closeFirmwarePatternDialog();

    h.editor.quickCustomizeButtons.get(QUICK_PATTERN_IDS.SWELL).dispatch('click');
    assert.equal(h.elements.get('sequence-firmware-pattern-rate').value, '625');
    assert.equal(h.elements.get('sequence-firmware-pattern-envelope-shape').value, '1');
    assert.equal(h.elements.get('sequence-firmware-pattern-depth').value, '80');
    assert.equal(h.elements.get('sequence-firmware-pattern-field-depth').hidden, false);
    h.editor.closeFirmwarePatternDialog();

    h.editor.quickCustomizeButtons
      .get(QUICK_PATTERN_IDS.PULSE_TRAIN_THROB)
      .dispatch('click');
    assert.equal(h.elements.get('sequence-firmware-pattern-rate').value, '8333');
    assert.equal(h.elements.get('sequence-firmware-pattern-duty').value, '67');
    assert.equal(h.elements.get('sequence-firmware-pattern-attack').value, '5');
    assert.equal(h.elements.get('sequence-firmware-pattern-field-duty').hidden, false);
    h.editor.closeFirmwarePatternDialog();

    // Max amplitude test still uses the existing sequence Generate-pattern prefill (ONCE).
    h.editor.quickCustomizeButtons
      .get(QUICK_PATTERN_IDS.MAX_AMP_TEST)
      .dispatch('click');
    assert.equal(h.elements.get('sequence-pattern-dialog').hidden, false);
    assert.equal(h.elements.get('sequence-firmware-pattern-dialog').hidden, true);
    assert.equal(
      h.elements.get('sequence-pattern-template').value,
      GENERATOR_PATTERN_KIND.PULSE_TRAIN,
    );
    assert.equal(h.elements.get('sequence-pattern-pulse-on-ms').value, '1000');
    assert.equal(h.elements.get('sequence-pattern-amplitude').value, '10');
  } finally {
    h.unsubscribe();
  }
});

test('unsupported firmware keeps the sequence Customize dialog and upload fallback', async () => {
  const h = makeEditorHarness({ patternSupport: 'unsupported' });
  try {
    assert.equal(
      h.elements.get(quickPatternDescriptionId(QUICK_PATTERN_IDS.TWO_TONE_BEAT))
        .textContent,
      QUICK_PATTERN_INFO.find((e) => e.id === QUICK_PATTERN_IDS.TWO_TONE_BEAT)
        .description,
    );
    h.editor.quickCustomizeButtons
      .get(QUICK_PATTERN_IDS.TWO_TONE_BEAT)
      .dispatch('click');
    assert.equal(h.elements.get('sequence-pattern-dialog').hidden, false);
    assert.equal(h.elements.get('sequence-firmware-pattern-dialog').hidden, true);
    assert.match(
      h.editor.quickCustomizeButtons.get(QUICK_PATTERN_IDS.TWO_TONE_BEAT).title,
      /prefilled with the exact/,
    );
  } finally {
    h.unsubscribe();
  }

  const pending = makeEditorHarness({ patternSupport: 'unknown' });
  try {
    const customize = pending.editor.quickCustomizeButtons.get(
      QUICK_PATTERN_IDS.TWO_TONE_BEAT,
    );
    assert.equal(customize.disabled, true);
    assert.match(customize.title, /Checking firmware pattern support/);
    assert.equal(
      pending.editor.customizeQuickPattern(QUICK_PATTERN_IDS.TWO_TONE_BEAT),
      null,
    );
    assert.equal(
      pending.elements.get('sequence-pattern-dialog').hidden,
      true,
    );
  } finally {
    pending.unsubscribe();
  }
});

// ---------------------------------------------------------------------------
// App end-to-end
// ---------------------------------------------------------------------------

test('initApp probes GET_PATTERN on connect, treats ERR_UNKNOWN_OPCODE as unsupported fallback and never sends pattern opcodes', async () => {
  const fake = makeFakePatternGatt({ patternMode: 'unknown-opcode' });
  const { app, elements } = await connectApp(fake);
  try {
    const probe = fake.commands.find(
      (command) => command.opcode === OPCODE.GET_PATTERN,
    );
    assert.ok(probe, 'GET_PATTERN probe sent on connect');
    assert.equal(app.store.getState().patternSupport, 'unsupported');
    assert.equal(app.store.getState().error, null);
    assert.match(
      elements.get('sequence-firmware-pattern-status').textContent,
      /sequence upload fallback/i,
    );

    const start = fake.commands.length;
    elements
      .get(quickPatternButtonId(QUICK_PATTERN_IDS.PULSE_BUZZ))
      .dispatch('click');
    await waitUntil(
      () =>
        app.store.getState().status.mode === MODE.SEQUENCE &&
        app.store.getState().sequenceUpload.message.includes('is running'),
      'fallback sequence upload started',
    );
    const issued = opcodesSince(fake, start);
    assert.deepEqual(issued, [
      OPCODE.SEQ_CLEAR,
      OPCODE.SEQ_APPEND,
      OPCODE.SEQ_COMMIT,
      OPCODE.SEQ_START,
      OPCODE.GET_STATUS,
    ]);
    assert.equal(issued.includes(OPCODE.SET_PATTERN), false);
    assert.equal(issued.includes(OPCODE.PATTERN_OFF), false);
    assert.match(
      elements.get('sequence-playing-banner').textContent,
      /safe to close this page/,
    );
    assert.equal(fake.state.active.loop_mode, LOOP_MODE.FOREVER);
  } finally {
    await cleanupApp(app);
  }
});

test('initApp each looping quick preset on supported firmware sends exactly one SET_PATTERN (no sequence upload) and Stop pattern sends PATTERN_OFF', async () => {
  const fake = makeFakePatternGatt({ info: INFO });
  const { app, elements } = await connectApp(fake);
  try {
    assert.equal(app.store.getState().patternSupport, 'supported');
    assert.equal(app.store.getState().status.mode, MODE.IDLE);
    const originalSequence = app.store.getState().sequence;

    const expectedKinds = {
      [QUICK_PATTERN_IDS.PULSE_BUZZ]: PATTERN_KIND.SWELL,
      [QUICK_PATTERN_IDS.TWO_TONE_BEAT]: PATTERN_KIND.BEAT,
      [QUICK_PATTERN_IDS.PING_TAP]: PATTERN_KIND.PING,
      [QUICK_PATTERN_IDS.PULSE_TRAIN_THROB]: PATTERN_KIND.GATE,
      [QUICK_PATTERN_IDS.SLOW_THROB]: PATTERN_KIND.GATE,
      [QUICK_PATTERN_IDS.HEARTBEAT]: PATTERN_KIND.PING,
      [QUICK_PATTERN_IDS.SWELL]: PATTERN_KIND.SWELL,
    };

    for (const id of FIRMWARE_QUICK_PATTERN_IDS) {
      const start = fake.commands.length;
      elements.get(quickPatternButtonId(id)).dispatch('click');
      await waitUntil(
        () =>
          app.store.getState().patternStatus.active === 1 &&
          app.store.getState().patternStatus.params?.kind === expectedKinds[id] &&
          app.store.getState().patternBusy === false &&
          app.store.getState().status.mode === MODE.LIVE,
        `firmware pattern ${id} confirmed active`,
      );
      const issued = opcodesSince(fake, start);
      assert.deepEqual(
        issued.slice(0, 3),
        [OPCODE.SET_PATTERN, OPCODE.GET_PATTERN, OPCODE.GET_STATUS],
        `${id} command sequence`,
      );
      for (const forbidden of [
        OPCODE.SEQ_CLEAR,
        OPCODE.SEQ_APPEND,
        OPCODE.SEQ_COMMIT,
        OPCODE.SEQ_START,
      ]) {
        assert.equal(
          issued.includes(forbidden),
          false,
          `${id} must not send sequence opcode ${forbidden}`,
        );
      }
      const setPattern = fake.commands.slice(start).find(
        (command) => command.opcode === OPCODE.SET_PATTERN,
      );
      assert.ok(setPattern, `${id} SET_PATTERN sent`);
      const expected = resolveQuickPatternFirmwareParams(id, {
        deviceInfo: INFO,
      });
      assert.deepEqual(setPattern.args.params, expected);
      assert.deepEqual(
        app.store.getState().patternStatus.params,
        expected,
      );
      assert.deepEqual(app.store.getState().sequence, originalSequence);
      assert.equal(app.store.getState().error, null);
      const banner = elements.get('sequence-playing-banner');
      assert.equal(banner.hidden, false);
      assert.equal(banner.textContent, FIRMWARE_PATTERN_BANNER_TEXT);
      assert.doesNotMatch(banner.textContent, /safe to close this page/);
      assert.equal(elements.get('sequence-pattern-stop-button').hidden, false);
      assert.equal(elements.get('sequence-pattern-stop-button').disabled, false);
      assert.equal(elements.get('sequence-stop-button').disabled, true);
    }

    const stopStart = fake.commands.length;
    elements.get('sequence-pattern-stop-button').dispatch('click');
    await waitUntil(
      () =>
        app.store.getState().patternStatus.active === 0 &&
        app.store.getState().patternBusy === false &&
        app.store.getState().status.mode === MODE.IDLE,
      'PATTERN_OFF stop confirmed inactive',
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

test('supported firmware confirms preemption while a sequence plays, then SET_PATTERN preempts without sequence upload', async () => {
  const fake = makeFakePatternGatt({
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
    const start = fake.commands.length;
    elements
      .get(quickPatternButtonId(QUICK_PATTERN_IDS.PULSE_TRAIN_THROB))
      .dispatch('click');
    const dialog = elements.get('sequence-quick-pattern-confirm-dialog');
    assert.equal(dialog.open, true);
    assert.match(
      elements.get('sequence-quick-pattern-confirm-text').textContent,
      /SET_PATTERN.*preempt/i,
    );
    assert.equal(
      elements.get('sequence-quick-pattern-confirm-button').textContent,
      'Preempt and start pattern',
    );
    elements
      .get('sequence-quick-pattern-confirm-cancel-button')
      .dispatch('click');
    assert.equal(dialog.open, false);
    assert.equal(opcodesSince(fake, start).length, 0);

    elements
      .get(quickPatternButtonId(QUICK_PATTERN_IDS.PULSE_TRAIN_THROB))
      .dispatch('click');
    elements.get('sequence-quick-pattern-confirm-button').dispatch('click');
    await waitUntil(
      () =>
        app.store.getState().patternStatus.active === 1 &&
        app.store.getState().status.mode === MODE.LIVE &&
        app.store.getState().patternBusy === false,
      'preempting pattern active',
    );
    const issued = opcodesSince(fake, start);
    assert.deepEqual(issued, [
      OPCODE.SET_PATTERN,
      OPCODE.GET_PATTERN,
      OPCODE.GET_STATUS,
    ]);
    assert.equal(issued.includes(OPCODE.SEQ_STOP), false);
    assert.equal(fake.state.active.steps.length, 1, 'sequence table preserved');
    assert.equal(app.store.getState().sequence.steps.length, 0);
    assert.doesNotMatch(
      elements.get('sequence-playing-banner').textContent,
      /safe to close this page/,
    );
  } finally {
    await cleanupApp(app);
  }
});

test('supported firmware tracks STATUS notifications and clears stale active pattern when GET_PATTERN reports inactive', async () => {
  const fake = makeFakePatternGatt({ info: INFO });
  const { app, elements } = await connectApp(fake);
  try {
    elements
      .get(quickPatternButtonId(QUICK_PATTERN_IDS.PULSE_BUZZ))
      .dispatch('click');
    await waitUntil(
      () => app.store.getState().patternStatus.active === 1,
      'pattern active',
    );
    // Device reports a non-LIVE mode: banner clears immediately even before any query.
    fake.notifyStatus(status({ mode: MODE.IDLE }));
    await waitUntil(
      () => app.store.getState().patternStatus.active === 0,
      'pattern cleared by non-live STATUS',
    );
    assert.equal(elements.get('sequence-playing-banner').hidden, true);

    // Re-activate, then a LIVE STATUS notification triggers GET_PATTERN; fake reports inactive.
    elements
      .get(quickPatternButtonId(QUICK_PATTERN_IDS.PULSE_BUZZ))
      .dispatch('click');
    await waitUntil(
      () => app.store.getState().patternStatus.active === 1,
      'pattern active again',
    );
    const beforeNotify = fake.commands.length;
    fake.state.patternStatus = inactivePattern(MODE.LIVE);
    fake.notifyStatus(status({ mode: MODE.LIVE }));
    await waitUntil(
      () =>
        app.store.getState().patternStatus.active === 0 &&
        fake.commands
          .slice(beforeNotify)
          .some((command) => command.opcode === OPCODE.GET_PATTERN),
      'LIVE STATUS notification refreshed GET_PATTERN',
    );
    assert.equal(elements.get('sequence-playing-banner').hidden, true);

    // If the notification-triggered GET_PATTERN refresh fails, surface the
    // mapped error and stop claiming the old pattern is active.
    elements
      .get(quickPatternButtonId(QUICK_PATTERN_IDS.PULSE_BUZZ))
      .dispatch('click');
    await waitUntil(
      () => app.store.getState().patternStatus.active === 1,
      'pattern active before failed notification refresh',
    );
    fake.state.failNextGetPatternAfterSet = p.ERR_OUT_OF_RANGE;
    fake.notifyStatus(status({ mode: MODE.LIVE }));
    await waitUntil(
      () =>
        app.store.getState().patternStatus.active === 0 &&
        app.store.getState().error &&
        app.store.getState().error.code === p.ERR_OUT_OF_RANGE,
      'failed background pattern refresh surfaced',
    );
    assert.equal(elements.get('sequence-playing-banner').hidden, true);
    assert.match(
      app.store.getState().patternNotice,
      /not confirmed active/i,
    );
  } finally {
    await cleanupApp(app);
  }
});

test('supported firmware surfaces SET_PATTERN rejection, timeout, disconnect and probe failure truthfully without claiming running', async () => {
  // Device rejection.
  {
    const fake = makeFakePatternGatt();
    const { app, elements } = await connectApp(fake);
    try {
      fake.state.failNextsetPattern = p.ERR_OUT_OF_RANGE;
      const start = fake.commands.length;
      elements
        .get(quickPatternButtonId(QUICK_PATTERN_IDS.TWO_TONE_BEAT))
        .dispatch('click');
      await waitUntil(
        () =>
          app.store.getState().error &&
          app.store.getState().error.code === p.ERR_OUT_OF_RANGE &&
          app.store.getState().patternBusy === false,
        'SET_PATTERN rejection surfaced',
      );
      assert.equal(app.store.getState().patternStatus.active, 0);
      assert.equal(elements.get('sequence-playing-banner').hidden, true);
      assert.match(
        app.store.getState().patternNotice,
        /not confirmed running/i,
      );
      assert.equal(app.store.getState().sequence.steps.length, 0);
      assert.equal(
        opcodesSince(fake, start).includes(OPCODE.SEQ_APPEND),
        false,
      );
    } finally {
      await cleanupApp(app);
    }
  }

  // GET_PATTERN verification failure after ACK must not leave a different
  // previously active pattern displayed as if the replacement had not applied.
  {
    const fake = makeFakePatternGatt();
    const { app, elements } = await connectApp(fake);
    try {
      elements
        .get(quickPatternButtonId(QUICK_PATTERN_IDS.PULSE_BUZZ))
        .dispatch('click');
      await waitUntil(
        () =>
          app.store.getState().patternStatus.active === 1 &&
          app.store.getState().patternBusy === false,
        'old pattern active before replacement',
      );
      fake.state.failNextGetPatternAfterSet = p.ERR_OUT_OF_RANGE;
      elements
        .get(quickPatternButtonId(QUICK_PATTERN_IDS.SWELL))
        .dispatch('click');
      await waitUntil(
        () =>
          app.store.getState().error &&
          app.store.getState().patternBusy === false,
        'GET_PATTERN verification error surfaced',
      );
      assert.equal(app.store.getState().patternStatus.active, 0);
      assert.equal(elements.get('sequence-playing-banner').hidden, true);
      assert.match(app.store.getState().patternNotice, /not confirmed running/i);
    } finally {
      await cleanupApp(app);
    }
  }

  // PATTERN_OFF acknowledged but verification GET_PATTERN failure clears the
  // stale active display instead of keeping Stop/banner based on old state.
  {
    const fake = makeFakePatternGatt();
    const { app, elements } = await connectApp(fake);
    try {
      elements
        .get(quickPatternButtonId(QUICK_PATTERN_IDS.PULSE_BUZZ))
        .dispatch('click');
      await waitUntil(
        () =>
          app.store.getState().patternStatus.active === 1 &&
          app.store.getState().patternBusy === false,
        'pattern active before stop verification failure',
      );
      fake.state.failNextGetPatternAfterSet = p.ERR_OUT_OF_RANGE;
      elements.get('sequence-pattern-stop-button').dispatch('click');
      await waitUntil(
        () =>
          app.store.getState().error &&
          app.store.getState().patternBusy === false,
        'stop GET_PATTERN verification error surfaced',
      );
      assert.equal(app.store.getState().patternStatus.active, 0);
      assert.equal(elements.get('sequence-playing-banner').hidden, true);
      assert.match(app.store.getState().patternNotice, /not confirmed/i);
    } finally {
      await cleanupApp(app);
    }
  }

  // SET_PATTERN timeout (response delayed beyond 1000 ms).
  {
    const fake = makeFakePatternGatt();
    const { app, elements } = await connectApp(fake);
    try {
      fake.state.delayOnceMs[OPCODE.SET_PATTERN] = 1150;
      elements
        .get(quickPatternButtonId(QUICK_PATTERN_IDS.PING_TAP))
        .dispatch('click');
      await waitUntil(
        () =>
          app.store.getState().error &&
          app.store.getState().error.kind === 'timeout' &&
          app.store.getState().patternBusy === false,
        'SET_PATTERN timeout surfaced',
        3500,
      );
      assert.equal(app.store.getState().patternStatus.active, 0);
      assert.equal(elements.get('sequence-playing-banner').hidden, true);
      assert.match(app.store.getState().patternNotice, /not confirmed running/i);
    } finally {
      await cleanupApp(app);
    }
  }

  // Disconnect during SET_PATTERN clears pattern state and makes no running claim.
  {
    const fake = makeFakePatternGatt();
    const { app, elements } = await connectApp(fake);
    try {
      fake.state.delayOnceMs[OPCODE.SET_PATTERN] = 60;
      elements
        .get(quickPatternButtonId(QUICK_PATTERN_IDS.SLOW_THROB))
        .dispatch('click');
      await waitUntil(
        () =>
          fake.commands.some((command) => command.opcode === OPCODE.SET_PATTERN),
        'SET_PATTERN sent before disconnect',
      );
      elements.get('disconnect-button').dispatch('click');
      await waitUntil(
        () =>
          app.store.getState().connection === 'disconnected' &&
          app.store.getState().patternBusy === false,
        'disconnected during SET_PATTERN',
      );
      assert.equal(app.store.getState().patternStatus.active, 0);
      assert.equal(app.store.getState().patternSupport, 'unknown');
      assert.equal(elements.get('sequence-playing-banner').hidden, true);
      assert.equal(app.store.getState().status, null);
      await sleepMs(80);
      assert.equal(app.store.getState().patternStatus.active, 0);
    } finally {
      await cleanupApp(app);
    }
  }

  // Feature detection failure (non-unknown-opcode error) surfaces plainly and disables firmware quick patterns.
  {
    const fake = makeFakePatternGatt({ patternMode: 'probe-error' });
    const { doc, elements } = createQuickAppDocument(fake.navigatorObj);
    const app = initApp(doc);
    try {
      elements.get('connect-button').dispatch('click');
      await waitUntil(
        () =>
          app.store.getState().connection === 'connected' &&
          app.store.getState().patternSupport === 'error',
        'probe failure state',
      );
      assert.equal(app.store.getState().error.code, p.ERR_OUT_OF_RANGE);
      assert.match(
        app.store.getState().patternNotice,
        /probe failed/i,
      );
      assert.match(
        elements.get('sequence-quick-pattern-hint').textContent,
        /probe failed|unavailable/i,
      );
      assert.equal(
        elements.get(quickPatternButtonId(QUICK_PATTERN_IDS.PULSE_BUZZ)).disabled,
        true,
      );
      // Max amplitude one-shot sequence remains available with a reported ceiling.
      assert.equal(
        elements.get(quickPatternButtonId(QUICK_PATTERN_IDS.MAX_AMP_TEST)).disabled,
        false,
      );
      const start = fake.commands.length;
      elements
        .get(quickPatternButtonId(QUICK_PATTERN_IDS.PULSE_BUZZ))
        .dispatch('click');
      assert.equal(opcodesSince(fake, start).length, 0);
    } finally {
      await cleanupApp(app);
    }
  }
});

test('supported firmware reconnect clears pattern state without resuming, and max amplitude test stays an ONCE sequence', async () => {
  const fake = makeFakePatternGatt({ info: BENCH_INFO });
  const { app, elements } = await connectApp(fake);
  try {
    elements
      .get(quickPatternButtonId(QUICK_PATTERN_IDS.TWO_TONE_BEAT))
      .dispatch('click');
    await waitUntil(
      () => app.store.getState().patternStatus.active === 1,
      'pattern active before reconnect',
    );

    // Max amplitude test still uses ONCE sequence upload even on pattern-capable firmware.
    const startMax = fake.commands.length;
    elements
      .get(quickPatternButtonId(QUICK_PATTERN_IDS.MAX_AMP_TEST))
      .dispatch('click');
    assert.equal(
      elements.get('sequence-quick-pattern-confirm-dialog').open,
      true,
    );
    assert.match(
      elements.get('sequence-quick-pattern-confirm-text').textContent,
      /device ceiling 100%/,
    );
    elements
      .get('sequence-quick-pattern-confirm-button')
      .dispatch('click');
    await waitUntil(
      () =>
        app.store.getState().status.mode === MODE.SEQUENCE &&
        app.store.getState().sequenceUpload.message.includes('one-shot is running'),
      'max amplitude ONCE sequence running',
    );
    const maxIssued = opcodesSince(fake, startMax);
    assert.ok(maxIssued.includes(OPCODE.SEQ_CLEAR));
    assert.ok(maxIssued.includes(OPCODE.SEQ_APPEND));
    assert.ok(maxIssued.includes(OPCODE.SEQ_COMMIT));
    assert.ok(maxIssued.includes(OPCODE.SEQ_START));
    assert.equal(maxIssued.includes(OPCODE.SET_PATTERN), false);
    assert.equal(fake.state.active.loop_mode, LOOP_MODE.ONCE);
    assert.equal(fake.state.active.steps.length, 1);
    assert.equal(fake.state.active.steps[0].motors[0].amplitude_pct, 100);
    assert.equal(app.store.getState().patternStatus.active, 0);

    // Reconnect resets pattern state/support and does not resume or resend SET_PATTERN.
    fake.state.patternStatus = inactivePattern(MODE.IDLE);
    fake.state.status = status({ mode: MODE.IDLE });
    elements.get('disconnect-button').dispatch('click');
    await waitUntil(
      () => app.store.getState().connection === 'disconnected',
      'disconnected',
    );
    assert.equal(app.store.getState().patternStatus.active, 0);
    assert.equal(app.store.getState().patternSupport, 'unknown');
    assert.equal(app.store.getState().patternNotice, '');
    assert.equal(elements.get('sequence-playing-banner').hidden, true);

    const beforeReconnect = fake.commands.length;
    elements.get('connect-button').dispatch('click');
    await waitUntil(
      () =>
        app.store.getState().connection === 'connected' &&
        app.store.getState().patternSupport === 'supported',
      'reconnected and probed inactive',
    );
    const reconnectIssued = opcodesSince(fake, beforeReconnect);
    assert.ok(reconnectIssued.includes(OPCODE.GET_PATTERN));
    assert.equal(reconnectIssued.includes(OPCODE.SET_PATTERN), false);
    assert.equal(app.store.getState().patternStatus.active, 0);
    assert.equal(app.store.getState().status.mode, MODE.IDLE);
    assert.equal(elements.get('sequence-playing-banner').hidden, true);
  } finally {
    await cleanupApp(app);
  }
});

test('supported firmware keeps the existing lease heartbeat running while a pattern is active', async () => {
  const fake = makeFakePatternGatt({
    info: { ...INFO, lease_timeout_ms: 300 },
  });
  const { app, elements } = await connectApp(fake);
  try {
    elements
      .get(quickPatternButtonId(QUICK_PATTERN_IDS.PULSE_BUZZ))
      .dispatch('click');
    await waitUntil(
      () =>
        app.store.getState().patternStatus.active === 1 &&
        app.store.getState().patternBusy === false,
      'pattern active before heartbeat check',
    );
    assert.equal(app.getSession().transport.heartbeatActive, true);
    const start = fake.commands.length;
    await waitUntil(
      () =>
        fake.commands
          .slice(start)
          .some((command) => command.opcode === OPCODE.PING),
      'heartbeat PING while pattern active',
      1500,
    );
    assert.equal(app.store.getState().patternStatus.active, 1);
    assert.equal(elements.get('sequence-playing-banner').hidden, false);
  } finally {
    await cleanupApp(app);
  }
});
