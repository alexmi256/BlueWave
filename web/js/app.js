/**
 * BlueWave page bootstrap (issue W2).
 *
 * Wires the environment notice, Connect/Disconnect buttons and a small
 * connection/device-info state object to the BLE transport. UI control panels
 * arrive in W4; this module only establishes the connection and shows device
 * truth (name, firmware, active mask, limits, mode, lease).
 */

import {
  MODE,
  OPCODE,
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

export const DISCONNECT_NOTE =
  'Disconnected. Live output stops on the device; a started sequence keeps playing. Click Connect to reconnect.';

export const INITIAL_APP_STATE = Object.freeze({
  connection: 'disconnected',
  connectionText: 'Disconnected',
  environment: null,
  notice: '',
  deviceName: '',
  deviceInfo: null,
  status: null,
  error: null,
});

export function createAppStore(initial = {}) {
  return createStore({ ...INITIAL_APP_STATE, ...initial });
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
  for (let i = 0; i < 3; i += 1) {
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

function render(doc, state) {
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
  } else {
    setText(doc, 'device-mode', '—');
    setText(doc, 'lease-remaining', '—');
    setText(doc, 'device-error-code', '—');
  }
}

/**
 * Wire a document/window pair (defaults to the page's document) to the app
 * state and Web Bluetooth transport.
 */
export function initApp(doc = document) {
  const view = doc.defaultView ?? globalThis;
  const environment = checkEnvironment(view);
  const store = createAppStore({ environment });

  let session = null;
  let connecting = false;

  store.subscribe((state) => render(doc, state));
  render(doc, store.getState());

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
          store.setState({ status });
        },
        onError: (error) => {
          store.setState({ error: describeError(error) });
        },
        onDisconnected: () => {
          session = null;
          store.setState({
            connection: 'disconnected',
            connectionText: 'Disconnected',
            deviceName: '',
            deviceInfo: null,
            status: null,
            notice: DISCONNECT_NOTE,
          });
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
        deviceName: opened.device && opened.device.name ? opened.device.name : 'BlueWave',
        notice: 'Reading device info…',
        error: null,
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
      store.setState({
        status: statusResponse.value,
        notice:
          'Connected. Live output stops if the link drops; a started sequence keeps playing on the device.',
      });
    } catch (error) {
      const described = describeError(error);
      if (session && session.connected) {
        // A command failed on an otherwise live link; keep the connection.
        store.setState({ error: described });
      } else {
        session = null;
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
      render(doc, store.getState());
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
    render: () => render(doc, store.getState()),
    getSession: () => session,
  };
}

if (typeof document !== 'undefined') {
  initApp(document);
}
