import test from 'node:test';
import assert from 'node:assert/strict';

import * as p from '../../web/js/protocol.js';
import {
  QUICK_PATTERN_ACTION_LABEL,
  QUICK_PATTERN_CONFIGS,
  QUICK_PATTERN_CUSTOMIZE_LABEL,
  QUICK_PATTERN_IDS,
  QUICK_PATTERN_INFO,
  QUICK_PATTERN_ONE_SHOT_ACTION_LABEL,
  QuickPatternError,
  generateQuickPattern,
  generateQuickPatternSequence,
  getQuickPatternCustomizePrefill,
  getQuickPatternInfo,
  reportedMaxAmplitudePct,
} from '../../web/js/quick-patterns.js';
import {
  PATTERN_KIND,
  PATTERN_TEMPLATE_INFO,
  generatePattern,
} from '../../web/js/pattern-generator.js';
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
import {
  mountSequenceEditor,
  quickPatternButtonId,
  quickPatternCustomizeButtonId,
  quickPatternDescriptionId,
} from '../../web/js/sequence-editor.js';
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

const BENCH_INFO = Object.freeze({ ...INFO, max_amplitude_pct: 100 });
const LIMITS = sequenceLimitsFromInfo(INFO);
const BENCH_LIMITS = sequenceLimitsFromInfo(BENCH_INFO);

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

