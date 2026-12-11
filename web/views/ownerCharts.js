// web/views/ownerCharts.js — The owner page's charts (P15). Each builder reads numbers the owner page already loads and
// returns "" when it has fewer than two points, so the old table alone shows. Numbers only, no client names or phones.
"use strict";

const { html } = require("../html");
const Charts = require("./charts");
const Plans = require("../../domain/plans");
const { L } = require("../../lib/copy");

const usd = (n) => `$${Number(n).toFixed(n < 1 ? 4 : 2)}`;

/** Overview: four small columns from the weekly table (oldest week first). */
function weekly(weeks, lang) {
  const cells = [
    ["brokers", L(lang, "بروكرز نشطين", "Active brokers")],
    ["leads", L(lang, "ليدز جديدة", "New leads")],
    ["deals", L(lang, "صفقات", "Deals")],
    ["errors", L(lang, "أخطاء", "Errors")]
  ].map(([k, title]) => ({ title, fig: Charts.columns(weeks, k, { xKey: "week", title, name: `week-${k}`, heads: [L(lang, "الأسبوع", "Week"), title], lang }) }))
    .filter((c) => c.fig);
  return cells.length ? html`<div class="ui-chart-grid">${cells.map((c) => html`<div class="ui-chart-cell"><p class="ui-chart-title">${c.title}</p>${c.fig}</div>`)}</div>` : "";
}

/** Overview: which plans the agencies are on (all agencies, not the current page). */
function planMix(agencies, lang) {
  const counts = new Map();
  for (const a of agencies || []) {
    const plan = a.effective?.plan; // what the agency is on now (a lapsed trial or free plan shows as that, not its stored plan)
    const label = plan ? Plans.planName(plan, lang) : L(lang, "بدون باقة", "No plan");
    counts.set(label, (counts.get(label) || 0) + 1);
  }
  const parts = [...counts].sort((a, b) => b[1] - a[1]).map(([label, value], i) => ({ label, value, cls: i < 4 ? `s${i + 1}` : "so" }));
  return Charts.segbar(parts, { title: L(lang, "الباقات", "Plans"), name: "plan-mix", heads: [L(lang, "الباقة", "Plan"), L(lang, "شركات", "Agencies")], lang });
}

/** Money: AI cost per agency, the top eight by cost. */
function aiCost(agencies, lang) {
  const rows = (agencies || []).filter((a) => a.usd > 0).map((a) => ({
    label: a.system ? L(lang, "من غير شركة (النظام / المالك)", "No agency (system / owner)") : a.name,
    value: Number(a.usd),
    text: usd(Number(a.usd))
  })).sort((a, b) => b.value - a.value);
  return Charts.hbars(rows, { title: L(lang, "تكلفة الذكاء لكل شركة", "AI cost per agency"), name: "ai-cost", heads: [L(lang, "الشركة", "Agency"), L(lang, "التكلفة", "Cost")], lang });
}

/** Health: failed sends per day, last seven days (the delivery rows arrive newest first). */
function deliveryFailures(days, lang) {
  const rows = [...(days || [])].reverse();
  return Charts.columns(rows, "failed", { xKey: "day", title: L(lang, "إشعارات فشلت كل يوم", "Failed sends per day"), name: "delivery-failed", heads: [L(lang, "اليوم", "Day"), L(lang, "فشلت", "Failed")], lang });
}

module.exports = { weekly, planMix, aiCost, deliveryFailures };
