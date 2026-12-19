import test from 'node:test';
import assert from 'node:assert/strict';

import * as p from '../../web/js/protocol.js';
import {
  PATTERN_DEFAULTS,
  PATTERN_KIND,
  PATTERN_TEMPLATE_INFO,
  PatternValidationError,
  createDefaultPatternConfig,
  generateHeartbeatPattern,
  generatePattern,
  generatePingPattern,
  generatePulseTrainPattern,
  generateSwellPattern,
  generateTwoTonePattern,
  insertPatternSteps,
  removePatternSteps,
  resolvePatternLimits,
} from '../../web/js/pattern-generator.js';
import {
  addSequenceStep,
  cloneSequence,
  createInitialSequence,
  parseSequenceJson,
  sequenceLimitsFromInfo,
  serializeSequenceJson,
  setSequenceLoopMode,
  setStepDuration,
  validateSequence,
} from '../../web/js/sequence-model.js';
import { createIdleUploadState } from '../../web/js/sequence-device.js';
import { mountSequenceEditor } from '../../web/js/sequence-editor.js';
import { createStore } from '../../web/js/store.js';
import { UI_FREQ_MAX_HZ, createInitialMotors } from '../../web/js/motor-controls.js';
import { FakeElement, createFakeSequenceTemplate } from './fake-dom.mjs';

const { LOOP_MODE, WAVEFORM } = p;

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

function makeSequence(stepCount, { loopMode = LOOP_MODE.ONCE, loopCount = 0 } = {}) {
  let sequence = createInitialSequence();
  for (let index = 0; index < stepCount; index += 1) {
    sequence = addSequenceStep(sequence, LIMITS);
    sequence = setStepDuration(sequence, index, 100 + index, LIMITS);
  }
  if (loopMode === LOOP_MODE.REPEAT) {
    sequence = setSequenceLoopMode(sequence, LOOP_MODE.REPEAT);
    sequence = { ...sequence, loop_count: loopCount };
  } else if (loopMode !== LOOP_MODE.ONCE) {
    sequence = setSequenceLoopMode(sequence, loopMode);
  }
  return sequence;
}

function assertStepsValidateThroughCodec(steps) {
  const sequence = { loop_mode: LOOP_MODE.ONCE, loop_count: 0, steps };
  const validation = validateSequence(sequence, LIMITS);
  assert.equal(validation.valid, true, JSON.stringify(validation.errors));
  assert.deepEqual(validation.normalized.steps, steps);
  const roundTrip = parseSequenceJson(serializeSequenceJson(sequence, LIMITS), LIMITS);
  assert.equal(roundTrip.steps.length, steps.length);
  for (const step of steps) {
    const encoded = p.encodeSequenceStep(step, { maxFrequencyHz: INFO.max_frequency_hz });
    assert.equal(encoded.length, p.SEQUENCE_STEP_LEN);
    const decoded = p.decodeSequenceStep(encoded, { maxFrequencyHz: INFO.max_frequency_hz });
    assert.deepEqual(decoded, step);
  }
}

// ---------------------------------------------------------------------------
// Pure generators
// ---------------------------------------------------------------------------

test('two-tone pattern alternates A/B frequencies with exact switch timing and beat rate', () => {
  const result = generatePattern(
    PATTERN_KIND.TWO_TONE,
    createDefaultPatternConfig(PATTERN_KIND.TWO_TONE),
    LIMITS,
  );
  assert.equal(result.kind, PATTERN_KIND.TWO_TONE);
  assert.equal(result.stepCount, 20);
  assert.equal(result.steps.length, 20);
  assert.equal(result.pairCount, 10);
  assert.equal(result.toneAHz, 60);
  assert.equal(result.toneBHz, 70);
  assert.equal(result.switchMs, 100);
  assert.equal(result.totalDurationMs, 2000);
  assert.equal(result.beatDifferenceHz, 10);
  assert.equal(result.switchRateHz, 10);
  assert.deepEqual(
    result.frequencies,
    Array.from({ length: 20 }, (_, i) => (i % 2 === 0 ? 60 : 70)),
  );
  assert.deepEqual(
    result.toneSequence,
    Array.from({ length: 20 }, (_, i) => (i % 2 === 0 ? 'A' : 'B')),
  );
  for (let index = 0; index < result.steps.length; index += 1) {
    const step = result.steps[index];
    assert.equal(step.duration_ms, 100);
    for (const motor of step.motors) {
      assert.equal(motor.waveform, WAVEFORM.PULSE);
      assert.equal(motor.frequency_hz, index % 2 === 0 ? 60 : 70);
      assert.equal(motor.amplitude_pct, 10);
      assert.equal(motor.phase_deg, 0);
      assert.equal(motor.ramp_ms, 50);
    }
  }
  assertStepsValidateThroughCodec(result.steps);

  // Odd step count ends on tone A; custom timing changes switch rate.
  const odd = generateTwoTonePattern(
    {
      tone_a_hz: 40,
      tone_b_hz: 100,
      switch_ms: 50,
      steps: 5,
      waveform: WAVEFORM.TRIANGLE,
      amplitude_pct: 7,
      phase_deg: 90,
      ramp_ms: 250,
    },
    LIMITS,
  );
  assert.equal(odd.stepCount, 5);
  assert.deepEqual(odd.frequencies, [40, 100, 40, 100, 40]);
  assert.deepEqual(odd.toneSequence, ['A', 'B', 'A', 'B', 'A']);
  assert.equal(odd.pairCount, 2);
  assert.equal(odd.totalDurationMs, 250);
  assert.equal(odd.beatDifferenceHz, 60);
  assert.equal(odd.switchRateHz, 20);
  for (const step of odd.steps) {
    assert.equal(step.duration_ms, 50);
    assert.equal(step.motors[0].waveform, WAVEFORM.TRIANGLE);
    assert.equal(step.motors[0].amplitude_pct, 7);
    assert.equal(step.motors[0].phase_deg, 90);
    assert.equal(step.motors[0].ramp_ms, 250);
  }
  assertStepsValidateThroughCodec(odd.steps);

  // `cycles` is accepted as steps = cycles * 2 when steps is absent.
  const cycles = generateTwoTonePattern({ cycles: 3 }, LIMITS);
  assert.equal(cycles.stepCount, 6);
  assert.deepEqual(cycles.frequencies, [60, 70, 60, 70, 60, 70]);
});

test('two-tone pattern clamps frequencies, parameters, steps and rejects malformed config', () => {
  const clamped = generateTwoTonePattern(
    {
      tone_a_hz: 10,
      tone_b_hz: 1000,
      switch_ms: 0,
      steps: 500,
      waveform: WAVEFORM.PULSE,
      amplitude_pct: 150,
      phase_deg: 400,
      ramp_ms: 9000,
    },
    LIMITS,
  );
  assert.equal(clamped.toneAHz, 20);
  assert.equal(clamped.toneBHz, 250);
  assert.equal(clamped.switchMs, 1);
  assert.equal(clamped.stepCount, 128);
  assert.equal(clamped.steps.length, 128);
  assert.equal(clamped.steps[0].duration_ms, 1);
  assert.equal(clamped.steps[0].motors[0].amplitude_pct, 100);
  assert.equal(clamped.steps[0].motors[0].phase_deg, 0);
  assert.equal(clamped.steps[0].motors[0].ramp_ms, 5000);
  assert.ok(clamped.warnings.some((w) => /Tone A frequency clamped from 10 Hz to 20 Hz/.test(w)));
  assert.ok(clamped.warnings.some((w) => /Tone B frequency clamped from 1000 Hz to 250 Hz/.test(w)));
  assert.ok(clamped.warnings.some((w) => /Switch interval clamped from 0 ms to 1 ms/.test(w)));
  assert.ok(clamped.warnings.some((w) => /Step count clamped from 500 to 128/.test(w)));
  assert.ok(clamped.warnings.some((w) => /Amplitude clamped from 150% to 100%/.test(w)));
  assert.ok(clamped.warnings.some((w) => /Ramp clamped from 9000 ms to 5000 ms/.test(w)));

  // Device max below 250 Hz and custom max_steps are respected.
  const lower = generateTwoTonePattern(
    { tone_a_hz: 60, tone_b_hz: 240, steps: 10 },
    { ...LIMITS, frequency_max_hz: 180, max_steps: 6 },
  );
  assert.equal(lower.toneBHz, 180);
  assert.equal(lower.stepCount, 6);
  assert.ok(lower.frequencies.every((f) => f >= 20 && f <= 180));

  // Phase 360 normalises to 0 via the codec and ceiling is warned about.
  const phase360 = generateTwoTonePattern({ phase_deg: 360, amplitude_pct: 50 }, LIMITS);
  assert.equal(phase360.steps[0].motors[0].phase_deg, 0);
  assert.ok(phase360.warnings.some((w) => /ceiling/.test(w)));

  for (const [config, pattern] of [
    [{ tone_a_hz: '' }, /Tone A frequency must be a number/],
    [{ tone_b_hz: 'abc' }, /Tone B frequency must be a number/],
    [{ steps: 'x' }, /Step count must be a number/],
    [{ waveform: 0 }, /Waveform must be/],
    [{ waveform: 9 }, /Waveform must be/],
    [{ motors: [false, false, false] }, /at least one motor/i],
    [{ motors: [true, false] }, /motors/i],
  ]) {
    assert.throws(
      () => generateTwoTonePattern(config, LIMITS),
      (err) => err instanceof PatternValidationError && pattern.test(err.message),
    );
  }
  assert.throws(
    () => generatePattern('nope', {}, LIMITS),
    (err) => err instanceof PatternValidationError && /Unknown pattern template/.test(err.message),
  );
  assert.equal(PATTERN_DEFAULTS[PATTERN_KIND.TWO_TONE].waveform, WAVEFORM.PULSE);
  assert.equal(PATTERN_TEMPLATE_INFO.length, 5);
  assert.equal(UI_FREQ_MAX_HZ, 250);
  assert.equal(resolvePatternLimits(null).frequency_max_hz, 250);
});

