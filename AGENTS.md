# AGENTS.md — BlueWave

This file is the ground rules for anyone (human or agent) working in this repository. Read it before
changing files, filing issues, or claiming a result. The project is public.

## What this repository is

BlueWave is a planning-first hardware/software project: a plate driven by three PS5 DualSense
voice-coil actuators (FOSTER 643235), each behind a MAX98357A I2S amplifier, all on one ESP32-S3
TDM bus, controlled over BLE from a static GitHub Pages web app.

The plan lives in `docs/`; the build sequence lives in the GitHub issue graph, generated from
`tools/plan.py`. **Do not invent a new architecture in code.** Read `docs/02-architecture.md` and
`docs/05-hardware.md` first, and work against an issue.

## Where things are

| Path | Contents |
|---|---|
| `docs/00-brief.md` | requirements, refusals, open questions |
| `docs/01-research-findings.md` | verified/inferred/unknown facts with sources |
| `docs/02-architecture.md` | layers, ownership, invariants, failure modes |
| `docs/03-conventions.md` | tooling and coding rules |
| `docs/04-delivery-plan.md` | milestones and issue map |
| `docs/05-hardware.md` | pins, wiring, MAX98357A TDM straps, power, drive limits |
| `docs/adr/` | decision records |
| `docs/protocol.md` | BLE profile, binary protocol, chunking, command bytes, parameter model, lease/state rules and hex fixtures |
| `firmware/` | **to be created by issue F0** — ESP-IDF project (C) |
| `web/` | **to be created by issue W2** — static HTML/CSS/ES modules, no build step |
| `tests/web/` | **to be created by issue W3** — Node built-in test runner tests for the codec |
| `tools/plan.py`, `tools/seed_issues.py`, `tools/seed_dependencies.py` | issue-graph source of truth and seeders |
| `.github/workflows/ci.yml` | CI checks: `firmware-build`, `firmware-host-tests`, `web-tests` |
| `docs/media/<issue-id>/` | photos, scope captures, videos referenced by issues |

## Ground rules

1. **Plan first; code only against an issue.** If work is not covered by an issue, file one (via
   `tools/plan.py` and the seeders) before implementing, and say which issue the change serves.
2. **Never claim a hardware result you did not measure.** Record method, conditions, date and
   numbers in `docs/` (or `docs/media/<id>/`). Mark claims ✅ verified / ⬜ inferred / ❓ unknown, as
   in `docs/01-research-findings.md`. A datasheet statement is not a bench result on our parts.
3. **All issue bodies, milestones, labels, sub-issue links and `blocked_by` edges come from the
   seeders.** Edit `tools/plan.py`, re-run `tools/seed_issues.py` then `tools/seed_dependencies.py`,
   and verify with fresh reads. Do not hand-edit an issue body on GitHub and leave the seeder stale.
   A body that mentions an issue uses `{KEY}` placeholders in `plan.py`; the seeder substitutes `#N`.
4. **Any file an issue links to must exist on `origin/main` before the issue cites it.** Commit and
   push docs first, then seed/edit issues.
5. **Branch and PR.** After repository bootstrap, every change — docs included — goes on a branch
   and through a pull request to `main` with CI green. PR bodies contain a plain-text `Closes #N`
   (never inside backticks) when they resolve an issue. If a write to a remote is refused pending
   approval, stop and report; do not retry through another remote.
6. **Public repository hygiene.** No secrets, tokens, account identifiers, LAN addresses or hostnames
   in tracked files. No captured personal data. Recorded measurements are fine; redact anything
   identifying with a note saying what changed.
7. **Docs stay in sync with reality.** A change to pins, wiring, channel straps, drive ceilings,
   protocol bytes, or sample rates updates the relevant `docs/` file in the same PR. If you disprove
   a sentence in `docs/`, correct every place that repeats it — do not append a caveat.

## Hardware & safety rules (non-negotiable)

- **Drive ceilings live in one place in firmware** (a single limits header) and are backed by the
  measurement issue H5 / M1. Never raise a ceiling or bypass a clamp to get a bigger effect without a
  new measurement recorded in `docs/05-hardware.md`.
- **No DC and no sub-20 Hz drive.** Frequency range starts at 20 Hz; zero/off means silence.
- **Soft start/stop and glides are mandatory** (`ramp_ms`); never step amplitude or frequency
  abruptly. Clicks are both an audible artefact and a mechanical/power stress.
- **Live output is leased to the BLE link.** On disconnect or heartbeat timeout the engine ramps all
  motors to silence; only an explicitly STARTed sequence keeps playing without a link. Do not remove
  this behaviour without updating `docs/02-architecture.md` and the protocol spec.
