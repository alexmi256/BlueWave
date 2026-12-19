import test from 'node:test';
import assert from 'node:assert/strict';

import * as p from '../../web/js/protocol.js';
import { initApp } from '../../web/js/app.js';
import {
  MIN_LIVE_UPDATE_INTERVAL_MS,
  buildSetMotorCommand,
  buildSetRunCommand,
  controlLimitsFromInfo,
  createInitialMotors,
  createLiveUpdateCoalescer,
  isMotorFitted,
} from '../../web/js/motor-controls.js';
import {
  buildPanelViewModel,
  mountMotorPanel,
  mountMotorPanels,
} from '../../web/js/motor-panel.js';
import { createStore } from '../../web/js/store.js';
import {
  FakeElement,
  createFakeContainer,
  createFakeTemplate,
} from './fake-dom.mjs';

const {
  OPCODE,
  WAVEFORM,
  MODE,
  STATUS_FLAG,
  ERR_OK,
  ERR_OUT_OF_RANGE,
  SERVICE_UUID,
  COMMAND_RX_UUID,
  STATUS_TX_UUID,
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

const MOTOR_DEFAULT = Object.freeze({
  waveform: WAVEFORM.OFF,
  frequency_hz: 200,
  amplitude_pct: 0,
  phase_deg: 0,
  ramp_ms: 50,
});

const MOTOR_1 = Object.freeze({
  waveform: WAVEFORM.SINE,
  frequency_hz: 120,
  amplitude_pct: 8,
  phase_deg: 15,
  ramp_ms: 50,
});

const MOTOR_2 = Object.freeze({
  waveform: WAVEFORM.TRIANGLE,
  frequency_hz: 180,
  amplitude_pct: 6,
  phase_deg: 90,
  ramp_ms: 80,
});

const MOTOR_3 = Object.freeze({
  waveform: WAVEFORM.PULSE,
  frequency_hz: 240,
  amplitude_pct: 4,
  phase_deg: 180,
  ramp_ms: 120,
});

function makeStatus(overrides = {}) {
  return {
    mode: MODE.LIVE,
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
    motors: [MOTOR_1, MOTOR_2, MOTOR_3],
    ...overrides,
  };
}

async function flush() {
  for (let i = 0; i < 8; i += 1) {
    await new Promise((resolve) => setImmediate(resolve));
  }
}

function waitMs(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitUntil(predicate, label, timeoutMs = 1500) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await flush();
  }
  throw new Error(`timed out waiting for ${label}`);
}

function makeManualClock() {
  let now = 0;
  let nextId = 1;
  const timers = new Map();
  return {
    now: () => now,
    setTimeout(fn, ms) {
      const id = nextId;
      nextId += 1;
      timers.set(id, { at: now + ms, fn });
      return id;
    },
    clearTimeout(id) {
      timers.delete(id);
    },
    advance(ms) {
      const target = now + ms;
      for (;;) {
        let earliest = null;
        for (const [id, timer] of timers) {
          if (
            timer.at <= target &&
            (earliest === null ||
              timer.at < earliest.timer.at ||
              (timer.at === earliest.timer.at && id < earliest.id))
          ) {
            earliest = { id, timer };
          }
        }
        if (earliest === null) break;
        timers.delete(earliest.id);
        now = earliest.timer.at;
        earliest.timer.fn();
      }
      now = target;
    },
    pendingCount() {
      return timers.size;
    },
  };
}

function makePanelHarness(initialState = {}) {
  const store = createStore({
    connection: 'connected',
    deviceInfo: INFO,
    status: makeStatus(),
    motors: [MOTOR_1, MOTOR_2, MOTOR_3],
    error: null,
    ...initialState,
  });
  const container = createFakeContainer();
  const updates = [];
  const panels = mountMotorPanels({
    doc: {},
    container,
    template: createFakeTemplate(),
    store,
    onUpdate: (motorIndex, update) =>
      updates.push({ motorIndex, ...update }),
  });
  const unsubscribe = store.subscribe((state) => {
    for (const panel of panels) panel.render(state);
  });
  return { store, container, panels, updates, unsubscribe };
}

