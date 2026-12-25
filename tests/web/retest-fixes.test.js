// tests/web/retest-fixes.test.js — Fixes from the test-server retest: ad logo choice, who a help request went to,
// the all-units export, the request-saved message, rooms on the app's request form, implausible prices and the app's language.
"use strict";

jest.mock("../../lib/whatsapp", () => require("../harness/fake-whatsapp"));
jest.mock("../../lib/ai", () => require("../harness/fake-ai"));
jest.mock("../../lib/supabase", () => require("../harness/fake-supabase"));

const request = require("supertest");
const { signIn } = require("../harness/web");
const { createHarness, closeHarness } = require("../harness/app");
const WebAuth = require("../../lib/webAuth");
const AdText = require("../../domain/adText");
const Requests = require("../../services/leadRequests");
const Insights = require("../../services/priceInsights");
const Q = require("../../domain/searchQuery");

jest.setTimeout(90000);

let h;
beforeEach(async () => {
  h = await createHarness();
});
afterAll(closeHarness);

test("the ad form's hidden 0 before a ticked logo box keeps the logo on", () => {
  expect(AdText.normalizeOptions({ logo: ["0", "1"] }).logo).toBe(true);
  expect(AdText.normalizeOptions({ logo: "0" }).logo).toBe(false);
});

test("rooms: the app's short form saves, shows and edits them; 0 is refused; an older app keeps them", () => {
  const { filters } = Requests.captureFilters({ type: "apartment", bedrooms_min: "1" }, "buyer");
  expect(filters.bedrooms_min).toBe(1);
  expect(Requests.editableCriteria(filters).bedrooms_min).toBe("1");
  expect(Requests.captureFilters({ type: "apartment", bedrooms_min: "0" }, "buyer").error).toBe("request_invalid");
  expect(Requests.editFromCriteria(filters, { type: "apartment", budget: "" }, "buyer").filters.bedrooms_min).toBe(1);
  expect(Requests.editFromCriteria(filters, { type: "apartment", budget: "", bedrooms_min: "3" }, "buyer").filters.bedrooms_min).toBe(3);
  expect(Requests.editFromCriteria(filters, { type: "apartment", budget: "", bedrooms_min: "" }, "buyer").filters.bedrooms_min).toBeNull();
});

test("a price typed by mistake never becomes the lowest price per m²", async () => {
  let i = 0;
  for (const price of [5, 4e6, 4.1e6, 4.2e6, 4.3e6, 4.4e6]) await h.insertListing({ code: `MV-${i++}`, compound: "Mivida", listing_type: "sale", area_value: 100, price_value: price });
  expect(await Insights.byPlace(h.pool, h.AGENCY_A)).toMatchObject([{ units: 5, low: 40000 }]);
});

test("\"offers in Marassi\" leaves no unread word", () => {
  expect(Q.fallbackParse("إيه العروض في مراسي؟").meta.leftover).toEqual([]);
});

test("the app's language decides server texts, and the account's language is not changed", async () => {
  const b = h.BROKERS.broker;
  await h.query("UPDATE brokers SET preferred_lang = 'en' WHERE id = $1", [b.id]);
  const code = await WebAuth.issueLoginCode(h.pool, { id: b.id, agency_id: b.agency_id });
  const res = await request(h.app.app).post("/api/v1/auth/code/verify").send({ phone: b.phone, code });
  const me = await request(h.app.app).get("/api/v1/me").set({ Authorization: `Bearer ${res.body.token}`, "X-App-Lang": "ar" });
  expect(me.body.broker.lang).toBe("ar");
  expect((await h.query("SELECT preferred_lang FROM brokers WHERE id = $1", [b.id]))[0].preferred_lang).toBe("en");
});

test("rooms: 3 to 3 stays exact, a saved 0 is not shown to the app, and the add form keeps them", async () => {
  expect(Requests.captureFilters({ type: "apartment", bedrooms_min: "3", bedrooms_max: "3" }, "buyer").filters).toMatchObject({ bedrooms_min: 3, bedrooms_max: 3 });
  expect(Requests.captureFilters({ type: "studio", bedrooms_min: "1", bedrooms_max: "1" }, "buyer").filters.bedrooms_max).toBe(1);
  const zero = { property_types: ["apartment"], bedrooms_min: 0 };
  expect(Requests.editableCriteria(zero).bedrooms_min).toBeUndefined();
  expect(Requests.editFromCriteria(zero, Requests.editableCriteria(zero), "buyer").error).toBeUndefined();
  const { agent, csrf } = await signIn(h, "broker");
  await agent.post("/app/leads/new").type("form").send({ _csrf: csrf, name: "Sara", phone1: "0101 234 5678", kind: "buyer", lawful_basis: "consent", request_type: "apartment", request_bedrooms_min: "3", request_bedrooms_max: "3" });
  expect((await h.query("SELECT filters FROM saved_searches"))[0].filters).toMatchObject({ bedrooms_min: 3, bedrooms_max: 3 });
});
