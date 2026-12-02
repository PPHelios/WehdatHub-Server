// web/views/empty.js — The one empty state every list uses: the message, an optional main action, and a "Try again" button
// (reloads the page, handled by [data-retry] in app.js; no inline handlers under the CSP).
"use strict";

const { html, raw } = require("../html");
const { L } = require("../../lib/copy");

/** @param {Object} o - { lang, text, action (html, optional), total0 (adds data-total="0" for tests/scripts) } */
function emptyState({ lang, text, action = "", total0 = false }) {
  return html`<div class="card empty" data-empty><p${total0 ? raw(' data-total="0"') : ""}>${text}</p>${action}<button type="button" class="secondary" data-retry>🔄 ${L(lang, "جرّب تاني", "Try again")}</button></div>`;
}

module.exports = { emptyState };
