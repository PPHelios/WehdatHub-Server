// tests/browser/notices.test.js — FIX_PLAN 2026-12-21, items 1.2 and 4.18: a refused unit save says why, and the
// "Saved" notice in Settings is brought into view.
"use strict";

jest.mock("../../lib/whatsapp", () => require("../harness/fake-whatsapp"));
jest.mock("../../lib/ai", () => require("../harness/fake-ai"));
jest.mock("../../lib/supabase", () => require("../harness/fake-supabase"));

const { createHarness, closeHarness } = require("../harness/app");
const WebAuth = require("../../lib/webAuth");

const BASE = "http://127.0.0.1:4587";
process.env.PUBLIC_BASE_URL = BASE;
jest.setTimeout(120000);

let h, browser, server, pg;

beforeAll(async () => {
  h = await createHarness();
  const { chromium } = require("playwright");
  browser = await chromium.launch({ args: ["--no-sandbox"] });
  server = h.app.app.listen(4587);
  pg = await (await browser.newContext({ serviceWorkers: "block" })).newPage();
  const br = h.BROKERS.broker;
  const token = await WebAuth.issueLoginToken(h.pool, { id: br.id, agency_id: br.agency_id });
  await pg.goto(`${BASE}/app/login/confirm?t=${token}`);
  await pg.click("form button[type=submit], form input[type=submit]");
  await pg.waitForLoadState("networkidle");
});

afterAll(async () => {
  if (browser) await browser.close();
  if (server) server.close();
  await closeHarness();
});

test("1.2 a refused unit save shows the reason on the form", async () => {
  await pg.goto(`${BASE}/app/units/new?lang=en`, { waitUntil: "networkidle" });
  // An empty form sent past the browser's own checks: the server refuses it.
  await pg.evaluate(() => {
    const form = document.getElementById("unit-form");
    form.noValidate = true;
    form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
  });
  await pg.locator("#unit-form > .ui-notice.bad, #unit-form > .notice.bad").first().waitFor({ state: "visible", timeout: 20000 });
});

test("4.18 the Saved notice in Settings gets the focus", async () => {
  await pg.goto(`${BASE}/app/settings?saved=1`, { waitUntil: "networkidle" });
  expect(await pg.evaluate(() => document.activeElement.matches(".ok[role=status]"))).toBe(true);
});
