# 02 — Architecture

## 1. System overview

```mermaid
flowchart LR
  subgraph Browser["Web app on GitHub Pages (static, HTTPS)"]
    UI["Control panels<br/>1 motor → 3 motors<br/>global controls, sequence editor, presets"]
    CODEC["protocol.js codec"]
    TRANSPORT["Web Bluetooth transport<br/>chunked writes / notifications"]
    UI --> CODEC --> TRANSPORT
  end

  subgraph Firmware["ESP32-S3 / ESP32-H2 firmware (ESP-IDF, C)"]
    BLE["NimBLE GATT server<br/>+ chunk reassembly + lease timer"]
    PROTO["protocol parser / dispatcher"]
    ENGINE["Synth engine<br/>3 motor voices, ramps, safety limits"]
    SEQ["Sequence engine<br/>up to 128 steps, own timer, loop"]
    NVS["NVS presets<br/>versioned + CRC"]
    I2S["I2S output backend<br/>std_bringup | tdm8_16"]
    BLE --> PROTO --> ENGINE
    PROTO --> SEQ --> ENGINE
    PROTO --> NVS
    ENGINE --> I2S
  end

  subgraph Rig["Rig"]
    AMP["3 × MAX98357A<br/>TDM slots 0 / 1 / 2"]
    MOT["3 × FOSTER 643235<br/>120° under plate"]
    SAND["Plate + sand/beads"]
    AMP --> MOT --> SAND
  end

  TRANSPORT -. "BLE GATT: commands, sequence chunks; notifications: status" .-> BLE
  I2S -- "LRC, BCLK, DIN (shared)" --> AMP
```

## 2. Ownership boundary (engine vs choreography)

- **Device (ESP32-S3 or ESP32-H2) owns synthesis, timing and persistence.** It generates every
  motor's waveform sample by sample, holds the sequence table in RAM and steps it on its own timer,
  and stores presets + autoplay in NVS.
- **Web app owns user interaction and authoring.** It edits parameters, composes sequences, uploads
  them, shows device status, and provides global controls. It is not in the timing path.
- **What travels over BLE:** compact binary commands, live parameter updates, sequence chunks,
  status notifications. **No audio or waveform samples.**
- **Day-one 3-motor model:** the engine always has three motor voices (motor 1/2/3 ↔ slots 0/1/2).
  The hardware profile reports which slots are fitted (`active_mask`); unfitted motors' parameters
  are accepted and kept in state but produce no output. There is no single-motor protocol or
  single-motor state shape to later replace.

## 3. Firmware structure (planned under `firmware/`, created by F0)

| Module | Responsibility | Direct hardware access? | Host-testable |
|---|---|---|---|
| `protocol` | Frame encode/decode, chunk reassembly helper, CRC, command/response structs matching `docs/protocol.md` | No | Yes |
| `synth` (engine) | 3 voice oscillators, phase accumulators, waveform tables, glide/ramp of frequency/amplitude/phase, master gain, safety clamps, 3 channel buffers | No | Yes |
| `pattern` (in synth component) | Pure firmware pattern primitives: gate/throb, ping/burst + heartbeat, swell/LFO, normalized two-tone beat; per-motor phase/envelope math rendered in the synth loop (§7.6) | No | Yes |
| `sequencer` | 128-step table store, validation, own playback clock (sample-accurate step timing), loop logic, status snapshot | No | Yes |
| `presets` | Versioned + CRC serialized preset blob, NVS namespace adapter split from pure serialization | Adapter only | Yes (serialization) |
| `i2s_out` | Backend selection (`std_bringup` / `tdm8_16`) and board pin selection (S3 / H2), I2S channel init, DMA write loop from engine buffers | Yes (ESP-IDF I2S) | No |
| `ble_srv` | NimBLE GATT service/characteristics, chunk RX, notify TX, connection/lease events, command queue hand-off | Yes (NimBLE); pure `ble_exec` only on Zigbee build | No |
| `zigbee_srv` | ESP32-H2 Zigbee-only transport (`BW_TRANSPORT=zigbee`): pure custom-cluster mapping/validation/watchdog/lock-free hand-off (`zigbee_bridge.c`, `zigbee_patterns.c`) + ESP-Zigbee-SDK Router/cluster adapter (`zigbee_srv.c`); see `docs/zigbee-cluster.md` and `docs/07-zigbee.md` | Adapter only | Yes (bridge) |
| `app_main` / control task | Wires modules, starts render task and BLE or Zigbee transport, boot-silent policy, autoplay from NVS (BLE only) | Yes | No |

