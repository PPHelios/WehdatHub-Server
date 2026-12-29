// tests/web/og-previews.test.js — End-to-end checks for the branded 1200×630 OG preview cards on compare,
// payment offer, viewing confirmation, owner confirmation (show_price respected), and team invite links.
"use strict";

jest.mock("../../lib/whatsapp", () => require("../harness/fake-whatsapp"));
jest.mock("../../lib/telegram", () => require("../harness/fake-telegram"));
jest.mock("../../lib/ai", () => require("../harness/fake-ai"));
jest.mock("../../lib/supabase", () => require("../harness/fake-supabase"));

const request = require("supertest");
const sharp = require("sharp");
const { createHarness, closeHarness } = require("../harness/app");
const Compare = require("../../lib/compareLinks");
const Offers = require("../../services/paymentOffers");
const Viewings = require("../../services/viewings");
const OwnerConfirm = require("../../services/ownerConfirm");
const TeamJoin = require("../../services/teamJoin");
const Leads = require("../../services/leads");
const OgCard = require("../../lib/ogCard");

jest.setTimeout(90000);

const WA = "WhatsApp/2.24.20.89 A";
const BROWSER = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)";

let h;
beforeEach(async () => {
  OgCard.clearOgCache();
  h = await createHarness();
});
afterAll(closeHarness);

async function expectOgPageAndCard(path, { ua = WA, assertHtml } = {}) {
  const page = await request(h.app.app).get(path).set("User-Agent", ua);
  expect(page.status).toBe(200);
  expect(page.text).toMatch(/<meta property="og:image:width" content="1200">/);
  expect(page.text).toMatch(/<meta property="og:image:height" content="630">/);
  expect(page.text).toMatch(/<meta name="twitter:card" content="summary_large_image">/);
  if (assertHtml) assertHtml(page.text);
  const ogUrl = page.text.match(/<meta property="og:image" content="([^"]+)">/)[1].replace(/&amp;/g, "&").replace("http://localhost:3000", "");
  const img = await request(h.app.app).get(ogUrl).set("User-Agent", WA);
  expect(img.status).toBe(200);
  expect(img.headers["content-type"]).toMatch(/image\/jpeg/);
  expect(img.headers["cache-control"]).toMatch(/max-age=86400/);
  const meta = await sharp(img.body).metadata();
  expect([meta.width, meta.height, meta.format]).toEqual([1200, 630, "jpeg"]);
}

test("compare shortlist serves OG tags and a 1200×630 JPEG", async () => {
  await h.insertListing({ code: "CMP-1", compound: "Hyde Park", price_value: 8e6, area_value: 150 });
  await h.insertListing({ code: "CMP-2", compound: "Zed East", price_value: 9e6, area_value: 170 });
  const link = await Compare.createCompareLink(h.pool, h.BROKERS.broker, ["CMP-1", "CMP-2"], { lang: "ar" });
  await expectOgPageAndCard(new URL(link.url).pathname);
});

test("payment offer serves OG tags and a 1200×630 JPEG", async () => {
  const u = await h.insertListing({
    code: "OFF-1",
    compound: "Hyde Park",
    price_value: 10e6,
    area_value: 160,
    details: { payment_case: "primary" },
    payment_terms: { plans: [{ name: "8 years", down_payment_pct: 10, years: 8, frequency: "quarterly" }] }
  });
  const created = await Offers.create(h.pool, h.BROKERS.broker, { kind: "unit", unit: u.code, options: [{ down_payment_pct: 10, years: 8, frequency: "quarterly" }], lang: "ar" });
  expect(created.offer).toBeTruthy();
  const sent = await Offers.send(h.pool, h.BROKERS.broker, created.offer.id);
  expect(sent.url).toBeTruthy();
  await expectOgPageAndCard(new URL(sent.url).pathname);
});

test("viewing confirmation serves OG tags and a 1200×630 JPEG", async () => {
  const { lead } = await Leads.captureLead(h.pool, h.BROKERS.broker, { phones: "01012345678", name: "Sara", source: "WhatsApp" });
  const listing = await h.insertListing({ code: "VW-1", compound: "Hyde Park", price_value: 8e6, area_value: 150 });
  const v = await Viewings.schedule(h.pool, h.BROKERS.broker, lead.id, { at: new Date(Date.now() + 24 * 3600 * 1000), listing, place: "Main Gate" });
  expect(v.ok).toBe(true);
  await expectOgPageAndCard(new URL(v.url).pathname);
});

test("owner confirmation serves OG tags, serves a 1200×630 JPEG, and hides price when showPrice is false", async () => {
  const listing = await h.insertListing({ code: "OWN-1", compound: "Hyde Park", price_value: 12.5e6, price_display: "12.5 مليون ج.م", area_value: 180 });
  const hidden = await OwnerConfirm.create(h.pool, h.BROKERS.broker, listing, { showPrice: false });
  await expectOgPageAndCard(new URL(hidden.url).pathname, {
    assertHtml: (html) => expect(html).not.toMatch(/12\.5 مليون/)
  });
  const shown = await OwnerConfirm.create(h.pool, h.BROKERS.broker, listing, { showPrice: true });
  await expectOgPageAndCard(new URL(shown.url).pathname, {
    assertHtml: (html) => expect(html).toMatch(/12\.5 مليون/)
  });
});

test("team invite serves OG tags + 1200×630 JPEG to preview bots, and still redirects signed-out browsers to login", async () => {
  const inviteUrl = await TeamJoin.createInvite(h.pool, h.BROKERS.admin, h.BROKERS.rival, { name: "Rival", role: "broker" });
  const u = new URL(inviteUrl);
  const path = `${u.pathname}${u.search}`;
  await expectOgPageAndCard(path, {
    ua: WA,
    assertHtml: (html) => expect(html).toMatch(/Agency Alpha/)
  });
  const browser = await request(h.app.app).get(path).set("User-Agent", BROWSER);
  expect(browser.status).toBe(303);
  expect(browser.headers.location).toMatch(/\/app\/login/);
});
