# BlueWave

BlueWave is a miniature "wave pool" for grains: three linear voice-coil actuators — PS5 DualSense
haptic motors (FOSTER 643235) — are mounted 120° apart under a small plate. Each motor is driven
independently by an ESP32-S3 (or ESP32-H2 SuperMini) through its own MAX98357A I2S class-D amplifier, and all three amplifiers
share a single TDM I2S bus. A static, no-build web page served from GitHub Pages talks to the ESP32
over Web Bluetooth: it sets per-motor waveform, frequency, amplitude and phase, and uploads looping
choreographies that the ESP32 plays on its own timer with or without the browser connected.

The project is in **planning**. This repository holds the brief, the component research, the
architecture, the hardware notes, the conventions, and an issue graph that carries the build
sequence. No firmware or web code exists yet.

## What the research already established

- **One I2S bus can drive all three amplifiers, but not the way the first sketch assumed.** The
  MAX98357A does support 8-channel TDM (16-bit or 32-bit slots, 128 or 256 BCLK per frame, fixed
  12 dB gain) and selects its channel from the combination of `SD_MODE` and `GAIN_SLOT`. So the
  shared-bus idea holds, and the three boards' `GAIN` pins (GND / VDD / float) select TDM channels
  0 / 1 / 2 — not 1 / 2 / 3 — provided `SD` is tied directly high. The breakouts are generic
  AliExpress boards whose on-board resistors are unverified; the strap table is assumed and F4's
  empirical channel-isolation test verifies it. The details are in
  [docs/01-research-findings.md](docs/01-research-findings.md).
- **The ESP32-S3 pins the frame to 8 × 16 bits.** Its I2S peripheral supports at most 4 slots at
  32-bit width, 8 at 16-bit, 16 at 8-bit, so the MAX98357A TDM mode to use is the 16-bit one
  (128 BCLK per frame), with all 8 slots enabled and only slots 0–2 carrying signal.
- **Prototype first with standard I2S, then switch the backend to TDM.** The same wiring works in
  both modes, so one motor can be brought up in 2-slot I2S and the other two added by changing the
  firmware's I2S output backend.
- **The motors are the least-documented part.** No public datasheet for FOSTER 643235 was found.
  The nearest published Foster actuator (ACOUSTICHAPTIC 639897, used by ADACHACY-hapStak) is
  5.7 Ω, 1.0 Vrms, 65 Hz, 28 g. The owner decision (2026-12-18) is that the 643235 stays
  unmeasured (no multimeter bench pass); the 639897 figure is the provisional drive reference,
  initial digital amplitude is capped at ≤10 % full scale, and on-device temperature checks in H5
  replace bench measurements.
- **Whether these motors visibly pattern sand is an open risk.** It is de-risked by an early
  single-motor sand-on-plate spike (issue M1), not assumed.

## The kit

| Qty | Part | Role |
|---|---|---|
| 4 | FOSTER 643235 (PS5 DualSense voice-coil motor) | actuators; 3 used, 1 spare (unmeasured; provisional 639897 reference) |
| 5 | MAX98357A I2S mono class-D amplifier breakout | generic AliExpress boards; one per motor, 2 spare (on-board straps unverified) |
| 1 | WeAct Studio ESP32-S3 Core N16R8 (black PCB) | BLE + synthesis + I2S master |

Additional parts (5 V supply, bulk capacitors, wiring, plate, sand) are specified in the board guides:
[`docs/05-hardware.md`](docs/05-hardware.md) for the WeAct ESP32-S3 N16R8 and
[`docs/06-esp32-h2-supermini.md`](docs/06-esp32-h2-supermini.md) for the ESP32-H2 SuperMini (the
firmware supports both board variants).

Two controller boards are supported: the **WeAct ESP32-S3 Core N16R8** (`BW_BOARD=s3`, default)
and the **ESP32-H2 SuperMini** (`BW_BOARD=h2`). Wiring, pinout and board power instructions are
separate: see [docs/05-hardware.md](docs/05-hardware.md) for the S3 and
[docs/06-esp32-h2-supermini.md](docs/06-esp32-h2-supermini.md) for the H2 SuperMini (4 MB flash, no
PSRAM/Wi-Fi, native USB-C Serial/JTAG, I2S WS/LRC GPIO10, BCLK GPIO11, DIN GPIO12; H2 hardware
validation pending).

## How the work is organised

- **Milestones are sequence:** M1 bench recon → M2 single-motor bring-up and control foundation →
  M3 three-motor TDM and independent control → M4 choreography, sequences and presets → M5 rig,
  pattern catalogue, enclosure and release.
- **Epics are areas:** hardware, firmware, web/protocol, mechanics, delivery. Each epic is a parent
  with its work items as native sub-issues; dependencies are native `blocked_by` edges and repeated
  as a `Depends on` line in each issue body.
