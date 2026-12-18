// web/views/kit/button.js — The one button. A link when it has href, a form button otherwise.
"use strict";

const { html } = require("../../html");
const { icon } = require("../../icons");
const { common } = require("./attrs");

const VARIANTS = new Set(["main", "quiet"]);
const SIZES = new Set(["md", "sm"]);

/**
 * button({ label, variant: main|quiet, danger, size: md|sm, icon, href | type: submit|button, name, value,
 *          formaction, confirm, disabled, busy, cls, data, attrs })
 * `confirm` asks before the form is sent (the [data-confirm] handler in app.js), so it needs a form button.
 */
function button({ label, variant = "main", danger = false, size = "md", icon: glyph = "", href = "", type = "submit", name, value, formaction, confirm = "", disabled = false, busy = false, cls = "", data, attrs } = {}) {
  if (!VARIANTS.has(variant)) throw new Error(`kit.button: unknown variant "${variant}"`);
  if (!SIZES.has(size)) throw new Error(`kit.button: unknown size "${size}"`);
  if (href && confirm) throw new Error("kit.button: confirm works only on form buttons, not links");
  const base = ["ui-btn", variant === "quiet" && "quiet", danger && "danger", size === "sm" && "sm"];
  const inner = html`${glyph ? icon(glyph, size === "sm" ? 16 : 18) : ""}${label}`;
  if (href) {
    if (disabled) return html`<a${common({ cls, data, attrs }, ...base)} aria-disabled="true">${inner}</a>`;
    return html`<a${common({ cls, data, attrs }, ...base)} href="${href}">${inner}</a>`;
  }
  return html`<button type="${type}"${common({ cls, data, attrs }, ...base)}${name ? html` name="${name}"` : ""}${value !== undefined ? html` value="${value}"` : ""}${formaction ? html` formaction="${formaction}"` : ""}${confirm ? html` data-confirm="${confirm}"` : ""}${disabled || busy ? html` disabled` : ""}${busy ? html` aria-busy="true"` : ""}>${inner}</button>`;
}

/** A small, quiet, red button that asks first: Delete, Remove, Undo, Stop link. */
function confirmButton(o = {}) {
  if (!o.confirm) throw new Error("kit.confirmButton: confirm text is required");
  return button({ variant: "quiet", danger: true, size: "sm", type: "submit", ...o });
}

module.exports = { button, confirmButton };
