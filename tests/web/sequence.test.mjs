import test from 'node:test';
import assert from 'node:assert/strict';

import * as p from '../../web/js/protocol.js';
import {
  SequenceValidationError,
  addSequenceStep,
  clampLoopCountValue,
  clampStepDurationValue,
  clampStepMotorFieldValue,
  cloneSequence,
  createDefaultSequenceStep,
  createInitialSequence,
  duplicateSequenceStep,
  formatDurationMs,
  moveSequenceStep,
  parseSequenceJson,
  removeSequenceStep,
  sequenceLimitsFromInfo,
  sequenceToJsonObject,
  sequenceTotalDurationMs,
  serializeSequenceJson,
  setSequenceLoopCount,
  setSequenceLoopMode,
  setStepDuration,
  setStepMotorField,
  validateSequence,
} from '../../web/js/sequence-model.js';
import {
  LOOP_MODE_LABELS,
  PLAYING_BANNER_TEXT,
  PREEMPTION_HINT,
  SequenceUploadCancelledError,
  buildSequenceViewModel,
  createIdleUploadState,
  planSequenceUpload,
  uploadSequenceToDevice,
  uploadProgressText,
} from '../../web/js/sequence-device.js';
import { mountSequenceEditor } from '../../web/js/sequence-editor.js';
import { initApp } from '../../web/js/app.js';
import { createStore } from '../../web/js/store.js';
import { UI_FREQ_MAX_HZ, createInitialMotors } from '../../web/js/motor-controls.js';
import {
  FakeElement,
  createFakeSequenceTemplate,
} from './fake-dom.mjs';

const { OPCODE, MODE, WAVEFORM, LOOP_MODE } = p;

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

function motor(overrides = {}) {
  return {
    waveform: WAVEFORM.SINE,
    frequency_hz: 200,
    amplitude_pct: 20,
    phase_deg: 0,
    ramp_ms: 50,
    ...overrides,
  };
}

function step(duration_ms, motors = [motor(), motor({ frequency_hz: 250 }), motor({ waveform: WAVEFORM.PULSE })]) {
  return { duration_ms, motors };
}

