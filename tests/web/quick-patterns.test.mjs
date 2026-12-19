import test from 'node:test';
import assert from 'node:assert/strict';

import * as p from '../../web/js/protocol.js';
import {
  QUICK_PATTERN_ACTION_LABEL,
  QUICK_PATTERN_CONFIGS,
  QUICK_PATTERN_IDS,
  QUICK_PATTERN_INFO,
  QuickPatternError,
  generateQuickPattern,
  generateQuickPatternSequence,
  getQuickPatternInfo,
} from '../../web/js/quick-patterns.js';
import {
  addSequenceStep,
  cloneSequence,
  createInitialSequence,
  sequenceLimitsFromInfo,
  validateSequence,
} from '../../web/js/sequence-model.js';
import {
  buildSequenceViewModel,
  createIdleUploadState,
} from '../../web/js/sequence-device.js';
import { mountSequenceEditor, quickPatternButtonId } from '../../web/js/sequence-editor.js';
import { initApp } from '../../web/js/app.js';
import { createStore } from '../../web/js/store.js';
import { createInitialMotors } from '../../web/js/motor-controls.js';
import { FakeElement, createFakeSequenceTemplate } from './fake-dom.mjs';

const { LOOP_MODE, MODE, OPCODE, WAVEFORM } = p;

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

const LIMITS = sequenceLimitsFromInfo(INFO);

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

function makeSequence(stepCount) {
  let sequence = createInitialSequence();
  for (let index = 0; index < stepCount; index += 1) {
    sequence = addSequenceStep(sequence, LIMITS);
  }
  return sequence;
}

// ---------------------------------------------------------------------------
// Pure preset generation and validation
// ---------------------------------------------------------------------------

test('quick pattern presets cover the five required loops and validate through the protocol codec', () => {
  assert.equal(QUICK_PATTERN_INFO.length, 5);
  assert.deepEqual(
    QUICK_PATTERN_INFO.map((entry) => entry.id),
    [
      QUICK_PATTERN_IDS.PULSE_BUZZ,
      QUICK_PATTERN_IDS.TWO_TONE_BEAT,
      QUICK_PATTERN_IDS.PING_TAP,
      QUICK_PATTERN_IDS.PULSE_TRAIN_THROB,
      QUICK_PATTERN_IDS.SWELL,
    ],
  );
  assert.deepEqual(
    QUICK_PATTERN_INFO.map((entry) => entry.name),
    ['Pulse buzz', 'Two-tone beat', 'Ping / tap', 'Pulse train / throb', 'Swell'],
  );
  for (const info of QUICK_PATTERN_INFO) {
    assert.equal(info.actionLabel, 'Try loop');
    assert.equal(info.actionLabel, QUICK_PATTERN_ACTION_LABEL);
    assert.ok(info.description.length > 10);
    assert.deepEqual(getQuickPatternInfo(info.id), info);
  }

  for (const info of QUICK_PATTERN_INFO) {
    const generated = generateQuickPattern(info.id, LIMITS);
    assert.equal(generated.id, info.id);
    assert.equal(generated.name, info.name);
    assert.equal(generated.sequence.loop_mode, LOOP_MODE.FOREVER);
    assert.equal(generated.sequence.loop_count, 0);
    assert.ok(generated.stepCount >= 1 && generated.stepCount <= 128);
    assert.equal(generated.steps.length, generated.stepCount);
    const validation = validateSequence(generated.sequence, LIMITS);
    assert.equal(validation.valid, true, JSON.stringify(validation.errors));
    assert.deepEqual(validation.normalized, generated.sequence);
    assert.deepEqual(generateQuickPatternSequence(info.id, LIMITS), generated.sequence);

    for (const step of generated.steps) {
      assert.ok(step.duration_ms >= 1 && step.duration_ms <= 65535);
      assert.equal(step.motors.length, 3);
      for (const m of step.motors) {
        assert.equal(m.ramp_ms, 50);
        assert.equal(m.phase_deg, 0);
        if (m.waveform === WAVEFORM.OFF) {
          assert.equal(m.frequency_hz, 0);
          assert.equal(m.amplitude_pct, 0);
        } else {
          assert.equal(m.waveform, WAVEFORM.PULSE);
          assert.ok(m.frequency_hz >= 20 && m.frequency_hz <= 250);
          assert.ok(m.amplitude_pct >= 1 && m.amplitude_pct <= 10);
        }
      }
      const encoded = p.encodeSequenceStep(step, {
        maxFrequencyHz: INFO.max_frequency_hz,
      });
      assert.equal(encoded.length, p.SEQUENCE_STEP_LEN);
      const decoded = p.decodeSequenceStep(encoded, {
        maxFrequencyHz: INFO.max_frequency_hz,
      });
      assert.deepEqual(decoded, step);
    }
  }
});

