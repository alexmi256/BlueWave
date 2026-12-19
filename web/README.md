# BlueWave web app

Static, no-build ES modules served from this directory. No bundler, transpiler, framework, npm
runtime dependencies, CDN, analytics or external network requests; the browser loads these files
as committed.

## Files

| Path | Purpose |
|---|---|
| `index.html` | Semantic page: connection/status header, device info and state, reusable motor panel template, sequence editor/playback card and template, and notes. |
| `css/style.css` | Plain CSS (light/dark scheme, responsive cards, motor controls, visible focus styles). |
| `js/protocol.js` | Protocol v1 codec (frames, chunks, CRC-16, commands, responses, notifications, limits). Zero-dependency ES module shared with Node tests. |
| `js/ble.js` | Web Bluetooth connect flow and chunked GATT transport: service-UUID filter, GATT discovery, Status TX notifications, ≤20-byte chunked writes with Write With Response, bounded retries/timeouts, heartbeat/lease cadence, typed errors. |
| `js/errors.js` | Human-readable explanations for every protocol error code and transport failure kind. |
| `js/store.js` | Tiny synchronous page-state store with subscribers (3-motor state shape). |
| `js/motor-controls.js` | Pure control logic: device-derived limits, clamping/normalisation, `SET_MOTOR`/`SET_RUN` arg builders and the per-motor latest-wins coalescer (≤20 Hz, one in-flight + one pending). |
| `js/motor-panel.js` | Reusable motor panel component bound to a motor index; `buildPanelViewModel` is pure and Node-testable. The page mounts panel 0 (motor 1) only; later issues reuse the same component for indices 1 and 2. |
| `js/sequence-model.js` | Pure sequence-editor model: up to 128 steps across all 3 motors, duration/loop operations, device-derived limits/clamping, protocol validation, duration totals, and the strict JSON import/export document schema. |
| `js/sequence-device.js` | Pure staged upload planner/executor (`SEQ_CLEAR` → sequential acknowledged `SEQ_APPEND` batches of ≤8 steps → atomic `SEQ_COMMIT`, cancel/error handling) and device-reported sequence/playback view model (banner, live-vs-sequence state, preemption hint, disabled states). |
| `js/sequence-editor.js` | Sequence editor DOM component: step list (add/remove/duplicate/move), per-step duration and 3-motor controls, loop mode/count, validation summary, JSON import/export, upload progress/cancel, Play/Stop buttons and truthful playing banner. |
| `js/app.js` | Page bootstrap: capability/secure-context gate, user-gesture Connect/Disconnect, reads `INFO` and `GET_STATUS` into the 3-motor store, mounts the motor panel and sequence editor, sends coalesced live updates and sequence commands, re-reads status after sequence actions, and shows mapped device errors. |

## Run locally

Web Bluetooth requires a secure context. `localhost` counts as secure, so from the repository root:

```sh
python3 -m http.server 8000 --directory web
```

Or from inside `web/`:

```sh
python -m http.server 8000
```

Open `http://localhost:8000/` in Chrome or Edge, then click **Connect** and choose the `BlueWave`
device.

Unsupported browsers (for example Firefox or Safari, which lack Web Bluetooth) and insecure
contexts (plain HTTP on a LAN address, `file://`) show a plain-language message, keep **Connect**
disabled and throw no uncaught errors. No pairing, bonding or encryption is requested in protocol
v1. The connect handler calls `navigator.bluetooth.requestDevice` synchronously from the click
gesture with `filters: [{ services: [SERVICE_UUID] }]`, discovers Command RX and Status TX, enables
Status TX notifications before commands, and handles `gattserverdisconnected`.

## Motor panel

One reusable panel is rendered for motor 1 (state index 0, TDM slot 0). The store always carries
all three motors; the same component accepts any index for the later 3-motor layout.

- Controls: Enable / run, waveform select (Off, Sine, Triangle, Pulse 50 % square), frequency
  slider + number (Hz), amplitude slider + number (%), phase slider + number (°), and ramp/glide
  slider + number (ms). Units and clamped ranges come from `INFO` when connected (frequency,
  ramp and amplitude ceiling) and protocol defaults before `INFO` is read. Requested amplitude
  stays in the protocol's 0–100 % range; the page shows the firmware's reported
  `max_amplitude_pct` ceiling and lets the device apply it.
- Enable / run maps to the protocol without extra wire state: enabling uses the chosen non-off
  waveform, asks for `SET_RUN(1, ramp_ms)` when needed, and sends `SET_MOTOR`; disabling sends
  `SET_MOTOR` with `waveform=Off` while retaining the stored frequency/amplitude/phase/ramp.
