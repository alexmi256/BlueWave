import test from 'node:test';
import assert from 'node:assert/strict';

import * as p from '../../web/js/protocol.js';
import {
  CONTROL_LIMITS_DEFAULT,
  MAX_LIVE_UPDATE_RATE_HZ,
  MIN_LIVE_UPDATE_INTERVAL_MS,
  UI_FREQ_MAX_HZ,
  applyMotorControl,
  buildSetMotorCommand,
  buildSetRunCommand,
  clampControlValue,
  controlLimitsFromInfo,
  createInitialMotors,
  createLiveUpdateCoalescer,
  motorParamsForCommand,
  motorsFromStatus,
  normalizePanelMotor,
  parseControlValue,
  updateMotorEnabled,
  updateMotorWaveform,
} from '../../web/js/motor-controls.js';
import {
  buildPanelViewModel,
  mountMotorPanel,
  WAVEFORM_OPTIONS,
} from '../../web/js/motor-panel.js';
import {
  createFakeContainer,
  createFakeTemplate,
} from './fake-dom.mjs';
import { createStore } from '../../web/js/store.js';
import {
  PROTOCOL_ERROR_MESSAGES,
  describeError,
  formatErrorForDisplay,
} from '../../web/js/errors.js';

const { OPCODE, WAVEFORM, MODE, STATUS_FLAG, ERR_OK } = p;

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

