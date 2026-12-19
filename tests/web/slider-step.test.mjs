import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import * as p from '../../web/js/protocol.js';
import { mountMotorPanel } from '../../web/js/motor-panel.js';
import {
  ROTATE_ALL_MAX_DEG,
  ROTATE_ALL_MIN_DEG,
  createInitialGlobalControls,
} from '../../web/js/global-controls.js';
import {
  CONTROL_LIMITS_DEFAULT,
  UI_SLIDER_STEP,
  snapControlValueToStep,
  snapIntToStep,
} from '../../web/js/motor-controls.js';
import { mountGlobalControls } from '../../web/js/global-panel.js';
import { createStore } from '../../web/js/store.js';
import {
  FakeElement,
  createFakeContainer,
  createFakeTemplate,
} from './fake-dom.mjs';

const { WAVEFORM, MODE, STATUS_FLAG, ERR_OK } = p;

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

const MOTOR_DEFAULT = Object.freeze({
  waveform: WAVEFORM.OFF,
  frequency_hz: 200,
  amplitude_pct: 0,
  phase_deg: 0,
  ramp_ms: 50,
});

function makeStatus(overrides = {}) {
  return {
    mode: MODE.IDLE,
    flags: STATUS_FLAG.RUN_LATCH | STATUS_FLAG.LEASE_ACTIVE,
    active_mask: 0x07,
    master_amplitude_pct: 100,
    error_code: ERR_OK,
    seq_loop_mode: 0,
    seq_loop_count: 0,
    seq_step_count: 0,
    seq_current_step: 0xffff,
    seq_loops_completed: 0,
    lease_remaining_ms: 3000,
    motors: [MOTOR_DEFAULT, MOTOR_DEFAULT, MOTOR_DEFAULT],
    ...overrides,
  };
}

function attrsOf(tag) {
  const attrs = {};
  const body = tag.replace(/^<input\b/i, '').replace(/\/?>$/, '');
  const re = /([a-zA-Z_:][-a-zA-Z0-9_:.]*)(?:\s*=\s*"([^"]*)")?/g;
  let match;
  while ((match = re.exec(body)) !== null) {
    attrs[match[1]] = match[2] ?? '';
  }
  return attrs;
}

test('static range inputs all use step 5 with paired 1-unit number inputs', () => {
  const html = readFileSync(new URL('../../web/index.html', import.meta.url), 'utf8');
  const inputs = (html.match(/<input\b[\s\S]*?>/g) ?? []).map(attrsOf);
  const ranges = inputs.filter((attrs) => attrs.type === 'range');
  const numbers = inputs.filter((attrs) => attrs.type === 'number');

  assert.equal(ranges.length, 7);
  for (const range of ranges) {
    assert.equal(range.step, '5');
    const min = Number(range.min);
    const max = Number(range.max);
    const value = Number(range.value);
    assert.ok(Number.isInteger(min) && Number.isInteger(max));
    assert.equal((max - min) % 5, 0, `range ${range.id ?? range['data-field']} max aligns to 5`);
    assert.equal(value % 5, 0, `range ${range.id ?? range['data-field']} default is a multiple of 5`);
    assert.ok(value >= min && value <= max);
  }

  for (const number of numbers) {
    if (String(number.id ?? '').startsWith('sequence-random-pattern-')) {
      const expectedSteps = {
        'duration-min': '1',
        'duration-max': '1',
        'frequency-min': '10',
        'frequency-max': '10',
        'rate-min': '0.5',
        'rate-max': '0.5',
        'duty-min': '5',
        'duty-max': '5',
        'depth-min': '5',
        'depth-max': '5',
        'amplitude-min': '5',
        'amplitude-max': '5',
      };
      const suffix = String(number.id).replace('sequence-random-pattern-', '');
      assert.equal(number.step, expectedSteps[suffix], `step for ${number.id}`);
      continue;
    }
    assert.equal(number.step, '1');
  }

  const rotateRange = ranges.find((attrs) => attrs.id === 'rotate-all-phases-slider');
  const rotateNumber = numbers.find((attrs) => attrs.id === 'rotate-all-phases');
  assert.equal(rotateRange.min, '0');
  assert.equal(rotateRange.max, '355');
  assert.equal(rotateNumber.min, '0');
  assert.equal(rotateNumber.max, '355');
});

