// web/views/phoneHelp.js — The one helper line under every phone box: which numbers are accepted.
"use strict";

const { html, raw } = require("../html");
const { L } = require("../../lib/copy");
const { dataAttrs } = require("./kit/attrs");

/**
 * The note under a phone box. It stays hidden until the number is wrong (ui.css shows it when the box is
 * :user-invalid or aria-invalid), so the boxes in a row stay lined up.
 */
const phoneHelp = (lang) => html`<small class="field-error" data-phone-help>${L(lang, "اكتب موبايل زي 01012345678، أو + وكود الدولة.", "Enter a mobile like 01012345678, or + and the country code.")}</small>`;

/** What a phone box may hold before the server checks it: digits (Latin or Arabic), +, spaces, dots, dashes, brackets. */
const PHONE_PATTERN = "[0-9\\u0660-\\u0669+ .\\(\\)\\-]{8,24}";

/** pattern + aria-invalid for a phone box; `bad` marks a number the server refused. */
const phoneAttrs = (bad = false) => ` pattern="${PHONE_PATTERN}"${bad ? ' aria-invalid="true"' : ""}`;

/**
 * The one phone box used on every page: label, the box (Latin digits, left to right, phone keypad) and the note
 * that only shows when the number is wrong. `hideLabel` keeps the label for screen readers only (inline rows);
 * `attrs` is trusted markup for extra attributes (htmx hooks); `data` = {hook: value} on the label.
 */
const phoneField = (lang, { name, label, value = "", required = false, bad = false, hideLabel = false, placeholder = "01012345678", autocomplete = "tel", attrs = "", cls = "", data } = {}) =>
  html`<label class="ui-phone${cls ? ` ${cls}` : ""}"${dataAttrs(data)}>${hideLabel ? html`<span class="sr-only">${label}</span>` : label}<input name="${name}" type="tel" inputmode="tel" dir="ltr" maxlength="24" autocomplete="${autocomplete}" placeholder="${placeholder}" value="${value || ""}"${raw(phoneAttrs(bad))}${required ? raw(" required") : ""}${raw(attrs ? ` ${attrs}` : "")}>${phoneHelp(lang)}</label>`;

module.exports = { phoneField, phoneHelp, phoneAttrs, PHONE_PATTERN };
