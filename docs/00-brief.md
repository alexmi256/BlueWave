# 00 — Brief

## What BlueWave is

A miniature "wave/sand pool": three linear voice-coil actuators — PS5 DualSense haptic motors
(FOSTER 643235) — arranged on a circle at 120° under a small plate, each driven independently by an
ESP32-S3 through a MAX98357A I2S class-D amplifier. The long-term aim is to go beyond the classic
"speaker + plate + salt" Chladni demo: by controlling which motor vibrates, at what frequency,
amplitude and phase, the device should be able to place and steer sand/particle formations at
different locations on the pool.

The controller is a static web page (GitHub Pages, Web Bluetooth, no build step). The ESP32 owns
the engine: it synthesises each motor's waveform in real time and can hold a looping sequence in RAM
so a pattern keeps running after the page is closed.

## Status

**Planning.** The repository contains documents and an issue graph. Firmware and web code have not
been written yet; `firmware/`, `web/` and `docs/protocol.md` are created by the first issues that
need them. GitHub Actions and GitHub Pages are enabled at the repository level; the first deploy is
issue D2.

## Kit on hand

- 4× FOSTER 643235 PS5 DualSense voice-coil actuators (3 used, 1 spare). Unmeasured: no public
  datasheet found; no multimeter bench pass (owner decision, 2026-12-18). The provisional drive
  reference is Foster 639897 (5.7 Ω, 1.0 Vrms, 65 Hz, 28 g), with initial digital amplitude
  capped at ≤10 % full scale and on-device temperature checks in H5.
- 5× MAX98357A I2S mono amplifier breakouts (3 used, 2 spare) — generic AliExpress boards; their
  on-board SD/GAIN resistors are unverified, so the strap table is assumed and F4's empirical
  channel-isolation test verifies it.
- 1× WeAct Studio ESP32-S3 Core N16R8 (black PCB; ESP32-S3, 16 MB flash, 8 MB embedded PSRAM).

Still to source (final supply/decoupling finalised by H4): an external 5 V ≥3 A supply for the
three-motor build, bulk/low-ESR decoupling capacitors, hookup wire and connectors, a rigid plate
and dry sand/salt, fasteners and an enclosure. The first single-motor bring-up can run from USB bus
power through the ESP32 board's 5 V pin (one amp and one motor only; the owner has no separate
bench PSU, H3).

## Requirements