test('motor panel dynamically sets slider step 5, number step 1 and 5-step edges', () => {
  const store = createStore({
    connection: 'connected',
    deviceInfo: INFO,
    status: makeStatus(),
    motors: [MOTOR_DEFAULT, MOTOR_DEFAULT, MOTOR_DEFAULT],
    global: createInitialGlobalControls(),
    error: null,
  });
  const doc = {};
  const updates = [];
  const panel = mountMotorPanel({
    doc,
    container: createFakeContainer(),
    template: createFakeTemplate(),
    index: 0,
    store,
    onUpdate: (index, update) => updates.push({ index, ...update }),
  });
  const root = panel.root;
  const expected = {
    frequency_hz: ['20', '250'],
    amplitude_pct: ['0', '100'],
    phase_deg: ['0', '360'],
    ramp_ms: ['20', '5000'],
  };

  for (const [field, [min, max]] of Object.entries(expected)) {
    const slider = root.querySelector(`[data-field="${field}"][data-kind="slider"]`);
    const number = root.querySelector(`[data-field="${field}"][data-kind="number"]`);
    assert.equal(slider.step, '5');
    assert.equal(number.step, '1');
    assert.equal(slider.min, min);
    assert.equal(slider.max, max);
    assert.equal(number.min, min);
    assert.equal(number.max, max);
  }

  // Slider events on the 5-unit grid update state, paired number and commands.
  const cases = [
    ['frequency_hz', '205', 205],
    ['frequency_hz', '20', 20],
    ['frequency_hz', '250', 250],
    ['amplitude_pct', '15', 15],
    ['amplitude_pct', '0', 0],
    ['amplitude_pct', '100', 100],
    ['phase_deg', '45', 45],
    ['phase_deg', '360', 360],
    ['ramp_ms', '125', 125],
    ['ramp_ms', '20', 20],
    ['ramp_ms', '5000', 5000],
  ];
  for (const [field, raw, expectedValue] of cases) {
    const slider = root.querySelector(`[data-field="${field}"][data-kind="slider"]`);
    const number = root.querySelector(`[data-field="${field}"][data-kind="number"]`);
    const before = updates.length;
    slider.value = raw;
    slider.dispatch('input');
    assert.equal(store.getState().motors[0][field], expectedValue);
    assert.equal(number.value, raw);
    assert.equal(slider.value, raw);
    assert.equal(updates.length, before + 1);
    assert.equal(updates.at(-1).motor[field], expectedValue);
  }

  // Number entry snaps visibly to the same 5-unit grid as its slider so state,
  // number box and slider cannot desync in a real browser.
  const frequencySlider = root.querySelector(
    '[data-field="frequency_hz"][data-kind="slider"]',
  );
  const frequencyNumber = root.querySelector(
    '[data-field="frequency_hz"][data-kind="number"]',
  );
  const updatesBefore = updates.length;
  frequencyNumber.value = '203';
  frequencyNumber.dispatch('input');
  assert.equal(store.getState().motors[0].frequency_hz, 205);
  assert.equal(frequencyNumber.value, '205');
  assert.equal(frequencySlider.value, '205');
  assert.equal(updates.length, updatesBefore + 1);
  assert.equal(updates.at(-1).motor.frequency_hz, 205);

  // A focused draft keeps the typed text until change/blur while state and
  // slider already hold the snapped value; change then visibly snaps the box.
  doc.activeElement = frequencyNumber;
  frequencyNumber.value = '217';
  frequencyNumber.dispatch('input');
  assert.equal(store.getState().motors[0].frequency_hz, 215);
  assert.equal(frequencySlider.value, '215');
  assert.equal(frequencyNumber.value, '217');
  // Later store/ACK renders must not clobber the active focused draft.
  store.setState({ status: makeStatus({ motors: store.getState().motors }) });
  panel.render(store.getState());
  assert.equal(frequencyNumber.value, '217');
  assert.equal(frequencySlider.value, '215');
  frequencyNumber.dispatch('change');
  assert.equal(store.getState().motors[0].frequency_hz, 215);
  assert.equal(frequencyNumber.value, '215');
  assert.equal(frequencySlider.value, '215');
  doc.activeElement = null;

  // Out-of-range number input waits while typing, then clamps visibly.
  frequencyNumber.value = '251';
  frequencyNumber.dispatch('input');
  assert.equal(store.getState().motors[0].frequency_hz, 215);
  frequencyNumber.dispatch('change');
  assert.equal(store.getState().motors[0].frequency_hz, 250);
  assert.equal(frequencyNumber.value, '250');
  assert.equal(frequencySlider.value, '250');

  panel.dispose();
});

