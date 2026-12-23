// web/views/kit/lists.js — Paging, empty states, status tags and filter chips.
"use strict";

const { html } = require("../../html");
const { icon } = require("../../icons");
const { L } = require("../../../lib/copy");
const { common, extraAttrs: extra } = require("./attrs");
const { button } = require("./button");

/** pager({ page (1-based), pages, link: (n) => href, lang, label }): Previous, "2 / 5", Next. Nothing for one page. */
function pager({ page, pages, link, lang, label = "", cls = "", data } = {}) {
  if (!(pages > 1)) return "";
  const prev = page > 1 ? button({ href: link(page - 1), label: L(lang, "السابق", "Previous"), icon: "back", variant: "quiet", size: "sm", cls: "is-prev" }) : "";
  const next = page < pages ? button({ href: link(page + 1), label: L(lang, "التالي", "Next"), icon: "back", variant: "quiet", size: "sm", cls: "is-next" }) : "";
  return html`<nav${common({ cls, data: { pager: "", ...data } }, "ui-pager")} aria-label="${label || L(lang, "الصفحات", "Pages")}">${prev}<span class="ui-muted">${page} / ${pages}</span>${next}</nav>`;
}

/**
 * emptyState({ lang, text, title, icon, action, retry, total0, cls, data }): one look for every empty list.
 * retry: true adds "Try again" (reloads, [data-retry] in app.js), a string uses that label, false hides it.
 */
function emptyState({ lang, text, title = "", icon: glyph = "", action = "", retry = true, total0 = false, cls = "", data } = {}) {
  const again = retry ? html`<button type="button" class="ui-btn quiet" data-retry>${typeof retry === "string" ? retry : L(lang, "جرّب تاني", "Try again")}</button>` : "";
  return html`<div${common({ cls, data: { empty: true, ...(data || {}) } }, "ui-guidance")}>${glyph ? icon(glyph, 24) : ""}${title ? html`<strong>${title}</strong>` : ""}<p${total0 ? html` data-total="0"` : ""}>${text}</p>${action}${again}</div>`;
}

const TONES = new Set(["", "ok", "bad", "warn", "info"]);

/** tag({ text, tone: ok|bad|warn|info, icon }): a status label, not clickable. */
function tag({ text, tone = "", icon: glyph = "", cls = "", data } = {}) {
  if (!TONES.has(tone)) throw new Error(`kit.tag: unknown tone "${tone}"`);
  return html`<span${common({ cls, data }, "ui-pill", tone)}>${glyph ? icon(glyph, 14) : ""}${text}</span>`;
}

/** chip({ text, href, current, count, pressed, name, value, type: button|submit, disabled }): a filter chip, a link (href) or a toggle button. */
function chip({ text, href = "", current = false, count, pressed = false, name, value, type = "button", disabled = false, cls = "", data, attrs } = {}) {
  const n = count !== undefined && count !== null ? html` <b>${count}</b>` : "";
  if (href) return html`<a${common({ cls, data, attrs }, "ui-chip")} href="${href}"${current ? html` aria-current="page"` : ""}>${text}${n}</a>`;
  return html`<button type="${type}"${common({ cls, data, attrs }, "ui-chip")} aria-pressed="${pressed ? "true" : "false"}"${name ? html` name="${name}"` : ""}${value !== undefined ? html` value="${value}"` : ""}${disabled ? html` disabled` : ""}>${text}${n}</button>`;
}

/** choice({ type: radio|checkbox, name, value, checked, text }): one pick in a row of choices, no script needed. */
function choice({ type = "radio", name, value, checked = false, text, cls = "", data, attrs } = {}) {
  if (type !== "radio" && type !== "checkbox") throw new Error(`kit.choice: unknown type "${type}"`);
  return html`<label${common({ cls, data }, "ui-choice")}><input type="${type}" name="${name}" value="${value}"${checked ? html` checked` : ""}${extra(attrs)}><span>${text}</span></label>`;
}

module.exports = { pager, emptyState, tag, chip, choice };