- Input edits are clamped before sending (out-of-range number entries clamp on change/Enter) and
  coalesced per motor: latest-wins, at most one update in flight and one pending latest value,
  spaced by at least 50 ms (≤20 updates/s). No queue grows with input events.
- On connect the page reads `INFO` and `GET_STATUS` and renders the device-reported motor values
  and limits. On disconnect controls lock, device info/status clear, and the last panel values
  stay visible. Device error codes are shown with the protocol name, hex code and plain-language
  meaning; notifications and command failures surface in the header alert.
## Sequence editor, upload and playback

- Steps are edited as a local document (up to `DeviceInfo.max_sequence_steps`, default 128) with
  add, remove, duplicate, move up/down and per-step `duration_ms` (1..65535) plus all three motors'
  `waveform`, `frequency_hz`, `amplitude_pct`, `phase_deg` and `ramp_ms` (protocol v1 step schema,
  clamped to reported device limits). Step index, per-step start time and sequence duration totals
  are shown. Editing and JSON import/export work while disconnected; device actions lock without a
  connection.
- Compact-editor deviation from `docs/03-conventions.md` §5: the live motor panel pairs sliders
  with number boxes, but each sequence step uses labelled number inputs only for its duration and
  three motors so a multi-step (up to 128-step) editor stays usable and responsive on mobile; every
  input still shows units, min/max limits and accessible labels, and values are clamped to the
  reported device limits.
- Sequence loop metadata is `loop_mode` 0 ONCE / 1 REPEAT / 2 FOREVER with `loop_count` 1..65535 for
  REPEAT and 0 otherwise. Validation follows `docs/protocol.md` §5.1/§7.3.1/§7.3.4; invalid
  sequences are rejected before any command is sent.
- Upload validates first, then sends `SEQ_CLEAR`, sequential `SEQ_APPEND` batches (≤8 steps each,
  each awaited to its RESPONSE ACK through the chunked transport) and finally `SEQ_COMMIT` with
  progress. Cancel stops before `SEQ_COMMIT` (atomic commit cannot be cancelled once sent), and a
  device error or cancel leaves the previous active sequence untouched; errors are shown with the
  protocol code/name and plain-language meaning from `errors.js`. Cancellation (and pre-commit
  failure) leaves any partially appended steps in the device's independent staging buffer until the
  next upload's opening `SEQ_CLEAR` resets it; the active table and playback are untouched. If
  `SEQ_COMMIT` itself fails or times out, the page reports that the commit result is unconfirmed and
  refreshes device status rather than claiming the old sequence is still active. After upload the
  page re-reads `GET_STATUS` rather than optimistically changing playback state.
- Play/Stop send `SEQ_START`/`SEQ_STOP` and re-read device status. The mode indicator, device
  sequence summary and "Sequence playing on the device — safe to close this page" banner are driven
  only by device-reported `Status` (responses/notifications); the preemption hint explains that live
  motor/global/run commands preempt a sequence and that a playing sequence must be stopped before
  uploading a new one.
- JSON files are downloaded/uploaded in the browser only (no server). The export document is:
  `{ "format": "bluewave-sequence", "version": 1, "loop_mode": <0|1|2>, "loop_count": <int>, "steps": [ { "duration_ms": <int>, "motors": [ { "waveform": <0..3>, "frequency_hz": <int>, "amplitude_pct": <int>, "phase_deg": <int>, "ramp_ms": <int> }, ×3 ] } ] }`.
  Import requires exactly that schema, validates limits against the connected device `INFO` (or
  protocol defaults), canonicalises protocol normalisation (e.g. phase 360 → 0, ramp <20 → 20) and
  rejects extra/missing fields with a plain error without changing the current editor sequence.

## Deploy to GitHub Pages

The live site is `https://alexmi256.github.io/BlueWave/`, served from the `web/` directory unchanged
by [`.github/workflows/pages.yml`](../.github/workflows/pages.yml). The workflow runs on every push
to `main` and on manual `workflow_dispatch`; it checks out the repository, runs
`actions/configure-pages`, uploads `web/` with `actions/upload-pages-artifact`
(`path: web/`), and deploys with `actions/deploy-pages` into the `github-pages` environment. There is
no install, build, or bundle step and no secrets are stored or used.

Permissions are least-privilege (`contents: read`, `pages: write`, `id-token: write`) and the
`pages` concurrency group uses `cancel-in-progress: false` so an in-flight deployment is never
cancelled.

### Required one-time repository settings

