// scripts/design-baseline.js — Rewrites the count-down baseline after old UI pieces were moved to web/views/kit.
// Run: node scripts/design-baseline.js   (refuses to raise any count unless --allow-up is given)
"use strict";
const fs = require("fs");
const { countAll, BASELINE } = require("../tests/harness/designCounts");

const now = countAll();
const old = fs.existsSync(BASELINE) ? JSON.parse(fs.readFileSync(BASELINE, "utf8")) : {};
const up = [];
for (const [f, row] of Object.entries(now)) for (const [k, n] of Object.entries(row)) if (n > ((old[f] || {})[k] || 0)) up.push(`${f} ${k}: ${(old[f] || {})[k] || 0} -> ${n}`);
if (up.length && Object.keys(old).length && !process.argv.includes("--allow-up")) {
  console.error("Counts went up; move these to the kit instead:\n" + up.join("\n"));
  process.exit(1);
}
fs.writeFileSync(BASELINE, JSON.stringify(now, null, 1) + "\n");
const total = Object.values(now).reduce((s, r) => s + Object.values(r).reduce((a, b) => a + b, 0), 0);
console.log(`Baseline written: ${Object.keys(now).length} files, ${total} old pieces left.`);
