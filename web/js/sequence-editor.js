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
  PATTERN_FLAG,
  PATTERN_KIND as FIRMWARE_PATTERN_KIND,
  WAVEFORM,
  normalizeRandomParams,
} from './protocol.js';
import {
  describeFirmwarePatternParams,
  firmwarePatternUiMaxFrequencyHz,
  isFirmwareQuickPatternId,
  normalizeFirmwarePatternEdit,
  patternSupportAvailable,
  resolveQuickPatternFirmwareParams,
} from './firmware-patterns.js';
import {
  clampControlValue,
  parseControlValue,
} from './motor-controls.js';
import {
  clampLoopCountValue,
  clampStepDurationValue,
  cloneSequence,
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
import {
  SWEEP_DEFAULTS,
  SweepValidationError,
  generateSweep,
  insertSweepSteps,
  removeSweepSteps,
} from './sweep-generator.js';
import {
  PATTERN_DEFAULTS,
  PATTERN_KIND,
  PATTERN_TEMPLATE_INFO,
  PatternValidationError,
  generatePattern,
  insertPatternSteps,
  removePatternSteps,
} from './pattern-generator.js';
import {
  QUICK_PATTERN_CUSTOMIZE_LABEL,
  QUICK_PATTERN_INFO,
  QuickPatternError,
  generateQuickPattern,
  getQuickPatternCustomizePrefill,
  getQuickPatternInfo,
  reportedMaxAmplitudePct,
} from './quick-patterns.js';
import {
  RANDOM_SEQUENCE_INFO,
  RANDOM_SEQUENCE_NAME,
  RANDOM_SEQUENCE_PATTERN_ID,
  describeRandomParams,
  resolveRandomSequenceParams,
} from './random-patterns.js';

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

function quickPatternSlug(id) {
  return String(id).replace(/_/g, '-');
}

/** DOM id for a quick-pattern card's one-click action button. */
export function quickPatternButtonId(id) {
  return `sequence-quick-pattern-${quickPatternSlug(id)}-button`;
}

/** DOM id for a quick-pattern card's Customize… button. */
export function quickPatternCustomizeButtonId(id) {
  return `sequence-quick-pattern-${quickPatternSlug(id)}-customize-button`;
}

/** DOM id for a quick-pattern card's description/parameter line. */
export function quickPatternDescriptionId(id) {
  return `sequence-quick-pattern-${quickPatternSlug(id)}-description`;
}

function buildQuickPatternCard(doc, info) {
  const card = doc.createElement('article');
  card.setAttribute(
    'class',
    info.oneShot
      ? 'quick-pattern-card quick-pattern-card-one-shot'
      : 'quick-pattern-card',
  );
  card.setAttribute('data-quick-pattern-card', info.id);
  card.setAttribute(
    'data-quick-pattern-kind',
    info.oneShot ? 'one-shot' : 'loop',
  );
  const title = doc.createElement('h4');
  title.textContent = info.name;
  const description = doc.createElement('p');
  description.id = quickPatternDescriptionId(info.id);
  description.setAttribute('class', 'hint');
  description.setAttribute('data-quick-pattern-description', info.id);
  description.textContent = info.description;
  const action = doc.createElement('button');
  action.type = 'button';
  action.id = quickPatternButtonId(info.id);
  action.setAttribute('class', 'secondary');
  action.setAttribute('data-quick-pattern-action', info.id);
  action.setAttribute(
    'aria-label',
    info.oneShot
      ? `Run max-amplitude one-shot test: ${info.name}`
      : `Try looping quick pattern: ${info.name}`,
  );
  action.textContent = info.actionLabel;
  const customize = doc.createElement('button');
  customize.type = 'button';
  customize.id = quickPatternCustomizeButtonId(info.id);
  customize.setAttribute('data-quick-pattern-customize', info.id);
  customize.setAttribute(
    'aria-label',
    `Customize quick pattern: ${info.name}`,
  );
  customize.textContent = QUICK_PATTERN_CUSTOMIZE_LABEL;
  card.appendChild(title);
  card.appendChild(description);
  card.appendChild(action);
  card.appendChild(customize);
  return card;
}

/** Populate quick-pattern cards when the containers are present but empty. */
function populateQuickPatternCards(doc, loopContainer, oneShotContainer) {
  if (typeof doc.createElement !== 'function') return;
  const populate = (container, infos) => {
    if (!container) return;
    const existing = container.children;
    if (existing && typeof existing.length === 'number' && existing.length > 0) {
      return;
    }
    for (const info of infos) {
      container.appendChild(buildQuickPatternCard(doc, info));
    }
  };
  populate(
    loopContainer,
    QUICK_PATTERN_INFO.filter((info) => !info.oneShot),
  );
  populate(
    oneShotContainer,
    QUICK_PATTERN_INFO.filter((info) => info.oneShot),
  );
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
  onQuickPattern = null,
  onStopPattern = null,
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
    sweepOpen: byId(doc, 'sequence-generate-sweep-button'),
    sweepResult: byId(doc, 'sequence-sweep-result'),
    sweepResultText: byId(doc, 'sequence-sweep-result-text'),
    sweepResultActions: byId(doc, 'sequence-sweep-result-actions'),
    sweepRemove: byId(doc, 'sequence-sweep-remove-button'),
    sweepUndo: byId(doc, 'sequence-sweep-undo-button'),
    sweepDialog: byId(doc, 'sequence-sweep-dialog'),
    sweepClose: byId(doc, 'sequence-sweep-close-button'),
    sweepCancel: byId(doc, 'sequence-sweep-cancel-button'),
    sweepInsert: byId(doc, 'sequence-sweep-insert-button'),
    sweepMotor1: byId(doc, 'sequence-sweep-motor-1'),
    sweepMotor2: byId(doc, 'sequence-sweep-motor-2'),
    sweepMotor3: byId(doc, 'sequence-sweep-motor-3'),
    sweepWaveform: byId(doc, 'sequence-sweep-waveform'),
    sweepProgression: byId(doc, 'sequence-sweep-progression'),
    sweepStartHz: byId(doc, 'sequence-sweep-start-hz'),
    sweepEndHz: byId(doc, 'sequence-sweep-end-hz'),
    sweepTimingMode: byId(doc, 'sequence-sweep-timing-mode'),
    sweepTotalDuration: byId(doc, 'sequence-sweep-total-duration'),
    sweepStepCount: byId(doc, 'sequence-sweep-step-count'),
    sweepStepDuration: byId(doc, 'sequence-sweep-step-duration'),
    sweepAmplitude: byId(doc, 'sequence-sweep-amplitude'),
    sweepPhase: byId(doc, 'sequence-sweep-phase'),
    sweepRamp: byId(doc, 'sequence-sweep-ramp'),
    sweepHold: byId(doc, 'sequence-sweep-hold'),
    sweepPosition: byId(doc, 'sequence-sweep-position'),
    sweepSummary: byId(doc, 'sequence-sweep-summary'),
    sweepWarnings: byId(doc, 'sequence-sweep-warnings'),
    sweepPreviewList: byId(doc, 'sequence-sweep-preview-list'),
    sweepMessage: byId(doc, 'sequence-sweep-message'),
    sweepAmplitudeHint: byId(doc, 'sequence-sweep-amplitude-hint'),
    patternOpen: byId(doc, 'sequence-generate-pattern-button'),
    patternResult: byId(doc, 'sequence-pattern-result'),
    patternResultText: byId(doc, 'sequence-pattern-result-text'),
    patternResultActions: byId(doc, 'sequence-pattern-result-actions'),
    patternRemove: byId(doc, 'sequence-pattern-remove-button'),
    patternUndo: byId(doc, 'sequence-pattern-undo-button'),
    patternDialog: byId(doc, 'sequence-pattern-dialog'),
    patternClose: byId(doc, 'sequence-pattern-close-button'),
    patternCancel: byId(doc, 'sequence-pattern-cancel-button'),
    patternInsert: byId(doc, 'sequence-pattern-insert-button'),
    patternTemplate: byId(doc, 'sequence-pattern-template'),
    patternDescription: byId(doc, 'sequence-pattern-description'),
    patternMotor1: byId(doc, 'sequence-pattern-motor-1'),
    patternMotor2: byId(doc, 'sequence-pattern-motor-2'),
    patternMotor3: byId(doc, 'sequence-pattern-motor-3'),
    patternFieldsTwoTone: byId(doc, 'sequence-pattern-fields-two-tone'),
    patternFieldsPing: byId(doc, 'sequence-pattern-fields-ping'),
    patternFieldsPulseTrain: byId(doc, 'sequence-pattern-fields-pulse-train'),
    patternFieldsHeartbeat: byId(doc, 'sequence-pattern-fields-heartbeat'),
    patternFieldsSwell: byId(doc, 'sequence-pattern-fields-swell'),
    patternToneAHz: byId(doc, 'sequence-pattern-tone-a-hz'),
    patternToneBHz: byId(doc, 'sequence-pattern-tone-b-hz'),
    patternSwitchMs: byId(doc, 'sequence-pattern-switch-ms'),
    patternTwoToneSteps: byId(doc, 'sequence-pattern-two-tone-steps'),
    patternPingFrequencyHz: byId(doc, 'sequence-pattern-ping-frequency-hz'),
    patternPingOnMs: byId(doc, 'sequence-pattern-ping-on-ms'),
    patternPingOffMs: byId(doc, 'sequence-pattern-ping-off-ms'),
    patternPingCycles: byId(doc, 'sequence-pattern-ping-cycles'),
    patternPulseFrequencyHz: byId(doc, 'sequence-pattern-pulse-frequency-hz'),
    patternPulseOnMs: byId(doc, 'sequence-pattern-pulse-on-ms'),
    patternPulseOffMs: byId(doc, 'sequence-pattern-pulse-off-ms'),
    patternPulseCycles: byId(doc, 'sequence-pattern-pulse-cycles'),
    patternHeartbeatFrequencyHz: byId(
      doc,
      'sequence-pattern-heartbeat-frequency-hz',
    ),
    patternHeartbeatOnMs: byId(doc, 'sequence-pattern-heartbeat-on-ms'),
    patternHeartbeatGapMs: byId(doc, 'sequence-pattern-heartbeat-gap-ms'),
    patternHeartbeatRestMs: byId(doc, 'sequence-pattern-heartbeat-rest-ms'),
    patternHeartbeatCycles: byId(doc, 'sequence-pattern-heartbeat-cycles'),
    patternSwellFreqLowHz: byId(doc, 'sequence-pattern-swell-freq-low-hz'),
    patternSwellFreqHighHz: byId(doc, 'sequence-pattern-swell-freq-high-hz'),
    patternSwellUpMs: byId(doc, 'sequence-pattern-swell-up-ms'),
    patternSwellDownMs: byId(doc, 'sequence-pattern-swell-down-ms'),
    patternSwellStepsUp: byId(doc, 'sequence-pattern-swell-steps-up'),
    patternSwellStepsDown: byId(doc, 'sequence-pattern-swell-steps-down'),
    patternSwellAmpMin: byId(doc, 'sequence-pattern-swell-amp-min'),
    patternSwellAmpMax: byId(doc, 'sequence-pattern-swell-amp-max'),
    patternWaveform: byId(doc, 'sequence-pattern-waveform'),
    patternAmplitudeField: byId(doc, 'sequence-pattern-amplitude-field'),
    patternAmplitude: byId(doc, 'sequence-pattern-amplitude'),
    patternPhase: byId(doc, 'sequence-pattern-phase'),
    patternRamp: byId(doc, 'sequence-pattern-ramp'),
    patternPosition: byId(doc, 'sequence-pattern-position'),
    patternSummary: byId(doc, 'sequence-pattern-summary'),
    patternWarnings: byId(doc, 'sequence-pattern-warnings'),
    patternPreviewList: byId(doc, 'sequence-pattern-preview-list'),
    patternMessage: byId(doc, 'sequence-pattern-message'),
    patternAmplitudeHint: byId(doc, 'sequence-pattern-amplitude-hint'),
    quickContainer: byId(doc, 'sequence-quick-patterns'),
    quickMaxContainer: byId(doc, 'sequence-max-amp-test'),
    quickHint: byId(doc, 'sequence-quick-pattern-hint'),
    quickMaxHint: byId(doc, 'sequence-max-amp-hint'),
    randomButton: byId(doc, quickPatternButtonId(RANDOM_SEQUENCE_PATTERN_ID)),
    randomCustomize: byId(
      doc,
      quickPatternCustomizeButtonId(RANDOM_SEQUENCE_PATTERN_ID),
    ),
    randomDescription: byId(
      doc,
      quickPatternDescriptionId(RANDOM_SEQUENCE_PATTERN_ID),
    ),
    randomNote: byId(doc, 'sequence-quick-pattern-random-sequence-note'),
    quickResult: byId(doc, 'sequence-quick-pattern-result'),
    quickResultText: byId(doc, 'sequence-quick-pattern-result-text'),
    quickRestore: byId(doc, 'sequence-quick-pattern-restore-button'),
    quickConfirmDialog: byId(doc, 'sequence-quick-pattern-confirm-dialog'),
    quickConfirmTitle: byId(doc, 'sequence-quick-pattern-confirm-title'),
    quickConfirmText: byId(doc, 'sequence-quick-pattern-confirm-text'),
    quickConfirmOk: byId(doc, 'sequence-quick-pattern-confirm-button'),
    quickConfirmCancel: byId(doc, 'sequence-quick-pattern-confirm-cancel-button'),
    patternStop: byId(doc, 'sequence-pattern-stop-button'),
    patternStatus: byId(doc, 'sequence-firmware-pattern-status'),
    firmwareDialog: byId(doc, 'sequence-firmware-pattern-dialog'),
    firmwareTitle: byId(doc, 'sequence-firmware-pattern-title'),
    firmwareClose: byId(doc, 'sequence-firmware-pattern-close-button'),
    firmwareCancel: byId(doc, 'sequence-firmware-pattern-cancel-button'),
    firmwareApply: byId(doc, 'sequence-firmware-pattern-apply-button'),
    firmwareSave: byId(doc, 'sequence-firmware-pattern-save-button'),
    firmwareMessage: byId(doc, 'sequence-firmware-pattern-message'),
    firmwareSummary: byId(doc, 'sequence-firmware-pattern-summary'),
    firmwareMotor1: byId(doc, 'sequence-firmware-pattern-motor-1'),
    firmwareMotor2: byId(doc, 'sequence-firmware-pattern-motor-2'),
    firmwareMotor3: byId(doc, 'sequence-firmware-pattern-motor-3'),
    firmwareFrequencyA: byId(doc, 'sequence-firmware-pattern-frequency-a'),
    firmwareFrequencyB: byId(doc, 'sequence-firmware-pattern-frequency-b'),
    firmwareWaveform: byId(doc, 'sequence-firmware-pattern-waveform'),
    firmwareAmplitude: byId(doc, 'sequence-firmware-pattern-amplitude'),
    firmwarePhase: byId(doc, 'sequence-firmware-pattern-phase'),
    firmwareSpread: byId(doc, 'sequence-firmware-pattern-phase-spread'),
    firmwareRamp: byId(doc, 'sequence-firmware-pattern-ramp'),
    firmwareRate: byId(doc, 'sequence-firmware-pattern-rate'),
    firmwareDuty: byId(doc, 'sequence-firmware-pattern-duty'),
    firmwareEnvelopeShape: byId(doc, 'sequence-firmware-pattern-envelope-shape'),
    firmwareDepth: byId(doc, 'sequence-firmware-pattern-depth'),
    firmwareAttack: byId(doc, 'sequence-firmware-pattern-attack'),
    firmwareSustain: byId(doc, 'sequence-firmware-pattern-sustain'),
    firmwareDecay: byId(doc, 'sequence-firmware-pattern-decay'),
    firmwareDoubleTap: byId(doc, 'sequence-firmware-pattern-double-tap'),
    firmwareFieldFrequencyB: byId(doc, 'sequence-firmware-pattern-field-frequency-b'),
    firmwareFieldRate: byId(doc, 'sequence-firmware-pattern-field-rate'),
    firmwareFieldDuty: byId(doc, 'sequence-firmware-pattern-field-duty'),
    firmwareFieldEnvelopeShape: byId(doc, 'sequence-firmware-pattern-field-envelope-shape'),
    firmwareFieldDepth: byId(doc, 'sequence-firmware-pattern-field-depth'),
    firmwareFieldAttack: byId(doc, 'sequence-firmware-pattern-field-attack'),
    firmwareFieldSustain: byId(doc, 'sequence-firmware-pattern-field-sustain'),
    firmwareFieldDecay: byId(doc, 'sequence-firmware-pattern-field-decay'),
    firmwareFieldDoubleTap: byId(doc, 'sequence-firmware-pattern-field-double-tap'),
    randomDialog: byId(doc, 'sequence-random-pattern-dialog'),
    randomTitle: byId(doc, 'sequence-random-pattern-title'),
    randomClose: byId(doc, 'sequence-random-pattern-close-button'),
    randomCancel: byId(doc, 'sequence-random-pattern-cancel-button'),
    randomApply: byId(doc, 'sequence-random-pattern-apply-button'),
    randomSave: byId(doc, 'sequence-random-pattern-save-button'),
    randomMessage: byId(doc, 'sequence-random-pattern-message'),
    randomSummary: byId(doc, 'sequence-random-pattern-summary'),
    randomMotor1: byId(doc, 'sequence-random-pattern-motor-1'),
    randomMotor2: byId(doc, 'sequence-random-pattern-motor-2'),
    randomMotor3: byId(doc, 'sequence-random-pattern-motor-3'),
    randomKindGate: byId(doc, 'sequence-random-pattern-kind-gate'),
    randomKindPing: byId(doc, 'sequence-random-pattern-kind-ping'),
    randomKindSwell: byId(doc, 'sequence-random-pattern-kind-swell'),
    randomKindBeat: byId(doc, 'sequence-random-pattern-kind-beat'),
    randomWaveSine: byId(doc, 'sequence-random-pattern-waveform-sine'),
    randomWaveTriangle: byId(doc, 'sequence-random-pattern-waveform-triangle'),
    randomWavePulse: byId(doc, 'sequence-random-pattern-waveform-pulse'),
    randomEnvSine: byId(doc, 'sequence-random-pattern-envelope-sine'),
    randomEnvTriangle: byId(doc, 'sequence-random-pattern-envelope-triangle'),
    randomEnvRamp: byId(doc, 'sequence-random-pattern-envelope-ramp'),
    randomDurationMin: byId(doc, 'sequence-random-pattern-duration-min'),
    randomDurationMax: byId(doc, 'sequence-random-pattern-duration-max'),
    randomFrequencyMin: byId(doc, 'sequence-random-pattern-frequency-min'),
    randomFrequencyMax: byId(doc, 'sequence-random-pattern-frequency-max'),
    randomRateMin: byId(doc, 'sequence-random-pattern-rate-min'),
    randomRateMax: byId(doc, 'sequence-random-pattern-rate-max'),
    randomDutyMin: byId(doc, 'sequence-random-pattern-duty-min'),
    randomDutyMax: byId(doc, 'sequence-random-pattern-duty-max'),
    randomDepthMin: byId(doc, 'sequence-random-pattern-depth-min'),
    randomDepthMax: byId(doc, 'sequence-random-pattern-depth-max'),
    randomAmplitudeMin: byId(doc, 'sequence-random-pattern-amplitude-min'),
    randomAmplitudeMax: byId(doc, 'sequence-random-pattern-amplitude-max'),
  };
  populateQuickPatternCards(doc, els.quickContainer, els.quickMaxContainer);
  const quickButtons = new Map();
  const quickCustomizeButtons = new Map();
  const quickDescriptions = new Map();
  for (const info of QUICK_PATTERN_INFO) {
    const container = info.oneShot ? els.quickMaxContainer : els.quickContainer;
    let button = byId(doc, quickPatternButtonId(info.id));
    if (
      !button &&
      container &&
      typeof container.querySelector === 'function'
    ) {
      button = container.querySelector(
        `[data-quick-pattern-action="${info.id}"]`,
      );
    }
    if (button) quickButtons.set(info.id, button);
    let customize = byId(doc, quickPatternCustomizeButtonId(info.id));
    if (
      !customize &&
      container &&
      typeof container.querySelector === 'function'
    ) {
      customize = container.querySelector(
        `[data-quick-pattern-customize="${info.id}"]`,
      );
    }
    if (customize) quickCustomizeButtons.set(info.id, customize);
    let description = byId(doc, quickPatternDescriptionId(info.id));
    if (
      !description &&
      container &&
      typeof container.querySelector === 'function'
    ) {
      description = container.querySelector(
        `[data-quick-pattern-description="${info.id}"]`,
      );
    }
    if (description) quickDescriptions.set(info.id, description);
  }
  if (els.randomButton) {
    quickButtons.set(RANDOM_SEQUENCE_PATTERN_ID, els.randomButton);
  }
  if (els.randomCustomize) {
    quickCustomizeButtons.set(RANDOM_SEQUENCE_PATTERN_ID, els.randomCustomize);
  }
  if (els.randomDescription) {
    quickDescriptions.set(RANDOM_SEQUENCE_PATTERN_ID, els.randomDescription);
  }

  let stepNodes = [];
  let lastRenderedSequence = null;
  let lastLimits = null;
  let skipRebuildFor = null;
  let disposed = false;
  let sweepDialogOpen = false;
  let currentSweepPreview = null;
  let lastSweepAction = null;
  let lastSweepPreviewSequence = null;
  let lastSweepPreviewLimitsKey = null;
  let lastSweepUploadActive = null;
  let patternDialogOpen = false;
  let currentPatternPreview = null;
  let lastPatternAction = null;
  let lastPatternPreviewSequence = null;
  let lastPatternPreviewLimitsKey = null;
  let lastPatternUploadActive = null;
  let lastQuickPatternUndo = null;
  let quickResultVisible = false;
  let quickResultText = '';
  let pendingQuickPatternId = null;
  let pendingQuickConfirmFirmwareApply = null;
  let firmwarePatternContext = null;
  let currentFirmwarePatternPreview = null;
  let firmwarePatternFeedback = '';
  let randomPatternContext = null;
  let currentRandomPatternPreview = null;
  let randomPatternFeedback = '';

  function currentLimits() {
    return sequenceLimitsFromInfo(store.getState().deviceInfo);
  }

  function applyValueSequence(nextSequence) {
    skipRebuildFor = nextSequence;
    clearSweepResult();
    clearPatternResult();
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

  function applyStructuralSequence(nextSequence, extraPatch = {}, options = {}) {
    skipRebuildFor = null;
    if (!options.preserveSweepResult) clearSweepResult();
    if (!options.preservePatternResult) clearPatternResult();
    store.setState({ sequence: nextSequence, ...extraPatch });
    render(store.getState());
  }

  function clearSweepResult() {
    lastSweepAction = null;
    if (els.sweepResult) els.sweepResult.hidden = true;
    if (els.sweepResultActions) els.sweepResultActions.hidden = true;
    if (els.sweepResultText) els.sweepResultText.textContent = '';
    if (els.sweepRemove) els.sweepRemove.hidden = true;
    if (els.sweepUndo) els.sweepUndo.hidden = true;
  }

  function showSweepResult(text, { showRemove = false, showUndo = false } = {}) {
    if (!els.sweepResult) return;
    setText(els.sweepResultText, text);
    if (els.sweepResultActions) {
      els.sweepResultActions.hidden = !(showRemove || showUndo);
    }
    if (els.sweepRemove) {
      els.sweepRemove.hidden = !showRemove;
      els.sweepRemove.disabled = !showRemove;
    }
    if (els.sweepUndo) {
      els.sweepUndo.hidden = !showUndo;
      els.sweepUndo.disabled = !showUndo;
    }
    els.sweepResult.hidden = false;
  }

  function clearPatternResult() {
    lastPatternAction = null;
    if (els.patternResult) els.patternResult.hidden = true;
    if (els.patternResultActions) els.patternResultActions.hidden = true;
    if (els.patternResultText) els.patternResultText.textContent = '';
    if (els.patternRemove) els.patternRemove.hidden = true;
    if (els.patternUndo) els.patternUndo.hidden = true;
  }

  function showPatternResult(text, { showRemove = false, showUndo = false } = {}) {
    if (!els.patternResult) return;
    setText(els.patternResultText, text);
    if (els.patternResultActions) {
      els.patternResultActions.hidden = !(showRemove || showUndo);
    }
    if (els.patternRemove) {
      els.patternRemove.hidden = !showRemove;
      els.patternRemove.disabled = !showRemove;
    }
    if (els.patternUndo) {
      els.patternUndo.hidden = !showUndo;
      els.patternUndo.disabled = !showUndo;
    }
    els.patternResult.hidden = false;
  }

  function sweepStepRange(startIndex, count) {
    if (count <= 1) return `step ${startIndex + 1}`;
    return `steps ${startIndex + 1}–${startIndex + count}`;
  }

  function sweepSelectValue(el, fallback) {
    if (!el) return fallback;
    const value = el.value;
    if (value === undefined || value === null || value === '') return fallback;
    return value;
  }

  function sweepNumberInputValue(el, fallback) {
    if (!el) return fallback;
    return el.value;
  }

  function sweepCheckboxValue(el, fallback) {
    if (!el) return fallback;
    return Boolean(el.checked);
  }

  function readSweepConfig() {
    return {
      motors: [
        sweepCheckboxValue(els.sweepMotor1, SWEEP_DEFAULTS.motors[0]),
        sweepCheckboxValue(els.sweepMotor2, SWEEP_DEFAULTS.motors[1]),
        sweepCheckboxValue(els.sweepMotor3, SWEEP_DEFAULTS.motors[2]),
      ],
      waveform: sweepSelectValue(els.sweepWaveform, String(SWEEP_DEFAULTS.waveform)),
      progression: sweepSelectValue(els.sweepProgression, SWEEP_DEFAULTS.progression),
      timing_mode: sweepSelectValue(els.sweepTimingMode, SWEEP_DEFAULTS.timing_mode),
      start_hz: sweepNumberInputValue(els.sweepStartHz, SWEEP_DEFAULTS.start_hz),
      end_hz: sweepNumberInputValue(els.sweepEndHz, SWEEP_DEFAULTS.end_hz),
      total_duration_ms: sweepNumberInputValue(
        els.sweepTotalDuration,
        SWEEP_DEFAULTS.total_duration_ms,
      ),
      step_count: sweepNumberInputValue(els.sweepStepCount, SWEEP_DEFAULTS.step_count),
      step_duration_ms: sweepNumberInputValue(
        els.sweepStepDuration,
        SWEEP_DEFAULTS.step_duration_ms,
      ),
      amplitude_pct: sweepNumberInputValue(
        els.sweepAmplitude,
        SWEEP_DEFAULTS.amplitude_pct,
      ),
      phase_deg: sweepNumberInputValue(els.sweepPhase, SWEEP_DEFAULTS.phase_deg),
      ramp_ms: sweepNumberInputValue(els.sweepRamp, SWEEP_DEFAULTS.ramp_ms),
      hold_ms: sweepNumberInputValue(els.sweepHold, SWEEP_DEFAULTS.hold_ms),
    };
  }

  function applySweepLimitsToInputs(limits) {
    const setRange = (input, min, max) => {
      if (!input) return;
      input.min = String(min);
      input.max = String(max);
    };
    setRange(els.sweepStartHz, limits.frequency_min_hz, limits.frequency_max_hz);
    setRange(els.sweepEndHz, limits.frequency_min_hz, limits.frequency_max_hz);
    setRange(els.sweepStepCount, 1, limits.max_steps);
    setRange(els.sweepStepDuration, limits.duration_min_ms, limits.duration_max_ms);
    setRange(
      els.sweepTotalDuration,
      limits.duration_min_ms,
      limits.max_steps * limits.duration_max_ms,
    );
    setRange(els.sweepAmplitude, limits.amplitude_min_pct, limits.amplitude_max_pct);
    setRange(els.sweepPhase, limits.phase_min_deg, limits.phase_max_deg);
    setRange(els.sweepRamp, limits.ramp_min_ms, limits.ramp_max_ms);
    setRange(els.sweepHold, 0, limits.duration_max_ms);
    if (els.sweepAmplitudeHint) {
      els.sweepAmplitudeHint.textContent =
        `Requested amplitude is ${limits.amplitude_min_pct}–${limits.amplitude_max_pct}%; ` +
        `firmware caps effective output at the reported ${limits.amplitude_ceiling_pct}% ceiling.`;
    }
  }

  function updateSweepTimingInputs() {
    const mode = sweepSelectValue(els.sweepTimingMode, SWEEP_DEFAULTS.timing_mode);
    if (els.sweepStepCount) els.sweepStepCount.disabled = mode === 'duration';
    if (els.sweepStepDuration) els.sweepStepDuration.disabled = mode !== 'duration';
  }

  function populateSweepPositions(sequenceLength, { reset = false } = {}) {
    const select = els.sweepPosition;
    if (!select) return;
    const previous = select.value;
    const options = [];
    for (let index = 0; index <= sequenceLength; index += 1) {
      const option = doc.createElement('option');
      option.value = String(index);
      if (index === sequenceLength) {
        option.textContent =
          sequenceLength === 0
            ? 'At end (empty sequence)'
            : `At end (after step ${sequenceLength})`;
      } else {
        option.textContent = `Before step ${index + 1}`;
      }
      options.push(option);
    }
    select.textContent = '';
    for (const option of options) select.appendChild(option);
    let nextValue = String(sequenceLength);
    if (!reset) {
      const parsed = Number(previous);
      if (Number.isInteger(parsed) && parsed >= 0 && parsed <= sequenceLength) {
        nextValue = String(parsed);
      }
    }
    select.value = nextValue;
  }

  function clearSweepPreviewList() {
    if (!els.sweepPreviewList) return;
    if (typeof els.sweepPreviewList.replaceChildren === 'function') {
      els.sweepPreviewList.replaceChildren();
    } else {
      els.sweepPreviewList.children = [];
    }
  }

  function appendSweepPreviewItem(text) {
    if (!els.sweepPreviewList) return;
    const item = doc.createElement('li');
    item.textContent = text;
    els.sweepPreviewList.appendChild(item);
  }

  function refreshSweepPreview() {
    if (!els.sweepPreviewList || !els.sweepDialog) {
      return { result: null, insertable: false, message: '' };
    }
    const state = store.getState();
    const view = buildSequenceViewModel(state);
    const limits = sequenceLimitsFromInfo(state.deviceInfo);
    const sequence = state.sequence;
    const stepCount = Array.isArray(sequence?.steps) ? sequence.steps.length : 0;
    lastSweepPreviewSequence = state.sequence;
    lastSweepPreviewLimitsKey = limitsKey(state);
    lastSweepUploadActive = Boolean(view.uploading);
    populateSweepPositions(stepCount, { reset: false });
    updateSweepTimingInputs();

    let result = null;
    try {
      result = generateSweep(readSweepConfig(), limits);
    } catch (err) {
      if (!(err instanceof Error)) throw err;
      currentSweepPreview = null;
      setText(els.sweepSummary, '');
      setText(els.sweepWarnings, '');
      clearSweepPreviewList();
      const message = err.message || String(err);
      setText(els.sweepMessage, message);
      setDisabled(els.sweepInsert, true);
      if (els.sweepInsert) els.sweepInsert.title = message;
      return { result: null, insertable: false, message, insertIndex: null };
    }

    currentSweepPreview = result;
    const cfg = result.config;
    const progressionLabel = cfg.progression === 'log' ? 'logarithmic' : 'linear';
    const holdSummary =
      result.holdDurationMs > 0 ? ` + ${result.holdDurationMs} ms hold` : '';
    setText(
      els.sweepSummary,
      `${result.sweepStepCount} sweep step(s)${result.holdStepCount ? ' + 1 hold' : ''} · ` +
        `${cfg.start_hz}→${cfg.end_hz} Hz ${progressionLabel} · ` +
        `${result.sweepDurationMs} ms sweep${holdSummary} · total ${result.totalDurationMs} ms`,
    );
    setText(els.sweepWarnings, result.warnings.join(' '));

    clearSweepPreviewList();
    for (let index = 0; index < result.sweepStepCount; index += 1) {
      appendSweepPreviewItem(
        `Step ${index + 1} — ${result.frequencies[index]} Hz — ${result.steps[index].duration_ms} ms`,
      );
    }
    if (result.holdStepCount > 0) {
      const holdStep = result.steps[result.sweepStepCount];
      appendSweepPreviewItem(
        `Step ${result.stepCount} (hold) — ${result.holdFrequencyHz} Hz — ${holdStep.duration_ms} ms`,
      );
    }

    const rawPosition = els.sweepPosition ? Number(els.sweepPosition.value) : stepCount;
    const insertIndex =
      Number.isInteger(rawPosition) && rawPosition >= 0 && rawPosition <= stepCount
        ? rawPosition
        : stepCount;
    let message = '';
    let insertable = false;
    if (stepCount + result.stepCount > limits.max_steps) {
      const free = Math.max(0, limits.max_steps - stepCount);
      message =
        `Cannot insert ${result.stepCount} sweep step(s): the sequence has ` +
        `${stepCount} of ${limits.max_steps} steps (${free} free). Remove steps or ` +
        `reduce the sweep; nothing will be inserted.`;
    } else if (!view.canEditSteps) {
      message = 'Wait for the current upload to finish before inserting sweep steps.';
    } else {
      insertable = true;
    }
    setText(els.sweepMessage, message);
    setDisabled(els.sweepInsert, !insertable);
    if (els.sweepInsert) els.sweepInsert.title = insertable ? '' : message;
    return { result, insertable, message, insertIndex };
  }

  function openSweepDialog() {
    if (!els.sweepDialog) return null;
    const state = store.getState();
    const view = buildSequenceViewModel(state);
    if (!view.canEditSteps) return null;
    const limits = sequenceLimitsFromInfo(state.deviceInfo);
    const stepCount = Array.isArray(state.sequence?.steps)
      ? state.sequence.steps.length
      : 0;
    applySweepLimitsToInputs(limits);
    populateSweepPositions(stepCount, { reset: true });
    updateSweepTimingInputs();
    sweepDialogOpen = true;
    els.sweepDialog.hidden = false;
    if (typeof els.sweepDialog.showModal === 'function') {
      try {
        if (!els.sweepDialog.open) els.sweepDialog.showModal();
      } catch {
        els.sweepDialog.open = true;
      }
    } else {
      els.sweepDialog.open = true;
    }
    const preview = refreshSweepPreview();
    if (els.sweepStartHz && typeof els.sweepStartHz.focus === 'function') {
      els.sweepStartHz.focus();
    }
    return preview;
  }

  function closeSweepDialog() {
    sweepDialogOpen = false;
    if (!els.sweepDialog) return;
    if (typeof els.sweepDialog.close === 'function' && els.sweepDialog.open) {
      els.sweepDialog.close();
    }
    els.sweepDialog.open = false;
    els.sweepDialog.hidden = true;
  }

  function insertCurrentSweep() {
    const preview = refreshSweepPreview();
    if (!preview.result) return null;
    const state = store.getState();
    if (!preview.insertable) {
      return null;
    }
    const limits = sequenceLimitsFromInfo(state.deviceInfo);
    const sequence = state.sequence;
    const stepCount = Array.isArray(sequence?.steps) ? sequence.steps.length : 0;
    const rawPosition = els.sweepPosition ? Number(els.sweepPosition.value) : stepCount;
    const insertIndex =
      Number.isInteger(rawPosition) && rawPosition >= 0 && rawPosition <= stepCount
        ? rawPosition
        : stepCount;
    try {
      const next = insertSweepSteps(sequence, preview.result.steps, insertIndex, limits);
      const insertedCount = preview.result.steps.length;
      lastSweepAction = {
        kind: 'insert',
        snapshot: sequence,
        startIndex: insertIndex,
        count: insertedCount,
      };
      applyStructuralSequence(next, {}, { preserveSweepResult: true });
      showSweepResult(
        `Inserted ${insertedCount} sweep step(s) at ${sweepStepRange(insertIndex, insertedCount)}.`,
        { showRemove: true, showUndo: true },
      );
      closeSweepDialog();
      return { sequence: next, startIndex: insertIndex, count: insertedCount };
    } catch (err) {
      const message = err && err.message ? err.message : String(err);
      setText(els.sweepMessage, message);
      setDisabled(els.sweepInsert, true);
      if (els.sweepInsert) els.sweepInsert.title = message;
      if (!(err instanceof SweepValidationError)) {
        store.setState({ error: describeError(err) });
      }
      return null;
    }
  }

  function removeInsertedSweep() {
    if (!lastSweepAction || lastSweepAction.kind !== 'insert') return null;
    const state = store.getState();
    if (!buildSequenceViewModel(state).canEditSteps) return null;
    const { startIndex, count } = lastSweepAction;
    try {
      const next = removeSweepSteps(state.sequence, startIndex, count);
      lastSweepAction = {
        kind: 'remove',
        snapshot: state.sequence,
        startIndex,
        count,
      };
      applyStructuralSequence(next, {}, { preserveSweepResult: true });
      showSweepResult(
        `Removed ${count} inserted sweep step(s) from ${sweepStepRange(startIndex, count)}.`,
        { showRemove: false, showUndo: true },
      );
      return next;
    } catch (err) {
      showSweepResult(
        `Could not remove inserted sweep steps: ${err && err.message ? err.message : String(err)}`,
        { showRemove: false, showUndo: true },
      );
      return null;
    }
  }

  function undoSweepEdit() {
    if (!lastSweepAction || !lastSweepAction.snapshot) return null;
    const state = store.getState();
    if (!buildSequenceViewModel(state).canEditSteps) return null;
    const restored = lastSweepAction.snapshot;
    lastSweepAction = null;
    applyStructuralSequence(restored, {}, { preserveSweepResult: true });
    showSweepResult('Undid the last sweep edit — the previous sequence is restored.', {
      showRemove: false,
      showUndo: false,
    });
    return restored;
  }

  function patternStepRange(startIndex, count) {
    if (count <= 1) return `step ${startIndex + 1}`;
    return `steps ${startIndex + 1}–${startIndex + count}`;
  }

  function readPatternKind() {
    const value = sweepSelectValue(els.patternTemplate, PATTERN_KIND.TWO_TONE);
    return Object.values(PATTERN_KIND).includes(value) ? value : PATTERN_KIND.TWO_TONE;
  }

  function readPatternConfig() {
    const kind = readPatternKind();
    const defaults = PATTERN_DEFAULTS[kind];
    const config = {
      motors: [
        sweepCheckboxValue(els.patternMotor1, defaults.motors[0]),
        sweepCheckboxValue(els.patternMotor2, defaults.motors[1]),
        sweepCheckboxValue(els.patternMotor3, defaults.motors[2]),
      ],
      waveform: sweepSelectValue(els.patternWaveform, String(defaults.waveform)),
      amplitude_pct: sweepNumberInputValue(els.patternAmplitude, defaults.amplitude_pct),
      phase_deg: sweepNumberInputValue(els.patternPhase, defaults.phase_deg),
      ramp_ms: sweepNumberInputValue(els.patternRamp, defaults.ramp_ms),
    };
    if (kind === PATTERN_KIND.TWO_TONE) {
      config.tone_a_hz = sweepNumberInputValue(els.patternToneAHz, defaults.tone_a_hz);
      config.tone_b_hz = sweepNumberInputValue(els.patternToneBHz, defaults.tone_b_hz);
      config.switch_ms = sweepNumberInputValue(els.patternSwitchMs, defaults.switch_ms);
      config.steps = sweepNumberInputValue(
        els.patternTwoToneSteps,
        defaults.steps,
      );
    } else if (kind === PATTERN_KIND.PING) {
      config.frequency_hz = sweepNumberInputValue(
        els.patternPingFrequencyHz,
        defaults.frequency_hz,
      );
      config.on_ms = sweepNumberInputValue(els.patternPingOnMs, defaults.on_ms);
      config.off_ms = sweepNumberInputValue(els.patternPingOffMs, defaults.off_ms);
      config.cycles = sweepNumberInputValue(els.patternPingCycles, defaults.cycles);
    } else if (kind === PATTERN_KIND.PULSE_TRAIN) {
      config.frequency_hz = sweepNumberInputValue(
        els.patternPulseFrequencyHz,
        defaults.frequency_hz,
      );
      config.on_ms = sweepNumberInputValue(els.patternPulseOnMs, defaults.on_ms);
      config.off_ms = sweepNumberInputValue(els.patternPulseOffMs, defaults.off_ms);
      config.cycles = sweepNumberInputValue(els.patternPulseCycles, defaults.cycles);
    } else if (kind === PATTERN_KIND.HEARTBEAT) {
      config.frequency_hz = sweepNumberInputValue(
        els.patternHeartbeatFrequencyHz,
        defaults.frequency_hz,
      );
      config.on_ms = sweepNumberInputValue(
        els.patternHeartbeatOnMs,
        defaults.on_ms,
      );
      config.gap_ms = sweepNumberInputValue(
        els.patternHeartbeatGapMs,
        defaults.gap_ms,
      );
      config.rest_ms = sweepNumberInputValue(
        els.patternHeartbeatRestMs,
        defaults.rest_ms,
      );
      config.cycles = sweepNumberInputValue(
        els.patternHeartbeatCycles,
        defaults.cycles,
      );
    } else if (kind === PATTERN_KIND.SWELL) {
      config.frequency_low_hz = sweepNumberInputValue(
        els.patternSwellFreqLowHz,
        defaults.frequency_low_hz,
      );
      config.frequency_high_hz = sweepNumberInputValue(
        els.patternSwellFreqHighHz,
        defaults.frequency_high_hz,
      );
      config.up_ms = sweepNumberInputValue(els.patternSwellUpMs, defaults.up_ms);
      config.down_ms = sweepNumberInputValue(els.patternSwellDownMs, defaults.down_ms);
      config.steps_up = sweepNumberInputValue(
        els.patternSwellStepsUp,
        defaults.steps_up,
      );
      config.steps_down = sweepNumberInputValue(
        els.patternSwellStepsDown,
        defaults.steps_down,
      );
      config.amp_min_pct = sweepNumberInputValue(
        els.patternSwellAmpMin,
        defaults.amp_min_pct,
      );
      config.amp_max_pct = sweepNumberInputValue(
        els.patternSwellAmpMax,
        defaults.amp_max_pct,
      );
    }
    return { kind, config };
  }

  function updatePatternFieldVisibility() {
    const kind = readPatternKind();
    setHidden(els.patternFieldsTwoTone, kind !== PATTERN_KIND.TWO_TONE);
    setHidden(els.patternFieldsPing, kind !== PATTERN_KIND.PING);
    setHidden(els.patternFieldsPulseTrain, kind !== PATTERN_KIND.PULSE_TRAIN);
    setHidden(els.patternFieldsHeartbeat, kind !== PATTERN_KIND.HEARTBEAT);
    setHidden(els.patternFieldsSwell, kind !== PATTERN_KIND.SWELL);
    if (els.patternAmplitudeField) {
      els.patternAmplitudeField.hidden = kind === PATTERN_KIND.SWELL;
    }
    const info = PATTERN_TEMPLATE_INFO.find((entry) => entry.kind === kind);
    setText(
      els.patternDescription,
      `${info ? `${info.label}: ${info.description}` : ''} The device plays an uploaded, started sequence autonomously — safe to close this page.`,
    );
  }

  function applyPatternLimitsToInputs(limits) {
    const setRange = (input, min, max) => {
      if (!input) return;
      input.min = String(min);
      input.max = String(max);
    };
    for (const input of [
      els.patternToneAHz,
      els.patternToneBHz,
      els.patternPingFrequencyHz,
      els.patternPulseFrequencyHz,
      els.patternHeartbeatFrequencyHz,
      els.patternSwellFreqLowHz,
      els.patternSwellFreqHighHz,
    ]) {
      setRange(input, limits.frequency_min_hz, limits.frequency_max_hz);
    }
    setRange(els.patternSwitchMs, limits.duration_min_ms, limits.duration_max_ms);
    setRange(els.patternPingOnMs, limits.duration_min_ms, limits.duration_max_ms);
    setRange(els.patternPingOffMs, 0, limits.duration_max_ms);
    setRange(els.patternPulseOnMs, limits.duration_min_ms, limits.duration_max_ms);
    setRange(els.patternPulseOffMs, 0, limits.duration_max_ms);
    setRange(els.patternHeartbeatOnMs, limits.duration_min_ms, limits.duration_max_ms);
    setRange(els.patternHeartbeatGapMs, 0, limits.duration_max_ms);
    setRange(els.patternHeartbeatRestMs, 0, limits.duration_max_ms);
    setRange(els.patternSwellUpMs, limits.duration_min_ms, limits.duration_max_ms);
    setRange(els.patternSwellDownMs, limits.duration_min_ms, limits.duration_max_ms);
    for (const input of [
      els.patternTwoToneSteps,
      els.patternPingCycles,
      els.patternPulseCycles,
      els.patternHeartbeatCycles,
      els.patternSwellStepsUp,
      els.patternSwellStepsDown,
    ]) {
      setRange(input, 1, limits.max_steps);
    }
    for (const input of [
      els.patternAmplitude,
      els.patternSwellAmpMin,
      els.patternSwellAmpMax,
    ]) {
      setRange(input, limits.amplitude_min_pct, limits.amplitude_max_pct);
    }
    setRange(els.patternPhase, limits.phase_min_deg, limits.phase_max_deg);
    setRange(els.patternRamp, limits.ramp_min_ms, limits.ramp_max_ms);
    if (els.patternAmplitudeHint) {
      els.patternAmplitudeHint.textContent =
        `Requested amplitude is ${limits.amplitude_min_pct}–${limits.amplitude_max_pct}%; ` +
        `firmware caps effective output at the reported ${limits.amplitude_ceiling_pct}% ceiling.`;
    }
  }

  function populatePatternPositions(sequenceLength, { reset = false } = {}) {
    const select = els.patternPosition;
    if (!select) return;
    const previous = select.value;
    const options = [];
    for (let index = 0; index <= sequenceLength; index += 1) {
      const option = doc.createElement('option');
      option.value = String(index);
      if (index === sequenceLength) {
        option.textContent =
          sequenceLength === 0
            ? 'At end (empty sequence)'
            : `At end (after step ${sequenceLength})`;
      } else {
        option.textContent = `Before step ${index + 1}`;
      }
      options.push(option);
    }
    select.textContent = '';
    for (const option of options) select.appendChild(option);
    let nextValue = String(sequenceLength);
    if (!reset) {
      const parsed = Number(previous);
      if (Number.isInteger(parsed) && parsed >= 0 && parsed <= sequenceLength) {
        nextValue = String(parsed);
      }
    }
    select.value = nextValue;
  }

  function clearPatternPreviewList() {
    if (!els.patternPreviewList) return;
    if (typeof els.patternPreviewList.replaceChildren === 'function') {
      els.patternPreviewList.replaceChildren();
    } else {
      els.patternPreviewList.children = [];
    }
  }

  function appendPatternPreviewItem(text) {
    if (!els.patternPreviewList) return;
    const item = doc.createElement('li');
    item.textContent = text;
    els.patternPreviewList.appendChild(item);
  }

  function formatRateHz(hz) {
    if (!Number.isFinite(hz)) return '—';
    if (Number.isInteger(hz)) return String(hz);
    return hz.toFixed(2).replace(/0+$/, '').replace(/\.$/, '');
  }

  function patternSummaryText(result) {
    if (result.kind === PATTERN_KIND.TWO_TONE) {
      return (
        `${result.stepCount} step(s) (${result.pairCount} A/B pair(s)) · ` +
        `${result.toneAHz}/${result.toneBHz} Hz alternating every ${result.switchMs} ms · ` +
        `Δf = ${result.beatDifferenceHz} Hz · switch rate ${formatRateHz(result.switchRateHz)} Hz · ` +
        `total ${result.totalDurationMs} ms`
      );
    }
    if (result.kind === PATTERN_KIND.HEARTBEAT) {
      return (
        `Heartbeat: ${result.cycles} double-tap cycle(s) (${result.pulseCount} taps) · ` +
        `${result.frequencyHz} Hz on ${result.onMs} ms / gap ${result.gapMs} ms / ` +
        `on ${result.onMs} ms / rest ${result.restMs} ms · ${result.stepCount} step(s) · ` +
        `cycle ${result.periodMs} ms (${formatRateHz(result.repetitionRateHz)} cycles/s) · ` +
        `total ${result.totalDurationMs} ms`
      );
    }
    if (result.kind === PATTERN_KIND.SWELL) {
      const freqText =
        result.frequencyLowHz === result.frequencyHighHz
          ? `${result.frequencyLowHz} Hz fixed`
          : `${result.frequencyLowHz}→${result.frequencyHighHz}→${result.frequencyLowHz} Hz`;
      return (
        `Swell: ${result.stepCount} step(s) (${result.upSteps} up + ${result.downSteps} down) · ` +
        `${freqText} · amplitude ${result.amplitudeMinPct}→${result.amplitudeMaxPct}→${result.amplitudeMinPct}% · ` +
        `total ${result.totalDurationMs} ms`
      );
    }
    const label = result.kind === PATTERN_KIND.PING ? 'Ping' : 'Pulse train';
    const offText =
      result.offMs > 0 ? `off ${result.offMs} ms` : 'no off step';
    return (
      `${label}: ${result.cycles} pulse(s) · ${result.frequencyHz} Hz on ${result.onMs} ms / ` +
      `${offText} · ${result.stepCount} step(s) · cycle ${result.periodMs} ms ` +
      `(${formatRateHz(result.repetitionRateHz)} cycles/s) · total ${result.totalDurationMs} ms`
    );
  }

  function patternPreviewItem(result, index) {
    const step = result.steps[index];
    if (result.kind === PATTERN_KIND.TWO_TONE) {
      return `Step ${index + 1} (${result.toneSequence[index]}) — ${result.frequencies[index]} Hz — ${step.duration_ms} ms`;
    }
    if (result.kind === PATTERN_KIND.SWELL) {
      return (
        `Step ${index + 1} (${result.directions[index]}) — ${result.frequencies[index]} Hz — ` +
        `${result.amplitudes[index]}% — ${step.duration_ms} ms`
      );
    }
    if (result.kind === PATTERN_KIND.HEARTBEAT) {
      const slot =
        result.cycleSlots[index % result.cycleSlots.length] ?? 'on';
      return slot === 'off'
        ? `Step ${index + 1} (off) — off — ${step.duration_ms} ms`
        : `Step ${index + 1} (on) — ${result.frequencyHz} Hz — ${step.duration_ms} ms`;
    }
    const isOff = result.offMs > 0 && index % 2 === 1;
    return isOff
      ? `Step ${index + 1} (off) — off — ${step.duration_ms} ms`
      : `Step ${index + 1} (on) — ${result.frequencyHz} Hz — ${step.duration_ms} ms`;
  }

  function refreshPatternPreview() {
    if (!els.patternPreviewList || !els.patternDialog) {
      return { result: null, insertable: false, message: '' };
    }
    const state = store.getState();
    const view = buildSequenceViewModel(state);
    const limits = sequenceLimitsFromInfo(state.deviceInfo);
    const sequence = state.sequence;
    const stepCount = Array.isArray(sequence?.steps) ? sequence.steps.length : 0;
    lastPatternPreviewSequence = state.sequence;
    lastPatternPreviewLimitsKey = limitsKey(state);
    lastPatternUploadActive = Boolean(view.uploading);
    applyPatternLimitsToInputs(limits);
    updatePatternFieldVisibility();
    populatePatternPositions(stepCount, { reset: false });

    let result = null;
    try {
      const { kind, config } = readPatternConfig();
      result = generatePattern(kind, config, limits);
    } catch (err) {
      if (!(err instanceof Error)) throw err;
      currentPatternPreview = null;
      setText(els.patternSummary, '');
      setText(els.patternWarnings, '');
      clearPatternPreviewList();
      const message = err.message || String(err);
      setText(els.patternMessage, message);
      setDisabled(els.patternInsert, true);
      if (els.patternInsert) els.patternInsert.title = message;
      return { result: null, insertable: false, message, insertIndex: null };
    }

    currentPatternPreview = result;
    setText(els.patternSummary, patternSummaryText(result));
    setText(els.patternWarnings, result.warnings.join(' '));
    clearPatternPreviewList();
    for (let index = 0; index < result.stepCount; index += 1) {
      appendPatternPreviewItem(patternPreviewItem(result, index));
    }

    const rawPosition = els.patternPosition ? Number(els.patternPosition.value) : stepCount;
    const insertIndex =
      Number.isInteger(rawPosition) && rawPosition >= 0 && rawPosition <= stepCount
        ? rawPosition
        : stepCount;
    let message = '';
    let insertable = false;
    if (stepCount + result.stepCount > limits.max_steps) {
      const free = Math.max(0, limits.max_steps - stepCount);
      message =
        `Cannot insert ${result.stepCount} pattern step(s): the sequence has ` +
        `${stepCount} of ${limits.max_steps} steps (${free} free). Remove steps or ` +
        `reduce the pattern; nothing will be inserted.`;
    } else if (!view.canEditSteps) {
      message = 'Wait for the current upload to finish before inserting pattern steps.';
    } else {
      insertable = true;
    }
    setText(els.patternMessage, message);
    setDisabled(els.patternInsert, !insertable);
    if (els.patternInsert) els.patternInsert.title = insertable ? '' : message;
    return { result, insertable, message, insertIndex };
  }

  function setCheckboxValue(el, value) {
    if (el) el.checked = Boolean(value);
  }

  function applyPatternPrefill(template, config) {
    const defaults = PATTERN_DEFAULTS[template] ?? PATTERN_DEFAULTS[PATTERN_KIND.TWO_TONE];
    const source = config && typeof config === 'object' ? config : defaults;
    const value = (key) => source[key] ?? defaults[key];
    setInputValue(els.patternTemplate, template);
    setCheckboxValue(els.patternMotor1, (source.motors ?? defaults.motors)[0]);
    setCheckboxValue(els.patternMotor2, (source.motors ?? defaults.motors)[1]);
    setCheckboxValue(els.patternMotor3, (source.motors ?? defaults.motors)[2]);
    setInputValue(els.patternWaveform, value('waveform'));
    if (els.patternAmplitude) {
      els.patternAmplitude.value = String(value('amplitude_pct'));
    }
    setInputValue(els.patternPhase, value('phase_deg'));
    setInputValue(els.patternRamp, value('ramp_ms'));
    if (template === PATTERN_KIND.TWO_TONE) {
      setInputValue(els.patternToneAHz, value('tone_a_hz'));
      setInputValue(els.patternToneBHz, value('tone_b_hz'));
      setInputValue(els.patternSwitchMs, value('switch_ms'));
      setInputValue(els.patternTwoToneSteps, value('steps'));
    } else if (template === PATTERN_KIND.PING) {
      setInputValue(els.patternPingFrequencyHz, value('frequency_hz'));
      setInputValue(els.patternPingOnMs, value('on_ms'));
      setInputValue(els.patternPingOffMs, value('off_ms'));
      setInputValue(els.patternPingCycles, value('cycles'));
    } else if (template === PATTERN_KIND.PULSE_TRAIN) {
      setInputValue(els.patternPulseFrequencyHz, value('frequency_hz'));
      setInputValue(els.patternPulseOnMs, value('on_ms'));
      setInputValue(els.patternPulseOffMs, value('off_ms'));
      setInputValue(els.patternPulseCycles, value('cycles'));
    } else if (template === PATTERN_KIND.HEARTBEAT) {
      setInputValue(els.patternHeartbeatFrequencyHz, value('frequency_hz'));
      setInputValue(els.patternHeartbeatOnMs, value('on_ms'));
      setInputValue(els.patternHeartbeatGapMs, value('gap_ms'));
      setInputValue(els.patternHeartbeatRestMs, value('rest_ms'));
      setInputValue(els.patternHeartbeatCycles, value('cycles'));
    } else if (template === PATTERN_KIND.SWELL) {
      setInputValue(els.patternSwellFreqLowHz, value('frequency_low_hz'));
      setInputValue(els.patternSwellFreqHighHz, value('frequency_high_hz'));
      setInputValue(els.patternSwellUpMs, value('up_ms'));
      setInputValue(els.patternSwellDownMs, value('down_ms'));
      setInputValue(els.patternSwellStepsUp, value('steps_up'));
      setInputValue(els.patternSwellStepsDown, value('steps_down'));
      setInputValue(els.patternSwellAmpMin, value('amp_min_pct'));
      setInputValue(els.patternSwellAmpMax, value('amp_max_pct'));
    }
  }

  function openPatternDialog(options = {}) {
    if (!els.patternDialog) return null;
    const state = store.getState();
    const view = buildSequenceViewModel(state);
    if (!view.canEditSteps) return null;
    const limits = sequenceLimitsFromInfo(state.deviceInfo);
    const stepCount = Array.isArray(state.sequence?.steps)
      ? state.sequence.steps.length
      : 0;
    applyPatternLimitsToInputs(limits);
    if (options && options.prefill) {
      applyPatternPrefill(
        options.prefill.template,
        options.prefill.config,
      );
    }
    updatePatternFieldVisibility();
    populatePatternPositions(stepCount, { reset: true });
    patternDialogOpen = true;
    els.patternDialog.hidden = false;
    if (typeof els.patternDialog.showModal === 'function') {
      try {
        if (!els.patternDialog.open) els.patternDialog.showModal();
      } catch {
        els.patternDialog.open = true;
      }
    } else {
      els.patternDialog.open = true;
    }
    const preview = refreshPatternPreview();
    if (els.patternTemplate && typeof els.patternTemplate.focus === 'function') {
      els.patternTemplate.focus();
    }
    return preview;
  }

  function closePatternDialog() {
    patternDialogOpen = false;
    if (!els.patternDialog) return;
    if (typeof els.patternDialog.close === 'function' && els.patternDialog.open) {
      els.patternDialog.close();
    }
    els.patternDialog.open = false;
    els.patternDialog.hidden = true;
  }

  function customizeQuickPattern(id) {
    if (disposed) return null;
    const state = store.getState();
    const view = buildSequenceViewModel(state);
    if (!view.canEditSteps) return null;
    if (id === RANDOM_SEQUENCE_PATTERN_ID) {
      let params;
      try {
        params = resolveRandomSequenceParams({
          deviceInfo: state.deviceInfo,
          status: state.status,
          override: state.quickPatternConfigs?.[id],
        });
      } catch {
        try {
          params = resolveRandomSequenceParams({ motor_mask: 0x07 });
        } catch (fallbackError) {
          store.setState({ error: describeError(fallbackError) });
          return null;
        }
      }
      if (!els.randomDialog) return null;
      return openRandomPatternDialog(params);
    }
    const info = getQuickPatternInfo(id, { deviceInfo: state.deviceInfo });
    if (!info) {
      const error = new QuickPatternError(
        `Unknown quick pattern ${JSON.stringify(id)}.`,
        { field: 'pattern', patternId: id },
      );
      store.setState({ error: describeError(error) });
      return null;
    }
    if (info.oneShot && reportedMaxAmplitudePct(state.deviceInfo) === null) {
      return null;
    }
    if (isFirmwareQuickPatternId(id) && view.patternProbePending) {
      return null;
    }
    if (isFirmwareQuickPatternId(id) && patternSupportAvailable(state)) {
      let params;
      try {
        params = resolveQuickPatternFirmwareParams(id, {
          deviceInfo: state.deviceInfo,
          status: state.status,
          override: state.quickPatternConfigs?.[id],
        });
        // A stored override may predate a hardware-profile change; fall back
        // to the preset-derived defaults if it no longer resolves.
        params = normalizeFirmwarePatternEdit(params, {
          deviceInfo: state.deviceInfo,
        });
      } catch (err) {
        try {
          const fallback = resolveQuickPatternFirmwareParams(id, {
            deviceInfo: state.deviceInfo,
            status: state.status,
          });
          params = normalizeFirmwarePatternEdit(fallback, {
            deviceInfo: state.deviceInfo,
          });
        } catch (fallbackError) {
          store.setState({ error: describeError(fallbackError) });
          return null;
        }
      }
      if (!els.firmwareDialog) return null;
      return openFirmwarePatternDialog(id, info.name, params);
    }
    let prefill;
    try {
      const prefillOptions = {
        deviceInfo: state.deviceInfo,
        status: state.status,
      };
      if (!info.oneShot && isFirmwareQuickPatternId(id) && state.quickPatternConfigs?.[id]) {
        prefillOptions.override = state.quickPatternConfigs[id];
      }
      prefill = getQuickPatternCustomizePrefill(id, prefillOptions);
    } catch (err) {
      store.setState({ error: describeError(err) });
      return null;
    }
    if (!els.patternDialog) return null;
    return openPatternDialog({ prefill });
  }

  function setFirmwareFieldVisible(el, visible) {
    if (el) el.hidden = !visible;
  }

  function setFirmwareInputValue(el, value) {
    if (el) el.value = String(value);
  }

  function readFirmwareInteger(el, label, fallback = 0) {
    if (!el) return fallback;
    const raw = String(el.value ?? '').trim();
    if (!/^-?\d+$/.test(raw)) {
      throw new Error(`${label} must be an integer.`);
    }
    const value = Number(raw);
    if (!Number.isSafeInteger(value)) {
      throw new Error(`${label} must be an integer.`);
    }
    return value;
  }

  function updateFirmwareFieldVisibility(kind) {
    setFirmwareFieldVisible(els.firmwareFieldFrequencyB, kind === FIRMWARE_PATTERN_KIND.BEAT);
    setFirmwareFieldVisible(els.firmwareFieldRate, kind !== FIRMWARE_PATTERN_KIND.BEAT);
    setFirmwareFieldVisible(els.firmwareFieldDuty, kind === FIRMWARE_PATTERN_KIND.GATE);
    setFirmwareFieldVisible(
      els.firmwareFieldEnvelopeShape,
      kind === FIRMWARE_PATTERN_KIND.SWELL,
    );
    setFirmwareFieldVisible(els.firmwareFieldDepth, kind === FIRMWARE_PATTERN_KIND.SWELL);
    setFirmwareFieldVisible(
      els.firmwareFieldAttack,
      kind === FIRMWARE_PATTERN_KIND.GATE || kind === FIRMWARE_PATTERN_KIND.PING,
    );
    setFirmwareFieldVisible(els.firmwareFieldSustain, kind === FIRMWARE_PATTERN_KIND.PING);
    setFirmwareFieldVisible(els.firmwareFieldDecay, kind === FIRMWARE_PATTERN_KIND.PING);
    setFirmwareFieldVisible(els.firmwareFieldDoubleTap, kind === FIRMWARE_PATTERN_KIND.PING);
  }

  function updateFirmwareFieldBounds(kind) {
    const state = store.getState();
    const maxFreq = firmwarePatternUiMaxFrequencyHz(state.deviceInfo);
    for (const el of [els.firmwareFrequencyA, els.firmwareFrequencyB]) {
      if (!el) continue;
      el.min = '20';
      el.max = String(maxFreq);
    }
    if (els.firmwareAmplitude) {
      els.firmwareAmplitude.min = '0';
      els.firmwareAmplitude.max = '100';
    }
    for (const el of [els.firmwarePhase, els.firmwareSpread]) {
      if (!el) continue;
      el.min = '0';
      el.max = '360';
    }
    if (els.firmwareRamp) {
      els.firmwareRamp.min = '0';
      els.firmwareRamp.max = '5000';
    }
    if (els.firmwareRate) {
      if (kind === FIRMWARE_PATTERN_KIND.GATE) {
        els.firmwareRate.min = '1000';
        els.firmwareRate.max = '50000';
      } else if (kind === FIRMWARE_PATTERN_KIND.PING) {
        els.firmwareRate.min = '100';
        els.firmwareRate.max = '20000';
      } else {
        els.firmwareRate.min = '50';
        els.firmwareRate.max = '20000';
      }
    }
    if (els.firmwareDuty) {
      els.firmwareDuty.min = '5';
      els.firmwareDuty.max = '95';
    }
    if (els.firmwareDepth) {
      els.firmwareDepth.min = '0';
      els.firmwareDepth.max = '100';
    }
    for (const el of [els.firmwareAttack, els.firmwareDecay]) {
      if (!el) continue;
      el.min = '1';
      el.max = '5000';
    }
    if (els.firmwareSustain) {
      els.firmwareSustain.min = '0';
      els.firmwareSustain.max = '5000';
    }
  }

  function populateFirmwarePatternForm(params) {
    const mask = params.motor_mask;
    if (els.firmwareMotor1) els.firmwareMotor1.checked = (mask & 0x01) !== 0;
    if (els.firmwareMotor2) els.firmwareMotor2.checked = (mask & 0x02) !== 0;
    if (els.firmwareMotor3) els.firmwareMotor3.checked = (mask & 0x04) !== 0;
    setFirmwareInputValue(els.firmwareFrequencyA, params.frequency_a_hz);
    setFirmwareInputValue(els.firmwareFrequencyB, params.frequency_b_hz);
    setFirmwareInputValue(els.firmwareWaveform, params.waveform);
    setFirmwareInputValue(els.firmwareAmplitude, params.amplitude_pct);
    setFirmwareInputValue(els.firmwarePhase, params.phase_deg);
    setFirmwareInputValue(els.firmwareSpread, params.phase_spread_deg);
    setFirmwareInputValue(els.firmwareRamp, params.ramp_ms);
    setFirmwareInputValue(els.firmwareRate, params.rate_mhz);
    setFirmwareInputValue(els.firmwareDuty, params.duty_pct);
    setFirmwareInputValue(
      els.firmwareEnvelopeShape,
      params.envelope_shape,
    );
    setFirmwareInputValue(els.firmwareDepth, params.depth_pct);
    setFirmwareInputValue(els.firmwareAttack, params.attack_ms);
    setFirmwareInputValue(els.firmwareSustain, params.sustain_ms);
    setFirmwareInputValue(els.firmwareDecay, params.decay_ms);
    if (els.firmwareDoubleTap) {
      els.firmwareDoubleTap.checked =
        (params.flags & PATTERN_FLAG.DOUBLE_TAP) !== 0;
    }
    if (firmwarePatternContext) {
      updateFirmwareFieldVisibility(firmwarePatternContext.kind);
      updateFirmwareFieldBounds(firmwarePatternContext.kind);
    }
  }

  function readFirmwarePatternForm() {
    if (!firmwarePatternContext) {
      throw new Error('No firmware pattern is selected.');
    }
    const kind = firmwarePatternContext.kind;
    let motorMask = 0;
    if (els.firmwareMotor1?.checked) motorMask |= 0x01;
    if (els.firmwareMotor2?.checked) motorMask |= 0x02;
    if (els.firmwareMotor3?.checked) motorMask |= 0x04;
    const info = store.getState().deviceInfo;
    const fittedMask =
      info && Number.isInteger(info.active_mask) ? info.active_mask & 0x07 : 0x07;
    if (motorMask === 0) {
      throw new Error('Select at least one motor (fitted active_mask).');
    }
    if ((motorMask & ~fittedMask) !== 0) {
      throw new Error(
        `Motor mask 0x${motorMask.toString(16)} includes unfitted motors; active_mask is 0x${fittedMask
          .toString(16)
          .padStart(2, '0')}.`,
      );
    }
    const params = {
      kind,
      motor_mask: motorMask,
      waveform: readFirmwareInteger(
        els.firmwareWaveform,
        'Waveform',
      ),
      flags:
        kind === FIRMWARE_PATTERN_KIND.PING && els.firmwareDoubleTap?.checked
          ? PATTERN_FLAG.DOUBLE_TAP
          : 0,
      phase_deg: readFirmwareInteger(els.firmwarePhase, 'Phase'),
      phase_spread_deg: readFirmwareInteger(
        els.firmwareSpread,
        'Phase spread',
      ),
      frequency_a_hz: readFirmwareInteger(
        els.firmwareFrequencyA,
        'Frequency A',
      ),
      frequency_b_hz:
        kind === FIRMWARE_PATTERN_KIND.BEAT
          ? readFirmwareInteger(els.firmwareFrequencyB, 'Frequency B')
          : 0,
      rate_mhz:
        kind === FIRMWARE_PATTERN_KIND.BEAT
          ? 0
          : readFirmwareInteger(els.firmwareRate, 'Rate'),
      envelope_shape:
        kind === FIRMWARE_PATTERN_KIND.SWELL
          ? readFirmwareInteger(
              els.firmwareEnvelopeShape,
              'Envelope shape',
            )
          : 0,
      duty_pct:
        kind === FIRMWARE_PATTERN_KIND.GATE
          ? readFirmwareInteger(els.firmwareDuty, 'Duty')
          : 0,
      depth_pct:
        kind === FIRMWARE_PATTERN_KIND.SWELL
          ? readFirmwareInteger(els.firmwareDepth, 'Depth')
          : 0,
      amplitude_pct: readFirmwareInteger(
        els.firmwareAmplitude,
        'Amplitude',
      ),
      attack_ms:
        kind === FIRMWARE_PATTERN_KIND.GATE || kind === FIRMWARE_PATTERN_KIND.PING
          ? readFirmwareInteger(els.firmwareAttack, 'Attack/edge')
          : 0,
      sustain_ms:
        kind === FIRMWARE_PATTERN_KIND.PING
          ? readFirmwareInteger(els.firmwareSustain, 'Sustain')
          : 0,
      decay_ms:
        kind === FIRMWARE_PATTERN_KIND.PING
          ? readFirmwareInteger(els.firmwareDecay, 'Decay')
          : 0,
      ramp_ms: readFirmwareInteger(els.firmwareRamp, 'Ramp'),
    };
    return normalizeFirmwarePatternEdit(params, {
      deviceInfo: store.getState().deviceInfo,
    });
  }

  function canApplyRunFirmwarePattern(state = store.getState()) {
    const view = buildSequenceViewModel(state);
    return view.firmwarePatternSupported && view.canRunQuickPattern;
  }

  function firmwareApplyRunDisabledReason(state = store.getState()) {
    const view = buildSequenceViewModel(state);
    if (!view.firmwarePatternSupported) {
      return 'Firmware patterns are not supported by this device; Apply & run is unavailable. Save stores the configuration locally without sending a command.';
    }
    return (
      view.quickPatternDisabledReason ||
      'Apply & run is unavailable until the device is connected and ready.'
    );
  }

  function refreshFirmwarePatternPreview() {
    if (!firmwarePatternContext) {
      currentFirmwarePatternPreview = {
        valid: false,
        params: null,
        message: 'No firmware pattern is selected.',
      };
      return currentFirmwarePatternPreview;
    }
    updateFirmwareFieldVisibility(firmwarePatternContext.kind);
    updateFirmwareFieldBounds(firmwarePatternContext.kind);
    try {
      const params = readFirmwarePatternForm();
      currentFirmwarePatternPreview = {
        valid: true,
        params,
        message: '',
      };
      setText(els.firmwareSummary, describeFirmwarePatternParams(params));
      setText(els.firmwareMessage, firmwarePatternFeedback);
      const canRun = canApplyRunFirmwarePattern();
      const disabledReason = canRun ? '' : firmwareApplyRunDisabledReason();
      setDisabled(els.firmwareApply, !canRun);
      if (els.firmwareApply) {
        els.firmwareApply.title = canRun
          ? 'Validate, save these parameters to this Quick pattern card and immediately start the pattern with one SET_PATTERN.'
          : disabledReason;
      }
      setDisabled(els.firmwareSave, false);
      if (els.firmwareSave) {
        els.firmwareSave.title =
          'Validate and save these parameters to this Quick pattern card locally without sending any command.';
      }
      return currentFirmwarePatternPreview;
    } catch (err) {
      const message =
        err && err.message ? err.message : 'Invalid firmware pattern parameters.';
      currentFirmwarePatternPreview = {
        valid: false,
        params: null,
        message,
      };
      setText(els.firmwareSummary, '');
      setText(els.firmwareMessage, message);
      setDisabled(els.firmwareApply, true);
      if (els.firmwareApply) els.firmwareApply.title = message;
      setDisabled(els.firmwareSave, true);
      if (els.firmwareSave) els.firmwareSave.title = message;
      return currentFirmwarePatternPreview;
    }
  }

  function openFirmwarePatternDialog(id, name, params) {
    if (!els.firmwareDialog) return null;
    firmwarePatternContext = { id, name, kind: params.kind };
    firmwarePatternFeedback = '';
    pendingQuickConfirmFirmwareApply = null;
    setText(
      els.firmwareTitle,
      `Customize firmware pattern — ${name}`,
    );
    populateFirmwarePatternForm(params);
    els.firmwareDialog.hidden = false;
    if (typeof els.firmwareDialog.showModal === 'function') {
      try {
        if (!els.firmwareDialog.open) els.firmwareDialog.showModal();
      } catch {
        els.firmwareDialog.open = true;
      }
    } else {
      els.firmwareDialog.open = true;
    }
    const preview = refreshFirmwarePatternPreview();
    if (
      els.firmwareFrequencyA &&
      typeof els.firmwareFrequencyA.focus === 'function'
    ) {
      els.firmwareFrequencyA.focus();
    }
    return preview;
  }

  function closeFirmwarePatternDialog() {
    firmwarePatternContext = null;
    currentFirmwarePatternPreview = null;
    firmwarePatternFeedback = '';
    pendingQuickConfirmFirmwareApply = null;
    if (!els.firmwareDialog) return;
    if (
      typeof els.firmwareDialog.close === 'function' &&
      els.firmwareDialog.open
    ) {
      els.firmwareDialog.close();
    }
    els.firmwareDialog.open = false;
    els.firmwareDialog.hidden = true;
  }

  function persistFirmwarePatternOverride(id, params) {
    const state = store.getState();
    const nextConfigs = {
      ...(state.quickPatternConfigs &&
      typeof state.quickPatternConfigs === 'object'
        ? state.quickPatternConfigs
        : {}),
      [id]: { ...params },
    };
    store.setState({
      quickPatternConfigs: nextConfigs,
      error: null,
    });
  }

  function saveFirmwarePatternDialog() {
    if (!firmwarePatternContext) return null;
    const preview = refreshFirmwarePatternPreview();
    if (!preview.valid || !preview.params) return null;
    const id = firmwarePatternContext.id;
    const name = firmwarePatternContext.name;
    persistFirmwarePatternOverride(id, preview.params);
    showQuickPatternResult(
      `Saved firmware pattern parameters for “${name}” to this card; no device command was sent. Try loop or Apply & run sends SET_PATTERN with the saved values.`,
    );
    closeFirmwarePatternDialog();
    return preview.params;
  }

  function firmwareApplyFailureMessage(outcome, name) {
    if (outcome) {
      if (outcome.appResult && typeof outcome.appResult.message === 'string' && outcome.appResult.message) {
        return outcome.appResult.message;
      }
      if (typeof outcome.message === 'string' && outcome.message) {
        return outcome.message;
      }
      if (outcome.error && outcome.error.message) {
        return `Firmware pattern “${name}” was not started: ${outcome.error.message}`;
      }
      if (outcome.reason) {
        const refusal = firmwareQuickRefusalMessage(name, outcome.reason);
        if (refusal) return refusal;
      }
    }
    return `Firmware pattern “${name}” was not confirmed running; the saved config was not started.`;
  }

  function applyFirmwareApplyRunOutcome(outcome, source) {
    if (!outcome) {
      return outcome;
    }
    if (outcome.pending || outcome.cancelled) {
      return outcome;
    }
    const ok =
      outcome.ok !== false &&
      !(outcome.appResult && outcome.appResult.ok === false);
    if (ok) {
      closeFirmwarePatternDialog();
      if (source.random) closeRandomPatternDialog();
      return outcome;
    }
    const message = firmwareApplyFailureMessage(outcome, source.name);
    if (source.random) {
      randomPatternFeedback = message;
      if (randomPatternContext && randomPatternContext.id === source.id) {
        refreshRandomPatternPreview();
        setText(els.randomMessage, message);
      }
    } else {
      firmwarePatternFeedback = message;
      if (firmwarePatternContext && firmwarePatternContext.id === source.id) {
        refreshFirmwarePatternPreview();
        setText(els.firmwareMessage, message);
      }
    }
    if (!store.getState().error) {
      store.setState({
        error: describeError(new Error(message)),
        patternNotice: message,
      });
    }
    return outcome;
  }

  function finalizeFirmwareApplyRun(outcome, source) {
    if (outcome && typeof outcome.then === 'function') {
      return outcome.then(
        (resolved) => {
          applyFirmwareApplyRunOutcome(resolved ?? null, source);
          return resolved;
        },
        (err) => {
          const message = `${source.random ? 'Random Sequence' : 'Firmware pattern'} “${source.name}” failed: ${
            err && err.message ? err.message : String(err)
          }`;
          if (source.random) {
            randomPatternFeedback = message;
            if (randomPatternContext && randomPatternContext.id === source.id) {
              setText(els.randomMessage, message);
              refreshRandomPatternPreview();
            }
          } else {
            firmwarePatternFeedback = message;
            if (firmwarePatternContext && firmwarePatternContext.id === source.id) {
              setText(els.firmwareMessage, message);
              refreshFirmwarePatternPreview();
            }
          }
          store.setState({
            error: describeError(err),
            patternNotice: message,
          });
          throw err;
        },
      );
    }
    return applyFirmwareApplyRunOutcome(outcome ?? null, source);
  }

  function applyFirmwarePatternDialog() {
    if (!firmwarePatternContext) return null;
    const id = firmwarePatternContext.id;
    const name = firmwarePatternContext.name;
    const preview = refreshFirmwarePatternPreview();
    if (!preview.valid || !preview.params) return null;
    firmwarePatternFeedback = '';
    if (!canApplyRunFirmwarePattern()) {
      const message = firmwareApplyRunDisabledReason();
      firmwarePatternFeedback = message;
      store.setState({
        patternNotice: message,
        error: describeError(new Error(message)),
      });
      showQuickPatternResult(message);
      refreshFirmwarePatternPreview();
      return { ok: false, message, params: { ...preview.params } };
    }
    const outcome = tryQuickPattern(id, {
      firmwareApplyRun: true,
      params: preview.params,
    });
    if (outcome && (outcome.pending || outcome.cancelled)) {
      return outcome;
    }
    return finalizeFirmwareApplyRun(outcome, { id, name });
  }

  // -------------------------------------------------------------------------
  // Random Sequence (kind 5) Customize… dialog
  // -------------------------------------------------------------------------

  function setRandomInputValue(el, value) {
    if (el) el.value = String(value);
  }

  function readRandomNumberField(el, label, options) {
    const { min, max, step, scale = 1, integer = true } = options;
    if (!el) throw new Error(`${label} input is missing.`);
    const raw = String(el.value ?? '').trim();
    if (raw === '') throw new Error(`${label} is required.`);
    const value = Number(raw);
    if (!Number.isFinite(value)) {
      throw new Error(`${label} must be a number.`);
    }
    if (integer && !Number.isInteger(value)) {
      throw new Error(`${label} must be an integer.`);
    }
    if (value < min || value > max) {
      throw new Error(`${label} must be ${min}..${max}.`);
    }
    const steps = (value - min) / step;
    if (Math.abs(steps - Math.round(steps)) > 1e-7) {
      throw new Error(
        `${label} must be on the ${step} step grid (got ${raw}).`,
      );
    }
    return Math.round(value * scale);
  }

  function readRandomMaskKinds() {
    let mask = 0;
    if (els.randomKindGate?.checked) mask |= 0x01;
    if (els.randomKindPing?.checked) mask |= 0x02;
    if (els.randomKindSwell?.checked) mask |= 0x04;
    if (els.randomKindBeat?.checked) mask |= 0x08;
    if (mask === 0) {
      throw new Error('Select at least one pattern kind (GATE, PING, SWELL or BEAT).');
    }
    return mask;
  }

  function readRandomMaskWaveforms() {
    let mask = 0;
    if (els.randomWaveSine?.checked) mask |= 0x01;
    if (els.randomWaveTriangle?.checked) mask |= 0x02;
    if (els.randomWavePulse?.checked) mask |= 0x04;
    if (mask === 0) {
      throw new Error('Select at least one waveform (Sine, Triangle or Pulse).');
    }
    return mask;
  }

  function readRandomMaskEnvelopes() {
    let mask = 0;
    if (els.randomEnvSine?.checked) mask |= 0x01;
    if (els.randomEnvTriangle?.checked) mask |= 0x02;
    if (els.randomEnvRamp?.checked) mask |= 0x04;
    if (mask === 0) {
      throw new Error(
        'Select at least one swell envelope shape (Sine, Triangle or Ramp).',
      );
    }
    return mask;
  }

  function readRandomMotorMask() {
    const info = store.getState().deviceInfo;
    const fitted =
      info && Number.isInteger(info.active_mask) ? info.active_mask & 0x07 : 0x07;
    // Older/simplified test harnesses may omit the motor checkboxes; default
    // to the fitted active_mask (or all three when no INFO is available).
    if (!els.randomMotor1 && !els.randomMotor2 && !els.randomMotor3) {
      if (fitted === 0) {
        throw new Error(
          'Random Sequence unavailable: active_mask reports no fitted motors (0x00).',
        );
      }
      return fitted;
    }
    let mask = 0;
    if (els.randomMotor1?.checked) mask |= 0x01;
    if (els.randomMotor2?.checked) mask |= 0x02;
    if (els.randomMotor3?.checked) mask |= 0x04;
    if (mask === 0) {
      throw new Error('Select at least one motor (fitted active_mask).');
    }
    if (info && Number.isInteger(info.active_mask)) {
      const fitted = info.active_mask & 0x07;
      if (fitted === 0) {
        throw new Error(
          'Random Sequence unavailable: active_mask reports no fitted motors (0x00).',
        );
      }
      if ((mask & ~fitted) !== 0) {
        throw new Error(
          `Motor mask 0x${mask.toString(16)} includes unfitted motors; active_mask is 0x${fitted
            .toString(16)
            .padStart(2, '0')}.`,
        );
      }
    }
    return mask;
  }

  function populateRandomPatternForm(params) {
    const p = normalizeRandomParams(params);
    if (els.randomMotor1) els.randomMotor1.checked = (p.motor_mask & 0x01) !== 0;
    if (els.randomMotor2) els.randomMotor2.checked = (p.motor_mask & 0x02) !== 0;
    if (els.randomMotor3) els.randomMotor3.checked = (p.motor_mask & 0x04) !== 0;
    if (els.randomKindGate) els.randomKindGate.checked = (p.kind_mask & 0x01) !== 0;
    if (els.randomKindPing) els.randomKindPing.checked = (p.kind_mask & 0x02) !== 0;
    if (els.randomKindSwell) els.randomKindSwell.checked = (p.kind_mask & 0x04) !== 0;
    if (els.randomKindBeat) els.randomKindBeat.checked = (p.kind_mask & 0x08) !== 0;
    if (els.randomWaveSine) {
      els.randomWaveSine.checked = (p.waveform_mask & 0x01) !== 0;
    }
    if (els.randomWaveTriangle) {
      els.randomWaveTriangle.checked = (p.waveform_mask & 0x02) !== 0;
    }
    if (els.randomWavePulse) {
      els.randomWavePulse.checked = (p.waveform_mask & 0x04) !== 0;
    }
    if (els.randomEnvSine) els.randomEnvSine.checked = (p.envelope_mask & 0x01) !== 0;
    if (els.randomEnvTriangle) {
      els.randomEnvTriangle.checked = (p.envelope_mask & 0x02) !== 0;
    }
    if (els.randomEnvRamp) els.randomEnvRamp.checked = (p.envelope_mask & 0x04) !== 0;
    setRandomInputValue(els.randomDurationMin, p.duration_min_s);
    setRandomInputValue(els.randomDurationMax, p.duration_max_s);
    setRandomInputValue(els.randomFrequencyMin, p.frequency_min_10hz * 10);
    setRandomInputValue(els.randomFrequencyMax, p.frequency_max_10hz * 10);
    setRandomInputValue(els.randomRateMin, p.rate_min_half_hz / 2);
    setRandomInputValue(els.randomRateMax, p.rate_max_half_hz / 2);
    setRandomInputValue(els.randomDutyMin, p.duty_min_pct);
    setRandomInputValue(els.randomDutyMax, p.duty_max_pct);
    setRandomInputValue(els.randomDepthMin, p.depth_min_pct);
    setRandomInputValue(els.randomDepthMax, p.depth_max_pct);
    setRandomInputValue(els.randomAmplitudeMin, p.amplitude_min_pct);
    setRandomInputValue(els.randomAmplitudeMax, p.amplitude_max_pct);
  }

  function readRandomPatternForm() {
    if (!randomPatternContext) {
      throw new Error('No Random Sequence pattern is selected.');
    }
    const raw = {
      kind: FIRMWARE_PATTERN_KIND.RANDOM,
      motor_mask: readRandomMotorMask(),
      kind_mask: readRandomMaskKinds(),
      waveform_mask: readRandomMaskWaveforms(),
      envelope_mask: readRandomMaskEnvelopes(),
      duration_min_s: readRandomNumberField(
        els.randomDurationMin,
        'Segment duration min',
        { min: 1, max: 30, step: 1 },
      ),
      duration_max_s: readRandomNumberField(
        els.randomDurationMax,
        'Segment duration max',
        { min: 1, max: 30, step: 1 },
      ),
      frequency_min_10hz: readRandomNumberField(
        els.randomFrequencyMin,
        'Carrier frequency min',
        { min: 20, max: 250, step: 10, scale: 0.1 },
      ),
      frequency_max_10hz: readRandomNumberField(
        els.randomFrequencyMax,
        'Carrier frequency max',
        { min: 20, max: 250, step: 10, scale: 0.1 },
      ),
      rate_min_half_hz: readRandomNumberField(
        els.randomRateMin,
        'Modulation rate min',
        { min: 0.5, max: 10, step: 0.5, scale: 2, integer: false },
      ),
      rate_max_half_hz: readRandomNumberField(
        els.randomRateMax,
        'Modulation rate max',
        { min: 0.5, max: 10, step: 0.5, scale: 2, integer: false },
      ),
      duty_min_pct: readRandomNumberField(els.randomDutyMin, 'Duty min', {
        min: 5,
        max: 95,
        step: 5,
      }),
      duty_max_pct: readRandomNumberField(els.randomDutyMax, 'Duty max', {
        min: 5,
        max: 95,
        step: 5,
      }),
      depth_min_pct: readRandomNumberField(els.randomDepthMin, 'Depth min', {
        min: 0,
        max: 100,
        step: 5,
      }),
      depth_max_pct: readRandomNumberField(els.randomDepthMax, 'Depth max', {
        min: 0,
        max: 100,
        step: 5,
      }),
      amplitude_min_pct: readRandomNumberField(
        els.randomAmplitudeMin,
        'Amplitude min',
        { min: 0, max: 100, step: 5 },
      ),
      amplitude_max_pct: readRandomNumberField(
        els.randomAmplitudeMax,
        'Amplitude max',
        { min: 0, max: 100, step: 5 },
      ),
    };
    try {
      return normalizeRandomParams(raw);
    } catch (err) {
      throw new Error(
        err && err.message ? err.message : 'Invalid Random Sequence parameters.',
      );
    }
  }

  function refreshRandomPatternPreview() {
    if (!randomPatternContext) {
      currentRandomPatternPreview = {
        valid: false,
        params: null,
        message: 'No Random Sequence pattern is selected.',
      };
      return currentRandomPatternPreview;
    }
    try {
      const params = readRandomPatternForm();
      currentRandomPatternPreview = {
        valid: true,
        params,
        message: '',
      };
      setText(els.randomSummary, describeRandomParams(params));
      const view = buildSequenceViewModel(store.getState());
      const canRun = view.canRunRandomSequence;
      const disabledReason = view.randomSequenceDisabledReason;
      setDisabled(els.randomApply, !canRun);
      if (els.randomApply) {
        els.randomApply.title = canRun
          ? 'Validate, save these Random Sequence bounds to this card and immediately start the pattern with one SET_PATTERN (kind 5).'
          : `${disabledReason} Save stores the bounds locally without sending a command.`;
      }
      setDisabled(els.randomSave, false);
      if (els.randomSave) {
        els.randomSave.title =
          'Validate and save these Random Sequence bounds to this card locally without sending any command.';
      }
      let message = randomPatternFeedback;
      if (!message && !canRun) {
        message = disabledReason
          ? `${disabledReason} Save stores the bounds locally without sending a command.`
          : '';
      }
      setText(els.randomMessage, message);
      if (currentRandomPatternPreview) {
        currentRandomPatternPreview.message = message;
      }
      return currentRandomPatternPreview;
    } catch (err) {
      const message =
        err && err.message ? err.message : 'Invalid Random Sequence parameters.';
      currentRandomPatternPreview = {
        valid: false,
        params: null,
        message,
      };
      setText(els.randomSummary, '');
      setText(els.randomMessage, message);
      setDisabled(els.randomApply, true);
      if (els.randomApply) els.randomApply.title = message;
      setDisabled(els.randomSave, true);
      if (els.randomSave) els.randomSave.title = message;
      return currentRandomPatternPreview;
    }
  }

  function openRandomPatternDialog(params) {
    if (!els.randomDialog) return null;
    randomPatternContext = {
      id: RANDOM_SEQUENCE_PATTERN_ID,
      name: RANDOM_SEQUENCE_NAME,
    };
    randomPatternFeedback = '';
    pendingQuickConfirmFirmwareApply = null;
    setText(els.randomTitle, `Customize ${RANDOM_SEQUENCE_NAME}`);
    populateRandomPatternForm(params);
    els.randomDialog.hidden = false;
    if (typeof els.randomDialog.showModal === 'function') {
      try {
        if (!els.randomDialog.open) els.randomDialog.showModal();
      } catch {
        els.randomDialog.open = true;
      }
    } else {
      els.randomDialog.open = true;
    }
    const preview = refreshRandomPatternPreview();
    if (
      els.randomDurationMin &&
      typeof els.randomDurationMin.focus === 'function'
    ) {
      els.randomDurationMin.focus();
    }
    return preview;
  }

  function closeRandomPatternDialog() {
    randomPatternContext = null;
    currentRandomPatternPreview = null;
    randomPatternFeedback = '';
    pendingQuickConfirmFirmwareApply = null;
    if (!els.randomDialog) return;
    if (
      typeof els.randomDialog.close === 'function' &&
      els.randomDialog.open
    ) {
      els.randomDialog.close();
    }
    els.randomDialog.open = false;
    els.randomDialog.hidden = true;
  }

  function saveRandomPatternDialog() {
    if (!randomPatternContext) return null;
    const preview = refreshRandomPatternPreview();
    if (!preview.valid || !preview.params) return null;
    const id = randomPatternContext.id;
    const name = randomPatternContext.name;
    persistFirmwarePatternOverride(id, preview.params);
    showQuickPatternResult(
      `Saved Random Sequence parameters for “${name}” to this card; no device command was sent. Try loop or Apply & run sends SET_PATTERN (kind 5) with the saved values.`,
    );
    closeRandomPatternDialog();
    return preview.params;
  }

  function applyRandomPatternDialog() {
    if (!randomPatternContext) return null;
    const id = randomPatternContext.id;
    const name = randomPatternContext.name;
    const preview = refreshRandomPatternPreview();
    if (!preview.valid || !preview.params) return null;
    randomPatternFeedback = '';
    const view = buildSequenceViewModel(store.getState());
    if (!view.canRunRandomSequence) {
      const message =
        view.randomSequenceDisabledReason ||
        'Random Sequence is unavailable until the device is connected and ready.';
      randomPatternFeedback = message;
      store.setState({
        patternNotice: message,
        error: describeError(new Error(message)),
      });
      showQuickPatternResult(message);
      refreshRandomPatternPreview();
      return { ok: false, message, params: { ...preview.params } };
    }
    const outcome = tryQuickPattern(id, {
      firmwareApplyRun: true,
      randomApplyRun: true,
      params: preview.params,
    });
    if (outcome && (outcome.pending || outcome.cancelled)) {
      return outcome;
    }
    return finalizeFirmwareApplyRun(outcome, { id, name, random: true });
  }

  function insertCurrentPattern() {
    const preview = refreshPatternPreview();
    if (!preview.result) return null;
    const state = store.getState();
    if (!preview.insertable) {
      return null;
    }
    const limits = sequenceLimitsFromInfo(state.deviceInfo);
    const sequence = state.sequence;
    const stepCount = Array.isArray(sequence?.steps) ? sequence.steps.length : 0;
    const rawPosition = els.patternPosition ? Number(els.patternPosition.value) : stepCount;
    const insertIndex =
      Number.isInteger(rawPosition) && rawPosition >= 0 && rawPosition <= stepCount
        ? rawPosition
        : stepCount;
    try {
      const next = insertPatternSteps(sequence, preview.result.steps, insertIndex, limits);
      const insertedCount = preview.result.steps.length;
      lastPatternAction = {
        kind: 'insert',
        snapshot: sequence,
        startIndex: insertIndex,
        count: insertedCount,
      };
      applyStructuralSequence(next, {}, { preservePatternResult: true });
      showPatternResult(
        `Inserted ${insertedCount} pattern step(s) at ${patternStepRange(insertIndex, insertedCount)}.`,
        { showRemove: true, showUndo: true },
      );
      closePatternDialog();
      return { sequence: next, startIndex: insertIndex, count: insertedCount };
    } catch (err) {
      const message = err && err.message ? err.message : String(err);
      setText(els.patternMessage, message);
      setDisabled(els.patternInsert, true);
      if (els.patternInsert) els.patternInsert.title = message;
      if (!(err instanceof PatternValidationError)) {
        store.setState({ error: describeError(err) });
      }
      return null;
    }
  }

  function removeInsertedPattern() {
    if (!lastPatternAction || lastPatternAction.kind !== 'insert') return null;
    const state = store.getState();
    if (!buildSequenceViewModel(state).canEditSteps) return null;
    const { startIndex, count } = lastPatternAction;
    try {
      const next = removePatternSteps(state.sequence, startIndex, count);
      lastPatternAction = {
        kind: 'remove',
        snapshot: state.sequence,
        startIndex,
        count,
      };
      applyStructuralSequence(next, {}, { preservePatternResult: true });
      showPatternResult(
        `Removed ${count} inserted pattern step(s) from ${patternStepRange(startIndex, count)}.`,
        { showRemove: false, showUndo: true },
      );
      return next;
    } catch (err) {
      showPatternResult(
        `Could not remove inserted pattern steps: ${err && err.message ? err.message : String(err)}`,
        { showRemove: false, showUndo: true },
      );
      return null;
    }
  }

  function undoPatternEdit() {
    if (!lastPatternAction || !lastPatternAction.snapshot) return null;
    const state = store.getState();
    if (!buildSequenceViewModel(state).canEditSteps) return null;
    const restored = lastPatternAction.snapshot;
    lastPatternAction = null;
    applyStructuralSequence(restored, {}, { preservePatternResult: true });
    showPatternResult('Undid the last pattern edit — the previous sequence is restored.', {
      showRemove: false,
      showUndo: false,
    });
    return restored;
  }

  function applyQuickResultDom(view) {
    if (els.quickResultText) els.quickResultText.textContent = quickResultText;
    if (els.quickResult) els.quickResult.hidden = !quickResultVisible;
    if (els.quickRestore) {
      const hasUndo = Boolean(lastQuickPatternUndo);
      els.quickRestore.hidden = !hasUndo;
      els.quickRestore.disabled = !hasUndo || !view.canEditSteps;
      els.quickRestore.title = !hasUndo
        ? ''
        : !view.canEditSteps
          ? 'Wait for the current upload to finish.'
          : 'Restore the editor steps saved before the last quick pattern replacement.';
      els.quickRestore.setAttribute(
        'aria-label',
        hasUndo
          ? `Restore previous editor steps saved before quick pattern ${lastQuickPatternUndo.name}`
          : 'Restore previous editor steps',
      );
    }
  }

  function showQuickPatternResult(text) {
    quickResultText = text;
    quickResultVisible = true;
    applyQuickResultDom(buildSequenceViewModel(store.getState()));
  }

  function closeQuickConfirmDialog() {
    if (!els.quickConfirmDialog) return;
    if (
      typeof els.quickConfirmDialog.close === 'function' &&
      els.quickConfirmDialog.open
    ) {
      els.quickConfirmDialog.close();
    }
    els.quickConfirmDialog.open = false;
    els.quickConfirmDialog.hidden = true;
  }

  function quickConfirmMessage(info, view, ceilingPct, options = {}) {
    const firmwarePath = options.firmwarePath === true;
    if (firmwarePath) {
      const actionLabel = options.firmwareApplyRun ? 'Apply & run' : 'Try loop';
      const reasons = [];
      if (view.playing) {
        reasons.push('the device is currently playing a sequence');
      }
      const because =
        reasons.length > 0 ? ` because ${reasons.join(' and ')}` : '';
      const preemptNote = view.playing
        ? ' The currently playing sequence will be preempted immediately (SET_PATTERN switches the device to LIVE); no sequence upload is sent.'
        : '';
      const subject = options.randomPath
        ? `the Random Sequence firmware pattern (kind 5) “${info.name}”`
        : `the firmware pattern “${info.name}”`;
      return `${actionLabel} will send one SET_PATTERN for ${subject}${because}.${preemptNote} Sequence editor steps are left untouched. Cancel leaves everything untouched.`;
    }
    const reasons = [];
    if (view.steps.length > 0) {
      reasons.push(`the editor already contains ${view.steps.length} step(s)`);
    }
    if (view.playing) {
      reasons.push('the device is currently playing a sequence');
    }
    const because = reasons.length > 0 ? ` because ${reasons.join(' and ')}` : '';
    const stopNote = view.playing
      ? ' The currently playing sequence will be stopped before the new upload.'
      : '';
    if (info.oneShot) {
      const ceilingText = Number.isInteger(ceilingPct) ? `${ceilingPct}%` : null;
      const ceiling = ceilingText ?? 'the device ceiling';
      const burstCeiling = ceilingText
        ? `${ceilingPct === 100 ? 'bench' : 'device'} ceiling ${ceilingText}`
        : 'the device ceiling';
      return `Run max amplitude test will replace the editor steps with a single 1 s Pulse 65 Hz step at the device ceiling ${ceiling} and start it ONCE as a one-shot${because}? Burst at ${burstCeiling} — one-shot; short test only, bench firmware/thermal supervision. It stops automatically when the step ends.${stopNote} Cancel leaves everything untouched.`;
    }
    return `Try loop will replace the editor steps with “${info.name}”, upload it to the device and start it as a FOREVER loop${because}?${stopNote} Cancel leaves everything untouched.`;
  }

  function openQuickConfirmDialog(id, info, view, ceilingPct, options = {}) {
    const message = quickConfirmMessage(info, view, ceilingPct, options);
    if (!els.quickConfirmDialog) {
      const confirmFn =
        doc.defaultView && typeof doc.defaultView.confirm === 'function'
          ? doc.defaultView.confirm.bind(doc.defaultView)
          : null;
      if (!confirmFn) return 'missing';
      return confirmFn(message) ? 'confirmed' : 'cancelled';
    }
    pendingQuickPatternId = id;
    pendingQuickConfirmFirmwareApply = options.firmwareApplyRun
      ? {
          id,
          name: info.name,
          random: options.randomPath === true,
          params:
            options.params && typeof options.params === 'object'
              ? { ...options.params }
              : null,
        }
      : null;
    setText(
      els.quickConfirmTitle,
      info.oneShot
        ? `Run max-amplitude one-shot at ${
            Number.isInteger(ceilingPct) ? `${ceilingPct}%` : 'device ceiling'
          }?`
        : options.firmwarePath
          ? `Preempt sequence and start “${info.name}”?`
          : `Replace sequence and start “${info.name}”?`,
    );
    setText(els.quickConfirmText, message);
    if (els.quickConfirmOk) {
      els.quickConfirmOk.textContent = info.oneShot
        ? 'Replace and run one-shot'
        : options.firmwarePath
          ? 'Preempt and start pattern'
          : 'Replace and start loop';
    }
    els.quickConfirmDialog.hidden = false;
    if (typeof els.quickConfirmDialog.showModal === 'function') {
      try {
        if (!els.quickConfirmDialog.open) els.quickConfirmDialog.showModal();
      } catch {
        els.quickConfirmDialog.open = true;
      }
    } else {
      els.quickConfirmDialog.open = true;
    }
    if (els.quickConfirmOk && typeof els.quickConfirmOk.focus === 'function') {
      els.quickConfirmOk.focus();
    }
    return 'opened';
  }

  function quickPatternRefusalMessage(name, reason) {
    switch (reason) {
      case 'busy':
        return `Quick pattern “${name}” was not started because another upload or operation is already in progress. The editor steps were replaced locally; use Restore previous steps or retry after it finishes.`;
      case 'disconnected':
        return `Quick pattern “${name}” was not started because the device is disconnected. The editor steps were replaced locally; reconnect and try again, or use Restore previous steps.`;
      case 'not-ready':
        return `Quick pattern “${name}” was not started because device info/status is not loaded yet. The editor steps were replaced locally; wait for the device and try again, or use Restore previous steps.`;
      default:
        return '';
    }
  }

  function applyQuickPatternCallbackResult(name, nextSequence, appResult) {
    if (!appResult || appResult.ok !== false || !appResult.reason) {
      return appResult;
    }
    const message = quickPatternRefusalMessage(name, appResult.reason);
    if (message && store.getState().sequence === nextSequence) {
      store.setState({
        sequenceUpload: createIdleUploadState({ message }),
      });
    }
    return appResult;
  }

  function quickLoopLabel(generated) {
    if (generated.sequence.loop_mode === LOOP_MODE.ONCE) {
      return `ONCE one-shot at ceiling ${generated.config.amplitude_pct}%`;
    }
    return 'FOREVER';
  }

  function firmwareQuickRefusalMessage(name, reason) {
    switch (reason) {
      case 'busy':
        return `Firmware pattern “${name}” was not sent because another upload or command is already in progress.`;
      case 'disconnected':
        return `Firmware pattern “${name}” was not sent because the device is disconnected.`;
      case 'not-ready':
        return `Firmware pattern “${name}” was not sent because device info/status is not loaded yet.`;
      case 'unsupported':
        return `Firmware pattern “${name}” was not sent because this device firmware does not support pattern primitives.`;
      case 'pattern-probe-failed':
        return `Firmware pattern “${name}” was not sent because firmware pattern support could not be probed.`;
      case 'pattern-probe-pending':
        return `Firmware pattern “${name}” was not sent because firmware pattern support is still being checked.`;
      case 'random-unsupported':
        return `Random Sequence “${name}” was not sent because this device firmware does not support Random Sequence (requires updated firmware).`;
      case 'random-probe-pending':
        return `Random Sequence “${name}” was not sent because feature support is still being checked.`;
      default:
        return '';
    }
  }

  function applyFirmwareCallbackResult(name, appResult, label = 'Firmware pattern') {
    if (!appResult) {
      showQuickPatternResult(
        `${label} “${name}” requested with SET_PATTERN; awaiting device confirmation.`,
      );
      return appResult;
    }
    if (appResult.ok === false) {
      const message =
        (typeof appResult.message === 'string' && appResult.message) ||
        firmwareQuickRefusalMessage(name, appResult.reason) ||
        `${label} “${name}” was not confirmed running.`;
      showQuickPatternResult(message);
      return appResult;
    }
    if (typeof appResult.message === 'string' && appResult.message) {
      showQuickPatternResult(appResult.message);
    } else {
      showQuickPatternResult(
        `${label} “${name}” requested with SET_PATTERN; awaiting device confirmation.`,
      );
    }
    return appResult;
  }

  function executeFirmwareQuickPattern(id, info) {
    const state = store.getState();
    let params;
    try {
      params = resolveQuickPatternFirmwareParams(id, {
        deviceInfo: state.deviceInfo,
        status: state.status,
        override: state.quickPatternConfigs?.[id],
      });
      params = normalizeFirmwarePatternEdit(params, {
        deviceInfo: state.deviceInfo,
      });
    } catch (err) {
      const message = `Quick pattern “${info.name}” firmware parameters are invalid: ${
        err && err.message ? err.message : String(err)
      }`;
      store.setState({
        error: describeError(err),
        patternNotice: message,
      });
      showQuickPatternResult(message);
      return { ok: false, error: err };
    }
    if (typeof onQuickPattern !== 'function') {
      return {
        ok: true,
        result: { id, name: info.name, firmwarePattern: true, params },
      };
    }
    showQuickPatternResult(
      `Sending firmware pattern “${info.name}” with one SET_PATTERN (editor steps untouched); awaiting device confirmation…`,
    );
    let callbackResult;
    try {
      callbackResult = onQuickPattern({
        id,
        name: info.name,
        oneShot: false,
        firmwarePattern: true,
        params: { ...params },
      });
    } catch (err) {
      const message = `Firmware pattern “${info.name}” was not sent: ${
        err && err.message ? err.message : String(err)
      }`;
      store.setState({ error: describeError(err), patternNotice: message });
      showQuickPatternResult(message);
      return {
        ok: false,
        error: err,
        result: { id, name: info.name, firmwarePattern: true, params },
      };
    }
    if (callbackResult && typeof callbackResult.then === 'function') {
      return callbackResult
        .then((resolved) => {
          const appResult = applyFirmwareCallbackResult(
            info.name,
            resolved ?? null,
          );
          return {
            ok: appResult ? appResult.ok !== false : true,
            result: { id, name: info.name, firmwarePattern: true, params },
            appResult,
          };
        })
        .catch((err) => {
          const message = `Firmware pattern “${info.name}” failed: ${
            err && err.message ? err.message : String(err)
          }`;
          store.setState({ error: describeError(err), patternNotice: message });
          showQuickPatternResult(message);
          return {
            ok: false,
            error: err,
            result: { id, name: info.name, firmwarePattern: true, params },
          };
        });
    }
    const appResult = applyFirmwareCallbackResult(
      info.name,
      Object.prototype.hasOwnProperty.call(
        callbackResult ?? {},
        'ok',
      ) || Object.prototype.hasOwnProperty.call(callbackResult ?? {}, 'message')
        ? callbackResult
        : null,
    );
    return {
      ok: appResult ? appResult.ok !== false : true,
      result: { id, name: info.name, firmwarePattern: true, params },
      appResult: appResult ?? null,
    };
  }

  function executeRandomQuickPattern(id, info) {
    const state = store.getState();
    let params;
    try {
      params = resolveRandomSequenceParams({
        deviceInfo: state.deviceInfo,
        status: state.status,
        override: state.quickPatternConfigs?.[id],
      });
      params = normalizeFirmwarePatternEdit(params, {
        deviceInfo: state.deviceInfo,
      });
    } catch (err) {
      const message = `Random Sequence firmware parameters are invalid: ${
        err && err.message ? err.message : String(err)
      }`;
      store.setState({
        error: describeError(err),
        patternNotice: message,
      });
      showQuickPatternResult(message);
      return { ok: false, error: err };
    }
    if (typeof onQuickPattern !== 'function') {
      return {
        ok: true,
        result: {
          id,
          name: info.name,
          firmwarePattern: true,
          randomPattern: true,
          params,
        },
      };
    }
    showQuickPatternResult(
      `Sending Random Sequence “${info.name}” with one SET_PATTERN (kind 5; editor steps untouched); awaiting device confirmation…`,
    );
    let callbackResult;
    try {
      callbackResult = onQuickPattern({
        id,
        name: info.name,
        oneShot: false,
        firmwarePattern: true,
        randomPattern: true,
        params: { ...params },
      });
    } catch (err) {
      const message = `Random Sequence “${info.name}” was not sent: ${
        err && err.message ? err.message : String(err)
      }`;
      store.setState({ error: describeError(err), patternNotice: message });
      showQuickPatternResult(message);
      return {
        ok: false,
        error: err,
        result: {
          id,
          name: info.name,
          firmwarePattern: true,
          randomPattern: true,
          params,
        },
      };
    }
    if (callbackResult && typeof callbackResult.then === 'function') {
      return callbackResult
        .then((resolved) => {
          const appResult = applyFirmwareCallbackResult(
            info.name,
            resolved ?? null,
            'Random Sequence',
          );
          return {
            ok: appResult ? appResult.ok !== false : true,
            result: {
              id,
              name: info.name,
              firmwarePattern: true,
              randomPattern: true,
              params,
            },
            appResult,
          };
        })
        .catch((err) => {
          const message = `Random Sequence “${info.name}” failed: ${
            err && err.message ? err.message : String(err)
          }`;
          store.setState({ error: describeError(err), patternNotice: message });
          showQuickPatternResult(message);
          return {
            ok: false,
            error: err,
            result: {
              id,
              name: info.name,
              firmwarePattern: true,
              randomPattern: true,
              params,
            },
          };
        });
    }
    const appResult = applyFirmwareCallbackResult(
      info.name,
      Object.prototype.hasOwnProperty.call(callbackResult ?? {}, 'ok') ||
        Object.prototype.hasOwnProperty.call(callbackResult ?? {}, 'message')
        ? callbackResult
        : null,
      'Random Sequence',
    );
    return {
      ok: appResult ? appResult.ok !== false : true,
      result: {
        id,
        name: info.name,
        firmwarePattern: true,
        randomPattern: true,
        params,
      },
      appResult: appResult ?? null,
    };
  }

  function executeQuickPattern(id) {
    const state = store.getState();
    const view = buildSequenceViewModel(state);
    const isRandom = id === RANDOM_SEQUENCE_PATTERN_ID;
    if (isRandom) {
      if (!view.canRunRandomSequence) {
        return { ok: false, reason: view.randomSequenceDisabledReason };
      }
    } else if (!view.canRunQuickPattern) {
      return { ok: false, reason: view.quickPatternDisabledReason };
    }
    const info = isRandom
      ? { ...RANDOM_SEQUENCE_INFO }
      : getQuickPatternInfo(id, { deviceInfo: state.deviceInfo });
    if (!info) {
      const error = new QuickPatternError(`Unknown quick pattern ${JSON.stringify(id)}.`, {
        field: 'pattern',
        patternId: id,
      });
      store.setState({ error: describeError(error) });
      return { ok: false, error };
    }
    if (info.oneShot && !view.canRunMaxAmpTest) {
      return { ok: false, reason: view.maxAmpTestDisabledReason };
    }
    if (isRandom) {
      return executeRandomQuickPattern(id, info);
    }
    if (
      !info.oneShot &&
      isFirmwareQuickPatternId(id) &&
      patternSupportAvailable(state)
    ) {
      return executeFirmwareQuickPattern(id, info);
    }
    const limits = sequenceLimitsFromInfo(state.deviceInfo);
    let generated;
    try {
      const quickOptions = {
        deviceInfo: state.deviceInfo,
        status: state.status,
      };
      if (!info.oneShot && state.quickPatternConfigs?.[id]) {
        quickOptions.override = state.quickPatternConfigs[id];
      }
      generated = generateQuickPattern(id, limits, quickOptions);
    } catch (err) {
      store.setState({ error: describeError(err) });
      return { ok: false, error: err };
    }
    const previous = cloneSequence(state.sequence);
    const next = generated.sequence;
    const loopLabel = quickLoopLabel(generated);
    lastQuickPatternUndo = {
      id,
      name: info.name,
      snapshot: previous,
      hadSteps: previous.steps.length > 0,
    };
    applyStructuralSequence(
      next,
      {
        sequenceUpload: createIdleUploadState({
          message: `Prepared quick pattern “${info.name}” (${generated.stepCount} step(s), ${loopLabel}); uploading and starting…`,
        }),
        error: null,
      },
      {},
    );
    showQuickPatternResult(
      `Replaced editor steps with quick pattern “${info.name}” (${generated.stepCount} step(s), ${loopLabel}). Use Restore previous steps to bring back the ${previous.steps.length} step(s) that were in the editor before this replacement.`,
    );

    let callbackResult = null;
    if (typeof onQuickPattern === 'function') {
      try {
        callbackResult = onQuickPattern({
          id,
          name: info.name,
          oneShot: info.oneShot,
          ceilingPct:
            info.oneShot ? generated.config.amplitude_pct : null,
          sequence: cloneSequence(next),
        });
        if (callbackResult && typeof callbackResult.then === 'function') {
          return callbackResult
            .then((resolved) => {
              const appResult = applyQuickPatternCallbackResult(
                info.name,
                next,
                resolved ?? null,
              );
              return {
                ok: appResult ? appResult.ok !== false : true,
                result: generated,
                sequence: next,
                appResult,
              };
            })
            .catch((err) => {
              store.setState({ error: describeError(err) });
              return { ok: false, error: err, result: generated, sequence: next };
            });
        }
        callbackResult = applyQuickPatternCallbackResult(
          info.name,
          next,
          callbackResult,
        );
      } catch (err) {
        store.setState({ error: describeError(err) });
        return { ok: false, error: err, result: generated, sequence: next };
      }
    }
    return {
      ok: callbackResult ? callbackResult.ok !== false : true,
      result: generated,
      sequence: next,
      appResult: callbackResult ?? null,
    };
  }

  async function tryQuickPattern(id, options = {}) {
    if (disposed) return { ok: false, reason: 'disposed' };
    const state = store.getState();
    const view = buildSequenceViewModel(state);
    const isRandom = id === RANDOM_SEQUENCE_PATTERN_ID;
    if (isRandom) {
      if (!view.canRunRandomSequence) {
        return { ok: false, reason: view.randomSequenceDisabledReason };
      }
    } else if (!view.canRunQuickPattern) {
      return { ok: false, reason: view.quickPatternDisabledReason };
    }
    const info = isRandom
      ? { ...RANDOM_SEQUENCE_INFO }
      : getQuickPatternInfo(id, { deviceInfo: state.deviceInfo });
    if (!info) {
      const error = new QuickPatternError(`Unknown quick pattern ${JSON.stringify(id)}.`, {
        field: 'pattern',
        patternId: id,
      });
      store.setState({ error: describeError(error) });
      return { ok: false, error };
    }
    if (info.oneShot && !view.canRunMaxAmpTest) {
      return { ok: false, reason: view.maxAmpTestDisabledReason };
    }
    const firmwarePath =
      isRandom ||
      (!info.oneShot &&
        isFirmwareQuickPatternId(id) &&
        patternSupportAvailable(state));
    if (
      info.oneShot ||
      view.playing ||
      (!firmwarePath && view.steps.length > 0)
    ) {
      const decision = openQuickConfirmDialog(
        id,
        info,
        view,
        view.maxAmplitudeCeilingPct,
        {
          firmwarePath,
          randomPath: isRandom,
          firmwareApplyRun: options.firmwareApplyRun === true,
          params: options.params,
        },
      );
      if (decision === 'opened') return { pending: true, id };
      if (decision !== 'confirmed') return { cancelled: true, id };
    }
    if (
      options.firmwareApplyRun === true &&
      options.params &&
      typeof options.params === 'object'
    ) {
      persistFirmwarePatternOverride(id, options.params);
      if (isRandom) randomPatternFeedback = '';
      else firmwarePatternFeedback = '';
    }
    return executeQuickPattern(id);
  }

  function confirmQuickPattern() {
    const id = pendingQuickPatternId;
    const firmwareApplySource = pendingQuickConfirmFirmwareApply;
    pendingQuickPatternId = null;
    pendingQuickConfirmFirmwareApply = null;
    closeQuickConfirmDialog();
    if (!id) return null;
    if (firmwareApplySource && firmwareApplySource.params) {
      persistFirmwarePatternOverride(id, firmwareApplySource.params);
      if (firmwareApplySource.random) randomPatternFeedback = '';
      else firmwarePatternFeedback = '';
    }
    const outcome = executeQuickPattern(id);
    if (firmwareApplySource && firmwareApplySource.id === id) {
      return finalizeFirmwareApplyRun(outcome, firmwareApplySource);
    }
    return outcome;
  }

  function cancelQuickPattern() {
    pendingQuickPatternId = null;
    pendingQuickConfirmFirmwareApply = null;
    closeQuickConfirmDialog();
    return null;
  }

  function restoreQuickPatternUndo() {
    if (!lastQuickPatternUndo) return null;
    const state = store.getState();
    const view = buildSequenceViewModel(state);
    if (!view.canEditSteps) return null;
    const restored = cloneSequence(lastQuickPatternUndo.snapshot);
    const name = lastQuickPatternUndo.name;
    lastQuickPatternUndo = null;
    quickResultText = `Restored the ${restored.steps.length} editor step(s) from before quick pattern “${name}”; the device active sequence is unchanged (upload manually if needed).`;
    quickResultVisible = true;
    applyStructuralSequence(restored, {}, {});
    applyQuickResultDom(buildSequenceViewModel(store.getState()));
    return { sequence: restored };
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
      els.banner.dataset.state = view.playing
        ? 'playing'
        : view.firmwarePatternActive
          ? 'pattern'
          : 'idle';
    }
    if (els.patternStatus) {
      els.patternStatus.textContent = view.patternStatusText;
      els.patternStatus.dataset.state = view.firmwarePatternActive
        ? 'active'
        : view.patternSupport;
    }
    if (els.patternStop) {
      setHidden(els.patternStop, !view.firmwarePatternSupported);
      setDisabled(els.patternStop, !view.canStopPattern);
      els.patternStop.title = view.canStopPattern
        ? `Send PATTERN_OFF (${view.firmwarePatternParams?.ramp_ms ?? 50} ms ramp) to stop the active firmware pattern.`
        : view.patternStopDisabledReason;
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
    setDisabled(els.sweepOpen, !view.canEditSteps);
    if (els.sweepOpen) {
      els.sweepOpen.title = view.canEditSteps ? '' : 'Wait for the upload to finish.';
    }
    if (els.sweepRemove) setDisabled(els.sweepRemove, !view.canEditSteps);
    if (els.sweepUndo) {
      setDisabled(els.sweepUndo, !view.canEditSteps || !lastSweepAction);
    }
    setDisabled(els.patternOpen, !view.canEditSteps);
    if (els.patternOpen) {
      els.patternOpen.title = view.canEditSteps ? '' : 'Wait for the upload to finish.';
    }
    if (els.patternRemove) setDisabled(els.patternRemove, !view.canEditSteps);
    if (els.patternUndo) {
      setDisabled(els.patternUndo, !view.canEditSteps || !lastPatternAction);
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
          : view.upload.phase === 'start'
            ? 'SEQ_COMMIT already succeeded; wait for SEQ_START/status to finish.'
            : view.upload.phase === 'committed'
              ? 'SEQ_COMMIT already succeeded; wait for the status refresh to finish.'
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
    const ceiling = view.maxAmplitudeCeilingPct;
    const currentState = store.getState();
    for (const infoEntry of QUICK_PATTERN_INFO) {
      const info = infoEntry.oneShot
        ? getQuickPatternInfo(infoEntry.id, { ceilingPct: ceiling })
        : infoEntry;
      const description = quickDescriptions.get(infoEntry.id);
      let descriptionText = info ? info.description : '';
      const savedOverride = currentState.quickPatternConfigs?.[infoEntry.id];
      if (
        !infoEntry.oneShot &&
        (view.firmwarePatternSupported || savedOverride)
      ) {
        try {
          const params = view.firmwarePatternSupported
            ? resolveQuickPatternFirmwareParams(infoEntry.id, {
                deviceInfo: currentState.deviceInfo,
                status: currentState.status,
                override: savedOverride,
              })
            : normalizeFirmwarePatternEdit(savedOverride, {
                deviceInfo: currentState.deviceInfo,
              });
          descriptionText = describeFirmwarePatternParams(params);
        } catch (err) {
          if (view.firmwarePatternSupported && savedOverride) {
            try {
              const normalized = normalizeFirmwarePatternEdit(savedOverride, {
                deviceInfo: currentState.deviceInfo,
              });
              descriptionText = describeFirmwarePatternParams(normalized);
            } catch {
              descriptionText = `Firmware pattern unavailable: ${
                err && err.message ? err.message : String(err)
              }`;
            }
          } else if (view.firmwarePatternSupported) {
            descriptionText = `Firmware pattern unavailable: ${
              err && err.message ? err.message : String(err)
            }`;
          } else {
            descriptionText = info ? info.description : '';
          }
        }
      } else if (!infoEntry.oneShot && infoEntry.id) {
        // Unsupported/unknown firmware keeps the sequence-upload description.
        descriptionText = info ? info.description : '';
      }
      if (description && info) description.textContent = descriptionText;
      const customize = quickCustomizeButtons.get(infoEntry.id);
      if (customize) {
        const ceilingMissing = infoEntry.oneShot && ceiling === null;
        const probePendingLoop =
          !infoEntry.oneShot && view.patternProbePending;
        const probeFailedLoop =
          !infoEntry.oneShot && view.patternSupport === 'error';
        const disabled =
          !view.canEditSteps ||
          ceilingMissing ||
          probePendingLoop ||
          probeFailedLoop;
        setDisabled(customize, disabled);
        customize.setAttribute(
          'aria-label',
          `Customize quick pattern: ${infoEntry.name}`,
        );
        if (!view.canEditSteps) {
          customize.title = 'Wait for the current upload to finish.';
        } else if (ceilingMissing) {
          customize.title =
            view.maxAmpTestDisabledReason ||
            'Waiting for device INFO.max_amplitude_pct before customizing the max-amplitude test.';
        } else if (probePendingLoop || probeFailedLoop) {
          customize.title = view.quickPatternDisabledReason;
        } else if (
          !infoEntry.oneShot &&
          view.firmwarePatternSupported
        ) {
          customize.title = `Open the firmware PatternParams editor prefilled with the current “${infoEntry.name}” parameters.`;
        } else {
          customize.title = `Open Generate pattern prefilled with the exact “${infoEntry.name}” settings to tweak and insert.`;
        }
      }
    }
    {
      let randomDescriptionText = '';
      try {
        randomDescriptionText = describeRandomParams(
          resolveRandomSequenceParams({
            deviceInfo: currentState.deviceInfo,
            status: currentState.status,
            override:
              currentState.quickPatternConfigs?.[RANDOM_SEQUENCE_PATTERN_ID],
          }),
        );
      } catch (err) {
        const savedOverride =
          currentState.quickPatternConfigs?.[RANDOM_SEQUENCE_PATTERN_ID];
        if (savedOverride && typeof savedOverride === 'object') {
          try {
            randomDescriptionText = describeRandomParams(
              normalizeRandomParams(savedOverride),
            );
          } catch {
            randomDescriptionText = `Random Sequence unavailable: ${
              err && err.message ? err.message : String(err)
            }`;
          }
        } else {
          randomDescriptionText = `Random Sequence unavailable: ${
            err && err.message ? err.message : String(err)
          }`;
        }
      }
      if (els.randomDescription) {
        els.randomDescription.textContent = randomDescriptionText;
      }
      if (els.randomNote) {
        els.randomNote.textContent = view.randomSequenceNoteText || '';
      }
      const randomCustomize = quickCustomizeButtons.get(
        RANDOM_SEQUENCE_PATTERN_ID,
      );
      if (randomCustomize) {
        setDisabled(randomCustomize, !view.canEditSteps);
        randomCustomize.setAttribute(
          'aria-label',
          `Customize quick pattern: ${RANDOM_SEQUENCE_NAME}`,
        );
        randomCustomize.title = view.canEditSteps
          ? 'Open the RandomParams editor (bounds and masks) prefilled with the current saved Random Sequence settings; Save stores bounds locally.'
          : 'Wait for the current upload to finish.';
      }
    }
    for (const [id, button] of quickButtons) {
      if (id === RANDOM_SEQUENCE_PATTERN_ID) continue;
      const meta = QUICK_PATTERN_INFO.find((entry) => entry.id === id);
      const info = getQuickPatternInfo(id, { ceilingPct: ceiling });
      const oneShot = Boolean(meta && meta.oneShot);
      const disabledReason = oneShot
        ? view.maxAmpTestDisabledReason
        : view.quickPatternDisabledReason;
      const canRun = disabledReason === '';
      setDisabled(button, !canRun);
      if (oneShot) {
        button.setAttribute(
          'aria-label',
          ceiling !== null
            ? `Run max-amplitude one-shot test at device ceiling ${ceiling}%`
            : 'Max-amplitude one-shot test unavailable',
        );
        button.title = canRun
          ? `Upload and start “${info ? info.name : id}” as a ONCE one-shot at device ceiling ${ceiling}% (asks to confirm the burst; it stops automatically when the step ends; not a loop).`
          : disabledReason;
      } else {
        button.setAttribute(
          'aria-label',
          `Try looping quick pattern: ${info ? info.name : id}`,
        );
        button.title = canRun
          ? view.firmwarePatternSupported
            ? `Send one SET_PATTERN for “${info ? info.name : id}” as a live-leased firmware pattern (no sequence upload; editor steps untouched${
                view.playing
                  ? '; asks to confirm preempting the playing sequence'
                  : ''
              }).`
            : `Upload and start “${info ? info.name : id}” as a FOREVER loop${
                view.playing || view.steps.length > 0
                  ? ' (asks to confirm replacing the current sequence)'
                  : ''
              }.`
          : disabledReason;
      }
    }
    const randomButton = quickButtons.get(RANDOM_SEQUENCE_PATTERN_ID);
    if (randomButton) {
      const canRun = view.canRunRandomSequence;
      setDisabled(randomButton, !canRun);
      randomButton.setAttribute(
        'aria-label',
        `Try looping quick pattern: ${RANDOM_SEQUENCE_NAME}`,
      );
      randomButton.title = canRun
        ? `Send one SET_PATTERN (kind 5) for “${RANDOM_SEQUENCE_NAME}” as a live-leased firmware pattern (no sequence upload; editor steps untouched${
            view.playing
              ? '; asks to confirm preempting the playing sequence'
              : ''
          }).`
        : view.randomSequenceDisabledReason;
    }
    if (els.quickMaxHint) {
      setText(
        els.quickMaxHint,
        view.canRunMaxAmpTest
          ? `ONE-SHOT test at the current device ceiling ${ceiling}% — asks to confirm before replacing steps; not a looping preset.`
          : `Max amplitude test unavailable: ${view.maxAmpTestDisabledReason}`,
      );
    }
    let quickHintText;
    if (!view.canRunQuickPattern) {
      quickHintText = view.quickPatternDisabledReason;
    } else if (view.firmwarePatternSupported) {
      const baseHint =
        'Try loop sends one SET_PATTERN command for the selected firmware pattern (no sequence upload; editor steps untouched; runs while connected under the live lease; Stop pattern sends PATTERN_OFF; asks to confirm before preempting a playing sequence). Customize… edits the firmware PatternParams for that card. Max amplitude test remains a separate ONCE sequence one-shot at the current device ceiling (asks to confirm; not a loop).';
      quickHintText = view.canRunMaxAmpTest
        ? baseHint
        : `${baseHint} Max amplitude test disabled: ${view.maxAmpTestDisabledReason}`;
    } else if (!view.canRunMaxAmpTest) {
      quickHintText =
        'Try loop replaces the editor steps, uploads them as a FOREVER loop and starts it on the device (asks first when steps exist or the device is playing). Restore previous steps is offered after replacing. ' +
        `Max amplitude test disabled: ${view.maxAmpTestDisabledReason}`;
    } else {
      quickHintText =
        'Try loop replaces the editor steps, uploads them as a FOREVER loop and starts it on the device (asks first when steps exist or the device is playing). Customize… opens Generate pattern prefilled with that preset. Max amplitude test is a separate ONCE one-shot at the current device ceiling (asks to confirm; not a loop). Restore previous steps is offered after replacing.';
    }
    setText(els.quickHint, quickHintText);
    applyQuickResultDom(view);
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
    if (
      sweepDialogOpen &&
      (state.sequence !== lastSweepPreviewSequence ||
        lk !== lastSweepPreviewLimitsKey ||
        Boolean(view.uploading) !== lastSweepUploadActive)
    ) {
      refreshSweepPreview();
    }
    if (
      patternDialogOpen &&
      (state.sequence !== lastPatternPreviewSequence ||
        lk !== lastPatternPreviewLimitsKey ||
        Boolean(view.uploading) !== lastPatternUploadActive)
    ) {
      refreshPatternPreview();
    }
    if (
      firmwarePatternContext &&
      els.firmwareDialog &&
      els.firmwareDialog.hidden === false
    ) {
      refreshFirmwarePatternPreview();
    }
    if (
      randomPatternContext &&
      els.randomDialog &&
      els.randomDialog.hidden === false
    ) {
      refreshRandomPatternPreview();
    }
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

  if (els.sweepOpen) {
    els.sweepOpen.addEventListener('click', () => {
      if (els.sweepOpen.disabled) return;
      openSweepDialog();
    });
  }
  for (const control of [
    els.sweepMotor1,
    els.sweepMotor2,
    els.sweepMotor3,
    els.sweepWaveform,
    els.sweepProgression,
    els.sweepTimingMode,
    els.sweepStartHz,
    els.sweepEndHz,
    els.sweepTotalDuration,
    els.sweepStepCount,
    els.sweepStepDuration,
    els.sweepAmplitude,
    els.sweepPhase,
    els.sweepRamp,
    els.sweepHold,
  ]) {
    if (!control) continue;
    control.addEventListener('input', () => refreshSweepPreview());
    control.addEventListener('change', () => refreshSweepPreview());
  }
  if (els.sweepPosition) {
    els.sweepPosition.addEventListener('change', () => refreshSweepPreview());
  }
  if (els.sweepClose) {
    els.sweepClose.addEventListener('click', () => closeSweepDialog());
  }
  if (els.sweepCancel) {
    els.sweepCancel.addEventListener('click', () => closeSweepDialog());
  }
  if (els.sweepInsert) {
    els.sweepInsert.addEventListener('click', () => {
      if (els.sweepInsert.disabled) return;
      insertCurrentSweep();
    });
  }
  if (els.sweepRemove) {
    els.sweepRemove.addEventListener('click', () => {
      if (els.sweepRemove.disabled) return;
      removeInsertedSweep();
    });
  }
  if (els.sweepUndo) {
    els.sweepUndo.addEventListener('click', () => {
      if (els.sweepUndo.disabled) return;
      undoSweepEdit();
    });
  }
  if (els.sweepDialog) {
    els.sweepDialog.addEventListener('close', () => {
      sweepDialogOpen = false;
      els.sweepDialog.hidden = true;
    });
    els.sweepDialog.addEventListener('cancel', () => {
      sweepDialogOpen = false;
      els.sweepDialog.hidden = true;
    });
  }

  if (els.patternOpen) {
    els.patternOpen.addEventListener('click', () => {
      if (els.patternOpen.disabled) return;
      openPatternDialog();
    });
  }
  for (const control of [
    els.patternTemplate,
    els.patternMotor1,
    els.patternMotor2,
    els.patternMotor3,
    els.patternToneAHz,
    els.patternToneBHz,
    els.patternSwitchMs,
    els.patternTwoToneSteps,
    els.patternPingFrequencyHz,
    els.patternPingOnMs,
    els.patternPingOffMs,
    els.patternPingCycles,
    els.patternPulseFrequencyHz,
    els.patternPulseOnMs,
    els.patternPulseOffMs,
    els.patternPulseCycles,
    els.patternHeartbeatFrequencyHz,
    els.patternHeartbeatOnMs,
    els.patternHeartbeatGapMs,
    els.patternHeartbeatRestMs,
    els.patternHeartbeatCycles,
    els.patternSwellFreqLowHz,
    els.patternSwellFreqHighHz,
    els.patternSwellUpMs,
    els.patternSwellDownMs,
    els.patternSwellStepsUp,
    els.patternSwellStepsDown,
    els.patternSwellAmpMin,
    els.patternSwellAmpMax,
    els.patternWaveform,
    els.patternAmplitude,
    els.patternPhase,
    els.patternRamp,
  ]) {
    if (!control) continue;
    control.addEventListener('input', () => refreshPatternPreview());
    control.addEventListener('change', () => refreshPatternPreview());
  }
  if (els.patternPosition) {
    els.patternPosition.addEventListener('change', () => refreshPatternPreview());
  }
  if (els.patternClose) {
    els.patternClose.addEventListener('click', () => closePatternDialog());
  }
  if (els.patternCancel) {
    els.patternCancel.addEventListener('click', () => closePatternDialog());
  }
  if (els.patternInsert) {
    els.patternInsert.addEventListener('click', () => {
      if (els.patternInsert.disabled) return;
      insertCurrentPattern();
    });
  }
  if (els.patternRemove) {
    els.patternRemove.addEventListener('click', () => {
      if (els.patternRemove.disabled) return;
      removeInsertedPattern();
    });
  }
  if (els.patternUndo) {
    els.patternUndo.addEventListener('click', () => {
      if (els.patternUndo.disabled) return;
      undoPatternEdit();
    });
  }
  if (els.patternDialog) {
    els.patternDialog.addEventListener('close', () => {
      patternDialogOpen = false;
      els.patternDialog.hidden = true;
    });
    els.patternDialog.addEventListener('cancel', () => {
      patternDialogOpen = false;
      els.patternDialog.hidden = true;
    });
  }

  if (els.patternStop) {
    els.patternStop.addEventListener('click', () => {
      if (els.patternStop.disabled) return;
      if (typeof onStopPattern === 'function') {
        Promise.resolve(onStopPattern()).catch((err) => {
          store.setState({ error: describeError(err) });
        });
      }
    });
  }
  if (els.firmwareClose) {
    els.firmwareClose.addEventListener('click', () =>
      closeFirmwarePatternDialog(),
    );
  }
  if (els.firmwareCancel) {
    els.firmwareCancel.addEventListener('click', () =>
      closeFirmwarePatternDialog(),
    );
  }
  if (els.firmwareApply) {
    els.firmwareApply.addEventListener('click', () => {
      if (els.firmwareApply.disabled) return;
      const outcome = applyFirmwarePatternDialog();
      if (outcome && typeof outcome.catch === 'function') {
        outcome.catch((err) => {
          store.setState({ error: describeError(err) });
        });
      }
    });
  }
  if (els.firmwareSave) {
    els.firmwareSave.addEventListener('click', () => {
      if (els.firmwareSave.disabled) return;
      saveFirmwarePatternDialog();
    });
  }
  for (const control of [
    els.firmwareMotor1,
    els.firmwareMotor2,
    els.firmwareMotor3,
    els.firmwareFrequencyA,
    els.firmwareFrequencyB,
    els.firmwareWaveform,
    els.firmwareAmplitude,
    els.firmwarePhase,
    els.firmwareSpread,
    els.firmwareRamp,
    els.firmwareRate,
    els.firmwareDuty,
    els.firmwareEnvelopeShape,
    els.firmwareDepth,
    els.firmwareAttack,
    els.firmwareSustain,
    els.firmwareDecay,
    els.firmwareDoubleTap,
  ]) {
    if (!control) continue;
    const onEdit = () => {
      firmwarePatternFeedback = '';
      refreshFirmwarePatternPreview();
    };
    control.addEventListener('input', onEdit);
    control.addEventListener('change', onEdit);
  }
  if (els.firmwareDialog) {
    const onDialogDismiss = () => {
      firmwarePatternContext = null;
      currentFirmwarePatternPreview = null;
      firmwarePatternFeedback = '';
      pendingQuickConfirmFirmwareApply = null;
      els.firmwareDialog.hidden = true;
    };
    els.firmwareDialog.addEventListener('close', onDialogDismiss);
    els.firmwareDialog.addEventListener('cancel', onDialogDismiss);
  }

  if (els.randomClose) {
    els.randomClose.addEventListener('click', () => closeRandomPatternDialog());
  }
  if (els.randomCancel) {
    els.randomCancel.addEventListener('click', () => closeRandomPatternDialog());
  }
  if (els.randomApply) {
    els.randomApply.addEventListener('click', () => {
      if (els.randomApply.disabled) return;
      const outcome = applyRandomPatternDialog();
      if (outcome && typeof outcome.catch === 'function') {
        outcome.catch((err) => {
          store.setState({ error: describeError(err) });
        });
      }
    });
  }
  if (els.randomSave) {
    els.randomSave.addEventListener('click', () => {
      if (els.randomSave.disabled) return;
      saveRandomPatternDialog();
    });
  }
  for (const control of [
    els.randomMotor1,
    els.randomMotor2,
    els.randomMotor3,
    els.randomKindGate,
    els.randomKindPing,
    els.randomKindSwell,
    els.randomKindBeat,
    els.randomWaveSine,
    els.randomWaveTriangle,
    els.randomWavePulse,
    els.randomEnvSine,
    els.randomEnvTriangle,
    els.randomEnvRamp,
    els.randomDurationMin,
    els.randomDurationMax,
    els.randomFrequencyMin,
    els.randomFrequencyMax,
    els.randomRateMin,
    els.randomRateMax,
    els.randomDutyMin,
    els.randomDutyMax,
    els.randomDepthMin,
    els.randomDepthMax,
    els.randomAmplitudeMin,
    els.randomAmplitudeMax,
  ]) {
    if (!control) continue;
    const onEdit = () => {
      randomPatternFeedback = '';
      refreshRandomPatternPreview();
    };
    control.addEventListener('input', onEdit);
    control.addEventListener('change', onEdit);
  }
  if (els.randomDialog) {
    const onDialogDismiss = () => {
      randomPatternContext = null;
      currentRandomPatternPreview = null;
      randomPatternFeedback = '';
      pendingQuickConfirmFirmwareApply = null;
      els.randomDialog.hidden = true;
    };
    els.randomDialog.addEventListener('close', onDialogDismiss);
    els.randomDialog.addEventListener('cancel', onDialogDismiss);
  }

  for (const [id, button] of quickButtons) {
    button.addEventListener('click', () => {
      if (button.disabled) return;
      const outcome = tryQuickPattern(id);
      if (outcome && typeof outcome.catch === 'function') {
        outcome.catch((err) => {
          store.setState({ error: describeError(err) });
        });
      }
    });
  }
  for (const [id, button] of quickCustomizeButtons) {
    button.addEventListener('click', () => {
      if (button.disabled) return;
      customizeQuickPattern(id);
    });
  }
  if (els.quickRestore) {
    els.quickRestore.addEventListener('click', () => {
      if (els.quickRestore.disabled) return;
      restoreQuickPatternUndo();
    });
  }
  if (els.quickConfirmOk) {
    els.quickConfirmOk.addEventListener('click', () => {
      if (els.quickConfirmOk.disabled) return;
      confirmQuickPattern();
    });
  }
  if (els.quickConfirmCancel) {
    els.quickConfirmCancel.addEventListener('click', () => {
      cancelQuickPattern();
    });
  }
  if (els.quickConfirmDialog) {
    els.quickConfirmDialog.addEventListener('close', () => {
      els.quickConfirmDialog.hidden = true;
      pendingQuickPatternId = null;
    });
    els.quickConfirmDialog.addEventListener('cancel', () => {
      pendingQuickPatternId = null;
      pendingQuickConfirmFirmwareApply = null;
      els.quickConfirmDialog.hidden = true;
    });
  }

  clearSweepResult();
  clearPatternResult();
  render(store.getState());

  return {
    elements: els,
    render,
    importText,
    exportText,
    openSweepDialog,
    closeSweepDialog,
    refreshSweepPreview,
    insertCurrentSweep,
    removeInsertedSweep,
    undoSweepEdit,
    getSweepPreview: () => currentSweepPreview,
    openPatternDialog,
    closePatternDialog,
    refreshPatternPreview,
    customizeQuickPattern,
    openFirmwarePatternDialog,
    closeFirmwarePatternDialog,
    refreshFirmwarePatternPreview,
    applyFirmwarePatternDialog,
    saveFirmwarePatternDialog,
    getFirmwarePatternPreview: () => currentFirmwarePatternPreview,
    openRandomPatternDialog,
    closeRandomPatternDialog,
    refreshRandomPatternPreview,
    applyRandomPatternDialog,
    saveRandomPatternDialog,
    getRandomPatternPreview: () => currentRandomPatternPreview,
    insertCurrentPattern,
    removeInsertedPattern,
    undoPatternEdit,
    getPatternPreview: () => currentPatternPreview,
    quickCustomizeButtons,
    tryQuickPattern,
    confirmQuickPattern,
    cancelQuickPattern,
    restoreQuickPatternUndo,
    getQuickPatternUndo: () => lastQuickPatternUndo,
    quickButtons,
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

