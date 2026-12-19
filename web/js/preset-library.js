/**
 * Pure preset-library device operations, state, error mapping and view model
 * (issue W7b, docs/protocol.md §7.4).
 *
 * Presets live in device NVS. This module never reads/writes browser storage:
 * every list and setting comes from LIST_PRESETS / device Status, and every
 * mutation is confirmed by a RESPONSE before the list is re-read. No DOM or
 * Web Bluetooth calls here so Node tests exercise the same path as the page.
 */

import {
  ERR_BAD_ARGUMENT,
  ERR_INVALID_STATE,
  ERR_OK,
  ERR_PRESET_INVALID,
  ERR_PRESET_NOT_FOUND,
  ERR_STORAGE_FULL,
  ERR_STORAGE_IO,
  LOOP_MODE,
  MAX_PRESETS,
  MAX_PRESET_NAME_LEN,
  MODE,
  OPCODE,
  ProtocolError,
  errorCodeName,
  validatePresetName as validateProtocolPresetName,
} from './protocol.js';
import { PROTOCOL_ERROR_MESSAGES, describeError } from './errors.js';

export const PRESET_NAME_FORMAT_HINT =
  '1–24 printable ASCII characters (0x20–0x7E), case-sensitive, no NUL; stored on the device.';

/** Initial/cleared preset-library state. Never carries a cached list. */
export function createInitialPresetLibraryState(overrides = {}) {
  return {
    loaded: false,
    loading: false,
    busy: null,
    busyName: '',
    names: [],
    autoplay_enabled: 0,
    autoplay_name: '',
    message: '',
    error: null,
    ...overrides,
  };
}

/** Build state from an authoritative device LIST_PRESETS response. */
export function presetLibraryStateFromList(list, overrides = {}) {
  const normalized = normalizePresetListValue(list);
  return createInitialPresetLibraryState({
    loaded: true,
    names: normalized.names,
    autoplay_enabled: normalized.autoplay_enabled,
    autoplay_name: normalized.autoplay_name,
    ...overrides,
  });
}

/** Normalize a decoded LIST_PRESETS result data object. */
export function normalizePresetListValue(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('The device returned a malformed preset list.');
  }
  if (!Array.isArray(value.names)) {
    throw new Error('The device preset list has no names array.');
  }
  const names = value.names.map((name, index) => {
    if (typeof name !== 'string') {
      throw new Error(`The device preset list entry ${index} is not a name.`);
    }
    return name;
  });
  const autoplayEnabled = value.autoplay_enabled === true || value.autoplay_enabled === 1 ? 1 : 0;
  const autoplayName =
    autoplayEnabled === 1 && typeof value.autoplay_name === 'string'
      ? value.autoplay_name
      : '';
  return { names, autoplay_enabled: autoplayEnabled, autoplay_name: autoplayName };
}

/** Device preset limits from DeviceInfo with protocol defaults. */
export function presetLimitsFromInfo(info) {
  const source = info && typeof info === 'object' ? info : {};
  const maxPresets =
    Number.isInteger(source.max_presets) && source.max_presets >= 0
      ? Math.min(MAX_PRESETS, source.max_presets)
      : MAX_PRESETS;
  const maxNameLength =
    Number.isInteger(source.max_preset_name_len) && source.max_preset_name_len >= 0
      ? Math.min(MAX_PRESET_NAME_LEN, source.max_preset_name_len)
      : MAX_PRESET_NAME_LEN;
  return { max_presets: maxPresets, max_name_length: maxNameLength };
}

function resolvePresetLimits(limits) {
  if (limits && typeof limits === 'object' && 'max_name_length' in limits) {
    return presetLimitsFromInfo({
      max_presets: limits.max_presets,
      max_preset_name_len: limits.max_name_length,
    });
  }
  return presetLimitsFromInfo(limits);
}

