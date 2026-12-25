// web/views/adWarnings.js — The "check these" box for ad text (domain/adWarnings.js): the text again with each flagged part
// marked, and one line per kind. A warning only: the text is already saved or still editable.
"use strict";

const { icon } = require("../icons");

const Warnings = require("../../domain/adWarnings");
const { html } = require("../html");
const { L } = require("../../lib/copy");

/** The text with flagged parts in <mark data-warn="kind">. */
const marked = (text, warnings) => Warnings.segments(text, warnings).map((s) => (s.kind ? html`<mark data-warn="${s.kind}" title="${s.kind}">${s.text}</mark>` : s.text));

/**
 * One box for several fields: byField = { field: warnings[] }, texts = { field: text }, names = { field: label }.
 * Empty string when nothing was flagged.
 */
function warningsBox(lang, byField, texts, names = {}, { title = null } = {}) {
  const fields = Object.keys(byField || {}).filter((f) => byField[f]?.length);
  if (!fields.length) return "";
  const kinds = [...new Set(fields.flatMap((f) => byField[f].map((w) => w.kind)))];
  return html`<section class="ui-notice stack" role="status" data-post-warnings>
  <strong>${icon("warn", 17)} ${title || L(lang, "اتحفظ. راجع الأجزاء المعلّمة (مجرد تنبيه):", "Saved. Check the marked parts (a warning only):")}</strong>
  <ul>${kinds.map((k) => html`<li><strong>${Warnings.label(k, lang)}</strong>: ${Warnings.hint(k, lang)}</li>`)}</ul>
  ${fields.map((f) => html`<div><span class="muted ui-small">${names[f] || f}</span><p dir="auto">${marked(texts[f], byField[f])}</p></div>`)}
</section>`;
}

module.exports = { marked, warningsBox };
