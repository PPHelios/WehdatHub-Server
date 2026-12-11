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

module.exports = { kpi, card, seg, table };
