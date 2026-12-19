# ADR 0002 — Firmware on ESP-IDF (C), pinned, with host-testable pure modules

- **Status:** Accepted
- **Date:** 2026-12-18

## Context

The ESP32-S3 firmware must generate three synth voices at audio rate, run an autonomous sequencer,
serve a NimBLE GATT connection with chunked binary commands, persist presets in NVS, and emit I2S
TDM frames. The planning research also surfaced that the hapStak reference code is tied to a very
old Arduino-ESP32 environment (Arduino IDE 1.8.19 / ESP32 core 1.0.6), while the modern ESP-IDF
docs expose the TDM slot configuration we need directly (docs/01-research-findings.md).

## Decision

- Use **ESP-IDF (C11)** targeting `esp32s3`, pinned to **v6.1.1** (recorded in
  `firmware/idf-version.txt` and matched by the CI Docker image). Re-evaluate only at a deliberate
  upgrade PR.
- Structure the project so pure logic (synth, sequencer, protocol codec, preset serialization) is
  separate from ESP-IDF adapters and compiled for the host under CMake/CTest with Unity or an
  equivalent lightweight assertion harness; no Arduino/PlatformIO layer.
- Use only components bundled with ESP-IDF: I2S driver (`driver/i2s_tdm.h` etc.), NimBLE, NVS,
  FreeRTOS. No external component registry dependencies in v0.1.

## Trade-off

| Option | Why rejected / kept |
|---|---|
| **Chosen:** ESP-IDF C with pinned version | Native TDM API (`i2s_tdm_slot_config_t`, PCM-short slot config, `total_slot`/`skip_mask`), NimBLE and NVS; reproducible CI via the `espressif/idf` image; host tests possible for pure modules. Cost: contributors need the IDF toolchain and CMake familiarity; flashing via `idf.py`/esptool rather than Arduino IDE. |
| Arduino core (PlatformIO or Arduino IDE) | Familiarity, but the I2S Arduino wrapper does not expose the TDM slot/frame configuration we rely on; we would fall back to raw IDF calls anyway, inside a less reproducible environment. The hapStak demo's old toolchain is a cautionary example. |
| MicroPython / CircuitPython | No stable audio-rate multi-voice synthesis + TDM + low-latency BLE control in one loop guaranteed; not suitable for the real-time engine. |
| Rust (`esp-hal`) | Interesting, but the team/kit target is standard ESP-IDF examples and the TDM surface is less documented; extra bootstrap risk for no requirement gain. |

## Reopen if

- ESP-IDF 7.x removes or changes the I2S TDM API we depend on, or v6.1.x cannot be installed in CI
  with an acceptable image size/time → evaluate a deliberate pin bump.
- A concrete requirement appears that NimBLE-in-IDF cannot meet (e.g. specific throughput/security
  feature) → reassess the BLE stack with an ADR before changing frameworks.
