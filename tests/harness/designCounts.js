// tests/harness/designCounts.js — Counts the old, hand-made UI pieces in each web page file, for the count-down guard
// (tests/unit/design-components.test.js). Pages should build from web/views/kit instead.
"use strict";
const fs = require("fs");
const path = require("path");

const ROOT = path.join(__dirname, "..", "..");
const WEB = path.join(ROOT, "web");
/** Files that are the shared builders themselves (the kit and the one phone box). */
const SKIP = new Set(["web/views/phoneHelp.js"]);
const SKIP_DIRS = ["web/views/kit/"];

/** Class names of the old look. quiet counts only without ui-btn (ui-btn quiet is the kit's). */
const OLD_CLASSES = new Set(["card", "notice", "btn", "secondary", "small", "link", "tab-bar", "seg", "chip", "pill", "uc-pill", "empty"]);

const KINDS = {
  /** Old class names in class="…" (literal parts only). */
  oldClass(src) {
    let n = 0;
    for (const m of src.matchAll(/class="([^"]*)"/g)) {
      const tokens = m[1].replace(/\$\{[^}]*\}/g, " ").split(/\s+/).filter(Boolean);
      for (const t of tokens) if (OLD_CLASSES.has(t)) n++;
      if (tokens.includes("quiet") && !tokens.includes("ui-btn")) n++;
    }
    return n;
  },
  /** A page title written by hand instead of pageHeading / errorPage. */
  h1: (src) => (src.match(/<h1[\s>]/g) || []).length,
  /** A phone box that is not phoneField. */
  tel: (src) => (src.match(/type="tel"|type: "tel"/g) || []).length,
  /** A button written by hand instead of kit.button / confirmButton / chip. */
  rawButton: (src) => (src.match(/<button[\s>]/g) || []).length + (src.match(/class="[^"]*\bui-btn(?![\w-])/g) || []).length,
  /** Emoji used as icons (icons come from web/icons.js). */
  emoji: (src) => (src.match(/\p{Extended_Pictographic}/gu) || []).length
};

function files() {
  const out = [];
  const walk = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.name.endsWith(".js")) out.push(path.relative(ROOT, p).split(path.sep).join("/"));
    }
  };
  for (const d of ["views", "routes"]) walk(path.join(WEB, d));
  out.push("web/index.js", "web/todayCards.js");
  return out.filter((f) => !SKIP.has(f) && !SKIP_DIRS.some((d) => f.startsWith(d))).sort();
}

/** {file: {kind: count}} with zero counts left out. */
function countAll() {
  const out = {};
  for (const f of files()) {
    const src = fs.readFileSync(path.join(ROOT, f), "utf8");
    const row = {};
    for (const [kind, fn] of Object.entries(KINDS)) {
      const n = fn(src);
      if (n) row[kind] = n;
    }
    if (Object.keys(row).length) out[f] = row;
  }
  return out;
}

const BASELINE = path.join(ROOT, "tests", "unit", "design-components-baseline.json");

module.exports = { countAll, files, KINDS, BASELINE, ROOT };