function sequenceWith(steps, loop_mode = LOOP_MODE.ONCE, loop_count = 0) {
  return { loop_mode, loop_count, steps };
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

function tick() {
  return new Promise((resolve) => setImmediate(resolve));
}

// ---------------------------------------------------------------------------
// Model, limits, editor operations
// ---------------------------------------------------------------------------

test('sequence limits derive from DeviceInfo, capped to the 250 Hz UI tactile ceiling', () => {
  const defaults = sequenceLimitsFromInfo(null);
  assert.equal(UI_FREQ_MAX_HZ, 250);
  assert.equal(defaults.frequency_min_hz, 20);
  assert.equal(defaults.frequency_max_hz, 250);
  assert.equal(defaults.ramp_max_ms, 5000);
  assert.equal(defaults.max_steps, 128);

  const derived = sequenceLimitsFromInfo({
    ...INFO,
    min_frequency_hz: 30,
    max_frequency_hz: 640,
    min_ramp_ms: 25,
    max_ramp_ms: 2000,
    max_sequence_steps: 32,
  });
  assert.equal(derived.frequency_min_hz, 30);
  assert.equal(derived.frequency_max_hz, 250);
  assert.equal(derived.ramp_min_ms, 25);
  assert.equal(derived.ramp_max_ms, 2000);
  assert.equal(derived.max_steps, 32);
  assert.equal(derived.amplitude_ceiling_pct, 10);

  // A device-reported lower maximum is honoured.
  const lower = sequenceLimitsFromInfo({ ...INFO, max_frequency_hz: 200 });
  assert.equal(lower.frequency_max_hz, 200);
});

test('editor step operations add/remove/duplicate/reorder without mutating input', () => {
  const limits = sequenceLimitsFromInfo(INFO);
  let seq = createInitialSequence();
  const templateMotors = createInitialMotors().map((m) => ({ ...m, frequency_hz: 150, amplitude_pct: 30 }));
  seq = addSequenceStep(seq, limits, templateMotors);
  assert.equal(seq.steps.length, 1);
  assert.equal(seq.steps[0].duration_ms, 1000);
  assert.equal(seq.steps[0].motors.length, 3);
  assert.equal(seq.steps[0].motors[0].frequency_hz, 150);
  assert.equal(seq.steps[0].motors[0].amplitude_pct, 30);

  seq = setStepDuration(seq, 0, 500, limits);
  seq = addSequenceStep(seq, limits, templateMotors);
  seq = setStepDuration(seq, 1, 750, limits);
  const before = cloneSequence(seq);
  const duplicated = duplicateSequenceStep(seq, 0, limits);
  assert.equal(duplicated.steps.length, 3);
  assert.deepEqual(duplicated.steps[1], seq.steps[0]);
  assert.deepEqual(seq, before, 'original sequence is unchanged');

  const moved = moveSequenceStep(duplicated, 2, -1);
  assert.equal(moved.steps[1].duration_ms, 750);
  assert.equal(moved.steps[2].duration_ms, 500);
  assert.equal(moveSequenceStep(moved, 0, -1).steps[0].duration_ms, 500);

  const removed = removeSequenceStep(moved, 1);
  assert.deepEqual(removed.steps.map((s) => s.duration_ms), [500, 500]);
  assert.equal(sequenceTotalDurationMs(removed), 1000);
  assert.equal(sequenceTotalDurationMs(seq), 1250);
});

test('editor operations respect the device max step limit and invalid indices', () => {
  const limits = sequenceLimitsFromInfo({ ...INFO, max_sequence_steps: 2 });
  let seq = addSequenceStep(createInitialSequence(), limits);
  seq = addSequenceStep(seq, limits);
  assert.throws(() => addSequenceStep(seq, limits), /at most 2 steps/);
  assert.throws(() => duplicateSequenceStep(seq, 0, limits), /at most 2 steps/);
  assert.throws(() => removeSequenceStep(seq, 4), RangeError);
  assert.throws(() => duplicateSequenceStep(seq, -1, limits), RangeError);
});

test('editor clamps durations, motor fields and loop values to protocol/device limits', () => {
  const limits = sequenceLimitsFromInfo(INFO);
  assert.equal(clampStepDurationValue('0', limits), 1);
  assert.equal(clampStepDurationValue('99999', limits), 65535);
  assert.equal(clampStepDurationValue('12.6', limits), 13);
  assert.equal(clampStepDurationValue('abc', limits), null);

  assert.equal(clampStepMotorFieldValue('frequency_hz', '5', limits), 20);
  assert.equal(clampStepMotorFieldValue('frequency_hz', '20', limits), 20);
  assert.equal(clampStepMotorFieldValue('frequency_hz', '250', limits), 250);
  assert.equal(clampStepMotorFieldValue('frequency_hz', '251', limits), 250);
  assert.equal(clampStepMotorFieldValue('frequency_hz', '1000', limits), 250);
  assert.equal(clampStepMotorFieldValue('frequency_hz', '9999', limits), 250);
  const lowerLimits = sequenceLimitsFromInfo({ ...INFO, max_frequency_hz: 200 });
  assert.equal(clampStepMotorFieldValue('frequency_hz', '200', lowerLimits), 200);
  assert.equal(clampStepMotorFieldValue('frequency_hz', '201', lowerLimits), 200);
  assert.equal(clampStepMotorFieldValue('frequency_hz', '1000', lowerLimits), 200);
  assert.equal(clampStepMotorFieldValue('amplitude_pct', '-5', limits), 0);
  assert.equal(clampStepMotorFieldValue('amplitude_pct', '150', limits), 100);
  assert.equal(clampStepMotorFieldValue('phase_deg', '400', limits), 360);
  assert.equal(clampStepMotorFieldValue('ramp_ms', '2', limits), 20);
  assert.equal(clampStepMotorFieldValue('ramp_ms', '9000', limits), 5000);
  assert.equal(clampStepMotorFieldValue('ramp_ms', 'nope', limits), null);
  assert.equal(clampLoopCountValue('0'), 1);
  assert.equal(clampLoopCountValue('99999'), 65535);
  assert.equal(clampLoopCountValue('x'), null);

  let seq = sequenceWith([step(1000)]);
  seq = setSequenceLoopMode(seq, LOOP_MODE.REPEAT);
  assert.equal(seq.loop_count, 1);
  seq = setSequenceLoopCount(seq, '4');
  assert.equal(seq.loop_count, 4);
  seq = setSequenceLoopMode(seq, LOOP_MODE.FOREVER);
  assert.equal(seq.loop_count, 0);
  seq = setSequenceLoopCount(seq, 9);
  assert.equal(seq.loop_count, 0);
  assert.throws(() => setSequenceLoopMode(seq, 3), RangeError);

  seq = setStepMotorField(seq, 0, 1, 'frequency_hz', '2000', limits);
  assert.equal(seq.steps[0].motors[1].frequency_hz, 250);
});

test('validateSequence accepts protocol schema and reports plain invalid fields', () => {
  const limits = sequenceLimitsFromInfo(INFO);
  const valid = validateSequence(
    sequenceWith([
      step(1000, [
        motor({ phase_deg: 360, ramp_ms: 0 }),
        motor({ waveform: WAVEFORM.OFF, frequency_hz: 0 }),
        motor(),
      ]),
    ], LOOP_MODE.REPEAT, 2),
    limits,
  );
  assert.equal(valid.valid, true);
  assert.equal(valid.errors.length, 0);
  assert.equal(valid.normalized.steps[0].motors[0].phase_deg, 0);
  assert.equal(valid.normalized.steps[0].motors[0].ramp_ms, 20);
  assert.equal(valid.normalized.steps[0].motors[1].waveform, WAVEFORM.OFF);
  assert.equal(valid.normalized.loop_count, 2);

  const cases = [
    [sequenceWith([]), 'steps'],
    [sequenceWith([step(0)]), 'steps[0].duration_ms'],
    [sequenceWith([step(1000, [motor({ frequency_hz: 10 }), motor(), motor()])]), 'steps[0].motors[0].frequency_hz'],
    [sequenceWith([step(1000, [motor({ frequency_hz: 251 }), motor(), motor()])]), 'steps[0].motors[0].frequency_hz'],
    [sequenceWith([step(1000, [motor({ frequency_hz: 1000 }), motor(), motor()])]), 'steps[0].motors[0].frequency_hz'],
    [sequenceWith([step(1000, [motor({ frequency_hz: 2000 }), motor(), motor()])]), 'steps[0].motors[0].frequency_hz'],
    [sequenceWith([step(1000, [motor({ waveform: 7 }), motor(), motor()])]), 'steps[0].motors[0].waveform'],
    [sequenceWith([step(1000, [motor({ amplitude_pct: 101 }), motor(), motor()])]), 'steps[0].motors[0].amplitude_pct'],
    [sequenceWith([step(1000, [motor({ phase_deg: 361 }), motor(), motor()])]), 'steps[0].motors[0].phase_deg'],
    [sequenceWith([step(1000, [motor({ ramp_ms: 5001 }), motor(), motor()])]), 'steps[0].motors[0].ramp_ms'],
    [sequenceWith([step(1000, [motor(), motor()])]), 'steps[0].motors'],
    [sequenceWith([step(1000)], 3, 0), 'loop_mode'],
    [sequenceWith([step(1000)], LOOP_MODE.REPEAT, 0), 'loop_count'],
    [sequenceWith([step(1000)], LOOP_MODE.ONCE, 2), 'loop_count'],
    [sequenceWith([step(1000)], LOOP_MODE.FOREVER, 1), 'loop_count'],
  ];
  for (const [sequence, expectedField] of cases) {
    const result = validateSequence(sequence, limits);
    assert.equal(result.valid, false, `expected invalid for ${expectedField}`);
    assert.ok(
      result.errors.some((e) => e.field === expectedField),
      `expected error at ${expectedField}, got ${JSON.stringify(result.errors)}`,
    );
    assert.equal(result.normalized, null);
    assert.ok(result.errors[0].message.length > 3);
  }

  const tooMany = sequenceWith(
    Array.from({ length: 129 }, () => step(1000)),
  );
  assert.equal(validateSequence(tooMany, limits).valid, false);
  const customMax = validateSequence(
    sequenceWith([step(1000), step(1000)]),
    sequenceLimitsFromInfo({ ...INFO, max_sequence_steps: 1 }),
  );
  assert.equal(customMax.valid, false);
  assert.match(customMax.errors[0].message, /at most 1 steps/);
});

test('validateSequence and JSON import enforce 20/250 boundaries and lower reported max', () => {
  const limits = sequenceLimitsFromInfo(INFO);
  for (const frequency of [20, 250]) {
    const ok = validateSequence(
      sequenceWith([step(1000, [motor({ frequency_hz: frequency }), motor(), motor()])]),
      limits,
    );
    assert.equal(ok.valid, true, `frequency ${frequency} accepted`);
    assert.equal(ok.normalized.steps[0].motors[0].frequency_hz, frequency);
  }
  for (const frequency of [251, 1000]) {
    const bad = validateSequence(
      sequenceWith([step(1000, [motor({ frequency_hz: frequency }), motor(), motor()])]),
      limits,
    );
    assert.equal(bad.valid, false, `frequency ${frequency} rejected`);
    assert.equal(bad.errors[0].field, 'steps[0].motors[0].frequency_hz');
    assert.match(bad.errors[0].message, new RegExp(`${frequency} Hz.*250 Hz maximum.*UI tactile ceiling`));
  }

  const lowerLimits = sequenceLimitsFromInfo({ ...INFO, max_frequency_hz: 200 });
  const lowerOk = validateSequence(
    sequenceWith([step(1000, [motor({ frequency_hz: 200 }), motor(), motor()])]),
    lowerLimits,
  );
  assert.equal(lowerOk.valid, true);
  for (const frequency of [201, 250, 1000]) {
    const lowerBad = validateSequence(
      sequenceWith([step(1000, [motor({ frequency_hz: frequency }), motor(), motor()])]),
      lowerLimits,
    );
    assert.equal(lowerBad.valid, false, `lower max rejects ${frequency}`);
    assert.equal(lowerBad.errors[0].field, 'steps[0].motors[0].frequency_hz');
    assert.match(lowerBad.errors[0].message, /200 Hz maximum/);
  }

  const doc = sequenceToJsonObject(
    sequenceWith([step(1000, [motor({ frequency_hz: 250 }), motor(), motor()])]),
    limits,
  );
  assert.equal(parseSequenceJson(JSON.stringify(doc), limits).steps[0].motors[0].frequency_hz, 250);
  for (const frequency of [251, 1000]) {
    const badDoc = JSON.parse(JSON.stringify(doc));
    badDoc.steps[0].motors[0].frequency_hz = frequency;
    assert.throws(
      () => parseSequenceJson(JSON.stringify(badDoc), limits),
      (err) =>
        err instanceof SequenceValidationError &&
        err.field === 'steps[0].motors[0].frequency_hz' &&
        new RegExp(`${frequency} Hz.*250 Hz maximum`).test(err.message),
    );
  }
});

test('sequence JSON export/import round-trips all fields and loop modes exactly', () => {
  const limits = sequenceLimitsFromInfo(INFO);
  for (const [loopMode, loopCount] of [
    [LOOP_MODE.ONCE, 0],
    [LOOP_MODE.REPEAT, 5],
    [LOOP_MODE.FOREVER, 0],
  ]) {
    const sequence = sequenceWith(
      [
        step(1234, [
          motor({ waveform: WAVEFORM.SINE, frequency_hz: 123, amplitude_pct: 45, phase_deg: 90, ramp_ms: 250 }),
          motor({ waveform: WAVEFORM.TRIANGLE, frequency_hz: 222, amplitude_pct: 67, phase_deg: 180, ramp_ms: 300 }),
          motor({ waveform: WAVEFORM.PULSE, frequency_hz: 249, amplitude_pct: 89, phase_deg: 270, ramp_ms: 350 }),
        ]),
        step(2500, [
          motor({ waveform: WAVEFORM.OFF, frequency_hz: 0, amplitude_pct: 0, phase_deg: 0, ramp_ms: 20 }),
          motor({ waveform: WAVEFORM.SINE, frequency_hz: 250, amplitude_pct: 100, phase_deg: 360, ramp_ms: 5000 }),
          motor({ waveform: WAVEFORM.TRIANGLE, frequency_hz: 20, amplitude_pct: 1, phase_deg: 1, ramp_ms: 21 }),
        ]),
      ],
      loopMode,
      loopCount,
    );
    const canonical = validateSequence(sequence, limits).normalized;
    const text = serializeSequenceJson(sequence, limits);
    const doc = JSON.parse(text);
    assert.equal(doc.format, 'bluewave-sequence');
    assert.equal(doc.version, 1);
    assert.equal(doc.loop_mode, loopMode);
    assert.equal(doc.loop_count, loopCount);
    assert.equal(doc.steps.length, 2);
    const imported = parseSequenceJson(text, limits);
    assert.deepEqual(imported, canonical);
    assert.deepEqual(serializeSequenceJson(imported, limits, { pretty: false }), JSON.stringify(sequenceToJsonObject(canonical, limits)));
  }
});

test('sequence JSON import rejects malformed schema, invalid values and empty files clearly', () => {
  const limits = sequenceLimitsFromInfo(INFO);
  const validDoc = sequenceToJsonObject(sequenceWith([step(1000)]), limits);
  const clone = () => JSON.parse(JSON.stringify(validDoc));

  const badDocs = [
    ['not-json', /could not be parsed/i],
    ['', /empty/i],
    [JSON.stringify({ ...clone(), format: 'nope' }), /format/i],
    [JSON.stringify({ ...clone(), version: 2 }), /version/i],
    [JSON.stringify({ ...clone(), extra: true }), /not part of the sequence JSON schema/i],
    [JSON.stringify({ ...clone(), steps: [] }), /at least one step/i],
    [JSON.stringify({ ...clone(), steps: [{ ...clone().steps[0], extra: 1 }] }), /not part of/i],
    [JSON.stringify({ ...clone(), steps: [{ duration_ms: 1000 }] }), /motors/i],
    [JSON.stringify({ ...clone(), steps: [{ ...clone().steps[0], posture: 1 }] }), /not part of/i],
    [
      JSON.stringify({
        ...clone(),
        steps: [
          {
            duration_ms: 1000,
            motors: [
              { ...clone().steps[0].motors[0], extra: 1 },
              ...clone().steps[0].motors.slice(1),
            ],
          },
        ],
      }),
      /not part of/i,
    ],
    [
      JSON.stringify({
        ...clone(),
        steps: [
          {
            duration_ms: 0,
            motors: clone().steps[0].motors,
          },
        ],
      }),
      /duration/i,
    ],
    [JSON.stringify({ ...clone(), steps: new Array(129).fill(clone().steps[0]) }), /maximum/i],
    [
      JSON.stringify({
        ...clone(),
        steps: [
          {
            ...clone().steps[0],
            motors: [
              { ...clone().steps[0].motors[0], frequency_hz: 251 },
              ...clone().steps[0].motors.slice(1),
            ],
          },
        ],
      }),
      /251 Hz.*250 Hz maximum.*UI tactile ceiling/i,
    ],
    [
      JSON.stringify({
        ...clone(),
        steps: [
          {
            ...clone().steps[0],
            motors: [
              { ...clone().steps[0].motors[0], frequency_hz: 1000 },
              ...clone().steps[0].motors.slice(1),
            ],
          },
        ],
      }),
      /1000 Hz.*250 Hz maximum.*UI tactile ceiling/i,
    ],
  ];
  for (const [text, pattern] of badDocs) {
    assert.throws(
      () => parseSequenceJson(text, limits),
      (err) => {
        assert.ok(err instanceof SequenceValidationError);
        assert.match(err.message, pattern);
        return true;
      },
      `expected rejection for ${String(text).slice(0, 60)}`,
    );
  }

  // A valid sequence with extra unknown top-level fields is rejected before normalisation.
  const good = sequenceWith([
    step(1000, [motor(), motor(), motor()]),
  ]);
  const exported = sequenceToJsonObject(good, limits);
  assert.deepEqual(parseSequenceJson(JSON.stringify(exported), limits), validateSequence(good, limits).normalized);
  assert.throws(
    () => serializeSequenceJson(sequenceWith([]), limits),
    (err) => err instanceof SequenceValidationError && /at least one step/i.test(err.message),
  );
});


test('editing or duplicating a step preserves valid zero-frequency/off motor fields', () => {
  const limits = sequenceLimitsFromInfo(INFO);
  const offZero = motor({
    waveform: WAVEFORM.OFF,
    frequency_hz: 0,
    amplitude_pct: 0,
    phase_deg: 0,
    ramp_ms: 50,
  });
  const base = sequenceWith([step(1000, [offZero, motor(), motor()])]);

  const editedOtherMotor = setStepMotorField(base, 0, 1, 'amplitude_pct', 35, limits);
  assert.deepEqual(
    editedOtherMotor.steps[0].motors[0],
    offZero,
    'untouched motor keeps frequency 0 and waveform off',
  );

  const editedOffMotor = setStepMotorField(base, 0, 0, 'amplitude_pct', 25, limits);
  assert.deepEqual(editedOffMotor.steps[0].motors[0], {
    ...offZero,
    amplitude_pct: 25,
  });
  const normalized = validateSequence(editedOffMotor, limits);
  assert.equal(normalized.valid, true);
  assert.deepEqual(
    parseSequenceJson(serializeSequenceJson(editedOffMotor, limits), limits),
    normalized.normalized,
  );

  const woken = setStepMotorField(editedOffMotor, 0, 0, 'waveform', WAVEFORM.SINE, limits);
  assert.equal(woken.steps[0].motors[0].waveform, WAVEFORM.SINE);
  assert.equal(woken.steps[0].motors[0].frequency_hz, limits.frequency_min_hz);
  assert.equal(woken.steps[0].motors[0].amplitude_pct, 25);

  const duplicated = duplicateSequenceStep(base, 0, limits);
  assert.deepEqual(duplicated.steps[1].motors[0], offZero);
});

// ---------------------------------------------------------------------------
// Upload planning, sequencing, cancel and error paths
// ---------------------------------------------------------------------------

function makeLongSequence(count = 10) {
  const limits = sequenceLimitsFromInfo(INFO);
  let sequence = createInitialSequence();
  for (let i = 0; i < count; i += 1) {
    sequence = addSequenceStep(sequence, limits);
    sequence = setStepDuration(sequence, i, 100 + i, limits);
  }
  sequence = setSequenceLoopMode(sequence, LOOP_MODE.FOREVER);
  return sequence;
}

test('planSequenceUpload orders SEQ_CLEAR, <=8-step SEQ_APPEND batches and SEQ_COMMIT', () => {
  const limits = sequenceLimitsFromInfo(INFO);
  const sequence = makeLongSequence(10);
  const plan = planSequenceUpload(sequence, limits);
  assert.equal(plan.totalSteps, 10);
  assert.deepEqual(
    plan.commands.map((c) => c.opcode),
    [
      OPCODE.SEQ_CLEAR,
      OPCODE.SEQ_APPEND,
      OPCODE.SEQ_APPEND,
      OPCODE.SEQ_COMMIT,
    ],
  );
  assert.deepEqual(plan.commands[0].args, {});
  assert.equal(plan.commands[1].args.start_index, 0);
  assert.equal(plan.commands[1].args.steps.length, 8);
  assert.equal(plan.commands[2].args.start_index, 8);
  assert.equal(plan.commands[2].args.steps.length, 2);
  assert.deepEqual(plan.commands[3].args, {
    loop_mode: LOOP_MODE.FOREVER,
    loop_count: 0,
  });
  // Every planned command encodes as a valid protocol command payload/frame.
  for (const command of plan.commands) {
    const payload = p.encodeCommandPayload(command.opcode, command.args, {
      maxFrequencyHz: INFO.max_frequency_hz,
    });
    const frame = p.encodeFrame({ type: p.FRAME_TYPE.COMMAND, seq: 1, payload });
    assert.ok(frame.length <= p.MAX_FRAME_LEN);
  }

  const withRepeat = setSequenceLoopCount(
    setSequenceLoopMode(makeLongSequence(1), LOOP_MODE.REPEAT),
    3,
  );
  assert.throws(
    () => planSequenceUpload(sequenceWith([]), limits),
    SequenceValidationError,
  );
  const repeatPlan = planSequenceUpload(withRepeat, limits);
  assert.deepEqual(repeatPlan.commands.at(-1).args, {
    loop_mode: LOOP_MODE.REPEAT,
    loop_count: 3,
  });
});

test('uploadSequenceToDevice awaits each ACK sequentially and reports progress', async () => {
  const limits = sequenceLimitsFromInfo(INFO);
  const sequence = makeLongSequence(10);
  const sent = [];
  const pending = [];
  const progress = [];
  const promise = uploadSequenceToDevice(sequence, {
    limits,
    onProgress: (event) => progress.push(event),
    sendCommand(opcode, args) {
      sent.push({ opcode, args });
      return new Promise((resolve) => pending.push(resolve));
    },
  });

  await tick();
  assert.equal(sent.length, 1);
  assert.equal(sent[0].opcode, OPCODE.SEQ_CLEAR);
  assert.equal(pending.length, 1);
  pending.shift()();

  await tick();
  assert.equal(sent.length, 2);
  assert.equal(sent[1].opcode, OPCODE.SEQ_APPEND);
  assert.equal(sent[1].args.start_index, 0);
  assert.equal(sent[1].args.steps.length, 8);
  pending.shift()();

  await tick();
  assert.equal(sent.length, 3);
  assert.equal(sent[2].opcode, OPCODE.SEQ_APPEND);
  assert.equal(sent[2].args.start_index, 8);
  assert.equal(sent[2].args.steps.length, 2);
  pending.shift()();

  await tick();
  assert.equal(sent.length, 4);
  assert.equal(sent[3].opcode, OPCODE.SEQ_COMMIT);
  assert.deepEqual(sent[3].args, { loop_mode: LOOP_MODE.FOREVER, loop_count: 0 });
  pending.shift()({ result: 0 });

  const result = await promise;
  assert.equal(result.stepCount, 10);
  assert.equal(result.commandsSent, 4);
  assert.equal(progress[0].phase, 'clear');
  assert.ok(progress.some((event) => event.phase === 'append' && event.appendedSteps === 0));
  assert.ok(progress.some((event) => event.phase === 'append' && event.appendedSteps === 8));
  assert.ok(progress.some((event) => event.phase === 'commit'));
  assert.equal(progress.at(-1).phase, 'done');
  assert.equal(progress.at(-1).active, false);
  assert.equal(progress.at(-1).appendedSteps, 10);
});

test('cancelling mid-upload stops before SEQ_COMMIT and leaves the active sequence unchanged', async () => {
  const limits = sequenceLimitsFromInfo(INFO);
  const sequence = makeLongSequence(10);
  const signal = { aborted: false };
  const sent = [];
  let activeTable = { steps: 2, loop_mode: LOOP_MODE.ONCE };
  const staging = [];
  const progress = [];

  await assert.rejects(
    uploadSequenceToDevice(sequence, {
      limits,
      signal,
      onProgress: (event) => progress.push(event),
      async sendCommand(opcode, args) {
        sent.push({ opcode, args });
        if (opcode === OPCODE.SEQ_CLEAR) {
          staging.length = 0;
        } else if (opcode === OPCODE.SEQ_APPEND) {
          staging.push(...args.steps);
          signal.aborted = true;
        } else if (opcode === OPCODE.SEQ_COMMIT) {
          activeTable = { steps: staging.length, loop_mode: args.loop_mode };
        }
      },
    }),
    (err) => {
      assert.ok(err instanceof SequenceUploadCancelledError);
      assert.equal(err.kind, 'cancelled');
      return true;
    },
  );
  assert.deepEqual(sent.map((c) => c.opcode), [OPCODE.SEQ_CLEAR, OPCODE.SEQ_APPEND]);
  assert.equal(activeTable.steps, 2, 'previous active table is unchanged');
  assert.equal(staging.length, 8, 'staging had a partial append but was never committed');
  assert.ok(progress.some((event) => event.cancelRequested === true));

  const alreadyCancelled = { aborted: true };
  let calls = 0;
  await assert.rejects(
    uploadSequenceToDevice(sequence, {
      limits,
      signal: alreadyCancelled,
      sendCommand() {
        calls += 1;
        return new Promise(() => {});
      },
    }),
    SequenceUploadCancelledError,
  );
  assert.equal(calls, 0);
});

test('device error during append aborts before commit and preserves the active table', async () => {
  const limits = sequenceLimitsFromInfo(INFO);
  const sequence = makeLongSequence(10);
  const sent = [];
  let activeTable = { steps: 2, loop_mode: LOOP_MODE.ONCE, loop_count: 0 };
  const error = new Error('device rejected SEQ_APPEND');
  error.code = p.ERR_SEQUENCE_CHUNK;
  error.codeName = 'ERR_SEQUENCE_CHUNK';

  await assert.rejects(
    uploadSequenceToDevice(sequence, {
      limits,
      sendCommand(opcode, args) {
        sent.push({ opcode, args });
        if (opcode === OPCODE.SEQ_APPEND) return Promise.reject(error);
        if (opcode === OPCODE.SEQ_COMMIT) {
          activeTable = { steps: args.steps ?? 1, loop_mode: args.loop_mode };
        }
        return Promise.resolve({});
      },
    }),
    (err) => err === error,
  );
  assert.deepEqual(sent.map((c) => c.opcode), [OPCODE.SEQ_CLEAR, OPCODE.SEQ_APPEND]);
  assert.deepEqual(activeTable, { steps: 2, loop_mode: LOOP_MODE.ONCE, loop_count: 0 });
});

test('invalid sequences never send any sequence command', async () => {
  const limits = sequenceLimitsFromInfo(INFO);
  for (const frequency of [10, 251, 1000]) {
    const invalid = sequenceWith([
      step(1000, [motor({ frequency_hz: frequency }), motor(), motor()]),
    ]);
    let calls = 0;
    await assert.rejects(
      uploadSequenceToDevice(invalid, {
        limits,
        sendCommand() {
          calls += 1;
          return Promise.resolve({});
        },
      }),
      (err) => err instanceof SequenceValidationError && /frequency_hz/.test(err.message),
      `frequency ${frequency}`,
    );
    assert.equal(calls, 0, `frequency ${frequency} sent no commands`);
  }
});

// ---------------------------------------------------------------------------
// Device-reported playback view state
// ---------------------------------------------------------------------------

test('view model reflects device-reported modes, banner truth and disabled controls', () => {
  const limits = sequenceLimitsFromInfo(INFO);
  const sequence = sequenceWith([
    step(1000),
    step(2000),
  ], LOOP_MODE.REPEAT, 3);

  const disconnected = buildSequenceViewModel({
    connection: 'disconnected',
    deviceInfo: null,
    status: null,
    sequence,
    sequenceUpload: createIdleUploadState(),
  });
  assert.equal(disconnected.connected, false);
  assert.equal(disconnected.playingBannerVisible, false);
  assert.equal(disconnected.canUpload, false);
  assert.equal(disconnected.canPlay, false);
  assert.equal(disconnected.canStop, false);
  assert.match(disconnected.liveVsSequenceText, /unavailable while disconnected/i);
  assert.match(disconnected.uploadDisabledReason, /Connect/i);
  assert.equal(disconnected.canEditSteps, true, 'local editing stays available offline');
  assert.equal(disconnected.totalDurationMs, 3000);
  assert.equal(disconnected.summaryText, '2/128 steps · total 3 s (3000 ms)');

  const idle = buildSequenceViewModel({
    connection: 'connected',
    deviceInfo: INFO,
    status: status({ mode: MODE.IDLE, seq_step_count: 2, seq_loop_mode: LOOP_MODE.REPEAT, seq_loop_count: 3 }),
    sequence,
    sequenceUpload: createIdleUploadState(),
  });
  assert.equal(idle.modeKind, 'idle');
  assert.equal(idle.playingBannerVisible, false);
  assert.equal(idle.canUpload, true);
  assert.equal(idle.canPlay, true);
  assert.equal(idle.canStop, false);
  assert.match(idle.deviceSummaryText, /2 step\(s\).*REPEAT \(3 passes\)/);
  assert.equal(idle.deviceReported.playState, 0);

  const live = buildSequenceViewModel({
    connection: 'connected',
    deviceInfo: INFO,
    status: status({ mode: MODE.LIVE, seq_step_count: 2 }),
    sequence,
    sequenceUpload: createIdleUploadState(),
  });
  assert.equal(live.modeKind, 'live');
  assert.equal(live.playingBannerVisible, false);
  assert.equal(live.playing, false);
  assert.match(live.liveVsSequenceText, /leased to the Bluetooth link/i);
  assert.equal(live.preemptionHint, PREEMPTION_HINT);
  assert.match(live.preemptionHint, /preempt/i);
  assert.equal(live.canUpload, true);
  assert.equal(live.canStop, false);

  const sequenceState = buildSequenceViewModel({
    connection: 'connected',
    deviceInfo: INFO,
    status: status({
      mode: MODE.SEQUENCE,
      seq_step_count: 4,
      seq_loop_mode: LOOP_MODE.FOREVER,
      seq_current_step: 1,
      seq_loops_completed: 2,
    }),
    sequence,
    sequenceUpload: createIdleUploadState(),
  });
  assert.equal(sequenceState.modeKind, 'sequence');
  assert.equal(sequenceState.playing, true);
  assert.equal(sequenceState.playingBannerVisible, true);
  assert.equal(sequenceState.playingBannerText, PLAYING_BANNER_TEXT);
  assert.match(
    sequenceState.playingBannerText,
    /playing on the device — safe to close this page/,
  );
  assert.equal(sequenceState.canUpload, false);
  assert.match(sequenceState.uploadDisabledReason, /Stop the playing sequence/i);
  assert.equal(sequenceState.canStop, true);
  assert.equal(sequenceState.canPlay, true);
  assert.match(sequenceState.liveVsSequenceText, /autonomously/i);
  assert.match(sequenceState.liveVsSequenceText, /not driven by this page/i);
  assert.match(sequenceState.deviceSummaryText, /step 2 of 4/);
  assert.match(sequenceState.deviceSummaryText, /FOREVER/);
  assert.match(sequenceState.deviceSummaryText, /loops completed 2/);
  assert.deepEqual(sequenceState.deviceReported, {
    mode: MODE.SEQUENCE,
    playState: 1,
    activeStepCount: 4,
    currentStep: 1,
    loopMode: LOOP_MODE.FOREVER,
    loopCount: 0,
    loopsCompleted: 2,
  });

  const stopped = buildSequenceViewModel({
    connection: 'connected',
    deviceInfo: INFO,
    status: status({ mode: MODE.STOPPED, seq_step_count: 2 }),
    sequence,
    sequenceUpload: createIdleUploadState(),
  });
  assert.equal(stopped.modeKind, 'stopped');
  assert.equal(stopped.playingBannerVisible, false);
  assert.equal(stopped.canPlay, true);
  assert.equal(stopped.canStop, false);
});

test('view model exposes upload progress, cancel eligibility and disabled editing during upload', () => {
  const sequence = sequenceWith([step(1000), step(1000)]);
  const appending = buildSequenceViewModel({
    connection: 'connected',
    deviceInfo: INFO,
    status: status({ seq_step_count: 2 }),
    sequence,
    sequenceUpload: {
      ...createIdleUploadState(),
      active: true,
      phase: 'append',
      completedCommands: 2,
      totalCommands: 4,
      appendedSteps: 8,
      totalSteps: 10,
    },
  });
  assert.equal(appending.uploading, true);
  assert.equal(appending.canEditSteps, false);
  assert.equal(appending.canAddStep, false);
  assert.equal(appending.canImport, false);
  assert.equal(appending.canUpload, false);
  assert.equal(appending.canCancel, true);
  assert.equal(appending.uploadProgressPercent, 50);
  assert.match(appending.uploadProgressText, /8\/10 step\(s\) appended/);
  assert.equal(appending.canPlay, false);

  const committing = buildSequenceViewModel({
    connection: 'connected',
    deviceInfo: INFO,
    status: status({ seq_step_count: 2 }),
    sequence,
    sequenceUpload: {
      ...createIdleUploadState(),
      active: true,
      phase: 'commit',
      completedCommands: 3,
      totalCommands: 4,
      appendedSteps: 10,
      totalSteps: 10,
    },
  });
  assert.equal(committing.canCancel, false, 'atomic commit cannot be cancelled');
  assert.match(committing.uploadProgressText, /Committing 10 step\(s\) atomically/);
  assert.equal(uploadProgressText(createIdleUploadState({ message: 'Done' })), 'Done');
  assert.equal(LOOP_MODE_LABELS[LOOP_MODE.FOREVER], 'FOREVER');

  const invalid = buildSequenceViewModel({
    connection: 'connected',
    deviceInfo: INFO,
    status: status({ seq_step_count: 2 }),
    sequence: sequenceWith([]),
    sequenceUpload: createIdleUploadState(),
  });
  assert.equal(invalid.canUpload, false);
  assert.match(invalid.uploadDisabledReason, /Fix the sequence/i);
  assert.match(invalid.validationText, /Cannot upload.*Add at least one step/i);
});

// ---------------------------------------------------------------------------
// DOM editor mount, controls and JSON import/export
// ---------------------------------------------------------------------------

function makeEditorDocument() {
  const elements = new Map();
  function el(id, tag = 'div', attrs = {}) {
    const node = new FakeElement(tag, { id, ...attrs });
    elements.set(id, node);
    return node;
  }
  const loopMode = el('sequence-loop-mode', 'select');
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
  el('sequence-playing-banner', 'p');
  el('sequence-mode-indicator', 'p');
  el('sequence-device-status', 'p');
  el('sequence-preemption-hint', 'p');
  el('sequence-summary', 'p');
  el('sequence-validation', 'p');
  el('sequence-add-step', 'button');
  el('sequence-upload-button', 'button');
  el('sequence-upload-cancel', 'button');
  el('sequence-upload-progress-wrap', 'div');
  el('sequence-upload-progress', 'progress');
  el('sequence-upload-progress-text', 'p');
  el('sequence-play-button', 'button');
  el('sequence-stop-button', 'button');
  el('sequence-import-button', 'button');
  el('sequence-import-file', 'input', { type: 'file' });
  el('sequence-export-button', 'button');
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

function makeEditorHarness() {
  const { doc, elements, steps } = makeEditorDocument();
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
  const downloads = [];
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
    download: (file) => downloads.push(file),
  });
  assert.ok(editor);
  const unsubscribe = store.subscribe((state) => editor.render(state));
  return { doc, elements, steps, store, editor, calls, downloads, unsubscribe };
}

