// lib/period.js — Period tabs (Yesterday · 7 days · 30 days) and a pager, shared by the owner and manager review pages.
// Yesterday is the whole previous Cairo day; 7 days and Month are the last 7 / 30 days up to now. Each period also carries
// the one before it (same length), so a page can show the change.
"use strict";

const { html, raw } = require("../web/html");
const { cairoDay } = require("../domain/leadStages");
const { addCairoDaysYmd, cairoMidnight } = require("../domain/assistantRouter");

const DAY = 24 * 3600 * 1000;
const KEYS = ["yesterday", "7d", "month"];
const LABELS = { yesterday: ["إمبارح", "Yesterday"], "7d": ["٧ أيام", "7 days"], month: ["٣٠ يوم", "30 days"] };
const DEFAULT = "7d";

/** The instant Cairo's day containing `at` began. */
function startOfCairoDay(at) {
  return cairoMidnight(cairoDay(at));
}

/** → { key, from, to, prevFrom, prevTo } for a query value ("yesterday", "7d", "month"); anything else is the default. */
function parse(value, now = new Date()) {
  const key = KEYS.includes(value) ? value : DEFAULT;
  if (key === "yesterday") {
    const today = cairoDay(now);
    const to = cairoMidnight(today);
    const from = cairoMidnight(addCairoDaysYmd(today, -1));
    return { key, from, to, prevFrom: cairoMidnight(addCairoDaysYmd(today, -2)), prevTo: from };
  }
  const span = (key === "7d" ? 7 : 30) * DAY;
  const to = new Date(now);
  const from = new Date(to.getTime() - span);
  return { key, from, to, prevFrom: new Date(from.getTime() - span), prevTo: from };
}

/** "+12%", "-3%", "new" or "—": how `now` changed against `before`. */
function change(now, before, lang = "en") {
  if (!before) return now ? (lang === "en" ? "new" : "جديد") : "—";
  const p = Math.round(((now - before) / before) * 100);
  return `${p > 0 ? "+" : ""}${p}%`;
}

/** The query string for a page, keeping its other filters. */
function qs(params, over = {}) {
  const u = new URLSearchParams();
  for (const [k, v] of Object.entries({ ...params, ...over })) if (v !== undefined && v !== null && v !== "") u.set(k, String(v));
  const s = u.toString();
  return s ? `?${s}` : "";
}

/** The Yesterday · 7 days · 30 days tabs. `params` are the page's current query values (period, page reset on change). */
function tabs(path, params, key, lang) {
  return html`<nav class="ui-seg" data-seg data-period-tabs aria-label="${lang === "en" ? "Period" : "الفترة"}">${raw(
    KEYS.map((k) => `<a href="${path}${qs(params, { period: k, page: "" })}"${k === key ? ' aria-current="page"' : ""} data-period="${k}">${LABELS[k][lang === "en" ? 1 : 0]}</a>`).join("")
  )}</nav>`;
}

/** Page number and offset from a query value. */
function pageOf(value, size = 20) {
  const page = Math.max(1, Math.min(10000, Number.parseInt(value, 10) || 1));
  return { page, size, offset: (page - 1) * size };
}

/** Previous / next links with the page number; empty when there is one page. */
function pager(path, params, { page, size }, total, lang) {
  const pages = Math.max(1, Math.ceil(total / size));
  if (pages <= 1) return "";
  const link = (p, text) => `<a class="ui-btn quiet sm" href="${path}${qs(params, { page: p })}">${text}</a>`;
  return html`<p class="row" data-pager>${raw(page > 1 ? link(page - 1, lang === "en" ? "‹ Previous" : "‹ السابق") : "")} <span class="muted">${page} / ${pages} · ${total}</span> ${raw(page < pages ? link(page + 1, lang === "en" ? "Next ›" : "التالي ›") : "")}</p>`;
}

module.exports = { KEYS, DEFAULT, parse, change, tabs, qs, pageOf, pager, startOfCairoDay };
