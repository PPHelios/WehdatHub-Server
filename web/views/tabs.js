// web/views/tabs.js — Radio tabs without script (up to six): a tab bar and one panel per tab. A #hash pointing into a
// panel opens it (web/static/app.js); `open` picks the tab shown first (a form's answer opens its own tab).
"use strict";

const { html } = require("../html");

/** panels: [[label, body, href?], …] (an href makes the tab a plain link with no panel); name: the radio group (unique on the page). */
function tabs(name, panels, { open = 0, cls = "", barClass = "" } = {}) {
  let at = Math.min(Math.max(0, open), panels.length - 1);
  if (panels[at][2]) at = panels.findIndex((p) => !p[2]);
  return html`<div class="tabs otabs${cls ? ` ${cls}` : ""}">
  ${panels.map((p, i) => (p[2] ? "" : html`<input type="radio" name="${name}" id="${name}-${i + 1}" class="tab-radio t${i + 1}"${i === at ? html` checked` : ""}>`))}
  <div class="tab-bar${barClass ? ` ${barClass}` : ""}">${panels.map(([label, , href], i) => (href ? html`<a href="${href}" class="l${i + 1}">${label}</a>` : html`<label for="${name}-${i + 1}" class="l${i + 1}">${label}</label>`))}</div>
  ${panels.map(([, body, href], i) => (href ? "" : html`<div class="tab-panel p${i + 1}" data-tab="${name}-${i + 1}">${body}</div>`))}
</div>`;
}

/** A switch between sibling pages (links, so each keeps its own URL): items [[href, label], …]. */
function seg(label, items, current) {
  return html`<nav class="seg" aria-label="${label}">${items.map(([href, text]) => html`<a href="${href}"${href === current ? html` aria-current="page"` : ""}>${text}</a>`)}</nav>`;
}

const panelTabs = (name, panels, options = {}) => tabs(name, panels, { ...options, barClass: "ui-tabbar" });

module.exports = { tabs, panelTabs, seg };