/** Thrown before bytes are sent when a preset name is invalid for the UI/device. */
export class PresetValidationError extends Error {
  constructor(message, field = 'name') {
    super(message);
    this.name = 'PresetValidationError';
    this.field = field;
  }
}

/**
 * Validate a user-entered preset name against protocol §7.4 and the reported
 * device limit. Never trims or silently rewrites the name.
 * @returns {{valid:boolean,name:string,message:string,maxNameLength:number}}
 */
export function validatePresetNameInput(raw, limits) {
  const lim = resolvePresetLimits(limits);
  const max = lim.max_name_length;
  if (max < 1) {
    return {
      valid: false,
      name: typeof raw === 'string' ? raw : '',
      message: 'This firmware does not accept preset names.',
      maxNameLength: max,
    };
  }
  if (typeof raw !== 'string' || raw.length === 0) {
    return {
      valid: false,
      name: typeof raw === 'string' ? raw : '',
      message: `Enter a preset name: 1–${max} printable ASCII characters (0x20–0x7E).`,
      maxNameLength: max,
    };
  }
  for (let i = 0; i < raw.length; i += 1) {
    const code = raw.charCodeAt(i);
    if (code < 0x20 || code > 0x7e) {
      return {
        valid: false,
        name: raw,
        message:
          'Preset names may contain only printable ASCII characters 0x20–0x7E (no NUL or control characters).',
        maxNameLength: max,
      };
    }
  }
  if (raw.length > max) {
    return {
      valid: false,
      name: raw,
      message: `Preset name must be at most ${max} characters long (got ${raw.length}).`,
      maxNameLength: max,
    };
  }
  try {
    validateProtocolPresetName(raw, { maxNameLength: max });
    return { valid: true, name: raw, message: '', maxNameLength: max };
  } catch (error) {
    if (error instanceof ProtocolError) {
      const message =
        error.code === ERR_BAD_ARGUMENT
          ? 'Preset names may contain only printable ASCII characters 0x20–0x7E (no NUL or control characters).'
          : error.message;
      return { valid: false, name: raw, message, maxNameLength: max };
    }
    throw error;
  }
}

/** True when a command failed with a DETERMINISTIC device RESULT error. */
export function isConfirmedDeviceRejection(error) {
  return Boolean(
    error &&
      typeof error === 'object' &&
      typeof error.code === 'number' &&
      Number.isInteger(error.code) &&
      error.code !== ERR_OK &&
      (error.name === 'DeviceError' || error.kind === 'protocol'),
  );
}

function formatDescribedError(described) {
  if (!described) return '';
  const base =
    described.codeName && described.codeLabel
      ? `${described.codeName} (${described.codeLabel}): ${described.message}`
      : described.message || String(described);
  return described.context ? `${described.context} ${base}` : base;
}

export function formatPresetError(error) {
  if (!error) return '';
  if (error.described === true) return formatDescribedError(error);
  return formatDescribedError(describeError(error));
}

/** Describe an operation error with a contextual plain-language prefix. */
export function describePresetOperationError(error, context = '') {
  const described = { ...describeError(error), described: true };
  if (context) described.context = context;
  return described;
}

/**
 * Plain-language explanation for a latched `Status.error_code` reported by the
 * device (boot autoplay failure, corrupt/missing preset or storage failure).
 */
