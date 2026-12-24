// web/assets.js — Static files of the web app, held in memory with content hashes (no disk writes at runtime)
"use strict";

const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { cssTokens } = require("../domain/brand");
const { SPRITE } = require("./icons");

// The thin arrows of dropdowns and opening rows (static/ui.css), drawn once; the grey reads on the light and the dark theme.
const arrow = (d) => `url("data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="#7b8a94" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="${d}"/></svg>`)}")`;
const ARROWS = `:root { --arrow-down: ${arrow("m6 9 6 6 6-6")}; --arrow-right: ${arrow("m9 6 6 6-6 6")}; --arrow-left: ${arrow("m15 6-6 6 6 6")}; }`;

const STATIC_DIR = path.join(__dirname, "static");
const TYPES = {
  ".css": "text/css; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".svg": "image/svg+xml",
  ".webp": "image/webp",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".json": "application/json",
  ".csv": "text/csv; charset=utf-8",
  ".woff2": "font/woff2"
};

const { screenName } = require("./landing/story");

// Files served under /app/static/ (sw.js is served at /app/sw.js, filled in per version).
const LANDING_SCREENS = ["units", "projects", "dashboard", "web", "team", "targets", "stock", "campaigns", "platform", "campaign-table", "week", "broker"];
const FILES = {
  // The public landing page at / (web/routes/landing.js): its own stylesheet, script and theme bootstrap; fonts are the shared ones above.
  ...Object.fromEntries(Array.from({ length: 7 }, (_, i) => [`landing/unit-${i}.webp`, path.join(STATIC_DIR, "landing", `unit-${i}.webp`)])),
  ...Object.fromEntries([
    ...Array.from({ length: 4 }, (_, i) => `demo-${i}`),
    ...LANDING_SCREENS.flatMap(name => ["ar", "en"].map(lang => `${name}-${lang}`))
  ].map(name => [`landing/${name}.webp`, path.join(STATIC_DIR, "landing", `${name}.webp`)])),
  "landing/residence.webp": path.join(STATIC_DIR, "landing", "residence.webp"),
  "landing/interior.webp": path.join(STATIC_DIR, "landing", "interior.webp"),
  ...Object.fromEntries(["menu.js", "story.css", "story.js", "scenarios.css", "scenarios.js", "visuals.css"].map(name =>
    [`landing/${name}`, path.join(STATIC_DIR, "landing", name)])),
  // Each feature page: its link preview image and the app screens of its steps.
  ...Object.fromEntries(require("./landing/guides").flatMap(({ slug, steps }) => ["ar", "en"].flatMap(lang => [
    `landing/guides/${slug}-${lang}.webp`,
    ...steps.map((_, i) => screenName(slug, i, lang))
  ]).filter(name => fs.existsSync(path.join(STATIC_DIR, name))).map(name => [name, path.join(STATIC_DIR, name)]))),
  "landing/site.css": path.join(STATIC_DIR, "landing", "site.css"),
  "landing/site.js": path.join(STATIC_DIR, "landing", "site.js"),
  "landing/theme-init.js": path.join(STATIC_DIR, "landing", "theme-init.js"),
  "app.css": path.join(STATIC_DIR, "app.css"),
  "theme.js": path.join(STATIC_DIR, "theme.js"),
  "app.js": path.join(STATIC_DIR, "app.js"),
  // The lead page's day-and-hour buttons with the booked times.
  "slots.js": path.join(STATIC_DIR, "slots.js"),
  // The busy rule: one server call at a time locks the page's other controls and spins the one that started it.
  "busy.js": path.join(STATIC_DIR, "busy.js"),
  // Unsaved-changes bar for forms marked data-savebar (Settings).
  "saveBar.js": path.join(STATIC_DIR, "saveBar.js"),
  "voice.js": path.join(STATIC_DIR, "voice.js"),
  "staging.js": path.join(STATIC_DIR, "staging.js"),
  // WhatsApp post import: the chat parser and matcher are the server's own pure files, run in the browser too.
  "zipread.js": path.join(STATIC_DIR, "zipread.js"),
  "chatparse.js": path.join(__dirname, "..", "domain", "chatParse.js"),
  "chatmatch.js": path.join(__dirname, "..", "domain", "chatMatch.js"),
  "chatfingerprint.js": path.join(__dirname, "..", "domain", "chatFingerprint.js"),
  "chatphotos.js": path.join(STATIC_DIR, "chatphotos.js"),
  "chatreview.js": path.join(STATIC_DIR, "chatreview.js"),
  "wordfields.js": path.join(STATIC_DIR, "wordfields.js"),
  "heic2any.js": require.resolve("heic2any/dist/heic2any.min.js"),
  // The add/edit unit form's photo tray (zip of one unit's photos, ticks, order).
  "unitPhotos.js": path.join(STATIC_DIR, "unitPhotos.js"),
  // The add/edit unit form's one box: place and feature chips (docs/plans/unified-unit-box.md).
  "unitBox.js": path.join(STATIC_DIR, "unitBox.js"),
  // The developer catalogue: the project form's message reader and developer list, and the search box with chips.
  "projectForm.js": path.join(STATIC_DIR, "projectForm.js"),
  "catalogueSearch.js": path.join(STATIC_DIR, "catalogueSearch.js"),
  // Ask's project results: what the broker does next is reported to the search log.
  "askTrack.js": path.join(STATIC_DIR, "askTrack.js"),
  // The same form: which fields show for a sale or a rental and for each unit type.
  // Photo carousel of the unit page and the client link; also opens a closed section a link points into.
  "carousel.js": path.join(STATIC_DIR, "carousel.js"),
  "unitFields.js": path.join(STATIC_DIR, "unitFields.js"),
  // Excel import: the workbook is read in the browser, tab by tab.
  "xlsxread.js": path.join(STATIC_DIR, "xlsxread.js"),
  "ximport.js": path.join(STATIC_DIR, "ximport.js"),
  "peopleImport.js": path.join(STATIC_DIR, "peopleImport.js"),
  "coldcalls.js": path.join(STATIC_DIR, "coldcalls.js"),
  // The review page of an Excel import while it is being saved: progress bar, reload at the end.
  "applypoll.js": path.join(STATIC_DIR, "applypoll.js"),
  "htmx.min.js": require.resolve("htmx.org/dist/htmx.min.js"),
  // The map page: Leaflet and the vector-tile layer (read from the owner's .pmtiles file), loaded on that page only.
  "leaflet.js": require.resolve("leaflet/dist/leaflet.js"),
  "leaflet.css": require.resolve("leaflet/dist/leaflet.css"),
  "protomaps-leaflet.js": path.join(path.dirname(require.resolve("protomaps-leaflet/package.json")), "dist", "protomaps-leaflet.js"),
  "map.js": path.join(STATIC_DIR, "map.js"),
  // The owner's pin review map (Check saved pins, Missing pins).
  "pinreview.js": path.join(STATIC_DIR, "pinreview.js"),
  // Check all pins: the comparison runs in the page, 10 places at a time.
  "compare.js": path.join(STATIC_DIR, "compare.js"),
  // Readex Pro (as in the app), self-hosted (CSP font-src 'self'): 400, 500, 600, 700.
  "fonts/readex-400.woff2": path.join(STATIC_DIR, "fonts", "readex-400.woff2"),
  "fonts/readex-500.woff2": path.join(STATIC_DIR, "fonts", "readex-500.woff2"),
  "fonts/readex-600.woff2": path.join(STATIC_DIR, "fonts", "readex-600.woff2"),
  "fonts/readex-700.woff2": path.join(STATIC_DIR, "fonts", "readex-700.woff2"),
  "charts.js": path.join(STATIC_DIR, "charts.js"),
  "ui.css": path.join(STATIC_DIR, "ui.css"),
  "ui.js": path.join(STATIC_DIR, "ui.js"),
  "board.js": path.join(STATIC_DIR, "board.js"),
  "icons/icon.svg": path.join(STATIC_DIR, "icons", "icon.svg"),
  "icons/icon-192.png": path.join(STATIC_DIR, "icons", "icon-192.png"),
  "icons/icon-512.png": path.join(STATIC_DIR, "icons", "icon-512.png"),
  "icons/maskable-512.png": path.join(STATIC_DIR, "icons", "maskable-512.png"),
  "icons/badge-96.png": path.join(STATIC_DIR, "icons", "badge-96.png"),
  // The home page's link preview cards (scripts/brand-images.py).
  "landing/og-ar.jpg": path.join(STATIC_DIR, "landing", "og-ar.jpg"),
  "landing/og-en.jpg": path.join(STATIC_DIR, "landing", "og-en.jpg"),
  // F12: a sample developer price sheet to download from the project page.
  "samples/price-sheet-sample.csv": path.join(STATIC_DIR, "samples", "price-sheet-sample.csv"),
  // Guide screenshots for /app/guide
  "guide/add-unit-01-place-features.png": path.join(STATIC_DIR, "guide", "add-unit-01-place-features.png"),
  "guide/add-unit-01b-new-compound.png": path.join(STATIC_DIR, "guide", "add-unit-01b-new-compound.png"),
  "guide/add-unit-02-size-price.png": path.join(STATIC_DIR, "guide", "add-unit-02-size-price.png"),
  "guide/add-unit-03-delivery-payment.png": path.join(STATIC_DIR, "guide", "add-unit-03-delivery-payment.png"),
  "guide/add-unit-04-owner.png": path.join(STATIC_DIR, "guide", "add-unit-04-owner.png"),
  "guide/add-unit-05-photos-review.png": path.join(STATIC_DIR, "guide", "add-unit-05-photos-review.png"),
  "guide/edit-unit-01-place-features.png": path.join(STATIC_DIR, "guide", "edit-unit-01-place-features.png"),
  "guide/edit-unit-02-size-price.png": path.join(STATIC_DIR, "guide", "edit-unit-02-size-price.png"),
  "guide/edit-unit-03-owner.png": path.join(STATIC_DIR, "guide", "edit-unit-03-owner.png"),
  "guide/edit-unit-04-photos-gallery.png": path.join(STATIC_DIR, "guide", "edit-unit-04-photos-gallery.png"),
  "guide/edit-unit-05-review-summary.png": path.join(STATIC_DIR, "guide", "edit-unit-05-review-summary.png"),
  "guide/search-01-results.png": path.join(STATIC_DIR, "guide", "search-01-results.png"),
  "guide/search-02-refine-filters.png": path.join(STATIC_DIR, "guide", "search-02-refine-filters.png"),
  // R1: Excel Import
  "guide/import-excel-01-upload-sheets.png": path.join(STATIC_DIR, "guide", "import-excel-01-upload-sheets.png"),
  "guide/import-excel-02-mapping-headers.png": path.join(STATIC_DIR, "guide", "import-excel-02-mapping-headers.png"),
  "guide/import-excel-03-diff-preview.png": path.join(STATIC_DIR, "guide", "import-excel-03-diff-preview.png"),
  "guide/import-excel-04-rules-dedup.png": path.join(STATIC_DIR, "guide", "import-excel-04-rules-dedup.png"),
  // R2: WhatsApp Chat Intake
  "guide/import-chat-01-upload-filters.png": path.join(STATIC_DIR, "guide", "import-chat-01-upload-filters.png"),
  "guide/import-chat-02-parse-extract.png": path.join(STATIC_DIR, "guide", "import-chat-02-parse-extract.png"),
  "guide/import-chat-03-photos-matching.png": path.join(STATIC_DIR, "guide", "import-chat-03-photos-matching.png"),
  "guide/import-chat-04-conflict-assign.png": path.join(STATIC_DIR, "guide", "import-chat-04-conflict-assign.png"),
  // R3: Broker & Team Lead Lead Intake
  "guide/lead-intake-01-create-normalize.png": path.join(STATIC_DIR, "guide", "lead-intake-01-create-normalize.png"),
  "guide/lead-intake-02-duplicate-guard.png": path.join(STATIC_DIR, "guide", "lead-intake-02-duplicate-guard.png"),
  "guide/lead-intake-03-undo-stack.png": path.join(STATIC_DIR, "guide", "lead-intake-03-undo-stack.png"),
  "guide/lead-intake-04-team-lead-pod.png": path.join(STATIC_DIR, "guide", "lead-intake-04-team-lead-pod.png"),
  // R4: Manager Lead Management
  "guide/lead-manager-01-pipeline-board.png": path.join(STATIC_DIR, "guide", "lead-manager-01-pipeline-board.png"),
  "guide/lead-manager-02-rules-schedule.png": path.join(STATIC_DIR, "guide", "lead-manager-02-rules-schedule.png"),
  "guide/lead-manager-03-broker-away.png": path.join(STATIC_DIR, "guide", "lead-manager-03-broker-away.png"),
  "guide/lead-manager-04-pdpl-governance.png": path.join(STATIC_DIR, "guide", "lead-manager-04-pdpl-governance.png")
};

