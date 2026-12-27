// web/appBare.js — A public page opened from the phone app (app=1) must not lead anywhere that shows prices or a way to pay
// (App Store 3.1.1, Play payments policy). Links to the guide and legal pages keep the flag; other site links are dropped.
"use strict";

const STAYS = /^\/(app\/guide|privacy|terms|delete-account)(?=[?#]|$)/;

const fromApp = (req) => req.query.app === "1" || /[?&]app=1(&|$)/.test(String(req.get("referer") || ""));

function withFlag(href) {
  const [before, hash] = href.split("#");
  if (/(\?|&|&amp;)app=1(&|$)/.test(before)) return href;
  return `${before}${before.includes("?") ? "&amp;" : "?"}app=1${hash === undefined ? "" : `#${hash}`}`;
}

function bare(page) {
  return String(page).replace(/<a\b([^>]*?)\shref="([^"]*)"([^>]*)>([\s\S]*?)<\/a>/g, (link, before, href, after, inner) => {
    if (href.startsWith("?") || STAYS.test(href)) return `<a${before} href="${withFlag(href)}"${after}>${inner}</a>`;
    if (!href.startsWith("/")) return link;
    return /class="brand"/.test(before + after) ? `<span class="brand">${inner}</span>` : "";
  });
}

module.exports = { fromApp, bare };
