# F4 (#15) — TDM output backend evidence and pending bench test

Issue #15 implements the `tdm8_16` output profile in `firmware/components/i2s_out` (ESP32-S3
TDM TX master, 8 × 16-bit slots, 16 kHz, PCM-short 1-BCLK WS pulse, 128 BCLK/frame = 2.048 MHz
BCLK, slots 0–2 enabled for motors 1–3, slots 3–7 zero, GPIO4 WS/LRC / GPIO5 BCLK / GPIO6 DIN, no
MCLK). Host tests and both ESP-IDF v6.1.1 `esp32s3` profile builds are recorded in the PR/issue;
the hardware channel-isolation test is **pending** the #9 three-motor harness wiring and is not
claimed here.

## Status and evidence policy (2026-12-19)

- **✅ Build/host-test evidence in this PR:** `ctest` (including new `i2s_out` frame/profile tests)
  and `idf.py` builds for `BW_I2S_PROFILE=std_bringup` (default) and `BW_I2S_PROFILE=tdm8_16`.
- **⬜ Pending hardware bench (owner/orchestrator after merge):** #9 harness wiring, serial boot-log
  observation on `tdm8_16`, and the 3 × 3 channel-isolation test below. The owner's bench currently
  has one motor wired; the other two are added for this test. No logic analyzer or oscilloscope is
  assumed available (same evidence precedent as F1): record the serial boot log plus observed
  physical motor response, and set up any optional test points per `docs/05-hardware.md` §4.9.
  If a logic analyzer is available, capture and save real BCLK/WS/DIN traces here; **do not
  fabricate captures or isolation results**.
- **✅ Firmware-only serial boot-log sanity (if run before merge):** if the `tdm8_16` build is
  flashed on the current single-motor bench for a boot-log check only, that is a boot/advertising
  observation, not the isolation test; record it separately with date/build/output (see below).

## Build and flash commands

From `firmware/` with ESP-IDF v6.1.1 sourced (`IDF_PATH` set):

```sh
# TDM three-motor profile (this test)
idf.py -DBW_I2S_PROFILE=tdm8_16 build
idf.py -p <PORT> flash monitor

# Default single-motor profile (unchanged fallback/compare)
idf.py -DBW_I2S_PROFILE=std_bringup build
idf.py -p <PORT> flash monitor
```

Expected serial boot log fields for `tdm8_16`: profile `tdm8_16`, `I2S0`, BCLK GPIO5, WS GPIO4,
DIN GPIO6, `mclk=none`, `sample_rate_hz=16000`, `data_bits=16`, `slot_bits=16`,
`total_slots=8`, `active_mask=0x07`, `slot_mask=0x07`, `frame_bits=128`, `bclk_hz=2048000`,
`ws_pulse_bclk=1`, `skip_mask=0`, followed by the BLE advertising log. `INFO`/`Status` must
report `active_mask=0x07` (versus `0x01` for `std_bringup`).

## Pending hardware test method (issue #15 / F4)

1. **Wire the #9 harness** exactly per `docs/05-hardware.md` §4.8–§4.12 and complete the
   unpowered pre-power inspection in §4.13 (visual; no multimeter/continuity gate). Assumed
   straps for the test: `SD` directly to each board's `VIN`; A1 `GAIN`→GND (TDM channel 0 / M1),
   A2 `GAIN`→`VIN` 0 Ω (channel 1 / M2), A3 `GAIN` floating and insulated (channel 2 / M3).
   Use the external 5 V ≥3 A PS1 path for three amps; one 5 V source at a time.
2. **Flash the `tdm8_16` BLE build.** Confirm boot silence and record the full serial boot log.
3. **Channel-isolation test (low amplitude first):** with all three motors quiet at boot, enable
   **one motor at a time** with a low-frequency sine (e.g. 60–65 Hz) at **≤10 % digital
   amplitude**, ramp ≥100 ms, all other motor parameters off. Observe which physical board/motor
   (A1/M1, A2/M2, A3/M3) responds. Repeat for motor 1, then motor 2, then motor 3, switching the
   active voice with the output already ramped to silence. Record the 3 × 3 results (row =
   motor commanded in firmware; column = physical board/motor observed to move; mark silence or
   unintended response explicitly) and note any pop/click, harsh buzz, heating or abort.
