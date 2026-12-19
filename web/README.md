# BlueWave web app

Static, no-build ES modules served from this directory. No bundler, transpiler, framework, npm
runtime dependencies, CDN, analytics or external network requests; the browser loads these files
as committed.

## Files

| Path | Purpose |
|---|---|
| `index.html` | Semantic page: connection/status header, device info and state, reusable motor panel template, sequence placeholder and notes. |
| `css/style.css` | Plain CSS (light/dark scheme, responsive cards, motor controls, visible focus styles). |
| `js/protocol.js` | Protocol v1 codec (frames, chunks, CRC-16, commands, responses, notifications, limits). Zero-dependency ES module shared with Node tests. |
| `js/ble.js` | Web Bluetooth connect flow and chunked GATT transport: service-UUID filter, GATT discovery, Status TX notifications, ≤20-byte chunked writes with Write With Response, bounded retries/timeouts, heartbeat/lease cadence, typed errors. |
| `js/errors.js` | Human-readable explanations for every protocol error code and transport failure kind. |
| `js/store.js` | Tiny synchronous page-state store with subscribers (3-motor state shape). |
| `js/motor-controls.js` | Pure control logic: device-derived limits, clamping/normalisation, `SET_MOTOR`/`SET_RUN` arg builders and the per-motor latest-wins coalescer (≤20 Hz, one in-flight + one pending). |
| `js/motor-panel.js` | Reusable motor panel component bound to a motor index; `buildPanelViewModel` is pure and Node-testable. The page mounts panel 0 (motor 1) only; later issues reuse the same component for indices 1 and 2. |
| `js/app.js` | Page bootstrap: capability/secure-context gate, user-gesture Connect/Disconnect, reads `INFO` and `GET_STATUS` into the 3-motor store, mounts the motor panel, sends coalesced live updates and shows mapped device errors. |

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
- The sequence/playback card is an explicit placeholder: this page does not start or claim a
  playing sequence, and says that a sequence started elsewhere keeps playing if the page
  disconnects.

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
`tests/web/index.js` is the directory entry point Node resolves for the test command.
