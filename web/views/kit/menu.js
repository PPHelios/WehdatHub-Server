// web/views/kit/menu.js — The one "More" menu: a quiet button that opens a list of actions.
"use strict";

const { html, raw } = require("../../html");
const { icon } = require("../../icons");

/** menu({ label, ico, items, cls, attrs }): items is ready markup (buttons or links); attrs is a raw attribute string. */
const menu = ({ label, ico = "more", items, cls = "", attrs = "" }) =>
  html`<details class="ui-menu${cls ? ` ${cls}` : ""}"${raw(attrs ? ` ${attrs}` : "")}><summary class="ui-btn quiet">${icon(ico, 17)} ${label}</summary><div class="ui-menu-list">${items}</div></details>`;

/** toggle({ label, glyph, body, cls, small, main, open }): a button that opens a panel under it (help, a short form); quiet unless main. */
const toggle = ({ label, glyph = "help", body, cls = "", small = true, main = false, open = false }) =>
  html`<details class="ui-toggle${cls ? ` ${cls}` : ""}"${open ? raw(" open") : ""}><summary class="ui-btn${main ? "" : " quiet"}${small ? " sm" : ""}">${icon(glyph, small ? 15 : 17)} ${label}</summary>${body}</details>`;

module.exports = { menu, toggle };
