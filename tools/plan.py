"""BlueWave issue-graph source of truth.

Edit this file, then run:
    python3 tools/seed_issues.py          # labels, milestones, issues, bodies, sub-issue links
    python3 tools/seed_dependencies.py    # native blocked_by edges + verification
    python3 tools/write_plan_table.py     # regenerate the issue table in docs/04-delivery-plan.md

Issue bodies may reference other issues by key using double braces, e.g. {{H3}}; the
seeder replaces each token with "#<number>". The "## Dependencies" section is appended
by the seeder from the `deps` list, so do not write it by hand.
"""

OWNER = "alexmi256"
REPO = "BlueWave"

LABELS = {
    "area:hardware": ("fbca04", "Hardware: parts, wiring, power, drive limits"),
    "area:firmware": ("1d76db", "ESP32-S3 firmware: synth, sequencer, BLE, presets"),
    "area:web": ("5319e7", "BLE protocol and static web app"),
    "area:mechanics": ("0e8a16", "Plate rig, coupling, sand patterns, enclosure"),
    "area:delivery": ("bfd4f2", "Repository CI, Pages deploy and releases"),
    "epic": ("b60205", "Parent issue (epic); progress is tracked by its sub-issues"),
    "spike": ("d93f0b", "Time-boxed measurement or feasibility investigation"),
}

# (key, title, description)
MILESTONES = [
    (
        "M1",
        "M1 — Bench recon and hardware facts",
        "Record hardware decisions and lock the wiring facts before code: H1/H2 closed as "
        "not-planned decision records, H3 vendor-doc pin map + wiring/power/safety guide "
        "from provisional limits. Docs only.",
    ),
    (
        "M2",
        "M2 — Single-motor bring-up and control foundation",
        "Prove one motor is controllable from the ESP32 with our own stack; firmware/web/CI "
        "foundation, synth engine, BLE protocol+server, single-motor panel; sand feasibility spike.",
    ),
    (
        "M3",
        "M3 — Three-motor TDM and independent control",
        "Move to 8x16-bit TDM on one I2S bus, wire all three amps, replicate panels, verify "
        "independent control.",
    ),
    (
        "M4",
        "M4 — Choreography, sequences, presets and persistence",
        "Global controls, on-device sequence engine/editor, looping playback, NVS presets and autoplay.",
    ),
    (
        "M5",
        "M5 — Rig, pattern catalogue, enclosure and release",
        "Three-motor rig, sand-pattern experiments, sweep helper, final enclosure, first tagged "
        "firmware release.",
    ),
]

EPICS = [
    {
        "key": "EH",
        "title": "Epic: Hardware recon, wiring and drive limits",
        "milestone": "M3",
        "labels": ["area:hardware", "epic"],
        "body": """## Context

Hardware facts gate every other area. The kit is 4 FOSTER 643235 actuators, 5 generic
MAX98357A breakouts and a WeAct ESP32-S3 Core N16R8; only the ESP32-S3 and MAX98357A are publicly
documented. Owner decision (2026-12-18): no multimeter bench measurements. H1 and H2 are closed
as not-planned decision records with conservative provisional assumptions. This epic records the
pin map and single-motor wiring/power/safety guide from WeAct vendor pin docs and provisional
limits (H3), the three-motor TDM bus/harness (H4), and empirical drive-limit temperature checks
(H5); F4 empirically verifies the assumed breakout straps and channel isolation. See
docs/01-research-findings.md and docs/05-hardware.md.

## Goal

Hardware facts needed by firmware and mechanics are documented from vendor pin docs, datasheet
tables and recorded conservative assumptions: the single-motor wiring/power/safety guide is ready
to follow without a multimeter pass, F4's channel-isolation test verifies the assumed straps, and
H5 records empirical temperature-check ceilings with documented fallbacks.

## Children

| order | ticket | milestone | what it is |
|---|---|---|---|
| 1 | {{H1}} | M1 | Closed as not planned: FOSTER 643235 decision record (unmeasured; provisional 639897 reference) |
| 2 | {{H2}} | M1 | Closed as not planned: generic MAX98357A strap decision record (assumed; F4 test) |
| 3 | {{H3}} | M1 | Pin map + single-motor wiring, power and safety guide from vendor docs and provisional limits |
| 4 | {{H4}} | M3 | Three-motor TDM bus wiring and harness plan |
| 5 | {{H5}} | M2 | Empirical motor temperature checks and drive-ceiling constants |

## Dependencies

{{H3}} has no dependencies (H1/H2 are closed decision records). {{H4}} needs {{H3}}. {{H5}}
needs {{F1}}.

## Invariants

- docs/05-hardware.md is the single hardware reference; pins, straps and ceilings are only changed
  with a recorded datasheet table, documented provisional assumption, or empirical check (F4/H5)
  recorded there.
- MAX98357A TDM: SD tied directly high (VIN); GAIN=GND/VDD/float selects slots 0/1/2 assuming
  generic-module straps (H2 closed decision record); 8 x 16-bit frame at 16 kHz (ADR 0001); F4
  empirically verifies channel isolation and the two-bus fallback.
- BTL speaker outputs are differential; no motor lead is grounded. Safety rules in AGENTS.md apply.

## Maintenance rule

If a child changes the wiring, pin map or limits, update that child and docs/05-hardware.md; only
touch this parent when the goal changes, a child is added or closed, or a headline number moves by an
order of magnitude.
""",
        "children": ["H1", "H2", "H3", "H4", "H5"],
    },
    {
        "key": "EF",
        "title": "Epic: ESP32-S3 engine, synth, sequencer and BLE server",
        "milestone": "M4",
        "labels": ["area:firmware", "epic"],
        "body": """## Context

The ESP32-S3 owns synthesis, timing and persistence (docs/02-architecture.md, ADR 0003). It runs
a 3-voice synth, a 128-step sequence engine on its own clock, NVS preset storage, and a NimBLE GATT
server speaking the binary protocol defined by {{W1}} (docs/protocol.md). The output backend is
std_bringup for the first single-motor proof and tdm8_16 for the final 8 x 16-bit TDM bus.

## Goal

One ESP-IDF (C, pinned) firmware image that boots silent, is controllable live over BLE from the
static web page, plays an uploaded 3-motor sequence autonomously across disconnects, and persists
presets/autoplay safely, with host tests covering the pure modules and hardware evidence recorded
for each bench claim.

## Children

| order | ticket | milestone | what it is |
|---|---|---|---|
| 1 | {{F0}} | M2 | ESP-IDF firmware scaffold and host test harness |
| 2 | {{F1}} | M2 | Single-motor hardcoded bring-up firmware (I2S STD, fade, sweep) |
| 3 | {{F2}} | M2 | Synth engine: 3-motor state, waveforms, phase, ramps, limits |
| 4 | {{F5}} | M2 | NimBLE GATT server, command executor and live lease |
| 5 | {{F4}} | M3 | TDM output backend: 8 x 16-bit slots, motors on 0-2 |
| 6 | {{F3}} | M4 | Sequence engine: 128-step RAM buffer, looping, sample-accurate timing |
| 7 | {{F6}} | M4 | Sequence commands over BLE + live-vs-sequence playback semantics |
| 8 | {{F7}} | M4 | NVS presets and power-up autoplay |

## Dependencies

{{F0}} gates {{F1}} and {{F2}}. {{W1}} gates {{F2}} and {{F5}}. {{F3}} needs {{F2}}, {{F6}} needs
{{F3}} and {{F5}}, {{F7}} needs {{F6}}. {{F4}} needs {{F2}} and {{H4}} and is orthogonal to the
sequence work.

## Invariants

The invariants I1-I8 in docs/02-architecture.md §4 (click-free glides, channel independence,
silent inactive slots, autonomous sequence, firmware-enforced limits, fail-safe boot/storage,
leased live output, single protocol source) must hold in every issue's tests.

## Maintenance rule

If a child changes timing, limits, protocol use or memory budget, update that child and the
architecture doc; only touch this parent when the goal changes, a child is added or closed, or a
headline number moves by an order of magnitude.
""",
        "children": ["F0", "F1", "F2", "F5", "F4", "F3", "F6", "F7"],
    },
    {
        "key": "EW",
        "title": "Epic: BLE protocol and Web Bluetooth control app",
        "milestone": "M5",
        "labels": ["area:web", "epic"],
        "body": """## Context

The controller is a static, no-build web page on GitHub Pages using Web Bluetooth (HTTPS + user
gesture; ADR 0004). It talks to the device with a compact versioned binary protocol whose bytes,
parameter model and sequence schema are owned by docs/protocol.md ({{W1}}). The page develops as one
motor panel ({{W4}}), then three slot-aware panels ({{W5}}), then global controls ({{W6}}),
sequence editing/presets ({{W7a}}, {{W7b}}) and a sweep helper ({{W7c}}).

Option research for the parent: for the transport, a binary framed protocol with <=20-byte-safe
chunking and hex fixtures was chosen over JSON or per-parameter characteristics because BLE ATT
payloads may be as small as 20 bytes and both firmware and browser must round-trip identically
(ADR 0003); for the build, vanilla ES modules loaded directly by the browser were chosen over a
bundler/framework (ADR 0004). The rejected options and triggers to revisit are in those ADRs.

## Goal

A static page served from https://alexmi256.github.io/BlueWave/ that connects on a click, controls
three motors live with coalesced updates, edits/uploads/plays looping sequences with truthful device
state, and manages presets/autoplay — with no build step, a Node-tested codec, and hardware test
records.

## Children

| order | ticket | milestone | what it is |
|---|---|---|---|
| 1 | {{W1}} | M2 | Spec: BLE profile, binary protocol, parameter model (docs/protocol.md) |
| 2 | {{W3}} | M2 | JS protocol codec with hex fixtures and Node tests |
| 3 | {{W2}} | M2 | Static web scaffold, Web Bluetooth connect and chunked GATT transport |
| 4 | {{W4}} | M2 | Single-motor live control panel UI (reusable component) |
| 5 | {{W5}} | M3 | Replicate panels for motors 2 and 3 with active-slot awareness |
| 6 | {{W6}} | M4 | Global controls: master amplitude/mute, all-stop, phase linking |
| 7 | {{W7a}} | M4 | Sequence editor: build, upload, play and loop multi-motor steps |
| 8 | {{W7b}} | M4 | Preset library and autoplay UI |
| 9 | {{W7c}} | M5 | Chirp/sweep step generator in the sequence editor |

## Dependencies

{{W1}} gates everything here. {{W2}}/{{W3}} need {{W1}}; {{W4}} needs {{W2}}, {{W3}} and {{F5}};
{{W5}} needs {{W4}} and {{F4}}; {{W6}} needs {{W5}}; {{W7a}} needs {{W3}} and {{F6}}; {{W7b}} needs
{{W7a}} and {{F7}}; {{W7c}} needs {{W7a}}.

## Invariants

- docs/protocol.md is the only protocol source; fixtures, codec, firmware and tests change
  together (I8 in docs/02-architecture.md).
- web/ has no build step, no npm runtime dependencies, no CDN/analytics.
- Live updates are coalesced latest-wins <=20 Hz per motor; device ceilings are never assumed from
  the UI.

## Maintenance rule

If a child changes protocol fields, UI behavior or test expectations, update that child and
docs/protocol.md or docs/02 as appropriate; only touch this parent when the goal changes, a child
is added or closed, or a headline number moves by an order of magnitude.
""",
        "children": ["W1", "W3", "W2", "W4", "W5", "W6", "W7a", "W7b", "W7c"],
    },
    {
        "key": "EM",
        "title": "Epic: Rig mechanics, coupling and sand-pattern lab",
        "milestone": "M5",
        "labels": ["area:mechanics", "epic"],
        "body": """## Context

The physical aim is a plate driven by three voice-coil motors at 120 degrees that can move and
eventually localize/steer sand patterns. Before building the three-motor rig, the basic physical
assumption (can a DualSense LRA visibly pattern sand on a small plate?) is tested in a single-motor
spike ({{ME1}}) during M2 with the F1 drive. After the spike: a 120-degree three-motor mount
({{ME2}}), pattern-catalogue experiments using the W5 panels and W7c sweep helper ({{ME3}}), and
the final enclosure/assembly ({{ME4}}). This epic works to the plate assumptions in brief Q2/Q3
and the thermal limits from {{H5}}.

## Goal

A built, documented rig with three motors positioned at 120 degrees, a reproducible pattern
catalogue (including sequence JSON files), and a standalone enclosed unit that runs for 30 minutes
within the limits recorded in docs/05-hardware.md (updated by H5 empirical temperature checks).

## Children

| order | ticket | milestone | what it is |
|---|---|---|---|
| 1 | {{ME1}} | M2 | Sand-on-plate feasibility spike with one motor |
| 2 | {{ME2}} | M5 | Three-motor plate mount at 120 degrees (design + build) |
| 3 | {{ME3}} | M5 | Three-motor interference experiments and pattern catalogue |
| 4 | {{ME4}} | M5 | Enclosure, power input and final assembly |

## Dependencies

{{ME1}} needs {{F1}}. {{ME2}} needs {{ME1}} and {{H4}}. {{ME3}} needs {{ME2}}, {{W5}} and {{W7c}}.
{{ME4}} needs {{ME2}}, {{H4}} and {{H5}}.

## Invariants

- Motor drive during experiments stays inside the conservative provisional limits in docs/05-hardware.md and the limits recorded by H5 empirical temperature checks; start at <= 10 % initial amplitude and check temperature.
- Every pattern in the catalogue is reproducible from recorded parameters/sequence JSON plus the
  documented plate/media setup.
- Motor polarity and orientation conventions from docs/05-hardware.md and H4 are preserved.

## Maintenance rule

If a child changes the rig geometry, coupling method or catalogue format, update that child and
the mechanical docs; only touch this parent when the goal changes, a child is added or closed, or a
headline number moves by an order of magnitude.
""",
        "children": ["ME1", "ME2", "ME3", "ME4"],
    },
    {
        "key": "ED",
        "title": "Epic: Repository CI, Pages and releases",
        "milestone": "M5",
        "labels": ["area:delivery", "epic"],
        "body": """## Context

The repository is public. CI gates and the GitHub Pages deployment are pulled into M2 (they gate
every earlier code issue), and the first tagged release is the v0.1 finish line. The planning pass
enabled Actions and Pages at repo level (Pages build_type=workflow) but intentionally committed no
workflows or site code; D1 and D2 create them from the actual firmware/web issues they test.

## Goal

Machine-checked firmware build, host tests and web codec tests on every PR; the static web/ site
deployed to GitHub Pages over HTTPS; a v0.1 GitHub Release with checksummed firmware binaries and a
flashing guide verified on a clean host.

## Children

| order | ticket | milestone | what it is |
|---|---|---|---|
| 1 | {{D1}} | M2 | CI workflow: firmware build, host tests and web codec tests |
| 2 | {{D2}} | M2 | Deploy web/ to GitHub Pages via Actions |
| 3 | {{D3}} | M5 | First tagged release: firmware binaries, checksums and flashing guide |

## Dependencies

{{D1}} needs {{F0}} and {{W3}}. {{D2}} needs {{W2}}. {{D3}} needs {{F4}}, {{F7}}, {{W7b}}, {{H5}},
{{D1}} and {{D2}}.

## Invariants

- CI uses the IDF and Node pins from docs/03-conventions.md and runs the same commands documented
  for local use; no secrets are required for build/test/deploy.
- Published claims (CI green, deploy 200, release asset hash) are verified with fresh reads, and
  release assets are staged as a draft and checked anonymously before publishing.

## Maintenance rule

If a child changes workflow triggers, pins or release steps, update that child and docs/03; only
touch this parent when the goal changes, a child is added or closed, or a headline number moves by
an order of magnitude.
""",
        "children": ["D1", "D2", "D3"],
    },
]