test('ping/tap pattern repeats on steps and explicit off steps with configured cadence', () => {
  const result = generatePattern(
    PATTERN_KIND.PING,
    createDefaultPatternConfig(PATTERN_KIND.PING),
    LIMITS,
  );
  assert.equal(result.kind, PATTERN_KIND.PING);
  assert.equal(result.cycles, 8);
  assert.equal(result.pulseCount, 8);
  assert.equal(result.onMs, 80);
  assert.equal(result.offMs, 220);
  assert.equal(result.frequencyHz, 65);
  assert.equal(result.periodMs, 300);
  assert.ok(Math.abs(result.repetitionRateHz - 1000 / 300) < 1e-9);
  assert.equal(result.stepCount, 16);
  assert.equal(result.steps.length, 16);
  assert.equal(result.totalDurationMs, 2400);

  for (let index = 0; index < result.steps.length; index += 1) {
    const step = result.steps[index];
    if (index % 2 === 0) {
      assert.equal(step.duration_ms, 80);
      for (const motor of step.motors) {
        assert.equal(motor.waveform, WAVEFORM.PULSE);
        assert.equal(motor.frequency_hz, 65);
        assert.equal(motor.amplitude_pct, 10);
        assert.equal(motor.phase_deg, 0);
        assert.equal(motor.ramp_ms, 50);
      }
    } else {
      assert.equal(step.duration_ms, 220);
      for (const motor of step.motors) {
        assert.deepEqual(motor, {
          waveform: WAVEFORM.OFF,
          frequency_hz: 0,
          amplitude_pct: 0,
          phase_deg: 0,
          ramp_ms: 50,
        });
      }
    }
  }
  assertStepsValidateThroughCodec(result.steps);

  // Per-motor selection: unselected motors are Off even on the tone step.
  const selected = generatePingPattern(
    {
      motors: [true, false, true],
      frequency_hz: 83,
      on_ms: 120,
      off_ms: 380,
      cycles: 2,
      waveform: WAVEFORM.TRIANGLE,
      amplitude_pct: 9,
      phase_deg: 45,
      ramp_ms: 200,
    },
    LIMITS,
  );
  assert.equal(selected.stepCount, 4);
  assert.deepEqual(
    selected.steps.map((step) => step.duration_ms),
    [120, 380, 120, 380],
  );
  for (const step of selected.steps) {
    assert.deepEqual(step.motors[1], {
      waveform: WAVEFORM.OFF,
      frequency_hz: 0,
      amplitude_pct: 0,
      phase_deg: 0,
      ramp_ms: 200,
    });
  }
  for (const step of [selected.steps[0], selected.steps[2]]) {
    for (const index of [0, 2]) {
      assert.equal(step.motors[index].waveform, WAVEFORM.TRIANGLE);
      assert.equal(step.motors[index].frequency_hz, 83);
      assert.equal(step.motors[index].amplitude_pct, 9);
      assert.equal(step.motors[index].phase_deg, 45);
      assert.equal(step.motors[index].ramp_ms, 200);
    }
  }
  for (const step of [selected.steps[1], selected.steps[3]]) {
    for (const motor of step.motors) {
      assert.equal(motor.waveform, WAVEFORM.OFF);
      assert.equal(motor.frequency_hz, 0);
      assert.equal(motor.amplitude_pct, 0);
    }
  }
  assertStepsValidateThroughCodec(selected.steps);

  // off_ms = 0 emits one on-step per cycle with no off step.
  const noGap = generatePingPattern({ off_ms: 0, cycles: 5, on_ms: 70 }, LIMITS);
  assert.equal(noGap.stepCount, 5);
  assert.equal(noGap.totalDurationMs, 350);
  assert.ok(noGap.steps.every((step) => step.duration_ms === 70));
  assert.ok(noGap.steps.every((step) => step.motors[0].waveform === WAVEFORM.PULSE));
});

test('pulse train uses the shared gate core with shorter default off time and caps cycles', () => {
  const result = generatePulseTrainPattern(
    createDefaultPatternConfig(PATTERN_KIND.PULSE_TRAIN),
    LIMITS,
  );
  assert.equal(result.kind, PATTERN_KIND.PULSE_TRAIN);
  assert.equal(result.cycles, 20);
  assert.equal(result.onMs, 80);
  assert.equal(result.offMs, 40);
  assert.equal(result.periodMs, 120);
  assert.equal(result.stepCount, 40);
  assert.equal(result.totalDurationMs, 2400);
  assert.ok(Math.abs(result.repetitionRateHz - 1000 / 120) < 1e-9);
  assert.deepEqual(
    result.steps.slice(0, 4).map((step) => step.duration_ms),
    [80, 40, 80, 40],
  );
  assert.equal(result.steps[0].motors[0].frequency_hz, 65);
  assert.equal(result.steps[0].motors[0].waveform, WAVEFORM.PULSE);
  assert.deepEqual(result.steps[1].motors[0], {
    waveform: WAVEFORM.OFF,
    frequency_hz: 0,
    amplitude_pct: 0,
    phase_deg: 0,
    ramp_ms: 50,
  });
  assertStepsValidateThroughCodec(result.steps);

  // Huge cycle requests clamp to 64 pairs = 128 steps and never overflow.
  const capped = generatePulseTrainPattern({ cycles: 500 }, LIMITS);
  assert.equal(capped.cycles, 64);
  assert.equal(capped.stepCount, 128);
  assert.equal(capped.steps.length, 128);
  assert.ok(capped.warnings.some((w) => /Cycle count clamped from 500 to 64/.test(w)));

  // A custom max_steps caps cycle pairs to floor(max_steps / 2).
  const custom = generatePulseTrainPattern({ cycles: 10 }, { ...LIMITS, max_steps: 5 });
  assert.equal(custom.cycles, 2);
  assert.equal(custom.stepCount, 4);
  assert.ok(custom.stepCount <= 5);

  // Device limit of 1 step omits the off step rather than overflowing.
  const oneSlot = generatePulseTrainPattern(
    { cycles: 5, off_ms: 40 },
    { ...LIMITS, max_steps: 1 },
  );
  assert.equal(oneSlot.stepCount, 1);
  assert.equal(oneSlot.steps.length, 1);
  assert.equal(oneSlot.offMs, 0);
  assert.ok(oneSlot.warnings.some((w) => /Off step omitted/.test(w)));

  const clamped = generatePingPattern(
    {
      frequency_hz: 1000,
      on_ms: 0,
      off_ms: 999999,
      cycles: 0,
      amplitude_pct: -5,
      phase_deg: -10,
      ramp_ms: 5,
    },
    LIMITS,
  );
  assert.equal(clamped.frequencyHz, 250);
  assert.equal(clamped.onMs, 1);
  assert.equal(clamped.offMs, 65535);
  assert.equal(clamped.cycles, 1);
  assert.equal(clamped.steps[0].motors[0].amplitude_pct, 0);
  assert.equal(clamped.steps[0].motors[0].phase_deg, 0);
  assert.equal(clamped.steps[0].motors[0].ramp_ms, 20);
  assert.ok(clamped.warnings.some((w) => /Tone frequency clamped/.test(w)));
  assert.ok(clamped.warnings.some((w) => /On time clamped/.test(w)));
  assert.ok(clamped.warnings.some((w) => /Off time clamped/.test(w)));
  assert.ok(clamped.warnings.some((w) => /Cycle count clamped/.test(w)));
  assert.ok(clamped.warnings.some((w) => /Ramp clamped/.test(w)));

  for (const [config, pattern] of [
    [{ frequency_hz: '' }, /Tone frequency must be a number/],
    [{ on_ms: 'x' }, /On time must be a number/],
    [{ off_ms: '' }, /Off time must be a number/],
    [{ cycles: 'abc' }, /Cycle count must be a number/],
    [{ motors: [false, false, false] }, /at least one motor/i],
    [{ waveform: 0 }, /Waveform must be/],
  ]) {
    assert.throws(
      () => generatePingPattern(config, LIMITS),
      (err) => err instanceof PatternValidationError && pattern.test(err.message),
    );
  }
});

