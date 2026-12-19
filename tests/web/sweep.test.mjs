import test from 'node:test';
import assert from 'node:assert/strict';

import * as p from '../../web/js/protocol.js';
import {
  SWEEP_DEFAULTS,
  SWEEP_PROGRESSION,
  SWEEP_TIMING_MODE,
  SweepValidationError,
  computeSweepFrequencies,
  createDefaultSweepConfig,
  distributeDurations,
  generateSweep,
  insertSweepSteps,
  linearFrequencyHz,
  logarithmicFrequencyHz,
  removeSweepSteps,
  resolveSweepLimits,
  sweepFrequencyRaw,
} from '../../web/js/sweep-generator.js';
import {
  SequenceValidationError,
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
import {
  createIdleUploadState,
  planSequenceUpload,
  uploadSequenceToDevice,
} from '../../web/js/sequence-device.js';
import { mountSequenceEditor } from '../../web/js/sequence-editor.js';
import { createStore } from '../../web/js/store.js';
import { UI_FREQ_MAX_HZ, createInitialMotors } from '../../web/js/motor-controls.js';
import { FakeElement, createFakeSequenceTemplate } from './fake-dom.mjs';

const { LOOP_MODE, WAVEFORM, OPCODE } = p;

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

// ---------------------------------------------------------------------------
// Pure generator math
// ---------------------------------------------------------------------------

test('linear sweep frequencies follow the formula with exact rounded endpoints', () => {
  const asc = generateSweep(
    {
      ...createDefaultSweepConfig(),
      progression: 'linear',
      start_hz: 50,
      end_hz: 250,
      step_count: 5,
      total_duration_ms: 1000,
    },
    LIMITS,
  );
  assert.deepEqual(asc.frequencies, [50, 100, 150, 200, 250]);
  assert.deepEqual(
    asc.frequencies.map((_, i) =>
      sweepFrequencyRaw(50, 250, i, 5, SWEEP_PROGRESSION.LINEAR),
    ),
    [50, 100, 150, 200, 250],
  );

  const rounded = generateSweep(
    {
      ...createDefaultSweepConfig(),
      start_hz: 20,
      end_hz: 250,
      step_count: 4,
      total_duration_ms: 4000,
      progression: 'linear',
    },
    LIMITS,
  );
  assert.deepEqual(rounded.frequencies, [20, 97, 173, 250]);
  assert.equal(rounded.frequencies[0], 20, 'first endpoint exact');
  assert.equal(rounded.frequencies.at(-1), 250, 'last endpoint exact');

  const descending = generateSweep(
    {
      ...createDefaultSweepConfig(),
      start_hz: 250,
      end_hz: 20,
      step_count: 4,
      total_duration_ms: 4000,
    },
    LIMITS,
  );
  assert.deepEqual(descending.frequencies, [250, 173, 97, 20]);

  const oneStep = generateSweep(
    {
      ...createDefaultSweepConfig(),
      start_hz: 120,
      end_hz: 250,
      step_count: 1,
      total_duration_ms: 250,
    },
    LIMITS,
  );
  assert.deepEqual(oneStep.frequencies, [120], 'one-step sweep uses start Hz');
  assert.equal(oneStep.steps[0].duration_ms, 250);
});

test('logarithmic sweep frequencies follow the geometric formula with exact endpoints', () => {
  const start = 20;
  const end = 250;
  const count = 4;
  assert.equal(linearFrequencyHz(0, 100, 0.5), 50);
  assert.equal(logarithmicFrequencyHz(100, 400, 0.5), 200);
  assert.throws(
    () => logarithmicFrequencyHz(0, 100, 0.5),
    (err) => err instanceof SweepValidationError && /positive/i.test(err.message),
  );

  const log = generateSweep(
    {
      ...createDefaultSweepConfig(),
      progression: 'log',
      start_hz: start,
      end_hz: end,
      step_count: count,
      total_duration_ms: 2000,
    },
    LIMITS,
  );
  const expected = [0, 1, 2, 3].map((i) => {
    if (i === 0) return start;
    if (i === count - 1) return end;
    return Math.round(start * Math.pow(end / start, i / (count - 1)));
  });
  assert.deepEqual(expected, [20, 46, 108, 250]);
  assert.deepEqual(log.frequencies, expected);
  // Geometric progression: adjacent log-frequency ratios are constant.
  const ratios = log.frequencies
    .slice(1)
    .map((f, i) => {
      const exactPrev = logarithmicFrequencyHz(start, end, i / (count - 1));
      const exactCur = logarithmicFrequencyHz(start, end, (i + 1) / (count - 1));
      return exactCur / exactPrev;
    });
  for (const ratio of ratios) assert.ok(Math.abs(ratio - ratios[0]) < 1e-9);

  const descending = generateSweep(
    {
      ...createDefaultSweepConfig(),
      progression: 'log',
      start_hz: 250,
      end_hz: 20,
      step_count: 3,
      total_duration_ms: 1500,
    },
    LIMITS,
  );
  assert.deepEqual(descending.frequencies, [250, 71, 20]);

  // start == end is a flat log sweep and does not divide by zero.
  const flat = computeSweepFrequencies({
    start_hz: 250,
    end_hz: 250,
    step_count: 3,
    progression: 'log',
  });
  assert.deepEqual(flat, [250, 250, 250]);
});

test('computeSweepFrequencies enforces the 20/250 boundaries and lower reported max', () => {
  assert.deepEqual(
    computeSweepFrequencies({ start_hz: 20, end_hz: 250, step_count: 2, progression: 'linear' }),
    [20, 250],
  );
  assert.deepEqual(
    computeSweepFrequencies({ start_hz: 20, end_hz: 1000, step_count: 2, progression: 'linear' }),
    [20, 250],
  );
  assert.deepEqual(
    computeSweepFrequencies({ start_hz: 251, end_hz: 1000, step_count: 2, progression: 'linear' }),
    [250, 250],
  );
  assert.deepEqual(
    computeSweepFrequencies({ start_hz: 10, end_hz: 1000, step_count: 2, progression: 'linear' }),
    [20, 250],
  );
  assert.deepEqual(
    computeSweepFrequencies({
      start_hz: 20,
      end_hz: 1000,
      step_count: 2,
      progression: 'linear',
      frequency_max_hz: 180,
    }),
    [20, 180],
  );
  assert.deepEqual(
    computeSweepFrequencies({ start_hz: 251, end_hz: 1000, step_count: 1, progression: 'log' }),
    [250],
  );
});

test('frequencies clamp to the 250 Hz UI tactile ceiling, device limits and report warnings', () => {
  const limits = {
    ...LIMITS,
    frequency_min_hz: 30,
    frequency_max_hz: 800,
  };
  const result = generateSweep(
    {
      ...createDefaultSweepConfig(),
      progression: 'log',
      start_hz: -10,
      end_hz: 5000,
      step_count: 5,
      total_duration_ms: 2500,
    },
    limits,
  );
  assert.equal(result.config.start_hz, 30);
  assert.equal(result.config.end_hz, 250);
  assert.equal(result.frequencies[0], 30);
  assert.equal(result.frequencies.at(-1), 250);
  for (const frequency of result.frequencies) {
    assert.ok(frequency >= 30 && frequency <= 250);
  }
  // Log sweep stays positive even when the raw start was <= 0.
  assert.ok(result.frequencies.every((f) => f > 0));
  assert.ok(result.warnings.some((w) => /Start frequency clamped/.test(w)));
  assert.ok(result.warnings.some((w) => /End frequency clamped/.test(w)));
  assert.ok(result.warnings.some((w) => /allowed 30–250 Hz/.test(w)));
  for (const step of result.steps) {
    for (const motor of step.motors) {
      if (motor.frequency_hz !== 0) {
        assert.ok(motor.frequency_hz >= 30 && motor.frequency_hz <= 250);
      }
    }
  }

  // A device reporting a lower max is honoured.
  const lower = generateSweep(
    {
      ...createDefaultSweepConfig(),
      start_hz: 20,
      end_hz: 300,
      step_count: 3,
      total_duration_ms: 300,
    },
    { ...LIMITS, frequency_max_hz: 180 },
  );
  assert.equal(lower.config.end_hz, 180);
  assert.ok(lower.frequencies.every((f) => f >= 20 && f <= 180));
  assert.ok(lower.warnings.some((w) => /allowed 20–180 Hz/.test(w)));
});

test('exact step count and total duration use documented remainder rounding', () => {
  assert.deepEqual(distributeDurations(1000, 3), [334, 333, 333]);
  assert.deepEqual(distributeDurations(10, 4), [3, 3, 2, 2]);

  const countMode = generateSweep(
    {
      ...createDefaultSweepConfig(),
      start_hz: 100,
      end_hz: 200,
      step_count: 3,
      total_duration_ms: 1000,
      timing_mode: 'count',
    },
    LIMITS,
  );
  assert.equal(countMode.steps.length, 3);
  assert.deepEqual(
    countMode.steps.map((step) => step.duration_ms),
    [334, 333, 333],
  );
  assert.equal(countMode.sweepDurationMs, 1000);
  assert.equal(countMode.totalDurationMs, 1000);
  assert.equal(
    countMode.steps.reduce((sum, step) => sum + step.duration_ms, 0),
    1000,
  );

  // Duration mode uses ceil(total / step_duration), keeps the requested
  // duration on every step except the last, and puts the remainder last.
  const durationMode = generateSweep(
    {
      ...createDefaultSweepConfig(),
      start_hz: 100,
      end_hz: 200,
      timing_mode: 'duration',
      step_duration_ms: 300,
      total_duration_ms: 1000,
    },
    LIMITS,
  );
  assert.equal(durationMode.sweepStepCount, 4);
  assert.deepEqual(
    durationMode.steps.map((step) => step.duration_ms),
    [300, 300, 300, 100],
  );
  assert.equal(durationMode.sweepDurationMs, 1000);

  const shortTail = generateSweep(
    {
      ...createDefaultSweepConfig(),
      timing_mode: 'duration',
      step_duration_ms: 1000,
      total_duration_ms: 1400,
    },
    LIMITS,
  );
  assert.equal(shortTail.sweepStepCount, 2);
  assert.deepEqual(
    shortTail.steps.map((step) => step.duration_ms),
    [1000, 400],
  );
  assert.equal(shortTail.sweepDurationMs, 1400);

  const cappedDuration = generateSweep(
    {
      ...createDefaultSweepConfig(),
      timing_mode: 'duration',
      step_duration_ms: 1000,
      total_duration_ms: 200000,
    },
    LIMITS,
  );
  assert.equal(cappedDuration.sweepStepCount, 128);
  assert.equal(cappedDuration.sweepDurationMs, 128000);
  assert.ok(cappedDuration.steps.every((step) => step.duration_ms === 1000));
  assert.ok(cappedDuration.warnings.some((w) => /Step count clamped from 200 to 128/.test(w)));
  assert.ok(cappedDuration.warnings.some((w) => /Total duration clamped/.test(w)));

  const exactDurationMode = generateSweep(
    {
      ...createDefaultSweepConfig(),
      start_hz: 100,
      end_hz: 200,
      timing_mode: 'duration',
      step_duration_ms: 250,
      total_duration_ms: 2000,
    },
    LIMITS,
  );
  assert.equal(exactDurationMode.sweepStepCount, 8);
  assert.ok(exactDurationMode.steps.every((step) => step.duration_ms === 250));
  assert.equal(exactDurationMode.totalDurationMs, 2000);
});

test('step count, durations, hold and motor fields clamp with warnings', () => {
  // Count clamped to the 128-step cap and to a custom device max_steps.
  const capped = generateSweep(
    {
      ...createDefaultSweepConfig(),
      step_count: 500,
      total_duration_ms: 128 * 200,
    },
    LIMITS,
  );
  assert.equal(capped.sweepStepCount, 128);
  assert.equal(capped.steps.length, 128);
  assert.equal(capped.sweepDurationMs, 128 * 200);
  assert.ok(capped.warnings.some((w) => /Step count clamped from 500 to 128/.test(w)));

  // A hold reserves one slot: a 128-step request + hold clamps the sweep to
  // 127 steps so the generated total never exceeds the 128-step cap.
  const cappedWithHold = generateSweep(
    {
      ...createDefaultSweepConfig(),
      step_count: 128,
      total_duration_ms: 127 * 200,
      hold_ms: 1000,
    },
    LIMITS,
  );
  assert.equal(cappedWithHold.sweepStepCount, 127);
  assert.equal(cappedWithHold.holdStepCount, 1);
  assert.equal(cappedWithHold.stepCount, 128);
  assert.equal(cappedWithHold.steps.length, 128);
  assert.equal(cappedWithHold.steps[127].duration_ms, 1000);
  assert.ok(
    cappedWithHold.warnings.some((w) => /Step count clamped from 128 to 127/.test(w)),
  );
  assert.equal(
    insertSweepSteps(createInitialSequence(), cappedWithHold, 0, LIMITS).steps.length,
    128,
  );

  const oneSlotHold = generateSweep(
    {
      ...createDefaultSweepConfig(),
      step_count: 1,
      total_duration_ms: 100,
      hold_ms: 500,
    },
    { ...LIMITS, max_steps: 1 },
  );
  assert.equal(oneSlotHold.sweepStepCount, 1);
  assert.equal(oneSlotHold.holdStepCount, 0);
  assert.equal(oneSlotHold.steps.length, 1);
  assert.ok(oneSlotHold.warnings.some((w) => /Hold step omitted/.test(w)));

  const customCap = generateSweep(
    {
      ...createDefaultSweepConfig(),
      step_count: 10,
      total_duration_ms: 1000,
    },
    { ...LIMITS, max_steps: 4 },
  );
  assert.equal(customCap.sweepStepCount, 4);
  assert.equal(customCap.steps.length, 4);
  assert.equal(customCap.sweepDurationMs, 1000);

  // Total duration clamps to count * 1 ms and count * 65535 ms.
  const tooShort = generateSweep(
    {
      ...createDefaultSweepConfig(),
      step_count: 5,
      total_duration_ms: 2,
    },
    LIMITS,
  );
  assert.equal(tooShort.sweepDurationMs, 5);
  assert.deepEqual(tooShort.steps.map((s) => s.duration_ms), [1, 1, 1, 1, 1]);
  assert.ok(tooShort.warnings.some((w) => /Total duration clamped/.test(w)));

  const tooLong = generateSweep(
    {
      ...createDefaultSweepConfig(),
      step_count: 1,
      total_duration_ms: 999999,
    },
    LIMITS,
  );
  assert.equal(tooLong.sweepDurationMs, 65535);
  assert.equal(tooLong.steps[0].duration_ms, 65535);
  assert.ok(tooLong.warnings.some((w) => /Total duration clamped/.test(w)));

  // Timing mode clamp warnings: step duration min and derived count cap.
  const durationClamp = generateSweep(
    {
      ...createDefaultSweepConfig(),
      timing_mode: 'duration',
      step_duration_ms: 0,
      total_duration_ms: 10,
    },
    LIMITS,
  );
  assert.equal(durationClamp.sweepStepCount, 10);
  assert.ok(
    durationClamp.warnings.some((w) => /Step duration clamped from 0 ms to 1 ms/.test(w)),
  );

  // Optional hold appends exactly one extra step at the end frequency.
  const held = generateSweep(
    {
      ...createDefaultSweepConfig(),
      start_hz: 100,
      end_hz: 250,
      step_count: 3,
      total_duration_ms: 3000,
      hold_ms: 1500,
    },
    LIMITS,
  );
  assert.equal(held.sweepStepCount, 3);
  assert.equal(held.holdStepCount, 1);
  assert.equal(held.stepCount, 4);
  assert.equal(held.holdDurationMs, 1500);
  assert.equal(held.holdFrequencyHz, 250);
  assert.equal(held.sweepDurationMs, 3000);
  assert.equal(held.totalDurationMs, 4500);
  assert.equal(held.steps[3].duration_ms, 1500);
  assert.equal(held.steps[3].motors[0].frequency_hz, 250);
  assert.equal(held.frequencies.length, 3);

  const heldTooLong = generateSweep(
    {
      ...createDefaultSweepConfig(),
      hold_ms: 999999,
      step_count: 1,
      total_duration_ms: 100,
    },
    LIMITS,
  );
  assert.equal(heldTooLong.holdDurationMs, 65535);
  assert.ok(heldTooLong.warnings.some((w) => /Hold duration clamped/.test(w)));

  const noHold = generateSweep(
    { ...createDefaultSweepConfig(), hold_ms: 0, step_count: 2, total_duration_ms: 200 },
    LIMITS,
  );
  assert.equal(noHold.holdStepCount, 0);
  assert.equal(noHold.holdFrequencyHz, null);
  assert.equal(noHold.steps.length, 2);

  // Amplitude, phase, ramp and waveform validation/warnings.
  const clampedFields = generateSweep(
    {
      ...createDefaultSweepConfig(),
      motors: [true, false, true],
      waveform: WAVEFORM.TRIANGLE,
      start_hz: 100,
      end_hz: 200,
      step_count: 2,
      total_duration_ms: 400,
      amplitude_pct: 150,
      phase_deg: 400,
      ramp_ms: 9000,
      hold_ms: 100,
    },
    { ...LIMITS, ramp_max_ms: 2000 },
  );
  assert.equal(clampedFields.config.amplitude_pct, 100);
  assert.equal(clampedFields.config.phase_deg, 360);
  assert.equal(clampedFields.config.ramp_ms, 2000);
  assert.ok(clampedFields.warnings.some((w) => /Amplitude clamped/.test(w)));
  assert.ok(clampedFields.warnings.some((w) => /Phase clamped/.test(w)));
  assert.ok(clampedFields.warnings.some((w) => /Ramp clamped/.test(w)));

  // Phase 360 is normalised to 0 by the protocol step schema.
  for (const step of clampedFields.steps) {
    assert.equal(step.motors[0].phase_deg, 0);
    assert.equal(step.motors[0].waveform, WAVEFORM.TRIANGLE);
    assert.equal(step.motors[0].amplitude_pct, 100);
    assert.equal(step.motors[0].ramp_ms, 2000);
  }

  // Amplitude above the reported ceiling is preserved but warned about.
  const overCeiling = generateSweep(
    { ...createDefaultSweepConfig(), amplitude_pct: 50, step_count: 1, total_duration_ms: 100 },
    LIMITS,
  );
  assert.equal(overCeiling.steps[0].motors[0].amplitude_pct, 50);
  assert.ok(overCeiling.warnings.some((w) => /ceiling/.test(w)));
});

test('per-motor selection sweeps selected motors together and writes others Off', () => {
  const result = generateSweep(
    {
      ...createDefaultSweepConfig(),
      motors: [true, false, true],
      waveform: WAVEFORM.PULSE,
      progression: 'linear',
      start_hz: 50,
      end_hz: 250,
      step_count: 3,
      total_duration_ms: 900,
      amplitude_pct: 7,
      phase_deg: 90,
      ramp_ms: 250,
      hold_ms: 200,
    },
    LIMITS,
  );
  assert.equal(result.steps.length, 4);
  for (let index = 0; index < result.steps.length; index += 1) {
    const step = result.steps[index];
    const expectedFrequency = index < 3 ? result.frequencies[index] : 250;
    for (const [motorIndex, motor] of step.motors.entries()) {
      if (motorIndex === 1) {
        assert.deepEqual(motor, {
          waveform: WAVEFORM.OFF,
          frequency_hz: 0,
          amplitude_pct: 0,
          phase_deg: 0,
          ramp_ms: 250,
        });
      } else {
        assert.equal(motor.waveform, WAVEFORM.PULSE);
        assert.equal(motor.frequency_hz, expectedFrequency);
        assert.equal(motor.amplitude_pct, 7);
        assert.equal(motor.phase_deg, 90);
        assert.equal(motor.ramp_ms, 250);
      }
    }
  }
  assert.deepEqual(result.frequencies, [50, 150, 250]);

  // All motors selected drives every motor with the same frequency.
  const all = generateSweep(
    { ...createDefaultSweepConfig(), step_count: 2, total_duration_ms: 200 },
    LIMITS,
  );
  for (const step of all.steps) {
    assert.deepEqual(
      step.motors.map((motor) => motor.frequency_hz),
      [step.motors[0].frequency_hz, step.motors[0].frequency_hz, step.motors[0].frequency_hz],
    );
    assert.ok(step.motors.every((motor) => motor.waveform === WAVEFORM.SINE));
  }

  assert.throws(
    () =>
      generateSweep(
        { ...createDefaultSweepConfig(), motors: [false, false, false] },
        LIMITS,
      ),
    (err) => err instanceof SweepValidationError && /at least one motor/i.test(err.message),
  );
  assert.throws(
    () =>
      generateSweep({ ...createDefaultSweepConfig(), motors: [true, false] }, LIMITS),
    (err) => err instanceof SweepValidationError && /motors/i.test(err.message),
  );
});

test('malformed sweep config throws clear SweepValidationError values', () => {
  const badConfigs = [
    [{ ...createDefaultSweepConfig(), start_hz: '' }, /Start frequency must be a number/],
    [{ ...createDefaultSweepConfig(), end_hz: 'abc' }, /End frequency must be a number/],
    [{ ...createDefaultSweepConfig(), total_duration_ms: 'x' }, /Total sweep duration must be a number/],
    [{ ...createDefaultSweepConfig(), step_count: '-5x' }, /Step count must be a number/],
    [{ ...createDefaultSweepConfig(), progression: 'bogus' }, /Progression must be/],
    [{ ...createDefaultSweepConfig(), timing_mode: 'bogus' }, /Timing basis must be/],
    [{ ...createDefaultSweepConfig(), waveform: 0 }, /Waveform must be/],
    [{ ...createDefaultSweepConfig(), waveform: 9 }, /Waveform must be/],
  ];
  for (const [config, pattern] of badConfigs) {
    assert.throws(
      () => generateSweep(config, LIMITS),
      (err) => {
        assert.ok(err instanceof SweepValidationError);
        assert.match(err.message, pattern);
        return true;
      },
    );
  }
  const defaults = createDefaultSweepConfig({ motors: [false, true, false] });
  assert.deepEqual(defaults.motors, [false, true, false]);
  assert.deepEqual(SWEEP_DEFAULTS.motors, [true, true, true]);
  assert.equal(resolveSweepLimits(null).frequency_min_hz, 20);
  assert.equal(resolveSweepLimits(null).frequency_max_hz, 250);
  assert.equal(UI_FREQ_MAX_HZ, 250);
  assert.equal(SWEEP_DEFAULTS.end_hz, 250);
  assert.equal(SWEEP_TIMING_MODE.STEP_DURATION, 'duration');
});

// ---------------------------------------------------------------------------
// Protocol validation and insertion/removal in editor state
// ---------------------------------------------------------------------------

test('generated sweep steps validate and round-trip through the protocol codec', () => {
  const variants = [
    { progression: 'linear', motors: [true, true, true], hold_ms: 0 },
    { progression: 'log', motors: [true, false, false], hold_ms: 750 },
    { progression: 'linear', motors: [false, true, true], start_hz: 1000, end_hz: 20 },
  ];
  for (const extra of variants) {
    const result = generateSweep(
      {
        ...createDefaultSweepConfig(),
        step_count: 7,
        total_duration_ms: 3500,
        ...extra,
      },
      LIMITS,
    );
    const sequence = {
      loop_mode: LOOP_MODE.ONCE,
      loop_count: 0,
      steps: result.steps,
    };
    const validation = validateSequence(sequence, LIMITS);
    assert.equal(validation.valid, true, JSON.stringify(validation.errors));
    assert.deepEqual(validation.normalized.steps, result.steps);
    assert.equal(
      parseSequenceJson(serializeSequenceJson(sequence, LIMITS), LIMITS).steps.length,
      result.steps.length,
    );
    for (const step of result.steps) {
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

test('a 128-step generated sweep validates and plans a legal chunked upload', async () => {
  const result = generateSweep(
    {
      ...createDefaultSweepConfig(),
      progression: 'log',
      start_hz: 20,
      end_hz: 1000,
      step_count: 200,
      total_duration_ms: 128 * 250,
    },
    LIMITS,
  );
  assert.equal(result.steps.length, 128);
  let sequence = createInitialSequence();
  sequence = insertSweepSteps(sequence, result, 0, LIMITS);
  assert.equal(sequence.steps.length, 128);
  assert.equal(validateSequence(sequence, LIMITS).valid, true);

  const plan = planSequenceUpload(sequence, LIMITS);
  assert.equal(plan.commands.length, 1 + 128 / 8 + 1);
  assert.equal(plan.commands[0].opcode, OPCODE.SEQ_CLEAR);
  assert.equal(plan.commands.at(-1).opcode, OPCODE.SEQ_COMMIT);
  const appendCommands = plan.commands.filter((c) => c.opcode === OPCODE.SEQ_APPEND);
  assert.equal(appendCommands.length, 16);
  for (const command of plan.commands) {
    const payload = p.encodeCommandPayload(command.opcode, command.args, {
      maxFrequencyHz: INFO.max_frequency_hz,
    });
    const frame = p.encodeFrame({
      type: p.FRAME_TYPE.COMMAND,
      seq: 7,
      payload,
    });
    assert.ok(frame.length <= p.MAX_FRAME_LEN);
    const decoded = p.decodeCommandFrame(frame, {
      maxFrequencyHz: INFO.max_frequency_hz,
    });
    assert.equal(decoded.opcode, command.opcode);
    const chunks = p.splitChunks(frame);
    assert.ok(chunks.every((chunk) => chunk.length <= p.ATT_SAFE_PAYLOAD));
  }

  // Generated steps flow through the pure upload flow unchanged.
  const sent = [];
  const uploadResult = await uploadSequenceToDevice(
    {
      loop_mode: LOOP_MODE.ONCE,
      loop_count: 0,
      steps: result.steps,
    },
    {
      limits: LIMITS,
      sendCommand: async (opcode, args) => {
        sent.push({ opcode, args });
      },
    },
  );
  assert.equal(uploadResult.stepCount, 128);
  assert.equal(sent[0].opcode, OPCODE.SEQ_CLEAR);
  assert.equal(sent.at(-1).opcode, OPCODE.SEQ_COMMIT);
  assert.equal(
    sent.filter((c) => c.opcode === OPCODE.SEQ_APPEND).reduce((n, c) => n + c.args.steps.length, 0),
    128,
  );
});

test('insertSweepSteps inserts at index 0/middle/end without mutating and preserves loop metadata', () => {
  const original = makeSequence(2, { loopMode: LOOP_MODE.REPEAT, loopCount: 4 });
  const snapshot = cloneSequence(original);
  const sweep = generateSweep(
    {
      ...createDefaultSweepConfig(),
      start_hz: 100,
      end_hz: 300,
      step_count: 3,
      total_duration_ms: 600,
    },
    LIMITS,
  );

  for (const [index, expectedOrder] of [
    [0, ['sweep', 'orig0', 'orig1']],
    [1, ['orig0', 'sweep', 'orig1']],
    [2, ['orig0', 'orig1', 'sweep']],
  ]) {
    const inserted = insertSweepSteps(original, sweep.steps, index, LIMITS);
    assert.notEqual(inserted, original);
    assert.deepEqual(original, snapshot, 'input sequence is not mutated');
    assert.equal(inserted.steps.length, 5);
    assert.equal(inserted.loop_mode, LOOP_MODE.REPEAT);
    assert.equal(inserted.loop_count, 4);
    const sweepStart = index;
    const sweepEnd = index + 3;
    assert.deepEqual(
      inserted.steps.slice(sweepStart, sweepEnd),
      sweep.steps,
    );
    assert.deepEqual(
      inserted.steps.slice(0, sweepStart).concat(inserted.steps.slice(sweepEnd)),
      original.steps,
    );
    assert.equal(expectedOrder.length, 3);
  }

  // Result objects are accepted as well as raw step arrays.
  const fromResult = insertSweepSteps(original, sweep, 1, LIMITS);
  assert.equal(fromResult.steps.length, 5);
  assert.deepEqual(fromResult.steps.slice(1, 4), sweep.steps);

  assert.throws(
    () => insertSweepSteps(original, sweep.steps, -1, LIMITS),
    (err) => err instanceof SweepValidationError && /Insert position/.test(err.message),
  );
  assert.throws(
    () => insertSweepSteps(original, sweep.steps, 3, LIMITS),
    (err) => err instanceof SweepValidationError && /Insert position/.test(err.message),
  );
  assert.throws(
    () => insertSweepSteps(original, [], 0, LIMITS),
    (err) => err instanceof SweepValidationError && /No sweep steps/.test(err.message),
  );
});

test('insertSweepSteps enforces the 128-step/max_steps cap with no partial insert', () => {
  const sweep = generateSweep(
    {
      ...createDefaultSweepConfig(),
      step_count: 3,
      total_duration_ms: 900,
    },
    LIMITS,
  );

  const at126 = makeSequence(126);
  const snapshot126 = cloneSequence(at126);
  assert.throws(
    () => insertSweepSteps(at126, sweep.steps, 0, LIMITS),
    (err) => {
      assert.ok(err instanceof SweepValidationError);
      assert.match(err.message, /Cannot insert 3 sweep step\(s\)/);
      assert.match(err.message, /126 of 128 steps \(2 free\)/);
      assert.match(err.message, /nothing was inserted/i);
      assert.equal(err.available, 2);
      assert.equal(err.needed, 3);
      assert.equal(err.maxSteps, 128);
      return true;
    },
  );
  assert.deepEqual(at126, snapshot126, 'failed insert leaves the sequence untouched');

  const twoStepSweep = generateSweep(
    { ...createDefaultSweepConfig(), step_count: 2, total_duration_ms: 400 },
    LIMITS,
  );
  const at128 = insertSweepSteps(at126, twoStepSweep.steps, 126, LIMITS);
  assert.equal(at128.steps.length, 128);
  assert.equal(validateSequence(at128, LIMITS).valid, true);

  assert.throws(
    () => insertSweepSteps(at128, twoStepSweep.steps.slice(0, 1), 0, LIMITS),
    (err) => err instanceof SweepValidationError && /0 free/.test(err.message),
  );

  // Custom device max_steps is respected too.
  const customLimits = { ...LIMITS, max_steps: 4 };
  const three = makeSequence(3);
  assert.throws(
    () => insertSweepSteps(three, twoStepSweep.steps, 0, customLimits),
    (err) => err instanceof SweepValidationError && /3 of 4 steps \(1 free\)/.test(err.message),
  );
});

test('insertSweepSteps rejects protocol/device-invalid steps and removeSweepSteps validates bounds', () => {
  const sequence = makeSequence(3);
  const snapshot = cloneSequence(sequence);
  const validStep = generateSweep(
    { ...createDefaultSweepConfig(), step_count: 1, total_duration_ms: 100 },
    LIMITS,
  ).steps[0];

  const lowFreqStep = {
    duration_ms: 100,
    motors: validStep.motors.map((motor, index) =>
      index === 0
        ? { ...motor, frequency_hz: 10 }
        : { ...motor },
    ),
  };
  assert.throws(
    () => insertSweepSteps(sequence, [lowFreqStep], 0, LIMITS),
    (err) => err instanceof SweepValidationError && /frequency_hz/.test(err.message),
  );

  for (const frequency of [251, 1000]) {
    const highFreqStep = {
      duration_ms: 100,
      motors: validStep.motors.map((motor, index) =>
        index === 0
          ? { ...motor, frequency_hz: frequency }
          : { ...motor },
      ),
    };
    assert.throws(
      () => insertSweepSteps(sequence, [highFreqStep], 0, LIMITS),
      (err) =>
        err instanceof SweepValidationError &&
        /frequency_hz/.test(err.message) &&
        /20\.\.250/.test(err.message),
    );
  }

  const tooLongRamp = {
    duration_ms: 100,
    motors: validStep.motors.map((motor) => ({ ...motor, ramp_ms: 3000 })),
  };
  assert.throws(
    () => insertSweepSteps(sequence, [tooLongRamp], 0, { ...LIMITS, ramp_max_ms: 2000 }),
    (err) => err instanceof SweepValidationError && /ramp/.test(err.message),
  );
  assert.deepEqual(sequence, snapshot);

  const removed = removeSweepSteps(sequence, 1, 2);
  assert.equal(removed.steps.length, 1);
  assert.deepEqual(removed.steps[0], sequence.steps[0]);
  assert.deepEqual(sequence, snapshot, 'remove does not mutate input');
  assert.throws(
    () => removeSweepSteps(sequence, 2, 2),
    (err) => err instanceof SweepValidationError && /Cannot remove/.test(err.message),
  );
  assert.throws(
    () => removeSweepSteps(sequence, -1, 1),
    (err) => err instanceof SweepValidationError && /Remove start index/.test(err.message),
  );
  assert.throws(
    () => removeSweepSteps(sequence, 0, 0),
    (err) => err instanceof SweepValidationError && /Remove count/.test(err.message),
  );
});

// ---------------------------------------------------------------------------
// Dialog preview, insertion, removal and undo in the mounted editor
// ---------------------------------------------------------------------------

function makeSweepEditorDocument() {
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
  el('sequence-sweep-result', 'div', { hidden: '' });
  el('sequence-sweep-result-text', 'p');
  el('sequence-sweep-result-actions', 'div');
  el('sequence-sweep-remove-button', 'button');
  el('sequence-sweep-undo-button', 'button');
  el('sequence-sweep-dialog', 'dialog', { hidden: '' });
  el('sequence-sweep-close-button', 'button');
  el('sequence-sweep-cancel-button', 'button');
  el('sequence-sweep-insert-button', 'button');
  el('sequence-sweep-motor-1', 'input', { type: 'checkbox', checked: '' });
  el('sequence-sweep-motor-2', 'input', { type: 'checkbox', checked: '' });
  el('sequence-sweep-motor-3', 'input', { type: 'checkbox', checked: '' });
  el('sequence-sweep-waveform', 'select', { value: '1' });
  el('sequence-sweep-progression', 'select', { value: 'linear' });
  el('sequence-sweep-timing-mode', 'select', { value: 'count' });
  el('sequence-sweep-start-hz', 'input', { type: 'number', value: '20' });
  el('sequence-sweep-end-hz', 'input', { type: 'number', value: '250' });
  el('sequence-sweep-total-duration', 'input', { type: 'number', value: '20000' });
  el('sequence-sweep-step-count', 'input', { type: 'number', value: '40' });
  el('sequence-sweep-step-duration', 'input', {
    type: 'number',
    value: '500',
    disabled: '',
  });
  el('sequence-sweep-amplitude', 'input', { type: 'number', value: '10' });
  el('sequence-sweep-phase', 'input', { type: 'number', value: '0' });
  el('sequence-sweep-ramp', 'input', { type: 'number', value: '50' });
  el('sequence-sweep-hold', 'input', { type: 'number', value: '0' });
  el('sequence-sweep-position', 'select', { value: '' });
  el('sequence-sweep-summary', 'p');
  el('sequence-sweep-warnings', 'p');
  el('sequence-sweep-preview-list', 'ol');
  el('sequence-sweep-message', 'p');
  el('sequence-sweep-amplitude-hint', 'p');
  const steps = el('sequence-steps', 'div');
  const template = createFakeSequenceTemplate();
  elements.set('sequence-step-template', template);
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
  return { doc, elements, steps, template };
}

function makeSweepEditorHarness() {
  const { doc, elements, steps } = makeSweepEditorDocument();
  const store = createStore({
    connection: 'disconnected',
    deviceInfo: null,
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

test('sweep dialog opens with defaults, previews frequencies/durations and click-only disables', () => {
  const h = makeSweepEditorHarness();
  try {
    const dialog = h.elements.get('sequence-sweep-dialog');
    assert.equal(dialog.hidden, true);
    assert.equal(h.elements.get('sequence-sweep-result').hidden, true);
    assert.equal(h.elements.get('sequence-generate-sweep-button').disabled, false);

    h.elements.get('sequence-generate-sweep-button').dispatch('click');
    assert.equal(dialog.hidden, false);
    assert.equal(dialog.open, true);
    assert.equal(h.elements.get('sequence-sweep-start-hz').min, '20');
    assert.equal(h.elements.get('sequence-sweep-start-hz').max, '250');
    assert.equal(h.elements.get('sequence-sweep-end-hz').min, '20');
    assert.equal(h.elements.get('sequence-sweep-end-hz').max, '250');
    const preview = h.editor.getSweepPreview();
    assert.equal(preview.sweepStepCount, 40);
    assert.equal(preview.totalDurationMs, 20000);
    assert.equal(preview.frequencies[0], 20);
    assert.equal(preview.frequencies.at(-1), 250);
    assert.match(h.elements.get('sequence-sweep-summary').textContent, /40 sweep step\(s\)/);
    assert.match(h.elements.get('sequence-sweep-summary').textContent, /20→250 Hz linear/);
    assert.match(h.elements.get('sequence-sweep-summary').textContent, /500 ms|20000 ms/);
    const list = h.elements.get('sequence-sweep-preview-list');
    assert.equal(list.children.length, 40);
    assert.equal(list.children[0].textContent, 'Step 1 — 20 Hz — 500 ms');
    assert.equal(list.children[39].textContent, 'Step 40 — 250 Hz — 500 ms');
    assert.equal(h.elements.get('sequence-sweep-insert-button').disabled, false);
    const position = h.elements.get('sequence-sweep-position');
    assert.equal(position.children.length, 1);
    assert.equal(position.value, '0');
    assert.match(position.children[0].textContent, /empty sequence/i);

    // Cancel and Close both hide the dialog without touching the sequence.
    h.elements.get('sequence-sweep-cancel-button').dispatch('click');
    assert.equal(dialog.hidden, true);
    assert.equal(h.store.getState().sequence.steps.length, 0);

    h.elements.get('sequence-generate-sweep-button').dispatch('click');
    assert.equal(dialog.hidden, false);
    h.elements.get('sequence-sweep-close-button').dispatch('click');
    assert.equal(dialog.hidden, true);

    // Uploading disables opening the dialog and inserting while it is open.
    h.store.setState({
      sequenceUpload: {
        ...createIdleUploadState(),
        active: true,
        phase: 'append',
        totalSteps: 1,
        totalCommands: 2,
      },
    });
    assert.equal(h.elements.get('sequence-generate-sweep-button').disabled, true);
    h.store.setState({ sequenceUpload: createIdleUploadState() });
    h.elements.get('sequence-generate-sweep-button').dispatch('click');
    assert.equal(dialog.hidden, false);
    h.store.setState({
      sequenceUpload: { ...createIdleUploadState(), active: true, phase: 'append' },
    });
    assert.equal(h.elements.get('sequence-sweep-insert-button').disabled, true);
    assert.match(h.elements.get('sequence-sweep-message').textContent, /upload/i);
    h.store.setState({ sequenceUpload: createIdleUploadState() });
    assert.equal(h.elements.get('sequence-sweep-insert-button').disabled, false);
  } finally {
    h.unsubscribe();
  }
});

test('sweep dialog previews custom linear/log/hold inputs and inserts at the chosen index', () => {
  const h = makeSweepEditorHarness();
  try {
    h.elements.get('sequence-add-step').dispatch('click');
    h.elements.get('sequence-add-step').dispatch('click');
    const original = cloneSequence(h.store.getState().sequence);
    assert.equal(original.steps.length, 2);

    h.elements.get('sequence-generate-sweep-button').dispatch('click');
    const position = h.elements.get('sequence-sweep-position');
    assert.equal(position.children.length, 3);
    assert.equal(position.children[0].textContent, 'Before step 1');
    assert.equal(position.children[1].textContent, 'Before step 2');
    assert.equal(position.children[2].textContent, 'At end (after step 2)');
    assert.equal(position.value, '2', 'defaults to inserting at the end');

    // Custom logarithmic sweep on motors 1 and 3 with a hold at the end.
    h.elements.get('sequence-sweep-motor-2').checked = false;
    h.elements.get('sequence-sweep-motor-2').dispatch('change');
    setInput(h, 'sequence-sweep-progression', 'log');
    setInput(h, 'sequence-sweep-waveform', String(WAVEFORM.TRIANGLE));
    setInput(h, 'sequence-sweep-start-hz', '100', 'input');
    setInput(h, 'sequence-sweep-end-hz', '200', 'input');
    setInput(h, 'sequence-sweep-total-duration', '2500', 'input');
    setInput(h, 'sequence-sweep-step-count', '5', 'input');
    setInput(h, 'sequence-sweep-amplitude', '8', 'input');
    setInput(h, 'sequence-sweep-phase', '90', 'input');
    setInput(h, 'sequence-sweep-ramp', '200', 'input');
    setInput(h, 'sequence-sweep-hold', '500');
    setInput(h, 'sequence-sweep-position', '1');

    const preview = h.editor.getSweepPreview();
    assert.deepEqual(preview.frequencies, [100, 119, 141, 168, 200]);
    assert.equal(preview.holdStepCount, 1);
    assert.equal(preview.totalDurationMs, 3000);
    assert.match(h.elements.get('sequence-sweep-summary').textContent, /5 sweep step\(s\) \+ 1 hold/);
    assert.match(h.elements.get('sequence-sweep-summary').textContent, /2500 ms sweep \+ 500 ms hold/);
    const list = h.elements.get('sequence-sweep-preview-list');
    assert.equal(list.children.length, 6);
    assert.equal(list.children[0].textContent, 'Step 1 — 100 Hz — 500 ms');
    assert.equal(list.children[4].textContent, 'Step 5 — 200 Hz — 500 ms');
    assert.equal(list.children[5].textContent, 'Step 6 (hold) — 200 Hz — 500 ms');
    assert.equal(h.elements.get('sequence-sweep-message').textContent, '');
    assert.equal(h.elements.get('sequence-sweep-insert-button').disabled, false);

    h.elements.get('sequence-sweep-insert-button').dispatch('click');
    assert.equal(h.elements.get('sequence-sweep-dialog').hidden, true);
    const afterInsert = cloneSequence(h.store.getState().sequence);
    assert.equal(afterInsert.steps.length, 8);
    assert.deepEqual(afterInsert.steps[0], original.steps[0]);
    assert.deepEqual(afterInsert.steps[7], original.steps[1]);
    const generated = afterInsert.steps.slice(1, 7);
    assert.deepEqual(
      generated.map((step) => step.motors[0].frequency_hz),
      [100, 119, 141, 168, 200, 200],
    );
    assert.deepEqual(
      generated.map((step) => step.duration_ms),
      [500, 500, 500, 500, 500, 500],
    );
    for (const step of generated) {
      assert.equal(step.motors[0].waveform, WAVEFORM.TRIANGLE);
      assert.equal(step.motors[0].amplitude_pct, 8);
      assert.equal(step.motors[0].phase_deg, 90);
      assert.equal(step.motors[0].ramp_ms, 200);
      assert.deepEqual(step.motors[1], {
        waveform: WAVEFORM.OFF,
        frequency_hz: 0,
        amplitude_pct: 0,
        phase_deg: 0,
        ramp_ms: 200,
      });
      assert.equal(step.motors[2].waveform, WAVEFORM.TRIANGLE);
      assert.equal(step.motors[2].frequency_hz, step.motors[0].frequency_hz);
    }
    assert.equal(validateSequence(afterInsert, LIMITS).valid, true);

    const resultBar = h.elements.get('sequence-sweep-result');
    assert.equal(resultBar.hidden, false);
    assert.match(
      h.elements.get('sequence-sweep-result-text').textContent,
      /Inserted 6 sweep step\(s\) at steps 2–7/,
    );
    assert.equal(h.elements.get('sequence-sweep-remove-button').hidden, false);
    assert.equal(h.elements.get('sequence-sweep-undo-button').hidden, false);
    assert.equal(h.elements.get('sequence-sweep-result-actions').hidden, false);
  } finally {
    h.unsubscribe();
  }
});

test('sweep dialog visibly clamps >250 Hz inputs to the 250 Hz UI ceiling', () => {
  const h = makeSweepEditorHarness();
  try {
    h.elements.get('sequence-generate-sweep-button').dispatch('click');
    setInput(h, 'sequence-sweep-start-hz', '100', 'input');
    setInput(h, 'sequence-sweep-end-hz', '1000', 'input');
    setInput(h, 'sequence-sweep-step-count', '2', 'input');
    setInput(h, 'sequence-sweep-total-duration', '200', 'input');
    const preview = h.editor.getSweepPreview();
    assert.deepEqual(preview.frequencies, [100, 250]);
    assert.equal(preview.config.end_hz, 250);
    assert.ok(
      h.elements.get('sequence-sweep-warnings').textContent.includes(
        'End frequency clamped from 1000 Hz to 250 Hz (allowed 20–250 Hz).',
      ),
    );
    assert.match(h.elements.get('sequence-sweep-summary').textContent, /100→250 Hz/);
    h.elements.get('sequence-sweep-insert-button').dispatch('click');
    const inserted = h.store.getState().sequence;
    assert.deepEqual(
      inserted.steps.map((step) => step.motors[0].frequency_hz),
      [100, 250],
    );
    assert.equal(validateSequence(inserted, LIMITS).valid, true);
  } finally {
    h.unsubscribe();
  }
});

test('inserted sweep steps can be removed and the sweep edit undone', () => {
  const h = makeSweepEditorHarness();
  try {
    h.elements.get('sequence-add-step').dispatch('click');
    const original = cloneSequence(h.store.getState().sequence);
    h.elements.get('sequence-sweep-start-hz').value = '100';
    h.elements.get('sequence-sweep-end-hz').value = '200';
    h.elements.get('sequence-sweep-step-count').value = '3';
    h.elements.get('sequence-sweep-total-duration').value = '600';
    h.elements.get('sequence-sweep-hold').value = '0';
    h.elements.get('sequence-generate-sweep-button').dispatch('click');
    h.elements.get('sequence-sweep-insert-button').dispatch('click');
    const inserted = cloneSequence(h.store.getState().sequence);
    assert.equal(inserted.steps.length, 4);
    assert.match(
      h.elements.get('sequence-sweep-result-text').textContent,
      /Inserted 3 sweep step\(s\) at steps 2–4/,
    );

    // Remove the inserted range.
    h.elements.get('sequence-sweep-remove-button').dispatch('click');
    assert.deepEqual(h.store.getState().sequence, original);
    assert.match(
      h.elements.get('sequence-sweep-result-text').textContent,
      /Removed 3 inserted sweep step\(s\) from steps 2–4/,
    );
    assert.equal(h.elements.get('sequence-sweep-remove-button').hidden, true);
    assert.equal(h.elements.get('sequence-sweep-undo-button').hidden, false);

    // Undo restores the post-insert sequence.
    h.elements.get('sequence-sweep-undo-button').dispatch('click');
    assert.deepEqual(h.store.getState().sequence, inserted);
    assert.match(
      h.elements.get('sequence-sweep-result-text').textContent,
      /Undid the last sweep edit/,
    );
    assert.equal(h.elements.get('sequence-sweep-result-actions').hidden, true);
    assert.equal(h.elements.get('sequence-sweep-undo-button').hidden, true);

    // Insert again then undo the insert itself; positions reset to the end.
    h.elements.get('sequence-generate-sweep-button').dispatch('click');
    assert.equal(h.elements.get('sequence-sweep-position').value, '4');
    h.elements.get('sequence-sweep-insert-button').dispatch('click');
    assert.equal(h.store.getState().sequence.steps.length, 7);
    h.elements.get('sequence-sweep-undo-button').dispatch('click');
    assert.deepEqual(h.store.getState().sequence, inserted);

    // A different structural edit clears the stale sweep result bar.
    h.elements.get('sequence-generate-sweep-button').dispatch('click');
    h.elements.get('sequence-sweep-insert-button').dispatch('click');
    assert.equal(h.elements.get('sequence-sweep-result').hidden, false);
    h.elements.get('sequence-add-step').dispatch('click');
    assert.equal(h.elements.get('sequence-sweep-result').hidden, true);
    assert.equal(h.elements.get('sequence-sweep-result-text').textContent, '');
  } finally {
    h.unsubscribe();
  }
});

test('value and loop-mode edits clear the sweep result bar so Undo cannot discard later edits', () => {
  const h = makeSweepEditorHarness();
  try {
    h.elements.get('sequence-add-step').dispatch('click');
    h.elements.get('sequence-sweep-start-hz').value = '100';
    h.elements.get('sequence-sweep-end-hz').value = '200';
    h.elements.get('sequence-sweep-step-count').value = '2';
    h.elements.get('sequence-sweep-total-duration').value = '400';
    h.elements.get('sequence-generate-sweep-button').dispatch('click');
    h.elements.get('sequence-sweep-insert-button').dispatch('click');
    assert.equal(h.store.getState().sequence.steps.length, 3);
    assert.equal(h.elements.get('sequence-sweep-result').hidden, false);

    // Editing a step duration clears the bar and invalidates the old snapshot.
    const node = h.editor.getStepNodes()[0];
    node.duration.value = '777';
    node.duration.dispatch('change');
    assert.equal(h.store.getState().sequence.steps[0].duration_ms, 777);
    assert.equal(h.elements.get('sequence-sweep-result').hidden, true);
    assert.equal(h.elements.get('sequence-sweep-result-text').textContent, '');
    assert.equal(h.editor.undoSweepEdit(), null);
    assert.equal(h.store.getState().sequence.steps.length, 3);
    assert.equal(h.store.getState().sequence.steps[0].duration_ms, 777);

    // Insert again and change the loop mode: the stale undo snapshot is cleared too.
    h.elements.get('sequence-generate-sweep-button').dispatch('click');
    h.elements.get('sequence-sweep-insert-button').dispatch('click');
    assert.equal(h.store.getState().sequence.steps.length, 5);
    assert.equal(h.elements.get('sequence-sweep-result').hidden, false);
    h.elements.get('sequence-loop-mode').value = String(LOOP_MODE.FOREVER);
    h.elements.get('sequence-loop-mode').dispatch('change');
    assert.equal(h.store.getState().sequence.loop_mode, LOOP_MODE.FOREVER);
    assert.equal(h.elements.get('sequence-sweep-result').hidden, true);
    assert.equal(h.editor.undoSweepEdit(), null);
    assert.equal(h.store.getState().sequence.steps.length, 5);
    assert.equal(h.store.getState().sequence.loop_mode, LOOP_MODE.FOREVER);
  } finally {
    h.unsubscribe();
  }
});

test('inserting a sweep into a full or nearly full sequence is prevented with a clear message', () => {
  const h = makeSweepEditorHarness();
  try {
    h.store.setState({ sequence: makeSequence(126) });
    h.elements.get('sequence-generate-sweep-button').dispatch('click');
    const message = h.elements.get('sequence-sweep-message');
    assert.match(
      message.textContent,
      /Cannot insert 40 sweep step\(s\): the sequence has 126 of 128 steps \(2 free\)/,
    );
    assert.match(message.textContent, /nothing will be inserted/);
    assert.equal(h.elements.get('sequence-sweep-insert-button').disabled, true);
    // Even a direct call is refused without partial insertion.
    const before = cloneSequence(h.store.getState().sequence);
    assert.equal(h.editor.insertCurrentSweep(), null);
    assert.deepEqual(h.store.getState().sequence, before);
    assert.equal(h.store.getState().sequence.steps.length, 126);

    // Reducing the sweep to the free capacity makes it insertable.
    setInput(h, 'sequence-sweep-step-count', '2');
    setInput(h, 'sequence-sweep-total-duration', '400');
    assert.equal(message.textContent, '');
    assert.equal(h.elements.get('sequence-sweep-insert-button').disabled, false);
    h.elements.get('sequence-sweep-insert-button').dispatch('click');
    assert.equal(h.store.getState().sequence.steps.length, 128);
    assert.match(
      h.elements.get('sequence-sweep-result-text').textContent,
      /Inserted 2 sweep step\(s\)/,
    );

    // A completely full sequence reports zero free slots and stays disabled.
    h.store.setState({ sequence: makeSequence(128) });
    h.elements.get('sequence-generate-sweep-button').dispatch('click');
    setInput(h, 'sequence-sweep-step-count', '1');
    setInput(h, 'sequence-sweep-total-duration', '100');
    assert.match(
      h.elements.get('sequence-sweep-message').textContent,
      /the sequence has 128 of 128 steps \(0 free\)/,
    );
    assert.equal(h.elements.get('sequence-sweep-insert-button').disabled, true);
  } finally {
    h.unsubscribe();
  }
});

test('sweep dialog switches timing basis and reports invalid numeric input clearly', () => {
  const h = makeSweepEditorHarness();
  try {
    h.elements.get('sequence-generate-sweep-button').dispatch('click');
    const stepCount = h.elements.get('sequence-sweep-step-count');
    const stepDuration = h.elements.get('sequence-sweep-step-duration');
    assert.equal(stepCount.disabled, false);
    assert.equal(stepDuration.disabled, true);

    setInput(h, 'sequence-sweep-timing-mode', 'duration');
    assert.equal(stepCount.disabled, true);
    assert.equal(stepDuration.disabled, false);
    setInput(h, 'sequence-sweep-total-duration', '2000', 'input');
    setInput(h, 'sequence-sweep-step-duration', '250', 'input');
    const preview = h.editor.getSweepPreview();
    assert.equal(preview.sweepStepCount, 8);
    assert.ok(preview.steps.every((step) => step.duration_ms === 250));
    assert.match(h.elements.get('sequence-sweep-summary').textContent, /8 sweep step\(s\)/);
    assert.match(h.elements.get('sequence-sweep-summary').textContent, /2000 ms sweep/);

    setInput(h, 'sequence-sweep-timing-mode', 'count');
    assert.equal(stepCount.disabled, false);
    assert.equal(stepDuration.disabled, true);

    // Invalid input disables insert and shows the generator's message.
    const start = h.elements.get('sequence-sweep-start-hz');
    start.value = '';
    start.dispatch('input');
    assert.match(
      h.elements.get('sequence-sweep-message').textContent,
      /Start frequency must be a number/,
    );
    assert.equal(h.elements.get('sequence-sweep-insert-button').disabled, true);
    assert.equal(h.elements.get('sequence-sweep-preview-list').children.length, 0);
    assert.equal(h.editor.insertCurrentSweep(), null);

    start.value = '20';
    start.dispatch('input');
    assert.equal(h.elements.get('sequence-sweep-message').textContent, '');
    assert.equal(h.elements.get('sequence-sweep-insert-button').disabled, false);
    assert.ok(h.elements.get('sequence-sweep-preview-list').children.length > 0);

    // Errors are phrased in plain language, not swallowed or thrown uncaught.
    h.elements.get('sequence-sweep-motor-1').checked = false;
    h.elements.get('sequence-sweep-motor-2').checked = false;
    h.elements.get('sequence-sweep-motor-3').checked = false;
    h.elements.get('sequence-sweep-motor-3').dispatch('change');
    assert.match(
      h.elements.get('sequence-sweep-message').textContent,
      /Select at least one motor to sweep/,
    );
    assert.equal(h.elements.get('sequence-sweep-insert-button').disabled, true);
  } finally {
    h.unsubscribe();
  }
});
