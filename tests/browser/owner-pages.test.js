// tests/browser/owner-pages.test.js — Pictures of the platform owner's pages on a laptop and a phone (the "screenshots"
// artifact), and a check that none of them scrolls sideways.
"use strict";

jest.mock("../../lib/whatsapp", () => require("../harness/fake-whatsapp"));
jest.mock("../../lib/ai", () => require("../harness/fake-ai"));
jest.mock("../../lib/supabase", () => require("../harness/fake-supabase"));

const fs = require("fs");
const path = require("path");
const { createHarness, closeHarness } = require("../harness/app");
const WebAuth = require("../../lib/webAuth");
const { resetConfig } = require("../../config");

const PORT = 4583;
const BASE = `http://127.0.0.1:${PORT}`;
const OUT = path.join(__dirname, "..", "..", "screenshots");
process.env.PUBLIC_BASE_URL = BASE;
jest.setTimeout(300000);

let h, browser, server;

beforeAll(async () => {
  h = await createHarness();
  process.env.OWNER_BROKER_IDS = h.BROKERS.admin.id;
  resetConfig();
  fs.mkdirSync(OUT, { recursive: true });
  const { chromium } = require("playwright");
  browser = await chromium.launch({ args: ["--no-sandbox"] });
  server = h.app.app.listen(PORT);
});
afterAll(async () => {
  delete process.env.OWNER_BROKER_IDS;
  resetConfig();
  if (browser) await browser.close();
  if (server) server.close();
  await closeHarness();
});

test.each([["en", 1280], ["ar", 375]])("owner pages in %s at %i", async (lang, width) => {
  const b = h.BROKERS.admin;
  await h.query("UPDATE brokers SET preferred_lang = $2 WHERE id = $1", [b.id, lang]);
  const token = await WebAuth.issueLoginToken(h.pool, { id: b.id, agency_id: b.agency_id });
  const context = await browser.newContext({ viewport: { width, height: 850 } });
  const pg = await context.newPage();
  await pg.goto(`${BASE}/app/login/confirm?t=${token}`);
  await pg.click("button[type=submit]");
  const wide = [];
  const pages = { today: "", agencies: "?tab=agencies", money: "?tab=money", problems: "?tab=problems", growth: "?tab=growth", quality: "?tab=quality", more: "?tab=more", settings: "?tab=more&section=settings", agency: `/agencies/${h.AGENCY_A}` };
  for (const [name, rest] of Object.entries(pages)) {
    const res = await pg.goto(`${BASE}/app/owner${rest}`);
    expect([name, res.status()]).toEqual([name, 200]);
    await pg.screenshot({ path: path.join(OUT, `${lang}-crm-${name}.png`), fullPage: true });
    if (!(await pg.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1))) wide.push(name);
  }
  await context.close();
  expect(wide).toEqual([]);
});
