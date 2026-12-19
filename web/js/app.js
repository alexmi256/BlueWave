/**
 * BlueWave page bootstrap (issues W2 and W4).
 *
 * Wires the environment notice, Connect/Disconnect buttons, the
 * connection/status header, device info/state, the reusable motor panel bound
 * to motor 1 (index 0) and the sequence editor/playback card to the BLE
 * transport. The state store always holds the 3-motor model.
 */

import {
  DEFAULT_MOTOR_PARAMS,
  MOTOR_COUNT,
  MODE,
  OPCODE,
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
  motorsFromStatus,
  normalizePanelMotor,
} from './motor-controls.js';
import { mountMotorPanel } from './motor-panel.js';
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
  sequence: Object.freeze(createInitialSequence()),
  sequenceUpload: Object.freeze(createIdleUploadState()),
});

export function createAppStore(initial = {}) {
  const motors = Array.isArray(initial.motors)
    ? initial.motors.map((motor) => ({ ...motor }))
    : createInitialMotors();
  const sequence = initial.sequence
    ? cloneSequence(initial.sequence)
    : createInitialSequence();
  const sequenceUpload = {
    ...createIdleUploadState(),
    ...(initial.sequenceUpload && typeof initial.sequenceUpload === 'object'
      ? initial.sequenceUpload
      : {}),
  };
  return createStore({
    ...INITIAL_APP_STATE,
    ...initial,
    motors,
    sequence,
    sequenceUpload,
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

function render(doc, state, panel = null, sequenceEditor = null) {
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
    setText(
      doc,
      'frequency-range',
      `${info.min_frequency_hz}–${info.max_frequency_hz} Hz`,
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

  if (panel) panel.render(state);
  if (sequenceEditor) sequenceEditor.render(state);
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
 * state, the Web Bluetooth transport and the motor-1 panel.
 */
export function initApp(doc = document) {
  const view = doc.defaultView ?? globalThis;
  const environment = checkEnvironment(view);
  const store = createAppStore({ environment });

  let session = null;
  let connecting = false;
  let panel = null;
  let sequenceEditor = null;
  let confirmedMotors = createInitialMotors();
  let uploadToken = null;

  function applyDeviceStatus(status) {
    const state = store.getState();
    const patch = { status };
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
    store.setState(patch);
  }

  const coalescer = createLiveUpdateCoalescer({
    send: async (motorIndex, update) => {
      const current = session;
      if (!current || !current.connected) {
        throw new BleTransportError(
          'disconnected',
          'The Bluetooth link is disconnected.',
        );
      }
      const state = store.getState();
      const limits = controlLimitsFromInfo(state.deviceInfo);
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
      if (update.ensureRun && update.motor.waveform !== WAVEFORM.OFF) {
        const runCommand = buildSetRunCommand(
          1,
          update.motor.ramp_ms,
          limits,
        );
        await current.transport.sendCommand(
          runCommand.opcode,
          runCommand.args,
        );
      }
      if (store.getState().error) store.setState({ error: null });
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

  // Mount the reusable panel for motor 1 only (index 0). The fake documents
  // used by the bootstrap tests have no template, so this is optional there.
  if (typeof doc.getElementById === 'function') {
    const container = doc.getElementById('motor-panels');
    const template = doc.getElementById('motor-panel-template');
    if (container && template && template.content) {
      panel = mountMotorPanel({
        doc,
        container,
        template,
        index: 0,
        store,
        onUpdate: (motorIndex, update) => {
          coalescer.queue(motorIndex, update);
        },
      });
    }
  }

  if (typeof doc.getElementById === 'function') {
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
    });
  }

  async function refreshDeviceStatus({ silent = false } = {}) {
    const current = session;
    if (!current || !current.connected) return null;
    try {
      const response = await current.transport.sendCommand(OPCODE.GET_STATUS);
      if (session !== current) return null;
      applyDeviceStatus(response.value);
      return response.value;
    } catch (error) {
      if (!silent && session === current) {
        store.setState({ error: describeError(error) });
      }
      return null;
    }
  }

  async function handleSequenceUpload() {
    if (uploadToken) return;
    const current = session;
    if (!current || !current.connected) return;
    const state = store.getState();
    if (!state.deviceInfo || !state.status) return;
    if (state.status.mode === MODE.SEQUENCE) return;
    const limits = sequenceLimitsFromInfo(state.deviceInfo);
    const token = { aborted: false, phase: 'prepare' };
    uploadToken = token;
    const totalSteps = Array.isArray(state.sequence.steps)
      ? state.sequence.steps.length
      : 0;
    store.setState({
      sequenceUpload: createIdleUploadState({
        active: true,
        phase: 'prepare',
        totalSteps,
      }),
      error: null,
    });
    try {
      const result = await uploadSequenceToDevice(state.sequence, {
        limits,
        signal: token,
        sendCommand: async (opcode, args) => {
          const activeSession = session;
          if (!activeSession || !activeSession.connected) {
            throw new BleTransportError(
              'disconnected',
              'The Bluetooth link is disconnected.',
              { opcode },
            );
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
      if (uploadToken !== token) return;
      uploadToken = null;
      const loopLabel =
        LOOP_MODE_LABELS[result.loop_mode] ?? String(result.loop_mode);
      store.setState({
        sequenceUpload: createIdleUploadState({
          message: `Uploaded and committed ${result.stepCount} step(s) (${loopLabel}) on the device. The previous active sequence is replaced atomically.`,
        }),
        error: null,
      });
      await refreshDeviceStatus();
    } catch (error) {
      if (uploadToken !== token) return;
      uploadToken = null;
      if (error instanceof SequenceUploadCancelledError) {
        store.setState({
          sequenceUpload: createIdleUploadState({
            message:
              'Upload cancelled before commit — the previous active sequence on the device is unchanged.',
          }),
          error: null,
        });
        await refreshDeviceStatus({ silent: true });
      } else if (error instanceof SequenceValidationError) {
        store.setState({
          sequenceUpload: createIdleUploadState({
            message:
              'Upload not started — sequence validation failed; nothing was sent to the device.',
          }),
          error: describeError(error),
        });
      } else {
        const commitPhase = token.phase === 'commit';
        store.setState({
          sequenceUpload: createIdleUploadState({
            message: commitPhase
              ? 'Upload failed during atomic commit — the commit result is unconfirmed; the new sequence may or may not be active. Re-check device status.'
              : 'Upload failed before commit — the previous active sequence on the device is unchanged.',
          }),
          error: describeError(error),
        });
        if (session && session.connected && error && error.kind !== 'disconnected') {
          await refreshDeviceStatus({ silent: true });
        }
      }
    }
  }

  function handleCancelUpload() {
    if (!uploadToken) return;
    const upload = store.getState().sequenceUpload;
    if (upload && upload.phase === 'commit') return;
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

  store.subscribe((state) => render(doc, state, panel, sequenceEditor));
  render(doc, store.getState(), panel, sequenceEditor);

  async function connectFromGesture() {
    if (!environment.ok || connecting || session) return;
    connecting = true;
    store.setState({
      connection: 'connecting',
      connectionText: 'Connecting…',
      notice: 'Choose your BlueWave device in the browser dialog.',
      error: null,
    });

    try {
      const opened = await connectBlueWave({
        navigatorObj: view ? view.navigator : undefined,
        isSecureContext: environment.secureContext,
        onStatus: (status) => {
          applyDeviceStatus(status);
        },
        onError: (error) => {
          store.setState({ error: describeError(error) });
        },
        onDisconnected: () => {
          session = null;
          coalescer.cancelAll();
          const patch = {
            connection: 'disconnected',
            connectionText: 'Disconnected',
            deviceName: '',
            deviceInfo: null,
            status: null,
            notice: DISCONNECT_NOTE,
            error: null,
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
        sequenceUpload: createIdleUploadState(),
      });

      const infoResponse = await opened.transport.sendCommand(OPCODE.INFO);
      if (session !== opened || !opened.connected) return;
      const info = infoResponse.value;
      opened.transport.setProtocolOptions({
        maxFrequencyHz: info.max_frequency_hz,
      });
      opened.transport.startHeartbeat(info.lease_timeout_ms);
      store.setState({
        deviceInfo: info,
        deviceName: info.name || 'BlueWave',
        notice: 'Reading device status…',
      });

      const statusResponse = await opened.transport.sendCommand(
        OPCODE.GET_STATUS,
      );
      if (session !== opened || !opened.connected) return;
      const status = statusResponse.value;
      const limits = controlLimitsFromInfo(info);
      const statusMotors = motorsFromStatus(status, limits);
      confirmedMotors = statusMotors.map((motor) => ({ ...motor }));
      store.setState({
        status,
        motors: statusMotors,
        notice: CONNECTED_NOTE,
      });
    } catch (error) {
      const described = describeError(error);
      if (session && session.connected) {
        // A command failed on an otherwise live link; keep the connection.
        store.setState({ error: described });
      } else {
        session = null;
        coalescer.cancelAll();
        store.setState({
          connection: 'disconnected',
          connectionText: 'Disconnected',
          deviceName: '',
          deviceInfo: null,
          status: null,
          notice: '',
          error: described,
        });
      }
    } finally {
      connecting = false;
      render(doc, store.getState(), panel, sequenceEditor);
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
    panel,
    render: () => render(doc, store.getState(), panel, sequenceEditor),
    getSession: () => session,
  };
}

if (typeof document !== 'undefined') {
  initApp(document);
}
