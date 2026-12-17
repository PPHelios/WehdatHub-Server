// tests/browser/data-sizes-layout.test.js — The main screens at no data and with the large Aqar Prime set (300 units, 150 leads, 30 people),
// on a phone and a laptop, in Arabic and English: no sideways page scroll, no text cut off, no two controls on top of each other.
// Needs Chromium and Playwright (npx playwright install chromium). SHOW_LAYOUT=1 prints every finding.
"use strict";
jest.mock("../../lib/whatsapp", () => require("../harness/fake-whatsapp"));
jest.mock("../../lib/ai", () => require("../harness/fake-ai"));
jest.mock("../../lib/supabase", () => require("../harness/fake-supabase"));
const { createHarness, closeHarness } = require("../harness/app");
const WebAuth = require("../../lib/webAuth");
const { seedLarge } = require("../../scripts/seed-aqar-prime-large");

const PORT = 4581;
const BASE = `http://127.0.0.1:${PORT}`;
process.env.PUBLIC_BASE_URL = BASE;
jest.setTimeout(900000);

const PAGES = ["/", "/units", "/leads", "/leads/board", "/deals", "/dashboard", "/campaigns", "/cold-calls", "/calendar", "/commissions", "/sources", "/insights", "/winloss", "/catalogue", "/team", "/owners", "/activity-log", "/more"];
const VIEWPORTS = { phone: { width: 390, height: 844 }, laptop: { width: 1280, height: 800 } };
const SCROLLERS = ".scroll, .seg, .tabnav, .chipbar, [data-scroll], .ui-table-wrap, .ui-seg, pre, .charts, .board, [data-board]";

let h, browser, server, ownerId;
beforeAll(async () => {
  h = await createHarness();
  await h.seedBroker("owner");
  for (const t of ["deals", "leads", "listings", "viewings"]) await h.pool.query(`DELETE FROM ${t} WHERE agency_id = $1`, [h.AGENCY_A]).catch(() => {});
  ownerId = h.BROKERS.owner.id;
  const { chromium } = require("playwright");
  browser = await chromium.launch({ args: ["--no-sandbox"] });
  server = h.app.app.listen(PORT);
});
afterAll(async () => {
  if (browser) await browser.close();
  if (server) server.close();
  await closeHarness();
});

async function open(lang, viewport) {
  const ctx = await browser.newContext({ serviceWorkers: "block", viewport });
  const pg = await ctx.newPage();
  await h.query("UPDATE brokers SET preferred_lang = $2 WHERE id = $1", [ownerId, lang]);
  const token = await WebAuth.issueLoginToken(h.pool, { id: ownerId, agency_id: h.AGENCY_A });
  await pg.goto(`${BASE}/app/login/confirm?t=${token}`);
  await pg.click("form button[type=submit], form input[type=submit]");
  await pg.waitForLoadState("networkidle");
  return { ctx, pg };
}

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
  const boxes = [...document.querySelectorAll("a[href], button, input, select, textarea")].filter((e) => e.getClientRects().length && !e.closest("[hidden], .sr-only, .skip-link, details:not([open]) > :not(summary)") && getComputedStyle(e).visibility !== "hidden" && getComputedStyle(e).opacity !== "0" && !e.classList.contains("tab-radio") && !e.classList.contains("pick") && !e.classList.contains("board-nav")).map((e) => ({ e, r: e.getBoundingClientRect(), fixed: !!(e.closest("nav, header") && ["fixed", "sticky"].includes(getComputedStyle(e.closest("nav, header")).position)) })).filter((b) => b.r.width > 4 && b.r.height > 4);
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

async function sweep(size) {
  const findings = [];
  for (const lang of ["ar", "en"]) for (const [vp, viewport] of Object.entries(VIEWPORTS)) {
    const { ctx, pg } = await open(lang, viewport);
    for (const path of PAGES) {
      const resp = await pg.goto(`${BASE}/app${path}`, { waitUntil: "networkidle" }).catch((e) => ({ status: () => 0, err: e.message }));
      if (resp.status() >= 500 || resp.status() === 0) { findings.push(`${size} ${lang} ${vp} ${path}: status ${resp.status()}`); continue; }
      const got = await pg.evaluate(audit, SCROLLERS);
      for (const f of got) findings.push(`${size} ${lang} ${vp} ${path}: ${f.replace(/\s+/g, " ")}`);
      if (got.length && process.env.SHOT_DIR) await pg.screenshot({ path: `${process.env.SHOT_DIR}/${size}-${lang}-${vp}-${path.replace(/\W+/g, "_")}.png`, fullPage: false });
    }
    await ctx.close();
  }
  if (process.env.SHOW_LAYOUT) console.log(`--- ${size}: ${findings.length} findings\n${findings.join("\n")}`);
  return findings;
}

test("no data: nothing is cut off, overlapping or scrolling sideways", async () => {
  expect(await sweep("empty")).toEqual([]);
});

test("large set: nothing is cut off, overlapping or scrolling sideways", async () => {
  await seedLarge(h.pool, h.AGENCY_A, { now: new Date() });
  expect(await sweep("large")).toEqual([]);
});