### 3.1 Render loop and concurrency model

- One dedicated render task at high priority owns the synth + sequencer and writes 3-channel (or
  2-slot, or 8-slot) interleaved frames into the I2S DMA via blocking `i2s_channel_write` in small
  blocks (target ~5–10 ms per block). The DMA/auto-clear behaviour guarantees silence if the task
  stalls (`auto_clear`).
- BLE callbacks and the NimBLE host task do not touch engine state directly: they validate frames
  with the pure protocol module and post a command message to a queue read by the control/render
  path at a block boundary. Live parameter changes are applied atomically between blocks, never
  mid-block, and the synth's glide state makes the transition continuous.
- Sequence uploads are assembled in a staging buffer, checked, and committed to the active table
  atomically; playback sees either the old or the new table, never a partial one.
- Firmware pattern primitives (`pattern` module, `docs/protocol.md` §7.6) are configured by one
  `SET_PATTERN` command and render sample-accurately inside the synth loop with a phase-continuous
  crossfade over `ramp_ms`; stored live targets and the sequencer stay intact underneath so
  preemption (`SET_MOTOR`/`SET_GLOBAL`/`SET_RUN`/`ALL_STOP`/`SEQ_START`) and lease/link loss are
  click-free. Patterns are live-leased and are not stored in NVS presets.
- No dynamic allocation in the render path; buffers sized at compile time. Sequencer memory
  budget (F3, asserted with C11 `sizeof` in `sequencer.c`): each stored normalised step
  (`bw_sequencer_step_t`: `duration_ms` + 3 × 10-byte `bw_motor_params_t`) is 32 bytes; the active
  table is 128 × 32 B + 6 B metadata = 4102 B and the staging table is the same 4102 B (the packed
  wire step record is 26 B, `docs/protocol.md` §7.3.1); sequencer playback/status state (current
  step, sample position, loop counter, state, error code, padding) is 16 B. Total
  `bw_sequencer_t` = 8220 B (8192 B steps + 12 B table metadata + 16 B state), fixed and
  static-allocated — comfortably inside ESP32-S3 DRAM alongside NimBLE. The exact field packing is
  fixed by `docs/protocol.md` (W1).

### 3.2 Motor parameter model (schema fixed by W1; intent below)

Per motor (1–3): `enabled`, `waveform` ∈ {off, sine, triangle, pulse}, `frequency_hz`,
`amplitude_pct` (0–100), `phase_deg` (0–360), `ramp_ms`. Global: run/stop, master amplitude/mute.
Ranges exposed to the client are limited by the device's reported hard limits; the device always
clamps to its own safety constants whatever the client sends.

- **Waveform generation:** per-voice 32-bit phase accumulator indexed by frequency; the phase offset
  is the voice's phase setpoint. Sine from a table (or interpolated), triangle and pulse derived from
  the same phase. In v1 "pulse" is a 50 % square (Q5); the protocol enum leaves room for a duty
  parameter in a future version.
- **Glides:** changing frequency, amplitude or phase does not jump the signal. Amplitude and phase
  glide linearly over `ramp_ms`; frequency glides (sweep) to the new target over `ramp_ms`. Off/on
  and global stop use the same ramp mechanism with an enforced minimum ramp time (exact minimum in
  `docs/protocol.md`). Ramp semantics are defined once in `docs/protocol.md`; the engine tests
  assert continuity (bounded sample-to-sample change), not a particular curve beyond the spec.
- **Safety ceiling enforcement:** after all mixing/global scaling the engine applies the amplitude
  clamp (from the limits header; provisional conservative defaults <= 10 % initial amplitude until
  H5's empirical temperature checks), the frequency clamp (minimum 20 Hz; ceiling 1000 Hz by
  default, compile-time constant per Q6), and refuses zero-Hz "DC" output — a zero-frequency
  request is treated as off/silence.

### 3.3 Output profiles

