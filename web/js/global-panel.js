/**
 * Global controls bar DOM component (issue W6).
 *
 * Binds the static global controls section: master amplitude (0–100 %),
 * master mute, global ramp, all-stop/restart, effective-amplitude readout,
 * relative-phase lock/unlock, offset display and rotate-all dial. All device
 * writes go through app callbacks using only documented v1 commands
 * (SET_GLOBAL, ALL_STOP, SET_RUN and SET_MOTOR for per-motor phase changes).
 */

import { MOTOR_COUNT } from './protocol.js';
import {
  ROTATE_ALL_MAX_DEG,
  ROTATE_ALL_MIN_DEG,
  buildGlobalControlsViewModel,
  clampGlobalMasterAmplitude,
  clampGlobalRampMs,
  normalizeGlobalControls,
  rotateAllPhases,
} from './global-controls.js';
import {
  CONTROL_LIMITS_DEFAULT,
  UI_SLIDER_STEP,
  controlLimitsFromInfo,
  parseControlValue,
  snapControlValueToStep,
  snapIntToStep,
} from './motor-controls.js';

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

function setChecked(el, checked) {
  if (el) el.checked = Boolean(checked);
}

function safeStateValue(value) {
  return typeof value === 'string' ? value : '';
}

function readIntInRange(raw, min, max) {
  const parsed = parseControlValue(raw);
  if (parsed === null) return null;
  const rounded = Math.round(parsed);
  if (rounded < min || rounded > max) {
    return { outOfRange: true, value: rounded };
  }
  return { outOfRange: false, value: rounded };
}

/**
 * Mount the global controls bar onto the page's static elements. Returns null
 * when the document has no global card (older test doubles).
 */
