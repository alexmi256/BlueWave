# 04 — Delivery plan

The issue graph is the build sequence. Milestones are **sequence**, epics are **territory**. Every
child issue carries `## Context`, `## Scope`, `## Acceptance criteria` and `## Dependencies`; the
dependency is also a native `blocked_by` edge. All issues are seeded from `tools/plan.py` by
`tools/seed_issues.py` and `tools/seed_dependencies.py`; the table below is generated from the
numbers those scripts read back.

> Status at planning time: all issues open, no code written. The issue numbers in the table were
> read back from GitHub after seeding; refresh the table with `python3 tools/write_plan_table.py`
> whenever titles/milestones/dependencies change in `tools/plan.py`.

## 1. Milestones

| Milestone | Goal | Exit criterion |
|---|---|---|
| **M1 — Bench recon and hardware facts** | Record hardware decisions and lock the wiring facts before writing firmware: H1/H2 closed as not-planned decision records (no multimeter bench measurements), pin map from WeAct vendor docs + esptool-identified module (H3), single-motor wiring + power/safety guide from provisional limits (H3). | `docs/05-hardware.md` records the vendor-doc pin map, provisional 639897 reference (≤10 % initial digital amplitude) and assumed generic-module straps with F4 verification/fallback pointers; the single-motor wiring checklist is ready to follow without a multimeter pass. |
| **M2 — Single-motor bring-up and control foundation** | Prove one motor is controllable from the ESP32 with our own stack, and build the foundation for everything else: ESP-IDF scaffold (F0), hardcoded single-motor I2S bring-up (F1), 3-motor synth engine model (F2), BLE protocol spec (W1), BLE server (F5), static web transport + codec + single-motor panel (W2–W4), CI + Pages (D1, D2), thermal limits (H5), and the sand-on-plate feasibility spike (M1 mechanics). | On hardware: clicking Connect on the Page URL and moving the motor-1 panel's frequency/amplitude/waveform changes one motor live. The spike has a documented go/no-go on visible sand motion. CI and Pages are green/live. |
| **M3 — Three-motor TDM and independent control** | Switch the output backend to 8 × 16-bit TDM on one I2S bus (F4), wire three amps/motors as a harnessed bus (H4), and replicate the UI into three panels with active-slot awareness (W5). | On hardware: three motors each respond only to their assigned slot/panel, and distinctly different waveform/frequency/amplitude per motor run simultaneously. Logic-analyzer evidence of 128 BCLK/frame, 1-BCLK WS pulse, 16 kHz LRCLK, data in slots 0–2; channel-isolation table recorded. |
| **M4 — Choreography, sequences, presets and persistence** | Make the device play multi-motor choreography on its own: 128-step RAM sequence engine (F3), sequence BLE commands + live/sequence semantics (F6), NVS presets/autoplay (F7), global controls (W6), sequence editor/upload/play UI (W7a), preset library UI (W7b). | On hardware: a 4+ step 3-motor sequence uploaded from the page loops seamlessly after the page is closed; live-vs-sequence preemption and disconnect-lease behaviours behave per protocol; a saved preset autoplays after power-cycle and a corrupted blob fails silent. |
| **M5 — Rig, pattern catalogue, enclosure and release** | Turn the bench into the actual BlueWave rig and ship v0.1: 120° three-motor plate mount (M2 mechanics), three-motor interference experiments + pattern catalogue with saved sequence files (M3 mechanics), sweep helper (W7c), enclosure/power/final assembly (M4 mechanics), and the first tagged release with binaries, checksums, flashing guide (D3). | Rig with 3 motors at 120° ±2° builds from the committed files; ≥10 documented pattern entries with ≥3 repeatable; enclosure runs 30 min with temperatures under H5 limits; GitHub Release v0.1 assets download anonymously, SHA-256 matches, flashing guide verified on a clean host, device reports the release version. |

## 2. Epics (areas)

| Epic key | Area | Children (issue keys) | Milestone of last child |
|---|---|---|---|
| EH | Hardware recon, wiring and drive limits | H1, H2, H3, H4, H5 | M3 |
| EF | ESP32-S3 engine, synth, sequencer and BLE server | F0, F1, F2, F5, F4, F3, F6, F7 | M4 |
| EW | BLE protocol and Web Bluetooth control app | W1, W3, W2, W4, W5, W6, W7a, W7b, W7c | M5 |
| EM | Rig mechanics, coupling and sand-pattern lab | ME1, ME2, ME3, ME4 | M5 |
| ED | Repository CI, Pages and releases | D1, D2, D3 | M5 |

