# BlueWave web app

Static, no-build ES modules served from this directory. No bundler, transpiler, framework, npm
runtime dependencies, CDN, analytics or external network requests; the browser loads these files
as committed.

## Files

| Path | Purpose |
|---|---|
| `index.html` | Semantic page: connection/status header, device info and state, reusable motor panel template, sequence editor/playback card and template, preset library & autoplay card with confirmation dialog, and notes. |
| `css/style.css` | Plain CSS (light/dark scheme, responsive cards, motor controls, visible focus styles). |
| `js/protocol.js` | Protocol v1 codec (frames, chunks, CRC-16, commands, responses, notifications, limits). Zero-dependency ES module shared with Node tests. |
| `js/ble.js` | Web Bluetooth connect flow and chunked GATT transport: service-UUID filter, GATT discovery, Status TX notifications, ≤20-byte chunked writes with Write With Response, bounded retries/timeouts, heartbeat/lease cadence, typed errors. |
| `js/errors.js` | Human-readable explanations for every protocol error code and transport failure kind. |
| `js/store.js` | Tiny synchronous page-state store with subscribers (3-motor state shape). |
| `js/motor-controls.js` | Pure control logic: device-derived limits capped to the 20–250 Hz UI tactile band (`UI_FREQ_MAX_HZ = 250`), clamping/normalisation, `SET_MOTOR`/`SET_RUN` arg builders and the per-motor latest-wins coalescer (≤20 Hz, one in-flight + one pending). |
| `js/motor-panel.js` | Reusable motor panel component bound to a motor index; `buildPanelViewModel` is pure and Node-testable. The page mounts all three panels (motor 1/2/3 ↔ TDM slot 0/1/2) from one template and disables panels absent from the device-reported `active_mask`; each panel shows the effective amplitude after global master scaling/mute and couples phase edits when relative-phase locking is on. |
| `js/global-controls.js` | Pure global-control and phase-link logic: master/mute/ramp normalisation and `SET_GLOBAL`/`ALL_STOP`/`SET_RUN` argument builders, multiplicative effective-amplitude math with the reported ceiling clamp, relative-phase offset/delta/rotate-all math, single-motor disabling, and the dedicated latest-wins ≤20 Hz global coalescer. |
| `js/global-panel.js` | Global controls bar DOM component: master amplitude slider/number, master mute, global ramp, all-stop and explicit restart, per-motor effective-amplitude readout, relative-phase lock/unlock, offset display and rotate-all dial. |
| `js/sequence-model.js` | Pure sequence-editor model: up to 128 steps across all 3 motors, duration/loop operations, device-derived limits/clamping, protocol validation, duration totals, and the strict JSON import/export document schema. |
| `js/sweep-generator.js` | Pure chirp/sweep generator: linear/log frequency progression with nearest-Hz rounding and endpoint clamping, exact step-count/total-duration distribution (remainder to earliest steps), per-motor selection (selected motors sweep together, unselected written Off), optional end hold, 128-step cap insertion with clear all-or-nothing rejection, and removal helpers. No DOM or protocol-byte duplication. |
| `js/pattern-generator.js` | Pure pattern-template generators (no DOM): two-tone beat (alternating A/B frequencies, Δf beat difference and switch rate), ping/tap and pulse-train/throb (shared on/off gate with explicit Off steps), heartbeat (double-tap on/gap/on/rest cycle with explicit Off steps) and swell (amplitude ramp-up/down envelope with optional frequency glide). Clamps frequencies to the 20–250 Hz UI band and device limits, validates every generated step through `protocol.js`, envelopes/cadence are previewed, and insertion/removal is all-or-nothing within the 128-step cap. |
| `js/quick-patterns.js` | Single source of truth for the one-click Quick patterns: nine looping presets (Pulse buzz, Two-tone beat, Ping / tap, Chug, Slow throb, Swell, Heartbeat, plus new Rumble and Stutter) built from the existing pattern generators with FOREVER / loop_count 0, 50 % requested amplitude (Swell 5→50→5 %, depth 90 %), 20–250 Hz and 50 ms ramps; plus the separate Max amplitude test one-shot (ONCE / loop_count 0, 1 step Pulse 65 Hz 1 s) whose amplitude is read dynamically from `INFO.max_amplitude_pct` and disabled when INFO/ceiling is unavailable. Preset configs carry both the validated sequence-fallback approximation and the exact firmware `PatternParams` fields so card descriptions, Try loop, Customize… prefill, firmware mapping and tests all derive from one config; everything is validated through `validateSequence`/the protocol codec before upload. |
| `js/firmware-patterns.js` | Maps the nine looping Quick patterns from the `quick-patterns.js` source-of-truth configs (and per-card edits) to normalized `PatternParams` for `SET_PATTERN` (§7.6): Pulse buzz → SWELL depth 0 (65 Hz Pulse, 2000 mHz); Two-tone beat → BEAT simultaneous 48/54 Hz (Δ6 Hz); Ping / tap → PING 70 Hz single tap 2500 mHz, attack/sustain/decay 2/20/3 ms; Chug → GATE 40 Hz 4000 mHz duty 50 % edge 4 ms; Slow throb → GATE 55 Hz Triangle 1500 mHz duty 35 % edge 8 ms; Swell → SWELL triangle 1200 mHz depth 90 %; Heartbeat → PING 45 Hz double tap 1333 mHz, attack/sustain/decay 5/70/10 ms; Rumble → SWELL depth 0 28 Hz Triangle 1000 mHz; Stutter → GATE 90 Hz 10000 mHz duty 20 % edge 2 ms. Applies the fitted `active_mask` motor mask, phase spread 0, 20–250 Hz UI limits and protocol validation; Max amplitude test is intentionally excluded and stays a ONCE sequence. Also describes firmware params (including kind 5 Random Sequence) and supplies the live-lease banner/status strings. |
| `js/random-patterns.js` | Random Sequence (firmware kind 5, `RandomParams` §7.6.1a) defaults/validation/description and `GET_FEATURES` bit0 helper: fitted nonzero `motor_mask`, `kind_mask=0x0F`, `waveform_mask=0x07`, `envelope_mask=0x07`, duration 1–30 s, frequency 20–250 Hz (10 Hz grid), rate 0.5–8.0 Hz default (0.5 Hz grid), duty 20–70 %, depth 30–100 %, amplitude 10–50 % (editor 0–100 %), all through `protocol.js`. Shared by the card, customization dialog, view model and tests. |
| `js/sequence-device.js` | Pure staged upload planner/executor (`SEQ_CLEAR` → sequential acknowledged `SEQ_APPEND` batches of ≤8 steps → atomic `SEQ_COMMIT`, cancel/error handling) and device-reported sequence/playback view model (banner, live-vs-sequence state, preemption hint, disabled states including quick-pattern disconnected/uploading/preset-busy/firmware-pattern-busy/probe-failure reasons and max-amplitude INFO ceiling availability; firmware pattern active banner/live-lease wording and Stop pattern state; Random Sequence `GET_FEATURES` support/pending/unsupported gating and truthful kind 5 live-lease banner). |
| `js/sequence-editor.js` | Sequence editor DOM component: step list (add/remove/duplicate/move), per-step duration and 3-motor controls, loop mode/count, validation summary, visible Quick patterns cards with parameter descriptions (sequence semantics on older firmware, firmware PatternParams semantics when supported or locally saved, plus the tenth looping Random Sequence card with live bounds description and unsupported-firmware note), Try loop / Run one-shot actions, firmware PatternParams Customize… dialog per kind (freq A/B, rate, duty, depth, envelope shape, waveform, amplitude, phase/spread, edge/attack/sustain/decay, ramp, fitted motor mask, double tap) with live codec validation, and a dedicated Random Sequence Customize… min/max/checkbox dialog (duration 1–30 s step 1, frequency 20–250 Hz step 10, rate 0.5–10.0 Hz step 0.5, duty 5–95 % step 5, depth/amplitude 0–100 % step 5, kind/waveform/envelope masks, BEAT two-tone and GATE ≥1 Hz cross-field rules). Both dialogs share **Apply & run** (validate + save to card + immediate one-`SET_PATTERN` start through the same firmware path/confirmation/readback, closing only on confirmed activation), **Save** (validate + local card save with zero device commands, available even while disconnected/unsupported/probe-pending/busy), and Cancel/Escape discard; fallback Generate pattern prefill on older firmware, confirmation/restore, "Generate sweep" and "Generate pattern" dialogs with live previews and insert-position choice (insert/remove/undo), JSON import/export, upload progress/cancel, Play/Stop sequence and Stop pattern buttons, and truthful playing/firmware-pattern banner. |
| `js/preset-library.js` | Pure preset operations (`LIST_PRESETS`, `SAVE_PRESET`, `LOAD_PRESET`, `DELETE_PRESET`, `SET_AUTOPLAY`), protocol name validation, device-limit/autoplay/save view model, plain-language latched/operation error mapping and ACK/result distinction. Never touches browser storage. |
| `js/preset-panel.js` | Preset library & autoplay DOM component: device-derived list/refresh/empty/loading/error states, validated save form, accessible load/delete/autoplay confirmation dialog (warnings name the preset and unsaved editor edits) and global autoplay disable for a missing stored name. |
| `js/app.js` | Page bootstrap: capability/secure-context gate, user-gesture Connect/Disconnect, reads `INFO`, `GET_STATUS`, `LIST_PRESETS` and probes `GET_PATTERN` (per-session firmware-pattern feature detection; `ERR_UNKNOWN_OPCODE`/`ERR_NOT_READY` = unsupported sequence fallback) plus stateless `GET_FEATURES` bit0 (`RANDOM_PATTERN`) for Random Sequence kind 5 (older firmware/`ERR_UNKNOWN_OPCODE`/timeout/error → false with no global error or output change) into the 3-motor store, tracks active firmware patterns with `GET_PATTERN` + `STATUS` notifications, sends one `SET_PATTERN` for supported Quick patterns and kind 5 RandomParams only when bit0 was probed, and `PATTERN_OFF` from Stop pattern, refreshes state after ACK without optimistic active state, resets pattern/feature state on disconnect/reconnect, mounts the motor panels, global controls bar, sequence editor and preset panel, sends coalesced live/global updates, sequence and preset commands with confirmation/readback, clears cached presets on disconnect/reconnect, and shows mapped device errors. |

