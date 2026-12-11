// domain/campaigns.js — Pure rules for ad campaigns: platforms, cost spread per day, cost per lead/deal, the verdict chip.
"use strict";

/** Platforms a campaign can run on. They equal the lead source names (domain/leadStages SOURCES) so a lead can be linked by its source. */
const PLATFORMS = ["Facebook", "Instagram", "TikTok", "Google", "OLX-Dubizzle", "Property Finder", "Bayut", "Nawy", "Other"];

const DAY = 86400000;
const dayNum = (ymd) => Math.floor(Date.parse(`${ymd}T00:00:00Z`) / DAY);
const ymdOf = (n) => new Date(n * DAY).toISOString().slice(0, 10);
const isYmd = (s) => /^\d{4}-\d\d-\d\d$/.test(String(s || "")) && !Number.isNaN(Date.parse(`${s}T00:00:00Z`)) && ymdOf(dayNum(s)) === s;

/** The campaign's last day for cost purposes: its end date, or today while it is still running (never before it starts). */
const lastDay = (c, today) => (c.end_date ? c.end_date : today < c.start_date ? c.start_date : today);

/** Cost of one campaign on one day (the total spread evenly over its days; whole EGP rounding is left to the caller). */
function dailyCost(c, today) {
  const days = dayNum(lastDay(c, today)) - dayNum(c.start_date) + 1;
  return days > 0 ? Number(c.cost_egp) / days : 0;
}

/** Cost of a campaign inside [from, to] (Cairo days, inclusive): only the days that overlap count. */
function costIn(c, from, to, today) {
  const a = Math.max(dayNum(c.start_date), dayNum(from));
  const b = Math.min(dayNum(lastDay(c, today)), dayNum(to));
  return b < a ? 0 : dailyCost(c, today) * (b - a + 1);
}

const per = (spent, n) => (spent > 0 && n > 0 ? Math.round(spent / n) : null);

/** Median of the numbers (null when none). */
function median(list) {
  const v = list.filter((x) => Number.isFinite(x)).sort((a, b) => a - b);
  if (!v.length) return null;
  const m = Math.floor(v.length / 2);
  return v.length % 2 ? v[m] : (v[m - 1] + v[m]) / 2;
}

const MIN_SPEND_TO_JUDGE = 1000; // EGP: below this a campaign is too small to judge
const MIN_DAYS_TO_JUDGE = 3;

/**
 * One plain verdict per campaign: "stop" (spent, no leads), "watch" (leads but no deals after 10+, or dearer than 1.5× the
 * agency median per lead), "scale" (cheaper than 0.7× the median per lead and at least one deal), "keep", or "new" (too little data).
 */
function verdict(row, medianPerLead, daysRunning) {
  if (row.spend < MIN_SPEND_TO_JUDGE || daysRunning < MIN_DAYS_TO_JUDGE) return "new";
  if (row.leads === 0) return "stop";
  if (row.leads >= 10 && row.deals === 0) return "watch";
  if (medianPerLead && row.perLead !== null) {
    if (row.perLead > medianPerLead * 1.5) return "watch";
    if (row.perLead < medianPerLead * 0.7 && row.deals > 0) return "scale";
  }
  return "keep";
}

module.exports = { PLATFORMS, dayNum, ymdOf, isYmd, lastDay, dailyCost, costIn, per, median, verdict };
