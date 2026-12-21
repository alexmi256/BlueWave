# BlueWave firmware

ESP-IDF (C11) firmware for BlueWave, supporting two board variants in one project:

- **`s3` (default)** — **WeAct Studio ESP32-S3 Core N16R8** (ESP32-S3-WROOM-1-N16R8: 16 MB flash,
  8 MB octal PSRAM), target `esp32s3`.
- **`h2`** — **ESP32-H2 SuperMini** (ESP32-H2FH4S: RISC-V single-core up to 96 MHz, 4 MB
  in-package flash, 320 KB SRAM, no PSRAM, no Wi-Fi, Bluetooth 5.3 LE + IEEE 802.15.4), target
  `esp32h2`. Native USB-C Serial/JTAG is on GPIO26/27 (no USB-UART bridge), BOOT is GPIO9, the
  blue LED is GPIO13, the WS2812 RGB LED is GPIO8, and strapping pins are GPIO8/9/25.

This directory is the ESP-IDF project. By default `main/` runs the BLE GATT live-control
firmware (`BW_APP_MODE=ble`, `BW_TRANSPORT=ble`): NimBLE service/characteristics from
`docs/protocol.md`, chunked command transport, host-tested command codec/executor and
lease/disconnect safety. The ESP32-H2 also has a compile-time Zigbee-only transport
(`BW_TRANSPORT=zigbee`, no NimBLE/BT linked) documented in [`docs/07-zigbee.md`](../docs/07-zigbee.md)
and [`docs/zigbee-cluster.md`](../docs/zigbee-cluster.md). The output backend is selected at compile
time with `BW_I2S_PROFILE`:

- `std_bringup` (default): standard Philips 2-slot I2S, 16 kHz, 16-bit mono left slot on
  the board's I2S pins, `active_mask=0x01` (motor 1 only).
- `tdm8_16`: one I2S bus in 8 x 16-bit TDM, 16 kHz, PCM-short 1-BCLK WS pulse, 128 BCLK per
  frame (2.048 MHz BCLK), slots 0-2 enabled for motors 1-3, inactive slots 3-7 zeroed by
  the transmitter, `active_mask=0x07` (same board pins, no MCLK).