test('quick pattern configs produce the exact expected steps, durations, frequencies and envelope', () => {
  const pulseBuzz = generateQuickPattern(QUICK_PATTERN_IDS.PULSE_BUZZ, LIMITS);
  assert.equal(pulseBuzz.stepCount, 1);
  assert.equal(pulseBuzz.totalDurationMs, 500);
  assert.equal(pulseBuzz.steps[0].duration_ms, 500);
  for (const m of pulseBuzz.steps[0].motors) {
    assert.equal(m.waveform, WAVEFORM.PULSE);
    assert.equal(m.frequency_hz, 65);
    assert.equal(m.amplitude_pct, 10);
    assert.equal(m.ramp_ms, 50);
  }

  const twoTone = generateQuickPattern(QUICK_PATTERN_IDS.TWO_TONE_BEAT, LIMITS);
  assert.equal(twoTone.stepCount, 20);
  assert.equal(twoTone.totalDurationMs, 2000);
  assert.deepEqual(
    twoTone.steps.map((step) => step.motors[0].frequency_hz),
    Array.from({ length: 20 }, (_, i) => (i % 2 === 0 ? 60 : 70)),
  );
  for (const step of twoTone.steps) {
    assert.equal(step.duration_ms, 100);
    for (const m of step.motors) {
      assert.equal(m.waveform, WAVEFORM.PULSE);
      assert.equal(m.amplitude_pct, 10);
      assert.equal(m.ramp_ms, 50);
    }
  }

  const ping = generateQuickPattern(QUICK_PATTERN_IDS.PING_TAP, LIMITS);
  assert.equal(ping.stepCount, 16);
  assert.equal(ping.totalDurationMs, 2400);
  for (let index = 0; index < ping.steps.length; index += 1) {
    const step = ping.steps[index];
    if (index % 2 === 0) {
      assert.equal(step.duration_ms, 80);
      for (const m of step.motors) {
        assert.equal(m.waveform, WAVEFORM.PULSE);
        assert.equal(m.frequency_hz, 65);
        assert.equal(m.amplitude_pct, 10);
      }
    } else {
      assert.equal(step.duration_ms, 220);
      for (const m of step.motors) {
        assert.equal(m.waveform, WAVEFORM.OFF);
        assert.equal(m.frequency_hz, 0);
        assert.equal(m.amplitude_pct, 0);
      }
    }
  }

  const throb = generateQuickPattern(QUICK_PATTERN_IDS.PULSE_TRAIN_THROB, LIMITS);
  assert.equal(throb.stepCount, 40);
  assert.equal(throb.totalDurationMs, 2400);
  for (let index = 0; index < throb.steps.length; index += 1) {
    const step = throb.steps[index];
    assert.equal(step.duration_ms, index % 2 === 0 ? 80 : 40);
    const on = index % 2 === 0;
    for (const m of step.motors) {
      assert.equal(m.waveform, on ? WAVEFORM.PULSE : WAVEFORM.OFF);
      assert.equal(m.frequency_hz, on ? 65 : 0);
      assert.equal(m.amplitude_pct, on ? 10 : 0);
    }
  }

  const swell = generateQuickPattern(QUICK_PATTERN_IDS.SWELL, LIMITS);
  assert.equal(swell.stepCount, 16);
  assert.equal(swell.totalDurationMs, 1600);
  const amplitudes = swell.steps.map((step) => step.motors[0].amplitude_pct);
  assert.equal(amplitudes[0], 2);
  assert.equal(amplitudes[amplitudes.length - 1], 2);
  assert.equal(Math.max(...amplitudes), 10);
  assert.equal(Math.min(...amplitudes), 2);
  assert.ok(amplitudes.every((amp) => amp >= 2 && amp <= 10));
  assert.deepEqual(
    swell.pattern.directions,
    Array.from({ length: 16 }, (_, i) => (i < 8 ? 'up' : 'down')),
  );
  for (const step of swell.steps) {
    assert.equal(step.duration_ms, 100);
    for (const m of step.motors) {
      assert.equal(m.waveform, WAVEFORM.PULSE);
      assert.equal(m.frequency_hz, 65);
      assert.equal(m.ramp_ms, 50);
    }
  }

  assert.equal(QUICK_PATTERN_CONFIGS[QUICK_PATTERN_IDS.PULSE_BUZZ].off_ms, 0);
});

test('quick patterns clamp to device limits and reject unknown ids', () => {
  const small = { ...LIMITS, max_steps: 8 };
  for (const info of QUICK_PATTERN_INFO) {
    const generated = generateQuickPattern(info.id, small);
    assert.ok(generated.stepCount <= 8, `${info.id} respects max_steps`);
    assert.equal(generated.sequence.loop_mode, LOOP_MODE.FOREVER);
    assert.equal(generated.sequence.loop_count, 0);
    assert.equal(validateSequence(generated.sequence, small).valid, true);
  }
  const lowerHz = generateQuickPattern(QUICK_PATTERN_IDS.TWO_TONE_BEAT, {
    ...LIMITS,
    frequency_max_hz: 50,
  });
  for (const step of lowerHz.steps) {
    assert.ok(step.motors.every((m) => m.frequency_hz <= 50));
  }
  assert.throws(
    () => generateQuickPattern('not_a_pattern', LIMITS),
    (err) => err instanceof QuickPatternError && /Unknown quick pattern/.test(err.message),
  );
});

// ---------------------------------------------------------------------------
// DOM rendering, confirmations, undo/restore and view-model disabled states
// ---------------------------------------------------------------------------

function makeQuickEditorDocument({ emptyContainer = true } = {}) {
  const elements = new Map();
  function el(id, tag = 'div', attrs = {}) {
    const node = new FakeElement(tag, { id, ...attrs });
    elements.set(id, node);
    return node;
  }
  const loopMode = el('sequence-loop-mode', 'select', { value: '0' });
  for (const [value, text] of [
    [0, 'ONCE'],
    [1, 'REPEAT'],
    [2, 'FOREVER'],
  ]) {
    const option = new FakeElement('option', { value: String(value) });
    option.textContent = text;
    loopMode.appendChild(option);
  }
  el('sequence-loop-count', 'input', { type: 'number', value: '0' });
  el('sequence-loop-hint', 'p');
  el('sequence-playing-banner', 'p', { hidden: '' });
  el('sequence-mode-indicator', 'p');
  el('sequence-device-status', 'p');
  el('sequence-preemption-hint', 'p');
  el('sequence-summary', 'p');
  el('sequence-validation', 'p');
  el('sequence-add-step', 'button');
  el('sequence-upload-button', 'button');
  el('sequence-upload-cancel', 'button', { hidden: '' });
  el('sequence-upload-progress-wrap', 'div', { hidden: '' });
  el('sequence-upload-progress', 'progress');
  el('sequence-upload-progress-text', 'p');
  el('sequence-play-button', 'button');
  el('sequence-stop-button', 'button');
  el('sequence-import-button', 'button');
  el('sequence-import-file', 'input', { type: 'file' });
  el('sequence-export-button', 'button');
  el('sequence-quick-pattern-hint', 'p');
  const quickContainer = el('sequence-quick-patterns', 'div', {
    class: 'quick-patterns',
  });
  if (!emptyContainer) {
    for (const info of QUICK_PATTERN_INFO) {
      const card = new FakeElement('article');
      const button = new FakeElement('button', {
        id: quickPatternButtonId(info.id),
        'data-quick-pattern-action': info.id,
      });
      card.appendChild(button);
      quickContainer.appendChild(card);
      elements.set(button.id, button);
    }
  }
  el('sequence-quick-pattern-result', 'div', { hidden: '' });
  el('sequence-quick-pattern-result-text', 'p');
  el('sequence-quick-pattern-restore-button', 'button', { hidden: '' });
  el('sequence-quick-pattern-confirm-dialog', 'dialog', { hidden: '' });
  el('sequence-quick-pattern-confirm-title', 'h3');
  el('sequence-quick-pattern-confirm-text', 'p');
  el('sequence-quick-pattern-confirm-button', 'button');
  el('sequence-quick-pattern-confirm-cancel-button', 'button');
  const steps = el('sequence-steps', 'div');
  const template = createFakeSequenceTemplate();
  elements.set('sequence-step-template', template);
  const doc = {
    defaultView: { isSecureContext: true, confirm: () => false },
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
  return { doc, elements, quickContainer };
}

function makeQuickEditorHarness(initial = {}, options = {}) {
  const { doc, elements, quickContainer } = makeQuickEditorDocument();
  const store = createStore({
    connection: 'disconnected',
    deviceInfo: null,
    status: null,
    error: null,
    motors: createInitialMotors(),
    sequence: createInitialSequence(),
    sequenceUpload: createIdleUploadState(),
    ...initial,
  });
  const requests = [];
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
      return options.quickResult ?? { ok: true };
    },
    download: () => {},
  });
  assert.ok(editor);
  const unsubscribe = store.subscribe((state) => editor.render(state));
  return { doc, elements, quickContainer, store, editor, requests, unsubscribe };
}