test('heartbeat pattern generates repeating double-tap on/gap/on/rest steps with explicit off steps', () => {
  const result = generateHeartbeatPattern({}, LIMITS);
  assert.equal(result.kind, PATTERN_KIND.HEARTBEAT);
  assert.equal(result.cycles, 6);
  assert.equal(result.pulseCount, 12);
  assert.equal(result.stepCount, 24);
  assert.equal(result.totalDurationMs, 3300);
  assert.equal(result.periodMs, 550);
  assert.deepEqual(result.cycleSlots, ['on', 'off', 'on', 'off']);
  for (let index = 0; index < result.stepCount; index += 1) {
    const step = result.steps[index];
    const slot = index % 4;
    const on = slot === 0 || slot === 2;
    assert.equal(step.duration_ms, [60, 80, 60, 350][slot]);
    for (const m of step.motors) {
      assert.equal(m.waveform, on ? WAVEFORM.PULSE : WAVEFORM.OFF);
      assert.equal(m.frequency_hz, on ? 65 : 0);
      assert.equal(m.amplitude_pct, on ? 10 : 0);
      assert.equal(m.phase_deg, 0);
      assert.equal(m.ramp_ms, 50);
    }
  }
  assertStepsValidateThroughCodec(result.steps);

  const noGaps = generateHeartbeatPattern({ gap_ms: 0, rest_ms: 0, cycles: 2 }, LIMITS);
  assert.deepEqual(noGaps.cycleSlots, ['on', 'on']);
  assert.equal(noGaps.stepCount, 4);
  assert.equal(noGaps.totalDurationMs, 240);

  const clamped = generateHeartbeatPattern(
    {
      frequency_hz: 1000,
      on_ms: 0,
      gap_ms: 999999,
      rest_ms: -5,
      cycles: 500,
      amplitude_pct: 200,
      ramp_ms: 1,
    },
    LIMITS,
  );
  assert.equal(clamped.stepCount, 126);
  assert.equal(clamped.cycles, 42);
  assert.equal(clamped.frequencyHz, 250);
  assert.equal(clamped.onMs, 1);
  assert.equal(clamped.gapMs, 65535);
  assert.equal(clamped.restMs, 0);
  assert.equal(clamped.config.amplitude_pct, 100);
  assert.equal(clamped.config.ramp_ms, 20);
  assert.ok(clamped.warnings.length > 0);

  const oneSlot = generateHeartbeatPattern({ cycles: 5 }, { ...LIMITS, max_steps: 1 });
  assert.equal(oneSlot.stepCount, 1);
  assert.equal(oneSlot.steps[0].duration_ms, 60);

  for (const [config, pattern] of [
    [{ frequency_hz: '' }, /Tone frequency must be a number/],
    [{ on_ms: 'x' }, /Tap on time must be a number/],
    [{ gap_ms: '' }, /Gap between taps must be a number/],
    [{ rest_ms: 'x' }, /Rest after double tap must be a number/],
    [{ motors: [false, false, false] }, /at least one motor/i],
    [{ waveform: 0 }, /Waveform must be/],
  ]) {
    assert.throws(
      () => generateHeartbeatPattern(config, LIMITS),
      (err) => err instanceof PatternValidationError && pattern.test(err.message),
    );
  }
});

test('swell pattern generates an amplitude up/down envelope with optional frequency glide', () => {
  const result = generateSwellPattern({}, LIMITS);
  assert.equal(result.kind, PATTERN_KIND.SWELL);
  assert.equal(result.upSteps, 8);
  assert.equal(result.downSteps, 8);
  assert.equal(result.stepCount, 16);
  assert.equal(result.upDurationMs, 800);
  assert.equal(result.downDurationMs, 800);
  assert.equal(result.totalDurationMs, 1600);
  assert.equal(result.amplitudeMinPct, 20);
  assert.equal(result.amplitudeMaxPct, 80);
  assert.equal(result.frequencyLowHz, 65);
  assert.equal(result.frequencyHighHz, 65);
  assert.deepEqual(result.amplitudes, [
    20, 29, 37, 46, 54, 63, 71, 80, 73, 65, 58, 50, 43, 35, 28, 20,
  ]);
  assert.deepEqual(result.frequencies, Array(16).fill(65));
  assert.deepEqual(result.durations, Array(16).fill(100));
  assert.deepEqual(result.directions, [...Array(8).fill('up'), ...Array(8).fill('down')]);
  for (let index = 0; index < result.steps.length; index += 1) {
    const step = result.steps[index];
    assert.equal(step.duration_ms, 100);
    for (const motor of step.motors) {
      assert.equal(motor.waveform, WAVEFORM.PULSE);
      assert.equal(motor.frequency_hz, 65);
      assert.equal(motor.amplitude_pct, result.amplitudes[index]);
      assert.equal(motor.phase_deg, 0);
      assert.equal(motor.ramp_ms, 50);
    }
  }
  assertStepsValidateThroughCodec(result.steps);

  // Custom low/high frequency glide, per-motor selection and exact segment totals.
  const custom = generateSwellPattern(
    {
      motors: [true, false, true],
      frequency_low_hz: 40,
      frequency_high_hz: 120,
      up_ms: 300,
      down_ms: 600,
      steps_up: 3,
      steps_down: 3,
      amp_min_pct: 10,
      amp_max_pct: 90,
      waveform: WAVEFORM.SINE,
      phase_deg: 30,
      ramp_ms: 120,
    },
    LIMITS,
  );
  assert.equal(custom.stepCount, 6);
  assert.equal(custom.upDurationMs, 300);
  assert.equal(custom.downDurationMs, 600);
  assert.equal(custom.totalDurationMs, 900);
  assert.deepEqual(custom.amplitudes, [10, 50, 90, 63, 37, 10]);
  assert.deepEqual(custom.frequencies, [40, 80, 120, 93, 67, 40]);
  assert.deepEqual(custom.durations, [100, 100, 100, 200, 200, 200]);
  assert.deepEqual(custom.directions, ['up', 'up', 'up', 'down', 'down', 'down']);
  for (const step of custom.steps) {
    assert.deepEqual(step.motors[1], {
      waveform: WAVEFORM.OFF,
      frequency_hz: 0,
      amplitude_pct: 0,
      phase_deg: 0,
      ramp_ms: 120,
    });
    for (const index of [0, 2]) {
      assert.equal(step.motors[index].waveform, WAVEFORM.SINE);
      assert.equal(step.motors[index].phase_deg, 30);
      assert.equal(step.motors[index].ramp_ms, 120);
    }
  }
  assertStepsValidateThroughCodec(custom.steps);

  // Segment millisecond remainders distribute to the earliest steps.
  const remainder = generateSwellPattern(
    { up_ms: 803, down_ms: 502, steps_up: 8, steps_down: 4 },
    LIMITS,
  );
  assert.deepEqual(remainder.durations.slice(0, 8), [101, 101, 101, 100, 100, 100, 100, 100]);
  assert.deepEqual(remainder.durations.slice(8), [126, 126, 125, 125]);
  assert.equal(remainder.totalDurationMs, 1305);
});