- **Settings → Pages → Build and deployment → Source:** `GitHub Actions` (the Pages API reports
  `"build_type": "workflow"` for `GET /repos/alexmi256/BlueWave/pages`).
- **Settings → Pages:** the custom domain and HTTPS enforcement stay at the defaults
  (`https_enforced: true`, no custom domain).
- **Settings → Environments → `github-pages`:** the deployment branch policy is a custom branch
  policy allowing only `main`; `actions/deploy-pages` in the workflow above is the sole deploy path.
  The workflow requests `id-token: write` only for that OIDC-authenticated deployment. No required
  reviewers are configured, so a push to `main` deploys without manual approval (add a reviewer or
  wait timer in this environment if approval is ever wanted).
- **Repository homepage:** set to `https://alexmi256.github.io/BlueWave/`.
- No repository secrets, variables, or tokens are required.

To redeploy without a new commit, open **Actions → Deploy Pages → Run workflow** on `main` (or run
`gh workflow run pages.yml --ref main`). The run's deploy step exposes the page URL, and the site
can be checked anonymously with:

```sh
curl -s -o /dev/null -w '%{http_code}\n' https://alexmi256.github.io/BlueWave/
```

## Transport behaviour

- Outgoing frames from `protocol.js` are split into offset-prefixed chunks of at most 20 bytes
  (≤18 data bytes) and written sequentially with ATT Write With Response so each chunk is
  acknowledged before the next.
- A failed chunk write is retried at the same offset (the device ignores an exact duplicate chunk)
  up to a bounded attempt count. A missing response times out and retries the whole frame only for
  the idempotent commands listed in `protocol.md`; `SEQ_APPEND` is not blindly retried (resync with
  `SEQ_STATUS` first). A bounded FIFO serializes commands and rejects overflow.
- Incoming Status TX notifications are reassembled with `ChunkAssembler`; responses are matched by
  `seq`, STATUS notifications update the page state, and duplicate/out-of-order/corrupt chunks
  surface typed protocol error codes without throwing uncaught exceptions.
- Heartbeat cadence comes from the reported lease timeout: `min(1000 ms, floor(lease / 3))`, so the
  default 3000 ms lease pings every 1000 ms. A heartbeat tick is skipped while another command is in
  flight and rescheduled after it completes. Disconnect aborts active/queued commands, stops the
  heartbeat and clears timers.
- The page notes that live output stops shortly after a disconnect and that only an explicitly
  STARTed sequence keeps playing on the device.

## Tests

All web tests use Node's built-in test runner and no npm dependencies (Node >= 22):

```sh
node --test tests/web/
```

`tests/web/protocol.test.mjs` covers the protocol codec and hex fixtures. `tests/web/ble.test.mjs`
covers the pure transport boundary with a mock characteristic and manual timers: chunking, ACK
ordering/retries, write and response timeouts, frame retries, `SEQ_APPEND` non-retry, notification
reassembly, bounded queue, heartbeat cadence/skip/stop, disconnect, environment gating, the connect
flow with a fake navigator, the page-state store and the `initApp` bootstrap path (click gating,
`INFO`/`GET_STATUS`, notifications, error rendering, motor-state preservation and heartbeat when
`INFO` fails). `tests/web/motor-panel.test.mjs` covers panel limits/clamping, `SET_MOTOR`/`SET_RUN`
mapping, 3-motor index binding, view-model disabled/preserved states, plain-language error
mapping, per-motor coalescing (latest-wins, ≤20 Hz, single in-flight, independent slots, cancel),
encoded live update frames, and template mounting/control event wiring with the minimal fake-DOM
helper in `tests/web/fake-dom.mjs`. `tests/web/ble.test.mjs` also exercises the mounted panel
through `initApp` (waveform enable sends `SET_MOTOR` + `SET_RUN`, failed updates roll back to the
last device-confirmed motor values with a plain-language error, and disconnect clears errors).
`tests/web/sequence.test.mjs` covers sequence limits/clamping, step add/remove/duplicate/reorder,
duration totals, loop validation, strict JSON export/import round-trip and schema rejection,
upload ordering/ACK sequencing/cancel/error paths with active-table preservation, device-reported
live/sequence/stopped/idle view states, banner truthfulness, preemption hints, disabled offline
and upload states, and mounted editor DOM interactions (including JSON import/export and
upload/play/stop callbacks) using the fake-DOM sequence template. It also drives `initApp` end to
end over a fake GATT responder for upload/play/stop, disconnect/reconnect resync, cancel during a
delayed append, commit-stage and append errors, and disconnect during an upload.
`tests/web/index.js` is the directory entry point Node resolves for the test command.
