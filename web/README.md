# BlueWave web app

Static, no-build ES modules served from this directory. No bundler, npm dependencies or CDN.

## Protocol codec tests

The protocol codec in `js/protocol.js` is unit-tested with Node's built-in test runner and no
npm dependencies (Node >= 22):

```sh
node --test tests/web/
```

`tests/web/protocol.test.mjs` imports only `web/js/protocol.js` and `node:test`/`node:assert`;
`tests/web/index.js` is the directory entry point Node resolves for that command.