async function flush() {
  for (let i = 0; i < 8; i += 1) {
    await new Promise((resolve) => setImmediate(resolve));
  }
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

test('control limits come from device INFO, capped to the 250 Hz UI tactile ceiling', () => {
  assert.deepEqual(controlLimitsFromInfo(null), CONTROL_LIMITS_DEFAULT);
  assert.equal(UI_FREQ_MAX_HZ, 250);
  assert.equal(CONTROL_LIMITS_DEFAULT.frequency_min_hz, 20);
  assert.equal(CONTROL_LIMITS_DEFAULT.frequency_max_hz, 250);
  assert.equal(CONTROL_LIMITS_DEFAULT.amplitude_max_pct, 100);
  assert.equal(CONTROL_LIMITS_DEFAULT.amplitude_ceiling_pct, 10);
  assert.equal(CONTROL_LIMITS_DEFAULT.phase_max_deg, 360);
  assert.equal(CONTROL_LIMITS_DEFAULT.ramp_min_ms, 20);
  assert.equal(CONTROL_LIMITS_DEFAULT.ramp_max_ms, 5000);

  // A reported device maximum above 250 Hz is capped in the UI.
  const custom = controlLimitsFromInfo({
    ...INFO,
    min_frequency_hz: 30,
    max_frequency_hz: 800,
    max_amplitude_pct: 7,
    min_ramp_ms: 25,
    max_ramp_ms: 4000,
  });
  assert.equal(custom.frequency_min_hz, 30);
  assert.equal(custom.frequency_max_hz, 250);
  assert.equal(custom.amplitude_ceiling_pct, 7);
  assert.equal(custom.amplitude_max_pct, 100);
  assert.equal(custom.ramp_min_ms, 25);
  assert.equal(custom.ramp_max_ms, 4000);

  // A device that reports a lower maximum still narrows the UI range.
  const lower = controlLimitsFromInfo({ ...INFO, max_frequency_hz: 200 });
  assert.equal(lower.frequency_max_hz, 200);
  const exact = controlLimitsFromInfo({ ...INFO, max_frequency_hz: 250 });
  assert.equal(exact.frequency_max_hz, 250);

  // Invalid/inverted reported ranges fall back rather than accepting nonsense.
  const bad = controlLimitsFromInfo({
    ...INFO,
    min_frequency_hz: 900,
    max_frequency_hz: 100,
    min_ramp_ms: 500,
    max_ramp_ms: 100,
  });
  assert.equal(bad.frequency_min_hz, 20);
  assert.equal(bad.frequency_max_hz, 250);
  assert.equal(bad.ramp_min_ms, 20);
  assert.equal(bad.ramp_max_ms, 5000);
});

test('clampControlValue clamps, rounds and rejects non-numeric panel input', () => {
  const limits = controlLimitsFromInfo(INFO);
  assert.equal(limits.frequency_max_hz, 250);
  assert.equal(clampControlValue('frequency_hz', 20, limits), 20);
  assert.equal(clampControlValue('frequency_hz', 250, limits), 250);
  assert.equal(clampControlValue('frequency_hz', 251, limits), 250);
  assert.equal(clampControlValue('frequency_hz', 1000, limits), 250);
  assert.equal(clampControlValue('frequency_hz', 5000, limits), 250);
  assert.equal(clampControlValue('frequency_hz', 1, limits), 20);
  assert.equal(clampControlValue('frequency_hz', '250', limits), 250);
  assert.equal(clampControlValue('frequency_hz', 20.6, limits), 21);
  // A device reporting max 200 Hz narrows the clamp further.
  const lower = controlLimitsFromInfo({ ...INFO, max_frequency_hz: 200 });
  assert.equal(clampControlValue('frequency_hz', 20, lower), 20);
  assert.equal(clampControlValue('frequency_hz', 200, lower), 200);
  assert.equal(clampControlValue('frequency_hz', 201, lower), 200);
  assert.equal(clampControlValue('frequency_hz', 1000, lower), 200);
  assert.equal(parseControlValue(''), null);
  assert.equal(parseControlValue('abc'), null);
  assert.equal(clampControlValue('frequency_hz', 'abc', limits), null);

  // The UI accepts 0..100 %; the device applies its hard ceiling separately.
  assert.equal(clampControlValue('amplitude_pct', 150, limits), 100);
  assert.equal(clampControlValue('amplitude_pct', -5, limits), 0);
  assert.equal(
    clampControlValue('amplitude_pct', 20, controlLimitsFromInfo({ ...INFO, max_amplitude_pct: 10 })),
    20,
  );

  assert.equal(clampControlValue('phase_deg', 400, limits), 360);
  assert.equal(clampControlValue('phase_deg', -1, limits), 0);
  assert.equal(clampControlValue('ramp_ms', 5, limits), 20);
  assert.equal(clampControlValue('ramp_ms', 9000, limits), 5000);
  assert.equal(
    clampControlValue('ramp_ms', 10, controlLimitsFromInfo({ ...INFO, min_ramp_ms: 25 })),
    25,
  );
  assert.equal(clampControlValue('waveform', 3, limits), 3);
  assert.equal(clampControlValue('waveform', 4, limits), null);
});

test('panel defaults and status mapping keep the 3-motor state shape', () => {
  const initial = createInitialMotors();
  assert.equal(initial.length, 3);
  assert.deepEqual(initial[0], MOTOR_DEFAULT);
  assert.notEqual(initial[0], initial[1]);

  const status = makeStatus({
    motors: [
      {
        waveform: WAVEFORM.TRIANGLE,
        frequency_hz: 440,
        amplitude_pct: 15,
        phase_deg: 90,
        ramp_ms: 200,
      },
      MOTOR_DEFAULT,
      {
        waveform: WAVEFORM.PULSE,
        frequency_hz: 60,
        amplitude_pct: 5,
        phase_deg: 180,
        ramp_ms: 50,
      },
    ],
  });
  const mapped = motorsFromStatus(status, controlLimitsFromInfo(INFO));
  assert.equal(mapped.length, 3);
  assert.equal(mapped[0].waveform, WAVEFORM.TRIANGLE);
  // Device-reported 440 Hz is clamped to the 250 Hz UI tactile ceiling.
  assert.equal(mapped[0].frequency_hz, 250);
  assert.equal(mapped[2].waveform, WAVEFORM.PULSE);
  assert.equal(mapped[2].frequency_hz, 60);

  const fallback = motorsFromStatus(
    makeStatus({ motors: [mapped[0]] }),
    controlLimitsFromInfo(INFO),
  );
  assert.equal(fallback.length, 3);
  assert.deepEqual(fallback[1], MOTOR_DEFAULT);
});

test('panel control edits map to SET_MOTOR and only change the bound motor', () => {
  const limits = controlLimitsFromInfo(INFO);
  const motors = createInitialMotors();
  const edited = applyMotorControl(motors, 0, 'frequency_hz', 5000, limits);
  assert.equal(edited.changed, true);
  assert.equal(edited.value, 250);
  assert.equal(edited.motor.frequency_hz, 250);
  assert.equal(edited.motors[0].frequency_hz, 250);
  assert.equal(edited.motors[1].frequency_hz, 200);
  assert.equal(edited.motors[2].frequency_hz, 200);

  // Per-motor index binding: editing index 1 never touches index 0/2.
  const editedOne = applyMotorControl(
    edited.motors,
    1,
    'amplitude_pct',
    150,
    limits,
  );
  assert.equal(editedOne.motor.amplitude_pct, 100);
  assert.equal(editedOne.motors[0].amplitude_pct, 0);
  assert.equal(editedOne.motors[2].amplitude_pct, 0);

  const waveformEdit = applyMotorControl(
    editedOne.motors,
    2,
    'waveform',
    WAVEFORM.PULSE,
    limits,
  );
  assert.equal(waveformEdit.motor.waveform, WAVEFORM.PULSE);
  assert.equal(waveformEdit.motors[0].waveform, WAVEFORM.OFF);

  const unchanged = applyMotorControl(
    waveformEdit.motors,
    2,
    'waveform',
    WAVEFORM.PULSE,
    limits,
  );
  assert.equal(unchanged.changed, false);
  assert.equal(unchanged.motors[2].waveform, WAVEFORM.PULSE);

  const invalid = applyMotorControl(
    waveformEdit.motors,
    0,
    'frequency_hz',
    'not-a-number',
    limits,
  );
  assert.equal(invalid.value, null);
  assert.equal(invalid.changed, false);
  assert.throws(() => applyMotorControl(motors, 3, 'ramp_ms', 100, limits), RangeError);
});

test('SET_MOTOR/SET_RUN builders produce valid protocol args and normalised params', () => {
  const limits = controlLimitsFromInfo(INFO);
  const motor = {
    waveform: WAVEFORM.SINE,
    frequency_hz: 5000,
    amplitude_pct: 150,
    phase_deg: 360,
    ramp_ms: 5,
  };
  const params = motorParamsForCommand(motor, limits);
  assert.deepEqual(params, {
    waveform: WAVEFORM.SINE,
    frequency_hz: 250,
    amplitude_pct: 100,
    phase_deg: 360,
    ramp_ms: 20,
  });

  const cmd = buildSetMotorCommand(0, motor, limits);
  assert.equal(cmd.opcode, OPCODE.SET_MOTOR);
  assert.equal(cmd.args.motor_index, 1);
  assert.deepEqual(cmd.args.params, params);

  // The codec itself normalises phase 360 -> 0 and encodes a 10-byte payload.
  const frame = p.encodeCommandFrame(1, cmd.opcode, cmd.args, {
    maxFrequencyHz: 1000,
  });
  const decoded = p.decodeCommandFrame(frame, { maxFrequencyHz: 1000 });
  assert.equal(decoded.opcode, OPCODE.SET_MOTOR);
  assert.equal(decoded.args.motor_index, 1);
  assert.equal(decoded.args.params.frequency_hz, 250);
  assert.equal(decoded.args.params.ramp_ms, 20);
  assert.equal(decoded.args.params.phase_deg, 0);

  assert.equal(buildSetMotorCommand(2, motor, limits).args.motor_index, 3);
  assert.throws(() => buildSetMotorCommand(3, motor, limits), RangeError);

  const run = buildSetRunCommand(true, 5000, limits);
  assert.deepEqual(run, {
    opcode: OPCODE.SET_RUN,
    args: { run: 1, ramp_ms: 5000 },
  });
  assert.deepEqual(buildSetRunCommand(false, 1, limits).args, {
    run: 0,
    ramp_ms: 20,
  });
});

test('enable/run checkbox and waveform select map to waveform + ensureRun', () => {
  const limits = controlLimitsFromInfo(INFO);
  let motors = createInitialMotors();
  let result = updateMotorEnabled(
    motors,
    0,
    true,
    WAVEFORM.TRIANGLE,
    limits,
  );
  assert.equal(result.waveform, WAVEFORM.TRIANGLE);
  assert.equal(result.ensureRun, true);
  assert.equal(result.motor.waveform, WAVEFORM.TRIANGLE);
  assert.equal(result.motor.frequency_hz, 200);

  motors = result.motors;
  const off = updateMotorEnabled(motors, 0, false, WAVEFORM.TRIANGLE, limits);
  assert.equal(off.waveform, WAVEFORM.OFF);
  assert.equal(off.ensureRun, false);
  assert.equal(off.motor.frequency_hz, 200);
  assert.equal(off.motor.ramp_ms, 50);

  // Re-enabling from off restores the remembered non-off waveform.
  const onAgain = updateMotorEnabled(
    off.motors,
    0,
    true,
    WAVEFORM.TRIANGLE,
    limits,
  );
  assert.equal(onAgain.waveform, WAVEFORM.TRIANGLE);
  assert.equal(onAgain.ensureRun, true);

  // Waveform select off/sine follows the same truth.
  const waveOff = updateMotorWaveform(onAgain.motors, 0, WAVEFORM.OFF, limits);
  assert.equal(waveOff.waveform, WAVEFORM.OFF);
  assert.equal(waveOff.ensureRun, false);
  const waveSine = updateMotorWaveform(
    waveOff.motors,
    0,
    WAVEFORM.SINE,
    limits,
  );
  assert.equal(waveSine.waveform, WAVEFORM.SINE);
  assert.equal(waveSine.ensureRun, true);
  const badWave = updateMotorWaveform(
    waveSine.motors,
    0,
    99,
    limits,
  );
  assert.equal(badWave.changed, false);
  assert.equal(badWave.motor.waveform, WAVEFORM.SINE);
});

test('panel view model binds to one index with device-truth defaults and ranges', () => {
  const motor0 = {
    waveform: WAVEFORM.SINE,
    frequency_hz: 180,
    amplitude_pct: 20,
    phase_deg: 90,
    ramp_ms: 100,
  };
  const motor1 = {
    waveform: WAVEFORM.TRIANGLE,
    frequency_hz: 120,
    amplitude_pct: 10,
    phase_deg: 180,
    ramp_ms: 200,
  };
  const motor2 = {
    waveform: WAVEFORM.PULSE,
    frequency_hz: 80,
    amplitude_pct: 5,
    phase_deg: 270,
    ramp_ms: 300,
  };
  const state = {
    connection: 'connected',
    deviceInfo: {
      ...INFO,
      max_amplitude_pct: 8,
      max_frequency_hz: 200,
      max_ramp_ms: 4000,
    },
    status: makeStatus({
      mode: MODE.LIVE,
      motors: [motor0, motor1, motor2],
    }),
    motors: [motor0, motor1, motor2],
  };

  const v0 = buildPanelViewModel(state, 0);
  assert.equal(v0.motorNumber, 1);
  assert.equal(v0.slot, 0);
  assert.equal(v0.disabled, false);
  assert.equal(v0.checked, true);
  assert.deepEqual(v0.motor, motor0);
  assert.equal(v0.limits.frequency_max_hz, 200);
  assert.equal(v0.limits.amplitude_ceiling_pct, 8);
  assert.equal(v0.limits.ramp_max_ms, 4000);
  assert.match(v0.hints.frequency_hz, /20–200 Hz \(from device info; UI tactile ceiling 250 Hz\)/);
  assert.match(v0.hints.amplitude_pct, /0–100 %.*8 %/);
  assert.match(v0.hints.ramp_ms, /20–4000 ms/);
  assert.match(v0.hints.phase_deg, /0–360°/);
  assert.match(v0.stateText, /Connected — Live \(run latch on\)/);

  const v1 = buildPanelViewModel(state, 1);
  assert.equal(v1.motorNumber, 2);
  assert.deepEqual(v1.motor, motor1);
  const v2 = buildPanelViewModel(state, 2);
  assert.equal(v2.motorNumber, 3);
  assert.deepEqual(v2.motor, motor2);
  assert.throws(() => buildPanelViewModel(state, 3), RangeError);

  // Run latch off makes the checked intent false until run is requested.
  const stopped = buildPanelViewModel(
    {
      ...state,
      status: makeStatus({ mode: MODE.STOPPED, flags: 0, motors: [motor0, motor1, motor2] }),
    },
    0,
  );
  assert.equal(stopped.checked, false);
  assert.match(stopped.stateText, /Stopped \(run latch off\)/);

  // A motor absent from active_mask is disabled and explained.
  const notFitted = buildPanelViewModel(
    { ...state, deviceInfo: { ...state.deviceInfo, active_mask: 0x01 } },
    1,
  );
  assert.equal(notFitted.fitted, false);
  assert.equal(notFitted.disabled, true);
  assert.match(notFitted.stateText, /Not fitted.*0x01/);
});

test('panel view model disables controls on disconnect while preserving last values', () => {
  const lastMotor = {
    waveform: WAVEFORM.SINE,
    frequency_hz: 232,
    amplitude_pct: 17,
    phase_deg: 45,
    ramp_ms: 250,
  };
  const disconnected = buildPanelViewModel(
    {
      connection: 'disconnected',
      deviceInfo: null,
      status: null,
      motors: [lastMotor, MOTOR_DEFAULT, MOTOR_DEFAULT],
    },
    0,
  );
  assert.equal(disconnected.disabled, true);
  assert.equal(disconnected.connected, false);
  assert.deepEqual(disconnected.motor, lastMotor);
  assert.equal(disconnected.motor.frequency_hz, 232);
  assert.equal(disconnected.motor.amplitude_pct, 17);
  assert.match(disconnected.stateText, /Disconnected — controls locked; last values kept/);
  assert.match(disconnected.hints.frequency_hz, /20–250 Hz \(protocol defaults; UI tactile ceiling 250 Hz\)/);

  // Connected but status not yet read still locks controls.
  const waiting = buildPanelViewModel(
    {
      connection: 'connected',
      deviceInfo: { ...INFO, active_mask: 0x07 },
      status: null,
      motors: [lastMotor, MOTOR_DEFAULT, MOTOR_DEFAULT],
    },
    0,
  );
  assert.equal(waiting.disabled, true);
  assert.match(waiting.stateText, /waiting for device status/);
});

test('all protocol error codes map to plain-language text', () => {
  for (let code = 0; code <= p.ERR_BUSY; code += 1) {
    assert.equal(typeof PROTOCOL_ERROR_MESSAGES[code], 'string', `code ${code}`);
    assert.ok(PROTOCOL_ERROR_MESSAGES[code].length > 0);
    if (code !== p.ERR_OK) {
      const error = new p.ProtocolError(code, 'raw device rejection');
      const described = describeError(error);
      assert.equal(described.code, code);
      assert.equal(described.codeName, p.errorCodeName(code));
      assert.equal(described.codeLabel, `0x${code.toString(16).padStart(2, '0')}`);
      assert.equal(described.message, PROTOCOL_ERROR_MESSAGES[code]);
      const formatted = formatErrorForDisplay(error);
      assert.match(formatted, new RegExp(`${p.errorCodeName(code)} \\(0x`));
    }
  }
});

test('WAVEFORM_OPTIONS cover off/sine/triangle/pulse and match protocol enum', () => {
  assert.deepEqual(
    WAVEFORM_OPTIONS.map((option) => option.value),
    [WAVEFORM.OFF, WAVEFORM.SINE, WAVEFORM.TRIANGLE, WAVEFORM.PULSE],
  );
});

test('coalescer keeps latest pending value and spaces updates by 50 ms', async () => {
  assert.equal(MAX_LIVE_UPDATE_RATE_HZ, 20);
  assert.equal(MIN_LIVE_UPDATE_INTERVAL_MS, 50);
  const clock = makeManualClock();
  const sent = [];
  let inFlight = 0;
  let maxInFlight = 0;
  const coalescer = createLiveUpdateCoalescer({
    now: clock.now,
    setTimer: clock.setTimeout,
    clearTimer: clock.clearTimeout,
    send: async (motorIndex, update) => {
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      sent.push({ at: clock.now(), motorIndex, update });
      await Promise.resolve();
      inFlight -= 1;
    },
  });

  for (let i = 0; i < 10; i += 1) {
    coalescer.queue(0, { motor: { ...MOTOR_DEFAULT, frequency_hz: 200 + i } });
  }
  // First event sends immediately; the remaining nine collapse to one latest.
  assert.equal(sent.length, 1);
  assert.equal(sent[0].update.motor.frequency_hz, 200);
  assert.equal(coalescer.pendingCount(), 1);
  assert.equal(coalescer.pendingUpdate(0).motor.frequency_hz, 209);
  assert.equal(coalescer.timerCount(), 0);
  await flush();
  assert.equal(coalescer.isInFlight(0), false);
  assert.equal(sent.length, 1);
  assert.equal(coalescer.timerCount(), 1);

  clock.advance(49);
  await flush();
  assert.equal(sent.length, 1);
  clock.advance(1);
  await flush();
  assert.equal(sent.length, 2);
  assert.equal(sent[1].at, 50);
  assert.equal(sent[1].update.motor.frequency_hz, 209);
  await flush();
  assert.equal(coalescer.isIdle(0), true);
  assert.equal(maxInFlight, 1);
  assert.equal(clock.pendingCount(), 0);
  assert.equal(coalescer.stats().sends, 2);
});

test('coalescer bounds rapid 10 ms slider events to <=20 Hz with no queue growth', async () => {
  const clock = makeManualClock();
  const sent = [];
  const coalescer = createLiveUpdateCoalescer({
    now: clock.now,
    setTimer: clock.setTimeout,
    clearTimer: clock.clearTimeout,
    send: async (motorIndex, update) => {
      sent.push({ at: clock.now(), update });
    },
  });
  let maxPending = 0;
  for (let step = 0; step < 100; step += 1) {
    if (step > 0) {
      clock.advance(10);
      await flush();
    }
    coalescer.queue(0, {
      motor: { ...MOTOR_DEFAULT, frequency_hz: 200 + step },
    });
    maxPending = Math.max(maxPending, coalescer.pendingCount());
    assert.ok(coalescer.pendingCount() <= 1);
    assert.ok(coalescer.inFlightCount() <= 1);
    await flush();
  }
  // 0..990 ms at 10 ms input events -> sends at 0, 50, ..., 950 (20 sends).
  assert.equal(sent.length, 20);
  for (let i = 1; i < sent.length; i += 1) {
    assert.ok(
      sent[i].at - sent[i - 1].at >= 50,
      `spacing ${sent[i].at - sent[i - 1].at} ms`,
    );
  }
  assert.ok(maxPending <= 1);
  // The latest event (step 99) is still pending and goes out at t=1000.
  assert.equal(coalescer.pendingUpdate(0).motor.frequency_hz, 299);
  clock.advance(10);
  await flush();
  assert.equal(sent.length, 21);
  assert.equal(sent[20].at, 1000);
  assert.equal(sent[20].update.motor.frequency_hz, 299);
  assert.equal(coalescer.isIdle(0), true);
  for (const entry of sent) {
    assert.ok(entry.at >= 0);
  }
});

test('coalescer holds latest pending while a slow in-flight update completes', async () => {
  const clock = makeManualClock();
  const sent = [];
  const resolvers = [];
  const coalescer = createLiveUpdateCoalescer({
    now: clock.now,
    setTimer: clock.setTimeout,
    clearTimer: clock.clearTimeout,
    send: (motorIndex, update) => {
      sent.push(update.motor.frequency_hz);
      return new Promise((resolve) => resolvers.push(resolve));
    },
  });

  coalescer.queue(0, { motor: { ...MOTOR_DEFAULT, frequency_hz: 300 } });
  coalescer.queue(0, { motor: { ...MOTOR_DEFAULT, frequency_hz: 301 } });
  coalescer.queue(0, { motor: { ...MOTOR_DEFAULT, frequency_hz: 302 } });
  assert.deepEqual(sent, [300]);
  assert.equal(coalescer.isInFlight(0), true);
  assert.equal(coalescer.pendingCount(), 1);
  assert.equal(coalescer.pendingUpdate(0).motor.frequency_hz, 302);

  // No timer fires and no second send starts while the response is pending.
  clock.advance(500);
  await flush();
  assert.deepEqual(sent, [300]);
  resolverFirst();
  await flush();
  assert.deepEqual(sent, [300, 302]);
  assert.equal(coalescer.isInFlight(0), true);
  resolvers[1]();
  await flush();
  assert.equal(coalescer.isIdle(0), true);

  function resolverFirst() {
    resolvers[0]();
  }
});

test('coalescer keeps per-motor slots independent (no cross-motor overwrite)', async () => {
  const clock = makeManualClock();
  const sent = [];
  const resolvers = new Map();
  const coalescer = createLiveUpdateCoalescer({
    now: clock.now,
    setTimer: clock.setTimeout,
    clearTimer: clock.clearTimeout,
    send: (motorIndex, update) => {
      sent.push({ motorIndex, frequency_hz: update.motor.frequency_hz });
      return new Promise((resolve) => {
        const list = resolvers.get(motorIndex) ?? [];
        list.push(resolve);
        resolvers.set(motorIndex, list);
      });
    },
  });
  const resolveNext = (motorIndex) => {
    const list = resolvers.get(motorIndex);
    list.shift()();
  };

  coalescer.queue(0, { motor: { ...MOTOR_DEFAULT, frequency_hz: 400 } });
  coalescer.queue(1, { motor: { ...MOTOR_DEFAULT, frequency_hz: 500 } });
  assert.deepEqual(sent, [
    { motorIndex: 0, frequency_hz: 400 },
    { motorIndex: 1, frequency_hz: 500 },
  ]);

  coalescer.queue(0, { motor: { ...MOTOR_DEFAULT, frequency_hz: 401 } });
  coalescer.queue(0, { motor: { ...MOTOR_DEFAULT, frequency_hz: 402 } });
  coalescer.queue(1, { motor: { ...MOTOR_DEFAULT, frequency_hz: 501 } });
  coalescer.queue(2, { motor: { ...MOTOR_DEFAULT, frequency_hz: 600 } });
  assert.equal(coalescer.inFlightCount(), 3);
  assert.equal(coalescer.pendingUpdate(0).motor.frequency_hz, 402);
  assert.equal(coalescer.pendingUpdate(1).motor.frequency_hz, 501);
  assert.equal(coalescer.pendingUpdate(2), null);
  assert.equal(coalescer.pendingCount(), 2);

  resolveNext(0);
  resolveNext(1);
  resolveNext(2);
  await flush();
  assert.equal(coalescer.timerCount(), 2);
  clock.advance(50);
  await flush();
  assert.equal(sent.filter((x) => x.motorIndex === 0).at(-1).frequency_hz, 402);
  assert.equal(sent.filter((x) => x.motorIndex === 1).at(-1).frequency_hz, 501);
  assert.equal(sent.filter((x) => x.motorIndex === 2).at(-1).frequency_hz, 600);
  assert.equal(coalescer.inFlightCount(), 2);
  resolveNext(0);
  resolveNext(1);
  await flush();
  assert.equal(coalescer.isIdle(0), true);
  assert.equal(coalescer.isIdle(1), true);
  assert.equal(coalescer.isIdle(2), true);
});

test('coalescer reports send errors, keeps latest pending and supports cancel', async () => {
  const clock = makeManualClock();
  const errors = [];
  const sent = [];
  let failNext = true;
  const coalescer = createLiveUpdateCoalescer({
    now: clock.now,
    setTimer: clock.setTimeout,
    clearTimer: clock.clearTimeout,
    onError: (error, motorIndex) => errors.push({ error, motorIndex }),
    send: async (motorIndex, update) => {
      sent.push(update.motor.frequency_hz);
      if (failNext) {
        failNext = false;
        throw new Error('device rejected');
      }
    },
  });

  coalescer.queue(0, { motor: { ...MOTOR_DEFAULT, frequency_hz: 210 } });
  coalescer.queue(0, { motor: { ...MOTOR_DEFAULT, frequency_hz: 211 } });
  await flush();
  assert.equal(errors.length, 1);
  assert.equal(errors[0].motorIndex, 0);
  assert.equal(errors[0].error.message, 'device rejected');
  assert.equal(coalescer.timerCount(), 1);
  clock.advance(50);
  await flush();
  assert.deepEqual(sent, [210, 211]);
  assert.equal(coalescer.isIdle(0), true);

  // Cancel clears pending/timer and ignores old in-flight settlement.
  let settleSlow;
  const slow = createLiveUpdateCoalescer({
    now: clock.now,
    setTimer: clock.setTimeout,
    clearTimer: clock.clearTimeout,
    onError: (error) => errors.push({ error, motorIndex: 99 }),
    send: (motorIndex, update) => {
      sent.push(update.motor.frequency_hz);
      return new Promise((resolve) => {
        settleSlow = resolve;
      });
    },
  });
  slow.queue(0, { motor: { ...MOTOR_DEFAULT, frequency_hz: 710 } });
  slow.queue(0, { motor: { ...MOTOR_DEFAULT, frequency_hz: 711 } });
  assert.equal(slow.pendingCount(), 1);
  slow.cancelAll();
  assert.equal(slow.pendingCount(), 0);
  assert.equal(slow.timerCount(), 0);
  assert.equal(slow.isIdle(0), true);
  slow.queue(0, { motor: { ...MOTOR_DEFAULT, frequency_hz: 712 } });
  assert.equal(sent.at(-1), 712);
  settleSlow();
  await flush();
  assert.equal(errors.length, 1);
  assert.equal(slow.pendingCount(), 0);
});

test('coalesced updates encode to valid latest-wins SET_MOTOR frames', async () => {
  const clock = makeManualClock();
  const limits = controlLimitsFromInfo(INFO);
  const frames = [];
  const updates = [];
  const coalescer = createLiveUpdateCoalescer({
    now: clock.now,
    setTimer: clock.setTimeout,
    clearTimer: clock.clearTimeout,
    send: async (motorIndex, update) => {
      updates.push(update.ensureRun === true);
      const cmd = buildSetMotorCommand(motorIndex, update.motor, limits);
      frames.push({
        at: clock.now(),
        frame: p.encodeCommandFrame(frames.length + 1, cmd.opcode, cmd.args, {
          maxFrequencyHz: limits.frequency_max_hz,
        }),
      });
    },
  });

  const initial = { ...MOTOR_DEFAULT, waveform: WAVEFORM.SINE, frequency_hz: 200 };
  const motorA = {
    ...MOTOR_DEFAULT,
    waveform: WAVEFORM.SINE,
    frequency_hz: 9999, // clamps to the 250 Hz UI tactile ceiling
    amplitude_pct: 150, // clamps to 100
  };
  const motorB = { ...motorA, frequency_hz: 241 };
  coalescer.queue(0, { motor: initial, ensureRun: false });
  // Enable arrives while the first update is in flight; a later slider event
  // in the same coalescing window must not drop the run request.
  coalescer.queue(0, { motor: motorA, ensureRun: true });
  coalescer.queue(0, { motor: motorB, ensureRun: false });
  await flush();
  assert.equal(coalescer.pendingUpdate(0).ensureRun, true);
  clock.advance(50);
  await flush();
  assert.equal(frames.length, 2);
  assert.deepEqual(updates, [false, true]);
  const decoded = p.decodeCommandFrame(frames[0].frame, { maxFrequencyHz: 1000 });
  assert.equal(decoded.opcode, OPCODE.SET_MOTOR);
  assert.equal(decoded.args.motor_index, 1);
  assert.equal(decoded.args.params.frequency_hz, 200);
  const latest = p.decodeCommandFrame(frames[1].frame, { maxFrequencyHz: 1000 });
  assert.equal(latest.args.params.frequency_hz, 241);
  assert.equal(latest.args.params.amplitude_pct, 100);
  assert.equal(frames[1].at - frames[0].at, 50);
  assert.equal(buildPanelViewModel({ motors: createInitialMotors() }, 0).checked, false);
});


test('mountMotorPanel wires template controls, clamps input, and disables on disconnect', () => {
  const motor0 = {
    waveform: WAVEFORM.SINE,
    frequency_hz: 220,
    amplitude_pct: 20,
    phase_deg: 90,
    ramp_ms: 100,
  };
  const motor1 = {
    waveform: WAVEFORM.TRIANGLE,
    frequency_hz: 180,
    amplitude_pct: 10,
    phase_deg: 180,
    ramp_ms: 200,
  };
  const store = createStore({
    connection: 'connected',
    deviceInfo: {
      ...INFO,
      active_mask: 0x07,
      max_amplitude_pct: 8,
      max_frequency_hz: 750,
      max_ramp_ms: 4000,
    },
    status: makeStatus({ mode: MODE.LIVE, motors: [motor0, motor1, MOTOR_DEFAULT] }),
    motors: [motor0, motor1, MOTOR_DEFAULT],
    error: null,
  });
  const updates = [];
  const container = createFakeContainer();
  const panel = mountMotorPanel({
    doc: {},
    container,
    template: createFakeTemplate(),
    index: 0,
    store,
    onUpdate: (motorIndex, update) =>
      updates.push({ motorIndex, ...update }),
  });
  const root = panel.root;
  assert.equal(root.dataset.motorIndex, '0');
  assert.equal(root.querySelector('[data-role="title"]').textContent, 'Motor 1');
  assert.equal(
    root.querySelector('[data-role="slot"]').textContent,
    'Motor 1 · TDM slot 0',
  );
  assert.equal(root.querySelector('legend').textContent, 'Motor 1 controls');
  assert.equal(
    root.querySelector('[data-role="enabled-label"]').textContent,
    'Enable / run motor 1',
  );
  assert.equal(root.querySelector('[data-role="fieldset"]').disabled, false);
  assert.match(
    root.querySelector('[data-role="state"]').textContent,
    /Connected — Live \(run latch on\)/,
  );

  const frequencyNumber = root.querySelector(
    '[data-field="frequency_hz"][data-kind="number"]',
  );
  const frequencySlider = root.querySelector(
    '[data-field="frequency_hz"][data-kind="slider"]',
  );
  const frequencyLabel = root.querySelector('[data-label="frequency_hz"]');
  const frequencyHint = root.querySelector('[data-hint="frequency_hz"]');
  assert.equal(frequencyNumber.id, 'motor-1-frequency_hz');
  assert.equal(frequencyLabel.htmlFor, 'motor-1-frequency_hz');
  assert.equal(frequencyHint.id, 'motor-1-frequency_hz-hint');
  assert.equal(frequencyNumber.getAttribute('aria-describedby'), frequencyHint.id);
  assert.equal(frequencySlider.min, '20');
  assert.equal(frequencySlider.max, '250');
  assert.equal(frequencyNumber.min, '20');
  assert.equal(frequencyNumber.max, '250');
  assert.equal(frequencyNumber.value, '220');
  assert.match(
    frequencyHint.textContent,
    /20–250 Hz \(from device info; UI tactile ceiling 250 Hz\)/,
  );
  assert.match(
    root.querySelector('[data-hint="amplitude_pct"]').textContent,
    /10–100|0–100 %.*8 %/,
  );
  assert.match(
    root.querySelector('[data-hint="ramp_ms"]').textContent,
    /20–4000 ms/,
  );
  const enabled = root.querySelector('[data-control="enabled"]');
  const waveform = root.querySelector('[data-control="waveform"]');
  assert.equal(enabled.checked, true);
  assert.equal(waveform.value, '1');

  // Waveform select updates state and asks for SET_RUN(1) when non-off.
  waveform.value = '2';
  waveform.dispatch('change');
  assert.equal(store.getState().motors[0].waveform, WAVEFORM.TRIANGLE);
  assert.equal(updates.length, 1);
  assert.equal(updates[0].motorIndex, 0);
  assert.equal(updates[0].ensureRun, true);
  assert.equal(updates[0].motor.waveform, WAVEFORM.TRIANGLE);

  // Out-of-range number text is not committed while typing, then clamps on change.
  frequencyNumber.value = '1500';
  frequencyNumber.dispatch('input');
  assert.equal(store.getState().motors[0].frequency_hz, 220);
  assert.equal(updates.length, 1);
  frequencyNumber.dispatch('change');
  assert.equal(store.getState().motors[0].frequency_hz, 250);
  assert.equal(frequencyNumber.value, '250');
  assert.equal(frequencySlider.value, '250');
  assert.equal(updates.length, 2);
  assert.equal(updates[1].ensureRun, false);
  assert.equal(updates[1].motor.frequency_hz, 250);

  // Invalid text resets to the stored value without sending an update.
  frequencyNumber.value = 'abc';
  frequencyNumber.dispatch('change');
  assert.equal(store.getState().motors[0].frequency_hz, 250);
  assert.equal(frequencyNumber.value, '250');
  assert.equal(updates.length, 2);

  // Slider input updates the paired number and sends the latest value.
  const amplitudeSlider = root.querySelector(
    '[data-field="amplitude_pct"][data-kind="slider"]',
  );
  const amplitudeNumber = root.querySelector(
    '[data-field="amplitude_pct"][data-kind="number"]',
  );
  amplitudeSlider.value = '35';
  amplitudeSlider.dispatch('input');
  assert.equal(store.getState().motors[0].amplitude_pct, 35);
  assert.equal(amplitudeNumber.value, '35');
  assert.equal(updates.at(-1).motor.amplitude_pct, 35);

  // Disconnect render locks the fieldset/inputs while keeping last values.
  store.setState({
    connection: 'disconnected',
    deviceInfo: null,
    status: null,
  });
  panel.render(store.getState());
  assert.equal(root.querySelector('[data-role="fieldset"]').disabled, true);
  assert.equal(frequencyNumber.disabled, true);
  assert.equal(frequencySlider.disabled, true);
  assert.equal(enabled.disabled, true);
  assert.equal(waveform.disabled, true);
  assert.match(
    root.querySelector('[data-role="state"]').textContent,
    /Disconnected — controls locked; last values kept/,
  );
  assert.equal(frequencyNumber.value, '250');
  assert.equal(amplitudeNumber.value, '35');

  // The same component mounts for another index with index-specific labels/ids.
  const secondStore = createStore({
    connection: 'connected',
    deviceInfo: { ...INFO, active_mask: 0x07, max_frequency_hz: 200 },
    status: makeStatus({ mode: MODE.IDLE, motors: [motor0, motor1, MOTOR_DEFAULT] }),
    motors: [motor0, motor1, MOTOR_DEFAULT],
  });
  const secondContainer = createFakeContainer();
  const secondPanel = mountMotorPanel({
    doc: {},
    container: secondContainer,
    template: createFakeTemplate(),
    index: 1,
    store: secondStore,
  });
  assert.equal(
    secondPanel.root.querySelector('[data-role="title"]').textContent,
    'Motor 2',
  );
  assert.equal(
    secondPanel.root.querySelector('[data-role="slot"]').textContent,
    'Motor 2 · TDM slot 1',
  );
  assert.equal(
    secondPanel.root.querySelector('legend').textContent,
    'Motor 2 controls',
  );
  assert.equal(
    secondPanel.root.querySelector('[data-field="frequency_hz"][data-kind="number"]').id,
    'motor-2-frequency_hz',
  );
  const secondFrequency = secondPanel.root.querySelector(
    '[data-field="frequency_hz"][data-kind="number"]',
  );
  assert.equal(secondFrequency.value, '180');
  assert.equal(secondFrequency.min, '20');
  assert.equal(secondFrequency.max, '200');
  assert.match(
    secondPanel.root.querySelector('[data-hint="frequency_hz"]').textContent,
    /20–200 Hz \(from device info; UI tactile ceiling 250 Hz\)/,
  );
  secondFrequency.value = '1000';
  secondFrequency.dispatch('change');
  assert.equal(secondStore.getState().motors[1].frequency_hz, 200);
  assert.equal(secondFrequency.value, '200');
});

test('panel clamps device-reported >250 Hz visibly and honours a lower reported max', () => {
  const status = makeStatus({
    motors: [
      {
        waveform: WAVEFORM.SINE,
        frequency_hz: 1000,
        amplitude_pct: 5,
        phase_deg: 0,
        ramp_ms: 50,
      },
      MOTOR_DEFAULT,
      MOTOR_DEFAULT,
    ],
  });
  const state = {
    connection: 'connected',
    deviceInfo: INFO,
    status,
    motors: [status.motors[0], MOTOR_DEFAULT, MOTOR_DEFAULT],
  };
  const view = buildPanelViewModel(state, 0);
  assert.equal(view.motor.frequency_hz, 250);
  assert.equal(view.clampedFrequencyFrom, 1000);
  assert.match(view.hints.frequency_hz, /Device reports 1000 Hz/);
  assert.match(view.hints.frequency_hz, /clamped to 250 Hz/);

  const lower = buildPanelViewModel(
    {
      ...state,
      deviceInfo: { ...INFO, max_frequency_hz: 200 },
    },
    0,
  );
  assert.equal(lower.limits.frequency_max_hz, 200);
  assert.equal(lower.motor.frequency_hz, 200);
  assert.equal(lower.clampedFrequencyFrom, 1000);
  assert.match(lower.hints.frequency_hz, /20–200 Hz/);
  assert.match(lower.hints.frequency_hz, /clamped to 200 Hz/);
});

test('motor panel controls accept 20/250 and clamp 251/1000 to 250 in DOM events', () => {
  const limits = controlLimitsFromInfo(INFO);
  let motors = createInitialMotors();
  for (const [input, expected] of [
    [20, 20],
    [250, 250],
    [251, 250],
    [1000, 250],
  ]) {
    const edited = applyMotorControl(motors, 0, 'frequency_hz', input, limits);
    assert.equal(edited.value, expected);
    assert.equal(edited.motor.frequency_hz, expected);
    motors = edited.motors;
  }
});
