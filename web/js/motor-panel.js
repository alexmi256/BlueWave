/**
 * Reusable motor control panel (W4/W5, ADR 0005).
 *
 * One component is mounted per motor index; the page mounts all three indices
 * (motor 1/2/3 ↔ TDM slot 0/1/2) from the same template. Panels for motors
 * absent from the device-reported `active_mask` are disabled with a clear
 * "Not fitted" indication. `buildPanelViewModel` is pure so Node tests cover
 * defaults, disabling on disconnect, preserved last values, active-mask
 * handling and per-index binding without a DOM.
 */

import {
  DEFAULT_MOTOR_PARAMS,
  MODE,
  MOTOR_COUNT,
  STATUS_FLAG,
  WAVEFORM,
} from './protocol.js';
import {
  UI_FREQ_MAX_HZ,
  UI_SLIDER_STEP,
  applyMotorControl,
  clampControlValue,
  controlLimitsFromInfo,
  isMotorFitted,
  normalizePanelMotor,
  parseControlValue,
  snapControlValueToStep,
  updateMotorEnabled,
  updateMotorWaveform,
} from './motor-controls.js';
import {
  applyPhaseLinkChange,
  canLinkPhase,
  effectiveAmplitudeDetails,
  formatEffectiveAmplitude,
  normalizeGlobalControls,
} from './global-controls.js';

export const WAVEFORM_OPTIONS = Object.freeze([
  Object.freeze({ value: WAVEFORM.OFF, label: 'Off' }),
  Object.freeze({ value: WAVEFORM.SINE, label: 'Sine' }),
  Object.freeze({ value: WAVEFORM.TRIANGLE, label: 'Triangle' }),
  Object.freeze({ value: WAVEFORM.PULSE, label: 'Pulse (50 % square)' }),
]);

export const MODE_LABELS = Object.freeze({
  [MODE.IDLE]: 'Idle',
  [MODE.LIVE]: 'Live',
  [MODE.SEQUENCE]: 'Sequence',
  [MODE.STOPPED]: 'Stopped',
});

export const PANEL_FIELDS = Object.freeze([
  'frequency_hz',
  'amplitude_pct',
  'phase_deg',
  'ramp_ms',
]);

/**
 * Pure view model for one motor panel bound to `index` (0-based; motor 1 = 0).
 * @param {object} state App state including `motors[3]`, connection/info/status
 * @param {number} index
 */