Both boards support both profiles; the ESP32-H2 has one I2S peripheral with TDM support
(`SOC_I2S_SUPPORTS_TDM=1`). The board pin set is selected separately with `BW_BOARD` (see
[Board variants and pins](#board-variants-and-pins)); protocol, synth, sequencer, presets and web
behavior are identical across boards and profiles.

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
and `docs/05-hardware.md`; H2 wiring notes are tracked in issue #93).

## Board variants and pins

| Board (`BW_BOARD`) | IDF target | I2S WS/LRC / BCLK / DIN | Flash | PSRAM |
|---|---|---|---|---|
| `s3` (default) | `esp32s3` | GPIO4 / GPIO5 / GPIO6 | 16 MB | 8 MB octal |
| `h2` | `esp32h2` | GPIO10 / GPIO11 / GPIO12 | 4 MB in-package | none |

Both pin sets follow the MAX98357A breakout order **LRC, BCLK, DIN** on consecutive left-header
pins (`WS/LRC < BCLK < DIN`), so a straight 3-pin cable needs no crossed BCLK/LRC wires:
S3 left pins 4/5/6 = GPIO4/5/6 (`docs/05-hardware.md` §2.2); H2 left pins 2/3/4 = GPIO10/11/12
(`IO10`, `IO11`, `IO12`). **Existing wired S3 harnesses must swap the LRC and BCLK wires**
(old BCLK=GPIO4/LRC=GPIO5 → new LRC=GPIO4/BCLK=GPIO5; DIN unchanged). On the ESP32-H2 SuperMini,
GPIO10/11/12 are LP GPIOs with no flash, strapping, USB, UART or LED conflict. H2 integration avoids GPIO6/7 and GPIO15-21
(in-package flash; GPIO6 is not broken out), GPIO8 (WS2812 RGB + strapping), GPIO9 (BOOT +
strapping), GPIO13 (blue LED), GPIO23/24 (UART0), GPIO25 (strapping) and GPIO26/27 (native USB).
The H2 board's 3.3 V LDO is rated ~500 mA: power amplifier `VIN` from the 5 V rail, never from
`3V3`.

`firmware/CMakeLists.txt` rejects a board/target mismatch: `BW_BOARD=s3` requires
`IDF_TARGET=esp32s3` and `BW_BOARD=h2` requires `IDF_TARGET=esp32h2`. The pin constants live in
`components/i2s_out/include/i2s_board.h`; host CTest compiles `std_bringup` and `tdm8_16` frame
tests once for each board pin set.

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
- S3 board defaults are in [`sdkconfig.defaults`](sdkconfig.defaults): `esp32s3`, 16 MB flash,
  octal PSRAM at 80 MHz, NimBLE and the custom partition table.
- H2 board defaults are in [`sdkconfig.defaults.h2`](sdkconfig.defaults.h2): `esp32h2`, 4 MB
  flash, no SPIRAM/PSRAM, the same NimBLE settings and custom partition table, plus the native
  USB Serial/JTAG console (`CONFIG_ESP_CONSOLE_USB_SERIAL_JTAG=y`) so boot logs and flashing work
  over the H2's USB-C port.
- H2 Zigbee defaults are in [`sdkconfig.defaults.h2.zigbee`](sdkconfig.defaults.h2.zigbee):
  `esp32h2`, 4 MB flash, no PSRAM/Wi-Fi, USB Serial/JTAG console, `CONFIG_BT_ENABLED=n`, Router
  Zigbee (`CONFIG_ZB_ENABLED=y`, `CONFIG_ZB_ZCZR=y`, `CONFIG_ZB_RADIO_NATIVE=y`), the minimal
  mbedTLS profile from ADR 0006 and the same custom partition table.
- Zigbee SDK dependency: `espressif/esp-zigbee-lib` **2.1.1** (release commit
  `1c634c9f7ded4e36a9ad3a773b73f089733ad64b`, ADR 0006), declared in
  `components/zigbee_srv/idf_component.yml` and locked in [`dependencies.lock`](dependencies.lock).
  Only `BW_TRANSPORT=zigbee` enables the component manager and downloads the ~206 MB component;
  S3/H2 BLE builds exclude `zigbee_srv`, disable the component manager and remain offline.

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

From `firmware/`. The **default S3 workflow is unchanged**:

```sh
idf.py set-target esp32s3
idf.py build
```

`BW_TRANSPORT` selects the transport at configure time: `ble` (default, S3 and H2) or `zigbee`
(H2 only; `BW_BOARD=s3` with `zigbee` is rejected at configure). `BW_APP_MODE` selects the app
profile at configure time: `ble` (default) or `std_bringup` (e.g.
`idf.py -DBW_APP_MODE=std_bringup build`; `std_bringup` is BLE-only, Zigbee requires
`BW_APP_MODE=ble`). `BW_I2S_PROFILE` selects the output profile: `std_bringup` (default) or
`tdm8_16`:

```sh
idf.py -DBW_I2S_PROFILE=tdm8_16 build
idf.py -DBW_I2S_PROFILE=std_bringup build
```

The profile is compiled into the firmware and reported in `DeviceInfo`/`Status`
(`active_mask` `0x07` for `tdm8_16`, `0x01` for `std_bringup`) and in the boot log.
Build outputs go to `firmware/build/` (ignored by git). If you change `sdkconfig.defaults`,
remove the local `firmware/sdkconfig` before re-running `idf.py set-target esp32s3` to apply
new defaults cleanly.

### Explicit build commands for both boards and profiles

For builds that live side by side (and so an H2 `set-target` never clobbers the S3
`firmware/sdkconfig`), give each variant its own build directory and `SDKCONFIG`. Set
`SDKCONFIG_DEFAULTS` to the board's defaults file on both `set-target` and `build`:

```sh
# S3, std_bringup (example; same pattern with tdm8_16 and build/s3-tdm)
idf.py -B build/s3-std -DBW_BOARD=s3 -DBW_I2S_PROFILE=std_bringup \
  -DSDKCONFIG=build/s3-std/sdkconfig -DSDKCONFIG_DEFAULTS=sdkconfig.defaults \
  set-target esp32s3
idf.py -B build/s3-std -DBW_BOARD=s3 -DBW_I2S_PROFILE=std_bringup \
  -DSDKCONFIG=build/s3-std/sdkconfig -DSDKCONFIG_DEFAULTS=sdkconfig.defaults \
  build

# S3, tdm8_16
idf.py -B build/s3-tdm -DBW_BOARD=s3 -DBW_I2S_PROFILE=tdm8_16 \
  -DSDKCONFIG=build/s3-tdm/sdkconfig -DSDKCONFIG_DEFAULTS=sdkconfig.defaults \
  set-target esp32s3
idf.py -B build/s3-tdm -DBW_BOARD=s3 -DBW_I2S_PROFILE=tdm8_16 \
  -DSDKCONFIG=build/s3-tdm/sdkconfig -DSDKCONFIG_DEFAULTS=sdkconfig.defaults \
  build

# H2 SuperMini, std_bringup
idf.py -B build/h2-std -DBW_BOARD=h2 -DBW_I2S_PROFILE=std_bringup \
  -DSDKCONFIG=build/h2-std/sdkconfig -DSDKCONFIG_DEFAULTS=sdkconfig.defaults.h2 \
  set-target esp32h2
idf.py -B build/h2-std -DBW_BOARD=h2 -DBW_I2S_PROFILE=std_bringup \
  -DSDKCONFIG=build/h2-std/sdkconfig -DSDKCONFIG_DEFAULTS=sdkconfig.defaults.h2 \
  build

# H2 SuperMini, tdm8_16
idf.py -B build/h2-tdm -DBW_BOARD=h2 -DBW_I2S_PROFILE=tdm8_16 \
  -DSDKCONFIG=build/h2-tdm/sdkconfig -DSDKCONFIG_DEFAULTS=sdkconfig.defaults.h2 \
  set-target esp32h2
idf.py -B build/h2-tdm -DBW_BOARD=h2 -DBW_I2S_PROFILE=tdm8_16 \
  -DSDKCONFIG=build/h2-tdm/sdkconfig -DSDKCONFIG_DEFAULTS=sdkconfig.defaults.h2 \
  build

# H2 SuperMini Zigbee-only, std_bringup (no NimBLE; first run fetches SDK 2.1.1)
idf.py -B build/h2-zb-std -DBW_TRANSPORT=zigbee -DBW_BOARD=h2 \
  -DBW_I2S_PROFILE=std_bringup \
  -DSDKCONFIG=build/h2-zb-std/sdkconfig \
  -DSDKCONFIG_DEFAULTS=sdkconfig.defaults.h2.zigbee \
  set-target esp32h2
idf.py -B build/h2-zb-std -DBW_TRANSPORT=zigbee -DBW_BOARD=h2 \
  -DBW_I2S_PROFILE=std_bringup \
  -DSDKCONFIG=build/h2-zb-std/sdkconfig \
  -DSDKCONFIG_DEFAULTS=sdkconfig.defaults.h2.zigbee \
  build

# H2 SuperMini Zigbee-only, tdm8_16 (same with build/h2-zb-tdm and tdm8_16)
idf.py -B build/h2-zb-tdm -DBW_TRANSPORT=zigbee -DBW_BOARD=h2 \
  -DBW_I2S_PROFILE=tdm8_16 \
  -DSDKCONFIG=build/h2-zb-tdm/sdkconfig \
  -DSDKCONFIG_DEFAULTS=sdkconfig.defaults.h2.zigbee \
  set-target esp32h2
idf.py -B build/h2-zb-tdm -DBW_TRANSPORT=zigbee -DBW_BOARD=h2 \
  -DBW_I2S_PROFILE=tdm8_16 \
  -DSDKCONFIG=build/h2-zb-tdm/sdkconfig \
  -DSDKCONFIG_DEFAULTS=sdkconfig.defaults.h2.zigbee \
  build
```

See [`docs/07-zigbee.md`](../docs/07-zigbee.md) for the exact Zigbee flash/monitor command, memory
measurements, differences vs BLE and open hardware-validation items.

The shared [`partitions.csv`](partitions.csv) layout ends at `0x351000` (3 MiB `factory` app +
256 KiB NVS + 4 KiB `phy_init`), which fits both the 16 MB S3 flash and the 4 MB H2 flash;
`check_sizes` verifies the binary fits the app partition at build time. The board/target mismatch
check fails configure with a clear error if `BW_BOARD` and `IDF_TARGET` disagree.

## Flash and monitor

Connect the board over USB, then from `firmware/`:

```sh
# S3 (WeAct USB-C labelled UART, CH340/CH343 USB-UART bridge)
idf.py -p /dev/ttyUSB0 flash monitor

# H2 SuperMini (native USB-C Serial/JTAG, no USB-UART bridge; appears as /dev/ttyACM0)
idf.py -B build/h2-std -DBW_BOARD=h2 -DBW_I2S_PROFILE=std_bringup \
  -DSDKCONFIG=build/h2-std/sdkconfig -DSDKCONFIG_DEFAULTS=sdkconfig.defaults.h2 \
  -p /dev/ttyACM0 flash monitor

# H2 SuperMini Zigbee-only (same port/BOOT GPIO9; no board was flashed in #99/#100)
idf.py -B build/h2-zb-std -DBW_TRANSPORT=zigbee -DBW_BOARD=h2 \
  -DBW_I2S_PROFILE=std_bringup \
  -DSDKCONFIG=build/h2-zb-std/sdkconfig \
  -DSDKCONFIG_DEFAULTS=sdkconfig.defaults.h2.zigbee \
  -p /dev/ttyACM0 flash monitor
```

Replace `/dev/ttyUSB0` and `/dev/ttyACM0` with the board's actual serial port. The console runs at
115200 baud. For a manual H2 flash, the tool is `esptool --chip esp32h2` (the `idf.py` build
output prints the full `python -m esptool --chip esp32h2 ... write-flash` command with the
bootloader, partition table and app offsets for that build directory).

If flashing fails on either board, hold **BOOT**, tap **RESET**, release **BOOT** to enter
download mode, then retry. On the H2 SuperMini BOOT is GPIO9; on the S3 BOOT is GPIO0.

The BLE app logs the compiled board/profile, I2S GPIO pins, sample rate, slot layout/frame
length, active mask and `GATT service ready; advertising as BlueWave`; in `std_bringup` app
mode it also logs the compiled sweep configuration (board, profile, active mask, I2S pins,
16 kHz, 16-bit left-slot layout, start frequency/amplitude, sweep list and version). Bring-up
constants are in `main/bringup_config.h`; edit and reflash to change them.

**H2 hardware validation is pending the owner** (issue #92 provides firmware support, pins,
config and CI builds only; no H2 board was flashed or tested in the issue work). Do not flash an
H2 image to an S3 board or vice versa; the build/target checks and separate build directories
above keep the images apart.

## Memory notes

Measured with ESP-IDF v6.1.1 (`idf.py size` in the four variant build directories; no H2
hardware validation claimed):

| Variant | App `.bin` | Total image | Flash Code | DIRAM used / total | DIRAM free | App partition free |
|---|---|---|---|---|---|---|
| `h2` + `std_bringup` | 677,744 B | 677,375 B | 599,478 B | 125,029 / 258,000 B (48.46 %) | 132,971 B | 78 % |
| `h2` + `tdm8_16` | 678,608 B | 678,241 B | 600,344 B | 125,029 / 258,000 B (48.46 %) | 132,971 B | 78 % |
| `s3` + `std_bringup` | 543,664 B | 543,548 B | 345,114 B | 137,518 / 341,760 B (40.24 %) | 204,242 B | 83 % |
| `s3` + `tdm8_16` | 544,416 B | 544,300 B | 345,546 B | 137,518 / 341,760 B (40.24 %) | 204,242 B | 83 % |

H2 bootloader is 21,248 B and its partition table 3,072 B. The H2's 320 KB SRAM leaves
~133 KB of static DIRAM headroom (48.5 % used) with NimBLE enabled; app flash usage is ~0.68 MB
of the 3 MiB factory partition. Both H2 profiles (`std_bringup` and `tdm8_16`) link cleanly; H2
runtime/heap behavior and TDM output remain pending owner hardware validation.

H2 Zigbee-only builds (`BW_TRANSPORT=zigbee`, no NimBLE/BT linked; measured with ESP-IDF v6.1.1
and ESP-Zigbee-SDK 2.1.1, same toolchain; no hardware validation claimed):

| Variant | App `.bin` | Flash Code | DIRAM used / total | DIRAM free | App partition free |
|---|---|---|---|---|---|
| `h2` zigbee + `std_bringup` | 585,200 B | 524,408 B | 91,177 / 258,000 B (35.34 %) | 166,823 B | 81 % |
| `h2` zigbee + `tdm8_16` | 586,080 B | 525,280 B | 91,177 / 258,000 B (35.34 %) | 166,823 B | 81 % |

The Zigbee builds free 166,823 B of static DIRAM (about 33 KiB more than H2 BLE after adding the
Zigbee stack and `zigbee_srv` because NimBLE is absent), verify zero NimBLE symbols in the ELF and
use the same shared 3 MiB factory/256 KiB NVS layout. Details and exact commands are in
[`docs/07-zigbee.md`](../docs/07-zigbee.md).

## Host tests

Pure modules (`protocol`, `synth`, `sequencer`, `presets`, `i2s_out` frame packing and board
pin sets, plus the `zigbee_srv` pure bridge/patterns: attribute table/validation, live/mute/master/
all-stop, Pattern/Random bounds and lifecycle, persistence codec, watchdog/network-loss fail-safe,
fitted-mask, limiter, lock-free hand-off and no-allocation) have CTest targets that build on the host with only CMake, a C11 compiler, Threads and CTest (no
ESP-IDF or Zigbee SDK needed). The minimal assertion harness is
[`host/include/bw_test.h`](host/include/bw_test.h). The `i2s_out` suite is compiled once for `s3`
and once for `h2` to check both pin sets and both output profiles. The suite has 119 cases (109
existing + 10 `zigbee_srv`).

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

The script configures and runs the host CTest suite, runs the default S3 workflow
(`idf.py set-target esp32s3 && idf.py build`) in `firmware/`, and runs `node --test tests/web/`,
exiting non-zero on any failure. It matches the `firmware-host-tests`, `firmware-build` and
`web-tests` jobs in `.github/workflows/ci.yml`; the CI `firmware-build` job builds all four BLE
variants (S3/H2 × `std_bringup`/`tdm8_16`) plus both H2 Zigbee variants (`BW_TRANSPORT=zigbee`,
`sdkconfig.defaults.h2.zigbee`) with the separate build directories and `SDKCONFIG` paths shown
above. To check the BLE or Zigbee H2 builds locally, run the explicit build commands.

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
| `components/i2s_out/` | Board pin selection (`include/i2s_board.h`: S3/H2) and compile-time I2S output profiles (`std_bringup` / `tdm8_16`): pure frame packing/constants (`i2s_frame.c`) + ESP-IDF adapter (`i2s_out.c`) and host tests |
| `components/ble_srv/` | NimBLE GATT transport adapter + pure live-command executor/lease state and host tests (NimBLE adapter excluded on `BW_TRANSPORT=zigbee`) |
| `components/zigbee_srv/` | Pure Zigbee cluster/bridge state, validation, watchdog and lock-free hand-off (`zigbee_bridge.c`) + ESP-Zigbee-SDK adapter (`zigbee_srv.c`), manifest and host tests |
| `host/` | Host-only CMake/CTest build and assertion header |
| `partitions.csv` | Custom flash layout shared by S3/H2: 3 MiB app + 256 KiB NVS for presets/Zigbee datasets (`docs/02` §3.6) |
| `sdkconfig.defaults` | Board defaults for the WeAct ESP32-S3 N16R8 (`s3`, BLE) |
| `sdkconfig.defaults.h2` | Board defaults for the ESP32-H2 SuperMini (`h2`, BLE) |
| `sdkconfig.defaults.h2.zigbee` | Board defaults for the ESP32-H2 SuperMini Zigbee transport (`BW_TRANSPORT=zigbee`, Router, no NimBLE) |
| `dependencies.lock` | Locked Zigbee SDK registry dependency (`espressif/esp-zigbee-lib` 2.1.1, IDF 6.1.1) |
| `idf-version.txt` | ESP-IDF pin (`v6.1.1`) |

Target and design rules come from `docs/03-conventions.md`, `docs/05-hardware.md`, the ADRs and
[`docs/07-zigbee.md`](../docs/07-zigbee.md) / [`docs/zigbee-cluster.md`](../docs/zigbee-cluster.md).
No Arduino/PlatformIO files are used. The only external component-registry dependency is the
pinned Zigbee SDK above, and only the `BW_TRANSPORT=zigbee` build enables the component manager.
