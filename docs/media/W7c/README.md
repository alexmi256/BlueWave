# W7c — sweep generator media

- `sweep-dialog-desktop.png`: real screenshot of the static `web/` page served locally and rendered in
  headless Chromium 159 at 1280 × 900, with the **Generate sweep** dialog open on its defaults
  (20 → 1000 Hz linear, 40 steps × 500 ms = 20 000 ms, all three motors selected) and the live
  preview list visible.
- `sweep-dialog-mobile.png`: same static page/dialog at 390 × 844 (mobile viewport), showing no
  horizontal overflow and a scrollable single-column dialog.
- `sweep-inserted-desktop.png`: after a custom 5-step logarithmic 100 → 500 Hz sweep with a 500 ms
  end hold was inserted at the start of the sequence; shows the result bar with **Remove inserted
  sweep steps** / **Undo** and the generated step cards (500 ms each, frequencies/durations from the
  preview).

Browser-rendered/mocked verification only (no hardware run in this issue):

- A headless Chromium 159 CDP smoke against `python3 -m http.server 8123 --directory web` opened the
  dialog, changed start/end/progression/step count/hold, inserted the sweep, removed it, undid the
  removal, filled the sequence to 128 steps and confirmed the full-sequence refusal message
  (`Cannot insert 6 sweep step(s): the sequence has 128 of 128 steps (0 free)...`) with the Insert
  button disabled. The run logged zero console/page errors and made no external network requests.
- These are browser screenshots and DOM interaction results, not a hardware result. Uploading and
  running a generated sweep on the board for the pattern-lab experiments in #30 remains pending the
  owner's live Pages + hardware test.

## Pending #30 hardware checklist (not yet run)

1. Flash/build the merged commit and connect from a secure context (Chrome/Edge over HTTPS or
   localhost) to the `BlueWave` device; confirm `INFO` reports the expected `active_mask`,
   `max_frequency_hz`, `max_amplitude_pct` and `min_ramp_ms`.
2. Open **Generate sweep**, select one motor first (low first), set a start/end within the reported
   frequency range, a step count/duration that keeps total steps ≤ 128, ramp ≥ reported minimum and
   amplitude at or below the reported ceiling (provisional 10 %); confirm the preview frequencies,
   durations and hold, then **Insert sweep**.
3. **Upload to device** and confirm the device status shows the expected step count and loop mode;
   **Play / start sequence** and observe the plate response (and `seq_current_step` progress) while
   checking motor temperature; **Stop sequence** and confirm the ramp to silence.
4. Record build commit, wiring, instrument/observation (audio/accelerometer/camera), raw result and
   date in the #30 issue/result and `docs/media/<id>/`; abort on harsh buzzing or overheating.
