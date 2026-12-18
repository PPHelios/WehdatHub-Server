// web/views/kit/attrs.js — Small helpers every kit component shares: class lists, data-* hooks and extra attributes.
"use strict";

const { html } = require("../../html");

const NAME = /^[a-z][a-z0-9-]*$/;
const checkName = (k) => {
  if (!NAME.test(k)) throw new Error(`kit: bad attribute name "${k}"`);
  return k;
};

/** Joins class names, skipping empty ones. */
const cx = (...parts) => parts.flat().filter(Boolean).join(" ");

/** data = {hook: value}: true gives a bare data-hook, false/null/undefined leaves it out. Values are escaped. */
const dataAttrs = (data = {}) =>
  Object.entries(data || {})
    .filter(([, v]) => v !== undefined && v !== null && v !== false)
    .map(([k, v]) => (v === true ? html` data-${checkName(k)}` : html` data-${checkName(k)}="${v}"`));

/** attrs = {name: value} for anything else a page needs (hx-*, aria-*, autocomplete…). Same rules as dataAttrs. */
const extraAttrs = (attrs = {}) =>
  Object.entries(attrs || {})
    .filter(([, v]) => v !== undefined && v !== null && v !== false)
    .map(([k, v]) => {
      if (/^on/i.test(k) || k === "style") throw new Error(`kit: "${k}" is not allowed (CSP)`);
      return v === true ? html` ${checkName(k)}` : html` ${checkName(k)}="${v}"`;
    });

/** The class, data-* and extra attributes every component accepts. */
const common = ({ cls = "", data, attrs } = {}, ...base) => html` class="${cx(...base, cls)}"${dataAttrs(data)}${extraAttrs(attrs)}`;

module.exports = { cx, dataAttrs, extraAttrs, common };