function makeGlobalDocument() {
  const ids = [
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
    'global-controls-card',
    'global-status',
    'global-notice',
    'global-master-amplitude-slider',
    'global-master-amplitude',
    'global-master-amplitude-hint',
    'global-master-mute',
    'global-mute-state',
    'global-ramp-slider',
    'global-ramp',
    'global-ramp-hint',
    'all-stop-button',
    'restart-live-button',
    'global-effective-motor-1',
    'global-effective-motor-2',
    'global-effective-motor-3',
    'phase-link-controls',
    'phase-link-toggle',
    'phase-link-unlock-button',
    'phase-link-status',
    'phase-offset-motor-1',
    'phase-offset-motor-2',
    'phase-offset-motor-3',
    'rotate-all-phases-slider',
    'rotate-all-phases',
    'rotate-all-phases-hint',
  ];
  const elements = new Map();
  for (const id of ids) {
    elements.set(id, new FakeElement('div', { id }));
  }
  return elements;
}

test('global bar sliders use step 5, numbers step 1, and rotate-all is 0-355 with visible snapping', () => {
  const elements = makeGlobalDocument();
  const doc = { getElementById: (id) => elements.get(id) ?? null };
  const motor1 = { ...MOTOR_DEFAULT, waveform: WAVEFORM.SINE, frequency_hz: 120, amplitude_pct: 8, phase_deg: 10 };
  const motor2 = { ...MOTOR_DEFAULT, waveform: WAVEFORM.SINE, frequency_hz: 120, amplitude_pct: 8, phase_deg: 20 };
  const motor3 = { ...MOTOR_DEFAULT, waveform: WAVEFORM.SINE, frequency_hz: 120, amplitude_pct: 8, phase_deg: 30 };
  const store = createStore({
    connection: 'connected',
    deviceInfo: INFO,
    status: makeStatus({ motors: [motor1, motor2, motor3] }),
    motors: [motor1, motor2, motor3],
    global: createInitialGlobalControls(),
    globalNotice: '',
    error: null,
  });
  const globalChanges = [];
  const motorUpdates = [];
  const panel = mountGlobalControls({
    doc,
    store,
    onGlobalChange: (next) => globalChanges.push(next),
    onMotorUpdate: (index, update) => motorUpdates.push({ index, update }),
  });
  assert.ok(panel);

  const masterSlider = elements.get('global-master-amplitude-slider');
  const masterNumber = elements.get('global-master-amplitude');
  const rampSlider = elements.get('global-ramp-slider');
  const rampNumber = elements.get('global-ramp');
  const rotateSlider = elements.get('rotate-all-phases-slider');
  const rotateNumber = elements.get('rotate-all-phases');

  assert.deepEqual(
    [masterSlider.step, masterNumber.step, rampSlider.step, rampNumber.step, rotateSlider.step, rotateNumber.step],
    ['5', '1', '5', '1', '5', '1'],
  );
  assert.deepEqual([masterSlider.min, masterSlider.max], ['0', '100']);
  assert.deepEqual([rampSlider.min, rampSlider.max], ['20', '5000']);
  assert.deepEqual([rotateSlider.min, rotateSlider.max], ['0', '355']);
  assert.deepEqual([rotateNumber.min, rotateNumber.max], ['0', '355']);
  assert.equal(masterSlider.value, '100');
  assert.equal(masterNumber.value, '100');
  assert.equal(rampSlider.value, '50');
  assert.equal(rampNumber.value, '50');
  assert.equal(rotateSlider.value, '0');
  assert.equal(rotateNumber.value, '0');

  // Master amplitude slider edges and a mid-grid value.
  for (const value of ['0', '45', '100']) {
    masterSlider.value = value;
    masterSlider.dispatch('input');
    assert.equal(store.getState().global.master_amplitude_pct, Number(value));
    assert.equal(masterNumber.value, value);
    assert.equal(globalChanges.at(-1).master_amplitude_pct, Number(value));
  }

  // Global ramp slider edges and a mid-grid value.
  for (const value of ['20', '125', '5000']) {
    rampSlider.value = value;
    rampSlider.dispatch('input');
    assert.equal(store.getState().global.ramp_ms, Number(value));
    assert.equal(rampNumber.value, value);
    assert.equal(globalChanges.at(-1).ramp_ms, Number(value));
  }

  // Number entry snaps visibly to the 5-unit grid and stays synced to slider.
  masterNumber.value = '37';
  masterNumber.dispatch('input');
  assert.equal(store.getState().global.master_amplitude_pct, 35);
  assert.equal(masterNumber.value, '35');
  assert.equal(masterSlider.value, '35');
  assert.equal(globalChanges.at(-1).master_amplitude_pct, 35);

  // A focused draft keeps typed text while state/slider hold snapped values;
  // change visibly snaps the number box to the same grid.
  doc.activeElement = masterNumber;
  masterNumber.value = '33';
  masterNumber.dispatch('input');
  assert.equal(store.getState().global.master_amplitude_pct, 35);
  assert.equal(masterNumber.value, '33');
  assert.equal(masterSlider.value, '35');
  // Subsequent ACK/status renders keep the focused draft intact.
  panel.render(store.getState());
  assert.equal(masterNumber.value, '33');
  assert.equal(masterSlider.value, '35');
  masterNumber.dispatch('change');
  assert.equal(masterNumber.value, '35');
  assert.equal(masterSlider.value, '35');
  doc.activeElement = null;

  rampNumber.value = '127';
  rampNumber.dispatch('input');
  assert.equal(store.getState().global.ramp_ms, 125);
  assert.equal(rampNumber.value, '125');
  assert.equal(rampSlider.value, '125');

  // Rotate-all slider edge 355° rotates all fitted motors by +355 (≡ -5°).
  rotateSlider.value = '355';
  rotateSlider.dispatch('input');
  assert.equal(panel.getLastDialValue(), 355);
  assert.equal(rotateNumber.value, '355');
  assert.deepEqual(store.getState().motors.map((m) => m.phase_deg), [5, 15, 25]);
  assert.equal(motorUpdates.length, 3);

  // Back to 0° rotates by -355° (≡ +5°), restoring the original phases.
  rotateSlider.value = '0';
  rotateSlider.dispatch('input');
  assert.equal(panel.getLastDialValue(), 0);
  assert.deepEqual(store.getState().motors.map((m) => m.phase_deg), [10, 20, 30]);

  // Number dial snaps visibly to the 5° grid within 0..355; a focused draft
  // survives renders until change.
  doc.activeElement = rotateNumber;
  rotateNumber.value = '37';
  rotateNumber.dispatch('input');
  assert.equal(panel.getLastDialValue(), 35);
  assert.equal(rotateNumber.value, '37');
  assert.equal(rotateSlider.value, '35');
  panel.render(store.getState());
  assert.equal(rotateNumber.value, '37');
  assert.equal(rotateSlider.value, '35');
  rotateNumber.dispatch('change');
  assert.equal(rotateNumber.value, '35');
  assert.equal(rotateSlider.value, '35');
  doc.activeElement = null;
  assert.deepEqual(store.getState().motors.map((m) => m.phase_deg), [45, 55, 65]);

  // 359 clamps visibly to 355 on change; 355 remains a valid edge.
  rotateNumber.value = '359';
  rotateNumber.dispatch('input');
  assert.equal(panel.getLastDialValue(), 35);
  rotateNumber.dispatch('change');
  assert.equal(panel.getLastDialValue(), 355);
  assert.equal(rotateNumber.value, '355');
  assert.equal(rotateSlider.value, '355');

  rotateNumber.value = '355';
  rotateNumber.dispatch('change');
  assert.equal(panel.getLastDialValue(), 355);

  panel.dispose();
});