test('quick pattern presets cover nine looping presets plus a separate max-amplitude one-shot', () => {
  assert.equal(QUICK_PATTERN_INFO.length, 10);
  assert.deepEqual(
    QUICK_PATTERN_INFO.map((entry) => entry.id),
    [
      QUICK_PATTERN_IDS.PULSE_BUZZ,
      QUICK_PATTERN_IDS.TWO_TONE_BEAT,
      QUICK_PATTERN_IDS.PING_TAP,
      QUICK_PATTERN_IDS.PULSE_TRAIN_THROB,
      QUICK_PATTERN_IDS.SLOW_THROB,
      QUICK_PATTERN_IDS.SWELL,
      QUICK_PATTERN_IDS.HEARTBEAT,
      QUICK_PATTERN_IDS.RUMBLE,
      QUICK_PATTERN_IDS.STUTTER,
      QUICK_PATTERN_IDS.MAX_AMP_TEST,
    ],
  );
  assert.deepEqual(
    QUICK_PATTERN_INFO.map((entry) => entry.name),
    [
      'Pulse buzz',
      'Two-tone beat',
      'Ping / tap',
      'Chug',
      'Slow throb',
      'Swell',
      'Heartbeat',
      'Rumble',
      'Stutter',
      'Max amplitude test',
    ],
  );
  for (const info of QUICK_PATTERN_INFO) {
    const expectedLabel = info.oneShot
      ? QUICK_PATTERN_ONE_SHOT_ACTION_LABEL
      : QUICK_PATTERN_ACTION_LABEL;
    assert.equal(info.actionLabel, expectedLabel);
    assert.ok(info.description.length > 10);
    assert.equal(info.oneShot, info.id === QUICK_PATTERN_IDS.MAX_AMP_TEST);
    assert.deepEqual(getQuickPatternInfo(info.id), info);
  }
  assert.equal(QUICK_PATTERN_CUSTOMIZE_LABEL, 'Customize…');

  for (const info of QUICK_PATTERN_INFO) {
    if (info.oneShot) continue;
    const generated = generateQuickPattern(info.id, LIMITS);
    assert.equal(generated.id, info.id);
    assert.equal(generated.name, info.name);
    assert.equal(generated.oneShot, false);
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
          const expectedWave =
            info.id === QUICK_PATTERN_IDS.SLOW_THROB ||
            info.id === QUICK_PATTERN_IDS.RUMBLE
              ? WAVEFORM.TRIANGLE
              : WAVEFORM.PULSE;
          assert.equal(m.waveform, expectedWave, info.id);
          assert.ok(m.frequency_hz >= 20 && m.frequency_hz <= 250);
          assert.ok(m.amplitude_pct >= 1 && m.amplitude_pct <= 50);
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

  // Max-amplitude one-shot follows INFO.max_amplitude_pct for 10/50/100 and
  // is always ONCE (never a FOREVER loop and never hardcoded to 100 %).
  for (const ceiling of [10, 50, 100]) {
    const info = { ...INFO, max_amplitude_pct: ceiling };
    const limits = sequenceLimitsFromInfo(info);
    const generated = generateQuickPattern(QUICK_PATTERN_IDS.MAX_AMP_TEST, limits, {
      deviceInfo: info,
    });
    assert.equal(generated.oneShot, true);
    assert.equal(generated.sequence.loop_mode, LOOP_MODE.ONCE);
    assert.equal(generated.sequence.loop_count, 0);
    assert.equal(generated.stepCount, 1);
    assert.equal(generated.totalDurationMs, 1000);
    assert.equal(generated.steps[0].duration_ms, 1000);
    for (const m of generated.steps[0].motors) {
      assert.equal(m.waveform, WAVEFORM.PULSE);
      assert.equal(m.frequency_hz, 65);
      assert.equal(m.amplitude_pct, ceiling);
      assert.equal(m.ramp_ms, 50);
    }
    assert.equal(validateSequence(generated.sequence, limits).valid, true);
    assert.match(generated.description, new RegExp(`ceiling ${ceiling} %`));
    assert.match(generated.description, /one-shot/);
    assert.match(generated.description, /ONCE/);
    const encoded = p.encodeSequenceStep(generated.steps[0], {
      maxFrequencyHz: info.max_frequency_hz,
    });
    assert.deepEqual(
      p.decodeSequenceStep(encoded, { maxFrequencyHz: info.max_frequency_hz }),
      generated.steps[0],
    );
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
    assert.equal(m.amplitude_pct, 50);
    assert.equal(m.ramp_ms, 50);
  }

  const twoTone = generateQuickPattern(QUICK_PATTERN_IDS.TWO_TONE_BEAT, LIMITS);
  assert.equal(twoTone.stepCount, 16);
  assert.equal(twoTone.totalDurationMs, 2400);
  assert.equal(twoTone.pattern.beatDifferenceHz, 6);
  assert.deepEqual(
    twoTone.steps.map((step) => step.motors[0].frequency_hz),
    Array.from({ length: 16 }, (_, i) => (i % 2 === 0 ? 48 : 54)),
  );
  for (const step of twoTone.steps) {
    assert.equal(step.duration_ms, 150);
    for (const m of step.motors) {
      assert.equal(m.waveform, WAVEFORM.PULSE);
      assert.equal(m.amplitude_pct, 50);
      assert.equal(m.ramp_ms, 50);
    }
  }
  assert.match(twoTone.description, /48\/54 Hz/);
  assert.match(twoTone.description, /150 ms/);
  assert.match(twoTone.description, /Δ6 Hz/);

  const ping = generateQuickPattern(QUICK_PATTERN_IDS.PING_TAP, LIMITS);
  assert.equal(ping.stepCount, 16);
  assert.equal(ping.totalDurationMs, 3200);
  for (let index = 0; index < ping.steps.length; index += 1) {
    const step = ping.steps[index];
    if (index % 2 === 0) {
      assert.equal(step.duration_ms, 25);
      for (const m of step.motors) {
        assert.equal(m.waveform, WAVEFORM.PULSE);
        assert.equal(m.frequency_hz, 70);
        assert.equal(m.amplitude_pct, 50);
      }
    } else {
      assert.equal(step.duration_ms, 375);
      for (const m of step.motors) {
        assert.equal(m.waveform, WAVEFORM.OFF);
        assert.equal(m.frequency_hz, 0);
        assert.equal(m.amplitude_pct, 0);
      }
    }
  }
  assert.match(ping.description, /70 Hz Pulse 25 ms on \/ 375 ms off/);
  assert.match(ping.description, /400 ms period/);

  const chug = generateQuickPattern(QUICK_PATTERN_IDS.PULSE_TRAIN_THROB, LIMITS);
  assert.equal(chug.name, 'Chug');
  assert.equal(chug.stepCount, 16);
  assert.equal(chug.totalDurationMs, 2000);
  for (let index = 0; index < chug.steps.length; index += 1) {
    const step = chug.steps[index];
    assert.equal(step.duration_ms, 125);
    const on = index % 2 === 0;
    for (const m of step.motors) {
      assert.equal(m.waveform, on ? WAVEFORM.PULSE : WAVEFORM.OFF);
      assert.equal(m.frequency_hz, on ? 40 : 0);
      assert.equal(m.amplitude_pct, on ? 50 : 0);
    }
  }
  assert.match(chug.description, /40 Hz Pulse 125 ms on \/ 125 ms off/);
  assert.match(chug.description, /50 % duty/);

  const slowThrob = generateQuickPattern(QUICK_PATTERN_IDS.SLOW_THROB, LIMITS);
  assert.equal(slowThrob.stepCount, 16);
  assert.equal(slowThrob.totalDurationMs, 5336);
  for (let index = 0; index < slowThrob.steps.length; index += 1) {
    const step = slowThrob.steps[index];
    const on = index % 2 === 0;
    assert.equal(step.duration_ms, on ? 233 : 434);
    for (const m of step.motors) {
      assert.equal(m.waveform, on ? WAVEFORM.TRIANGLE : WAVEFORM.OFF);
      assert.equal(m.frequency_hz, on ? 55 : 0);
      assert.equal(m.amplitude_pct, on ? 50 : 0);
      assert.equal(m.ramp_ms, 50);
    }
  }
  assert.match(slowThrob.description, /55 Hz Triangle 233 ms on \/ 434 ms off/);
  assert.match(slowThrob.description, /35 % duty/);
  assert.match(slowThrob.description, /8 cycles/);

  const heartbeat = generateQuickPattern(QUICK_PATTERN_IDS.HEARTBEAT, LIMITS);
  assert.equal(heartbeat.stepCount, 24);
  assert.equal(heartbeat.totalDurationMs, 4500);
  const heartbeatDurations = [85, 290, 85, 290];
  for (let index = 0; index < heartbeat.steps.length; index += 1) {
    const step = heartbeat.steps[index];
    const slot = index % 4;
    const on = slot === 0 || slot === 2;
    assert.equal(step.duration_ms, heartbeatDurations[slot]);
    for (const m of step.motors) {
      assert.equal(m.waveform, on ? WAVEFORM.PULSE : WAVEFORM.OFF);
      assert.equal(m.frequency_hz, on ? 45 : 0);
      assert.equal(m.amplitude_pct, on ? 50 : 0);
      assert.equal(m.ramp_ms, 50);
      assert.equal(m.phase_deg, 0);
    }
  }
  assert.match(heartbeat.description, /45 Hz Pulse double tap 85 ms on \/ 290 ms gap/);
  assert.match(heartbeat.description, /750 ms period/);

  const swell = generateQuickPattern(QUICK_PATTERN_IDS.SWELL, LIMITS);
  assert.equal(swell.stepCount, 16);
  assert.equal(swell.totalDurationMs, 833);
  const amplitudes = swell.steps.map((step) => step.motors[0].amplitude_pct);
  assert.equal(amplitudes[0], 5);
  assert.equal(amplitudes[amplitudes.length - 1], 5);
  assert.equal(Math.max(...amplitudes), 50);
  assert.equal(Math.min(...amplitudes), 5);
  assert.ok(amplitudes.every((amp) => amp >= 5 && amp <= 50));
  assert.deepEqual(
    swell.pattern.directions,
    Array.from({ length: 16 }, (_, i) => (i < 8 ? 'up' : 'down')),
  );
  assert.equal(
    swell.steps.reduce((sum, step) => sum + step.duration_ms, 0),
    833,
  );
  for (const step of swell.steps) {
    for (const m of step.motors) {
      assert.equal(m.waveform, WAVEFORM.PULSE);
      assert.equal(m.frequency_hz, 65);
      assert.equal(m.ramp_ms, 50);
    }
  }

  const rumble = generateQuickPattern(QUICK_PATTERN_IDS.RUMBLE, LIMITS);
  assert.equal(rumble.stepCount, 1);
  assert.equal(rumble.totalDurationMs, 1000);
  for (const m of rumble.steps[0].motors) {
    assert.equal(m.waveform, WAVEFORM.TRIANGLE);
    assert.equal(m.frequency_hz, 28);
    assert.equal(m.amplitude_pct, 50);
    assert.equal(m.ramp_ms, 50);
  }
  assert.match(rumble.description, /28 Hz Triangle continuous/);

  const stutter = generateQuickPattern(QUICK_PATTERN_IDS.STUTTER, LIMITS);
  assert.equal(stutter.stepCount, 20);
  assert.equal(stutter.totalDurationMs, 1000);
  for (let index = 0; index < stutter.steps.length; index += 1) {
    const step = stutter.steps[index];
    const on = index % 2 === 0;
    assert.equal(step.duration_ms, on ? 20 : 80);
    for (const m of step.motors) {
      assert.equal(m.waveform, on ? WAVEFORM.PULSE : WAVEFORM.OFF);
      assert.equal(m.frequency_hz, on ? 90 : 0);
      assert.equal(m.amplitude_pct, on ? 50 : 0);
      assert.equal(m.ramp_ms, 50);
    }
  }
  assert.match(stutter.description, /90 Hz Pulse gated 20 ms on \/ 80 ms off/);
  assert.match(stutter.description, /20 % duty/);
  assert.match(stutter.description, /100 ms period/);

  assert.equal(QUICK_PATTERN_CONFIGS[QUICK_PATTERN_IDS.PULSE_BUZZ].off_ms, 0);
  assert.equal(QUICK_PATTERN_CONFIGS[QUICK_PATTERN_IDS.MAX_AMP_TEST].amplitude_pct, null);
  for (const id of Object.values(QUICK_PATTERN_IDS)) {
    if (id === QUICK_PATTERN_IDS.MAX_AMP_TEST) continue;
    assert.equal(QUICK_PATTERN_CONFIGS[id].amplitude_pct, 50, id);
  }
  assert.equal(QUICK_PATTERN_CONFIGS[QUICK_PATTERN_IDS.SWELL].amp_min_pct, 5);
  assert.equal(QUICK_PATTERN_CONFIGS[QUICK_PATTERN_IDS.SWELL].amp_max_pct, 50);
});

test('quick pattern card descriptions include retuned firmware parameters and saved overrides drive the sequence fallback', () => {
  const descriptionChecks = {
    [QUICK_PATTERN_IDS.PULSE_BUZZ]: [/65 Hz/, /SWELL depth 0/, /2000 mHz/, /at 50 %/],
    [QUICK_PATTERN_IDS.TWO_TONE_BEAT]: [/48\/54 Hz/, /Δ6 Hz/, /at 50 %/],
    [QUICK_PATTERN_IDS.PING_TAP]: [/70 Hz/, /2500 mHz/, /at 50 %/, /attack 2 \/ sustain 20 \/ decay 3 ms/],
    [QUICK_PATTERN_IDS.PULSE_TRAIN_THROB]: [/40 Hz/, /4000 mHz/, /50 % duty/, /at 50 %/, /edge 4 ms/],
    [QUICK_PATTERN_IDS.SLOW_THROB]: [/55 Hz Triangle/, /1500 mHz/, /35 % duty/, /at 50 %/, /edge 8 ms/],
    [QUICK_PATTERN_IDS.SWELL]: [/65 Hz/, /1200 mHz/, /triangle/, /depth 90 %/, /5 %→50 %→5 %/],
    [QUICK_PATTERN_IDS.HEARTBEAT]: [/45 Hz/, /1333 mHz/, /at 50 %/, /attack 5 \/ sustain 70 \/ decay 10 ms/, /375 ms half-period/],
    [QUICK_PATTERN_IDS.RUMBLE]: [/28 Hz Triangle/, /SWELL depth 0/, /1000 mHz/, /at 50 %/],
    [QUICK_PATTERN_IDS.STUTTER]: [/90 Hz/, /10000 mHz/, /20 % duty/, /at 50 %/, /edge 2 ms/],
  };
  for (const [id, patterns] of Object.entries(descriptionChecks)) {
    const info = QUICK_PATTERN_INFO.find((entry) => entry.id === id);
    assert.ok(info, id);
    for (const pattern of patterns) {
      assert.match(info.description, pattern, `${id} description`);
    }
  }

  // A saved firmware override (as stored in state.quickPatternConfigs) maps
  // back into a valid sequence fallback on unsupported/older firmware.
  const pingOverride = {
    kind: p.PATTERN_KIND.PING,
    motor_mask: 0x05,
    waveform: WAVEFORM.PULSE,
    flags: 0,
    phase_deg: 0,
    phase_spread_deg: 0,
    frequency_a_hz: 75,
    frequency_b_hz: 0,
    rate_mhz: 2000,
    envelope_shape: 0,
    duty_pct: 0,
    depth_pct: 0,
    amplitude_pct: 8,
    attack_ms: 2,
    sustain_ms: 20,
    decay_ms: 3,
    ramp_ms: 30,
  };
  const ping = generateQuickPattern(QUICK_PATTERN_IDS.PING_TAP, LIMITS, {
    deviceInfo: INFO,
    override: pingOverride,
  });
  assert.equal(validateSequence(ping.sequence, LIMITS).valid, true);
  assert.equal(ping.sequence.loop_mode, LOOP_MODE.FOREVER);
  assert.equal(ping.sequence.loop_count, 0);
  assert.equal(ping.stepCount, 16);
  assert.equal(ping.steps[0].duration_ms, 25);
  assert.equal(ping.steps[1].duration_ms, 475);
  assert.equal(ping.steps[0].motors[0].frequency_hz, 75);
  assert.equal(ping.steps[0].motors[0].amplitude_pct, 8);
  assert.equal(ping.steps[0].motors[0].ramp_ms, 30);
  assert.equal(ping.steps[0].motors[1].waveform, WAVEFORM.OFF);
  assert.equal(ping.steps[0].motors[2].frequency_hz, 75);

  const swellOverride = {
    ...pingOverride,
    kind: p.PATTERN_KIND.SWELL,
    motor_mask: 0x07,
    frequency_a_hz: 60,
    rate_mhz: 1200,
    envelope_shape: 1,
    depth_pct: 90,
    amplitude_pct: 10,
    attack_ms: 0,
    sustain_ms: 0,
    decay_ms: 0,
    ramp_ms: 50,
  };
  const swell = generateQuickPattern(QUICK_PATTERN_IDS.SWELL, LIMITS, {
    deviceInfo: INFO,
    override: swellOverride,
  });
  assert.equal(validateSequence(swell.sequence, LIMITS).valid, true);
  assert.equal(swell.steps[0].motors[0].frequency_hz, 60);
  assert.equal(Math.min(...swell.steps.map((step) => step.motors[0].amplitude_pct)), 1);
  assert.equal(Math.max(...swell.steps.map((step) => step.motors[0].amplitude_pct)), 10);
});

test('saved overrides map GATE/HEARTBEAT/BEAT to fallback sequences and intersect the fitted mask', () => {
  const baseOverride = {
    kind: p.PATTERN_KIND.GATE,
    motor_mask: 0x06,
    waveform: WAVEFORM.PULSE,
    flags: 0,
    phase_deg: 0,
    phase_spread_deg: 0,
    frequency_a_hz: 45,
    frequency_b_hz: 0,
    rate_mhz: 4000,
    envelope_shape: 0,
    duty_pct: 50,
    depth_pct: 0,
    amplitude_pct: 10,
    attack_ms: 4,
    sustain_ms: 0,
    decay_ms: 0,
    ramp_ms: 50,
  };
  const gateInfo = { ...INFO, active_mask: 0x06 };
  const gate = generateQuickPattern(QUICK_PATTERN_IDS.CHUG, LIMITS, {
    deviceInfo: gateInfo,
    override: baseOverride,
  });
  assert.equal(validateSequence(gate.sequence, LIMITS).valid, true);
  assert.equal(gate.steps[0].duration_ms, 125);
  assert.equal(gate.steps[1].duration_ms, 125);
  assert.equal(gate.steps[0].motors[0].waveform, WAVEFORM.OFF);
  assert.equal(gate.steps[0].motors[1].frequency_hz, 45);
  assert.equal(gate.steps[0].motors[2].frequency_hz, 45);

  // A hardware-profile change re-intersects the saved mask with active_mask.
  const narrowed = generateQuickPattern(QUICK_PATTERN_IDS.CHUG, LIMITS, {
    deviceInfo: { ...INFO, active_mask: 0x04 },
    override: baseOverride,
  });
  assert.equal(narrowed.steps[0].motors[0].waveform, WAVEFORM.OFF);
  assert.equal(narrowed.steps[0].motors[1].waveform, WAVEFORM.OFF);
  assert.equal(narrowed.steps[0].motors[2].frequency_hz, 45);
  assert.throws(
    () =>
      generateQuickPattern(QUICK_PATTERN_IDS.CHUG, LIMITS, {
        deviceInfo: { ...INFO, active_mask: 0x01 },
        override: baseOverride,
      }),
    (err) => err instanceof QuickPatternError && /no fitted motors/i.test(err.message),
  );

  const heartbeatOverride = {
    ...baseOverride,
    kind: p.PATTERN_KIND.PING,
    motor_mask: 0x07,
    flags: p.PATTERN_FLAG.DOUBLE_TAP,
    frequency_a_hz: 50,
    rate_mhz: 1333,
    duty_pct: 0,
    attack_ms: 5,
    sustain_ms: 70,
    decay_ms: 10,
  };
  const heartbeat = generateQuickPattern(QUICK_PATTERN_IDS.HEARTBEAT, LIMITS, {
    deviceInfo: INFO,
    override: heartbeatOverride,
  });
  assert.equal(validateSequence(heartbeat.sequence, LIMITS).valid, true);
  assert.equal(heartbeat.steps.length, 24);
  assert.equal(heartbeat.steps[0].duration_ms, 85);
  assert.equal(heartbeat.steps[1].duration_ms, 290);
  assert.equal(heartbeat.steps[0].motors[0].frequency_hz, 50);

  const beatOverride = {
    ...baseOverride,
    kind: p.PATTERN_KIND.BEAT,
    motor_mask: 0x07,
    frequency_a_hz: 44,
    frequency_b_hz: 52,
    rate_mhz: 0,
    duty_pct: 0,
    attack_ms: 0,
  };
  const beat = generateQuickPattern(QUICK_PATTERN_IDS.TWO_TONE_BEAT, LIMITS, {
    deviceInfo: INFO,
    override: beatOverride,
  });
  assert.equal(validateSequence(beat.sequence, LIMITS).valid, true);
  assert.equal(beat.steps.length, 16);
  assert.equal(beat.steps[0].duration_ms, 150);
  assert.equal(beat.steps[0].motors[0].frequency_hz, 44);
  assert.equal(beat.steps[1].motors[0].frequency_hz, 52);
});

test('quick patterns clamp to device limits, reject unknown ids and disable max amp without INFO ceiling', () => {
  const small = { ...LIMITS, max_steps: 8 };
  for (const info of QUICK_PATTERN_INFO) {
    const generated = generateQuickPattern(info.id, small, { deviceInfo: INFO });
    assert.ok(generated.stepCount <= 8, `${info.id} respects max_steps`);
    assert.equal(
      generated.sequence.loop_mode,
      info.oneShot ? LOOP_MODE.ONCE : LOOP_MODE.FOREVER,
    );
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

  assert.equal(reportedMaxAmplitudePct(INFO), 10);
  assert.equal(reportedMaxAmplitudePct(BENCH_INFO), 100);
  assert.equal(reportedMaxAmplitudePct(null), null);
  assert.equal(reportedMaxAmplitudePct({ ...INFO, max_amplitude_pct: undefined }), null);
  assert.equal(reportedMaxAmplitudePct({ ...INFO, max_amplitude_pct: 0 }), null);
  for (const bad of [
    [null, {}],
    [LIMITS, {}],
    [sequenceLimitsFromInfo(null), {}],
    [LIMITS, { deviceInfo: null }],
    [LIMITS, { deviceInfo: { ...INFO, max_amplitude_pct: undefined } }],
  ]) {
    assert.throws(
      () => generateQuickPattern(QUICK_PATTERN_IDS.MAX_AMP_TEST, bad[0], bad[1]),
      (err) =>
        err instanceof QuickPatternError &&
        err.unavailable === true &&
        /max_amplitude_pct|ceiling is not available/i.test(err.message),
    );
  }
});

test('customize prefill round-trips each quick preset through the pure pattern generator', () => {
  for (const info of QUICK_PATTERN_INFO) {
    const deviceInfo = info.oneShot ? BENCH_INFO : INFO;
    const limits = info.oneShot ? BENCH_LIMITS : LIMITS;
    const prefill = getQuickPatternCustomizePrefill(info.id, { deviceInfo });
    assert.ok(Object.values(PATTERN_KIND).includes(prefill.template));
    assert.ok(PATTERN_TEMPLATE_INFO.some((entry) => entry.kind === prefill.template));
    const generatedFromDialog = generatePattern(
      prefill.template,
      prefill.config,
      limits,
    );
    const quick = generateQuickPattern(info.id, limits, { deviceInfo });
    assert.deepEqual(generatedFromDialog.steps, quick.steps, info.id);
    assert.equal(generatedFromDialog.stepCount, quick.stepCount);
    if (info.id === QUICK_PATTERN_IDS.SWELL) {
      assert.equal(prefill.config.amp_min_pct, 5);
      assert.equal(prefill.config.amp_max_pct, 50);
    }
    if (!info.oneShot) {
      assert.equal(prefill.config.amplitude_pct, 50, info.id);
    }
  }

  const twoTone = getQuickPatternCustomizePrefill(QUICK_PATTERN_IDS.TWO_TONE_BEAT, {
    deviceInfo: INFO,
  });
  assert.equal(twoTone.template, PATTERN_KIND.TWO_TONE);
  assert.equal(twoTone.config.tone_a_hz, 48);
  assert.equal(twoTone.config.tone_b_hz, 54);
  assert.equal(twoTone.config.switch_ms, 150);
  assert.equal(twoTone.config.steps, 16);
  assert.equal(twoTone.config.amplitude_pct, 50);

  const heartbeat = getQuickPatternCustomizePrefill(QUICK_PATTERN_IDS.HEARTBEAT, {
    deviceInfo: INFO,
  });
  assert.equal(heartbeat.template, PATTERN_KIND.HEARTBEAT);
  assert.equal(heartbeat.config.on_ms, 85);
  assert.equal(heartbeat.config.gap_ms, 290);
  assert.equal(heartbeat.config.rest_ms, 290);
  assert.equal(heartbeat.config.cycles, 6);
  assert.equal(heartbeat.config.amplitude_pct, 50);

  const bench = getQuickPatternCustomizePrefill(QUICK_PATTERN_IDS.MAX_AMP_TEST, {
    deviceInfo: BENCH_INFO,
  });
  assert.equal(bench.template, PATTERN_KIND.PULSE_TRAIN);
  assert.equal(bench.config.frequency_hz, 65);
  assert.equal(bench.config.on_ms, 1000);
  assert.equal(bench.config.off_ms, 0);
  assert.equal(bench.config.cycles, 1);
  assert.equal(bench.config.amplitude_pct, 100);

  assert.throws(
    () =>
      getQuickPatternCustomizePrefill(QUICK_PATTERN_IDS.MAX_AMP_TEST, {
        deviceInfo: null,
      }),
    (err) => err instanceof QuickPatternError && err.unavailable === true,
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
  el('sequence-max-amp-hint', 'p');
  const quickContainer = el('sequence-quick-patterns', 'div', {
    class: 'quick-patterns',
  });
  const maxAmpContainer = el('sequence-max-amp-test', 'div', {
    class: 'quick-patterns',
  });
  if (!emptyContainer) {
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
  }
  el('sequence-quick-pattern-result', 'div', { hidden: '' });
  el('sequence-quick-pattern-result-text', 'p');
  el('sequence-quick-pattern-restore-button', 'button', { hidden: '' });
  el('sequence-quick-pattern-confirm-dialog', 'dialog', { hidden: '' });
  el('sequence-quick-pattern-confirm-title', 'h3');
  el('sequence-quick-pattern-confirm-text', 'p');
  el('sequence-quick-pattern-confirm-button', 'button');
  el('sequence-quick-pattern-confirm-cancel-button', 'button');

  // Pattern dialog DOM for Customize… round-trips.
  el('sequence-generate-pattern-button', 'button');
  el('sequence-pattern-result', 'div', { hidden: '' });
  el('sequence-pattern-result-text', 'p');
  el('sequence-pattern-result-actions', 'div', { hidden: '' });
  el('sequence-pattern-remove-button', 'button', { hidden: '' });
  el('sequence-pattern-undo-button', 'button', { hidden: '' });
  el('sequence-pattern-dialog', 'dialog', { hidden: '' });
  el('sequence-pattern-close-button', 'button');
  el('sequence-pattern-cancel-button', 'button');
  el('sequence-pattern-insert-button', 'button');
  const patternTemplate = el('sequence-pattern-template', 'select', {
    value: 'two_tone',
  });
  for (const info of PATTERN_TEMPLATE_INFO) {
    const option = new FakeElement('option', { value: info.kind });
    option.textContent = info.label;
    patternTemplate.appendChild(option);
  }
  el('sequence-pattern-description', 'p');
  el('sequence-pattern-motor-1', 'input', { type: 'checkbox', checked: '' });
  el('sequence-pattern-motor-2', 'input', { type: 'checkbox', checked: '' });
  el('sequence-pattern-motor-3', 'input', { type: 'checkbox', checked: '' });
  el('sequence-pattern-fields-two-tone', 'div', { class: 'sweep-grid pattern-fields' });
  el('sequence-pattern-fields-ping', 'div', {
    class: 'sweep-grid pattern-fields',
    hidden: '',
  });
  el('sequence-pattern-fields-pulse-train', 'div', {
    class: 'sweep-grid pattern-fields',
    hidden: '',
  });
  el('sequence-pattern-fields-heartbeat', 'div', {
    class: 'sweep-grid pattern-fields',
    hidden: '',
  });
  el('sequence-pattern-fields-swell', 'div', {
    class: 'sweep-grid pattern-fields',
    hidden: '',
  });
  el('sequence-pattern-tone-a-hz', 'input', { type: 'number', value: '60' });
  el('sequence-pattern-tone-b-hz', 'input', { type: 'number', value: '70' });
  el('sequence-pattern-switch-ms', 'input', { type: 'number', value: '100' });
  el('sequence-pattern-two-tone-steps', 'input', { type: 'number', value: '20' });
  el('sequence-pattern-ping-frequency-hz', 'input', { type: 'number', value: '65' });
  el('sequence-pattern-ping-on-ms', 'input', { type: 'number', value: '80' });
  el('sequence-pattern-ping-off-ms', 'input', { type: 'number', value: '220' });
  el('sequence-pattern-ping-cycles', 'input', { type: 'number', value: '8' });
  el('sequence-pattern-pulse-frequency-hz', 'input', { type: 'number', value: '65' });
  el('sequence-pattern-pulse-on-ms', 'input', { type: 'number', value: '80' });
  el('sequence-pattern-pulse-off-ms', 'input', { type: 'number', value: '40' });
  el('sequence-pattern-pulse-cycles', 'input', { type: 'number', value: '20' });
  el('sequence-pattern-heartbeat-frequency-hz', 'input', { type: 'number', value: '65' });
  el('sequence-pattern-heartbeat-on-ms', 'input', { type: 'number', value: '60' });
  el('sequence-pattern-heartbeat-gap-ms', 'input', { type: 'number', value: '80' });
  el('sequence-pattern-heartbeat-rest-ms', 'input', { type: 'number', value: '350' });
  el('sequence-pattern-heartbeat-cycles', 'input', { type: 'number', value: '6' });
  el('sequence-pattern-swell-freq-low-hz', 'input', { type: 'number', value: '65' });
  el('sequence-pattern-swell-freq-high-hz', 'input', { type: 'number', value: '65' });
  el('sequence-pattern-swell-up-ms', 'input', { type: 'number', value: '800' });
  el('sequence-pattern-swell-down-ms', 'input', { type: 'number', value: '800' });
  el('sequence-pattern-swell-steps-up', 'input', { type: 'number', value: '8' });
  el('sequence-pattern-swell-steps-down', 'input', { type: 'number', value: '8' });
  el('sequence-pattern-swell-amp-min', 'input', { type: 'number', value: '20' });
  el('sequence-pattern-swell-amp-max', 'input', { type: 'number', value: '80' });
  el('sequence-pattern-waveform', 'select', { value: '3' });
  el('sequence-pattern-amplitude-field', 'label');
  el('sequence-pattern-amplitude', 'input', { type: 'number', value: '10' });
  el('sequence-pattern-phase', 'input', { type: 'number', value: '0' });
  el('sequence-pattern-ramp', 'input', { type: 'number', value: '50' });
  el('sequence-pattern-position', 'select', { value: '' });
  el('sequence-pattern-summary', 'p');
  el('sequence-pattern-warnings', 'p');
  el('sequence-pattern-preview-list', 'ol');
  el('sequence-pattern-message', 'p');
  el('sequence-pattern-amplitude-hint', 'p');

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
  return { doc, elements, quickContainer, maxAmpContainer };
}

function makeQuickEditorHarness(initial = {}, options = {}) {
  const { doc, elements, quickContainer, maxAmpContainer } = makeQuickEditorDocument();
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
  return { doc, elements, quickContainer, maxAmpContainer, store, editor, requests, unsubscribe };
}

function setInput(h, id, value, event = 'change') {
  const el = h.elements.get(id);
  el.value = String(value);
  el.dispatch(event);
}

test('quick pattern cards render names, parameter descriptions, customize buttons and disabled hints', () => {
  const loopInfos = QUICK_PATTERN_INFO.filter((info) => !info.oneShot);
  const oneShotInfos = QUICK_PATTERN_INFO.filter((info) => info.oneShot);
  const h = makeQuickEditorHarness();
  try {
    assert.equal(h.quickContainer.children.length, loopInfos.length);
    assert.equal(h.maxAmpContainer.children.length, oneShotInfos.length);

    const assertCards = (container, infos, dynamic = false) => {
      infos.forEach((info, index) => {
        const card = container.children[index];
        const title = card.children.find((child) => child.tagName === 'H4');
        const description = card.children.find(
          (child) => child.tagName === 'P',
        );
        assert.equal(title.textContent, info.name);
        const expectedDescription = dynamic
          ? getQuickPatternInfo(info.id, { ceilingPct: 10 }).description
          : info.description;
        assert.equal(description.textContent, expectedDescription);
        const button = card.querySelector(
          `[data-quick-pattern-action="${info.id}"]`,
        );
        assert.equal(button.textContent, info.actionLabel);
        assert.equal(button.disabled, true);
        assert.match(button.title, /Connect to the device/);
        const customize = card.querySelector(
          `[data-quick-pattern-customize="${info.id}"]`,
        );
        assert.equal(customize.textContent, 'Customize…');
        if (info.oneShot) {
          assert.equal(customize.disabled, true);
          assert.match(customize.title, /max_amplitude_pct|unavailable|Connect/i);
          assert.match(description.textContent, /unavailable/);
        } else {
          assert.equal(
            button.getAttribute('aria-label'),
            `Try looping quick pattern: ${info.name}`,
          );
          assert.equal(customize.disabled, false, info.id);
          assert.match(customize.title, /prefilled with the exact/);
        }
      });
    };
    assertCards(h.quickContainer, loopInfos);
    assertCards(h.maxAmpContainer, oneShotInfos);
    assert.match(h.elements.get('sequence-quick-pattern-hint').textContent, /Connect/);
    assert.match(h.elements.get('sequence-max-amp-hint').textContent, /unavailable/i);

    h.store.setState({
      connection: 'connected',
      deviceInfo: INFO,
      status: status(),
    });
    for (const button of h.editor.quickButtons.values()) {
      assert.equal(button.disabled, false);
    }
    for (const customize of h.editor.quickCustomizeButtons.values()) {
      assert.equal(customize.disabled, false);
    }
    assert.match(
      h.elements.get('sequence-quick-pattern-hint').textContent,
      /Try loop replaces/,
    );
    assert.match(
      h.elements.get('sequence-max-amp-hint').textContent,
      /ONE-SHOT test at the current device ceiling 10%/,
    );
    const maxButton = h.editor.quickButtons.get(QUICK_PATTERN_IDS.MAX_AMP_TEST);
    assert.equal(
      maxButton.getAttribute('aria-label'),
      'Run max-amplitude one-shot test at device ceiling 10%',
    );
    const maxDescription = h.maxAmpContainer.querySelector(
      '[data-quick-pattern-description="max_amp_test"]',
    );
    assert.match(maxDescription.textContent, /device ceiling 10 %/);
    assert.match(maxDescription.textContent, /one-shot/);
    assert.match(maxDescription.textContent, /not a loop/);

    // Ceiling follows INFO dynamically (100 on bench firmware, 50/20 on others).
    h.store.setState({ deviceInfo: BENCH_INFO });
    assert.match(maxDescription.textContent, /device ceiling 100 %/);
    assert.equal(
      maxButton.getAttribute('aria-label'),
      'Run max-amplitude one-shot test at device ceiling 100%',
    );
    h.store.setState({
      deviceInfo: { ...INFO, max_amplitude_pct: 50 },
    });
    assert.match(maxDescription.textContent, /device ceiling 50 %/);

    // Missing INFO.max_amplitude_pct disables only the max-amplitude test with a hint.
    h.store.setState({
      deviceInfo: { ...INFO, max_amplitude_pct: undefined },
    });
    assert.equal(maxButton.disabled, true);
    assert.match(maxButton.title, /max_amplitude_pct/i);
    assert.match(maxDescription.textContent, /unavailable/);
    assert.equal(
      h.editor.quickCustomizeButtons.get(QUICK_PATTERN_IDS.MAX_AMP_TEST).disabled,
      true,
    );
    assert.match(
      h.elements.get('sequence-max-amp-hint').textContent,
      /unavailable.*max_amplitude_pct/i,
    );
    assert.equal(
      h.editor.quickButtons.get(QUICK_PATTERN_IDS.PULSE_BUZZ).disabled,
      false,
    );
    assert.match(
      h.elements.get('sequence-quick-pattern-hint').textContent,
      /Max amplitude test disabled/,
    );
    h.store.setState({ deviceInfo: INFO });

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
    for (const customize of h.editor.quickCustomizeButtons.values()) {
      assert.equal(customize.disabled, true);
      assert.match(customize.title, /upload/i);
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
    assert.equal(buildSequenceViewModel(h.store.getState()).canRunMaxAmpTest, true);
    const noCeiling = buildSequenceViewModel({
      connection: 'connected',
      deviceInfo: { ...INFO, max_amplitude_pct: undefined },
      status: status(),
      sequence: createInitialSequence(),
      sequenceUpload: createIdleUploadState(),
    });
    assert.equal(noCeiling.canRunMaxAmpTest, false);
    assert.match(noCeiling.maxAmpTestDisabledReason, /max_amplitude_pct/i);
    const disconnected = buildSequenceViewModel({
      connection: 'disconnected',
      sequence: createInitialSequence(),
      sequenceUpload: createIdleUploadState(),
    });
    assert.equal(disconnected.canRunQuickPattern, false);
    assert.match(disconnected.quickPatternDisabledReason, /Connect/);
    assert.equal(disconnected.canRunMaxAmpTest, false);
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
    assert.equal(after.steps.length, 16);
    assert.equal(after.steps[0].duration_ms, 150);
    assert.equal(after.steps[0].motors[0].frequency_hz, 48);
    assert.equal(after.steps[1].motors[0].frequency_hz, 54);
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
    assert.equal(buzz.steps[0].motors[0].amplitude_pct, 50);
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

test('max amplitude one-shot always confirms with current ceiling, runs ONCE and restores/undoes', async () => {
  const h = makeQuickEditorHarness({
    connection: 'connected',
    deviceInfo: BENCH_INFO,
    status: status(),
    sequence: makeSequence(2),
  });
  try {
    const original = cloneSequence(h.store.getState().sequence);
    const dialog = h.elements.get('sequence-quick-pattern-confirm-dialog');
    const maxButton = h.editor.quickButtons.get(QUICK_PATTERN_IDS.MAX_AMP_TEST);
    assert.equal(maxButton.textContent, 'Run one-shot');
    maxButton.dispatch('click');
    assert.equal(dialog.hidden, false);
    assert.match(
      h.elements.get('sequence-quick-pattern-confirm-title').textContent,
      /Run max-amplitude one-shot at 100%/,
    );
    const text = h.elements.get('sequence-quick-pattern-confirm-text').textContent;
    assert.match(text, /device ceiling 100%/);
    assert.match(
      text,
      /Burst at bench ceiling 100% — one-shot; short test only, bench firmware\/thermal supervision/,
    );
    assert.match(text, /ONCE/);
    assert.match(text, /stops automatically when the step ends/);
    assert.match(text, /editor already contains 2 step\(s\)/);
    assert.equal(
      h.elements.get('sequence-quick-pattern-confirm-button').textContent,
      'Replace and run one-shot',
    );
    assert.deepEqual(h.store.getState().sequence, original);
    assert.equal(h.requests.length, 0);

    h.elements.get('sequence-quick-pattern-confirm-cancel-button').dispatch('click');
    assert.equal(dialog.hidden, true);
    assert.deepEqual(h.store.getState().sequence, original);
    assert.equal(h.requests.length, 0);
    assert.equal(h.editor.getQuickPatternUndo(), null);

    // Even an empty idle editor asks to confirm the max-amplitude burst.
    h.store.setState({ sequence: createInitialSequence(), status: status() });
    await h.editor.tryQuickPattern(QUICK_PATTERN_IDS.MAX_AMP_TEST);
    assert.equal(dialog.open, true);
    assert.match(
      h.elements.get('sequence-quick-pattern-confirm-text').textContent,
      /Burst at bench ceiling 100%/,
    );
    h.elements.get('sequence-quick-pattern-confirm-button').dispatch('click');

    const after = h.store.getState().sequence;
    assert.equal(after.loop_mode, LOOP_MODE.ONCE);
    assert.equal(after.loop_count, 0);
    assert.equal(after.steps.length, 1);
    assert.equal(after.steps[0].duration_ms, 1000);
    for (const m of after.steps[0].motors) {
      assert.equal(m.waveform, WAVEFORM.PULSE);
      assert.equal(m.frequency_hz, 65);
      assert.equal(m.amplitude_pct, 100);
      assert.equal(m.ramp_ms, 50);
    }
    assert.equal(h.requests.length, 1);
    assert.equal(h.requests[0].id, QUICK_PATTERN_IDS.MAX_AMP_TEST);
    assert.equal(h.requests[0].oneShot, true);
    assert.equal(h.requests[0].ceilingPct, 100);
    assert.deepEqual(h.requests[0].sequence, after);
    assert.equal(
      h.elements.get('sequence-loop-mode').value,
      String(LOOP_MODE.ONCE),
    );
    assert.match(
      h.elements.get('sequence-quick-pattern-result-text').textContent,
      /Replaced editor steps with quick pattern “Max amplitude test” \(1 step\(s\), ONCE one-shot at ceiling 100%\)/,
    );
    const restore = h.elements.get('sequence-quick-pattern-restore-button');
    assert.equal(restore.hidden, false);
    assert.equal(restore.disabled, false);
    assert.equal(h.editor.getQuickPatternUndo().snapshot.steps.length, 0);

    restore.dispatch('click');
    assert.equal(h.store.getState().sequence.steps.length, 0);
    assert.match(
      h.elements.get('sequence-quick-pattern-result-text').textContent,
      /Restored the 0 editor step\(s\) from before quick pattern “Max amplitude test”/,
    );
    assert.equal(restore.hidden, true);

    // Another ceiling (50 %) changes the confirmation warning and generated amplitude.
    h.store.setState({
      deviceInfo: { ...INFO, max_amplitude_pct: 50 },
      sequence: makeSequence(1),
    });
    await h.editor.tryQuickPattern(QUICK_PATTERN_IDS.MAX_AMP_TEST);
    assert.match(
      h.elements.get('sequence-quick-pattern-confirm-text').textContent,
      /device ceiling 50%/,
    );
    assert.match(
      h.elements.get('sequence-quick-pattern-confirm-text').textContent,
      /Burst at device ceiling 50% — one-shot/,
    );
    assert.doesNotMatch(
      h.elements.get('sequence-quick-pattern-confirm-text').textContent,
      /bench ceiling 50%/,
    );
    h.elements.get('sequence-quick-pattern-confirm-button').dispatch('click');
    assert.equal(h.store.getState().sequence.loop_mode, LOOP_MODE.ONCE);
    assert.equal(h.store.getState().sequence.steps[0].motors[0].amplitude_pct, 50);
    assert.equal(h.requests[1].ceilingPct, 50);

    // Missing INFO ceiling refuses without changing the editor or sending a request.
    const beforeRefusal = cloneSequence(h.store.getState().sequence);
    const requestCount = h.requests.length;
    h.store.setState({ deviceInfo: { ...INFO, max_amplitude_pct: undefined } });
    const refused = await h.editor.tryQuickPattern(QUICK_PATTERN_IDS.MAX_AMP_TEST);
    assert.equal(refused.ok, false);
    assert.match(refused.reason, /max_amplitude_pct/i);
    assert.deepEqual(h.store.getState().sequence, beforeRefusal);
    assert.equal(h.requests.length, requestCount);
  } finally {
    h.unsubscribe();
  }
});

test('Customize… prefills the Generate pattern dialog with exact preset values and inserts the custom version', () => {
  const h = makeQuickEditorHarness({
    connection: 'connected',
    deviceInfo: BENCH_INFO,
    status: status(),
  });
  try {
    const dialog = h.elements.get('sequence-pattern-dialog');
    assert.equal(dialog.hidden, true);

    // Two-tone beat prefill matches the retuned quick preset (48/54 Hz, 150 ms, 16 steps).
    h.editor.quickCustomizeButtons
      .get(QUICK_PATTERN_IDS.TWO_TONE_BEAT)
      .dispatch('click');
    assert.equal(dialog.hidden, false);
    assert.equal(h.elements.get('sequence-pattern-template').value, PATTERN_KIND.TWO_TONE);
    assert.equal(h.elements.get('sequence-pattern-tone-a-hz').value, '48');
    assert.equal(h.elements.get('sequence-pattern-tone-b-hz').value, '54');
    assert.equal(h.elements.get('sequence-pattern-switch-ms').value, '150');
    assert.equal(h.elements.get('sequence-pattern-two-tone-steps').value, '16');
    assert.equal(h.elements.get('sequence-pattern-amplitude').value, '50');
    assert.equal(h.elements.get('sequence-pattern-waveform').value, String(WAVEFORM.PULSE));
    assert.equal(h.elements.get('sequence-pattern-fields-two-tone').hidden, false);
    let preview = h.editor.getPatternPreview();
    assert.equal(preview.kind, PATTERN_KIND.TWO_TONE);
    assert.equal(preview.stepCount, 16);
    assert.equal(preview.beatDifferenceHz, 6);
    assert.match(
      h.elements.get('sequence-pattern-summary').textContent,
      /48\/54 Hz alternating every 150 ms/,
    );
    h.elements.get('sequence-pattern-insert-button').dispatch('click');
    assert.deepEqual(
      h.store.getState().sequence.steps,
      generateQuickPattern(QUICK_PATTERN_IDS.TWO_TONE_BEAT, BENCH_LIMITS, {
        deviceInfo: BENCH_INFO,
      }).steps,
    );
    assert.equal(h.requests.length, 0, 'Customize is local and does not upload/start');

    // Editing the prefilled amplitude above 50 % remains allowed; the device applies limits.
    h.store.setState({ sequence: createInitialSequence() });
    h.editor.quickCustomizeButtons
      .get(QUICK_PATTERN_IDS.TWO_TONE_BEAT)
      .dispatch('click');
    setInput(h, 'sequence-pattern-amplitude', 75);
    preview = h.editor.getPatternPreview();
    assert.equal(preview.steps[0].motors[0].amplitude_pct, 75);
    h.elements.get('sequence-pattern-insert-button').dispatch('click');
    const customAmplitudes = h.store
      .getState()
      .sequence.steps.map((step) => step.motors[0].amplitude_pct);
    assert.equal(customAmplitudes.length, 16);
    assert.ok(customAmplitudes.every((amp) => amp === 75));

    // Heartbeat prefill shows the heartbeat template with exact double-tap fields.
    h.store.setState({ sequence: createInitialSequence() });
    h.editor.quickCustomizeButtons
      .get(QUICK_PATTERN_IDS.HEARTBEAT)
      .dispatch('click');
    assert.equal(h.elements.get('sequence-pattern-template').value, PATTERN_KIND.HEARTBEAT);
    assert.equal(h.elements.get('sequence-pattern-fields-heartbeat').hidden, false);
    assert.equal(h.elements.get('sequence-pattern-fields-two-tone').hidden, true);
    assert.equal(h.elements.get('sequence-pattern-heartbeat-frequency-hz').value, '45');
    assert.equal(h.elements.get('sequence-pattern-heartbeat-on-ms').value, '85');
    assert.equal(h.elements.get('sequence-pattern-heartbeat-gap-ms').value, '290');
    assert.equal(h.elements.get('sequence-pattern-heartbeat-rest-ms').value, '290');
    assert.equal(h.elements.get('sequence-pattern-heartbeat-cycles').value, '6');
    preview = h.editor.getPatternPreview();
    assert.equal(preview.kind, PATTERN_KIND.HEARTBEAT);
    assert.equal(preview.stepCount, 24);
    assert.equal(preview.totalDurationMs, 4500);
    assert.match(
      h.elements.get('sequence-pattern-summary').textContent,
      /Heartbeat: 6 double-tap cycle\(s\)/,
    );
    const previewList = h.elements.get('sequence-pattern-preview-list');
    assert.equal(previewList.children.length, 24);
    assert.equal(previewList.children[0].textContent, 'Step 1 (on) — 45 Hz — 85 ms');
    assert.equal(previewList.children[1].textContent, 'Step 2 (off) — off — 290 ms');
    assert.equal(previewList.children[2].textContent, 'Step 3 (on) — 45 Hz — 85 ms');
    assert.equal(previewList.children[3].textContent, 'Step 4 (off) — off — 290 ms');

    // Swell prefill keeps the 5→50 % deep quick envelope inside the pattern dialog.
    h.editor.quickCustomizeButtons.get(QUICK_PATTERN_IDS.SWELL).dispatch('click');
    assert.equal(h.elements.get('sequence-pattern-template').value, PATTERN_KIND.SWELL);
    assert.equal(h.elements.get('sequence-pattern-swell-amp-min').value, '5');
    assert.equal(h.elements.get('sequence-pattern-swell-amp-max').value, '50');
    assert.equal(h.elements.get('sequence-pattern-amplitude').value, '50');
    assert.equal(h.elements.get('sequence-pattern-swell-up-ms').value, '416');
    assert.equal(h.elements.get('sequence-pattern-swell-down-ms').value, '417');
    preview = h.editor.getPatternPreview();
    assert.equal(preview.amplitudeMinPct, 5);
    assert.equal(preview.amplitudeMaxPct, 50);
    assert.match(h.elements.get('sequence-pattern-summary').textContent, /amplitude 5→50→5%/);

    // Max amplitude prefill uses the reported 100 % ceiling, not a hardcoded value.
    h.editor.quickCustomizeButtons
      .get(QUICK_PATTERN_IDS.MAX_AMP_TEST)
      .dispatch('click');
    assert.equal(
      h.elements.get('sequence-pattern-template').value,
      PATTERN_KIND.PULSE_TRAIN,
    );
    assert.equal(h.elements.get('sequence-pattern-pulse-frequency-hz').value, '65');
    assert.equal(h.elements.get('sequence-pattern-pulse-on-ms').value, '1000');
    assert.equal(h.elements.get('sequence-pattern-pulse-off-ms').value, '0');
    assert.equal(h.elements.get('sequence-pattern-pulse-cycles').value, '1');
    assert.equal(h.elements.get('sequence-pattern-amplitude').value, '100');
    preview = h.editor.getPatternPreview();
    assert.equal(preview.stepCount, 1);
    assert.equal(preview.totalDurationMs, 1000);
    assert.equal(preview.steps[0].motors[0].amplitude_pct, 100);

    // The dialog's own template defaults remain unchanged (configurable, not overwritten).
    const defaultTwoTone = generatePattern(PATTERN_KIND.TWO_TONE, {}, BENCH_LIMITS);
    assert.deepEqual(defaultTwoTone.frequencies.slice(0, 2), [60, 70]);

    // Without INFO ceiling, Customize for the max-amplitude card is disabled and inert.
    h.store.setState({ deviceInfo: { ...INFO, max_amplitude_pct: undefined } });
    const maxCustomize = h.editor.quickCustomizeButtons.get(
      QUICK_PATTERN_IDS.MAX_AMP_TEST,
    );
    assert.equal(maxCustomize.disabled, true);
    assert.equal(h.editor.customizeQuickPattern(QUICK_PATTERN_IDS.MAX_AMP_TEST), null);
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

function makeFakeQuickGatt(info = INFO) {
  const commands = [];
  const requestCalls = [];
  const state = {
    info,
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
          respond(p.ERR_OK, state.info);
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
  const notifyStatus = (nextStatus) => {
    state.status = nextStatus;
    const frame = p.encodeStatusNotificationFrame(0, nextStatus, {
      maxFrequencyHz: state.info.max_frequency_hz,
    });
    for (const chunk of p.splitChunks(frame)) tx.emit(chunk);
  };
  return { commands, requestCalls, state, navigatorObj, notifyStatus };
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

async function connectQuickApp(info = INFO) {
  const fake = makeFakeQuickGatt(info);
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
      assert.equal(m.amplitude_pct, 50);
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

test('initApp max-amplitude one-shot confirms the 100% bench ceiling, uploads ONCE, auto-ends truthfully and supports Stop', async () => {
  const { fake, elements, app, opcodes } = await connectQuickApp(BENCH_INFO);
  try {
    const dialog = elements.get('sequence-quick-pattern-confirm-dialog');
    const maxButton = elements.get(quickPatternButtonId(QUICK_PATTERN_IDS.MAX_AMP_TEST));
    assert.equal(maxButton.disabled, false);
    assert.match(
      elements.get('sequence-max-amp-hint').textContent,
      /ONE-SHOT test at the current device ceiling 100%/,
    );
    const startIndex = fake.commands.length;
    maxButton.dispatch('click');
    assert.equal(dialog.hidden, false);
    const warning = elements.get('sequence-quick-pattern-confirm-text').textContent;
    assert.match(warning, /device ceiling 100%/);
    assert.match(warning, /Burst at bench ceiling 100% — one-shot; short test only/);
    assert.match(warning, /bench firmware\/thermal supervision/);
    elements.get('sequence-quick-pattern-confirm-cancel-button').dispatch('click');
    assert.equal(fake.commands.length, startIndex);
    assert.equal(app.store.getState().sequence.steps.length, 0);

    maxButton.dispatch('click');
    elements.get('sequence-quick-pattern-confirm-button').dispatch('click');
    await waitUntil(
      () =>
        app.store.getState().status.mode === MODE.SEQUENCE &&
        app.store.getState().sequenceUpload.message.includes('one-shot is running') &&
        elements.get('sequence-playing-banner').hidden === false,
      'max-amplitude one-shot started',
    );
    const issued = opcodes().slice(startIndex);
    assert.deepEqual(issued, [
      OPCODE.SEQ_CLEAR,
      OPCODE.SEQ_APPEND,
      OPCODE.SEQ_COMMIT,
      OPCODE.SEQ_START,
      OPCODE.GET_STATUS,
    ]);
    assert.equal(fake.state.active.loop_mode, LOOP_MODE.ONCE);
    assert.equal(fake.state.active.loop_count, 0);
    assert.equal(fake.state.active.steps.length, 1);
    const activeStep = fake.state.active.steps[0];
    assert.equal(activeStep.duration_ms, 1000);
    for (const m of activeStep.motors) {
      assert.equal(m.waveform, WAVEFORM.PULSE);
      assert.equal(m.frequency_hz, 65);
      assert.equal(m.amplitude_pct, 100);
      assert.equal(m.ramp_ms, 50);
    }
    let state = app.store.getState();
    assert.equal(state.sequence.loop_mode, LOOP_MODE.ONCE);
    assert.equal(state.sequence.loop_count, 0);
    assert.equal(state.sequence.steps.length, 1);
    assert.equal(state.status.seq_loop_mode, LOOP_MODE.ONCE);
    assert.equal(state.error, null);
    assert.match(state.sequenceUpload.message, /one-shot is running/);
    assert.equal(elements.get('sequence-stop-button').disabled, false);
    assert.equal(
      elements.get('sequence-quick-pattern-restore-button').hidden,
      false,
    );

    // Device reports natural ONCE end via status notification: banner/message update truthfully.
    fake.notifyStatus(
      status({
        mode: MODE.IDLE,
        seq_loop_mode: LOOP_MODE.ONCE,
        seq_step_count: 1,
        seq_current_step: 0xffff,
      }),
    );
    await waitUntil(
      () =>
        app.store.getState().status.mode === MODE.IDLE &&
        elements.get('sequence-playing-banner').hidden === true &&
        app.store.getState().sequenceUpload.message.includes('one-shot ended'),
      'max-amplitude one-shot auto-ended',
    );
    state = app.store.getState();
    assert.equal(state.error, null);
    assert.match(state.sequenceUpload.message, /device reports Idle/);
    assert.match(state.sequenceUpload.message, /does not loop/);
    assert.equal(state.sequence.loop_mode, LOOP_MODE.ONCE);
    assert.equal(elements.get('sequence-stop-button').disabled, true);

    // Restore previous editor steps works (device active sequence unchanged).
    elements.get('sequence-quick-pattern-restore-button').dispatch('click');
    assert.equal(app.store.getState().sequence.steps.length, 0);
    assert.match(
      elements.get('sequence-quick-pattern-result-text').textContent,
      /device active sequence is unchanged/,
    );

    // Run again and stop early with Stop sequence.
    maxButton.dispatch('click');
    elements.get('sequence-quick-pattern-confirm-button').dispatch('click');
    await waitUntil(
      () =>
        app.store.getState().status.mode === MODE.SEQUENCE &&
        app.store.getState().sequenceUpload.message.includes('one-shot is running') &&
        elements.get('sequence-playing-banner').hidden === false,
      'max-amplitude one-shot restarted for Stop',
    );
    const stopIndex = fake.commands.length;
    elements.get('sequence-stop-button').dispatch('click');
    await waitUntil(
      () =>
        app.store.getState().status.mode === MODE.IDLE &&
        elements.get('sequence-playing-banner').hidden === true &&
        app.store.getState().sequenceUpload.message.includes('one-shot ended'),
      'max-amplitude one-shot stopped early',
    );
    assert.deepEqual(opcodes().slice(stopIndex), [
      OPCODE.SEQ_STOP,
      OPCODE.GET_STATUS,
    ]);
    state = app.store.getState();
    assert.equal(state.error, null);
    assert.equal(state.status.mode, MODE.IDLE);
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
        fake.state.active.steps.length === 16 &&
        app.store.getState().status.seq_step_count === 16 &&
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
      OPCODE.SEQ_COMMIT,
      OPCODE.SEQ_START,
      OPCODE.GET_STATUS,
    ]);
    assert.equal(fake.state.active.loop_mode, LOOP_MODE.FOREVER);
    assert.equal(fake.state.active.loop_count, 0);
    assert.deepEqual(
      fake.state.active.steps.map((step) => step.motors[0].frequency_hz),
      Array.from({ length: 16 }, (_, i) => (i % 2 === 0 ? 48 : 54)),
    );
    assert.equal(app.store.getState().error, null);
    assert.match(
      app.store.getState().sequenceUpload.message,
      /Refreshed device status reports SEQUENCE mode/,
    );
    assert.equal(app.store.getState().sequence.loop_mode, LOOP_MODE.FOREVER);
    assert.equal(app.store.getState().sequence.loop_count, 0);
    assert.equal(app.store.getState().sequence.steps.length, 16);
    assert.deepEqual(
      app.store.getState().sequence.steps,
      fake.state.active.steps,
    );

    // Restoring previous editor steps does not claim the device changed.
    elements.get('sequence-quick-pattern-restore-button').dispatch('click');
    assert.deepEqual(app.store.getState().sequence, sequenceBefore);
    assert.equal(fake.state.active.steps.length, 16);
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

test('initApp max-amplitude one-shot SEQ_START failure reports one-shot truthfully and stays retryable', async () => {
  const { fake, elements, app, opcodes } = await connectQuickApp(BENCH_INFO);
  try {
    fake.state.failNextStart = true;
    const startIndex = fake.commands.length;
    elements
      .get(quickPatternButtonId(QUICK_PATTERN_IDS.MAX_AMP_TEST))
      .dispatch('click');
    assert.equal(
      elements.get('sequence-quick-pattern-confirm-dialog').open,
      true,
    );
    elements.get('sequence-quick-pattern-confirm-button').dispatch('click');
    await waitUntil(
      () =>
        app.store.getState().error &&
        app.store.getState().error.code === p.ERR_INVALID_STATE &&
        !app.store.getState().sequenceUpload.active,
      'max-amplitude SEQ_START failure surfaced',
    );
    const state = app.store.getState();
    assert.match(
      state.sequenceUpload.message,
      /uploaded and committed, but SEQ_START failed — the one-shot is not confirmed running/,
    );
    assert.doesNotMatch(state.sequenceUpload.message, /is running:/);
    assert.equal(state.status.mode, MODE.IDLE);
    assert.equal(elements.get('sequence-playing-banner').hidden, true);
    assert.equal(fake.state.active.loop_mode, LOOP_MODE.ONCE);
    assert.equal(fake.state.active.steps[0].motors[0].amplitude_pct, 100);
    const issued = opcodes().slice(startIndex);
    assert.deepEqual(issued.slice(-2), [OPCODE.SEQ_START, OPCODE.GET_STATUS]);
    assert.equal(
      elements.get('sequence-quick-pattern-restore-button').hidden,
      false,
    );

    // Retry: confirm the burst again, then commit+start succeeds as ONCE.
    elements
      .get(quickPatternButtonId(QUICK_PATTERN_IDS.MAX_AMP_TEST))
      .dispatch('click');
    assert.equal(elements.get('sequence-quick-pattern-confirm-dialog').open, true);
    elements.get('sequence-quick-pattern-confirm-button').dispatch('click');
    await waitUntil(
      () =>
        app.store.getState().status.mode === MODE.SEQUENCE &&
        app.store.getState().sequenceUpload.message.includes('one-shot is running'),
      'retry after max-amplitude start failure running',
    );
    assert.equal(app.store.getState().error, null);
    assert.equal(fake.state.active.loop_mode, LOOP_MODE.ONCE);
  } finally {
    await cleanupApp(app);
  }
});

test('initApp max-amplitude one-shot reports pre-commit failure, cancel and disconnect as one-shot wording', async () => {
  {
    const { fake, elements, app, opcodes } = await connectQuickApp(BENCH_INFO);
    try {
      fake.state.failNextAppend = true;
      const startIndex = fake.commands.length;
      elements
        .get(quickPatternButtonId(QUICK_PATTERN_IDS.MAX_AMP_TEST))
        .dispatch('click');
      elements.get('sequence-quick-pattern-confirm-button').dispatch('click');
      await waitUntil(
        () =>
          app.store.getState().error &&
          app.store.getState().error.code === p.ERR_OUT_OF_RANGE &&
          !app.store.getState().sequenceUpload.active,
        'max-amplitude append failure surfaced',
      );
      const state = app.store.getState();
      assert.match(
        state.sequenceUpload.message,
        /upload failed before commit.*new one-shot is not running/i,
      );
      const issued = opcodes().slice(startIndex);
      assert.equal(issued.includes(OPCODE.SEQ_COMMIT), false);
      assert.equal(issued.includes(OPCODE.SEQ_START), false);
      assert.equal(state.status.mode, MODE.IDLE);
      assert.equal(elements.get('sequence-playing-banner').hidden, true);
      assert.equal(
        elements.get('sequence-quick-pattern-restore-button').hidden,
        false,
      );
    } finally {
      await cleanupApp(app);
    }
  }

  {
    const { fake, elements, app, opcodes } = await connectQuickApp(BENCH_INFO);
    try {
      fake.state.delayNextAppendMs = 40;
      const startIndex = fake.commands.length;
      elements
        .get(quickPatternButtonId(QUICK_PATTERN_IDS.MAX_AMP_TEST))
        .dispatch('click');
      elements.get('sequence-quick-pattern-confirm-button').dispatch('click');
      await waitUntil(
        () => app.store.getState().sequenceUpload.phase === 'append',
        'max-amplitude upload append in flight',
      );
      elements.get('sequence-upload-cancel').dispatch('click');
      await waitUntil(
        () =>
          app.store.getState().sequenceUpload.message.includes('cancelled') &&
          !app.store.getState().sequenceUpload.active,
        'max-amplitude upload cancelled',
      );
      const state = app.store.getState();
      assert.match(
        state.sequenceUpload.message,
        /upload cancelled before commit.*new one-shot is not running/i,
      );
      const issued = opcodes().slice(startIndex);
      assert.equal(issued.includes(OPCODE.SEQ_COMMIT), false);
      assert.equal(issued.includes(OPCODE.SEQ_START), false);
      assert.equal(state.error, null);
      assert.equal(state.status.mode, MODE.IDLE);
    } finally {
      await cleanupApp(app);
    }
  }

  {
    const { fake, elements, app, opcodes } = await connectQuickApp(BENCH_INFO);
    try {
      fake.state.delayNextAppendMs = 60;
      const startIndex = fake.commands.length;
      elements
        .get(quickPatternButtonId(QUICK_PATTERN_IDS.MAX_AMP_TEST))
        .dispatch('click');
      elements.get('sequence-quick-pattern-confirm-button').dispatch('click');
      await waitUntil(
        () => app.store.getState().sequenceUpload.phase === 'append',
        'max-amplitude upload append in flight before disconnect',
      );
      elements.get('disconnect-button').dispatch('click');
      await waitUntil(
        () =>
          app.store.getState().connection === 'disconnected' &&
          app.store.getState().error &&
          app.store.getState().error.kind === 'disconnected' &&
          !app.store.getState().sequenceUpload.active,
        'disconnect interrupted max-amplitude upload',
      );
      const state = app.store.getState();
      assert.match(state.sequenceUpload.message, /new one-shot is not running/i);
      const issued = opcodes().slice(startIndex);
      assert.equal(issued.includes(OPCODE.SEQ_COMMIT), false);
      assert.equal(issued.includes(OPCODE.SEQ_START), false);
      assert.equal(state.status, null);
      assert.equal(elements.get('sequence-playing-banner').hidden, true);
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
