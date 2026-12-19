import test from 'node:test';
import assert from 'node:assert/strict';

import * as p from '../../web/js/protocol.js';
import { initApp } from '../../web/js/app.js';
import {
  CONTROL_LIMITS_DEFAULT,
  controlLimitsFromInfo,
  createInitialMotors,
  createLiveUpdateCoalescer,
  normalizePanelMotor,
} from '../../web/js/motor-controls.js';
import {
  DEFAULT_GLOBAL_CONTROLS,
  applyPhaseLinkChange,
  buildAllStopCommand,
  buildGlobalControlsViewModel,
  buildRestartLiveCommand,
  buildSetGlobalCommand,
  canLinkPhase,
  clampGlobalMasterAmplitude,
  clampGlobalRampMs,
  createGlobalUpdateCoalescer,
  createInitialGlobalControls,
  effectiveAmplitudeDetails,
  effectiveAmplitudePct,
  fittedMotorIndices,
  formatEffectiveAmplitude,
  globalFromStatus,
  normalizeGlobalControls,
  relativePhaseOffsets,
  rotateAllPhases,
  scaleAmplitudePct,
  wrapPhaseDegrees,
} from '../../web/js/global-controls.js';
import { mountGlobalControls } from '../../web/js/global-panel.js';
import { mountMotorPanels } from '../../web/js/motor-panel.js';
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
  LOOP_MODE,
  STATUS_FLAG,
  SERVICE_UUID,
  COMMAND_RX_UUID,
  STATUS_TX_UUID,
  ERR_OK,
  ERR_OUT_OF_RANGE,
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
  frequency_hz: 220,
  amplitude_pct: 8,
  phase_deg: 10,
  ramp_ms: 50,
});

const MOTOR_2 = Object.freeze({
  waveform: WAVEFORM.TRIANGLE,
  frequency_hz: 330,
  amplitude_pct: 6,
  phase_deg: 100,
  ramp_ms: 60,
});

const MOTOR_3 = Object.freeze({
  waveform: WAVEFORM.PULSE,
  frequency_hz: 440,
  amplitude_pct: 4,
  phase_deg: 190,
  ramp_ms: 70,
});

