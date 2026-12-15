// tests/load/judge.js — Load test only: reads one k6 summary and the CPU and memory samples taken during it, checks the targets,
// adds a line to the GitHub run summary and exits 0 (every target held) or 1 (one failed).
// Usage: node tests/load/judge.js <label> <k6-summary.json> <resources.csv> [--report]
// Targets (the load test plan): pages p95 < 800 ms, search p95 < 1.5 s, errors < 1%, CPU < 70% (2 cores) on average after the
// first minute, memory of app plus Postgres < 10 GB, flyer maker busy for < 10% of flyer requests.
"use strict";
const fs = require("fs");

const [label, summaryPath, resPath] = process.argv.slice(2);
const report = process.argv.includes("--report");
const sum = JSON.parse(fs.readFileSync(summaryPath, "utf8"));
const m = sum.metrics || {};
const p95 = (key) => m[key]?.values?.["p(95)"] ?? null;
const rate = (key) => m[key]?.values?.rate ?? null;
const count = (key) => m[key]?.values?.count ?? 0;

const rows = fs.existsSync(resPath) ? fs.readFileSync(resPath, "utf8").trim().split("\n").slice(1).map((l) => l.split(",").map(Number)) : [];
// columns: unix_s, cpu_usec (app + Postgres), mem_bytes (app + Postgres, without file cache), app_mem_bytes
const t0 = rows.length ? rows[0][0] : 0;
let cpuSamples = [];
for (let i = 1; i < rows.length; i++) {
  const dt = rows[i][0] - rows[i - 1][0];
  if (dt > 0 && rows[i][0] - t0 >= 60) cpuSamples.push(((rows[i][1] - rows[i - 1][1]) / 1e6 / dt / 2) * 100);
}
const avg = (a) => (a.length ? a.reduce((s, x) => s + x, 0) / a.length : null);
const cpu = avg(cpuSamples);
const memMax = rows.length ? Math.max(...rows.map((r) => r[2])) : null;
const appFirst = avg(rows.filter((r) => r[0] - t0 < 1800).map((r) => r[3]));
const appLast = avg(rows.filter((r) => rows[rows.length - 1][0] - r[0] < 1800).map((r) => r[3]));
const GB = 1024 ** 3;

const page = Math.max(p95("http_req_duration{kind:page}") ?? 0, p95("http_req_duration{kind:write}") ?? 0, p95("http_req_duration{kind:telegram}") ?? 0);
const search = p95("http_req_duration{kind:search}");
const errors = rate("server_errors") ?? 0;
const busy = rate("flyer_busy") ?? 0;
const flows = rate("flow_failed") ?? 0;
const checks = [
  ["pages", page < 800, `${Math.round(page)} ms`],
  ["search", (search ?? 0) < 1500, `${Math.round(search ?? 0)} ms`],
  ["errors", errors < 0.01, `${(errors * 100).toFixed(2)}%`],
  ["CPU", cpu === null || cpu < 70, cpu === null ? "n/a" : `${cpu.toFixed(0)}%`],
  ["memory", memMax === null || memMax < 10 * GB, memMax === null ? "n/a" : `${(memMax / GB).toFixed(2)} GB`],
  ["flyers busy", busy < 0.1, `${(busy * 100).toFixed(1)}%`],
  ["saves and imports failed", flows < 0.05, `${(flows * 100).toFixed(1)}%`]
];
const failed = checks.filter((c) => !c[1]).map((c) => c[0]);
const line = `| ${label} | ${checks.map((c) => `${c[1] ? "" : "❌ "}${c[2]}`).join(" | ")} | ${count("http_reqs")} | ${count("rate_limited")} | ${failed.length ? "fail: " + failed.join(", ") : "pass"} |`;
const head = "| Run | Pages p95 | Search p95 | Errors | CPU avg | Memory max | Flyers busy | Saves/imports failed | Requests | Rate limited | Result |\n|---|---|---|---|---|---|---|---|---|---|---|";

const out = process.env.GITHUB_STEP_SUMMARY;
let text = "";
if (process.argv.includes("--head")) text += `${head}\n`;
if (!process.argv.includes("--no-line")) text += `${line}\n`;
if (report) {
  const routes = Object.entries(m)
    .filter(([k]) => k.startsWith("http_req_duration{name:"))
    .map(([k, v]) => [k.slice(23, -1), v.values["p(95)"], v.values.count])
    .sort((a, b) => b[1] - a[1])
    .slice(0, 10);
  text += `\n**Slowest routes (${label}, p95):** ${routes.map(([n, ms, c]) => `${n} ${Math.round(ms)} ms (${c})`).join("; ")}\n`;
  if (appFirst && appLast) text += `\n**App memory:** first 30 min ${(appFirst / GB).toFixed(2)} GB, last 30 min ${(appLast / GB).toFixed(2)} GB (${(((appLast - appFirst) / appFirst) * 100).toFixed(0)}% change)\n`;
}
if (out) fs.appendFileSync(out, text);
console.log(line);
process.exit(failed.length ? 1 : 0);
