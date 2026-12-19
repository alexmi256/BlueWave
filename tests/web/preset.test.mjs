import test from 'node:test';
import assert from 'node:assert/strict';

import * as p from '../../web/js/protocol.js';
import { createStore } from '../../web/js/store.js';
import { createAppStore, initApp } from '../../web/js/app.js';
import {
  PRESET_NAME_FORMAT_HINT,
  PresetValidationError,
  buildPresetLibraryViewModel,
  createInitialPresetLibraryState,
  deletePresetOnDevice,
  describeDevicePresetError,
  describePresetOperationError,
  evaluatePresetSave,
  formatPresetError,
  isConfirmedDeviceRejection,
  listPresetsFromDevice,
  loadPresetOnDevice,
  normalizePresetListValue,
  presetLibraryStateFromList,
  presetLimitsFromInfo,
  savePresetOnDevice,
  setAutoplayOnDevice,
  validatePresetNameInput,
} from '../../web/js/preset-library.js';
import { mountPresetPanel } from '../../web/js/preset-panel.js';
import { describeError } from '../../web/js/errors.js';
import { FakeElement } from './fake-dom.mjs';

const {
  OPCODE,
  ERR_OK,
  ERR_BAD_ARGUMENT,
  ERR_INVALID_STATE,
  ERR_PRESET_INVALID,
  ERR_PRESET_NOT_FOUND,
  ERR_STORAGE_FULL,
  ERR_STORAGE_IO,
  LOOP_MODE,
  MODE,
} = p;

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

const DEFAULT_MOTOR = Object.freeze({
  waveform: 0,
  frequency_hz: 200,
  amplitude_pct: 0,
  phase_deg: 0,
  ramp_ms: 50,
});

function makeStatus(overrides = {}) {
  return {
    mode: MODE.IDLE,
    flags: 0x09,
    active_mask: 0x07,
    master_amplitude_pct: 100,
    error_code: ERR_OK,
    seq_loop_mode: LOOP_MODE.ONCE,
    seq_loop_count: 0,
    seq_step_count: 2,
    seq_current_step: 0xffff,
    seq_loops_completed: 0,
    lease_remaining_ms: 3000,
    motors: [DEFAULT_MOTOR, DEFAULT_MOTOR, DEFAULT_MOTOR],
    ...overrides,
  };
}

function listValue(names, autoplayEnabled = 0, autoplayName = '') {
  return {
    count: names.length,
    autoplay_enabled: autoplayEnabled,
    autoplay_name: autoplayName,
    names,
  };
}

async function flush() {
  for (let i = 0; i < 8; i += 1) {
    await new Promise((resolve) => setImmediate(resolve));
  }
}

