# ADR 0004 — Static, no-build web app served from GitHub Pages

- **Status:** Accepted
- **Date:** 2026-12-18

## Context

The controller is a Web Bluetooth page. Web Bluetooth requires a secure context (HTTPS) and must be
opened by a user gesture; GitHub Pages provides HTTPS and is available for a public repository. The
user explicitly wants to avoid a whole build/bundle setup if possible, the UI starts as one motor's
control panel and grows to three panels plus global controls, sequence editing and presets.

## Decision

- `web/` contains plain HTML, CSS and ES modules (no TypeScript, no framework, no bundler, no npm
  runtime dependencies, no external CDNs or analytics). The browser loads the files as committed.
- The protocol codec is one dependency-free ES module (`web/js/protocol.js`) also imported by Node
  built-in tests under `tests/web/`; browser-only code (Web Bluetooth transport, UI) is separate.
- A GitHub Actions workflow (D2) uploads `web/` as the Pages artifact and deploys to
  `https://alexmi256.github.io/BlueWave/` on `main`. Local development is `python -m http.server`
  on localhost (a secure context for Web Bluetooth).
- BLE transport rules stay in one small module: request device on click, filter by service UUID,
  chunked writes with ACK flow control, reconnect/status resync.

## Trade-off

| Option | Why rejected / kept |
|---|---|
| **Chosen:** vanilla ES modules on Pages | Zero install/build; deploys by directory upload; easy to review and patch; Node tests cover the only logic-heavy part (the protocol codec). Cost: no framework conveniences (we write small state/render helpers ourselves); must keep modules tidy as the UI grows. |
| Vite/React (or similar) SPA | Better component tooling, but adds Node toolchain, lockfiles, build step and deployment artifact drift; overkill for ~3 panels and an editor, and the user asked to avoid it. |
| TypeScript compiled in CI | Type safety is attractive, but introduces the build pipeline this project is avoiding; JSDoc annotations can give some editor help at zero build cost. |
| Hosting elsewhere (Netlify/Vercel) or a local file server over HTTP | Pages is free and HTTPS; file:// and plain HTTP are not secure contexts for Web Bluetooth; another host adds accounts/configuration for no gain. |
| PWA with service worker/offline | Nice but not required; adds caching/version-skew bugs while the protocol and UI are changing quickly. Revisit after v0.1. |

## Reopen if

- UI complexity grows past what a few vanilla modules can keep readable (e.g. a full timeline
  editor with rich interactions across multiple views) → consider a small build step, with an ADR
  and preserving the no-framework-if-possible preference.
- GitHub Pages' HTTPS/domain or Actions availability becomes a problem, or custom-domain needs
  appear → move static hosting and update W1/README links.
- A second client (native app, CLI) needs the protocol: the codec spec in `docs/protocol.md` is the
  portable asset; the page remains one client.
