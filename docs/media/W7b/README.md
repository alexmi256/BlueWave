# W7b — preset library & autoplay UI media

## What is here

- `preset-library-desktop.png`: the actual static `web/` page rendered in headless Chromium 159 at a
  1280 px viewport, connected to a **local in-page mock GATT responder** (no hardware) reporting two
  NVS presets (`alpha`, `demo`) with autoplay enabled for `demo`. The card shows the device-derived
  list, the “Autoplay at boot” indicator/summary, the validated name field and the refresh/save
  controls. The mock answered only the documented protocol commands (`INFO`, `GET_STATUS`,
  `LIST_PRESETS`, `SAVE_PRESET`, `LOAD_PRESET`, `DELETE_PRESET`, `SET_AUTOPLAY`, `PING`).
- `autoplay-confirm-desktop.png`: the same page after clicking **Enable autoplay** for `alpha`,
  showing the accessible confirmation dialog with the explicit warning that preset `alpha` will start
  by itself at power-up with no web app or Bluetooth connection (and that it replaces `demo`).
- `preset-library-mobile.png`: the same connected card at a 390 px mobile viewport, showing the
  single-column responsive layout and no horizontal overflow.
- These are browser-rendered/mocked results, not hardware bench results. The headless Chromium run
  logged **zero console/page errors**. No external network requests were made.

## Automated coverage (Node, no npm dependencies)

`node --test tests/web/` → **142 tests passing** (123 existing plus 19 new in
`tests/web/preset.test.mjs`). The new tests cover preset name/length validation, device limits,
protocol-only preset command ordering, `LIST_PRESETS` parsing/normalisation, view-model gating
(disconnected/empty/loading/busy/no-active-sequence/playing), confirmation dialog logic (load with
unsaved-edits warning, delete with autoplay warning, autoplay enable/disable warning naming the
preset, cancel sends nothing), mounted panel DOM behaviour (list rendering, validation hint, save
name cleared only after a confirmed true callback, refresh, disconnect clears stale rows, corruption
and missing-preset error rendering, dangling autoplay disable), and `initApp` over a mock GATT
responder for connect `LIST_PRESETS` readback, save ACK → fresh `LIST_PRESETS` → `GET_STATUS`,
save rejection, disconnect interruption during save and load, corrupt/missing `LOAD_PRESET` errors,
delete/autoplay ACK + readback, reconnect with no stale list, refresh failure clearing the list, and
boot `ERR_PRESET_INVALID`/`ERR_PRESET_NOT_FOUND` plain-language states.

## Pending owner/orchestrator verification (not yet run on hardware)

These items are intentionally **not** claimed as done by the implementer. The device protocol/NVS
side for presets/autoplay was previously bench-verified in #18 (firmware commit `62fb236`); the UI
path below still needs a live page + board run after this PR merges.

1. **Save → list → load → delete on hardware.** Open the merged Pages site (or a local
   `http://localhost` server over HTTPS/localhost) in Chrome/Edge, connect to `BlueWave`, upload and
   commit a known multi-step sequence, type a preset name (for example `demo`), click **Save active
   sequence as preset**, and confirm the device ACK is followed by a refreshed list showing `demo`.
   Click **Load** on `demo`, confirm the warning (including unsaved-editor warning when applicable),
   and verify `GET_STATUS` reports the preset's step count/loop without auto-starting playback.
   Delete a preset with confirmation and verify the refreshed list comes from the device. Record the
   UI commit, firmware build, date, wiring/board, and raw observations in the issue comment.
2. **Autoplay power-cycle.** Enable autoplay for the named preset and confirm the warning names that
   preset. Power-cycle the board with the web app closed/disconnected and observe/log that the named
   preset starts automatically at step 0 with its ramps. Then disable autoplay in the app, power-cycle
   again, and verify boot playback does **not** start (motors stay silent). Save the video/log and
   date under `docs/media/W7b/` (redact any identifying details); do not fabricate a hardware log.
3. **Interrupted BLE path.** During a save and during a load, disconnect the Bluetooth link (or power
   off the adapter/device at the link boundary). Verify the page shows the plain-language interrupted/
   unconfirmed error, does not falsely list the save as present, clears the cached list, and that a
   reconnect re-reads the device list/status with no stale rows.
4. **Corrupt/missing preset path.** Build firmware with the #18 corruption hook
   `idf.py -DBW_TEST_CORRUPT_AUTOPLAY_BLOB=ON build` (not a release build), enable autoplay for a
   preset, power-cycle, and verify the page shows `ERR_PRESET_INVALID (0x0C)` in plain language
   without breaking other controls. Also verify the missing-preset (`ERR_PRESET_NOT_FOUND`, 0x0B)
   path (delete or omit the autoplay name) and that disabling autoplay / saving or deleting a preset
   clears the latched error after the device ACK/status readback. Restore a normal build afterwards.
5. **Screenshots/recordings.** Keep the real browser screenshots in this directory; if a live
   hardware run is recorded, add the video/log and update this README with build, wiring, date and
   observed result.