- The issue graph is generated from `tools/plan.py` by `tools/seed_issues.py` and
  `tools/seed_dependencies.py`. Re-running them reconciles titles, milestones, bodies, links and
  edges. See [docs/04-delivery-plan.md](docs/04-delivery-plan.md) for the full map.

## Documents

| File | What it answers |
|---|---|
| [docs/00-brief.md](docs/00-brief.md) | what BlueWave must do, what it refuses to do, what is still undecided |
| [docs/01-research-findings.md](docs/01-research-findings.md) | what the sources and datasheets actually say, and what that changed |
| [docs/02-architecture.md](docs/02-architecture.md) | which layers exist, who owns what, the invariants |
| [docs/03-conventions.md](docs/03-conventions.md) | tooling, safety, testing, logging and documentation rules |
| [docs/04-delivery-plan.md](docs/04-delivery-plan.md) | milestones, issue map, critical path, working order |
| [docs/05-hardware.md](docs/05-hardware.md) | WeAct ESP32-S3 component notes, pin map, TDM channel strapping, power and limits |
| [docs/06-esp32-h2-supermini.md](docs/06-esp32-h2-supermini.md) | ESP32-H2 SuperMini board overview, header pinout, wiring, build/flash and battery/power cautions |
| [docs/07-zigbee.md](docs/07-zigbee.md) | ESP32-H2 Zigbee-only transport build/flash, memory sizes, BLE differences and limitations |
| [docs/07-zigbee-home-assistant.md](docs/07-zigbee-home-assistant.md) | Zigbee2MQTT external converter install, pairing, HA entities/automations, safety and troubleshooting |
| [docs/zigbee-cluster.md](docs/zigbee-cluster.md) | Zigbee device identity and BlueWave custom cluster `0xFC00` attribute contract (for the Z2M converter) |
| [docs/protocol.md](docs/protocol.md) | BLE GATT profile, binary framing/chunking, command table, motor parameter model, state/lease rules and hex fixtures |
| [docs/adr/](docs/adr/) | one decision record per significant choice, with its trade-off and reopen trigger |
| [AGENTS.md](AGENTS.md) | the ground rules an agent or contributor reads before changing anything |

## Continuous integration

[`.github/workflows/ci.yml`](.github/workflows/ci.yml) runs three status checks on every pull
request and on pushes to `main`, with read-only `contents` permissions, no secrets, concurrency
cancellation and minimal build caching:

| Status check | What it runs | Local equivalent |
|---|---|---|
| `firmware-build` | `idf.py set-target esp32s3` and `idf.py build` in `firmware/` inside `espressif/idf:v6.1.1` | With ESP-IDF v6.1.1 exported (`$IDF_PATH/export.sh`), from `firmware/`: `idf.py set-target esp32s3 && idf.py build` (or in the pinned container, below) |
| `firmware-host-tests` | CMake/CTest host suite for the pure firmware modules | `cmake -S firmware/host -B firmware/host/build && cmake --build firmware/host/build && ctest --test-dir firmware/host/build --output-on-failure` |
| `web-tests` | `node --test tests/web/` and `node --test tests/zigbee/` on pinned Node 22.23.5 | `node --test tests/web/ && node --test tests/zigbee/` (Node 22.23.5) |

Without a local ESP-IDF install, run the firmware build in the pinned container from the repository
root:

```sh
docker run --rm -v "$PWD":/project -w /project/firmware espressif/idf:v6.1.1 \
  bash -c 'idf.py set-target esp32s3 && idf.py build'
```

All three can be run locally in sequence with `bash tools/check.sh` after exporting the ESP-IDF
v6.1.1 environment (and with Node 22.23.5 on `PATH`). Toolchain pins are recorded in
[docs/03-conventions.md](docs/03-conventions.md); changing one updates this workflow in the same
PR.

## Web app

The static, no-build web app lives in [`web/`](web/README.md). To run it locally from the repository
root:

```sh
python3 -m http.server 8000 --directory web
```

Then open `http://localhost:8000/` in Chrome or Edge. The deployed app is served over HTTPS from
GitHub Pages at <https://alexmi256.github.io/BlueWave/>: [`.github/workflows/pages.yml`](.github/workflows/pages.yml)
uploads `web/` unchanged on every push to `main` (and on manual `workflow_dispatch`) with no build
step or secrets. Repository settings: Pages source is **GitHub Actions** (`build_type=workflow`) and
the `github-pages` deploy environment allows only the `main` branch; see
[`web/README.md`](web/README.md) for the one-time settings and deploy details.

## Links

- Issues and milestones: https://github.com/alexmi256/BlueWave/issues
- Web app (GitHub Pages): https://alexmi256.github.io/BlueWave/

## License

MIT — Copyright (c) 2026 alexmi256. See [LICENSE](LICENSE).