| Profile | I2S mode | Frame | Sample rate | Active motors | Used in |
|---|---|---|---|---|---|
| `std_bringup` | Standard Philips, 2 slots | 2 × 16-bit | 16 kHz | slot 0 (left) only | F1 bring-up, H5 empirical temperature runs, ME1 spike |
| `tdm8_16` | TDM, PCM-short frame sync | 8 × 16-bit = 128 BCLK, all 8 slots enabled, 0–2 populated, 3–7 zero | 16 kHz | 0, 1, 2 | M3 onward |

A single compile-time profile constant selects the backend; the engine, protocol and web app are
identical in both. The GPIO pins are the same for both profiles on a given board and are selected
at configure time by `BW_BOARD` (default `s3`, validated against the IDF target):

| Board | Target | I2S WS/LRC / BCLK / DIN | Memory | Notes |
|---|---|---|---|---|
| `s3` (default) | `esp32s3` | GPIO4 / GPIO5 / GPIO6 | 16 MB flash, 8 MB octal PSRAM | WeAct ESP32-S3 N16R8; original board, pins in `docs/05-hardware.md` §2.2 |
| `h2` | `esp32h2` | GPIO10 / GPIO11 / GPIO12 | 4 MB in-package flash, 320 KB SRAM, no PSRAM | ESP32-H2 SuperMini; left-header LP GPIOs, native USB Serial/JTAG |

Both pin sets follow the MAX98357A breakout order LRC, BCLK, DIN on consecutive header pins
(`WS/LRC < BCLK < DIN`); existing wired S3 harnesses must swap LRC/BCLK (old BCLK=GPIO4/LRC=GPIO5
→ new LRC=GPIO4/BCLK=GPIO5, DIN unchanged).

Both profiles report the same `active_mask` on either board (`std_bringup` `0x01`, `tdm8_16`
`0x07`); the ESP32-H2 has one I2S peripheral with TDM support, which is sufficient for both. Build
commands, H2 pin avoidance, console defaults and measured memory headroom are in
[`firmware/README.md`](../firmware/README.md); H2 wiring notes are tracked separately in #93.

If `tdm8_16` fails bench validation (F4), ADR 0001's fallback is two standard I2S peripherals: I2S0
stereo L/R for motors 1–2 and I2S1 left for motor 3. That fallback needs two boards re-strapped
(RSMALL pull-up on SD for the right channel) and changes only `i2s_out` plus wiring, not the
protocol, synth or web app.

### 3.4 BLE profile and protocol shape (exact bytes in `docs/protocol.md`, issue W1)

- Custom 128-bit GATT service; one command/upload characteristic (client → device writes with or
  without response) and one status characteristic (device → client notifications); optional read-only
  info characteristic. Advertising name `BlueWave`. No pairing/security — the device is a local toy
  and must not be treated as a trusted or confidential endpoint.
- **Framing:** every message is a versioned, typed, little-endian frame with a sequence counter, a
  length, a payload and a CRC-16. The transport splits frames into chunks that are safe for a
  20-byte ATT payload (the sender and receiver both reassemble based on frame length). Commands that
  change durable or multi-chunk state (sequence upload, preset save) get explicit ACKs; live
  parameter updates are idempotent state sets and are coalesced by the client.
- **Lease and preemption (invariant, see §4):** live output is leased to an authenticated-by-link
  session refreshed by commands/heartbeats; a *committed and STARTed* sequence is autonomous. Exact
  timeout, heartbeat and preemption rules are specified in W1 and tested in F5/F6.

### 3.5 Sequence model

- Up to 128 steps in RAM. Each step: `duration_ms` + per-motor parameter set (all 3 motors) +
  `ramp_ms`, plus a sequence-level loop mode/count.
- Steps advance on the engine's sample clock (sample-accurate boundaries), not on BLE timing. A step
  begins by setting its targets; ramps/glides use the step's `ramp_ms` values so the transition into
  a step is smooth. Loop restart (last step → first step) uses the same glide rules and produces no
  gap and no click.
- The remaining M2 live controls (including global controls) are only applied as live commands;
  entering live control while a sequence is playing follows the preemption rule in `docs/protocol.md`
  (default design: live `SET` stops sequence playback and enters live mode; `SEQ_STOP` likewise
  leaves the sequence with a ramp to silence).