| # | Requirement | Where it is tested |
|---|---|---|
| R1 | Three motor channels, numbered 1–3 (TDM slots 0–2), controlled independently. Each supports waveform (off / sine / triangle / pulse — see Q5), frequency, amplitude 0–100 %, phase offset 0–360°, and a ramp/sweep glide time in ms. | F2, W4, W5 |
| R2 | All waveform generation happens on the ESP32. No audio is streamed over BLE. A started sequence keeps playing on the device's own timer while the web page is disconnected or closed. | F2, F3, F6 |
| R3 | The web page talks to the device over BLE using a versioned binary protocol (Web Bluetooth on HTTPS). | W1, W2, W3, F5 |
| R4 | The state model and protocol are 3-motor from day one. The device reports which motor slots are fitted; commands for an unfitted motor are accepted into state and produce no output. | F2, F5, W5 |
| R5 | On-device sequence buffer of at least 128 steps in RAM. Each step holds a duration in ms plus the parameters for all 3 motors, with a loop flag/repeat count. Upload is chunked and validated atomically; playback loops seamlessly. | F3, F6, W7a |
| R6 | Named presets can be saved to, loaded from and deleted from NVS, with an explicit autoplay-on-power-up flag. Absent, corrupt or wrong-version preset data fails silent (all motors off, no autoplay). | F7, W7b |
| R7 | The web app is static files with no build/bundler step, served over HTTPS from GitHub Pages. Develop and verify on one motor panel first; replicate the panel for motors 2 and 3; then add global controls and sequencing. | W2, W4, W5, W6, W7a, D2 |
| R8 | Firmware enforces per-motor safety limits: amplitude ceiling starting at a conservative provisional ≤10 % of full scale with empirical temperature checks in H5, frequency floor 20 Hz, soft start/stop and glides on every change, no DC drive. Live (non-sequence) output is leased to the BLE link and ramps to silence on disconnect/timeout. | F1, F2, F5, H5 |
| R9 | Hardware uses one ESP32-S3 I2S peripheral in TDM mode: 8 slots × 16-bit, 128 BCLK/frame, all 8 slots enabled, motors on slots 0–2; the three MAX98357A boards select slots 0/1/2 with GAIN = GND / VDD / float while SD is tied high (assumed for generic breakout boards, verified empirically by F4's channel-isolation test). Bring-up may use standard 2-slot I2S on the same wiring. | F1, F4, H4 |
| R10 | Public repository with AGENTS.md, CI gates (firmware build, host tests, web codec tests), GitHub Pages deploy, and a tagged release carrying firmware binaries, SHA-256 checksums and a flashing guide. | D1, D2, D3 |
| R11 | Wiring/pin map, drive limits, protocol bytes, measurement conditions and the pattern catalogue are documents in the repository, updated in the same PR as the change they describe. | all; AGENTS.md |

## Refuse list (explicit non-goals)

| Not doing | Why / consequence |
|---|---|
| Streaming music or pre-recorded audio over BLE as the normal control path | BLE GATT is not an audio transport; the ESP32 engine owns synthesis (R2). A future sample-playback feature would need its own issue and data path. |
| Browser as the synthesis/timing source of truth | Playback would stutter and stop on tab sleep; choreography must run on the device (R2). The page sends parameters and sequences only. |
| A build step, bundler, framework or npm runtime dependencies for the web app | Keeps the Pages deployment a directory upload and the code readable; plain ES modules are enough. |
| Cloud backend, accounts, telemetry, analytics | No server is needed; the device is local over BLE. |
| Native mobile app / app store distribution | The Web Bluetooth page is the controller. |
| ERM (spinning-weight) motors or a dedicated haptic driver IC in this revision | The kit is voice-coil LRAs driven by audio amps; changing the actuator class would reopen ADR 0001/0002. |
| Exceeding conservative motor limits to chase stronger sand motion | Overheating and coil damage; ceilings from the provisional reference and H5 empirical temperature checks are enforced in firmware (R8). |
| OTA firmware updates in v0.1 | USB flashing is enough for now; revisit after the first release. |

## Settled decisions

| # | Question | Decision | Recorded by |
|---|---|---|---|
| Q1 | Licence for this public repository | MIT; `LICENSE` with Copyright (c) 2026 alexmi256 and a License section in `README.md` | owner, 2026-12-18 |

## Open questions

Each has a default the plan already assumes; the owning issue records the assumption so an answer
is a mechanical edit, not a redesign. Answers change **scope**, not just wording.

| # | Question | Recommended default (assumed in plan) | Owner issue |
|---|---|---|---|
| Q2 | Motor mounting axis and plate form factor for the first real rig | Motors' vibration axis normal to the plate (all three in the same axis and polarity); ~150 mm rigid plate, start with 3 mm acrylic and 1.5 mm aluminium coupons from stock | M1, M2 |
| Q3 | Sand medium and grain size | Start with dry table salt and fine sand (0.1–0.5 mm) so patterns show quickly; coloured beads later | M1, M3 |
| Q4 | Power source | Final three-motor path: external 5 V wall supply ≥3 A with barrel/screw-terminal or USB-C input, not a laptop USB port. First single-motor bring-up (owner 2026-12-18): USB bus power via the ESP32 board's 5 V pin, one amp + one motor only, ≤10 % initial amplitude; a current-limited bench supply is optional if available. Future 3.7 V Li-ion + BMS battery path is tracked separately | H3 |
| Q5 | Meaning of "pulse" waveform | 50 % square wave in v1; an explicit duty parameter waits for a later protocol revision | W1, F2 |
| Q6 | Frequency ceiling exposed to the UI | 20–1000 Hz default range; firmware ceiling is a compile-time constant that can be widened after empirical temperature checks/bench measurements | W1, F2, H5 |

Separately, two things are known **risks**, not open questions; they are answered by early issues:

1. **Does a DualSense LRA visibly move/pattern sand on a small plate?** → sand-on-plate feasibility
   spike (issue ME1) in M2, before the 3-motor rig is built. If the effect is weak, follow-ups include
   a different plate material/thickness, a larger actuator (e.g. Foster 639897 ACOUSTICHAPTIC as
   used by hapStak), or a different medium.
2. **Does the ESP32-S3 TDM frame decode reliably on MAX98357A TDM at 8 × 16-bit?** → F4 in M3
   performs the empirical channel-isolation test on the generic breakouts, with ADR 0001's
   two-bus standard-I2S fallback documented. The wiring does not change for the fallback.

## Constraints and assumptions

- The owner decision (2026-12-18) is **no multimeter bench measurements**: FOSTER 643235 DCR and
  mechanical limits stay unmeasured and the MAX98357A breakouts' on-board resistors stay
  unverified. The plan uses conservative assumptions instead: the provisional Foster 639897
  reference (5.7 Ω, 1.0 Vrms, 65 Hz, 28 g), ≤10 % initial digital amplitude, on-device temperature
  checks (H5), and F4's empirical channel-isolation test for the board straps.
- Browser support for Web Bluetooth is Chromium-based (desktop Chrome/Edge, Android Chrome); pages
  must state this plainly when the API is unavailable. It also requires a secure context (HTTPS or
  `localhost`), which GitHub Pages provides.
- The repo is public; wiring photos must not include serial numbers, addresses or hostnames.
- The issue numbers and bodies are generated from `tools/plan.py`. See `docs/04-delivery-plan.md`.