export function buildPanelViewModel(state, index) {
  if (!Number.isInteger(index) || index < 0 || index >= MOTOR_COUNT) {
    throw new RangeError(`motor index must be an integer in 0..${MOTOR_COUNT - 1}`);
  }
  const safeState = state && typeof state === 'object' ? state : {};
  const info = safeState.deviceInfo ?? null;
  const status = safeState.status ?? null;
  const connection = safeState.connection ?? 'disconnected';
  const limits = controlLimitsFromInfo(info);
  const sourceMotors = Array.isArray(safeState.motors)
    ? safeState.motors
    : [];
  const motor = normalizePanelMotor(
    sourceMotors[index] ?? DEFAULT_MOTOR_PARAMS,
    limits,
  );
  const motorNumber = index + 1;
  const connected = connection === 'connected';
  const fitted = isMotorFitted(info, index);
  const disabled = !connected || !info || !status || !fitted;
  const runLatch = status
    ? (status.flags & STATUS_FLAG.RUN_LATCH) !== 0
    : true;
  const checked =
    motor.waveform !== WAVEFORM.OFF && (status ? runLatch : true);

  let stateText;
  if (connection === 'connecting') {
    stateText = 'Connecting… controls stay locked until device status is loaded.';
  } else if (!connected) {
    stateText = 'Disconnected — controls locked; last values kept.';
  } else if (!info) {
    stateText = 'Connected — waiting for device info.';
  } else if (!fitted) {
    stateText = `Not fitted in this hardware profile (active_mask 0x${info.active_mask
      .toString(16)
      .padStart(2, '0')}); TDM slot ${index} is inactive and this panel is disabled.`;
  } else if (!status) {
    stateText = 'Connected — waiting for device status.';
  } else {
    const modeLabel = MODE_LABELS[status.mode] ?? `Unknown mode (${status.mode})`;
    stateText = `Connected — ${modeLabel} (run latch ${
      runLatch ? 'on' : 'off'
    }).`;
  }

  const rangeSource = info ? 'from device info' : 'protocol defaults';
  const globalControls = normalizeGlobalControls(safeState.global, limits);
  const effectiveAmplitude = effectiveAmplitudeDetails(
    motor,
    globalControls,
    limits,
  );
  const phaseLinked = Boolean(
    globalControls.phase_locked && canLinkPhase(info?.active_mask),
  );
  const statusMotor =
    status && Array.isArray(status.motors) ? status.motors[index] : null;
  const reportedFrequencies = [
    statusMotor?.frequency_hz,
    sourceMotors[index]?.frequency_hz,
  ].filter((value) => Number.isInteger(value));
  const reportedFrequencyHz =
    reportedFrequencies.length > 0 ? Math.max(...reportedFrequencies) : null;
  const clampedFrequencyFrom =
    reportedFrequencyHz !== null && reportedFrequencyHz > limits.frequency_max_hz
      ? reportedFrequencyHz
      : null;
  const frequencyClampNotice =
    clampedFrequencyFrom !== null
      ? ` Device reports ${clampedFrequencyFrom} Hz; above the ${limits.frequency_max_hz} Hz UI maximum, so it is shown and sent clamped to ${limits.frequency_max_hz} Hz.`
      : '';
  const hints = {
    frequency_hz: `${limits.frequency_min_hz}–${limits.frequency_max_hz} Hz (${rangeSource}; UI tactile ceiling ${UI_FREQ_MAX_HZ} Hz).${frequencyClampNotice}`,
    amplitude_pct: `0–${limits.amplitude_max_pct} % requested; firmware clamps effective output to ${limits.amplitude_ceiling_pct} % (${rangeSource}).`,
    phase_deg: `0–${limits.phase_max_deg}° (360° is normalised to 0° on the device).`,
    ramp_ms: `${limits.ramp_min_ms}–${limits.ramp_max_ms} ms glide/soft-start (${rangeSource}).`,
  };

  return {
    index,
    motorNumber,
    slot: index,
    connection,
    connected,
    fitted,
    disabled,
    checked,
    runLatch,
    mode: status ? status.mode : null,
    motor,
    limits,
    hints,
    stateText,
    fittedText: info ? (fitted ? 'Fitted' : 'Not fitted') : 'Unknown',
    activeMask: info && typeof info.active_mask === 'number' ? info.active_mask : null,
    amplitudeNote: `Motor ${motorNumber} requests ${motor.amplitude_pct} %; the device's hard ceiling is ${limits.amplitude_ceiling_pct} %.`,
    global: globalControls,
    effectiveAmplitude,
    effectiveAmplitudeText: `Effective output: ${formatEffectiveAmplitude(effectiveAmplitude)}.`,
    phaseLinked,
    clampedFrequencyFrom,
  };
}

function find(root, selector) {
  return root.querySelector(selector);
}

function findAll(root, selector) {
  if (typeof root.querySelectorAll === 'function') {
    return Array.from(root.querySelectorAll(selector));
  }
  const one = root.querySelector(selector);
  return one ? [one] : [];
}

function extractPanelRoot(fragment) {
  if (!fragment) return null;
  if (typeof fragment.querySelector === 'function') {
    const found = fragment.querySelector('[data-role="motor-panel"]');
    if (found) return found;
  }
  if (Array.isArray(fragment.children)) {
    return (
      fragment.children.find(
        (child) =>
          child &&
          typeof child.matches === 'function' &&
          child.matches('[data-role="motor-panel"]'),
      ) ?? fragment.children[0] ?? null
    );
  }
  return null;
}

/**
 * Clone the page's motor panel template and bind it to one motor index.
 *
 * By default the panel replaces the container's children (the W4 single-panel
 * contract). Pass `append: true` to add it alongside existing panels; the
 * three-panel page uses `mountMotorPanels` for that.
 *
 * @param {object} options
 * @param {Document} options.doc
 * @param {Element} options.container
 * @param {HTMLTemplateElement} options.template
 * @param {number} [options.index=0]
 * @param {object} options.store
 * @param {(index:number, update:{motor:object,ensureRun:boolean})=>void} [options.onUpdate]
 * @param {boolean} [options.append=false]
 */
