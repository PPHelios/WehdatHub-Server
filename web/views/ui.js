// web/views/ui.js — Builders for the ui-* look (KPI pill, card, segmented switch, table). No style attributes (CSP).
"use strict";

const { html, raw } = require("../html");
const { icon } = require("../icons");
const Charts = require("./charts");
// pageHeading, card and field now live in the shared kit (views/kit); re-exported here so existing pages keep working.
const { pageHeading, card } = require("./kit/heading");
const { field } = require("./kit/field");
const { button } = require("./kit/button");

/** One KPI pill; `tone` (good|bad|warn) colours the delta and the delta text always stays visible. */
function kpi({ label, value, delta = "", tone = "" }) {
  return html`<div class="ui-kpi" data-figure><span class="ui-kpi-label">${label}</span><strong class="ui-kpi-val">${value}${delta ? html` <span class="ui-delta${tone ? ` ${tone}` : ""}">${delta}</span>` : ""}</strong></div>`;
}



const dataAttrs = (data = {}) => Object.entries(data).map(([k, v]) => html` data-${k}="${v}"`);
/** One figure that opens the list behind it. `change` (with `tone` good|bad|warn and a `glyph` that says the same without colour) and `note` are optional lines under it. */
function metricTile({ href, label, value, change = "", tone = "", glyph = "", note = "", progress = null, data = {} }) {
  return html`<a class="ui-metric-link" href="${href}"${dataAttrs(data)}><div class="ui-kpi" data-figure><span class="ui-kpi-label">${label}</span><strong class="ui-kpi-val">${value}</strong>${change ? html`<span class="ui-delta${tone ? ` ${tone}` : ""}">${glyph ? icon(glyph, 14) : ""}${change}</span>` : ""}${note ? html`<span class="ui-kpi-note">${note}</span>` : ""}${progress === null ? "" : html`<progress max="100" value="${progress}" aria-label="${progress}%"></progress>`}</div></a>`;
}
/** A switch between sibling pages: items [[href, label, current?, data?], …]; `current` is an href, or each item says. data = {hook: value} on the nav. */
function seg(label, items, current, { data = {} } = {}) {
  return html`<nav class="ui-seg" data-seg aria-label="${label}"${dataAttrs(data)}>${items.map(([href, text, on, linkData]) => html`<a href="${href}"${dataAttrs(linkData)}${(on === undefined ? href === current : on) ? html` aria-current="page"` : ""}>${text}</a>`)}</nav>`;
}

/** Calendar windows shared by Home and the data entry workspace. */
function monthPeriods(en, window, link) {
  const items = [
    ["today", en ? "Today" : "النهارده"],
    ["week", en ? "This week" : "الأسبوع ده"],
    ["month", en ? "This month" : "الشهر ده"]
  ];
  return seg(en ? "Period" : "الفترة", items.map(([key, label]) => [link(key), label]), window ? link(window) : "");
}

/** Compare like amounts within a column. The printed number remains the accessible value. */
function amountBar(label, value, peak) {
  return html`<span class="ui-amount">${label}${peak > 0 ? html`<progress aria-hidden="true" max="${peak}" value="${Math.max(0, value)}"></progress>` : ""}</span>`;
}

/** A table that turns into cards on a phone: head = column labels or { text, num } (rows put the same label in data-label on each non-primary td). */
function table({ head = [], body, foot = "" }) {
  return html`<div class="ui-table-wrap" tabindex="0"><table class="ui-table">${head.length ? html`<thead><tr>${head.map((h) => (h && typeof h === "object" && "text" in h ? html`<th scope="col"${h.num ? html` class="num"` : ""}>${h.text}</th>` : html`<th scope="col">${h}</th>`))}</tr></thead>` : ""}<tbody>${body}</tbody>${foot ? html`<tfoot>${foot}</tfoot>` : ""}</table></div>`;
}

/** Both chart builders are the owner board's (views/charts.js): role=img with the real values, a values table, "" below two points. */
const hbars = (rows, o) => Charts.hbars(rows, { max: 50, ...o });
const columns = (rows, { title, name = "", heads, lang }) => Charts.columns(rows.map((r) => ({ x: r.label, v: r.value, text: r.text, href: r.href })), "v", { xKey: "x", title, name, heads, lang });

const navOf = (cls, label, items, data) => html`<nav class="${cls}" aria-label="${label}"${dataAttrs(data)}>${items.map(([href, text, current, linkData]) => html`<a href="${href}"${current ? html` aria-current="page"` : ""}${dataAttrs(linkData)}>${text}</a>`)}</nav>`;