## Run locally

Web Bluetooth requires a secure context. `localhost` counts as secure, so from the repository root:

```sh
python3 -m http.server 8000 --directory web
```

Or from inside `web/`:

```sh
python -m http.server 8000
```

Open `http://localhost:8000/` in Chrome or Edge, then click **Connect** and choose the `BlueWave`
device.

Unsupported browsers (for example Firefox or Safari, which lack Web Bluetooth) and insecure
contexts (plain HTTP on a LAN address, `file://`) show a plain-language message, keep **Connect**
disabled and throw no uncaught errors. No pairing, bonding or encryption is requested in protocol
v1. The connect handler calls `navigator.bluetooth.requestDevice` synchronously from the click
gesture with `filters: [{ services: [SERVICE_UUID] }]`, discovers Command RX and Status TX, enables
Status TX notifications before commands, and handles `gattserverdisconnected`.

## Motor panels

Three reusable panels are rendered from one template for motor 1 (index 0, TDM slot 0), motor 2
(index 1, TDM slot 1) and motor 3 (index 2, TDM slot 2). The panels share the single 3-motor store
and each is labelled with its slot mapping. They lay out as a three-column row on desktop, two
columns on medium widths and a single stacked column on mobile.

- **Active-slot awareness.** After connecting, the page reads `INFO` and uses the reported
  `active_mask` (`0x01` for the single-motor bring-up profile, `0x07` for the three-motor TDM
  profile, or any other valid mask) to enable the fitted panels and disable the others. An
  unfitted panel is visibly marked **Not fitted**, explains the active mask and slot, keeps its
  last values visible but read-only, and cannot emit `SET_MOTOR`/`SET_RUN` updates (a queued
  update for an inactive slot is refused before any command is sent). Reconnecting re-reads
  `INFO`/`GET_STATUS`, so a profile change updates the panels truthfully.