function makeStatus(overrides = {}) {
  return {
    mode: MODE.LIVE,
    flags: STATUS_FLAG.RUN_LATCH | STATUS_FLAG.LEASE_ACTIVE,
    active_mask: 0x07,
    master_amplitude_pct: 100,
    error_code: ERR_OK,
    seq_loop_mode: LOOP_MODE.ONCE,
    seq_loop_count: 0,
    seq_step_count: 0,
    seq_current_step: 0xffff,
    seq_loops_completed: 0,
    lease_remaining_ms: 3000,
    motors: [MOTOR_1, MOTOR_2, MOTOR_3],
    ...overrides,
  };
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

async function flush() {
  for (let i = 0; i < 10; i += 1) {
    await new Promise((resolve) => setImmediate(resolve));
  }
}

function waitMs(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitUntil(predicate, label, timeoutMs = 2000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await flush();
  }
  throw new Error(`timed out waiting for ${label}`);
}

test('master scaling is multiplicative, muted to zero, ceiling-clamped and never mutates stored targets', () => {
  assert.equal(scaleAmplitudePct(8, 50), 4);
  assert.equal(scaleAmplitudePct(100, 25), 25);
  assert.equal(scaleAmplitudePct(8, 50, { muted: true }), 0);
  assert.equal(effectiveAmplitudePct(8, 50), 4);
  assert.equal(effectiveAmplitudePct(20, 100, { ceilingPct: 10 }), 10);
  assert.equal(effectiveAmplitudePct(8, 100, { muted: true }), 0);
  assert.equal(effectiveAmplitudePct(8, 50, { ceilingPct: 3 }), 3);

  const limits = controlLimitsFromInfo(INFO);
  const stored = [MOTOR_1, MOTOR_2, MOTOR_3].map((m) => ({
    ...m,
  }));
  const before = stored.map((m) => m.amplitude_pct);
  const global = {
    ...DEFAULT_GLOBAL_CONTROLS,
    master_amplitude_pct: 50,
  };
  const details = stored.map((m) =>
    effectiveAmplitudeDetails(m, global, limits),
  );
  assert.deepEqual(details.map((d) => d.effective_pct), [4, 3, 2]);
  assert.deepEqual(stored.map((m) => m.amplitude_pct), before);
  assert.match(formatEffectiveAmplitude(details[0]), /stored 8%.*master 50%.*4\.0%/);

  const capped = effectiveAmplitudeDetails(
    { ...MOTOR_1, amplitude_pct: 100 },
    { ...DEFAULT_GLOBAL_CONTROLS, master_amplitude_pct: 50 },
    limits,
  );
  assert.equal(capped.scaled_pct, 50);
  assert.equal(capped.effective_pct, 10);
  assert.equal(capped.capped, true);
  assert.match(formatEffectiveAmplitude(capped), /capped to 10\.0%/);

  const muted = effectiveAmplitudeDetails(
    MOTOR_1,
    { ...DEFAULT_GLOBAL_CONTROLS, mute: true },
    limits,
  );
  assert.equal(muted.effective_pct, 0);
  assert.equal(muted.muted, true);
  assert.match(formatEffectiveAmplitude(muted), /muted/);
});

test('global state normalisation, status mapping and clamping follow protocol limits', () => {
  assert.deepEqual(
    normalizeGlobalControls({ master_amplitude_pct: 150, mute: 1, ramp_ms: 1 }),
    {
      master_amplitude_pct: 100,
      mute: true,
      ramp_ms: 20,
      phase_locked: false,
    },
  );
  const custom = controlLimitsFromInfo({
    ...INFO,
    min_ramp_ms: 25,
    max_ramp_ms: 400,
  });
  assert.equal(normalizeGlobalControls({ ramp_ms: 5 }, custom).ramp_ms, 25);
  assert.equal(normalizeGlobalControls({ ramp_ms: 900 }, custom).ramp_ms, 400);
  assert.equal(clampGlobalMasterAmplitude(101), 100);
  assert.equal(clampGlobalMasterAmplitude(-1), 0);
  assert.equal(clampGlobalMasterAmplitude('55'), 55);
  assert.equal(clampGlobalRampMs(5001, custom), 400);

  const fromStatus = globalFromStatus(
    makeStatus({
      master_amplitude_pct: 35,
      flags: STATUS_FLAG.MUTE | STATUS_FLAG.RUN_LATCH,
    }),
    controlLimitsFromInfo(INFO),
  );
  assert.equal(fromStatus.master_amplitude_pct, 35);
  assert.equal(fromStatus.mute, true);
  assert.deepEqual(createInitialGlobalControls(), {
    master_amplitude_pct: 100,
    mute: false,
    ramp_ms: 50,
    phase_locked: false,
  });
});

test('global command builders use only documented SET_GLOBAL/ALL_STOP/SET_RUN payloads', () => {
  const limits = controlLimitsFromInfo(INFO);
  const setGlobal = buildSetGlobalCommand(
    { ...DEFAULT_GLOBAL_CONTROLS, master_amplitude_pct: 40, mute: true, ramp_ms: 120 },
    limits,
  );
  assert.equal(setGlobal.opcode, OPCODE.SET_GLOBAL);
  assert.deepEqual(setGlobal.args, {
    master_amplitude_pct: 40,
    mute: 1,
    ramp_ms: 120,
  });
  const globalFrame = p.encodeCommandFrame(6, setGlobal.opcode, setGlobal.args);
  const decodedGlobal = p.decodeCommandFrame(globalFrame);
  assert.equal(decodedGlobal.opcode, OPCODE.SET_GLOBAL);
  assert.deepEqual(decodedGlobal.args, setGlobal.args);

  const allStop = buildAllStopCommand(300, limits);
  assert.equal(allStop.opcode, OPCODE.ALL_STOP);
  assert.deepEqual(allStop.args, { ramp_ms: 300 });
  const stopDecoded = p.decodeCommandFrame(
    p.encodeCommandFrame(7, allStop.opcode, allStop.args),
  );
  assert.equal(stopDecoded.opcode, OPCODE.ALL_STOP);
  assert.equal(stopDecoded.args.ramp_ms, 300);

  const restart = buildRestartLiveCommand(5, limits);
  assert.equal(restart.opcode, OPCODE.SET_RUN);
  assert.deepEqual(restart.args, { run: 1, ramp_ms: 20 });
  assert.equal(
    buildAllStopCommand(9999, limits).args.ramp_ms,
    5000,
  );
});

test('phase link math rotates all fitted motors by the same delta and preserves offsets', () => {
  assert.equal(wrapPhaseDegrees(360), 0);
  assert.equal(wrapPhaseDegrees(-90), 270);
  assert.equal(wrapPhaseDegrees(450), 90);
  const base = [MOTOR_1, MOTOR_2, MOTOR_3];
  const limits = controlLimitsFromInfo(INFO);

  const result = applyPhaseLinkChange(base, 0, 40, {
    linked: true,
    activeMask: 0x07,
    limits,
  });
  assert.equal(result.linked, true);
  assert.equal(result.delta_deg, 30);
  assert.deepEqual(
    result.motors.map((m) => m.phase_deg),
    [40, 130, 220],
  );
  const beforeOffsets = relativePhaseOffsets(base, 0x07).offsets.map(
    (e) => e.offset_deg,
  );
  const afterOffsets = relativePhaseOffsets(result.motors, 0x07).offsets.map(
    (e) => e.offset_deg,
  );
  assert.deepEqual(beforeOffsets, [0, 90, 180]);
  assert.deepEqual(afterOffsets, beforeOffsets);

  // Editing motor 3 backwards wraps modulo 360 and moves the other two.
  const wrapEdit = applyPhaseLinkChange(
    result.motors,
    2,
    10,
    { linked: true, activeMask: 0x07, limits },
  );
  assert.equal(wrapEdit.delta_deg, 10 - 220);
  assert.deepEqual(
    wrapEdit.motors.map((m) => m.phase_deg),
    [190, 280, 10],
  );
  assert.deepEqual(
    relativePhaseOffsets(wrapEdit.motors, 0x07).offsets.map(
      (e) => e.offset_deg,
    ),
    beforeOffsets,
  );

  // Editing any motor (motor 2 here) keeps offsets too.
  const motor2 = applyPhaseLinkChange(base, 1, 280, {
    linked: true,
    activeMask: 0x07,
    limits,
  });
  assert.equal(motor2.delta_deg, 180);
  assert.deepEqual(
    motor2.motors.map((m) => m.phase_deg),
    [190, 280, 10],
  );
  assert.deepEqual(
    relativePhaseOffsets(motor2.motors, 0x07).offsets.map(
      (e) => e.offset_deg,
    ),
    beforeOffsets,
  );

  // 360 normalises to 0 on the edited motor and delta follows.
  const phase360 = applyPhaseLinkChange(base, 0, 360, {
    linked: true,
    activeMask: 0x07,
    limits,
  });
  assert.equal(phase360.value, 0);
  assert.deepEqual(
    phase360.motors.map((m) => m.phase_deg),
    [0, 90, 180],
  );

  // Unlock stops coupling: only the edited motor changes.
  const unlocked = applyPhaseLinkChange(base, 0, 40, {
    linked: false,
    activeMask: 0x07,
    limits,
  });
  assert.equal(unlocked.linked, false);
  assert.deepEqual(
    unlocked.motors.map((m) => m.phase_deg),
    [40, 100, 190],
  );
  assert.equal(unlocked.changes.length, 1);
  assert.equal(unlocked.changes[0].index, 0);
});

test('single-motor and two-motor masks disable or limit phase linking correctly', () => {
  assert.deepEqual(fittedMotorIndices(0x01), [0]);
  assert.deepEqual(fittedMotorIndices(0x05), [0, 2]);
  assert.equal(canLinkPhase(0x01), false);
  assert.equal(canLinkPhase(0x02), false);
  assert.equal(canLinkPhase(0x03), true);
  assert.equal(canLinkPhase(0x07), true);
  const limits = controlLimitsFromInfo(INFO);
  const base = [MOTOR_1, MOTOR_2, MOTOR_3];

  const single = applyPhaseLinkChange(base, 0, 80, {
    linked: true,
    activeMask: 0x01,
    limits,
  });
  assert.equal(single.linked, false);
  assert.deepEqual(
    single.motors.map((m) => m.phase_deg),
    [80, 100, 190],
  );

  const two = applyPhaseLinkChange(base, 0, 40, {
    linked: true,
    activeMask: 0x05,
    limits,
  });
  assert.equal(two.linked, true);
  assert.deepEqual(
    two.motors.map((m) => m.phase_deg),
    [40, 100, 220],
  );

  const rotatedSingle = rotateAllPhases(base, 90, {
    activeMask: 0x01,
    limits,
  });
  assert.deepEqual(rotatedSingle.changes, []);
  assert.deepEqual(
    rotatedSingle.motors.map((m) => m.phase_deg),
    [10, 100, 190],
  );

  const rotated = rotateAllPhases(base, 90, {
    activeMask: 0x07,
    limits,
  });
  assert.deepEqual(
    rotated.motors.map((m) => m.phase_deg),
    [100, 190, 280],
  );
  assert.deepEqual(
    rotated.changes.map((c) => c.index),
    [0, 1, 2],
  );
  assert.deepEqual(
    relativePhaseOffsets(rotated.motors, 0x07).offsets.map(
      (e) => e.offset_deg,
    ),
    [0, 90, 180],
  );

  // Negative and large rotations wrap modulo 360 and keep offsets.
  const negative = rotateAllPhases(base, -120, {
    activeMask: 0x07,
    limits,
  });
  assert.deepEqual(
    negative.motors.map((m) => m.phase_deg),
    [250, 340, 70],
  );
  const large = rotateAllPhases(base, 450, { activeMask: 0x07, limits });
  assert.deepEqual(
    large.motors.map((m) => m.phase_deg),
    [100, 190, 280],
  );

  const offsets = relativePhaseOffsets(base, 0x01);
  assert.equal(offsets.referenceIndex, 0);
  assert.equal(offsets.offsets[0].offset_deg, 0);
  assert.equal(offsets.offsets[1].fitted, false);
  assert.equal(offsets.offsets[1].offset_deg, null);
});

test('global coalescer is latest-wins at <=20 Hz with no unbounded queue', async () => {
  const clock = makeManualClock();
  const sent = [];
  const coalescer = createGlobalUpdateCoalescer({
    now: clock.now,
    setTimer: clock.setTimeout,
    clearTimer: clock.clearTimeout,
    send: async (update) => {
      sent.push({
        at: clock.now(),
        master: update.global.master_amplitude_pct,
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
    coalescer.queue({
      global: {
        ...DEFAULT_GLOBAL_CONTROLS,
        master_amplitude_pct: step,
      },
    });
    maxPending = Math.max(maxPending, coalescer.pendingCount());
    maxInFlight = Math.max(maxInFlight, coalescer.inFlightCount());
    assert.ok(coalescer.pendingCount() <= 1);
    assert.ok(coalescer.inFlightCount() <= 1);
    await flush();
  }
  assert.equal(sent.length, 20);
  for (let i = 1; i < sent.length; i += 1) {
    assert.ok(sent[i].at - sent[i - 1].at >= 50);
  }
  assert.equal(coalescer.pendingUpdate().global.master_amplitude_pct, 99);
  clock.advance(10);
  await flush();
  assert.equal(sent.length, 21);
  assert.equal(sent.at(-1).master, 99);
  assert.ok(maxPending <= 1);
  assert.ok(maxInFlight <= 1);
  assert.equal(coalescer.isIdle(), true);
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
  const tagFor = (id) => {
    if (id.endsWith('button')) return 'button';
    if (
      id === 'global-master-amplitude' ||
      id === 'global-master-amplitude-slider' ||
      id === 'global-ramp' ||
      id === 'global-ramp-slider' ||
      id === 'rotate-all-phases' ||
      id === 'rotate-all-phases-slider'
    ) {
      return 'input';
    }
    if (id === 'global-master-mute' || id === 'phase-link-toggle') {
      return 'input';
    }
    return 'p';
  };
  for (const id of ids) {
    const el = new FakeElement(tagFor(id), { id });
    elements.set(id, el);
  }
  elements.get('global-master-amplitude').value = '100';
  elements.get('global-master-amplitude-slider').value = '100';
  elements.get('global-ramp').value = '50';
  elements.get('global-ramp-slider').value = '50';
  elements.get('rotate-all-phases').value = '0';
  elements.get('rotate-all-phases-slider').value = '0';
  return elements;
}

function makeGlobalStore(overrides = {}) {
  return createStore({
    connection: 'connected',
    deviceInfo: INFO,
    status: makeStatus(),
    motors: [MOTOR_1, MOTOR_2, MOTOR_3],
    global: createInitialGlobalControls(),
    globalNotice: '',
    error: null,
    ...overrides,
  });
}

test('global controls view model and DOM render effective values, offsets and disabled states', () => {
  const elements = makeGlobalDocument();
  const store = makeGlobalStore();
  const changes = [];
  const stops = [];
  const restarts = [];
  const motorUpdates = [];
  const doc = {
    getElementById: (id) => elements.get(id) ?? null,
  };
  const globalPanel = mountGlobalControls({
    doc,
    store,
    onGlobalChange: (next) => changes.push(next),
    onAllStop: (ramp) => stops.push(ramp),
    onRestartLive: (ramp) => restarts.push(ramp),
    onMotorUpdate: (index, update) =>
      motorUpdates.push({ index, update }),
  });
  try {
    const view = buildGlobalControlsViewModel(store.getState());
    assert.equal(view.masterAmplitudePct, 100);
    assert.equal(view.mute, false);
    assert.equal(view.canLink, true);
    assert.equal(view.phaseDisabled, false);
    assert.match(view.effective[0].text, /stored 8%.*master 100%.*8\.0%/);
    assert.match(view.offsetLines[1].text, /100° phase.*\+90°/);
    assert.equal(view.offsetLines[1].offset_deg, 90);

    assert.equal(elements.get('global-master-amplitude').disabled, false);
    assert.equal(elements.get('all-stop-button').disabled, false);
    assert.equal(elements.get('restart-live-button').disabled, true);
    assert.match(
      elements.get('global-effective-motor-1').textContent,
      /stored 8%.*8\.0%/,
    );
    assert.equal(elements.get('phase-link-controls').hidden, false);
    assert.equal(elements.get('phase-offset-motor-2').hidden, false);

    // Master amplitude edit updates global state + callback, never motors.
    const masterSlider = elements.get('global-master-amplitude-slider');
    masterSlider.value = '50';
    masterSlider.dispatch('input');
    assert.equal(store.getState().global.master_amplitude_pct, 50);
    assert.deepEqual(
      store.getState().motors.map((m) => m.amplitude_pct),
      [8, 6, 4],
    );
    assert.equal(changes.at(-1).master_amplitude_pct, 50);
    assert.equal(masterSlider.value, '50');
    assert.match(
      elements.get('global-effective-motor-1').textContent,
      /stored 8%.*master 50%.*4\.0%/,
    );
    assert.equal(
      elements.get('global-effective-motor-1').dataset.effectivePct,
      '4',
    );

    // Master number input clamps out-of-range values on change.
    const masterNumber = elements.get('global-master-amplitude');
    masterNumber.value = '150';
    masterNumber.dispatch('change');
    assert.equal(store.getState().global.master_amplitude_pct, 100);
    assert.equal(masterNumber.value, '100');
    assert.deepEqual(
      store.getState().motors.map((m) => m.amplitude_pct),
      [8, 6, 4],
    );

    // Mute keeps stored targets and shows muted effective values.
    const mute = elements.get('global-master-mute');
    mute.checked = true;
    mute.dispatch('change');
    assert.equal(store.getState().global.mute, true);
    assert.equal(changes.at(-1).mute, true);
    assert.match(
      elements.get('global-effective-motor-2').textContent,
      /muted/,
    );
    assert.equal(
      elements.get('global-effective-motor-2').dataset.effectivePct,
      '0',
    );

    // Ramp edit updates the global snapshot.
    const ramp = elements.get('global-ramp');
    ramp.value = '120';
    ramp.dispatch('input');
    assert.equal(store.getState().global.ramp_ms, 120);
    assert.equal(changes.at(-1).ramp_ms, 120);

    // All-stop callback receives the current global ramp; restart is disabled.
    elements.get('all-stop-button').dispatch('click');
    assert.deepEqual(stops, [120]);

    // Lock, rotate-all dial, and explicit unlock.
    const lock = elements.get('phase-link-toggle');
    lock.checked = true;
    lock.dispatch('change');
    assert.equal(store.getState().global.phase_locked, true);
    assert.equal(elements.get('phase-link-unlock-button').hidden, false);
    assert.equal(elements.get('phase-link-unlock-button').disabled, false);

    const rotate = elements.get('rotate-all-phases-slider');
    rotate.value = '90';
    rotate.dispatch('input');
    assert.deepEqual(
      store.getState().motors.map((m) => m.phase_deg),
      [100, 190, 280],
    );
    assert.deepEqual(
      motorUpdates.map((u) => u.index),
      [0, 1, 2],
    );
    assert.match(
      elements.get('phase-offset-motor-2').textContent,
      /190° phase.*\+90°/,
    );
    // Another 90° dial turn rotates all again while keeping offsets.
    rotate.value = '180';
    rotate.dispatch('input');
    assert.deepEqual(
      store.getState().motors.map((m) => m.phase_deg),
      [190, 280, 10],
    );
    assert.deepEqual(
      motorUpdates.slice(3).map((u) => u.index),
      [0, 1, 2],
    );

    elements.get('phase-link-unlock-button').dispatch('click');
    assert.equal(store.getState().global.phase_locked, false);
    assert.equal(elements.get('phase-link-unlock-button').hidden, true);

    // Stopped status disables all-stop, enables restart and explains the latch.
    store.setState({
      status: makeStatus({
        mode: MODE.STOPPED,
        flags: STATUS_FLAG.LEASE_ACTIVE,
      }),
    });
    globalPanel.render(store.getState());
    assert.equal(elements.get('all-stop-button').disabled, true);
    assert.equal(elements.get('restart-live-button').disabled, false);
    assert.match(elements.get('global-status').textContent, /STOPPED/);
    elements.get('restart-live-button').dispatch('click');
    assert.deepEqual(restarts, [120]);

    // Disconnected locks every global control but keeps the last values.
    store.setState({
      connection: 'disconnected',
      deviceInfo: null,
      status: null,
    });
    globalPanel.render(store.getState());
    assert.equal(masterSlider.disabled, true);
    assert.equal(masterNumber.disabled, true);
    assert.equal(mute.disabled, true);
    assert.equal(ramp.disabled, true);
    assert.equal(elements.get('all-stop-button').disabled, true);
    assert.equal(lock.disabled, true);
    assert.equal(rotate.disabled, true);
    assert.match(elements.get('global-status').textContent, /Disconnected/);
  } finally {
    globalPanel.dispose();
  }
});

test('single-motor profile hides and disables phase linking while keeping master controls usable', () => {
  const elements = makeGlobalDocument();
  const singleInfo = { ...INFO, active_mask: 0x01 };
  const store = makeGlobalStore({
    deviceInfo: singleInfo,
    status: makeStatus({ active_mask: 0x01 }),
  });
  const motorUpdates = [];
  const doc = { getElementById: (id) => elements.get(id) ?? null };
  mountGlobalControls({
    doc,
    store,
    onMotorUpdate: (index, update) =>
      motorUpdates.push({ index, update }),
  });
  const view = buildGlobalControlsViewModel(store.getState());
  assert.equal(view.canLink, false);
  assert.equal(view.phaseSectionHidden, true);
  assert.equal(view.phaseDisabled, true);
  assert.equal(view.rotateDisabled, true);
  assert.match(view.phaseLinkStatus, /disabled.*1 fitted motor.*0x01/);
  assert.equal(elements.get('phase-link-controls').hidden, true);
  assert.equal(elements.get('phase-link-toggle').disabled, true);
  assert.equal(elements.get('rotate-all-phases-slider').disabled, true);

  const lock = elements.get('phase-link-toggle');
  lock.checked = true;
  lock.dispatch('change');
  assert.equal(store.getState().global.phase_locked, false);

  const rotate = elements.get('rotate-all-phases-slider');
  rotate.value = '90';
  rotate.dispatch('input');
  assert.deepEqual(
    store.getState().motors.map((m) => m.phase_deg),
    [10, 100, 190],
  );
  assert.equal(motorUpdates.length, 0);

  // Master amplitude still works on the single-motor profile.
  const master = elements.get('global-master-amplitude-slider');
  master.value = '50';
  master.dispatch('input');
  assert.equal(store.getState().global.master_amplitude_pct, 50);
  assert.deepEqual(
    store.getState().motors.map((m) => m.amplitude_pct),
    [8, 6, 4],
  );
});

test('motor panel phase edits couple fitted motors while locked and stop coupling on unlock', () => {
  const store = makeGlobalStore({
    global: { ...createInitialGlobalControls(), phase_locked: true },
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
  try {
    const phase1 = panels[0].root.querySelector(
      '[data-field="phase_deg"][data-kind="number"]',
    );
    phase1.value = '70';
    phase1.dispatch('change');
    assert.deepEqual(
      store.getState().motors.map((m) => m.phase_deg),
      [70, 160, 250],
    );
    assert.deepEqual(
      updates.map((u) => u.motorIndex),
      [0, 1, 2],
    );
    assert.deepEqual(
      relativePhaseOffsets(store.getState().motors, 0x07).offsets.map(
        (e) => e.offset_deg,
      ),
      [0, 90, 180],
    );
    assert.equal(
      panels[1].root
        .querySelector('[data-role="effective-amplitude"]')
        .dataset.phaseLinked,
      'true',
    );

    // Changing motor 2 rotates motor 1 and 3 by the same delta.
    updates.length = 0;
    const phase2 = panels[1].root.querySelector(
      '[data-field="phase_deg"][data-kind="number"]',
    );
    phase2.value = '200';
    phase2.dispatch('change');
    assert.deepEqual(
      store.getState().motors.map((m) => m.phase_deg),
      [110, 200, 290],
    );
    assert.deepEqual(
      updates.map((u) => u.motorIndex),
      [0, 1, 2],
    );

    // Unlock: only the edited motor changes.
    store.setState({
      global: { ...store.getState().global, phase_locked: false },
    });
    updates.length = 0;
    const phase3 = panels[2].root.querySelector(
      '[data-field="phase_deg"][data-kind="number"]',
    );
    phase3.value = '30';
    phase3.dispatch('change');
    assert.deepEqual(
      store.getState().motors.map((m) => m.phase_deg),
      [110, 200, 30],
    );
    assert.deepEqual(
      updates.map((u) => u.motorIndex),
      [2],
    );
  } finally {
    unsubscribe();
  }
});

function makeFakeGatt(initial = {}) {
  const state = {
    info: { ...INFO, ...(initial.info ?? {}) },
    status: makeStatus(initial.status ?? {}),
    commands: [],
    failGlobal: false,
    failAllStop: false,
    failRestart: false,
    beforeCommand: null,
  };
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
      for (const fn of Array.from(
        txListeners.get('characteristicvaluechanged') ?? [],
      )) {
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

  function updateFlags(mutator) {
    state.status = { ...state.status, flags: mutator(state.status.flags) };
  }

  const rx = {
    async writeValueWithResponse(data) {
      const frame = assembler.feed(data);
      if (!frame) return;
      const command = p.decodeCommandFrame(frame);
      state.commands.push(command);
      if (typeof state.beforeCommand === 'function') {
        await state.beforeCommand(command);
      }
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
        case OPCODE.SET_MOTOR: {
          const motors = state.status.motors.map((m) => ({ ...m }));
          motors[command.args.motor_index - 1] = {
            ...command.args.params,
          };
          state.status = {
            ...state.status,
            motors,
            mode:
              state.status.mode === MODE.STOPPED
                ? MODE.STOPPED
                : MODE.LIVE,
            flags:
              state.status.mode === MODE.STOPPED
                ? state.status.flags & ~STATUS_FLAG.RUN_LATCH
                : state.status.flags | STATUS_FLAG.RUN_LATCH,
          };
          emitResponse(command, undefined, ERR_OK);
          return;
        }
        case OPCODE.SET_RUN:
          if (command.args.run === 1 && state.failRestart) {
            emitResponse(command, undefined, ERR_OUT_OF_RANGE);
            return;
          }
          if (command.args.run === 0) {
            state.status = {
              ...state.status,
              mode: MODE.STOPPED,
              flags: state.status.flags & ~STATUS_FLAG.RUN_LATCH,
            };
          } else {
            state.status = {
              ...state.status,
              mode: MODE.LIVE,
              flags: state.status.flags | STATUS_FLAG.RUN_LATCH,
            };
          }
          emitResponse(command, undefined, ERR_OK);
          return;
        case OPCODE.SET_GLOBAL:
          if (state.failGlobal) {
            emitResponse(command, undefined, ERR_OUT_OF_RANGE);
            return;
          }
          state.status = {
            ...state.status,
            master_amplitude_pct: command.args.master_amplitude_pct,
            mode:
              state.status.mode === MODE.SEQUENCE
                ? MODE.LIVE
                : state.status.mode,
            flags: command.args.mute
              ? state.status.flags | STATUS_FLAG.MUTE
              : state.status.flags & ~STATUS_FLAG.MUTE,
          };
          emitResponse(command, undefined, ERR_OK);
          return;
        case OPCODE.ALL_STOP:
          if (state.failAllStop) {
            emitResponse(command, undefined, ERR_OUT_OF_RANGE);
            return;
          }
          state.status = {
            ...state.status,
            mode: MODE.STOPPED,
            flags: state.status.flags & ~STATUS_FLAG.RUN_LATCH,
          };
          emitResponse(command, undefined, ERR_OK);
          return;
        default:
          emitResponse(command, undefined, p.ERR_NOT_READY);
      }
    },
    async writeValueWithoutResponse() {
      throw new Error('Write Without Response should not be used');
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
  return {
    state,
    navigatorObj,
    disconnect: () => gatt.disconnect(),
  };
}

function makeAppDocument(navigatorObj) {
  const elements = makeGlobalDocument();
  elements.set('connect-button', new FakeElement('button', { id: 'connect-button' }));
  elements.set(
    'disconnect-button',
    new FakeElement('button', { id: 'disconnect-button' }),
  );
  elements.set('motor-panels', createFakeContainer());
  elements.set('motor-panel-template', createFakeTemplate());
  return {
    doc: {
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
    },
    elements,
  };
}

async function connectAppWithDoc(fake, doc, elements) {
  const app = initApp(doc);
  elements.get('connect-button').dispatch('click');
  await waitUntil(
    () =>
      app.store.getState().connection === 'connected' &&
      app.store.getState().status !== null,
    'connected with status',
  );
  return app;
}

test('initApp sends coalesced SET_GLOBAL, confirms mute/all-stop/restart and keeps stored motor targets', async () => {
  const fake = makeFakeGatt();
  const { doc, elements } = makeAppDocument(fake.navigatorObj);
  const app = await connectAppWithDoc(fake, doc, elements);
  try {
    assert.ok(app.globalPanel);
    assert.deepEqual(
      app.store.getState().motors.map((m) => m.amplitude_pct),
      [8, 6, 4],
    );

    // Master amplitude change sends SET_GLOBAL (not SET_MOTOR) and then reads
    // status back; per-motor stored targets remain untouched.
    const before = fake.state.commands.length;
    const master = elements.get('global-master-amplitude-slider');
    master.value = '50';
    master.dispatch('input');
    await waitUntil(
      () =>
        fake.state.commands
          .slice(before)
          .some((c) => c.opcode === OPCODE.SET_GLOBAL) &&
        fake.state.commands
          .slice(before)
          .some((c) => c.opcode === OPCODE.GET_STATUS),
      'SET_GLOBAL + GET_STATUS',
    );
    await flush();
    const slice = fake.state.commands.slice(before);
    const setGlobal = slice.find((c) => c.opcode === OPCODE.SET_GLOBAL);
    assert.deepEqual(setGlobal.args, {
      master_amplitude_pct: 50,
      mute: 0,
      ramp_ms: 50,
    });
    assert.equal(
      slice.some((c) => c.opcode === OPCODE.SET_MOTOR),
      false,
    );
    assert.equal(app.store.getState().status.master_amplitude_pct, 50);
    assert.equal(app.store.getState().global.master_amplitude_pct, 50);
    assert.deepEqual(
      app.store.getState().motors.map((m) => m.amplitude_pct),
      [8, 6, 4],
    );
    assert.match(
      elements.get('global-effective-motor-1').textContent,
      /master 50%.*4\.0%/,
    );
    assert.equal(
      app.panels[0].root.querySelector('[data-role="effective-amplitude"]')
        .textContent.includes('4.0%'),
      true,
    );

    // Rapid master changes coalesce latest-wins at <=20 Hz; stored motors stay.
    const beforeRapid = fake.state.commands.length;
    for (const value of ['55', '60', '65', '70']) {
      master.value = value;
      master.dispatch('input');
    }
    await waitMs(90);
    await flush();
    const globalCmds = fake.state.commands
      .slice(beforeRapid)
      .filter((c) => c.opcode === OPCODE.SET_GLOBAL);
    assert.ok(globalCmds.length >= 1);
    assert.ok(globalCmds.length <= 3);
    assert.equal(globalCmds.at(-1).args.master_amplitude_pct, 70);
    assert.deepEqual(
      app.store.getState().motors.map((m) => m.amplitude_pct),
      [8, 6, 4],
    );

    // Restoring 100 % reproduces the original effective values.
    master.value = '100';
    master.dispatch('input');
    await waitUntil(
      () =>
        fake.state.commands
          .filter((c) => c.opcode === OPCODE.SET_GLOBAL)
          .at(-1)?.args.master_amplitude_pct === 100,
      'master restored to 100',
    );
    await flush();
    assert.equal(
      app.store.getState().global.master_amplitude_pct,
      100,
    );
    assert.match(
      elements.get('global-effective-motor-1').textContent,
      /8\.0%/,
    );

    // Mute sends SET_GLOBAL with mute=1 and uses the global ramp.
    const beforeMute = fake.state.commands.length;
    const mute = elements.get('global-master-mute');
    mute.checked = true;
    mute.dispatch('change');
    await waitUntil(
      () =>
        fake.state.commands
          .slice(beforeMute)
          .some(
            (c) =>
              c.opcode === OPCODE.SET_GLOBAL && c.args.mute === 1,
          ),
      'mute SET_GLOBAL',
    );
    await flush();
    const muteCmd = fake.state.commands
      .slice(beforeMute)
      .find((c) => c.opcode === OPCODE.SET_GLOBAL);
    assert.equal(muteCmd.args.master_amplitude_pct, 100);
    assert.equal(muteCmd.args.mute, 1);
    assert.equal(muteCmd.args.ramp_ms, 50);
    assert.equal(
      (app.store.getState().status.flags & STATUS_FLAG.MUTE) !== 0,
      true,
    );
    assert.equal(app.store.getState().global.mute, true);
    assert.match(
      elements.get('global-effective-motor-1').textContent,
      /muted/,
    );
    for (const cmd of fake.state.commands.slice(beforeMute)) {
      assert.ok(Object.values(OPCODE).includes(cmd.opcode));
    }

    // All-stop sends ALL_STOP with the ramp, then confirms STOPPED via status.
    const beforeStop = fake.state.commands.length;
    elements.get('all-stop-button').dispatch('click');
    await waitUntil(
      () => app.store.getState().status.mode === MODE.STOPPED,
      'status STOPPED',
    );
    const stopCmds = fake.state.commands.slice(beforeStop);
    assert.equal(
      stopCmds.some((c) => c.opcode === OPCODE.ALL_STOP),
      true,
    );
    assert.equal(
      stopCmds.find((c) => c.opcode === OPCODE.ALL_STOP).args.ramp_ms,
      50,
    );
    assert.equal(
      stopCmds.some((c) => c.opcode === OPCODE.GET_STATUS),
      true,
    );
    assert.equal(elements.get('all-stop-button').disabled, true);
    assert.equal(elements.get('restart-live-button').disabled, false);
    assert.match(elements.get('global-notice').textContent, /STOPPED/);
    // Motor stored targets survive all-stop.
    assert.deepEqual(
      app.store.getState().motors.map((m) => m.amplitude_pct),
      [8, 6, 4],
    );

    // Explicit restart sends SET_RUN(1, ramp) and confirms LIVE.
    const beforeRestart = fake.state.commands.length;
    elements.get('restart-live-button').dispatch('click');
    await waitUntil(
      () =>
        app.store.getState().status.mode === MODE.LIVE &&
        app.store.getState().status.flags & STATUS_FLAG.RUN_LATCH,
      'status LIVE after restart',
    );
    const restartCmd = fake.state.commands
      .slice(beforeRestart)
      .find((c) => c.opcode === OPCODE.SET_RUN);
    assert.ok(restartCmd);
    assert.equal(restartCmd.args.run, 1);
    assert.equal(restartCmd.args.ramp_ms, 50);
    assert.equal(elements.get('restart-live-button').disabled, true);
  } finally {
    const session = app.getSession();
    if (session) await session.disconnect();
    await flush();
  }
});

test('initApp phase linking rotates fitted motors, unlock decouples and rotate-all targets all fitted', async () => {
  const fake = makeFakeGatt();
  const { doc, elements } = makeAppDocument(fake.navigatorObj);
  const app = await connectAppWithDoc(fake, doc, elements);
  try {
    const lock = elements.get('phase-link-toggle');
    lock.checked = true;
    lock.dispatch('change');
    assert.equal(app.store.getState().global.phase_locked, true);

    const beforeLink = fake.state.commands.length;
    const phase1 = app.panels[0].root.querySelector(
      '[data-field="phase_deg"][data-kind="number"]',
    );
    phase1.value = '70';
    phase1.dispatch('change');
    await waitUntil(
      () =>
        fake.state.commands
          .slice(beforeLink)
          .filter((c) => c.opcode === OPCODE.SET_MOTOR).length >= 3,
      'three linked SET_MOTOR commands',
    );
    await flush();
    const linked = fake.state.commands
      .slice(beforeLink)
      .filter((c) => c.opcode === OPCODE.SET_MOTOR)
      .sort((a, b) => a.args.motor_index - b.args.motor_index);
    assert.deepEqual(
      linked.map((c) => c.args.motor_index),
      [1, 2, 3],
    );
    assert.deepEqual(
      linked.map((c) => c.args.params.phase_deg),
      [70, 160, 250],
    );
    assert.deepEqual(
      app.store.getState().motors.map((m) => m.phase_deg),
      [70, 160, 250],
    );
    assert.match(
      elements.get('phase-offset-motor-2').textContent,
      /160° phase.*\+90°/,
    );

    // Changing motor 2 while locked rotates all three by the same delta.
    const beforeMotor2 = fake.state.commands.length;
    const phase2 = app.panels[1].root.querySelector(
      '[data-field="phase_deg"][data-kind="number"]',
    );
    phase2.value = '200';
    phase2.dispatch('change');
    await waitUntil(
      () =>
        fake.state.commands
          .slice(beforeMotor2)
          .filter((c) => c.opcode === OPCODE.SET_MOTOR).length >= 3,
      'linked motor2 SET_MOTOR commands',
    );
    await flush();
    const linked2 = fake.state.commands
      .slice(beforeMotor2)
      .filter((c) => c.opcode === OPCODE.SET_MOTOR)
      .sort((a, b) => a.args.motor_index - b.args.motor_index);
    assert.deepEqual(
      linked2.map((c) => c.args.params.phase_deg),
      [110, 200, 290],
    );

    // Explicit unlock stops coupling.
    elements.get('phase-link-unlock-button').dispatch('click');
    assert.equal(app.store.getState().global.phase_locked, false);
    const beforeUnlocked = fake.state.commands.length;
    const phase3 = app.panels[2].root.querySelector(
      '[data-field="phase_deg"][data-kind="number"]',
    );
    phase3.value = '30';
    phase3.dispatch('change');
    await waitUntil(
      () =>
        fake.state.commands
          .slice(beforeUnlocked)
          .some((c) => c.opcode === OPCODE.SET_MOTOR),
      'unlocked SET_MOTOR',
    );
    await flush();
    const unlocked = fake.state.commands
      .slice(beforeUnlocked)
      .filter((c) => c.opcode === OPCODE.SET_MOTOR);
    assert.equal(unlocked.length, 1);
    assert.equal(unlocked[0].args.motor_index, 3);
    assert.equal(unlocked[0].args.params.phase_deg, 30);
    assert.deepEqual(
      app.store.getState().motors.map((m) => m.phase_deg),
      [110, 200, 30],
    );

    // Rotate-all applies the dial delta to all fitted motors via SET_MOTOR.
    const beforeRotate = fake.state.commands.length;
    const rotate = elements.get('rotate-all-phases-slider');
    rotate.value = '60';
    rotate.dispatch('input');
    await waitUntil(
      () =>
        fake.state.commands
          .slice(beforeRotate)
          .filter((c) => c.opcode === OPCODE.SET_MOTOR).length >= 3,
      'rotate-all SET_MOTOR commands',
    );
    await flush();
    const rotated = fake.state.commands
      .slice(beforeRotate)
      .filter((c) => c.opcode === OPCODE.SET_MOTOR)
      .sort((a, b) => a.args.motor_index - b.args.motor_index);
    assert.deepEqual(
      rotated.map((c) => c.args.params.phase_deg),
      [170, 260, 90],
    );
    assert.deepEqual(
      relativePhaseOffsets(app.store.getState().motors, 0x07).offsets.map(
        (e) => e.offset_deg,
      ),
      [0, 90, 280],
    );
  } finally {
    const session = app.getSession();
    if (session) await session.disconnect();
    await flush();
  }
});

test('initApp reports global errors, rolls back optimistic global state and reacts to single-motor mask', async () => {
  const fake = makeFakeGatt();
  const { doc, elements } = makeAppDocument(fake.navigatorObj);
  const app = await connectAppWithDoc(fake, doc, elements);
  try {
    // A rejected SET_GLOBAL rolls the global controls back to the last
    // device-confirmed snapshot and shows the protocol error.
    const confirmedMaster = app.store.getState().global.master_amplitude_pct;
    fake.state.failGlobal = true;
    const master = elements.get('global-master-amplitude-slider');
    master.value = '30';
    master.dispatch('input');
    await waitUntil(
      () => app.store.getState().error !== null,
      'global rejection error',
    );
    await flush();
    assert.equal(app.store.getState().error.code, ERR_OUT_OF_RANGE);
    assert.equal(
      app.store.getState().global.master_amplitude_pct,
      confirmedMaster,
    );
    assert.equal(
      elements.get('error-message').hidden,
      false,
    );
    assert.match(
      elements.get('error-message').textContent,
      /ERR_OUT_OF_RANGE/,
    );
    fake.state.failGlobal = false;

    // Disconnect clears errors/status, keeps last global values, locks controls.
    elements.get('disconnect-button').dispatch('click');
    await waitUntil(
      () => app.store.getState().connection === 'disconnected',
      'disconnected',
    );
    assert.equal(app.store.getState().status, null);
    assert.equal(elements.get('all-stop-button').disabled, true);
    assert.equal(elements.get('global-master-amplitude-slider').disabled, true);
    assert.equal(
      app.store.getState().global.phase_locked,
      false,
    );

    // Reconnect with the single-motor profile: phase linking hidden/disabled.
    fake.state.info = { ...INFO, active_mask: 0x01 };
    fake.state.status = makeStatus({ active_mask: 0x01 });
    elements.get('connect-button').dispatch('click');
    await waitUntil(
      () =>
        app.store.getState().connection === 'connected' &&
        app.store.getState().deviceInfo?.active_mask === 0x01 &&
        app.store.getState().status !== null,
      'reconnected single-motor',
    );
    assert.equal(elements.get('phase-link-controls').hidden, true);
    assert.equal(elements.get('phase-link-toggle').disabled, true);
    assert.equal(elements.get('rotate-all-phases-slider').disabled, true);
    assert.match(
      elements.get('phase-link-status').textContent,
      /disabled.*1 fitted motor.*0x01/,
    );

    // Master amplitude remains available on the single-motor profile.
    const singleMaster = elements.get('global-master-amplitude-slider');
    const before = fake.state.commands.length;
    singleMaster.value = '50';
    singleMaster.dispatch('input');
    await waitUntil(
      () =>
        fake.state.commands
          .slice(before)
          .some((c) => c.opcode === OPCODE.SET_GLOBAL),
      'single motor SET_GLOBAL',
    );
    await flush();
    assert.equal(app.store.getState().status.master_amplitude_pct, 50);
  } finally {
    const session = app.getSession();
    if (session) await session.disconnect();
    await flush();
  }
});

test('all-stop notice is cleared when a motor-panel restart or non-stopped status takes over', async () => {
  const fake = makeFakeGatt();
  const { doc, elements } = makeAppDocument(fake.navigatorObj);
  const app = await connectAppWithDoc(fake, doc, elements);
  try {
    elements.get('all-stop-button').dispatch('click');
    await waitUntil(
      () =>
        app.store.getState().status?.mode === MODE.STOPPED &&
        /STOPPED/.test(app.store.getState().globalNotice),
      'all-stop notice',
    );

    // Enabling a motor panel from STOPPED sends SET_MOTOR + SET_RUN(1); the
    // stale all-stop latch notice must not persist after that explicit restart.
    const enabled = app.panels[0].root.querySelector(
      '[data-control="enabled"]',
    );
    enabled.checked = true;
    enabled.dispatch('change');
    await waitUntil(
      () =>
        fake.state.commands.some(
          (c) => c.opcode === OPCODE.SET_RUN && c.args.run === 1,
        ) && app.store.getState().globalNotice === '',
      'motor-panel restart clears notice',
    );
    assert.equal(app.store.getState().globalNotice, '');
    assert.equal(elements.get('global-notice').hidden, true);

    // A refreshed status that is no longer STOPPED also clears any stop notice.
    app.store.setState({ globalNotice: 'stale notice' });
    fake.state.status = makeStatus({ mode: MODE.LIVE });
    const master = elements.get('global-master-amplitude-slider');
    master.value = '45';
    master.dispatch('input');
    await waitUntil(
      () =>
        app.store.getState().status?.mode === MODE.LIVE &&
        app.store.getState().globalNotice === '',
      'LIVE status clears stale notice',
    );
    assert.equal(app.store.getState().globalNotice, '');
  } finally {
    const session = app.getSession();
    if (session) await session.disconnect();
    await flush();
  }
});

test('in-flight motor enable does not send SET_RUN(1) after ALL_STOP latches stopped', async () => {
  const fake = makeFakeGatt();
  const { doc, elements } = makeAppDocument(fake.navigatorObj);
  const app = await connectAppWithDoc(fake, doc, elements);
  try {
    let releaseMotor;
    const motorGate = new Promise((resolve) => {
      releaseMotor = resolve;
    });
    let motorArrivedResolve;
    const motorArrived = new Promise((resolve) => {
      motorArrivedResolve = resolve;
    });
    let held = false;
    fake.state.beforeCommand = async (command) => {
      if (command.opcode === OPCODE.SET_MOTOR && !held) {
        held = true;
        motorArrivedResolve();
        await motorGate;
      }
    };

    const waveform = app.panels[0].root.querySelector(
      '[data-control="waveform"]',
    );
    waveform.value = String(WAVEFORM.TRIANGLE);
    waveform.dispatch('change');
    await motorArrived;

    // All-stop is requested while the ensure-run SET_MOTOR is in flight.
    elements.get('all-stop-button').dispatch('click');
    releaseMotor();
    await waitUntil(
      () =>
        app.store.getState().status?.mode === MODE.STOPPED &&
        fake.state.commands.some((c) => c.opcode === OPCODE.ALL_STOP),
      'ALL_STOP after delayed SET_MOTOR',
    );
    await flush();

    assert.equal(
      fake.state.commands.some((c) => c.opcode === OPCODE.SET_RUN),
      false,
    );
    const order = fake.state.commands
      .filter(
        (c) =>
          c.opcode === OPCODE.SET_MOTOR || c.opcode === OPCODE.ALL_STOP,
      )
      .map((c) => c.opcode);
    assert.deepEqual(order, [OPCODE.SET_MOTOR, OPCODE.ALL_STOP]);
    assert.equal(app.store.getState().status.mode, MODE.STOPPED);
    assert.equal(
      (app.store.getState().status.flags & STATUS_FLAG.RUN_LATCH) !== 0,
      false,
    );
    assert.match(elements.get('global-notice').textContent, /STOPPED/);
    assert.equal(elements.get('restart-live-button').disabled, false);
  } finally {
    const session = app.getSession();
    if (session) await session.disconnect();
    await flush();
  }
});

test('rejected ALL_STOP and restart surface errors and leave latch state truthful', async () => {
  const fake = makeFakeGatt();
  const { doc, elements } = makeAppDocument(fake.navigatorObj);
  const app = await connectAppWithDoc(fake, doc, elements);
  try {
    fake.state.failAllStop = true;
    elements.get('all-stop-button').dispatch('click');
    await waitUntil(
      () => app.store.getState().error?.code === ERR_OUT_OF_RANGE,
      'rejected ALL_STOP error',
    );
    await waitUntil(
      () => elements.get('all-stop-button').disabled === false,
      'all-stop re-enabled after rejection',
    );
    assert.equal(app.store.getState().status.mode, MODE.LIVE);
    assert.equal(
      (app.store.getState().status.flags & STATUS_FLAG.RUN_LATCH) !== 0,
      true,
    );
    assert.equal(app.store.getState().globalNotice, '');
    assert.equal(elements.get('restart-live-button').disabled, true);
    assert.equal(elements.get('error-message').hidden, false);
    assert.match(elements.get('error-message').textContent, /ERR_OUT_OF_RANGE/);

    // Retrying after the rejection succeeds and latches stopped.
    fake.state.failAllStop = false;
    elements.get('all-stop-button').dispatch('click');
    await waitUntil(
      () =>
        app.store.getState().status?.mode === MODE.STOPPED &&
        app.store.getState().error === null,
      'ALL_STOP retry succeeds',
    );
    assert.match(elements.get('global-notice').textContent, /STOPPED/);

    fake.state.failRestart = true;
    await waitUntil(
      () => elements.get('restart-live-button').disabled === false,
      'restart enabled while stopped',
    );
    elements.get('restart-live-button').dispatch('click');
    await waitUntil(
      () => app.store.getState().error?.code === ERR_OUT_OF_RANGE,
      'rejected restart error',
    );
    await waitUntil(
      () => elements.get('restart-live-button').disabled === false,
      'restart re-enabled after rejection',
    );
    assert.equal(
      app.store.getState().status.mode === MODE.STOPPED ||
        (app.store.getState().status.flags & STATUS_FLAG.RUN_LATCH) === 0,
      true,
    );
    assert.equal(app.store.getState().globalNotice, '');
    assert.equal(elements.get('all-stop-button').disabled, true);

    // Retrying restart succeeds and clears the error.
    fake.state.failRestart = false;
    elements.get('restart-live-button').dispatch('click');
    await waitUntil(
      () =>
        app.store.getState().status?.mode === MODE.LIVE &&
        app.store.getState().error === null,
      'restart retry succeeds',
    );
    assert.match(elements.get('global-notice').textContent, /Restart/);
  } finally {
    const session = app.getSession();
    if (session) await session.disconnect();
    await flush();
  }
});

test('disconnect during in-flight ALL_STOP and restart leaves no phantom errors or latch state', async () => {
  const fake = makeFakeGatt();
  const { doc, elements } = makeAppDocument(fake.navigatorObj);
  let app = await connectAppWithDoc(fake, doc, elements);
  try {
    let releaseStop;
    const stopGate = new Promise((resolve) => {
      releaseStop = resolve;
    });
    let stopArrivedResolve;
    const stopArrived = new Promise((resolve) => {
      stopArrivedResolve = resolve;
    });
    let heldStop = false;
    fake.state.beforeCommand = async (command) => {
      if (command.opcode === OPCODE.ALL_STOP && !heldStop) {
        heldStop = true;
        stopArrivedResolve();
        await stopGate;
      }
    };
    elements.get('all-stop-button').dispatch('click');
    await stopArrived;
    fake.disconnect();
    await waitUntil(
      () => app.store.getState().connection === 'disconnected',
      'disconnected during ALL_STOP',
    );
    releaseStop();
    await flush();

    assert.equal(app.store.getState().status, null);
    assert.equal(app.store.getState().error, null);
    assert.equal(app.store.getState().globalNotice, '');
    assert.equal(elements.get('all-stop-button').disabled, true);
    assert.equal(elements.get('restart-live-button').disabled, true);

    // Reconnect and stop normally, then disconnect while explicit restart is in flight.
    fake.state.beforeCommand = null;
    fake.state.status = makeStatus({ mode: MODE.LIVE });
    elements.get('connect-button').dispatch('click');
    await waitUntil(
      () =>
        app.store.getState().connection === 'connected' &&
        app.store.getState().status?.mode === MODE.LIVE,
      'reconnected after ALL_STOP disconnect',
    );
    elements.get('all-stop-button').dispatch('click');
    await waitUntil(
      () => app.store.getState().status?.mode === MODE.STOPPED,
      'stopped before restart disconnect',
    );
    await waitUntil(
      () => elements.get('restart-live-button').disabled === false,
      'restart enabled before disconnect',
    );

    let releaseRun;
    const runGate = new Promise((resolve) => {
      releaseRun = resolve;
    });
    let runArrivedResolve;
    const runArrived = new Promise((resolve) => {
      runArrivedResolve = resolve;
    });
    let heldRun = false;
    fake.state.beforeCommand = async (command) => {
      if (command.opcode === OPCODE.SET_RUN && !heldRun) {
        heldRun = true;
        runArrivedResolve();
        await runGate;
      }
    };
    elements.get('restart-live-button').dispatch('click');
    await runArrived;
    fake.disconnect();
    await waitUntil(
      () => app.store.getState().connection === 'disconnected',
      'disconnected during restart',
    );
    releaseRun();
    await flush();

    assert.equal(app.store.getState().status, null);
    assert.equal(app.store.getState().error, null);
    assert.equal(app.store.getState().globalNotice, '');
    assert.equal(elements.get('all-stop-button').disabled, true);
    assert.equal(elements.get('restart-live-button').disabled, true);
    assert.equal(elements.get('error-message').hidden, true);
  } finally {
    const session = app.getSession();
    if (session) await session.disconnect();
    await flush();
  }
});