export function mountMotorPanel({
  doc,
  container,
  template,
  index = 0,
  store,
  onUpdate = null,
  append = false,
}) {
  if (!Number.isInteger(index) || index < 0 || index >= MOTOR_COUNT) {
    throw new RangeError(`motor index must be an integer in 0..${MOTOR_COUNT - 1}`);
  }
  if (!container || !template || !template.content) {
    throw new Error('mountMotorPanel requires a container and template element');
  }
  const fragment = template.content.cloneNode(true);
  const root = extractPanelRoot(fragment);
  if (!root) {
    throw new Error('motor panel template is missing [data-role="motor-panel"]');
  }
  if (!append) {
    if (typeof container.replaceChildren === 'function') {
      container.replaceChildren();
    } else {
      container.textContent = '';
    }
  }
  if (typeof container.appendChild !== 'function') {
    throw new Error('mountMotorPanel requires a container that can append');
  }
  container.appendChild(root);

  const prefix = `motor-${index + 1}`;
  root.id = `${prefix}-panel`;
  root.dataset.motorIndex = String(index);
  root.dataset.motorNumber = String(index + 1);
  root.dataset.slot = String(index);

  const title = find(root, '[data-role="title"]');
  if (title) {
    title.id = `${prefix}-title`;
    title.textContent = `Motor ${index + 1}`;
    root.setAttribute('aria-labelledby', title.id);
  }
  const slotLabel = find(root, '[data-role="slot"]');
  if (slotLabel) {
    slotLabel.textContent = `Motor ${index + 1} · TDM slot ${index}`;
  }
  const legend = find(root, 'legend');
  if (legend) {
    legend.textContent = `Motor ${index + 1} controls`;
  }
  const enabledLabel = find(root, '[data-role="enabled-label"]');
  if (enabledLabel) {
    enabledLabel.textContent = `Enable / run motor ${index + 1}`;
  }

  const fieldset = find(root, '[data-role="fieldset"]');
  const stateLine = find(root, '[data-role="state"]');
  const fittedBadge = find(root, '[data-role="fitted-badge"]');
  const effectiveLine = find(root, '[data-role="effective-amplitude"]');
  const enabledInput = find(root, '[data-control="enabled"]');
  const waveformSelect = find(root, '[data-control="waveform"]');

  const fieldElements = {};
  for (const field of PANEL_FIELDS) {
    const inputs = findAll(root, `[data-field="${field}"]`);
    const slider = inputs.find((el) => el.dataset.kind === 'slider');
    const number = inputs.find((el) => el.dataset.kind === 'number');
    const hint = find(root, `[data-hint="${field}"]`);
    const label = find(root, `[data-label="${field}"]`);
    if (slider) {
      slider.id = `${prefix}-${field}-slider`;
      slider.setAttribute(
        'aria-label',
        `Motor ${index + 1} ${field.replace(/_/g, ' ')} slider`,
      );
    }
    if (number) {
      number.id = `${prefix}-${field}`;
      if (label) label.htmlFor = number.id;
      if (hint) {
        hint.id = `${prefix}-${field}-hint`;
        number.setAttribute('aria-describedby', hint.id);
        if (slider) slider.setAttribute('aria-describedby', hint.id);
      }
    }
    fieldElements[field] = { slider, number, hint, label };
  }

  if (enabledInput) {
    enabledInput.id = `${prefix}-enabled`;
  }
  if (waveformSelect) {
    waveformSelect.id = `${prefix}-waveform`;
    const waveformLabel = find(root, '[data-label="waveform"]');
    if (waveformLabel) waveformLabel.htmlFor = waveformSelect.id;
  }

  const currentInitial = normalizePanelMotor(
    (store.getState().motors ?? [])[index] ?? DEFAULT_MOTOR_PARAMS,
  );
  let lastWaveform =
    currentInitial.waveform !== WAVEFORM.OFF
      ? currentInitial.waveform
      : WAVEFORM.SINE;

  function emitUpdate(motor, ensureRun) {
    if (typeof onUpdate === 'function') {
      onUpdate(index, { motor, ensureRun });
    }
  }

  function render(state = store.getState()) {
    const view = buildPanelViewModel(state, index);
    if (view.motor.waveform !== WAVEFORM.OFF) {
      lastWaveform = view.motor.waveform;
    }
    root.dataset.connection = view.connection;
    root.dataset.fitted = view.fitted
      ? 'true'
      : view.activeMask === null
        ? 'unknown'
        : 'false';
    root.dataset.disabled = view.disabled ? 'true' : 'false';
    root.setAttribute('aria-disabled', view.disabled ? 'true' : 'false');
    if (root.classList) {
      root.classList.toggle('is-disabled', view.disabled);
      root.classList.toggle(
        'is-unfitted',
        view.activeMask !== null && !view.fitted,
      );
    }

    if (fieldset) fieldset.disabled = view.disabled;
    if (stateLine) stateLine.textContent = view.stateText;
    if (effectiveLine) {
      effectiveLine.textContent = view.effectiveAmplitudeText;
      if (effectiveLine.dataset) {
        effectiveLine.dataset.effectivePct = String(
          view.effectiveAmplitude.effective_pct,
        );
        effectiveLine.dataset.phaseLinked = view.phaseLinked ? 'true' : 'false';
      }
    }
    if (fittedBadge) {
      fittedBadge.textContent = view.fittedText;
      fittedBadge.hidden = view.activeMask === null || view.fitted;
    }

    if (enabledInput) {
      enabledInput.checked = view.checked;
      enabledInput.disabled = view.disabled;
    }
    if (waveformSelect) {
      waveformSelect.value = String(view.motor.waveform);
      waveformSelect.disabled = view.disabled;
    }
    if (waveformSelect) {
      for (const option of Array.from(waveformSelect.options ?? [])) {
        option.disabled = view.disabled;
      }
    }

    for (const field of PANEL_FIELDS) {
      const elements = fieldElements[field];
      const limits = view.limits;
      const value = view.motor[field];
      let min;
      let max;
      if (field === 'frequency_hz') {
        min = limits.frequency_min_hz;
        max = limits.frequency_max_hz;
      } else if (field === 'amplitude_pct') {
        min = limits.amplitude_min_pct;
        max = limits.amplitude_max_pct;
      } else if (field === 'phase_deg') {
        min = limits.phase_min_deg;
        max = limits.phase_max_deg;
      } else {
        min = limits.ramp_min_ms;
        max = limits.ramp_max_ms;
      }
      for (const input of [elements.slider, elements.number]) {
        if (!input) continue;
        input.min = String(min);
        input.max = String(max);
        // Range sliders move in 5-unit increments; paired number inputs keep
        // 1-unit precision for direct entry.
        input.step =
          input === elements.slider ? String(UI_SLIDER_STEP) : '1';
        input.value = String(value);
        input.disabled = view.disabled;
      }
      if (elements.hint) {
        elements.hint.textContent = view.hints[field];
      }
    }
    return view;
  }

  function currentLimits() {
    return controlLimitsFromInfo(store.getState().deviceInfo);
  }

  function panelDisabled(state = store.getState()) {
    return buildPanelViewModel(state, index).disabled;
  }

  if (enabledInput) {
    enabledInput.addEventListener('change', () => {
      const state = store.getState();
      if (panelDisabled(state)) {
        render(state);
        return;
      }
      const limits = controlLimitsFromInfo(state.deviceInfo);
      const result = updateMotorEnabled(
        state.motors,
        index,
        enabledInput.checked,
        lastWaveform,
        limits,
      );
      if (result.waveform !== WAVEFORM.OFF) lastWaveform = result.waveform;
      store.setState({ motors: result.motors });
      emitUpdate(result.motor, result.ensureRun);
      render(store.getState());
    });
  }

  if (waveformSelect) {
    waveformSelect.addEventListener('change', () => {
      const state = store.getState();
      if (panelDisabled(state)) {
        render(state);
        return;
      }
      const limits = controlLimitsFromInfo(state.deviceInfo);
      const result = updateMotorWaveform(
        state.motors,
        index,
        Number(waveformSelect.value),
        limits,
      );
      if (result.waveform !== WAVEFORM.OFF) lastWaveform = result.waveform;
      if (result.changed) {
        store.setState({ motors: result.motors });
        emitUpdate(result.motor, result.ensureRun);
      }
      render(store.getState());
    });
  }

  function commitField(field, rawValue) {
    const state = store.getState();
    if (panelDisabled(state)) {
      render(state);
      return;
    }
    const limits = controlLimitsFromInfo(state.deviceInfo);
    if (field === 'phase_deg') {
      const activeMask =
        state.deviceInfo && typeof state.deviceInfo.active_mask === 'number'
          ? state.deviceInfo.active_mask
          : 0;
      const linked = Boolean(
        normalizeGlobalControls(state.global, limits).phase_locked &&
          canLinkPhase(activeMask),
      );
      if (linked) {
        const linkedResult = applyPhaseLinkChange(
          state.motors,
          index,
          rawValue,
          { limits, activeMask, linked: true },
        );
        if (linkedResult.value === null) {
          render(store.getState());
          return;
        }
        if (linkedResult.changes.length > 0) {
          store.setState({ motors: linkedResult.motors });
          for (const change of linkedResult.changes) {
            if (typeof onUpdate === 'function') {
              onUpdate(change.index, {
                motor: change.motor,
                ensureRun: false,
              });
            }
          }
        }
        render(store.getState());
        return;
      }
    }
    const result = applyMotorControl(
      state.motors,
      index,
      field,
      rawValue,
      limits,
    );
    if (result.value === null) {
      render(store.getState());
      return;
    }
    if (result.changed) {
      store.setState({ motors: result.motors });
      emitUpdate(result.motor, false);
    }
    render(store.getState());
  }

  for (const field of PANEL_FIELDS) {
    const { slider, number } = fieldElements[field];
    if (slider) {
      const commitSlider = () => {
        const limits = currentLimits();
        const snapped = snapControlValueToStep(field, slider.value, limits);
        commitField(field, snapped === null ? slider.value : snapped);
      };
      slider.addEventListener('input', commitSlider);
      slider.addEventListener('change', commitSlider);
    }
    if (number) {
      number.addEventListener('input', () => {
        const rawText = number.value;
        const parsed = parseControlValue(rawText);
        if (parsed === null) return; // let the user finish typing
        const limits = currentLimits();
        const clamped = clampControlValue(field, parsed, limits);
        if (clamped === null || clamped !== Math.round(parsed)) {
          // Out-of-range text waits for change/blur so typing max/out-of-range
          // values is not prematurely rewritten; commit on change clamps.
          const rawMin = number.min === '' ? -Infinity : Number(number.min);
          const rawMax = number.max === '' ? Infinity : Number(number.max);
          if (roundedInRange(parsed, rawMin, rawMax)) {
            const snapped = snapControlValueToStep(field, parsed, limits);
            commitField(field, snapped === null ? parsed : snapped);
            if (
              !panelDisabled(store.getState()) &&
              doc &&
              doc.activeElement === number
            ) {
              number.value = rawText;
            }
          }
          return;
        }
        const snapped = snapControlValueToStep(field, parsed, limits);
        commitField(field, snapped === null ? parsed : snapped);
        // Keep the focused draft text while typing; change/blur commits the
        // visibly snapped value.
        if (
          !panelDisabled(store.getState()) &&
          doc &&
          doc.activeElement === number
        ) {
          number.value = rawText;
        }
      });
      const commitNumberChange = () => {
        const limits = currentLimits();
        const snapped = snapControlValueToStep(field, number.value, limits);
        commitField(field, snapped === null ? number.value : snapped);
      };
      number.addEventListener('change', commitNumberChange);
      number.addEventListener('keydown', (event) => {
        if (event.key === 'Enter') {
          event.preventDefault();
          commitNumberChange();
          if (typeof number.blur === 'function') number.blur();
        }
      });
    }
  }

  render(store.getState());

  return {
    index,
    root,
    elements: {
      fieldset,
      stateLine,
      fittedBadge,
      effectiveLine,
      enabledInput,
      waveformSelect,
      fieldElements,
    },
    render,
    dispose() {
      if (typeof root.remove === 'function') {
        root.remove();
        return;
      }
      if (Array.isArray(container.children)) {
        const at = container.children.indexOf(root);
        if (at !== -1) container.children.splice(at, 1);
        if (root && typeof root === 'object') root.parent = null;
      } else if (typeof container.removeChild === 'function') {
        container.removeChild(root);
      }
    },
  };
}

