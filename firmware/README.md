# BlueWave firmware

ESP-IDF (C11) firmware for BlueWave, targeting the **WeAct Studio ESP32-S3 Core N16R8**
(ESP32-S3-WROOM-1-N16R8: 16 MB flash, 8 MB octal PSRAM) with target `esp32s3`.

This directory is the ESP-IDF project. By default `main/` runs the BLE GATT live-control
firmware (`BW_APP_MODE=ble`): NimBLE service/characteristics from `docs/protocol.md`,
chunked command transport, host-tested command codec/executor and lease/disconnect safety
on the F1 `std_bringup` output profile (standard Philips 2-slot I2S, 16 kHz, 16-bit mono
left slot on GPIO4/5/6, `active_mask=0x01`, motor 1 only). The F1 self-running sine-sweep
bring-up app remains available with `-DBW_APP_MODE=std_bringup`. The pure synth engine
(F2), pure 128-step sequence engine (F3), and protocol/executor modules are implemented,
including sequence upload/commit/start/stop/status and autonomous playback wired through the
ble_srv executor (`docs/protocol.md` sections 6.3 and 7.3), and NVS preset persistence plus
validated power-up autoplay (`docs/protocol.md` section 7.4, issue #18). The NVS partition is
256 KiB (see `partitions.csv`) and the dedicated namespace is `bw_presets`; remaining I2S profile
selection is still a compile stub owned by later issues.
Pin/wiring and architecture rules live in `docs/` (start with `docs/02-architecture.md`
and `docs/05-hardware.md`).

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
(e.g. `idf.py -DBW_APP_MODE=std_bringup build`). Build outputs go to `firmware/build/`
(ignored by git). If you change `sdkconfig.defaults`, remove the local
`firmware/sdkconfig` before re-running `idf.py set-target esp32s3` to apply new defaults
cleanly.

## Flash and monitor

Connect the WeAct N16R8 over USB, then from `firmware/`:

```sh
idf.py -p <PORT> flash monitor
```

Replace `<PORT>` with the board's serial port. The console runs at 115200 baud. The default
BLE profile logs the I2S bring-up setup plus `GATT service ready; advertising as BlueWave`;
in `std_bringup` mode it logs the compiled sweep configuration (profile, GPIO4/5/6, 16 kHz,
16-bit left-slot layout, start frequency/amplitude, sweep list and version). Bring-up
constants are in `main/bringup_config.h`; edit and reflash to change them. If flashing
fails, hold BOOT, tap RESET, release BOOT to enter download mode, then retry.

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
| `components/i2s_out/` | ESP-IDF I2S backend adapter (`std_bringup` / `tdm8_16`, stub until F1/F4) |
| `components/ble_srv/` | NimBLE GATT transport adapter + pure live-command executor/lease state and host tests |
| `host/` | Host-only CMake/CTest build and assertion header |
| `partitions.csv` | Custom flash layout: 3 MiB app + 256 KiB NVS for presets (`docs/02` §3.6) |
| `sdkconfig.defaults` | Board defaults for the WeAct N16R8 |
| `idf-version.txt` | ESP-IDF pin (`v6.1.1`) |

Target and design rules come from `docs/03-conventions.md`, `docs/05-hardware.md` and the
ADRs. No Arduino/PlatformIO files and no external component-registry dependencies are used.
