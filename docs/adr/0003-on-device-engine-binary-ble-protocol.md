# ADR 0003 — On-device synth engine and a compact binary BLE command protocol

- **Status:** Accepted
- **Date:** 2026-12-18

## Context

Web Bluetooth cannot stream audio to the ESP32 reliably (no audio transport in the API, throughput
and connection-interval limits, browser power management), and the user wants patterns to keep
playing without the page open. The ESP32 therefore needs built-in synthesis primitives and a
sequence buffer; the web page is a choreography/control surface. Commands must cross a GATT link
where the negotiated ATT MTU is not exposed to JavaScript and single writes may be as small as 20
bytes (docs/01-research-findings.md §1.5).

## Decision

- **Synthesis lives on the ESP32.** For each of 3 motors: waveform (off / sine / triangle / pulse),
  frequency, amplitude 0–100 %, phase offset, and a glide/ramp time. Sample-accurate rendering at
  16 kHz into the I2S backend. The engine keeps a 3-motor model at all times.
- **Sequences live on the ESP32.** Up to 128 steps in RAM; each step = `duration_ms` + per-motor
  parameters + `ramp_ms`; sequence-level loop mode/count. Playback runs on the device's sample clock
  and continues when BLE is disconnected or the page is closed. Uploads are chunked, validated and
  committed atomically.
- **Presets live in NVS** with a versioned magic/length/CRC blob and an explicit autoplay flag;
  absent/corrupt data fails silent.
- **Binary, versioned, little-endian protocol** over a custom 128-bit GATT service: frame header
  with version, type, sequence, length, payload and CRC-16; split into ≤20-byte-safe chunks for
  transport; explicit ACKs for state-changing commands; coalesced idempotent live updates; status
  notifications. Exact bytes and opcodes are defined in `docs/protocol.md` by issue W1.
- **Live output is leased to the link:** live commands/heartbeats refresh a lease; on disconnect or
  lease expiry the engine ramps all motors to silence. Only an explicitly STARTed sequence is
  autonomous.
- **No security/pairing in v0.1:** the device is a local toy; anyone in BLE range can connect. This
  is documented, not a hidden property.

## Trade-off

| Option | Why rejected / kept |
|---|---|
| **Chosen:** binary protocol + device engine/sequencer | Small frames fit 20-byte chunks; deterministic timing independent of browser; small firmware/JS codecs testable against shared hex fixtures. Cost: both sides must be kept in lockstep with `docs/protocol.md`; no human-readable traffic in a BLE scanner (mitigated by fixture tests and optional debug logging). |
| JSON over BLE (Nordic UART style) | Easy to read, but a single motor update is ~100–150 bytes of JSON even before chunking; chunk reassembly with no MTU guarantee means many writes; parsing/validation on an embedded target is heavier; decimal floats invite unit ambiguity. |
| Streaming WAV/audio frames over BLE (GATT write file / Nordic UART) | Explicitly refused (docs/00-brief.md): not an audio transport, drops happen under browser throttling, no autonomous playback, and it would require a host to stay connected. |
| Web Audio in the browser synthesizing and streaming | Same problems plus latency jitter; the device would be a dumb DAC. |
| Parameter change via separate GATT characteristic per parameter | Many characteristics, unclear atomicity, verbose discovery; one framed command channel is simpler and versionable. |
| No live lease (motors keep last live state forever) | Simple, but a closed laptop or lost link leaves voice coils driven indefinitely — a thermal risk. Sequence playback is the explicit "keep running" mode. |

## Reopen if

- Web Bluetooth unexpectedly exposes a reliable larger MTU/throughput on all target browsers and
  the protocol's chunking/CRC complexity becomes the main defect source → simplify framing, keep
  the command model.
- Users need sample/audio pattern playback (hapStak-style WAV clips) as a first-class feature →
  new ADR: storage in flash, format, mixing with synth, transfer method.
- Sequence capacity or step rate outgrows RAM (more than 128 steps, more than 3 motors) → redesign
  storage/protocol version 2.