function setInput(h, id, value, event = 'change') {
  const el = h.elements.get(id);
  el.value = String(value);
  el.dispatch(event);
}

test('quick pattern cards render names, descriptions and disabled hints for disconnected/uploading/busy states', () => {
  const h = makeQuickEditorHarness();
  try {
    assert.equal(h.quickContainer.children.length, 5);
    for (let index = 0; index < QUICK_PATTERN_INFO.length; index += 1) {
      const info = QUICK_PATTERN_INFO[index];
      const card = h.quickContainer.children[index];
      const [title, description] = card.children.filter((child) => child.tagName !== 'BUTTON');
      assert.equal(title.textContent, info.name);
      assert.equal(description.textContent, info.description);
      const button = card.children.find((child) => child.tagName === 'BUTTON');
      assert.equal(button.textContent, 'Try loop');
      assert.equal(button.getAttribute('data-quick-pattern-action'), info.id);
      assert.equal(
        button.getAttribute('aria-label'),
        `Try looping quick pattern: ${info.name}`,
      );
      assert.equal(button.disabled, true);
      assert.match(button.title, /Connect to the device/);
    }
    assert.match(h.elements.get('sequence-quick-pattern-hint').textContent, /Connect/);

    h.store.setState({
      connection: 'connected',
      deviceInfo: INFO,
      status: status(),
    });
    for (const button of h.editor.quickButtons.values()) {
      assert.equal(button.disabled, false);
    }
    assert.match(
      h.elements.get('sequence-quick-pattern-hint').textContent,
      /Try loop replaces/,
    );

    h.store.setState({
      sequenceUpload: {
        ...createIdleUploadState(),
        active: true,
        phase: 'append',
      },
    });
    for (const [id, button] of h.editor.quickButtons) {
      assert.equal(button.disabled, true);
      assert.match(button.title, /upload/i);
      assert.equal(getQuickPatternInfo(id) !== null, true);
    }
    assert.match(
      h.elements.get('sequence-quick-pattern-hint').textContent,
      /upload/i,
    );

    h.store.setState({
      connection: 'connected',
      sequenceUpload: createIdleUploadState(),
      presetLibrary: { busy: 'save', loading: false },
    });
    for (const button of h.editor.quickButtons.values()) {
      assert.equal(button.disabled, true);
      assert.match(button.title, /preset/i);
    }
    assert.match(
      h.elements.get('sequence-quick-pattern-hint').textContent,
      /preset/i,
    );

    h.store.setState({ presetLibrary: { busy: null, loading: false } });
    for (const button of h.editor.quickButtons.values()) {
      assert.equal(button.disabled, false);
    }

    // View model mirrors the same disabled/busy reasons.
    assert.equal(buildSequenceViewModel(h.store.getState()).canRunQuickPattern, true);
    const disconnected = buildSequenceViewModel({
      connection: 'disconnected',
      sequence: createInitialSequence(),
      sequenceUpload: createIdleUploadState(),
    });
    assert.equal(disconnected.canRunQuickPattern, false);
    assert.match(disconnected.quickPatternDisabledReason, /Connect/);
  } finally {
    h.unsubscribe();
  }
});

test('quick pattern confirms before replacing existing steps or a playing sequence and cancel is a no-op', async () => {
  const playingStatus = status({
    mode: MODE.SEQUENCE,
    seq_step_count: 2,
    seq_current_step: 0,
  });
  const h = makeQuickEditorHarness({
    connection: 'connected',
    deviceInfo: INFO,
    status: status(),
    sequence: makeSequence(2),
  });
  try {
    const original = cloneSequence(h.store.getState().sequence);
    const twoToneButton = h.editor.quickButtons.get(QUICK_PATTERN_IDS.TWO_TONE_BEAT);
    twoToneButton.dispatch('click');
    const dialog = h.elements.get('sequence-quick-pattern-confirm-dialog');
    assert.equal(dialog.hidden, false);
    assert.equal(dialog.open, true);
    assert.match(
      h.elements.get('sequence-quick-pattern-confirm-title').textContent,
      /Two-tone beat/,
    );
    const text = h.elements.get('sequence-quick-pattern-confirm-text').textContent;
    assert.match(text, /editor already contains 2 step\(s\)/);
    assert.match(text, /replace the editor steps with “Two-tone beat”/);
    assert.match(text, /FOREVER/);
    assert.match(text, /Cancel leaves everything untouched/);
    assert.deepEqual(h.store.getState().sequence, original);
    assert.equal(h.requests.length, 0);

    h.elements.get('sequence-quick-pattern-confirm-cancel-button').dispatch('click');
    assert.equal(dialog.hidden, true);
    assert.deepEqual(h.store.getState().sequence, original);
    assert.equal(h.requests.length, 0);
    assert.equal(h.editor.getQuickPatternUndo(), null);

    // Cancel via Escape/cancel event also leaves everything untouched.
    await h.editor.tryQuickPattern(QUICK_PATTERN_IDS.PING_TAP);
    assert.equal(dialog.open, true);
    dialog.dispatch('cancel');
    assert.equal(dialog.hidden, true);
    assert.deepEqual(h.store.getState().sequence, original);
    assert.equal(h.requests.length, 0);

    // Playing-only (empty editor) confirmation explains it will stop playback first.
    h.store.setState({ sequence: createInitialSequence(), status: playingStatus });
    await h.editor.tryQuickPattern(QUICK_PATTERN_IDS.PING_TAP);
    assert.equal(dialog.open, true);
    const playingText = h.elements.get('sequence-quick-pattern-confirm-text').textContent;
    assert.match(playingText, /device is currently playing a sequence/);
    assert.match(playingText, /stopped before the new upload/);
    assert.match(playingText, /Ping \/ tap/);
    h.elements.get('sequence-quick-pattern-confirm-cancel-button').dispatch('click');
    assert.equal(dialog.hidden, true);
    assert.equal(h.requests.length, 0);
    assert.equal(h.store.getState().sequence.steps.length, 0);
    assert.equal(h.store.getState().status.mode, MODE.SEQUENCE);
  } finally {
    h.unsubscribe();
  }
});

