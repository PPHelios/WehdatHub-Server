// tests/harness/browser-no-fade.js — Browser test runs (WH_BROWSER=1) start Chromium with "prefers reduced motion", so the
// page-to-page fade (ui.css P28) is off in tests. Real users keep the fade; tests click and read pages fast, and a fade that is
// still running makes them race (a skipped transition, a panel not there yet). A test can still turn motion on with emulateMedia.
if (process.env.WH_BROWSER === "1") {
  try {
    const { chromium } = require("playwright");
    const launch = chromium.launch.bind(chromium);
    chromium.launch = (opts = {}) => launch({ ...opts, args: [...(opts.args || []), "--force-prefers-reduced-motion"] });
  } catch { /* playwright not installed: nothing to patch */ }
}