/**
 * Mount the reusable panel once per motor (indices 0, 1 and 2 by default) into
 * one container. Each panel binds to its own motor in the shared store; the
 * device-reported `active_mask` disables panels for slots that are not fitted.
 *
 * @param {object} options
 * @param {Document} options.doc
 * @param {Element} options.container
 * @param {HTMLTemplateElement} options.template
 * @param {object} options.store
 * @param {(index:number, update:{motor:object,ensureRun:boolean})=>void} [options.onUpdate]
 * @param {number[]} [options.indices]
 * @returns {Array<object>} mounted panels in index order
 */
export function mountMotorPanels({
  doc,
  container,
  template,
  store,
  onUpdate = null,
  indices = null,
}) {
  if (!container || !template || !template.content) {
    throw new Error('mountMotorPanels requires a container and template element');
  }
  const list = Array.isArray(indices)
    ? [...indices]
    : Array.from({ length: MOTOR_COUNT }, (_, index) => index);
  if (typeof container.replaceChildren === 'function') {
    container.replaceChildren();
  } else {
    container.textContent = '';
  }
  return list.map((index) =>
    mountMotorPanel({
      doc,
      container,
      template,
      index,
      store,
      onUpdate,
      append: true,
    }),
  );
}

function roundedInRange(value, min, max) {
  const rounded = Math.round(value);
  return rounded >= min && rounded <= max;
}
