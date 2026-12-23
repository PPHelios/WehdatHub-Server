// tests/browser/review-list.test.js — Review list in a real browser: an item's photos are already in the unit form's tray, and the list fits a phone.
"use strict";

jest.mock("../../lib/whatsapp", () => require("../harness/fake-whatsapp"));
jest.mock("../../lib/ai", () => require("../harness/fake-ai"));
jest.mock("../../lib/supabase", () => require("../harness/fake-supabase"));

const { createHarness, closeHarness } = require("../harness/app");
const Fake = require("../harness/fake-supabase");
const WebAuth = require("../../lib/webAuth");
const ReviewList = require("../../services/reviewList");
const Uploads = require("../../lib/unitUploads");

const BASE = "http://127.0.0.1:4591";
process.env.PUBLIC_BASE_URL = BASE;
jest.setTimeout(120000);

let h, browser, server;
beforeAll(async () => {
  h = await createHarness();
  const { chromium } = require("playwright");
  browser = await chromium.launch({ args: ["--no-sandbox"] });
  server = h.app.app.listen(4591);
});
afterAll(async () => {
  if (browser) await browser.close();
  if (server) server.close();
  await closeHarness();
});

test("the list fits a phone, and an item opens in the unit form with its text and photos", async () => {
  const br = h.BROKERS.broker;
  const { uploads } = await Uploads.sign(h.pool, br, 2);
  const keys = uploads.map((u) => u.key);
  const jpeg = await require("sharp")({ create: { width: 320, height: 240, channels: 3, background: "#789" } }).jpeg().toBuffer();
  for (const r of await h.query("SELECT path FROM unit_photo_uploads")) Fake.objects.set(r.path, jpeg);
  await ReviewList.add(h.pool, br, { text: "شقة للبيع في هايد بارك\n150 متر، 3 غرف، 9 مليون", keys });
  await ReviewList.add(h.pool, br, { text: "أحمد 01012345679 عايز شقة في التجمع", now: new Date(Date.now() + 5 * 60000) });

  const ctx = await browser.newContext({ serviceWorkers: "block", viewport: { width: 390, height: 844 } });
  const pg = await ctx.newPage();
  pg.setDefaultTimeout(8000);
  await pg.route("https://storage.test/**", (route) => route.fulfill({ contentType: "image/jpeg", body: jpeg }));
  await pg.goto(`${BASE}/app/login/confirm?t=${await WebAuth.issueLoginToken(h.pool, { id: br.id, agency_id: br.agency_id })}`);
  await pg.click("form button[type=submit], form input[type=submit]");
  await pg.waitForLoadState("networkidle");
  await pg.goto(`${BASE}/app/review`, { waitUntil: "networkidle" });
  expect(await pg.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
  if (process.env.SHOTS) {
    await pg.locator("[data-review-item] details summary").last().click();
    await pg.screenshot({ path: `${process.env.SHOTS}/list.png`, fullPage: true });
  }
  await pg.click("[data-review-item] a[href*='/app/units/new?review=']:visible >> nth=1");
  await pg.waitForSelector("[data-photo-preview] li", { state: "attached" });
  expect(await pg.locator("[data-photo-preview] li").count()).toBe(2);
  expect(await pg.locator("input[name=photo_keys]").evaluateAll((els) => els.map((e) => e.value))).toEqual(keys);
  expect(await pg.locator("textarea").evaluateAll((els) => els.some((e) => e.value.includes("هايد بارك")))).toBe(true);
  if (process.env.SHOTS) await pg.screenshot({ path: `${process.env.SHOTS}/unit.png` });
  await ctx.close();
});