test('three panels mount from one template with unique ids, values and slot mapping', () => {
  const { store, container, panels, updates, unsubscribe } = makePanelHarness();
  try {
    assert.equal(panels.length, 3);
    assert.equal(container.children.length, 3);
    const expectedValues = [120, 180, 240];
    for (let index = 0; index < 3; index += 1) {
      const panel = panels[index];
      const root = panel.root;
      const n = index + 1;
      assert.equal(container.children[index], root);
      assert.equal(panel.index, index);
      assert.equal(root.id, `motor-${n}-panel`);
      assert.equal(root.dataset.motorIndex, String(index));
      assert.equal(root.dataset.motorNumber, String(n));
      assert.equal(root.dataset.slot, String(index));
      assert.equal(root.dataset.fitted, 'true');
      assert.equal(root.dataset.disabled, 'false');
      assert.equal(root.getAttribute('aria-disabled'), 'false');
      assert.equal(
        root.querySelector('[data-role="title"]').textContent,
        `Motor ${n}`,
      );
      assert.equal(root.querySelector('[data-role="title"]').id, `motor-${n}-title`);
      assert.equal(root.getAttribute('aria-labelledby'), `motor-${n}-title`);
      assert.equal(
        root.querySelector('[data-role="slot"]').textContent,
        `Motor ${n} · TDM slot ${index}`,
      );
      assert.equal(
        root.querySelector('legend').textContent,
        `Motor ${n} controls`,
      );
      assert.equal(
        root.querySelector('[data-role="enabled-label"]').textContent,
        `Enable / run motor ${n}`,
      );
      assert.equal(root.querySelector('[data-control="enabled"]').id, `motor-${n}-enabled`);
      assert.equal(root.querySelector('[data-control="waveform"]').id, `motor-${n}-waveform`);
      const number = root.querySelector(
        '[data-field="frequency_hz"][data-kind="number"]',
      );
      const slider = root.querySelector(
        '[data-field="frequency_hz"][data-kind="slider"]',
      );
      assert.equal(number.id, `motor-${n}-frequency_hz`);
      assert.equal(slider.id, `motor-${n}-frequency_hz-slider`);
      assert.match(slider.getAttribute('aria-label'), new RegExp(`Motor ${n}`));
      assert.equal(number.value, String(expectedValues[index]));
      assert.equal(root.querySelector('[data-control="waveform"]').value, String(index + 1));
      const badge = root.querySelector('[data-role="fitted-badge"]');
      assert.equal(badge.hidden, true);
      assert.equal(root.querySelector('[data-role="fieldset"]').disabled, false);
      const view = buildPanelViewModel(
        {
          connection: 'connected',
          deviceInfo: INFO,
          status: makeStatus(),
          motors: [MOTOR_1, MOTOR_2, MOTOR_3],
        },
        index,
      );
      assert.equal(view.motorNumber, n);
      assert.equal(view.slot, index);
      assert.equal(view.fitted, true);
      assert.equal(view.fittedText, 'Fitted');
    }
    // The ids and titles are unique per panel.
    const ids = panels.flatMap((panel) => [
      panel.root.id,
      panel.root.querySelector('[data-role="title"]').id,
      panel.root.querySelector('[data-field="amplitude_pct"][data-kind="number"]')
        .id,
    ]);
    assert.equal(new Set(ids).size, ids.length);

    // Keyboard Enter in a number box commits only its own motor.
    const secondNumber = panels[1].root.querySelector(
      '[data-field="frequency_hz"][data-kind="number"]',
    );
    secondNumber.value = '230';
    secondNumber.dispatch('keydown', { key: 'Enter' });
    assert.equal(store.getState().motors[1].frequency_hz, 230);
    assert.equal(store.getState().motors[0].frequency_hz, MOTOR_1.frequency_hz);
    assert.equal(store.getState().motors[2].frequency_hz, MOTOR_3.frequency_hz);
    assert.equal(updates.length, 1);
    assert.equal(updates[0].motorIndex, 1);
    assert.equal(updates[0].motor.frequency_hz, 230);
    assert.equal(
      panels[0].root.querySelector('[data-field="frequency_hz"][data-kind="number"]')
        .getAttribute('aria-describedby'),
      'motor-1-frequency_hz-hint',
    );
  } finally {
    unsubscribe();
  }
});