test('mounted editor adds, edits, clamps, reorders, duplicates and removes steps', () => {
  const h = makeEditorHarness();
  try {
    assert.equal(h.elements.get('sequence-playing-banner').hidden, true);
    assert.equal(h.elements.get('sequence-upload-button').disabled, true);
    assert.equal(h.elements.get('sequence-play-button').disabled, true);
    assert.equal(h.elements.get('sequence-stop-button').disabled, true);
    assert.equal(h.elements.get('sequence-export-button').disabled, false);
    assert.equal(h.elements.get('sequence-loop-count').disabled, true);

    h.elements.get('sequence-add-step').dispatch('click');
    assert.equal(h.store.getState().sequence.steps.length, 1);
    assert.equal(h.editor.getStepNodes().length, 1);
    assert.equal(h.steps.children.length, 1);
    const first = h.editor.getStepNodes()[0];
    assert.equal(first.title.textContent, 'Step 1 of 1');
    assert.match(h.elements.get('sequence-summary').textContent, /1\/128 steps · total 1 s \(1000 ms\)/);
    assert.match(h.elements.get('sequence-validation').textContent, /Valid sequence.*Connect to upload/);

    first.duration.value = '2500';
    first.duration.dispatch('input');
    assert.equal(h.store.getState().sequence.steps[0].duration_ms, 2500);
    assert.match(h.elements.get('sequence-summary').textContent, /2\.5 s \(2500 ms\)/);

    first.duration.value = '99999';
    first.duration.dispatch('input');
    assert.equal(h.store.getState().sequence.steps[0].duration_ms, 2500, 'out-of-range typing waits for change');
    first.duration.dispatch('change');
    assert.equal(h.store.getState().sequence.steps[0].duration_ms, 65535);
    assert.equal(first.duration.value, '65535');

    const freq = first.motors[0].inputs.frequency_hz;
    assert.equal(freq.min, '20');
    assert.equal(freq.max, '250');
    freq.value = '1500';
    freq.dispatch('change');
    assert.equal(h.store.getState().sequence.steps[0].motors[0].frequency_hz, 250);
    assert.equal(freq.value, '250');
    freq.value = '251';
    freq.dispatch('change');
    assert.equal(h.store.getState().sequence.steps[0].motors[0].frequency_hz, 250);
    assert.equal(freq.value, '250');
    const amp = first.motors[1].inputs.amplitude_pct;
    amp.value = '35';
    amp.dispatch('change');
    assert.equal(h.store.getState().sequence.steps[0].motors[1].amplitude_pct, 35);
    const waveform = first.motors[0].waveform;
    waveform.value = String(WAVEFORM.TRIANGLE);
    waveform.dispatch('change');
    assert.equal(h.store.getState().sequence.steps[0].motors[0].waveform, WAVEFORM.TRIANGLE);

    // Duplicate, reorder and remove via the step action buttons.
    first.actions.duplicate.dispatch('click');
    assert.equal(h.store.getState().sequence.steps.length, 2);
    assert.equal(h.store.getState().sequence.steps[1].duration_ms, 65535);
    let nodes = h.editor.getStepNodes();
    assert.equal(nodes[1].title.textContent, 'Step 2 of 2');
    assert.equal(nodes[0].actions['move-up'].disabled, true);
    assert.equal(nodes[1].actions['move-down'].disabled, true);
    nodes[1].duration.value = '500';
    nodes[1].duration.dispatch('change');
    assert.deepEqual(h.store.getState().sequence.steps.map((s) => s.duration_ms), [65535, 500]);
    nodes[1].actions['move-up'].dispatch('click');
    assert.deepEqual(h.store.getState().sequence.steps.map((s) => s.duration_ms), [500, 65535]);
    nodes = h.editor.getStepNodes();
    nodes[0].actions.remove.dispatch('click');
    assert.deepEqual(h.store.getState().sequence.steps.map((s) => s.duration_ms), [65535]);

    // Loop mode/count behaviour.
    h.elements.get('sequence-loop-mode').value = String(LOOP_MODE.REPEAT);
    h.elements.get('sequence-loop-mode').dispatch('change');
    assert.equal(h.store.getState().sequence.loop_count, 1);
    assert.equal(h.elements.get('sequence-loop-count').disabled, false);
    h.elements.get('sequence-loop-count').value = '4';
    h.elements.get('sequence-loop-count').dispatch('change');
    assert.equal(h.store.getState().sequence.loop_count, 4);
    h.elements.get('sequence-loop-mode').value = String(LOOP_MODE.FOREVER);
    h.elements.get('sequence-loop-mode').dispatch('change');
    assert.equal(h.store.getState().sequence.loop_count, 0);
    assert.equal(h.elements.get('sequence-loop-count').value, '0');
    assert.equal(h.elements.get('sequence-loop-count').disabled, true);
  } finally {
    h.unsubscribe();
  }
});

