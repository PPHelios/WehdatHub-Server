// web/views/kit/heading.js — Page title (with an optional back link and meta line) and the card shell.
"use strict";

const { html } = require("../../html");
const { icon } = require("../../icons");
const { cx, dataAttrs, extraAttrs } = require("./attrs");

/** pageHeading({ title, glyph, description, actions, back: {href, label}, meta, hidden }): hidden keeps the h1 for screen readers only. */
function pageHeading({ title, glyph, description = "", actions = "", back = null, meta = "", hidden = false }) {
  if (hidden) return html`<h1 class="sr-only">${title}</h1>`;
  return html`<header class="ui-page-heading"><div>${back ? html`<a class="ui-back" href="${back.href}">${icon("back", 16)}${back.label}</a>` : ""}<h1>${glyph ? icon(glyph, 24) : ""}${title}</h1>${description ? html`<p class="muted">${description}</p>` : ""}${meta ? html`<div class="ui-page-meta">${meta}</div>` : ""}</div>${actions ? html`<div class="row wrap">${actions}</div>` : ""}</header>`;
}

const TAGS = new Set(["section", "article", "form", "div", "aside"]);
const TONES = new Set(["ok", "bad", "warn", "info"]);

/**
 * card({ title, sub, id, body, actions, tone: ok|bad|warn|info, collapsible, open, as: section|article|form|div|aside,
 *        level: 2|3, cls, data, attrs })
 * collapsible gives a <details> card whose head opens and closes it. A form card takes method/action in attrs.
 */
function card({ title = "", sub = "", id = "", body = "", actions = "", tone = "", collapsible = false, open = false, as = "section", level = 2, cls = "", data, attrs } = {}) {
  if (!TAGS.has(as)) throw new Error(`kit.card: unknown tag "${as}"`);
  if (tone && !TONES.has(tone)) throw new Error(`kit.card: unknown tone "${tone}"`);
  const h = level === 3 ? "h3" : "h2";
  const headInner = html`${title ? html`<${h}>${title}</${h}>` : ""}${sub ? html`<span class="ui-card-sub">${sub}</span>` : ""}`;
  const klass = cx("ui-card", tone && `is-${tone}`, collapsible && "is-collapsible", cls);
  const more = html`${id ? html` id="${id}"` : ""}${dataAttrs(data)}${extraAttrs(attrs)}`;
  if (collapsible) {
    return html`<details class="${klass}"${more}${open ? html` open` : ""}><summary class="ui-card-head">${headInner}</summary>${actions ? html`<div class="ui-card-actions">${actions}</div>` : ""}${body}</details>`;
  }
  const head = title || actions ? html`<div class="ui-card-head">${headInner}${actions ? html`<div class="ui-card-actions">${actions}</div>` : ""}</div>` : "";
  return html`<${as} class="${klass}"${more}>${head}${body}</${as}>`;
}

module.exports = { pageHeading, card };