4. **Logic timing check (if an analyzer is available):** probe LRCLK/WS (GPIO4), BCLK (GPIO5),
   DIN (GPIO6) and GND. Confirm 16 kHz LRCLK period, 128 BCLK per frame (BCLK ≈ 2.048 MHz),
   WS high for 1 BCLK per frame (PCM-short), non-zero data in slots 0–2 only, and exact zero in
   slots 3–7. Save the real capture (short compressed image/CSV, with timebase/trigger/settings)
   in this directory and note it below. Without an analyzer, record only the boot log and
   observed behaviour and mark analyzer captures **not available**.
5. **Record the result** in the issue comment and update this file with: build commit, wiring and
   strap positions used, supply/instrument, date, serial boot log (redacted of host paths/ports),
   the filled 3 × 3 table, temperature/abort observations, and the fallback decision if any.

### 3 × 3 slot-vs-board isolation table (to fill after bench run)

| Firmware motor enabled (TDM slot) | Physical A1/M1 observed | Physical A2/M2 observed | Physical A3/M3 observed | Notes / pop-click / temperature |
|---|---|---|---|---|
| Motor 1 (slot 0) | ⬜ pending | ⬜ pending | ⬜ pending | |
| Motor 2 (slot 1) | ⬜ pending | ⬜ pending | ⬜ pending | |
| Motor 3 (slot 2) | ⬜ pending | ⬜ pending | ⬜ pending | |

Expected diagonal: Motor N drives only the matching board/motor N; the other two stay silent
below the documented threshold, with no pop/click when switching the active voice.

## Wrong-channel / TDM failure fallback (docs/05 §3, ADR 0001)

1. If a board responds on the wrong channel, re-check `docs/05-hardware.md` §3 against MAX98357A
   Table 7 / AN6643 Table 2 (`SD` directly to `VIN`; `GAIN` GND / VIN / float for channels
   0 / 1 / 2) plus BCLK/LRCLK timing and 3.3 V logic levels.
2. Only as a firmware-assisted workaround for the alternate `RLARGE` SD band (`GAIN` GND/float/VDD
   → channels 5/6/7), change `tdm8_16`'s slot mask and motor-slot mapping from channels 0–2 to
   5–7 in the same change (not a like-for-like remap) and record both the strap wiring and
   profile change. Prefer re-strapping GAIN if practical.
3. If MAX98357A still fails to detect/decode TDM after verifying 1-BCLK WS pulse, 128 BCLK/frame,
   16 kHz LRCLK and the strap levels: stop, record the failing evidence here, reopen ADR 0001 and
   switch to the documented two-bus standard-I2S fallback (I2S0 stereo L/R for motors 1–2, I2S1
   left for motor 3) rather than hacking around it.

## Serial boot-log sanity (boot only; not the isolation test — run 2026-12-19)

**Note (issue #96):** this recorded excerpt predates the pin-role swap, when S3 BCLK was GPIO4
and WS was GPIO5; current builds log `bclk=GPIO5 ws=GPIO4` with DIN unchanged at GPIO6.

A `tdm8_16` BLE build of commit `4d6f8e7` (ESP-IDF v6.1.1, `esp32s3`) was built with
`idf.py -DBW_I2S_PROFILE=tdm8_16 build`, flashed to the currently wired A1/M1 single-motor bench
through its USB serial port, and observed with `idf.py -p <PORT> monitor`. Actual redacted boot
log excerpt (serial port, timestamps' color codes and the BLE MAC line removed):

```text
I (...) app_init: Project name:     bluewave
I (...) app_init: App version:      4d6f8e7
I (...) app_init: ESP-IDF:          v6.1.1
I (...) bw.app: BlueWave 0.1.0-dev BLE GATT server on tdm8_16 (active_mask=0x07)
I (...) bw.nvs: boot ok mode=0 autoplay=0
I (...) bw.i2s: I2S0 tdm8_16 started: format=tdm8x16-pcm-short-slots0-2 mclk=none bclk=GPIO4 ws=GPIO5 dout=GPIO6 sample_rate_hz=16000 data_bits=16 slot_bits=16 total_slots=8 active_mask=0x07 slot_mask=0x07 frame_bits=128 bclk_hz=2048000 ws_pulse_bclk=1 skip_mask=0
I (...) bw.ble: GATT service ready; advertising as BlueWave
```

This is a boot/advertising sanity check only: no three-motor harness was wired, no channel
isolation was attempted, and no BCLK/WS/DIN capture or motor-response claim is made here. The log
was captured on commit `4d6f8e7` before issue #96 swapped the GPIO4/5 roles; current builds log
`bclk=GPIO5 ws=GPIO4 dout=GPIO6` (WS/LRC, BCLK, DIN on consecutive pins 4/5/6). The
3 × 3 isolation table and any analyzer captures above remain pending the post-merge bench.
