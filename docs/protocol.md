# Protocol — BLE profile, binary framing and motor parameter model

**Status:** normative, protocol version **1** (including the additive firmware pattern primitive
extension in §7.6, issue #73, and the additive Random Sequence kind 5 + `GET_FEATURES` extension,
issue #85). Single source of truth for everything that crosses the BLE link and
for the 3-motor parameter model shared by firmware and web (issue W1, ADRs 0003/0004/0005). Any change to bytes, UUIDs, limits or semantics in this file lands with the
matching firmware parser/dispatcher, `web/js/protocol.js`, host tests, Node tests and updated hex
fixtures in the same PR (invariant I8).

Assumptions recorded inline from the brief (flip them by editing this section and the owning
issues, not by inventing extra bytes):

- **Q5 — pulse waveform:** v1 `pulse` is a 50 % square wave. A duty-cycle parameter is not in v1
  and its encodings remain reserved until a future protocol version.
- **Q6 — frequency ceiling:** the default exposed range is 20–1000 Hz at 1 Hz resolution; the
  firmware ceiling is a compile-time constant reported in `DeviceInfo.max_frequency_hz`, so it can
  be widened after bench measurement (H5) without changing the wire format.
- **Amplitude ceiling and continuous limits:** the wire accepts 0–100 %, and the firmware applies
  the hard ceiling reported in `DeviceInfo.max_amplitude_pct` after all scaling. After H5
  (2026-12-19) the production default ceiling is **100 %**; continuous thermal protection is a
  firmware-enforced per-motor time limiter (> 50 % for at most 5 s, then ≤ 50 %; > 75 % for at most
  2.5 s, then ≤ 75 %, and ≤ 50 % at 5 s total) described in §5.3. The client displays the reported
  ceiling and never assumes it can raise it.
- **No security:** BLE pairing/bonding/encryption is disabled in v0.1. The device is a local toy,
  is not a security boundary, and accepts one connection at a time.

## 1. Scope and non-goals

### 1.1 In scope

- Custom 128-bit GATT service and two characteristics (command RX, status/response TX).
- Versioned, typed, little-endian frame with sequence number, length, payload and CRC-16.
- Chunk transport safe for a 20-byte ATT payload, with ordering, duplicate handling and retransmit
  rules.
- Motor parameter model for three motors (motor 1/2/3 = TDM slots 0/1/2) and a hardware-reported
  active-slot mask.
- Live control, status/info, 128-step sequence upload/playback, NVS preset management and autoplay.
- Parameterized firmware pattern primitives (gate/throb, ping/burst + heartbeat, swell/LFO and
  normalized true two-tone beat) configured by one `SET_PATTERN` command (§7.6), plus the
  Random Sequence stepped generator (kind 5) and the `GET_FEATURES` feature query (§7.6).
- Lease/heartbeat, disconnect safety, live-vs-sequence/pattern preemption and status notifications.
- Error codes, reserved/versioning rules and reusable hex fixtures.

### 1.2 Non-goals (v1)

- Streaming audio or waveform samples over BLE; the ESP32 synthesises every sample (R2).
- OTA firmware updates, pairing/security/access control, multi-client arbitration or telemetry.
- Arbitrary waveforms, a duty-cycle parameter on `MotorParams` (Q5 remains a 50 % square in v1;
  duty exists only inside the gate pattern in §7.6), more than 3 voices, or >128 sequence steps.
- Streaming sequence playback progress per step over BLE (progress is sampled/throttled only).
- Preset transfer/export over BLE (the web app's JSON import/export is a browser-side document
  format over the same step schema, not a BLE message).

## 2. BLE GATT profile

### 2.1 Advertising

| Item | Value |
|---|---|
| Advertising name | `BlueWave` (8 ASCII bytes; also `DeviceInfo.name`) |
| Advertising data | Flags (LE General Discoverable, BR/EDR not supported) + complete/128-bit list of the BlueWave service UUID |
| Scan response | Complete local name `BlueWave` (or put the name in advertising as space allows) |
| Connectable | Yes, undirected; advertising stops while a connection is active and resumes after disconnect |
| Pairing / security | None (no bonding, no MITM, no encryption); service is usable immediately after connect |
| Connections | One client at a time; a second connection attempt is not accepted in v1 |
| PHY / MTU | Default 1M PHY and default ATT MTU; protocol never assumes an MTU > 23 bytes |

### 2.2 Service and characteristics

| Role | UUID | Properties | Value / use |
|---|---|---|---|
| BlueWave service | `b1e0a7c4-3d2f-4e8a-9c61-5f0d2b8e7a00` | — | Contains the two characteristics below |
| Command RX | `b1e0a7c4-3d2f-4e8a-9c61-5f0d2b8e7a01` | Write, Write Without Response | Client → device chunk writes (§4.1), 1–20 bytes each |
| Status TX | `b1e0a7c4-3d2f-4e8a-9c61-5f0d2b8e7a02` | Notify | Device → client chunk notifications (responses and status), CCCD `0x2902` must be enabled |

- The client MUST enable notifications on Status TX before sending commands; responses and
  notifications are only delivered while subscribed.
- There is no separate read-only info characteristic in v1: `INFO` (§7.1.2) is the single info path
  so one framing/codec implementation covers every device→client value. (Architecture §3.4 allows
  this optional characteristic to be omitted.)
- Write Without Response is permitted only for single-chunk frames (≤18 frame bytes); see §4.1.

## 3. Conventions and constants

- All multi-byte integers are **little-endian**. All offsets/sizes are in **bytes**.
- Units are explicit in field names (`_hz`, `_ms`, `_pct`, `_deg`). Percent is integer 0–100 at 1 %
  resolution; phase is integer degrees at 1° resolution; frequency is integer Hz at 1 Hz resolution.
- Reserved bytes/bits/enum values MUST be sent as zero and MUST be rejected if non-zero where stated.
- CRC is **CRC-16/CCITT-FALSE**: polynomial `0x1021`, initial value `0xFFFF`, no input/output
  reflection, final XOR `0x0000`; check value for ASCII `123456789` is `0x29B1`. Stored
  little-endian (low byte first) and computed over every frame byte from `version` through the last
  payload byte (i.e. all bytes except the 2 CRC bytes).

| Constant | Value | Notes |
|---|---|---|
| `PROTOCOL_VERSION` | `1` | Frame version byte; mismatch → `ERR_UNSUPPORTED_VERSION` |
| `MAX_FRAME_LEN` | `512` bytes | Including 6-byte header + 2-byte CRC |
| `MAX_PAYLOAD_LEN` | `504` bytes | `MAX_FRAME_LEN − 8` |
| `ATT_SAFE_PAYLOAD` | `20` bytes | Largest write/notification used by this protocol |
| `CHUNK_DATA_MAX` | `18` bytes | `20 − 2-byte chunk offset` |
| `MAX_CHUNKS_PER_FRAME` | `29` | `ceil(512 / 18)` |
| `CHUNK_TIMEOUT_MS` | `1000` | Partial RX/TX frame dropped after this idle time |
| `SAMPLE_RATE_HZ` | `16000` | Engine rate, reported in `DeviceInfo` |
| `FREQ_MIN_HZ` | `20` | Hard floor; 0 means off/silence; 1–19 rejected |
| `FREQ_MAX_HZ_DEFAULT` | `1000` | Provisional ceiling (Q6), reported in `DeviceInfo` |
| `AMPLITUDE_MAX_PCT` | `100` | Wire maximum; hard device ceiling reported separately |
| `AMPLITUDE_CEILING_DEFAULT_PCT` | `100` | Production firmware ceiling (H5, 2026-12-19); reported in `INFO` |
| `HIGH_AMP_LIMIT_PCT` / `HIGH_AMP_MAX_MS` | `50` / `5000` | Firmware per-motor continuous limit above 50 % (no wire field; §5.3) |
| `PEAK_AMP_LIMIT_PCT` / `PEAK_AMP_MAX_MS` | `75` / `2500` | Firmware per-motor continuous limit above 75 % (no wire field; §5.3) |
| `LIMIT_RAMP_MS` | `20` | Firmware de-click limiter ramp ending at each deadline; no wire field |
| `PHASE_MAX_DEG` | `360` | Inclusive; 360 normalised to 0 in device state |
| `RAMP_MIN_MS` | `20` | Enforced minimum soft-start/stop/glide time |
| `RAMP_MAX_MS` | `5000` | Upper wire range |
| `STEP_MIN_MS` | `1` | Minimum sequence step duration (16 samples at 16 kHz) |
| `STEP_MAX_MS` | `65535` | Maximum sequence step duration |
| `MAX_SEQUENCE_STEPS` | `128` | Active/staging table capacity |
| `MAX_STEPS_PER_APPEND` | `8` | Steps in one `SEQ_APPEND` command |
| `MAX_PRESETS` | `16` | Named presets in NVS |
| `MAX_PRESET_NAME_LEN` | `24` | ASCII 0x20–0x7E, case-sensitive, no NUL |
| `LEASE_TIMEOUT_MS` | `3000` | Live lease expiry, reported in `DeviceInfo` |
| `HEARTBEAT_RECOMMENDED_MS` | `1000` | Client PING/any valid command cadence (< timeout) |
| `SILENCE_RAMP_MS` | `300` | Ramp to silence on lease expiry/disconnect/SEQ_STOP/natural end; ≤500 ms |
| `STATUS_MIN_INTERVAL_MS` | `100` | Status notification throttle (≤10 Hz, latest-wins) |
| `SEQ_PROGRESS_INTERVAL_MS` | `500` | Periodic progress status while playing (≤2 Hz) |
| `PATTERN_PARAMS_LEN` | `26` | Packed `PatternParams` wire record (§7.6) |
| `PATTERN_STATUS_LEN` | `28` | `PatternStatus` response data: +2 B active/mode |
| `RANDOM_PARAMS_LEN` | `26` | `RandomParams` reuses the `PatternParams` envelope when kind=5 (§7.6.1a) |
| `PATTERN_RANDOM_DURATION_S` | `1..30` | Random segment duration integer seconds |
| `PATTERN_RANDOM_FREQ_10HZ` | `2..25` | Random carrier grid 20..250 Hz step 10 Hz |
| `PATTERN_RANDOM_RATE_HALF_HZ` | `1..20` | Random rate grid 0.5..10.0 Hz step 0.5 Hz |
| `PATTERN_RANDOM_PCT_STEP` | `5` | Random duty/depth/amplitude grid step (%) |
| `FEATURES_LEN` | `4` | `GET_FEATURES` response data: `feature_flags` u32 LE |
| `FEATURE_RANDOM_PATTERN` | `0x00000001` | `GET_FEATURES` bit0: Random Sequence kind 5 supported |
| `PATTERN_RATE_GATE_MHZ` | `1000..50000` | Gate rate 1–50 Hz in millihertz |
| `PATTERN_RATE_PING_MHZ` | `100..20000` | Ping repeat rate 0.1–20 Hz in millihertz |
| `PATTERN_RATE_SWELL_MHZ` | `50..20000` | Swell/LFO rate 0.05–20 Hz in millihertz |
| `PATTERN_DUTY_PCT` | `5..95` | Gate on-duty percentage |
| `PATTERN_ENV_MAX_MS` | `5000` | Maximum attack/sustain/decay/edge time |

Device-dependent limits are reported by `INFO` (`DeviceInfo`, §7.1.2); the constants above are the
v1 defaults. Raising a safety ceiling requires a new measurement recorded in `docs/05-hardware.md`;
the wire message stays the same.

## 4. Transport: chunking and framing

### 4.1 Chunk envelope (both directions)

Every write to Command RX and every notification on Status TX carries one chunk:

| Offset | Size | Field | Type | Notes |
|---|---|---|---|---|
| 0 | 2 | `offset` | u16 LE | Byte offset of this chunk's data within the current frame; first chunk is 0 |
| 2 | 1..18 | `data` | bytes | Consecutive frame bytes; total write/notification length is 3..20 bytes |

Rules:

1. **Chunk size:** 1..20 bytes total (offset 2 + data 1..18). The sender SHOULD send full 18-byte
   data chunks except for the last chunk; the receiver MUST accept any data length 1..18. The
   protocol is MTU-independent: no write or notification exceeds 20 bytes.
2. **Offset ordering:** chunks of a frame are sent in increasing order with
   `offset == bytes already reassembled` (`0, 18, 36, …`). `offset == 0` always aborts any partial
   frame and starts a new frame.
3. **Duplicate/retransmit:** if a received chunk has the same `offset` and identical `data` as the
   immediately preceding accepted chunk of the current frame, it is a duplicate retransmit and is
   ignored silently (no error, no state change). Any other offset mismatch (gap, overlap or
   wrong data) clears the partial assembly and returns `ERR_CHUNK_ORDER` (§8); if the partial frame
   header was complete the error response echoes its `seq` and `opcode`, otherwise `seq=0`,
   `opcode=0`.
4. **Write mode and ACK:** a frame whose total length is ≤18 bytes may be written with Write
   With Response or Write Without Response. Multi-chunk frames MUST be written sequentially with
   **Write With Response** so each chunk is acknowledged by ATT before the next is sent. There is
   no per-chunk application ACK; command-level ACK is the `RESPONSE` frame (§4.3). A failed write or
   missing response is retried by resending the failed chunk at the same offset (device ignores the
   duplicate), or by restarting the whole frame at offset 0. Whole-frame retransmit re-executes the
   command: it is safe for idempotent commands (`PING`, `GET_STATUS`, `SET_*`, `ALL_STOP`,
   `SEQ_CLEAR`, `SEQ_START` restart), while a duplicate `SEQ_APPEND` is rejected with
   `ERR_SEQUENCE_CHUNK` and the client should resync with `SEQ_STATUS` before retrying.
5. **Timeouts/reset:** a partial frame is discarded on disconnect, after `CHUNK_TIMEOUT_MS`
   (1000 ms) of inactivity, on `offset=0`, or after a frame-level error response. On TX, the client
   discards a partial frame on disconnect, timeout or an out-of-order offset; the next `offset=0`
   starts fresh.
6. **Max size:** a frame is at most `MAX_FRAME_LEN = 512` bytes. If a chunk would extend past 512
   bytes, or the header declares `payload_len > 504`, reject with `ERR_FRAME_TOO_LARGE` and clear
   the partial assembly.

### 4.2 Frame layout

Every message (command, response or notification) is a frame:

| Offset | Size | Field | Type | Notes |
|---|---|---|---|---|
| 0 | 1 | `version` | u8 | Protocol version; `0x01` for v1 |
| 1 | 1 | `type` | u8 | `0x01` COMMAND, `0x02` RESPONSE, `0x03` NOTIFICATION; others reserved/invalid |
| 2 | 2 | `seq` | u16 LE | Command: client transaction id (echoed in response). Response: request `seq`. Notification: device notification counter |
| 4 | 2 | `payload_len` | u16 LE | Length of `payload` in bytes, 0..504 |
| 6 | `payload_len` | `payload` | bytes | Message body; first byte is opcode (see §7) |
| 6+`payload_len` | 2 | `crc16` | u16 LE | CRC-16/CCITT-FALSE over bytes `0 .. 6+payload_len−1` |

Total frame length is `payload_len + 8` bytes. There is no separate magic/sync byte: resync is by
`offset=0` start-of-frame chunks and CRC validation. The `payload_len` field must equal the actual
number of payload bytes received before the CRC; leftover or missing bytes reject the frame.

### 4.3 Response and error frames

Every syntactically valid COMMAND frame receives exactly one RESPONSE frame (type `0x02`) on Status
TX with the same `seq`. A malformed frame that passed chunk assembly also receives a RESPONSE error
whenever a usable sequence number was received. Response payload:

| Offset | Size | Field | Type | Notes |
|---|---|---|---|---|
| 0 | 1 | `opcode` | u8 | Echo of the request opcode; `0x00` if unreadable |
| 1 | 1 | `result` | u8 | Error code (`0x00` OK, else §8) |
| 2 | 0.. | `data` | bytes | Opcode-specific result; empty on error |

Frame-level rejection order (state never changes on error):

1. Chunk envelope/offset errors → `ERR_CHUNK_ORDER` or `ERR_FRAME_TOO_LARGE` (§4.1).
2. Frame header parse: `version != 1` → `ERR_UNSUPPORTED_VERSION`; `type != COMMAND` on RX or
   reserved type → `ERR_BAD_FRAME`; `payload_len > 504` → `ERR_FRAME_TOO_LARGE`.
3. CRC mismatch → `ERR_BAD_FRAME`.
4. `payload_len < 1` → `ERR_BAD_FRAME`; unknown opcode → `ERR_UNKNOWN_OPCODE`; payload length not
   equal to the opcode's fixed/derived length → `ERR_BAD_ARGUMENT`.
5. Argument validation/rejection → `ERR_OUT_OF_RANGE`, `ERR_BAD_ARGUMENT`, `ERR_INVALID_STATE`,
   sequence/preset codes (§7, §8).

For frame-level errors the response echoes the request `seq` if the 6-byte header was received; it
echoes the request `opcode` if at least payload byte 0 was received, else `opcode=0x00`. The
response itself always uses `version=1`.

### 4.4 Notifications

Unsolicited device→client messages use type `0x03` NOTIFICATION and the device counter in `seq`
(starts at `0` at boot, increments by 1 per notification frame modulo 65536). Only opcode `0x70`
`STATUS` is defined (§7.5). Notifications are chunked and delivered exactly like responses on Status
TX; there is no client ACK at the application layer.

The device MUST serialize complete frames on Status TX: all chunks of a `RESPONSE` or
`NOTIFICATION` frame are sent contiguously before any chunk of another frame, never interleaved. A
pending `STATUS` notification MUST NOT start while a `RESPONSE` is partially transmitted; `RESPONSE`
frames take priority, and pending status snapshots coalesce latest-wins until the TX stream is free
(§7.5).

## 5. Motor parameter model

The engine always holds three motors (motor 1/2/3 ↔ TDM slots 0/1/2). `active_mask` reports which
slots are fitted; commands/state for unfitted motors are accepted and stored exactly like fitted
ones but the output backend emits zero for their slot (ADR 0005, invariant I3). There is no
single-motor protocol variant.

### 5.1 `MotorParams` (8 bytes)

Used in `SET_MOTOR`, each step of a sequence, `DeviceInfo`/`Status` motor arrays, and defaults.

| Offset | Size | Field | Type | Unit | Range | Default | Normalisation / notes |
|---|---|---|---|---|---|---|---|
| 0 | 1 | `waveform` | u8 enum | — | 0..3 | `0` (off) | 0=off, 1=sine, 2=triangle, 3=pulse (50 % square, Q5); 4..255 → `ERR_OUT_OF_RANGE` |
| 1 | 2 | `frequency_hz` | u16 LE | Hz | 0 or 20..`max_frequency_hz` (default 1000) | `200` | 1..19 or > device max → `ERR_OUT_OF_RANGE`; 0 forces silence and normalises `waveform=0`, `frequency_hz=0` |
| 3 | 1 | `amplitude_pct` | u8 | % | 0..100 (wire) | `0` | >100 → `ERR_OUT_OF_RANGE`; stored target is not pre-clamped by the safety ceiling |
| 4 | 2 | `phase_deg` | u16 LE | degrees | 0..360 inclusive | `0` | >360 → `ERR_OUT_OF_RANGE`; 360 normalises to 0 |
| 6 | 2 | `ramp_ms` | u16 LE | ms | 0..5000 | `50` | >5000 → `ERR_OUT_OF_RANGE`; effective/stored value is `max(value, 20)` (`RAMP_MIN_MS` clamp) |

All five fields are validated before any state changes; an invalid field rejects the whole
command/step atomically.

Per-motor run/stop is encoded in `waveform` (`0` = off/silent, retaining the other fields) and
`frequency_hz=0` is normalised to `waveform=0`; there is no separate redundant per-motor `enabled`
byte. The global run/stop latch is `SET_RUN` (§7.2.2). Both correspond to the `enabled` and
run/stop concepts in `docs/02-architecture.md` §3.2 without adding extra wire state.

### 5.2 Global parameters and defaults

| Parameter | Type | Range | Default | Notes |
|---|---|---|---|---|
| `master_amplitude_pct` | u8 | 0..100 | `100` | Multiplicative global gain; does not mutate per-motor targets |
| `mute` | u8 | 0 or 1 | `0` | Global mute ramps master gain to 0 over the command `ramp_ms`; 1 is muted |
| run latch (`flags` bit0, no separate command object) | bit | 0/1 | `1` | 1 = running; 0 = latched STOPPED (after `ALL_STOP` / `SET_RUN(0)`) |
| sequence loop mode | u8 | 0..2 | `0` (ONCE when no table) | See §7.3 |
| autoplay | flag + name | 0/1 + 1..24 ASCII | disabled | See §7.4 |
| motor `MotorParams` | 3 × 8 B | §5.1 | all off, freq 200, amp 0, phase 0, ramp 50 | Boot silent |

Boot is always silent: motor parameters default to `waveform=off`, `amplitude_pct=0`. Only a valid
live command or a valid preset with the explicit autoplay flag starts output (invariant I6).

### 5.3 Safety limits and effective output

- Per-motor requested/effective pre-limiter amplitude is multiplied by `master_amplitude_pct/100`,
  muted to 0 when `mute=1` (or off/stopped), and clamped to `min(…, max_amplitude_pct)` from the
  limits header (production default **100 %** since H5, 2026-12-19; docs/05 §4.1). The clamp is
  after all scaling; client input can never raise it (invariant I5).
- **Firmware per-motor continuous time limits (added with H5; no wire-format change):**
  requested/effective pre-limiter amplitude **above 50 %** may be driven continuously for at most
  **5 s per motor**, after which that motor's effective output is capped to **≤ 50 %**. Requested/
  effective amplitude **above 75 %** may be driven continuously for at most **2.5 s per motor**,
  after which effective output is capped to **≤ 75 %** and at 5 s total above 50 % is capped to
  **≤ 50 %**. Limits are independent per motor and track the instantaneous glided pre-limiter
  amplitude after master amplitude scaling, mute/off, pattern envelope/mix scaling and the ceiling
  (before the limiter's own cap, so the limiter cannot reset its own timer); they track the
  amplitude setting/envelope, not the instantaneous waveform sign or sample magnitude. Continuous
  timers reset when requested
  amplitude drops to/below 50 % (both timers) or to/below 75 % (> 75 % timer only, while the > 50 %
  continuous run continues); off, silent, muted/stopped or unfitted motors reset their timers.
  Transitions use a click-free bounded/ramped gain change (`LIMIT_RAMP_MS = 20 ms`) so the cap is
  reached by each deadline without a sample step. Stored targets and `Status.motors[]` remain
  unchanged; only effective output is limited. The same limiter applies uniformly to live control,
  firmware patterns, sequences and autoplay, and never bypasses hard mute/master/ceiling/ramp or
  preemption rules.
- Frequency is clamped/validated to `[20 Hz, max_frequency_hz]`; zero frequency is silence/off, never
  DC (AGENTS.md rule, R8). Values 1..19 Hz are rejected at the protocol boundary. The 20–250 Hz band
  is the tactile UI range (not a wire limit); valid range remains 20–1000 Hz.
- The engine computes all 3 voices always; slots with bit clear in `active_mask` always emit exact
  zero samples.
- Pattern primitives (§7.6) obey the same ceiling and time limits after all modulation/mixing: the
  pattern's deterministic envelope (0..100 %) and requested amplitude are multiplied by
  `master_amplitude_pct` and mute, then clamped to `max_amplitude_pct`, and the per-motor time
  limiter uses that envelope-scaled pre-limiter amplitude. Two-tone beat mixes are peak-normalized
  by 1/2 per tone before that clamp, so the ceiling is never exceeded regardless of relative phase.
  Pattern carriers and beat components use the same 20 Hz floor / 1000 Hz ceiling; there is no DC.
  Every generated Random Sequence segment (§7.6.1a) passes through the identical pattern path and
  obeys these same ceiling/master/time-limiter/ramp rules on each segment; unselected motors stay
  silent.

### 5.4 Ramp/glide semantics

Ramps apply at render-block boundaries (never mid-block). The effective ramp time is
`max(ramp_ms, 20)`; a new update received mid-ramp starts a new glide from the current
instantaneous value to the new target over its own ramp time.

- **Frequency:** linear interpolation from current frequency to target over `ramp_ms` (wrap-around
  handled by the phase accumulator; no phase reset).
- **Amplitude:** linear envelope from current effective amplitude to target over `ramp_ms`.
- **Phase offset:** linear glide of the offset from current to target over `ramp_ms`.
- **Waveform/enable change:** phase accumulator continues; the voice crossfades from the old
  waveform to the new waveform over `ramp_ms` (or fades in from zero when turning on, fades to zero
  when turning off). No step discontinuity in output (invariant I1).
- **Global master/mute:** master gain glides over the `SET_GLOBAL` `ramp_ms`; per-motor stored
  amplitudes do not change.
- **Stops:** `SET_RUN(0)`/`ALL_STOP` use their `ramp_ms`; lease expiry, disconnect, `SEQ_STOP` and
  natural sequence end use `SILENCE_RAMP_MS` (300 ms). If a stop ramp is interrupted by a new
  command, the new glide starts from the current output level.
- **Pattern start/switch/off:** `SET_PATTERN` crossfades from the current output to the new pattern
  over its `ramp_ms`, preserving carrier phase continuity across pattern switches; `PATTERN_OFF`
  ramps to silence over its `ramp_ms`; live/sequence preemption crossfades over the
  preempting command's ramp. All are sample-accurate at 16 kHz and never step the output.
- **Random Sequence segment transition:** at each generated segment boundary (an exact multiple of
  the 16 kHz sample clock) the next generated segment replaces the current one through the same
  phase-continuous pattern-switch crossfade over 50 ms; segment changes never step the output and do
  not change the configured `RandomParams` reported by `GET_PATTERN`.
- **Sequence step transition:** at the exact sample boundary each motor glides to the new step's
  targets over that step's per-motor `ramp_ms`; the last→first loop seam uses step 0's ramps and the
  same rules with no gap or click.

## 6. State machine, lease and preemption

### 6.1 Modes and flags

| `mode` | Name | Meaning | Output | Lease |
|---|---|---|---|---|
| `0` | `IDLE` | Boot/idle, or live lease expired/stopped sequence; run latch = 1 | Silent (unless a new live/sequence command arrives) | Not driving output |
| `1` | `LIVE` | Live control active; run latch = 1 | Follows stored live targets | Leased to BLE link |
| `2` | `SEQUENCE` | Committed sequence playing; run latch = 1 | Follows sequence table on sample clock | **Exempt** |
| `3` | `STOPPED` | Latched stop (`ALL_STOP` or `SET_RUN(0)`); run latch = 0 | Silent | N/A |

`run_latch` (`flags` bit0) is 0 exactly in `STOPPED` and 1 in the other three modes.
`flags` (`Status.flags`): bit0 `run_latch`, bit1 `mute`, bit2 `autoplay_enabled` (stored flag even
if boot validation failed), bit3 `lease_active` (connection has an active lease timer), bits4–7
zero. `mode` 4..255 and flag bits4–7 are reserved. An active firmware pattern (§7.6, including Random
Sequence kind 5) is a LIVE-mode output source, not a new `mode` value: `Status.mode` stays `1`
(LIVE) and `GET_PATTERN` reports the active pattern state/params. This keeps
`DeviceInfo`/`Status`/`STATUS` layouts unchanged.

### 6.2 Lease, heartbeat and disconnect

- On BLE connect the server starts the lease timer at `LEASE_TIMEOUT_MS` (3000 ms) and sets
  `lease_active=1`. The client should send `PING` (or any valid command) about every
  `HEARTBEAT_RECOMMENDED_MS` (1000 ms), well before the 3000 ms expiry.
- Every COMMAND frame that passes frame validation (valid header/version/type/CRC, known opcode,
  exact payload length) resets the lease timer to 3000 ms, whether the command returns `OK` or a
  semantic/range error. Malformed, oversized, unknown-opcode or bad-payload-length frames do not.
- **Lease expiry while mode `LIVE`:** within one render block of expiry, ramp all motors to silence
  over `SILENCE_RAMP_MS` (300 ms, i.e. silence in ≤300 ms), set `mode=IDLE`, `lease_active=0`,
  `lease_remaining_ms=0`; stored live targets are preserved. Send a `STATUS` notification if still
  connected/subscribed.
- **Pattern active (mode `LIVE`) is leased exactly like live output:** lease expiry or disconnect
  clears the active pattern (including Random Sequence kind 5), ramps all motors to silence over
  `SILENCE_RAMP_MS` (300 ms), sets `mode=IDLE`, `lease_active=0` and pattern inactive; stored live
  targets and the active sequence table are preserved. Reconnect does not resume the pattern; the
  client must resend `SET_PATTERN`.
- **Disconnect while mode `LIVE` or `IDLE`:** immediately start the same silence ramp (if any live
  output), set `mode=IDLE`, `lease_active=0`; RX/TX partial frames are discarded; stored targets are
  preserved. Reconnect does not resume live output; the client re-reads `INFO`/status and must send
  a live command to drive again.
- **Disconnect while mode `SEQUENCE`:** playback continues unchanged on the device clock and loops
  according to its loop mode (invariant I4). Reconnect `GET_STATUS` reports `mode=2`, current step
  and loops completed.
- **Lease expiry while mode `SEQUENCE`:** sequence playback is exempt and continues; the timer
  still expires (`lease_active=0`, `lease_remaining_ms=0`) but no silence ramp is applied. A later
  live preemption command refreshes the lease normally.
- **Lease expiry while mode `IDLE` or `STOPPED`:** only clears `lease_active=0` and
  `lease_remaining_ms=0`; mode and output stay unchanged (already silent). The next valid command
  restarts the timer and sets `lease_active=1`.
- **Disconnect in `STOPPED`:** no change; still silent/latched until an explicit command after
  reconnect.

### 6.3 State transitions (testable)

Events not listed do not change `mode`. Every transition happens at the next render block boundary
(≤ one 5–10 ms block), except the ramps themselves which take their specified time.

| Current mode | Event | New mode | Output / notes |
|---|---|---|---|
| boot | valid autoplay flag + valid preset | `SEQUENCE` | Load preset table, start at step 0 with step-0 ramps; no BLE needed |
| boot | no autoplay, or invalid/absent autoplay preset | `IDLE` | Silent; invalid preset sets `error_code` |
| `IDLE` | `SET_MOTOR` (run latch=1) | `LIVE` | Glide to updated live targets |
| `IDLE` | `SET_GLOBAL` | `IDLE` | Stores master/mute, stays silent |
| `IDLE` | `SET_RUN(1)` | `LIVE` | Glide from current (silent) to stored live targets over command ramp |
| `IDLE` | `SET_RUN(0)` / `ALL_STOP` | `STOPPED` | Force ramp to silence, latch stopped |
| `IDLE` | `SEQ_START` | `SEQUENCE` | Start step 0 |
| `LIVE` | `SET_MOTOR` / `SET_GLOBAL` / `SET_RUN(1)` | `LIVE` | Apply with glide; lease refreshed |
| `LIVE` | `SET_RUN(0)` / `ALL_STOP` | `STOPPED` | Ramp silence over command ramp, latch stopped |
| `LIVE` | `SEQ_START` | `SEQUENCE` | Preempt live output; glide to step 0 over step-0 ramps |
| `LIVE` | lease expiry or disconnect | `IDLE` | Ramp silence over `SILENCE_RAMP_MS` |
| `LIVE` | `SEQ_STOP` | `LIVE` | No-op (no sequence playing) |
| `STOPPED` | `SET_MOTOR` / `SET_GLOBAL` | `STOPPED` | Stores targets only; output stays silent |
| `STOPPED` | `SET_RUN(1)` | `LIVE` | Glide silence → stored live targets over command ramp |
| `STOPPED` | `SET_RUN(0)` / `ALL_STOP` | `STOPPED` | Already silent; stays latched |
| `STOPPED` | `SEQ_START` | `SEQUENCE` | Explicit start overrides stop latch |
| `SEQUENCE` | `SET_MOTOR` | `LIVE` | Preempt: stop sequence immediately, glide from current output to live targets (updated motor uses its new `ramp_ms`, others their stored `ramp_ms`) |
| `SEQUENCE` | `SET_GLOBAL` | `LIVE` | Preempt: stop sequence immediately; master gain/mute glides over command `ramp_ms`, motors glide to stored live targets over their stored `ramp_ms` |
| `SEQUENCE` | `SET_RUN(1)` | `LIVE` | Preempt: stop sequence immediately, glide to stored live targets over command `ramp_ms` |
| `SEQUENCE` | `SET_RUN(0)` / `ALL_STOP` | `STOPPED` | Preempt: ramp all to silence over command ramp, latch stopped |
| `SEQUENCE` | `SEQ_STOP` | `IDLE` | Ramp all to silence over `SILENCE_RAMP_MS`; active table preserved |
| `SEQUENCE` | `SEQ_START` | `SEQUENCE` | Restart from step 0 (glide over step-0 ramps) |
| `SEQUENCE` | natural end (ONCE / REPEAT count done) | `IDLE` | Ramp silence over `SILENCE_RAMP_MS`; `seq_current_step=0xFFFF` |
| `SEQUENCE` | disconnect or lease expiry | `SEQUENCE` | Exempt; playback continues |

| `IDLE` | `SET_PATTERN` | `LIVE` | Pattern active; soft start over its `ramp_ms`; no sequence upload |
| `LIVE` | `SET_PATTERN` | `LIVE` | Replace/update active pattern with phase-continuous crossfade over its `ramp_ms` |
| `LIVE` (pattern active) | `PATTERN_OFF` | `IDLE` | Ramp all to silence over command ramp; pattern inactive; stored targets preserved |
| `LIVE` (pattern active) | `SET_MOTOR` / `SET_GLOBAL` / `SET_RUN(1)` | `LIVE` | Preempt pattern: crossfade to stored live targets (updated motor uses its new ramp; others their stored ramps) |
| `LIVE` (pattern active) | `SET_RUN(0)` / `ALL_STOP` | `STOPPED` | Ramp to silence over command ramp; clear pattern and latch stopped |
| `LIVE` (pattern active) | `SEQ_START` | `SEQUENCE` | Preempt pattern; crossfade to step 0 over step-0 ramps |
| `LIVE` (pattern active) | lease expiry or disconnect | `IDLE` | Ramp silence over `SILENCE_RAMP_MS`; clear pattern |
| `STOPPED` | `SET_PATTERN` | `LIVE` | Explicit pattern start overrides stop latch; soft start over its `ramp_ms` |
| `SEQUENCE` | `SET_PATTERN` | `LIVE` | Preempt sequence immediately; start pattern with soft start |
| any mode (no pattern active) | `PATTERN_OFF` | unchanged | OK no-op |
| `SEQUENCE` | `PATTERN_OFF` | `SEQUENCE` | OK no-op (no pattern can be active in SEQUENCE) |

**Live-vs-sequence/pattern preemption rule (explicit):** `SET_MOTOR`, `SET_GLOBAL`, `SET_RUN` and
`ALL_STOP` are live-control commands. Any of them received while `mode=SEQUENCE` stops sequence
playback at the next render block boundary (the partially played step is abandoned, not counted as a
completed loop), enters `LIVE` (or `STOPPED` for `SET_RUN(0)`/`ALL_STOP`) and glides from the
instantaneous sequence output to the live targets. The same commands received while a pattern is
active preempt the pattern: `SET_MOTOR`/`SET_GLOBAL`/`SET_RUN(1)` crossfade to stored live targets,
`SET_RUN(0)`/`ALL_STOP` ramp to silence and clear the pattern. `SET_PATTERN` received while
`mode=SEQUENCE` preempts sequence playback to `LIVE` (pattern active); `SEQ_START` received while a
pattern is active preempts the pattern to `SEQUENCE`. `SEQ_CLEAR`, `SEQ_APPEND`, `SAVE_PRESET`,
`DELETE_PRESET`, `LIST_PRESETS`, `SET_AUTOPLAY` are allowed during sequence playback and do not
preempt; `SEQ_COMMIT` and `LOAD_PRESET` are rejected with `ERR_INVALID_STATE` during `SEQUENCE`
(the client must `SEQ_STOP` first). `SEQ_CLEAR`/`SEQ_APPEND` affect only the staging buffer, never
the playing active table. Patterns are live-only and are not persisted in presets or NVS; a
pattern preempted by `SEQ_START` is not resumed when the sequence stops. A Random Sequence pattern
(kind 5) occupies the same single active pattern slot and follows the same start/update/off,
preemption and lease rules as kinds 1–4; only its configured `RandomParams` is reported by
`GET_PATTERN` while its generated segments rotate internally.

## 7. Command reference

Request payloads always start with a 1-byte opcode. Response payloads start with `opcode`, `result`
(§4.3) followed by the listed result data. All commands refresh the lease per §6.2.

| Opcode | Name | Request args (after opcode) | Response data | Section |
|---|---|---|---|---|
| `0x01` | `PING` | none | `uptime_ms` u32 | §7.1.1 |
| `0x02` | `INFO` | none | `DeviceInfo` 42 B | §7.1.2 |
| `0x03` | `GET_STATUS` | none | `Status` 44 B | §7.1.3 |
| `0x10` | `SET_MOTOR` | `motor_index` u8 + `MotorParams` 8 B | none | §7.2.1 |
| `0x11` | `SET_RUN` | `run` u8 + `ramp_ms` u16 | none | §7.2.2 |
| `0x12` | `SET_GLOBAL` | `master_amplitude_pct` u8 + `mute` u8 + `ramp_ms` u16 | none | §7.2.3 |
| `0x13` | `ALL_STOP` | `ramp_ms` u16 | none | §7.2.4 |
| `0x14` | `SET_PATTERN` | `PatternParams` 26 B | none | §7.6 |
| `0x15` | `PATTERN_OFF` | `ramp_ms` u16 | none | §7.6 |
| `0x16` | `GET_PATTERN` | none | `PatternStatus` 28 B | §7.6 |
| `0x17` | `GET_FEATURES` | none | `feature_flags` u32 LE 4 B | §7.6.5 |
| `0x20` | `SEQ_CLEAR` | none | none | §7.3.2 |
| `0x21` | `SEQ_APPEND` | `start_index` u8 + `step_count` u8 + steps | none | §7.3.3 |
| `0x22` | `SEQ_COMMIT` | `loop_mode` u8 + `loop_count` u16 | none | §7.3.4 |
| `0x23` | `SEQ_START` | none | none | §7.3.5 |
| `0x24` | `SEQ_STOP` | none | none | §7.3.6 |
| `0x25` | `SEQ_STATUS` | none | `SequenceStatus` 16 B | §7.3.7 |
| `0x30` | `SAVE_PRESET` | `name_len` u8 + name | none | §7.4.1 |
| `0x31` | `LOAD_PRESET` | `name_len` u8 + name | none | §7.4.2 |
| `0x32` | `DELETE_PRESET` | `name_len` u8 + name | none | §7.4.3 |
| `0x33` | `LIST_PRESETS` | none | preset list (§7.4.4) | §7.4.4 |
| `0x34` | `SET_AUTOPLAY` | `enabled` u8 + `name_len` u8 + name | none | §7.4.5 |

Opcodes not listed (including `0x00`, ranges `0x04–0x0F`, `0x18–0x1F`, `0x26–0x2F`,
`0x35–0x6F`, `0x71–0xFF`) are reserved and return `ERR_UNKNOWN_OPCODE`. Notification opcode `0x70`
is valid only in type NOTIFICATION frames; in a COMMAND frame it is unknown. The pattern opcodes
`0x14–0x16` and `GET_FEATURES` (`0x17`) are an additive, backwards-compatible extension in the
previously reserved live-control block (§7.6); existing opcodes and `INFO`/`Status` layouts are
unchanged.

### 7.1 System commands

#### 7.1.1 `PING` (`0x01`)

- Request payload (1 B): `[0x01]`.
- Response data (4 B): `uptime_ms` u32 LE — milliseconds since boot, wraps at 2^32.
- Primary heartbeat; no state change.

#### 7.1.2 `INFO` (`0x02`)

- Request payload (1 B): `[0x02]`.
- Response data: `DeviceInfo` (42 bytes):

| Offset | Size | Field | Type | Value / notes |
|---|---|---|---|---|
| 0 | 1 | `protocol_version` | u8 | `0x01` |
| 1 | 1 | `fw_major` | u8 | Firmware version major (fixture uses 0) |
| 2 | 1 | `fw_minor` | u8 | Firmware version minor (fixture uses 1) |
| 3 | 1 | `fw_patch` | u8 | Firmware version patch (fixture uses 0) |
| 4 | 16 | `name` | char[16] | ASCII NUL-padded `BlueWave` (`42 6c 75 65 57 61 76 65 00 …`) |
| 20 | 4 | `sample_rate_hz` | u32 | `16000` |
| 24 | 1 | `active_mask` | u8 | bits 0..2 = motors 1..3 fitted (`0x01` std bring-up, `0x07` TDM); bits 3..7 zero |
| 25 | 1 | `max_amplitude_pct` | u8 | Hard ceiling applied by firmware (production default `100` since H5; time limits are separate firmware behaviour in §5.3 and do not change this field) |
| 26 | 2 | `min_frequency_hz` | u16 | `20` |
| 28 | 2 | `max_frequency_hz` | u16 | `1000` default (Q6) |
| 30 | 2 | `min_ramp_ms` | u16 | `20` |
| 32 | 2 | `max_ramp_ms` | u16 | `5000` |
| 34 | 2 | `max_sequence_steps` | u16 | `128` |
| 36 | 1 | `max_presets` | u8 | `16` |
| 37 | 1 | `max_preset_name_len` | u8 | `24` |
| 38 | 2 | `lease_timeout_ms` | u16 | `3000` |
| 40 | 2 | `silence_ramp_ms` | u16 | `300` |

#### 7.1.3 `GET_STATUS` (`0x03`)

- Request payload (1 B): `[0x03]`.
- Response data: `Status` (44 bytes). Also used as the body of `STATUS` notifications (§7.5).

| Offset | Size | Field | Type | Notes |
|---|---|---|---|---|
| 0 | 1 | `mode` | u8 | 0 IDLE, 1 LIVE, 2 SEQUENCE, 3 STOPPED; 4..255 reserved |
| 1 | 1 | `flags` | u8 | bit0 run_latch, bit1 mute, bit2 autoplay_enabled, bit3 lease_active, bits4–7 zero |
| 2 | 1 | `active_mask` | u8 | Hardware slot mask (matches `INFO`) |
| 3 | 1 | `master_amplitude_pct` | u8 | 0..100 |
| 4 | 1 | `error_code` | u8 | 0 or latched boot/preset/storage error (§8); cleared by successful mutating preset command or reboot |
| 5 | 1 | `seq_loop_mode` | u8 | 0 ONCE, 1 REPEAT, 2 FOREVER (0 when no active table) |
| 6 | 2 | `seq_loop_count` | u16 | Passes for REPEAT, else 0 |
| 8 | 2 | `seq_step_count` | u16 | Committed active table steps, 0..128 |
| 10 | 2 | `seq_current_step` | u16 | 0..127 while playing, else `0xFFFF` |
| 12 | 4 | `seq_loops_completed` | u32 | Completed full passes since last start (0 at boot/after `SEQ_START`; preserved after stop) |
| 16 | 2 | `lease_remaining_ms` | u16 | 0..3000; 0 if lease inactive |
| 18 | 2 | `reserved` | u16 | Must be 0 |
| 20 | 8 | `motors[0]` | `MotorParams` | Motor 1 stored live target |
| 28 | 8 | `motors[1]` | `MotorParams` | Motor 2 stored live target |
| 36 | 8 | `motors[2]` | `MotorParams` | Motor 3 stored live target |

`motors[]` always reports the stored live targets (not the current sequence step's values).
Values are normalised per §5.1 (e.g. `phase_deg=360` reported as 0, `ramp_ms` clamped to ≥20).
On a `GET_STATUS` response taken while connected, `lease_remaining_ms` is refreshed to 3000
(assuming default `lease_timeout_ms`). Boot/idle example: `mode=0`, `flags=0x09`
(run_latch+lease_active), `master=100`, `error=0`, `seq_current_step=0xFFFF`, all motors at
`waveform=0, frequency=200, amplitude=0, phase=0, ramp=50` (fixture F3).

### 7.2 Live-control commands

#### 7.2.1 `SET_MOTOR` (`0x10`)

- Request payload (10 B): `[0x10, motor_index, waveform, freq_lo, freq_hi, amplitude_pct,
  phase_lo, phase_hi, ramp_lo, ramp_hi]` (opcode + `motor_index` u8 + `MotorParams` 8 B).
- `motor_index` is 1, 2 or 3 (1 = TDM slot 0); anything else → `ERR_BAD_ARGUMENT`.
- Validation/normalisation: §5.1; invalid value → `ERR_OUT_OF_RANGE`, no state change.
- Response data: none.
- Semantics: replaces that motor's stored live target parameters atomically; glides per §5.4 using
  the command's `ramp_ms`; preempts a playing sequence per §6.3; in `STOPPED` stores only, remains
  silent. Single chunk fits a 20-byte write (frame is 18 bytes).

#### 7.2.2 `SET_RUN` (`0x11`)

- Request payload (4 B): `[0x11, run, ramp_lo, ramp_hi]`; `run` u8 must be 0 or 1
  (else `ERR_OUT_OF_RANGE`); `ramp_ms` u16 range 0..5000 (clamped to ≥20), >5000 →
  `ERR_OUT_OF_RANGE`.
- Response data: none.
- `run=0`: stop path — ramp all voices to silence over `ramp_ms`, stop sequence if playing, set
  `run_latch=0`, `mode=STOPPED`; stored targets/table/presets preserved.
- `run=1`: set `run_latch=1`; from `IDLE`/`STOPPED` or preempting `SEQUENCE`, enter `LIVE` and
  glide from current (or silent) output to stored live targets over `ramp_ms`; from `LIVE` stays
  `LIVE`.

#### 7.2.3 `SET_GLOBAL` (`0x12`)

- Request payload (5 B): `[0x12, master_amplitude_pct, mute, ramp_lo, ramp_hi]`;
  `master_amplitude_pct` 0..100 (>100 → `ERR_OUT_OF_RANGE`); `mute` 0 or 1 (else
  `ERR_OUT_OF_RANGE`); `ramp_ms` 0..5000 clamped ≥20 (>5000 → `ERR_OUT_OF_RANGE`).
- Response data: none.
- Updates global master gain and mute with a glide over `ramp_ms`; does not alter per-motor stored
  targets. In `SEQUENCE` preempts to `LIVE` per §6.3; in `STOPPED`/`IDLE` stores only and stays
  silent/current mode.

#### 7.2.4 `ALL_STOP` (`0x13`)

- Request payload (3 B): `[0x13, ramp_lo, ramp_hi]`; `ramp_ms` 0..5000 clamped ≥20, >5000 →
  `ERR_OUT_OF_RANGE`.
- Response data: none.
- Global stop: ramps all motors to silence over the effective ramp, stops any playing sequence,
  sets `run_latch=0`, `mode=STOPPED`; sequence table, staging buffer, presets, stored motor/global
  targets are unchanged. Output stays silent until an explicit `SET_RUN(1)` or `SEQ_START`.

### 7.3 Sequence commands

A sequence is an ordered list of 1..128 steps plus loop metadata. Uploads go into a **staging**
buffer (`SEQ_CLEAR`, `SEQ_APPEND…`) and only become the **active** table on a successful
`SEQ_COMMIT`. Playback reads only the active table. Staging and active tables are independent:
a partial/failed upload or `SEQ_CLEAR` never changes the active table or current playback.

#### 7.3.1 Step encoding (26 bytes)

| Offset | Size | Field | Type | Range | Notes |
|---|---|---|---|---|---|
| 0 | 2 | `duration_ms` | u16 LE | 1..65535 | 0 → `ERR_OUT_OF_RANGE`; sample count = `duration_ms * 16` |
| 2 | 8 | `motor[0]` | `MotorParams` | §5.1 | Motor 1 parameters for this step |
| 10 | 8 | `motor[1]` | `MotorParams` | §5.1 | Motor 2 |
| 18 | 8 | `motor[2]` | `MotorParams` | §5.1 | Motor 3 |

Each motor's `ramp_ms` inside the step is the glide time into that step; there is no separate
step-level ramp field. Step parameters are normalised/validated at `SEQ_APPEND` time and stored
normalised.

#### 7.3.2 `SEQ_CLEAR` (`0x20`)

- Request payload (1 B): `[0x20]`.
- Response data: none. Resets only the staging buffer (`staging_step_count=0`, next expected
  `start_index=0`); active table/playback/mode untouched. Allowed in any mode; idempotent.

#### 7.3.3 `SEQ_APPEND` (`0x21`)

- Request payload (3 + 26·`step_count` bytes): `[0x21, start_index, step_count, step0, step1, …]`.
- Fields: `start_index` u8 (0-based stage index); `step_count` u8 1..8; each step is the 26-byte
  encoding above.
- Validation, all before mutating staging (atomic reject on error):
  - Payload length must equal `3 + 26 * step_count`, `step_count` in 1..8, else `ERR_BAD_ARGUMENT`.
  - `start_index` MUST equal `staging_step_count` (strict sequential upload). Wrong index — including
    a duplicate/out-of-order/retransmitted append — returns `ERR_SEQUENCE_CHUNK` and leaves staging
    unchanged.
  - `start_index + step_count > 128` → `ERR_SEQUENCE_TOO_LARGE` (staging unchanged).
  - Every step field validated/normalised per §5.1/§7.3.1; any invalid value → `ERR_OUT_OF_RANGE`
    and the whole command is rejected without appending any step.
- Success: steps appended to staging (`staging_step_count += step_count`); response data none.
- Max payload 211 B, frame 219 B (chunked transport).

#### 7.3.4 `SEQ_COMMIT` (`0x22`)

- Request payload (4 B): `[0x22, loop_mode, loop_count_lo, loop_count_hi]`.
- `loop_mode`: 0 = ONCE, 1 = REPEAT, 2 = FOREVER; other → `ERR_OUT_OF_RANGE`.
- `loop_count`: for REPEAT, total passes 1..65535; for ONCE/FOREVER it MUST be 0; otherwise
  `ERR_OUT_OF_RANGE`.
- Validation/behaviour: rejected with `ERR_INVALID_STATE` if `mode=SEQUENCE` (active table in use);
  rejected with `ERR_SEQUENCE_INVALID` if staging has 0 steps. On success the staging table and loop
  metadata replace the active table atomically, staging is cleared (`staging_step_count=0`), active
  playback (which is not `SEQUENCE`) is unaffected, response data none. On any error the active
  table and staging are unchanged.

#### 7.3.5 `SEQ_START` (`0x23`)

- Request payload (1 B): `[0x23]`.
- Requires committed `active_step_count >= 1`, else `ERR_INVALID_STATE`.
- Response data: none. Starts/restarts active sequence at step 0 on the next render block:
  `mode=SEQUENCE`, `run_latch=1`, `seq_current_step=0`, `seq_loops_completed=0`; all motors glide
  from their instantaneous output to step 0's targets over step 0's per-motor `ramp_ms`. From any
  mode this is an explicit start (overrides `STOPPED`); from `LIVE`/`SEQUENCE` it replaces live
  output/restarts sequence. Once `mode=SEQUENCE`, playback is exempt from the lease.

#### 7.3.6 `SEQ_STOP` (`0x24`)

- Request payload (1 B): `[0x24]`.
- Response data: none. If `mode=SEQUENCE`: ramp all motors to silence over `SILENCE_RAMP_MS`
  (300 ms), stop playback, `mode=IDLE`, `run_latch=1`, `seq_current_step=0xFFFF`;
  `seq_loops_completed` is preserved; active table is preserved. In any other mode: OK no-op.
  The client must not rely on sequence playback ending immediately for safety; the ramp takes up to
  300 ms.

#### 7.3.7 `SEQ_STATUS` (`0x25`)

- Request payload (1 B): `[0x25]`.
- Response data: `SequenceStatus` (16 bytes):

| Offset | Size | Field | Type | Notes |
|---|---|---|---|---|
| 0 | 1 | `play_state` | u8 | 0 stopped, 1 playing (`mode=SEQUENCE`) |
| 1 | 1 | `loop_mode` | u8 | Active table loop mode 0/1/2 (0 if none) |
| 2 | 2 | `loop_count` | u16 | Active table loop count (0 for ONCE/FOREVER) |
| 4 | 2 | `staging_step_count` | u16 | Steps currently in staging, 0..128 |
| 6 | 2 | `active_step_count` | u16 | Committed active steps, 0..128 |
| 8 | 2 | `current_step` | u16 | 0..127 while playing, else `0xFFFF` |
| 10 | 2 | `step_elapsed_ms` | u16 | Milliseconds elapsed in current step; 0 when stopped |
| 12 | 4 | `loops_completed` | u32 | Same value as `Status.seq_loops_completed` |

#### 7.3.8 Playback and loop semantics

- Steps advance on the 16 kHz engine sample clock; step `i` lasts exactly `duration_ms * 16`
  samples, regardless of BLE timing. `step_elapsed_ms` and `current_step` advance on that clock.
- Step transitions set all three motors' targets to the next step's parameters; each motor glides
  over its own `ramp_ms` in that step. The last→first loop seam uses step 0's targets and ramps
  with no gap and no click (invariant I1/I4).
- `seq_loops_completed` counts completed full passes: increments when the last step finishes. It is
  cleared to 0 on `SEQ_START`/autoplay start and preserved on stop. For ONCE, after the single pass
  finishes it is 1; for REPEAT with `loop_count=K`, after the Kth pass it is K.
- ONCE (0): play 1 pass then transition `SEQUENCE → IDLE` with a `SILENCE_RAMP_MS` fade.
- REPEAT (1): play `loop_count` total passes; on the last pass end transition to `IDLE` the same
  way; earlier pass ends wrap seamlessly to step 0.
- FOREVER (2): wrap to step 0 forever until `SEQ_STOP`, a live preemption command, `SET_RUN(0)` or
  `ALL_STOP`.

### 7.4 Preset commands

Presets are named snapshots of the committed **active** sequence (steps + loop metadata) stored in
NVS with the internal magic/version/length/CRC envelope fixed in §7.4.6 (not sent on the wire).
Up to 16 named presets. Names are 1..24 bytes of printable ASCII `0x20..0x7E`,
case-sensitive, no NUL; invalid length/character → `ERR_BAD_ARGUMENT`. `SAVE_PRESET` overwrites an
existing equal name; otherwise a new name when 16 exist returns `ERR_STORAGE_FULL`. A successful
mutating preset command (`SAVE/LOAD/DELETE/SET_AUTOPLAY`) clears the latched
`Status.error_code`; a preset/storage failure sets it. `LIST_PRESETS` reports names sorted ascending
by raw ASCII bytes.

#### 7.4.1 `SAVE_PRESET` (`0x30`)

- Request payload (`2 + name_len` B): `[0x30, name_len, name bytes…]`.
- Requires `active_step_count >= 1`, else `ERR_INVALID_STATE`. Does not use staging.
- Persists `{name, active steps, loop_mode, loop_count}` to NVS; response data none; OK only after
  the NVS write (including CRC) succeeds; NVS failure → `ERR_STORAGE_IO` and no partial preset.
  Playback/staging/live state unchanged.

#### 7.4.2 `LOAD_PRESET` (`0x31`)

- Request payload (`2 + name_len` B): `[0x31, name_len, name bytes…]`.
- Rejected `ERR_INVALID_STATE` if `mode=SEQUENCE`.
- Not found → `ERR_PRESET_NOT_FOUND`; stored blob fails magic/version/length/CRC/step validation →
  `ERR_PRESET_INVALID`. On success atomically replaces active sequence (steps + loop metadata)
  from the preset, clears staging, leaves `mode`/live output unchanged, and does **not** auto-start
  playback. Response data none.

#### 7.4.3 `DELETE_PRESET` (`0x32`)

- Request payload (`2 + name_len` B): `[0x32, name_len, name bytes…]`.
- Not found → `ERR_PRESET_NOT_FOUND`. On success removes the stored preset; if it was the autoplay
  preset, autoplay is disabled/name cleared automatically. Playback of a currently playing sequence
  is unaffected. An NVS failure leaves the preset and autoplay setting unchanged and returns
  `ERR_STORAGE_IO`. Response data none.

#### 7.4.4 `LIST_PRESETS` (`0x33`)

- Request payload (1 B): `[0x33]`.
- Response data (variable, max 427 B):

| Offset | Size | Field | Type | Notes |
|---|---|---|---|---|
| 0 | 1 | `count` | u8 | Number of presets, 0..16 |
| 1 | 1 | `autoplay_enabled` | u8 | 0/1 stored flag |
| 2 | 1 | `autoplay_name_len` | u8 | 0 if no autoplay name, else 1..24 |
| 3 | `autoplay_name_len` | `autoplay_name` | bytes | Present only if length > 0 |
| 3+`autoplay_name_len` | 1 | `name_len[0]` | u8 | 1..24 |
| … | `name_len[0]` | `name[0]` | bytes | Preset names sorted ascending, `count` entries |

#### 7.4.5 `SET_AUTOPLAY` (`0x34`)

- Request payload: `enabled` u8, `name_len` u8, `name` bytes.
  - `enabled=0`: `name_len` MUST be 0; payload is `[0x34, 0x00, 0x00]`. Clears the stored autoplay
    flag/name; response data none.
  - `enabled=1`: `name_len` 1..24, valid printable name that must exist; payload length
    `3 + name_len`. Missing preset → `ERR_PRESET_NOT_FOUND`; invalid name → `ERR_BAD_ARGUMENT`;
    `enabled` not 0/1 → `ERR_OUT_OF_RANGE`. Persists flag + name to NVS; OK only after persistence;
    NVS failure → `ERR_STORAGE_IO`. Response data none.
- Boot behaviour (invariant I6): if autoplay is enabled, firmware loads the named preset and
  validates its blob before any drive. Valid → load.active table, start at step 0 with step-0
  ramps, `mode=SEQUENCE`, `run_latch=1`, no BLE required. Missing/corrupt/wrong-version/invalid →
  all motors remain silent, `mode=IDLE`, `flags.autoplay_enabled` still reflects the stored flag,
  `error_code` reports `ERR_PRESET_NOT_FOUND` or `ERR_PRESET_INVALID`; never partially applied.

#### 7.4.6 Preset NVS blob envelope

Each stored preset blob (name + active sequence snapshot) has this exact layout; F7 implements the
serialization and NVS adapter, and host tests assert round-trip/CRC/version/capacity:

| Offset | Size | Field | Type | Notes |
|---|---|---|---|---|
| 0 | 4 | `magic` | bytes | ASCII `BWP1` = `42 57 50 31` |
| 4 | 1 | `blob_version` | u8 | `0x01` for v1; any other value → `ERR_PRESET_INVALID` |
| 5 | 1 | `loop_mode` | u8 | 0 ONCE, 1 REPEAT, 2 FOREVER; other → `ERR_PRESET_INVALID` |
| 6 | 2 | `loop_count` | u16 LE | REPEAT 1..65535; 0 for ONCE/FOREVER (same rules as `SEQ_COMMIT`) |
| 8 | 2 | `step_count` | u16 LE | 1..128 |
| 10 | 2 | `blob_len` | u16 LE | Total blob length in bytes = `38 + 26·step_count`; must match the stored length exactly |
| 12 | 24 | `name` | char[24] | 1..24 printable ASCII `0x20..0x7E` followed by NUL padding to 24 bytes; same validation as wire names |
| 36 | 26·`step_count` | `steps[]` | bytes | Step records §7.3.1, already validated/normalised |
| 36+26·`step_count` | 2 | `crc16` | u16 LE | CRC-16/CCITT-FALSE over bytes `0 .. 35+26·step_count` (everything before the CRC) |

- Total blob length is `38 + 26·step_count` bytes (64 bytes for 1 step, max 3366 bytes for 128
  steps). Stored length must match `blob_len` and the actual byte count exactly; truncation/extra
  bytes/CRC mismatch/magic or version mismatch/any invalid field → `ERR_PRESET_INVALID`, never
  partially applied.
- Capacity: 16 presets × 3366 bytes ≈ 53.9 KB plus NVS entry overhead; F7 must size/document the
  NVS partition/namespace for at least this budget. `SAVE_PRESET` overwrite replaces the blob
  atomically (NVS `set_blob` + commit before replying `OK`); a failed write returns
  `ERR_STORAGE_IO` and leaves the previous blob/name state intact.
- Example blob for fixture F9/F10 (`name="demo"`, loop FOREVER, one 1000 ms step, 64 bytes):
  `42 57 50 31 01 02 00 00 01 00 40 00 64 65 6d 6f 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 e8 03 01 c8 00 14 00 00 32 00 00 00 00 00 00 00 32 00 00 00 00 00 00 00 32 00 fc 31`

### 7.5 Notifications (`0x70 STATUS`)

Type `0x03` NOTIFICATION frame payload:

| Offset | Size | Field | Type | Value |
|---|---|---|---|---|
| 0 | 1 | `notify_opcode` | u8 | `0x70` STATUS |
| 1 | 44 | `status` | `Status` | Same 44-byte layout as `GET_STATUS` response (§7.1.3) |

Frame length = `6 + 45 + 2 = 53` bytes, split into 3 chunks (18+18+17 data bytes → 20+20+19 byte
notifications). The notification `seq` comes from the device counter (first notification after boot
is `seq=0`), not the request `seq`.

Emission and throttling:

- Only while connected and Status TX notifications are enabled.
- Emitted on state changes caused by commands, lease expiry, sequence start/stop/natural end and
  sequence step progress; also after boot autoplay only once a client connects and reads/subscribes
  (boot itself has no link).
- **Throttle:** at least `STATUS_MIN_INTERVAL_MS` (100 ms) between `STATUS` notifications (≤10 Hz).
  If multiple changes happen inside the window, coalesce latest-wins and send the newest snapshot
  when the window expires. While `mode=SEQUENCE`, send progress updates at most every
  `SEQ_PROGRESS_INTERVAL_MS` (500 ms, ≤2 Hz) plus the coalesced transition snapshots. No
  per-step flooding.
- RESPONSE frames are sent for every valid command and are separate from the throttled status
  stream (they may precede the status notification for that command).

### 7.6 Firmware pattern primitive commands (`0x14`–`0x17`)

Firmware patterns replace multi-step sequence uploads for quick shaker patterns. One `SET_PATTERN`
command configures and starts a sample-accurate pattern rendered by the synth/pattern layer at
16 kHz; there is no step-table upload, BLE timing dependency or per-step transmission. Kind 5
(`RANDOM`) continuously generates stepped kind 1–4 segments on the device clock without BLE
traffic per segment. Arbitrary authored sequences, presets and autoplay (§7.3–§7.4) are unchanged
and remain the power-up/custom path.

**Extension/version compatibility.** The pattern opcodes `0x14–0x16` and feature query `0x17`
(§7.6.5) are additive in the reserved `0x14–0x1F` block; `PROTOCOL_VERSION` stays `1` and no
existing command, `DeviceInfo`, `Status` or `STATUS` notification layout changes. Clients
feature-detect pattern primitives by sending `GET_PATTERN` and treating `ERR_UNKNOWN_OPCODE` from
older firmware as "patterns unavailable" (keeping the sequence fallback). Clients feature-detect
Random Sequence kind 5 by sending `GET_FEATURES` and checking bit0 `RANDOM_PATTERN`; older firmware
answers `ERR_UNKNOWN_OPCODE`, and clients must not send kind 5 based on `GET_PATTERN` support alone
because older pattern-capable firmware rejects kind 5 with `ERR_OUT_OF_RANGE`. Older clients never
send these opcodes or kind 5. Future pattern parameters must use new messages or a version bump as
in §9. Patterns are live control, not stored in presets/NVS; `Status.mode` reports `LIVE` while a
pattern is active and `GET_PATTERN` reports its state/config.

#### 7.6.1 `PatternParams` (26 bytes)

Used in `SET_PATTERN` and inside `GET_PATTERN`/`PatternStatus`. All fields are little-endian.
Validation is all-or-nothing before any state change; any invalid value or non-zero unused/reserved
field rejects the command with `ERR_OUT_OF_RANGE` and leaves pattern/mode unchanged.

| Offset | Size | Field | Type | Range | Notes |
|---|---|---|---|---|---|
| 0 | 1 | `kind` | u8 enum | 1..5 | 1=GATE/throb, 2=PING/burst+heartbeat, 3=SWELL/LFO, 4=BEAT, 5=RANDOM (26-byte body reinterpreted as `RandomParams`, §7.6.1a); 0 or 6..255 → `ERR_OUT_OF_RANGE` |
| 1 | 1 | `motor_mask` | u8 | `0x01..0x07` (bits 0..2) | Motors 1/2/3 selected (bit0=motor1); 0 or bits3..7 set → `ERR_OUT_OF_RANGE`. Unselected motors are silent while the pattern is active. |
| 2 | 1 | `waveform` | u8 enum | 1..3 | Carrier waveform 1=sine, 2=triangle, 3=pulse (50 % square, Q5); 0/4..255 → `ERR_OUT_OF_RANGE` |
| 3 | 1 | `flags` | u8 | bit0 or 0 | bit0=`double_tap` (PING only; must be 0 for other kinds); bits1..7 must be 0 |
| 4 | 2 | `phase_deg` | u16 | 0..360 | Base carrier phase; 360 normalises to 0; >360 → `ERR_OUT_OF_RANGE` |
| 6 | 2 | `phase_spread_deg` | u16 | 0..360 | Added per motor: motor `i` offset = `(phase_deg + i·phase_spread_deg) mod 360` (motor1 i=0); 360→0 |
| 8 | 2 | `frequency_a_hz` | u16 | 20..`max_frequency_hz` (1000) | Carrier (or tone A); outside range → `ERR_OUT_OF_RANGE` |
| 10 | 2 | `frequency_b_hz` | u16 | BEAT: 20..1000 and ≠ `frequency_a_hz`; others: 0 | Second beat tone; equal tones (zero beat) → `ERR_OUT_OF_RANGE`; must be 0 for non-BEAT |
| 12 | 2 | `rate_mhz` | u16 | millihertz | Envelope rate: GATE 1000..50000 (1–50 Hz), PING 100..20000 (0.1–20 Hz), SWELL 50..20000 (0.05–20 Hz); BEAT must be 0 |
| 14 | 1 | `envelope_shape` | u8 enum | SWELL: 0..2; others: 0 | SWELL 0=sine, 1=triangle, 2=ramp; non-SWELL must be 0 |
| 15 | 1 | `duty_pct` | u8 | GATE: 5..95; others: 0 | Gate on-duty percentage; non-GATE must be 0 |
| 16 | 1 | `depth_pct` | u8 | SWELL: 0..100; others: 0 | Swell modulation depth; non-SWELL must be 0 |
| 17 | 1 | `amplitude_pct` | u8 | 0..100 | Requested pattern amplitude; stored target not pre-clamped (safety ceiling and per-motor continuous time limits applied at render time) |
| 18 | 2 | `attack_ms` | u16 | GATE/PING: 1..5000; others: 0 | Gate edge ramp time; PING attack time; non-GATE/PING must be 0 |
| 20 | 2 | `sustain_ms` | u16 | PING: 0..5000; others: 0 | PING sustain time; non-PING must be 0 |
| 22 | 2 | `decay_ms` | u16 | PING: 1..5000; others: 0 | PING decay time; non-PING must be 0 |
| 24 | 2 | `ramp_ms` | u16 | 0..5000 | Start/switch/stop crossfade; >5000 → `ERR_OUT_OF_RANGE`; effective/stored value is `max(value, 20)` |

For `kind=5` the 26-byte record is **not** the field layout above; it is validated and encoded
exactly as the `RandomParams` layout in §7.6.1a (all-or-nothing → `ERR_OUT_OF_RANGE`). `SET_PATTERN`
and `GET_PATTERN` use the same 26-byte envelope for both interpretations.

#### 7.6.1a `RandomParams` (kind 5, 26 bytes)

Carried in the same 26-byte `PatternParams`/`PatternStatus` envelope when byte 0 (`kind`) is `5`.
All fields are little-endian (`u8` fields are single bytes). Validation is all-or-nothing before any
state change; any out-of-range value, grid mismatch, `min > max`, zero/out-of-range mask bit or
non-zero reserved byte rejects with `ERR_OUT_OF_RANGE` and leaves pattern/mode unchanged.

| Offset | Size | Field | Type | Range / grid | Notes |
|---|---|---|---|---|---|
| 0 | 1 | `kind` | u8 | `5` | Must be `5` (`RANDOM`) |
| 1 | 1 | `motor_mask` | u8 | `0x01..0x07` (bits 0..2) | Motors 1/2/3 selected (bit0=motor1); 0 or bits3..7 set → `ERR_OUT_OF_RANGE`; unselected motors silent |
| 2 | 1 | `kind_mask` | u8 | bits0..3, nonzero | bit0=GATE, bit1=PING, bit2=SWELL, bit3=BEAT enabled; bits4..7 must be 0 |
| 3 | 1 | `waveform_mask` | u8 | bits0..2, nonzero | bit0=sine, bit1=triangle, bit2=pulse; bits3..7 must be 0 |
| 4 | 1 | `envelope_mask` | u8 | bits0..2, nonzero | SWELL envelope shapes bit0=sine, bit1=triangle, bit2=ramp; bits3..7 must be 0 |
| 5 | 1 | `duration_min_s` | u8 | `1..30` | Minimum segment duration in integer seconds |
| 6 | 1 | `duration_max_s` | u8 | `1..30`, ≥ `duration_min_s` | Maximum segment duration |
| 7 | 1 | `frequency_min_10hz` | u8 | `2..25` | Minimum carrier/tone grid 20..250 Hz in 10 Hz steps (`value×10` Hz) |
| 8 | 1 | `frequency_max_10hz` | u8 | `2..25`, ≥ `frequency_min_10hz` | Maximum carrier/tone grid; BEAT requires `max ≥ min + 1` (two distinct 10 Hz tones) |
| 9 | 1 | `rate_min_half_hz` | u8 | `1..20` | Minimum envelope rate 0.5..10.0 Hz in 0.5 Hz steps (`value×0.5` Hz = `value×500` mHz) |
| 10 | 1 | `rate_max_half_hz` | u8 | `1..20`, ≥ `rate_min_half_hz` | Maximum envelope rate; when GATE is enabled `rate_max_half_hz ≥ 2` (a valid GATE rate ≥ 1 Hz must exist) |
| 11 | 1 | `duty_min_pct` | u8 | `5..95`, multiple of 5 | GATE duty-cycle minimum |
| 12 | 1 | `duty_max_pct` | u8 | `5..95`, multiple of 5, ≥ `duty_min_pct` | GATE duty-cycle maximum |
| 13 | 1 | `depth_min_pct` | u8 | `0..100`, multiple of 5 | SWELL depth minimum |
| 14 | 1 | `depth_max_pct` | u8 | `0..100`, multiple of 5, ≥ `depth_min_pct` | SWELL depth maximum |
| 15 | 1 | `amplitude_min_pct` | u8 | `0..100`, multiple of 5 | Requested segment amplitude minimum |
| 16 | 1 | `amplitude_max_pct` | u8 | `0..100`, multiple of 5, ≥ `amplitude_min_pct` | Requested segment amplitude maximum |
| 17 | 9 | `reserved` | bytes | all zero | Non-zero reserved byte → `ERR_OUT_OF_RANGE` |

Kind semantics:

- **GATE/THROB (1)** — carrier starts and stops as a periodic trapezoid gate at `rate_mhz` with
  `duty_pct` on-time; off-time is exact silence. `attack_ms` is the linear edge ramp on both edges
  (effective edge = `min(attack_ms, on_time/2)` at render so the edge always fits). The gate period
  is `16,000,000 / rate_mhz` samples (16 kHz), sample-accurate with no step edges.
- **PING/BURST + HEARTBEAT (2)** — each burst is a linear attack (`attack_ms`), sustain for
  `sustain_ms`, then linear decay to 0 (`decay_ms`); silence for the remainder of the repeat period
  `16,000,000 / rate_mhz` samples. With `flags.double_tap=1`, the period is split in half, giving
  two identical bursts per cycle separated by the remaining gap (heartbeat lub-dub). Validation
  requires `(attack+sustain+decay)·16 <= period_samples` (or `<= period_samples/2` for double-tap)
  so a burst is never truncated; otherwise `ERR_OUT_OF_RANGE`.
- **SWELL/LFO (3)** — continuous amplitude modulation at `rate_mhz`: `lfo` in 0..1 follows
  `envelope_shape` (0 sine: `0.5 + 0.5·sin(2πφ)`; 1 triangle: phase-aligned triangle mapped to
  0..1 with 0.5 at phase 0, 1 at ¼, 0 at ¾; 2 ramp: linear rise 0→1 over the first 75 % of the
  period then linear fall 1→0 over the last 25 %, continuous at wrap). Envelope = `(1 - depth) +
  depth·lfo`, i.e. min = `(100-depth_pct)` % and max = 100 % of the requested amplitude;
  `depth_pct=0` gives a constant envelope. Optional frequency sweep/vibrato is not in v1
  (reserved fields stay 0); carriers ramp only per §5.4.
- **BEAT (4)** — true two-tone simultaneous mix: waveform(fA) and waveform(fB) run continuously
  with the same per-motor phase offsets and are mixed as `(toneA + toneB) / 2` (each tone at ½
  full scale). The beat frequency is `|fB − fA|`. Peak-normalizing each tone by ½ guarantees the
  sum never exceeds one tone's full-scale peak regardless of phase, so the safety ceiling is never
  exceeded; the tradeoff is RMS: for sine tones the mix has 0.5·FS RMS (≈ −3 dB versus a single
  full-scale tone's 0.707·FS) with worst-case 1.0·FS peak. FM/vibrato is not in v1 (unused fields 0).
- **RANDOM (5)** — continuous stepped random pattern generator. The `RandomParams` config stays
  fixed while the device generates a stream of kind 1–4 `PatternParams` segments on the 16 kHz
  clock, with no BLE traffic per segment. An RNG seeded at pattern start/update drives each
  segment; host/test builds inject a deterministic stream. For each segment:
  - **Duration** is an integer number of seconds drawn uniformly from
    `[duration_min_s, duration_max_s]`; the segment timer expires after exactly `duration_s × 16000`
    samples.
  - **Kind** is chosen uniformly from enabled `kind_mask` bits (GATE/PING/SWELL/BEAT), and
    **waveform** uniformly from enabled `waveform_mask` bits. **Carrier `frequency_a_hz`** is chosen
    uniformly from the 10 Hz grid `[frequency_min_10hz×10 .. frequency_max_10hz×10]`; **amplitude**
    uniformly from the 5 % grid `[amplitude_min_pct .. amplitude_max_pct]`. All segments use
    `motor_mask` from the config, `phase_deg=0`, `phase_spread_deg=0`, `ramp_ms=50`, and all unused
    kind fields zero.
  - **GATE** draws `rate_mhz` uniformly on the 0.5 Hz grid within
    `[rate_min_half_hz, rate_max_half_hz]` clamped to ≥ 1 Hz (= ≥ 2 half-Hz), `duty_pct` uniformly
    on the 5 % grid in `[duty_min_pct, duty_max_pct]`, and `attack_ms` deterministically from the
    stepped 5..50 ms grid (step 5). `flags=0`, `frequency_b_hz=0`.
  - **PING** draws `rate_mhz` uniformly on the 0.5 Hz grid in the configured bounds, `attack_ms`
    and `decay_ms` from stepped 5..20 ms (step 5), and `sustain_ms` from stepped 10..80 ms (step 5);
    `double_tap` (`flags` bit0) is chosen randomly (~50 %) only if the burst fits, with
    deterministic clamping/reduction (down to valid stepped minima and/or single tap) so
    `(attack_ms + sustain_ms + decay_ms) × 16 ≤ period_samples` for single tap or `≤ period_samples/2`
    for double tap. The result is revalidated against normal PING rules.
  - **SWELL** draws `rate_mhz` uniformly on the 0.5 Hz grid in bounds, `depth_pct` uniformly on the
    5 % grid in `[depth_min_pct, depth_max_pct]`, and `envelope_shape` uniformly from enabled
    `envelope_mask` bits (0 sine, 1 triangle, 2 ramp).
  - **BEAT** picks two distinct tones `fA`, `fB` uniformly from the 10 Hz grid in the configured
    frequency range (`fB ≠ fA`, so `|fB−fA|` is a multiple of 10 Hz); validation guarantees at least
    two distinct grid tones whenever BEAT is enabled. Waveform/amplitude come from the ranges above.
  - **Anti-repeat:** consecutive segments never repeat the same kind while more than one kind is
    enabled; `frequency_a_hz` differs from the previous segment's `frequency_a_hz` whenever the
    frequency range has more than one grid value; generated parameters are rerolled/selected
    deterministically until they differ from the previous segment when the config permits a
    distinct segment. Every generated segment must pass `bw_pattern_normalize_params` before
    rendering.
  - Segment transitions reuse the existing pattern-switch crossfade (50 ms, carrier-phase
    continuous, no sample step) and the existing kind 1–4 render path, so master/ceiling,
    per-motor continuous time limits (50 %/5 s, 75 %/2.5 s), ramp/DC rules and motor-mask silence
    apply to every generated segment exactly as in §5.3/§7.6.1. The pattern remains live-leased:
    lease expiry/disconnect or any pattern preemption/stop command clears it exactly like kinds
    1–4. `GET_PATTERN` always reports the unchanged normalized `RandomParams` config (`active=1`,
    `kind=5`), never the current generated segment.

Phase/frequency rules: each selected motor uses its own phase offset above; carrier phase
accumulators are shared per carrier and are **not reset** across pattern updates (phase-continuous
switches). `SET_PATTERN` validates/normalizes parameters and starts or updates the pattern at the
next render block boundary (≤5–10 ms). While a pattern is active, selected motors render the pattern
and unselected motors are silent; stored live `MotorParams` (`Status.motors[]`) are never modified by
pattern commands. Engine safety clamps (20 Hz floor, 1000 Hz ceiling, `max_amplitude_pct` and the
per-motor continuous time limits after all modulation/mix/master scaling, no DC) apply exactly as in
§5.3.

#### 7.6.2 `SET_PATTERN` (`0x14`)

- Request payload (27 B): `[0x14]` + `PatternParams` 26 B (§7.6.1), or + `RandomParams` 26 B when
  byte 0 is `kind=5` (§7.6.1a); frame length 35 B (2 chunks: 18+17 data → 20+19 byte writes).
  Invalid parameters → `ERR_OUT_OF_RANGE` (no state change).
- Response data: none.
- Semantics: live-control command; refreshes lease. Preempts a playing sequence immediately (mode
  `LIVE`), overrides a `STOPPED` run latch with a soft start, and from `IDLE`/`LIVE` starts/updates
  the pattern with a crossfade over its `ramp_ms` (carrier phase continuous). `kind=5` starts or
  replaces the Random Sequence generator, seeding its RNG and soft-starting the first generated
  segment over its 50 ms ramp; older firmware rejects kind 5 with `ERR_OUT_OF_RANGE`, so clients
  probe `GET_FEATURES` bit0 first. `mode=LIVE`; stored live motor targets, active/staging sequence
  tables and presets are unchanged. One command starts output — no sequence upload, `SEQ_COMMIT` or
  `SEQ_START` is needed.

#### 7.6.3 `PATTERN_OFF` (`0x15`)

- Request payload (3 B): `[0x15, ramp_lo, ramp_hi]`; `ramp_ms` 0..5000 (clamped to ≥20), >5000 →
  `ERR_OUT_OF_RANGE`.
- Response data: none.
- If a pattern is active: ramp all motors to silence over the effective ramp, clear the pattern
  (pattern inactive), set `mode=IDLE`, `run_latch=1`; stored live targets, sequence tables and presets
  are preserved. If no pattern is active: OK no-op in every mode (including `SEQUENCE`). Lease stays
  active/refreshed.

#### 7.6.4 `GET_PATTERN` (`0x16`)

- Request payload (1 B): `[0x16]`.
- Response data: `PatternStatus` (28 B):

| Offset | Size | Field | Type | Notes |
|---|---|---|---|---|
| 0 | 1 | `active` | u8 | 0 inactive, 1 active |
| 1 | 1 | `mode` | u8 | Current `Status.mode` (0..3); MUST be `1` (LIVE) when `active=1` |
| 2 | 26 | `params` | `PatternParams` or `RandomParams` (kind=5) | Normalized active params when `active=1`; all 26 bytes zero when `active=0`; bytes reinterpreted as `RandomParams` when byte 2 (`kind`) is 5 (§7.6.1a) |

- Response frame length 38 B (3 chunks: 18+18+2 data → 20+20+4 B). `active=1` reports the same
  normalized values accepted by `SET_PATTERN` (phase 360→0, `ramp_ms`≥20); for kind 5 it reports
  the unchanged normalized `RandomParams` config while generated segments rotate internally. After
  `PATTERN_OFF`, preemption, lease expiry or disconnect `active=0` and params are zero.
- Status/notifications: no new notification opcode is added. `SET_PATTERN`, `PATTERN_OFF` and
  preemption/lease transitions mark status dirty and emit the normal throttled `STATUS`
  notification (§7.5) whose `mode`/`flags`/`error_code` reflect `LIVE`/`IDLE`/`STOPPED` and lease
  state; clients use `GET_PATTERN` to read active pattern details. Error results use existing codes
  in §8 (`ERR_OUT_OF_RANGE` for invalid kind/fields/unused nonzero, `ERR_BAD_ARGUMENT` for wrong
  payload length, `ERR_UNKNOWN_OPCODE` on older firmware).

#### 7.6.5 `GET_FEATURES` (`0x17`)

- Request payload (1 B): `[0x17]`.
- Response data (4 B): `feature_flags` u32 LE. Bit0 (`FEATURE_RANDOM_PATTERN`, `0x00000001`) = 1
  when the Random Sequence pattern (kind 5) is supported; bits1..31 are zero in v1 and clients
  ignore unknown future bits. No other state changes; response frame length 14 B (payload 6 B =
  opcode + result + 4-byte flags), one 16-byte GATT notification including the 2-byte offset.
- Compatibility/feature-detect: older firmware does not know opcode `0x17` and returns
  `ERR_UNKNOWN_OPCODE`; clients MUST probe `GET_FEATURES` before offering or sending Random Sequence
  (kind 5), treating `ERR_UNKNOWN_OPCODE` (or bit0 clear) as unsupported. `GET_FEATURES` is
  additive in the reserved opcode range; `PROTOCOL_VERSION` remains `1`.
- Wrong payload length → `ERR_BAD_ARGUMENT`; like every valid frame/length it refreshes the lease.

## 8. Error codes

`result` / `Status.error_code` values:

| Code | Name | Meaning |
|---|---|---|
| `0x00` | `OK` | Success |
| `0x01` | `ERR_BAD_FRAME` | Bad CRC, malformed header/frame, invalid type, zero payload, non-zero reserved field/bit, bad chunk payload |
| `0x02` | `ERR_UNSUPPORTED_VERSION` | Frame `version` is not 1 |
| `0x03` | `ERR_UNKNOWN_OPCODE` | Opcode not defined for v1 |
| `0x04` | `ERR_OUT_OF_RANGE` | Numeric field outside documented range or reserved enum value (waveform, freq, amplitude, phase, ramp, duration, loop mode/count, run/mute/enabled not 0/1, pattern/RandomParams kind, masks/grids/min>max, kind-specific fields, non-zero unused/reserved fields) |
| `0x05` | `ERR_BAD_ARGUMENT` | Wrong payload length (including `GET_FEATURES`); invalid `motor_index`; invalid name length/charset; malformed `SEQ_APPEND` count/index encoding; malformed pattern payload length |
| `0x06` | `ERR_INVALID_STATE` | Command not allowed in current mode (e.g. `SEQ_START` without active table; `SEQ_COMMIT`/`LOAD_PRESET` while `SEQUENCE`; `SAVE_PRESET` with no active table) |
| `0x07` | `ERR_SEQUENCE_CHUNK` | `SEQ_APPEND` out-of-order/duplicate/wrong `start_index` |
| `0x08` | `ERR_SEQUENCE_INVALID` | `SEQ_COMMIT` with empty staging table / invalid sequence |
| `0x09` | `ERR_SEQUENCE_TOO_LARGE` | Append would exceed 128 steps |
| `0x0A` | `ERR_NOT_READY` | Known opcode not implemented in this firmware build (e.g. sequence/preset ops before F6/F7, or pattern opcodes in a build without the pattern extension) |
| `0x0B` | `ERR_PRESET_NOT_FOUND` | Named preset does not exist / autoplay name missing |
| `0x0C` | `ERR_PRESET_INVALID` | Preset blob corrupt, wrong version/CRC/length, or invalid step content |
| `0x0D` | `ERR_STORAGE_FULL` | Preset capacity (16) reached for a new name |
| `0x0E` | `ERR_STORAGE_IO` | NVS read/write failure |
| `0x0F` | `ERR_FRAME_TOO_LARGE` | `payload_len > 504` or chunk exceeds 512-byte frame limit |
| `0x10` | `ERR_CHUNK_ORDER` | Non-duplicate chunk offset gap/overlap/wrong bytes |
| `0x11` | `ERR_BUSY` | Command queue full / cannot apply right now |
| `0x12–0xFF` | reserved | Reserved for future versions; must not be sent as a result in v1 |

## 9. Reserved values and versioning

- `version` is `0x01` in every frame in both directions. A receiver MUST check it on every frame
  and reject non-1 versions with `ERR_UNSUPPORTED_VERSION` (responses use the device's version 1).
- In v1, reserved opcode ranges, reserved enum values (`waveform` 4..255, `mode` 4..255,
  `loop_mode` 3..255, `type` 0/4..255), reserved flag bits and reserved struct fields MUST be
  zero/within defined values. Receivers reject non-zero reserved bits/fields (`ERR_BAD_FRAME` or
  `ERR_BAD_ARGUMENT` as applicable) and out-of-range/reserved enum values (`ERR_OUT_OF_RANGE`).
- Future protocol versions may add commands in the reserved opcode gaps, optional result data
  after existing fields only if a version bump is not required, and new fields only with a version
  bump; any layout/CRC/chunking/parameter semantic change increments `version`. Version 1 clients
  and firmware do not negotiate; a mismatched peer is rejected rather than guessed at.
- Device limits that can change without wire changes (`max_amplitude_pct`, `max_frequency_hz`,
  `lease_timeout_ms`, etc.) are advertised in `INFO`; clients MUST use reported values rather than
  hard-coded copies for UI validation.
- The pattern primitive commands `0x14–0x16` and `GET_FEATURES` (`0x17`) plus pattern kind 5
  (`RandomParams`, §7.6) are additive v1 extensions in reserved opcode/enum space; they do not
  change `PROTOCOL_VERSION`, existing frame/struct layouts or existing command semantics. Older
  firmware rejects these opcodes with `ERR_UNKNOWN_OPCODE` and kind 5 with `ERR_OUT_OF_RANGE`;
  clients detect kind 1–4 pattern support by probing `GET_PATTERN` and Random Sequence kind 5
  support by probing `GET_FEATURES` bit0.

## 10. Hex test vectors (fixtures)

All fixtures below are exact frame bytes for protocol version 1 with CRC-16/CCITT-FALSE
little-endian. To send/notify a frame, prepend each 18-byte slice with its u16 LE offset (§4.1).
For multi-chunk examples the individual GATT writes/notifications are shown; for longer frames the
same split rule applies.

**Fixture device context (unless a fixture states otherwise):** firmware version 0.1.0
(`fw_major=0, fw_minor=1, fw_patch=0`), `active_mask=0x07` (three-motor `tdm8_16` profile),
`max_amplitude_pct=10`, `min_frequency_hz=20`, `max_frequency_hz=1000`, `min_ramp_ms=20`,
`max_ramp_ms=5000`, `max_sequence_steps=128`, `max_presets=16`, `max_preset_name_len=24`,
`lease_timeout_ms=3000`, `silence_ramp_ms=300`, `name="BlueWave"`, `uptime_ms=123456`
(`0x0001E240`, fixture F1), fresh boot IDLE state for F3. Device notification `seq` in N1 is 0
(first notification after boot). The F2 fixture deliberately uses `max_amplitude_pct=10` as an
independent codec vector; the current production firmware default is `100` (H5, §3/§5.3) and the
field remains a valid device-reported value either way.

Fixtures are **independent codec vectors**: a response assumes only the fixture device context plus
the precondition named in its section (e.g. F9/F13 assume the staged/committed one-step table
shown, F14 assumes an active committed table, F15/F18 assume a valid preset named `"demo"` exists,
F16 assumes it exists, F17 assumes none exist, F25 assumes the F24 pattern is active on an otherwise
idle device, F26 assumes a pattern is active, F27 is invalid, F28 assumes fresh boot idle, F29
assumes idle, F30 assumes the F29 Random Sequence pattern is active on an otherwise idle device,
F31 is a stateless feature query, F32–F34 are invalid RandomParams requests leaving state
unchanged); do not carry state from one fixture into the next.

Each fixture lists the request frame and the expected response frame (or error response). Error
fixtures use synthetic invalid frames that a correct client codec would refuse to emit; firmware
must still reject them and leave state unchanged.

### F1 — PING (`seq=1`)

- Request frame (9 B): `01 01 01 00 01 00 01 4f 81`
  - GATT write (11 B): `00 00 01 01 01 00 01 00 01 4f 81`
- Expected response frame (14 B): `01 02 01 00 06 00 01 00 40 e2 01 00 ed 1e`
  - (`opcode=0x01`, `result=0x00`, `uptime_ms=0x0001E240=123456`)

### F2 — INFO (`seq=2`)

- Request frame (9 B): `01 01 02 00 01 00 02 fe 5f`
- Response data (42 B): `01 00 01 00 42 6c 75 65 57 61 76 65 00 00 00 00 00 00 00 00 80 3e 00 00 07 0a 14 00 e8 03 14 00 88 13 80 00 10 18 b8 0b 2c 01`
- Expected response frame (52 B): `01 02 02 00 2c 00 02 00 01 00 01 00 42 6c 75 65 57 61 76 65 00 00 00 00 00 00 00 00 80 3e 00 00 07 0a 14 00 e8 03 14 00 88 13 80 00 10 18 b8 0b 2c 01 8a 5e`
- Response chunked as GATT notifications (20 + 20 + 18 B):
  - `00 00 01 02 02 00 2c 00 02 00 01 00 01 00 42 6c 75 65 57 61`
  - `12 00 76 65 00 00 00 00 00 00 00 00 80 3e 00 00 07 0a 14 00`
  - `24 00 e8 03 14 00 88 13 80 00 10 18 b8 0b 2c 01 8a 5e`

### F3 — GET_STATUS, boot/idle (`seq=3`)

- Request frame (9 B): `01 01 03 00 01 00 03 8e e5`
- Expected status data (44 B): `00 09 07 64 00 00 00 00 00 00 ff ff 00 00 00 00 b8 0b 00 00 00 c8 00 00 00 00 32 00 00 c8 00 00 00 00 32 00 00 c8 00 00 00 00 32 00`
  - Decode: `mode=0` IDLE, `flags=0x09` (run_latch=1, lease_active=1), `active_mask=0x07`,
    `master=100`, `error=0`, `loop_mode=0`, `loop_count=0`, `step_count=0`,
    `current_step=0xFFFF`, `loops_completed=0`, `lease_remaining=3000 (0x0BB8)`,
    reserved 0, three default motors (`waveform=0, freq=200, amp=0, phase=0, ramp=50`).
- Expected response frame (54 B): `01 02 03 00 2e 00 03 00 00 09 07 64 00 00 00 00 00 00 ff ff 00 00 00 00 b8 0b 00 00 00 c8 00 00 00 00 32 00 00 c8 00 00 00 00 32 00 00 c8 00 00 00 00 32 00 79 69`
- Response chunked (20 + 20 + 20 B):
  - `00 00 01 02 03 00 2e 00 03 00 00 09 07 64 00 00 00 00 00 00`
  - `12 00 ff ff 00 00 00 00 b8 0b 00 00 00 c8 00 00 00 00 32 00`
  - `24 00 00 c8 00 00 00 00 32 00 00 c8 00 00 00 00 32 00 79 69`

### F4 — live SET one motor (`seq=4`)

Motor 1 → sine, 200 Hz, 20 %, phase 90°, ramp 50 ms.

- Request frame (18 B, single 20-byte write): `01 01 04 00 0a 00 10 01 01 c8 00 14 5a 00 32 00 d0 a2`
  - GATT write (20 B): `00 00 01 01 04 00 0a 00 10 01 01 c8 00 14 5a 00 32 00 d0 a2`
- Expected response frame (10 B): `01 02 04 00 02 00 10 00 b4 fe`
  - GATT notification (12 B): `00 00 01 02 04 00 02 00 10 00 b4 fe`

### N1 — STATUS notification after F4 (device `seq=0`)

- Frame (53 B): `01 03 00 00 2d 00 70 01 09 07 64 00 00 00 00 00 00 ff ff 00 00 00 00 b8 0b 00 00 01 c8 00 14 5a 00 32 00 00 c8 00 00 00 00 32 00 00 c8 00 00 00 00 32 00 09 19`
  - Payload len `0x002d=45`: `0x70` + 44-byte status with `mode=1` LIVE, `flags=0x09`,
    `lease_remaining=3000`, motor 1 = `01 c8 00 14 5a 00 32 00`, motors 2/3 default.
- Chunked notifications (20 + 20 + 19 B):
  - `00 00 01 03 00 00 2d 00 70 01 09 07 64 00 00 00 00 00 00 ff`
  - `12 00 ff 00 00 00 00 b8 0b 00 00 01 c8 00 14 5a 00 32 00 00`
  - `24 00 c8 00 00 00 00 32 00 00 c8 00 00 00 00 32 00 09 19`

### F5 — SET_RUN (`seq=5`)

Run=1, ramp 100 ms (`0x0064`).

- Request frame (12 B): `01 01 05 00 04 00 11 01 64 00 8d b6`
- Expected response (10 B): `01 02 05 00 02 00 11 00 25 88`

### F6 — SET_GLOBAL (`seq=6`)

Master 80 %, mute=0, ramp 100 ms.

- Request frame (13 B): `01 01 06 00 05 00 12 50 00 64 00 20 b2`
- Expected response (10 B): `01 02 06 00 02 00 12 00 96 13`

### F7 — global STOP / ALL_STOP (`seq=7`)

Ramp 300 ms (`0x012C`).

- Request frame (11 B): `01 01 07 00 03 00 13 2c 01 8d 0a`
- Expected response (10 B): `01 02 07 00 02 00 13 00 07 65`

### F8 — SEQ_CLEAR (`seq=8`)

- Request frame (9 B): `01 01 08 00 01 00 20 70 1d`
- Expected response (10 B): `01 02 08 00 02 00 20 00 c2 f0`

### F9 — SEQ_APPEND chunk (`seq=9`, one 1000 ms step)

One step: `duration_ms=1000 (0x03E8)`; motor 1 = sine 200 Hz 20 % 0° ramp 50 ms; motors 2 and 3 =
waveform off, frequency 0, amplitude 0, phase 0, ramp 50 ms.
Step hex (26 B): `e8 03 01 c8 00 14 00 00 32 00 00 00 00 00 00 00 32 00 00 00 00 00 00 00 32 00`.

- Request frame (37 B): `01 01 09 00 1d 00 21 00 01 e8 03 01 c8 00 14 00 00 32 00 00 00 00 00 00 00 32 00 00 00 00 00 00 00 32 00 f2 cd`
- Chunked GATT writes (20 + 20 + 3 B, sequential Write With Response):
  - offset `0x0000`: `00 00 01 01 09 00 1d 00 21 00 01 e8 03 01 c8 00 14 00 00 32`
  - offset `0x0012` (18): `12 00 00 00 00 00 00 00 00 32 00 00 00 00 00 00 00 32 00 f2`
  - offset `0x0024` (36): `24 00 cd`
- Expected response (10 B): `01 02 09 00 02 00 21 00 53 86`

### F10 — SEQ_COMMIT (`seq=10`)

`loop_mode=2` FOREVER, `loop_count=0`.

- Request frame (12 B): `01 01 0a 00 04 00 22 02 00 00 c4 46`
- Expected response (10 B): `01 02 0a 00 02 00 22 00 e0 1d`

### F11 — SEQ_START (`seq=11`)

- Request frame (9 B): `01 01 0b 00 01 00 23 c1 c3`
- Expected response (10 B): `01 02 0b 00 02 00 23 00 71 6b`

### F12 — SEQ_STOP (`seq=12`)

- Request frame (9 B): `01 01 0c 00 01 00 24 f2 d4`
- Expected response (10 B): `01 02 0c 00 02 00 24 00 a7 3a`

### F13 — SEQ_STATUS (`seq=13`)

State: 1 step committed as active, staging empty, FOREVER, not playing.

- Request frame (9 B): `01 01 0d 00 01 00 25 82 6e`
- Response data (16 B): `00 02 00 00 00 00 01 00 ff ff 00 00 00 00 00 00`
  - `play_state=0`, `loop_mode=2`, `loop_count=0`, `staging=0`, `active=1`,
    `current_step=0xFFFF`, `step_elapsed=0`, `loops_completed=0`.
- Expected response frame (26 B): `01 02 0d 00 12 00 25 00 00 02 00 00 00 00 01 00 ff ff 00 00 00 00 00 00 7b 60`
- Chunked response (20 + 10 B):
  - `00 00 01 02 0d 00 12 00 25 00 00 02 00 00 00 00 01 00 ff ff`
  - `12 00 00 00 00 00 00 00 7b 60`

### F14 — SAVE_PRESET `"demo"` (`seq=14`)

- Request frame (14 B): `01 01 0e 00 06 00 30 04 64 65 6d 6f f7 43`
- Expected response (10 B): `01 02 0e 00 02 00 30 00 50 7e`

### F15 — LOAD_PRESET `"demo"` (`seq=15`)

- Request frame (14 B): `01 01 0f 00 06 00 31 04 64 65 6d 6f 12 69`
- Expected response (10 B): `01 02 0f 00 02 00 31 00 c1 08`

### F16 — DELETE_PRESET `"demo"` (`seq=16`)

- Request frame (14 B): `01 01 10 00 06 00 32 04 64 65 6d 6f d5 65`
- Expected response (10 B): `01 02 10 00 02 00 32 00 15 82`

### F17 — LIST_PRESETS, empty (`seq=17`)

- Request frame (9 B): `01 01 11 00 01 00 33 04 93`
- Response data (3 B): `00 00 00` (`count=0`, `autoplay_enabled=0`, `autoplay_name_len=0`)
- Expected response (13 B): `01 02 11 00 05 00 33 00 00 00 00 8a f1`

### F18 — SET_AUTOPLAY enabled `"demo"` (`seq=18`)

- Request frame (15 B): `01 01 12 00 07 00 34 01 04 64 65 6d 6f 55 7d`
- Expected response (10 B): `01 02 12 00 02 00 34 00 f3 a3`

### F19 — malformed CRC frame (`seq=19`) → `ERR_BAD_FRAME`

Same contents as F4 (`SET_MOTOR` motor 1 sine 200 Hz 20 % 90° ramp 50 ms) but with a wrong CRC
(`de eb`; the valid CRC is `21 14`).

- Request frame (18 B, bad CRC): `01 01 13 00 0a 00 10 01 01 c8 00 14 5a 00 32 00 de eb`
  - GATT write (20 B): `00 00 01 01 13 00 0a 00 10 01 01 c8 00 14 5a 00 32 00 de eb`
- Expected error response (10 B): `01 02 13 00 02 00 10 01 50 3c` (`result=0x01`)
- State after: unchanged (motors remain off).

### F20 — out-of-range amplitude (`seq=20`) → `ERR_OUT_OF_RANGE`

`SET_MOTOR` motor 1 sine 200 Hz **150 %** phase 0° ramp 50 ms.

- Request frame (18 B): `01 01 14 00 0a 00 10 01 01 c8 00 96 00 00 32 00 e4 1f`
- Expected error response (10 B): `01 02 14 00 02 00 10 04 b4 a4` (`result=0x04`)
- State after: unchanged.

### F21 — unknown opcode (`seq=21`) → `ERR_UNKNOWN_OPCODE`

- Request frame (9 B): `01 01 15 00 01 00 7e 6b 83`
- Expected error response (10 B): `01 02 15 00 02 00 7e 03 d6 b9` (`result=0x03`)

### F22 — unsupported version (`seq=22`) → `ERR_UNSUPPORTED_VERSION`

PING payload with frame `version=2`.

- Request frame (9 B): `02 01 16 00 01 00 01 43 3a`
- Expected error response (10 B): `01 02 16 00 02 00 01 02 70 7f` (`result=0x02`, response
  version 1, echoed `seq=22`, `opcode=0x01`)

### F23 — bad argument (`seq=23`) → `ERR_BAD_ARGUMENT`

`SET_MOTOR` with `motor_index=0`.

- Request frame (18 B): `01 01 17 00 0a 00 10 00 01 c8 00 14 5a 00 32 00 a7 02`
- Expected error response (10 B): `01 02 17 00 02 00 10 05 75 7a` (`result=0x05`)

### F24 — `SET_PATTERN` gate/throb (`seq=24`)

Gate/throb, motor mask `0x07`, sine carrier 200 Hz, rate 5 Hz (`5000` mHz), duty 50 %, depth 0,
amplitude 10 %, edge 5 ms, ramp 100 ms, phase 0, spread 0.

- `PatternParams` (26 B): `01 07 01 00 00 00 00 00 c8 00 00 00 88 13 00 32 00 0a 05 00 00 00 00 00 64 00`
- Request frame (35 B): `01 01 18 00 1b 00 14 01 07 01 00 00 00 00 00 c8 00 00 00 88 13 00 32 00 0a 05 00 00 00 00 00 64 00 e2 cb`
- Chunked GATT writes (20 + 19 B, sequential Write With Response):
  - offset `0x0000`: `00 00 01 01 18 00 1b 00 14 01 07 01 00 00 00 00 00 c8 00 00`
  - offset `0x0012` (18): `12 00 00 88 13 00 32 00 0a 05 00 00 00 00 00 64 00 e2 cb`
- Expected response frame (10 B): `01 02 18 00 02 00 14 00 17 23`

### F25 — `GET_PATTERN`, active (`seq=25`)

State: F24 pattern active on an otherwise idle device (`active=1`, `mode=1` LIVE).

- Request frame (9 B): `01 01 19 00 01 00 16 ee e5`
- Response data `PatternStatus` (28 B): `01 01 01 07 01 00 00 00 00 00 c8 00 00 00 88 13 00 32 00 0a 05 00 00 00 00 00 64 00`
- Expected response frame (38 B): `01 02 19 00 1e 00 16 00 01 01 01 07 01 00 00 00 00 00 c8 00 00 00 88 13 00 32 00 0a 05 00 00 00 00 00 64 00 34 93`
- Chunked response (20 + 20 + 4 B):
  - `00 00 01 02 19 00 1e 00 16 00 01 01 01 07 01 00 00 00 00 00`
  - `12 00 c8 00 00 00 88 13 00 32 00 0a 05 00 00 00 00 00 64 00`
  - `24 00 34 93`

### F26 — `PATTERN_OFF` (`seq=26`)

Ramp 100 ms (`0x0064`). State: pattern active.

- Request frame (11 B): `01 01 1a 00 03 00 15 64 00 18 f1`
- Expected response frame (10 B): `01 02 1a 00 02 00 15 00 66 9b`

### F27 — invalid pattern kind (`seq=27`) → `ERR_OUT_OF_RANGE`

Same `SET_PATTERN` fields as F24 with `kind=9` (invalid).

- Request frame (35 B): `01 01 1b 00 1b 00 14 09 07 01 00 00 00 00 00 c8 00 00 00 88 13 00 32 00 0a 05 00 00 00 00 00 64 00 15 7a`
- Expected error response (10 B): `01 02 1b 00 02 00 14 04 73 ad` (`result=0x04`)
- State after: unchanged (pattern/mode untouched).

### F28 — `GET_PATTERN`, inactive (`seq=28`)

State: fresh boot idle (`active=0`, `mode=0` IDLE).

- Request frame (9 B): `01 01 1c 00 01 00 16 b9 c6`
- Response data `PatternStatus` (28 B): `00 00` followed by 26 zero bytes
  (`00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00`)
- Expected response frame (38 B): `01 02 1c 00 1e 00 16 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 ad 8a`

### F29 — `SET_PATTERN` Random Sequence kind 5 (`seq=29`)

Random Sequence config: motor mask `0x07`; all kinds (`kind_mask=0x0f`); waveforms sine/triangle/
pulse (`waveform_mask=0x07`); SWELL envelopes sine/triangle/ramp (`envelope_mask=0x07`); duration
1–30 s; carrier 20–250 Hz step 10 (`frequency_min_10hz=2`, `frequency_max_10hz=25`); rate 0.5–10 Hz
step 0.5 (`rate_min_half_hz=1`, `rate_max_half_hz=20`); duty 5–95 % (`5`, `95`); depth 0–100 %
(`0`, `100`); amplitude 5–100 % (`5`, `100`); reserved bytes 17..25 zero.

- `RandomParams` (26 B): `05 07 0f 07 07 01 1e 02 19 01 14 05 5f 00 64 05 64 00 00 00 00 00 00 00 00 00`
- Request frame (35 B): `01 01 1d 00 1b 00 14 05 07 0f 07 07 01 1e 02 19 01 14 05 5f 00 64 05 64 00 00 00 00 00 00 00 00 00 77 9b`
- Chunked GATT writes (20 + 19 B, sequential Write With Response):
  - offset `0x0000`: `00 00 01 01 1d 00 1b 00 14 05 07 0f 07 07 01 1e 02 19 01 14`
  - offset `0x0012` (18): `12 00 05 5f 00 64 05 64 00 00 00 00 00 00 00 00 00 77 9b`
- Expected response frame (10 B): `01 02 1d 00 02 00 14 00 16 60`

### F30 — `GET_PATTERN` active Random Sequence (`seq=30`)

State: F29 Random Sequence pattern active (`active=1`, `mode=1` LIVE); config unchanged even after
segments rotate.

- Request frame (9 B): `01 01 1e 00 01 00 16 3a 82`
- Response data `PatternStatus` (28 B): `01 01 05 07 0f 07 07 01 1e 02 19 01 14 05 5f 00 64 05 64 00 00 00 00 00 00 00 00 00`
- Expected response frame (38 B): `01 02 1e 00 1e 00 16 00 01 01 05 07 0f 07 07 01 1e 02 19 01 14 05 5f 00 64 05 64 00 00 00 00 00 00 00 00 00 f6 b1`

### F31 — `GET_FEATURES` (`seq=31`)

- Request frame (9 B): `01 01 1f 00 01 00 17 4a 38`
- Response data (4 B): `01 00 00 00` (`feature_flags=0x00000001` = `RANDOM_PATTERN`)
- Expected response frame (14 B): `01 02 1f 00 06 00 17 00 01 00 00 00 a2 c1`
- GATT notification (16 B): `00 00 01 02 1f 00 06 00 17 00 01 00 00 00 a2 c1`
- On older firmware without `GET_FEATURES`, the device instead responds
  `[0x17, 0x03]` (`ERR_UNKNOWN_OPCODE`); clients treat that as "Random Sequence unsupported".

### F32 — invalid RandomParams: BEAT without two distinct tones (`seq=32`) → `ERR_OUT_OF_RANGE`

Same envelope as F29 with `kind_mask=0x08` (BEAT only) and `frequency_min_10hz=frequency_max_10hz=10`
(only 100 Hz).

- Request frame (35 B): `01 01 20 00 1b 00 14 05 07 08 07 07 01 1e 0a 0a 01 14 05 5f 00 64 05 64 00 00 00 00 00 00 00 00 00 66 7f`
- Expected error response frame (10 B): `01 02 20 00 02 00 14 04 5d 41` (`result=0x04`)
- State after: unchanged.

### F33 — invalid RandomParams: GATE rate max below 1 Hz (`seq=33`) → `ERR_OUT_OF_RANGE`

Same envelope as F29 with `kind_mask=0x01` (GATE only) and
`rate_min_half_hz=rate_max_half_hz=1` (0.5 Hz, no valid ≥ 1 Hz GATE rate).

- Request frame (35 B): `01 01 21 00 1b 00 14 05 07 01 07 07 01 1e 02 19 01 01 05 5f 00 64 05 64 00 00 00 00 00 00 00 00 00 3a 07`
- Expected error response frame (10 B): `01 02 21 00 02 00 14 04 fd 04` (`result=0x04`)
- State after: unchanged.

### F34 — invalid RandomParams: non-zero reserved byte (`seq=34`) → `ERR_OUT_OF_RANGE`

Same envelope as F29 with byte 17 (first reserved byte) = `0x01`.

- Request frame (35 B): `01 01 22 00 1b 00 14 05 07 0f 07 07 01 1e 02 19 01 14 05 5f 00 64 05 64 01 00 00 00 00 00 00 00 00 8c 7f`
- Expected error response frame (10 B): `01 02 22 00 02 00 14 04 1d ca` (`result=0x04`)
- State after: unchanged.

## 11. Self-check: field arithmetic

- Frame: header `1+1+2+2 = 6` bytes; trailer CRC `2` bytes; frame length `6 + payload_len + 2 =
  payload_len + 8`. Max payload `504` → max frame `512`.
- Chunk: `2 + data` where data `1..18` → write/notification `3..20`. Max chunks `ceil(512/18) = 29`.
- COMMAND payload = `1 (opcode) + args`; SET_MOTOR args `1 + 8 = 9` → payload `10` → frame `18`
  (fits one 20-byte chunk with its 2-byte offset). SEQ_APPEND args `2 + 8×26 = 210` max → payload
  `211` → frame `219`.
- RESPONSE payload = `1 (opcode) + 1 (result) + data`; no-data response payload `2` → frame `10`.
  STATUS notification payload = `1 (0x70) + 44 = 45` → frame `53` (chunks 20+20+19).
- `DeviceInfo` = `1+3+16+4+1+1+2+2+2+2+2+1+1+2+2 = 42` bytes; INFO response frame `8 + 2 + 42 = 52`.
- `Status` = `1+1+1+1+1+1+2+2+2+4+2+2 + 3×8 = 20 + 24 = 44` bytes; GET_STATUS response frame
  `8 + 2 + 44 = 54`.
- `SequenceStatus` = `1+1+2+2+2+2+2+4 = 16` bytes; response frame `8 + 2 + 16 = 26`.
- Step = `2 + 3×8 = 26` bytes; 128 steps = 3328 bytes (fits `SEQ_APPEND` chunking and preset/NVS
  budget).
- `PatternParams` = `1+1+1+1+2+2+2+2+2+1+1+1+1+2+2+2+2 = 26` bytes; `RandomParams` also uses 26 B
  (`17` one-byte fields + `9` reserved bytes); `SET_PATTERN` payload = `1 + 26 = 27` → frame 35 B
  (chunks 18+17 data → 20+19 B).
- `PatternStatus` = `1 (active) + 1 (mode) + 26 (PatternParams/RandomParams) = 28` bytes;
  `GET_PATTERN` response frame = `8 + 2 + 28 = 38` B (chunks 20+20+4 B). `PATTERN_OFF` payload
  `1+2 = 3` → frame 11 B.
- `GET_FEATURES` request payload `1` → frame 9 B (GATT write 11 B with offset); response payload
  `1 (opcode) + 1 (result) + 4 (feature_flags) = 6` → frame 14 B (GATT notification 16 B).