function sleepMs(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitUntil(predicate, message = 'condition', timeoutMs = 2000) {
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

function baseState(overrides = {}) {
  return {
    connection: 'connected',
    deviceInfo: INFO,
    status: makeStatus(),
    sequence: { loop_mode: LOOP_MODE.ONCE, loop_count: 0, steps: [] },
    sequenceUpload: { active: false },
    presetLibrary: presetLibraryStateFromList(listValue(['demo'], 0, '')),
    ...overrides,
  };
}

// ---------------------------------------------------------------------------
// Validation, operations and pure view model
// ---------------------------------------------------------------------------

test('preset limits and name validation follow protocol printable ASCII and device length', () => {
  assert.deepEqual(presetLimitsFromInfo(null), {
    max_presets: 16,
    max_name_length: 24,
  });
  const limits = presetLimitsFromInfo({
    ...INFO,
    max_presets: 3,
    max_preset_name_len: 5,
  });
  assert.deepEqual(limits, { max_presets: 3, max_name_length: 5 });

  const valid = validatePresetNameInput(' slow', limits);
  assert.equal(valid.valid, true);
  assert.equal(valid.name, ' slow', 'names are not trimmed');
  assert.equal(validatePresetNameInput('12345', limits).valid, true);
  assert.match(validatePresetNameInput('123456', limits).message, /at most 5 characters/);
  assert.match(validatePresetNameInput('', limits).message, /Enter a preset name/);
  assert.match(validatePresetNameInput('d\u0000mo', limits).message, /printable ASCII/);
  assert.match(validatePresetNameInput('démo', limits).message, /printable ASCII/);
  assert.match(validatePresetNameInput('line\nbreak', limits).message, /printable ASCII/);
  assert.equal(PRESET_NAME_FORMAT_HINT.includes('case-sensitive'), true);

  const noPresets = validatePresetNameInput('x', { max_name_length: 0 });
  assert.equal(noPresets.valid, false);
  assert.match(noPresets.message, /does not accept preset names/);

  assert.throws(
    () => p.validatePresetName('demo', { maxNameLength: 25 }),
    (err) => err instanceof p.ProtocolError && err.code === ERR_BAD_ARGUMENT,
  );
  assert.equal(p.validatePresetName('demo', { maxNameLength: 4 }).length, 4);
  assert.throws(
    () => p.validatePresetName('demo', { maxNameLength: 3 }),
    (err) => err instanceof p.ProtocolError && err.code === ERR_BAD_ARGUMENT,
  );
});

test('device preset operations send only protocol commands and validate before sending', async () => {
  const calls = [];
  const sendCommand = async (opcode, args) => {
    calls.push({ opcode, args });
    if (opcode === OPCODE.LIST_PRESETS) {
      return { value: listValue(['alpha', 'beta'], 1, 'beta') };
    }
    return { value: null };
  };
  const limits = presetLimitsFromInfo(INFO);

  const list = await listPresetsFromDevice(sendCommand);
  assert.deepEqual(list, {
    names: ['alpha', 'beta'],
    autoplay_enabled: 1,
    autoplay_name: 'beta',
  });
  await savePresetOnDevice('demo', { sendCommand, limits });
  await loadPresetOnDevice('demo', { sendCommand, limits });
  await deletePresetOnDevice('demo', { sendCommand, limits });
  await setAutoplayOnDevice(true, 'demo', { sendCommand, limits });
  await setAutoplayOnDevice(false, 'demo', { sendCommand, limits });
  assert.deepEqual(
    calls.slice(1).map((entry) => [entry.opcode, entry.args]),
    [
      [OPCODE.SAVE_PRESET, { name: 'demo' }],
      [OPCODE.LOAD_PRESET, { name: 'demo' }],
      [OPCODE.DELETE_PRESET, { name: 'demo' }],
      [OPCODE.SET_AUTOPLAY, { enabled: 1, name: 'demo' }],
      [OPCODE.SET_AUTOPLAY, { enabled: 0, name: '' }],
    ],
  );

  const beforeInvalid = calls.length;
  for (const fn of [savePresetOnDevice, loadPresetOnDevice, deletePresetOnDevice]) {
    await assert.rejects(
      () => fn('bad\u0007', { sendCommand, limits }),
      (err) => err instanceof PresetValidationError,
    );
  }
  await assert.rejects(
    () => setAutoplayOnDevice(true, '', { sendCommand, limits }),
    (err) => err instanceof PresetValidationError,
  );
  assert.equal(calls.length, beforeInvalid, 'invalid names never send bytes');
});

test('normalizePresetListValue rejects malformed lists and builds authoritative state', () => {
  assert.throws(() => normalizePresetListValue(null), /malformed preset list/);
  assert.throws(() => normalizePresetListValue({ names: 'demo' }), /no names array/);
  assert.throws(() => normalizePresetListValue({ names: [1] }), /not a name/);
  const state = presetLibraryStateFromList(listValue(['a', 'b'], 1, 'b'));
  assert.equal(state.loaded, true);
  assert.deepEqual(state.names, ['a', 'b']);
  assert.equal(state.autoplay_enabled, 1);
  assert.equal(state.autoplay_name, 'b');
  assert.equal(state.busy, null);
  assert.equal(state.message, '');
});

test('view model never surfaces a cached list while disconnected or unloaded', () => {
  const cached = createInitialPresetLibraryState({
    loaded: true,
    names: ['old'],
    autoplay_enabled: 1,
    autoplay_name: 'old',
  });
  const disconnected = buildPresetLibraryViewModel({
    connection: 'disconnected',
    deviceInfo: null,
    status: null,
    presetLibrary: cached,
  });
  assert.equal(disconnected.listLoaded, false);
  assert.deepEqual(disconnected.names, []);
  assert.equal(disconnected.autoplayEnabled, false);
  assert.match(disconnected.summaryText, /No browser copy is cached/);
  assert.match(disconnected.autoplayWarningText, /unavailable while disconnected/);
  assert.equal(disconnected.canRefresh, false);
  assert.match(disconnected.saveDisabledReason, /Connect to save/);

  const connectedUnloaded = buildPresetLibraryViewModel({
    connection: 'connected',
    deviceInfo: INFO,
    status: makeStatus(),
    presetLibrary: createInitialPresetLibraryState({ names: ['stale'] }),
  });
  assert.equal(connectedUnloaded.listLoaded, false);
  assert.deepEqual(connectedUnloaded.names, []);
  assert.match(connectedUnloaded.summaryText, /not been read from the device/);
  assert.match(connectedUnloaded.autoplayWarningText, /unknown until/);
  assert.equal(connectedUnloaded.saveDisabledReason, '');

  const loaded = buildPresetLibraryViewModel(
    baseState({
      presetLibrary: presetLibraryStateFromList(listValue(['demo'], 1, 'demo')),
    }),
    { editorDirty: true },
  );
  assert.equal(loaded.listLoaded, true);
  assert.equal(loaded.autoplayEnabled, true);
  assert.match(loaded.autoplayWarningText, /preset “demo” starts automatically/);
  assert.match(loaded.saveNote, /unsaved sequence-editor edits/);
  assert.equal(loaded.items[0].isAutoplay, true);

  const empty = buildPresetLibraryViewModel(
    baseState({ presetLibrary: presetLibraryStateFromList(listValue([])) }),
  );
  assert.match(empty.emptyText, /No presets stored on the device yet/);
});

test('view model disables saving with clear reasons and surfaces device preset errors', () => {
  assert.match(
    buildPresetLibraryViewModel(
      baseState({ status: makeStatus({ seq_step_count: 0 }) }),
    ).saveDisabledReason,
    /no committed active sequence.*Upload/,
  );
  assert.match(
    buildPresetLibraryViewModel(
      baseState({ sequenceUpload: { active: true } }),
    ).saveDisabledReason,
    /Wait for the sequence upload/,
  );
  assert.match(
    buildPresetLibraryViewModel(
      baseState({
        connection: 'connected',
        status: makeStatus({ mode: MODE.SEQUENCE }),
      }),
    ).loadDisabledReason,
    /Stop the playing sequence before loading/,
  );
  const busy = buildPresetLibraryViewModel(
    baseState({
      presetLibrary: createInitialPresetLibraryState({
        loaded: true,
        names: ['demo'],
        busy: 'save',
        busyName: 'demo',
      }),
    }),
  );
  assert.match(busy.saveDisabledReason, /Another preset operation/);
  assert.equal(busy.canRefresh, false);
  assert.equal(busy.items[0].canLoad, false);

  const corrupt = describeDevicePresetError(ERR_PRESET_INVALID);
  assert.match(corrupt, /ERR_PRESET_INVALID/);
  assert.match(corrupt, /corrupt, truncated.*unsupported version|version/);
  const missing = describeDevicePresetError(ERR_PRESET_NOT_FOUND);
  assert.match(missing, /ERR_PRESET_NOT_FOUND/);
  assert.match(missing, /not found/);
  assert.match(describeDevicePresetError(ERR_STORAGE_IO), /storage read\/write failed/i);
  assert.equal(describeDevicePresetError(0), '');

  const model = buildPresetLibraryViewModel(
    baseState({
      status: makeStatus({ error_code: ERR_PRESET_INVALID }),
      presetLibrary: presetLibraryStateFromList(listValue(['corrupt'])),
    }),
  );
  assert.match(model.deviceErrorNotice, /corrupt, truncated.*version/);
  assert.match(
    buildPresetLibraryViewModel(
      baseState({
        status: makeStatus({ error_code: ERR_PRESET_NOT_FOUND }),
      }),
    ).deviceErrorNotice,
    /missing/,
  );
});

test('evaluatePresetSave validates input, full storage and overwrite rules', () => {
  const view = buildPresetLibraryViewModel(
    baseState({
      presetLibrary: presetLibraryStateFromList(listValue(['alpha', 'beta'])),
      deviceInfo: { ...INFO, max_presets: 2 },
    }),
  );
  assert.equal(evaluatePresetSave(view, 'alpha').canSubmit, true);
  assert.match(evaluatePresetSave(view, 'alpha').message, /Overwrites existing preset/);
  const full = evaluatePresetSave(view, 'gamma');
  assert.equal(full.canSubmit, false);
  assert.match(full.message, /storage is full \(2\/2\)/);
  const invalid = evaluatePresetSave(view, 'bad\u0001');
  assert.equal(invalid.canSubmit, false);
  assert.match(invalid.message, /printable ASCII/);

  const offline = buildPresetLibraryViewModel({
    connection: 'disconnected',
    presetLibrary: createInitialPresetLibraryState({ loaded: true, names: ['alpha'] }),
  });
  const blocked = evaluatePresetSave(offline, 'alpha');
  assert.equal(blocked.canSubmit, false);
  assert.match(blocked.reason, /Connect to save/);
});

test('operation errors format with context and distinguish device rejections from timeouts', () => {
  const rejection = { name: 'DeviceError', kind: 'protocol', code: ERR_PRESET_INVALID };
  assert.equal(isConfirmedDeviceRejection(rejection), true);
  assert.equal(isConfirmedDeviceRejection({ kind: 'timeout' }), false);
  const described = describePresetOperationError(
    new p.ProtocolError(ERR_PRESET_INVALID, 'bad blob'),
    'Load preset “demo” was rejected.',
  );
  assert.match(formatPresetError(described), /Load preset “demo” was rejected/);
  assert.match(formatPresetError(described), /ERR_PRESET_INVALID/);
  assert.match(formatPresetError(described), /corrupt, truncated, or has the wrong version/);
  assert.match(formatPresetError(describeError({ message: 'plain failure' })), /plain failure/);
});

// ---------------------------------------------------------------------------
// Mounted preset panel (fake DOM)
// ---------------------------------------------------------------------------

function createPresetDocument(navigatorObj = null) {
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
    'preset-status-summary',
    'preset-autoplay-warning',
    'preset-device-error',
    'preset-library-message',
    'preset-library-error',
    'preset-empty',
    'preset-save-warning',
    'preset-name-hint',
    'preset-name-input',
    'preset-confirm-title',
    'preset-confirm-text',
    'preset-confirm-warning',
  ]) {
    const tag =
      id === 'preset-name-input'
        ? 'input'
        : id === 'preset-name-hint'
          ? 'p'
          : 'p';
    add(id, tag, id === 'preset-name-input' ? { type: 'text' } : {});
  }
  add('connect-button', 'button');
  add('disconnect-button', 'button');
  add('preset-save-button', 'button');
  add('preset-refresh-button', 'button');
  add('preset-list', 'ul');
  add('preset-confirm-dialog', 'dialog', { hidden: '' });
  add('preset-confirm-ok', 'button');
  add('preset-confirm-cancel', 'button');
  add('preset-autoplay-disable-button', 'button', { hidden: '' });
  const doc = {
    defaultView: navigatorObj
      ? { isSecureContext: true, navigator: navigatorObj }
      : { isSecureContext: true, navigator: {} },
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
  return { doc, elements };
}

function makePanelHarness({
  state = {},
  editorDirty = false,
} = {}) {
  const { doc, elements } = createPresetDocument();
  const store = createStore(baseState(state));
  const calls = { save: [], load: [], delete: [], autoplay: [], refresh: 0 };
  let saveResult = true;
  const panel = mountPresetPanel({
    doc,
    store,
    onSave: async (name) => {
      calls.save.push(name);
      return saveResult;
    },
    onLoad: (name) => {
      calls.load.push(name);
      return true;
    },
    onDelete: (name) => {
      calls.delete.push(name);
      return true;
    },
    onSetAutoplay: (enabled, name) => {
      calls.autoplay.push([enabled, name]);
      return true;
    },
    onRefresh: () => {
      calls.refresh += 1;
      return true;
    },
    isEditorDirty: () => editorDirty,
  });
  const unsubscribe = store.subscribe(() => panel.render(store.getState()));
  return {
    doc,
    elements,
    store,
    panel,
    calls,
    unsubscribe,
    setSaveResult(value) {
      saveResult = value;
    },
    button(action, name) {
      return elements
        .get('preset-list')
        .querySelector(`button[data-action="${action}"][data-preset-name="${name}"]`);
    },
  };
}

test('mounted panel renders device presets, validates save input and clears only after success', async () => {
  const h = makePanelHarness({
    state: {
      presetLibrary: presetLibraryStateFromList(listValue(['alpha', 'beta'], 1, 'beta')),
      status: makeStatus(),
    },
  });
  try {
    const list = h.elements.get('preset-list');
    assert.equal(list.children.length, 2);
    assert.match(list.children[0].textContent, /alpha/);
    assert.match(list.children[1].textContent, /beta/);
    assert.match(list.children[1].textContent, /Starts at boot/);
    assert.match(
      h.elements.get('preset-status-summary').textContent,
      /2\/16 preset\(s\) stored on the device/,
    );
    assert.match(
      h.elements.get('preset-autoplay-warning').textContent,
      /ON: preset “beta” starts automatically/,
    );
    assert.equal(h.button('autoplay', 'beta').textContent, 'Disable autoplay');
    assert.equal(h.button('autoplay', 'alpha').textContent, 'Enable autoplay');

    const input = h.elements.get('preset-name-input');
    const save = h.elements.get('preset-save-button');
    assert.equal(input.maxLength, 24);
    assert.equal(save.disabled, true, 'empty name disabled');

    input.value = 'bad\nname';
    input.dispatch('input');
    assert.equal(save.disabled, true);
    assert.match(h.elements.get('preset-name-hint').textContent, /printable ASCII/);
    assert.equal(h.elements.get('preset-name-hint').dataset.state, 'invalid');

    input.value = 'demo';
    input.dispatch('input');
    assert.equal(save.disabled, false);
    save.dispatch('click');
    await waitUntil(() => h.calls.save.length === 1, 'save callback');
    assert.deepEqual(h.calls.save, ['demo']);
    await flush();
    assert.equal(input.value, '', 'input clears after confirmed save callback returns true');

    h.setSaveResult(false);
    input.value = 'keepme';
    input.dispatch('input');
    save.dispatch('click');
    await waitUntil(() => h.calls.save.length === 2, 'failed save callback');
    await flush();
    assert.equal(input.value, 'keepme', 'failed save keeps name for retry');

    h.elements.get('preset-refresh-button').dispatch('click');
    await flush();
    assert.equal(h.calls.refresh, 1);
  } finally {
    h.unsubscribe();
    h.panel.dispose();
  }
});

test('mounted panel load/delete/autoplay confirmations cancel without callbacks and confirm runs after warning', async () => {
  const h = makePanelHarness({
    state: {
      presetLibrary: presetLibraryStateFromList(listValue(['alpha', 'beta'], 0, '')),
    },
    editorDirty: true,
  });
  try {
    const dialog = h.elements.get('preset-confirm-dialog');
    assert.equal(dialog.hidden, true);

    // Load: confirms, warns about unsaved editor edits, cancel sends nothing.
    h.button('load', 'alpha').dispatch('click');
    assert.equal(dialog.hidden, false);
    assert.match(h.elements.get('preset-confirm-title').textContent, /Load preset “alpha”/);
    assert.match(h.elements.get('preset-confirm-text').textContent, /replaces the device’s committed active sequence/);
    assert.match(h.elements.get('preset-confirm-text').textContent, /does not start playback/);
    assert.match(h.elements.get('preset-confirm-warning').textContent, /unsaved edits/);
    assert.equal(h.elements.get('preset-confirm-warning').hidden, false);
    h.elements.get('preset-confirm-cancel').dispatch('click');
    assert.equal(h.calls.load.length, 0);
    assert.equal(dialog.hidden, true);

    h.button('load', 'alpha').dispatch('click');
    h.elements.get('preset-confirm-ok').dispatch('click');
    await flush();
    assert.deepEqual(h.calls.load, ['alpha']);
    assert.equal(dialog.hidden, true);

    // Delete: confirmation names the preset; autoplay deletion adds warning.
    h.button('delete', 'alpha').dispatch('click');
    assert.match(h.elements.get('preset-confirm-title').textContent, /Delete preset “alpha”/);
    assert.match(h.elements.get('preset-confirm-text').textContent, /cannot be undone/);
    assert.equal(h.elements.get('preset-confirm-warning').hidden, true);
    h.elements.get('preset-confirm-ok').dispatch('click');
    await flush();
    assert.deepEqual(h.calls.delete, ['alpha']);

    // Autoplay enable warning explicitly names the preset and power-up risk.
    h.button('autoplay', 'beta').dispatch('click');
    assert.match(h.elements.get('preset-confirm-title').textContent, /Enable autoplay for “beta”/);
    assert.match(h.elements.get('preset-confirm-warning').textContent, /preset “beta”/);
    assert.match(h.elements.get('preset-confirm-warning').textContent, /power-up/);
    assert.match(h.elements.get('preset-confirm-warning').textContent, /no web app or Bluetooth/);
    h.elements.get('preset-confirm-cancel').dispatch('click');
    assert.equal(h.calls.autoplay.length, 0);
    h.button('autoplay', 'beta').dispatch('click');
    h.elements.get('preset-confirm-ok').dispatch('click');
    await flush();
    assert.deepEqual(h.calls.autoplay, [[true, 'beta']]);

    // Disable autoplay confirmation names the preset too.
    h.store.setState({
      presetLibrary: presetLibraryStateFromList(listValue(['alpha', 'beta'], 1, 'beta')),
    });
    h.button('autoplay', 'beta').dispatch('click');
    assert.match(h.elements.get('preset-confirm-title').textContent, /Disable autoplay for “beta”/);
    assert.match(h.elements.get('preset-confirm-warning').textContent, /preset “beta”|“beta”/);
    h.elements.get('preset-confirm-ok').dispatch('click');
    await flush();
    assert.deepEqual(h.calls.autoplay, [[true, 'beta'], [false, 'beta']]);

    // Deleting an autoplay preset warns that autoplay will be disabled.
    h.button('delete', 'beta').dispatch('click');
    assert.match(
      h.elements.get('preset-confirm-warning').textContent,
      /Preset “beta” is the current autoplay preset.*automatically disables autoplay/,
    );
    h.elements.get('preset-confirm-cancel').dispatch('click');
  } finally {
    h.unsubscribe();
    h.panel.dispose();
  }
});

test('mounted panel shows disconnect/error/device-corruption states clearly and disables actions', () => {
  const h = makePanelHarness({
    state: {
      status: makeStatus({ error_code: ERR_PRESET_INVALID }),
      presetLibrary: presetLibraryStateFromList(listValue(['corrupt'])),
    },
  });
  try {
    assert.equal(h.elements.get('preset-device-error').hidden, false);
    assert.match(h.elements.get('preset-device-error').textContent, /ERR_PRESET_INVALID/);
    assert.match(h.elements.get('preset-device-error').textContent, /corrupt, truncated.*version/);
    assert.equal(h.button('load', 'corrupt').disabled, false);

    const error = describePresetOperationError(
      new p.ProtocolError(ERR_PRESET_INVALID, 'bad blob'),
      'Load preset “corrupt” was rejected by the device.',
    );
    h.store.setState({
      connection: 'disconnected',
      deviceInfo: null,
      status: null,
      presetLibrary: createInitialPresetLibraryState({
        loaded: true,
        names: ['stale'],
        error,
        message: 'Preset load failed.',
      }),
      error,
    });
    assert.equal(h.elements.get('preset-list').children.length, 0, 'no stale list after disconnect');
    assert.match(h.elements.get('preset-status-summary').textContent, /No browser copy is cached/);
    assert.equal(h.elements.get('preset-save-button').disabled, true);
    assert.equal(h.elements.get('preset-refresh-button').disabled, true);
    assert.equal(h.elements.get('preset-library-error').hidden, false);
    assert.match(h.elements.get('preset-library-error').textContent, /ERR_PRESET_INVALID/);
  } finally {
    h.unsubscribe();
    h.panel.dispose();
  }
});

test('dangling autoplay name is shown clearly and can still be disabled from the panel', () => {
  const state = baseState({
    presetLibrary: presetLibraryStateFromList(listValue(['alpha'], 1, 'ghost')),
  });
  const view = buildPresetLibraryViewModel(state);
  assert.equal(view.autoplayEnabled, true);
  assert.equal(view.autoplayName, 'ghost');
  assert.match(
    view.autoplayWarningText,
    /not in the device list.*ERR_PRESET_NOT_FOUND.*stay silent/,
  );

  const h = makePanelHarness({ state });
  try {
    const disable = h.elements.get('preset-autoplay-disable-button');
    assert.equal(disable.hidden, false);
    assert.equal(disable.disabled, false);
    assert.match(disable.getAttribute('aria-label'), /ghost/);
    disable.dispatch('click');
    assert.equal(h.elements.get('preset-confirm-dialog').hidden, false);
    assert.match(
      h.elements.get('preset-confirm-title').textContent,
      /Disable autoplay for “ghost”/,
    );
    h.elements.get('preset-confirm-ok').dispatch('click');
    return flush().then(() => {
      assert.deepEqual(h.calls.autoplay, [[false, 'ghost']]);
    });
  } finally {
    h.unsubscribe();
    h.panel.dispose();
  }
});

// ---------------------------------------------------------------------------
// App-level integration with fake GATT (only protocol commands)
// ---------------------------------------------------------------------------

function makeFakePresetGatt(options = {}) {
  const commands = [];
  const state = {
    status: makeStatus(options.status ?? {}),
    presets: new Map(
      Object.entries(options.presets ?? { demo: { steps: 2 } }).map(([name, meta]) => [
        name,
        { ...meta },
      ]),
    ),
    autoplay: {
      enabled: options.autoplayEnabled ?? 0,
      name: options.autoplayName ?? '',
    },
    failNext: {},
    delayOnceMs: {},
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
          { maxFrequencyHz: INFO.max_frequency_hz },
        );
        const emit = () => {
          for (const chunk of p.splitChunks(frame)) tx.emit(chunk);
        };
        if (delayMs > 0) setTimeout(emit, delayMs);
        else emit();
      };
      const takeFailure = () => {
        if (Object.prototype.hasOwnProperty.call(state.failNext, command.opcode)) {
          const code = state.failNext[command.opcode];
          delete state.failNext[command.opcode];
          return code;
        }
        return null;
      };
      const finishMutation = (result) => {
        state.status.error_code = result === ERR_OK ? ERR_OK : result;
      };
      switch (command.opcode) {
        case OPCODE.PING:
          sendResponse(ERR_OK, { uptime_ms: 123456 });
          return;
        case OPCODE.INFO:
          sendResponse(ERR_OK, INFO);
          return;
        case OPCODE.GET_STATUS:
          sendResponse(ERR_OK, state.status);
          return;
        case OPCODE.LIST_PRESETS: {
          const failure = takeFailure();
          if (failure !== null) {
            sendResponse(failure);
            return;
          }
          const names = [...state.presets.keys()].sort();
          sendResponse(
            ERR_OK,
            listValue(
              names,
              state.autoplay.enabled ? 1 : 0,
              state.autoplay.enabled ? state.autoplay.name : '',
            ),
          );
          return;
        }
        case OPCODE.SAVE_PRESET: {
          const failure = takeFailure();
          if (failure !== null) {
            finishMutation(failure);
            sendResponse(failure);
            return;
          }
          const name = command.args.name;
          if (!state.presets.has(name) && state.presets.size >= INFO.max_presets) {
            finishMutation(ERR_STORAGE_FULL);
            sendResponse(ERR_STORAGE_FULL);
            return;
          }
          state.presets.set(name, {
            steps: Math.max(1, state.status.seq_step_count),
          });
          finishMutation(ERR_OK);
          sendResponse(ERR_OK);
          return;
        }
        case OPCODE.LOAD_PRESET: {
          const failure = takeFailure();
          if (failure !== null) {
            finishMutation(failure);
            sendResponse(failure);
            return;
          }
          if (state.status.mode === MODE.SEQUENCE) {
            finishMutation(ERR_INVALID_STATE);
            sendResponse(ERR_INVALID_STATE);
            return;
          }
          const name = command.args.name;
          if (!state.presets.has(name)) {
            finishMutation(ERR_PRESET_NOT_FOUND);
            sendResponse(ERR_PRESET_NOT_FOUND);
            return;
          }
          const preset = state.presets.get(name);
          state.status = {
            ...state.status,
            seq_step_count: preset.steps ?? 1,
            seq_loop_mode: preset.loop_mode ?? LOOP_MODE.ONCE,
            seq_loop_count: preset.loop_count ?? 0,
          };
          finishMutation(ERR_OK);
          sendResponse(ERR_OK);
          return;
        }
        case OPCODE.DELETE_PRESET: {
          const failure = takeFailure();
          if (failure !== null) {
            finishMutation(failure);
            sendResponse(failure);
            return;
          }
          const name = command.args.name;
          if (!state.presets.has(name)) {
            finishMutation(ERR_PRESET_NOT_FOUND);
            sendResponse(ERR_PRESET_NOT_FOUND);
            return;
          }
          state.presets.delete(name);
          if (state.autoplay.name === name) {
            state.autoplay = { enabled: 0, name: '' };
          }
          finishMutation(ERR_OK);
          sendResponse(ERR_OK);
          return;
        }
        case OPCODE.SET_AUTOPLAY: {
          const failure = takeFailure();
          if (failure !== null) {
            finishMutation(failure);
            sendResponse(failure);
            return;
          }
          if (command.args.enabled === 1) {
            if (!state.presets.has(command.args.name)) {
              finishMutation(ERR_PRESET_NOT_FOUND);
              sendResponse(ERR_PRESET_NOT_FOUND);
              return;
            }
            state.autoplay = { enabled: 1, name: command.args.name };
          } else {
            state.autoplay = { enabled: 0, name: '' };
          }
          finishMutation(ERR_OK);
          sendResponse(ERR_OK);
          return;
        }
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
  return { commands, state, navigatorObj };
}

function makeFakePresetAppDocument(navigatorObj) {
  const { doc, elements } = createPresetDocument(navigatorObj);
  return { doc, elements };
}

async function openApp(fake, { waitForList = true } = {}) {
  const { doc, elements } = makeFakePresetAppDocument(fake.navigatorObj);
  const app = initApp(doc);
  elements.get('connect-button').dispatch('click');
  await waitUntil(
    () =>
      app.store.getState().connection === 'connected' &&
      app.store.getState().deviceInfo !== null &&
      app.store.getState().status !== null &&
      (!waitForList || app.store.getState().presetLibrary.loaded),
    waitForList ? 'connected with preset list' : 'connected with status',
  );
  return { doc, elements, app };
}

async function closeApp(app, elements) {
  const session = app.getSession();
  if (session && session.connected) {
    elements.get('disconnect-button').dispatch('click');
  }
  await flush();
}

function presetButton(elements, action, name) {
  return elements
    .get('preset-list')
    .querySelector(`button[data-action="${action}"][data-preset-name="${name}"]`);
}

test('initApp reads presets only from device LIST_PRESETS and saves with ACK then fresh list', async () => {
  const fake = makeFakePresetGatt({
    presets: { demo: { steps: 2 }, alpha: { steps: 1 } },
    autoplayEnabled: 1,
    autoplayName: 'demo',
  });
  const { elements, app } = await openApp(fake);
  try {
    assert.deepEqual(
      fake.commands.slice(0, 3).map((command) => command.opcode),
      [OPCODE.INFO, OPCODE.GET_STATUS, OPCODE.LIST_PRESETS],
    );
    assert.deepEqual(app.store.getState().presetLibrary.names, ['alpha', 'demo']);
    assert.equal(app.store.getState().presetLibrary.autoplay_enabled, 1);
    assert.equal(app.store.getState().presetLibrary.autoplay_name, 'demo');
    assert.equal(elements.get('preset-list').children.length, 2);
    assert.match(
      elements.get('preset-autoplay-warning').textContent,
      /preset “demo” starts automatically/,
    );

    // Save current active sequence as a new preset via visible controls.
    const input = elements.get('preset-name-input');
    const save = elements.get('preset-save-button');
    input.value = 'swirl';
    input.dispatch('input');
    assert.equal(save.disabled, false);
    save.dispatch('click');
    await waitUntil(
      () =>
        app.store.getState().presetLibrary.names.includes('swirl') &&
        app.store.getState().presetLibrary.busy === null,
      'saved preset listed after device readback',
    );
    const saveCommands = fake.commands
      .slice(3)
      .map((command) => command.opcode)
      .filter((opcode) =>
        [
          OPCODE.SAVE_PRESET,
          OPCODE.LIST_PRESETS,
          OPCODE.GET_STATUS,
        ].includes(opcode),
      );
    assert.deepEqual(saveCommands.slice(0, 3), [
      OPCODE.SAVE_PRESET,
      OPCODE.LIST_PRESETS,
      OPCODE.GET_STATUS,
    ]);
    assert.deepEqual(
      fake.commands.find((command) => command.opcode === OPCODE.SAVE_PRESET).args,
      { name: 'swirl' },
    );
    assert.equal(input.value, '', 'name input cleared after confirmed readback');
    assert.match(
      app.store.getState().presetLibrary.message,
      /Saved preset “swirl” on the device\. Preset list read back from the device/,
    );
    assert.deepEqual(
      elements
        .get('preset-list')
        .querySelectorAll('.preset-item-name')
        .map((el) => el.textContent),
      ['alpha', 'demo', 'swirl'],
    );
  } finally {
    await closeApp(app, elements);
  }
});

test('app save failure shows plain device error and never lists a phantom preset', async () => {
  const fake = makeFakePresetGatt({ presets: { demo: { steps: 2 } } });
  const { elements, app } = await openApp(fake);
  try {
    fake.state.failNext[OPCODE.SAVE_PRESET] = ERR_STORAGE_IO;
    const input = elements.get('preset-name-input');
    input.value = 'broken';
    input.dispatch('input');
    elements.get('preset-save-button').dispatch('click');
    await waitUntil(
      () =>
        app.store.getState().presetLibrary.busy === null &&
        app.store.getState().presetLibrary.error !== null,
      'save failure surfaced',
    );
    assert.deepEqual(app.store.getState().presetLibrary.names, ['demo']);
    assert.equal(app.store.getState().presetLibrary.error.code, ERR_STORAGE_IO);
    assert.match(
      elements.get('preset-library-error').textContent,
      /ERR_STORAGE_IO/,
    );
    assert.match(
      elements.get('preset-library-error').textContent,
      /Save preset “broken” was rejected by the device/,
    );
    assert.match(elements.get('preset-library-message').textContent, /Preset list unchanged/);
    assert.equal(input.value, 'broken', 'name remains for correction/retry');
    assert.equal(
      elements.get('preset-list').children.length,
      1,
      'failed save did not add a local row',
    );
    assert.equal(fake.state.presets.has('broken'), false);
  } finally {
    await closeApp(app, elements);
  }
});

test('disconnect during save shows an error, clears the list and never falsely lists the preset', async () => {
  const fake = makeFakePresetGatt({ presets: { demo: { steps: 2 } } });
  const { elements, app } = await openApp(fake);
  try {
    fake.state.delayOnceMs[OPCODE.SAVE_PRESET] = 60;
    const input = elements.get('preset-name-input');
    input.value = 'interrupted';
    input.dispatch('input');
    elements.get('preset-save-button').dispatch('click');
    await waitUntil(
      () => fake.commands.some((command) => command.opcode === OPCODE.SAVE_PRESET),
      'SAVE_PRESET sent',
    );
    elements.get('disconnect-button').dispatch('click');
    await waitUntil(
      () =>
        app.store.getState().connection === 'disconnected' &&
        app.store.getState().error !== null &&
        app.store.getState().presetLibrary.error !== null,
      'disconnect interruption error shown',
    );
    assert.equal(app.store.getState().presetLibrary.loaded, false);
    assert.deepEqual(app.store.getState().presetLibrary.names, []);
    assert.equal(elements.get('preset-list').children.length, 0);
    assert.match(
      elements.get('preset-library-error').textContent,
      /interrupted by the Bluetooth disconnect/,
    );
    assert.match(
      elements.get('preset-library-message').textContent,
      /preset list cleared on disconnect/i,
    );
    assert.doesNotMatch(app.store.getState().presetLibrary.message, /Saved preset.*interrupted/);
    // Wait out the mocked device's delayed response; the page stays truthful.
    await sleepMs(80);
    await flush();
    assert.equal(app.store.getState().connection, 'disconnected');
    assert.equal(elements.get('preset-list').children.length, 0);
  } finally {
    await closeApp(app, elements);
  }
});

test('disconnect during load shows an unconfirmed error, clears the list and never pretends it succeeded', async () => {
  const fake = makeFakePresetGatt({ presets: { demo: { steps: 2 } } });
  const { elements, app } = await openApp(fake);
  try {
    fake.state.delayOnceMs[OPCODE.LOAD_PRESET] = 60;
    presetButton(elements, 'load', 'demo').dispatch('click');
    elements.get('preset-confirm-ok').dispatch('click');
    await waitUntil(
      () => fake.commands.some((command) => command.opcode === OPCODE.LOAD_PRESET),
      'LOAD_PRESET sent',
    );
    elements.get('disconnect-button').dispatch('click');
    await waitUntil(
      () =>
        app.store.getState().connection === 'disconnected' &&
        app.store.getState().error !== null &&
        app.store.getState().presetLibrary.error !== null,
      'disconnect interruption error shown',
    );
    assert.equal(app.store.getState().presetLibrary.loaded, false);
    assert.deepEqual(app.store.getState().presetLibrary.names, []);
    assert.equal(app.store.getState().status, null);
    assert.equal(elements.get('preset-list').children.length, 0);
    assert.match(
      elements.get('preset-library-error').textContent,
      /Load preset “demo” was interrupted by the Bluetooth disconnect/,
    );
    assert.match(
      app.store.getState().presetLibrary.message,
      /status cleared on disconnect/i,
    );
    await sleepMs(80);
    await flush();
    assert.equal(app.store.getState().connection, 'disconnected');
    assert.deepEqual(app.store.getState().presetLibrary.names, []);
  } finally {
    await closeApp(app, elements);
  }
});

test('load preset uses confirmation, refreshes device status and reports corrupt/missing errors clearly', async () => {
  const fake = makeFakePresetGatt({
    presets: {
      demo: { steps: 3, loop_mode: LOOP_MODE.REPEAT, loop_count: 2 },
    },
  });
  fake.state.presets.set('corrupt', { steps: 1 });
  const { elements, app } = await openApp(fake);
  try {
    // Mark local editor dirty so the load confirmation warns without uploading.
    app.store.setState({
      sequence: {
        loop_mode: LOOP_MODE.ONCE,
        loop_count: 0,
        steps: [
          {
            duration_ms: 1000,
            motors: [DEFAULT_MOTOR, DEFAULT_MOTOR, DEFAULT_MOTOR],
          },
        ],
      },
    });
    presetButton(elements, 'load', 'demo').dispatch('click');
    assert.equal(elements.get('preset-confirm-dialog').hidden, false);
    assert.match(elements.get('preset-confirm-warning').textContent, /unsaved edits/);
    assert.equal(
      fake.commands.filter((command) => command.opcode === OPCODE.LOAD_PRESET).length,
      0,
      'nothing sent before confirmation',
    );
    elements.get('preset-confirm-ok').dispatch('click');
    await waitUntil(
      () =>
        app.store.getState().presetLibrary.busy === null &&
        app.store.getState().status.seq_step_count === 3,
      'loaded preset and refreshed status',
    );
    assert.equal(
      fake.commands.filter((command) => command.opcode === OPCODE.LOAD_PRESET).length,
      1,
    );
    assert.equal(
      fake.commands.find((command) => command.opcode === OPCODE.LOAD_PRESET).args.name,
      'demo',
    );
    assert.match(
      app.store.getState().presetLibrary.message,
      /Loaded preset “demo”.*not started.*editor is unchanged.*Press Play/,
    );
    assert.equal(app.store.getState().status.mode, MODE.IDLE, 'load does not auto-start');
    assert.equal(app.store.getState().presetLibrary.names.length, 2);

    // Corrupt blob error from the device is plain, list stays unchanged and page keeps working.
    fake.state.failNext[OPCODE.LOAD_PRESET] = ERR_PRESET_INVALID;
    presetButton(elements, 'load', 'corrupt').dispatch('click');
    elements.get('preset-confirm-ok').dispatch('click');
    await waitUntil(
      () =>
        app.store.getState().presetLibrary.busy === null &&
        app.store.getState().presetLibrary.error?.code === ERR_PRESET_INVALID &&
        app.store.getState().status.error_code === ERR_PRESET_INVALID,
      'corrupt load error and latched status error',
    );
    assert.deepEqual(app.store.getState().presetLibrary.names, ['corrupt', 'demo']);
    assert.match(elements.get('preset-library-error').textContent, /ERR_PRESET_INVALID/);
    assert.match(
      elements.get('preset-library-error').textContent,
      /Load preset “corrupt” was rejected by the device; the previous active sequence is unchanged/,
    );
    assert.equal(elements.get('preset-device-error').hidden, false);
    assert.match(elements.get('preset-device-error').textContent, /corrupt, truncated.*version/);

    // Missing preset error names ERR_PRESET_NOT_FOUND and leaves list as reported.
    fake.state.failNext[OPCODE.LOAD_PRESET] = ERR_PRESET_NOT_FOUND;
    presetButton(elements, 'load', 'corrupt').dispatch('click');
    elements.get('preset-confirm-ok').dispatch('click');
    await waitUntil(
      () =>
        app.store.getState().presetLibrary.busy === null &&
        app.store.getState().presetLibrary.error?.code === ERR_PRESET_NOT_FOUND,
      'missing preset error',
    );
    assert.match(elements.get('preset-library-error').textContent, /ERR_PRESET_NOT_FOUND/);
    assert.match(elements.get('preset-device-error').textContent, /not found|missing/);
    assert.equal(elements.get('error-message').hidden, false);
  } finally {
    await closeApp(app, elements);
  }
});

test('delete and autoplay toggles wait for ACK and device readback; warnings name the preset', async () => {
  const fake = makeFakePresetGatt({
    presets: { demo: { steps: 2 }, other: { steps: 1 } },
  });
  const { elements, app } = await openApp(fake);
  try {
    // Enable autoplay for demo after explicit warning naming demo.
    presetButton(elements, 'autoplay', 'demo').dispatch('click');
    assert.match(
      elements.get('preset-confirm-warning').textContent,
      /preset “demo” at power-up.*no web app or Bluetooth/s,
    );
    assert.equal(
      fake.commands.filter((command) => command.opcode === OPCODE.SET_AUTOPLAY).length,
      0,
    );
    elements.get('preset-confirm-ok').dispatch('click');
    await waitUntil(
      () =>
        app.store.getState().presetLibrary.busy === null &&
        app.store.getState().presetLibrary.autoplay_enabled === 1,
      'autoplay enabled after readback',
    );
    const autoplayCommand = fake.commands.find(
      (command) => command.opcode === OPCODE.SET_AUTOPLAY,
    );
    assert.deepEqual(autoplayCommand.args, { enabled: 1, name: 'demo' });
    assert.equal(app.store.getState().presetLibrary.autoplay_name, 'demo');
    assert.match(
      elements.get('preset-autoplay-warning').textContent,
      /ON: preset “demo” starts automatically/,
    );
    assert.match(presetButton(elements, 'autoplay', 'demo').textContent, /Disable/);
    assert.match(
      app.store.getState().presetLibrary.message,
      /Enabled autoplay for preset “demo”/,
    );

    // Deleting demo warns about autoplay disable, removes after ACK+LIST, and updates flags.
    presetButton(elements, 'delete', 'demo').dispatch('click');
    assert.match(
      elements.get('preset-confirm-warning').textContent,
      /current autoplay preset.*automatically disables autoplay/,
    );
    elements.get('preset-confirm-ok').dispatch('click');
    await waitUntil(
      () =>
        app.store.getState().presetLibrary.busy === null &&
        app.store.getState().presetLibrary.names.length === 1,
      'delete completed after device list',
    );
    assert.deepEqual(app.store.getState().presetLibrary.names, ['other']);
    assert.equal(app.store.getState().presetLibrary.autoplay_enabled, 0);
    assert.equal(app.store.getState().presetLibrary.autoplay_name, '');
    assert.match(
      app.store.getState().presetLibrary.message,
      /Deleted preset “demo” on the device\. The device automatically disabled autoplay\. Preset list read back/,
    );
    const deleteIndex = fake.commands.findIndex(
      (command) => command.opcode === OPCODE.DELETE_PRESET,
    );
    assert.equal(fake.commands[deleteIndex + 1].opcode, OPCODE.LIST_PRESETS);

    // Autoplay enable rejected by device does not change UI flags/list.
    fake.state.failNext[OPCODE.SET_AUTOPLAY] = ERR_PRESET_NOT_FOUND;
    presetButton(elements, 'autoplay', 'other').dispatch('click');
    elements.get('preset-confirm-ok').dispatch('click');
    await waitUntil(
      () =>
        app.store.getState().presetLibrary.busy === null &&
        app.store.getState().presetLibrary.error?.code === ERR_PRESET_NOT_FOUND,
      'autoplay rejection surfaced',
    );
    assert.equal(app.store.getState().presetLibrary.autoplay_enabled, 0);
    assert.deepEqual(app.store.getState().presetLibrary.names, ['other']);
    assert.match(elements.get('preset-library-error').textContent, /ERR_PRESET_NOT_FOUND/);
  } finally {
    await closeApp(app, elements);
  }
});

test('disconnect during post-ACK preset list readback reports an acknowledged-but-interrupted error', async () => {
  const cases = [
    {
      label: 'save',
      triggerOpcode: OPCODE.SAVE_PRESET,
      start: (elements) => {
        const input = elements.get('preset-name-input');
        input.value = 'readback';
        input.dispatch('input');
        elements.get('preset-save-button').dispatch('click');
      },
      context: /Save preset “readback” was acknowledged by the device, but the preset list readback was interrupted by the Bluetooth disconnect/,
      messagePattern: /list readback interrupted/i,
    },
    {
      label: 'delete',
      triggerOpcode: OPCODE.DELETE_PRESET,
      start: (elements) => {
        presetButton(elements, 'delete', 'demo').dispatch('click');
        elements.get('preset-confirm-ok').dispatch('click');
      },
      context: /Delete preset “demo” was acknowledged by the device, but the preset list readback was interrupted by the Bluetooth disconnect/,
      messagePattern: /list readback interrupted/i,
    },
    {
      label: 'autoplay',
      triggerOpcode: OPCODE.SET_AUTOPLAY,
      start: (elements) => {
        presetButton(elements, 'autoplay', 'demo').dispatch('click');
        elements.get('preset-confirm-ok').dispatch('click');
      },
      context: /autoplay change for preset “demo” was acknowledged by the device, but the preset list readback was interrupted by the Bluetooth disconnect/i,
      messagePattern: /list readback interrupted/i,
    },
  ];

  for (const scenario of cases) {
    const fake = makeFakePresetGatt({ presets: { demo: { steps: 2 } } });
    const { elements, app } = await openApp(fake);
    try {
      const listBefore = fake.commands.filter(
        (command) => command.opcode === OPCODE.LIST_PRESETS,
      ).length;
      fake.state.delayOnceMs[OPCODE.LIST_PRESETS] = 60;
      scenario.start(elements);
      await waitUntil(
        () =>
          fake.commands.some((command) => command.opcode === scenario.triggerOpcode) &&
          fake.commands.filter((command) => command.opcode === OPCODE.LIST_PRESETS).length >
            listBefore,
        `${scenario.label} ACK then list readback issued`,
      );
      elements.get('disconnect-button').dispatch('click');
      await waitUntil(
        () =>
          app.store.getState().connection === 'disconnected' &&
          app.store.getState().presetLibrary.error !== null,
        `${scenario.label} readback disconnect error shown`,
      );
      assert.equal(app.store.getState().presetLibrary.loaded, false);
      assert.deepEqual(app.store.getState().presetLibrary.names, []);
      assert.equal(elements.get('preset-list').children.length, 0);
      assert.match(elements.get('preset-library-error').textContent, scenario.context);
      assert.match(app.store.getState().presetLibrary.message, scenario.messagePattern);
      await sleepMs(80);
      await flush();
      assert.deepEqual(app.store.getState().presetLibrary.names, []);
      assert.equal(elements.get('preset-list').children.length, 0);
    } finally {
      await closeApp(app, elements);
    }
  }
});

test('disconnect during post-ACK load status readback reports an acknowledged-but-interrupted error', async () => {
  const fake = makeFakePresetGatt({ presets: { demo: { steps: 2 } } });
  const { elements, app } = await openApp(fake);
  try {
    fake.state.delayOnceMs[OPCODE.GET_STATUS] = 60;
    presetButton(elements, 'load', 'demo').dispatch('click');
    elements.get('preset-confirm-ok').dispatch('click');
    await waitUntil(
      () =>
        fake.commands.some((command) => command.opcode === OPCODE.LOAD_PRESET) &&
        fake.commands.filter((command) => command.opcode === OPCODE.GET_STATUS).length >= 2,
      'load ACK then status readback issued',
    );
    elements.get('disconnect-button').dispatch('click');
    await waitUntil(
      () =>
        app.store.getState().connection === 'disconnected' &&
        app.store.getState().presetLibrary.error !== null,
      'status readback disconnect error shown',
    );
    assert.equal(app.store.getState().presetLibrary.loaded, false);
    assert.deepEqual(app.store.getState().presetLibrary.names, []);
    assert.equal(app.store.getState().status, null);
    assert.equal(elements.get('preset-list').children.length, 0);
    assert.match(
      elements.get('preset-library-error').textContent,
      /Load preset “demo” was acknowledged by the device, but device status readback was interrupted by the Bluetooth disconnect/,
    );
    assert.match(app.store.getState().presetLibrary.message, /status readback interrupted/i);
    await sleepMs(80);
    await flush();
    assert.deepEqual(app.store.getState().presetLibrary.names, []);
  } finally {
    await closeApp(app, elements);
  }
});

test('transport timeouts during save and load show unconfirmed errors and load refreshes status', async () => {
  // Save timeout: unconfirmed, list unchanged, no phantom preset.
  {
    const fake = makeFakePresetGatt({ presets: { demo: { steps: 2 } } });
    const { elements, app } = await openApp(fake);
    try {
      fake.state.delayOnceMs[OPCODE.SAVE_PRESET] = 1120;
      const input = elements.get('preset-name-input');
      input.value = 'slow';
      input.dispatch('input');
      elements.get('preset-save-button').dispatch('click');
      await waitUntil(
        () =>
          app.store.getState().presetLibrary.busy === null &&
          app.store.getState().presetLibrary.error !== null,
        'save timeout surfaced',
        3000,
      );
      assert.equal(app.store.getState().presetLibrary.error.kind, 'timeout');
      assert.deepEqual(app.store.getState().presetLibrary.names, ['demo']);
      assert.equal(elements.get('preset-list').children.length, 1);
      assert.match(
        elements.get('preset-library-error').textContent,
        /Save preset “slow” was interrupted or not confirmed/,
      );
      assert.match(
        elements.get('preset-library-error').textContent,
        /did not respond in time/,
      );
      assert.match(elements.get('preset-library-message').textContent, /Preset list unchanged/);
      assert.notEqual(input.value, '', 'name retained after unconfirmed save');
      await sleepMs(160);
      await flush();
      assert.deepEqual(app.store.getState().presetLibrary.names, ['demo']);
      assert.equal(elements.get('preset-list').children.length, 1);
    } finally {
      await closeApp(app, elements);
    }
  }

  // Load timeout: unconfirmed error and an explicit GET_STATUS refresh follows.
  {
    const fake = makeFakePresetGatt({ presets: { demo: { steps: 2 } } });
    const { elements, app } = await openApp(fake);
    try {
      fake.state.delayOnceMs[OPCODE.LOAD_PRESET] = 1120;
      presetButton(elements, 'load', 'demo').dispatch('click');
      elements.get('preset-confirm-ok').dispatch('click');
      await waitUntil(
        () =>
          app.store.getState().presetLibrary.busy === null &&
          app.store.getState().presetLibrary.error !== null,
        'load timeout surfaced',
        3000,
      );
      assert.equal(app.store.getState().presetLibrary.error.kind, 'timeout');
      assert.deepEqual(app.store.getState().presetLibrary.names, ['demo']);
      assert.equal(elements.get('preset-list').children.length, 1);
      assert.match(
        elements.get('preset-library-error').textContent,
        /Load preset “demo” was interrupted or not confirmed/,
      );
      assert.match(
        elements.get('preset-library-error').textContent,
        /did not respond in time/,
      );
      assert.match(app.store.getState().presetLibrary.message, /Preset load failed/);
      const loadIndex = fake.commands.findIndex(
        (command) => command.opcode === OPCODE.LOAD_PRESET,
      );
      await waitUntil(
        () =>
          fake.commands
            .slice(loadIndex + 1)
            .some((command) => command.opcode === OPCODE.GET_STATUS),
        'status refresh after load timeout',
      );
      await sleepMs(160);
      await flush();
      assert.deepEqual(app.store.getState().presetLibrary.names, ['demo']);
      assert.equal(elements.get('preset-list').children.length, 1);
    } finally {
      await closeApp(app, elements);
    }
  }
});

test('reconnect never renders a stale cached list; refresh failures clear and explain', async () => {
  const fake = makeFakePresetGatt({ presets: { old: { steps: 1 } } });
  const { elements, app } = await openApp(fake);
  try {
    assert.deepEqual(app.store.getState().presetLibrary.names, ['old']);
    assert.equal(elements.get('preset-list').children.length, 1);

    // Disconnect clears the device-derived list immediately.
    elements.get('disconnect-button').dispatch('click');
    await waitUntil(
      () => app.store.getState().connection === 'disconnected',
      'disconnected',
    );
    assert.deepEqual(app.store.getState().presetLibrary.names, []);
    assert.equal(app.store.getState().presetLibrary.loaded, false);
    assert.equal(elements.get('preset-list').children.length, 0);

    // Device preset storage changed while disconnected; delay the new LIST so
    // we can assert the old list is never shown during reconnect.
    fake.state.presets = new Map([['fresh', { steps: 1 }]]);
    fake.state.status = makeStatus();
    fake.state.delayOnceMs[OPCODE.LIST_PRESETS] = 50;
    elements.get('connect-button').dispatch('click');
    await waitUntil(
      () =>
        app.store.getState().connection === 'connected' &&
        app.store.getState().presetLibrary.loading === true,
      'reconnected while list loads',
    );
    assert.deepEqual(app.store.getState().presetLibrary.names, []);
    assert.equal(elements.get('preset-list').children.length, 0);
    assert.match(elements.get('preset-status-summary').textContent, /Reading the preset list/);
    await waitUntil(
      () => app.store.getState().presetLibrary.loaded === true,
      'fresh list loaded',
    );
    assert.deepEqual(app.store.getState().presetLibrary.names, ['fresh']);
    assert.equal(
      elements
        .get('preset-list')
        .querySelectorAll('.preset-item-name')
        .map((el) => el.textContent)
        .join(','),
      'fresh',
    );

    // Refresh failure clears the list and surfaces a plain error.
    fake.state.failNext[OPCODE.LIST_PRESETS] = ERR_STORAGE_IO;
    elements.get('preset-refresh-button').dispatch('click');
    await waitUntil(
      () =>
        app.store.getState().presetLibrary.loading === false &&
        app.store.getState().presetLibrary.error?.code === ERR_STORAGE_IO,
      'refresh failure surfaced',
    );
    assert.equal(app.store.getState().presetLibrary.loaded, false);
    assert.deepEqual(app.store.getState().presetLibrary.names, []);
    assert.equal(elements.get('preset-list').children.length, 0);
    assert.match(elements.get('preset-library-error').textContent, /ERR_STORAGE_IO/);
    assert.match(
      elements.get('preset-library-error').textContent,
      /Could not read the preset list from the device; the local preset list was cleared/,
    );

    // Successful refresh repopulates from the device again.
    elements.get('preset-refresh-button').dispatch('click');
    await waitUntil(
      () => app.store.getState().presetLibrary.loaded === true,
      'manual refresh restored list',
    );
    assert.deepEqual(app.store.getState().presetLibrary.names, ['fresh']);
    assert.equal(app.store.getState().presetLibrary.error, null);
  } finally {
    await closeApp(app, elements);
  }
});

test('boot corruption/missing error status is shown in plain language without breaking the page', async () => {
  for (const [code, pattern] of [
    [ERR_PRESET_INVALID, /corrupt, truncated.*version/],
    [ERR_PRESET_NOT_FOUND, /not found|missing/],
  ]) {
    const fake = makeFakePresetGatt({
      presets: {},
      status: { error_code: code },
    });
    const { elements, app } = await openApp(fake);
    try {
      assert.equal(app.store.getState().connection, 'connected');
      assert.equal(elements.get('preset-device-error').hidden, false);
      assert.match(elements.get('preset-device-error').textContent, pattern);
      assert.match(elements.get('device-error-code').textContent, /ERR_PRESET_/);
      // The list still loads (empty) and refresh remains usable.
      assert.deepEqual(app.store.getState().presetLibrary.names, []);
      assert.equal(elements.get('preset-refresh-button').disabled, false);
      assert.match(elements.get('preset-empty').textContent, /No presets stored/);
    } finally {
      await closeApp(app, elements);
    }
  }
});
