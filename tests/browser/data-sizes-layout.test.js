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
const { SCROLLERS, audit } = require("../harness/layoutAudit");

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
