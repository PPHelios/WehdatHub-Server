// tests/harness/layoutAudit.js — What is wrong with a page's layout: sideways scroll, cut text, controls on top of each other.
// `audit` runs inside the page: pg.evaluate(audit, SCROLLERS).
"use strict";

const SCROLLERS = ".scroll, .seg, .tabnav, .chipbar, [data-scroll], .ui-table-wrap, .ui-seg, pre, .charts, .board, [data-board]";

/** Runs in the page: what is wrong with the layout right now. */
const audit = (scrollers) => {
  const out = [];
  const de = document.documentElement;
  const inScroller = (e) => e.closest(scrollers);
  const label = (e) => `${e.tagName.toLowerCase()}${e.className && typeof e.className === "string" ? "." + e.className.trim().split(/\s+/).slice(0, 2).join(".") : ""}${(e.textContent || "").trim().slice(0, 24) ? ` “${(e.textContent || "").trim().slice(0, 24)}”` : ""}`;
  if (de.scrollWidth > de.clientWidth + 1) {
    const wide = [...document.querySelectorAll("body *")].filter((e) => e.getClientRects().length && e.getBoundingClientRect().right > de.clientWidth + 1 && !inScroller(e)).slice(0, 3).map(label);
    out.push(`sideways scroll (${de.scrollWidth} > ${de.clientWidth}): ${wide.join(", ")}`);
  }
  // Text cut off: a box that hides its overflow, holds text, and is narrower than its content, without an ellipsis to say so.
  for (const e of document.querySelectorAll("body *")) {
    if (!e.getClientRects().length || !(e.textContent || "").trim() || inScroller(e) || e.closest(".sr-only, [hidden], thead")) continue;
    const cs = getComputedStyle(e);
    if (cs.overflowX !== "hidden" && cs.overflowX !== "clip") continue;
    // the laptop side menu folds to an icon rail: its labels are hidden on purpose (opacity 0, still read by screen readers) until hover or focus
    if (e.matches(".sidemenu") && [...e.querySelectorAll(":is(a, summary) span")].every((s) => getComputedStyle(s).opacity === "0")) continue;
    if (e.scrollWidth > e.clientWidth + 2 && cs.textOverflow !== "ellipsis" && e.clientWidth > 0 && !e.matches("html, body")) out.push(`text cut off: ${label(e)} (${e.scrollWidth} > ${e.clientWidth})`);
  }
  // Controls on top of each other: visible links, buttons and fields whose boxes overlap (not parent/child, not fixed bars over content).
  // (the tick box in a card's corner and the board's scroll arrows sit on top of their strip on purpose)
  // A bar that stays on the screen (menus, the search box, a form's Next) lies over what scrolls under it, on purpose.
  const docked = (e) => { for (let p = e; p && p !== document.body; p = p.parentElement) if (["fixed", "sticky"].includes(getComputedStyle(p).position)) return true; return false; };
  const boxes = [...document.querySelectorAll("a[href], button, input, select, textarea")].filter((e) => e.getClientRects().length && !e.closest("[hidden], .sr-only, .skip-link, details:not([open]) > :not(summary)") && getComputedStyle(e).visibility !== "hidden" && getComputedStyle(e).opacity !== "0" && !e.classList.contains("tab-radio") && !e.classList.contains("pick") && !e.classList.contains("board-nav")).map((e) => ({ e, r: e.getBoundingClientRect(), fixed: docked(e) })).filter((b) => b.r.width > 4 && b.r.height > 4);
  let overlaps = 0;
  for (let i = 0; i < boxes.length && overlaps < 5; i++) for (let j = i + 1; j < boxes.length && overlaps < 5; j++) {
    const a = boxes[i], b = boxes[j];
    if (a.e.contains(b.e) || b.e.contains(a.e) || a.fixed || b.fixed) continue;
    const w = Math.min(a.r.right, b.r.right) - Math.max(a.r.left, b.r.left), hh = Math.min(a.r.bottom, b.r.bottom) - Math.max(a.r.top, b.r.top);
    const small = Math.min(a.r.width * a.r.height, b.r.width * b.r.height);
    if (w > 4 && hh > 4 && (w * hh) / small > 0.25) { overlaps++; out.push(`overlap: ${label(a.e)} × ${label(b.e)}`); }
  }
  return out;
};

module.exports = { SCROLLERS, audit };