CHILDREN = [
    # ------------------------------------------------------------------ HARDWARE
    {
        "key": "H1",
        "title": "Measure FOSTER 643235 motors: impedance, dimensions, polarity and markings",
        "milestone": "M1",
        "labels": ["area:hardware", "spike"],
        "deps": [],
        "body": """## Status

Closed as not planned — decision record (owner decision, 2026-12-18). The owner will not take
multimeter bench measurements. The original measurement scope and acceptance criteria are
withdrawn; this issue is not a gate for {{H3}}, firmware or mechanics.

## Owner decision

FOSTER 643235 (DualSense voice-coil actuator) has no public datasheet; impedance, dimensions, mass,
markings and thermal limits are not bench-measured. Keep the conservative assumptions below and
use empirical checks instead of a measurement pass.

Factual note (2026-12-18; recorded in docs/05-hardware.md and docs/01-research-findings.md): the
owner separately measured coil DC resistance with a 2-wire DMM as 5.1–5.5 ohm across 3 motors
(probe-lead offset not recorded/zeroed; 4th motor and terminal-to-frame insulation not reported).
This closed decision record and its scope otherwise remain unchanged.

## Conservative assumptions in use

- Provisional drive reference remains Foster 639897: 5.7 ohm, 1.0 Vrms, 65 Hz, 28 g (0.175 W
  arithmetic reference). It is explicitly a different part, not a 643235 rating.
- Initial digital amplitude is capped at <= 10 % of full scale; frequency floor is 20 Hz and DC
  drive is forbidden.
- Mounting uses conservative clearance for the motors on hand, with fit checked against the
  physical part during the {{ME2}} build (not a bench measurement gate).
- Polarity is assigned by a consistent lead-colour convention (e.g. red = `+`) when wiring
  M1–M3; any reversed motor is noted and compensated by a 180° phase offset in software.

## Empirical checks replacing measurements

- Electrical/thermal limits: on-device temperature checks in {{H5}} at the conservative <= 10 %
  initial amplitude, raising nothing until temperatures show margin; firmware clamps remain the
  primary protection (R8).
- Presence, wiring and continuity: {{F1}} single-motor bring-up and {{ME1}} sand spike show the
  motor responds and ramps correctly; {{F4}} channel isolation confirms motors 1/2/3 map to
  their intended slots. No per-motor DCR table or bench photos are required.
""",
    },
    {
        "key": "H2",
        "title": "Verify MAX98357A breakouts and TDM channel-strap wiring",
        "milestone": "M1",
        "labels": ["area:hardware"],
        "deps": [],
        "body": """## Status

Closed as not planned — decision record (owner decision, 2026-12-18). No board inspection,
photo pass or continuity/resistance measurement is required. The original measurement scope and
acceptance criteria are withdrawn; this issue is not a gate for {{H3}}, {{H4}} or {{F4}}.

## Owner decision

The MAX98357A breakouts on hand are generic AliExpress boards whose on-board `SD`/`GAIN`
resistors are unverified. No physical verification pass is scheduled: assume the standard
datasheet Table 7 strap wiring for generic modules and verify it empirically in {{F4}}'s
channel-isolation test.

## Conservative assumptions in use

- MAX98357A TDM channel selection follows datasheet Table 7 / AN6643 Table 2: `SD` tied directly
  to `VIN` (SD_MODE direct high); `GAIN` GND / VIN / float selects TDM channels 0 / 1 / 2 =
  motors 1 / 2 / 3; TDM gain is fixed at 12 dB.
- No trace cutting or resistor removal is assumed. Breakouts are assumed to have differential
  BTL `+`/`-` speaker terminals, 5 V VIN supply and the local decoupling in docs/05-hardware.md.
- The same wiring works for `std_bringup` 2-slot I2S (SD high selects the left channel) and
  `tdm8_16`; no rewiring is needed at M3.

## Empirical check replacing measurement

- {{F4}} runs the three-motor TDM channel-isolation test (enable one slot at a time; record the
  3x3 slot-vs-board table and logic-analyzer captures in `docs/media/F4/`).
- If a board selects the wrong channel, follow docs/05-hardware.md section 3: re-check the
  Table 7 straps, or—only with the corresponding firmware change—try the alternate SD pull-up
  band (`RLARGE`: GAIN GND → 5, float → 6, VDD → 7; current GND/VIN/float wiring yields 5/7/6, so
  `tdm8_16`'s slot mask and motor-to-slot mapping must change from slots 0–2 to 5–7), or fall back
  to ADR 0001's two-bus standard-I2S plan rather than hacking around it.
""",
    },
    {
        "key": "H3",
        "title": "Pin map and single-motor wiring, power and safety guide",
        "milestone": "M1",
        "labels": ["area:hardware"],
        "deps": [],
        "body": """## Context

First hardware bring-up needs one motor connected to one amp and the ESP32 with an unambiguous pin
map, a power budget and a power-on checklist. The pin map source is WeAct Studio vendor
schematic/pin documentation for the ESP32-S3 Core N16R8 plus the esptool-identified module
(ESP32-S3, 16 MB flash, 8 MB embedded PSRAM); a physical silkscreen check is optional and not a
gate. {{H1}} and {{H2}} are closed as-not-planned decision records: no multimeter bench
measurements, the provisional 639897 reference (5.7 ohm, 1.0 Vrms, 65 Hz, 28 g) with initial
amplitude <= 10 % full scale, and generic MAX98357A breakout straps assumed until {{F4}}'s
empirical channel-isolation test. The proposed bus pins are GPIO4=WS/LRC, GPIO5=BCLK, GPIO6=DIN
(consecutive pins follow the MAX98357A LRC/BCLK/DIN order; issue #96 swapped the first two roles);
docs/05-hardware.md section 2 lists the constraints (PSRAM, USB, UART, strapping pins to avoid).
This guide is used directly by the bring-up firmware issue {{F1}}.

## Scope

- Record the pin map in `docs/05-hardware.md` section 2 from WeAct vendor schematic/pin
  documentation and the esptool-identified module: confirm GPIO4/5/6 are broken out from those
  sources; identify VIN, 5V/3V3 pins, GND, BOOT/RESET, USB and the on-board RGB LED GPIO; note the
  module identity (ESP32-S3, 16 MB flash, 8 MB embedded PSRAM) and any correction to docs/05
  section 2 from vendor docs. A physical silkscreen check is optional, not a gate; no multimeter
  measurement is required.
- Update `docs/05-hardware.md` with: final pin table (signal, GPIO, pin name, amp pin), pin
  avoidance list with reasons, single-motor wiring table (ESP32 + 5 V supply + one MAX98357A +
  motor), decoupling placement, BTL speaker connection rule, and a power budget calculation from
  the provisional 0.175 W/motor reference plus ESP32/amp headroom with the final PSU rating
  (default 5 V >= 3 A, brief Q4). Mark motor limits provisional/unmeasured (<= 10 % initial
  digital amplitude until {{H5}} empirical temperature checks) and the MAX98357A SD/GAIN straps
  as assumed for generic modules with {{F4}} verification and wrong-channel fallback pointers.
- Write a power-on/bring-up checklist: pre-power visual checks (wiring matches tables, no shorts
  between 5 V/GND, polarity labels, PSU voltage/current limit; no multimeter resistance
  measurements required), first-power steps (amplitude <= 10 % of full scale on the lowest
  setting, current-limited bench supply if available), what to observe, motor/amp temperature
  checks, abort conditions, and where to record the result.
- State that the single-motor wiring is identical to the TDM-ready wiring (SD tied directly to
  VIN, board A1 GAIN to GND), so no rewire is required at M3.

## Acceptance criteria

- [ ] Pin table in `docs/05-hardware.md` section 2 cites WeAct vendor schematic/pin documentation and the esptool-identified module (ESP32-S3, 16 MB flash, 8 MB embedded PSRAM); physical silkscreen check optional, not a gate; no multimeter measurement required.
- [ ] Wiring table lists every net and pin; no amp input exceeds 3.3 V; no motor lead grounded; motor limits marked provisional/unmeasured (<= 10 % initial amplitude until H5 temperature checks) and straps marked assumed for generic modules with F4 test/fallback pointer.
- [ ] Power budget arithmetic shown from the provisional 639897 reference (ESP32 peak + 3 amps at reference + headroom) and PSU rating stated (default: 5 V >= 3 A, brief Q4); no bench measurement gate.
- [ ] Checklist has >= 8 concrete steps including abort conditions and recording location; committed in `docs/05-hardware.md`.
""",
    },
    {
        "key": "H4",
        "title": "Three-motor TDM bus wiring and harness plan",
        "milestone": "M3",
        "labels": ["area:hardware"],
        "deps": ["H3"],
        "body": """## Context

The three-motor rig shares BCLK, WS/LRC and DIN across three MAX98357A boards; each board has its
own speaker pair, its own GAIN strap and a direct SD-to-VIN tie (docs/01-research-findings.md,
docs/05-hardware.md section 3). The breakouts are generic AliExpress boards whose on-board
resistors are unverified ({{H2}} is a closed as-not-planned decision record); the strap table is
assumed for generic modules and {{F4}} empirically verifies channel isolation. This issue turns
the single-motor guide into the full bus build and harness plan, and the resulting harness is
what {{F4}} validates on the bench.

## Scope

- Extend `docs/05-hardware.md` with a net-by-net three-motor wiring table: ESP32 GPIO4 LRC to all
  boards' LRC; GPIO5 to all BCLK; GPIO6 to all DIN (existing wired S3 harnesses swap LRC/BCLK
  wires for issue #96); 5 V distribution to each VIN with local 10 uF +
  0.1 uF and a bulk 470 uF at the distribution point; common GND; SD-to-VIN direct per board; GAIN
  straps A1 GND / A2 VDD / A3 float (assumed for generic modules; note F4 verification and the
  wrong-channel fallback). No breakout board inspection, rework or measurement is required.
- Specify the harness: wire colours, labels `M1/M2/M3` and polarity convention, twisted motor
  pairs, connector types, approximate lengths, strain relief, and optional logic-analyzer test
  points on BCLK/LRC/DIN/GND.
- Compute the final power budget from {{H3}}'s provisional reference (0.175 W/motor, 639897
  reference; peak and typical) and confirm supply/fuse/connector ratings; motor limits stay
  provisional/unmeasured (<= 10 % initial amplitude, {{H5}} temperature checks). List BOM
  additions (caps, wire, connectors, headers) with quantities.
- Document assembly order and a pre-power inspection checklist for the bus (visual check against
  the net table: no shorts between 5 V/GND, shared-line wiring correct, no reversed straps,
  motor leads not grounded; an optional continuity check is not a gate).

## Acceptance criteria

- [ ] Net table lists every connection for U1, A1-A3, M1-M3, PS1 and decoupling; strap table matches docs/05 section 3 (assumed generic-module straps with F4 empirical verification/fallback pointer).
- [ ] Harness plan includes labels/polarity, wire pairs, connectors, lengths and test points.
- [ ] Power budget arithmetic from the provisional reference and selected supply/connector ratings recorded; motor limits marked provisional/unmeasured; BOM included.
- [ ] Pre-power inspection checklist committed in `docs/05-hardware.md` and usable as the build gate for M3 tests; no multimeter measurements required.
""",
    },
    {
        "key": "H5",
        "title": "Measure motor thermal limits and fix firmware drive-ceiling constants",
        "milestone": "M2",
        "labels": ["area:hardware"],
        "deps": ["F1"],
        "body": """## Context

Sand patterns need sustained drive, and voice coils heat. The reference Foster 639897 is rated
1.0 Vrms into 5.7 ohm (0.175 W). Owner-measured FOSTER 643235 coil DC resistance is 5.1–5.5 ohm
across 3 motors (2-wire DMM, 2026-12-18; probe-lead offset not recorded/zeroed; 4th motor and
terminal-frame insulation not reported): at 1.0 Vrms P = V^2/R is 0.182–0.196 W (+4–12 % vs
0.175 W), and the same 0.175 W continuous reference corresponds to Vrms = sqrt(0.175 * R) =
0.945–0.981 V. The 639897 reference remains the provisional drive reference (≈5–12 % delta
bracket); 643235 resonance/frequency response and rated power are still unverified ({{H1}} is a
closed as-not-planned decision record for the other measurement scope). Firmware must enforce a
conservative ceiling (R8), starting at <= 10 % digital amplitude. This issue replaces the
provisional drive constants used by {{F1}} and {{F2}} with empirical on-device temperature checks
and chosen ceiling constants, without requiring further multimeter bench measurements.

## Scope

- With the {{F1}} single-motor bring-up on A1/M1, start at <= 10 % digital full-scale amplitude
  and step through several amplitude and frequency levels in short runs; run at least 5 minutes at
  several levels including the planned ceiling and the lowest usable frequency. Record on-device
  temperature checks (ESP32-S3 internal temperature readings if available plus motor/amp/ambient
  surface temperature observations) and note any harsh buzz/rattle/thermal drift/coil rubbing.
- Use a bench supply with current limit where possible and safe amplitude steps; never exceed the
  provisional 1.0 Vrms/0.175 W reference and never start above <= 10 % digital amplitude until
  short runs plus temperature checks show margin. No multimeter coil voltage/current measurements
  are required.
- Derive: provisional continuous amplitude ceiling (% digital full scale), peak/transient
  allowance, frequency floor/ceiling recommendations (default 20-1000 Hz, brief Q6), minimum ramp
  time, and duty/long-run guidance.
- Record method, ambient conditions, date, table and chosen constants in `docs/05-hardware.md`
  and tell {{F2}}'s limits header what values to use; post a summary comment on this issue.

## Acceptance criteria

- [ ] Measurement table: digital amplitude %, frequency Hz, run duration, on-device/ambient temperature rise vs time, observation per level; conditions and date recorded.
- [ ] Chosen constants (max amplitude %, min/max Hz, min ramp ms) with margin rationale, written in `docs/05-hardware.md` and referenced by the firmware limits header.
- [ ] At least one 5+ minute run at the chosen ceiling with temperature logged under a documented safe limit; failure-symptom list documented.
- [ ] No motor driven above the <= 10 % initial amplitude before a level passed temperature checks; exceptions/decisions recorded in the issue comment; no multimeter bench measurement required.
""",
    },
    # ------------------------------------------------------------------ FIRMWARE
    {
        "key": "F0",
        "title": "Scaffold ESP-IDF firmware project and host test harness",
        "milestone": "M2",
        "labels": ["area:firmware"],
        "deps": [],
        "body": """## Context

First firmware code: the ESP-IDF project must build reproducibly in CI, target the WeAct
ESP32-S3 N16R8, and make the pure logic host-testable before any hardware claim (docs/02
architecture, docs/03 conventions, ADR 0002). CI job {{D1}} will call the commands established
here.

## Scope

- Create `firmware/` as an ESP-IDF project for `esp32s3`, pinned to ESP-IDF v6.1.1 (write
  `firmware/idf-version.txt`; if the chosen stable patch differs, record the exact pin and keep CI
  identical). Default sdkconfig appropriate for the WeAct N16R8 (16 MB flash, octal PSRAM profile).
- Lay out components per docs/02 section 3: pure modules (`protocol`, `synth`, `sequencer`,
  `presets`) with host test targets, and thin ESP-IDF adapters (`i2s_out`, `ble_srv`, app glue) to
  be filled by later issues; an `app_main` skeleton that boots silent and logs the version.
- Add a host build (CMake/CTest with Unity or an equivalent minimal test harness) with one
  placeholder passing test and documented commands; add build/flash commands and target notes to
  `firmware/README.md`.
- Confirm `idf.py build` and `ctest` pass; build outputs stay out of git.

## Acceptance criteria

- [ ] `idf.py set-target esp32s3 && idf.py build` passes with the pinned IDF; pin recorded in `firmware/idf-version.txt`.
- [ ] Component boundaries match docs/02 section 3; pure modules have host test targets; `ctest` runs the placeholder test and passes.
- [ ] No engine/protocol logic beyond compile stubs; no Arduino/PlatformIO files; no external component-registry dependencies.
- [ ] `firmware/README.md` documents build, flash and test commands and the WeAct N16R8 target.
""",
    },
    {
        "key": "F1",
        "title": "Single-motor hardcoded bring-up firmware (I2S STD, fade and sweep)",
        "milestone": "M2",
        "labels": ["area:firmware"],
        "deps": ["F0", "H3"],
        "body": """## Context

This is the prove-it step from the brief: one motor, one MAX98357A and the ESP32 must produce
controlled vibration before any protocol or UI exists. Standard 2-slot I2S is enough and uses the
same board wiring as the final TDM build (docs/05-hardware.md section 3.2). The result feeds
{{H5}} empirical temperature checks and the {{ME1}} sand spike.

## Scope

- Implement the bring-up profile `std_bringup`: I2S0 master TX, Philips standard 2-slot, 16 kHz,
  16-bit, mono in the left slot, no MCLK; pins per the {{H3}} pin map in docs/05 section 2
  (GPIO4 WS/LRC, GPIO5 BCLK, GPIO6 DIN from WeAct vendor docs + esptool-identified module; order
  matches the MAX98357A LRC/BCLK/DIN pinout per issue #96). Provide a
  bring-up app/flag that renders a sine (minimal oscillator is fine here; the full engine is {{F2}}).
- Constants at the top/limits header: frequency and amplitude; start at a conservative amplitude
  (<= 10 % digital full scale) with {{H5}} temperature checks setting any later ceiling; soft
  fade-in/out (ramp >= 100 ms) on start/stop; a configurable slow sweep through a short frequency
  list so {{H5}} and the sand spike can run without code edits beyond constants (documented in a
  comment).
- Capture proof for the record without a logic analyzer: no logic-analyzer/oscilloscope hardware is
  available on the bring-up host, so scope captures are not required and must not be fabricated.
  Instead (a) emit a boot-time serial log on the USB-serial port (115200 baud) reporting the
  compiled `std_bringup` config — profile name, GPIO pins 4/5/6, sample rate 16 kHz, 16-bit
  left-slot layout, start frequency/amplitude, sweep list and firmware version — and (b) record the
  bench observation in the F1 issue comment: owner-confirmed motor vibration at two distinct
  frequency settings, faded start/stop, conservative <= 10 % amplitude, wiring/power path used,
  build commit and date (photos under `docs/media/F1/` optional).

## Acceptance criteria

- [ ] Builds from a clean checkout with the {{F0}} commands and flashes to the WeAct board via the
  host's ESP-IDF esptool over the USB-serial port with verification; no warnings under `-Werror`.
- [ ] `std_bringup` configures I2S0 as Philips 2-slot, 16 kHz, 16-bit, mono in the left slot on
  GPIO4/5/6 (no MCLK); the serial boot log captured from the USB-serial port at 115200 baud reports
  profile, GPIO pins 4/5/6, 16 kHz sample rate, 16-bit left-slot layout, start frequency/amplitude,
  sweep list and version.
- [ ] Owner-observed bench record in the issue comment: motor vibrates at the configured frequency;
  changing to at least 2 distinct frequency constants changes the felt/vibrating pitch as expected;
  start/stop is faded (>= 100 ms) with no sharp click; default amplitude is conservative (<= 10 %)
  and documented; wiring/power path, build commit and date recorded.
- [ ] No logic-analyzer/oscilloscope hardware is available: scope captures are not required for F1
  and must not be fabricated; the serial boot log plus the recorded bench observation are the
  evidence.
- [ ] Sweep list/method supports {{H5}} and the {{ME1}} spike without structural code changes; wiring matches docs/05 section 3 (SD to VIN, A1 GAIN to GND; assumed generic-module straps, verified empirically in F4); no H1/H2 measurement gate.
""",
    },
    {
        "key": "F2",
        "title": "Synth engine: 3-motor state, waveforms, phase, ramps and limits",
        "milestone": "M2",
        "labels": ["area:firmware"],
        "deps": ["F0", "W1"],
        "body": """## Context

Core on-device engine: every later feature (TDM backend, sequence playback, presets, web panels)
builds on the 3-voice synth state and its click-free parameter model. The parameter schema and
units are owned by `docs/protocol.md` ({{W1}}): implement that contract, do not redefine it
(docs/02-architecture.md section 3.2, ADR 0005).

## Scope

- Implement pure C component `synth`: 3 independent voices with state {waveform off/sine/triangle/
  pulse, frequency Hz, amplitude %, phase offset, ramp_ms, enabled/run-stop}; 16 kHz render of 3
  channel buffers; 32-bit phase accumulators and waveform tables; per-voice phase continuity.
- Parameter updates at block boundaries glide frequency/amplitude/phase over ramp_ms per the
  protocol semantics (default pulse = 50 % square, brief Q5); global master amplitude/mute; soft
  start/stop.
- Enforce safety clamps from one limits header (provisional conservative constants <= 10 %
  initial amplitude, 20 Hz floor, 1000 Hz default ceiling until {{H5}} empirical temperature
  checks; comments pointing to docs/05): amplitude ceiling after all scaling, 20 Hz floor
  (zero-Hz request treated as silence), default 1000 Hz ceiling (brief Q6), minimum ramp; keep all
  voices computed even when unfitted (active_mask is an output-backend concern).
- Host tests (ctest): frequency accuracy per waveform, amplitude bounds, phase continuity and
  bounded sample-step across parameter changes/ramp, clamp enforcement, zero output when
  disabled/boot, independence of voices (changing voice 1 never alters voice 2 samples when targets
  are equal), no dynamic allocation in the render path.

## Acceptance criteria

- [ ] State structs, units and enums match `docs/protocol.md` exactly; a protocol change lands with matching tests (invariant I8).
- [ ] ctest suite has named tests covering invariants I1, I2, I3 and I5 (host) and passes; continuity tests assert a bounded sample step rather than an unreviewed ramp curve.
- [ ] 3-voice 16 kHz output tested for frequency/amplitude; every clamp is traceable to the limits header and docs/05.
- [ ] No ESP-IDF calls or heap use in `synth`; builds with `-Wall -Werror`; docs/02 memory note updated if state size differs materially.
""",
    },
    {
        "key": "F3",
        "title": "Sequence engine: 128-step RAM buffer, looping and sample-accurate stepping",
        "milestone": "M4",
        "labels": ["area:firmware"],
        "deps": ["F2"],
        "body": """## Context

Device playback must be autonomous on its own sample clock (requirement R5, docs/02-architecture.md
section 3.5): up to 128 steps in RAM, each with duration_ms plus all 3 motors' parameters, loop
flag/count, seamless looping and atomic replacement of the table. {{F6}} wires the command surface
and {{W7a}} authors sequences against this model.

## Scope

- Implement pure C component `sequencer`: fixed-capacity step table (>= 128 steps; exact packed
  fields per docs/protocol.md), staging buffer + atomic commit, clear/append/commit/start/stop/
  status API; step duration counting on the 16 kHz sample clock; loop semantics per protocol (loop
  true = forever, or repeat count); step-boundary target application with each step's ramp_ms
  glide; last-to-first loop seam using the same glide rules with no gap/click.
- Status snapshot: state (idle/playing/stopped), current step index, loops completed, error code;
  define the API that {{F6}} wires into BLE.
- Host tests (ctest): total duration for a multi-step table equals the sum of steps at 16 kHz;
  step boundaries sample-accurate; loop seam continuity (no gap/discontinuity); atomic commit
  (incomplete/failed commit leaves the active table untouched); reject > 128 steps or invalid
  steps; deterministic stepping; start/stop latency within one render block; memory budget recorded
  in docs/02.

## Acceptance criteria

- [ ] 128-step table handled; oversized/invalid tables rejected without mutating the active table; named ctest cases cover this.
- [ ] Timing test proves sample-accurate duration and a seamless last-to-first loop with bounded discontinuity.
- [ ] Step transitions apply per-step ramp_ms per protocol semantics; transition/stop never exceeds the bounded continuity threshold.
- [ ] Memory budget (table + staging + state) documented in docs/02 section 3.1; no dynamic allocation or ESP-IDF calls in the component.
""",
    },
    {
        "key": "F4",
        "title": "TDM output backend: one I2S bus, 8x16-bit slots, motors on channels 0-2",
        "milestone": "M3",
        "labels": ["area:firmware"],
        "deps": ["F2", "H4"],
        "body": """## Context

Highest technical risk of the project (ADR 0001): moving from 1 to 3 motors on the single shared
I2S bus. ESP32-S3 TDM limits slots by width, so the frame must be 8 x 16-bit (128 BCLK, 16 kHz,
PCM-short WS pulse) with slots 0-2 active and 3-7 zeroed; MAX98357A auto-detects TDM from the
short frame pulse and selects slots 0/1/2 via GAIN straps with SD high. The wiring is {{H4}}.
The breakouts are generic AliExpress modules with unverified on-board resistors ({{H2}} is a
closed as-not-planned decision record), so the strap table is assumed; this issue's empirical
channel-isolation test is the verification that replaces H2. The remaining risk is whether these
modules decode PCM-short TDM reliably.

## Scope

- Implement/complete `i2s_out` profile `tdm8_16` fed from the synth's 3 buffers: ESP-IDF TDM TX
  master, 16 kHz, data width 16, slot width 16, `total_slot = 8`, slot_mask slots 0-2 enabled,
  `skip_mask` false, PCM-short 1-BCLK WS pulse, 128 BCLK/frame, zero in inactive slots, pins
  unchanged (GPIO4/5/6). Keep `std_bringup` selected by compile-time config and report the active
  mask in device info (0b001 vs 0b111).
- On hardware with the {{H4}} harness and three motors: capture BCLK/LRC/DIN, confirm 16 kHz LRCLK,
  128 BCLK/frame, 1-BCLK WS pulse, data in slots 0-2 and zeros in 3-7; run a channel-isolation test
  enabling one motor at a time and record which physical board/motor responds, producing a 3x3
  slot-vs-board table. This test empirically verifies the assumed generic-module SD/GAIN straps;
  no separate breakout inspection or multimeter measurement is required.
- Record scope captures, test method, build commit and date under `docs/media/F4/`; update
  `docs/05-hardware.md` TDM section with confirmed details (or reopen ADR 0001 if it fails).

## Acceptance criteria

- [ ] Logic-analyzer evidence shows 16 kHz LRCLK, 128 BCLK per frame, 1-BCLK frame-sync pulse, non-zero data only in slots 0-2; captures in `docs/media/F4/` with build/wiring/date.
- [ ] Isolation 3x3 table: enabling motor N drives only board N/motor N; the other two are silent below the documented threshold; no pop/click when switching the active voice.
- [ ] Host test asserts frame constants (8 x 16 bits = 128 BCLK, 2.048 MHz at 16 kHz); `tdm8_16` and `std_bringup` share the synth seam; active mask reported correctly for both profiles.
- [ ] If a board selects the wrong channel, check MAX98357A Table 7 straps per docs/05 section 3 and try the alternate SD pull-up band only with the matching firmware change (`RLARGE`: GAIN GND → 5, float → 6, VDD → 7; current GND/VIN/float wiring yields 5/7/6, so change `tdm8_16` slot mask and motor mapping from slots 0–2 to 5–7). If MAX98357A still fails to detect/decode TDM after verifying pulse width, frame length, LRCLK and strap levels: stop, record the failing evidence, reopen ADR 0001 and switch to the two-bus standard-I2S fallback rather than hacking around it.
- [ ] docs/05 TDM section updated with verified status (or fallback documented).
""",
    },
    {
        "key": "F5",
        "title": "BLE GATT server and command executor (NimBLE)",
        "milestone": "M2",
        "labels": ["area:firmware"],
        "deps": ["F2", "W1"],
        "body": """## Context

The web page's only path to the device is BLE GATT; `docs/protocol.md` ({{W1}}) defines the
service/characteristic UUIDs, frame/chunk format, command opcodes and lease semantics. This issue
implements the transport and live-command executor, including the disconnect safety behaviour
(invariant I7 in docs/02-architecture.md).

## Scope

- Implement `ble_srv` with NimBLE: custom 128-bit service, RX command characteristic (write /
  write-without-response), TX status/notify characteristic, read-only info characteristic or INFO
  command; advertise as `BlueWave` with the service UUID; MTU-independent chunk reassembly using
  the protocol frame header/length/CRC (safe with 20-byte ATT payloads); reject/resync malformed,
  oversized, duplicate or CRC-bad chunks without overflow.
- Command dispatch: handle live motor SET/STOP/global, GET_STATUS, PING and INFO per docs/protocol.md
  and enqueue commands to the control/render path to apply at a block boundary; sequence and
  preset opcodes are parsed and answered with the documented not-ready/not-supported error until
  {{F6}}/{{F7}} wire them.
- Lease: refresh on connect/heartbeat/valid live commands; on disconnect or expiry with no started
  sequence, ramp all motors to silence within the protocol timeout; reconnect serves truthful
  info/status. (Until {{F6}} exists there is no sequence to exempt.)
- Host tests (pure `protocol` module): reassembly of valid multi-chunk frames and rejection of
  out-of-order/duplicate/truncated/oversized/bad-CRC frames, error codes, parameter range checks.

## Acceptance criteria

- [ ] Host parser/reassembly tests cover the listed valid and malformed cases and pass under ctest; fuzzed lengths list their cases in the comment and show no overflow.
- [ ] Connection test matrix recorded (nRF Connect or the {{W2}} transport): connect, INFO, PING, live SET each motor, STOP, GET_STATUS, malformed-frame error, notification received, disconnect behavior, reconnect; responses match `docs/protocol.md` bytes.
- [ ] Lease behaviour verified on hardware: severing the link during live output ramps motors to silence within the specified timeout with no click; reconnect works.
- [ ] Sequence/preset-range opcodes return the documented not-ready error and do not alter engine state; code compiles in CI with `-Werror`.
""",
    },
    {
        "key": "F6",
        "title": "Wire sequence commands into BLE and engine playback state",
        "milestone": "M4",
        "labels": ["area:firmware"],
        "deps": ["F3", "F5"],
        "body": """## Context

Sequence upload and autonomous playback are requirements R5/R2 and invariants I4/I7; {{F3}}
provides the RAM engine and {{F5}} the transport. This issue wires the protocol's sequence command
surface end-to-end with chunked, validated, atomic commits and implements the live-vs-sequence
transitions exactly as specified in `docs/protocol.md` ({{W1}}).

## Scope

- Implement SEQ_CLEAR, SEQ_APPEND (chunked steps with per-chunk ACK), SEQ_COMMIT (validates the full
  table atomically), SEQ_START, SEQ_STOP and SEQ_STATUS per protocol; reject incomplete,
  out-of-order or duplicate chunk sequences without affecting the active table.
- Wire sequencer playback into the engine render path at block boundaries: START uses the committed
  table; status notifications follow the protocol policy (state changes plus throttled progress, no
  flooding); sequence playback is exempt from the BLE lease and keeps running across disconnect and
  page close (I4).
- Preemption per protocol: live SET/STOP while a sequence plays stops the sequence (with the
  specified ramp) and enters live mode; leaving sequence mode requires the specified command; test
  live-to-sequence and sequence-to-live transitions.
- Host tests: sequence command state machine, chunk assembly edge cases, preemption transitions,
  status payload content, start/stop timing.

## Acceptance criteria

- [ ] End-to-end hardware test: upload a 4+ step multi-motor sequence from the {{W2}}/{{W3}} transport or nRF Connect, START, verify looping >= 10 loops; close the page/disconnect and observe playback continues looping (evidence in comment/docs/media/F6/ with commit/date).
- [ ] Chunked-upload error path verified: incomplete/corrupt/out-of-order upload leaves the previously active sequence unchanged and returns the specified error; SEQ_COMMIT atomicity confirmed.
- [ ] Preemption transitions (live->sequence, sequence->live via SET/STOP) match `docs/protocol.md` and are tested on host plus recorded on hardware; status notifications conform and are throttled.
- [ ] Host tests for the state machine/edge cases pass in CI; no engine state mutated without a consistent status/ACK.
""",
    },
    {
        "key": "F7",
        "title": "Preset persistence in NVS and power-up autoplay",
        "milestone": "M4",
        "labels": ["area:firmware"],
        "deps": ["F6"],
        "body": """## Context

Requirement R6 and docs/02 section 3.5: presets stored in NVS let a favourite sequence autoplay
on power-up without any web page; absent, corrupt or wrong-version data must fail silent
(invariant I6). Preset commands are part of `docs/protocol.md` ({{W1}}).

## Scope

- Implement the `presets` pure serialization module: versioned blob with magic, length, sequence
  payload and CRC, capacity/size limits; plus an NVS adapter writing to a dedicated namespace;
  host-test serialization, CRC, version and capacity logic.
- Implement protocol commands SAVE_PRESET (name + current sequence), LOAD_PRESET, DELETE_PRESET,
  LIST_PRESETS and SET_AUTOPLAY (plus autoplay status) per protocol; LOAD applies the sequence
  table atomically and reports errors; validate names/limits per spec.
- Boot behaviour: at power-up, if the autoplay flag is set and the stored preset's version, length
  and CRC validate, load and start playback without BLE (fade in only after validation); otherwise
  motors remain silent, no autoplay, and info/status reports the error state deterministically.
- Power-cycle test 10/10 with a saved preset + autoplay on hardware; corrupt-blob test via a test
  build hook or serialized write produces silence + error status, never partial playback.

## Acceptance criteria

- [ ] Named ctest tests for serialization round-trip, CRC corruption, version mismatch, truncation/oversize, capacity limits and delete/list logic pass in CI.
- [ ] Hardware: save a named preset, power-cycle -> autoplay starts after a soft ramp without the web app; load/delete/list work over BLE and survive a power-cycle; 10/10 power cycles reproduce.
- [ ] Corrupt/absent/wrong-version blob scenario verified: all motors silent, no autoplay, documented error reported on reconnect.
- [ ] NVS namespace/partition and size budget documented in docs/02 or docs/05 and in the issue comment; commands match `docs/protocol.md`.
""",
    },
    # ------------------------------------------------------------------ WEB / PROTOCOL
    {
        "key": "W1",
        "title": "Specify BLE profile, binary protocol and motor parameter model (docs/protocol.md)",
        "milestone": "M2",
        "labels": ["area:web"],
        "deps": [],
        "body": """## Context

Single source of truth for everything that crosses the BLE link and the motor parameter model
shared by firmware and web. This must land before the engine, BLE server, transport and codec so
both sides are written and tested against the same bytes (ADRs 0003/0004/0005).

## Scope

- Write `docs/protocol.md`: custom 128-bit GATT service and characteristic UUIDs/properties;
  advertising name and device info fields (name, firmware version, protocol version, sample rate,
  active motor mask, hard safety limits); little-endian frame layout (version, type, sequence,
  length, payload, CRC-16) and chunking rules safe for a 20-byte ATT payload (max frame size, chunk
  ordering/ack semantics, retransmit); error codes; command table with exact args/units/results for
  live control (3 motors: waveform enum including pulse = 50 % square v1 per brief Q5; frequency
  20-1000 Hz with stated resolution; amplitude 0-100 %; phase 0-360 degrees; ramp_ms; run/stop;
  master amplitude/mute; all-stop), INFO/PING/GET_STATUS, sequence ops (CLEAR/APPEND/COMMIT/START/
  STOP/STATUS; <= 128 steps, fields, loop semantics), preset ops (SAVE/LOAD/DELETE/LIST/
  SET_AUTOPLAY), notification schemas and throttling; lease/heartbeat timeout and state-machine
  rules (live lease, sequence exemption, live SET during playback behaviour); reserved/versioning
  rules; explicit non-goals.
- Write at least 8 hex test vectors (request + expected response/status/error): live SET one
  motor; global STOP; GET_STATUS; SEQ_CLEAR; SEQ_APPEND chunk; SEQ_START; malformed CRC frame; an
  out-of-range value. Record brief assumptions inline (Q5, Q6 defaults).

## Acceptance criteria

- [ ] `docs/protocol.md` covers every section above; tables give exact field offsets/sizes, types, units, ranges and defaults.
- [ ] Hex fixtures exist for every command family and include malformed/invalid examples, ready for reuse in `tests/web` and firmware tests.
- [ ] Lease/heartbeat, disconnect and live-vs-sequence preemption rules are stated as testable transitions; boot/idle status schema defined.
- [ ] Self-review note in the PR explains how codec bytes follow from the tables (field sizes add up to frame lengths) with no contradictions; doc committed and linked from README.
""",
    },
    {
        "key": "W2",
        "title": "Static web app scaffold with Web Bluetooth connect and chunked GATT transport",
        "milestone": "M2",
        "labels": ["area:web"],
        "deps": ["W1"],
        "body": """## Context

The controller page must open over HTTPS (GitHub Pages) and talk to the ESP32 with Web Bluetooth,
which requires a secure context and a user-gesture connect. This issue creates the static `web/`
scaffold and the reusable BLE transport layer; UI panels come in {{W4}} and deployment in {{D2}}.

## Scope

- Create `web/`: `index.html`, `css/style.css`, `js/ble.js` (transport) and a minimal app bootstrap;
  no bundler/transpiler/framework/npm runtime deps/CDN/analytics; ES modules loaded natively.
- Implement the Web Bluetooth connect flow per `docs/protocol.md`: capability and secure-context
  check before enabling the button; `navigator.bluetooth.requestDevice` called from click/pointerup
  with a service-UUID filter; connect GATT, discover RX command characteristic and TX notify
  characteristic, enable notifications; expose disconnect and `gattserverdisconnected` handling.
- Implement chunked transport against the protocol framing: split outgoing frames into
  <= 20-byte-safe chunks using the protocol flow control/ACK semantics, reassemble notifications
  into frames, timeouts/retry with bounded attempts, heartbeat/lease refresh timer, typed error
  surfacing with protocol codes; provide a page-level connection/device-info state object.
- Provide the dev path: works on `localhost` (`python -m http.server`) and from Pages HTTPS; plain
  messages for unsupported browsers (e.g. Firefox) and insecure contexts; document local run in
  `web/README.md`.

## Acceptance criteria

- [ ] On Chromium over localhost and the Pages HTTPS URL, Connect is gated on a click, discovers the BlueWave service, connects, sends a frame and receives/decodes a notification (smoke notes recorded; end-to-end against {{F5}} firmware once available).
- [ ] Unsupported/insecure cases show clear text and throw no uncaught errors; no pairing/encryption requested; no build artifacts or npm deps in `web/`.
- [ ] Chunking/ACK/timeout/retry logic has a testable pure boundary (mock characteristic) with tests or documented test cases; heartbeat timer respects the protocol lease timing.
- [ ] `web/README.md` documents structure, local run and Pages URL; no runtime network requests beyond local assets.
""",
    },
    {
        "key": "W3",
        "title": "JS protocol codec with hex fixtures and Node tests",
        "milestone": "M2",
        "labels": ["area:web"],
        "deps": ["W1"],
        "body": """## Context

Every command, response, status and sequence field exchanged with the device must be encoded and
validated identically to the firmware. A pure JS module tested under Node catches byte-level bugs
without a browser/device loop (docs/02 section 5, ADR 0004).

## Scope

- Create `web/js/protocol.js`, a zero-dependency ES module exporting constants from
  `docs/protocol.md` (frame types, opcodes, error codes, limits, waveform enum, field sizes) and
  encoders/decoders for every command, response, status and sequence step, plus frame chunk split/
  reassembly helpers and CRC-16; include argument validation with clear errors and reserved-value
  handling.
- Create `tests/web/protocol.test.mjs` using `node:test` + `node:assert`: assert every hex fixture
  from `docs/protocol.md` in both directions, round-trips, boundary values, invalid/out-of-range
  values, malformed/truncated frames, CRC failure, chunk reassembly cases, sequence max-step
  limits; tests invoke only the module (no DOM, no Web Bluetooth, no Node built-ins inside the
  codec module).
- Keep the module browser-loadable without transpilation (ES2020 syntax); document the test command
  in `web/README.md` or docs/03.

## Acceptance criteria

- [ ] `node --test tests/web/` passes locally with zero npm dependencies; {{D1}} uses the same command.
- [ ] Every `docs/protocol.md` fixture is asserted; a protocol change updates fixture + codec + tests in the same PR (invariant I8).
- [ ] Codec rejects out-of-range/unknown-enum/malformed frames with typed errors; boundary values (128 steps, max frame, amplitude 0/100, phase 0/360) tested.
- [ ] `web/js/protocol.js` imports nothing external and runs unchanged as a browser module.
""",
    },
    {
        "key": "W4",
        "title": "Single-motor live control panel UI",
        "milestone": "M2",
        "labels": ["area:web"],
        "deps": ["W2", "W3", "F5"],
        "body": """## Context

First user-facing control surface: one motor panel (motor 1) with the synth controls the device
supports, built as a reusable component so M3 can replicate it for motors 2 and 3 (requirement R7,
ADR 0005). It uses the {{W2}} transport, {{W3}} codec and the {{F5}} live command path.

## Scope

- Build the page UI: a connection/status header (connect/disconnect, device name/version,
  active-slot mask, errors, and a note that live output stops if disconnected while a started
  sequence keeps playing) and a motor panel for motor 1 with enable/run, waveform select
  (off/sine/triangle/pulse), frequency slider + number entry (Hz), amplitude slider + number (%),
  phase (degrees) and ramp_ms; show units and clamped ranges from device info/protocol limits; the
  state store already holds three motors internally but only panel 0 is rendered here.
- Sending policy: coalesce input events per motor, latest-wins, at most one in-flight update and a
  pending latest value (<= 20 Hz); on connect fetch INFO/status and render defaults from device
  truth; on disconnect disable controls with clear state, keeping last values visible.
- Basic visual quality: simple, purposeful, readable layout; usable at desktop and mobile widths;
  keyboard/touch-accessible labels; device error codes mapped to plain text.

## Acceptance criteria

- [ ] Hardware manual test recorded in the issue (build commit, wiring, date): moving each control changes motor 1's behaviour live; waveform, frequency, amplitude, phase and ramp each demonstrated and noted; rapid slider drags measured/observed to send <= 20 Hz with no queue growth.
- [ ] Clamping and error display work (send max/out-of-range values and observe handling); disconnected, connected-idle and error states are clear; panel is a reusable component bound to a motor index with a 3-motor state shape.
- [ ] Firefox or insecure-context case shows the documented notice; console clean; no build step; screenshot(s) committed under `docs/media/W4/`.
- [ ] UI values/ranges/units match `docs/protocol.md`; the panel does not claim sequence/playing state that the protocol has not implemented (placeholder text acceptable).
""",
    },
    {
        "key": "W5",
        "title": "Replicate panels for motors 2 and 3 with active-slot awareness",
        "milestone": "M3",
        "labels": ["area:web"],
        "deps": ["W4", "F4"],
        "body": """## Context

After {{F4}} proves independent hardware slots, replicate the motor-1 panel into three panels
driven by per-motor state, honouring the device-reported active mask (requirements R4/R7): absent
slots are visibly disabled.

## Scope

- Render three independent motor panels from the per-motor store using the same component; query
  device info/active mask and disable panels for unfitted motors with a clear "not fitted"
  indication; show the slot-to-motor mapping (motor 1 = slot 0, etc.); layout three panels
  responsively (desktop row/columns, mobile stacked) preserving the W4 state/error affordances.
- Per-motor coalescing: each motor keeps its own latest-wins pending value; simultaneous edits on
  different motors do not block or overwrite each other; connection/errors remain single-sourced.
- Handle the single-motor (`0b001`) and three-motor (`0b111`) firmware profiles truthfully from
  reported info rather than UI assumptions.

## Acceptance criteria

- [ ] Hardware test with the 3-motor TDM build: distinct waveform/frequency/amplitude per panel produces simultaneous independent output; panel-to-motor mapping verified by muting/zeroing each motor in turn (comment records build/date; screenshot in `docs/media/W5/`).
- [ ] With a single-motor profile build, panels 2 and 3 are disabled with "not fitted" per the reported active mask; with the 3-motor build all are enabled.
- [ ] Rapid simultaneous slider drags across panels keep per-motor latest-wins <= 20 Hz and do not cross-affect values; state tests cover per-motor independence.
- [ ] Layout usable at mobile width and desktop; no regressions in W4 controls; console clean; no build step.
""",
    },
    {
        "key": "W6",
        "title": "Global controls: master amplitude, all-stop and phase-relative linking",
        "milestone": "M4",
        "labels": ["area:web"],
        "deps": ["W5"],
        "body": """## Context

After independent three-motor control works, the next stage is controls acting across all motors:
master level/mute, all-stop, and relative phase linking so patterns can be steered. This is live
control only and may use only commands defined in `docs/protocol.md` ({{W1}}).

## Scope

- Add a global controls bar: master amplitude (0-100 %, multiplicative on top of per-motor values
  without mutating stored per-motor targets; show effective values), master mute, and all-stop
  (ramps all motors to off via the protocol stop path and latches stopped until explicit restart).
- Add phase linkage: a "lock relative phase" toggle; when enabled, changing any motor's phase
  applies the same delta to the others (preserving offsets), with explicit unlock; display relative
  offsets and offer a single "rotate all phases" control; hide/disable linking when fewer than two
  motors are reported fitted.
- Sending: reuse per-motor/global coalescing <= 20 Hz latest-wins; confirm global actions from
  device status/ACK; if a needed command is missing from `docs/protocol.md`, amend the spec and
  codecs first (invariant I8) rather than sending undocumented bytes.

## Acceptance criteria

- [ ] Hardware manual test recorded (build/date): master amplitude scales all motors without altering per-motor stored values (read back status and restore 100 % to reproduce prior levels); mute silences with a soft ramp; all-stop stops all three with a soft ramp and requires explicit restart.
- [ ] Phase linking verified with >= 2 motors: changing one motor's phase rotates the others by the same delta keeping offsets; unlock stops coupling; rotate-all matches expected phase changes.
- [ ] With the single-motor profile, linking is disabled correctly; no undocumented protocol messages are used; state tests cover link math and master scaling.
- [ ] UI remains usable/responsive at mobile width; console clean; screenshot or note under `docs/media/W6/`.
""",
    },
    {
        "key": "W7a",
        "title": "Sequence editor: build, upload, play and loop multi-motor steps",
        "milestone": "M4",
        "labels": ["area:web"],
        "deps": ["W3", "F6"],
        "body": """## Context

Sequences run on the device ({{F3}}/{{F6}}); the page must let the user compose up to 128 steps
across all three motors, upload them chunked and atomically, play/stop/loop, and make clear when
playback is autonomous. This is the main choreography authoring surface.

## Scope

- Build the sequence editor: a list of steps with add/remove/duplicate/reorder, per-step
  duration_ms and per-motor parameters (waveform, freq, amp, phase, ramp_ms per protocol schema),
  and sequence loop mode/count; validate against protocol limits before upload; show step index
  and duration totals.
- Upload flow using the {{W3}} codec and {{W2}} transport: SEQ_CLEAR, sequential SEQ_APPEND chunks
  with per-chunk ACK and progress, SEQ_COMMIT; cancel/error handling leaves the device in its
  previous state and surfaces the protocol error; Play/Stop for SEQ_START/SEQ_STOP; reflect
  device-reported sequence/playback state rather than optimistic UI; live-vs-sequence mode
  indicator and preemption hint; a clear "playing on the device — safe to close this page" banner
  while a sequence is playing/looping.
- Add JSON import/export of a sequence in the protocol step schema (browser download/upload, no
  server) for saving experiments and feeding the pattern catalogue.

## Acceptance criteria

- [ ] Hardware test: upload a 4+ step three-motor sequence, start, verify looping; close the tab/disconnect and confirm playback continues (recorded in issue/media); reload/reconnect re-syncs status from the device and shows the playing state truthfully.
- [ ] Error path: cancel mid-upload or inject an invalid step -> device returns the specified error/state, the previous active sequence is unaffected, UI shows plain-language error; commit atomicity reflected; controls disabled appropriately when disconnected.
- [ ] JSON export then import round-trips a sequence exactly (all per-step fields and loop mode) and validates against the schema; tests cover the serializer/validator module.
- [ ] Editor works at desktop/mobile widths, no build step, console clean; screenshot under `docs/media/W7a/`; state tests cover live/sequence transitions per protocol.
""",
    },
    {
        "key": "W7b",
        "title": "Preset library and autoplay UI",
        "milestone": "M4",
        "labels": ["area:web"],
        "deps": ["W7a", "F7"],
        "body": """## Context

Presets stored in device NVS ({{F7}}) let a favourite multi-motor sequence start at power-up
without the page; this UI is the only way to manage them, and it must never pretend a save
succeeded before the device confirms it.

## Scope

- Add preset library controls: save the current sequence with a name (validate name/length per
  protocol), list presets read from the device (not browser storage), load a preset with
  confirmation if there are unsaved edits, delete with confirmation, toggle autoplay with an
  explicit warning naming which preset will start at boot, and refresh/error states.
- Surface device errors/corruption states from {{F7}} (corrupt blob, missing preset, version
  mismatch) in plain language without breaking the page; update the list only after device
  ACK/status; never render a stale cached preset list after reconnect.

## Acceptance criteria

- [ ] Hardware: save -> list -> load -> delete recorded with build/date; enabling autoplay then power-cycling the device starts the named preset without the web app (video/log in `docs/media/W7b/`); disabling autoplay stops boot playback.
- [ ] Load/delete confirmations work; interrupting BLE during save/load shows an error and does not falsely list the preset as saved.
- [ ] Corrupt/missing preset path shows the device-reported error clearly; no uncaught console errors; UI state stays consistent after reconnect.
- [ ] Uses only protocol commands (amending the spec first if needed), responsive/no-build, screenshot in `docs/media/W7b/`.
""",
    },
    {
        "key": "W7c",
        "title": "Chirp/sweep step generator in the sequence editor",
        "milestone": "M5",
        "labels": ["area:web"],
        "deps": ["W7a"],
        "body": """## Context

Finding plate resonances needs a frequency sweep over many steps; hand-entering 20-60 steps in
{{W7a}} is error-prone. This helper generates sweep steps with the existing sequence schema and
no firmware change; it is used by the pattern-lab experiments in {{ME3}}.

## Scope

- Add a "Generate sweep" dialog in the sequence editor: inputs for per-motor selection (which
  motors sweep), start Hz, end Hz, total duration, step count or step duration, linear vs
  logarithmic progression, amplitude/phase/ramp, and an optional hold at the end; preview the
  resulting step list/frequencies; insert at the chosen position within the 128-step limit;
  removal/undo is clear.
- Keep the generator a pure JS module with Node tests: linear/log frequency progression formulas,
  clamping to protocol frequency limits, exact step count/total duration, splitting across motors,
  respect of the 128-step cap and documented rounding rules, and insertion into editor state.

## Acceptance criteria

- [ ] Pure generator module and `node --test` cases cover linear/log sweeps, per-motor targets, boundary clamping, the 128-step limit and rounding; generated steps validate through the protocol codec.
- [ ] Dialog previews frequencies/durations and inserts at the chosen index; inserting into a full sequence is prevented with a clear message; removal is possible.
- [ ] A generated sweep is uploaded and run in the pattern-lab experiments (cross-referenced in the {{ME3}} issue/result) without firmware changes.
- [ ] Works from static files at mobile/desktop widths, console clean; screenshot/media under `docs/media/W7c/`.
""",
    },
    # ------------------------------------------------------------------ MECHANICS
    {
        "key": "ME1",
        "title": "Sand-on-plate feasibility spike with a single motor",
        "milestone": "M2",
        "labels": ["area:mechanics", "spike"],
        "deps": ["F1"],
        "body": """## Context

The project's core physical assumption is untested: a DualSense voice-coil actuator may be too
small, or its frequency band wrong, to visibly move/pattern sand on a small plate. This spike
proves or disproves the effect with the simplest rig and the {{F1}} motor drive before the
three-motor mount ({{ME2}}) is built (docs/00-brief.md risks, Q2/Q3 defaults).

## Scope

- Build at least two simple plate rigs from available stock (e.g. ~150 mm 3 mm acrylic and 1.5 mm
  aluminium, or chosen alternatives) with a single motor firmly coupled to the plate underside
  (tape/bolt/clamp or adhesive), consistently recorded; spread dry fine salt/sand lightly on top.
- Use {{F1}} (its frequency-list sweep or single-motor engine) to sweep 20-1000 Hz in documented
  steps at conservative amplitudes respecting docs/05 and {{H5}} pilot limits; keep runs short and
  check motor temperature; test a few amplitude levels at promising frequencies; record plate
  support/mounting (centre, edge, free) and media.
- Record a table per trial: plate material/thickness, motor coupling position, media type/amount,
  frequency step, amplitude, observed behaviour (dead / local dust motion / ripples / Chladni-like
  clusters / localized patch), repeatability; capture photos/short clips into `docs/media/ME1/`;
  write `docs/07-plate-feasibility.md` with method, results, go/no-go and follow-up list (other
  plate materials/thickness, coupling, medium, actuator alternatives such as Foster 639897
  ACOUSTICHAPTIC).

## Acceptance criteria

- [ ] Spike method, plate rig(s), media, amplitude/frequency steps and safety precautions documented.
- [ ] Results table covers >= 2 plate variants across a 20-1000 Hz sweep with observed behaviour and amplitude level; media committed under `docs/media/ME1/` with no personal/identifying content.
- [ ] Explicit go/no-go conclusion: does visible sand motion/pattern formation occur, in which frequency bands/amplitudes and conditions; differences between plate variants noted.
- [ ] `docs/07-plate-feasibility.md` committed with limitations, open questions and next steps; referenced from the {{ME3}} issue or README.
""",
    },
    {
        "key": "ME2",
        "title": "Three-motor plate mount at 120 degrees (v1 design and build)",
        "milestone": "M5",
        "labels": ["area:mechanics"],
        "deps": ["ME1", "H4"],
        "body": """## Context

After the spike, the real rig needs a rigid, repeatable mount placing M1-M3 on a circle at 120
degrees with identical vibration axis and polarity and solid coupling to the plate (brief Q2
assumption: axis normal to the plate; revisit if {{ME1}} says otherwise).

## Scope

- Produce a dimensioned design (SVG drawing and/or STL/3MF plus short notes) under `mechanical/`:
  a base/receiver ring with three motor pockets spaced 120 degrees apart (document ring radius
  relative to plate size), consistent motor orientation, removable plate clamping/attachment,
  clearance for motor leads, optional feet. Use conservative mounting clearance for the FOSTER
  643235 motors on hand ({{H1}} is a closed as-not-planned decision record: dimensions are
  unmeasured) and check fit on the actual motors during the build.
- Define wiring/harness routing and connector mounts aligned with {{H4}} labels M1/M2/M3 and the
  polarity convention; include fasteners/print settings BOM.
- Build/fit the mount: install three motors (or dummy motors if necessary) at 120 +/- 2 degrees,
  verify polarity labels and identical orientation, attach a plate and check rigid coupling;
  document assembly with photos and steps in `docs/05-hardware.md` section 5 or `docs/09-assembly.md`.

## Acceptance criteria

- [ ] Design files committed (STL + dimensioned drawing/SVG) with plate-size/position rationale and the Q2 axis assumption stated.
- [ ] Built mount: three motors seated at 120 +/- 2 degrees (measured/documented), same vibration axis and polarity per labels, no play/rattle; photos in `docs/media/ME2/`.
- [ ] Plate attaches/detaches reproducibly; assembly steps and fastener/print BOM listed; cable routing fits the H4 harness.
- [ ] If the spike suggested a different coupling/axis/material, the design reflects that decision and notes why.
""",
    },
    {
        "key": "ME3",
        "title": "Three-motor interference experiments and pattern catalogue",
        "milestone": "M5",
        "labels": ["area:mechanics"],
        "deps": ["ME2", "W5", "W7c"],
        "body": """## Context

The end-goal experiment: beyond single-motor Chladni patterns, can three motors at 120 degrees
localize or steer sand patterns using independent frequency/amplitude/phase? Uses the {{ME2}} rig,
{{W5}} three-motor controls and the {{W7c}} sweep helper.

## Scope

- Write an experiment protocol in `docs/08-pattern-catalogue.md`: fixed plate/media quantities,
  lighting/camera note, how runs are reset, safety limits from docs/05 and {{H5}}, and how
  parameters are recorded. Run structured trials: single-motor baselines per motor; two-motor pairs
  with phase offsets 0/90/180/270 and amplitude ratios; three-motor phase sets (e.g. 0/120/240,
  0/60/120) and amplitude weightings; use {{W7c}}-generated sweeps where useful and record exact
  per-step values.
- For each entry record: ID, date, plate/media, per-motor freq/amp/phase/ramp and duration,
  sequence JSON file in `patterns/` (protocol schema), observed pattern/patch location,
  repeatability (repeat runs >= 3 for key entries) and media path. Classify global vs
  localized/steered effects and dead/unsatisfactory cases.
- Export the best sequences as JSON via {{W7a}}, verify they import and run; summarize whether
  localization/steering is achievable, with limitations and next experiments.

## Acceptance criteria

- [ ] Protocol documented (setup, media, reset, safety, recording method, repeatability definition).
- [ ] >= 10 catalogue entries with exact parameters and media; at least 3 entries repeated >= 3 times with consistency documented; sequence JSON files in `patterns/` validate against the protocol schema and round-trip in {{W7a}}.
- [ ] Findings explicitly answer whether phase/amplitude differences across 3 motors create localized or steered sand patterns vs single-motor baselines; failed/weak cases included.
- [ ] Catalogue committed as `docs/08-pattern-catalogue.md` with media under `docs/media/ME3/`; references the ME2 rig and build versions.
""",
    },
    {
        "key": "ME4",
        "title": "Enclosure, power input and final assembly",
        "milestone": "M5",
        "labels": ["area:mechanics"],
        "deps": ["ME2", "H4", "H5"],
        "body": """## Context

Final assembly turns the plan into a standalone tabletop rig: an enclosure for the ESP32 board,
three amps, power input and harness, with the plate mount docked or integrated, safe and
serviceable. Uses the {{ME2}} mount, {{H4}} harness and {{H5}} thermal limits.

## Scope

- Design the enclosure (STL/2D drawings + BOM) under `mechanical/`: room for the WeAct ESP32-S3
  board, three MAX98357A boards with decoupling, PSU input connector/switch, harness runs from
  {{H4}}, connectors for motors (or pass-through to the {{ME2}} mount), access for USB flashing/
  BOOT/RESET, ventilation openings, standoffs, strain relief and labels. Keep the plate/motors on
  the M2 mount (docked/removable) unless the design integrates them.
- Document assembly in `docs/09-assembly.md` with step photos, BOM, wiring references to docs/05,
  label plan and pre-power checks. Build one unit end-to-end and run a realistic sequence/preset
  for 30 minutes at typical drive, logging amp/motor/ambient temperatures against the {{H5}}
  limits; verify no exposed conductors, all leads strain-relieved, and no interference with the
  plate/motor coupling.

## Acceptance criteria

- [ ] Design files and BOM committed; dimensions account for the ME2 mount, harness and connectors; USB/BOOT/RESET accessible.
- [ ] Built unit follows `docs/09-assembly.md`; step photos and completed assembly documented; all connectors labelled to match H4 (M1/M2/M3/power) and polarity marked.
- [ ] 30-minute run at a typical sequence drive completes with a temperature log (ambient, motors, amps) under docs/05 limits and documented max/time series; no exposed live conductors; unit survives a power-cycle and autoplay works if F7/D3 features are present.
- [ ] Assembly guide lists tools, fasteners, links to wiring docs and known limitations; media under `docs/media/ME4/`.
""",
    },
    # ------------------------------------------------------------------ DELIVERY
    {
        "key": "D1",
        "title": "CI: firmware build, host tests and web codec tests",
        "milestone": "M2",
        "labels": ["area:delivery"],
        "deps": ["F0", "W3"],
        "body": """## Context

The public repo needs machine-checked gates early (requirement R10); CI lands in M2 so every later
issue is verified by it. Actions is enabled at repo level but no workflow file is committed yet;
this issue creates the first one.

## Scope

- Create `.github/workflows/ci.yml` triggered on `pull_request` and pushes to `main`: job
  `firmware-build` in the pinned `espressif/idf` container matching `firmware/idf-version.txt`
  running `idf.py set-target esp32s3 && idf.py build` in `firmware/`; job `firmware-host-tests`
  running the CMake/CTest host test suite; job `web-tests` with pinned Node >= 22 running
  `node --test tests/web/`; least-privilege read permissions, concurrency cancel-in-progress and
  minimal caching; no secrets.
- Document local equivalents in README/AGENTS and name the three status checks clearly.
- Test both states: a real PR showing three green jobs, and a temporary deliberate failing test
  showing the job goes red (revert before merge; record run URLs in the issue comment).

## Acceptance criteria

- [ ] All three jobs exist and run on a PR once {{F0}}/{{W3}} content is present; successful run URL/ID and durations recorded; total wall time reasonable (target <= 15 min).
- [ ] Deliberate-test-failure run recorded red for the relevant job, then reverted; green again afterwards.
- [ ] Permissions/concurrency are least-privilege; IDF/Node pins match docs/03; no secrets or unnecessary write tokens.
- [ ] Local commands documented and each run once via the documented command; AGENTS.md updated through a PR if conventions changed.
""",
    },
    {
        "key": "D2",
        "title": "Deploy web/ to GitHub Pages via Actions",
        "milestone": "M2",
        "labels": ["area:delivery"],
        "deps": ["W2"],
        "body": """## Context

GitHub Pages is enabled at repo level with `build_type=workflow`, but nothing is published yet;
the web app must be served over HTTPS from Pages for Web Bluetooth (requirement R7). This
workflow publishes the static `web/` directory with no build step.

## Scope

- Create `.github/workflows/pages.yml`: triggers on push to `main` and `workflow_dispatch`;
  permissions `pages: write`, `id-token: write`, `contents: read`; pages concurrency with
  cancel-in-progress false; jobs: configure-pages (`actions/configure-pages`), upload-pages-artifact
  with `path: web/`, deploy-pages in environment `github-pages`; no install/build steps.
- Verify deployment: the workflow run succeeds; `https://alexmi256.github.io/BlueWave/` answers
  HTTP 200 anonymously; `web/index.html` and its ES module assets load with correct MIME over the
  Pages URL (test a module import in the browser); set the repository homepage to the Pages URL
  and add the URL to README; document local run and deploy path.
- Document the required one-time repo settings (Pages source = GitHub Actions) and how the deploy
  environment is protected; store no secrets.

## Acceptance criteria

- [ ] `pages.yml` committed with a static upload (no build step), correct permissions/concurrency; first successful run ID/URL recorded in the issue comment.
- [ ] Anonymous `curl -s -o /dev/null -w '%{http_code}' https://alexmi256.github.io/BlueWave/` returns 200 and a JS module asset loads, verified with no credentials; the page shows the connection UI (not a 404/placeholder).
- [ ] README and repo homepage list the Pages URL; local `python -m http.server` in `web/` still works over localhost.
- [ ] Any Pages API setting change is recorded in the issue comment with the resulting `GET /repos/alexmi256/BlueWave/pages` state.
""",
    },
    {
        "key": "D3",
        "title": "First tagged release: firmware binaries, checksums and flashing guide",
        "milestone": "M5",
        "labels": ["area:delivery"],
        "deps": ["F4", "F7", "W7b", "H5", "D1", "D2"],
        "body": """## Context

Release gate for v0.1 (requirement R10): a newcomer should be able to flash a tagged ESP32-S3
N16R8 image and open the Pages URL, with checksums and a tested guide. Tag only after the
three-motor, sequence/preset, thermal-limit, CI and Pages work has landed, and after {{F4}},
{{F7}}, {{W7b}}, {{H5}}, {{D1}}, {{D2}} are complete.

## Scope

- Define release versioning (e.g. `v0.1.0` matching `BLUEWAVE_VERSION`) and produce a reproducible
  merged firmware image for ESP32-S3 N16R8 (bootloader + partition + app, or documented
  `esptool write_flash` offsets for the IDF build artifacts) via a release workflow or documented
  build steps from the tag; attach the binary(ies) and `SHA256SUMS` to a draft GitHub Release
  first, verify uploaded assets anonymously, then publish. Do not commit binaries to git.
- Write `docs/flashing.md`: prerequisites (esptool, USB cable/drivers), exact commands and
  addresses, how to recover/erase after a failed flash, where to get the web app (Pages URL tied to
  the same tag/commit; state that the page is served from Pages, not the release), steps to
  connect and run a test tone + simple sequence, and the device version check in INFO/status.
- Add a release checklist in docs/04 or AGENTS for future releases: update version, tag the commit
  that passed D1, build, checksums, draft upload, verify, publish, confirm the Pages deploy
  reflects the tagged commit's web app (or record how the pairing is communicated).

## Acceptance criteria

- [ ] Draft-then-publish verified: `v0.1.0` assets downloadable anonymously at their browser URLs; `SHA256SUMS` matches downloaded files and the local build; `gh release view` shows published (not draft) and the tag points to a commit that passed CI.
- [ ] `docs/flashing.md` followed verbatim from a clean host/checkout succeeds: flash, boot, BLE connect from the Pages URL, run test tone and simple sequence; commands/outputs summarized in the issue comment; recovery from a simulated failed flash documented/tested.
- [ ] Device INFO/status reports the release version string matching the tag; release notes link to `docs/flashing.md`, the hardware doc and the web app URL; no binary assets committed to the repository.
- [ ] Release checklist committed; release created only after the dependency issues are complete (verified in the comment).
""",
    },
]

EPIC_BY_KEY = {e["key"]: e for e in EPICS}
CHILD_BY_KEY = {c["key"]: c for c in CHILDREN}
ALL_BY_KEY = {**EPIC_BY_KEY, **CHILD_BY_KEY}
MILESTONE_BY_KEY = {k: (t, d) for k, t, d in MILESTONES}


def all_issue_defs():
    """Epics first (as GitHub parents get created before links), then children in list order."""
    ordering = [EPIC_BY_KEY[e["key"]] for e in EPICS] + CHILDREN
    return ordering


def parent_of(child_key):
    for e in EPICS:
        if child_key in e["children"]:
            return e["key"]
    return None
