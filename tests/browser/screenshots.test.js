// tests/browser/screenshots.test.js — Pictures of the pages the shared web components changed, for a person to look at
// (CI keeps them as the "screenshots" artifact). English on a laptop as the owner, Arabic on a phone as a broker.
// It only checks that each page opens; the pictures are the point.
"use strict";

jest.mock("../../lib/whatsapp", () => require("../harness/fake-whatsapp"));
jest.mock("../../lib/ai", () => require("../harness/fake-ai"));
jest.mock("../../lib/supabase", () => require("../harness/fake-supabase"));

const fs = require("fs");
const path = require("path");
const { createHarness, closeHarness } = require("../harness/app");
const WebAuth = require("../../lib/webAuth");

const PORT = 4579;
const BASE = `http://127.0.0.1:${PORT}`;
const OUT = path.join(__dirname, "..", "..", "screenshots");
process.env.PUBLIC_BASE_URL = BASE;
jest.setTimeout(600000);

let h, browser, server, leadRef, unitCode;

beforeAll(async () => {
  h = await createHarness();
  await h.seedBroker("owner");
  fs.mkdirSync(OUT, { recursive: true });
  unitCode = "SHOT-1";
  await h.insertListing({ code: unitCode, compound: "Palm Hills" });
  await h.insertListing({ code: "SHOT-2", compound: "Mivida" });
  const broker = (await h.query("SELECT * FROM brokers WHERE id = $1", [h.BROKERS.broker.id]))[0];
  const r = await require("../../services/leads").captureLead(h.pool, broker, { phones: "01055550101", name: "Screenshot Client" });
  leadRef = r.lead.ref;
  const { chromium } = require("playwright");
  browser = await chromium.launch({ args: ["--no-sandbox"] });
  server = h.app.app.listen(PORT);
});

afterAll(async () => {
  if (browser) await browser.close();
  if (server) server.close();
  await closeHarness();
});

const PAGES = () => [
  ["units-new", "/app/units/new"], ["units", "/app/units"], ["unit", `/app/units/${unitCode}`], ["search", "/app/search"],
  ["cold-calls", "/app/cold-calls"], ["import", "/app/import"], ["catalogue", "/app/catalogue"], ["map", "/app/map"],
  ["compare", "/app/compare"], ["links", "/app/links"], ["ask", "/app/ask"], ["report", "/app/report"],
  ["leads", "/app/leads"], ["lead", `/app/leads/${leadRef}`], ["requests", "/app/requests"], ["calendar", "/app/calendar"],
  ["team", "/app/team"], ["settings", "/app/settings"], ["deals", "/app/deals"], ["commissions", "/app/commissions"],
  ["ads", "/app/ads"], ["owners", "/app/owners"], ["usage", "/app/usage"], ["dashboard", "/app/dashboard"],
  ["guide", "/app/guide"], ["plan", "/app/plan"], ["billing", "/app/billing"], ["leads-new", "/app/leads/new"], ["board", "/app/leads/board"],
  ["enquiries", "/app/portal-enquiries"], ["share", `/app/units/${unitCode}/share`], ["not-found", "/app/no-such-page"], ["offline", "/app/offline"]
];

async function signedIn(who, lang, viewport) {
  const id = h.BROKERS[who].id;
  await h.query("UPDATE brokers SET preferred_lang = $2 WHERE id = $1", [id, lang]);
  const ctx = await browser.newContext({ serviceWorkers: "block", viewport, reducedMotion: "reduce" });
  const pg = await ctx.newPage();
  const token = await WebAuth.issueLoginToken(h.pool, { id, agency_id: h.AGENCY_A });
  await pg.goto(`${BASE}/app/login/confirm?t=${token}`);
  await pg.click("form button[type=submit], form input[type=submit]");
  await pg.waitForLoadState("networkidle");
  return { ctx, pg };
}

test.each([["owner", "en", { width: 1366, height: 900 }], ["broker", "ar", { width: 390, height: 844 }]])("pictures of the changed pages: %s in %s", async (who, lang, viewport) => {
  const { ctx, pg } = await signedIn(who, lang, viewport);
  const broken = [];
  try {
    for (const [name, url] of PAGES()) {
      const res = await pg.goto(`${BASE}${url}`, { waitUntil: "networkidle" }).catch(() => null);
      if (!res || res.status() >= 500) broken.push(`${url} ${res ? res.status() : "no answer"}`);
      await pg.screenshot({ path: path.join(OUT, `${lang}-${who}-${name}.png`), fullPage: true }).catch(() => {});
      // The filters panel, open, where a list has one.
      if (["units", "leads", "owners"].includes(name) && (await pg.locator(".workspace-filters summary").count())) {
        await pg.locator(".workspace-filters summary").first().click();
        await pg.screenshot({ path: path.join(OUT, `${lang}-${who}-${name}-filters.png`) }).catch(() => {});
      }
    }
  } finally {
    await ctx.close();
  }
  expect(broken).toEqual([]);
});
