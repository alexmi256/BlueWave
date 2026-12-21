# Zigbee cluster — BlueWave `0xFC00` contract

Authoritative Zigbee contract for the ESP32-H2 Zigbee-only firmware (issue #99, ADR 0006).
The Zigbee2MQTT converter in issue #101 must match this file. The BLE binary protocol in
[`docs/protocol.md`](protocol.md) is unchanged and is not used on this transport.

**Status:** implemented and build-verified in firmware (`zigbee_srv` component + host CTest,
ESP-IDF v6.1.1, ESP-Zigbee-SDK 2.1.1). Zigbee network join, ZCL reads/writes/reports on real
Z2M and H2 hardware are ⬜ **not yet validated on hardware** (no H2 board was flashed in #99).

## 1. Device role and commissioning

| Item | Value |
|---|---|
| SoC / target | ESP32-H2 SuperMini, `esp32h2`, 4 MB flash, no PSRAM/Wi-Fi |
| Stack | ESP-Zigbee-SDK 2.1.1 (`espressif/esp-zigbee-lib`, commit `1c634c9f7ded4e36a9ad3a773b73f089733ad64b` per ADR 0006), ESP-IDF v6.1.1 |
| Role | **Router** (`EZB_NWK_DEVICE_TYPE_ROUTER`, mains/USB-powered plate) |
| Endpoint | **1** |
| Application profile | Home Automation `0x0104` |
| Application device ID | `0x0000` (HA On/Off Switch; control is carried by the custom cluster) |
| Application device version | `1` |
| Storage partition | `nvs` (shared 256 KiB NVS partition; Zigbee datasets live in its `"zigbee"` namespace) |
| Radio mode | Native 802.15.4 (`ESP_ZIGBEE_RADIO_MODE_NATIVE`) |
| Primary / secondary channel mask | `0x07FFF800` (channels 11–26) |
| Power source (Basic) | `SinglePhaseMains` (`0x01`) |
| BLE | **Not built or linked** (`CONFIG_BT_ENABLED=n`; NimBLE absent from the ELF) |
| Node descriptor manufacturer code | `0x1132` |

Commissioning follows standard BDB Router behavior: a factory-new device starts network steering
(`EZB_BDB_MODE_NETWORK_STEERING`) after `EZB_BDB_SIGNAL_DEVICE_FIRST_START`/`REBOOT`, so it can join
an existing Zigbee2MQTT coordinator network. Permit-join is controlled by the coordinator (Z2M).
There is no BLE and no Web Bluetooth path on this build.

## 2. Cluster list and identity

Managed server clusters on endpoint 1:

| Cluster | ID | Role | Notes |
|---|---:|---|---|
| Basic | `0x0000` | Server | Identity strings and versions below |
| Identify | `0x0003` | Server | Optional; standard `IdentifyTime` (default 0) |
| BlueWave custom | **`0xFC00`** | Server, manufacturer-specific | Manufacturer code **`0x1132`** |

### 2.1 Basic cluster attributes

| Attr | ID | Type | Value |
|---|---:|---|---|
| ZCLVersion | `0x0000` | u8 | `0x08` (SDK default) |
| ApplicationVersion | `0x0001` | u8 | `BLUEWAVE_VERSION_MAJOR` (currently `0`) |
| ManufacturerName | `0x0004` | char string | `BlueWave` (8 chars, ZCL length prefix `0x08`) |
| ModelIdentifier | `0x0005` | char string | `BlueWave Zigbee` (15 chars, ZCL length prefix `0x0F`) |
| PowerSource | `0x0007` | u8 enum | `0x01` SinglePhaseMains |
| SWBuildID | `0x4000` | char string | `BLUEWAVE_VERSION` string (currently `0.1.0-dev`, length-prefixed) |

The Z2M converter should match manufacturer `BlueWave` and model `BlueWave Zigbee`.

### 2.2 Manufacturer code note

The issue fixes the custom cluster manufacturer code at **`0x1132`**. The Espressif
ESP-Zigbee-SDK 2.1.1 header defines `EZB_ZCL_ESP_MANUF_CODE` as `0x131B`, but the custom cluster
attribute API (`ezb_zcl_custom_cluster_desc_add_manuf_attr`) accepts an explicit manufacturer code.
BlueWave adds every `0xFC00` attribute with `0x1132`, sets the node descriptor manufacturer code to
`0x1132`, and reports manufacturer-specific `0xFC00` attributes with `0x1132`. The converter must
address `0xFC00` attributes with manufacturer code `0x1132` (manufacturer-specific ZCL frames).
Changing this value requires updating this document, the firmware constant, and the converter in
the same change.

## 3. Custom cluster `0xFC00` attribute table

All attributes are manufacturer-specific (code `0x1132`), `uint8`/`uint16`/`bool` scalar values.
The table is defined once in `firmware/components/zigbee_srv/include/zigbee_bridge.h` and checked by
host tests (`zigbee_attr_table_and_validation`).

### 3.1 Status (read-only, reportable)

| ID | Name | ZCL type | Access | Range | Default (boot) | Notes |
|---:|---|---|---|---|---|---|
| `0x0000` | `active_mask` | `UINT8` | Read, Report | `0x01` or `0x07` | compiled profile | Fitted-motor mask reported by the I2S profile: `0x01` for `std_bringup`, `0x07` for `tdm8_16`; bit 0/1/2 = motor 1/2/3 |
| `0x0001` | `mode` | `UINT8` | Read, Report | `0..3` | `0` | `0` IDLE, `1` LIVE, `2` SEQUENCE (reserved, not reachable in Zigbee v1), `3` STOPPED |

### 3.2 Global controls

| ID | Name | ZCL type | Access | Range | Default | Semantics |
|---:|---|---|---|---|---|---|
| `0x0010` | `master_amplitude` | `UINT8` | Read/Write/Report | `0..100` (% of full scale) | `100` | Applied live while `live_run=true`; stored while `live_run=false`. Values >100 → `INVALID_VALUE`. |
| `0x0011` | `mute` | `BOOL` | Read/Write/Report | `0`/`1` | `0` | Applied live while `live_run=true`; master gain glides to 0/back; per-motor targets unchanged. |
| `0x0012` | `live_run` | `BOOL` | Read/Write/Report | `0`/`1` | `0` | Latched run bit. `1` enables live output from stored targets with ramps and arms the watchdog; `0` performs an explicit stop (`STOPPED`, ramp to silence) and clears `live_run`. |
| `0x0013` | `all_stop` | `BOOL` | **Write-only** (no Read, no Report) | `0`/`1` | n/a | Write `1` pulses existing `ALL_STOP`: ramp all motors to silence, preempt any sequence/pattern, latch `STOPPED`, set `live_run=false`. Write `0` is accepted as a no-op. |

### 3.3 Motor blocks

Motor 1 base `0x0020`, motor 2 base `0x0030`, motor 3 base `0x0040`.
Each motor has the same five attributes (all `Read/Write/Report`):

| Offset | Name | ZCL type | Range | Default | Normalisation / notes |
|---:|---|---|---|---|---|
| `+0` (`0x00`) | `waveform` | `UINT8` enum | `0..3` | `0` (off) | `0` off, `1` sine, `2` triangle, `3` pulse (50 % square); `4..255` → `INVALID_VALUE` |
| `+1` (`0x01`) | `frequency_hz` | `UINT16` | `20..1000` Hz | `200` | Strict Zigbee range: `0` and `1..19` and `>1000` → `INVALID_VALUE` (no DC/sub-20 Hz drive). UI/Random tactile band remains 20–250 Hz. |
| `+2` (`0x02`) | `amplitude_pct` | `UINT8` | `0..100` % | `0` | Stored target; H5 ceiling (100 %) and per-motor time limiter apply uniformly at render time |
| `+3` (`0x03`) | `phase_deg` | `UINT16` | `0..360`° | `0` | `360` is accepted and normalised to `0` (matching BLE); reads/reports show the normalised `0` |
| `+4` (`0x04`) | `ramp_ms` | `UINT16` | `20..5000` ms | `50` | Strict range: `<20` or `>5000` → `INVALID_VALUE` (minimum 20 ms soft-start/glide) |

The engine always holds all three motor voices. `active_mask` reports which slots are fitted; writes
to an unfitted motor's attributes are validated and stored, but that motor produces exact zero
output (and its limiter timers are reset as off/silent, invariant I3). In `std_bringup` only motor 1
is driven; `tdm8_16` drives motors 1–3.

## 4. Write validation and ZCL status

Writes use standard ZCL Write Attributes on cluster `0xFC00` with manufacturer code `0x1132`.
Validation happens **before** the attribute value is accepted (`check_value` semantics); an accepted
write is applied to the bridge at the next 10 ms render block boundary.

| Situation | ZCL status |
|---|---|
| Unknown attribute ID in `0xFC00` | `UNSUPPORTED_ATTRIBUTE` (`0x86`) |
| Write to read-only `active_mask` / `mode` | `READ_ONLY` (`0x88`) |
| Wrong ZCL data type | `INVALID_TYPE` (`0x8D`) |
| Out-of-range enum/number (`waveform>3`, `frequency<20` or `>1000`, `amplitude>100`, `phase>360`, `ramp<20` or `>5000`, `master>100`, `mute/live_run/all_stop>1`) | `INVALID_VALUE` (`0x87`) |
| Valid write | `SUCCESS` (`0x00`) |

A rejected write leaves all stored targets, globals, mode and audio state unchanged (no partial
state change). Each attribute in a multi-attribute ZCL Write Attributes command is validated and
applied independently; the write response reports a per-attribute status. Since each attribute is a
single scalar, there is no multi-field partial update within one attribute. `phase_deg=360` is the
only normalising accepted write: the descriptor is corrected to `0` by the sync task within 50 ms.

All writes use the existing firmware synth/executor path and the single `safety_limits.h` H5 ceiling
and per-motor continuous limiter (>50 % for max 5 s → ≤50 %; >75 % for max 2.5 s → ≤75 %; 20 ms
de-click ramp) uniformly with BLE live control. The limiter always stays active, including in
fail-safe stops.

## 5. Plant state, precedence and ramps

### 5.1 Boot state

On Zigbee boot the device is **IDLE and silent**:

- `active_mask` = compiled profile mask; `mode=0` (IDLE);
- `master_amplitude=100`, `mute=0`, `live_run=0`;
- internal fail-safe flag (firmware snapshot only, **not a ZCL attribute**) starts clear;
- motor targets all off/default (`waveform=0`, `frequency=200`, `amplitude=0`, `phase=0`, `ramp=50`);
- the synth run gate starts closed so stored-target writes cannot produce output;
- **no NVS autoplay and no preset loading** on Zigbee boot (Zigbee v1 does not run the BLE
  autoplay/preset path; future sequence/preset support is issue #103).

### 5.2 `live_run` and mode mapping

| State | `live_run` | `mode` |
|---|---:|---:|
| Boot / stored-target writes while not running and not stopped-latched | `0` | `0` IDLE |
| `live_run=1` accepted | `1` | `1` LIVE |
| Explicit stop (`live_run=0` write), `all_stop=1`, network loss or watchdog expiry | `0` | `3` STOPPED |
| Sequence mode | — | `2` reserved (not reachable in Zigbee v1) |

- Writes to `master_amplitude`, `mute` and motor attributes while `live_run=false` update stored
  targets/globals **silently**; they do not open the output gate and preserve IDLE/STOPPED.
- Writing `live_run=1` latches LIVE, clears a latched fail-safe flag, opens the output gate and
  applies all stored targets/globals over `max(motor1..3 stored ramp_ms, 20 ms)`.
- Motor attribute writes while `live_run=true` apply that motor over its own stored `ramp_ms`
  (including a `ramp_ms` written earlier in the same process pass). Other motors are untouched
  (invariant I2).
- `master_amplitude`/`mute` writes while `live_run=true` glide the master gain over
  `max(motor1..3 stored ramp_ms, 20 ms)`; stored per-motor targets are untouched.
- Writing `live_run=0` fades the current output to silence over the 300 ms silence ramp
  (`BW_SILENCE_RAMP_MS`), latches `STOPPED`, and preserves stored targets/globals.
- Writing `all_stop=1` has the same silence/latch effect and also preempts any sequencer/pattern
  state; write ordering gives `all_stop` priority when it arrives in the same 10 ms block as other
  writes (simultaneous `live_run=1` + `all_stop=1` ends STOPPED and silent).
- A subsequent `live_run=1` resumes the preserved stored targets with the normal live ramp.

Unfitted motors are silent regardless of stored targets; the bridge additionally forces their
rendered buffers to exact zero and the synth resets their limiter timers (invariant I3).

## 6. Fail-safe watchdog and network loss

### 6.1 Bounded watchdog (quiet coordinator)

While `live_run=true`, a **30,000 ms watchdog** runs on the render task clock:

- Every accepted valid custom-cluster write (motor/global/`live_run`) refreshes the deadline to
  `now_ms + 30000`. Reads/polls and rejected writes do not refresh it.
- If no accepted write arrives within 30,000 ms, the next render block (≤10 ms) starts a 300 ms
  silence ramp, sets `live_run=false`, latches `mode=STOPPED`, sets the internal fail-safe snapshot
  flag (not a ZCL attribute), and preserves stored targets. Worst-case time from last accepted
  write to exact silence is bounded by
  **30 s + one 10 ms block + 300 ms ramp ≈ 30.31 s**.
- The watchdog is inactive when `live_run=false` (IDLE/STOPPED).

### 6.2 Network loss / leave signals

The Zigbee task handles `EZB_ZDO_SIGNAL_LEAVE`, `EZB_ZDO_SIGNAL_PARENT_LOST` and
`EZB_NWK_SIGNAL_NO_ACTIVE_LINKS_LEFT`. On any of these it posts a lock-free fail-safe event to the
render task, which on its next ≤10 ms block flushes the stale attribute mailbox, starts the 300 ms
silence ramp, preempts any sequence/pattern state, latches `mode=STOPPED`, `live_run=false`, sets
the internal fail-safe snapshot flag, and preserves stored targets. Worst-case signal-to-silence is
≈310 ms. `EZB_ZDO_SIGNAL_DEVICE_UNAVAILABLE` is deliberately **not** treated as link loss: the SDK
raises it for individual failed NWK/APS transmissions (for example one unacknowledged report or
response), so a transient RF miss must not halt the plate; the 30 s watchdog bounds a genuinely
silent link.

The internal fail-safe flag exists only in the firmware `bw_zb_snapshot_t` (for diagnostics/tests);
it is **not** a readable or writable ZCL attribute in `0xFC00`. Converters observe stop state
through `mode`/`live_run`.

**Latched behavior:** after network loss or watchdog expiry the plate remains stopped (silent,
`live_run=false`, `STOPPED`). Other accepted writes (for example stored-target updates) update
targets silently and clear the internal fail-safe snapshot flag, but output stays off while
`live_run=false`. Output resumes only on a new explicit `live_run=1` write (for example from the
coordinator after rejoin); stale writes queued before the loss were discarded. On rejoin the
coordinator may read the attributes/ZCL status and issue `live_run=1`.

ZCL callbacks never touch the engine or block the 16 kHz audio path: validation is pure, and
accepted writes are stored in a fixed-size lock-free 32-bit atomic mailbox (latest-wins per
attribute). The render task drains the mailbox at block boundaries; a separate low-priority sync
task publishes snapshots into the ZCL data model under the Zigbee lock. The bridge uses no dynamic
allocation (host-tested). The watchdog and model state are also host-tested with deterministic
milliseconds.

## 7. Attribute reporting and reads

- Readable attributes are marked `READ | REPORTING`; `all_stop` is write-only and not reportable.
- ZCL reads are served from the attribute descriptors, which are kept current by the sync task
  (≤50 ms after a state change). Z2M reads at interview/write time are supported.
- On a state change the sync task calls `ezb_zcl_set_attr_value` and requests an attribute report
  (`ezb_zcl_report_attr_cmd_req`) for each changed reportable attribute with manufacturer code
  `0x1132`. Reports outside Zigbee bindings/configured reporting may be dropped by the stack; the
  converter should configure/read attributes as needed. Active reporting on the owner's Z2M
  2.14.4-1 add-on is ⬜ not hardware-tested.
- `active_mask` and `mode` are reportable status; global and motor state attributes are reportable
  state changes.

## 8. Factory reset and leave behavior

- **Basic `ResetToFactoryDefaults` command (`0x0000` on Basic server):** the handler immediately
  posts the fail-safe stop (silence/latch) and schedules `esp_zigbee_factory_reset()`, which clears
  all Zigbee datasets in the `"nvs"` partition's `"zigbee"` namespace and restarts the device; the
  device then boots factory-new/silent and can steer onto a network again.
- **Zigbee leave (`EZB_ZDO_SIGNAL_LEAVE` / local reset):** output stops immediately with the
  fail-safe ramp as above; leave with rejoin lets the stack rejoin, leave with reset clears
  datasets. Re-commissioning behavior depends on the stack's leave type/coordinator; a factory reset
  or `idf.py erase-flash` returns to factory-new steering.
- **Zigbee v1 does not store presets or autoplay**, so there is no BlueWave preset NVS namespace to
  preserve or migrate across a Zigbee factory reset. (`bw_presets` is only used by the BLE build;
  the ADR 0006 note that `esp_zigbee_factory_reset()` behavior with other NVS namespaces was not
  tested still stands as a ⬜ unverified hardware risk.) Use `esptool --chip esp32h2 erase-flash` to
  clear both Zigbee datasets and any other NVS data when a full wipe is wanted.
- Power-up after any reset is always silent (no autoplay) until an explicit `live_run=1` command.

## 9. Zigbee v1 limitations and security

- **Live controls only:** no sequence upload/start, no presets, no firmware patterns or random
  sequence in Zigbee v1 (deferred to issue #103; BLE protocol/web codec unchanged and not present on
  this build).
- **No BLE/Web Bluetooth:** this transport does not advertise, link NimBLE or expose the GATT
  protocol. Zigbee2MQTT/Home Assistant is the client.
- **No pairing/security boundary:** standard Zigbee HA network security is provided by the stack;
  BlueWave is a local toy/actuator and is not a security boundary. No secrets or network keys are
  stored in the repository.
- **No DC / sub-20 Hz drive:** frequency range is strictly 20–1000 Hz; `0` is rejected on Zigbee
  (unlike BLE's explicit zero-as-silence field). Off/silence is `waveform=0`, `amplitude=0`, mute,
  `live_run=0` or `all_stop=1`.
- **Ramps and H5 limits are enforced in firmware regardless of what the coordinator writes.**
- **Hardware status:** builds, host tests and clean ZCL/SDK linkage are verified; radio join,
  Z2M interview, reports, physical output and runtime heap on H2 remain ⬜ pending owner hardware
  validation.
