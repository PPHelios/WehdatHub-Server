// web/views/phoneHelp.js — The one helper line under every phone box: which numbers are accepted.
"use strict";

const { html } = require("../html");
const { L } = require("../../lib/copy");

/**
 * The note under a phone box. It stays hidden until the number is wrong (ui.css shows it when the box is
 * :user-invalid or aria-invalid), so the boxes in a row stay lined up.
 */
const phoneHelp = (lang) => html`<small class="field-error" data-phone-help>${L(lang, "اكتب موبايل زي 01012345678، أو + وكود الدولة.", "Enter a mobile like 01012345678, or + and the country code.")}</small>`;

/** What a phone box may hold before the server checks it: digits (Latin or Arabic), +, spaces, dots, dashes, brackets. */
const PHONE_PATTERN = "[0-9\\u0660-\\u0669+ .\\(\\)\\-]{8,24}";

/** pattern + aria-invalid for a phone box; `bad` marks a number the server refused. */
const phoneAttrs = (bad = false) => ` pattern="${PHONE_PATTERN}"${bad ? ' aria-invalid="true"' : ""}`;

module.exports = { phoneHelp, phoneAttrs, PHONE_PATTERN };
