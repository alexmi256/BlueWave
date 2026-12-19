# W7a — sequence editor media

- `sequence-editor-desktop.png`, `sequence-editor-mobile.png`: real screenshots of the static
  `web/` page rendered in headless Chromium 159 at 1280 px and 390 px viewport widths with two
  steps added through the page controls (the sequence editor is usable offline; upload/play/stop
  controls are disabled because no device is connected in these captures).
- A headless Chromium mock-GATT smoke (same static files served locally) exercised connect,
  INFO/GET_STATUS, SEQ_CLEAR/SEQ_APPEND/SEQ_COMMIT upload, SEQ_START/SEQ_STOP, disconnect and
  reconnect while the mock device kept playing, cancel mid-upload, and an injected
  `ERR_OUT_OF_RANGE` append failure; the page reported device status truthfully and logged no
  console/page errors. No external network requests were made.
- These are browser-rendered/mocked results, not hardware bench results. Hardware playback,
  disconnect autonomy and looping remain for the owner's board test.