test('quick pattern replace uploads and starts, then Restore recovers the previous steps', async () => {
  const h = makeQuickEditorHarness({
    connection: 'connected',
    deviceInfo: INFO,
    status: status(),
    sequence: makeSequence(2),
  });
  try {
    // Give the previous sequence a non-default loop setting so restore checks it.
    h.store.setState({
      sequence: {
        ...h.store.getState().sequence,
        loop_mode: LOOP_MODE.REPEAT,
        loop_count: 3,
      },
    });
    const original = cloneSequence(h.store.getState().sequence);

    await h.editor.tryQuickPattern(QUICK_PATTERN_IDS.TWO_TONE_BEAT);
    assert.equal(h.elements.get('sequence-quick-pattern-confirm-dialog').open, true);
    h.elements.get('sequence-quick-pattern-confirm-button').dispatch('click');

    const after = h.store.getState().sequence;
    assert.equal(after.loop_mode, LOOP_MODE.FOREVER);
    assert.equal(after.loop_count, 0);
    assert.equal(after.steps.length, 20);
    assert.equal(after.steps[0].duration_ms, 100);
    assert.equal(after.steps[0].motors[0].frequency_hz, 60);
    assert.equal(after.steps[1].motors[0].frequency_hz, 70);
    assert.equal(validateSequence(after, LIMITS).valid, true);
    assert.equal(h.requests.length, 1);
    assert.equal(h.requests[0].id, QUICK_PATTERN_IDS.TWO_TONE_BEAT);
    assert.equal(h.requests[0].name, 'Two-tone beat');
    assert.deepEqual(h.requests[0].sequence, after);
    assert.equal(h.elements.get('sequence-loop-mode').value, String(LOOP_MODE.FOREVER));
    assert.equal(h.elements.get('sequence-loop-count').value, '0');

    const result = h.elements.get('sequence-quick-pattern-result');
    const restore = h.elements.get('sequence-quick-pattern-restore-button');
    assert.equal(result.hidden, false);
    assert.match(
      h.elements.get('sequence-quick-pattern-result-text').textContent,
      /Replaced editor steps with quick pattern “Two-tone beat”/,
    );
    assert.equal(restore.hidden, false);
    assert.equal(restore.disabled, false);
    assert.ok(h.editor.getQuickPatternUndo());

    // A later manual edit does not lose the previous-sequence snapshot.
    const node = h.editor.getStepNodes()[0];
    node.duration.value = '250';
    node.duration.dispatch('change');
    assert.equal(h.store.getState().sequence.steps[0].duration_ms, 250);
    assert.equal(restore.hidden, false);

    restore.dispatch('click');
    assert.deepEqual(h.store.getState().sequence, original);
    assert.equal(result.hidden, false);
    assert.match(
      h.elements.get('sequence-quick-pattern-result-text').textContent,
      /Restored the 2 editor step\(s\) from before quick pattern “Two-tone beat”/,
    );
    assert.equal(restore.hidden, true);
    assert.equal(restore.disabled, true);
    assert.equal(h.editor.getQuickPatternUndo(), null);
    assert.equal(h.editor.restoreQuickPatternUndo(), null);

    // With no existing steps and not playing, Try loop runs immediately without a dialog.
    h.store.setState({ sequence: createInitialSequence() });
    h.editor.quickButtons.get(QUICK_PATTERN_IDS.PULSE_BUZZ).dispatch('click');
    await Promise.resolve();
    assert.equal(h.elements.get('sequence-quick-pattern-confirm-dialog').open, false);
    assert.equal(h.requests.length, 2);
    assert.equal(h.requests[1].id, QUICK_PATTERN_IDS.PULSE_BUZZ);
    const buzz = h.store.getState().sequence;
    assert.equal(buzz.loop_mode, LOOP_MODE.FOREVER);
    assert.equal(buzz.loop_count, 0);
    assert.equal(buzz.steps.length, 1);
    assert.equal(buzz.steps[0].duration_ms, 500);
    assert.equal(buzz.steps[0].motors[0].frequency_hz, 65);
    assert.equal(buzz.steps[0].motors[0].amplitude_pct, 10);
    assert.equal(buzz.steps[0].motors[0].waveform, WAVEFORM.PULSE);
    assert.equal(h.editor.getQuickPatternUndo().snapshot.steps.length, 0);
  } finally {
    h.unsubscribe();
  }
});

test('quick pattern methods guard disconnected/busy states and unknown ids without changing sequence', async () => {
  const h = makeQuickEditorHarness();
  try {
    const before = cloneSequence(h.store.getState().sequence);
    const result = await h.editor.tryQuickPattern(QUICK_PATTERN_IDS.PULSE_BUZZ);
    assert.equal(result.ok, false);
    assert.match(result.reason, /Connect/);
    assert.deepEqual(h.store.getState().sequence, before);
    assert.equal(h.requests.length, 0);

    h.store.setState({
      connection: 'connected',
      deviceInfo: INFO,
      status: status(),
    });
    const unknown = await h.editor.tryQuickPattern('nope');
    assert.equal(unknown.ok, false);
    assert.ok(unknown.error instanceof QuickPatternError);
    assert.match(h.store.getState().error.message, /Unknown quick pattern/);
    assert.deepEqual(h.store.getState().sequence, before);
  } finally {
    h.unsubscribe();
  }
});

test('quick pattern reports a plain refusal message when the app callback reports busy', async () => {
  const h = makeQuickEditorHarness(
    {
      connection: 'connected',
      deviceInfo: INFO,
      status: status(),
    },
    {
      quickResult: async () => ({ ok: false, reason: 'busy' }),
    },
  );
  try {
    const result = await h.editor.tryQuickPattern(QUICK_PATTERN_IDS.PULSE_BUZZ);
    assert.equal(result.ok, false);
    assert.equal(h.requests.length, 1);
    const state = h.store.getState();
    assert.equal(state.sequence.loop_mode, LOOP_MODE.FOREVER);
    assert.equal(state.sequence.loop_count, 0);
    assert.equal(state.sequence.steps.length, 1);
    assert.equal(state.sequenceUpload.active, false);
    assert.match(
      state.sequenceUpload.message,
      /Quick pattern “Pulse buzz” was not started because another upload or operation is already in progress/,
    );
    assert.match(
      state.sequenceUpload.message,
      /editor steps were replaced locally/,
    );
    assert.doesNotMatch(state.sequenceUpload.message, /uploading and starting/);
    assert.equal(
      h.elements.get('sequence-quick-pattern-restore-button').hidden,
      false,
    );
    assert.equal(
      h.elements.get('sequence-quick-pattern-restore-button').disabled,
      false,
    );
  } finally {
    h.unsubscribe();
  }
});

// ---------------------------------------------------------------------------
// App end-to-end: upload -> commit -> start ordering, ACK/status gating, errors
// ---------------------------------------------------------------------------

