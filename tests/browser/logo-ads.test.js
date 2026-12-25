// tests/browser/logo-ads.test.js — Prepare ad keeps the edited text when an option changes (web/static/app/share.js).
// Needs Chromium and Playwright.
"use strict";

jest.mock("../../lib/whatsapp", () => require("../harness/fake-whatsapp"));
jest.mock("../../lib/ai", () => require("../harness/fake-ai"));
jest.mock("../../lib/supabase", () => require("../harness/fake-supabase"));

const { createHarness, closeHarness } = require("../harness/app");
const WebAuth = require("../../lib/webAuth");

const PORT = 4597;
const BASE = `http://127.0.0.1:${PORT}`;
process.env.PUBLIC_BASE_URL = BASE;
jest.setTimeout(180000);

let h, browser, server;
beforeAll(async () => {
  h = await createHarness();
  await h.insertListing({ code: "LOGO-2" });
  const { chromium } = require("playwright");
  browser = await chromium.launch({ args: ["--no-sandbox"] });
  server = h.app.app.listen(PORT);
});
afterAll(async () => {
  if (browser) await browser.close();
  if (server) server.close();
  await closeHarness();
});

test("the logo switch and other options keep the edited ad text; the new text is one tap away", async () => {
  const ctx = await browser.newContext({ serviceWorkers: "block" });
  const pg = await ctx.newPage();
  const br = h.BROKERS.broker;
  const token = await WebAuth.issueLoginToken(h.pool, { id: br.id, agency_id: br.agency_id });
  await pg.goto(`${BASE}/app/login/confirm?t=${token}`);
  await pg.click("form button[type=submit], form input[type=submit]");
  await pg.waitForLoadState("networkidle");
  await pg.goto(`${BASE}/app/units/LOGO-2/ad?platform=facebook&lang=en`, { waitUntil: "networkidle" });
  const generated = await pg.inputValue("[data-ad-text]");
  await pg.fill("[data-ad-text]", "My own words");
  await Promise.all([pg.waitForNavigation(), pg.click('input[name="logo"][type="checkbox"]')]);
  await pg.waitForLoadState("networkidle");
  expect(await pg.inputValue("[data-ad-text]")).toBe("My own words");
  await pg.click("[data-ad-kept] button");
  expect(await pg.inputValue("[data-ad-text]")).toBe(generated);
  await pg.reload({ waitUntil: "networkidle" });
  expect(await pg.inputValue("[data-ad-text]")).toBe(generated);
  await ctx.close();
});