export function describeDevicePresetError(code) {
  if (!Number.isInteger(code) || code === ERR_OK) return '';
  const name = errorCodeName(code);
  const label = `0x${code.toString(16).padStart(2, '0')}`;
  let detail;
  switch (code) {
    case ERR_PRESET_NOT_FOUND:
      detail =
        'A named preset was not found on the device (it may have been deleted, or the saved autoplay preset is missing). The device stayed silent and did not apply a partial preset. Choose an existing preset or disable autoplay.';
      break;
    case ERR_PRESET_INVALID:
      detail =
        'The stored preset is corrupt, truncated, has an unsupported version, or failed its CRC/length check. The device refused to apply any part of it and stayed silent. Re-save the preset if its name is listed, or delete it; a successful preset command clears the latched error.';
      break;
    case ERR_STORAGE_FULL:
      detail =
        'Preset storage on the device is full (16 presets maximum). Delete a preset or overwrite an existing name.';
      break;
    case ERR_STORAGE_IO:
      detail =
        'Preset storage read/write failed on the device. The previous preset/state was left intact; try again.';
      break;
    case ERR_INVALID_STATE:
      detail =
        'The device rejected the last preset command in its current mode (for example, loading while a sequence is playing, or saving with no committed active sequence). Stop playback or upload a sequence first.';
      break;
    default:
      detail = PROTOCOL_ERROR_MESSAGES[code] || 'The device reported an error.';
  }
  return `${name} (${label}) — ${detail}`;
}

function unpackResponseValue(response) {
  if (
    response &&
    typeof response === 'object' &&
    Object.prototype.hasOwnProperty.call(response, 'value')
  ) {
    return response.value;
  }
  return response;
}

/** Send LIST_PRESETS and return the validated list from the device. */
export async function listPresetsFromDevice(sendCommand) {
  if (typeof sendCommand !== 'function') {
    throw new TypeError('listPresetsFromDevice requires a sendCommand function');
  }
  const response = await sendCommand(OPCODE.LIST_PRESETS, {});
  return normalizePresetListValue(unpackResponseValue(response));
}

/** Send SAVE_PRESET after validating the name; ACK only after NVS write. */
export async function savePresetOnDevice(name, { sendCommand, limits } = {}) {
  const validated = validatePresetNameInput(name, limits);
  if (!validated.valid) throw new PresetValidationError(validated.message);
  const response = await sendCommand(OPCODE.SAVE_PRESET, { name: validated.name });
  return response;
}

/** Send LOAD_PRESET; replaces the device active table without auto-starting. */
export async function loadPresetOnDevice(name, { sendCommand, limits } = {}) {
  const validated = validatePresetNameInput(name, limits);
  if (!validated.valid) throw new PresetValidationError(validated.message);
  const response = await sendCommand(OPCODE.LOAD_PRESET, { name: validated.name });
  return response;
}

/** Send DELETE_PRESET; the device disables autoplay if it named this preset. */
export async function deletePresetOnDevice(name, { sendCommand, limits } = {}) {
  const validated = validatePresetNameInput(name, limits);
  if (!validated.valid) throw new PresetValidationError(validated.message);
  const response = await sendCommand(OPCODE.DELETE_PRESET, { name: validated.name });
  return response;
}

/** Send SET_AUTOPLAY(1, name) or SET_AUTOPLAY(0, ""). */
export async function setAutoplayOnDevice(enabled, name, { sendCommand, limits } = {}) {
  let args;
  if (enabled) {
    const validated = validatePresetNameInput(name, limits);
    if (!validated.valid) throw new PresetValidationError(validated.message);
    args = { enabled: 1, name: validated.name };
  } else {
    args = { enabled: 0, name: '' };
  }
  const response = await sendCommand(OPCODE.SET_AUTOPLAY, args);
  return response;
}

/**
 * Evaluate whether the save form may submit and what message to show.
 * Pure: the panel and app share this check before any bytes are sent.
 */
