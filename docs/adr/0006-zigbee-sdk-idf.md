# ADR 0006 — Zigbee on ESP32-H2: ESP-Zigbee-SDK 2.1.1 with ESP-IDF v6.1.1

- **Status:** Accepted (spike decision; no firmware integration yet)
- **Date:** 2026-12-21
- **Issue:** #98

## Context

The Zigbee-only ESP32-H2 SuperMini plan needs Home Assistant control through the existing
Zigbee2MQTT 2.14.4-1 add-on. BlueWave firmware is currently pinned and verified on **ESP-IDF
v6.1.1** (`firmware/idf-version.txt`, CI image `espressif/idf:v6.1.1`) for both S3 and H2 BLE
builds. The question for this spike was whether ESP-Zigbee-SDK 2.1.1 (`espressif/esp-zigbee-lib`
2.1.1, whose release notes say "based on ESP-IDF v5.5.6" and whose README recommends v5.5.6) can be
built for `esp32h2` on IDF v6.1.1, or whether a second IDF v5.5.6 toolchain/CI job is required.

All builds were done in a scratch workspace outside the repo (`/tmp/bw-zigbee98`), with no flashing
or erasing of the connected H2 (`/dev/ttyACM0` was not touched). No existing firmware, web, protocol
or CI files were changed.

## Decision

- **Use ESP-Zigbee-SDK v2.1.1 on the existing ESP-IDF v6.1.1 toolchain/container.** It builds and
  links cleanly for `esp32h2` (official example and a minimal Router/End Device app). Keep the
  single `espressif/idf:v6.1.1` pin and CI image; do **not** add a separate IDF v5.5.6 container/job
  and do not downgrade `/opt/esp-idf`.
- **Pin the SDK to the v2.1.1 release commit `1c634c9f7ded4e36a9ad3a773b73f089733ad64b`** and the
  component `espressif/esp-zigbee-lib` version **2.1.1** (registry hash
  `7ed99784797eb75ebdeb0aa50e508d9befcce63fa39c8650bb443490b89b6e45`, registry
  `https://components.espressif.com/`). Commit `dependencies.lock` in future Zigbee work.
- **Recommend the Zigbee Router role** for BlueWave (always-powered plate): it costs about 34 KB
  more app flash than End Device with essentially the same static RAM, and gives immediate
  command delivery without end-device parent polling. Revisit only if a battery/sleep-only build
  becomes the primary product case.
- **BlueWave's pure engine fits alongside Zigbee with wide margin**: synth, sequencer/pattern,
  protocol codec and preset store add ~12.8 KiB static DIRAM (including probe arrays) and
  **~28.5 KB flash code** in the conservative full-link build where every public API in those four
  components (including `presets_nvs`) is linked (14.6 KB in the minimal probe where link GC drops
  unreferenced codec/sequencer/preset paths); the measured Zigbee + full-engine H2 build still has
  **~176 KB static DIRAM free** (176,111–176,123 B vs 132,971 B free in the current H2 BLE build)
  and uses ~512–560 KB of the 3 MiB factory partition depending on role and link set.
- **No firmware integration is authorized by this ADR.** The next Zigbee issue should define the
  cluster/lease protocol and convert the scratch app; this ADR only fixes the toolchain baseline.

## Verified findings (measured on the build host, 2026-12-21)

### Toolchain and SDK pins

| Item | Verified value |
|---|---|
| ESP-IDF | `/opt/esp-idf` `git describe` = **v6.1.1**; not modified |
| Toolchain used | `riscv32-esp-elf` `esp-15.2.0_20251204`, Python env `idf6.1_py3.14_env`, esptool 5.7.0 |
| SDK repo | `espressif/esp-zigbee-sdk`, checked out at **`1c634c9f7ded4e36a9ad3a773b73f089733ad64b`** (merge of `release/esp-zigbee-sdk-v2.1.1` into `main`, 2026-12-09) |
| SDK main HEAD at spike time | `9787e9b2727afbc67923f6f55d407a441cc45e29` (inspection only; all builds pinned to the release commit) |
| Zigbee component | `espressif/esp-zigbee-lib` **2.1.1**, from the component registry (all-target prebuilt libraries; ~206 MB unpacked on disk) |
| Upstream IDF support | README/release notes say "recommended v5.5.6"; release notes 2.0.1 "Added esp-idf v6.0 support"; upstream `.gitlab/ci/common.yml` has `CI_IDF_LTS: "v5.3.6 v5.4.4 v6.0.3 v6.1.1"` with v5.5.6 as default |

