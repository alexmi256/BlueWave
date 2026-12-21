# 07 — ESP32-H2 Zigbee firmware

Zigbee-only BlueWave firmware for the **ESP32-H2 SuperMini**. It is the alternative compile-time
transport to the existing BLE GATT firmware (S3 and H2) and is selected with `BW_TRANSPORT=zigbee`
(`BW_BOARD=h2` only). The device is a Zigbee **Router** on endpoint 1 with the BlueWave custom
cluster `0xFC00`; Home Assistant controls it through Zigbee2MQTT.

The wire contract — device identity, cluster/attribute IDs, ZCL types/ranges, write semantics,
state machine, watchdog, reporting and factory reset — is authoritative in
[`docs/zigbee-cluster.md`](zigbee-cluster.md). Zigbee2MQTT converter
[`integrations/zigbee2mqtt/bluewave.js`](../integrations/zigbee2mqtt/bluewave.js) (issue #101)
matches that file; install, HA entities, automations and troubleshooting are in
[`docs/07-zigbee-home-assistant.md`](07-zigbee-home-assistant.md). The BLE protocol
([`docs/protocol.md`](protocol.md)) and web app are unchanged and are not part of this build.

## 1. What is in this build

- **Transport selected at configure time:** `BW_TRANSPORT=ble` (default) or `zigbee`.
  `BW_TRANSPORT=zigbee` is accepted only with `BW_BOARD=h2`; `BW_BOARD=s3` + `zigbee` fails configure
  with a clear error. Existing S3/H2 BLE `std_bringup`/`tdm8_16` builds, pins, profiles and BLE
  protocol/web behavior are unchanged.
- **No NimBLE / BT host linked:** the Zigbee build uses the dedicated
  [`firmware/sdkconfig.defaults.h2.zigbee`](../firmware/sdkconfig.defaults.h2.zigbee) defaults
  (`CONFIG_IDF_TARGET="esp32h2"`, 4 MB flash, no PSRAM/Wi-Fi, USB Serial/JTAG console,
  `CONFIG_BT_ENABLED=n`, `CONFIG_ZB_ENABLED=y`, `CONFIG_ZB_ZCZR=y`, `CONFIG_ZB_RADIO_NATIVE=y`, the
  minimal mbedTLS profile from ADR 0006, and the shared `partitions.csv` 3 MiB factory + 256 KiB NVS
  layout). The `ble_srv` component drops its NimBLE adapter and `bt` dependency on this transport;
  `nm`/`.map` checks show no NimBLE symbols and no `components/bt/` objects in the ELF.
- **Pinned Zigbee SDK:** `espressif/esp-zigbee-lib` **2.1.1** from
  `https://components.espressif.com/` (release commit `1c634c9f7ded4e36a9ad3a773b73f089733ad64b`),
  locked in [`firmware/dependencies.lock`](../firmware/dependencies.lock), on the existing
  **ESP-IDF v6.1.1** toolchain/container per [ADR 0006](adr/0006-zigbee-sdk-idf.md). The manifest
  lives in `firmware/components/zigbee_srv/idf_component.yml`. BLE builds exclude `zigbee_srv` and
  disable the component manager, so they do not download, scan or link the ~206 MB Zigbee component.
- **Component `zigbee_srv`:**
  - `zigbee_bridge.c` / `zigbee_bridge.h` — pure, host-testable attribute table, validation,
    live-control/pattern/watchdog/fail-safe state machine, persistence codec, lock-free hand-off
    mailbox/seqlock and snapshot. No Zigbee SDK or ESP-IDF headers in host tests; no dynamic
    allocation.
  - `zigbee_patterns.c` / `zigbee_patterns.h` — pure firmware-side Quick-pattern table (IDs 1–9
    matching the web defaults: 50 % amplitude, 50 ms ramp, phase spread 0) and Random Sequence
    bounds defaults/validation/conversion to kind 5 `RandomParams`.
  - `zigbee_srv.c` / `zigbee_srv.h` — ESP-IDF / ESP-Zigbee-SDK adapter: Router device descriptor,
    endpoint 1, Basic (`BlueWave` / `BlueWave Zigbee` / app/SW version), optional Identify, custom
    manufacturer-specific cluster `0xFC00` (manufacturer code `0x1132`, 38 attributes including
    `pattern_id`/`pattern_active` and the 15 Random bounds attributes), ZCL check/write handlers,
    signal handler, attribute sync/report task, NVS load/save/erase and factory reset. Local sync
    task `ezb_zcl_set_attr_value` calls are task-token guarded (`zigbee_local_guard.h`) so the SDK's
    custom-cluster callbacks do not feed local updates back into the bridge as remote writes
    (issue #109).
  - `test/test_zigbee_bridge.c` — 17 host CTest cases (mapping/validation, boot, silent writes,
    live/mute/master/all_stop, precedence/normalisation, fitted mask, watchdog, network loss,
    H5 limiter, lock-free hand-off, no dynamic allocation, preset table/Random defaults,
    pattern attrs/Random validation, pattern lifecycle/precedence, Random active/fitted/limiter,
    pattern watchdog/network loss, persistence encode/restore/corruption, local sync guard).
- **Shared engine path:** `zigbee_bridge` drives the existing `bw_exec_t`/synth/sequencer/pattern
  path, so the 16 kHz render task, H5 100 % ceiling, per-motor 5 s/2.5 s limiter, ramps and
  unfitted-motor silence rules are the same as BLE for live output, Quick patterns and Random
  Sequence segments.
- **Boot and fail-safe:** boots IDLE/silent with `live_run=false`, `pattern_id=0`, `pattern_active=0`
  and the output gate closed; stored motor/global targets and Random bounds are restored from the
  NVS namespace `bw_zigbee` (50-byte CRC blob) when valid, but patterns/live never auto-resume and
  no preset/sequence autoplay runs. Patterns run autonomously in firmware without an HA heartbeat
  (`live_run=false`); `pattern_id=0` stops with a 300 ms ramp, `live_run=1` preempts a pattern and
  resumes stored live targets, `all_stop` stops both, and mute/master/H5 limits apply to patterns.
  Live output (`live_run=true`) is stopped with a 300 ms ramp within a **30 s + 10 ms block +
  300 ms ramp ≈ 30.31 s** worst-case watchdog; network loss/leave signals stop both live and
  patterns (≈310 ms), latching STOPPED until an explicit new `live_run=1` or `pattern_id` write.
  Exact behavior is in [`docs/zigbee-cluster.md`](zigbee-cluster.md) sections 3.4, 5–6 and 10.

## 2. Differences vs the BLE firmware

| Topic | BLE (S3 and H2) | Zigbee (H2 only) |
|---|---|---|
| Radio/transport | NimBLE GATT, custom 128-bit service, chunked binary protocol | ESP-Zigbee-SDK 802.15.4 Router, endpoint 1, custom cluster `0xFC00` |
| Client | Static GitHub Pages web app (Web Bluetooth) | Zigbee2MQTT / Home Assistant (converter issue #101) |
| Controls | Live, patterns, 128-step sequences, 16 NVS presets, autoplay | Live controls/status/global/all-stop/mute/master/motor blocks, Quick patterns 1–9 and Random Sequence bounds/ID 10, plus NVS settings persistence |
| Sequences/presets | Supported | Deferred to issue #103; no sequence upload or preset/autoplay over Zigbee |
| Link fail-safe | BLE disconnect/heartbeat lease (3 s timeout, 300 ms silence ramp) | Zigbee network-loss signals + 30 s command watchdog (live_run only; patterns run autonomously and are stopped by network loss/all_stop/pattern_id=0) |
| Boot output | Silent unless valid NVS autoplay | Always silent/IDLE; restored stored targets/Random bounds wait for an explicit `live_run=1` or `pattern_id` |
| Firmware image | Links NimBLE (`CONFIG_BT_ENABLED=y`) | No NimBLE/BT host (`CONFIG_BT_ENABLED=n`); links ESP-Zigbee-SDK 2.1.1 |
| Board/target | S3 (default) or H2 | **H2 only**; S3+zigbee rejected at configure |

Both H2 builds use the same board pins and both I2S profiles: `std_bringup` (`active_mask=0x01`,
motor 1 only) and `tdm8_16` (`active_mask=0x07`, motors 1–3), with **WS/LRC = GPIO10, BCLK =
GPIO11, DIN = GPIO12**, no rewiring between profiles. H2 wiring is in
[`docs/06-esp32-h2-supermini.md`](06-esp32-h2-supermini.md). Hardware wiring/drive limits still
come from `docs/05-hardware.md` §3/§4.1 and the shared `safety_limits.h`.

## 3. Build

Prerequisites: ESP-IDF **v6.1.1** (`firmware/idf-version.txt`) and the matching
`espressif/idf:v6.1.1` image. From `firmware/`:

```sh
. "$IDF_PATH/export.sh"
```

The first Zigbee configure/build downloads `espressif/esp-zigbee-lib` 2.1.1 (~206 MB unpacked) into
`firmware/managed_components/` via the ESP-IDF Component Manager; CI caches that directory and the
lock is committed as `firmware/dependencies.lock`. BLE builds do not need network access or the
Zigbee component.

### H2 Zigbee, `std_bringup` (motor 1 only, `active_mask=0x01`)

```sh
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
```

### H2 Zigbee, `tdm8_16` (motors 1–3, `active_mask=0x07`)

```sh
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

`BW_APP_MODE=std_bringup` (the F1 single-motor sweep app) is BLE-only; `BW_TRANSPORT=zigbee`
requires `BW_APP_MODE=ble` (the full live-control app, default). Invalid combinations fail
configure with a clear `FATAL_ERROR` (for example `BW_TRANSPORT=zigbee` with `BW_BOARD=s3`, or
`BW_BOARD=h2` with target `esp32s3`).

The existing S3/H2 BLE commands (`sdkconfig.defaults` / `sdkconfig.defaults.h2`, `BW_BOARD=s3|h2`,
`BW_I2S_PROFILE=std_bringup|tdm8_16`) are unchanged; see [`firmware/README.md`](../firmware/README.md).

## 4. Flash and monitor

Native USB-C Serial/JTAG on the H2 SuperMini appears as `/dev/ttyACM0` (no USB-UART bridge); BOOT
is GPIO9. From `firmware/`, using the build directory for the profile you built:

```sh
# H2 Zigbee std_bringup
idf.py -B build/h2-zb-std -DBW_TRANSPORT=zigbee -DBW_BOARD=h2 \
  -DBW_I2S_PROFILE=std_bringup \
  -DSDKCONFIG=build/h2-zb-std/sdkconfig \
  -DSDKCONFIG_DEFAULTS=sdkconfig.defaults.h2.zigbee \
  -p /dev/ttyACM0 flash monitor

# H2 Zigbee tdm8_16 (same port/command with build/h2-zb-tdm and tdm8_16)
```

If flashing fails, hold **BOOT** (GPIO9), tap **RESET**, release **BOOT**, then retry. The build
prints the exact `python -m esptool --chip esp32h2 ... write-flash` command for that build
directory (`0x0` bootloader, `0x8000` partition table, `0x10000` app). Never flash an H2 image to
an S3 or vice versa. **No H2 board was flashed, erased or hardware-tested in issues #99/#100**
(the `/dev/ttyACM0` board is orchestrator-managed and was not touched).

At boot the Zigbee firmware logs the `BlueWave <version> Zigbee Router`, board, profile and
`active_mask` plus Zigbee stack signals. A factory-new device starts network steering automatically
so it can join the Zigbee2MQTT coordinator network (permit join in Z2M, then interview); see
[`docs/zigbee-cluster.md`](zigbee-cluster.md) for attributes, reports, factory reset and fail-safe
behavior. On the first network join the coordinator may need to interview/read attributes; the Z2M
converter (issue #101) must match manufacturer `BlueWave`, model `BlueWave Zigbee` and custom
cluster `0xFC00` manufacturer code `0x1132`.

## 5. Memory and build evidence (measured 2026-12-21, ESP-IDF v6.1.1)

Both Zigbee variants (with #100 patterns/Random attributes + persistence codec/NVS adapter) built
cleanly (`idf.py size`; no H2 runtime/heap measurement claimed):

| H2 Zigbee variant | App `.bin` | Flash Code | DIRAM used / total | DIRAM free | App partition free |
|---|---:|---:|---:|---:|---:|
| `std_bringup` | 585,200 B | 524,408 B | 91,177 / 258,000 B (35.34 %) | **166,823 B** | 81 % |
| `tdm8_16` | 586,080 B | 525,280 B | 91,177 / 258,000 B (35.34 %) | **166,823 B** | 81 % |

Bootloader is 21,248 B (`0x5300`) and the partition table is 3,072 B, identical to the BLE H2
builds; both fit the 3 MiB `factory` partition (`partitions.csv`, ends at `0x351000`) in the 4 MB
flash with 81 % app-partition headroom. For comparison, the unchanged H2 BLE builds measure
677,744 B (`std_bringup`) / 678,608 B (`tdm8_16`) app `.bin` and 125,029 / 258,000 B DIRAM used
(132,971 B free). The Zigbee build frees **166,823 B static DIRAM** (~33 KiB more than H2 BLE
because NimBLE is absent) after adding the ESP-Zigbee stack, full BlueWave engine, I2S backend and
`zigbee_srv` bridge/adapter/patterns/persistence. Compared with #99, #100 adds ~6.5–6.8 KiB app
`.bin` and 408 B static DIRAM (pattern table/attributes/persistence codec; NVS blob is 50 B).
This is a static build-size measurement, not a heap/runtime result; three tasks (render 8 KiB,
Zigbee mainloop 4 KiB, attribute sync 4 KiB) plus Zigbee stack runtime heap still need owner
hardware validation.

No NimBLE/BT host is linked: `CONFIG_BT_ENABLED` is not set in the generated sdkconfig, the ELF
symbol table contains zero `nimble`/`ble_gap_`/`ble_hs_`/`ble_gatt`/`esp_ble`/`bluedroid` symbols,
and the map has zero `/components/bt/` objects. `esp_zigbee`/`ezb_` symbols are present (~150 in
`nm`). The four existing S3/H2 BLE variants build unchanged and still link NimBLE.

## 6. CI and local checks

`.github/workflows/ci.yml` keeps the existing `firmware-build` job name and adds H2 Zigbee
`std_bringup` and `tdm8_16` steps in the same `espressif/idf:v6.1.1` container, using
`sdkconfig.defaults.h2.zigbee`, `BW_TRANSPORT=zigbee`, separate build directories and a cache for
`firmware/managed_components` keyed on `firmware/dependencies.lock`. The existing S3/H2 BLE
`std_bringup`/`tdm8_16` steps, `firmware-host-tests` (now 126 CTest cases: 109 existing + 17
`zigbee_srv` tests) and `web-tests` (268 existing web Node tests plus 10 Zigbee2MQTT converter tests
in `tests/zigbee/`) are preserved. `tools/check.sh` still runs the default S3 BLE build, host
CTest, web tests and the converter tests; the H2 Zigbee `std_bringup`/`tdm8_16` builds were run
locally with the explicit commands above in ESP-IDF v6.1.1 (no hardware flash). CI runs the same
H2 Zigbee steps.

## 7. Open items / hardware validation

- ⬜ **No H2 hardware run in #99/#100:** boot, join, Zigbee2MQTT interview/reads/writes/reports,
  actual motor output (live, Quick patterns 1–9 and Random Sequence) with the Zigbee task running,
  `pattern_id=0`/`live_run=1`/`all_stop`/network-loss/watchdog timing, NVS persistence across
  power-cycle and factory reset, heap/stack use and factory reset were not measured on hardware.
- ✅ **Zigbee2MQTT converter (#101):** external converter
  [`integrations/zigbee2mqtt/bluewave.js`](../integrations/zigbee2mqtt/bluewave.js) matches Basic
  identity (`BlueWave` / `BlueWave Zigbee`) and custom cluster `0xFC00` with manufacturer code
  `0x1132`, including `pattern_id`/`pattern_active` and the 15 Random bounds attributes
  `0x0050..0x005E`; Node contract tests pass (`node --test tests/zigbee/`). Install/pairing/entity
  docs are in [`docs/07-zigbee-home-assistant.md`](07-zigbee-home-assistant.md). ⬜ Live install in
  the owner's Z2M 2.14.4-1 add-on, pairing a real H2 board and verifying HA entities/commands
  remain pending #102.
- ⬜ **Zigbee v1 scope:** no sequences/presets/autoplay on this transport (issue #103); patterns and
  Random bounds are implemented by #100; see [`docs/zigbee-cluster.md`](zigbee-cluster.md)
  section 9.
- ⬜ **NVS/factory reset interaction:** `esp_zigbee_factory_reset()` clears Zigbee datasets; the
  firmware separately erases the `bw_zigbee` namespace on Basic factory reset, but NVS behavior on
  real H2 flash/erase was not hardware-tested (ADR 0006).