test('active_mask 0b001 disables panels 2 and 3 with Not fitted; 0b111 enables all', () => {
  assert.equal(isMotorFitted(INFO, 0), true);
  assert.equal(isMotorFitted({ ...INFO, active_mask: 0x01 }, 0), true);
  assert.equal(isMotorFitted({ ...INFO, active_mask: 0x01 }, 1), false);
  assert.equal(isMotorFitted({ ...INFO, active_mask: 0x01 }, 2), false);
  assert.equal(isMotorFitted({ ...INFO, active_mask: 0x02 }, 1), true);
  assert.equal(isMotorFitted({ ...INFO, active_mask: 0x07 }, 2), true);
  assert.equal(isMotorFitted(null, 0), false);
  assert.throws(() => isMotorFitted(INFO, 3), RangeError);
  assert.throws(() => isMotorFitted(INFO, -1), RangeError);

  const single = {
    active_mask: 0x01,
  };
  const { store, panels, updates, unsubscribe } = makePanelHarness({
    deviceInfo: { ...INFO, ...single },
    status: makeStatus({ ...single }),
  });
  try {
    const [p1, p2, p3] = panels;
    assert.equal(p1.root.dataset.fitted, 'true');
    assert.equal(p1.root.dataset.disabled, 'false');
    assert.equal(p1.root.querySelector('[data-role="fieldset"]').disabled, false);
    assert.equal(p1.root.querySelector('[data-role="fitted-badge"]').hidden, true);
    assert.match(
      p1.root.querySelector('[data-role="state"]').textContent,
      /Connected — Live/,
    );

    for (const index of [1, 2]) {
      const panel = panels[index];
      const root = panel.root;
      assert.equal(root.dataset.fitted, 'false');
      assert.equal(root.dataset.disabled, 'true');
      assert.equal(root.getAttribute('aria-disabled'), 'true');
      assert.equal(root.classList.contains('is-unfitted'), true);
      assert.equal(root.querySelector('[data-role="fieldset"]').disabled, true);
      const badge = root.querySelector('[data-role="fitted-badge"]');
      assert.equal(badge.hidden, false);
      assert.equal(badge.textContent, 'Not fitted');
      const stateText = root.querySelector('[data-role="state"]').textContent;
      assert.match(stateText, /Not fitted/);
      assert.match(stateText, /active_mask 0x01/);
      assert.match(stateText, new RegExp(`TDM slot ${index}`));
      for (const input of [
        ...root.querySelectorAll('input'),
        ...root.querySelectorAll('select'),
      ]) {
        assert.equal(input.disabled, true);
      }
      // Values remain visible/read-only rather than being discarded.
      const number = root.querySelector(
        '[data-field="frequency_hz"][data-kind="number"]',
      );
      assert.equal(number.value, index === 1 ? '180' : '240');
    }

    // Programmatic events on a disabled panel are ignored (no state change,
    // no SET_MOTOR update).
    const disabledSlider = p3.root.querySelector(
      '[data-field="frequency_hz"][data-kind="slider"]',
    );
    disabledSlider.value = '900';
    disabledSlider.dispatch('input');
    const disabledWave = p3.root.querySelector('[data-control="waveform"]');
    disabledWave.value = String(WAVEFORM.OFF);
    disabledWave.dispatch('change');
    const disabledEnabled = p3.root.querySelector('[data-control="enabled"]');
    disabledEnabled.checked = false;
    disabledEnabled.dispatch('change');
    assert.equal(store.getState().motors[2].frequency_hz, MOTOR_3.frequency_hz);
    assert.equal(store.getState().motors[2].waveform, WAVEFORM.PULSE);
    assert.equal(updates.length, 0);

    // Re-reading INFO/status with the three-motor mask enables every panel.
    store.setState({
      deviceInfo: { ...INFO, active_mask: 0x07 },
      status: makeStatus({ active_mask: 0x07 }),
    });
    for (const panel of panels) {
      assert.equal(panel.root.dataset.fitted, 'true');
      assert.equal(panel.root.dataset.disabled, 'false');
      assert.equal(panel.root.querySelector('[data-role="fieldset"]').disabled, false);
      assert.equal(panel.root.querySelector('[data-role="fitted-badge"]').hidden, true);
    }
    const v2 = buildPanelViewModel(store.getState(), 1);
    assert.equal(v2.fitted, true);
    assert.equal(v2.fittedText, 'Fitted');
    assert.doesNotMatch(v2.stateText, /Not fitted/);
  } finally {
    unsubscribe();
  }
});

