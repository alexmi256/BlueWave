/**
 * Sequence editor and playback control DOM component (issue W7a).
 *
 * Reuses the protocol codec's step schema via sequence-model.js and renders
 * device-reported playback state from sequence-device.js. Supports local
 * authoring offline, JSON import/export and delegates upload/play/stop to the
 * app callbacks (which talk to the BLE transport).
 */

import {
  DEFAULT_MOTOR_PARAMS,
  LOOP_MODE,
  WAVEFORM,
} from './protocol.js';
import {
  clampControlValue,
  parseControlValue,
} from './motor-controls.js';
import {
  clampLoopCountValue,
  clampStepDurationValue,
  formatDurationMs,
  parseSequenceJson,
  sequenceLimitsFromInfo,
  serializeSequenceJson,
  setSequenceLoopCount,
  setSequenceLoopMode,
  setStepDuration,
  setStepMotorField,
  addSequenceStep,
  duplicateSequenceStep,
  moveSequenceStep,
  removeSequenceStep,
} from './sequence-model.js';
import { buildSequenceViewModel, createIdleUploadState } from './sequence-device.js';
import { describeError } from './errors.js';

const MOTOR_NUMBER_FIELDS = [
  'frequency_hz',
  'amplitude_pct',
  'phase_deg',
  'ramp_ms',
];

const FIELD_LABELS = Object.freeze({
  frequency_hz: 'frequency (Hz)',
  amplitude_pct: 'amplitude (%)',
  phase_deg: 'phase (degrees)',
  ramp_ms: 'ramp (ms)',
});

function byId(doc, id) {
  return typeof doc.getElementById === 'function' ? doc.getElementById(id) : null;
}

function setText(el, text) {
  if (el) el.textContent = text;
}

function setDisabled(el, disabled) {
  if (el) el.disabled = Boolean(disabled);
}

function setHidden(el, hidden) {
  if (el) el.hidden = Boolean(hidden);
}

function fieldRange(field, limits) {
  if (field === 'frequency_hz') {
    return [limits.frequency_min_hz, limits.frequency_max_hz];
  }
  if (field === 'amplitude_pct') {
    return [limits.amplitude_min_pct, limits.amplitude_max_pct];
  }
  if (field === 'phase_deg') {
    return [limits.phase_min_deg, limits.phase_max_deg];
  }
  return [limits.ramp_min_ms, limits.ramp_max_ms];
}

function limitsKey(state) {
  const info = state && state.deviceInfo;
  if (!info) return 'defaults';
  return [
    info.min_frequency_hz,
    info.max_frequency_hz,
    info.min_ramp_ms,
    info.max_ramp_ms,
    info.max_amplitude_pct,
    info.max_sequence_steps,
    info.active_mask,
  ].join('|');
}

/** Browser download helper (Blob + temporary anchor, no server involved). */
export function downloadSequenceJson(doc, filename, text) {
  if (typeof Blob === 'undefined' || typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') {
    throw new Error('File downloads are not available in this browser.');
  }
  const blob = new Blob([text], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const anchor = doc.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  if (anchor.style) anchor.style.display = 'none';
  const body = doc.body ?? doc.documentElement;
  if (body && typeof body.appendChild === 'function') body.appendChild(anchor);
  if (typeof anchor.click === 'function') anchor.click();
  if (typeof anchor.remove === 'function') {
    anchor.remove();
  } else if (body && typeof body.removeChild === 'function') {
    body.removeChild(anchor);
  }
  URL.revokeObjectURL(url);
}

function findStepRoot(fragment) {
  if (fragment && typeof fragment.querySelector === 'function') {
    return fragment.querySelector('[data-role="sequence-step"]');
  }
  if (fragment && Array.isArray(fragment.children) && fragment.children.length > 0) {
    return fragment.children[0];
  }
  return null;
}

function readFileText(file) {
  if (file && typeof file.text === 'function') return file.text();
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result ?? ''));
    reader.onerror = () => reject(reader.error ?? new Error('Could not read file'));
    reader.readAsText(file);
  });
}

