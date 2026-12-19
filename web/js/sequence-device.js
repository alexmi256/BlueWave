/**
 * Pure sequence upload flow, playback state view and device-reported status
 * derivation. Uses the protocol codec's command argument shapes (no byte
 * encoding here) so the browser transport and Node tests share one path.
 */

import {
  LOOP_MODE,
  MAX_SEQUENCE_STEPS,
  MAX_STEPS_PER_APPEND,
  MODE,
  OPCODE,
  PATTERN_KIND,
} from './protocol.js';
import {
  SequenceValidationError,
  cloneSequence,
  createInitialSequence,
  formatDurationMs,
  sequenceLimitsFromInfo,
  sequenceTotalDurationMs,
  validateSequence,
} from './sequence-model.js';
import { reportedMaxAmplitudePct } from './quick-patterns.js';
import {
  FIRMWARE_PATTERN_BANNER_TEXT,
  FIRMWARE_PATTERN_PROBE_FAILED_NOTE,
  FIRMWARE_PATTERN_UNSUPPORTED_NOTE,
  createInactivePatternStatus,
  describeFirmwarePatternParams,
} from './firmware-patterns.js';
import {
  RANDOM_SEQUENCE_BANNER_TEXT,
  RANDOM_SEQUENCE_PROBE_PENDING_NOTE,
  RANDOM_SEQUENCE_UNSUPPORTED_NOTE,
} from './random-patterns.js';

export const PLAYING_BANNER_TEXT =
  'Sequence playing on the device — safe to close this page. Playback is autonomous and continues if this page disconnects or closes.';

export const PREEMPTION_HINT =
  'Live motor/global commands and run/stop controls preempt a playing sequence and switch the device to live mode. SEQ_STOP ramps down and returns to idle. Stop a playing sequence before uploading and committing a new one.';

export const MODE_LABELS = Object.freeze({
  [MODE.IDLE]: 'Idle',
  [MODE.LIVE]: 'Live',
  [MODE.SEQUENCE]: 'Sequence',
  [MODE.STOPPED]: 'Stopped',
});

export const LOOP_MODE_LABELS = Object.freeze({
  [LOOP_MODE.ONCE]: 'ONCE',
  [LOOP_MODE.REPEAT]: 'REPEAT',
  [LOOP_MODE.FOREVER]: 'FOREVER',
});

/** Thrown when the client cancels an upload before SEQ_COMMIT is sent. */
export class SequenceUploadCancelledError extends Error {
  constructor(message = 'Sequence upload was cancelled before commit.') {
    super(message);
    this.name = 'SequenceUploadCancelledError';
    this.kind = 'cancelled';
  }
}

