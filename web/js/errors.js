/**
 * Human-readable descriptions for protocol and transport errors
 * (docs/protocol.md §8). Keep this table in sync with protocol.js.
 */

import { ERR_OK, errorCodeName } from './protocol.js';

export const PROTOCOL_ERROR_MESSAGES = Object.freeze({
  0x00: 'OK — the device accepted the command.',
  0x01: 'The device rejected the frame as malformed (bad length, type, reserved field or CRC).',
  0x02: 'The device does not support this protocol version.',
  0x03: 'The device does not recognise that command opcode.',
  0x04: 'A value was outside the range or enum the device accepts.',
  0x05: 'The command payload or argument was malformed (wrong length, motor index or name).',
  0x06: 'The device cannot run that command in its current mode.',
  0x07: 'A sequence append was out of order or duplicated. Read sequence status before retrying.',
  0x08: 'The sequence is empty or invalid.',
  0x09: 'The sequence would exceed the 128-step limit.',
  0x0a: 'That command is not implemented in this firmware build yet.',
  0x0b: 'The named preset was not found on the device (it may have been deleted, or the saved autoplay preset is missing).',
  0x0c: 'The stored preset is corrupt, truncated, or has the wrong version/CRC, so the device refused it.',
  0x0d: 'Preset storage is full (16 presets maximum). Delete a preset or overwrite an existing name.',
  0x0e: 'Preset storage read/write failed on the device; nothing was changed, so try again.',
  0x0f: 'The frame exceeds the protocol size limit (512 bytes / 504 payload bytes).',
  0x10: 'A chunk arrived out of order or with mismatched bytes.',
  0x11: 'The device is busy and cannot apply the command right now.',
});

export const TRANSPORT_ERROR_MESSAGES = Object.freeze({
  timeout: 'The device did not respond in time. Check the Bluetooth link and try again.',
  disconnected: 'The Bluetooth link is disconnected.',
  'write-failed': 'A Bluetooth write failed after retrying. Check the link and try again.',
  'queue-full':
    'Too many commands are waiting for the device. Wait for responses and try again.',
  'protocol-error': 'The device sent a malformed frame or chunk.',
  protocol: 'The response did not match the pending command.',
  gatt: 'The Bluetooth GATT connection could not be completed.',
  'notifications-failed':
    'Could not enable Status TX notifications on the device.',
  'insecure-context':
    'BlueWave needs a secure context (HTTPS or localhost) for Web Bluetooth.',
  unsupported: 'Web Bluetooth is not available in this browser or on this characteristic.',
  cancelled: 'No Bluetooth device was selected.',
  permission: 'Bluetooth permission was blocked by the browser or page context.',
  configuration: 'The Bluetooth transport is not configured correctly.',
  handler: 'The page could not process a device message.',
});

/**
 * Describe a ProtocolError, BleTransportError or arbitrary thrown value for
 * display. Includes the numeric protocol code and name whenever available.
 * @param {unknown} error
 */
export function describeError(error) {
  if (!error) return null;
  const kind = typeof error.kind === 'string' ? error.kind : null;
  const hasNumericCode =
    typeof error.code === 'number' && Number.isInteger(error.code);
  const codeName =
    error.codeName ??
    (hasNumericCode ? errorCodeName(error.code) : kind ? kind.toUpperCase() : null);
  let message = '';
  if (hasNumericCode && PROTOCOL_ERROR_MESSAGES[error.code]) {
    message = PROTOCOL_ERROR_MESSAGES[error.code];
  } else if (kind && TRANSPORT_ERROR_MESSAGES[kind]) {
    message = TRANSPORT_ERROR_MESSAGES[kind];
  } else if (error && typeof error.message === 'string' && error.message) {
    message = error.message;
  } else {
    message = String(error);
  }
  return {
    kind: kind ?? (hasNumericCode ? 'protocol' : 'unknown'),
    code: hasNumericCode ? error.code : null,
    codeName,
    codeLabel: hasNumericCode
      ? `0x${error.code.toString(16).padStart(2, '0')}`
      : null,
    message,
  };
}

export function formatErrorForDisplay(error) {
  const described = describeError(error);
  if (!described) return '';
  if (described.codeLabel && described.codeName) {
    return `${described.codeName} (${described.codeLabel}): ${described.message}`;
  }
  if (described.codeName) {
    return `${described.codeName}: ${described.message}`;
  }
  return described.message;
}

export { ERR_OK };
