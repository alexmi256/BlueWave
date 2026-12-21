# 07a — Zigbee2MQTT external converter and Home Assistant

How to expose a BlueWave Zigbee firmware board (ESP32-H2, `BW_TRANSPORT=zigbee`) in Home Assistant
through **Zigbee2MQTT 2.14.4-1** using the repository's external converter, without a custom Home
Assistant integration and without creating a new MQTT user or broker login. Z2M owns the MQTT
connection and publishes Home Assistant discovery for every exposed entity.

- Converter: [`integrations/zigbee2mqtt/bluewave.js`](../integrations/zigbee2mqtt/bluewave.js)
- Wire contract (authoritative): [`docs/zigbee-cluster.md`](zigbee-cluster.md)
- Firmware build/flash: [`docs/07-zigbee.md`](07-zigbee.md), [`firmware/README.md`](../firmware/README.md)
- H2 board wiring: [`docs/06-esp32-h2-supermini.md`](06-esp32-h2-supermini.md)
- Drive limits: [`docs/05-hardware.md`](05-hardware.md), `safety_limits.h`

**Status (issue #101):** converter and Node contract tests are ✅ implemented and pass; docs are
✅ written. Installation into the owner's live Z2M add-on, pairing a real H2 board, HA entity
creation and end-to-end commands are ⬜ **pending issue #102** and are not claimed as hardware
verified. No H2 board was flashed or tested in #99/#100/#101.

## 1. Converter API assumptions (Z2M 2.14.4-1)

`bluewave.js` is self-contained CommonJS and only requires
`require('zigbee-herdsman-converters')` (plus standard JavaScript/built-ins). It was written
against `zigbee-herdsman-converters` **26.139.0** bundled with Z2M 2.14.4-1:

- Identity: `model`/`zigbeeModel` = `BlueWave Zigbee`, `vendor` = `BlueWave`, fingerprint
  `{manufacturerName: "BlueWave", modelID: "BlueWave Zigbee"}`, non-`0.0.0`
  `version: "0.0.1"` (so Z2M configures on first interview and on version changes),
  `ota: false` (Z2M 2.14 field) and `supportsOta: false` (legacy field kept harmless), no OTA image.
  Basic-cluster manufacturer `BlueWave` matches the device page vendor/model.
- Custom cluster `0xFC00`, manufacturer code `0x1132`, registered on the device with
  `device.addCustomCluster("bluewaveCluster", ...)` from a `ModernExtend` entry in
  `definition.extend` (its `onEvent` `start` hook and `configure`), matching the call made by
  `modernExtend.deviceAddCustomCluster`. The root package does not export that helper in 26.139.0,
  so the converter builds the same tiny extend object locally and still requires only
  `zigbee-herdsman-converters`.
- All 38 attributes match `docs/zigbee-cluster.md` exactly (IDs, ZCL types `0x10`/`0x20`/`0x21`,
  access/write/read/report flags, min/max restrictions, manufacturer code `0x1132` on the cluster
  and every attribute). Every read, write and configure-reporting call passes
  `{manufacturerCode: 0x1132}` explicitly.
- Writes validate the firmware limits/grids locally and round in-range decimals to the firmware's
  integer/grid values (for example phase `359.6` → `360`, random frequency `126 Hz` → raw `13` =
  130 Hz, random duty `33 %` → `35 %`). `all_stop` is a write-only single-value enum
  (`"STOP"`), which Z2M discovers as a Home Assistant **button**; it writes BOOL `true` to
  `0x0013`. `convertSet` never returns optimistic `state`: after a successful writable attribute
  write it performs a best-effort read-back (ignored if it fails) and state otherwise updates from
  device reports/read responses. ZCL errors (for example `INVALID_VALUE`, `READ_ONLY`,
  `UNSUPPORTED_ATTRIBUTE`) propagate to Z2M's log/UI.
- `fromZigbee` accepts `attributeReport` and `readResponse`, maps only keys present in the frame
  (sparse reports preserve previously reported state), and also tolerates numeric attribute IDs if
  the custom cluster was not registered yet.

If a future Z2M version renames an API, use
`node --check integrations/zigbee2mqtt/bluewave.js` and the tests below as the first check; update
the converter and tests together.

## 2. Install the converter

Z2M auto-loads `.js`/`.cjs`/`.mjs` files from its `external_converters` directory (no build step,
no npm install, no editing of the add-on's `node_modules`).

1. Copy [`integrations/zigbee2mqtt/bluewave.js`](../integrations/zigbee2mqtt/bluewave.js) to the
   Z2M external converters folder:
   - From the Home Assistant host: `/homeassistant/zigbee2mqtt/external_converters/bluewave.js`
     (create the directory if it does not exist).
   - Inside the Zigbee2MQTT add-on this is visible as
     `/config/zigbee2mqtt/external_converters/bluewave.js`.
   Use Samba, the File editor add-on, or SSH as convenient. No credentials or secrets belong in
   the file.
2. Load it with either method:
   - **Restart** the Zigbee2MQTT add-on (auto-loads everything in the folder), or
   - **Hot-reload/save via MQTT** on `zigbee2mqtt/bridge/request/converter/save` with JSON
     payload `{"name":"bluewave.js","code":"<JSON-escaped file contents>"}` and wait for the
     `zigbee2mqtt/bridge/response/converter/save` response. The running Z2M frontend also lists
     loaded external converters and their code.
3. Check the Z2M log for `Loaded external converter 'bluewave.js'.` If Z2M logs
   `Invalid external converter ... ignored` and renames the file to `.invalid`, the file has a
   syntax error or an API mismatch; fix it and reload. No new MQTT user is needed: Z2M already
   publishes HA MQTT discovery over its existing Mosquitto connection.

## 3. Flash and pair the H2 Zigbee board

1. Wire the ESP32-H2 SuperMini and MAX98357A boards per
   [`docs/06-esp32-h2-supermini.md`](06-esp32-h2-supermini.md). Flash a `BW_TRANSPORT=zigbee`
   build (`std_bringup` = motor 1 only, `active_mask=0x01`; `tdm8_16` = motors 1–3,
   `active_mask=0x07`) using the exact commands in [`docs/07-zigbee.md`](07-zigbee.md) §3–4.
   This build has **no BLE/Web Bluetooth**; the web app will not see it.
2. In Z2M, open **Permit join** (All, for example 120 s) — frontend or MQTT request
   `zigbee2mqtt/bridge/request/permit_join` with `{"value":true,"time":120}`.
3. A factory-new H2 firmware starts network steering automatically after boot; power-cycle/reset
   the board while permit join is open, and keep it powered during interview. If a previously
   paired board must be made factory-new, send the Basic cluster `ResetToFactoryDefaults` command
   (or erase flash with `idf.py -p /dev/ttyACM0 erase-flash` and reflash per `docs/07-zigbee.md`
   §4; see also `docs/zigbee-cluster.md` §8); a Zigbee leave alone does not erase the BlueWave
   `bw_zigbee` settings namespace (see `docs/zigbee-cluster.md` §8).
4. Expected interview/device page:
   - Manufacturer `BlueWave`, model `BlueWave Zigbee`, Router, endpoint **1**, profile `0x0104`,
     device ID `0x0000`, power source SinglePhaseMains.
   - Server clusters: Basic `0x0000`, Identify `0x0003`, BlueWave custom cluster `0xFC00`
     manufacturer code `0x1132` (38 attributes).
   - Basic values: ZCL version `0x08`, ApplicationVersion `0`, SWBuildID `0.1.0-dev` (current
     build), ManufacturerName `BlueWave`, ModelIdentifier `BlueWave Zigbee`.
   - Z2M runs `configure` once (version `0.0.1`): binds `0xFC00`, reads all 37 readable
     attributes, then configures reporting on them in chunks. Bind failures fail configure; read
     and reporting chunks are best-effort so one rejected chunk does not abort the rest (writes
     also read back). Initial state populates even before the first spontaneous report.

## 4. Entities and attribute mapping

Z2M adds a `linkquality` diagnostic sensor automatically for every device; the converter does
not declare a duplicate expose. All writes are validated in firmware as well as by the converter;
state only updates from device reports/read responses.

### 4.1 Global and status

| Z2M property | HA entity | Unit / range / step | Attribute / semantics |
|---|---|---|---|
| `master_amplitude` | number | `%`, 0–100, step 1 | `0x0010` UINT8 R/W/report; applied live to live output and patterns; stored while silent; boot default 100. |
| `mute` | switch | `true`/`false` | `0x0011` BOOL R/W/report; glides master to 0/back, per-motor targets unchanged. |
| `live_run` | switch | `true`/`false` | `0x0012` BOOL R/W/report; on stops any pattern, resumes stored live targets, arms 30 s watchdog; off ramps to silence and latches STOPPED. |
| `all_stop` | **button** | press payload `"STOP"` | `0x0013` BOOL **write-only**; writes `1` to pulse ALL_STOP: 300 ms ramp to silence, clears pattern/live_run, latches STOPPED. No read/state/report; cannot be a switch because there is no readable state. |
| `pattern_id` | select | `off`, `pulse_buzz`, `two_tone_beat`, `ping_tap`, `chug`, `slow_throb`, `swell`, `heartbeat`, `rumble`, `stutter`, `random_sequence` | `0x0002` UINT8 R/W/report (`0..10` matching the firmware/web Quick-pattern names; Z2M/HA label `off` maps to wire raw `0`/none/stop so it does not collide with HA's `None` reset-to-unknown sentinel). Nonzero starts/replaces a firmware pattern and preempts live; `off` stops with 300 ms ramp. |
| `pattern_active` | binary sensor | `true`/`false` | `0x0003` BOOL read-only/report; `1` while a firmware pattern (Quick or Random) is active. |
| `mode` | enum sensor | `idle`, `live`, `sequence`, `stopped` | `0x0001` UINT8 read-only/report; `0..3` (`sequence` reserved in Zigbee v1). |
| `active_mask` | numeric sensor | 0–7 (diagnostic) | `0x0000` UINT8 read-only/report; bitmask of fitted motors (`0x01` std_bringup, `0x07` tdm8_16). |
| `linkquality` | numeric sensor | LQI (diagnostic) | Z2M built-in per-message link quality, not a `0xFC00` attribute. |

### 4.2 Per-motor controls (motor 1–3)

Motor 1 base `0x0020`, motor 2 `0x0030`, motor 3 `0x0040` (offset `+0..+4`). All are
Read/Write/Report and stored in NVS. Unfitted motors are always silent (`active_mask`) but their
attributes remain writable/readable.

| Z2M property | HA entity | Unit / range / step | Attribute offset / firmware range |
|---|---|---|---|
| `waveform_1..3` | select | `off`, `sine`, `triangle`, `pulse` | `+0` UINT8 `0..3`; pulse is a 50 % square. |
| `frequency_1..3` | number | `Hz`, UI 20–250, step 5 | `+1` UINT16; firmware strict range 20–1000 Hz (0/1–19/>1000 → `INVALID_VALUE`). HA shows the 20–250 Hz tactile band; MQTT writes are validated against the firmware 20–1000 Hz range. |
| `amplitude_1..3` | number | `%`, 0–100, step 5 | `+2` UINT8 0–100 %; stored target only — H5 ceiling and continuous-drive limiter still apply at render time. |
| `phase_1..3` | number | `°`, 0–360, step 5 | `+3` UINT16 0–360°; writing 360° is accepted and normalised to 0° by firmware (reports show 0). |
| `ramp_1..3` | number | `ms`, 20–5000, step 5 | `+4` UINT16 20–5000 ms soft-start/glide minimum. |

### 4.3 Random Sequence bounds (`pattern_id = random_sequence`, ID 10)

All 15 attributes are `UINT8` Read/Write/Report at `0x0050..0x005E` and stored in NVS. The
converter exposes physical units and converts to/from firmware raw units. `config` entities
appear under Home Assistant's device configuration section.

| Z2M property | HA entity | Unit / range / step | Attribute (raw) | Conversion / notes |
|---|---|---|---|---|
| `random_duration_min` | number | s, 1–30, step 1 | `0x0050` `random_duration_min_s` | same raw; ≤ max. |
| `random_duration_max` | number | s, 1–30, step 1 | `0x0051` `random_duration_max_s` | same raw; ≥ min. |
| `random_frequency_min` | number | Hz, 20–250, step 10 | `0x0052` `random_frequency_min_10hz` | raw = Hz / 10 (2–25); with BEAT enabled max must be ≥ min + one 10 Hz step. |
| `random_frequency_max` | number | Hz, 20–250, step 10 | `0x0053` `random_frequency_max_10hz` | raw = Hz / 10 (2–25). |
| `random_rate_min` | number | Hz, 0.5–10, step 0.5 | `0x0054` `random_rate_min_half_hz` | raw = Hz × 2 (1–20). |
| `random_rate_max` | number | Hz, 0.5–10, step 0.5 | `0x0055` `random_rate_max_half_hz` | raw = Hz × 2 (1–20); with GATE enabled raw ≥ 2 (1.0 Hz). |
| `random_duty_min` | number | %, 5–95, step 5 | `0x0056` `random_duty_min_pct` | same raw; multiple of 5. |
| `random_duty_max` | number | %, 5–95, step 5 | `0x0057` `random_duty_max_pct` | same raw; multiple of 5, ≥ min. |
| `random_depth_min` | number | %, 0–100, step 5 | `0x0058` `random_depth_min_pct` | same raw; multiple of 5. |
| `random_depth_max` | number | %, 0–100, step 5 | `0x0059` `random_depth_max_pct` | same raw; multiple of 5, ≥ min. |
| `random_amplitude_min` | number | %, 0–100, step 5 | `0x005A` `random_amplitude_min_pct` | same raw; multiple of 5. |
| `random_amplitude_max` | number | %, 0–100, step 5 | `0x005B` `random_amplitude_max_pct` | same raw; multiple of 5, ≥ min. |
| `random_kind_mask` | select | label combos of `gate`(1), `ping`(2), `swell`(4), `beat`(8) | `0x005C` `random_kind_mask` | raw 1–15; label joins enabled bits with `+`, e.g. `gate+swell` = 5, `gate+ping+swell+beat` = 15. Numeric raw 1–15 is also accepted by `/set`. |
| `random_waveform_mask` | select | label combos of `sine`(1), `triangle`(2), `pulse`(4) | `0x005D` `random_waveform_mask` | raw 1–7; e.g. `sine+pulse` = 5. Numeric raw 1–7 accepted. |
| `random_envelope_mask` | select | label combos of `sine`(1), `triangle`(2), `ramp`(4) | `0x005E` `random_envelope_mask` | raw 1–7; e.g. `triangle+ramp` = 6. Numeric raw 1–7 accepted. |

The firmware validates Random bounds **all-or-nothing** on every write against the currently
stored bounds (min ≤ max for all six pairs, nonzero masks with no reserved bits, BEAT needs ≥2
frequency steps, GATE needs rate_max ≥ 1.0 Hz, 5 % grid for duty/depth/amplitude). A rejected
write returns `INVALID_VALUE` and leaves all 15 bounds unchanged. While `pattern_id=random_sequence`
is active, accepted bounds writes update the config and restart the randomizer; while inactive
they are stored for the next start. If changing a min/max pair would transiently invert min > max,
write the expanding side first (raise max before raising min, lower min before lowering max).

## 5. Example Home Assistant automations/scripts

Replace `<bluewave_friendly_name>` with the device's Z2M friendly name and adjust entity IDs
(`button.<bluewave>_all_stop`, etc.) to the names Home Assistant generates. MQTT `/set` payloads
are the most stable form across naming choices; entity services work once discovery has created
the entities.

### Start a Quick pattern (runs autonomously without a watchdog)

```yaml
action:
  - service: mqtt.publish
    data:
      topic: zigbee2mqtt/<bluewave_friendly_name>/set
      payload: '{"pattern_id": "heartbeat"}'
  # Equivalent once HA discovery has created the select entity:
  # - service: select.select_option
  #   target:
  #     entity_id: select.<bluewave>_pattern
  #   data:
  #     option: heartbeat
```

### All stop button / emergency stop

```yaml
action:
  - service: button.press
    target:
      entity_id: button.<bluewave>_all_stop
  # Equivalent MQTT:
  # - service: mqtt.publish
  #   data:
  #     topic: zigbee2mqtt/<bluewave_friendly_name>/set
  #     payload: '{"all_stop": "STOP"}'
```

### Configure and start a Random Sequence

Write the bounds first (safe order; each MQTT key becomes a separate ZCL write), then start
`pattern_id = random_sequence`:

```yaml
action:
  - service: mqtt.publish
    data:
      topic: zigbee2mqtt/<bluewave_friendly_name>/set
      payload: >-
        {"random_duration_min": 2, "random_duration_max": 5,
         "random_frequency_min": 40, "random_frequency_max": 80,
         "random_rate_min": 1, "random_rate_max": 4,
         "random_duty_min": 20, "random_duty_max": 60,
         "random_depth_min": 30, "random_depth_max": 80,
         "random_amplitude_min": 20, "random_amplitude_max": 40,
         "random_kind_mask": "gate+ping+swell+beat",
         "random_waveform_mask": "sine+triangle+pulse",
         "random_envelope_mask": "sine+triangle+ramp"}
  - delay:
      milliseconds: 500
  - service: mqtt.publish
    data:
      topic: zigbee2mqtt/<bluewave_friendly_name>/set
      payload: '{"pattern_id": "random_sequence"}'
```

### Live control (30 s watchdog)

```yaml
action:
  - service: mqtt.publish
    data:
      topic: zigbee2mqtt/<bluewave_friendly_name>/set
      payload: >-
        {"master_amplitude": 40, "mute": false,
         "waveform_1": "pulse", "frequency_1": 65,
         "amplitude_1": 50, "phase_1": 0, "ramp_1": 50}
  - service: mqtt.publish
    data:
      topic: zigbee2mqtt/<bluewave_friendly_name>/set
      payload: '{"live_run": true}'
```

While `live_run=true`, keep sending an accepted write at least every 30 s (the firmware watchdog
stops live output at ~30.31 s worst case). End with `{"live_run": false}` or the all-stop button.
Patterns run in firmware without that watchdog; stop them with `{"pattern_id": "off"}` (wire raw `0`),
`all_stop`, `live_run=0/1`, or network loss.

## 6. Safety and behavior notes

- **Drive limits are firmware-owned.** The single `safety_limits.h` H5 ceiling and per-motor
  continuous-drive limiter (>50 % for max 5 s → clamp ≤50 %; >75 % for max 2.5 s → clamp ≤75 %;
  20 ms de-click ramp) apply to Zigbee live writes and patterns exactly as to BLE. The converter
  and HA cannot raise ceilings or bypass clamps.
- **Boot is always silent/IDLE.** Restored `bw_zigbee` settings (motors, globals, Random bounds,
  last `pattern_id`) never auto-play; output starts only on an explicit `live_run=1` or
  `pattern_id=1..10`.
- **No DC and no sub-20 Hz drive.** Frequency starts at 20 Hz; off/silence is `waveform=off`,
  amplitude 0, mute, `live_run=0`, `pattern_id=0` or `all_stop=1`.
- **Ramps are mandatory.** Soft start/stop and glides use `ramp_ms` (minimum 20 ms); explicit
  stop uses the 300 ms silence ramp.
- **Fail-safe stops.** Live output (`live_run=true`) is stopped by the 30 s watchdog; Zigbee
  network loss/leave signals stop live and active patterns (300 ms ramp, ~310 ms worst case) and
  latch `STOPPED` until a new explicit start. Quick/Random patterns run autonomously without HA
  traffic while `live_run=false` and do not time out, but are stopped by network loss,
  `all_stop`, `pattern_id=off` (raw `0`), or `live_run=0/1`.
- **Fitted motors only.** `active_mask` reports the compiled I2S profile (`0x01` or `0x07`);
  unfitted motors stay exact zero regardless of stored writes.
- **Zigbee v1 scope.** Live controls, Quick patterns 1–9 and Random Sequence (ID 10) are
  available. Sequence upload, presets and autoplay are deferred to issue #103. This build has no
  BLE/Web Bluetooth path. No OTA (`ota: false`).
- **Not a security boundary.** Standard Zigbee HA network security applies; BlueWave is a local
  toy/actuator. No secrets, network keys or credentials are stored in this repository or converter.

## 7. Troubleshooting

| Symptom | Checks |
|---|---|
| Converter not loaded / log says invalid and file renamed `.invalid` | Confirm the file is at `/config/zigbee2mqtt/external_converters/bluewave.js` (host `/homeassistant/zigbee2mqtt/external_converters/bluewave.js`), extension `.js`, and passes `node --check integrations/zigbee2mqtt/bluewave.js`. Run `node --test tests/zigbee/` on Node 22. Check Z2M version is 2.14.x / zhc 26.x. Restart add-on or resend the MQTT converter/save request. |
| Device interviewed as unsupported/unknown model | Verify Basic ManufacturerName is exactly `BlueWave` and ModelIdentifier exactly `BlueWave Zigbee`, Router on endpoint 1 with cluster `0xFC00` manufacturer code `0x1132`. Older firmware without #99/#100 lacks `pattern_id`/Random attributes; reflash current Zigbee build per `docs/07-zigbee.md`. |
| Configure fails / no entities / reads fail | Check Z2M log for the failing cluster/attribute and `manufacturerCode 0x1132`. Re-run device **Reconfigure** in Z2M (definition version `0.0.1`). A wrong manufacturer code or cluster ID returns `UNSUPPORTED_ATTRIBUTE`/`READ_ONLY`; check `docs/zigbee-cluster.md` §2.2/§4. |
| Missing reports or stale state | The converter reads all 37 readable attributes once during configure and configures reporting in chunks of 4. Try a `/get` on a property (Z2M publishes a read request); check the device is online, routed and `linkquality` is sane. Sparse reports only update keys present in the frame; other state is retained. |
| Write rejected | Z2M surfaces the ZCL status. `INVALID_VALUE`: out of range/grid or Random cross-field failure (all 15 bounds remain unchanged); `READ_ONLY`: attempted status write; `UNSUPPORTED_ATTRIBUTE`: firmware/cluster mismatch; `INVALID_TYPE`: wrong data type. See `docs/zigbee-cluster.md` §4. |
| Output stops after ~30 s | Expected live watchdog when no accepted custom-cluster write arrives within 30 s. Use a firmware pattern for autonomous run, or refresh live writes. The device latches `STOPPED` (`mode=stopped`, `live_run=false`); send a new `live_run=1` or `pattern_id` to restart. |
| `all_stop` appears as a button, not a switch | Intentional: `0x0013` is write-only with no state. Pressing it sends `STOP` and writes BOOL `1`; state comes from `mode`, `live_run`, `pattern_id`, `pattern_active`. |
| Device unavailable/offline | Check 5 V power, H2 USB/board health, permit join/pairing, Zigbee channel/network, and wiring per `docs/06-esp32-h2-supermini.md`. A Basic `ResetToFactoryDefaults` erases the `bw_zigbee` settings and Zigbee datasets and reboots silent/factory-new. |

## 8. Uninstall / rollback

- **Disable converter without deleting the pair:** remove
  `/config/zigbee2mqtt/external_converters/bluewave.js` and restart Z2M, or publish
  `{"name":"bluewave.js"}` to `zigbee2mqtt/bridge/request/converter/remove`. Z2M then no longer
  recognizes the device definition.
- **Remove from HA/Z2M:** remove the BlueWave device in Z2M (optional: factory-reset the firmware
  first with Basic `ResetToFactoryDefaults` so it leaves and erases `bw_zigbee`), then delete any
  retained `zigbee2mqtt/<bluewave_friendly_name>` topics/discovery if needed.
- **Rollback:** replace `bluewave.js` with the previous version and restart/reload Z2M. No
  firmware change is needed to uninstall or roll back the converter; the paired Zigbee firmware
  remains controllable by ZCL writes directly if required.

## 9. Tests and validation

```sh
node --test tests/zigbee/   # converter contract/tests (10 tests, no npm dependencies)
node --test tests/web/      # existing web tests
bash tools/check.sh         # local gate: host CTest + S3 build + web + converter tests
```

The converter tests load `integrations/zigbee2mqtt/bluewave.js` with a stubbed root
`zigbee-herdsman-converters` module, assert the exact 38-attribute `0xFC00` definition with
manufacturer code `0x1132`, all exposes/ranges/units/steps, sparse/full `fromZigbee` conversion,
scaling and mask round-trips, write validation/rounding, `all_stop` as write-only BOOL `true`, no
optimistic state, configure reads/reporting and chunk-failure tolerance, and error propagation. CI
runs both Node test suites in the `web-tests` job.