### Result of the IDF v6.1.1 attempt

**Success — no build or link failure.** The official minimal example
`examples/home_automation_devices/on_off_light` (target `esp32h2`) configures, builds and links with
IDF v6.1.1 and `esp-zigbee-lib` 2.1.1. Only non-fatal notes appear: unknown historical Kconfig
symbols from the example's `sdkconfig.mbedtls_minimal` / `sdkconfig.defaults`, a CMake CMP0225
author warning, and a non-fatal git safe-directory notice from the IDF openthread submodule.

Exact reproducible commands (scratch only):

```sh
git clone https://github.com/espressif/esp-zigbee-sdk.git /tmp/bw-zigbee98/esp-zigbee-sdk
git -C /tmp/bw-zigbee98/esp-zigbee-sdk checkout 1c634c9f7ded4e36a9ad3a773b73f089733ad64b
. /opt/esp-idf/export.sh
cd /tmp/bw-zigbee98/esp-zigbee-sdk/examples/home_automation_devices/on_off_light
idf.py -B build-idf611 -DIDF_TARGET=esp32h2 set-target esp32h2
idf.py -B build-idf611 build
idf.py -B build-idf611 size
```

BlueWave H2 partition/sdkconfig check (same example, 4 MB flash, USB Serial/JTAG console and the
repo's `firmware/partitions.csv` copied to scratch):

```sh
# /tmp/bw-zigbee98/bw_h2.defaults:
# CONFIG_ESPTOOLPY_FLASHSIZE_4MB=y
# CONFIG_ESP_CONSOLE_USB_SERIAL_JTAG=y
# CONFIG_PARTITION_TABLE_CUSTOM=y
# CONFIG_PARTITION_TABLE_CUSTOM_FILENAME="/tmp/bw-zigbee98/partitions.csv"
idf.py -B build-bw-h2 -DSDKCONFIG=build-bw-h2/sdkconfig \
  -DSDKCONFIG_DEFAULTS="sdkconfig.defaults;/tmp/bw-zigbee98/bw_h2.defaults" \
  set-target esp32h2
idf.py -B build-bw-h2 build
idf.py -B build-bw-h2 size
```

### Measured sizes (ESP-IDF v6.1.1, target `esp32h2`)

Official `on_off_light` example (built with its default 2 MB/UART/devkit-partition settings; the
End Device build was `CONFIG_ZB_ZED=y` with the same source, whose config macro still names the
coordinator role, so the role-equivalent numbers are the scratch rows below):

| Build | App `.bin` | Flash Code | DIRAM used / 258,000 | DIRAM free | Bootloader |
|---|---:|---:|---:|---:|---:|
| Official example, Coordinator (ZCZR) | 570,208 B | 507,180 B | 72,641 B (28.16 %) | 185,359 B | 21,232 B |
| Official example, ZED library variant | 536,064 B | 473,042 B | 72,629 B (28.15 %) | 185,371 B | 21,232 B |
| Official example + BlueWave 4 MB/partitions/console | 565,456 B | 502,532 B | 72,499 B (28.10 %) | 185,501 B | 21,248 B |

Scratch minimal app (`/tmp/bw-zigbee98/minzigbee`: Basic + Identify + custom manufacturer-specific
cluster `0xFC00`, HA profile, BlueWave `partitions.csv`, 4 MB, USB Serial/JTAG, minimal mbedTLS,
no NimBLE; actual `ezb_nwk_set_device_type` equivalent from `device_config.device_type`):

| Variant | App `.bin` | Flash Code | DIRAM used / 258,000 | DIRAM free |
|---|---:|---:|---:|---:|
| Router (no engine) | 531,472 B | 472,304 B | 68,701 B (26.63 %) | 189,299 B |
| Router + BlueWave engine | 546,096 B | 486,924 B | 81,493 B (31.59 %) | 176,507 B |
| End Device (no engine) | 497,392 B | 438,232 B | 68,689 B (26.62 %) | 189,311 B |
| End Device + BlueWave engine | 512,000 B | 452,844 B | 81,481 B (31.58 %) | 176,519 B |

`idf.py size-components` on the Router + engine build attributes ~216 KB flash code / ~1.2 KB
DIRAM to the Zigbee release libraries and ~14.6 KB flash code to the copied BlueWave components
(`libsynth.a` 11,630 B, `libpresets.a` 1,438 B, `libsequencer.a` 936 B, `libprotocol.a` 280 B).
That probe referenced only a subset of the codec/sequencer/preset entry points, so a second
conservative full-link build of the same scratch app, on the same pinned SDK commit and minimal-mbedTLS
config, referenced every global function in the four components (including `bw_presets_nvs_open`
and `bw_presets_nvs_iface`, preventing link GC from dropping code): Router + full engine
560,400 B `.bin` / 500,838 B Flash Code / 81,889 B DIRAM (176,111 B free), and End Device + full
engine 526,304 B `.bin` / 466,758 B Flash Code / 81,877 B DIRAM (176,123 B free). Versus the
no-engine builds that is **+28,928 B `.bin`, +28,534 B Flash Code, +13,188 B DIRAM** for Router
(+28,912 B `.bin`, +28,526 B Flash Code, +13,188 B DIRAM for End Device). Budget the ~28.5 KB
flash figure when BlueWave's full codec and preset/NVS paths are wired to Zigbee. The ~12.8 KiB
static DIRAM increase (13,188 B) is the static engine state in `main` (`bw_sequencer_t` 8,220 B,
`bw_preset_store_t` 3,372 B, `bw_synth_t` 1,040 B, `bw_presets_nvs_t` 32 B) plus small probe
arrays, including the 348 B full-link pointer table. Router vs End Device static difference is
only 12 B DIRAM; End Device saves ~34.1 KB app flash (~34.1 KB flash code). **Runtime heap
usage/boot/radio behaviour was not measured** (no flashing); the static DIRAM headroom is large.

Scratch minimal build commands (the scratch project is outside git; it was built with
`idf.py -B build-router`, `-B build-zed -DBW_ZED=ON`, `-DBW_WITH_ENGINE=ON` variants, and
full-link Router/End Device variants with `-DBW_WITH_ENGINE=ON -DBW_FULL_LINK=ON` referencing
every global function in the four components, with the four pure components copied from
`firmware/components/{synth,sequencer,protocol,presets}` and `SDKCONFIG`/`SDKCONFIG_DEFAULTS`
set per build directory).

### Partitions, bootloader and NVS

- Bootloader: **21,248 B** (`0x5300`) at `0x0`; partition table **3,072 B** at `0x8000`.
- `firmware/partitions.csv` (3 MiB `factory` at `0x10000`, 256 KiB `nvs` at `0x310000`, 4 KiB
  `phy_init` at `0x350000`, ends `0x351000`) **works as-is** for the single-app Zigbee build;
  `check_sizes.py` reports 82–84 % app-partition free across the Router/End Device and
  probe/full-link engine builds.
- **NVS requirement:** v2.x stores Zigbee persistent datasets in the NVS namespace `"zigbee"` in
  the partition named by `platform_config.storage_partition_name` (set to `"nvs"` here). The
  official example allocates only **24 KiB** (`0x6000`) NVS, so BlueWave's 256 KiB NVS is ample.
  The example's extra 1 KiB `zb_fct` FAT partition is referenced by the manufacturing tool docs,
  not by the stack in this app; the scratch build has no `zb_fct` and links/runs its build checks
  fine (runtime use of `zb_fct` was not exercised).
- No `otadata`/second app slot is needed for a non-OTA factory image. If OTA is added later, the
  partition table must change to include OTA slots; that is outside this spike.
- The scratch app compiles with the existing `partitions.csv`; there is no requirement to change
  the current partition layout for the first Zigbee build.

### Custom cluster, Basic strings and SDK API surface (header/doc + scratch compile verified)

- **Custom manufacturer-specific cluster `0xFC00` is supported.** Custom cluster IDs must be
  `>= 0x8000` (`EZB_ZCL_CLUSTER_ID_MIN_CUSTOM`), so `0xFC00` is valid. The scratch app compiled and
  linked `ezb_zcl_custom_create_cluster_desc()` + init callback + handler registration with:
  - `ezb_zcl_custom_cluster_desc_add_manuf_attr()` for attributes (tested `UINT32` with
    READ+REPORTING and a 26-byte `OCTSTR` READ+WRITE, manufacturer code `EZB_ZCL_ESP_MANUF_CODE`
    `0x131B`; non-manufacturer attributes can use `ezb_zcl_custom_cluster_desc_add_attr()`).
  - `ezb_zcl_custom_cluster_handlers_register()` with `check_value_cb` (before write),
    `write_attr_cb` (after write), `process_cmd_cb` (cluster-specific commands, receives raw
    header/payload/length), `cmd_disc_cb`, and `init_func`/`deinit_func` per endpoint.
  - `ezb_zcl_custom_cluster_cmd_req()` for custom command requests with an arbitrary payload
    length/pointer.
- **Attribute read/write callbacks:** generic ZCL writes also surface through
  `ezb_zcl_core_action_handler_register()` as `EZB_ZCL_CORE_SET_ATTR_VALUE_CB_ID`. There is no
  per-read callback in the public API: reads are served from the attribute descriptor value; the
  application updates it with `ezb_zcl_set_attr_value()` / attribute descriptor APIs
  (`ezb_zcl_attr_desc_set_value`, `set_access`, `set_manuf_code`) and can trigger reports
  explicitly or via configured reporting. Runtime callback ordering/semantics were not bench-tested.
- **Attribute reporting:** mark attributes with `EZB_ZCL_ATTR_ACCESS_REPORTING`; configure with
  `ezb_zcl_config_report_cmd_req()` or local `ezb_zcl_reporting_*` APIs; destination requires an
  APS binding (`ezb_zdo_bind_req` / binding management). Active reporting is available via
  `ezb_zcl_report_attr_cmd_req()`. Array, structure, set and bag types cannot be reported;
  reporting intervals/deltas apply to analog/scalar values.
- **Basic cluster identity:** manufacturer and model strings are length-prefixed strings added via
  `ezb_zcl_basic_cluster_desc_add_attr()` (scratch used `"\x08""BlueWave"` and
  `"\x0a""BW-H2-ZB1"`); node descriptor manufacturer code is set with
  `ezb_af_node_desc_set_manuf_code()`.
- **Factory reset / commissioning:** `ezb_bdb_start_top_level_commissioning()` with
  `EZB_BDB_MODE_INITIALIZATION`, `EZB_BDB_MODE_NETWORK_STEERING`, `EZB_BDB_MODE_NETWORK_FORMATION`;
  `ezb_bdb_open_network()`/`close_network()`; `ezb_bdb_is_factory_new()`;
  `ezb_bdb_reset_via_local_action()`; `esp_zigbee_factory_reset()` (noreturn); Basic
  `reset_to_factory_default` command callback event.
- **Threading model:** Zigbee APIs are not thread-safe. All calls outside Zigbee callbacks/task
  must take `esp_zigbee_lock_acquire(portMAX_DELAY)` / `esp_zigbee_lock_release()`, or be posted
  to the Zigbee task with `esp_zigbee_task_queue_post()`. The stack runs its own main loop in a
  dedicated task (`esp_zigbee_launch_mainloop()`); signal and ZCL callbacks execute there. Keep
  BlueWave's render task free of Zigbee calls: decode commands/attributes on the Zigbee side and
  hand updates to the render side through a queue.
- **Network-loss signals for the safety watchdog:** `EZB_ZDO_SIGNAL_LEAVE` (payload includes
  leave type reset/rejoin), `EZB_ZDO_SIGNAL_PARENT_LOST` (End Device keepalive/parent timeout),
  `EZB_NWK_SIGNAL_NO_ACTIVE_LINKS_LEFT` (neighbor table stale; Router), plus
  `EZB_ZDO_SIGNAL_DEVICE_UNAVAILABLE` and `EZB_NWK_SIGNAL_NETWORK_STATUS`. The scratch app compiled
  handlers for leave/parent-lost/no-active-links that set a network-lost flag; the firmware must
  turn that (and an app-level command/lease timeout, since a quiet coordinator is not itself a
  stack signal) into a ramp to silence for all motors on the render task.
- **Limitations vs the planned `0xFC00` cluster:** live motor/global controls (tens of bytes) fit
  normal ZCL attributes/commands. Sequence upload and preset blobs are up to ~3.3 KB, far larger
  than a single Zigbee/ZCL frame; plan chunked custom commands/attributes with offsets and ACK
  status (or use APS fragmentation explicitly). SDK 2.1.1 adds
  `ezb_zcl_set_fragmentation_permitted()` (disabled by default) and APS `TX_OPT_FRAG_PERMITTED`,
  but ZIP/APS fragmentation support in the Z2M 2.14.4-1 converter is not verified here. Arrays/
  structs/sets/bags are not reportable, so status should be scalar/octet-string attributes or
  chunked reads/commands; random-sequence config is also better chunked than as a single attribute.

### Z2M compatibility notes (inferred; no live Z2M test)

- No Zigbee2MQTT-specific documentation/converter is present in the SDK. A custom `0xFC00`
  cluster and manufacturer-specific attributes will need an external Z2M converter matched by the
  Basic manufacturer/model strings (and appropriate manufacturer code handling) installed in the
  owner's Z2M 2.14.4-1 add-on; standard-zigbee clusters alone would interview without a custom
  converter but cannot expose BlueWave's parameters. Pairing/reporting/command round-trips with
  Z2M 2.14.4-1 and HA Core 2026.12.3 remain to be verified on hardware in a later issue.

## Inferred / unverified / open risks

- ⬜ **No hardware validation:** no image was flashed or erased in this spike. Runtime boot,
  heap use, join/rejoin, radio coexistence, I2S timing with Zigbee task activity, and NVS
  consumption are unmeasured. The static headroom (~172 KiB = 176,111–176,519 B DIRAM free with
  engine across probe/full-link builds) is a build-size result only.
- ⬜ **Upstream support policy:** the SDK README/release notes still name IDF v5.5.6 as
  recommended even though v6.1.1 is in upstream CI and builds cleanly here. A future IDF 7.x or
  SDK 2.2 pin needs a repeat of this spike; no v5.5.6 container was pulled or tested because the
  v6.1.1 path succeeded. Docker is usable by the build user on the build host and
  `docker manifest inspect espressif/idf:v5.5.6` succeeds (image exists on Docker Hub; expect a
  pull of similar size to the 13.1 GB `espressif/idf:v6.1.1` image, which needs network and disk).
  Exact fallback if ever needed is to run the same checkout in `espressif/idf:v5.5.6` after
  `. $IDF_PATH/export.sh`, or use an isolated v5.5.6 checkout/toolchain outside `/opt/esp-idf`:

  ```sh
  docker run --rm -v /tmp/bw-zigbee98:/work \
    -w /work/esp-zigbee-sdk/examples/home_automation_devices/on_off_light \
    espressif/idf:v5.5.6 bash -c \
    '. $IDF_PATH/export.sh && idf.py -B build-idf556 -DIDF_TARGET=esp32h2 set-target esp32h2 && idf.py -B build-idf556 build'
  ```
- ⬜ **CI component network/cache:** the registry component is ~206 MB unpacked (all-target
  prebuilt libraries) and is not in `espressif/idf:v6.1.1`. A future Zigbee CI job can keep the
  single v6.1.1 job but must solve component availability: commit `dependencies.lock`, cache
  `managed_components`, or pre-fetch into the image/workspace. This conflicts with the current
  "no network access at build time beyond the image" rule unless a component cache strategy is
  chosen and approved in the next issue.
- ⬜ **Shared NVS / factory reset:** BlueWave presets use `bw_presets` in the same `nvs`
  partition (`"zigbee"` namespace is separate). Whether `esp_zigbee_factory_reset()` /
  `ezb_bdb_reset_via_local_action()` can erase or disturb other namespaces was not tested; if
  preset survival across Zigbee factory reset matters, allocate a separate Zigbee NVS partition
  (there is ~0.68 MB unallocated at the end of the 4 MB layout) or verify it on hardware.
- ⬜ **Custom cluster protocol shape:** `0xFC00` compiles/links, but the exact attribute vs
  command split, chunk size, manufacturer-code choice (use Espressif `0x131B` vs a registered
  BlueWave code), reporting intervals and Z2M converter definitions need to be specified in
  `docs/protocol.md` and tested with the owner's Z2M 2.14.4-1 before firmware implementation.
- ⬜ **Z2M fragmentation / large transfers:** APS/ZCL fragmentation is available in SDK 2.1.1 but
  disabled by default and Z2M converter support is unknown; assume chunked requests unless proven
  otherwise.
