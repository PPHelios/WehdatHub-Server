// Count-down guard: web pages build from the shared kit (web/views/kit). Each page file may only lose old, hand-made
// UI pieces, never gain them; a new file starts at zero. After moving pieces to the kit, run
// `node scripts/design-baseline.js` to lock the lower counts in.
"use strict";
const fs = require("fs");
const path = require("path");
const { countAll, KINDS, BASELINE, ROOT } = require("../harness/designCounts");

const baseline = JSON.parse(fs.readFileSync(BASELINE, "utf8"));
const now = countAll();

describe("shared web components (count-down)", () => {
  test("no page file has more old UI pieces than its baseline", () => {
    const up = [];
    for (const [f, row] of Object.entries(now))
      for (const [k, n] of Object.entries(row)) {
        const was = (baseline[f] || {})[k] || 0;
        if (n > was) up.push(`${f} ${k}: ${was} -> ${n} (use web/views/kit instead)`);
      }
    expect(up).toEqual([]);
  });

  test("the baseline is up to date (lower counts are locked in)", () => {
    const down = [];
    for (const [f, row] of Object.entries(baseline))
      for (const [k, was] of Object.entries(row)) {
        const n = (now[f] || {})[k] || 0;
        if (n < was) down.push(`${f} ${k}: ${was} -> ${n}`);
      }
    // Fewer old pieces is good: run `node scripts/design-baseline.js` and commit the baseline.
    expect(down).toEqual([]);
  });

  test("the kit itself uses no old pieces", () => {
    const dir = path.join(ROOT, "web", "views", "kit");
    const bad = [];
    for (const f of fs.readdirSync(dir).filter((x) => x.endsWith(".js"))) {
      const src = fs.readFileSync(path.join(dir, f), "utf8");
      for (const k of ["oldClass", "tel", "emoji"]) if (KINDS[k](src)) bad.push(`${f} ${k}`);
    }
    expect(bad).toEqual([]);
  });
});