/** Idle/all-done upload progress snapshot kept in the page store. */
export function createIdleUploadState(overrides = {}) {
  return {
    active: false,
    phase: 'idle',
    completedCommands: 0,
    totalCommands: 0,
    appendedSteps: 0,
    totalSteps: 0,
    cancelRequested: false,
    message: '',
    ...overrides,
  };
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isSignalAborted(signal) {
  if (!signal) return false;
  if (signal.aborted === true) return true;
  if (typeof signal.isAborted === 'function') return signal.isAborted() === true;
  return false;
}

/**
 * Validate a sequence and build the exact ordered device commands for an
 * atomic staged upload: SEQ_CLEAR, SEQ_APPEND in ≤8-step chunks, SEQ_COMMIT.
 */
export function planSequenceUpload(sequence, limits) {
  const validation = validateSequence(sequence, limits);
  if (!validation.valid) {
    const first = validation.errors[0];
    throw new SequenceValidationError(
      first ? `${first.field ? `${first.field}: ` : ''}${first.message}` : 'Sequence is invalid.',
      { field: first?.field ?? null, errors: validation.errors },
    );
  }
  const normalized = validation.normalized;
  const commands = [
    {
      opcode: OPCODE.SEQ_CLEAR,
      args: {},
      phase: 'clear',
      stepCount: 0,
      appendedStepsBefore: 0,
    },
  ];
  for (let offset = 0; offset < normalized.steps.length; offset += MAX_STEPS_PER_APPEND) {
    const chunk = normalized.steps.slice(offset, offset + MAX_STEPS_PER_APPEND);
    commands.push({
      opcode: OPCODE.SEQ_APPEND,
      args: { start_index: offset, steps: chunk },
      phase: 'append',
      stepCount: chunk.length,
      appendedStepsBefore: offset,
    });
  }
  commands.push({
    opcode: OPCODE.SEQ_COMMIT,
    args: { loop_mode: normalized.loop_mode, loop_count: normalized.loop_count },
    phase: 'commit',
    stepCount: 0,
    appendedStepsBefore: normalized.steps.length,
  });
  return {
    sequence: normalized,
    commands,
    totalSteps: normalized.steps.length,
  };
}

/**
 * Execute an atomic staged sequence upload sequentially. Every command is
 * awaited (its RESPONSE frame) before the next is sent. Validation errors and
 * cancellation before SEQ_COMMIT never send SEQ_COMMIT, so the previous active
 * table on the device is unaffected.
 *
 * @param {object} sequence
 * @param {object} options
 * @param {(opcode:number, args:object) => Promise<unknown>} options.sendCommand
 * @param {object} [options.limits]
 * @param {{aborted?:boolean, isAborted?:() => boolean}|null} [options.signal]
 * @param {(progress:object) => void} [options.onProgress]
 */
export async function uploadSequenceToDevice(sequence, options = {}) {
  const { sendCommand, limits, signal = null, onProgress = null } = options;
  if (typeof sendCommand !== 'function') {
    throw new TypeError('uploadSequenceToDevice requires a sendCommand function');
  }
  const plan = planSequenceUpload(sequence, limits);
  const totalCommands = plan.commands.length;
  const totalSteps = plan.totalSteps;

  const emit = (phase, completedCommands, appendedSteps) => {
    if (typeof onProgress !== 'function') return;
    onProgress({
      active: phase !== 'done',
      phase,
      completedCommands,
      totalCommands,
      appendedSteps,
      totalSteps,
      cancelRequested: isSignalAborted(signal),
      message: '',
    });
  };

  if (isSignalAborted(signal)) {
    throw new SequenceUploadCancelledError();
  }
  emit('clear', 0, 0);
  let appendedSteps = 0;
  for (let index = 0; index < plan.commands.length; index += 1) {
    if (isSignalAborted(signal)) {
      if (typeof onProgress === 'function') {
        onProgress({
          active: false,
          phase: 'cancelled',
          completedCommands: index,
          totalCommands,
          appendedSteps,
          totalSteps,
          cancelRequested: true,
          message: '',
        });
      }
      throw new SequenceUploadCancelledError();
    }
    const command = plan.commands[index];
    if (index > 0) {
      emit(command.phase, index, appendedSteps);
    }
    await sendCommand(command.opcode, command.args);
    if (command.phase === 'append') {
      appendedSteps += command.stepCount;
    }
    if (index === plan.commands.length - 1) {
      emit('done', totalCommands, totalSteps);
    }
  }
  return {
    stepCount: totalSteps,
    loop_mode: plan.sequence.loop_mode,
    loop_count: plan.sequence.loop_count,
    commandsSent: totalCommands,
    appendedSteps: totalSteps,
  };
}

export function uploadProgressText(progress) {
  if (!progress) return '';
  if (progress.message) return progress.message;
  const steps = progress.totalSteps ?? 0;
  const appended = progress.appendedSteps ?? 0;
  const completed = progress.completedCommands ?? 0;
  const total = progress.totalCommands ?? 0;
  switch (progress.phase) {
    case 'prepare':
      return `Preparing upload of ${steps} step(s)…`;
    case 'clear':
      return `Clearing device staging buffer… (0/${total || '?'} commands)`;
    case 'append':
      return `Uploading steps with per-command acknowledgement: ${appended}/${steps} step(s) appended (${completed}/${total} commands).`;
    case 'commit':
      return `Committing ${steps} step(s) atomically on the device…`;
    case 'stop':
      return 'Stopping the currently playing sequence before replacing it…';
    case 'start':
      return 'Upload committed; sending SEQ_START for the quick pattern…';
    case 'committed':
      return `Upload complete: ${steps} step(s) committed. Reading device status…`;
    case 'done':
      return `Upload complete: ${steps} step(s) committed.`;
    default:
      return progress.active ? 'Uploading sequence…' : '';
  }
}

export function loopModeDescription(loopMode, loopCount) {
  if (loopMode === LOOP_MODE.ONCE) return 'ONCE (one pass)';
  if (loopMode === LOOP_MODE.REPEAT) {
    const count = Number.isInteger(loopCount) && loopCount > 0 ? loopCount : 1;
    return `REPEAT (${count} pass${count === 1 ? '' : 'es'})`;
  }
  if (loopMode === LOOP_MODE.FOREVER) return 'FOREVER (loops until stopped)';
  return `Unknown loop mode (${loopMode})`;
}

function describeMode(status, connected) {
  if (!status) {
    return {
      mode: null,
      modeKind: 'unknown',
      modeLabel: 'Unknown',
      liveVsSequenceText: connected
        ? 'Waiting for device status…'
        : 'Device mode unavailable while disconnected.',
    };
  }
  switch (status.mode) {
    case MODE.IDLE:
      return {
        mode: status.mode,
        modeKind: 'idle',
        modeLabel: MODE_LABELS[MODE.IDLE],
        liveVsSequenceText:
          'Idle mode — silent; no live output or sequence is running.',
      };
    case MODE.LIVE:
      return {
        mode: status.mode,
        modeKind: 'live',
        modeLabel: MODE_LABELS[MODE.LIVE],
        liveVsSequenceText:
          'Live mode — output follows this page’s live controls and is leased to the Bluetooth link.',
      };
    case MODE.SEQUENCE:
      return {
        mode: status.mode,
        modeKind: 'sequence',
        modeLabel: MODE_LABELS[MODE.SEQUENCE],
        liveVsSequenceText:
          'Sequence mode — the device is playing its committed sequence autonomously, not driven by this page.',
      };
    case MODE.STOPPED:
      return {
        mode: status.mode,
        modeKind: 'stopped',
        modeLabel: MODE_LABELS[MODE.STOPPED],
        liveVsSequenceText:
          'Stopped mode — output is latched silent until an explicit run or sequence start.',
      };
    default:
      return {
        mode: status.mode,
        modeKind: 'unknown',
        modeLabel: `Unknown (${status.mode})`,
        liveVsSequenceText: `Unknown device mode (${status.mode}).`,
      };
  }
}

function deviceSummary(status) {
  if (!status) return 'No device status loaded.';
  const count = status.seq_step_count;
  const loop = loopModeDescription(status.seq_loop_mode, status.seq_loop_count);
  if (status.mode === MODE.SEQUENCE) {
    const current =
      Number.isInteger(status.seq_current_step) && status.seq_current_step !== 0xffff
        ? status.seq_current_step + 1
        : '?';
    return `Device playing: step ${current} of ${count}, loop ${loop}, loops completed ${status.seq_loops_completed}.`;
  }
  if (count === 0) {
    return 'Device active sequence: none committed (0 steps).';
  }
  return `Device active sequence: ${count} step(s), loop ${loop}. Not playing (${MODE_LABELS[status.mode] ?? 'unknown'} mode).`;
}

/**
 * Pure view model for the sequence editor/playback card. All playback state
 * comes from the device-reported `status`; nothing here sets optimistic state.
 */
export function buildSequenceViewModel(state) {
  const safe = isPlainObject(state) ? state : {};
  const info = safe.deviceInfo ?? null;
  const status = safe.status ?? null;
  const connection = safe.connection ?? 'disconnected';
  const connected = connection === 'connected';
  const limits = sequenceLimitsFromInfo(info);
  const sequence = isPlainObject(safe.sequence) ? safe.sequence : createInitialSequence();
  const steps = Array.isArray(sequence.steps) ? sequence.steps : [];
  const validation = validateSequence(sequence, limits);
  const upload = isPlainObject(safe.sequenceUpload)
    ? { ...createIdleUploadState(), ...safe.sequenceUpload }
    : createIdleUploadState();
  const uploading = upload.active === true;
  const totalDurationMs = sequenceTotalDurationMs(sequence);
  const modeInfo = describeMode(status, connected);
  const playing = Boolean(status && status.mode === MODE.SEQUENCE);
  const activeStepCount = status ? status.seq_step_count : null;
  const canAddMore = steps.length < limits.max_steps;

  let uploadDisabledReason = '';
  if (!connected) {
    uploadDisabledReason = 'Connect to the device to upload.';
  } else if (!info || !status) {
    uploadDisabledReason = 'Waiting for device info and status.';
  } else if (uploading) {
    uploadDisabledReason = 'An upload is already in progress.';
  } else if (playing) {
    uploadDisabledReason = 'Stop the playing sequence before uploading and committing a new one.';
  } else if (!validation.valid) {
    const first = validation.errors[0];
    uploadDisabledReason = first
      ? `Fix the sequence first: ${first.field ? `${first.field}: ` : ''}${first.message}`
      : 'Fix the sequence first.';
  }
  const canUpload = uploadDisabledReason === '';

  const canEditSteps = !uploading;
  const canCancel =
    uploading &&
    upload.phase !== 'commit' &&
    upload.phase !== 'start' &&
    upload.phase !== 'committed' &&
    !upload.cancelRequested;
  const presetBusy = Boolean(
    safe.presetLibrary && (safe.presetLibrary.busy || safe.presetLibrary.loading),
  );
  const patternBusy = safe.patternBusy === true;
  const patternProbePending = Boolean(
    connected &&
      info &&
      status &&
      Object.prototype.hasOwnProperty.call(safe, 'patternSupport') &&
      safe.patternSupport === 'unknown',
  );
  const patternSupport =
    safe.patternSupport === 'supported' ||
    safe.patternSupport === 'unsupported' ||
    safe.patternSupport === 'error'
      ? safe.patternSupport
      : 'unknown';
  const patternProbeError =
    isPlainObject(safe.patternProbeError) ? safe.patternProbeError : null;
  const patternStatus = isPlainObject(safe.patternStatus)
    ? { ...createInactivePatternStatus(), ...safe.patternStatus }
    : createInactivePatternStatus();
  const patternNotice =
    typeof safe.patternNotice === 'string' ? safe.patternNotice : '';
  let baseQuickPatternDisabledReason = '';
  if (!connected) {
    baseQuickPatternDisabledReason =
      'Connect to the device to try a quick pattern loop.';
  } else if (!info || !status) {
    baseQuickPatternDisabledReason = 'Waiting for device info and status.';
  } else if (uploading) {
    baseQuickPatternDisabledReason = 'Wait for the current upload to finish.';
  } else if (presetBusy) {
    baseQuickPatternDisabledReason =
      'Wait for the current preset operation to finish.';
  } else if (patternBusy) {
    baseQuickPatternDisabledReason =
      'Wait for the current firmware pattern command to finish.';
  } else if (patternProbePending) {
    baseQuickPatternDisabledReason = 'Checking firmware pattern support…';
  }

  // Random Sequence kind 5 has its own GET_FEATURES bit0 feature flag; a
  // missing/unsupported/error probe is cached false and never falls back to
  // a sequence upload.
  let randomPatternSupport = 'unsupported';
  if (
    safe.randomPatternSupport === 'supported' ||
    safe.randomPatternSupported === true
  ) {
    randomPatternSupport = 'supported';
  } else if (
    safe.randomPatternSupport === 'unknown' ||
    safe.randomPatternProbePending === true
  ) {
    randomPatternSupport = 'unknown';
  } else {
    randomPatternSupport = 'unsupported';
  }
  const randomPatternProbePending = Boolean(
    connected && info && status && randomPatternSupport === 'unknown',
  );
  const randomPatternSupported = randomPatternSupport === 'supported';
  let randomSequenceDisabledReason = '';
  let randomSequenceDisabledCode = '';
  if (!connected) {
    randomSequenceDisabledReason =
      'Connect to the device to try Random Sequence.';
    randomSequenceDisabledCode = 'disconnected';
  } else if (!info || !status) {
    randomSequenceDisabledReason =
      'Waiting for device info and status before Random Sequence.';
    randomSequenceDisabledCode = 'not-ready';
  } else if (uploading) {
    randomSequenceDisabledReason = 'Wait for the current upload to finish.';
    randomSequenceDisabledCode = 'busy';
  } else if (presetBusy) {
    randomSequenceDisabledReason =
      'Wait for the current preset operation to finish.';
    randomSequenceDisabledCode = 'busy';
  } else if (patternBusy) {
    randomSequenceDisabledReason =
      'Wait for the current firmware pattern command to finish.';
    randomSequenceDisabledCode = 'busy';
  } else if (randomPatternProbePending) {
    randomSequenceDisabledReason = RANDOM_SEQUENCE_PROBE_PENDING_NOTE;
    randomSequenceDisabledCode = 'probe-pending';
  } else if (!randomPatternSupported) {
    randomSequenceDisabledReason = RANDOM_SEQUENCE_UNSUPPORTED_NOTE;
    randomSequenceDisabledCode = 'random-unsupported';
  } else if (patternProbePending) {
    randomSequenceDisabledReason = 'Checking firmware pattern support…';
    randomSequenceDisabledCode = 'probe-pending';
  } else if (patternSupport === 'error') {
    randomSequenceDisabledReason = `${FIRMWARE_PATTERN_PROBE_FAILED_NOTE}${
      patternProbeError && patternProbeError.message
        ? ` ${patternProbeError.message}`
        : ''
    }`;
    randomSequenceDisabledCode = 'pattern-probe-failed';
  } else if (patternSupport !== 'supported') {
    randomSequenceDisabledReason = FIRMWARE_PATTERN_UNSUPPORTED_NOTE;
    randomSequenceDisabledCode = 'unsupported';
  }
  const canRunRandomSequence = randomSequenceDisabledReason === '';
  const randomPatternNoteText =
    connected && info && status ? randomSequenceDisabledReason : '';
  const patternProbeFailureReason =
    patternSupport === 'error'
      ? `${FIRMWARE_PATTERN_PROBE_FAILED_NOTE}${
          patternProbeError && patternProbeError.message
            ? ` ${patternProbeError.message}`
            : ''
        }`
      : '';
  const quickPatternDisabledReason =
    baseQuickPatternDisabledReason || patternProbeFailureReason;
  const canRunQuickPattern = quickPatternDisabledReason === '';
  const maxAmplitudeCeilingPct = reportedMaxAmplitudePct(info);
  let maxAmpTestDisabledReason = baseQuickPatternDisabledReason;
  if (!maxAmpTestDisabledReason && maxAmplitudeCeilingPct === null) {
    maxAmpTestDisabledReason = info
      ? 'Device INFO did not report max_amplitude_pct; max-amplitude test unavailable.'
      : 'Waiting for device INFO.max_amplitude_pct; max-amplitude test unavailable.';
  }
  const canRunMaxAmpTest = maxAmpTestDisabledReason === '';
  const firmwarePatternActive = Boolean(
    patternSupport === 'supported' &&
      patternStatus.active === 1 &&
      connected &&
      status &&
      status.mode === MODE.LIVE,
  );
  const firmwarePatternParams = firmwarePatternActive
    ? patternStatus.params
    : null;
  const firmwareRandomPatternActive = Boolean(
    firmwarePatternActive &&
      firmwarePatternParams &&
      firmwarePatternParams.kind === PATTERN_KIND.RANDOM,
  );
  let firmwarePatternDescription = '';
  if (firmwarePatternParams) {
    try {
      firmwarePatternDescription = describeFirmwarePatternParams(
        firmwarePatternParams,
      );
    } catch {
      firmwarePatternDescription = '';
    }
  }
  let patternStopDisabledReason = '';
  if (!connected) {
    patternStopDisabledReason = 'Connect to stop a firmware pattern.';
  } else if (patternSupport !== 'supported') {
    patternStopDisabledReason =
      'Firmware patterns are not supported by this device.';
  } else if (patternBusy) {
    patternStopDisabledReason =
      'Wait for the current firmware pattern command to finish.';
  } else if (uploading) {
    patternStopDisabledReason = 'Wait for the current upload to finish.';
  } else if (!firmwarePatternActive) {
    patternStopDisabledReason = 'No firmware pattern is active.';
  }
  const canStopPattern = patternStopDisabledReason === '';
  let patternStatusText = '';
  if (connected && patternSupport === 'supported') {
    if (firmwarePatternActive) {
      if (firmwareRandomPatternActive) {
        patternStatusText = firmwarePatternDescription
          ? `Firmware pattern active — Random Sequence (live lease); Stop pattern sends PATTERN_OFF. Bounds: ${firmwarePatternDescription}`
          : RANDOM_SEQUENCE_BANNER_TEXT;
      } else {
        patternStatusText = firmwarePatternDescription
          ? `Firmware pattern active (${firmwarePatternDescription}) — runs while connected (live lease); Stop pattern sends PATTERN_OFF.`
          : FIRMWARE_PATTERN_BANNER_TEXT;
      }
    } else {
      patternStatusText = patternNotice;
    }
  } else if (connected && patternSupport === 'unsupported') {
    patternStatusText = FIRMWARE_PATTERN_UNSUPPORTED_NOTE;
  } else if (connected && patternSupport === 'error') {
    patternStatusText = `${FIRMWARE_PATTERN_PROBE_FAILED_NOTE}${
      patternProbeError && patternProbeError.message
        ? ` ${patternProbeError.message}`
        : ''
    }`;
  }
  const canPlay =
    connected &&
    Boolean(status) &&
    status.seq_step_count >= 1 &&
    !uploading;
  const canStop = connected && playing && !uploading;

  let validationText;
  if (!validation.valid) {
    const first = validation.errors[0];
    const extra = validation.errors.length > 1 ? ` (+${validation.errors.length - 1} more)` : '';
    validationText = `Cannot upload: ${first.field ? `${first.field}: ` : ''}${first.message}${extra}`;
  } else if (!connected) {
    validationText = `Valid sequence (${steps.length} step(s), total ${formatDurationMs(totalDurationMs)}). Connect to upload.`;
  } else if (playing) {
    validationText = `Valid sequence (${steps.length} step(s), total ${formatDurationMs(totalDurationMs)}). Device is playing — stop before upload.`;
  } else {
    validationText = `Valid sequence (${steps.length} step(s), total ${formatDurationMs(totalDurationMs)}). Ready to upload.`;
  }

  const totalCommands = upload.totalCommands ?? 0;
  const completedCommands = upload.completedCommands ?? 0;
  const uploadProgressPercent =
    upload.phase === 'done'
      ? 100
      : totalCommands > 0
        ? Math.min(100, Math.round((completedCommands / totalCommands) * 100))
        : 0;

  return {
    connected,
    connection,
    hasInfo: Boolean(info),
    hasStatus: Boolean(status),
    limits,
    sequence,
    validation,
    validationText,
    steps,
    stepCount: steps.length,
    maxSteps: limits.max_steps,
    canAddStep: canEditSteps && canAddMore,
    canEditSteps,
    canImport: canEditSteps,
    canExport: canEditSteps,
    totalDurationMs,
    totalDurationText: formatDurationMs(totalDurationMs),
    summaryText: `${steps.length}/${limits.max_steps} steps · total ${formatDurationMs(totalDurationMs)}`,
    loopMode: sequence.loop_mode,
    loopCount: sequence.loop_count,
    loopModeLabel: LOOP_MODE_LABELS[sequence.loop_mode] ?? 'UNKNOWN',
    loopModeText: loopModeDescription(sequence.loop_mode, sequence.loop_count),
    upload,
    uploading,
    canUpload,
    uploadDisabledReason,
    canCancel,
    canRunQuickPattern,
    quickPatternDisabledReason,
    randomPatternSupport,
    randomPatternProbePending,
    randomPatternSupported,
    canRunRandomSequence,
    randomSequenceDisabledReason,
    randomSequenceDisabledCode,
    randomPatternNoteText,
    canRunMaxAmpTest,
    maxAmpTestDisabledReason,
    maxAmplitudeCeilingPct,
    uploadProgressPercent,
    uploadProgressText: uploadProgressText(upload),
    uploadMessage: upload.message ?? '',
    mode: modeInfo.mode,
    modeKind: modeInfo.modeKind,
    modeLabel: modeInfo.modeLabel,
    liveVsSequenceText: firmwareRandomPatternActive
      ? 'Live mode — Random Sequence firmware pattern active; runs while connected under the live lease (PATTERN_OFF or disconnect ramps to silence).'
      : firmwarePatternActive
        ? 'Live mode — firmware pattern active; runs while connected under the live lease (PATTERN_OFF or disconnect ramps to silence).'
        : modeInfo.liveVsSequenceText,
    preemptionHint: PREEMPTION_HINT,
    playing,
    playingBannerVisible: playing || firmwarePatternActive,
    playingBannerText: playing
      ? PLAYING_BANNER_TEXT
      : firmwarePatternActive
        ? firmwareRandomPatternActive
          ? RANDOM_SEQUENCE_BANNER_TEXT
          : FIRMWARE_PATTERN_BANNER_TEXT
        : '',
    patternSupport,
    patternProbePending,
    firmwarePatternSupported: patternSupport === 'supported',
    firmwarePatternActive,
    firmwareRandomPatternActive,
    firmwarePatternParams,
    firmwarePatternDescription,
    randomPatternSupport,
    randomPatternSupported,
    randomPatternProbePending,
    randomSequenceDisabledCode,
    randomPatternNoteText,
    randomSequenceNoteText: randomPatternNoteText,
    patternStatus,
    patternNotice,
    patternProbeError,
    patternBusy,
    patternStatusText,
    canStopPattern,
    patternStopDisabledReason,
    deviceSummaryText: deviceSummary(status),
    activeStepCount,
    currentStep: status ? status.seq_current_step : 0xffff,
    loopsCompleted: status ? status.seq_loops_completed : 0,
    canPlay,
    canStop,
    deviceReported: status
      ? {
          mode: status.mode,
          playState: status.mode === MODE.SEQUENCE ? 1 : 0,
          activeStepCount: status.seq_step_count,
          currentStep: status.seq_current_step,
          loopMode: status.seq_loop_mode,
          loopCount: status.seq_loop_count,
          loopsCompleted: status.seq_loops_completed,
        }
      : null,
  };
}

/** Clone a sequence into editor defaults if a store lacks one. */
export function ensureSequence(sequence) {
  return sequence ? cloneSequence(sequence) : createInitialSequence();
}

export { MAX_SEQUENCE_STEPS };