test('mounted editor exports and imports JSON round-trip and reports import errors', async () => {
  const h = makeEditorHarness();
  try {
    h.elements.get('sequence-add-step').dispatch('click');
    h.elements.get('sequence-add-step').dispatch('click');
    const node = h.editor.getStepNodes()[0];
    node.duration.value = '750';
    node.duration.dispatch('change');
    node.motors[2].inputs.phase_deg.value = '270';
    node.motors[2].inputs.phase_deg.dispatch('change');
    node.motors[0].waveform.value = String(WAVEFORM.PULSE);
    node.motors[0].waveform.dispatch('change');
    h.elements.get('sequence-loop-mode').value = String(LOOP_MODE.REPEAT);
    h.elements.get('sequence-loop-mode').dispatch('change');
    h.elements.get('sequence-loop-count').value = '2';
    h.elements.get('sequence-loop-count').dispatch('change');
    const expected = cloneSequence(h.store.getState().sequence);

    h.elements.get('sequence-export-button').dispatch('click');
    assert.equal(h.downloads.length, 1);
    assert.equal(h.downloads[0].filename, 'bluewave-sequence.json');
    assert.equal(h.downloads[0].mime, 'application/json');
    const exportedText = h.downloads[0].text;

    // Mutate the editor, then import the exported JSON and verify exact restore.
    h.elements.get('sequence-add-step').dispatch('click');
    assert.equal(h.store.getState().sequence.steps.length, 3);
    const parsed = await h.editor.importText(exportedText);
    assert.ok(parsed);
    assert.deepEqual(h.store.getState().sequence, expected);
    assert.equal(h.store.getState().error, null);
    assert.match(h.elements.get('sequence-upload-progress-text').textContent, /Imported 2 step/);

    const beforeBad = cloneSequence(h.store.getState().sequence);
    const result = await h.editor.importText('{"format":"bluewave-sequence","version":1}');
    assert.equal(result, null);
    assert.deepEqual(h.store.getState().sequence, beforeBad);
    assert.equal(h.store.getState().error.kind, 'unknown');
    assert.match(h.store.getState().error.message, /Sequence import failed/);

    // Imported JSON above the 250 Hz tactile ceiling is rejected clearly and
    // never enters the editor or upload path.
    const overCapDoc = JSON.parse(exportedText);
    overCapDoc.steps[0].motors[0].frequency_hz = 1000;
    const overCap = await h.editor.importText(JSON.stringify(overCapDoc));
    assert.equal(overCap, null);
    assert.deepEqual(h.store.getState().sequence, beforeBad);
    assert.match(h.store.getState().error.message, /1000 Hz.*250 Hz maximum.*UI tactile ceiling/);

    // Empty sequence export is refused with a plain error.
    h.store.setState({ sequence: createInitialSequence(), error: null });
    h.elements.get('sequence-export-button').dispatch('click');
    assert.equal(h.downloads.length, 1);
    assert.match(h.store.getState().error.message, /Sequence export failed.*at least one step/i);
  } finally {
    h.unsubscribe();
  }
});