test('swell pattern clamps amplitudes, steps, timings and rejects malformed config', () => {
  const swapped = generateSwellPattern({ amp_min_pct: 90, amp_max_pct: 10 }, LIMITS);
  assert.equal(swapped.amplitudeMinPct, 10);
  assert.equal(swapped.amplitudeMaxPct, 90);
  assert.ok(swapped.warnings.some((w) => /swapped/.test(w)));

  const clamped = generateSwellPattern(
    {
      frequency_low_hz: 5,
      frequency_high_hz: 900,
      amp_min_pct: -10,
      amp_max_pct: 150,
      steps_up: 100,
      steps_down: 100,
      up_ms: 0,
      down_ms: 0,
      ramp_ms: 9000,
      phase_deg: 360,
    },
    LIMITS,
  );
  assert.equal(clamped.frequencyLowHz, 20);
  assert.equal(clamped.frequencyHighHz, 250);
  assert.equal(clamped.amplitudeMinPct, 0);
  assert.equal(clamped.amplitudeMaxPct, 100);
  assert.equal(clamped.stepCount, 128);
  assert.equal(clamped.upSteps, 100);
  assert.equal(clamped.downSteps, 28);
  assert.equal(clamped.steps.length, 128);
  assert.ok(clamped.warnings.some((w) => /Low frequency clamped/.test(w)));
  assert.ok(clamped.warnings.some((w) => /High frequency clamped/.test(w)));
  assert.ok(clamped.warnings.some((w) => /Minimum amplitude clamped/.test(w)));
  assert.ok(clamped.warnings.some((w) => /Maximum amplitude clamped/.test(w)));
  assert.ok(clamped.warnings.some((w) => /Down ramp steps clamped from 100 to 28/.test(w)));
  assert.ok(clamped.warnings.some((w) => /Up ramp time clamped from 0 ms to 100 ms/.test(w)));
  assert.ok(clamped.warnings.some((w) => /Down ramp time clamped from 0 ms to 28 ms/.test(w)));
  assert.ok(clamped.warnings.some((w) => /Ramp clamped/.test(w)));
  assert.equal(clamped.steps[0].motors[0].ramp_ms, 5000);
  assertStepsValidateThroughCodec(clamped.steps);

  // One-slot device limit produces a single peak step (no overflow).
  const oneSlot = generateSwellPattern({}, { ...LIMITS, max_steps: 1 });
  assert.equal(oneSlot.stepCount, 1);
  assert.equal(oneSlot.upSteps, 1);
  assert.equal(oneSlot.downSteps, 0);
  assert.equal(oneSlot.steps[0].motors[0].amplitude_pct, 80);
  assert.equal(oneSlot.totalDurationMs, 800);
  assert.ok(oneSlot.warnings.some((w) => /clamped to fit the 1-step limit/.test(w)));

  // Explicitly requesting one up + one down still warns when the down step is dropped.
  const explicitOneUpOneDown = generateSwellPattern(
    { steps_up: 1, steps_down: 1 },
    { ...LIMITS, max_steps: 1 },
  );
  assert.equal(explicitOneUpOneDown.stepCount, 1);
  assert.equal(explicitOneUpOneDown.upSteps, 1);
  assert.equal(explicitOneUpOneDown.downSteps, 0);
  assert.ok(
    explicitOneUpOneDown.warnings.some((w) =>
      /clamped to fit the 1-step limit \(1 up step, no down steps\)/.test(w),
    ),
  );

  // Frequency alias supports fixed frequency.
  const fixed = generateSwellPattern({ frequency_hz: 110 }, LIMITS);
  assert.equal(fixed.frequencyLowHz, 110);
  assert.equal(fixed.frequencyHighHz, 110);
  assert.ok(fixed.frequencies.every((f) => f === 110));

  for (const [config, pattern] of [
    [{ frequency_low_hz: '' }, /Low frequency must be a number/],
    [{ frequency_high_hz: 'x' }, /High frequency must be a number/],
    [{ amp_min_pct: 'a' }, /Minimum amplitude must be a number/],
    [{ amp_max_pct: '' }, /Maximum amplitude must be a number/],
    [{ steps_up: 'x' }, /Up ramp steps must be a number/],
    [{ steps_down: '' }, /Down ramp steps must be a number/],
    [{ up_ms: 'x' }, /Up ramp time must be a number/],
    [{ down_ms: '' }, /Down ramp time must be a number/],
    [{ motors: [false, false, false] }, /at least one motor/i],
    [{ waveform: 0 }, /Waveform must be/],
  ]) {
    assert.throws(
      () => generateSwellPattern(config, LIMITS),
      (err) => err instanceof PatternValidationError && pattern.test(err.message),
    );
  }
});

test('every template caps at max_steps and validates through the codec/upload planner', () => {
  const configs = [
    [PATTERN_KIND.TWO_TONE, { steps: 500 }],
    [PATTERN_KIND.PING, { cycles: 500 }],
    [PATTERN_KIND.PULSE_TRAIN, { cycles: 500 }],
    [PATTERN_KIND.HEARTBEAT, { cycles: 500 }],
    [PATTERN_KIND.SWELL, { steps_up: 200, steps_down: 200 }],
  ];
  for (const [kind, overrides] of configs) {
    const result = generatePattern(
      kind,
      createDefaultPatternConfig(kind, { motors: [true, false, true], ...overrides }),
      LIMITS,
    );
    assert.ok(result.stepCount >= 1 && result.stepCount <= 128, `${kind} step count`);
    assert.equal(result.steps.length, result.stepCount);
    assert.equal(result.steps.length, 128);
    const sequence = insertPatternSteps(createInitialSequence(), result.steps, 0, LIMITS);
    assert.equal(sequence.steps.length, 128);
    const validation = validateSequence(sequence, LIMITS);
    assert.equal(validation.valid, true, JSON.stringify(validation.errors));
    for (const step of sequence.steps) {
      assert.equal(step.motors[1].waveform, WAVEFORM.OFF);
      assert.equal(step.motors[1].frequency_hz, 0);
      assert.equal(step.motors[1].amplitude_pct, 0);
      assert.equal(step.motors[1].phase_deg, 0);
      assert.equal(step.motors[1].ramp_ms, 50);
    }
    assertStepsValidateThroughCodec(result.steps);
  }
});

// ---------------------------------------------------------------------------
// Insertion / removal
// ---------------------------------------------------------------------------

test('insertPatternSteps inserts at index 0/middle/end without mutation and preserves loop metadata', () => {
  const original = makeSequence(2, { loopMode: LOOP_MODE.REPEAT, loopCount: 4 });
  const snapshot = cloneSequence(original);
  const pattern = generatePingPattern({ cycles: 2 }, LIMITS);

  for (const [index, expectedOrder] of [
    [0, ['pattern', 'orig0', 'orig1']],
    [1, ['orig0', 'pattern', 'orig1']],
    [2, ['orig0', 'orig1', 'pattern']],
  ]) {
    const inserted = insertPatternSteps(original, pattern.steps, index, LIMITS);
    assert.notEqual(inserted, original);
    assert.deepEqual(original, snapshot, 'input sequence is not mutated');
    assert.equal(inserted.steps.length, 6);
    assert.equal(inserted.loop_mode, LOOP_MODE.REPEAT);
    assert.equal(inserted.loop_count, 4);
    assert.deepEqual(inserted.steps.slice(index, index + 4), pattern.steps);
    assert.deepEqual(
      inserted.steps.slice(0, index).concat(inserted.steps.slice(index + 4)),
      original.steps,
    );
    assert.equal(expectedOrder.length, 3);
  }

  const fromResult = insertPatternSteps(original, pattern, 1, LIMITS);
  assert.equal(fromResult.steps.length, 6);
  assert.deepEqual(fromResult.steps.slice(1, 5), pattern.steps);

  assert.throws(
    () => insertPatternSteps(original, pattern.steps, -1, LIMITS),
    (err) => err instanceof PatternValidationError && /Insert position/.test(err.message),
  );
  assert.throws(
    () => insertPatternSteps(original, pattern.steps, 3, LIMITS),
    (err) => err instanceof PatternValidationError && /Insert position/.test(err.message),
  );
  assert.throws(
    () => insertPatternSteps(original, [], 0, LIMITS),
    (err) => err instanceof PatternValidationError && /No pattern steps/.test(err.message),
  );
});

