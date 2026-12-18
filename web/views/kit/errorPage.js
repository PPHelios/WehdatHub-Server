// web/views/kit/errorPage.js — The body of every error page: 404, 500, offline, file too large, plan ended, not in plan.
"use strict";

const { html } = require("../../html");
const { icon } = require("../../icons");
const { common } = require("./attrs");

/** errorPage({ code, title, text, action, reportLink: {href, label}, glyph }) — the page layout wraps it. */
function errorPage({ code = "", title, text = "", action = "", reportLink = null, glyph = "help", cls = "", data } = {}) {
  return html`<section${common({ cls, data: { "error-page": code || true, ...(data || {}) } }, "ui-error-page")}>${icon(glyph, 40)}${code ? html`<p class="ui-error-code">${code}</p>` : ""}<h1>${title}</h1>${text ? html`<p>${text}</p>` : ""}${action || reportLink ? html`<div class="ui-form-actions is-center">${action}${reportLink ? html`<a class="ui-btn quiet" href="${reportLink.href}">${reportLink.label}</a>` : ""}</div>` : ""}</section>`;
}

module.exports = { errorPage };