test('mounted editor wires upload/play/stop, truthfully shows playing banner, and disables offline', async () => {
  const h = makeEditorHarness();
  try {
    h.elements.get('sequence-add-step').dispatch('click');
    assert.equal(h.elements.get('sequence-upload-button').disabled, true);
    assert.equal(h.elements.get('sequence-play-button').disabled, true);
    assert.equal(h.elements.get('sequence-stop-button').disabled, true);

    h.store.setState({
      connection: 'connected',
      deviceInfo: INFO,
      status: status({ mode: MODE.IDLE, seq_step_count: 1 }),
    });
    assert.equal(h.elements.get('sequence-upload-button').disabled, false);
    assert.equal(h.elements.get('sequence-play-button').disabled, false);
    assert.equal(h.elements.get('sequence-stop-button').disabled, true);
    assert.equal(h.elements.get('sequence-playing-banner').hidden, true);

    h.elements.get('sequence-upload-button').dispatch('click');
    assert.equal(h.calls.upload, 1);
    h.elements.get('sequence-play-button').dispatch('click');
    assert.equal(h.calls.play, 1);
    h.elements.get('sequence-stop-button').dispatch('click');
    assert.equal(h.calls.stop, 0, 'disabled Stop does not fire');

    // Device-reported playing state drives banner and live/sequence indicator.
    h.store.setState({
      status: status({
        mode: MODE.SEQUENCE,
        seq_step_count: 1,
        seq_loop_mode: LOOP_MODE.FOREVER,
        seq_current_step: 0,
        seq_loops_completed: 3,
      }),
    });
    assert.equal(h.elements.get('sequence-playing-banner').hidden, false);
    assert.match(
      h.elements.get('sequence-playing-banner').textContent,
      /playing on the device — safe to close this page/,
    );
    assert.equal(h.elements.get('sequence-mode-indicator').dataset.mode, 'sequence');
    assert.match(h.elements.get('sequence-mode-indicator').textContent, /autonomously/i);
    assert.equal(h.elements.get('sequence-upload-button').disabled, true);
    assert.equal(h.elements.get('sequence-stop-button').disabled, false);
    h.elements.get('sequence-stop-button').dispatch('click');
    assert.equal(h.calls.stop, 1);

    // Upload progress makes editing controls disabled and enables cancel until commit.
    h.store.setState({
      status: status({ mode: MODE.IDLE, seq_step_count: 1 }),
      sequenceUpload: {
        ...createIdleUploadState(),
        active: true,
        phase: 'append',
        completedCommands: 1,
        totalCommands: 3,
        appendedSteps: 1,
        totalSteps: 2,
      },
    });
    assert.equal(h.elements.get('sequence-upload-progress-wrap').hidden, false);
    assert.equal(h.elements.get('sequence-upload-progress').value, '33');
    assert.equal(h.elements.get('sequence-upload-cancel').hidden, false);
    assert.equal(h.elements.get('sequence-upload-cancel').disabled, false);
    assert.equal(h.elements.get('sequence-add-step').disabled, true);
    assert.equal(h.editor.getStepNodes()[0].duration.disabled, true);
    h.elements.get('sequence-upload-cancel').dispatch('click');
    assert.equal(h.calls.cancel, 1);

    h.store.setState({
      sequenceUpload: {
        ...createIdleUploadState(),
        active: true,
        phase: 'commit',
        completedCommands: 2,
        totalCommands: 3,
        appendedSteps: 2,
        totalSteps: 2,
      },
    });
    assert.equal(h.elements.get('sequence-upload-cancel').disabled, true);
    h.store.setState({ sequenceUpload: createIdleUploadState({ message: 'Upload complete.' }) });
    assert.equal(h.elements.get('sequence-upload-progress-text').textContent, 'Upload complete.');
    assert.equal(h.elements.get('sequence-add-step').disabled, false);

    // Disconnecting again disables device controls but preserves local authoring.
    h.store.setState({ connection: 'disconnected', deviceInfo: null, status: null });
    assert.equal(h.elements.get('sequence-upload-button').disabled, true);
    assert.equal(h.elements.get('sequence-play-button').disabled, true);
    assert.equal(h.elements.get('sequence-stop-button').disabled, true);
    assert.equal(h.elements.get('sequence-playing-banner').hidden, true);
    assert.equal(h.elements.get('sequence-add-step').disabled, false);
  } finally {
    h.unsubscribe();
  }
});