- Controls: Enable / run, waveform select (Off, Sine, Triangle, Pulse 50 % square), frequency
  slider + number (Hz), amplitude slider + number (%), phase slider + number (°), and ramp/glide
  slider + number (ms). **All range sliders use `step="5"`** (5 units per thumb/arrow-key
  movement, aligned with each range's min/max); slider input/change events snap any off-grid
  value to the nearest 5-unit grid value inside the active min/max and update the paired number,
  state and command together. Paired number inputs keep `step="1"` so arbitrary 1-unit text can
  be typed, but committed values snap visibly to the same 5-unit grid (a focused draft keeps the
  typed text until change/Enter/blur) so state, number box and slider cannot desync in a browser
  (for example entering 203 Hz commits 205 Hz everywhere). Units and clamped ranges come from
  `INFO` when connected (frequency,
  ramp and amplitude ceiling) and protocol defaults before `INFO` is read. **Tactile frequency
  ceiling:** the UI exposes and sends only **20–250 Hz** (`UI_FREQ_MAX_HZ`), using
  `min(250, DeviceInfo.max_frequency_hz)` so a device reporting a lower maximum (for example
  200 Hz) narrows the controls further. The protocol/firmware range (currently up to 1000 Hz)
  is unchanged and `protocol.js` remains range-compatible; above ~250 Hz the FOSTER 643235
  only produces sound rather than tactile vibration. Direct entries clamp visibly to the active
  maximum on change/Enter (251 Hz and 1000 Hz clamp to 250 Hz), and a device-reported live value
  above the ceiling is shown clamped with a visible note in the frequency hint. Requested
  amplitude stays in the protocol's 0–100 % range; the page shows the firmware's reported
  `max_amplitude_pct` ceiling and lets the device apply it. Each panel has unique ids and
  accessible labels (`motor-1-...`, `motor-2-...`, `motor-3-...`).
- Enable / run maps to the protocol without extra wire state: enabling uses that motor's chosen
  non-off waveform, asks for the device's global `SET_RUN(1, ramp_ms)` when needed, and sends
  `SET_MOTOR` for that motor index; disabling sends `SET_MOTOR` with `waveform=Off` while
  retaining the stored frequency/amplitude/phase/ramp. The protocol has no separate per-motor run
  latch, so the panel shows the device-reported global run latch.
- Input edits are clamped before sending (out-of-range number entries clamp on change/Enter) and
  coalesced independently per motor: each motor keeps its own latest pending value, at most one
  update in flight per motor and one pending latest value, spaced by at least 50 ms (≤20
  updates/s per motor). Simultaneous edits on different motors do not block or overwrite each
  other, and no queue grows with input events.
- On connect the page reads `INFO` and `GET_STATUS` and renders the device-reported motor values
  and limits. On disconnect controls lock, device info/status clear, and the last panel values
  stay visible. Connection state and errors are single-sourced in the page header; device error
  codes are shown with the protocol name, hex code and plain-language meaning, and a rejected
  update rolls back only that motor's panel.
## Global controls and phase linking

- **Master amplitude** is a 0–100 % slider (`step="5"`) + 1-unit number box. Changes send only the
  documented `SET_GLOBAL` command (`master_amplitude_pct`, `mute`, `ramp_ms`)
  through a dedicated latest-wins coalescer (≤20 Hz, at most one in flight and
  one pending value). Per-motor stored amplitudes are never rewritten: the
  effect is purely multiplicative (`stored × master / 100`, muted to 0, then
  clamped to the device-reported `max_amplitude_pct` ceiling). The global bar
  and every fitted motor panel display the effective amplitude for the current
  master value, so restoring master to 100 % reproduces the previous levels.
  `SET_GLOBAL` is confirmed by the device RESPONSE ACK followed by a
  `GET_STATUS` readback; rejected updates roll back to the last device-confirmed
  snapshot and show the mapped protocol error.
- **Master mute** is a checkbox whose state is synced from the device-reported
  `Status.flags` mute bit; toggling sends `SET_GLOBAL` with `mute=1/0` and the
  global ramp (`20..DeviceInfo.max_ramp_ms`, default 50 ms), so the device
  applies a soft glide rather than a step. Stored per-motor targets are
  unchanged and effective values show 0 %.
- **All-stop** sends the documented `ALL_STOP` command with the global ramp and
  cancels queued live updates first. The UI shows the device-reported STOPPED /
  `run_latch=0` state after the ACK + `GET_STATUS` readback, disables all-stop
  and enables an explicit **Restart live output** control, which sends
  `SET_RUN(1, ramp_ms)`. Stored motor/global values are preserved; a new motor
  enable or sequence start is also an explicit restart per the protocol.
  All-stop is disabled while disconnected and when already latched stopped.
- **Phase linking** (shown only when at least two motors are reported fitted in
  `active_mask`; hidden and disabled on the single-motor profile) has a
  **Lock relative phase** toggle, an explicit **Unlock relative phase** button,
  relative-offset readout per fitted motor (relative to the first fitted motor,
  modulo 360°) and a single **Rotate all phases** slider (`step="5"`, 0–355°) + number dial
  (accepts 1-unit text in the same 0–355° range and snaps visibly to the 5° grid on commit;
  360° is equivalent to 0° on the device, and larger entries clamp to 355° on change/Enter). While
  locked, editing any fitted motor's phase applies the same delta modulo 360 to
  the other fitted motors, preserving offsets; editing motor 1/2/3 all follow
  the same math. Unlocking stops coupling so only the edited motor moves.
  Rotate-all applies the dial delta to every fitted motor and preserves
  offsets. Each affected motor is updated through the existing per-motor
  coalescer (independent latest-wins ≤20 Hz) as ordinary `SET_MOTOR` commands —
  no extra protocol message exists or is invented. Unfitted panels stay
  untouched.
- On disconnect all global/link controls lock while keeping the last displayed
  values; errors/status are single-sourced in the page header and global notice.
  No firmware or protocol-wire changes were needed.

## Sequence editor, upload and playback

- Steps are edited as a local document (up to `DeviceInfo.max_sequence_steps`, default 128) with
  add, remove, duplicate, move up/down and per-step `duration_ms` (1..65535) plus all three motors'
  `waveform`, `frequency_hz`, `amplitude_pct`, `phase_deg` and `ramp_ms` (protocol v1 step schema,
  clamped to reported device limits). Per-step frequency is limited to the same **20–250 Hz** UI
  tactile band (or the device-reported lower maximum): inputs show `min`/`max`, typed entries clamp
  visibly on change/Enter, and validation rejects anything above the cap before upload. Step index,
  per-step start time and sequence duration totals are shown. Editing and JSON import/export work
  while disconnected; device actions lock without a connection.
- Compact-editor deviation from `docs/03-conventions.md` §5: the live motor panel pairs sliders
  with number boxes, but each sequence step uses labelled number inputs only for its duration and
  three motors so a multi-step (up to 128-step) editor stays usable and responsive on mobile; every
  input still shows units, min/max limits and accessible labels, and values are clamped to the
  reported device limits.
- Sequence loop metadata is `loop_mode` 0 ONCE / 1 REPEAT / 2 FOREVER with `loop_count` 1..65535 for
  REPEAT and 0 otherwise. Validation follows `docs/protocol.md` §5.1/§7.3.1/§7.3.4; invalid
  sequences are rejected before any command is sent.
- Upload validates first, then sends `SEQ_CLEAR`, sequential `SEQ_APPEND` batches (≤8 steps each,
  each awaited to its RESPONSE ACK through the chunked transport) and finally `SEQ_COMMIT` with
  progress. Cancel stops before `SEQ_COMMIT` (atomic commit cannot be cancelled once sent), and a
  device error or cancel leaves the previous active sequence untouched; errors are shown with the
  protocol code/name and plain-language meaning from `errors.js`. Cancellation (and pre-commit
  failure) leaves any partially appended steps in the device's independent staging buffer until the
  next upload's opening `SEQ_CLEAR` resets it; the active table and playback are untouched. If
  `SEQ_COMMIT` itself fails or times out, the page reports that the commit result is unconfirmed and
  refreshes device status rather than claiming the old sequence is still active. After upload the
  page re-reads `GET_STATUS` rather than optimistically changing playback state.
- Play/Stop send `SEQ_START`/`SEQ_STOP` and re-read device status. The mode indicator, device
  sequence summary and "Sequence playing on the device — safe to close this page" banner are driven
  only by device-reported `Status` (responses/notifications); the preemption hint explains that live
  motor/global/run commands preempt a sequence and that a playing sequence must be stopped before
  uploading a new one.
"Generate sweep…" opens a dialog (plain `<dialog>`, keyboard/Escape accessible) that builds ordinary
  sequence steps using the existing schema — no firmware or protocol change. Inputs: per-motor
  checkboxes (selected motors sweep together; unselected motors are written `waveform=off,
  frequency_hz=0, amplitude_pct=0, phase_deg=0` with the configured ramp), waveform, linear/log
  progression, start/end Hz, total sweep duration, timing basis (step count or step duration),
  amplitude/phase/ramp, optional end hold (one extra step at the end frequency, added to the sweep
  duration), and the insert position (before any step or at the end). Defaults span 20→250 Hz. The
  live preview lists every generated step's frequency and duration, shows summary/warnings and the
  exact total; frequency and parameter inputs clamp to the reported device limits with visible
  warnings (20..`min(250, max_frequency_hz)`, amplitude 0..100 with the firmware ceiling noted,
  phase 0..360—360° normalises to 0°, ramp/step limits from `INFO`). Linear uses
  `start + (end-start)·t`; logarithmic uses `start·(end/start)^t`; endpoints are exact after
  nearest-Hz clamping/rounding (250 Hz maximum, or lower if reported by the device). Step-count timing distributes the total
  exactly (base `floor(total/count)` plus +1 ms to the earliest `total mod count` steps); step-duration
  timing uses `ceil(total/step_duration)` steps, keeps the requested duration on every step except
  the last, and puts the remaining 1..`step_duration_ms` on the last step so the total stays exact.
  Step count is clamped to 1..`max_sequence_steps` (default 128), and an active end hold reserves one
  of those slots (the sweep count clamps to `max_sequence_steps - 1`; with a 1-step device limit the
  hold is omitted with a warning). Insertion is all-or-nothing: inserting into a sequence without
  enough free slots (including a full sequence) is prevented with a plain message and nothing
  changes. After insertion, a result bar offers **Remove inserted sweep steps** and **Undo**
  (restores the previous sequence); any later sequence edit (structural, value change or loop mode)
  clears the stale result bar and undo snapshot.
- **"Generate pattern…"** opens a second accessible dialog for pattern templates that build
  ordinary protocol steps (no firmware or protocol change). The selected template controls which
  inputs are shown; all templates share per-motor checkboxes (unselected motors are written
  explicit Off/silent fields with the configured ramp), waveform (default pulse), amplitude
  (0–100 % requested, ceiling noted), phase (0–360°, 360° → 0°), ramp (20–5000 ms or reported
  device limits), and insert position (before any step or at the end; defaults to append).
  Frequency inputs clamp visibly to 20–`min(250, max_frequency_hz)` Hz, and every generated step
  is validated through `protocol.js`. Templates:
  - **Two-tone beat:** tone A (60 Hz), tone B (70 Hz), switch interval per step (100 ms) and
    total steps (20). Generates strictly alternating A/B steps (not a simultaneous mixer); the
    preview lists the timeline and shows Δf = |B−A|, switch rate and total duration.
  - **Ping / tap:** tone frequency (65 Hz), on_ms (80), off_ms (220), cycles (8). Generates one
    tone on-step plus an explicit waveform-off step per cycle; preview lists cadence and pulses.
  - **Pulse train / throb:** the same on/off gate with a shorter default off time (80 ms on,
    40 ms off, 20 cycles) for a denser throb.
  - **Heartbeat:** the same tone with a double-tap gate: tap on (60 ms), gap (80 ms),
    second tap (60 ms), rest (350 ms), 6 cycles (24 steps).
  - **Swell:** low/high frequency (65/65 Hz; equal = fixed), up/down segment times (800/800 ms),
    up/down step counts (8/8), and minimum/maximum amplitude (20/80 %). Ramp-up reaches the peak
    once and ramp-down returns to the minimum; the preview lists every step's direction,
    frequency, amplitude and duration and the summary shows the 20→80→20 % envelope.
  Step counts clamp to `min(128, DeviceInfo.max_sequence_steps)` and each template clamps
  cycles/segments to stay within that cap (including 0-off cycles and one-slot device limits).
  Inserting into a sequence without enough free slots (including a full sequence) is atomic:
  disabled with a clear message, nothing changes, and direct calls are rejected. After insertion,
  a pattern result bar offers **Remove inserted pattern steps** and **Undo**; any value, loop-mode
  or structural edit clears the stale result/undo, and inserting a sweep or pattern clears the
  other generator's result. The page notes that an uploaded, started sequence plays autonomously
  on the ESP32 and is safe after closing the page; use FOREVER loop mode for continuous patterns.
  No new protocol opcodes or firmware commands are needed. Headless Chromium render checks of the
  two-tone and swell dialogs are saved under `docs/media/68/` (`pattern-templates.png` and
  `pattern-templates-swell.png`); no hardware run is claimed.
- **Quick patterns (one-click presets)** are shown as visible cards at the top of the Sequence
  editor & playback section (no dialog needed to discover). Each card shows the preset name and a
  parameter-bearing description derived from the same config used by its one-click action, the
  **Customize…** prefill and the tests, plus **Try loop** and **Customize…** buttons:
  - **Pulse buzz** — 65 Hz Pulse continuous carrier at 50 % (500 ms single step; firmware SWELL
    depth 0, 2000 mHz).
  - **Two-tone beat** — 48/54 Hz Pulse simultaneous true beat (Δ6 Hz) on supported firmware; fallback
    alternates 48/54 Hz every 150 ms for 16 steps (2400 ms).
  - **Ping / tap** — 70 Hz Pulse crisp tick every 400 ms (25 ms burst / 375 ms off, 8 cycles = 16
    steps); firmware PING 2500 mHz single tap, attack/sustain/decay 2/20/3 ms.
  - **Chug** (retuned/renamed from Pulse train / throb) — 40 Hz Pulse gated at 250 ms period, 50 %
    duty (125 ms on / 125 ms off), edge 4 ms, 8 cycles = 16 steps; deep slow chug.
  - **Slow throb** — 55 Hz Triangle gated at 1500 mHz (≈667 ms), 35 % duty (233 ms on / 434 ms
    off), edge 8 ms, 8 cycles = 16 steps; softer lower triangle throb.
  - **Swell** — 65 Hz Pulse triangle envelope at 1200 mHz, depth 90 %, 50 % amplitude; fallback
    5→50→5 % over 416 ms up / 417 ms down (16 steps), deeper/faster breathing surge.
  - **Heartbeat** — 45 Hz Pulse double tap at 1333 mHz (750 ms period), attack/sustain/decay
    5/70/10 ms (85 ms burst), 6 cycles = 24 steps; low-frequency lub-dub.
  - **Rumble** (new) — 28 Hz Triangle continuous low-frequency carrier (firmware SWELL depth 0,
    1000 mHz); fallback single 1000 ms Triangle step at 50 % — tactile rumble distinct from Pulse
    buzz.
  - **Stutter** (new) — 90 Hz Pulse gated at 10000 mHz (100 ms period), 20 % duty (20 ms on / 80 ms
    off), edge 2 ms, 10 cycles = 20 steps — rapid stutter bursts distinct from Ping/Chug/Slow throb.

  All nine looping cards are Loop mode FOREVER / loop_count 0, 50 % requested amplitude, 20–250 Hz
  and 50 ms ramps; they are generated through the pure pattern generators, validated through
  `validateSequence`/the protocol codec and never exceed 128 steps (device limits clamp them if
  lower). Buttons are disabled with the specific reason while disconnected, waiting for
  device info/status, uploading, or another preset operation is busy. **Customize…** opens the
  existing Generate pattern dialog prefilled with that preset’s exact current parameters (template
  fields, motors, waveform, amplitude, phase, ramp) on older firmware so the user can tweak and
  insert a custom version without starting from blank; the dialog’s own template defaults remain
  unchanged. It is disabled while an upload is in progress.
  - **Max amplitude test (separate one-shot, not a loop)** appears in its own clearly marked
    **ONE-SHOT** card/section: a single 1 s Pulse 65 Hz step whose amplitude is read dynamically
    from the connected device’s reported `INFO.max_amplitude_pct` (for example 100 % on bench
    firmware, 50/20/10 % on others — never hardcoded). It is Loop mode **ONCE** / loop_count 0,
    labelled one-shot, and disabled with a clear hint when INFO/`max_amplitude_pct` is unavailable
    (its Customize… prefill is disabled in that state too). No 100 % looping shortcut exists.
    It always asks for confirmation naming the current ceiling before replacing anything:
    “Burst at bench ceiling 100% — one-shot; short test only, bench firmware/thermal
    supervision.” (For non-100 reported ceilings the warning says “device ceiling N%” so a
    production ceiling is not mislabelled as a bench ceiling.)
    Cancel/Escape leaves everything untouched. On confirm it uses the same staged upload flow
    (`SEQ_CLEAR` → acknowledged `SEQ_APPEND` → atomic `SEQ_COMMIT`), sends `SEQ_START` only after
    the commit ACK, re-reads `GET_STATUS`, shows the device-derived SEQUENCE banner while playing,
    and when the device reports the ONCE pass finished (status notification or readback) updates
    the message/banner truthfully to IDLE — the step stops automatically with no loop. Stop
    sequence can end it early. **Restore previous steps** / Undo works the same as other quick
    patterns, and failures/disconnects report that the one-shot is not confirmed running.

  Clicking **Try loop** when steps already exist or the device is playing opens an accessible
  confirmation dialog naming the pattern and explaining that the editor steps will be replaced,
  uploaded and started FOREVER (and that a playing sequence will be stopped first because
  `SEQ_COMMIT` is rejected in SEQUENCE mode). Cancel/Escape leaves the editor, device state and
  commands untouched. On confirm the editor is immediately replaced with the validated preset
  steps, Loop mode FOREVER and loop count 0, and the existing staged upload flow runs
  (`SEQ_CLEAR` → acknowledged `SEQ_APPEND` batches → atomic `SEQ_COMMIT`); only after the commit
  ACK resolves does the app send `SEQ_START`, then re-reads `GET_STATUS`. The playing banner and
  status stay device-derived; cancel, validation failure, pre-commit failure, commit failure,
  `SEQ_START` failure or a disconnect mid-flow stop the remaining commands, surface the error in
  plain language (with the protocol code/code-name when present) and never claim the loop is
  running. After a replacement, a **Restore previous steps** button in the quick-pattern result bar
  restores the exact prior editor sequence (steps and loop mode/count, even after later manual
  edits) as a local edit only — the device's active sequence is not changed; retry is available
  once the device is connected/idle again. Existing Generate sweep/Generate pattern/JSON/preset and
  global controls continue to work unchanged.
- **Firmware pattern quick patterns (issue #76/#78, firmware #73+).** On connect the app sends
  `GET_PATTERN` once to feature-detect the additive firmware pattern primitives. An `OK` response
  with `PatternStatus` marks the session supported; older firmware returning
  `ERR_UNKNOWN_OPCODE` (or `ERR_NOT_READY`, a build without the extension) marks it unsupported and
  keeps the sequence-upload Quick pattern path completely unchanged. The probe is cached per
  session and reset on disconnect/reconnect; no `SET_PATTERN` or `PATTERN_OFF` is ever sent to
  unsupported firmware. Other probe failures surface the mapped error/status plainly and disable
  firmware Quick patterns without claiming a pattern is running (Max amplitude test stays an
  independent ONCE sequence when INFO reports its ceiling).
  - On supported firmware, **Try loop** on the nine looping presets (not Max amplitude test) sends
    **one `SET_PATTERN`** through the existing codec/transport — no `SEQ_CLEAR`/`SEQ_APPEND`/
    `SEQ_COMMIT`/`SEQ_START` and no upload progress. The normalized `PatternParams` derive from the
    same `quick-patterns.js` configs: Pulse buzz → SWELL depth 0 continuous carrier (65 Hz Pulse,
    2000 mHz); Two-tone beat → BEAT simultaneous 48/54 Hz Pulse (true beat Δ6 Hz); Ping / tap →
    PING single tap 70 Hz, 2500 mHz (400 ms), attack/sustain/decay 2/20/3 ms; Chug → GATE 40 Hz
    Pulse, 4000 mHz (250 ms), duty 50 %, edge 4 ms; Slow throb → GATE 55 Hz Triangle, 1500 mHz
    (≈667 ms), duty 35 %, edge 8 ms; Swell → SWELL 65 Hz Pulse triangle 1200 mHz (≈833 ms), depth
    90 % (5→50→5 % at 50 %); Heartbeat → PING 45 Hz Pulse double tap 1333 mHz (750 ms),
    attack/sustain/decay 5/70/10 ms; Rumble → SWELL depth 0 28 Hz Triangle 1000 mHz; Stutter →
    GATE 90 Hz Pulse 10000 mHz (100 ms), duty 20 %, edge 2 ms. All use the fitted `active_mask`
    motor mask, phase 0°, spread 0°, 50 % amplitude, 50 ms ramp and are validated through the
    codec's `normalizePatternParams` before sending. After the ACK the page reads `GET_PATTERN` and
    `GET_STATUS`; only those device readbacks drive active state, the banner and Stop pattern
    enabled state — there is no optimistic activation.
  - While a firmware pattern is active, `Status.mode` is `LIVE` and the banner says “Firmware pattern
    active — runs while connected (live lease); Stop pattern sends PATTERN_OFF” (never the sequence
    “safe to close this page” wording, because disconnect/lease expiry silences the pattern).
    **Stop pattern** sends `PATTERN_OFF` with the active pattern's `ramp_ms` (minimum 20 ms), then
    re-reads `GET_PATTERN` + `GET_STATUS`. LED/status notifications drive the same truthful state:
    a non-LIVE `STATUS` immediately clears an active pattern banner, and a LIVE notification while a
    pattern is active triggers a coalesced `GET_PATTERN` refresh (e.g. after live-command
    preemption). The existing heartbeat keeps running and commands refresh the live lease. Clicking
    Try loop while a sequence is playing opens the confirmation dialog explaining that `SET_PATTERN`
    preempts the sequence (no `SEQ_STOP`/upload); confirming sends only `SET_PATTERN` + readbacks and
    leaves the sequence table and editor steps untouched. Disconnect/reconnect resets pattern state
    and support to unknown, probes again, and never resumes a pattern; the editor steps and preset
    state stay untouched. Rejections, `ERR_OUT_OF_RANGE`, verification failures, timeouts and
    disconnects surface the mapped error/plain status and never claim the pattern is running.
  - **Customize…** on a supported looping card opens a compact `<dialog>` editing the applicable
    firmware `PatternParams` fields for that kind, prefilled from the preset config (or the card's
    last saved edit): carriers A/B (BEAT), waveform, amplitude, phase/spread, ramp, rate mHz with
    period summary, GATE duty/edge, PING attack/sustain/decay/double-tap, SWELL shape/depth, and the
    fitted motor mask. Inputs show protocol/device bounds and live validation through the codec;
    invalid values (equal BEAT tones, PING burst longer than its period/half-period, unfitted motor
    bits, out-of-range values) disable both Apply & run and Save with a plain message.
    - **Apply & run** (primary) validates, saves the normalized params to that card in page state,
      then immediately starts the pattern through the same firmware path as Try loop: one
      `SET_PATTERN`, fitted mask, preemption confirmation when a sequence is playing, ACK →
      `GET_PATTERN` → `GET_STATUS`-gated active banner. The dialog closes only after confirmed
      activation; validation, transport, rejection or verification failure leave the dialog open
      with a plain error, the saved config is never shown as running, and no optimistic banner or
      active state is set. If a sequence preemption confirmation is cancelled, no command is sent
      and the dialog stays open.
    - **Save** (secondary) validates and saves the edited `PatternParams` to the card with **zero
      device commands** (no `SET_PATTERN`, upload, stop or pattern change), closes the dialog,
      updates the card description and is used by the next Try loop/Apply & run. It stays enabled
      for local config editing while disconnected, on unsupported firmware, while the support probe
      is pending, or while a pattern command is busy (using the UI 20–250 Hz defaults when no
      device INFO range is available); Apply & run is disabled in those states with a hint.
    - **Cancel/Escape** (and Close) discards edits with no config change and no device commands.
      If a pattern is already active, saving alone keeps it running unchanged until Try loop,
      Apply & run or Stop pattern.
    Unsupported firmware keeps the existing Generate pattern Customize dialog/prefill; Max
    amplitude test also keeps that ONCE sequence path.
    No firmware or protocol-wire changes were made; hardware pattern trial is pending a bench
    reflash with a #73+ firmware build.
- **Random Sequence (firmware kind 5, issue #87).** A tenth looping Quick pattern card appears
  alongside the nine looping presets (Max amplitude test stays a separate one-shot). On connect
  the app sends stateless `GET_FEATURES` (`0x17`) alongside `GET_PATTERN` and caches whether bit 0
  (`RANDOM_PATTERN`) is set per session; `ERR_UNKNOWN_OPCODE`, bit clear, timeout or any probe
  error means unsupported, never changes output/state and never raises a global error. Random
  Sequence also requires the shared `GET_PATTERN` support probe to have completed successfully
  (so active banner/Stop state can never be gated off while kind 5 is running). Older
  firmware keeps the card visible with **Try loop** disabled and the note “Random Sequence requires
  updated firmware”; there is no sequence-upload fallback for this card and the other nine quick
  patterns are untouched. Defaults are `kind=5`, fitted nonzero `motor_mask` from `active_mask`,
  `kind_mask=0x0F`, `waveform_mask=0x07`, `envelope_mask=0x07`, duration 1–30 s, frequency
  20–250 Hz (10 Hz grid, units 2..25), modulation rate 0.5–8.0 Hz (0.5 Hz grid, units 1..16),
  duty 20–70 % (5 % step), depth 30–100 % (5 % step), amplitude 10–50 % (5 % step) and zero
  reserved bytes — encoded/validated through `protocol.js` as 26-byte `RandomParams`. The card
  description summarizes the current bounds and updates after saving edits. When connected and
  supported, **Try loop** sends exactly one `SET_PATTERN` kind 5 (no `SEQ_CLEAR`/`SEQ_APPEND`/
  `SEQ_COMMIT`/`SEQ_START`), asks to confirm preempting a playing sequence, leaves editor steps
  untouched and gates active state/banner on the ACK + `GET_PATTERN` + `GET_STATUS` readbacks.
  **Stop pattern** sends `PATTERN_OFF` with the active pattern’s ramp; the live-lease banner says
  “Firmware pattern active — Random Sequence (live lease); Stop pattern sends `PATTERN_OFF`” and
  never claims the page is safe to close. Non-LIVE `STATUS` notifications clear the banner,
  `GET_PATTERN` kind 5 status re-syncs active state/params, another quick pattern/Apply preempts
  it, and disconnect/reconnect clears state and re-probes features without resuming.
  **Customize…** opens the Random Sequence min/max dialog (duration step 1, frequency step 10,
  rate step 0.5, duty/depth/amplitude step 5; duration 1–30, frequency 20–250, rate 0.5–10.0,
  duty 5–95, depth/amplitude 0–100; kind/waveform/swell-envelope mask checkboxes) prefilled with
  the card’s saved bounds. Validation matches the codec: nonzero masks, on-grid values, min ≤ max,
  BEAT requires at least two distinct 10 Hz tones (max ≥ min + 1), and GATE requires a rate ≥ 1 Hz
  available (rate max ≥ 1.0 Hz); invalid values disable Apply & run and Save with a clear message.
  **Save** validates and stores bounds locally with zero device commands and updates the card
  description/prefill; **Apply & run** validates, saves and sends one `SET_PATTERN` kind 5
  immediately (confirmation if playing, closes only on confirmed activation, errors stay truthful
  in the open dialog) and is disabled with a hint while disconnected, unsupported, feature-probe
  pending or busy; Cancel/Escape discards edits. No firmware, protocol or docs changes were
  needed; hardware trial of kind 5 remains pending on a bench reflash.

- JSON files are downloaded/uploaded in the browser only (no server). The export document is:
  `{ "format": "bluewave-sequence", "version": 1, "loop_mode": <0|1|2>, "loop_count": <int>, "steps": [ { "duration_ms": <int>, "motors": [ { "waveform": <0..3>, "frequency_hz": <int>, "amplitude_pct": <int>, "phase_deg": <int>, "ramp_ms": <int> }, ×3 ] } ] }`.
  Import requires exactly that schema, validates limits against the connected device `INFO` (or
  protocol defaults) capped to the 20–250 Hz UI tactile ceiling, canonicalises protocol
  normalisation (e.g. phase 360 → 0, ramp <20 → 20) and rejects extra/missing fields with a plain
  error without changing the current editor sequence. Imported values above 250 Hz (for example
  251 or 1000 Hz) are rejected deterministically with a clear field/value/ceiling message and are
  never placed in the editor or uploaded. Protocol v1 cannot read sequence or preset step values
  back from the device, so this page never downloads device step frequencies; preset
  load/autoplay only reports device status, while live motor values reported above 250 Hz are
  clamped in the panel with a visible note. Uploads and exports revalidate against the UI cap, so
  no out-of-band >250 Hz sequence can be sent from the page.

## Preset library and autoplay

- **Device storage only.** The preset list is read from the device with `LIST_PRESETS` after every
  connect and on every Refresh; nothing is read from or written to `localStorage`/`sessionStorage`.
  Disconnect clears the cached list and reconnect starts with an empty list until the device replies,
  so a stale list is never rendered.
- **Save.** The name field validates protocol §7.4 rules (1..`DeviceInfo.max_preset_name_len`, default
  24, printable ASCII `0x20..0x7E`, case-sensitive, no NUL, never trimmed). `SAVE_PRESET` is disabled
  with a visible reason when disconnected, while another upload/preset operation is busy, or when
  the device reports no committed active sequence (save stores the device's active sequence, not local
  editor edits — upload first). Full storage is explained before sending and device errors such as
  `ERR_STORAGE_FULL`/`ERR_STORAGE_IO` are shown with code and plain language. The list is refreshed
  from the device only after the `SAVE_PRESET` ACK and is never updated optimistically; the name field
  clears only after a confirmed readback returns the saved preset.
- **Load, delete and autoplay confirmations.** Load always opens an accessible `<dialog>` showing the
  preset name, current device step count and that playback does not start; when the local editor has
  unsaved edits the dialog warns explicitly. Delete names the preset and warns when it is the autoplay
  preset (the device disables autoplay when it is deleted). Enabling autoplay warns that the named
  preset will start by itself at the next power-up with no web app or Bluetooth connection; disabling
  warns that boot will become silent. Cancel/Escape and the buttons are keyboard/touch accessible;
  no command is sent until confirmed.
- **ACK/readback truthfulness.** Load, delete and autoplay wait for the device RESPONSE, then re-read
  `LIST_PRESETS`/`GET_STATUS` before updating list/flags/status. A disconnect or timeout during save,
  load, delete or autoplay clears the list, shows an explicit interrupted/unconfirmed error and never
  claims the mutation succeeded. `LOAD_PRESET` refreshes status (active step count/loop), keeps the
  local editor steps unchanged because protocol v1 cannot read preset steps back, and marks the
  editor as differing from the device table; `LOAD_PRESET` stays disabled while a sequence is playing.
- **Device error/corruption states.** Latched `Status.error_code` values (`ERR_PRESET_INVALID` 0x0C
  for corrupt/wrong-version/CRC/invalid autoplay blob, `ERR_PRESET_NOT_FOUND` 0x0B for a missing
  autoplay/load/delete name, `ERR_STORAGE_IO`, etc.) are rendered in plain language in the preset card
  alongside the device list, without breaking the page; a missing autoplay preset is called out and
  can still be disabled. Operation/list errors carry the protocol code/name and context.
- Styling is plain CSS, responsive down to narrow mobile widths, with light/dark support and visible
  focus states. No firmware or protocol-wire changes were needed; `protocol.js`'s `validatePresetName`
  helper wraps the existing §7.4 validation for UI/tests.

## Deploy to GitHub Pages

The live site is `https://alexmi256.github.io/BlueWave/`, served from the `web/` directory unchanged
by [`.github/workflows/pages.yml`](../.github/workflows/pages.yml). The workflow runs on every push
to `main` and on manual `workflow_dispatch`; it checks out the repository, runs
`actions/configure-pages`, uploads `web/` with `actions/upload-pages-artifact`
(`path: web/`), and deploys with `actions/deploy-pages` into the `github-pages` environment. There is
no install, build, or bundle step and no secrets are stored or used.

Permissions are least-privilege (`contents: read`, `pages: write`, `id-token: write`) and the
`pages` concurrency group uses `cancel-in-progress: false` so an in-flight deployment is never
cancelled.

### Required one-time repository settings

- **Settings → Pages → Build and deployment → Source:** `GitHub Actions` (the Pages API reports
  `"build_type": "workflow"` for `GET /repos/alexmi256/BlueWave/pages`).
- **Settings → Pages:** the custom domain and HTTPS enforcement stay at the defaults
  (`https_enforced: true`, no custom domain).
- **Settings → Environments → `github-pages`:** the deployment branch policy is a custom branch
  policy allowing only `main`; `actions/deploy-pages` in the workflow above is the sole deploy path.
  The workflow requests `id-token: write` only for that OIDC-authenticated deployment. No required
  reviewers are configured, so a push to `main` deploys without manual approval (add a reviewer or
  wait timer in this environment if approval is ever wanted).
- **Repository homepage:** set to `https://alexmi256.github.io/BlueWave/`.
- No repository secrets, variables, or tokens are required.

To redeploy without a new commit, open **Actions → Deploy Pages → Run workflow** on `main` (or run
`gh workflow run pages.yml --ref main`). The run's deploy step exposes the page URL, and the site
can be checked anonymously with:

```sh
curl -s -o /dev/null -w '%{http_code}\n' https://alexmi256.github.io/BlueWave/
```

## Transport behaviour

- Outgoing frames from `protocol.js` are split into offset-prefixed chunks of at most 20 bytes
  (≤18 data bytes) and written sequentially with ATT Write With Response so each chunk is
  acknowledged before the next.
- A failed chunk write is retried at the same offset (the device ignores an exact duplicate chunk)
  up to a bounded attempt count. A missing response times out and retries the whole frame only for
  the idempotent commands listed in `protocol.md`; `SEQ_APPEND` is not blindly retried (resync with
  `SEQ_STATUS` first). A bounded FIFO serializes commands and rejects overflow.
- Incoming Status TX notifications are reassembled with `ChunkAssembler`; responses are matched by
  `seq`, STATUS notifications update the page state, and duplicate/out-of-order/corrupt chunks
  surface typed protocol error codes without throwing uncaught exceptions.
- Heartbeat cadence comes from the reported lease timeout: `min(1000 ms, floor(lease / 3))`, so the
  default 3000 ms lease pings every 1000 ms. A heartbeat tick is skipped while another command is in
  flight and rescheduled after it completes. Disconnect aborts active/queued commands, stops the
  heartbeat and clears timers.
- The page notes that live output stops shortly after a disconnect and that only an explicitly
  STARTed sequence keeps playing on the device.

## Tests

All web tests use Node's built-in test runner and no npm dependencies (Node >= 22):

```sh
node --test tests/web/
```

`tests/web/slider-step.test.mjs` checks the 5-unit slider step contract: every static
`<input type="range">` in `web/index.html` has `step="5"` with 5-divisible bounds/defaults and
paired number inputs keep `step="1"`; dynamic motor-panel and global-bar renders set slider
step 5 and number step 1 for every range (including after device limits change); simulated
slider events on the grid and off-grid snap to the nearest 5-unit value inside min/max and update
paired numbers, state and commands at range edges; the rotate-all dial is 0–355° on both controls
(355° accepted, 359 clamps) with 5° slider movement; and number entries snap visibly to the
same 5-unit grid on commit so browser state, number box and slider stay synced (focused drafts
wait for change). `tests/web/protocol.test.mjs` covers the protocol codec and hex fixtures. `tests/web/ble.test.mjs`
covers the pure transport boundary with a mock characteristic and manual timers: chunking, ACK
ordering/retries, write and response timeouts, frame retries, `SEQ_APPEND` non-retry, notification
reassembly, bounded queue, heartbeat cadence/skip/stop, disconnect, environment gating, the connect
flow with a fake navigator, the page-state store and the `initApp` bootstrap path (click gating,
`INFO`/`GET_STATUS`, notifications, error rendering, motor-state preservation and heartbeat when
`INFO` fails). `tests/web/motor-panel.test.mjs` covers panel limits/clamping, `SET_MOTOR`/`SET_RUN`
mapping, 3-motor index binding, view-model disabled/preserved states, plain-language error
mapping, per-motor coalescing (latest-wins, ≤20 Hz, single in-flight, independent slots, cancel),
encoded live update frames, and template mounting/control event wiring with the minimal fake-DOM
helper in `tests/web/fake-dom.mjs`. `tests/web/motor-panels.test.mjs` covers the three-panel mount
(unique ids/labels/slot mapping), `active_mask` `0b001`/`0b111` fitted/Not fitted disabling and
read-only guards, 3-motor ≤20 Hz independent coalescing, per-motor `SET_MOTOR` targeting and the
`initApp` reconnect mask-change/error/rollback flow. `tests/web/ble.test.mjs` also exercises the mounted panel
through `initApp` (waveform enable sends `SET_MOTOR` + `SET_RUN`, failed updates roll back to the
last device-confirmed motor values with a plain-language error, and disconnect clears errors).
`tests/web/sequence.test.mjs` covers sequence limits/clamping, step add/remove/duplicate/reorder,
duration totals, loop validation, strict JSON export/import round-trip and schema rejection,
upload ordering/ACK sequencing/cancel/error paths with active-table preservation, device-reported
live/sequence/stopped/idle view states, banner truthfulness, preemption hints, disabled offline
and upload states, and mounted editor DOM interactions (including JSON import/export and
upload/play/stop callbacks) using the fake-DOM sequence template. It also drives `initApp` end to
end over a fake GATT responder for upload/play/stop, disconnect/reconnect resync, cancel during a
delayed append, commit-stage and append errors, and disconnect during an upload.
`tests/web/sweep.test.mjs` covers the pure sweep generator (linear/log formulas and rounding,
endpoint/boundary clamping, exact step count/total duration and remainder rules, hold, per-motor
selection, malformed config errors, 128-step cap, insertion/removal without mutation), validates
generated steps through the protocol codec and upload planner, and mounts the dialog DOM to test
defaults, live preview, custom inputs, insert at chosen index, full-sequence refusal, removal/undo,
timing-basis switching, upload lock and invalid-input messages.
`tests/web/preset.test.mjs` covers preset limits and name validation, protocol-only preset command
ops, `LIST_PRESETS` normalization/parser errors, device-derived view model disabling and plain-language
latched/operation errors, confirmation dialog logic (load/delete/autoplay/unsaved edits/cancel),
mounted panel DOM (device list rendering, validation, save clear-on-success, refresh, disconnect
clearing, corruption/missing states), and `initApp` end-to-end over a fake GATT responder for connect
readback, save ACK+LIST+status ordering, save failure, interrupted save/load disconnect, corrupt and
missing load errors, delete/autoplay ACK+readback, reconnect with no stale list, refresh failure and
boot corruption states.
`tests/web/global.test.mjs` covers master scaling/effective values with ceiling+mute, global state
normalisation and documented command payloads, phase-link delta/wrap/offset preserving math, unlock,
rotate-all, single/two-motor mask disabling, the ≤20 Hz latest-wins global coalescer, global bar DOM
rendering/events, linked motor-panel phase edits, and `initApp` end-to-end over a fake GATT responder
for `SET_GLOBAL`/`GET_STATUS`/`ALL_STOP`/`SET_RUN`/`SET_MOTOR` ordering, mute, all-stop latch and
explicit restart, linked/unlocked/rotate-all phase commands, error rollback, reconnect single-motor
profile and no documented-protocol violations.
`tests/web/pattern.test.mjs` covers every pattern template's pure math (two-tone exact A/B
alternation, Δf/switch rate, odd lengths and cycles alias; ping/pulse-train on/off cadence,
heartbeat double-tap on/gap/on/rest cadence and gaps; explicit off motor fields, zero-off and
128/one-slot caps; swell amplitude envelope, optional
frequency glide, segment duration distribution, amplitude swap/clamps), frequency/parameter/clamp
warnings, protocol codec/JSON round-trips, atomic 128-step/max_steps insertion and removal
bounds, and mounted dialog DOM interactions (defaults, template switching, preview summaries and
lists, custom per-motor insertion, visible >250 Hz clamping, full/near-full overflow prevention,
cancel/close, remove/undo and stale-undo clearing, invalid input and upload locking).
`tests/web/quick-patterns.test.mjs` covers all nine looping pure preset configs plus the separate
max-amplitude one-shot (step counts/durations/frequencies/waveforms/amplitudes/ramps/FOREVER vs
ONCE/loop_count 0), distinct retuned signatures (Two-tone 48/54 Hz Δ6 Hz, Ping 70 Hz 25/375 ms,
Chug 40 Hz 125/125 ms, Slow throb 55 Hz Triangle 233/434 ms, Swell 5→50→5 % 833 ms, Heartbeat
45 Hz 85/290/85/290 ms, Rumble 28 Hz Triangle 1 s, Stutter 90 Hz 20/80 ms), protocol-codec
encode/decode and `validateSequence` fallback validation, device-limit clamping and unknown-id
errors; max-amplitude amplitude following `INFO.max_amplitude_pct` for 10/50/100 and disabling with
a hint when INFO/ceiling is unavailable; single-source descriptions and exact Customize… prefill
round-trips for every preset through the pure generator; mounted Quick pattern card rendering
(nine looping cards and separate one-shot section)/dynamic description and ceiling
updates/accessible labels/Customize and disabled hints for disconnected/uploading/preset-busy/
missing-ceiling states; confirmation dialogs when replacing steps or a playing sequence (and
always for the max-amplitude burst, naming the current ceiling) with cancel/Escape no-ops;
immediate no-dialog start for an empty idle looping editor; max-amplitude one-shot
upload→commit→`SEQ_START`→status ordering, ONCE auto-end status notification updating banner/
message truthfully, early Stop, Restore/Undo; Customize… opening Generate pattern with exact
values and inserting custom steps; and `initApp` end-to-end over a fake GATT responder for
quick-loop start/Stop, replacing a playing sequence (stop → status → upload → commit → start →
status), pre-commit/commit/`SEQ_START` failures (including one-shot wording) with truthful errors
and retry, cancel mid-upload, and disconnect mid-upload leaving no commit/start and allowing
reconnect+retry.
`tests/web/firmware-patterns.test.mjs` covers `GET_PATTERN` feature detection (`OK` vs
`ERR_UNKNOWN_OPCODE`/`ERR_NOT_READY` sequence fallback), all nine quick-preset `PatternParams`
mappings through the codec/validator with fitted `active_mask` and distinct signatures, one-
`SET_PATTERN` app flows with no sequence upload, `PATTERN_OFF` Stop pattern, GET_PATTERN/STATUS-
derived banner/stop truthfulness, preemption confirmation, rejection/timeout/disconnect/probe-
failure errors, heartbeat continuation, reconnect reset, Max amplitude test remaining an ONCE
sequence, the firmware Customize dialog per-kind prefill/validation/fallback, Save zero-command
local persistence (including disconnected/unsupported/probe-pending/busy) with active pattern
untouched and Cancel/Escape discard, button gating, Apply & run saving + one-`SET_PATTERN` start
with confirmation and ACK-gated dialog close/truthful failure, and the app-level Apply & run
acceptance/rejection flows.
`tests/web/index.js` is the directory entry point Node resolves for the test command.
`tests/web/random-sequence.test.mjs` covers Random Sequence (kind 5): exact default 26-byte
`RandomParams` layout/grid/masks/reserved zeros and description, fitted `active_mask` resolution
and invalid mask/range/grid/min>max/BEAT/GATE rejections, `GET_FEATURES` bit0 parsing and
supported/unsupported/bit-clear/error/timeout probe outcomes, view-model gating and truthful
live-lease kind 5 banner/status (without sequence “safe to close” wording), card unsupported note
with zero commands and no sequence fallback, Try loop one-request default/edited params and
preemption confirmation/cancel, Customize dialog defaults/prefill, every min/max/grid/mask and
BEAT/GATE cross-field validation, Save zero-command persistence + description/prefill update and
Try loop using saved bounds, Cancel/Escape discard, Apply & run rejection staying truthful and
disabled disconnected/unsupported/pending/busy states, `index.html` min/max/step attributes, and
`initApp` end-to-end over a fake GATT responder for `GET_FEATURES` + `GET_PATTERN` probing, one
`SET_PATTERN` kind 5 with no sequence commands, `PATTERN_OFF` Stop, Customize Apply & run,
preemption, STATUS notification sync, reconnect clear/re-probe, `GET_PATTERN` failure/pending
blocking Random Sequence even when `GET_FEATURES` reports supported, and another Quick pattern
preempting an active kind 5 pattern and replacing its banner; the existing nine quick
patterns and Max amplitude one-shot remain unchanged.