The epic issues themselves are in the issue map below (keys EH, EF, EW, EM, ED).

Epic issues are parents, not work items: their bodies carry context, the goal, the children table,
and the invariants that must not move. If a child changes the numbers, update that child and the
source doc; touch the parent only when the goal changes, a child is added or closed, or a headline
number moves by an order of magnitude.

## 3. Issue map

<!-- ISSUE-TABLE-START -->
| Key | Issue | Milestone | Depends on | Title |
|---|---|---|---|---|
| H1 | [#6](https://github.com/alexmi256/BlueWave/issues/6) | M1 | — | Measure FOSTER 643235 motors: impedance, dimensions, polarity and markings |
| H2 | [#7](https://github.com/alexmi256/BlueWave/issues/7) | M1 | — | Verify MAX98357A breakouts and TDM channel-strap wiring |
| H3 | [#8](https://github.com/alexmi256/BlueWave/issues/8) | M1 | [#6](https://github.com/alexmi256/BlueWave/issues/6), [#7](https://github.com/alexmi256/BlueWave/issues/7) | Pin map and single-motor wiring, power and safety guide |
| H5 | [#10](https://github.com/alexmi256/BlueWave/issues/10) | M2 | [#6](https://github.com/alexmi256/BlueWave/issues/6), [#12](https://github.com/alexmi256/BlueWave/issues/12) | Measure motor thermal limits and fix firmware drive-ceiling constants |
| F0 | [#11](https://github.com/alexmi256/BlueWave/issues/11) | M2 | — | Scaffold ESP-IDF firmware project and host test harness |
| F1 | [#12](https://github.com/alexmi256/BlueWave/issues/12) | M2 | [#11](https://github.com/alexmi256/BlueWave/issues/11), [#8](https://github.com/alexmi256/BlueWave/issues/8) | Single-motor hardcoded bring-up firmware (I2S STD, fade and sweep) |
| F2 | [#13](https://github.com/alexmi256/BlueWave/issues/13) | M2 | [#11](https://github.com/alexmi256/BlueWave/issues/11), [#19](https://github.com/alexmi256/BlueWave/issues/19) | Synth engine: 3-motor state, waveforms, phase, ramps and limits |
| F5 | [#16](https://github.com/alexmi256/BlueWave/issues/16) | M2 | [#13](https://github.com/alexmi256/BlueWave/issues/13), [#19](https://github.com/alexmi256/BlueWave/issues/19) | BLE GATT server and command executor (NimBLE) |
| W1 | [#19](https://github.com/alexmi256/BlueWave/issues/19) | M2 | — | Specify BLE profile, binary protocol and motor parameter model (docs/protocol.md) |
| W2 | [#20](https://github.com/alexmi256/BlueWave/issues/20) | M2 | [#19](https://github.com/alexmi256/BlueWave/issues/19) | Static web app scaffold with Web Bluetooth connect and chunked GATT transport |
| W3 | [#21](https://github.com/alexmi256/BlueWave/issues/21) | M2 | [#19](https://github.com/alexmi256/BlueWave/issues/19) | JS protocol codec with hex fixtures and Node tests |
| W4 | [#22](https://github.com/alexmi256/BlueWave/issues/22) | M2 | [#20](https://github.com/alexmi256/BlueWave/issues/20), [#21](https://github.com/alexmi256/BlueWave/issues/21), [#16](https://github.com/alexmi256/BlueWave/issues/16) | Single-motor live control panel UI |
| ME1 | [#28](https://github.com/alexmi256/BlueWave/issues/28) | M2 | [#12](https://github.com/alexmi256/BlueWave/issues/12) | Sand-on-plate feasibility spike with a single motor |
| D1 | [#32](https://github.com/alexmi256/BlueWave/issues/32) | M2 | [#11](https://github.com/alexmi256/BlueWave/issues/11), [#21](https://github.com/alexmi256/BlueWave/issues/21) | CI: firmware build, host tests and web codec tests |
| D2 | [#33](https://github.com/alexmi256/BlueWave/issues/33) | M2 | [#20](https://github.com/alexmi256/BlueWave/issues/20) | Deploy web/ to GitHub Pages via Actions |
| H4 | [#9](https://github.com/alexmi256/BlueWave/issues/9) | M3 | [#8](https://github.com/alexmi256/BlueWave/issues/8), [#7](https://github.com/alexmi256/BlueWave/issues/7) | Three-motor TDM bus wiring and harness plan |
| F4 | [#15](https://github.com/alexmi256/BlueWave/issues/15) | M3 | [#13](https://github.com/alexmi256/BlueWave/issues/13), [#9](https://github.com/alexmi256/BlueWave/issues/9) | TDM output backend: one I2S bus, 8x16-bit slots, motors on channels 0-2 |
| W5 | [#23](https://github.com/alexmi256/BlueWave/issues/23) | M3 | [#22](https://github.com/alexmi256/BlueWave/issues/22), [#15](https://github.com/alexmi256/BlueWave/issues/15) | Replicate panels for motors 2 and 3 with active-slot awareness |
| F3 | [#14](https://github.com/alexmi256/BlueWave/issues/14) | M4 | [#13](https://github.com/alexmi256/BlueWave/issues/13) | Sequence engine: 128-step RAM buffer, looping and sample-accurate stepping |
| F6 | [#17](https://github.com/alexmi256/BlueWave/issues/17) | M4 | [#14](https://github.com/alexmi256/BlueWave/issues/14), [#16](https://github.com/alexmi256/BlueWave/issues/16) | Wire sequence commands into BLE and engine playback state |
| F7 | [#18](https://github.com/alexmi256/BlueWave/issues/18) | M4 | [#17](https://github.com/alexmi256/BlueWave/issues/17) | Preset persistence in NVS and power-up autoplay |
| W6 | [#24](https://github.com/alexmi256/BlueWave/issues/24) | M4 | [#23](https://github.com/alexmi256/BlueWave/issues/23) | Global controls: master amplitude, all-stop and phase-relative linking |
| W7a | [#25](https://github.com/alexmi256/BlueWave/issues/25) | M4 | [#21](https://github.com/alexmi256/BlueWave/issues/21), [#17](https://github.com/alexmi256/BlueWave/issues/17) | Sequence editor: build, upload, play and loop multi-motor steps |
| W7b | [#26](https://github.com/alexmi256/BlueWave/issues/26) | M4 | [#25](https://github.com/alexmi256/BlueWave/issues/25), [#18](https://github.com/alexmi256/BlueWave/issues/18) | Preset library and autoplay UI |
| W7c | [#27](https://github.com/alexmi256/BlueWave/issues/27) | M5 | [#25](https://github.com/alexmi256/BlueWave/issues/25) | Chirp/sweep step generator in the sequence editor |
| ME2 | [#29](https://github.com/alexmi256/BlueWave/issues/29) | M5 | [#28](https://github.com/alexmi256/BlueWave/issues/28), [#9](https://github.com/alexmi256/BlueWave/issues/9) | Three-motor plate mount at 120 degrees (v1 design and build) |
| ME3 | [#30](https://github.com/alexmi256/BlueWave/issues/30) | M5 | [#29](https://github.com/alexmi256/BlueWave/issues/29), [#23](https://github.com/alexmi256/BlueWave/issues/23), [#27](https://github.com/alexmi256/BlueWave/issues/27) | Three-motor interference experiments and pattern catalogue |
| ME4 | [#31](https://github.com/alexmi256/BlueWave/issues/31) | M5 | [#29](https://github.com/alexmi256/BlueWave/issues/29), [#9](https://github.com/alexmi256/BlueWave/issues/9), [#10](https://github.com/alexmi256/BlueWave/issues/10) | Enclosure, power input and final assembly |
| D3 | [#34](https://github.com/alexmi256/BlueWave/issues/34) | M5 | [#15](https://github.com/alexmi256/BlueWave/issues/15), [#18](https://github.com/alexmi256/BlueWave/issues/18), [#26](https://github.com/alexmi256/BlueWave/issues/26), [#10](https://github.com/alexmi256/BlueWave/issues/10), [#32](https://github.com/alexmi256/BlueWave/issues/32), [#33](https://github.com/alexmi256/BlueWave/issues/33) | First tagged release: firmware binaries, checksums and flashing guide |
| EH | [#1](https://github.com/alexmi256/BlueWave/issues/1) | M3 | — | Epic: Hardware recon, wiring and drive limits |
| EF | [#2](https://github.com/alexmi256/BlueWave/issues/2) | M4 | — | Epic: ESP32-S3 engine, synth, sequencer and BLE server |
| EW | [#3](https://github.com/alexmi256/BlueWave/issues/3) | M5 | — | Epic: BLE protocol and Web Bluetooth control app |
| EM | [#4](https://github.com/alexmi256/BlueWave/issues/4) | M5 | — | Epic: Rig mechanics, coupling and sand-pattern lab |
| ED | [#5](https://github.com/alexmi256/BlueWave/issues/5) | M5 | — | Epic: Repository CI, Pages and releases |
<!-- ISSUE-TABLE-END -->

## 4. Working order and parallelism

**Immediately startable (no dependencies):** F0, W1, H3. H1 and H2 are closed as-not-planned
decision records, not work. The "day zero" set is H3 (vendor-doc pin map and wiring/power guide
from provisional limits), F0 (firmware scaffold) and W1 (protocol spec). W1 unblocks the entire
web and engine contract, so do it before F2/F5/W2/W3 are needed.

**Critical path to the M2 demo:**

H3 → F0 → F1 → (H5 empirical temperature checks, ME1 spike)
W1 → F2 → F5 ; W1 → W2, W3 → W4 → (demo)
F0 + W3 → D1 ; W2 → D2

- F0 (scaffold) unblocks F1/F2; F1 also needs H3; F2/F5 need W1; W4 needs W2, W3 and F5.
- D1/D2 are not "delivery later" — both land in M2 because every earlier issue depends on the
  gates and the Pages URL.
- H5 and the sand spike (ME1) run in parallel with F2/BLE/web work once F1 produces a motor that
  vibrates.

**M3 (hardware-risky step):** H4 (three-motor harness plan) can be designed in parallel with M2
after H3; F4 waits for F2 and H4 and is the critical risk — its channel-isolation test empirically
verifies the assumed generic-module straps; if TDM does not decode, stop and invoke ADR 0001's
fallback before W5. W5 needs W4 and F4.

**M4:** F3 depends only on F2 and can be written while M3 hardware work is happening; F6 needs F3+F5;
W6 needs W5; W7a needs W3+F6; W7b needs W7a+F7; F7 needs F6.

**M5:** ME1 (spike) is already done in M2; ME2 (mount) needs ME1+H4; ME3 (catalogue) needs
ME2+W5+W7c; W7c needs W7a; ME4 (enclosure) needs ME2+H4+H5; D3 needs F4, F7, W7b, H5, D1, D2.

**Parallel safety:** mechanical files (STL/drawings), docs updates and host tests can proceed
without the hardware; anything whose acceptance says "on hardware" must record the bench result in
its issue comment, and no hardware claim is inherited from a different commit/wiring.

## 5. What changed from the first sketch of the plan

| Original sketch | In this plan |
|---|---|
| Research parts/pins, connect one motor, hardcoded test, simple ESP32 panel, iterate, then add motors | Kept as M1 → M2 (F1, W4) → M3 (F4, W5), but H1/H2 are closed as-not-planned decision records (owner decision 2026-12-18: no multimeter bench measurements). M1 records the vendor-doc pin map and wiring/power/safety guide (H3) from conservative provisional assumptions; empirical checks in F4 (channel isolation) and H5 (temperature) replace bench measurements, and a sand-on-plate feasibility spike is pulled into M2 because it is the biggest "does the idea work" risk. |
| TDM wiring guess (share SD, GAIN straps, channels implied) | Corrected: SD tied **directly** high on every board; GAIN GND/VDD/float selects TDM slots **0/1/2** (not 1/2/3); 8 × 16-bit frame is forced by the ESP32-S3 slot limit; wiring is identical for the standard-I2S single-motor bring-up. |
| Decide later whether to build global 3-motor structure first | Decided: 3-motor model + protocol from day one, with a hardware-reported active-slot mask; only the synth's 3 voices are computed while the one-motor profile outputs slot 0 (ADR 0005). |
| Sequence engine and web control sketches as "examples" | Kept as concrete requirements (R1–R8) split into landable issues; added an explicit live-output lease (motors ramp to silence when BLE drops unless a sequence was started) and atomic chunked upload semantics. |
| "Enable workflows and pages" | Enabled at repository level in the planning pass; the actual CI workflow is D1 and the Pages deploy workflow is D2 (no unrequested code was scaffolded during planning). |
