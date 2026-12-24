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

/**
 * iconButton({ label, glyph | body, type: button|submit, pressed, cls, data, attrs }): a round button with only an icon;
 * label is what screen readers hear. body is ready markup when one button swaps icons (the mic that turns into send).
 */
function iconButton({ label, glyph = "", body = "", type = "button", pressed, size = 20, cls = "", data, attrs } = {}) {
  if (!label) throw new Error("kit.iconButton: label is required");
  return html`<button type="${type}"${common({ cls, data, attrs }, "ui-icon-btn")}${pressed !== undefined ? html` aria-pressed="${pressed ? "true" : "false"}"` : ""} aria-label="${label}">${body || icon(glyph, size)}</button>`;
}

/** fileButton({ label, glyph, note, input }): a quiet button that opens the file picker; input is the ready <input type="file">. */
function fileButton({ label, glyph = "", note = "", input, cls = "", data } = {}) {
  return html`<label${common({ cls, data }, "ui-btn", "quiet")}>${glyph ? icon(glyph, 18) : ""}${label}${note ? html` <span class="muted">${note}</span>` : ""}${input}</label>`;
}

module.exports = { button, confirmButton, iconButton, fileButton };