/** E1 shared. The one flat tab bar; items [[href, label, current?, data?], …]. */
const tabBar = (label, items, { cls = "", data } = {}) => navOf(cls ? `ui-tabbar ${cls}` : "ui-tabbar", label, items, data);
/** Small second row, only where a tab has real sub-views (Money, Quality). */
const subTabs = (label, items) => navOf("ui-tabbar is-sub", label, items);
/** Period chips (same border as the tabs, smaller). */
const periods = (label, items) => navOf("ui-periods", label, items);
/** One aligned filter bar: fields (from field()), one submit button, hidden = {name: value}; data = {hook: value}. */
function filterBar({ action, method = "get", fields = [], submit, hidden = {}, data = {}, cls = "" }) {
  return html`<form method="${method}" action="${action}" class="ui-filter${cls ? ` ${cls}` : ""}"${dataAttrs(data)}>${Object.entries(hidden).map(([k, v]) => html`<input type="hidden" name="${k}" value="${v}">`)}${fields}${button({ label: submit })}</form>`;
}
/**
 * The dashboard's date filter, shared by every report: period buttons, then a "Custom dates" panel
 * with From/To and one Apply button. periods = [[href, text, current]]; hidden = {name: value};
 * `more` = extra controls inside the same form (after the dates); data = {hook: value}.
 */
function dateFilter({ action, en, periods, from = "", to = "", hidden = {}, more = "", data = {} }) {
  const t = (ar, e) => (en ? e : ar);
  const custom = !periods.some((p) => p[2]) && Boolean(from || to);
  return html`<form method="get" action="${action}" class="ui-toolbar ui-date-filter"${dataAttrs(data)}>
  <nav class="ui-seg" data-seg aria-label="${t("الفترة", "Period")}">${periods.map(([href, text, current]) => html`<a href="${href}"${current ? html` aria-current="page"` : ""}>${text}</a>`)}</nav>
  ${Object.entries(hidden).map(([k, v]) => html`<input type="hidden" name="${k}" value="${v}">`)}
  <details class="ui-range"${custom ? html` open` : ""}><summary>${icon("calendar", 16)} ${t("فترة مخصصة", "Custom dates")}</summary>
  <div class="ui-filter">${field(t("من تاريخ", "From date"), html`<input type="date" name="from" value="${from}">`)}${field(t("لحد تاريخ", "To date"), html`<input type="date" name="to" value="${to}">`)}${button({ label: t("اعرض الفترة", "Apply date range") })}</div>
  </details>${more}
</form>`;
}
/** Small quiet text button (e.g. refresh). */
const ghostButton = (text, attrs = {}) => button({ label: text, variant: "quiet", size: "sm", data: attrs });
/** Key-value table: pairs [[label, value], …] with an aligned label column. */
const kv = (pairs) => html`<div class="ui-table-wrap"><table class="ui-table is-kv"><tbody>${pairs.map(([k, v]) => html`<tr><th scope="row">${k}</th><td>${v}</td></tr>`)}</tbody></table></div>`;

function workspaceSearch({ id, action, value, label, placeholder, lang, ltr = false }) {
  return html`<div class="searchbox">${require("../icons").icon("search", 18)}<input id="${id}" hx-preserve="true" hx-get="${action}" hx-include="closest form" hx-select="main" hx-target="main" hx-swap="outerHTML" hx-trigger="input changed delay:300ms" hx-push-url="true" name="q" value="${value}"${ltr ? html` dir="ltr"` : ""} aria-label="${label}" placeholder="${placeholder}">${button({ label: lang === "en" ? "Search" : "بحث", cls: "sr-only" })}</div>`;
}

function workspaceFilters({ active, lang, body }) {
  return html`<details class="workspace-filters"><summary>${require("../icons").icon("funnel",16)} ${lang === "en" ? "Filters" : "الفلاتر"}${active ? html` <span class="ui-pill info">${active}</span>` : ""}</summary><div class="workspace-filters-panel">${body}</div></details>`;
}

function recordFacts(items) {
  return html`<dl class="ui-record-facts">${items.map(([label, value]) => html`<div><dt>${label}</dt><dd>${value}</dd></div>`)}</dl>`;
}

/** With `slots`, static/slots.js adds day and hour buttons that name the booked times. */
function dateTimeField({ label, value, slots }) {
  return html`<div class="ui-date-field"${slots ? html` data-slots="${JSON.stringify(slots)}"` : ""}><label><span>${label} *</span><input type="datetime-local" name="at" required value="${value}"></label></div>`;
}