test('insertPatternSteps enforces the 128-step/max_steps cap with no partial insert', () => {
  const pattern = generateTwoTonePattern({ steps: 5 }, LIMITS);
  const at126 = makeSequence(126);
  const snapshot126 = cloneSequence(at126);
  assert.throws(
    () => insertPatternSteps(at126, pattern.steps, 0, LIMITS),
    (err) => {
      assert.ok(err instanceof PatternValidationError);
      assert.match(err.message, /Cannot insert 5 pattern step\(s\)/);
      assert.match(err.message, /126 of 128 steps \(2 free\)/);
      assert.match(err.message, /nothing was inserted/i);
      assert.equal(err.available, 2);
      assert.equal(err.needed, 5);
      assert.equal(err.maxSteps, 128);
      return true;
    },
  );
  assert.deepEqual(at126, snapshot126, 'failed insert leaves the sequence untouched');

  const three = generateTwoTonePattern({ steps: 3 }, LIMITS);
  assert.throws(
    () => insertPatternSteps(at126, three.steps, 126, LIMITS),
    (err) => err instanceof PatternValidationError && /2 free/.test(err.message),
  );
  const two = generateTwoTonePattern({ steps: 2 }, LIMITS);
  const at128 = insertPatternSteps(at126, two.steps, 126, LIMITS);
  assert.equal(at128.steps.length, 128);
  assert.equal(validateSequence(at128, LIMITS).valid, true);

  assert.throws(
    () => insertPatternSteps(at128, two.steps.slice(0, 1), 0, LIMITS),
    (err) => err instanceof PatternValidationError && /0 free/.test(err.message),
  );

  const customLimits = { ...LIMITS, max_steps: 4 };
  const threeSeq = makeSequence(3);
  assert.throws(
    () => insertPatternSteps(threeSeq, two.steps, 0, customLimits),
    (err) => err instanceof PatternValidationError && /3 of 4 steps \(1 free\)/.test(err.message),
  );
  assert.equal(
    insertPatternSteps(threeSeq, two.steps.slice(0, 1), 0, customLimits).steps.length,
    4,
  );
});

test('insertPatternSteps rejects protocol/device-invalid steps and removePatternSteps validates bounds', () => {
  const sequence = makeSequence(3);
  const snapshot = cloneSequence(sequence);
  const validStep = generatePingPattern({ cycles: 1, off_ms: 0 }, LIMITS).steps[0];

  for (const frequency of [251, 1000]) {
    const highFreqStep = {
      duration_ms: 100,
      motors: validStep.motors.map((motor, index) =>
        index === 0 ? { ...motor, frequency_hz: frequency } : { ...motor },
      ),
    };
    assert.throws(
      () => insertPatternSteps(sequence, [highFreqStep], 0, LIMITS),
      (err) =>
        err instanceof PatternValidationError &&
        /Pattern step is invalid/.test(err.message) &&
        /frequency_hz/.test(err.message),
    );
  }
  const tooLongRamp = {
    duration_ms: 100,
    motors: validStep.motors.map((motor) => ({ ...motor, ramp_ms: 3000 })),
  };
  assert.throws(
    () => insertPatternSteps(sequence, [tooLongRamp], 0, { ...LIMITS, ramp_max_ms: 2000 }),
    (err) => err instanceof PatternValidationError && /ramp/.test(err.message),
  );
  assert.deepEqual(sequence, snapshot);

  const removed = removePatternSteps(sequence, 1, 2);
  assert.equal(removed.steps.length, 1);
  assert.deepEqual(removed.steps[0], sequence.steps[0]);
  assert.deepEqual(sequence, snapshot, 'remove does not mutate input');
  assert.throws(
    () => removePatternSteps(sequence, 2, 2),
    (err) => err instanceof PatternValidationError && /Cannot remove/.test(err.message),
  );
  assert.throws(
    () => removePatternSteps(sequence, -1, 1),
    (err) => err instanceof PatternValidationError && /Remove start index/.test(err.message),
  );
  assert.throws(
    () => removePatternSteps(sequence, 0, 0),
    (err) => err instanceof PatternValidationError && /Remove count/.test(err.message),
  );
});

// ---------------------------------------------------------------------------
// Mounted editor dialog
// ---------------------------------------------------------------------------

