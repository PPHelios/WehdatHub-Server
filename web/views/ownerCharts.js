// web/views/ownerCharts.js — The owner page's charts (P15). Each builder reads numbers the owner page already loads and
// returns "" when it has fewer than two points. Numbers only, no client names or phones.
"use strict";

const { html } = require("../html");
const Charts = require("./charts");
const Plans = require("../../domain/plans");
const { L } = require("../../lib/copy");

/** Small column charts side by side, one per [key, title], from the same rows (oldest first). */
function pair(rows, series, { xKey, head, lang }) {
  const cells = series.map(([key, title]) => ({ title, fig: Charts.columns(rows, key, { xKey, title, name: `owner-${key}`, heads: [head, title], lang }) })).filter((c) => c.fig);
  return cells.length ? html`<div class="ui-chart-grid">${cells.map((c) => html`<div class="ui-chart-cell"><p class="ui-chart-title">${c.title}</p>${c.fig}</div>`)}</div>` : "";
}

/** Agencies: which plans they are on (all of them, not the current page). Test agencies are left out. */
function planMix(agencies, lang) {
  const counts = new Map();
  for (const a of (agencies || []).filter((x) => !x.is_test)) {
    const plan = a.effective?.plan; // what the agency is on now (a lapsed trial or free plan shows as that, not its stored plan)
    const label = plan ? Plans.planName(plan, lang) : L(lang, "بدون باقة", "No plan");
    counts.set(label, (counts.get(label) || 0) + 1);
  }
  const parts = [...counts].sort((a, b) => b[1] - a[1]).map(([label, value], i) => ({ label, value, cls: i < 4 ? `s${i + 1}` : "so" }));
  return Charts.segbar(parts, { title: L(lang, "الباقات", "Plans"), name: "plan-mix", heads: [L(lang, "الباقة", "Plan"), L(lang, "شركات", "Agencies")], lang });
}

/** Quality: failed sends per day, last seven days (the delivery rows arrive newest first). */
function deliveryFailures(days, lang) {
  const rows = [...(days || [])].reverse();
  return Charts.columns(rows, "failed", { xKey: "day", title: L(lang, "إشعارات فشلت كل يوم", "Failed sends per day"), name: "delivery-failed", heads: [L(lang, "اليوم", "Day"), L(lang, "فشلت", "Failed")], lang });
}

module.exports = { pair, planMix, deliveryFailures };
