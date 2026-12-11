// web/views/ui.js — Builders for the ui-* look (KPI pill, card, segmented switch, table). No style attributes (CSP).
"use strict";

const { html } = require("../html");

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

/** Animated horizontal bars for a real series [{label, value, text}] (ui.js arms .ui-chart); the number is always written beside the bar. */
function hbars(rows, name) {
  const max = Math.max(1, ...rows.map((r) => r.value));
  return html`<figure class="ui-chart" data-chart="${name}"><ul class="ui-hbars">${rows.map((r) => html`<li><span>${r.label}</span><svg viewBox="0 0 100 14" preserveAspectRatio="none" aria-hidden="true"><rect class="hbar" x="0" y="0" width="${Math.max(r.value > 0 ? 2 : 0, Math.round((r.value / max) * 100))}" height="14" rx="4"></rect></svg><b dir="ltr">${r.text}</b></li>`)}</ul></figure>`;
}

const compact = new Intl.NumberFormat("en", { notation: "compact", maximumFractionDigits: 1 });

/** Animated columns for a real series [{label, value, text}]; the last one is the accent (same look as the deals chart). */
function columns(rows, { title, name = "", ltr = true }) {
  const W = 300, H = 110, top = 16, base = 90, slot = W / rows.length, bw = Math.min(28, slot * 0.6);
  const max = Math.max(1, ...rows.map((r) => r.value));
  return html`<figure class="ui-chart" data-chart="${name}"><svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${title}: ${rows.map((r) => `${r.label} ${r.text}`).join(", ")}"${ltr ? html` dir="ltr"` : ""}>
    <line class="grid" x1="0" x2="${W}" y1="${base}" y2="${base}"></line>
    ${rows.map((r, i) => {
      const h = r.value > 0 ? Math.max(3, Math.round((r.value / max) * (base - top))) : 0, x = Math.round(slot * i + (slot - bw) / 2), cx = Math.round(slot * i + slot / 2);
      return html`<g><rect class="bar${i === rows.length - 1 ? " last" : ""}" data-i="${i}" x="${x}" y="${base - h}" width="${Math.round(bw)}" height="${h}" rx="4"><title>${r.label}: ${r.text}</title></rect>
        <text class="axis" x="${cx}" y="${base - h - 4}" text-anchor="middle">${compact.format(r.value)}</text><text class="axis" x="${cx}" y="${H - 6}" text-anchor="middle">${r.label}</text></g>`;
    })}</svg></figure>`;
}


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
