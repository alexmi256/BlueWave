# BlueWave firmware

ESP-IDF (C11) firmware for BlueWave, targeting the **WeAct Studio ESP32-S3 Core N16R8**
(ESP32-S3-WROOM-1-N16R8: 16 MB flash, 8 MB octal PSRAM) with target `esp32s3`.

This directory is the ESP-IDF project. `main/` runs the F1 single-motor bring-up firmware
(`std_bringup`: standard Philips 2-slot I2S, 16 kHz, 16-bit mono in the left slot on
GPIO4/5/6, faded sine sweep at a conservative <= 10 % amplitude). The pure 3-voice synth
engine and shared limits header (F2) and the pure 128-step sequence engine (F3) are
implemented; protocol, presets, I2S and BLE logic are compile stubs owned by later issues;
pin/wiring and architecture rules live in `docs/` (start with `docs/02-architecture.md` and
`docs/05-hardware.md`).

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

Build outputs go to `firmware/build/` (ignored by git). If you change `sdkconfig.defaults`,
remove the local `firmware/sdkconfig` before re-running `idf.py set-target esp32s3` to apply
new defaults cleanly.

## Flash and monitor

Connect the WeAct N16R8 over USB, then from `firmware/`:

```sh
idf.py -p <PORT> flash monitor
```

Replace `<PORT>` with the board's serial port. The console runs at 115200 baud and logs
the compiled `std_bringup` configuration at boot (profile, GPIO4/5/6, 16 kHz, 16-bit
left-slot layout, start frequency/amplitude, sweep list and version). Bring-up constants
(frequency, amplitude, ramp, sweep list/dwell/gap) are in `main/bringup_config.h`; edit
and reflash to change them. If flashing fails, hold BOOT, tap RESET, release BOOT to enter
download mode, then retry.

## Host tests

Pure modules (`protocol`, `synth`, `sequencer`, `presets`) have CTest targets that build
on the host with only CMake, a C11 compiler and CTest (no ESP-IDF needed). The minimal
assertion harness is [`host/include/bw_test.h`](host/include/bw_test.h).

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

## Layout

| Path | Role |
|---|---|
| `main/` | `app_main` boot skeleton and `BLUEWAVE_VERSION` (`include/bluewave_version.h`) |
| `components/protocol/` | Pure protocol codec boundary + host test (stub until W1) |
| `components/synth/` | Pure 3-voice synth engine, shared `safety_limits.h` header and host tests (F2) |
| `components/sequencer/` | Pure 128-step sequence engine (staging/active tables, looping, sample-accurate stepping) + host tests (F3) |
| `components/presets/` | Pure versioned/CRC preset serialization boundary + host test (stub until F7) |
| `components/i2s_out/` | ESP-IDF I2S backend adapter (`std_bringup` / `tdm8_16`, stub until F1/F4) |
| `components/ble_srv/` | NimBLE GATT server adapter (stub until F5/F6) |
| `host/` | Host-only CMake/CTest build and assertion header |
| `sdkconfig.defaults` | Board defaults for the WeAct N16R8 |
| `idf-version.txt` | ESP-IDF pin (`v6.1.1`) |

Target and design rules come from `docs/03-conventions.md`, `docs/05-hardware.md` and the
ADRs. No Arduino/PlatformIO files and no external component-registry dependencies are used.
