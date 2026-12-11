// web/views/ui.js — Builders for the ui-* look (KPI pill, card, segmented switch, table). No style attributes (CSP).
"use strict";

const { html } = require("../html");
const Charts = require("./charts");

/** One KPI pill; `tone` (good|bad|warn) colours the delta and the delta text always stays visible. */
function kpi({ label, value, delta = "", tone = "" }) {
  return html`<div class="ui-kpi" data-figure><span class="ui-kpi-label">${label}</span><strong class="ui-kpi-val">${value}${delta ? html` <span class="ui-delta${tone ? ` ${tone}` : ""}">${delta}</span>` : ""}</strong></div>`;
}

/** A titled card; `id` is optional. */
function card({ title = "", sub = "", id = "", body = "" }) {
  return html`<section class="ui-card"${id ? html` id="${id}"` : ""}>${title ? html`<div class="ui-card-head"><h2>${title}</h2>${sub ? html`<span class="ui-card-sub">${sub}</span>` : ""}</div>` : ""}${body}</section>`;
}

/** A switch between sibling pages: items [[href, label], …]. */
function seg(label, items, current) {
  return html`<nav class="ui-seg" data-seg aria-label="${label}">${items.map(([href, text]) => html`<a href="${href}"${href === current ? html` aria-current="page"` : ""}>${text}</a>`)}</nav>`;
}

/** A table that turns into cards on a phone: head = column labels (rows put the same label in data-label on each non-primary td). */
function table({ head = [], body, foot = "" }) {
  return html`<div class="ui-table-wrap"><table class="ui-table">${head.length ? html`<thead><tr>${head.map((h) => html`<th scope="col">${h}</th>`)}</tr></thead>` : ""}<tbody>${body}</tbody>${foot ? html`<tfoot>${foot}</tfoot>` : ""}</table></div>`;
}

/** Both chart builders are the owner board's (views/charts.js): role=img with the real values, a values table, "" below two points. */
const hbars = (rows, o) => Charts.hbars(rows, { max: 50, ...o });
const columns = (rows, { title, name = "", heads, lang }) => Charts.columns(rows.map((r) => ({ x: r.label, v: r.value, text: r.text })), "v", { xKey: "x", title, name, heads, lang });

const dataAttrs = (data = {}) => Object.entries(data).map(([k, v]) => html` data-${k}="${v}"`);
const navOf = (cls, label, items) => html`<nav class="${cls}" aria-label="${label}">${items.map(([href, text, current, data]) => html`<a href="${href}"${current ? html` aria-current="page"` : ""}${dataAttrs(data)}>${text}</a>`)}</nav>`;

/** E1 shared. The one flat tab bar; items [[href, label, current?, data?], …]. */
const tabBar = (label, items) => navOf("ui-tabbar", label, items);
/** Small second row, only where a tab has real sub-views (Money, Health). */
const subTabs = (label, items) => navOf("ui-tabbar is-sub", label, items);
/** Period chips (same border as the tabs, smaller). */
const periods = (label, items) => navOf("ui-periods", label, items);
/** A filter field: label over input. `control` is the ready input/select markup. */
const field = (label, control) => html`<label class="ui-field"><span>${label}</span>${control}</label>`;
/** One aligned filter bar: fields (from field()), one submit button, hidden = {name: value}; data = {hook: value}. */
function filterBar({ action, method = "get", fields = [], submit, hidden = {}, data = {}, cls = "" }) {
  return html`<form method="${method}" action="${action}" class="ui-filter${cls ? ` ${cls}` : ""}"${dataAttrs(data)}>${Object.entries(hidden).map(([k, v]) => html`<input type="hidden" name="${k}" value="${v}">`)}${fields}<button type="submit">${submit}</button></form>`;
}
/** Small quiet text button (e.g. refresh). */
const ghostButton = (text, attrs = {}) => html`<button type="submit" class="ui-ghost"${dataAttrs(attrs)}>${text}</button>`;
/** Key-value table: pairs [[label, value], …] with an aligned label column. */
const kv = (pairs) => html`<div class="ui-table-wrap"><table class="ui-table is-kv"><tbody>${pairs.map(([k, v]) => html`<tr><th scope="row">${k}</th><td>${v}</td></tr>`)}</tbody></table></div>`;

module.exports = { kpi, card, seg, table, hbars, columns, tabBar, subTabs, periods, field, filterBar, ghostButton, kv };
