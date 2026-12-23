// web/views/kit/notice.js — The one saved / error / warning / info line at the top of a page or card.
"use strict";

const { html } = require("../../html");
const { icon } = require("../../icons");
const { common } = require("./attrs");

const TONES = { ok: "check", bad: "warn", warn: "bell", info: "help" };

/**
 * notice({ tone: ok|bad|warn|info, text, title, action, live, cls, data, attrs })
 * Screen readers hear bad and warn at once (role=alert) and ok/info politely (role=status); live: false for none.
 */
function notice({ tone = "info", text = "", title = "", action = "", live, cls = "", data, attrs } = {}) {
  if (!TONES[tone]) throw new Error(`kit.notice: unknown tone "${tone}"`);
  const role = live === false ? "" : tone === "bad" || tone === "warn" ? "alert" : "status";
  return html`<div${common({ cls, data, attrs }, "ui-notice", tone)}${role ? html` role="${role}"` : ""}>${icon(TONES[tone], 20)}<div class="ui-notice-body">${title ? html`<strong>${title}</strong>` : ""}${text ? html`<p>${text}</p>` : ""}</div>${action ? html`<div class="ui-notice-action">${action}</div>` : ""}</div>`;
}

module.exports = { notice };
