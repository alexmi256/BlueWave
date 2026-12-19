# W5 — three motor panels and active-slot awareness

## Browser-rendered evidence (mock GATT, 2026-12-19)

- `motor-panels-desktop.png`: real screenshot of the static `web/` page served locally and
  rendered in headless Chromium 159 at 1280 px width after connecting to a mock BlueWave GATT
  responder reporting `active_mask=0x07`. All three panels are enabled with distinct per-motor
  values (motor 1 sine 220 Hz / 7 %, motor 2 triangle 330 Hz / 6 %, motor 3 pulse 440 Hz / 5 %)
  and the slot mapping labels (motor 1 = TDM slot 0, motor 2 = TDM slot 1, motor 3 = TDM slot 2).
- `motor-panels-mobile.png`: same three-motor mock state at 390 px width; the panels stack in one
  column with the W4 controls and state/error affordances intact.
- `single-motor-profile-desktop.png`: same page and mock responder reporting `active_mask=0x01`;
  motor 1 is enabled and panels 2 and 3 are disabled with the visible **Not fitted** badge and
  state text while retaining their read-only values.
- The same headless Chromium CDP run connected, read `INFO`/`GET_STATUS`/`LIST_PRESETS`,
  reported device values and masks truthfully, made no external network requests, and produced no
  console or page errors. No firmware or protocol changes were needed.

## Pending hardware verification (owner/orchestrator)

These are browser/mock results, not bench measurements on the motors.

- **Single-motor profile (`0b001`)** on the current board (normal `std_bringup` firmware,
  autoplay disabled, advertising `BlueWave`): connect from the HTTPS Pages app, confirm the
  Device information card reports `Motors 1 (active_mask 0x01)` and panels 2 and 3 show **Not
  fitted** and are disabled. Toggle enable and one slider on panel 1; confirm `SET_MOTOR` for
  motor 1 / slot 0 only and no command targets slots 1 or 2. Disconnect and reconnect; confirm the
  panels re-read `INFO`/`GET_STATUS` and stay truthful.
- **Three-motor TDM build (`0b111`)** after wiring the three MAX98357A breakouts and three
  FOSTER 643235 motors per `docs/05-hardware.md` §3 and flashing
  `BW_I2S_PROFILE=tdm8_16`: start at the documented minimum amplitude, one motor at a time, with
  a current-limited supply. Confirm all three panels are enabled and the details card reports
  `Motors 1, 2, 3 (active_mask 0x07)`.
- **Independent output and mapping:** set distinct waveform/frequency/amplitude on each panel and
  confirm simultaneous independent output; then mute/zero each motor in turn (panel waveform Off
  or amplitude 0) and confirm only that motor's slot/output goes silent, proving the panel-to-motor
  mapping (motor 1 = slot 0, motor 2 = slot 1, motor 3 = slot 2). Record build commit, wiring,
  instrument, raw observation and date in the issue comment and add any real bench media here.
- **Rapid simultaneous drags:** drag sliders on all three panels together and confirm each motor
  follows its own latest value without cross-affect; live updates stay per-motor latest-wins at
  ≤20 Hz per motor.
