// web/assets.js — Static files of the web app, held in memory with content hashes (no disk writes at runtime)
"use strict";

const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { cssTokens } = require("../domain/brand");
const { SPRITE } = require("./icons");
const { appScript } = require("./appScript");

// The thin arrows of dropdowns and opening rows (static/ui.css), drawn once; the grey reads on the light and the dark theme.
const arrow = (d) => `url("data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="#7b8a94" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="${d}"/></svg>`)}")`;
const ARROWS = `:root { --arrow-down: ${arrow("m6 9 6 6 6-6")}; --arrow-right: ${arrow("m9 6 6 6-6 6")}; --arrow-left: ${arrow("m15 6-6 6 6 6")}; }`;

const STATIC_DIR = path.join(__dirname, "static");
const TYPES = {
  ".css": "text/css; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".svg": "image/svg+xml",
  // Saved website pages the landing mocks fetch as text; never opened as pages of their own.
  ".html": "text/plain; charset=utf-8",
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
const LANDING_PAGES = ["dashboard", "board", "campaigns", "commissions"];
const FILES = {
  // The app and website mocks of the landing page.
  ...Object.fromEntries(["kit.js", "kit.css", ...LANDING_PAGES.flatMap(name => ["ar", "en"].map(lang => `web-${name}-${lang}.html`))].map(name =>
    [`landing/${name}`, path.join(STATIC_DIR, "landing", name)])),
  // The public landing page at / (web/routes/landing.js): its own stylesheet, script and theme bootstrap; fonts are the shared ones above.
  ...Object.fromEntries(Array.from({ length: 7 }, (_, i) => [`landing/unit-${i}.webp`, path.join(STATIC_DIR, "landing", `unit-${i}.webp`)])),
  ...Object.fromEntries([
    ...Array.from({ length: 4 }, (_, i) => `demo-${i}`),
    ...Array.from({ length: 4 }, (_, i) => `demo-${i}-s`),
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
  // The payment calculator's live update (web/routes/payment.js).
  "calculator.js": path.join(STATIC_DIR, "calculator.js"),
  "landing/tags.js": path.join(STATIC_DIR, "landing", "tags.js"),
  "app.css": path.join(STATIC_DIR, "app.css"),
  "theme.js": path.join(STATIC_DIR, "theme.js"),
  // Written as parts in static/app/ and joined here (web/appScript.js).
  "app.js": path.join(__dirname, "appScript.js"),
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
  // Readex Pro (as in the app), self-hosted (CSP font-src 'self'): one file per script, each holding every weight.
  "fonts/readex-arabic.woff2": path.join(STATIC_DIR, "fonts", "readex-arabic.woff2"),
  "fonts/readex-latin.woff2": path.join(STATIC_DIR, "fonts", "readex-latin.woff2"),
  "fonts/readex-latin-ext.woff2": path.join(STATIC_DIR, "fonts", "readex-latin-ext.woff2"),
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

// The sample office's pictures (scripts/build-sample-offices.js): units by type and room, and the people.
for (const dir of ["units", "people"]) {
  const from = path.join(STATIC_DIR, "sample", dir);
  for (const name of fs.existsSync(from) ? fs.readdirSync(from) : []) FILES[`sample/${dir}/${name}`] = path.join(from, name);
}

// Fetched when the Map page opens, not with every install of the app.
const LAZY = new Set(["heic2any.js", "leaflet.js", "leaflet.css", "protomaps-leaflet.js", "map.js", "pinreview.js", "compare.js"]);

const hash = (buf) => crypto.createHash("sha256").update(buf).digest("hex").slice(0, 10);

/** Loads every static file once: { files: name → { body, type, hash }, version, url(name), swSource }. */
// Which characters each font file holds, so a page downloads only the ones it shows.
const FONT_RANGES = {
  arabic: "U+0600-06FF,U+0750-077F,U+0870-088E,U+0890-0891,U+0897-08E1,U+08E3-08FF,U+200C-200E,U+2010-2011,U+204F,U+2E41,U+FB50-FDFF,U+FE70-FE74,U+FE76-FEFC,U+102E0-102FB,U+10E60-10E7E,U+10EC2-10EC4,U+10EFC-10EFF,U+1EE00-1EE03,U+1EE05-1EE1F,U+1EE21-1EE22,U+1EE24,U+1EE27,U+1EE29-1EE32,U+1EE34-1EE37,U+1EE39,U+1EE3B,U+1EE42,U+1EE47,U+1EE49,U+1EE4B,U+1EE4D-1EE4F,U+1EE51-1EE52,U+1EE54,U+1EE57,U+1EE59,U+1EE5B,U+1EE5D,U+1EE5F,U+1EE61-1EE62,U+1EE64,U+1EE67-1EE6A,U+1EE6C-1EE72,U+1EE74-1EE77,U+1EE79-1EE7C,U+1EE7E,U+1EE80-1EE89,U+1EE8B-1EE9B,U+1EEA1-1EEA3,U+1EEA5-1EEA9,U+1EEAB-1EEBB,U+1EEF0-1EEF1",
  latin: "U+0000-00FF,U+0131,U+0152-0153,U+02BB-02BC,U+02C6,U+02DA,U+02DC,U+0304,U+0308,U+0329,U+2000-206F,U+20AC,U+2122,U+2191,U+2193,U+2212,U+2215,U+FEFF,U+FFFD",
  "latin-ext": "U+0100-02BA,U+02BD-02C5,U+02C7-02CC,U+02CE-02D7,U+02DD-02FF,U+0304,U+0308,U+0329,U+1D00-1DBF,U+1E00-1E9F,U+1EF2-1EFF,U+2020,U+20A0-20AB,U+20AD-20C0,U+2113,U+2C60-2C7F,U+A720-A7FF",
};

// Style files are sent without their notes and indentation; the files in the repo keep both.
const slimCss = (css) => css.replace(/("(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*')|\/\*[\s\S]*?\*\//g, (all, quoted) => quoted || "").replace(/\n\s*/g, "\n");

function loadAssets() {
  const files = {};
  for (const [name, file] of Object.entries(FILES)) {
    if (!fs.existsSync(file)) continue;
    let body = name === "app.js" ? Buffer.from(appScript()) : fs.readFileSync(file);
    if (name.endsWith(".css") && !name.startsWith("leaflet")) body = Buffer.from(slimCss(body.toString("utf8")));
    files[name] = { body, type: TYPES[path.extname(name)] || "application/octet-stream", hash: hash(body) };
  }
  // The brand's colour tokens (domain/brand.js) and the Readex Pro faces (same as the app) at their versioned URLs, loaded before app.css.
  const face = ([script, range]) => {
    const font = files[`fonts/readex-${script}.woff2`];
    return font
      ? `@font-face { font-family: "Readex Pro"; font-style: normal; font-weight: 200 700; font-display: swap; src: url("/app/static/fonts/readex-${script}.woff2?v=${font.hash}") format("woff2"); unicode-range: ${range}; }\n`
      : "";
  };
  // The icon sprite (web/icons.js) has no file on disk; its hash is the same sha256 slice web/icons.js puts in the icon URLs.
  const sprite = Buffer.from(SPRITE);
  files["icons.svg"] = { body: sprite, type: TYPES[".svg"], hash: hash(sprite) };
  // brand.css is folded into app.css: one stylesheet request, tokens and faces first.
  const brand = Buffer.from(cssTokens() + ARROWS + Object.entries(FONT_RANGES).map(face).join(""));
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
    .replace("= __ASSETS__;", `= ${JSON.stringify(Object.keys(files).filter((n) => !LAZY.has(n) && !n.startsWith("guide/") && !n.startsWith("landing/") && !n.startsWith("sample/")).map(url))};`);
  return { files, version, url, swSource };
}

module.exports = { LANDING_PAGES, LANDING_SCREENS, STATIC_DIR, FILES, loadAssets };
