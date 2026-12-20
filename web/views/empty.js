// web/views/empty.js — The empty state every list uses, now built by the shared kit (views/kit). Kept for existing callers.
"use strict";

const Kit = require("./kit");

/** @param {Object} o - { lang, text, action (html, optional), total0 (adds data-total="0" for tests/scripts), retry } */
function emptyState({ lang, text, action = "", total0 = false, retry = true }) {
  return Kit.emptyState({ lang, text, action, total0, retry });
}

/** The same empty state with an icon, a title and one main action; `refresh` labels an optional "Try again". */
function guidedEmpty({ symbol, title, text, href, label, refresh = "" }) {
  return Kit.emptyState({ icon: symbol, title, text, action: Kit.button({ href, label }), retry: refresh || false });
}

module.exports = { emptyState, guidedEmpty };
