// web/views/kit/field.js — Form fields: one label-over-box look, a hint, an error line, and a set width (no full-width boxes by accident).
"use strict";

const { html } = require("../../html");
const { common, extraAttrs } = require("./attrs");

const WIDTHS = new Set(["sm", "md", "lg", "full"]);

/**
 * field(label, control): the filter-bar form (unchanged markup).
 * field({ label, control, hint, error, required, width: sm|md|lg|full, cls, data }): label, ready control markup,
 * an optional hint, and an error line that shows only when `error` is given.
 */
function field(label, control) {
  if (typeof label !== "object" || label === null || label.text !== undefined) return html`<label class="ui-field"><span>${label}</span>${control}</label>`;
  const o = label;
  const { hint = "", error = "", required = false, width = "md", cls = "", data } = o;
  if (!WIDTHS.has(width)) throw new Error(`kit.field: unknown width "${width}"`);
  return html`<label${common({ cls, data }, "ui-field", `w-${width}`)}><span>${o.label}${required ? html` <b class="ui-req" aria-hidden="true">*</b>` : ""}</span>${o.control}${hint ? html`<small class="ui-form-hint">${hint}</small>` : ""}${error ? html`<small class="field-error is-on" role="alert">${error}</small>` : ""}</label>`;
}

const boxAttrs = ({ name, required, error, placeholder, maxlength, dir, autocomplete, attrs }) =>
  html` name="${name}"${required ? html` required` : ""}${error ? html` aria-invalid="true"` : ""}${placeholder ? html` placeholder="${placeholder}"` : ""}${maxlength ? html` maxlength="${maxlength}"` : ""}${dir ? html` dir="${dir}"` : ""}${autocomplete ? html` autocomplete="${autocomplete}"` : ""}${extraAttrs(attrs)}`;

const wrap = (o, control) => field({ label: o.label, control, hint: o.hint, error: o.error, required: o.required, width: o.width, cls: o.cls, data: o.data });

/** textInput({ name, label, value, type, hint, error, required, width, placeholder, maxlength, dir, autocomplete, attrs }) — not for phones: use phoneField. */
function textInput(o) {
  const { type = "text", value = "" } = o;
  if (type === "tel") throw new Error("kit.textInput: phones use phoneField");
  return wrap(o, html`<input type="${type}" value="${value ?? ""}"${boxAttrs(o)}>`);
}

/** select({ name, label, options: [[value, text], …], value, … }) */
function select(o) {
  const { options = [], value = "" } = o;
  return wrap(o, html`<select${boxAttrs(o)}>${options.map(([v, t]) => html`<option value="${v}"${String(v) === String(value ?? "") ? html` selected` : ""}>${t}</option>`)}</select>`);
}

/** textarea({ name, label, value, rows, … }) */
function textarea(o) {
  const { value = "", rows = 3 } = o;
  return wrap(o, html`<textarea rows="${rows}"${boxAttrs(o)}>${value ?? ""}</textarea>`);
}

/** checkbox({ name, label, checked, value, hint, cls, data, attrs }): box first, label beside it. */
function checkbox({ name, label, checked = false, value = "1", hint = "", cls = "", data, attrs }) {
  return html`<label${common({ cls, data }, "ui-check")}><input type="checkbox" name="${name}" value="${value}"${checked ? html` checked` : ""}${extraAttrs(attrs)}><span>${label}${hint ? html`<small class="ui-form-hint">${hint}</small>` : ""}</span></label>`;
}

/** formActions({ primary, secondary, align: start|end|between, cls }): the row of buttons at the end of a form. */
function formActions({ primary = "", secondary = [], align = "start", cls = "", data } = {}) {
  if (!["start", "end", "between"].includes(align)) throw new Error(`kit.formActions: unknown align "${align}"`);
  return html`<div${common({ cls, data }, "ui-form-actions", `is-${align}`)}>${primary}${secondary}</div>`;
}

module.exports = { field, textInput, select, textarea, checkbox, formActions };
