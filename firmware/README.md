# BlueWave firmware

ESP-IDF (C11) firmware for BlueWave, targeting the **WeAct Studio ESP32-S3 Core N16R8**
(ESP32-S3-WROOM-1-N16R8: 16 MB flash, 8 MB octal PSRAM) with target `esp32s3`.

This directory is the ESP-IDF project. By default `main/` runs the BLE GATT live-control
firmware (`BW_APP_MODE=ble`): NimBLE service/characteristics from `docs/protocol.md`,
chunked command transport, host-tested command codec/executor and lease/disconnect safety.
The output backend is selected at compile time with `BW_I2S_PROFILE`:

- `std_bringup` (default): standard Philips 2-slot I2S, 16 kHz, 16-bit mono left slot on
  GPIO4/5/6, `active_mask=0x01` (motor 1 only).
- `tdm8_16`: one I2S bus in 8 x 16-bit TDM, 16 kHz, PCM-short 1-BCLK WS pulse, 128 BCLK per
  frame (2.048 MHz BCLK), slots 0-2 enabled for motors 1-3, inactive slots 3-7 zeroed by
  the transmitter, `active_mask=0x07` (same GPIO4/5/6, no MCLK).

Both profiles share the same three-voice synth render seam and BLE/protocol stack. The F1
self-running sine-sweep bring-up app remains available with `-DBW_APP_MODE=std_bringup`
(requires `BW_I2S_PROFILE=std_bringup`). The pure synth engine (F2), pure 128-step sequence
engine (F3), and protocol/executor modules are implemented, including sequence
upload/commit/start/stop/status and autonomous playback wired through the ble_srv executor
(`docs/protocol.md` sections 6.3 and 7.3), and NVS preset persistence plus validated power-up
autoplay (`docs/protocol.md` section 7.4, issue #18). The production drive ceiling is 100 %
(`INFO.max_amplitude_pct=100`, no bench override) with the per-motor continuous time limiter
(>50 % for 5 s, >75 % for 2.5 s, 20 ms click-free clamp; `docs/05-hardware.md` §4.1, issue #10). The NVS partition is 256 KiB (see
`partitions.csv`) and the dedicated namespace is `bw_presets`.
Pin/wiring and architecture rules live in `docs/` (start with `docs/02-architecture.md`
and `docs/05-hardware.md`).

## Drive limits (H5, issue #10)

The production amplitude ceiling is **100 %** (`INFO.max_amplitude_pct = 100`,
`BW_AMPLITUDE_CEILING_DEFAULT_PCT`). Continuous thermal protection is a per-motor firmware limiter in
`components/synth/include/safety_limits.h`: requested/effective amplitude above **50 %** is capped to
≤ 50 % after **5 s**, above **75 %** is capped to ≤ 75 % after **2.5 s** and ≤ 50 % at 5 s, with a
20 ms de-click ramp reaching each cap by the deadline. Timers reset per threshold rules (≤ 50 % both,
≤ 75 % only the > 75 % timer, off/silent/unfitted both), stored targets/status are unchanged, and
the limiter applies uniformly to live control, firmware patterns, sequences and autoplay. Measured
owner data, caveats, duty/failure guidance and 20–250 Hz tactile / 20–1000 Hz valid frequency notes
are in `docs/05-hardware.md` §4.1 and `docs/protocol.md` §5.3; host CTest covers the limits.

Firmware pattern primitives (`docs/protocol.md` §7.6) support kinds 1–4 plus the Random Sequence
kind 5 stepped generator (`components/synth/pattern_random.c`, 26-byte `RandomParams` envelope,
segments generated on the 16 kHz clock with a phase-continuous 50 ms crossfade). `GET_FEATURES`
(opcode `0x17`) reports bit0 `RANDOM_PATTERN`; real firmware seeds the pure generator from
`esp_random()` at pattern start while host tests inject deterministic RNG streams.

## Toolchain pin

- ESP-IDF **v6.1.1**, recorded in [`idf-version.txt`](idf-version.txt).
- Matching CI image: `espressif/idf:v6.1.1` (CI is added by issue D1 and must use the same pin).
- Default board configuration is in [`sdkconfig.defaults`](sdkconfig.defaults):
  `esp32s3`, 16 MB flash, octal PSRAM at 80 MHz.

A local ESP-IDF v6.1.1 checkout can be activated with:

```sh
. "$IDF_PATH/export.sh"
```

or use the container:

```sh
docker run --rm -v "$PWD":/project -w /project/firmware \
  espressif/idf:v6.1.1 bash -c 'idf.py set-target esp32s3 && idf.py build'
```

## Build

From `firmware/`:

```sh
idf.py set-target esp32s3
idf.py build
```

`BW_APP_MODE` selects the app profile at configure time: `ble` (default) or `std_bringup`
(e.g. `idf.py -DBW_APP_MODE=std_bringup build`). `BW_I2S_PROFILE` selects the output
profile: `std_bringup` (default) or `tdm8_16`:

```sh
idf.py -DBW_I2S_PROFILE=tdm8_16 build
idf.py -DBW_I2S_PROFILE=std_bringup build
```

The profile is compiled into the firmware and reported in `DeviceInfo`/`Status`
(`active_mask` `0x07` for `tdm8_16`, `0x01` for `std_bringup`) and in the boot log.
Build outputs go to `firmware/build/` (ignored by git). If you change `sdkconfig.defaults`,
remove the local `firmware/sdkconfig` before re-running `idf.py set-target esp32s3` to apply
new defaults cleanly.

## Flash and monitor

Connect the WeAct N16R8 over USB, then from `firmware/`:

```sh
idf.py -p <PORT> flash monitor
```

Replace `<PORT>` with the board's serial port. The console runs at 115200 baud. The BLE app
logs the compiled I2S profile, GPIO4/5/6, sample rate, slot layout/frame length, active
mask and `GATT service ready; advertising as BlueWave`; in `std_bringup` app mode it also
logs the compiled sweep configuration (profile, active mask, GPIO4/5/6, 16 kHz, 16-bit
left-slot layout, start frequency/amplitude, sweep list and version). Bring-up constants
are in `main/bringup_config.h`; edit and reflash to change them. If flashing fails, hold
BOOT, tap RESET, release BOOT to enter download mode, then retry.

## Host tests

Pure modules (`protocol`, `synth`, `sequencer`, `presets`, `i2s_out` frame packing) have
CTest targets that build on the host with only CMake, a C11 compiler and CTest (no ESP-IDF
needed). The minimal assertion harness is [`host/include/bw_test.h`](host/include/bw_test.h).

From `firmware/`:

```sh
cmake -S host -B host/build
cmake --build host/build
ctest --test-dir host/build --output-on-failure
```

Host build output stays under `firmware/host/build/` (ignored by git).

## Local check (CI)

From the repository root, with the ESP-IDF v6.1.1 environment sourced so `idf.py` is on
`PATH`:

```sh
bash tools/check.sh
```

The script configures and runs the host CTest suite, runs
`idf.py set-target esp32s3 && idf.py build` in `firmware/`, and runs `node --test tests/web/`,
exiting non-zero on any failure. It matches the three CI jobs (`firmware-host-tests`,
`firmware-build` and `web-tests`) defined in `.github/workflows/ci.yml`.

## Preset NVS and test hook

Presets are stored in the dedicated NVS namespace `bw_presets`: `slot00`..`slot15` hold the
BWP1-format blobs (versioned, length-checked, CRC-16 protected; max 3366 B each) and `autoplay`
holds the versioned+CRC enabled flag and name. Boot opens/reads NVS on the main task before the
audio task exists; subsequent BLE preset commands run on a dedicated `bw_presets` worker task so
the audio/render task never performs flash/NVS I/O. The partition table reserves 256 KiB for NVS
(`partitions.csv`), documented with the budget in `docs/02-architecture.md` §3.6. For a
corrupt-blob bench check, configure with `idf.py -DBW_TEST_CORRUPT_AUTOPLAY_BLOB=ON build` (project
option in `CMakeLists.txt`) to flip the stored CRC on every NVS slot read; boot must then stay
silent and report `ERR_PRESET_INVALID` on reconnect. Do not enable the hook in a release build;
reconfigure with `-D...=OFF` (or remove `build/`) afterwards.

## Layout

| Path | Role |
|---|---|
| `main/` | `app_main` app selection (BLE live control / F1 bring-up), pure control wrapper and `BLUEWAVE_VERSION` (`include/bluewave_version.h`) |
| `components/protocol/` | Pure protocol frame/chunk codec, reassembly, command validation and host tests |
| `components/synth/` | Pure 3-voice synth engine, shared `safety_limits.h` header and host tests (F2) |
| `components/sequencer/` | Pure 128-step sequence engine (staging/active tables, looping, sample-accurate stepping) + host tests (F3) |
| `components/presets/` | Pure BWP1 preset serialization/store, thin NVS adapter (`presets_nvs.c`) and host tests |
| `components/i2s_out/` | Compile-time I2S output profiles (`std_bringup` / `tdm8_16`): pure frame packing/constants (`i2s_frame.c`) + ESP-IDF adapter (`i2s_out.c`) and host tests |
| `components/ble_srv/` | NimBLE GATT transport adapter + pure live-command executor/lease state and host tests |
| `host/` | Host-only CMake/CTest build and assertion header |
| `partitions.csv` | Custom flash layout: 3 MiB app + 256 KiB NVS for presets (`docs/02` §3.6) |
| `sdkconfig.defaults` | Board defaults for the WeAct N16R8 |
| `idf-version.txt` | ESP-IDF pin (`v6.1.1`) |

Target and design rules come from `docs/03-conventions.md`, `docs/05-hardware.md` and the
ADRs. No Arduino/PlatformIO files and no external component-registry dependencies are used.
