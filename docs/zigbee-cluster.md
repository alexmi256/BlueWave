# Zigbee cluster — BlueWave `0xFC00` contract

Authoritative Zigbee contract for the ESP32-H2 Zigbee-only firmware (issue #99 core
cluster/live controls, issue #100 patterns/Random Sequence/persistence, ADR 0006).
The Zigbee2MQTT converter in issue #101 must match this file. The BLE binary protocol in
[`docs/protocol.md`](protocol.md) is unchanged and is not used on this transport.

**Status:** implemented and build-verified in firmware (`zigbee_srv` component + host CTest,
ESP-IDF v6.1.1, ESP-Zigbee-SDK 2.1.1). Zigbee network join, ZCL reads/writes/reports on real Z2M,
actual motor output and H2 hardware are ⬜ **not yet validated on hardware** (no H2 board was
flashed in #99 or #100).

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
| Storage partition | `nvs` (shared 256 KiB NVS partition; Zigbee datasets live in its `"zigbee"` namespace, BlueWave settings in its `"bw_zigbee"` namespace) |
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
|---|---|---|---|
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
host tests (`zigbee_attr_table_and_validation`, `zigbee_pattern_attrs_validation_and_random_bounds`).
There are 38 attributes in total.

### 3.1 Status (read-only, reportable)

| ID | Name | ZCL type | Access | Range | Default (boot) | Notes |
|---:|---|---|---|---|---|---|
| `0x0000` | `active_mask` | `UINT8` | Read, Report | `0x01` or `0x07` | compiled profile | Fitted-motor mask reported by the I2S profile: `0x01` for `std_bringup`, `0x07` for `tdm8_16`; bit 0/1/2 = motor 1/2/3 |
| `0x0001` | `mode` | `UINT8` | Read, Report | `0..3` | `0` | `0` IDLE, `1` LIVE (live controls **or** an active firmware pattern), `2` SEQUENCE (reserved, not reachable in Zigbee v1), `3` STOPPED |

### 3.2 Global controls

| ID | Name | ZCL type | Access | Range | Default | Semantics |
|---:|---|---|---|---|---|---|
| `0x0010` | `master_amplitude` | `UINT8` | Read/Write/Report | `0..100` (% of full scale) | `100` | Applied live while live or a pattern is active; stored while silent. Values >100 → `INVALID_VALUE`. Persisted in NVS. |
| `0x0011` | `mute` | `BOOL` | Read/Write/Report | `0`/`1` | `0` | Applied live while live or a pattern is active; master gain glides to 0/back; per-motor targets unchanged. Persisted in NVS. |
| `0x0012` | `live_run` | `BOOL` | Read/Write/Report | `0`/`1` | `0` | Latched live run bit. `1` stops any active pattern, clears `pattern_id`, enables live output from stored targets with ramps and arms the watchdog; `0` performs an explicit stop (`STOPPED`, ramp to silence) and clears `live_run`. Always false while only a pattern is active. |
| `0x0013` | `all_stop` | `BOOL` | **Write-only** (no Read, no Report) | `0`/`1` | n/a | Write `1` pulses `ALL_STOP`: ramp all motors/pattern to silence, clear any active pattern/`pattern_id`, latch `STOPPED`, set `live_run=false`. Write `0` is accepted as a no-op. |

### 3.3 Motor blocks

Motor 1 base `0x0020`, motor 2 base `0x0030`, motor 3 base `0x0040`.
Each motor has the same five attributes (all `Read/Write/Report`; persisted in NVS):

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

### 3.4 Firmware patterns (issue #100)

| ID | Name | ZCL type | Access | Range | Default | Semantics |
|---:|---|---|---|---|---|---|
| `0x0002` | `pattern_id` | `UINT8` | Read/Write/Report | `0..10` | `0` | `0` none/stop (Z2M/HA select option label is `off`, to avoid HA's `None` reset-to-unknown sentinel); `1..9` Quick pattern (one `SET_PATTERN`-equivalent); `10` Random Sequence (kind 5). Write nonzero starts/replaces and preempts live (`live_run=false`). Write `0` stops an active pattern with a 300 ms silence ramp (PATTERN_OFF-equivalent); read reports the currently active id, `0` when none/stopped/preempted by live/`all_stop`/network loss. Values `11..255` → `INVALID_VALUE`. Last active id is persisted, but always restored as `0` at boot. |
| `0x0003` | `pattern_active` | `BOOL` | Read, Report | `0`/`1` | `0` | Read-only companion status: `1` while a firmware pattern is active, `0` otherwise. Writes → `READ_ONLY`. |

**Quick pattern preset table (`pattern_id` 1–9).** All presets start with `amplitude_pct=50`,
`ramp_ms=50`, `phase_deg=0`, `phase_spread_deg=0`, `motor_mask = active_mask` (fitted mask),
`flags=0` except Heartbeat, and all unused fields zero. These values mirror the web Quick-pattern
defaults (`web/js/quick-patterns.js`, #78/#83) and are hard-coded in the firmware table
(`firmware/components/zigbee_srv/zigbee_patterns.c`, host-tested field by field).

| ID | Name | Firmware kind | Waveform | Freq A (Hz) | Freq B (Hz) | Rate (mHz) | Envelope/duty/depth | Edge/burst (ms) | Flags |
|---:|---|---|---|---:|---:|---:|---|---|---|
| 1 | Pulse buzz | SWELL (3) | Pulse `3` | 65 | 0 | 2000 | sine, duty 0, depth 0 | — | 0 |
| 2 | Two-tone beat | BEAT (4) | Pulse `3` | 48 | 54 | 0 | — | — | 0 |
| 3 | Ping / tap | PING (2) | Pulse `3` | 70 | 0 | 2500 | — | attack 2 / sustain 20 / decay 3 | 0 |
| 4 | Chug | GATE (1) | Pulse `3` | 40 | 0 | 4000 | duty 50 % | edge 4 | 0 |
| 5 | Slow throb | GATE (1) | Triangle `2` | 55 | 0 | 1500 | duty 35 % | edge 8 | 0 |
| 6 | Swell | SWELL (3) | Pulse `3` | 65 | 0 | 1200 | triangle, depth 90 | — | 0 |
| 7 | Heartbeat | PING (2) | Pulse `3` | 45 | 0 | 1333 | — | attack 5 / sustain 70 / decay 10 | `0x01` double_tap |
| 8 | Rumble | SWELL (3) | Triangle `2` | 28 | 0 | 1000 | sine, depth 0 | — | 0 |
| 9 | Stutter | GATE (1) | Pulse `3` | 90 | 0 | 10000 | duty 20 % | edge 2 | 0 |

ID `10` is the Random Sequence generator (firmware kind 5) configured by the bounds attributes
below. Each start writes one pattern into the existing synth/pattern layer: no sequence upload,
no BLE, and no per-segment Zigbee traffic. The active pattern's parameters are not reported
individually; read `pattern_id`/`pattern_active` (and for ID 10 the bounds attributes).

**Random Sequence bounds attribute block `0x0050..0x005E`.** All 15 are `UINT8`,
`Read/Write/Report`, and persisted in NVS. Defaults match web #87 and the kind 5 `RandomParams`
defaults. Offsets are exact ZCL attribute IDs (`0x0050 + offset`):

| ID | Offset | Name | Range / grid | Default | Notes |
|---:|---:|---|---|---:|---|
| `0x0050` | 0 | `duration_min_s` | `1..30` s | `1` | Minimum generated segment duration |
| `0x0051` | 1 | `duration_max_s` | `1..30` s, ≥ min | `30` | Maximum generated segment duration |
| `0x0052` | 2 | `frequency_min_10hz` | `2..25` (20–250 Hz step 10) | `2` | Carrier/tone grid minimum (`value×10` Hz) |
| `0x0053` | 3 | `frequency_max_10hz` | `2..25`, ≥ min | `25` | Carrier/tone grid maximum; with BEAT enabled, max ≥ min+1 (two distinct tones) |
| `0x0054` | 4 | `rate_min_half_hz` | `1..20` (0.5–10 Hz step 0.5) | `1` | Envelope rate minimum (`value×500` mHz) |
| `0x0055` | 5 | `rate_max_half_hz` | `1..20`, ≥ min | `16` (8.0 Hz) | Envelope rate maximum; with GATE enabled, rate_max ≥ 2 (1.0 Hz) |
| `0x0056` | 6 | `duty_min_pct` | `5..95`, multiple of 5 | `20` | GATE duty minimum |
| `0x0057` | 7 | `duty_max_pct` | `5..95`, multiple of 5, ≥ min | `70` | GATE duty maximum |
| `0x0058` | 8 | `depth_min_pct` | `0..100`, multiple of 5 | `30` | SWELL depth minimum |
| `0x0059` | 9 | `depth_max_pct` | `0..100`, multiple of 5, ≥ min | `100` | SWELL depth maximum |
| `0x005A` | 10 | `amplitude_min_pct` | `0..100`, multiple of 5 | `10` | Generated segment amplitude minimum |
| `0x005B` | 11 | `amplitude_max_pct` | `0..100`, multiple of 5, ≥ min | `50` | Generated segment amplitude maximum |
| `0x005C` | 12 | `kind_mask` | bits 0..3, nonzero | `0x0F` | bit0 GATE, bit1 PING, bit2 SWELL, bit3 BEAT enabled |
| `0x005D` | 13 | `waveform_mask` | bits 0..2, nonzero | `0x07` | bit0 sine, bit1 triangle, bit2 pulse |
| `0x005E` | 14 | `envelope_mask` | bits 0..2, nonzero | `0x07` | bit0 sine, bit1 triangle, bit2 ramp (SWELL envelopes) |

Validation is **all-or-nothing** on every write, against the current stored bounds plus the new
value: per-field range/grid checks plus the kind 5 `RandomParams` rules (`min≤max` for all six
pairs, masks nonzero with no reserved bits, BEAT requires ≥2 frequency steps, GATE requires
`rate_max_half_hz≥2`, 5 % grid for duty/depth/amplitude). Any invalid write returns
`INVALID_VALUE` and leaves every bounds byte unchanged. Writes while a Random Sequence pattern
(ID 10) is active update the config and restart the randomizer with a fresh seed/50 ms crossfade;
writes while inactive simply store the bounds for the next start. Writes while a Quick pattern
(1–9) is active update the stored bounds only (the Quick pattern is unaffected).

## 4. Write validation and ZCL status

Writes use standard ZCL Write Attributes on cluster `0xFC00` with manufacturer code `0x1132`.
Validation happens **before** the attribute value is accepted (`check_value` semantics); an accepted
write is applied to the bridge at the next 10 ms render block boundary (Random bounds through the
bounds seqlock, other attributes through the mailbox). A rejected write leaves all stored targets,
globals, mode, pattern and audio state unchanged (no partial state change).

| Situation | ZCL status |
|---|---|
| Unknown attribute ID in `0xFC00` | `UNSUPPORTED_ATTRIBUTE` (`0x86`) |
| Write to read-only `active_mask` / `mode` / `pattern_active` | `READ_ONLY` (`0x88`) |
| Wrong ZCL data type | `INVALID_TYPE` (`0x8D`) |
| Out-of-range enum/number (`waveform>3`, `frequency<20` or `>1000`, `amplitude>100`, `phase>360`, `ramp<20` or `>5000`, `master>100`, `mute/live_run/all_stop>1`, `pattern_id>10`, any Random bounds range/grid/bit/cross-field failure) | `INVALID_VALUE` (`0x87`) |
| Valid write | `SUCCESS` (`0x00`) |

Each attribute in a multi-attribute ZCL Write Attributes command is validated and applied
independently; the write response reports a per-attribute status. Since each attribute is a single
scalar, there is no multi-field partial update within one attribute. `phase_deg=360` is the only
normalising accepted write: the descriptor is corrected to `0` by the sync task within 50 ms.

All writes use the existing firmware synth/executor path and the single `safety_limits.h` H5 ceiling
and per-motor continuous limiter (>50 % for max 5 s → ≤50 %; >75 % for max 2.5 s → ≤75 %; 20 ms
de-click ramp) uniformly with BLE live control and patterns. The limiter always stays active,
including in fail-safe stops.

## 5. Plant state, precedence and ramps

### 5.1 Boot state

On Zigbee boot the device is **IDLE and silent**, even when persisted settings are restored:

- `active_mask` = compiled profile mask; `mode=0` (IDLE);
- `master_amplitude`/`mute`/motor targets and Random bounds are restored from the NVS namespace
  `bw_zigbee` when a valid blob exists (section 10), otherwise defaults: `master_amplitude=100`,
  `mute=0`, motor targets off (`waveform=0`, `frequency=200`, `amplitude=0`, `phase=0`,
  `ramp=50`) and Random defaults from section 3.4;
- `live_run=0`, `pattern_id=0`, `pattern_active=0`, internal fail-safe flag clears;
- the synth run gate starts closed so restored/stored targets cannot produce output;
- **no pattern, live output, sequence, preset or NVS autoplay is ever auto-resumed** (persisted
  `pattern_id` is forced to `0`); boot remains silent until an explicit `live_run=1` or
  `pattern_id` nonzero write.

### 5.2 `live_run`, pattern and mode mapping

| State | `live_run` | `pattern_id` | `mode` |
|---|---|---:|---:|
| Boot or silent stored-target writes | `0` | `0` | `0` IDLE |
| `live_run=1` accepted | `1` | `0` | `1` LIVE |
| Pattern `1..10` active (Quick or Random) | `0` | `1..10` | `1` LIVE |
| `pattern_id=0` stops an active pattern (300 ms ramp, silent) | `0` | `0` | `0` IDLE |
| Explicit stop (`live_run=0`), `all_stop=1`, network loss or watchdog expiry | `0` | `0` | `3` STOPPED |
| Sequence mode | — | — | `2` reserved (not reachable in Zigbee v1) |

- Writes to `master_amplitude`, `mute` and motor attributes while silent update stored
  targets/globals **without opening the output gate** and preserve IDLE/STOPPED.
- Writing `live_run=1` latches LIVE, clears a latched fail-safe flag, stops any active pattern
  (clearing `pattern_id`/`pattern_active` and crossfading it out), opens the output gate and
  applies all stored targets/globals over `max(motor1..3 stored ramp_ms, 20 ms)`.
- Motor attribute writes while `live_run=true` apply that motor over its own stored `ramp_ms`
  (including a `ramp_ms` written earlier in the same process pass). Other motors are untouched
  (invariant I2). While a pattern is active motor writes update the hidden stored live targets
  and do not modify the active pattern.
- `master_amplitude`/`mute` writes while live/pattern active glide the master gain over
  `max(motor1..3 stored ramp_ms, 20 ms)`; stored per-motor targets are untouched.
- Writing `live_run=0` fades the current output (live or pattern) to silence over the 300 ms
  silence ramp (`BW_SILENCE_RAMP_MS`), latches `STOPPED`, clears any active pattern and preserves
  stored targets/globals/bounds.
- Writing `all_stop=1` has the same silence/latch effect and also preempts any sequencer/pattern
  state; write ordering gives `all_stop` priority when it arrives in the same 10 ms block as other
  writes (simultaneous `live_run=1` + `all_stop=1` ends STOPPED and silent).
- A subsequent `live_run=1` resumes the preserved stored targets with the normal live ramp.

### 5.3 Firmware pattern lifecycle (`0x0002` / `0x0003`)

- Writing `pattern_id=1..10` validates the preset/table (or current Random bounds) and starts or
  replaces a firmware pattern with a 50 ms carrier-phase-continuous crossfade. It preempts live
  output: `live_run` becomes `false`, the watchdog is disarmed, `pattern_id` reads back the id and
  `pattern_active=1`, `mode=LIVE`. The pattern then runs **autonomously in firmware** on the
  16 kHz render clock with no HA heartbeat or per-segment traffic; it continues indefinitely for
  Quick patterns (Random Sequence rotates generated 1–4 segments at their configured durations).
- Starting a pattern from STOPPED overrides the run latch with a soft start; stored live targets
  and globals are preserved. The pattern uses the fitted `active_mask` motor mask, so unfitted
  motors are exact zero.
- `master_amplitude`/`mute` apply live to the pattern. All safety limits (100 % ceiling,
  per-motor 50 %/5 s and 75 %/2.5 s limiter, 20 Hz floor, no DC) apply to every generated
  Quick/Random segment exactly as for live output. Quick presets are all 50 % amplitude;
  Random bounds may request up to 100 % and are still clamped by the limiter.
- Writing `pattern_id=0` (300 ms ramp) or `all_stop=1` stops the active pattern, silences output
  and reports `pattern_id=0`, `pattern_active=0`; `pattern_id=0` with no active pattern is an
  accepted no-op (IDLE/STOPPED/live state preserved as appropriate).
- Writing `live_run=1` stops any active pattern and resumes stored live targets (section 5.2).
  Writing `live_run=0` stops both.
- Random bounds writes while ID 10 is active apply/restart the running Random config; while
  inactive they are stored for next start (section 3.4).
- Network loss/leave signals stop active patterns immediately with the fail-safe ramp and clear
  `pattern_id`. The 30 s live watchdog is armed only while `live_run=true`; because patterns run
  with `live_run=false` they do **not** time out without coordinator writes. If the watchdog does
  fire (on live output), the same stop path clears any pattern/sequence and `pattern_id`.

Unfitted motors are silent regardless of stored targets; the bridge additionally forces their
rendered buffers to exact zero and the synth resets their limiter timers (invariant I3).

## 6. Fail-safe watchdog and network loss

### 6.1 Bounded watchdog (quiet coordinator)

While `live_run=true` (live output, not a pattern), a **30,000 ms watchdog** runs on the render
task clock:

- Every accepted valid custom-cluster write (motor/global/`live_run`/`pattern_id`/Random bounds)
  refreshes the deadline to `now_ms + 30000`. Reads/polls and rejected writes do not refresh it.
- If no accepted write arrives within 30,000 ms, the next render block (≤10 ms) starts a 300 ms
  silence ramp, clears any active pattern/sequence, sets `live_run=false`, latches `mode=STOPPED`,
  sets the internal fail-safe snapshot flag (not a ZCL attribute), and preserves stored targets.
  Worst-case time from last accepted write to exact silence is bounded by
  **30 s + one 10 ms block + 300 ms ramp ≈ 30.31 s**.
- The watchdog is inactive when `live_run=false` (IDLE/STOPPED, and while a pattern is active).
  Patterns do not require HA heartbeat writes; a pattern can run for hours without timeout.

### 6.2 Network loss / leave signals

The Zigbee task handles `EZB_ZDO_SIGNAL_LEAVE`, `EZB_ZDO_SIGNAL_PARENT_LOST` and
`EZB_NWK_SIGNAL_NO_ACTIVE_LINKS_LEFT`. On any of these it posts a lock-free fail-safe event to the
render task, which on its next ≤10 ms block flushes the stale attribute mailbox, starts the 300 ms
silence ramp, preempts any sequence/pattern state (clearing `pattern_id`/`pattern_active`), latches
`mode=STOPPED`, `live_run=false`, sets the internal fail-safe snapshot flag, and preserves stored
targets/globals/bounds. Worst-case signal-to-silence is ≈310 ms. `EZB_ZDO_SIGNAL_DEVICE_UNAVAILABLE`
is deliberately **not** treated as link loss: the SDK raises it for individual failed NWK/APS
transmissions (for example one unacknowledged report or response), so a transient RF miss must not
halt the plate; the 30 s watchdog bounds a genuinely silent live link.

The internal fail-safe flag exists only in the firmware `bw_zb_snapshot_t` (for diagnostics/tests);
it is **not** a readable or writable ZCL attribute in `0xFC00`. Converters observe stop state
through `mode`/`live_run`/`pattern_id`/`pattern_active`.

**Latched behavior:** after network loss or watchdog expiry the plate remains stopped (silent,
`live_run=false`, `pattern_id=0`, `STOPPED`). Other accepted writes (for example stored-target or
Random bounds updates) update stored settings silently and clear the internal fail-safe snapshot
flag, but output stays off while `live_run=false` and no pattern id is selected. Output resumes
only on a new explicit `live_run=1` or `pattern_id=1..10` write (for example from the coordinator
after rejoin); stale writes queued before the loss were discarded. On rejoin the coordinator may
read the attributes/ZCL status and issue `live_run=1` or a pattern id.

ZCL callbacks never touch the engine or block the 16 kHz audio path: validation is pure, and
accepted writes are stored in a fixed-size lock-free 32-bit atomic mailbox (latest-wins per
attribute) or the Random bounds seqlock. The render task drains them at block boundaries; a
separate low-priority sync task publishes snapshots into the ZCL data model under the Zigbee lock
and persists changed settings off the render task. The bridge uses no dynamic allocation
(host-tested). The watchdog and model state are also host-tested with deterministic milliseconds.

## 7. Attribute reporting and reads

- Readable attributes are marked `READ | REPORTING`; `all_stop` is write-only and not reportable.
  This includes `pattern_id`, `pattern_active` and all 15 Random bounds attributes.
- ZCL reads are served from the attribute descriptors, which are kept current by the sync task
  (≤50 ms after a state change). Z2M reads at interview/write time are supported.
- On a state change the sync task calls `ezb_zcl_set_attr_value` and requests an attribute report
  (`ezb_zcl_report_attr_cmd_req`) for each changed reportable attribute with manufacturer code
  `0x1132`. Reports outside Zigbee bindings/configured reporting may be dropped by the stack; the
  converter should configure/read attributes as needed. Active reporting on the owner's Z2M
  2.14.4-1 add-on is ⬜ not hardware-tested.
- **Local sync vs. remote writes (issue #109):** ESP-Zigbee-SDK 2.1.1 also invokes the custom
  cluster `write_attr_cb` (and callbacks can observe local sets) for the sync task's local
  `ezb_zcl_set_attr_value` updates. The sync task enters a task-token guard
  (`zigbee_local_guard.h`) around those local set calls; the custom-cluster callbacks treat a value
  update as local only when the caller token matches the sync task, so local updates are not fed
  back into the bridge mailbox or logged as invalid writes. `check_value_cb` remains unchanged for
  genuine coordinator writes (processed on the Zigbee mainloop task), which are still validated
  and posted to the bridge, even if they race with a local sync update. Each local descriptor update
  therefore updates the SDK value once and emits at most one report per changed reportable
  attribute, with no recursive mailbox writes, force-sync loops or spurious read-only warnings.
- `active_mask`, `mode`, `pattern_id` and `pattern_active` are reportable status; global, motor
  and Random bounds attributes are reportable state changes.

## 8. Factory reset, leave and persistence

- **Basic `ResetToFactoryDefaults` command (`0x0000` on Basic server):** the handler immediately
  posts the fail-safe stop (silence/latch) and schedules a reset task that erases the BlueWave
  `bw_zigbee` NVS namespace (stored motors/globals/Random bounds/pattern selector) and then calls
  `esp_zigbee_factory_reset()`, which clears all Zigbee datasets in the `"nvs"` partition's
  `"zigbee"` namespace and restarts the device; the device then boots factory-new/silent with
  default BlueWave settings and can steer onto a network again.
- **Zigbee leave (`EZB_ZDO_SIGNAL_LEAVE` / local reset):** output stops immediately with the
  fail-safe ramp as above and any active pattern is cleared; leave with rejoin lets the stack
  rejoin, leave with reset clears Zigbee datasets. A Zigbee leave alone does not erase the
  BlueWave `bw_zigbee` settings namespace; use the Basic factory-reset command (or
  `idf.py erase-flash`) to clear both. Re-commissioning behavior depends on the stack's leave
  type/coordinator.
- **Zigbee v1 does not store presets or autoplay**, and never stores uploaded sequences; those
  remain BLE-only (deferred #103). BlueWave's `bw_zigbee` namespace stores only the settings in
  section 10. (`bw_presets` is only used by the BLE build; the ADR 0006 note that
  `esp_zigbee_factory_reset()` behavior with other NVS namespaces was not tested still stands as a
  ⬜ unverified hardware risk; BlueWave explicitly erases its own namespace on factory reset.)
- Power-up after any reset is always silent (no autoplay/pattern resume) until an explicit
  `live_run=1` or `pattern_id=1..10` command.

## 9. Zigbee v1 limitations and security

- **Live controls, Quick patterns and Random Sequence only:** live motors/globals, `all_stop`,
  Quick patterns 1–9 and Random Sequence bounds/ID 10 are implemented; sequence upload/start and
  preset management/autoplay remain deferred to issue #103. The BLE protocol/web codec are
  unchanged and not present on this build. Pattern preset values are fixed firmware tables and
  are not user-editable over Zigbee; only the Random Sequence bounds and last selected
  `pattern_id` are stored (section 10).
- **No BLE/Web Bluetooth:** this transport does not advertise, link NimBLE or expose the GATT
  protocol. Zigbee2MQTT/Home Assistant is the client.
- **No pairing/security boundary:** standard Zigbee HA network security is provided by the stack;
  BlueWave is a local toy/actuator and is not a security boundary. No secrets or network keys are
  stored in the repository.
- **No DC / sub-20 Hz drive:** frequency range is strictly 20–1000 Hz; `0` is rejected on Zigbee
  (unlike BLE's explicit zero-as-silence field). Off/silence is `waveform=0`, `amplitude=0`, mute,
  `live_run=0`, `pattern_id=0` or `all_stop=1`.
- **Ramps and H5 limits are enforced in firmware regardless of what the coordinator writes.**
- **Hardware status:** builds, host tests and clean ZCL/SDK linkage are verified; radio join,
  Z2M interview, reports, physical output (live and patterns), watchdog/leave timing, NVS
  persistence across reboot/factory reset and runtime heap on H2 remain ⬜ pending owner hardware
  validation.

## 10. BlueWave NVS persistence (`bw_zigbee`)

The Zigbee firmware persists a single fixed **50-byte** blob under NVS namespace `bw_zigbee`,
key `state` (on the shared `nvs` partition). The pure codec is in `zigbee_bridge.c`; the ESP-IDF
NVS adapter is in `zigbee_srv.c` and is only used before the render task starts (load) and from
the Zigbee sync task (save, off the render path and outside the Zigbee lock). Host tests cover the
codec/restore behavior without NVS (`zigbee_persistence_encode_restore_and_corruption`).

Blob layout (all multi-byte values little-endian):

| Offset | Size | Field |
|---:|---:|---|
| 0 | 4 | Magic `BWZB` (`42 57 5A 42`) |
| 4 | 1 | Version `1` |
| 5 | 1 | Reserved, must be `0` |
| 6 | 1 | `master_amplitude_pct` (`0..100`) |
| 7 | 1 | `mute` (`0`/`1`) |
| 8 | 1 | `pattern_id` (`0..10`, last active/selected; forced to `0` on boot) |
| 9 | 24 | Motors 1–3, 8 bytes each in order: `waveform` u8, `frequency_hz` u16, `amplitude_pct` u8, `phase_deg` u16, `ramp_ms` u16 (offsets +0, +1, +3, +4, +6) |
| 33 | 15 | Random bounds in attribute order `0x0050..0x005E`, one u8 each (section 3.4) |
| 48 | 2 | CRC-16/CCITT-FALSE over bytes `0..47`, little-endian |

Behavior:

- On boot (before the render task starts), `app_main` loads the blob and calls
  `bw_zb_bridge_load_persist()`. A missing blob leaves documented boot defaults. Any wrong length,
  magic/version/reserved mismatch, CRC failure, out-of-range motor/global value or invalid Random
  bounds rejects the **whole** blob all-or-nothing and leaves defaults; a corrupt blob is never
  partially applied.
- Restore copies stored motor targets, `master_amplitude`, `mute` and Random bounds into the
  engine/bounds config, but forces `mode=IDLE`, `live_run=0`, `pattern_id=0`, `pattern_active=0`,
  fail-safe clear and the output gate closed. Boot remains exact silence; stored targets are
  applied only after an explicit `live_run=1` or pattern start.
- Changed persisted fields (motor/global/random bounds/active `pattern_id`) are detected from
  snapshots by the sync task and written back to NVS. Quick-pattern defaults are immutable
  compile-time tables and are not duplicated in NVS; only the selector/`pattern_id` is recorded.
- Basic `ResetToFactoryDefaults` erases the `bw_zigbee` `state` key before the Zigbee stack
  factory reset; after restart the device is factory-new/silent with default BlueWave settings.
- Hardware NVS persistence across power cycles, factory reset and namespace erase is
  ⬜ not yet validated on an H2 board.