export function evaluatePresetSave(view, rawName) {
  const validation = validatePresetNameInput(rawName, view?.limits);
  if (view?.saveDisabledReason) {
    const showValidation = typeof rawName === 'string' && rawName.length > 0 && !validation.valid;
    return {
      valid: validation.valid,
      name: validation.name,
      message: showValidation ? validation.message : view.saveDisabledReason,
      canSubmit: false,
      reason: view.saveDisabledReason,
    };
  }
  if (!validation.valid) {
    return {
      valid: false,
      name: validation.name,
      message: validation.message,
      canSubmit: false,
      reason: validation.message,
    };
  }
  const name = validation.name;
  const names = Array.isArray(view?.names) ? view.names : [];
  const maxPresets = view?.limits?.max_presets ?? MAX_PRESETS;
  const listLoaded = Boolean(view?.listLoaded);
  if (listLoaded && names.length >= maxPresets && !names.includes(name)) {
    const message = `Preset storage is full (${names.length}/${maxPresets}). Delete a preset or overwrite an existing name.`;
    return {
      valid: true,
      name,
      message,
      canSubmit: false,
      reason: message,
    };
  }
  if (listLoaded && names.includes(name)) {
    return {
      valid: true,
      name,
      message: `Overwrites existing preset “${name}” on the device.`,
      canSubmit: true,
      reason: '',
    };
  }
  return {
    valid: true,
    name,
    message: `Saves the device's committed active sequence as “${name}”.`,
    canSubmit: true,
    reason: '',
  };
}

/**
 * Pure view model for the preset card. Only reads state and derived flags; no
 * optimistic mutations or cached lists when disconnected.
 */
