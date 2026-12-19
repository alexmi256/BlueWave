# W6 (#24) — Global controls and phase-relative linking

## What is implemented

- **Global controls bar:** master amplitude (0–100 % slider + number), master mute checkbox with
  soft ramp/mute status, global ramp (`20..DeviceInfo.max_ramp_ms`), all-stop button and explicit
  **Restart live output** button. Master amplitude/mute use only the documented `SET_GLOBAL`
  command; all-stop uses `ALL_STOP`; restart uses `SET_RUN(1, ramp_ms)`. All-stop cancels queued
  live updates, latches the device STOPPED per protocol, and restart is only enabled after the
  refreshed status reports stopped/run-latch-off.
- **Effective values:** every fitted motor panel and the global bar show the multiplicative
  effective amplitude (`stored × master / 100`, 0 when muted, then clamped to the reported
  `max_amplitude_pct` ceiling). Changing master never mutates stored per-motor targets; restoring
  100 % reproduces prior levels.
- **Phase linking:** **Lock relative phase** toggle, explicit **Unlock relative phase** button,
  relative-offset readout for fitted motors (relative to the first fitted motor, modulo 360°) and a
  single **Rotate all phases** dial. While locked, editing any fitted motor's phase applies the same
  delta modulo 360 to the other fitted motors, preserving offsets. Unlock stops coupling. Every
  changed motor is sent as an ordinary per-motor `SET_MOTOR` through the existing ≤20 Hz
  latest-wins per-motor coalescer. With fewer than two fitted motors (`active_mask` popcount < 2),
  the phase-linking section is hidden and its controls (including rotate-all) are disabled.
- **Confirmation/errors:** `SET_GLOBAL` waits for the device RESPONSE ACK and then reads
  `GET_STATUS`; rejected updates roll back to the last device-confirmed values and show the mapped
  protocol error. Disconnect locks controls, clears status/errors, preserves last displayed values,
  and reconnect resyncs from `INFO`/`GET_STATUS`.
- No protocol or firmware change was needed: all commands used already exist in `docs/protocol.md`
  (`SET_GLOBAL` 0x12, `ALL_STOP` 0x13, `SET_RUN` 0x11, `SET_MOTOR` 0x10, `GET_STATUS` 0x03).

## Browser-rendered evidence (headless Chromium, mock GATT, 2026-12-19)

- `global-controls-desktop.png` (1280 px viewport): the static `web/` page rendered in headless
  Chromium connected to a local in-page mock GATT responder reporting `active_mask=0x07` and three
  motors (stored amplitudes 8 / 6 / 4 %, phases 10 / 100 / 190°). The mock answered only documented
  v1 commands (`INFO`, `GET_STATUS`, `PING`, `LIST_PRESETS`, `SET_MOTOR`, `SET_GLOBAL`, `ALL_STOP`,
  `SET_RUN`). The page has driven master amplitude to 60 %, locked relative phase and rotated the
  dial by 40°, showing **4.8 / 3.6 / 2.4 %** effective values while each panel still stores 8 / 6 /
  4 %, and offsets **+90° / +180°** preserved after the rotation.
- `global-controls-mobile.png` (390 px wide): the same mock-connected state in the single-column
  mobile layout, showing the controls stack without horizontal overflow.
- A headless Chromium CDP smoke run reloaded the mock page, confirmed connected state, effective
  values, phase-lock status, zero horizontal overflow at narrow width, and **0 console/page
  errors**. No external network requests were made. These are browser/mock results, not hardware
  bench results.

## Automated coverage (Node, no npm dependencies)

`node --test tests/web/` → **167 tests passing** (151 existing + 16 new in
`tests/web/global.test.mjs`). New coverage includes master scaling/effective display/ceiling+mute
interaction without mutating stored targets, global state normalisation/status mapping, documented
command payload round-trips, phase-link delta/wrap/offset-preserving math, unlock, rotate-all,
single-motor/two-motor mask handling, ≤20 Hz latest-wins global coalescing, global-bar DOM
rendering/events, linked motor-panel phase edits, and `initApp` end-to-end over a mock GATT
responder for connect, master readback/restore, mute, all-stop latch/restart, linked/unlocked/
rotate-all phase commands, global error rollback, disconnect and single-motor reconnect, plus
stop-epoch suppression of stale `SET_RUN(1)` after `ALL_STOP`, notice clearing on restart/status
changes, and rejected/disconnected all-stop/restart failure paths.

## Pending hardware verification (owner/orchestrator; not run by implementer)

The bench currently has one motor wired (`std_bringup`, `active_mask=0x01`); the ≥2-motor tests
below require the three-motor harness and are **not** claimed as verified. Record build commit,
wiring, instrument/observation and date in the issue comment and add real media here when run.

1. **Master amplification + readback restore (three-motor TDM build):** set distinct stored
   per-motor amplitudes, read `GET_STATUS`; lower master amplitude and read `GET_STATUS` again to
   confirm per-motor `motors[].amplitude_pct` values are unchanged and the felt output scales; restore
   master to 100 % and confirm the prior levels return. Confirm `SET_GLOBAL` ACK followed by status
   readback in a BLE capture/app log.
2. **Mute:** toggle master mute and observe a soft ramp to silence (no click); verify status
   `flags` mute bit and `master_amplitude_pct`; unmute and confirm prior per-motor levels return.
3. **All-stop latch + explicit restart:** with all three motors active (low amplitude first), press
   All-stop and observe the soft ramp to silence; verify status `mode=STOPPED`, `run_latch=0`,
   stored targets preserved, all-stop disabled/restart enabled; verify editing a motor while stopped
   stays silent and **Restart live output** (`SET_RUN(1)`) soft-starts again. Also verify starting a
   sequence is an explicit restart per protocol.
4. **Phase linking with ≥2 motors:** lock relative phase, change motor 1/2/3 phase and observe the
   other fitted motors rotate by the same delta while relative offsets stay constant; unlock and
   confirm only the edited motor moves; use **Rotate all phases** and verify all fitted phases move
   by the dial delta with offsets preserved.
5. **Single-motor profile:** with `active_mask=0x01`, connect and confirm the phase-linking section
   is hidden/disabled and rotate-all/lock cannot send commands, while master amplitude/mute and
   all-stop still work.
