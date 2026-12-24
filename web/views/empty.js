// web/views/empty.js — The empty state every list uses, now built by the shared kit (views/kit). Kept for existing callers.
"use strict";

const { html } = require("../html");
const Kit = require("./kit");

/** @param {Object} o - { lang, text, action (html, optional), total0 (adds data-total="0" for tests/scripts), retry } */
function emptyState({ lang, text, action = "", total0 = false, retry = true }) {
  return Kit.emptyState({ lang, text, action, total0, retry });
}

/** "See a sample office" on a page with nothing in it yet (services/sampleOffice.js), or nothing while it isn't loaded. */
const sampleLink = (broker, lang) => (broker?.sample_ready ? Kit.button({ href: "/app/sample", variant: "quiet", label: lang === "en" ? "See a sample office" : "اتفرج على مكتب تجريبي" }) : "");

/** The same empty state with an icon, a title and one main action; `refresh` labels an optional "Try again". */
function guidedEmpty({ symbol, title, text, href, label, refresh = "", more = "" }) {
  return Kit.emptyState({ icon: symbol, title, text, action: more ? html`${Kit.button({ href, label })}${more}` : Kit.button({ href, label }), retry: refresh || false });
}

module.exports = { sampleLink, emptyState, guidedEmpty };