/**
 * Mount the sequence editor onto the page's sequence card. Returns null when
 * the page document has no sequence template/container (older test doubles).
 */
export function mountSequenceEditor({
  doc,
  store,
  onUpload = null,
  onCancelUpload = null,
  onPlay = null,
  onStop = null,
  download = null,
}) {
  const container = byId(doc, 'sequence-steps');
  const template = byId(doc, 'sequence-step-template');
  if (!container || !template || !template.content) return null;

  const els = {
    banner: byId(doc, 'sequence-playing-banner'),
    mode: byId(doc, 'sequence-mode-indicator'),
    deviceStatus: byId(doc, 'sequence-device-status'),
    preemptionHint: byId(doc, 'sequence-preemption-hint'),
    summary: byId(doc, 'sequence-summary'),
    validation: byId(doc, 'sequence-validation'),
    loopMode: byId(doc, 'sequence-loop-mode'),
    loopCount: byId(doc, 'sequence-loop-count'),
    loopHint: byId(doc, 'sequence-loop-hint'),
    add: byId(doc, 'sequence-add-step'),
    upload: byId(doc, 'sequence-upload-button'),
    cancel: byId(doc, 'sequence-upload-cancel'),
    progressWrap: byId(doc, 'sequence-upload-progress-wrap'),
    progressBar: byId(doc, 'sequence-upload-progress'),
    progressText: byId(doc, 'sequence-upload-progress-text'),
    play: byId(doc, 'sequence-play-button'),
    stop: byId(doc, 'sequence-stop-button'),
    importButton: byId(doc, 'sequence-import-button'),
    importFile: byId(doc, 'sequence-import-file'),
    exportButton: byId(doc, 'sequence-export-button'),
  };

  let stepNodes = [];
  let lastRenderedSequence = null;
  let lastLimits = null;
  let skipRebuildFor = null;
  let disposed = false;

  function currentLimits() {
    return sequenceLimitsFromInfo(store.getState().deviceInfo);
  }

  function applyValueSequence(nextSequence) {
    skipRebuildFor = nextSequence;
    try {
      store.setState({ sequence: nextSequence });
    } finally {
      skipRebuildFor = null;
    }
    if (lastRenderedSequence !== nextSequence) {
      lastRenderedSequence = nextSequence;
      lastLimits = limitsKey(store.getState());
      render(store.getState());
    }
  }

  function applyStructuralSequence(nextSequence, extraPatch = {}) {
    skipRebuildFor = null;
    store.setState({ sequence: nextSequence, ...extraPatch });
    render(store.getState());
  }

  function setInputValue(input, value) {
    if (input) input.value = String(value);
  }

  function commitDuration(index, raw, final) {
    const state = store.getState();
    const limits = sequenceLimitsFromInfo(state.deviceInfo);
    const current = state.sequence.steps[index]?.duration_ms;
    const node = stepNodes[index];
    const parsed = parseControlValue(raw);
    if (parsed === null) {
      if (final) setInputValue(node?.duration, current);
      return;
    }
    const rounded = Math.round(parsed);
    const clamped = clampStepDurationValue(parsed, limits);
    if (clamped === null) {
      if (final) setInputValue(node?.duration, current);
      return;
    }
    if (!final && clamped !== rounded) return;
    if (clamped === current) {
      if (final || clamped !== rounded) setInputValue(node?.duration, current);
      return;
    }
    const next = setStepDuration(state.sequence, index, clamped, limits);
    applyValueSequence(next);
    if (node?.duration) {
      node.duration.value =
        final || clamped !== rounded ? String(clamped) : node.duration.value;
    }
    updateStepControls(buildSequenceViewModel(store.getState()));
  }

  function commitMotorField(index, motorIndex, field, raw, final) {
    const state = store.getState();
    const limits = sequenceLimitsFromInfo(state.deviceInfo);
    const step = state.sequence.steps[index];
    const currentMotor = step?.motors?.[motorIndex] ?? DEFAULT_MOTOR_PARAMS;
    const current = currentMotor[field];
    const node = stepNodes[index]?.motors?.[motorIndex];
    const input = node?.inputs?.[field];
    const parsed = parseControlValue(raw);
    if (parsed === null) {
      if (final) setInputValue(input, current);
      return;
    }
    const rounded = Math.round(parsed);
    const clamped = clampControlValue(field, parsed, limits);
    if (clamped === null) {
      if (final) setInputValue(input, current);
      return;
    }
    if (!final && clamped !== rounded) return;
    if (clamped === current) {
      if (final || clamped !== rounded) setInputValue(input, current);
      return;
    }
    const next = setStepMotorField(
      state.sequence,
      index,
      motorIndex,
      field,
      clamped,
      limits,
    );
    applyValueSequence(next);
    if (input && (final || clamped !== rounded)) input.value = String(clamped);
    updateStepControls(buildSequenceViewModel(store.getState()));
  }

  function commitWaveform(index, motorIndex, raw) {
    const state = store.getState();
    const limits = sequenceLimitsFromInfo(state.deviceInfo);
    const current = state.sequence.steps[index]?.motors?.[motorIndex]?.waveform;
    const waveform = Number(raw);
    if (!Number.isInteger(waveform) || waveform < WAVEFORM.OFF || waveform > WAVEFORM.PULSE) {
      const select = stepNodes[index]?.motors?.[motorIndex]?.waveform;
      setInputValue(select, current);
      return;
    }
    if (waveform === current) return;
    const next = setStepMotorField(
      state.sequence,
      index,
      motorIndex,
      'waveform',
      waveform,
      limits,
    );
    applyValueSequence(next);
    updateStepControls(buildSequenceViewModel(store.getState()));
  }

  function commitLoopMode(rawMode) {
    const state = store.getState();
    const mode = Number(rawMode);
    if (!Number.isInteger(mode) || mode < LOOP_MODE.ONCE || mode > LOOP_MODE.FOREVER) {
      setInputValue(els.loopMode, state.sequence.loop_mode);
      return;
    }
    const unchanged =
      mode === state.sequence.loop_mode &&
      (mode === LOOP_MODE.REPEAT
        ? Number.isInteger(state.sequence.loop_count) &&
          state.sequence.loop_count >= 1
        : state.sequence.loop_count === 0);
    if (unchanged) {
      setInputValue(els.loopCount, state.sequence.loop_count);
      return;
    }
    const next = setSequenceLoopMode(state.sequence, mode);
    applyValueSequence(next);
    setInputValue(els.loopMode, next.loop_mode);
    setInputValue(els.loopCount, next.loop_count);
    updateNonStep(buildSequenceViewModel(store.getState()));
  }

  function commitLoopCount(raw, final) {
    const state = store.getState();
    const sequence = state.sequence;
    if (sequence.loop_mode !== LOOP_MODE.REPEAT) {
      setInputValue(els.loopCount, sequence.loop_count);
      return;
    }
    const parsed = parseControlValue(raw);
    if (parsed === null) {
      if (final) setInputValue(els.loopCount, sequence.loop_count);
      return;
    }
    const rounded = Math.round(parsed);
    const clamped = clampLoopCountValue(parsed);
    if (clamped === null) {
      if (final) setInputValue(els.loopCount, sequence.loop_count);
      return;
    }
    if (!final && clamped !== rounded) return;
    if (clamped === sequence.loop_count) {
      if (final || clamped !== rounded) setInputValue(els.loopCount, sequence.loop_count);
      return;
    }
    const next = setSequenceLoopCount(sequence, clamped);
    applyValueSequence(next);
    if (els.loopCount && (final || clamped !== rounded)) {
      els.loopCount.value = String(clamped);
    }
    updateNonStep(buildSequenceViewModel(store.getState()));
  }

  function wireNumberInput(input, commit) {
    if (!input) return;
    input.addEventListener('input', () => {
      commit(input.value, false);
    });
    const finish = () => commit(input.value, true);
    input.addEventListener('change', finish);
    input.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') {
        event.preventDefault();
        finish();
        if (typeof input.blur === 'function') input.blur();
      }
    });
  }

  function buildStepNode(index, step, view, state, offsetMs) {
    const fragment = template.content.cloneNode(true);
    const root = findStepRoot(fragment);
    if (!root) throw new Error('sequence step template is missing [data-role="sequence-step"]');
    container.appendChild(root);
    if (root.dataset) root.dataset.stepIndex = String(index);
    const limits = view.limits;
    const info = state.deviceInfo;
    const motorCount = 3;

    const title = root.querySelector('[data-role="step-title"]');
    const duration = root.querySelector('[data-step-field="duration_ms"]');
    const durationHint = root.querySelector('[data-role="step-duration"]');
    const actionButtons = {};
    for (const action of ['move-up', 'move-down', 'duplicate', 'remove']) {
      actionButtons[action] = root.querySelector(`[data-action="${action}"]`);
    }
    const motorNodes = [];

    const stepNumber = index + 1;
    if (title) {
      title.textContent = `Step ${stepNumber} of ${view.stepCount}`;
      title.id = `sequence-step-${stepNumber}-title`;
      root.setAttribute('aria-labelledby', title.id);
    }
    if (duration) {
      duration.id = `sequence-step-${stepNumber}-duration_ms`;
      duration.min = String(limits.duration_min_ms);
      duration.max = String(limits.duration_max_ms);
      duration.step = '1';
      duration.value = String(step.duration_ms);
      duration.setAttribute(
        'aria-label',
        `Step ${stepNumber} duration in milliseconds (${limits.duration_min_ms} to ${limits.duration_max_ms})`,
      );
      wireNumberInput(duration, (raw, final) =>
        commitDuration(index, raw, final),
      );
    }
    if (durationHint) {
      durationHint.textContent = `Plays for ${step.duration_ms} ms, starting at ${formatDurationMs(offsetMs)}.`;
    }

    if (actionButtons['move-up']) {
      actionButtons['move-up'].setAttribute('aria-label', `Move step ${stepNumber} up`);
      actionButtons['move-up'].addEventListener('click', () => {
        if (actionButtons['move-up'].disabled) return;
        const current = store.getState();
        applyStructuralSequence(moveSequenceStep(current.sequence, index, -1));
      });
    }
    if (actionButtons['move-down']) {
      actionButtons['move-down'].setAttribute('aria-label', `Move step ${stepNumber} down`);
      actionButtons['move-down'].addEventListener('click', () => {
        if (actionButtons['move-down'].disabled) return;
        const current = store.getState();
        applyStructuralSequence(moveSequenceStep(current.sequence, index, 1));
      });
    }
    if (actionButtons.duplicate) {
      actionButtons.duplicate.setAttribute('aria-label', `Duplicate step ${stepNumber}`);
      actionButtons.duplicate.addEventListener('click', () => {
        if (actionButtons.duplicate.disabled) return;
        const current = store.getState();
        const currentLimitsValue = sequenceLimitsFromInfo(current.deviceInfo);
        try {
          const next = duplicateSequenceStep(current.sequence, index, currentLimitsValue);
          applyStructuralSequence(next);
        } catch (err) {
          store.setState({ error: describeError(err) });
        }
      });
    }
    if (actionButtons.remove) {
      actionButtons.remove.setAttribute('aria-label', `Remove step ${stepNumber}`);
      actionButtons.remove.addEventListener('click', () => {
        if (actionButtons.remove.disabled) return;
        const current = store.getState();
        applyStructuralSequence(removeSequenceStep(current.sequence, index));
      });
    }

    for (let motorIndex = 0; motorIndex < motorCount; motorIndex += 1) {
      const motor = step.motors?.[motorIndex] ?? { ...DEFAULT_MOTOR_PARAMS };
      const motorRoot = root.querySelector(`[data-motor-index="${motorIndex}"]`);
      const legend = motorRoot ? motorRoot.querySelector('legend') : null;
      if (legend) legend.textContent = `Motor ${motorIndex + 1} (TDM slot ${motorIndex})`;
      const note = motorRoot ? motorRoot.querySelector('[data-role="motor-note"]') : null;
      const waveform = motorRoot ? motorRoot.querySelector('[data-motor-field="waveform"]') : null;
      if (waveform) {
        const id = `sequence-step-${stepNumber}-motor-${motorIndex + 1}-waveform`;
        waveform.id = id;
        waveform.value = String(motor.waveform);
        waveform.setAttribute(
          'aria-label',
          `Step ${stepNumber} motor ${motorIndex + 1} waveform`,
        );
        waveform.addEventListener('change', () => {
          commitWaveform(index, motorIndex, waveform.value);
        });
      }
      const inputs = {};
      for (const field of MOTOR_NUMBER_FIELDS) {
        const input = motorRoot ? motorRoot.querySelector(`[data-motor-field="${field}"]`) : null;
        if (!input) continue;
        const [min, max] = fieldRange(field, limits);
        const id = `sequence-step-${stepNumber}-motor-${motorIndex + 1}-${field}`;
        input.id = id;
        input.min = String(min);
        input.max = String(max);
        input.step = '1';
        input.value = String(motor[field]);
        input.setAttribute(
          'aria-label',
          `Step ${stepNumber} motor ${motorIndex + 1} ${FIELD_LABELS[field]} (${min} to ${max})`,
        );
        wireNumberInput(input, (raw, final) =>
          commitMotorField(index, motorIndex, field, raw, final),
        );
        inputs[field] = input;
      }
      const fitted = info ? (info.active_mask & (1 << motorIndex)) !== 0 : true;
      if (note) {
        note.textContent = fitted
          ? `Amplitude ceiling ${limits.amplitude_ceiling_pct}% is applied by firmware after scaling.`
          : 'Not fitted in this hardware profile — stored but emits silence.';
      }
      motorNodes.push({ root: motorRoot, legend, note, waveform, inputs, fitted });
    }

    return {
      root,
      title,
      duration,
      durationHint,
      actions: actionButtons,
      motors: motorNodes,
      stepNumber,
    };
  }

  function rebuildSteps(state, view) {
    if (typeof container.replaceChildren === 'function') {
      container.replaceChildren();
    } else {
      container.textContent = '';
    }
    stepNodes = [];
    let offsetMs = 0;
    for (let index = 0; index < view.steps.length; index += 1) {
      const step = view.steps[index];
      const node = buildStepNode(index, step, view, state, offsetMs);
      stepNodes.push(node);
      const duration = Number(step.duration_ms);
      if (Number.isFinite(duration) && duration > 0) offsetMs += duration;
    }
    if (els.loopMode) els.loopMode.value = String(view.loopMode);
    if (els.loopCount) els.loopCount.value = String(view.loopCount);
  }

  function updateStepControls(view) {
    let offsetMs = 0;
    for (let index = 0; index < stepNodes.length; index += 1) {
      const node = stepNodes[index];
      const step = view.steps[index];
      if (!node || !step) continue;
      const editable = view.canEditSteps;
      setDisabled(node.duration, !editable);
      setDisabled(node.actions['move-up'], !editable || index === 0);
      setDisabled(node.actions['move-down'], !editable || index === view.steps.length - 1);
      setDisabled(node.actions.duplicate, !editable || !view.canAddStep);
      setDisabled(node.actions.remove, !editable);
      if (node.durationHint) {
        node.durationHint.textContent = `Plays for ${step.duration_ms} ms, starting at ${formatDurationMs(offsetMs)}.`;
      }
      const duration = Number(step.duration_ms);
      if (Number.isFinite(duration) && duration > 0) offsetMs += duration;
      for (let motorIndex = 0; motorIndex < node.motors.length; motorIndex += 1) {
        const motorNode = node.motors[motorIndex];
        const motor = step.motors?.[motorIndex];
        setDisabled(motorNode.waveform, !editable);
        for (const field of MOTOR_NUMBER_FIELDS) {
          setDisabled(motorNode.inputs[field], !editable);
        }
      }
    }
  }

  function updateNonStep(view) {
    if (els.banner) {
      els.banner.textContent = view.playingBannerText;
      els.banner.hidden = !view.playingBannerVisible;
      els.banner.dataset.state = view.playingBannerVisible ? 'playing' : 'idle';
    }
    if (els.mode) {
      els.mode.textContent = view.liveVsSequenceText;
      els.mode.dataset.mode = view.modeKind;
    }
    setText(els.deviceStatus, view.deviceSummaryText);
    setText(els.preemptionHint, view.preemptionHint);
    setText(els.summary, view.summaryText);
    if (els.validation) {
      els.validation.textContent = view.validationText;
      els.validation.dataset.state = view.validation.valid ? 'valid' : 'invalid';
    }
    setDisabled(els.loopMode, !view.canEditSteps);
    setDisabled(els.loopCount, !view.canEditSteps || view.loopMode !== LOOP_MODE.REPEAT);
    if (els.loopCount) {
      els.loopCount.min = view.loopMode === LOOP_MODE.REPEAT ? '1' : '0';
      els.loopCount.max = view.loopMode === LOOP_MODE.REPEAT ? '65535' : '0';
    }
    setText(
      els.loopHint,
      view.loopMode === LOOP_MODE.REPEAT
        ? 'REPEAT plays 1–65535 total passes; loop_count is the pass count.'
        : 'Loop count must be 0 for ONCE and FOREVER.',
    );
    setDisabled(els.add, !view.canAddStep);
    if (els.add) {
      els.add.title = view.canAddStep
        ? ''
        : !view.canEditSteps
          ? 'Wait for the upload to finish.'
          : `Device limit is ${view.maxSteps} steps.`;
    }
    setDisabled(els.importButton, !view.canImport);
    setDisabled(els.exportButton, !view.canExport);
    setDisabled(els.upload, !view.canUpload);
    if (els.upload) els.upload.title = view.uploadDisabledReason || '';
    setHidden(els.cancel, !view.uploading);
    setDisabled(els.cancel, !view.canCancel);
    if (els.cancel) {
      els.cancel.title =
        view.upload.phase === 'commit'
          ? 'SEQ_COMMIT is atomic and cannot be cancelled once sent.'
          : '';
    }
    const showProgress = view.uploading || Boolean(view.uploadMessage);
    setHidden(els.progressWrap, !showProgress);
    setHidden(els.progressBar, !view.uploading);
    if (els.progressBar) els.progressBar.value = String(view.uploadProgressPercent);
    setText(
      els.progressText,
      view.uploading ? view.uploadProgressText : view.uploadMessage,
    );
    setDisabled(els.play, !view.canPlay);
    if (els.play) {
      els.play.title = view.canPlay
        ? ''
        : !view.connected
          ? 'Connect to play.'
          : 'Upload and commit at least one step first.';
    }
    setDisabled(els.stop, !view.canStop);
    if (els.stop) {
      els.stop.title = view.canStop ? '' : 'No sequence is playing on the device.';
    }
    updateStepControls(view);
  }

  function render(state = store.getState()) {
    if (disposed) return null;
    const view = buildSequenceViewModel(state);
    const lk = limitsKey(state);
    if (state.sequence === skipRebuildFor) {
      lastRenderedSequence = state.sequence;
      lastLimits = lk;
      updateNonStep(view);
      return view;
    }
    if (state.sequence !== lastRenderedSequence || lk !== lastLimits) {
      rebuildSteps(state, view);
      lastRenderedSequence = state.sequence;
      lastLimits = lk;
    }
    updateNonStep(view);
    return view;
  }

  async function importText(text) {
    const state = store.getState();
    const limits = sequenceLimitsFromInfo(state.deviceInfo);
    try {
      const parsed = parseSequenceJson(text, limits);
      applyStructuralSequence(parsed, {
        sequenceUpload: createIdleUploadState({
          message: `Imported ${parsed.steps.length} step(s) from JSON.`,
        }),
        error: null,
      });
      if (els.importFile) els.importFile.value = '';
      return parsed;
    } catch (err) {
      store.setState({
        error: describeError(
          new Error(`Sequence import failed: ${err && err.message ? err.message : String(err)}`),
        ),
      });
      if (els.importFile) els.importFile.value = '';
      return null;
    }
  }

  function exportText() {
    const state = store.getState();
    const limits = sequenceLimitsFromInfo(state.deviceInfo);
    try {
      const text = serializeSequenceJson(state.sequence, limits);
      const filename = 'bluewave-sequence.json';
      if (typeof download === 'function') {
        download({ filename, text, mime: 'application/json' });
      } else {
        downloadSequenceJson(doc, filename, text);
      }
      if (store.getState().error) store.setState({ error: null });
      return text;
    } catch (err) {
      store.setState({
        error: describeError(
          new Error(`Sequence export failed: ${err && err.message ? err.message : String(err)}`),
        ),
      });
      return null;
    }
  }

  if (els.add) {
    els.add.addEventListener('click', () => {
      if (els.add.disabled) return;
      const state = store.getState();
      const limits = sequenceLimitsFromInfo(state.deviceInfo);
      try {
        const next = addSequenceStep(state.sequence, limits, state.motors);
        applyStructuralSequence(next);
      } catch (err) {
        store.setState({ error: describeError(err) });
      }
    });
  }
  if (els.loopMode) {
    els.loopMode.addEventListener('change', () => {
      commitLoopMode(els.loopMode.value);
    });
  }
  if (els.loopCount) {
    wireNumberInput(els.loopCount, (raw, final) => commitLoopCount(raw, final));
  }
  if (els.upload) {
    els.upload.addEventListener('click', () => {
      if (els.upload.disabled) return;
      if (typeof onUpload === 'function') onUpload();
    });
  }
  if (els.cancel) {
    els.cancel.addEventListener('click', () => {
      if (els.cancel.disabled) return;
      if (typeof onCancelUpload === 'function') onCancelUpload();
    });
  }
  if (els.play) {
    els.play.addEventListener('click', () => {
      if (els.play.disabled) return;
      if (typeof onPlay === 'function') onPlay();
    });
  }
  if (els.stop) {
    els.stop.addEventListener('click', () => {
      if (els.stop.disabled) return;
      if (typeof onStop === 'function') onStop();
    });
  }
  if (els.importButton && els.importFile) {
    els.importButton.addEventListener('click', () => {
      if (els.importButton.disabled) return;
      if (typeof els.importFile.click === 'function') els.importFile.click();
    });
  }
  if (els.importFile) {
    els.importFile.addEventListener('change', () => {
      const files = els.importFile.files;
      const file = files && files.length > 0 ? files[0] : null;
      if (!file) return;
      Promise.resolve()
        .then(() => readFileText(file))
        .then((text) => importText(text))
        .catch((err) => {
          store.setState({
            error: describeError(
              new Error(`Sequence import failed: ${err && err.message ? err.message : String(err)}`),
            ),
          });
        })
        .finally(() => {
          if (els.importFile) els.importFile.value = '';
        });
    });
  }
  if (els.exportButton) {
    els.exportButton.addEventListener('click', () => {
      if (els.exportButton.disabled) return;
      exportText();
    });
  }

  render(store.getState());

  return {
    elements: els,
    render,
    importText,
    exportText,
    getStepNodes: () => stepNodes,
    dispose() {
      disposed = true;
      if (typeof container.replaceChildren === 'function') {
        container.replaceChildren();
      } else {
        container.textContent = '';
      }
      stepNodes = [];
    },
  };
}

