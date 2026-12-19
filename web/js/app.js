/**
 * BlueWave page bootstrap (issues W2, W4 and W5).
 *
 * Wires the environment notice, Connect/Disconnect buttons, the
 * connection/status header, device info/state, three reusable motor panels
 * bound per motor index (honouring the reported active mask) and the sequence
 * editor/playback card to the BLE transport. The state store always holds the
 * 3-motor model; live updates coalesce per motor.
 */

import {
  DEFAULT_MOTOR_PARAMS,
  ERR_NOT_READY,
  ERR_UNKNOWN_OPCODE,
  FEATURE_RANDOM_PATTERN,
  LOOP_MODE,
  MOTOR_COUNT,
  MODE,
  OPCODE,
  PATTERN_KIND,
  RAMP_MIN_MS,
  STATUS_FLAG,
  WAVEFORM,
  errorCodeName,
} from './protocol.js';
import {
  BleTransportError,
  checkEnvironment,
  connectBlueWave,
} from './ble.js';
import {
  PROTOCOL_ERROR_MESSAGES,
  describeError,
  formatErrorForDisplay,
} from './errors.js';
import { createStore } from './store.js';
import {
  buildSetMotorCommand,
  buildSetRunCommand,
  controlLimitsFromInfo,
  createInitialMotors,
  createLiveUpdateCoalescer,
  isMotorFitted,
  motorsFromStatus,
  normalizePanelMotor,
  UI_FREQ_MAX_HZ,
} from './motor-controls.js';
import { mountMotorPanels } from './motor-panel.js';
import {
  DEFAULT_GLOBAL_CONTROLS,
  buildAllStopCommand,
  buildRestartLiveCommand,
  buildSetGlobalCommand,
  canLinkPhase,
  createGlobalUpdateCoalescer,
  createInitialGlobalControls,
  globalFromStatus,
  normalizeGlobalControls,
} from './global-controls.js';
import { mountGlobalControls } from './global-panel.js';
import {
  SequenceValidationError,
  cloneSequence,
  createInitialSequence,
  sequenceLimitsFromInfo,
} from './sequence-model.js';
import {
  LOOP_MODE_LABELS,
  SequenceUploadCancelledError,
  createIdleUploadState,
  uploadSequenceToDevice,
} from './sequence-device.js';
import { mountSequenceEditor } from './sequence-editor.js';
import {
  buildPresetLibraryViewModel,
  createInitialPresetLibraryState,
  deletePresetOnDevice,
  describePresetOperationError,
  evaluatePresetSave,
  isConfirmedDeviceRejection,
  listPresetsFromDevice,
  loadPresetOnDevice,
  presetLibraryStateFromList,
  savePresetOnDevice,
  setAutoplayOnDevice,
} from './preset-library.js';
import { mountPresetPanel } from './preset-panel.js';
import {
  createInactivePatternStatus,
  normalizeFirmwarePatternEdit,
  resolveQuickPatternFirmwareParams,
} from './firmware-patterns.js';
import {
  RANDOM_SEQUENCE_PATTERN_ID,
  randomPatternSupportedFromFeatures,
  resolveRandomSequenceParams,
} from './random-patterns.js';

export const DISCONNECT_NOTE =
  'Disconnected. Live output stops on the device; a started sequence keeps playing. Click Connect to reconnect.';

export const CONNECTED_NOTE =
  'Connected. Live output stops if the link drops; a started sequence keeps playing on the device.';

export const INITIAL_APP_STATE = Object.freeze({
  connection: 'disconnected',
  connectionText: 'Disconnected',
  environment: null,
  notice: '',
  deviceName: '',
  deviceInfo: null,
  status: null,
  error: null,
  motors: Object.freeze(createInitialMotors()),
  global: Object.freeze(createInitialGlobalControls()),
  globalNotice: '',
  sequence: Object.freeze(createInitialSequence()),
  sequenceUpload: Object.freeze(createIdleUploadState()),
  presetLibrary: createInitialPresetLibraryState(),
  patternSupport: 'unknown',
  patternProbeError: null,
  patternStatus: Object.freeze(createInactivePatternStatus()),
  randomPatternSupported: false,
  randomPatternProbePending: false,
  patternBusy: false,
  patternNotice: '',
  quickPatternConfigs: Object.freeze({}),
});

export function createAppStore(initial = {}) {
  const motors = Array.isArray(initial.motors)
    ? initial.motors.map((motor) => ({ ...motor }))
    : createInitialMotors();
  const globalControls = {
    ...createInitialGlobalControls(),
    ...(initial.global && typeof initial.global === 'object'
      ? normalizeGlobalControls({
          ...DEFAULT_GLOBAL_CONTROLS,
          ...initial.global,
        })
      : {}),
  };
  const sequence = initial.sequence
    ? cloneSequence(initial.sequence)
    : createInitialSequence();
  const sequenceUpload = {
    ...createIdleUploadState(),
    ...(initial.sequenceUpload && typeof initial.sequenceUpload === 'object'
      ? initial.sequenceUpload
      : {}),
  };
  const presetLibrary = {
    ...createInitialPresetLibraryState(),
    ...(initial.presetLibrary && typeof initial.presetLibrary === 'object'
      ? initial.presetLibrary
      : {}),
  };
  if (Array.isArray(presetLibrary.names)) presetLibrary.names = [...presetLibrary.names];
  const patternStatus = {
    ...createInactivePatternStatus(),
    ...(initial.patternStatus && typeof initial.patternStatus === 'object'
      ? initial.patternStatus
      : {}),
  };
  const quickPatternConfigs = {
    ...(initial.quickPatternConfigs &&
    typeof initial.quickPatternConfigs === 'object'
      ? initial.quickPatternConfigs
      : {}),
  };
  return createStore({
    ...INITIAL_APP_STATE,
    ...initial,
    motors,
    global: globalControls,
    sequence,
    sequenceUpload,
    presetLibrary,
    patternStatus,
    quickPatternConfigs,
  });
}

function modeName(mode) {
  if (mode === MODE.IDLE) return 'Idle';
  if (mode === MODE.LIVE) return 'Live';
  if (mode === MODE.SEQUENCE) return 'Sequence';
  if (mode === MODE.STOPPED) return 'Stopped';
  return `Unknown (${mode})`;
}

function fittedMotorsText(mask) {
  const motors = [];
  for (let i = 0; i < MOTOR_COUNT; i += 1) {
    if (mask & (1 << i)) motors.push(String(i + 1));
  }
  const list = motors.length > 0 ? `Motors ${motors.join(', ')}` : 'No motors fitted';
  return `${list} (active_mask 0x${mask.toString(16).padStart(2, '0')})`;
}

function protocolErrorText(code) {
  if (code === 0) return 'None';
  const name = errorCodeName(code);
  const label = `0x${code.toString(16).padStart(2, '0')}`;
  const meaning = PROTOCOL_ERROR_MESSAGES[code];
  return meaning ? `${name} (${label}) — ${meaning}` : `${name} (${label})`;
}

function setText(doc, id, text) {
  const el = doc.getElementById(id);
  if (el) el.textContent = text;
}

function render(
  doc,
  state,
  panels = null,
  sequenceEditor = null,
  presetPanel = null,
  globalPanel = null,
) {
  const envOk = state.environment && state.environment.ok === true;

  const environmentNotice = doc.getElementById('environment-notice');
  if (environmentNotice) {
    if (!state.environment) {
      environmentNotice.textContent = 'Checking browser support…';
    } else if (state.environment.ok) {
      environmentNotice.textContent =
        'Web Bluetooth is available. Click Connect to choose your BlueWave device (no pairing or encryption is requested).';
    } else {
      environmentNotice.textContent = state.environment.message;
    }
    environmentNotice.dataset.state = envOk ? 'ready' : 'blocked';
  }

  const connectButton = doc.getElementById('connect-button');
  if (connectButton) {
    connectButton.disabled = !envOk || state.connection !== 'disconnected';
    connectButton.setAttribute(
      'aria-busy',
      state.connection === 'connecting' ? 'true' : 'false',
    );
  }
  const disconnectButton = doc.getElementById('disconnect-button');
  if (disconnectButton) {
    disconnectButton.disabled = state.connection !== 'connected';
  }

  setText(doc, 'connection-status', state.connectionText);

  const connectionNotice = doc.getElementById('connection-notice');
  if (connectionNotice) {
    connectionNotice.textContent = state.notice;
    connectionNotice.hidden = !state.notice;
  }

  const errorMessage = doc.getElementById('error-message');
  if (errorMessage) {
    if (state.error) {
      errorMessage.textContent = formatErrorForDisplay(state.error);
      errorMessage.hidden = false;
    } else {
      errorMessage.textContent = '';
      errorMessage.hidden = true;
    }
  }

  const info = state.deviceInfo;
  const status = state.status;
  if (info) {
    setText(doc, 'device-name', info.name || state.deviceName || 'BlueWave');
    setText(
      doc,
      'firmware-version',
      `${info.fw_major}.${info.fw_minor}.${info.fw_patch}`,
    );
    setText(doc, 'protocol-version', `v${info.protocol_version}`);
    setText(doc, 'fitted-motors', fittedMotorsText(info.active_mask));
    setText(doc, 'amplitude-ceiling', `${info.max_amplitude_pct}%`);
    const uiFrequencyMax = Math.min(info.max_frequency_hz, UI_FREQ_MAX_HZ);
    setText(
      doc,
      'frequency-range',
      `${info.min_frequency_hz}–${uiFrequencyMax} Hz UI tactile range (device reports ${info.min_frequency_hz}–${info.max_frequency_hz} Hz)`,
    );
    setText(
      doc,
      'ramp-range',
      `${info.min_ramp_ms}–${info.max_ramp_ms} ms`,
    );
    setText(doc, 'lease-timeout', `${info.lease_timeout_ms} ms`);
    setText(
      doc,
      'sequence-limit',
      `${info.max_sequence_steps} steps, ${info.max_presets} presets (names ≤ ${info.max_preset_name_len} chars)`,
    );
  } else {
    setText(doc, 'device-name', 'Not connected');
    setText(doc, 'firmware-version', '—');
    setText(doc, 'protocol-version', '—');
    setText(doc, 'fitted-motors', '—');
    setText(doc, 'amplitude-ceiling', '—');
    setText(doc, 'frequency-range', '—');
    setText(doc, 'ramp-range', '—');
    setText(doc, 'lease-timeout', '—');
    setText(doc, 'sequence-limit', '—');
  }

  if (status) {
    setText(doc, 'device-mode', modeName(status.mode));
    setText(doc, 'lease-remaining', `${status.lease_remaining_ms} ms`);
    setText(doc, 'device-error-code', protocolErrorText(status.error_code));
    setText(
      doc,
      'run-latch',
      (status.flags & STATUS_FLAG.RUN_LATCH) !== 0 ? 'On' : 'Off (stopped)',
    );
  } else {
    setText(doc, 'device-mode', '—');
    setText(doc, 'lease-remaining', '—');
    setText(doc, 'device-error-code', '—');
    setText(doc, 'run-latch', '—');
  }

  if (Array.isArray(panels)) {
    for (const panel of panels) panel.render(state);
  } else if (panels) {
    panels.render(state);
  }
  if (globalPanel) globalPanel.render(state);
  if (sequenceEditor) sequenceEditor.render(state);
  if (presetPanel) presetPanel.render(state);
}