test('each motor has an independent latest-wins coalescer slot at <=20 Hz', async () => {
  assert.equal(MIN_LIVE_UPDATE_INTERVAL_MS, 50);
  const clock = makeManualClock();
  const sent = [];
  const coalescer = createLiveUpdateCoalescer({
    now: clock.now,
    setTimer: clock.setTimeout,
    clearTimer: clock.clearTimeout,
    send: async (motorIndex, update) => {
      sent.push({
        at: clock.now(),
        motorIndex,
        frequency_hz: update.motor.frequency_hz,
      });
    },
  });
  let maxPending = 0;
  let maxInFlight = 0;
  for (let step = 0; step < 100; step += 1) {
    if (step > 0) {
      clock.advance(10);
      await flush();
    }
    coalescer.queue(0, {
      motor: { ...MOTOR_DEFAULT, frequency_hz: 300 + step },
      ensureRun: false,
    });
    coalescer.queue(1, {
      motor: { ...MOTOR_DEFAULT, frequency_hz: 500 + step },
      ensureRun: false,
    });
    coalescer.queue(2, {
      motor: { ...MOTOR_DEFAULT, frequency_hz: 700 + step },
      ensureRun: false,
    });
    maxPending = Math.max(maxPending, coalescer.pendingCount());
    maxInFlight = Math.max(maxInFlight, coalescer.inFlightCount());
    assert.ok(coalescer.pendingCount() <= 3);
    assert.ok(coalescer.inFlightCount() <= 3);
    await flush();
  }
  assert.ok(maxPending <= 3);
  assert.ok(maxInFlight <= 3);
  assert.equal(coalescer.pendingUpdate(0).motor.frequency_hz, 399);
  assert.equal(coalescer.pendingUpdate(1).motor.frequency_hz, 599);
  assert.equal(coalescer.pendingUpdate(2).motor.frequency_hz, 799);
  clock.advance(10);
  await flush();

  for (let motorIndex = 0; motorIndex < 3; motorIndex += 1) {
    const entries = sent.filter((entry) => entry.motorIndex === motorIndex);
    assert.equal(entries.length, 21, `motor ${motorIndex + 2} sends`);
    const base = [300, 500, 700][motorIndex];
    for (let i = 0; i < entries.length; i += 1) {
      assert.ok(entries[i].frequency_hz >= base);
      assert.ok(entries[i].frequency_hz < base + 100);
      if (i > 0) {
        assert.ok(
          entries[i].at - entries[i - 1].at >= 50,
          `motor ${motorIndex} spacing ${entries[i].at - entries[i - 1].at}`,
        );
      }
    }
    assert.equal(entries.at(-1).frequency_hz, base + 99);
  }
  assert.equal(sent.length, 63);
  assert.equal(coalescer.isIdle(0), true);
  assert.equal(coalescer.isIdle(1), true);
  assert.equal(coalescer.isIdle(2), true);
  assert.equal(clock.pendingCount(), 0);
});

test('SET_MOTOR targets motor_index 1/2/3 with each panel payload and global SET_RUN', () => {
  const limits = controlLimitsFromInfo(INFO);
  const motors = [
    {
      waveform: WAVEFORM.SINE,
      frequency_hz: 250,
      amplitude_pct: 5,
      phase_deg: 10,
      ramp_ms: 50,
    },
    {
      waveform: WAVEFORM.TRIANGLE,
      frequency_hz: 180,
      amplitude_pct: 7,
      phase_deg: 120,
      ramp_ms: 100,
    },
    {
      waveform: WAVEFORM.PULSE,
      frequency_hz: 240,
      amplitude_pct: 9,
      phase_deg: 300,
      ramp_ms: 200,
    },
  ];
  for (let index = 0; index < 3; index += 1) {
    const command = buildSetMotorCommand(index, motors[index], limits);
    assert.equal(command.opcode, OPCODE.SET_MOTOR);
    assert.equal(command.args.motor_index, index + 1);
    assert.deepEqual(command.args.params, motors[index]);
    const frame = p.encodeCommandFrame(index + 1, command.opcode, command.args, {
      maxFrequencyHz: 1000,
    });
    const decoded = p.decodeCommandFrame(frame, { maxFrequencyHz: 1000 });
    assert.equal(decoded.opcode, OPCODE.SET_MOTOR);
    assert.equal(decoded.args.motor_index, index + 1);
    assert.deepEqual(decoded.args.params, motors[index]);
  }
  // The run latch is global in protocol v1 (there is no per-motor run field).
  assert.deepEqual(buildSetRunCommand(1, 100, limits), {
    opcode: OPCODE.SET_RUN,
    args: { run: 1, ramp_ms: 100 },
  });
});