test('slider value snapping helper stays on the 5-unit grid inside min/max bounds', () => {
  assert.equal(UI_SLIDER_STEP, 5);
  assert.equal(ROTATE_ALL_MIN_DEG, 0);
  assert.equal(ROTATE_ALL_MAX_DEG, 355);

  // Grids are anchored at min and clamp out-of-range values.
  assert.equal(snapIntToStep(0, 0, 100), 0);
  assert.equal(snapIntToStep(2, 0, 100), 0);
  assert.equal(snapIntToStep(3, 0, 100), 5);
  assert.equal(snapIntToStep(33, 0, 100), 35);
  assert.equal(snapIntToStep(150, 0, 100), 100);
  assert.equal(snapIntToStep(-10, 0, 100), 0);
  assert.equal(snapIntToStep(33, 20, 250), 35);
  assert.equal(snapIntToStep(251, 20, 250), 250);
  assert.equal(snapIntToStep(359, 0, 355), 355);
  // A non-aligned max only reaches the highest grid value <= max.
  assert.equal(snapIntToStep(203, 20, 203), 200);
  assert.equal(snapIntToStep(201, 20, 203), 200);
  assert.equal(snapIntToStep(100, 20, 203), 100);
  assert.equal(snapIntToStep(Number.NaN, 0, 100), null);

  assert.equal(snapControlValueToStep('frequency_hz', '33'), 35);
  assert.equal(snapControlValueToStep('frequency_hz', '19'), 20);
  assert.equal(snapControlValueToStep('frequency_hz', '251'), 250);
  assert.equal(snapControlValueToStep('amplitude_pct', '9'), 10);
  assert.equal(snapControlValueToStep('phase_deg', '357'), 355);
  assert.equal(snapControlValueToStep('phase_deg', '360'), 360);
  assert.equal(snapControlValueToStep('ramp_ms', '123'), 125);
  assert.equal(snapControlValueToStep('frequency_hz', 'abc'), null);
  assert.equal(
    snapControlValueToStep(
      'ramp_ms',
      '22',
      { ...CONTROL_LIMITS_DEFAULT, ramp_min_ms: 22, ramp_max_ms: 52 },
    ),
    22,
  );
  assert.equal(snapControlValueToStep('waveform', 3), 3);
});

