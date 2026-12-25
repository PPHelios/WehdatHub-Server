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

const signedIn = async (who, opts = {}) => {
  const ctx = await browser.newContext({ serviceWorkers: "block", viewport: { width: 390, height: 844 }, ...opts });
  const pg = await ctx.newPage();
  const br = h.BROKERS[who];
  const token = await WebAuth.issueLoginToken(h.pool, { id: br.id, agency_id: br.agency_id });
  await pg.goto(`${BASE}/app/login/confirm?t=${token}`);
  await pg.click("form button[type=submit], form input[type=submit]");
  await pg.waitForLoadState("networkidle");
  return { ctx, pg };
};
const shot = (pg, name) => pg.screenshot({ path: `screenshots/logo-ads-${name}.png`, fullPage: true });

test("Apply keeps the logo on; copy, share and download work; ad style opens", async () => {
  await h.seedBroker("owner");
  const unit = await h.insertListing({ code: "LOGO-3" });
  const jpg = (w, hh, color) => require("sharp")({ create: { width: w, height: hh, channels: 3, background: color } }).jpeg().toBuffer();
  h.Storage.objects.set("logo/three.jpg", await jpg(1200, 900, "#8fb4a8"));
  h.Storage.objects.set("agency/logo.png", await require("sharp")(await jpg(300, 150, "#c0392b")).png().toBuffer());
  await h.query("INSERT INTO listing_images (listing_id, agency_id, position, url) VALUES ($1, $2, 0, $3)", [unit.id, h.AGENCY_A, `${h.Storage.BASE}logo/three.jpg`]);
  await h.query("UPDATE agencies SET logo_url = $2 WHERE id = $1", [h.AGENCY_A, `${h.Storage.BASE}agency/logo.png`]);
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, o) => (String(url).startsWith(h.Storage.BASE) ? { ok: true, arrayBuffer: async () => h.Storage.objects.get(String(url).slice(h.Storage.BASE.length)) } : realFetch(url, o));
  try {
    const { ctx, pg } = await signedIn("owner", { acceptDownloads: true, permissions: ["clipboard-read", "clipboard-write"] });
    await pg.addInitScript(() => {
      navigator.canShare = () => true;
      navigator.share = async (d) => { window.shared = d.files.length; };
    });
    await pg.goto(`${BASE}/app/units/LOGO-3/ad?platform=facebook&lang=en&logo=1`, { waitUntil: "networkidle" });
    await Promise.all([pg.waitForNavigation(), pg.click("[data-post-apply]")]);
    await pg.waitForLoadState("networkidle");
    expect(await pg.getAttribute("#post-box", "data-post-logo")).toBe("1");
    await shot(pg, "prepare-ad");
    await pg.click("[data-post-copy]");
    await pg.waitForFunction(() => /اتنسخ|copied/i.test(document.querySelector("[data-post-status]").textContent));
    const [file] = await Promise.all([pg.waitForEvent("download"), pg.click("[data-post-download]")]);
    expect(file.suggestedFilename()).toBe("LOGO-3-1.jpg");
    await pg.click("[data-post-share]");
    await pg.waitForFunction(() => window.shared === 1);
    await pg.goto(`${BASE}/app/ads?tab=style`, { waitUntil: "networkidle" });
    await shot(pg, "ad-style");
    await pg.goto(`${BASE}/app/ads?tab=logo`, { waitUntil: "networkidle" });
    await shot(pg, "logo-settings");
    await ctx.close();
  } finally {
    globalThis.fetch = realFetch;
  }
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
  const generated = await pg.inputValue("[data-post-text]");
  await pg.fill("[data-post-text]", "My own words");
  await Promise.all([pg.waitForNavigation(), pg.click('input[name="logo"][type="checkbox"]')]);
  await pg.waitForLoadState("networkidle");
  expect(await pg.inputValue("[data-post-text]")).toBe("My own words");
  await pg.click("[data-post-kept] button");
  expect(await pg.inputValue("[data-post-text]")).toBe(generated);
  await pg.reload({ waitUntil: "networkidle" });
  expect(await pg.inputValue("[data-post-text]")).toBe(generated);
  await ctx.close();
});