- Presets are a serialized snapshot of a sequence + name + version + CRC stored in NVS by the
  `presets` module; the autoplay flag is a separate persistent setting. Boot never drives motors
  unless a valid preset and autoplay flag are both present.

### 3.6 Preset persistence, NVS layout and boot autoplay (F7, issue #18)

- **Pure serialization + store, thin NVS adapter.** `presets` owns the exact BWP1 blob envelope of
  `docs/protocol.md` §7.4.6 (`magic "BWP1"`, version `1`, loop metadata, step count, `blob_len`,
  24-byte NUL-padded name, 1–128 wire step records, CRC-16/CCITT-FALSE over everything before the
  CRC; 64 B for one step, 3366 B max for 128 steps). It also owns the named-preset operations
  (save/overwrite, load, delete, sorted list, autoplay setting, boot validation) over a small
  backend interface of 16 raw slot records + one autoplay record, with no ESP-IDF calls or heap
  allocation. `presets_nvs.c` is the thin ESP-IDF adapter.
- **NVS namespace and keys.** Dedicated namespace `bw_presets`; keys `slot00`..`slot15` each store
  one complete BWP1 blob, and key `autoplay` stores versioned+CRC metadata (`magic "BWA1"`,
  version `1`, `enabled` 0/1, `name_len` 0..24, name bytes; 9–33 B). Names live inside the blob;
  `LIST_PRESETS` scans slots, extracts the fixed name field, deduplicates and sorts ascending by raw
  ASCII bytes.
- **Partition and size budget.** [`firmware/partitions.csv`](../firmware/partitions.csv) (selected
  by `sdkconfig.defaults` `CONFIG_PARTITION_TABLE_CUSTOM`) lays out a 3 MiB `factory` app at
  `0x10000`, a **256 KiB NVS (`data/nvs`) partition at `0x310000`** and 4 KiB `phy_init` at
  `0x350000`. Raw worst-case payload is 16 × 3366 B + 33 B autoplay metadata = 53,889 B; with NVS
  entry/page overhead the 256 KiB partition (64 × 4 KiB pages) leaves ~4.8× headroom over raw
  payload and wears across pages. Each write uses `nvs_set_blob` + `nvs_commit` before replying
  `OK`; overwrite/delete/storage-failure paths keep the previous blob and setting intact (best-effort
  rollback on metadata failure).
- **Render-task isolation.** `app_main` opens `bw_presets` and runs boot validation on the main
  task before the audio/render task exists. After boot, BLE preset commands are prepared by the
  control path without touching NVS, handed to a dedicated preset worker task over non-blocking
  queues, and applied (response + active table/autoplay/status update) at a later render block
  boundary. The render task therefore never performs flash/NVS I/O; only non-preset command
  handling and audio rendering run there.
- **Boot autoplay.** After `nvs_flash_init` the app opens `bw_presets` and runs `bw_control_boot()`
  on the main task before the audio/render task starts. If autoplay is enabled, the named blob is
  fully validated (magic, version, length, CRC, name, loop metadata and every step field) before the
  active table is written (no full-table stack copy; validation completes before any write) and
  playback starts with step-0 ramps. On missing/corrupt/wrong-version data or storage read failure
  the synth is never touched, mode stays `IDLE`, `Status.flags.autoplay_enabled` still reflects the
  stored flag, and `Status.error_code` latches `ERR_PRESET_NOT_FOUND`, `ERR_PRESET_INVALID` or
  `ERR_STORAGE_IO` for `GET_STATUS`/the reconnect `STATUS` notification. No BLE link is required for
  a valid autoplay start.
- **Hardware corrupt-blob hook.** Configure with `idf.py -DBW_TEST_CORRUPT_AUTOPLAY_BLOB=ON build`
  (project option in `firmware/CMakeLists.txt`, compiled into `presets_nvs.c`) to flip the stored
  CRC on every NVS slot read, so the corrupt-blob bench scenario can be exercised without
  hand-editing NVS; it must not be enabled in a release build (`-D...=OFF`, or remove the build
  directory to reconfigure).

## 4. Invariants (must hold no matter which issue changes the code)