export function buildPresetLibraryViewModel(state, options = {}) {
  const safe = state && typeof state === 'object' ? state : {};
  const info = safe.deviceInfo ?? null;
  const status = safe.status ?? null;
  const connected = safe.connection === 'connected';
  const limits = presetLimitsFromInfo(info);
  const rawPreset =
    safe.presetLibrary && typeof safe.presetLibrary === 'object'
      ? safe.presetLibrary
      : createInitialPresetLibraryState();
  const preset = {
    ...createInitialPresetLibraryState(),
    ...rawPreset,
    names: Array.isArray(rawPreset.names) ? [...rawPreset.names] : [],
  };
  const uploading = Boolean(safe.sequenceUpload && safe.sequenceUpload.active === true);
  const playing = Boolean(status && status.mode === MODE.SEQUENCE);
  const activeStepCount = status && Number.isInteger(status.seq_step_count) ? status.seq_step_count : 0;
  const listLoaded = connected && preset.loaded === true;
  const names = listLoaded ? preset.names : [];
  const autoplayEnabled = listLoaded && preset.autoplay_enabled === 1;
  const autoplayName = autoplayEnabled ? preset.autoplay_name : '';
  const loading = preset.loading === true;
  const busy = typeof preset.busy === 'string' ? preset.busy : null;
  const operationBusy = loading || Boolean(busy);
  const editorDirty = options.editorDirty === true;

  let saveDisabledReason = '';
  if (!connected) {
    saveDisabledReason = 'Connect to save a preset.';
  } else if (!info || !status) {
    saveDisabledReason = 'Waiting for device info and status.';
  } else if (limits.max_presets < 1) {
    saveDisabledReason = 'This firmware has no preset storage.';
  } else if (limits.max_name_length < 1) {
    saveDisabledReason = 'This firmware does not accept preset names.';
  } else if (uploading) {
    saveDisabledReason = 'Wait for the sequence upload to finish.';
  } else if (loading) {
    saveDisabledReason = 'Reading the preset list from the device.';
  } else if (busy) {
    saveDisabledReason = 'Another preset operation is in progress.';
  } else if (activeStepCount < 1) {
    saveDisabledReason =
      'The device has no committed active sequence to save. Upload a sequence first.';
  }

  let refreshDisabledReason = '';
  if (!connected) {
    refreshDisabledReason = 'Connect to read presets from the device.';
  } else if (uploading) {
    refreshDisabledReason = 'Wait for the sequence upload to finish.';
  } else if (loading) {
    refreshDisabledReason = 'Already reading the preset list from the device.';
  } else if (busy) {
    refreshDisabledReason = 'Another preset operation is in progress.';
  }
  const canRefresh = refreshDisabledReason === '';

  let modifyDisabledReason = '';
  if (!connected) {
    modifyDisabledReason = 'Connect to manage presets on the device.';
  } else if (uploading) {
    modifyDisabledReason = 'Wait for the sequence upload to finish.';
  } else if (loading) {
    modifyDisabledReason = 'Reading the preset list from the device.';
  } else if (busy) {
    modifyDisabledReason = 'Another preset operation is in progress.';
  } else if (!listLoaded) {
    modifyDisabledReason = 'Refresh the preset list from the device first.';
  }

  const loadDisabledReason =
    modifyDisabledReason ||
    (playing ? 'Stop the playing sequence before loading a preset.' : '');
  const deleteDisabledReason = modifyDisabledReason;
  const autoplayDisabledReason = modifyDisabledReason;

  const items = names.map((name) => ({
    name,
    isAutoplay: autoplayEnabled && autoplayName === name,
    canLoad: loadDisabledReason === '',
    loadDisabledReason,
    canDelete: deleteDisabledReason === '',
    deleteDisabledReason,
    canToggleAutoplay: autoplayDisabledReason === '',
    autoplayDisabledReason,
  }));

  let summaryText;
  if (!connected) {
    summaryText = 'Connect to read presets from the device. No browser copy is cached.';
  } else if (loading) {
    summaryText = 'Reading the preset list from the device…';
  } else if (!listLoaded) {
    summaryText = 'Preset list has not been read from the device.';
  } else {
    summaryText = `${names.length}/${limits.max_presets} preset(s) stored on the device.`;
  }

  let emptyText = '';
  if (!connected) {
    emptyText = '';
  } else if (loading) {
    emptyText = '';
  } else if (!listLoaded) {
    emptyText = 'Preset list unavailable from the device. Click Refresh preset list.';
  } else if (names.length === 0) {
    emptyText = 'No presets stored on the device yet.';
  }

  let autoplayWarningText;
  if (!connected) {
    autoplayWarningText = 'Autoplay status unavailable while disconnected.';
  } else if (loading && !listLoaded) {
    autoplayWarningText = 'Reading autoplay status from the device…';
  } else if (!listLoaded) {
    autoplayWarningText = 'Autoplay status unknown until the preset list is read from the device.';
  } else if (autoplayEnabled) {
    if (!names.includes(autoplayName)) {
      autoplayWarningText =
        `Autoplay at boot is ON for preset “${autoplayName}”, but that preset is not in the device list. ` +
        'Boot playback will fail with ERR_PRESET_NOT_FOUND and the motors stay silent. Save the preset or disable autoplay.';
    } else {
      autoplayWarningText = `Autoplay at boot is ON: preset “${autoplayName}” starts automatically when the device powers on, without this page or Bluetooth connected.`;
    }
  } else {
    autoplayWarningText =
      'Autoplay at boot is OFF: the device stays silent at power-up until an explicit live command or SEQ_START.';
  }

  const deviceErrorNotice = status ? describeDevicePresetError(status.error_code) : '';

  const saveNote = editorDirty
    ? 'This page has unsaved sequence-editor edits. SAVE_PRESET stores the device’s committed active sequence, not local editor changes — upload first to save these edits.'
    : 'SAVE_PRESET stores the device’s committed active sequence in NVS. Upload the editor sequence first if you changed it.';

  return {
    connected,
    hasInfo: Boolean(info),
    hasStatus: Boolean(status),
    limits,
    loading,
    busy,
    busyName: preset.busyName || '',
    operationBusy,
    uploading,
    playing,
    activeStepCount,
    listLoaded,
    names,
    items,
    autoplayEnabled,
    autoplayName,
    saveDisabledReason,
    refreshDisabledReason,
    canRefresh,
    modifyDisabledReason,
    loadDisabledReason,
    deleteDisabledReason,
    autoplayDisabledReason,
    summaryText,
    emptyText,
    autoplayWarningText,
    deviceErrorNotice,
    message: preset.message || '',
    errorText: formatPresetError(preset.error),
    editorDirty,
    saveNote,
  };
}

export { LOOP_MODE };