test('off-grid simulated slider events snap to 5-step values, bounds and paired numbers', () => {
  const store = createStore({
    connection: 'connected',
    deviceInfo: INFO,
    status: makeStatus(),
    motors: [MOTOR_DEFAULT, MOTOR_DEFAULT, MOTOR_DEFAULT],
    global: createInitialGlobalControls(),
    error: null,
  });
  const updates = [];
  const panel = mountMotorPanel({
    doc: {},
    container: createFakeContainer(),
    template: createFakeTemplate(),
    index: 0,
    store,
    onUpdate: (index, update) => updates.push({ index, ...update }),
  });
  const root = panel.root;
  const cases = [
    ['frequency_hz', '33', 35],
    ['frequency_hz', '19', 20],
    ['frequency_hz', '251', 250],
    ['amplitude_pct', '9', 10],
    ['amplitude_pct', '-5', 0],
    ['amplitude_pct', '150', 100],
    ['phase_deg', '357', 355],
    ['phase_deg', '359', 360],
    ['ramp_ms', '123', 125],
    ['ramp_ms', '10', 20],
    ['ramp_ms', '9000', 5000],
  ];
  for (const [field, raw, expected] of cases) {
    const slider = root.querySelector(
      `[data-field="${field}"][data-kind="slider"]`,
    );
    const number = root.querySelector(
      `[data-field="${field}"][data-kind="number"]`,
    );
    const before = updates.length;
    slider.value = raw;
    slider.dispatch('input');
    assert.equal(store.getState().motors[0][field], expected, `${field} ${raw}`);
    assert.equal(number.value, String(expected));
    assert.equal(slider.value, String(expected));
    assert.equal(updates.length, before + 1);
    assert.equal(updates.at(-1).motor[field], expected);
  }
  panel.dispose();
});