function mergeStatusMotors(currentMotors, status, limits, isMotorIdle) {
  const synced = motorsFromStatus(status, limits);
  return synced.map((fromDevice, index) => {
    if (isMotorIdle(index)) return fromDevice;
    const current = Array.isArray(currentMotors)
      ? currentMotors[index]
      : null;
    return normalizePanelMotor(
      current ?? DEFAULT_MOTOR_PARAMS,
      limits,
    );
  });
}

/**
 * Wire a document/window pair (defaults to the page's document) to the app
 * state, the Web Bluetooth transport and the three motor panels.
 */
export function initApp(doc = document) {
  const view = doc.defaultView ?? globalThis;
  const environment = checkEnvironment(view);
  const store = createAppStore({ environment });

  let session = null;
  let connecting = false;
  let panel = null;
  let panels = [];
  let sequenceEditor = null;
  let presetPanel = null;
  let globalPanel = null;
  let confirmedMotors = createInitialMotors();
  let confirmedGlobal = createInitialGlobalControls();
  let stopEpoch = 0;
  let uploadToken = null;
  let sequenceBaseline = null;
  let activeQuickOneShot = null;
  let patternNotificationRefreshRunning = false;
  let patternNotificationRefreshQueued = false;

  function sequenceFingerprint(sequence) {
    try {
      return JSON.stringify(cloneSequence(sequence));
    } catch {
      return JSON.stringify(sequence ?? null);
    }
  }

  function hasUnsavedSequenceEdits(state = store.getState()) {
    const steps = Array.isArray(state.sequence?.steps)
      ? state.sequence.steps.length
      : 0;
    if (sequenceBaseline !== null) {
      return sequenceFingerprint(state.sequence) !== sequenceBaseline;
    }
    return steps > 0;
  }

  function applyDeviceStatus(
    status,
    { forceGlobalSync = false, skipPatternRefresh = true } = {},
  ) {
    const state = store.getState();
    const patch = { status };
    if (
      state.patternStatus &&
      state.patternStatus.active === 1 &&
      status.mode !== MODE.LIVE
    ) {
      patch.patternStatus = createInactivePatternStatus(status.mode);
      patch.patternNotice = '';
    }
    if (state.deviceInfo) {
      const limits = controlLimitsFromInfo(state.deviceInfo);
      const synced = motorsFromStatus(status, limits);
      confirmedMotors = synced.map((motor, index) =>
        coalescer.isIdle(index) ? motor : confirmedMotors[index] ?? motor,
      );
      patch.motors = mergeStatusMotors(
        state.motors,
        status,
        limits,
        (index) => coalescer.isIdle(index),
      );
    }
    if (
      globalCoalescer.isIdle() ||
      (forceGlobalSync && !globalCoalescer.hasPending())
    ) {
      const limits = controlLimitsFromInfo(state.deviceInfo);
      const currentGlobal = normalizeGlobalControls(state.global, limits);
      const fromStatus = globalFromStatus(status, limits);
      const activeMask =
        state.deviceInfo && typeof state.deviceInfo.active_mask === 'number'
          ? state.deviceInfo.active_mask
          : status.active_mask;
      const phase_locked = canLinkPhase(activeMask)
        ? currentGlobal.phase_locked
        : false;
      const syncedGlobal = {
        ...currentGlobal,
        master_amplitude_pct: fromStatus.master_amplitude_pct,
        mute: fromStatus.mute,
        phase_locked,
      };
      patch.global = syncedGlobal;
      confirmedGlobal = { ...syncedGlobal };
    }
    const statusStopped =
      status.mode === MODE.STOPPED ||
      (status.flags & STATUS_FLAG.RUN_LATCH) === 0;
    if (!statusStopped && state.globalNotice) {
      patch.globalNotice = '';
    }
    store.setState(patch);
    if (
      !skipPatternRefresh &&
      state.patternSupport === 'supported' &&
      !store.getState().patternBusy &&
      status.mode === MODE.LIVE &&
      store.getState().patternStatus &&
      store.getState().patternStatus.active === 1
    ) {
      schedulePatternRefreshFromNotification();
    }
    if (
      activeQuickOneShot &&
      !uploadToken &&
      status.mode !== MODE.SEQUENCE
    ) {
      const finished = activeQuickOneShot;
      activeQuickOneShot = null;
      const current = store.getState();
      if (!current.sequenceUpload?.active) {
        store.setState({
          sequenceUpload: createIdleUploadState({
            message: `Quick pattern “${finished.name}” one-shot ended: device reports ${modeName(status.mode)}; the ONCE step does not loop.`,
          }),
        });
      }
    }
  }

  const coalescer = createLiveUpdateCoalescer({
    send: async (motorIndex, update) => {
      const epochAtStart = stopEpoch;
      const current = session;
      if (!current || !current.connected) {
        throw new BleTransportError(
          'disconnected',
          'The Bluetooth link is disconnected.',
        );
      }
      const state = store.getState();
      const info = state.deviceInfo;
      if (
        info &&
        typeof info.active_mask === 'number' &&
        !isMotorFitted(info, motorIndex)
      ) {
        throw new Error(
          `Motor ${motorIndex + 1} (TDM slot ${motorIndex}) is not fitted in the reported hardware profile (active_mask 0x${info.active_mask
            .toString(16)
            .padStart(2, '0')}); the update was not sent.`,
        );
      }
      const limits = controlLimitsFromInfo(info);
      const motorCommand = buildSetMotorCommand(
        motorIndex,
        update.motor,
        limits,
      );
      await current.transport.sendCommand(
        motorCommand.opcode,
        motorCommand.args,
      );
      // SET_MOTOR is now acknowledged by the device; this snapshot is the
      // fallback to show if a subsequent command (e.g. SET_RUN) fails.
      confirmedMotors = confirmedMotors.map((motor, index) =>
        index === motorIndex
          ? normalizePanelMotor(update.motor, limits)
          : motor,
      );
      let sentRun = false;
      if (
        update.ensureRun &&
        update.motor.waveform !== WAVEFORM.OFF &&
        epochAtStart === stopEpoch &&
        session === current &&
        current.connected
      ) {
        const runCommand = buildSetRunCommand(
          1,
          update.motor.ramp_ms,
          limits,
        );
        await current.transport.sendCommand(
          runCommand.opcode,
          runCommand.args,
        );
        sentRun = true;
      }
      if (store.getState().error) store.setState({ error: null });
      if (sentRun && store.getState().globalNotice) {
        store.setState({ globalNotice: '' });
      }
      if (
        store.getState().patternSupport === 'supported' &&
        store.getState().patternStatus?.active === 1 &&
        !store.getState().patternBusy
      ) {
        schedulePatternRefreshFromNotification();
      }
    },
    onError: (error, motorIndex) => {
      const patch = { error: describeError(error) };
      // If no newer value is pending for this motor, roll the panel back to
      // the last device-confirmed target instead of showing a rejected value.
      if (
        !coalescer.hasPending(motorIndex) &&
        store.getState().connection === 'connected' &&
        store.getState().deviceInfo &&
        store.getState().status
      ) {
        const state = store.getState();
        const limits = controlLimitsFromInfo(state.deviceInfo);
        const current = Array.isArray(state.motors)
          ? state.motors
          : createInitialMotors();
        patch.motors = current.map((motor, index) =>
          index === motorIndex
            ? normalizePanelMotor(
                confirmedMotors[motorIndex] ?? DEFAULT_MOTOR_PARAMS,
                limits,
              )
            : motor,
        );
      }
      store.setState(patch);
    },
  });

  const globalCoalescer = createGlobalUpdateCoalescer({
    send: async (update) => {
      const current = session;
      if (!current || !current.connected) {
        throw new BleTransportError(
          'disconnected',
          'The Bluetooth link is disconnected.',
        );
      }
      const state = store.getState();
      if (!state.deviceInfo || !state.status) {
        throw new Error(
          'Device info/status is not loaded; the global update was not sent.',
        );
      }
      const limits = controlLimitsFromInfo(state.deviceInfo);
      const globalState = normalizeGlobalControls(update.global, limits);
      const command = buildSetGlobalCommand(globalState, limits);
      await current.transport.sendCommand(command.opcode, command.args);
      confirmedGlobal = { ...globalState };
      if (store.getState().error) store.setState({ error: null });
      if (session === current && current.connected) {
        await refreshDeviceStatus({ silent: true, forceGlobalSync: true });
        if (
          store.getState().patternSupport === 'supported' &&
          store.getState().patternStatus?.active === 1 &&
          !store.getState().patternBusy
        ) {
          schedulePatternRefreshFromNotification();
        }
      }
    },
    onError: (error) => {
      const patch = { error: describeError(error), globalNotice: '' };
      if (
        !globalCoalescer.hasPending() &&
        store.getState().connection === 'connected' &&
        store.getState().deviceInfo &&
        store.getState().status
      ) {
        const state = store.getState();
        const limits = controlLimitsFromInfo(state.deviceInfo);
        const currentGlobal = normalizeGlobalControls(state.global, limits);
        patch.global = {
          ...currentGlobal,
          master_amplitude_pct: confirmedGlobal.master_amplitude_pct,
          mute: confirmedGlobal.mute,
          ramp_ms: confirmedGlobal.ramp_ms,
        };
      }
      store.setState(patch);
    },
  });

  // Mount the same reusable component once per motor (1–3 / slots 0–2).
  // The fake documents used by the bootstrap tests have no template, so this
  // is optional there.
  if (typeof doc.getElementById === 'function') {
    const container = doc.getElementById('motor-panels');
    const template = doc.getElementById('motor-panel-template');
    if (container && template && template.content) {
      panels = mountMotorPanels({
        doc,
        container,
        template,
        store,
        onUpdate: (motorIndex, update) => {
          coalescer.queue(motorIndex, update);
        },
      });
      panel = panels[0] ?? null;
    }
  }

  if (typeof doc.getElementById === 'function') {
    globalPanel = mountGlobalControls({
      doc,
      store,
      onGlobalChange: (nextGlobal) => handleGlobalChange(nextGlobal),
      onAllStop: (rampMs) => handleAllStop(rampMs),
      onRestartLive: (rampMs) => handleRestartLive(rampMs),
      onMotorUpdate: (motorIndex, update) => {
        coalescer.queue(motorIndex, update);
      },
    });
    sequenceEditor = mountSequenceEditor({
      doc,
      store,
      onUpload: () => {
        handleSequenceUpload();
      },
      onCancelUpload: () => {
        handleCancelUpload();
      },
      onPlay: () => {
        handleSequencePlayback(OPCODE.SEQ_START);
      },
      onStop: () => {
        handleSequencePlayback(OPCODE.SEQ_STOP);
      },
      onQuickPattern: (request) => handleQuickPattern(request),
      onStopPattern: () => handlePatternStop(),
    });
    presetPanel = mountPresetPanel({
      doc,
      store,
      onSave: (name) => handlePresetSave(name),
      onLoad: (name) => handlePresetLoad(name),
      onDelete: (name) => handlePresetDelete(name),
      onSetAutoplay: (enabled, name) => handlePresetAutoplay(enabled, name),
      onRefresh: () => handlePresetRefresh(),
      isEditorDirty: () => hasUnsavedSequenceEdits(),
    });
  }

  async function refreshDeviceStatus({
    silent = false,
    forceGlobalSync = false,
  } = {}) {
    const current = session;
    if (!current || !current.connected) return null;
    try {
      const response = await current.transport.sendCommand(OPCODE.GET_STATUS);
      if (session !== current) return null;
      applyDeviceStatus(response.value, { forceGlobalSync, skipPatternRefresh: true });
      return response.value;
    } catch (error) {
      if (!silent && session === current) {
        store.setState({ error: describeError(error) });
      }
      return null;
    }
  }

  async function probePatternSupport(current) {
    try {
      const response = await current.transport.sendCommand(OPCODE.GET_PATTERN);
      if (session !== current || !current.connected) return null;
      store.setState({
        patternSupport: 'supported',
        patternProbeError: null,
        patternStatus: response.value,
        patternNotice: '',
      });
      return response.value;
    } catch (error) {
      if (session !== current || !current.connected) return null;
      if (error && error.kind === 'disconnected') return null;
      if (
        error &&
        (error.code === ERR_UNKNOWN_OPCODE || error.code === ERR_NOT_READY)
      ) {
        store.setState({
          patternSupport: 'unsupported',
          patternProbeError: null,
          patternStatus: createInactivePatternStatus(
            store.getState().status?.mode ?? MODE.IDLE,
          ),
          patternNotice: '',
        });
        return null;
      }
      const described = describeError(error);
      store.setState({
        patternSupport: 'error',
        patternProbeError: described,
        patternStatus: createInactivePatternStatus(
          store.getState().status?.mode ?? MODE.IDLE,
        ),
        patternNotice: `Firmware pattern support probe failed: ${described.message}`,
        error: described,
      });
      return null;
    }
  }

  async function probeRandomPatternSupport(current) {
    try {
      const response = await current.transport.sendCommand(OPCODE.GET_FEATURES);
      if (session !== current || !current.connected) return null;
      const supported = randomPatternSupportedFromFeatures(response.value);
      store.setState({
        randomPatternSupported: supported,
        randomPatternProbePending: false,
      });
      return supported;
    } catch (error) {
      if (session !== current || !current.connected) return null;
      if (error && error.kind === 'disconnected') return null;
      // Older firmware returns ERR_UNKNOWN_OPCODE; timeouts/errors during the
      // stateless feature probe mean Random Sequence is unavailable, without
      // breaking the other controls or the nine sequence/firmware quick presets.
      store.setState({
        randomPatternSupported: false,
        randomPatternProbePending: false,
      });
      return false;
    }
  }

  function schedulePatternRefreshFromNotification() {
    if (patternNotificationRefreshRunning) {
      patternNotificationRefreshQueued = true;
      return;
    }
    const current = session;
    if (!current || !current.connected) return;
    patternNotificationRefreshRunning = true;
    Promise.resolve()
      .then(async () => {
        do {
          patternNotificationRefreshQueued = false;
          if (session !== current || !current.connected) break;
          if (store.getState().patternBusy) break;
          try {
            const response = await current.transport.sendCommand(
              OPCODE.GET_PATTERN,
            );
            if (session !== current || !current.connected) break;
            const nextStatus = response.value;
            const currentMode = store.getState().status?.mode ?? MODE.IDLE;
            if (nextStatus.active === 1 && currentMode !== MODE.LIVE) {
              store.setState({
                patternStatus: createInactivePatternStatus(currentMode),
              });
            } else {
              store.setState({ patternStatus: nextStatus });
            }
          } catch (error) {
            if (session !== current) break;
            if (
              error &&
              (error.code === ERR_UNKNOWN_OPCODE ||
                error.code === ERR_NOT_READY)
            ) {
              store.setState({
                patternSupport: 'unsupported',
                patternStatus: createInactivePatternStatus(
                  store.getState().status?.mode ?? MODE.IDLE,
                ),
              });
            } else {
              const described = describeError(error);
              store.setState({
                patternStatus: createInactivePatternStatus(
                  store.getState().status?.mode ?? MODE.IDLE,
                ),
                error: described,
                patternNotice: `Could not refresh firmware pattern state: ${described.message} — the pattern is not confirmed active.`,
              });
            }
            break;
          }
        } while (patternNotificationRefreshQueued);
      })
      .catch(() => {})
      .finally(() => {
        patternNotificationRefreshRunning = false;
        if (patternNotificationRefreshQueued) {
          schedulePatternRefreshFromNotification();
        }
      });
  }

  function patternDisconnectedMessage(name, phase) {
    if (phase === 'set') {
      return `Firmware pattern “${name}” was not confirmed running because the Bluetooth link disconnected during SET_PATTERN.`;
    }
    if (phase === 'pattern') {
      return `SET_PATTERN for “${name}” was acknowledged, but the link disconnected before GET_PATTERN could verify it — the pattern is not confirmed running (live lease silence applies on link loss).`;
    }
    if (phase === 'status') {
      return `SET_PATTERN for “${name}” was acknowledged, but the link disconnected before device status could be refreshed — the pattern is not confirmed running (live lease silence applies on link loss).`;
    }
    return `The Bluetooth link disconnected before “${name}” could be confirmed; live output ramps to silence on link loss.`;
  }

  async function handleFirmwarePattern(request = {}) {
    const state = store.getState();
    const id = request.id || '';
    const name = request.name || 'quick pattern';
    if (
      uploadToken ||
      state.patternBusy ||
      (state.presetLibrary &&
        (state.presetLibrary.busy || state.presetLibrary.loading))
    ) {
      return { ok: false, reason: 'busy' };
    }
    const current = session;
    if (!current || !current.connected) {
      return { ok: false, reason: 'disconnected' };
    }
    if (!state.deviceInfo || !state.status) {
      return { ok: false, reason: 'not-ready' };
    }
    const isRandomRequest =
      id === RANDOM_SEQUENCE_PATTERN_ID ||
      request.randomPattern === true ||
      (request.params &&
        typeof request.params === 'object' &&
        request.params.kind === PATTERN_KIND.RANDOM);
    if (isRandomRequest) {
      if (state.randomPatternProbePending) {
        return { ok: false, reason: 'random-probe-pending' };
      }
      if (!state.randomPatternSupported) {
        return { ok: false, reason: 'random-unsupported' };
      }
    }
    if (state.patternSupport !== 'supported') {
      if (state.patternSupport === 'unknown') {
        return { ok: false, reason: 'pattern-probe-pending' };
      }
      if (state.patternSupport === 'error') {
        return { ok: false, reason: 'pattern-probe-failed' };
      }
      return { ok: false, reason: 'unsupported' };
    }
    let params;
    try {
      const info = state.deviceInfo;
      const raw =
        request.params ??
        (isRandomRequest
          ? resolveRandomSequenceParams({
              deviceInfo: info,
              status: state.status,
              override: state.quickPatternConfigs?.[id],
            })
          : resolveQuickPatternFirmwareParams(id, {
              deviceInfo: info,
              status: state.status,
              override: state.quickPatternConfigs?.[id],
            }));
      params = normalizeFirmwarePatternEdit(raw, { deviceInfo: info });
    } catch (error) {
      const described = describeError(error);
      const message = `Firmware pattern “${name}” was not sent: ${
        error && error.message ? error.message : described.message
      }`;
      store.setState({
        error: described,
        patternNotice: message,
        patternBusy: false,
      });
      return { ok: false, error, message };
    }

    store.setState({
      patternBusy: true,
      error: null,
      patternNotice: `Sending SET_PATTERN for “${name}”…`,
    });
    let phase = 'set';
    try {
      await current.transport.sendCommand(OPCODE.SET_PATTERN, { params });
      if (session !== current || !current.connected) {
        throw sequenceDisconnectedError(OPCODE.SET_PATTERN);
      }
      phase = 'pattern';
      const patternResponse = await current.transport.sendCommand(
        OPCODE.GET_PATTERN,
      );
      if (session !== current || !current.connected) {
        throw sequenceDisconnectedError(OPCODE.GET_PATTERN);
      }
      phase = 'status';
      const statusResponse = await current.transport.sendCommand(
        OPCODE.GET_STATUS,
      );
      if (session !== current || !current.connected) {
        throw sequenceDisconnectedError(OPCODE.GET_STATUS);
      }
      const reportedStatus = statusResponse.value;
      const reportedPattern =
        reportedStatus.mode === MODE.LIVE
          ? patternResponse.value
          : patternResponse.value.active === 1
            ? createInactivePatternStatus(reportedStatus.mode)
            : patternResponse.value;
      store.setState({ patternStatus: reportedPattern });
      applyDeviceStatus(reportedStatus, {
        skipPatternRefresh: true,
      });
      const confirmed =
        reportedPattern.active === 1 && reportedStatus.mode === MODE.LIVE;
      if (confirmed) {
        const message = `Firmware pattern “${name}” active — runs while connected (live lease); Stop pattern sends PATTERN_OFF.`;
        store.setState({
          patternBusy: false,
          patternNotice: '',
          error: null,
        });
        return {
          ok: true,
          confirmed: true,
          message,
          patternStatus: reportedPattern,
          status: reportedStatus,
        };
      }
      const message =
        reportedPattern.active === 1
          ? `SET_PATTERN for “${name}” was acknowledged and GET_PATTERN reports active, but GET_STATUS reports ${modeName(reportedStatus.mode)} — not confirmed running as a live pattern.`
          : `SET_PATTERN for “${name}” was acknowledged, but GET_PATTERN reports inactive — the pattern is not confirmed running.`;
      store.setState({
        patternBusy: false,
        patternNotice: message,
        error: describeError(new Error(message)),
      });
      return {
        ok: false,
        confirmed: false,
        message,
        patternStatus: reportedPattern,
        status: reportedStatus,
      };
    } catch (error) {
      if (session !== current || store.getState().connection !== 'connected') {
        const message = patternDisconnectedMessage(name, phase);
        if (store.getState().connection === 'connected') {
          store.setState({
            patternBusy: false,
            patternStatus: createInactivePatternStatus(
              store.getState().status?.mode ?? MODE.IDLE,
            ),
            patternNotice: message,
            error: describeError(error),
          });
        }
        return { ok: false, reason: 'disconnected', message };
      }
      const described = describeError(error);
      let message;
      if (phase === 'set') {
        if (error && typeof error.code === 'number') {
          message = `Firmware pattern “${name}” was rejected or failed in SET_PATTERN (${error.codeName ?? errorCodeName(error.code)}): the pattern is not confirmed running.`;
        } else {
          message = `Firmware pattern “${name}” failed during SET_PATTERN (${
            error && error.kind ? error.kind : 'error'
          }): the pattern is not confirmed running.`;
        }
      } else if (phase === 'pattern') {
        message = `SET_PATTERN for “${name}” was acknowledged, but GET_PATTERN failed — the pattern is not confirmed running.`;
      } else {
        message = `SET_PATTERN for “${name}” was acknowledged, but the device status refresh failed — the pattern is not confirmed running.`;
      }
      const patch = {
        patternBusy: false,
        patternNotice: message,
        error: described,
      };
      if (phase !== 'set') {
        // SET_PATTERN was acknowledged, so any previously displayed pattern is stale.
        patch.patternStatus = createInactivePatternStatus(
          store.getState().status?.mode ?? MODE.IDLE,
        );
      }
      store.setState(patch);
      return { ok: false, error, message };
    } finally {
      if (store.getState().patternBusy) {
        store.setState({ patternBusy: false });
      }
    }
  }

  async function handlePatternStop() {
    const state = store.getState();
    if (state.patternBusy) return false;
    const current = session;
    if (!current || !current.connected) return false;
    if (state.patternSupport !== 'supported') return false;
    if (!state.patternStatus || state.patternStatus.active !== 1) return false;
    const rampRaw = state.patternStatus.params?.ramp_ms ?? 50;
    const ramp_ms = Math.max(RAMP_MIN_MS, rampRaw);
    store.setState({
      patternBusy: true,
      error: null,
      patternNotice: 'Sending PATTERN_OFF…',
    });
    let phase = 'off';
    try {
      await current.transport.sendCommand(OPCODE.PATTERN_OFF, { ramp_ms });
      if (session !== current || !current.connected) {
        throw sequenceDisconnectedError(OPCODE.PATTERN_OFF);
      }
      phase = 'pattern';
      const patternResponse = await current.transport.sendCommand(
        OPCODE.GET_PATTERN,
      );
      if (session !== current || !current.connected) {
        throw sequenceDisconnectedError(OPCODE.GET_PATTERN);
      }
      phase = 'status';
      const statusResponse = await current.transport.sendCommand(
        OPCODE.GET_STATUS,
      );
      if (session !== current || !current.connected) {
        throw sequenceDisconnectedError(OPCODE.GET_STATUS);
      }
      const reportedStatus = statusResponse.value;
      const reportedPattern =
        reportedStatus.mode === MODE.LIVE
          ? patternResponse.value
          : patternResponse.value.active === 1
            ? createInactivePatternStatus(reportedStatus.mode)
            : patternResponse.value;
      store.setState({ patternStatus: reportedPattern });
      applyDeviceStatus(reportedStatus, { skipPatternRefresh: true });
      const stopped = reportedPattern.active === 0;
      const message = stopped
        ? `Pattern stopped — PATTERN_OFF acknowledged (${ramp_ms} ms ramp) and GET_PATTERN reports inactive. Sequence editor steps are unchanged.`
        : 'PATTERN_OFF was acknowledged, but GET_PATTERN still reports the firmware pattern active — not confirmed stopped.';
      store.setState({
        patternBusy: false,
        patternNotice: message,
        error: stopped ? null : describeError(new Error(message)),
      });
      return stopped;
    } catch (error) {
      if (session !== current || store.getState().connection !== 'connected') {
        const message =
          phase === 'off'
            ? 'PATTERN_OFF was interrupted by a Bluetooth disconnect — the stop is not confirmed; reconnect and re-read GET_PATTERN.'
            : 'PATTERN_OFF was acknowledged, but the link disconnected before the stop could be confirmed — reconnect and re-read GET_PATTERN.';
        if (store.getState().connection === 'connected') {
          store.setState({
            patternBusy: false,
            patternStatus: createInactivePatternStatus(
              store.getState().status?.mode ?? MODE.IDLE,
            ),
            patternNotice: message,
            error: describeError(error),
          });
        }
        return false;
      }
      const described = describeError(error);
      let message;
      if (phase === 'off') {
        message =
          error && typeof error.code === 'number'
            ? `PATTERN_OFF was rejected or failed (${error.codeName ?? errorCodeName(error.code)}); the pattern may still be active.`
            : `PATTERN_OFF failed (${error && error.kind ? error.kind : 'error'}); the pattern may still be active.`;
      } else if (phase === 'pattern') {
        message =
          'PATTERN_OFF was acknowledged, but GET_PATTERN failed — the pattern stop is not confirmed.';
      } else {
        message =
          'PATTERN_OFF was acknowledged, but the device status refresh failed — the pattern stop is not confirmed.';
      }
      const patch = {
        patternBusy: false,
        patternNotice: message,
        error: described,
      };
      if (phase !== 'off') {
        // PATTERN_OFF was acknowledged; do not keep showing the stale active pattern.
        patch.patternStatus = createInactivePatternStatus(
          store.getState().status?.mode ?? MODE.IDLE,
        );
      }
      store.setState(patch);
      return false;
    } finally {
      if (store.getState().patternBusy) {
        store.setState({ patternBusy: false });
      }
    }
  }

  function handleGlobalChange(nextGlobal) {
    const current = session;
    if (!current || !current.connected) return false;
    const state = store.getState();
    if (!state.deviceInfo || !state.status) return false;
    const limits = controlLimitsFromInfo(state.deviceInfo);
    const normalized = normalizeGlobalControls(nextGlobal, limits);
    globalCoalescer.queue({ global: normalized });
    return true;
  }

  async function handleAllStop(rampMs) {
    const current = session;
    if (!current || !current.connected) return false;
    const state = store.getState();
    if (!state.deviceInfo || !state.status) return false;
    const limits = controlLimitsFromInfo(state.deviceInfo);
    const ramp =
      rampMs === undefined
        ? normalizeGlobalControls(state.global, limits).ramp_ms
        : rampMs;
    // Cancel queued live updates so nothing stale is sent after the stop.
    globalCoalescer.cancelAll();
    coalescer.cancelAll();
    stopEpoch += 1;
    try {
      const command = buildAllStopCommand(ramp, limits);
      await current.transport.sendCommand(command.opcode, command.args);
      if (session !== current) return false;
      if (store.getState().error) store.setState({ error: null });
      const confirmedStatus = await refreshDeviceStatus({ silent: true });
      if (session !== current) return false;
      const stopped =
        confirmedStatus &&
        (confirmedStatus.mode === MODE.STOPPED ||
          (confirmedStatus.flags & STATUS_FLAG.RUN_LATCH) === 0);
      store.setState({
        globalNotice: confirmedStatus
          ? stopped
            ? `All-stop acknowledged by the device (${command.args.ramp_ms} ms ramp); refreshed status reports STOPPED / run latch off. Output stays latched stopped until an explicit restart or sequence start.`
            : `All-stop acknowledged by the device (${command.args.ramp_ms} ms ramp), but refreshed status did not report STOPPED; re-read device status before assuming output is silent.`
          : `All-stop acknowledged by the device (${command.args.ramp_ms} ms ramp), but the status refresh failed; re-read device status before assuming output is silent.`,
      });
      return true;
    } catch (error) {
      if (session !== current) return false;
      store.setState({ error: describeError(error), globalNotice: '' });
      if (
        session &&
        session.connected &&
        error &&
        error.kind !== 'disconnected'
      ) {
        await refreshDeviceStatus({ silent: true });
      }
      return false;
    }
  }

  async function handleRestartLive(rampMs) {
    const current = session;
    if (!current || !current.connected) return false;
    const state = store.getState();
    if (!state.deviceInfo || !state.status) return false;
    const limits = controlLimitsFromInfo(state.deviceInfo);
    const ramp =
      rampMs === undefined
        ? normalizeGlobalControls(state.global, limits).ramp_ms
        : rampMs;
    try {
      const command = buildRestartLiveCommand(ramp, limits);
      await current.transport.sendCommand(command.opcode, command.args);
      if (session !== current) return false;
      if (store.getState().error) store.setState({ error: null });
      const confirmedStatus = await refreshDeviceStatus({ silent: true });
      if (session !== current) return false;
      const live =
        confirmedStatus &&
        confirmedStatus.mode === MODE.LIVE &&
        (confirmedStatus.flags & STATUS_FLAG.RUN_LATCH) !== 0;
      store.setState({
        globalNotice: confirmedStatus
          ? live
            ? `Restart acknowledged by the device (${command.args.ramp_ms} ms ramp); refreshed status reports LIVE with run latch on.`
            : 'Restart acknowledged by the device, but refreshed status did not report LIVE; re-read device status before assuming output resumed.'
          : `Restart acknowledged by the device (${command.args.ramp_ms} ms ramp), but the status refresh failed; re-read device status before assuming output resumed.`,
      });
      if (
        session === current &&
        current.connected &&
        store.getState().patternSupport === 'supported' &&
        store.getState().patternStatus?.active === 1 &&
        !store.getState().patternBusy
      ) {
        schedulePatternRefreshFromNotification();
      }
      return true;
    } catch (error) {
      if (session !== current) return false;
      store.setState({ error: describeError(error), globalNotice: '' });
      if (
        session &&
        session.connected &&
        error &&
        error.kind !== 'disconnected'
      ) {
        await refreshDeviceStatus({ silent: true });
      }
      return false;
    }
  }

  function sequenceDisconnectedError(opcode) {
    return new BleTransportError(
      'disconnected',
      'The Bluetooth link is disconnected.',
      { opcode },
    );
  }

  async function runSequenceUploadFlow(sequence, options = {}) {
    const {
      startAfterCommit = false,
      patternName = '',
      patternId = '',
    } = options;
    if (uploadToken) return { ok: false, reason: 'busy' };
    const current = session;
    if (!current || !current.connected) {
      return { ok: false, reason: 'disconnected' };
    }
    const state = store.getState();
    if (!state.deviceInfo || !state.status) {
      return { ok: false, reason: 'not-ready' };
    }
    if (!startAfterCommit && state.status.mode === MODE.SEQUENCE) {
      return { ok: false, reason: 'playing' };
    }
    const limits = sequenceLimitsFromInfo(state.deviceInfo);
    const uploadedSequence = cloneSequence(sequence);
    const quickOneShot =
      startAfterCommit && uploadedSequence.loop_mode === LOOP_MODE.ONCE;
    const token = {
      aborted: false,
      phase: 'prepare',
      startAfterCommit,
      patternName,
      patternId,
      quickOneShot,
      stoppedPlaying: false,
    };
    uploadToken = token;
    activeQuickOneShot = null;
    const totalSteps = Array.isArray(uploadedSequence.steps)
      ? uploadedSequence.steps.length
      : 0;
    const quickLabel = `Quick pattern “${patternName || 'quick pattern'}”`;
    const quickNoun = quickOneShot ? 'one-shot' : 'loop';
    store.setState({
      sequenceUpload: createIdleUploadState({
        active: true,
        phase: 'prepare',
        totalSteps,
      }),
      error: null,
    });
    try {
      // SEQ_COMMIT is rejected while the device is in SEQUENCE mode, so a
      // confirmed quick-pattern start over a playing sequence stops it first
      // and waits for a device status readback before staging the new loop.
      if (startAfterCommit && store.getState().status?.mode === MODE.SEQUENCE) {
        token.phase = 'stop';
        store.setState({
          sequenceUpload: {
            ...createIdleUploadState(),
            active: true,
            phase: 'stop',
            totalSteps,
          },
        });
        await current.transport.sendCommand(OPCODE.SEQ_STOP);
        if (session !== current || !current.connected) {
          throw sequenceDisconnectedError(OPCODE.SEQ_STOP);
        }
        token.stoppedPlaying = true;
        const stoppedStatus = await refreshDeviceStatus();
        if (session !== current || !current.connected) {
          throw sequenceDisconnectedError(OPCODE.GET_STATUS);
        }
        if (!stoppedStatus) {
          throw new Error(
            'The quick pattern was not uploaded because device status could not be read after stopping the playing sequence.',
          );
        }
        token.phase = 'prepare';
        store.setState({
          sequenceUpload: {
            ...createIdleUploadState(),
            active: true,
            phase: 'prepare',
            totalSteps,
          },
        });
      }

      const result = await uploadSequenceToDevice(uploadedSequence, {
        limits,
        signal: token,
        sendCommand: async (opcode, args) => {
          const activeSession = session;
          if (!activeSession || !activeSession.connected) {
            throw sequenceDisconnectedError(opcode);
          }
          return activeSession.transport.sendCommand(opcode, args);
        },
        onProgress: (progress) => {
          if (uploadToken !== token) return;
          token.phase = progress.phase;
          store.setState({
            sequenceUpload: {
              ...createIdleUploadState(),
              ...progress,
              cancelRequested: token.aborted,
              message: '',
            },
          });
        },
      });
      if (uploadToken !== token) return { ok: false, reason: 'stale' };
      if (session !== current || !current.connected) {
        throw sequenceDisconnectedError(OPCODE.SEQ_COMMIT);
      }
      sequenceBaseline = sequenceFingerprint(uploadedSequence);
      const loopLabel =
        LOOP_MODE_LABELS[result.loop_mode] ?? String(result.loop_mode);

      if (!startAfterCommit) {
        const successMessage = `Uploaded and committed ${result.stepCount} step(s) (${loopLabel}) on the device. The previous active sequence is replaced atomically.`;
        token.phase = 'committed';
        store.setState({
          sequenceUpload: {
            ...createIdleUploadState({ message: successMessage }),
            active: true,
            phase: 'committed',
          },
          error: null,
        });
        const confirmedStatus = await refreshDeviceStatus();
        if (uploadToken !== token) return { ok: false, reason: 'stale' };
        if (session !== current || !current.connected) {
          throw sequenceDisconnectedError(OPCODE.GET_STATUS);
        }
        uploadToken = null;
        store.setState({
          sequenceUpload: createIdleUploadState({ message: successMessage }),
        });
        return { ok: true, confirmedStatus, result };
      }

      // The quick-pattern flow only sends SEQ_START after the SEQ_COMMIT ACK
      // resolved, and only reports running state after the follow-up GET_STATUS.
      token.phase = 'start';
      store.setState({
        sequenceUpload: {
          ...createIdleUploadState(),
          active: true,
          phase: 'start',
          totalSteps: result.stepCount,
          totalCommands: result.commandsSent,
          completedCommands: result.commandsSent,
          appendedSteps: result.appendedSteps,
        },
        error: null,
      });
      await current.transport.sendCommand(OPCODE.SEQ_START);
      if (session !== current || !current.connected) {
        throw sequenceDisconnectedError(OPCODE.SEQ_START);
      }
      token.phase = 'started';
      if (store.getState().globalNotice) store.setState({ globalNotice: '' });
      const confirmedStatus = await refreshDeviceStatus();
      if (uploadToken !== token) return { ok: false, reason: 'stale' };
      if (session !== current || !current.connected) {
        throw sequenceDisconnectedError(OPCODE.GET_STATUS);
      }
      const playing = Boolean(
        confirmedStatus &&
          confirmedStatus.mode === MODE.SEQUENCE &&
          confirmedStatus.seq_step_count >= 1,
      );
      const oneShotCompleted = Boolean(
        quickOneShot &&
          !playing &&
          confirmedStatus &&
          confirmedStatus.seq_loop_mode === LOOP_MODE.ONCE &&
          confirmedStatus.seq_step_count >= 1,
      );
      let message;
      if (playing && quickOneShot) {
        message = `${quickLabel} one-shot is running: uploaded and committed ${result.stepCount} step(s) (${loopLabel}) and started the one-shot. Refreshed device status reports SEQUENCE mode; it stops automatically when the ONCE step ends (Stop sequence can end it early).`;
      } else if (playing) {
        message = `${quickLabel} is running: uploaded and committed ${result.stepCount} step(s) (${loopLabel}) and started the loop. Refreshed device status reports SEQUENCE mode; stop it with Stop sequence.`;
      } else if (oneShotCompleted) {
        message = `${quickLabel} one-shot completed: uploaded and committed ${result.stepCount} step(s) (${loopLabel}) and SEQ_START was acknowledged; refreshed device status reports ${modeName(confirmedStatus.mode)}, so the one-shot ended automatically after the ONCE step.`;
      } else {
        message = `${quickLabel} was uploaded and committed (${result.stepCount} step(s), ${loopLabel}) and SEQ_START was acknowledged, but refreshed device status did not report SEQUENCE mode — the ${quickNoun} is not confirmed running.`;
      }
      const mismatchError =
        !playing && !oneShotCompleted && confirmedStatus
          ? describeError(
              new Error(
                `${quickLabel} did not report SEQUENCE mode after SEQ_START; the ${quickNoun} is not confirmed running.`,
              ),
            )
          : store.getState().error;
      if (quickOneShot && playing) {
        activeQuickOneShot = { name: patternName || 'quick pattern' };
      } else {
        activeQuickOneShot = null;
      }
      store.setState({
        sequenceUpload: createIdleUploadState({ message }),
        error: mismatchError ?? null,
      });
      uploadToken = null;
      return {
        ok: true,
        confirmedStatus,
        result,
        playing,
        oneShotCompleted,
      };
    } catch (error) {
      if (uploadToken !== token) return { ok: false, reason: 'stale' };
      uploadToken = null;
      if (error instanceof SequenceUploadCancelledError) {
        store.setState({
          sequenceUpload: createIdleUploadState({
            message: startAfterCommit
              ? `${quickLabel} upload cancelled before commit — the previous active sequence on the device is unchanged; the new ${quickNoun} is not running.${
                  token.stoppedPlaying
                    ? ' The previously playing sequence was stopped before upload.'
                    : ''
                }`
              : 'Upload cancelled before commit — the previous active sequence on the device is unchanged.',
          }),
          error: null,
        });
        await refreshDeviceStatus({ silent: true });
      } else if (error instanceof SequenceValidationError) {
        store.setState({
          sequenceUpload: createIdleUploadState({
            message: startAfterCommit
              ? `${quickLabel} was not started — sequence validation failed; nothing was sent to the device.`
              : 'Upload not started — sequence validation failed; nothing was sent to the device.',
          }),
          error: describeError(error),
        });
      } else {
        let message;
        if (startAfterCommit) {
          if (token.phase === 'stop') {
            message = `${quickLabel} could not stop the currently playing sequence; nothing was uploaded and the new ${quickNoun} is not running.`;
          } else if (token.phase === 'commit') {
            message = `${quickLabel} upload failed during atomic commit — the commit result is unconfirmed and the ${quickNoun} is not confirmed running.`;
          } else if (token.phase === 'start') {
            message = `${quickLabel} was uploaded and committed, but SEQ_START failed — the ${quickNoun} is not confirmed running.`;
          } else if (token.phase === 'started') {
            message = `${quickLabel} was uploaded, committed and SEQ_START was acknowledged, but device status refresh was interrupted — the ${quickNoun} is not confirmed running.`;
          } else {
            message = `${quickLabel} upload failed before commit — the previous active sequence on the device is unchanged; the new ${quickNoun} is not running.${
              token.stoppedPlaying
                ? ' The previously playing sequence was stopped before upload.'
                : ''
            }`;
          }
        } else if (token.phase === 'commit') {
          message =
            'Upload failed during atomic commit — the commit result is unconfirmed; the new sequence may or may not be active. Re-check device status.';
        } else if (token.phase === 'committed') {
          message =
            'Upload was committed on the device, but refreshing device status was interrupted — re-check device status before assuming playback state.';
        } else {
          message =
            'Upload failed before commit — the previous active sequence on the device is unchanged.';
        }
        store.setState({
          sequenceUpload: createIdleUploadState({ message }),
          error: describeError(error),
        });
        if (
          session &&
          session.connected &&
          error &&
          error.kind !== 'disconnected'
        ) {
          await refreshDeviceStatus({ silent: true });
        }
      }
      return { ok: false };
    }
  }

  async function handleSequenceUpload() {
    const state = store.getState();
    return runSequenceUploadFlow(state.sequence, { startAfterCommit: false });
  }

  async function handleQuickPattern(request = {}) {
    if (request.firmwarePattern) {
      return handleFirmwarePattern(request);
    }
    const state = store.getState();
    if (state.presetLibrary && (state.presetLibrary.busy || state.presetLibrary.loading)) {
      return { ok: false, reason: 'busy' };
    }
    const sequence = request.sequence ?? state.sequence;
    return runSequenceUploadFlow(sequence, {
      startAfterCommit: true,
      patternName: request.name || '',
      patternId: request.id || '',
    });
  }

  function handleCancelUpload() {
    if (!uploadToken) return;
    const upload = store.getState().sequenceUpload;
    if (
      upload &&
      (upload.phase === 'commit' ||
        upload.phase === 'start' ||
        upload.phase === 'committed')
    ) {
      return;
    }
    uploadToken.aborted = true;
    store.setState({
      sequenceUpload: {
        ...createIdleUploadState(),
        ...upload,
        cancelRequested: true,
      },
    });
  }

  async function handleSequencePlayback(opcode) {
    const current = session;
    if (!current || !current.connected) return;
    if (uploadToken) return;
    try {
      await current.transport.sendCommand(opcode);
      if (session !== current) return;
      if (opcode === OPCODE.SEQ_START && store.getState().globalNotice) {
        store.setState({ globalNotice: '' });
      }
      if (store.getState().error) store.setState({ error: null });
      await refreshDeviceStatus();
    } catch (error) {
      if (session !== current) return;
      store.setState({ error: describeError(error) });
      if (session && session.connected && error && error.kind !== 'disconnected') {
        await refreshDeviceStatus({ silent: true });
      }
    }
  }

  function currentPresetView() {
    return buildPresetLibraryViewModel(store.getState(), {
      editorDirty: hasUnsavedSequenceEdits(),
    });
  }

  function presetSessionForMutation() {
    const current = session;
    if (!current || !current.connected) return null;
    const state = store.getState();
    const lib = state.presetLibrary;
    if (lib.loading || lib.busy) return null;
    if (state.sequenceUpload && state.sequenceUpload.active) return null;
    return current;
  }

  function beginPresetAction(current, busy, busyName, message) {
    if (session !== current) return false;
    const lib = store.getState().presetLibrary;
    store.setState({
      presetLibrary: {
        ...createInitialPresetLibraryState(),
        ...lib,
        names: Array.isArray(lib.names) ? [...lib.names] : [],
        loading: false,
        busy,
        busyName: busyName || '',
        message: message || '',
        error: null,
      },
      error: null,
    });
    return true;
  }

  function failPresetAction(current, error, context, message) {
    if (session !== current) return;
    const described = describePresetOperationError(error, context);
    const lib = store.getState().presetLibrary;
    store.setState({
      presetLibrary: {
        ...createInitialPresetLibraryState(),
        ...lib,
        names: Array.isArray(lib.names) ? [...lib.names] : [],
        loading: false,
        busy: null,
        busyName: '',
        message: message || '',
        error: described,
      },
      error: described,
    });
  }

  function markPresetListUnavailable(current, error, context, message) {
    if (session !== current) return;
    const described = describePresetOperationError(error, context);
    store.setState({
      presetLibrary: createInitialPresetLibraryState({
        loaded: false,
        names: [],
        message: message || '',
        error: described,
      }),
      error: described,
    });
  }

  function notePresetInterruptedAfterSessionEnded(current, error, context, message) {
    if (session === current) return false;
    // A disconnect while a preset command was in flight clears the session in
    // onDisconnected first; still surface the interrupted operation clearly
    // while disconnected (never re-display a cached list).
    if (session === null && store.getState().connection !== 'connected') {
      const described = describePresetOperationError(error, context);
      store.setState({
        presetLibrary: createInitialPresetLibraryState({
          loaded: false,
          names: [],
          message,
          error: described,
        }),
        error: described,
      });
      return true;
    }
    return false;
  }

  function presetReadbackDisconnected(current, error, context, message) {
    return notePresetInterruptedAfterSessionEnded(current, error, context, message);
  }

  function presetLinkDisconnectedError() {
    return new BleTransportError(
      'disconnected',
      'The Bluetooth link is disconnected.',
    );
  }

  async function readPresetListFor(current) {
    if (session !== current || !current.connected) {
      throw new BleTransportError(
        'disconnected',
        'The Bluetooth link is disconnected.',
      );
    }
    return listPresetsFromDevice((opcode, args) => {
      if (session !== current || !current.connected) {
        return Promise.reject(
          new BleTransportError(
            'disconnected',
            'The Bluetooth link is disconnected.',
            { opcode },
          ),
        );
      }
      return current.transport.sendCommand(opcode, args);
    });
  }

  async function refreshPresetListForSession(current, { userInitiated = false } = {}) {
    if (session !== current || !current.connected) return false;
    const lib = store.getState().presetLibrary;
    store.setState({
      presetLibrary: {
        ...createInitialPresetLibraryState(),
        ...lib,
        names: Array.isArray(lib.names) ? [...lib.names] : [],
        loading: true,
        error: null,
        message: userInitiated ? 'Reading preset list from the device…' : '',
      },
    });
    try {
      const list = await readPresetListFor(current);
      if (session !== current || !current.connected) return false;
      store.setState({
        presetLibrary: presetLibraryStateFromList(list, {
          message: userInitiated
            ? `Preset list refreshed from the device (${list.names.length} preset(s)).`
            : '',
        }),
        error: null,
      });
      return true;
    } catch (error) {
      if (session !== current || !current.connected) return false;
      const described = describePresetOperationError(
        error,
        'Could not read the preset list from the device; the local preset list was cleared.',
      );
      store.setState({
        presetLibrary: createInitialPresetLibraryState({
          loaded: false,
          names: [],
          error: described,
        }),
        error: described,
      });
      return false;
    }
  }

  async function handlePresetRefresh() {
    const current = presetSessionForMutation();
    if (!current) return false;
    return refreshPresetListForSession(current, { userInitiated: true });
  }

  async function handlePresetSave(rawName) {
    const current = presetSessionForMutation();
    if (!current) return false;
    const view = currentPresetView();
    const evaluation = evaluatePresetSave(view, rawName);
    if (!evaluation.canSubmit) return false;
    const name = evaluation.name;
    if (
      !beginPresetAction(
        current,
        'save',
        name,
        `Saving preset “${name}” to device NVS; waiting for the device ACK…`,
      )
    ) {
      return false;
    }
    try {
      await savePresetOnDevice(name, {
        sendCommand: (opcode, args) => {
          if (session !== current || !current.connected) {
            return Promise.reject(
              new BleTransportError(
                'disconnected',
                'The Bluetooth link is disconnected.',
                { opcode },
              ),
            );
          }
          return current.transport.sendCommand(opcode, args);
        },
        limits: view.limits,
      });
      if (session !== current || !current.connected) {
        presetReadbackDisconnected(
          current,
          presetLinkDisconnectedError(),
          `Save preset “${name}” was acknowledged by the device, but the Bluetooth link disconnected before the preset list was read back. The preset list is not updated; reconnect and refresh.`,
          'Preset save acknowledged, but list readback interrupted; preset list cleared on disconnect.',
        );
        return false;
      }
      beginPresetAction(
        current,
        'save',
        name,
        `Preset “${name}” acknowledged by the device. Reading the preset list back…`,
      );
      let list;
      try {
        list = await readPresetListFor(current);
      } catch (listError) {
        if (session !== current) {
          presetReadbackDisconnected(
            current,
            listError,
            `Save preset “${name}” was acknowledged by the device, but the preset list readback was interrupted by the Bluetooth disconnect. The preset list is not updated; reconnect and refresh.`,
            'Preset save acknowledged, but list readback interrupted; preset list cleared on disconnect.',
          );
          return false;
        }
        markPresetListUnavailable(
          current,
          listError,
          `Saved preset “${name}” on the device, but reading the preset list back failed. The list is not shown until a successful refresh.`,
          `Preset “${name}” was saved, but the list could not be re-read from the device.`,
        );
        return false;
      }
      if (session !== current || !current.connected) {
        presetReadbackDisconnected(
          current,
          presetLinkDisconnectedError(),
          `Save preset “${name}” was acknowledged by the device, but the Bluetooth link disconnected during readback. The preset list is not updated; reconnect and refresh.`,
          'Preset save acknowledged, but readback interrupted; preset list cleared on disconnect.',
        );
        return false;
      }
      await refreshDeviceStatus({ silent: true });
      if (session !== current || !current.connected) {
        presetReadbackDisconnected(
          current,
          presetLinkDisconnectedError(),
          `Save preset “${name}” was acknowledged by the device, but device status refresh was interrupted by the Bluetooth disconnect. The preset list is not updated; reconnect and refresh.`,
          'Preset save acknowledged, but status readback interrupted; preset list cleared on disconnect.',
        );
        return false;
      }
      store.setState({
        presetLibrary: presetLibraryStateFromList(list, {
          message: `Saved preset “${name}” on the device. Preset list read back from the device.`,
        }),
        error: null,
      });
      return true;
    } catch (error) {
      if (
        notePresetInterruptedAfterSessionEnded(
          current,
          error,
          `Save preset “${name}” was interrupted by the Bluetooth disconnect; the device did not confirm the save, so it is not listed. Reconnect to read the device preset list.`,
          'Preset save interrupted; preset list cleared on disconnect.',
        )
      ) {
        return false;
      }
      if (session !== current) return false;
      const context = isConfirmedDeviceRejection(error)
        ? `Save preset “${name}” was rejected by the device; the preset list was not changed.`
        : `Save preset “${name}” was interrupted or not confirmed; it is not listed until the preset list is read back from the device.`;
      failPresetAction(current, error, context, 'Preset list unchanged.');
      return false;
    }
  }

  async function handlePresetLoad(name) {
    const current = presetSessionForMutation();
    if (!current) return false;
    const view = currentPresetView();
    const item = view.items.find((entry) => entry.name === name);
    if (!item || !item.canLoad) return false;
    if (
      !beginPresetAction(
        current,
        'load',
        name,
        `Loading preset “${name}” into the device’s active sequence…`,
      )
    ) {
      return false;
    }
    try {
      await loadPresetOnDevice(name, {
        sendCommand: (opcode, args) => {
          if (session !== current || !current.connected) {
            return Promise.reject(
              new BleTransportError(
                'disconnected',
                'The Bluetooth link is disconnected.',
                { opcode },
              ),
            );
          }
          return current.transport.sendCommand(opcode, args);
        },
        limits: view.limits,
      });
      if (session !== current || !current.connected) {
        presetReadbackDisconnected(
          current,
          presetLinkDisconnectedError(),
          `Load preset “${name}” was acknowledged by the device, but the Bluetooth link disconnected before device status could be read back. Reconnect and read device status before assuming which sequence is active.`,
          'Preset load acknowledged, but status readback interrupted; preset list and device status cleared on disconnect.',
        );
        return false;
      }
      // Preset steps loaded on the device no longer correspond to the local
      // editor snapshot; keep local edits flagged until a fresh upload.
      sequenceBaseline = null;
      beginPresetAction(
        current,
        'load',
        name,
        `Preset “${name}” loaded on the device (not started). Reading device status…`,
      );
      let statusRefreshed = false;
      let statusError = null;
      try {
        const statusResponse = await current.transport.sendCommand(OPCODE.GET_STATUS);
        if (session !== current || !current.connected) {
          presetReadbackDisconnected(
            current,
            presetLinkDisconnectedError(),
            `Load preset “${name}” was acknowledged by the device, but device status readback was interrupted by the Bluetooth disconnect. Reconnect and read device status before assuming which sequence is active.`,
            'Preset load acknowledged, but status readback interrupted; preset list and device status cleared on disconnect.',
          );
          return false;
        }
        applyDeviceStatus(statusResponse.value);
        statusRefreshed = true;
      } catch (error) {
        if (session !== current) {
          presetReadbackDisconnected(
            current,
            error,
            `Load preset “${name}” was acknowledged by the device, but device status readback was interrupted by the Bluetooth disconnect. Reconnect and read device status before assuming which sequence is active.`,
            'Preset load acknowledged, but status readback interrupted; preset list and device status cleared on disconnect.',
          );
          return false;
        }
        statusError = describePresetOperationError(
          error,
          'Preset load was acknowledged, but refreshing device status failed.',
        );
      }
      if (session !== current || !current.connected) {
        presetReadbackDisconnected(
          current,
          statusError || presetLinkDisconnectedError(),
          `Load preset “${name}” was acknowledged by the device, but device status readback was interrupted by the Bluetooth disconnect. Reconnect and read device status before assuming which sequence is active.`,
          'Preset load acknowledged, but status readback interrupted; preset list and device status cleared on disconnect.',
        );
        return false;
      }
      const lib = store.getState().presetLibrary;
      const message = statusRefreshed
        ? `Loaded preset “${name}” into the device’s active sequence (not started). Device status was refreshed; this page’s editor is unchanged because preset steps are not transferred over BLE. Press Play to start the loaded sequence.`
        : `Loaded preset “${name}” into the device’s active sequence (not started), but refreshing device status failed — reconnect or re-read status before assuming which sequence is active.`;
      store.setState({
        presetLibrary: {
          ...createInitialPresetLibraryState(),
          ...lib,
          names: Array.isArray(lib.names) ? [...lib.names] : [],
          loading: false,
          busy: null,
          busyName: '',
          message,
          error: statusError,
        },
        error: statusError,
      });
      return true;
    } catch (error) {
      if (
        notePresetInterruptedAfterSessionEnded(
          current,
          error,
          `Load preset “${name}” was interrupted by the Bluetooth disconnect; the result is unconfirmed. Reconnect and read device status before assuming which sequence is active.`,
          'Preset load interrupted; preset list and device status cleared on disconnect.',
        )
      ) {
        return false;
      }
      if (session !== current) return false;
      const context = isConfirmedDeviceRejection(error)
        ? `Load preset “${name}” was rejected by the device; the previous active sequence is unchanged.`
        : `Load preset “${name}” was interrupted or not confirmed; re-check device status after reconnecting before assuming which sequence is active.`;
      failPresetAction(current, error, context, 'Preset load failed.');
      if (
        session &&
        session.connected &&
        error &&
        error.kind !== 'disconnected'
      ) {
        await refreshDeviceStatus({ silent: true });
      }
      return false;
    }
  }

  async function handlePresetDelete(name) {
    const current = presetSessionForMutation();
    if (!current) return false;
    const view = currentPresetView();
    const item = view.items.find((entry) => entry.name === name);
    if (!item || !item.canDelete) return false;
    const wasAutoplay = Boolean(view.autoplayEnabled && view.autoplayName === name);
    if (
      !beginPresetAction(
        current,
        'delete',
        name,
        `Deleting preset “${name}” from device NVS…`,
      )
    ) {
      return false;
    }
    try {
      await deletePresetOnDevice(name, {
        sendCommand: (opcode, args) => {
          if (session !== current || !current.connected) {
            return Promise.reject(
              new BleTransportError(
                'disconnected',
                'The Bluetooth link is disconnected.',
                { opcode },
              ),
            );
          }
          return current.transport.sendCommand(opcode, args);
        },
        limits: view.limits,
      });
      if (session !== current || !current.connected) {
        presetReadbackDisconnected(
          current,
          presetLinkDisconnectedError(),
          `Delete preset “${name}” was acknowledged by the device, but the Bluetooth link disconnected before the preset list was read back. The preset list is not updated; reconnect and refresh.`,
          'Preset delete acknowledged, but list readback interrupted; preset list cleared on disconnect.',
        );
        return false;
      }
      beginPresetAction(
        current,
        'delete',
        name,
        `Preset “${name}” deleted on the device. Reading the preset list back…`,
      );
      let list;
      try {
        list = await readPresetListFor(current);
      } catch (listError) {
        if (session !== current) {
          presetReadbackDisconnected(
            current,
            listError,
            `Delete preset “${name}” was acknowledged by the device, but the preset list readback was interrupted by the Bluetooth disconnect. The preset list is not updated; reconnect and refresh.`,
            'Preset delete acknowledged, but list readback interrupted; preset list cleared on disconnect.',
          );
          return false;
        }
        markPresetListUnavailable(
          current,
          listError,
          `Deleted preset “${name}” on the device, but reading the preset list back failed. The list is not shown until a successful refresh.`,
          `Preset “${name}” was deleted, but the list could not be re-read from the device.`,
        );
        return false;
      }
      if (session !== current || !current.connected) {
        presetReadbackDisconnected(
          current,
          presetLinkDisconnectedError(),
          `Delete preset “${name}” was acknowledged by the device, but the Bluetooth link disconnected during readback. The preset list is not updated; reconnect and refresh.`,
          'Preset delete acknowledged, but readback interrupted; preset list cleared on disconnect.',
        );
        return false;
      }
      const autoplayCleared =
        wasAutoplay && list.autoplay_enabled === 0;
      await refreshDeviceStatus({ silent: true });
      if (session !== current || !current.connected) {
        presetReadbackDisconnected(
          current,
          presetLinkDisconnectedError(),
          `Delete preset “${name}” was acknowledged by the device, but device status refresh was interrupted by the Bluetooth disconnect. The preset list is not updated; reconnect and refresh.`,
          'Preset delete acknowledged, but status readback interrupted; preset list cleared on disconnect.',
        );
        return false;
      }
      store.setState({
        presetLibrary: presetLibraryStateFromList(list, {
          message: `Deleted preset “${name}” on the device.${
            autoplayCleared
              ? ' The device automatically disabled autoplay.'
              : ''
          } Preset list read back from the device.`,
        }),
        error: null,
      });
      return true;
    } catch (error) {
      if (
        notePresetInterruptedAfterSessionEnded(
          current,
          error,
          `Delete preset “${name}” was interrupted by the Bluetooth disconnect; the result is unconfirmed and the preset list was cleared. Reconnect to read the device preset list.`,
          'Preset delete interrupted; preset list cleared on disconnect.',
        )
      ) {
        return false;
      }
      if (session !== current) return false;
      const context = isConfirmedDeviceRejection(error)
        ? `Delete preset “${name}” was rejected by the device; the preset list was not changed.`
        : `Delete preset “${name}” was interrupted or not confirmed; the preset list was not updated.`;
      failPresetAction(current, error, context, 'Preset list unchanged.');
      return false;
    }
  }

  async function handlePresetAutoplay(enabled, name) {
    const current = presetSessionForMutation();
    if (!current) return false;
    const view = currentPresetView();
    const enabling = Boolean(enabled);
    if (enabling) {
      const item = view.items.find((entry) => entry.name === name);
      if (!item || !item.canToggleAutoplay) return false;
    } else if (
      !view.connected ||
      !view.listLoaded ||
      view.operationBusy ||
      view.uploading
    ) {
      return false;
    }
    const label = name || view.autoplayName || 'current preset';
    if (
      !beginPresetAction(
        current,
        'autoplay',
        label,
        enabling
          ? `Enabling autoplay for preset “${label}” at boot…`
          : `Disabling autoplay for preset “${label}”…`,
      )
    ) {
      return false;
    }
    try {
      await setAutoplayOnDevice(enabling, enabling ? name : '', {
        sendCommand: (opcode, args) => {
          if (session !== current || !current.connected) {
            return Promise.reject(
              new BleTransportError(
                'disconnected',
                'The Bluetooth link is disconnected.',
                { opcode },
              ),
            );
          }
          return current.transport.sendCommand(opcode, args);
        },
        limits: view.limits,
      });
      if (session !== current || !current.connected) {
        presetReadbackDisconnected(
          current,
          presetLinkDisconnectedError(),
          `The autoplay change for preset “${label}” was acknowledged by the device, but the Bluetooth link disconnected before the preset list was read back. The preset list is not updated; reconnect and refresh.`,
          'Autoplay change acknowledged, but list readback interrupted; preset list cleared on disconnect.',
        );
        return false;
      }
      beginPresetAction(
        current,
        'autoplay',
        label,
        enabling
          ? `Autoplay command acknowledged by the device. Reading the preset list back…`
          : `Disable-autoplay command acknowledged by the device. Reading the preset list back…`,
      );
      let list;
      try {
        list = await readPresetListFor(current);
      } catch (listError) {
        if (session !== current) {
          presetReadbackDisconnected(
            current,
            listError,
            `The autoplay change for preset “${label}” was acknowledged by the device, but the preset list readback was interrupted by the Bluetooth disconnect. The preset list is not updated; reconnect and refresh.`,
            'Autoplay change acknowledged, but list readback interrupted; preset list cleared on disconnect.',
          );
          return false;
        }
        markPresetListUnavailable(
          current,
          listError,
          `The autoplay command for preset “${label}” was acknowledged, but reading the preset list back failed. The list is not shown until a successful refresh.`,
          `Autoplay change was acknowledged, but the list could not be re-read from the device.`,
        );
        return false;
      }
      if (session !== current || !current.connected) {
        presetReadbackDisconnected(
          current,
          presetLinkDisconnectedError(),
          `The autoplay change for preset “${label}” was acknowledged by the device, but the Bluetooth link disconnected during readback. The preset list is not updated; reconnect and refresh.`,
          'Autoplay change acknowledged, but readback interrupted; preset list cleared on disconnect.',
        );
        return false;
      }
      const autoplayMessage = list.autoplay_enabled
        ? `Autoplay is ON for preset “${list.autoplay_name}”: it will start at device power-up without this page connected.`
        : 'Autoplay is OFF: the device will stay silent at power-up until an explicit live command or SEQ_START.';
      await refreshDeviceStatus({ silent: true });
      if (session !== current || !current.connected) {
        presetReadbackDisconnected(
          current,
          presetLinkDisconnectedError(),
          `The autoplay change for preset “${label}” was acknowledged by the device, but device status refresh was interrupted by the Bluetooth disconnect. The preset list is not updated; reconnect and refresh.`,
          'Autoplay change acknowledged, but status readback interrupted; preset list cleared on disconnect.',
        );
        return false;
      }
      store.setState({
        presetLibrary: presetLibraryStateFromList(list, {
          message: `${
            enabling
              ? `Enabled autoplay for preset “${label}”.`
              : `Disabled autoplay for preset “${label}”.`
          } ${autoplayMessage} Preset list read back from the device.`,
        }),
        error: null,
      });
      return true;
    } catch (error) {
      if (
        notePresetInterruptedAfterSessionEnded(
          current,
          error,
          `Autoplay change for preset “${label}” was interrupted by the Bluetooth disconnect; the result is unconfirmed and the preset list was cleared. Reconnect to read the device preset list.`,
          'Autoplay change interrupted; preset list cleared on disconnect.',
        )
      ) {
        return false;
      }
      if (session !== current) return false;
      const context = isConfirmedDeviceRejection(error)
        ? `Autoplay change for preset “${label}” was rejected by the device; autoplay and the preset list were not changed.`
        : `Autoplay change for preset “${label}” was interrupted or not confirmed; the list and autoplay status were not updated.`;
      failPresetAction(current, error, context, 'Autoplay unchanged.');
      return false;
    }
  }

  store.subscribe((state) =>
    render(doc, state, panels, sequenceEditor, presetPanel, globalPanel),
  );
  render(doc, store.getState(), panels, sequenceEditor, presetPanel, globalPanel);

  async function connectFromGesture() {
    if (!environment.ok || connecting || session) return;
    connecting = true;
    sequenceBaseline = null;
    store.setState({
      connection: 'connecting',
      connectionText: 'Connecting…',
      notice: 'Choose your BlueWave device in the browser dialog.',
      error: null,
      globalNotice: '',
      presetLibrary: createInitialPresetLibraryState(),
      patternSupport: 'unknown',
      patternProbeError: null,
      patternStatus: createInactivePatternStatus(),
      randomPatternSupported: false,
      randomPatternProbePending: false,
      patternBusy: false,
      patternNotice: '',
    });

    try {
      const opened = await connectBlueWave({
        navigatorObj: view ? view.navigator : undefined,
        isSecureContext: environment.secureContext,
        onStatus: (status) => {
          applyDeviceStatus(status, { skipPatternRefresh: false });
        },
        onError: (error) => {
          store.setState({ error: describeError(error) });
        },
        onDisconnected: () => {
          session = null;
          sequenceBaseline = null;
          activeQuickOneShot = null;
          stopEpoch += 1;
          coalescer.cancelAll();
          globalCoalescer.cancelAll();
          const patch = {
            connection: 'disconnected',
            connectionText: 'Disconnected',
            deviceName: '',
            deviceInfo: null,
            status: null,
            notice: DISCONNECT_NOTE,
            error: null,
            globalNotice: '',
            presetLibrary: createInitialPresetLibraryState(),
            patternSupport: 'unknown',
            patternProbeError: null,
            patternStatus: createInactivePatternStatus(),
            randomPatternSupported: false,
            randomPatternProbePending: false,
            patternBusy: false,
            patternNotice: '',
          };
          if (!uploadToken) patch.sequenceUpload = createIdleUploadState();
          store.setState(patch);
        },
      });

      if (!opened.connected) {
        throw new BleTransportError(
          'disconnected',
          'The Bluetooth link closed while connecting.',
        );
      }
      session = opened;
      // Start the lease heartbeat immediately with the current/default lease
      // timeout so an INFO failure cannot leave a connected link without pings.
      // INFO re-sizes the cadence below once the reported lease is known.
      opened.transport.startHeartbeat();

      store.setState({
        connection: 'connected',
        connectionText: 'Connected',
        deviceName:
          opened.device && opened.device.name ? opened.device.name : 'BlueWave',
        notice: 'Reading device info…',
        error: null,
        globalNotice: '',
        sequenceUpload: createIdleUploadState(),
        presetLibrary: createInitialPresetLibraryState(),
        randomPatternSupported: false,
        randomPatternProbePending: true,
      });

      const infoResponse = await opened.transport.sendCommand(OPCODE.INFO);
      if (session !== opened || !opened.connected) return;
      const info = infoResponse.value;
      opened.transport.setProtocolOptions({
        maxFrequencyHz: info.max_frequency_hz,
      });
      opened.transport.startHeartbeat(info.lease_timeout_ms);
      {
        const infoLimits = controlLimitsFromInfo(info);
        const currentGlobal = normalizeGlobalControls(
          store.getState().global,
          infoLimits,
        );
        store.setState({
          deviceInfo: info,
          deviceName: info.name || 'BlueWave',
          notice: 'Reading device status…',
          global: {
            ...currentGlobal,
            phase_locked: canLinkPhase(info.active_mask)
              ? currentGlobal.phase_locked
              : false,
          },
        });
      }

      const statusResponse = await opened.transport.sendCommand(
        OPCODE.GET_STATUS,
      );
      if (session !== opened || !opened.connected) return;
      const status = statusResponse.value;
      const limits = controlLimitsFromInfo(info);
      const statusMotors = motorsFromStatus(status, limits);
      confirmedMotors = statusMotors.map((motor) => ({ ...motor }));
      const currentGlobal = normalizeGlobalControls(
        store.getState().global,
        limits,
      );
      const fromStatus = globalFromStatus(status, limits);
      const syncedGlobal = {
        ...currentGlobal,
        master_amplitude_pct: fromStatus.master_amplitude_pct,
        mute: fromStatus.mute,
        phase_locked: canLinkPhase(status.active_mask)
          ? currentGlobal.phase_locked
          : false,
      };
      confirmedGlobal = { ...syncedGlobal };
      store.setState({
        status,
        motors: statusMotors,
        global: syncedGlobal,
        notice: CONNECTED_NOTE,
      });
      // Read the preset list from the device on every connect; never reuse a
      // previous session's cached list.
      await refreshPresetListForSession(opened, { userInitiated: false });
      if (session !== opened || !opened.connected) return;
      // Feature-detect firmware pattern primitives once per connection. Older
      // firmware rejects GET_PATTERN with ERR_UNKNOWN_OPCODE/ERR_NOT_READY;
      // that keeps the sequence-upload Quick pattern fallback.
      // Also probe GET_FEATURES (stateless) for Random Sequence kind 5 support;
      // errors/timeouts simply leave Random Sequence unavailable.
      await Promise.all([
        probePatternSupport(opened),
        probeRandomPatternSupport(opened),
      ]);
    } catch (error) {
      const described = describeError(error);
      if (session && session.connected) {
        // A command failed on an otherwise live link; keep the connection.
        store.setState({ error: described });
      } else {
        session = null;
        sequenceBaseline = null;
        stopEpoch += 1;
        coalescer.cancelAll();
        globalCoalescer.cancelAll();
        store.setState({
          connection: 'disconnected',
          connectionText: 'Disconnected',
          deviceName: '',
          deviceInfo: null,
          status: null,
          notice: '',
          error: described,
          globalNotice: '',
          presetLibrary: createInitialPresetLibraryState(),
          patternSupport: 'unknown',
          patternProbeError: null,
          patternStatus: createInactivePatternStatus(),
          randomPatternSupported: false,
          randomPatternProbePending: false,
          patternBusy: false,
          patternNotice: '',
        });
      }
    } finally {
      connecting = false;
      render(
        doc,
        store.getState(),
        panels,
        sequenceEditor,
        presetPanel,
        globalPanel,
      );
    }
  }

  const connectButton = doc.getElementById('connect-button');
  if (connectButton) {
    connectButton.addEventListener('click', () => {
      // connectBlueWave calls requestDevice synchronously before its first await,
      // preserving the click/pointerup user gesture required by Web Bluetooth.
      connectFromGesture();
    });
  }

  const disconnectButton = doc.getElementById('disconnect-button');
  if (disconnectButton) {
    disconnectButton.addEventListener('click', () => {
      const current = session;
      if (!current) return;
      Promise.resolve(current.disconnect()).catch((error) => {
        store.setState({ error: describeError(error) });
      });
    });
  }

  return {
    store,
    environment,
    coalescer,
    globalCoalescer,
    panel,
    panels,
    globalPanel,
    presetPanel,
    render: () =>
      render(
        doc,
        store.getState(),
        panels,
        sequenceEditor,
        presetPanel,
        globalPanel,
      ),
    getSession: () => session,
  };
}

if (typeof document !== 'undefined') {
  initApp(document);
}