function makeFakeGatt(initial = {}) {
  const state = {
    info: { ...INFO, ...(initial.info ?? {}) },
    status: makeStatus(initial.status ?? {}),
    failMotorIndex: null,
    commands: [],
  };
  const rxListeners = new Map();
  const txListeners = new Map();
  const deviceListeners = new Map();
  const assembler = new p.ChunkAssembler();

  const tx = {
    value: null,
    async startNotifications() {},
    addEventListener(type, fn) {
      if (!txListeners.has(type)) txListeners.set(type, new Set());
      txListeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      txListeners.get(type)?.delete(fn);
    },
    emitValue(bytes) {
      this.value = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
      for (const fn of Array.from(txListeners.get('characteristicvaluechanged') ?? [])) {
        fn({ target: this });
      }
    },
  };

  function emitResponse(command, data, result = ERR_OK) {
    const frame = p.encodeResponseFrame(
      command.seq,
      command.opcode,
      result,
      data,
    );
    for (const chunk of p.splitChunks(frame)) tx.emitValue(chunk);
  }

  const rx = {
    async writeValueWithResponse(data) {
      const frame = assembler.feed(data);
      if (!frame) return;
      const command = p.decodeCommandFrame(frame);
      state.commands.push(command);
      switch (command.opcode) {
        case OPCODE.INFO:
          emitResponse(command, state.info);
          return;
        case OPCODE.GET_STATUS:
          emitResponse(command, state.status);
          return;
        case OPCODE.PING:
          emitResponse(command, { uptime_ms: 123456 });
          return;
        case OPCODE.LIST_PRESETS:
          emitResponse(command, {
            count: 0,
            autoplay_enabled: 0,
            autoplay_name: '',
            names: [],
          });
          return;
        case OPCODE.SET_MOTOR:
          emitResponse(
            command,
            undefined,
            state.failMotorIndex === command.args.motor_index
              ? ERR_OUT_OF_RANGE
              : ERR_OK,
          );
          return;
        case OPCODE.SET_RUN:
          emitResponse(command, undefined, ERR_OK);
          return;
        default:
          emitResponse(command, undefined, p.ERR_NOT_READY);
      }
    },
    async writeValueWithoutResponse() {
      throw new Error('Write Without Response should not be used');
    },
    addEventListener(type, fn) {
      if (!rxListeners.has(type)) rxListeners.set(type, new Set());
      rxListeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      rxListeners.get(type)?.delete(fn);
    },
  };

  const service = {
    async getCharacteristic(uuid) {
      if (uuid === COMMAND_RX_UUID) return rx;
      if (uuid === STATUS_TX_UUID) return tx;
      throw new Error(`unexpected characteristic ${uuid}`);
    },
  };
  const server = {
    async getPrimaryService(uuid) {
      if (uuid === SERVICE_UUID) return service;
      throw new Error(`unexpected service ${uuid}`);
    },
  };
  const gatt = {
    connected: false,
    async connect() {
      this.connected = true;
      return server;
    },
    disconnect() {
      if (!this.connected) return;
      this.connected = false;
      emitDevice('gattserverdisconnected');
    },
  };
  function emitDevice(type) {
    for (const fn of Array.from(deviceListeners.get(type) ?? [])) {
      fn({ target: device });
    }
  }
  const device = {
    name: 'BlueWave',
    gatt,
    addEventListener(type, fn) {
      if (!deviceListeners.has(type)) deviceListeners.set(type, new Set());
      deviceListeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      deviceListeners.get(type)?.delete(fn);
    },
  };
  const navigatorObj = {
    bluetooth: {
      async requestDevice() {
        return device;
      },
    },
  };
  return { state, navigatorObj };
}