function makePatternEditorDocument() {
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
  el('sequence-loop-count', 'input', { type: 'number', min: '0', max: '0', value: '0' });
  el('sequence-loop-hint', 'p');
  el('sequence-playing-banner', 'p', { hidden: '' });
  el('sequence-mode-indicator', 'p');
  el('sequence-device-status', 'p');
  el('sequence-preemption-hint', 'p');
  el('sequence-summary', 'p');
  el('sequence-validation', 'p');
  el('sequence-add-step', 'button');
  el('sequence-generate-sweep-button', 'button');
  el('sequence-generate-pattern-button', 'button');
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
  el('sequence-pattern-result', 'div', { hidden: '' });
  el('sequence-pattern-result-text', 'p');
  el('sequence-pattern-result-actions', 'div', { hidden: '' });
  el('sequence-pattern-remove-button', 'button', { hidden: '' });
  el('sequence-pattern-undo-button', 'button', { hidden: '' });
  el('sequence-pattern-dialog', 'dialog', { hidden: '' });
  el('sequence-pattern-close-button', 'button');
  el('sequence-pattern-cancel-button', 'button');
  el('sequence-pattern-insert-button', 'button');
  const template = el('sequence-pattern-template', 'select', { value: 'two_tone' });
  for (const info of PATTERN_TEMPLATE_INFO) {
    const option = new FakeElement('option', { value: info.kind });
    option.textContent = info.label;
    template.appendChild(option);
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
  const stepTemplate = createFakeSequenceTemplate();
  elements.set('sequence-step-template', stepTemplate);
  const doc = {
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
  return { doc, elements, steps, template: stepTemplate };
}

function makePatternEditorHarness(info = INFO) {
  const { doc, elements, steps } = makePatternEditorDocument();
  const store = createStore({
    connection: 'disconnected',
    deviceInfo: info,
    status: null,
    error: null,
    motors: createInitialMotors(),
    sequence: createInitialSequence(),
    sequenceUpload: createIdleUploadState(),
  });
  const calls = { upload: 0, cancel: 0, play: 0, stop: 0 };
  const editor = mountSequenceEditor({
    doc,
    store,
    onUpload: () => {
      calls.upload += 1;
    },
    onCancelUpload: () => {
      calls.cancel += 1;
    },
    onPlay: () => {
      calls.play += 1;
    },
    onStop: () => {
      calls.stop += 1;
    },
    download: () => {},
  });
  assert.ok(editor);
  const unsubscribe = store.subscribe((state) => editor.render(state));
  return { doc, elements, steps, store, editor, calls, unsubscribe };
}

function setInput(h, id, value, event = 'change') {
  const el = h.elements.get(id);
  el.value = String(value);
  el.dispatch(event);
}

test('pattern dialog opens with two-tone defaults, previews beat timeline and closes without edits', () => {
  const h = makePatternEditorHarness();
  try {
    const dialog = h.elements.get('sequence-pattern-dialog');
    assert.equal(dialog.hidden, true);
    assert.equal(h.elements.get('sequence-pattern-result').hidden, true);
    assert.equal(h.elements.get('sequence-generate-pattern-button').disabled, false);

    h.elements.get('sequence-generate-pattern-button').dispatch('click');
    assert.equal(dialog.hidden, false);
    assert.equal(dialog.open, true);
    assert.equal(h.elements.get('sequence-pattern-template').value, 'two_tone');
    assert.equal(h.elements.get('sequence-pattern-fields-two-tone').hidden, false);
    assert.equal(h.elements.get('sequence-pattern-fields-ping').hidden, true);
    assert.equal(h.elements.get('sequence-pattern-fields-pulse-train').hidden, true);
    assert.equal(h.elements.get('sequence-pattern-fields-heartbeat').hidden, true);
    assert.equal(h.elements.get('sequence-pattern-fields-swell').hidden, true);
    assert.equal(h.elements.get('sequence-pattern-amplitude-field').hidden, false);
    assert.match(h.elements.get('sequence-pattern-description').textContent, /autonomously/i);
    assert.equal(h.elements.get('sequence-pattern-tone-a-hz').min, '20');
    assert.equal(h.elements.get('sequence-pattern-tone-a-hz').max, '250');
    assert.equal(h.elements.get('sequence-pattern-tone-b-hz').max, '250');
    assert.equal(h.elements.get('sequence-pattern-ping-frequency-hz').max, '250');
    assert.equal(h.elements.get('sequence-pattern-pulse-frequency-hz').max, '250');
    assert.equal(h.elements.get('sequence-pattern-swell-freq-low-hz').max, '250');

    const preview = h.editor.getPatternPreview();
    assert.equal(preview.kind, PATTERN_KIND.TWO_TONE);
    assert.equal(preview.stepCount, 20);
    assert.equal(preview.beatDifferenceHz, 10);
    const summary = h.elements.get('sequence-pattern-summary').textContent;
    assert.match(summary, /20 step\(s\) \(10 A\/B pair\(s\)\)/);
    assert.match(summary, /60\/70 Hz alternating every 100 ms/);
    assert.match(summary, /Δf = 10 Hz/);
    assert.match(summary, /switch rate 10 Hz/);
    assert.match(summary, /total 2000 ms/);
    const list = h.elements.get('sequence-pattern-preview-list');
    assert.equal(list.children.length, 20);
    assert.equal(list.children[0].textContent, 'Step 1 (A) — 60 Hz — 100 ms');
    assert.equal(list.children[1].textContent, 'Step 2 (B) — 70 Hz — 100 ms');
    assert.equal(list.children[19].textContent, 'Step 20 (B) — 70 Hz — 100 ms');
    const position = h.elements.get('sequence-pattern-position');
    assert.equal(position.children.length, 1);
    assert.equal(position.value, '0');
    assert.match(position.children[0].textContent, /empty sequence/i);
    assert.equal(h.elements.get('sequence-pattern-message').textContent, '');
    assert.equal(h.elements.get('sequence-pattern-insert-button').disabled, false);

    // Cancel, Close and Escape-close events hide the dialog without touching state.
    h.elements.get('sequence-pattern-cancel-button').dispatch('click');
    assert.equal(dialog.hidden, true);
    assert.equal(h.store.getState().sequence.steps.length, 0);
    h.elements.get('sequence-generate-pattern-button').dispatch('click');
    h.elements.get('sequence-pattern-close-button').dispatch('click');
    assert.equal(dialog.hidden, true);
    h.elements.get('sequence-generate-pattern-button').dispatch('click');
    dialog.dispatch('cancel');
    assert.equal(dialog.hidden, true);
    assert.equal(h.store.getState().sequence.steps.length, 0);

    // Uploading disables opening the dialog, and while open disables insertion.
    h.store.setState({
      sequenceUpload: {
        ...createIdleUploadState(),
        active: true,
        phase: 'append',
        totalSteps: 1,
        totalCommands: 2,
      },
    });
    assert.equal(h.elements.get('sequence-generate-pattern-button').disabled, true);
    h.store.setState({ sequenceUpload: createIdleUploadState() });
    h.elements.get('sequence-generate-pattern-button').dispatch('click');
    assert.equal(dialog.hidden, false);
    h.store.setState({
      sequenceUpload: { ...createIdleUploadState(), active: true, phase: 'append' },
    });
    assert.equal(h.elements.get('sequence-pattern-insert-button').disabled, true);
    assert.match(h.elements.get('sequence-pattern-message').textContent, /upload/i);
    h.store.setState({ sequenceUpload: createIdleUploadState() });
    assert.equal(h.elements.get('sequence-pattern-insert-button').disabled, false);
  } finally {
    h.unsubscribe();
  }
});

test('pattern dialog switches templates and previews ping, pulse train and swell envelopes', () => {
  const h = makePatternEditorHarness();
  try {
    h.elements.get('sequence-generate-pattern-button').dispatch('click');

    setInput(h, 'sequence-pattern-template', PATTERN_KIND.PING);
    assert.equal(h.elements.get('sequence-pattern-fields-two-tone').hidden, true);
    assert.equal(h.elements.get('sequence-pattern-fields-ping').hidden, false);
    assert.equal(h.elements.get('sequence-pattern-fields-pulse-train').hidden, true);
    assert.equal(h.elements.get('sequence-pattern-fields-swell').hidden, true);
    assert.equal(h.elements.get('sequence-pattern-amplitude-field').hidden, false);
    assert.match(h.elements.get('sequence-pattern-description').textContent, /Ping \/ tap/i);
    let preview = h.editor.getPatternPreview();
    assert.equal(preview.kind, PATTERN_KIND.PING);
    assert.equal(preview.cycles, 8);
    let summary = h.elements.get('sequence-pattern-summary').textContent;
    assert.match(summary, /Ping: 8 pulse\(s\)/);
    assert.match(summary, /65 Hz on 80 ms \/ off 220 ms/);
    assert.match(summary, /16 step\(s\)/);
    assert.match(summary, /cycle 300 ms \(3\.33 cycles\/s\)/);
    assert.match(summary, /total 2400 ms/);
    let list = h.elements.get('sequence-pattern-preview-list');
    assert.equal(list.children.length, 16);
    assert.equal(list.children[0].textContent, 'Step 1 (on) — 65 Hz — 80 ms');
    assert.equal(list.children[1].textContent, 'Step 2 (off) — off — 220 ms');

    setInput(h, 'sequence-pattern-template', PATTERN_KIND.PULSE_TRAIN);
    assert.equal(h.elements.get('sequence-pattern-fields-ping').hidden, true);
    assert.equal(h.elements.get('sequence-pattern-fields-pulse-train').hidden, false);
    preview = h.editor.getPatternPreview();
    assert.equal(preview.kind, PATTERN_KIND.PULSE_TRAIN);
    assert.equal(preview.cycles, 20);
    summary = h.elements.get('sequence-pattern-summary').textContent;
    assert.match(summary, /Pulse train: 20 pulse\(s\)/);
    assert.match(summary, /on 80 ms \/ off 40 ms/);
    assert.match(summary, /40 step\(s\)/);
    assert.match(summary, /cycle 120 ms \(8\.33 cycles\/s\)/);
    list = h.elements.get('sequence-pattern-preview-list');
    assert.equal(list.children.length, 40);
    assert.equal(list.children[1].textContent, 'Step 2 (off) — off — 40 ms');

    setInput(h, 'sequence-pattern-template', PATTERN_KIND.HEARTBEAT);
    assert.equal(h.elements.get('sequence-pattern-fields-pulse-train').hidden, true);
    assert.equal(h.elements.get('sequence-pattern-fields-heartbeat').hidden, false);
    preview = h.editor.getPatternPreview();
    assert.equal(preview.kind, PATTERN_KIND.HEARTBEAT);
    assert.equal(preview.cycles, 6);
    assert.equal(preview.stepCount, 24);
    summary = h.elements.get('sequence-pattern-summary').textContent;
    assert.match(summary, /Heartbeat: 6 double-tap cycle\(s\)/);
    assert.match(summary, /on 60 ms \/ gap 80 ms \/ on 60 ms \/ rest 350 ms/);
    list = h.elements.get('sequence-pattern-preview-list');
    assert.equal(list.children.length, 24);
    assert.equal(list.children[0].textContent, 'Step 1 (on) — 65 Hz — 60 ms');
    assert.equal(list.children[1].textContent, 'Step 2 (off) — off — 80 ms');
    assert.equal(list.children[2].textContent, 'Step 3 (on) — 65 Hz — 60 ms');
    assert.equal(list.children[3].textContent, 'Step 4 (off) — off — 350 ms');

    setInput(h, 'sequence-pattern-template', PATTERN_KIND.SWELL);
    assert.equal(h.elements.get('sequence-pattern-fields-pulse-train').hidden, true);
    assert.equal(h.elements.get('sequence-pattern-fields-swell').hidden, false);
    assert.equal(h.elements.get('sequence-pattern-amplitude-field').hidden, true);
    preview = h.editor.getPatternPreview();
    assert.equal(preview.kind, PATTERN_KIND.SWELL);
    assert.equal(preview.stepCount, 16);
    summary = h.elements.get('sequence-pattern-summary').textContent;
    assert.match(summary, /Swell: 16 step\(s\) \(8 up \+ 8 down\)/);
    assert.match(summary, /65 Hz fixed/);
    assert.match(summary, /amplitude 20→80→20%/);
    assert.match(summary, /total 1600 ms/);
    list = h.elements.get('sequence-pattern-preview-list');
    assert.equal(list.children.length, 16);
    assert.equal(list.children[0].textContent, 'Step 1 (up) — 65 Hz — 20% — 100 ms');
    assert.equal(list.children[7].textContent, 'Step 8 (up) — 65 Hz — 80% — 100 ms');
    assert.equal(list.children[15].textContent, 'Step 16 (down) — 65 Hz — 20% — 100 ms');
    assert.equal(h.elements.get('sequence-pattern-swell-steps-up').min, '1');
    assert.equal(h.elements.get('sequence-pattern-swell-steps-up').max, '128');
    assert.equal(h.elements.get('sequence-pattern-swell-amp-min').min, '0');
    assert.equal(h.elements.get('sequence-pattern-swell-amp-min').max, '100');
  } finally {
    h.unsubscribe();
  }
});

test('pattern dialog inserts at the chosen index with per-motor selection, then removes and undoes', () => {
  const h = makePatternEditorHarness();
  try {
    h.elements.get('sequence-add-step').dispatch('click');
    h.elements.get('sequence-add-step').dispatch('click');
    const original = cloneSequence(h.store.getState().sequence);
    assert.equal(original.steps.length, 2);

    h.elements.get('sequence-generate-pattern-button').dispatch('click');
    assert.equal(h.elements.get('sequence-pattern-position').children.length, 3);
    assert.equal(h.elements.get('sequence-pattern-position').children[0].textContent, 'Before step 1');
    assert.equal(h.elements.get('sequence-pattern-position').children[1].textContent, 'Before step 2');
    assert.equal(
      h.elements.get('sequence-pattern-position').children[2].textContent,
      'At end (after step 2)',
    );
    assert.equal(h.elements.get('sequence-pattern-position').value, '2');

    h.elements.get('sequence-pattern-motor-2').checked = false;
    h.elements.get('sequence-pattern-motor-2').dispatch('change');
    setInput(h, 'sequence-pattern-tone-a-hz', '60', 'input');
    setInput(h, 'sequence-pattern-tone-b-hz', '70', 'input');
    setInput(h, 'sequence-pattern-switch-ms', '50', 'input');
    setInput(h, 'sequence-pattern-two-tone-steps', '4', 'input');
    setInput(h, 'sequence-pattern-waveform', String(WAVEFORM.TRIANGLE));
    setInput(h, 'sequence-pattern-amplitude', '9', 'input');
    setInput(h, 'sequence-pattern-phase', '45', 'input');
    setInput(h, 'sequence-pattern-ramp', '150', 'input');
    setInput(h, 'sequence-pattern-position', '1');

    const preview = h.editor.getPatternPreview();
    assert.equal(preview.stepCount, 4);
    assert.equal(preview.totalDurationMs, 200);
    assert.equal(h.elements.get('sequence-pattern-message').textContent, '');
    assert.equal(h.elements.get('sequence-pattern-insert-button').disabled, false);

    h.elements.get('sequence-pattern-insert-button').dispatch('click');
    assert.equal(h.elements.get('sequence-pattern-dialog').hidden, true);
    const afterInsert = cloneSequence(h.store.getState().sequence);
    assert.equal(afterInsert.steps.length, 6);
    assert.deepEqual(afterInsert.steps[0], original.steps[0]);
    assert.deepEqual(afterInsert.steps[5], original.steps[1]);
    const generated = afterInsert.steps.slice(1, 5);
    assert.deepEqual(
      generated.map((step) => step.motors[0].frequency_hz),
      [60, 70, 60, 70],
    );
    for (const step of generated) {
      assert.equal(step.duration_ms, 50);
      assert.equal(step.motors[0].waveform, WAVEFORM.TRIANGLE);
      assert.equal(step.motors[0].amplitude_pct, 9);
      assert.equal(step.motors[0].phase_deg, 45);
      assert.equal(step.motors[0].ramp_ms, 150);
      assert.deepEqual(step.motors[1], {
        waveform: WAVEFORM.OFF,
        frequency_hz: 0,
        amplitude_pct: 0,
        phase_deg: 0,
        ramp_ms: 150,
      });
      assert.equal(step.motors[2].frequency_hz, step.motors[0].frequency_hz);
      assert.equal(step.motors[2].waveform, WAVEFORM.TRIANGLE);
    }
    assert.equal(validateSequence(afterInsert, LIMITS).valid, true);

    const resultBar = h.elements.get('sequence-pattern-result');
    assert.equal(resultBar.hidden, false);
    assert.match(
      h.elements.get('sequence-pattern-result-text').textContent,
      /Inserted 4 pattern step\(s\) at steps 2–5/,
    );
    assert.equal(h.elements.get('sequence-pattern-remove-button').hidden, false);
    assert.equal(h.elements.get('sequence-pattern-undo-button').hidden, false);
    assert.equal(h.elements.get('sequence-pattern-result-actions').hidden, false);

    // Remove restores the original sequence; undo restores the post-insert one.
    h.elements.get('sequence-pattern-remove-button').dispatch('click');
    assert.deepEqual(h.store.getState().sequence, original);
    assert.match(
      h.elements.get('sequence-pattern-result-text').textContent,
      /Removed 4 inserted pattern step\(s\) from steps 2–5/,
    );
    assert.equal(h.elements.get('sequence-pattern-remove-button').hidden, true);
    assert.equal(h.elements.get('sequence-pattern-undo-button').hidden, false);

    h.elements.get('sequence-pattern-undo-button').dispatch('click');
    assert.deepEqual(h.store.getState().sequence, afterInsert);
    assert.match(
      h.elements.get('sequence-pattern-result-text').textContent,
      /Undid the last pattern edit/,
    );
    assert.equal(h.elements.get('sequence-pattern-result-actions').hidden, true);
    assert.equal(h.elements.get('sequence-pattern-undo-button').hidden, true);

    // Insert again then undo the insert itself.
    h.elements.get('sequence-generate-pattern-button').dispatch('click');
    assert.equal(h.elements.get('sequence-pattern-position').value, '6');
    h.elements.get('sequence-pattern-insert-button').dispatch('click');
    assert.equal(h.store.getState().sequence.steps.length, 10);
    h.elements.get('sequence-pattern-undo-button').dispatch('click');
    assert.deepEqual(h.store.getState().sequence, afterInsert);

    // Later structural/value/loop edits clear the stale result bar and undo snapshot.
    h.elements.get('sequence-generate-pattern-button').dispatch('click');
    h.elements.get('sequence-pattern-insert-button').dispatch('click');
    assert.equal(h.elements.get('sequence-pattern-result').hidden, false);
    const node = h.editor.getStepNodes()[0];
    node.duration.value = '777';
    node.duration.dispatch('change');
    assert.equal(h.store.getState().sequence.steps[0].duration_ms, 777);
    assert.equal(h.elements.get('sequence-pattern-result').hidden, true);
    assert.equal(h.elements.get('sequence-pattern-result-text').textContent, '');
    assert.equal(h.editor.undoPatternEdit(), null);

    h.elements.get('sequence-generate-pattern-button').dispatch('click');
    h.elements.get('sequence-pattern-insert-button').dispatch('click');
    assert.equal(h.elements.get('sequence-pattern-result').hidden, false);
    h.elements.get('sequence-loop-mode').value = String(LOOP_MODE.FOREVER);
    h.elements.get('sequence-loop-mode').dispatch('change');
    assert.equal(h.store.getState().sequence.loop_mode, LOOP_MODE.FOREVER);
    assert.equal(h.elements.get('sequence-pattern-result').hidden, true);
    assert.equal(h.editor.undoPatternEdit(), null);
  } finally {
    h.unsubscribe();
  }
});

test('pattern dialog inserts custom ping and swell templates with shared motor fields', () => {
  const h = makePatternEditorHarness();
  try {
    h.elements.get('sequence-generate-pattern-button').dispatch('click');
    setInput(h, 'sequence-pattern-template', PATTERN_KIND.PING);
    setInput(h, 'sequence-pattern-ping-frequency-hz', '75', 'input');
    setInput(h, 'sequence-pattern-ping-on-ms', '60', 'input');
    setInput(h, 'sequence-pattern-ping-off-ms', '140', 'input');
    setInput(h, 'sequence-pattern-ping-cycles', '3', 'input');
    setInput(h, 'sequence-pattern-waveform', String(WAVEFORM.PULSE));
    setInput(h, 'sequence-pattern-amplitude', '12', 'input');
    setInput(h, 'sequence-pattern-phase', '90', 'input');
    setInput(h, 'sequence-pattern-ramp', '80', 'input');
    h.elements.get('sequence-pattern-insert-button').dispatch('click');
    let sequence = h.store.getState().sequence;
    assert.equal(sequence.steps.length, 6);
    for (let index = 0; index < 6; index += 1) {
      const step = sequence.steps[index];
      if (index % 2 === 0) {
        assert.equal(step.duration_ms, 60);
        assert.equal(step.motors[0].waveform, WAVEFORM.PULSE);
        assert.equal(step.motors[0].frequency_hz, 75);
        assert.equal(step.motors[0].amplitude_pct, 12);
        assert.equal(step.motors[0].phase_deg, 90);
        assert.equal(step.motors[0].ramp_ms, 80);
      } else {
        assert.equal(step.duration_ms, 140);
        for (const motor of step.motors) {
          assert.equal(motor.waveform, WAVEFORM.OFF);
          assert.equal(motor.frequency_hz, 0);
          assert.equal(motor.amplitude_pct, 0);
          assert.equal(motor.ramp_ms, 80);
        }
      }
    }
    assert.equal(validateSequence(sequence, LIMITS).valid, true);

    // Remove the ping steps, then insert a swell with swapped/clamped amplitudes.
    h.elements.get('sequence-pattern-remove-button').dispatch('click');
    assert.equal(h.store.getState().sequence.steps.length, 0);
    h.elements.get('sequence-pattern-undo-button').dispatch('click');
    h.store.setState({ sequence: createInitialSequence() });
    h.elements.get('sequence-generate-pattern-button').dispatch('click');
    setInput(h, 'sequence-pattern-template', PATTERN_KIND.SWELL);
    setInput(h, 'sequence-pattern-swell-freq-low-hz', '50', 'input');
    setInput(h, 'sequence-pattern-swell-freq-high-hz', '120', 'input');
    setInput(h, 'sequence-pattern-swell-up-ms', '300', 'input');
    setInput(h, 'sequence-pattern-swell-down-ms', '300', 'input');
    setInput(h, 'sequence-pattern-swell-steps-up', '3', 'input');
    setInput(h, 'sequence-pattern-swell-steps-down', '3', 'input');
    setInput(h, 'sequence-pattern-swell-amp-min', '80', 'input');
    setInput(h, 'sequence-pattern-swell-amp-max', '20', 'input');
    assert.match(h.elements.get('sequence-pattern-warnings').textContent, /swapped/);
    h.elements.get('sequence-pattern-insert-button').dispatch('click');
    sequence = h.store.getState().sequence;
    assert.equal(sequence.steps.length, 6);
    assert.deepEqual(
      sequence.steps.map((step) => step.motors[0].amplitude_pct),
      [20, 50, 80, 60, 40, 20],
    );
    assert.deepEqual(
      sequence.steps.map((step) => step.motors[0].frequency_hz),
      [50, 85, 120, 97, 73, 50],
    );
    assert.equal(validateSequence(sequence, LIMITS).valid, true);
  } finally {
    h.unsubscribe();
  }
});

test('pattern dialog clamps >250 Hz inputs visibly to the UI ceiling', () => {
  const h = makePatternEditorHarness();
  try {
    h.elements.get('sequence-generate-pattern-button').dispatch('click');
    setInput(h, 'sequence-pattern-tone-a-hz', '1000', 'input');
    setInput(h, 'sequence-pattern-tone-b-hz', '10', 'input');
    setInput(h, 'sequence-pattern-two-tone-steps', '2', 'input');
    const preview = h.editor.getPatternPreview();
    assert.deepEqual(preview.frequencies, [250, 20]);
    const warnings = h.elements.get('sequence-pattern-warnings').textContent;
    assert.match(warnings, /Tone A frequency clamped from 1000 Hz to 250 Hz \(allowed 20–250 Hz\)/);
    assert.match(warnings, /Tone B frequency clamped from 10 Hz to 20 Hz \(allowed 20–250 Hz\)/);
    assert.match(h.elements.get('sequence-pattern-summary').textContent, /250\/20 Hz alternating/);
    h.elements.get('sequence-pattern-insert-button').dispatch('click');
    const sequence = h.store.getState().sequence;
    assert.deepEqual(
      sequence.steps.map((step) => step.motors[0].frequency_hz),
      [250, 20],
    );
    assert.equal(validateSequence(sequence, LIMITS).valid, true);
  } finally {
    h.unsubscribe();
  }
});

test('pattern dialog prevents overflow into near-full/full sequences atomically', () => {
  const h = makePatternEditorHarness();
  try {
    h.store.setState({ sequence: makeSequence(126) });
    h.elements.get('sequence-generate-pattern-button').dispatch('click');
    const message = h.elements.get('sequence-pattern-message');
    assert.match(
      message.textContent,
      /Cannot insert 20 pattern step\(s\): the sequence has 126 of 128 steps \(2 free\)/,
    );
    assert.match(message.textContent, /nothing will be inserted/);
    assert.equal(h.elements.get('sequence-pattern-insert-button').disabled, true);
    const before = cloneSequence(h.store.getState().sequence);
    assert.equal(h.editor.insertCurrentPattern(), null);
    assert.deepEqual(h.store.getState().sequence, before);
    assert.equal(h.store.getState().sequence.steps.length, 126);

    // Reduce to the free capacity: insertion succeeds to exactly 128.
    setInput(h, 'sequence-pattern-two-tone-steps', '2');
    assert.equal(message.textContent, '');
    assert.equal(h.elements.get('sequence-pattern-insert-button').disabled, false);
    h.elements.get('sequence-pattern-insert-button').dispatch('click');
    assert.equal(h.store.getState().sequence.steps.length, 128);
    assert.match(
      h.elements.get('sequence-pattern-result-text').textContent,
      /Inserted 2 pattern step\(s\)/,
    );
    assert.equal(validateSequence(h.store.getState().sequence, LIMITS).valid, true);

    // Completely full sequence reports zero free slots and stays disabled for all templates.
    h.store.setState({ sequence: makeSequence(128) });
    h.elements.get('sequence-generate-pattern-button').dispatch('click');
    assert.match(
      h.elements.get('sequence-pattern-message').textContent,
      /the sequence has 128 of 128 steps \(0 free\)/,
    );
    assert.equal(h.elements.get('sequence-pattern-insert-button').disabled, true);
    setInput(h, 'sequence-pattern-template', PATTERN_KIND.PING);
    setInput(h, 'sequence-pattern-ping-cycles', '1', 'input');
    assert.equal(h.elements.get('sequence-pattern-insert-button').disabled, true);
    assert.match(
      h.elements.get('sequence-pattern-message').textContent,
      /Cannot insert 2 pattern step\(s\)/,
    );
  } finally {
    h.unsubscribe();
  }
});

test('pattern dialog reports invalid numeric input and missing motor selection clearly', () => {
  const h = makePatternEditorHarness();
  try {
    h.elements.get('sequence-generate-pattern-button').dispatch('click');
    const toneA = h.elements.get('sequence-pattern-tone-a-hz');
    toneA.value = '';
    toneA.dispatch('input');
    assert.match(
      h.elements.get('sequence-pattern-message').textContent,
      /Tone A frequency must be a number/,
    );
    assert.equal(h.elements.get('sequence-pattern-insert-button').disabled, true);
    assert.equal(h.elements.get('sequence-pattern-preview-list').children.length, 0);
    assert.equal(h.editor.insertCurrentPattern(), null);

    toneA.value = '60';
    toneA.dispatch('input');
    assert.equal(h.elements.get('sequence-pattern-message').textContent, '');
    assert.equal(h.elements.get('sequence-pattern-insert-button').disabled, false);
    assert.ok(h.elements.get('sequence-pattern-preview-list').children.length > 0);

    h.elements.get('sequence-pattern-motor-1').checked = false;
    h.elements.get('sequence-pattern-motor-2').checked = false;
    h.elements.get('sequence-pattern-motor-3').checked = false;
    h.elements.get('sequence-pattern-motor-3').dispatch('change');
    assert.match(
      h.elements.get('sequence-pattern-message').textContent,
      /Select at least one motor/,
    );
    assert.equal(h.elements.get('sequence-pattern-insert-button').disabled, true);

    h.elements.get('sequence-pattern-motor-1').checked = true;
    h.elements.get('sequence-pattern-motor-1').dispatch('change');
    assert.equal(h.elements.get('sequence-pattern-insert-button').disabled, false);
    setInput(h, 'sequence-pattern-template', PATTERN_KIND.SWELL);
    setInput(h, 'sequence-pattern-swell-amp-min', 'abc', 'input');
    assert.match(
      h.elements.get('sequence-pattern-message').textContent,
      /Minimum amplitude must be a number/,
    );
    assert.equal(h.editor.getPatternPreview(), null);
  } finally {
    h.unsubscribe();
  }
});