- **Test low first.** First power-on of any new wiring uses a current-limited supply if available,
  the documented minimum amplitude, and one motor at a time. Check motor DCR before connecting.
- **BTL outputs are differential:** never connect either motor lead to ground. Each MAX98357A drives
  only its own motor between `+` and `-`.
- **TDM channel straps are per board:** with `SD` tied directly to the amp's `VDD` (VIN), `GAIN` to
  GND = channel 0 (motor 1), `GAIN` to VDD = channel 1 (motor 2), `GAIN` floating = channel 2
  (motor 3). The generic AliExpress breakouts' resistors are unverified (H2 is a closed decision
  record); verify any change against the datasheet Table 7 and the empirical channel-isolation test
  in F4.
- **Do not rewire a powered circuit.** Power down, label, then change one thing and re-test.

## Firmware rules (ESP-IDF, C)

- Pin ESP-IDF in one place (currently v6.1.1 per `docs/03-conventions.md`; F0 records the exact
  version and matching Docker tag). Builds must work with the matched `espressif/idf` image; no
  network access at build time beyond the image.
- Keep pure logic (oscillators, sequencer, protocol codec, preset serialization) free of ESP-IDF
  calls and host-testable under `ctest`. Do not allocate in the render path; no blocking calls from
  the audio/render task other than its DMA write; `-Wall -Werror`.
- I2S configuration lives in one backend module with named profiles:
  `std_bringup` (2-slot I2S, 16 kHz, 16-bit) and `tdm8_16` (8 slots × 16-bit, PCM-short frame sync,
  128 BCLK/frame, all 8 slots enabled, inactive slots zero). The MAX98357A TDM frame must stay
  128 BCLK at 16-bit slots — see ADR 0001 and `docs/05-hardware.md`.
- BLE is NimBLE (bundled with ESP-IDF). The web app is the only client. No pairing/security; the
  device is not a security boundary. Document that in `docs/protocol.md` if it changes.
- The engine computes a 3-motor model always; the hardware profile reports which slots are fitted.
  Do not add a separate single-motor code path in the protocol or state model.

## Protocol rules

- `docs/protocol.md` is the single source of truth for GATT UUIDs, frame layout, chunking, command
  opcodes/args, parameter units/ranges, sequence schema, status and lease/preemption semantics.
- A protocol change lands with: updated `docs/protocol.md` (including hex fixtures), firmware parser
  and dispatcher, JS codec (`web/js/protocol.js`), host tests and Node tests — all in the same PR.
- Little-endian, versioned frames, CRC-16, ≤20-byte-safe chunked writes. Never invent a message that
  is not in the spec; amend the spec first.

## Web rules (static, no build)

- `web/` is plain HTML, CSS and ES modules loaded directly by the browser. **No bundler, no
  transpiler, no framework, no npm runtime dependencies, no CDN/analytics.** Tests use Node's
  built-in test runner only (`node --test tests/web/`).
- Web Bluetooth needs a secure context (GitHub Pages is HTTPS) and must be requested from a user
  gesture (`click`/`pointerup`). The page must explain unsupported browsers and insecure contexts
  plainly instead of failing silently.
- Live control updates are coalesced (latest-wins, ≤20 Hz per motor); never build an unbounded send
  queue. The device enforces ceilings regardless of what the UI sends; UI must show reported errors.
- Keep the UI simple, responsive and purposeful; use semantic controls, labels and keyboard access.

## Testing & evidence

- Host tests: `ctest` under `firmware/` for pure modules; `node --test tests/web/` for the codec and
  generators; CI builds firmware in the pinned IDF container. CI is defined in
  `.github/workflows/ci.yml` with three checks — `firmware-build`, `firmware-host-tests` and
  `web-tests` — and `bash tools/check.sh` runs all three locally after exporting ESP-IDF v6.1.1
  (individual commands are in `README.md`).
- Hardware verification: every issue whose acceptance says "verified on hardware" records the build
  commit, wiring used, instrument (logic analyzer / meter / camera), raw observation and date in the
  issue comment and `docs/media/<id>/`. A green build is not a hardware result.
- Seeder verification: after running the seeders, read back counts with `gh` (issues per milestone,
  each epic's sub-issue list, each blocked issue's `blocked_by` list) and report those numbers.

## Git conventions

- Conventional-commit style subjects (`feat:`, `fix:`, `docs:`, `ci:`, `chore:`, `refactor:`).
- Small, reviewable commits; one logical change per PR. Do not commit build outputs, binaries,
  `node_modules/`, or `docs/media` files over a few MB without checking (prefer a link/animation).
- Never force-push `main` or rewrite published history. Do not push to `main` directly once the
  bootstrap is done.
