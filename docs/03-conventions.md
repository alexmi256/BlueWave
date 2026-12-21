# 03 — Conventions

Rules the build must follow so a separate session can pick up any issue and land it safely. These
are enforced by review and, where noted, by CI.

## 1. Toolchain and pins

| Area | Tool / version | Where recorded |
|---|---|---|
| Firmware | **ESP-IDF v6.1.1** (latest stable at planning time), C, CMake/`idf.py`, target `esp32s3` (BLE) / `esp32h2` (BLE or Zigbee) | `firmware/idf-version.txt` + CI container tag (set in F0/D1; keep them identical) |
| Zigbee SDK (`BW_TRANSPORT=zigbee`) | **`espressif/esp-zigbee-lib` 2.1.1** (release commit `1c634c9f7ded4e36a9ad3a773b73f089733ad64b`) on the same ESP-IDF v6.1.1 toolchain | `docs/adr/0006-zigbee-sdk-idf.md`, `firmware/components/zigbee_srv/idf_component.yml`, `firmware/dependencies.lock` |
| Firmware CI image | `espressif/idf` release image matching the pinned ESP-IDF | `.github/workflows/ci.yml` (D1) |
| Host tests (firmware) | CMake + CTest + Unity (as bundled with ESP-IDF or a vendored single header accepted by F0); runs in a plain CMake container or the IDF image | `firmware/` CMake host test target |
| Web | Plain HTML/CSS/ES modules; no bundler, no npm dependencies, no CDN | `web/` |
| Web tests | Node.js built-in test runner (`node --test`), Node **22.23.5** (major 22, ≥22) in CI | `tests/web/`, `.github/workflows/ci.yml` |
| Python tooling | Python 3 stdlib only; `gh` CLI authenticated | `tools/` |

Changing a pin requires updating this table and the matching CI configuration in the same PR. Do not
"smooth over" a pin drift silently.

## 2. Repository layout

```
docs/                 plan documents, ADRs, protocol spec (protocol.md via W1), measurement media
tools/                plan.py (issue-graph source), seed_issues.py, seed_dependencies.py
firmware/             ESP-IDF project (F0): components/ or main/ split into pure modules + adapters
  components/<mod>/, components/<mod>/test/  (host tests)
web/                  static site served by Pages: index.html, css/, js/
tests/web/            Node tests for web/js modules
.github/workflows/    ci.yml (D1), pages.yml (D2), release tooling (D3)
docs/media/<issue-id>/  images, scope captures, short videos cited by an issue
```

Pending directories are created by the issue that first needs them, not pre-scaffolded.

## 3. Firmware conventions

- C11, `-Wall -Werror`, no warnings suppressed without a comment in the code explaining why.
- **Pure modules first.** Oscillators, sequencer logic, protocol codec and preset serialization
  take plain structs/buffers, allocate nothing and call no ESP-IDF APIs, so they compile on the host
  and run under `ctest`. Hardware adapters (`i2s_out`, `ble_srv`, NVS glue) stay thin.
- **Fixed-point/rational oscillators:** 32-bit phase accumulator, tables in `const` memory. The
  render path does no `malloc`, no file/NVS I/O, no logging per block, and no blocking calls except
  the I2S DMA write. Floats are allowed only in computations done outside the render loop or
  converted once at parameter-apply time.
- **One limits header** (`safety_limits.h` or equivalent): max frequency, min frequency, amplitude
  ceiling, minimum ramp, sequence step limits, lease timeout. Each constant has a comment pointing
  to the measurement or spec section that sets it (H5, W1, docs/05).
- **Backend seam:** all I2S setup and frame packing lives in `i2s_out`; engine callers never know
  whether the profile is `std_bringup` or `tdm8_16`. Slot count, slot width and sample rate are
  constants in one place and asserted against docs/05-hardware.md in a host test (e.g. 8 slots ×
  16 bit = 128 bits = 2.048 MHz at 16 kHz).
- **Scheduling:** render task at high priority, BLE work off the render task via a queue; apply
  parameter updates at block boundaries; use `auto_clear` on the I2S channel so a stalled task
  outputs silence.
- **Logging:** `ESP_LOGI/W/E` with a small fixed set of tags (`bw.ble`, `bw.i2s`, `bw.seq`,
  `bw.nvs`); no logging inside the render loop; error paths log once with a stable message.