| ID | Invariant | Enforced/tested by |
|---|---|---|
| I1 | No click or discontinuity: any change to frequency, amplitude, phase, waveform, enable or sequence step glides/soft-starts per the spec; start/stop never steps the output. | F1, F2, F3, host continuity tests |
| I2 | Motor channels are independent: parameters of one voice never change another's phase, frequency or amplitude. | F2 tests, W5 hardware test |
| I3 | Inactive/unfitted channels produce exact zero samples and are not silently driven. The engine still keeps their state. | F2, F4 tests + hardware isolation test |
| I4 | Sequence playback is autonomous: once STARTed, no BLE connection, page state or heartbeat is needed; the device keeps looping on its sample clock. | F3, F6 tests + disconnect test |
| I5 | Safety limits are enforced in firmware after all scaling, using constants traceable to a recorded limit or documented provisional assumption/empirical temperature check; client input cannot raise them. | F2, F5, H5 |
| I6 | Fail-safe boot and storage: at power-up motors are silent until a valid command/autoplay; absent/corrupt/wrong-version presets are ignored with an error status, never partially applied. | F7, F5 tests |
| I7 | Live output is leased: on BLE disconnect or heartbeat timeout in live mode the engine ramps all motors to silence within the specified time. Only an explicitly STARTed sequence is exempt. | F5, F6 tests + hardware test |
| I8 | One source of truth for protocol bytes: `docs/protocol.md`, with matching JS codec, firmware parser and hex fixtures in the same PR. | W1, W3, F5, CI |

## 5. Web app structure (planned under `web/`, created by W2/W3)

- Pure static files: `index.html`, `css/`, `js/` ES modules (`protocol.js`, `ble.js` /
  transport, `store.js` state, `ui/` panel components). No bundler, transpiler, framework, CDN or
  analytics; the Pages deploy uploads the `web/` directory as-is.
- `protocol.js` is a zero-dependency ES module also imported by Node built-in tests
  (`tests/web/`). It owns frame encode/decode, chunking and parameter validation, so the browser and
  tests cannot drift.
- State store mirrors the device model (3 motors, connection state, active hardware mask, live vs
  sequence mode, sequence table, preset list). All device responses/notifications update the store;
  the UI renders from the store.
- Live writes are coalesced per motor: at most one in-flight update and a pending "latest" value
  (≤20 Hz target), never an unbounded queue. Sequence uploads are sequential with per-chunk ACK and
  progress; failures surface the device error code in plain language.
- Connection UX: "Connect" calls `requestDevice` from the click; unsupported browser or insecure
  context gets a clear message; disconnect shows "live output stops; a playing sequence keeps
  running on the device". Reconnect re-reads device info/status so the UI re-syncs without assuming
  prior state.
- Initial UX order (per R7): single-motor panel (reusable component bound to motor 1) → three
  panels with slot awareness → global controls, sequence editor, presets, sweep helper.

## 6. Failure modes and expected behaviour

| Situation | Expected behaviour |
|---|---|
| Power-up, no preset/autoplay | All motors silent; BLE advertising `BlueWave`; status reports idle |
| BLE disconnect during live control | Lease expires / link loss → engine ramps all motors to silence (≤500 ms default, exact in protocol spec); reconnect restores UI from device status, motors stay silent until commanded |
| BLE disconnect during sequence playback | Sequence continues to play and loop; on reconnect UI shows "playing on device" |
| Malformed/oversized/corrupt BLE frame | Rejected with error/ACK where applicable; parser never overflows; engine state unchanged |
| Partial sequence upload then disconnect | Staging buffer discarded/not committed; active sequence unaffected; no partial playback |
| Preset blob corrupt or wrong version | Ignored; error status; motors silent; no autoplay |
| I2S backend fault (no DMA data) | `auto_clear` makes DMA output zeros; motors stop; firmware logs an error if detectable |
| Motor overheats / buzzes harshly | User stops with all-stop or power; H5 records the ceiling and instructions from empirical temperature checks; firmware clamp limits continuous amplitude |
| Browser lacks Web Bluetooth / page served over HTTP | Page explains requirement and stays inert; no connect attempt |

## 7. Not designed in v0.1 (deferred)

Audio/sample clip playback through the voice coils (hapStak-style WAV playback), OTA firmware
update, multi-client BLE access control/pairing, arbitrary waveform/mixers beyond the 4 waveforms
and 3 voices, accelerometer/closed-loop feedback, and automatic pattern search. Each would be its
own issue and ADR if revisited.