// Manual screenshots (docs/manual/_assets/*.png) served under /app/static/guide/manual/<file>.
const MANUAL_ASSETS_DIR = path.join(__dirname, "..", "docs", "manual", "_assets");
if (fs.existsSync(MANUAL_ASSETS_DIR)) {
  for (const name of fs.readdirSync(MANUAL_ASSETS_DIR)) {
    if (/\.(png|jpg|jpeg|webp|gif)$/i.test(name)) {
      FILES[`guide/manual/${name}`] = path.join(MANUAL_ASSETS_DIR, name);
    }
  }
}

// Fetched when the Map page opens, not with every install of the app.
const LAZY = new Set(["heic2any.js", "leaflet.js", "leaflet.css", "protomaps-leaflet.js", "map.js", "pinreview.js", "compare.js"]);

const hash = (buf) => crypto.createHash("sha256").update(buf).digest("hex").slice(0, 10);

/** Loads every static file once: { files: name → { body, type, hash }, version, url(name), swSource }. */
function loadAssets() {
  const files = {};
  for (const [name, file] of Object.entries(FILES)) {
    if (!fs.existsSync(file)) continue;
    const body = fs.readFileSync(file);
    files[name] = { body, type: TYPES[path.extname(name)] || "application/octet-stream", hash: hash(body) };
  }
  // The brand's colour tokens (domain/brand.js) and the Readex Pro faces (same as the app) at their versioned URLs, loaded before app.css.
  const face = (w) => files[`fonts/readex-${w}.woff2`]
    ? `@font-face { font-family: "Readex Pro"; font-style: normal; font-weight: ${w}; font-display: swap; src: url("/app/static/fonts/readex-${w}.woff2?v=${files[`fonts/readex-${w}.woff2`].hash}") format("woff2"); }\n`
    : "";
  // The icon sprite (web/icons.js) has no file on disk; its hash is the same sha256 slice web/icons.js puts in the icon URLs.
  const sprite = Buffer.from(SPRITE);
  files["icons.svg"] = { body: sprite, type: TYPES[".svg"], hash: hash(sprite) };
  // brand.css is folded into app.css: one stylesheet request, tokens and faces first.
  const brand = Buffer.from(cssTokens() + ARROWS + face(400) + face(500) + face(600) + face(700));
  for (const name of ["app.css", "landing/site.css"]) {
    const merged = Buffer.concat([brand, files[name].body]);
    files[name] = { body: merged, type: TYPES[".css"], hash: hash(merged) };
  }
  const version = hash(Buffer.from(Object.values(files).map((f) => f.hash).join(".")));
  const url = (name) => {
    const f = files[name];
    if (!f) throw new Error(`Unknown static asset ${name}`);
    return `/app/static/${name}?v=${f.hash}`;
  };
  const swSource = fs
    .readFileSync(path.join(STATIC_DIR, "sw.js"), "utf8")
    .replace('"__VERSION__"', JSON.stringify(version))
    .replace("= __ASSETS__;", `= ${JSON.stringify(Object.keys(files).filter((n) => !LAZY.has(n) && !n.startsWith("guide/") && !n.startsWith("landing/")).map(url))};`);
  return { files, version, url, swSource };
}

module.exports = { LANDING_SCREENS, STATIC_DIR, FILES, loadAssets };
