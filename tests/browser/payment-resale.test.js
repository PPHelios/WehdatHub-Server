// tests/browser/payment-resale.test.js — Pictures of a resale unit's current payment plan, and of the numbers found in a
// description, on a phone and a computer (screenshots/resale). Fails on a page that scrolls sideways.
"use strict";

jest.mock("../../lib/whatsapp", () => require("../harness/fake-whatsapp"));
jest.mock("../../lib/ai", () => require("../harness/fake-ai"));
jest.mock("../../lib/supabase", () => require("../harness/fake-supabase"));

const fs = require("fs");
const path = require("path");
const { createHarness, closeHarness } = require("../harness/app");
const WebAuth = require("../../lib/webAuth");

const PORT = 4597;
const BASE = `http://127.0.0.1:${PORT}`;
const OUT = path.join(__dirname, "..", "..", "screenshots", "resale");
process.env.PUBLIC_BASE_URL = BASE;
jest.setTimeout(120000);

let h, browser, server;

beforeAll(async () => {
  h = await createHarness();
  await h.insertListing({ code: "RES-1", price_value: 6000000, down_payment_value: 1500000, remaining_amount: 3500000, installment_value: 250000, market: "resale", inventory_type: "resale_unit" });
  await h.insertListing({ code: "RES-2", price_value: 6000000, market: "resale", inventory_type: "resale_unit" });
  await h.query("UPDATE listings SET description = $1 WHERE code = 'RES-2'", ["المدفوع 2 مليون\nالمتبقي 3 مليون\nالقسط ربع سنوي 150 ألف"]);
  server = h.app.app.listen(PORT);
  browser = await require("playwright").chromium.launch({ args: ["--no-sandbox"] });
  fs.mkdirSync(OUT, { recursive: true });
});
afterAll(async () => {
  await browser?.close();
  server?.close();
  await closeHarness();
});

test("the resale pages fit a phone and a computer", async () => {
  const token = await WebAuth.issueLoginToken(h.pool, { id: h.BROKERS.admin.id, agency_id: h.AGENCY_A });
  const page = await (await browser.newContext({ serviceWorkers: "block" })).newPage();
  await page.goto(`${BASE}/app/login/confirm?t=${token}`);
  await page.click("form button[type=submit], form input[type=submit]");
  await page.waitForLoadState("networkidle");
  for (const [width, height, name] of [[360, 740, "phone"], [1280, 800, "desktop"]]) {
    await page.setViewportSize({ width, height });
    for (const unit of ["RES-1", "RES-2"]) {
      await page.goto(`${BASE}/app/payment?unit=${unit}`, { waitUntil: "networkidle" });
      await page.waitForSelector("[data-current-plan]");
      expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(1);
      await page.screenshot({ path: path.join(OUT, `${unit}-${name}.png`), fullPage: true });
    }
  }
});