function sleepMs(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitUntil(predicate, message = 'condition', timeoutMs = 3000) {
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

function makeFakeQuickGatt() {
  const commands = [];
  const requestCalls = [];
  const state = {
    active: { steps: [], loop_mode: LOOP_MODE.ONCE, loop_count: 0 },
    staging: [],
    status: status({ mode: MODE.IDLE }),
    failNextAppend: false,
    failNextCommit: false,
    failNextStart: false,
    failNextStop: false,
    delayNextAppendMs: 0,
    delayNextStatusMs: 0,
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
      const respond = (result, value = null) => {
        const frame = p.encodeResponseFrame(
          command.seq,
          command.opcode,
          result,
          value,
          { maxFrequencyHz: INFO.max_frequency_hz },
        );
        for (const chunk of p.splitChunks(frame)) tx.emit(chunk);
      };
      switch (command.opcode) {
        case OPCODE.PING:
          respond(p.ERR_OK, { uptime_ms: 123456 });
          return;
        case OPCODE.INFO:
          respond(p.ERR_OK, INFO);
          return;
        case OPCODE.GET_STATUS:
          if (state.delayNextStatusMs > 0) {
            const delay = state.delayNextStatusMs;
            state.delayNextStatusMs = 0;
            await sleepMs(delay);
          }
          respond(p.ERR_OK, state.status);
          return;
        case OPCODE.LIST_PRESETS:
          respond(p.ERR_OK, {
            count: 0,
            autoplay_enabled: 0,
            autoplay_name: '',
            names: [],
          });
          return;
        case OPCODE.SEQ_CLEAR:
          state.staging = [];
          respond(p.ERR_OK);
          return;
        case OPCODE.SEQ_APPEND: {
          if (state.failNextAppend) {
            state.failNextAppend = false;
            respond(p.ERR_OUT_OF_RANGE);
            return;
          }
          if (state.delayNextAppendMs > 0) {
            const delay = state.delayNextAppendMs;
            state.delayNextAppendMs = 0;
            await sleepMs(delay);
          }
          if (command.args.start_index !== state.staging.length) {
            respond(p.ERR_SEQUENCE_CHUNK);
            return;
          }
          state.staging.push(...command.args.steps);
          respond(p.ERR_OK);
          return;
        }
        case OPCODE.SEQ_COMMIT:
          if (state.failNextCommit) {
            state.failNextCommit = false;
            respond(p.ERR_INVALID_STATE);
            return;
          }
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
          respond(p.ERR_OK);
          return;
        case OPCODE.SEQ_START:
          if (state.failNextStart) {
            state.failNextStart = false;
            respond(p.ERR_INVALID_STATE);
            return;
          }
          if (state.active.steps.length < 1) {
            respond(p.ERR_INVALID_STATE);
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
          respond(p.ERR_OK);
          return;
        case OPCODE.SEQ_STOP:
          if (state.failNextStop) {
            state.failNextStop = false;
            respond(p.ERR_INVALID_STATE);
            return;
          }
          if (state.status.mode === MODE.SEQUENCE) {
            state.status = {
              ...state.status,
              mode: MODE.IDLE,
              seq_current_step: 0xffff,
            };
          }
          respond(p.ERR_OK);
          return;
        default:
          respond(p.ERR_UNKNOWN_OPCODE);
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
      async requestDevice(options) {
        requestCalls.push(options);
        return device;
      },
    },
  };
  return { commands, requestCalls, state, navigatorObj };
}

function makeFakeQuickAppDocument(navigatorObj) {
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
  add('sequence-import-button', 'button');
  add('sequence-import-file', 'input', { type: 'file' });
  add('sequence-export-button', 'button');
  add('sequence-quick-pattern-hint', 'p');
  for (const info of QUICK_PATTERN_INFO) {
    add(quickPatternButtonId(info.id), 'button', {
      type: 'button',
      'data-quick-pattern-action': info.id,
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
  const steps = add('sequence-steps', 'div');
  const template = createFakeSequenceTemplate();
  elements.set('sequence-step-template', template);
  const doc = {
    defaultView: { isSecureContext: true, navigator: navigatorObj },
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

async function connectQuickApp() {
  const fake = makeFakeQuickGatt();
  const { doc, elements } = makeFakeQuickAppDocument(fake.navigatorObj);
  const app = initApp(doc);
  elements.get('connect-button').dispatch('click');
  await waitUntil(
    () =>
      app.store.getState().connection === 'connected' &&
      app.store.getState().status !== null &&
      app.store.getState().deviceInfo !== null,
    'connected app',
  );
  const opcodes = () => fake.commands.map((command) => command.opcode);
  return { fake, elements, app, opcodes };
}

async function cleanupApp(app) {
  const current = app.getSession();
  if (current) await current.disconnect();
}

test('initApp quick loop runs upload -> commit -> SEQ_START -> status and supports Stop', async () => {
  const { fake, elements, app, opcodes } = await connectQuickApp();
  try {
    const startIndex = fake.commands.length;
    elements
      .get(quickPatternButtonId(QUICK_PATTERN_IDS.PULSE_BUZZ))
      .dispatch('click');
    await waitUntil(
      () =>
        app.store.getState().status.mode === MODE.SEQUENCE &&
        app.store.getState().sequenceUpload.message.includes('is running') &&
        elements.get('sequence-playing-banner').hidden === false,
      'quick pulse buzz loop started and status confirmed',
    );
    const issued = opcodes().slice(startIndex);
    assert.deepEqual(issued, [
      OPCODE.SEQ_CLEAR,
      OPCODE.SEQ_APPEND,
      OPCODE.SEQ_COMMIT,
      OPCODE.SEQ_START,
      OPCODE.GET_STATUS,
    ]);
    assert.equal(fake.state.active.loop_mode, LOOP_MODE.FOREVER);
    assert.equal(fake.state.active.loop_count, 0);
    assert.equal(fake.state.active.steps.length, 1);
    const activeStep = fake.state.active.steps[0];
    assert.equal(activeStep.duration_ms, 500);
    for (const m of activeStep.motors) {
      assert.equal(m.waveform, WAVEFORM.PULSE);
      assert.equal(m.frequency_hz, 65);
      assert.equal(m.amplitude_pct, 10);
      assert.equal(m.ramp_ms, 50);
    }
    const state = app.store.getState();
    assert.equal(state.sequence.loop_mode, LOOP_MODE.FOREVER);
    assert.equal(state.sequence.loop_count, 0);
    assert.equal(state.sequence.steps.length, 1);
    assert.equal(state.status.seq_step_count, 1);
    assert.equal(state.status.seq_loop_mode, LOOP_MODE.FOREVER);
    assert.equal(state.error, null);
    assert.equal(elements.get('error-message').hidden, true);
    assert.match(
      state.sequenceUpload.message,
      /Quick pattern “Pulse buzz” is running/,
    );
    assert.match(
      elements.get('sequence-playing-banner').textContent,
      /safe to close this page/,
    );
    assert.equal(
      elements.get('sequence-quick-pattern-restore-button').hidden,
      false,
    );
    assert.equal(
      elements.get('sequence-quick-pattern-restore-button').disabled,
      false,
    );
    assert.equal(elements.get('sequence-upload-button').disabled, true);
    assert.equal(elements.get('sequence-stop-button').disabled, false);

    // Stop sequence still works after a quick loop.
    elements.get('sequence-stop-button').dispatch('click');
    await waitUntil(
      () =>
        app.store.getState().status.mode === MODE.IDLE &&
        elements.get('sequence-playing-banner').hidden === true,
      'quick loop stopped via device status',
    );
    assert.deepEqual(opcodes().slice(-2), [OPCODE.SEQ_STOP, OPCODE.GET_STATUS]);
    assert.equal(app.store.getState().error, null);
    assert.equal(elements.get('sequence-stop-button').disabled, true);
  } finally {
    await cleanupApp(app);
  }
});

test('initApp keeps quick-pattern controls locked while a committed upload refreshes device status', async () => {
  const { fake, elements, app, opcodes } = await connectQuickApp();
  try {
    elements.get('sequence-add-step').dispatch('click');
    const manualSequence = cloneSequence(app.store.getState().sequence);
    assert.equal(manualSequence.steps.length, 1);
    fake.state.delayNextStatusMs = 80;
    elements.get('sequence-upload-button').dispatch('click');
    await waitUntil(
      () =>
        app.store.getState().sequenceUpload.phase === 'committed' &&
        app.store.getState().sequenceUpload.active === true,
      'post-commit status refresh window',
    );
    const during = app.store.getState();
    assert.match(during.sequenceUpload.message, /Uploaded and committed 1 step/);
    const quickButton = elements.get(
      quickPatternButtonId(QUICK_PATTERN_IDS.PULSE_BUZZ),
    );
    assert.equal(quickButton.disabled, true);
    assert.match(quickButton.title, /upload/i);
    assert.match(
      elements.get('sequence-quick-pattern-hint').textContent,
      /upload/i,
    );
    const commandCount = fake.commands.length;
    quickButton.dispatch('click');
    assert.equal(
      elements.get('sequence-quick-pattern-confirm-dialog').hidden,
      true,
    );
    assert.deepEqual(app.store.getState().sequence, manualSequence);
    assert.match(
      app.store.getState().sequenceUpload.message,
      /Uploaded and committed 1 step/,
    );
    assert.equal(fake.commands.length, commandCount);

    await waitUntil(
      () =>
        app.store.getState().sequenceUpload.active === false &&
        app.store.getState().sequenceUpload.phase === 'idle',
      'post-commit status refresh finished',
    );
    assert.equal(quickButton.disabled, false);
    assert.match(
      app.store.getState().sequenceUpload.message,
      /Uploaded and committed 1 step/,
    );
    assert.equal(
      opcodes().filter((opcode) => opcode === OPCODE.SEQ_START).length,
      0,
    );
    // Clicking now prompts because manual steps exist; it does not silently replace.
    quickButton.dispatch('click');
    assert.equal(
      elements.get('sequence-quick-pattern-confirm-dialog').open,
      true,
    );
    assert.deepEqual(app.store.getState().sequence, manualSequence);
  } finally {
    await cleanupApp(app);
  }
});

test('initApp confirms replacing a playing sequence, cancel is a no-op, confirm stops then uploads and starts', async () => {
  const { fake, elements, app, opcodes } = await connectQuickApp();
  try {
    // Start the first quick loop so both steps exist and the device is playing.
    elements
      .get(quickPatternButtonId(QUICK_PATTERN_IDS.PULSE_BUZZ))
      .dispatch('click');
    await waitUntil(
      () =>
        app.store.getState().status.mode === MODE.SEQUENCE &&
        app.store.getState().sequenceUpload.message.includes('is running'),
      'initial quick loop running',
    );
    const commandsBefore = fake.commands.length;
    const sequenceBefore = cloneSequence(app.store.getState().sequence);

    elements
      .get(quickPatternButtonId(QUICK_PATTERN_IDS.TWO_TONE_BEAT))
      .dispatch('click');
    const dialog = elements.get('sequence-quick-pattern-confirm-dialog');
    assert.equal(dialog.hidden, false);
    const text = elements.get('sequence-quick-pattern-confirm-text').textContent;
    assert.match(text, /editor already contains 1 step\(s\)/);
    assert.match(text, /device is currently playing a sequence/);
    assert.match(text, /Two-tone beat/);
    assert.match(text, /stopped before the new upload/);
    assert.equal(fake.commands.length, commandsBefore);

    elements.get('sequence-quick-pattern-confirm-cancel-button').dispatch('click');
    assert.equal(dialog.hidden, true);
    assert.equal(fake.commands.length, commandsBefore);
    assert.deepEqual(app.store.getState().sequence, sequenceBefore);
    assert.equal(app.store.getState().status.mode, MODE.SEQUENCE);
    assert.equal(elements.get('sequence-playing-banner').hidden, false);

    // Confirm: stop playing sequence, read status, upload, commit, start, read status.
    elements
      .get(quickPatternButtonId(QUICK_PATTERN_IDS.TWO_TONE_BEAT))
      .dispatch('click');
    assert.equal(dialog.hidden, false);
    const startIndex = fake.commands.length;
    elements.get('sequence-quick-pattern-confirm-button').dispatch('click');
    await waitUntil(
      () =>
        fake.state.active.steps.length === 20 &&
        app.store.getState().status.seq_step_count === 20 &&
        app.store.getState().sequenceUpload.message.includes(
          'Quick pattern “Two-tone beat” is running',
        ) &&
        elements.get('sequence-playing-banner').hidden === false,
      'two-tone quick loop replaced and running',
    );
    const issued = opcodes().slice(startIndex);
    assert.deepEqual(issued, [
      OPCODE.SEQ_STOP,
      OPCODE.GET_STATUS,
      OPCODE.SEQ_CLEAR,
      OPCODE.SEQ_APPEND,
      OPCODE.SEQ_APPEND,
      OPCODE.SEQ_APPEND,
      OPCODE.SEQ_COMMIT,
      OPCODE.SEQ_START,
      OPCODE.GET_STATUS,
    ]);
    assert.equal(fake.state.active.loop_mode, LOOP_MODE.FOREVER);
    assert.equal(fake.state.active.loop_count, 0);
    assert.deepEqual(
      fake.state.active.steps.map((step) => step.motors[0].frequency_hz),
      Array.from({ length: 20 }, (_, i) => (i % 2 === 0 ? 60 : 70)),
    );
    assert.equal(app.store.getState().error, null);
    assert.match(
      app.store.getState().sequenceUpload.message,
      /Refreshed device status reports SEQUENCE mode/,
    );
    assert.equal(app.store.getState().sequence.loop_mode, LOOP_MODE.FOREVER);
    assert.equal(app.store.getState().sequence.loop_count, 0);
    assert.equal(app.store.getState().sequence.steps.length, 20);
    assert.deepEqual(
      app.store.getState().sequence.steps,
      fake.state.active.steps,
    );

    // Restoring previous editor steps does not claim the device changed.
    elements.get('sequence-quick-pattern-restore-button').dispatch('click');
    assert.deepEqual(app.store.getState().sequence, sequenceBefore);
    assert.equal(fake.state.active.steps.length, 20);
    assert.match(
      elements.get('sequence-quick-pattern-result-text').textContent,
      /device active sequence is unchanged/,
    );
  } finally {
    await cleanupApp(app);
  }
});

test('initApp quick loop surfaces pre-commit, commit and SEQ_START failures truthfully and allows retry', async () => {
  {
    const { fake, elements, app, opcodes } = await connectQuickApp();
    try {
      fake.state.failNextAppend = true;
      const startIndex = fake.commands.length;
      elements
        .get(quickPatternButtonId(QUICK_PATTERN_IDS.PULSE_BUZZ))
        .dispatch('click');
      await waitUntil(
        () =>
          app.store.getState().error &&
          app.store.getState().error.code === p.ERR_OUT_OF_RANGE &&
          !app.store.getState().sequenceUpload.active,
        'append failure surfaced',
      );
      const state = app.store.getState();
      assert.match(
        state.sequenceUpload.message,
        /upload failed before commit.*new loop is not running/i,
      );
      assert.match(
        state.sequenceUpload.message,
        /previous active sequence on the device is unchanged/i,
      );
      assert.doesNotMatch(state.sequenceUpload.message, /is running:/);
      assert.equal(
        opcodes().slice(startIndex).includes(OPCODE.SEQ_COMMIT),
        false,
      );
      assert.equal(
        opcodes().slice(startIndex).includes(OPCODE.SEQ_START),
        false,
      );
      assert.equal(state.status.mode, MODE.IDLE);
      assert.equal(elements.get('sequence-playing-banner').hidden, true);
      assert.match(elements.get('error-message').textContent, /ERR_OUT_OF_RANGE/);
      assert.equal(elements.get('sequence-upload-button').disabled, false);
      assert.equal(
        elements.get('sequence-quick-pattern-restore-button').hidden,
        false,
      );

      // Retry requires confirmation (steps were replaced) and then succeeds.
      elements
        .get(quickPatternButtonId(QUICK_PATTERN_IDS.PULSE_BUZZ))
        .dispatch('click');
      assert.equal(elements.get('sequence-quick-pattern-confirm-dialog').open, true);
      elements.get('sequence-quick-pattern-confirm-button').dispatch('click');
      await waitUntil(
        () =>
          app.store.getState().status.mode === MODE.SEQUENCE &&
          app.store.getState().sequenceUpload.message.includes('is running'),
        'retry after append failure started loop',
      );
      assert.equal(app.store.getState().error, null);
    } finally {
      await cleanupApp(app);
    }
  }

  {
    const { fake, elements, app, opcodes } = await connectQuickApp();
    try {
      fake.state.failNextCommit = true;
      const startIndex = fake.commands.length;
      elements
        .get(quickPatternButtonId(QUICK_PATTERN_IDS.PULSE_BUZZ))
        .dispatch('click');
      await waitUntil(
        () =>
          app.store.getState().error &&
          app.store.getState().error.code === p.ERR_INVALID_STATE &&
          !app.store.getState().sequenceUpload.active,
        'commit failure surfaced',
      );
      const state = app.store.getState();
      assert.match(
        state.sequenceUpload.message,
        /failed during atomic commit.*unconfirmed/i,
      );
      assert.match(state.sequenceUpload.message, /not confirmed running/i);
      assert.equal(
        opcodes().slice(startIndex).includes(OPCODE.SEQ_START),
        false,
      );
      assert.equal(state.status.mode, MODE.IDLE);
      assert.equal(elements.get('sequence-playing-banner').hidden, true);
      assert.equal(fake.state.active.steps.length, 0);
    } finally {
      await cleanupApp(app);
    }
  }

  {
    const { fake, elements, app, opcodes } = await connectQuickApp();
    try {
      fake.state.failNextStart = true;
      const startIndex = fake.commands.length;
      elements
        .get(quickPatternButtonId(QUICK_PATTERN_IDS.PULSE_BUZZ))
        .dispatch('click');
      await waitUntil(
        () =>
          app.store.getState().error &&
          app.store.getState().error.code === p.ERR_INVALID_STATE &&
          !app.store.getState().sequenceUpload.active,
        'SEQ_START failure surfaced',
      );
      let state = app.store.getState();
      assert.match(
        state.sequenceUpload.message,
        /uploaded and committed, but SEQ_START failed/i,
      );
      assert.match(state.sequenceUpload.message, /not confirmed running/i);
      assert.doesNotMatch(state.sequenceUpload.message, /is running:/);
      assert.equal(state.status.mode, MODE.IDLE);
      assert.equal(elements.get('sequence-playing-banner').hidden, true);
      assert.equal(fake.state.active.steps.length, 1);
      const issued = opcodes().slice(startIndex);
      assert.ok(issued.includes(OPCODE.SEQ_START));
      assert.deepEqual(issued.slice(-2), [OPCODE.SEQ_START, OPCODE.GET_STATUS]);
      assert.equal(
        issued.filter((opcode) => opcode === OPCODE.SEQ_START).length,
        1,
      );

      // Retry after a failed start: confirm replacement, then commit+start succeeds.
      elements
        .get(quickPatternButtonId(QUICK_PATTERN_IDS.PULSE_BUZZ))
        .dispatch('click');
      assert.equal(elements.get('sequence-quick-pattern-confirm-dialog').open, true);
      elements.get('sequence-quick-pattern-confirm-button').dispatch('click');
      await waitUntil(
        () =>
          app.store.getState().status.mode === MODE.SEQUENCE &&
          app.store.getState().sequenceUpload.message.includes('is running'),
        'retry after start failure running',
      );
      state = app.store.getState();
      assert.equal(state.error, null);
      assert.equal(state.status.mode, MODE.SEQUENCE);
      assert.equal(elements.get('sequence-playing-banner').hidden, false);
    } finally {
      await cleanupApp(app);
    }
  }
});

test('initApp quick loop aborts cleanly if stopping the playing sequence fails', async () => {
  const { fake, elements, app, opcodes } = await connectQuickApp();
  try {
    elements
      .get(quickPatternButtonId(QUICK_PATTERN_IDS.PULSE_BUZZ))
      .dispatch('click');
    await waitUntil(
      () =>
        app.store.getState().status.mode === MODE.SEQUENCE &&
        app.store.getState().sequenceUpload.message.includes('is running'),
      'initial quick loop running before stop failure',
    );
    const startIndex = fake.commands.length;
    fake.state.failNextStop = true;
    elements
      .get(quickPatternButtonId(QUICK_PATTERN_IDS.TWO_TONE_BEAT))
      .dispatch('click');
    assert.equal(elements.get('sequence-quick-pattern-confirm-dialog').open, true);
    elements.get('sequence-quick-pattern-confirm-button').dispatch('click');
    await waitUntil(
      () =>
        app.store.getState().error &&
        app.store.getState().error.code === p.ERR_INVALID_STATE &&
        !app.store.getState().sequenceUpload.active,
      'stop failure surfaced during quick flow',
    );
    const state = app.store.getState();
    assert.match(
      state.sequenceUpload.message,
      /could not stop the currently playing sequence/,
    );
    assert.match(state.sequenceUpload.message, /new loop is not running/);
    const issued = opcodes().slice(startIndex);
    assert.equal(issued[0], OPCODE.SEQ_STOP);
    assert.equal(issued.includes(OPCODE.SEQ_CLEAR), false);
    assert.equal(issued.includes(OPCODE.SEQ_APPEND), false);
    assert.equal(issued.includes(OPCODE.SEQ_COMMIT), false);
    assert.equal(issued.includes(OPCODE.SEQ_START), false);
    // The original pulse loop is still playing; UI reflects device status.
    assert.equal(fake.state.status.mode, MODE.SEQUENCE);
    assert.equal(fake.state.status.seq_step_count, 1);
    assert.equal(fake.state.active.steps.length, 1);
    assert.equal(state.status.mode, MODE.SEQUENCE);
    assert.equal(elements.get('sequence-playing-banner').hidden, false);
  } finally {
    await cleanupApp(app);
  }
});

test('initApp quick loop cancel and mid-upload disconnect stop remaining steps and stay retryable', async () => {
  {
    const { fake, elements, app, opcodes } = await connectQuickApp();
    try {
      fake.state.delayNextAppendMs = 40;
      const startIndex = fake.commands.length;
      elements
        .get(quickPatternButtonId(QUICK_PATTERN_IDS.TWO_TONE_BEAT))
        .dispatch('click');
      await waitUntil(
        () =>
          app.store.getState().sequenceUpload.phase === 'append' &&
          elements.get('sequence-upload-cancel').hidden === false &&
          elements.get('sequence-upload-cancel').disabled === false,
        'quick upload append in flight',
      );
      elements.get('sequence-upload-cancel').dispatch('click');
      await waitUntil(
        () =>
          app.store.getState().sequenceUpload.message.includes('cancelled') &&
          !app.store.getState().sequenceUpload.active,
        'quick upload cancelled',
      );
      const state = app.store.getState();
      assert.match(
        state.sequenceUpload.message,
        /Quick pattern “Two-tone beat” upload cancelled before commit/,
      );
      assert.match(state.sequenceUpload.message, /new loop is not running/);
      assert.match(
        state.sequenceUpload.message,
        /previous active sequence on the device is unchanged/,
      );
      assert.equal(state.error, null);
      assert.equal(state.status.mode, MODE.IDLE);
      assert.equal(elements.get('sequence-playing-banner').hidden, true);
      const issued = opcodes().slice(startIndex);
      assert.equal(issued.includes(OPCODE.SEQ_COMMIT), false);
      assert.equal(issued.includes(OPCODE.SEQ_START), false);
      assert.equal(elements.get('sequence-upload-button').disabled, false);
    } finally {
      await cleanupApp(app);
    }
  }

  {
    const { fake, elements, app, opcodes } = await connectQuickApp();
    try {
      fake.state.delayNextAppendMs = 60;
      const startIndex = fake.commands.length;
      elements
        .get(quickPatternButtonId(QUICK_PATTERN_IDS.PULSE_BUZZ))
        .dispatch('click');
      await waitUntil(
        () => app.store.getState().sequenceUpload.phase === 'append',
        'quick upload append in flight before disconnect',
      );
      elements.get('disconnect-button').dispatch('click');
      await waitUntil(
        () =>
          app.store.getState().connection === 'disconnected' &&
          app.store.getState().error &&
          app.store.getState().error.kind === 'disconnected' &&
          !app.store.getState().sequenceUpload.active,
        'disconnect interrupted quick upload',
      );
      const state = app.store.getState();
      assert.match(state.sequenceUpload.message, /not running/i);
      assert.match(
        state.sequenceUpload.message,
        /previous active sequence on the device is unchanged/i,
      );
      assert.equal(state.status, null);
      assert.equal(elements.get('sequence-playing-banner').hidden, true);
      assert.equal(elements.get('sequence-upload-button').disabled, true);
      for (const id of Object.values(QUICK_PATTERN_IDS)) {
        assert.equal(
          elements.get(quickPatternButtonId(id)).disabled,
          true,
        );
      }
      const issued = opcodes().slice(startIndex);
      assert.equal(issued.includes(OPCODE.SEQ_COMMIT), false);
      assert.equal(issued.includes(OPCODE.SEQ_START), false);

      // Reconnect and retry: confirm replacement, then upload+start succeeds.
      elements.get('connect-button').dispatch('click');
      await waitUntil(
        () =>
          app.store.getState().connection === 'connected' &&
          app.store.getState().status !== null &&
          app.store.getState().deviceInfo !== null,
        'reconnected after quick upload disconnect',
      );
      assert.equal(
        elements.get(quickPatternButtonId(QUICK_PATTERN_IDS.PULSE_BUZZ)).disabled,
        false,
      );
      elements
        .get(quickPatternButtonId(QUICK_PATTERN_IDS.PULSE_BUZZ))
        .dispatch('click');
      assert.equal(elements.get('sequence-quick-pattern-confirm-dialog').open, true);
      elements.get('sequence-quick-pattern-confirm-button').dispatch('click');
      await waitUntil(
        () =>
          app.store.getState().status.mode === MODE.SEQUENCE &&
          app.store.getState().sequenceUpload.message.includes('is running') &&
          elements.get('sequence-playing-banner').hidden === false,
        'retry after reconnect running',
      );
      assert.equal(app.store.getState().error, null);
      assert.equal(fake.state.active.loop_mode, LOOP_MODE.FOREVER);
      assert.equal(fake.state.active.steps.length, 1);
    } finally {
      await cleanupApp(app);
    }
  }
});