- **Version string:** one `BLUEWAVE_VERSION` macro reported in device info and status and shown in
  the release notes (D3).

## 4. Protocol conventions

- Single source: `docs/protocol.md` (owned by W1). Any change to it lands with updated hex
  fixtures, firmware parser/dispatcher, `web/js/protocol.js`, host tests and Node tests in the same
  PR. No implementation may add a message that the spec does not define.
- Little-endian fields, explicit widths, CRC-16 over the frame, version field checked on every
  frame. Chunking rules must be safe when the ATT payload is only 20 bytes.
- Units are explicit in the names (`_hz`, `_ms`, `_pct`, `_deg`); ranges and reserved values are
  documented with a table; encoder and decoder reject out-of-range values.

## 5. Web conventions

- Zero-build: files in `web/` are loaded by the browser unchanged. ES2020+ modules; do not import
  Node built-ins in browser modules. CSS is plain; no preprocessors; no external fonts/CDNs.
- Codec separation: all byte-level protocol work lives in `web/js/protocol.js` and is unit-tested in
  Node. Browser-only code (`ble.js` etc.) is small and free of protocol constants duplicated from
  the codec.
- Web Bluetooth: secure context check + capability check before enabling Connect; `requestDevice`
  only from a user gesture; filter by the BlueWave service UUID; handle `gattserverdisconnected`
  and reconnect.
- Sending policy: coalesce live updates per motor, latest-wins, ≤20 Hz; one in-flight write; no
  unbounded arrays/queues; sequence chunks sequential with ACK and visible progress.
- UI: semantic HTML, labelled inputs, number boxes paired with sliders for precise values, visible
  units, state shown as text (connected / playing / error code meaning), responsive at mobile width.
  Show hardware-reported `active_mask` and disable absent motor panels. Never claim success before
  the device ACK/status confirms it.
- Errors from the device are shown with both the code and a human-readable explanation from a single
  lookup table maintained with the protocol.

## 6. Testing and evidence

- **Definition of done for an issue:** its acceptance checkboxes are met, host/CI tests pass, and
  anything that says "verified on hardware" has a recorded build commit, wiring, instrument,
  observation and date in the issue comment and `docs/media/<id>/` when media is involved.
- **Host tests required** for every pure module: waveform frequency/amplitude bounds, phase
  continuity, ramp continuity, clamp enforcement; parser round-trip against every protocol fixture,
  malformed/truncated/CRC-error frames; sequencer step timing, loop seam and atomic commit;
  preset serialization CRC/version/capacity.
- **Hardware checks are checklists**, not folklore: a wiring issue's checklist lists the test
  setup, the power-on steps, the expected observation and the abort conditions. Start at low
  amplitude and check temperature before long runs.
- **No unverified claim as verified.** Use the ✅/⬜/❓ marks when recording research or bench
  results; a datasheet fact and a measured fact on our kit are different statements.

## 7. Docs, issues and git

- Document map is in README; `docs/04-delivery-plan.md` carries the issue table. When a pin,
  protocol byte, limit or wiring changes, update the doc in the same PR.
- **Issue graph seeders:** `tools/plan.py` holds milestones, epics, child issues, labels, bodies
  (with `{KEY}` references) and dependency lists. `tools/seed_issues.py` creates/updates issues,
  milestones, labels, sub-issue links and writes `tools/issue-map.json` (gitignored).
  `tools/seed_dependencies.py` reconciles native `blocked_by` edges and verifies them by reading
  them back. Both are idempotent and print what they created/updated plus read-back counts.
- Issue-writing pattern: each epic is a parent with native sub-issues; each child body has
  `## Context`, `## Scope`, `## Acceptance criteria`, `## Dependencies` (`Depends on #N` plain text).
  An assumption from the brief is written inside the owning child as a one-line decision the reader
  can flip.
- **Branches and PRs:** after bootstrap, every change (docs included) is a branch + PR to `main`;
  PR body has plain-text `Closes #N` for the issue it completes; CI must be green; no direct pushes
  to `main`; no force-pushing published history.
- **Commits:** Conventional Commits style, imperative subject ≤72 chars, body explains the "why"
  and cites the issue.
- **Public-repo hygiene:** no credentials, LAN addresses, hostnames, device serials or personal data
  in tracked files. Check photos before committing them under `docs/media/`. Media over a few MB
  should be a short compressed clip rather than a raw video.