// ---------------------------------------------------------------------------
// App-level integration through the real transport with a fake GATT responder
// ---------------------------------------------------------------------------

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

function makeFakeSequenceGatt() {
  const commands = [];
  const requestCalls = [];
  const state = {
    active: { steps: [], loop_mode: LOOP_MODE.ONCE, loop_count: 0 },
    staging: [],
    status: status({ mode: MODE.IDLE }),
    failNextAppend: false,
    failNextCommit: false,
    delayNextAppendMs: 0,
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
  const statusChar = tx;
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
      if (uuid === p.STATUS_TX_UUID) return statusChar;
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

function makeFakeSequenceAppDocument(navigatorObj) {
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
  add('sequence-playing-banner', 'p');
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

test('initApp uploads, plays, stops, cancels, resyncs and reports commit/append errors truthfully', async () => {
  const fake = makeFakeSequenceGatt();
  const { doc, elements } = makeFakeSequenceAppDocument(fake.navigatorObj);
  const app = initApp(doc);
  const opcodes = () =>
    fake.commands
      .map((command) => command.opcode)
      .filter((opcode) =>
        [
          OPCODE.INFO,
          OPCODE.GET_STATUS,
          OPCODE.SEQ_CLEAR,
          OPCODE.SEQ_APPEND,
          OPCODE.SEQ_COMMIT,
          OPCODE.SEQ_START,
          OPCODE.SEQ_STOP,
        ].includes(opcode),
      );
  try {
    elements.get('connect-button').dispatch('click');
    await waitUntil(
      () =>
        app.store.getState().connection === 'connected' &&
        app.store.getState().status !== null,
      'connected with status',
    );
    assert.equal(app.store.getState().deviceInfo.name, 'BlueWave');

    elements.get('sequence-add-step').dispatch('click');
    elements.get('sequence-add-step').dispatch('click');
    const duration = elements
      .get('sequence-steps')
      .querySelector('[data-step-field="duration_ms"]');
    duration.value = '600';
    duration.dispatch('change');
    assert.equal(app.store.getState().sequence.steps[0].duration_ms, 600);

    elements.get('sequence-upload-button').dispatch('click');
    await waitUntil(
      () =>
        app.store.getState().sequenceUpload.message.includes('Uploaded and committed') &&
        app.store.getState().status.seq_step_count === 2,
      'upload committed and status refreshed',
    );
    assert.equal(fake.state.active.steps.length, 2);
    assert.equal(fake.state.active.steps[0].duration_ms, 600);
    assert.equal(fake.state.active.loop_mode, LOOP_MODE.ONCE);
    assert.deepEqual(opcodes(), [
      OPCODE.INFO,
      OPCODE.GET_STATUS,
      OPCODE.SEQ_CLEAR,
      OPCODE.SEQ_APPEND,
      OPCODE.SEQ_COMMIT,
      OPCODE.GET_STATUS,
    ]);
    assert.equal(app.store.getState().error, null);
    assert.equal(elements.get('error-message').hidden, true);
    assert.match(
      elements.get('sequence-device-status').textContent,
      /Device active sequence: 2 step\(s\)/,
    );

    // Commit-stage failure is reported as unconfirmed, not as "previous sequence unchanged".
    fake.state.failNextCommit = true;
    elements.get('sequence-upload-button').dispatch('click');
    await waitUntil(
      () =>
        app.store.getState().error &&
        app.store.getState().error.code === p.ERR_INVALID_STATE,
      'commit error surfaced',
    );
    assert.match(
      app.store.getState().sequenceUpload.message,
      /atomic commit.*unconfirmed/i,
    );
    assert.doesNotMatch(
      app.store.getState().sequenceUpload.message,
      /previous active sequence on the device is unchanged/i,
    );
    assert.equal(app.store.getState().status.seq_step_count, 2);
    assert.equal(fake.state.active.steps.length, 2);
    assert.match(
      elements.get('error-message').textContent,
      /ERR_INVALID_STATE/,
    );

    // Play uses SEQ_START, re-reads status and shows the autonomous banner.
    elements.get('sequence-play-button').dispatch('click');
    await waitUntil(
      () =>
        app.store.getState().status.mode === MODE.SEQUENCE &&
        elements.get('sequence-playing-banner').hidden === false,
      'playing status from device',
    );
    assert.match(
      elements.get('sequence-playing-banner').textContent,
      /playing on the device — safe to close this page/,
    );
    assert.equal(elements.get('sequence-upload-button').disabled, true);
    assert.equal(elements.get('sequence-stop-button').disabled, false);
    assert.equal(app.store.getState().error, null);
    assert.deepEqual(opcodes().slice(-2), [OPCODE.SEQ_START, OPCODE.GET_STATUS]);

    // Disconnect while playing: device continues; reconnect resyncs truthfully.
    elements.get('disconnect-button').dispatch('click');
    await waitUntil(
      () => app.store.getState().connection === 'disconnected',
      'disconnected',
    );
    assert.equal(app.store.getState().status, null);
    assert.equal(elements.get('sequence-playing-banner').hidden, true);
    assert.equal(elements.get('sequence-upload-button').disabled, true);
    assert.equal(elements.get('sequence-stop-button').disabled, true);
    assert.equal(fake.state.status.mode, MODE.SEQUENCE);

    elements.get('connect-button').dispatch('click');
    await waitUntil(
      () =>
        app.store.getState().connection === 'connected' &&
        app.store.getState().status?.mode === MODE.SEQUENCE &&
        elements.get('sequence-playing-banner').hidden === false,
      'reconnect resynced playing status',
    );
    assert.match(
      elements.get('sequence-playing-banner').textContent,
      /safe to close this page/,
    );
    assert.equal(elements.get('sequence-stop-button').disabled, false);
    assert.equal(elements.get('sequence-upload-button').disabled, true);

    elements.get('sequence-stop-button').dispatch('click');
    await waitUntil(
      () =>
        app.store.getState().status.mode === MODE.IDLE &&
        elements.get('sequence-playing-banner').hidden === true,
      'stopped via device status',
    );
    assert.equal(app.store.getState().status.seq_step_count, 2);
    assert.equal(elements.get('sequence-stop-button').disabled, true);
    assert.equal(elements.get('sequence-play-button').disabled, false);

    // Cancel mid-upload while an append is delayed: no commit, previous active table kept.
    const commitsBeforeCancel = fake.commands.filter(
      (command) => command.opcode === OPCODE.SEQ_COMMIT,
    ).length;
    fake.state.delayNextAppendMs = 40;
    elements.get('sequence-upload-button').dispatch('click');
    await waitUntil(
      () =>
        app.store.getState().sequenceUpload.phase === 'append' &&
        elements.get('sequence-upload-cancel').hidden === false &&
        elements.get('sequence-upload-cancel').disabled === false,
      'cancel available during delayed append',
    );
    assert.equal(elements.get('sequence-add-step').disabled, true);
    elements.get('sequence-upload-cancel').dispatch('click');
    await waitUntil(
      () => app.store.getState().sequenceUpload.message.includes('cancelled'),
      'cancelled upload message',
    );
    await waitUntil(
      () => elements.get('sequence-add-step').disabled === false,
      'editing unlocked after cancel',
    );
    assert.equal(
      fake.commands.filter((command) => command.opcode === OPCODE.SEQ_COMMIT).length,
      commitsBeforeCancel,
    );
    assert.equal(fake.state.active.steps.length, 2);
    assert.equal(app.store.getState().status.seq_step_count, 2);
    assert.equal(app.store.getState().error, null);
    assert.equal(elements.get('sequence-upload-cancel').hidden, true);
    assert.match(
      app.store.getState().sequenceUpload.message,
      /previous active sequence on the device is unchanged/,
    );

    // Pre-commit append error: plain protocol error, no commit, previous active table kept.
    fake.state.failNextAppend = true;
    elements.get('sequence-upload-button').dispatch('click');
    await waitUntil(
      () =>
        app.store.getState().error &&
        app.store.getState().error.code === p.ERR_OUT_OF_RANGE,
      'append error surfaced',
    );
    assert.equal(
      fake.commands.filter((command) => command.opcode === OPCODE.SEQ_COMMIT).length,
      commitsBeforeCancel,
    );
    assert.equal(fake.state.active.steps.length, 2);
    assert.equal(app.store.getState().status.seq_step_count, 2);
    assert.match(
      app.store.getState().sequenceUpload.message,
      /previous active sequence on the device is unchanged/,
    );
    assert.match(elements.get('error-message').textContent, /ERR_OUT_OF_RANGE/);
    assert.equal(elements.get('sequence-upload-button').disabled, false);

    // Disconnect during an in-flight append: upload fails cleanly, no commit sent.
    fake.state.delayNextAppendMs = 50;
    elements.get('sequence-upload-button').dispatch('click');
    await waitUntil(
      () => app.store.getState().sequenceUpload.phase === 'append',
      'append in flight before disconnect',
    );
    elements.get('disconnect-button').dispatch('click');
    await waitUntil(
      () =>
        app.store.getState().connection === 'disconnected' &&
        app.store.getState().error &&
        app.store.getState().error.kind === 'disconnected',
      'disconnect interrupted upload',
    );
    assert.equal(
      fake.commands.filter((command) => command.opcode === OPCODE.SEQ_COMMIT).length,
      commitsBeforeCancel,
    );
    assert.equal(fake.state.active.steps.length, 2);
    assert.match(
      app.store.getState().sequenceUpload.message,
      /previous active sequence on the device is unchanged/,
    );
    assert.equal(elements.get('sequence-upload-button').disabled, true);
    assert.equal(elements.get('sequence-play-button').disabled, true);
    assert.equal(elements.get('sequence-add-step').disabled, false);
  } finally {
    const current = app.getSession();
    if (current) await current.disconnect();
  }
});