export function mountGlobalControls({
  doc,
  store,
  onGlobalChange = null,
  onAllStop = null,
  onRestartLive = null,
  onPhaseLockChange = null,
  onMotorUpdate = null,
}) {
  const container = byId(doc, 'global-controls-card');
  if (!container) return null;

  const els = {
    status: byId(doc, 'global-status'),
    notice: byId(doc, 'global-notice'),
    masterSlider: byId(doc, 'global-master-amplitude-slider'),
    masterNumber: byId(doc, 'global-master-amplitude'),
    masterHint: byId(doc, 'global-master-amplitude-hint'),
    mute: byId(doc, 'global-master-mute'),
    muteState: byId(doc, 'global-mute-state'),
    rampSlider: byId(doc, 'global-ramp-slider'),
    rampNumber: byId(doc, 'global-ramp'),
    rampHint: byId(doc, 'global-ramp-hint'),
    allStop: byId(doc, 'all-stop-button'),
    restart: byId(doc, 'restart-live-button'),
    effective: [
      byId(doc, 'global-effective-motor-1'),
      byId(doc, 'global-effective-motor-2'),
      byId(doc, 'global-effective-motor-3'),
    ],
    phaseControls: byId(doc, 'phase-link-controls'),
    phaseToggle: byId(doc, 'phase-link-toggle'),
    phaseUnlock: byId(doc, 'phase-link-unlock-button'),
    phaseStatus: byId(doc, 'phase-link-status'),
    offsets: [
      byId(doc, 'phase-offset-motor-1'),
      byId(doc, 'phase-offset-motor-2'),
      byId(doc, 'phase-offset-motor-3'),
    ],
    rotateSlider: byId(doc, 'rotate-all-phases-slider'),
    rotateNumber: byId(doc, 'rotate-all-phases'),
    rotateHint: byId(doc, 'rotate-all-phases-hint'),
  };

  let lastDialValue = 0;
  const numberDrafts = new Map();

  function render(state = store.getState()) {
    const view = buildGlobalControlsViewModel(state);
    if (view.disabled) {
      numberDrafts.delete(els.masterNumber);
      numberDrafts.delete(els.rampNumber);
    }
    if (view.rotateDisabled) numberDrafts.delete(els.rotateNumber);

    if (els.status) els.status.textContent = view.statusText;
    if (els.status && els.status.dataset) {
      els.status.dataset.state = view.stopped
        ? 'stopped'
        : view.ready
          ? 'ready'
          : view.connection;
    }
    if (els.notice) {
      els.notice.textContent = safeStateValue(state.globalNotice);
      els.notice.hidden = !safeStateValue(state.globalNotice);
    }

    for (const [control, isSlider] of [
      [els.masterSlider, true],
      [els.masterNumber, false],
    ]) {
      if (!control) continue;
      control.min = '0';
      control.max = '100';
      control.step = isSlider ? String(UI_SLIDER_STEP) : '1';
      if (isSlider || !numberDrafts.has(control)) {
        control.value = String(view.masterAmplitudePct);
      }
      control.disabled = view.disabled;
    }
    setText(els.masterHint, view.amplitudeHint);

    setChecked(els.mute, view.mute);
    setDisabled(els.mute, view.disabled);
    setText(
      els.muteState,
      view.mute
        ? 'Muted: master gain ramps to 0 % over the global ramp (stored per-motor amplitudes are unchanged).'
        : 'Unmuted: master amplitude scales each motor multiplicatively.',
    );

    for (const [control, isSlider] of [
      [els.rampSlider, true],
      [els.rampNumber, false],
    ]) {
      if (!control) continue;
      control.min = String(view.limits.ramp_min_ms);
      control.max = String(view.limits.ramp_max_ms);
      control.step = isSlider ? String(UI_SLIDER_STEP) : '1';
      if (isSlider || !numberDrafts.has(control)) {
        control.value = String(view.rampMs);
      }
      control.disabled = view.disabled;
    }
    setText(els.rampHint, view.rampHint);

    setDisabled(els.allStop, view.allStopDisabled);
    setDisabled(els.restart, view.restartDisabled);

    for (let index = 0; index < MOTOR_COUNT; index += 1) {
      const entry = view.effective[index];
      if (els.effective[index]) {
        els.effective[index].textContent = entry ? entry.text : '';
        if (els.effective[index].dataset) {
          els.effective[index].dataset.effectivePct = entry
            ? String(entry.effective_pct)
            : '';
        }
      }
    }

    setHidden(els.phaseControls, view.phaseSectionHidden);
    setChecked(els.phaseToggle, view.phaseLocked);
    setDisabled(els.phaseToggle, view.phaseDisabled);
    setDisabled(els.phaseUnlock, view.phaseDisabled || !view.phaseLocked);
    setHidden(els.phaseUnlock, !view.phaseLocked);
    setText(els.phaseStatus, view.phaseLinkStatus);
    for (let index = 0; index < MOTOR_COUNT; index += 1) {
      const line = view.offsetLines[index];
      if (els.offsets[index]) {
        els.offsets[index].textContent = line ? line.text : '';
        if (els.offsets[index].dataset) {
          els.offsets[index].dataset.offsetDeg =
            line && line.offset_deg !== null ? String(line.offset_deg) : '';
        }
        setHidden(els.offsets[index], Boolean(line && !line.fitted));
      }
    }

    for (const [control, isSlider] of [
      [els.rotateSlider, true],
      [els.rotateNumber, false],
    ]) {
      if (!control) continue;
      control.min = String(ROTATE_ALL_MIN_DEG);
      // 0–355° keeps the range dial on a clean 5° grid (360° ≡ 0° on the
      // device); the paired number input keeps 1° precision in the same range.
      control.max = String(ROTATE_ALL_MAX_DEG);
      control.step = isSlider ? String(UI_SLIDER_STEP) : '1';
      if (isSlider || !numberDrafts.has(control)) {
        control.value = String(lastDialValue);
      }
      control.disabled = view.rotateDisabled;
    }
    setText(els.rotateHint, view.rotateHint);

    return view;
  }

  function applyGlobalPatch(patch) {
    const state = store.getState();
    const view = buildGlobalControlsViewModel(state);
    if (view.disabled) {
      render(state);
      return;
    }
    const next = normalizeGlobalControls(
      { ...normalizeGlobalControls(state.global, view.limits), ...patch },
      view.limits,
    );
    store.setState({ global: next, globalNotice: '' });
    if (typeof onGlobalChange === 'function') onGlobalChange(next);
    render(store.getState());
  }

  function commitMaster(
    rawValue,
    { clampOutOfRange = false, snapToStep = false } = {},
  ) {
    const state = store.getState();
    const view = buildGlobalControlsViewModel(state);
    if (view.disabled) {
      render(state);
      return;
    }
    const parsed = readIntInRange(rawValue, 0, 100);
    if (parsed === null) {
      if (clampOutOfRange) render(state);
      return;
    }
    if (parsed.outOfRange && !clampOutOfRange) return;
    const clamped = snapToStep
      ? snapControlValueToStep(
          'amplitude_pct',
          parsed.value,
          CONTROL_LIMITS_DEFAULT,
          UI_SLIDER_STEP,
        )
      : clampGlobalMasterAmplitude(parsed.value);
    if (clamped === null) {
      render(state);
      return;
    }
    if (clamped !== view.masterAmplitudePct) {
      applyGlobalPatch({ master_amplitude_pct: clamped });
    } else {
      render(store.getState());
    }
  }

  function commitRamp(
    rawValue,
    { clampOutOfRange = false, snapToStep = false } = {},
  ) {
    const state = store.getState();
    const view = buildGlobalControlsViewModel(state);
    if (view.disabled) {
      render(state);
      return;
    }
    const min = view.limits.ramp_min_ms;
    const max = view.limits.ramp_max_ms;
    const parsed = readIntInRange(rawValue, min, max);
    if (parsed === null) {
      if (clampOutOfRange) render(state);
      return;
    }
    if (parsed.outOfRange && !clampOutOfRange) return;
    const clamped = snapToStep
      ? snapControlValueToStep(
          'ramp_ms',
          parsed.value,
          view.limits,
          UI_SLIDER_STEP,
        )
      : clampGlobalRampMs(parsed.value, view.limits);
    if (clamped === null) {
      render(state);
      return;
    }
    if (clamped !== view.rampMs) {
      applyGlobalPatch({ ramp_ms: clamped });
    } else {
      render(store.getState());
    }
  }

  function commitRotate(
    rawValue,
    { clampOutOfRange = false, snapToStep = false } = {},
  ) {
    const state = store.getState();
    const view = buildGlobalControlsViewModel(state);
    if (view.rotateDisabled) {
      render(state);
      return;
    }
    const parsed = readIntInRange(
      rawValue,
      ROTATE_ALL_MIN_DEG,
      ROTATE_ALL_MAX_DEG,
    );
    if (parsed === null) {
      if (clampOutOfRange) render(state);
      return;
    }
    if (parsed.outOfRange && !clampOutOfRange) return;
    let nextDial = Math.min(
      ROTATE_ALL_MAX_DEG,
      Math.max(ROTATE_ALL_MIN_DEG, parsed.value),
    );
    if (snapToStep) {
      nextDial =
        snapIntToStep(
          nextDial,
          ROTATE_ALL_MIN_DEG,
          ROTATE_ALL_MAX_DEG,
          UI_SLIDER_STEP,
        ) ?? nextDial;
    }
    const delta = nextDial - lastDialValue;
    lastDialValue = nextDial;
    if (delta !== 0) {
      const result = rotateAllPhases(state.motors, delta, {
        limits: view.limits,
        activeMask: state.deviceInfo?.active_mask ?? 0x07,
      });
      if (result.changes.length > 0) {
        store.setState({ motors: result.motors, globalNotice: '' });
        for (const change of result.changes) {
          if (typeof onMotorUpdate === 'function') {
            onMotorUpdate(change.index, {
              motor: change.motor,
              ensureRun: false,
            });
          }
        }
      }
    }
    render(store.getState());
  }

  function recordNumberDraft(control, rawText, disabled) {
    if (!disabled && doc && doc.activeElement === control) {
      numberDrafts.set(control, rawText);
    } else {
      numberDrafts.delete(control);
    }
  }

  function commitMasterNumberChange() {
    numberDrafts.delete(els.masterNumber);
    commitMaster(els.masterNumber.value, {
      clampOutOfRange: true,
      snapToStep: true,
    });
  }

  function commitRampNumberChange() {
    numberDrafts.delete(els.rampNumber);
    commitRamp(els.rampNumber.value, {
      clampOutOfRange: true,
      snapToStep: true,
    });
  }

  function commitRotateNumberChange() {
    numberDrafts.delete(els.rotateNumber);
    commitRotate(els.rotateNumber.value, {
      clampOutOfRange: true,
      snapToStep: true,
    });
  }

  if (els.masterSlider) {
    const commitMasterSlider = () =>
      commitMaster(els.masterSlider.value, {
        clampOutOfRange: true,
        snapToStep: true,
      });
    els.masterSlider.addEventListener('input', commitMasterSlider);
    els.masterSlider.addEventListener('change', commitMasterSlider);
  }
  if (els.masterNumber) {
    const commitMasterInput = () => {
      const raw = els.masterNumber.value;
      const wasDisabled = buildGlobalControlsViewModel(store.getState()).disabled;
      recordNumberDraft(els.masterNumber, raw, wasDisabled);
      commitMaster(raw, { snapToStep: true });
    };
    els.masterNumber.addEventListener('input', commitMasterInput);
    els.masterNumber.addEventListener('change', commitMasterNumberChange);
    els.masterNumber.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') {
        event.preventDefault();
        commitMasterNumberChange();
        if (typeof els.masterNumber.blur === 'function') {
          els.masterNumber.blur();
        }
      }
    });
  }

  if (els.mute) {
    els.mute.addEventListener('change', () => {
      const state = store.getState();
      const view = buildGlobalControlsViewModel(state);
      if (view.disabled) {
        render(state);
        return;
      }
      applyGlobalPatch({ mute: Boolean(els.mute.checked) });
    });
  }

  if (els.rampSlider) {
    const commitRampSlider = () =>
      commitRamp(els.rampSlider.value, {
        clampOutOfRange: true,
        snapToStep: true,
      });
    els.rampSlider.addEventListener('input', commitRampSlider);
    els.rampSlider.addEventListener('change', commitRampSlider);
  }
  if (els.rampNumber) {
    const commitRampInput = () => {
      const raw = els.rampNumber.value;
      const wasDisabled = buildGlobalControlsViewModel(store.getState()).disabled;
      recordNumberDraft(els.rampNumber, raw, wasDisabled);
      commitRamp(raw, { snapToStep: true });
    };
    els.rampNumber.addEventListener('input', commitRampInput);
    els.rampNumber.addEventListener('change', commitRampNumberChange);
    els.rampNumber.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') {
        event.preventDefault();
        commitRampNumberChange();
        if (typeof els.rampNumber.blur === 'function') {
          els.rampNumber.blur();
        }
      }
    });
  }

  if (els.allStop) {
    els.allStop.addEventListener('click', () => {
      const state = store.getState();
      const view = buildGlobalControlsViewModel(state);
      if (view.allStopDisabled) {
        render(state);
        return;
      }
      if (typeof onAllStop === 'function') onAllStop(view.rampMs);
    });
  }

  if (els.restart) {
    els.restart.addEventListener('click', () => {
      const state = store.getState();
      const view = buildGlobalControlsViewModel(state);
      if (view.restartDisabled) {
        render(state);
        return;
      }
      if (typeof onRestartLive === 'function') onRestartLive(view.rampMs);
    });
  }

  if (els.phaseToggle) {
    els.phaseToggle.addEventListener('change', () => {
      const state = store.getState();
      const view = buildGlobalControlsViewModel(state);
      if (view.phaseDisabled) {
        render(state);
        return;
      }
      const next = {
        ...normalizeGlobalControls(state.global, view.limits),
        phase_locked: Boolean(els.phaseToggle.checked),
      };
      store.setState({ global: next, globalNotice: '' });
      if (typeof onPhaseLockChange === 'function') onPhaseLockChange(next);
      render(store.getState());
    });
  }

  if (els.phaseUnlock) {
    els.phaseUnlock.addEventListener('click', () => {
      const state = store.getState();
      const view = buildGlobalControlsViewModel(state);
      if (view.phaseDisabled || !view.phaseLocked) {
        render(state);
        return;
      }
      const next = {
        ...normalizeGlobalControls(state.global, view.limits),
        phase_locked: false,
      };
      store.setState({ global: next, globalNotice: '' });
      if (typeof onPhaseLockChange === 'function') onPhaseLockChange(next);
      render(store.getState());
    });
  }

  if (els.rotateSlider) {
    const commitRotateSlider = () =>
      commitRotate(els.rotateSlider.value, {
        clampOutOfRange: true,
        snapToStep: true,
      });
    els.rotateSlider.addEventListener('input', commitRotateSlider);
    els.rotateSlider.addEventListener('change', commitRotateSlider);
  }
  if (els.rotateNumber) {
    const commitRotateInput = () => {
      const raw = els.rotateNumber.value;
      const wasDisabled =
        buildGlobalControlsViewModel(store.getState()).rotateDisabled;
      recordNumberDraft(els.rotateNumber, raw, wasDisabled);
      commitRotate(raw, { snapToStep: true });
    };
    els.rotateNumber.addEventListener('input', commitRotateInput);
    els.rotateNumber.addEventListener('change', commitRotateNumberChange);
    els.rotateNumber.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') {
        event.preventDefault();
        commitRotateNumberChange();
        if (typeof els.rotateNumber.blur === 'function') {
          els.rotateNumber.blur();
        }
      }
    });
  }

  render(store.getState());

  return {
    root: container,
    elements: els,
    render,
    getLastDialValue: () => lastDialValue,
    dispose() {},
  };
}