test('global off-grid slider events snap within 0..100, 20..5000 and 0..355', () => {
  const motor1 = { ...MOTOR_DEFAULT, waveform: WAVEFORM.SINE, frequency_hz: 120, amplitude_pct: 8, phase_deg: 10 };
  const motor2 = { ...MOTOR_DEFAULT, waveform: WAVEFORM.SINE, frequency_hz: 120, amplitude_pct: 8, phase_deg: 20 };
  const motor3 = { ...MOTOR_DEFAULT, waveform: WAVEFORM.SINE, frequency_hz: 120, amplitude_pct: 8, phase_deg: 30 };
  const elements = makeGlobalDocument();
  const store = createStore({
    connection: 'connected',
    deviceInfo: INFO,
    status: makeStatus({ motors: [motor1, motor2, motor3] }),
    motors: [motor1, motor2, motor3],
    global: createInitialGlobalControls(),
    globalNotice: '',
    error: null,
  });
  const panel = mountGlobalControls({
    doc: { getElementById: (id) => elements.get(id) ?? null },
    store,
  });

  const masterSlider = elements.get('global-master-amplitude-slider');
  const masterNumber = elements.get('global-master-amplitude');
  masterSlider.value = '33';
  masterSlider.dispatch('input');
  assert.equal(store.getState().global.master_amplitude_pct, 35);
  assert.equal(masterNumber.value, '35');
  assert.equal(masterSlider.value, '35');

  masterSlider.value = '150';
  masterSlider.dispatch('input');
  assert.equal(store.getState().global.master_amplitude_pct, 100);
  assert.equal(masterNumber.value, '100');

  const rampSlider = elements.get('global-ramp-slider');
  const rampNumber = elements.get('global-ramp');
  rampSlider.value = '127';
  rampSlider.dispatch('input');
  assert.equal(store.getState().global.ramp_ms, 125);
  assert.equal(rampNumber.value, '125');

  rampSlider.value = '10';
  rampSlider.dispatch('input');
  assert.equal(store.getState().global.ramp_ms, 20);
  assert.equal(rampNumber.value, '20');

  const rotateSlider = elements.get('rotate-all-phases-slider');
  const rotateNumber = elements.get('rotate-all-phases');
  rotateSlider.value = '33';
  rotateSlider.dispatch('input');
  assert.equal(panel.getLastDialValue(), 35);
  assert.equal(rotateNumber.value, '35');
  assert.equal(rotateSlider.value, '35');
  assert.deepEqual(
    store.getState().motors.map((m) => m.phase_deg),
    [45, 55, 65],
  );

  rotateSlider.value = '0';
  rotateSlider.dispatch('input');
  assert.equal(panel.getLastDialValue(), 0);
  assert.deepEqual(
    store.getState().motors.map((m) => m.phase_deg),
    [10, 20, 30],
  );

  rotateSlider.value = '359';
  rotateSlider.dispatch('input');
  assert.equal(panel.getLastDialValue(), 355);
  assert.equal(rotateNumber.value, '355');
  assert.equal(rotateSlider.value, '355');
  assert.deepEqual(
    store.getState().motors.map((m) => m.phase_deg),
    [5, 15, 25],
  );
  panel.dispose();
});