function makeAppDocument(navigatorObj) {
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
  elements.set('motor-panels', createFakeContainer());
  elements.set('motor-panel-template', createFakeTemplate());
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
  return { doc, elements };
}

test('initApp mounts three panels, follows active_mask across reconnects and targets each motor', async () => {
  const fake = makeFakeGatt({
    info: { active_mask: 0x01 },
    status: {
      active_mask: 0x01,
      motors: [MOTOR_1, MOTOR_2, MOTOR_3],
    },
  });
  const { doc, elements } = makeAppDocument(fake.navigatorObj);
  const app = initApp(doc);
  try {
    assert.equal(app.panels.length, 3);
    assert.equal(app.panel, app.panels[0]);
    const connect = elements.get('connect-button');
    connect.dispatch('click');
    await waitUntil(
      () =>
        app.store.getState().connection === 'connected' &&
        app.store.getState().status !== null,
      'connected with status',
    );
    assert.equal(elements.get('fitted-motors').textContent, 'Motors 1 (active_mask 0x01)');
    assert.equal(app.panels[0].root.dataset.fitted, 'true');
    assert.equal(app.panels[1].root.dataset.fitted, 'false');
    assert.equal(app.panels[2].root.dataset.fitted, 'false');
    assert.equal(
      app.panels[2].root.querySelector('[data-role="fitted-badge"]').hidden,
      false,
    );
    assert.equal(
      app.panels[1].root.querySelector('[data-role="fieldset"]').disabled,
      true,
    );

    // The unfitted panel cannot send an update even if a queued update is
    // injected directly; no SET_MOTOR for its inactive slot reaches the device.
    const statusBefore = app.store.getState().status;
    app.coalescer.queue(1, {
      motor: { ...MOTOR_2, frequency_hz: 190 },
      ensureRun: false,
    });
    await flush();
    assert.equal(
      fake.state.commands.some(
        (command) =>
          command.opcode === OPCODE.SET_MOTOR && command.args.motor_index === 2,
      ),
      false,
    );
    assert.ok(app.store.getState().error);
    assert.match(app.store.getState().error.message, /not fitted/i);
    assert.equal(app.store.getState().status, statusBefore);
    app.coalescer.cancelAll();

    // Disconnect clears reported info; reconnect with the 3-motor profile
    // enables all three panels from the new INFO/GET_STATUS.
    elements.get('disconnect-button').dispatch('click');
    await waitUntil(
      () => app.store.getState().connection === 'disconnected',
      'disconnected',
    );
    for (const panel of app.panels) {
      assert.equal(panel.root.querySelector('[data-role="fieldset"]').disabled, true);
      assert.equal(panel.root.dataset.fitted, 'unknown');
      assert.equal(panel.root.querySelector('[data-role="fitted-badge"]').hidden, true);
    }
    fake.state.info = { ...INFO, active_mask: 0x07 };
    fake.state.status = makeStatus({ active_mask: 0x07 });
    connect.dispatch('click');
    await waitUntil(
      () =>
        app.store.getState().connection === 'connected' &&
        app.store.getState().deviceInfo?.active_mask === 0x07 &&
        app.store.getState().status !== null,
      'reconnected with 3-motor mask',
    );
    assert.equal(
      elements.get('fitted-motors').textContent,
      'Motors 1, 2, 3 (active_mask 0x07)',
    );
    for (const panel of app.panels) {
      assert.equal(panel.root.dataset.fitted, 'true');
      assert.equal(panel.root.querySelector('[data-role="fieldset"]').disabled, false);
      assert.equal(panel.root.querySelector('[data-role="fitted-badge"]').hidden, true);
    }
    assert.equal(app.store.getState().error?.code, undefined);
    assert.equal(
      app.store.getState().error?.message?.match(/not fitted/i) ?? null,
      null,
    );

    // Simultaneous edits on three panels each target their own motor index.
    const p1 = app.panels[0].root;
    const p2 = app.panels[1].root;
    const p3 = app.panels[2].root;
    const amp1 = p1.querySelector('[data-field="amplitude_pct"][data-kind="slider"]');
    const phase2 = p2.querySelector('[data-field="phase_deg"][data-kind="slider"]');
    const wave3 = p3.querySelector('[data-control="waveform"]');
    const before = fake.state.commands.length;
    amp1.value = '9';
    amp1.dispatch('input');
    phase2.value = '210';
    phase2.dispatch('input');
    wave3.value = String(WAVEFORM.SINE);
    wave3.dispatch('change');
    await waitMs(80);
    await flush();
    const setMotors = fake.state.commands
      .slice(before)
      .filter((command) => command.opcode === OPCODE.SET_MOTOR);
    assert.deepEqual(
      setMotors.map((command) => command.args.motor_index).sort(),
      [1, 2, 3],
    );
    const byIndex = new Map(
      setMotors.map((command) => [command.args.motor_index, command.args.params]),
    );
    // Slider values move on the 5-unit grid: 9 snaps to 10.
    assert.equal(byIndex.get(1).amplitude_pct, 10);
    assert.equal(byIndex.get(1).frequency_hz, MOTOR_1.frequency_hz);
    assert.equal(byIndex.get(2).phase_deg, 210);
    assert.equal(byIndex.get(2).amplitude_pct, MOTOR_2.amplitude_pct);
    assert.equal(byIndex.get(3).waveform, WAVEFORM.SINE);
    assert.equal(byIndex.get(3).frequency_hz, MOTOR_3.frequency_hz);
    const motors = app.store.getState().motors;
    assert.equal(motors[0].amplitude_pct, 10);
    assert.equal(motors[1].phase_deg, 210);
    assert.equal(motors[2].waveform, WAVEFORM.SINE);
    assert.equal(motors[0].phase_deg, MOTOR_1.phase_deg);
    assert.equal(motors[1].amplitude_pct, MOTOR_2.amplitude_pct);
    assert.equal(motors[2].amplitude_pct, MOTOR_3.amplitude_pct);

    // A rejected update on motor 2 rolls back only that panel and surfaces one
    // page-level error; a later success on motor 1 clears it.
    fake.state.failMotorIndex = 2;
    const errBefore = fake.state.commands.length;
    phase2.value = '45';
    phase2.dispatch('change');
    await waitMs(80);
    await flush();
    assert.ok(fake.state.commands.slice(errBefore).some(
      (command) =>
        command.opcode === OPCODE.SET_MOTOR && command.args.motor_index === 2,
    ));
    assert.equal(app.store.getState().error.code, ERR_OUT_OF_RANGE);
    assert.equal(elements.get('error-message').hidden, false);
    assert.match(elements.get('error-message').textContent, /ERR_OUT_OF_RANGE/);
    assert.equal(app.store.getState().motors[1].phase_deg, 210);
    assert.equal(
      p2.querySelector('[data-field="phase_deg"][data-kind="number"]').value,
      '210',
    );
    assert.equal(app.store.getState().motors[0].amplitude_pct, 10);
    assert.equal(app.store.getState().motors[2].waveform, WAVEFORM.SINE);

    fake.state.failMotorIndex = null;
    const freq1 = p1.querySelector('[data-field="frequency_hz"][data-kind="number"]');
    freq1.value = '240';
    freq1.dispatch('change');
    await waitMs(80);
    await flush();
    assert.equal(app.store.getState().error, null);
    assert.equal(elements.get('error-message').hidden, true);
    assert.equal(app.store.getState().motors[0].frequency_hz, 240);
    assert.equal(app.store.getState().motors[1].phase_deg, 210);
    assert.equal(app.store.getState().motors[2].frequency_hz, MOTOR_3.frequency_hz);
  } finally {
    const session = app.getSession();
    if (session) await session.disconnect();
    await flush();
  }
});

test('mountMotorPanel keeps the W4 single-panel replace contract', () => {
  const store = createStore({
    connection: 'connected',
    deviceInfo: INFO,
    status: makeStatus(),
    motors: [MOTOR_1, MOTOR_2, MOTOR_3],
  });
  const container = createFakeContainer();
  mountMotorPanel({
    doc: {},
    container,
    template: createFakeTemplate(),
    index: 0,
    store,
  });
  assert.equal(container.children.length, 1);
  mountMotorPanel({
    doc: {},
    container,
    template: createFakeTemplate(),
    index: 1,
    store,
  });
  assert.equal(container.children.length, 1);
  assert.equal(container.children[0].dataset.motorIndex, '1');
  assert.equal(createInitialMotors().length, 3);
});
