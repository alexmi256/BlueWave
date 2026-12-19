# BlueWave web app

Static, no-build ES modules served from this directory. No bundler, transpiler, framework, npm
runtime dependencies, CDN, analytics or external network requests; the browser loads these files
as committed.

## Files

| Path | Purpose |
|---|---|
| `index.html` | Semantic page scaffold: connection card, device info, device state and safety notes. |
| `css/style.css` | Plain CSS (light/dark scheme, responsive cards, visible focus styles). |
| `js/protocol.js` | Protocol v1 codec (frames, chunks, CRC-16, commands, responses, notifications, limits). Zero-dependency ES module shared with Node tests. |
| `js/ble.js` | Web Bluetooth connect flow and chunked GATT transport: service-UUID filter, GATT discovery, Status TX notifications, ≤20-byte chunked writes with Write With Response, bounded retries/timeouts, heartbeat/lease cadence, typed errors. |
| `js/errors.js` | Human-readable explanations for every protocol error code and transport failure kind. |
| `js/store.js` | Tiny synchronous page-state store with subscribers. |
| `js/app.js` | Minimal bootstrap: capability/secure-context gate, user-gesture Connect/Disconnect, reads `INFO` and `GET_STATUS`, shows notifications and errors. Control panels arrive in later issues. |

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
`INFO`/`GET_STATUS`, notifications, error rendering and heartbeat when `INFO` fails).
`tests/web/index.js` is the directory entry point Node resolves for the test command.