function sectionTabBar(label, items) {
  return html`<nav class="ui-tabbar hub-tabs" role="tablist" aria-label="${label}" data-settings-nav>
    ${items.filter(Boolean).map(([href, title], index) => html`<a href="${href}" role="tab" aria-selected="${index === 0 ? "true" : "false"}">${title}</a>`)}
  </nav>`;
}

function shortcutLink({ href, glyph, title, description, data, external = false }) {
  return html`<a class="tile-link ui-shortcut" href="${href}"${external ? html` target="_blank" rel="noopener"` : ""}${dataAttrs(data)}>
    ${require("../icons").icon(glyph, 24)}
    <span><b>${title}</b>${description ? html`<span class="muted">${description}</span>` : ""}</span>
    <span class="ui-shortcut-arrow" aria-hidden="true"></span>
  </a>`;
}

function shortcutList(items) {
  return html`<div class="ui-shortcuts">${items.filter(Boolean).map(shortcutLink)}</div>`;
}

/** One button that opens a short list of actions: the same look for Status, More and any other overflow menu. */
// A short, friendly time in Cairo: "5 min ago", "Today 9:50 AM", "Yesterday 8:55 PM", else "12 Dec 9:50 AM" (the year only when it differs).
const CAIRO = "Africa/Cairo";
const cairoDay = (d) => new Intl.DateTimeFormat("en-CA", { timeZone: CAIRO }).format(d);
function friendlyTime(value, lang, now = new Date()) {
  const d = new Date(value);
  const en = lang === "en";
  const locale = en ? "en-US" : "ar-EG-u-nu-latn";
  const mins = Math.floor((now - d) / 60000);
  if (mins >= 0 && mins < 60) {
    if (mins < 1) return en ? "Just now" : "دلوقتي";
    if (en) return `${mins} min ago`;
    return mins === 1 ? "من دقيقة" : mins === 2 ? "من دقيقتين" : mins <= 10 ? `من ${mins} دقايق` : `من ${mins} دقيقة`;
  }
  const time = new Intl.DateTimeFormat(locale, { timeZone: CAIRO, hour: "numeric", minute: "2-digit" }).format(d);
  if (cairoDay(d) === cairoDay(now)) return `${en ? "Today" : "النهارده"} ${time}`;
  if (cairoDay(d) === cairoDay(new Date(now - 864e5))) return `${en ? "Yesterday" : "امبارح"} ${time}`;
  const sameYear = cairoDay(d).slice(0, 4) === cairoDay(now).slice(0, 4);
  const day = new Intl.DateTimeFormat(locale, { timeZone: CAIRO, day: "numeric", month: "short", ...(sameYear ? {} : { year: "numeric" }) }).format(d);
  return `${day} ${time}`;
}

const { menu } = require("./kit/menu");

/** A card section as one row that opens: its heading is the row's title, the rest is the body. */
function openRow(node, open = false) {
  const s = String(node || "");
  const m = s.match(/<h2>([\s\S]*?)<\/h2>/);
  if (!s || !m) return node || "";
  return raw(`<details class="acc"${open ? " open" : ""}><summary>${m[1]}</summary><div class="acc-body">${s.replace(m[0], "")}</div></details>`);
}

/** Accessible drag-and-drop file picker shared by unit and lead imports. */
function fileDropzone({ name, accept, label, hint = "", lang, required = true }) {
  const en = lang === "en";
  return html`<div class="ui-dropzone" data-dropzone>
  <label class="ui-dropzone-label">
    ${icon("import", 20)}
    <strong>${label}</strong>
    ${hint ? html`<span class="muted">${hint}</span>` : ""}
    <span class="ui-dropzone-cta">${en ? "Drag a file here or click to choose" : "اسحب الملف هنا أو اضغط لاختياره"}</span>
    <input type="file" name="${name}" accept="${accept}"${required ? raw(" required") : ""}>
  </label>
  <div class="ui-dropzone-picked" data-dropzone-picked hidden>
    <bdi data-dropzone-name></bdi>
    <span class="muted" data-dropzone-size></span>
    ${button({ label: en ? "Replace" : "تغيير", type: "button", variant: "quiet", size: "sm", attrs: { "data-dropzone-clear": "" } })}
  </div>
</div>`;
}

module.exports = { openRow, fileDropzone, friendlyTime, menu, pageHeading, sectionTabBar, shortcutLink, shortcutList, recordFacts, dateTimeField, workspaceSearch, workspaceFilters, monthPeriods, amountBar, kpi, metricTile, card, seg, table, hbars, columns, tabBar, subTabs, periods, field, filterBar, dateFilter, ghostButton, kv };
