// tests/crm/lead-requests.test.js — A lead's requests (Release 3 step 7): saved searches tied to the lead, up to 3,
// the units that fit now recorded (never alerted), replace and remove, rights and tenant isolation.
"use strict";

jest.mock("../../lib/whatsapp", () => require("../harness/fake-whatsapp"));
jest.mock("../../lib/ai", () => require("../harness/fake-ai"));
jest.mock("../../lib/supabase", () => require("../harness/fake-supabase"));

const { createHarness, closeHarness } = require("../harness/app");
const Leads = require("../../services/leads");
const Requests = require("../../services/leadRequests");

jest.setTimeout(60000);

let h;
beforeEach(async () => {
  h = await createHarness();
});
afterAll(closeHarness);

const row = async (who) => (await h.query("SELECT * FROM brokers WHERE id = $1", [h.BROKERS[who].id]))[0];
const lead = async (who = "broker", phones = "01012345678") => (await Leads.captureLead(h.pool, await row(who), { phones, name: "Sara" })).lead;
const HP = { property_types: ["apartment"], places: [{ kind: "compound", key: "hyde_park" }], price_max: 9000000 };

test("a request records the units that fit now (status new) and shows the first five", async () => {
  await h.insertListing({ code: "HP-1", compound: "Hyde Park", price_value: 8.5e6 });
  await h.insertListing({ code: "HP-2", compound: "Hyde Park", price_value: 12e6 });
  await h.insertListing({ code: "RIVAL", agency_id: h.AGENCY_B, broker_id: h.BROKERS.rival.id, compound: "Hyde Park", price_value: 8e6 });
  const l = await lead();
  const r = await Requests.saveRequest(h.pool, await row("broker"), l.id, HP);
  expect(r.ok).toBe(true);
  expect(r.matches.total).toBe(1);
  expect(r.matches.rows.map((x) => x.code)).toEqual(["HP-1"]);
  const saved = await h.query("SELECT * FROM saved_searches WHERE lead_id = $1", [l.id]);
  expect(saved).toHaveLength(1);
  expect(saved[0]).toMatchObject({ broker_id: h.BROKERS.broker.id, alerts_enabled: true });
  const matches = await h.query("SELECT m.status, l.code FROM lead_matches m JOIN listings l ON l.id = m.listing_id");
  expect(matches).toEqual([{ status: "new", code: "HP-1" }]);
  const ev = await h.query("SELECT data FROM lead_events WHERE lead_id = $1 AND kind = 'request_set'", [l.id]);
  expect(ev[0].data.request_id).toBe(saved[0].id);
});

test("up to 3 per lead; replace and remove; a code-only or empty request is refused", async () => {
  const l = await lead();
  const b = await row("broker");
  for (let i = 0; i < 3; i++) expect((await Requests.saveRequest(h.pool, b, l.id, { ...HP, bedrooms_min: i + 1 })).ok).toBe(true);
  expect(await Requests.saveRequest(h.pool, b, l.id, HP)).toEqual({ error: "too_many_requests" });
  const [first] = await Requests.listRequests(h.pool, b, l);
  const replaced = await Requests.saveRequest(h.pool, b, l.id, { ...HP, bedrooms_min: 4 }, { requestId: first.id });
  expect(replaced.ok).toBe(true);
  expect((await Requests.listRequests(h.pool, b, l))[0].filters.bedrooms_min).toBe(4);
  expect((await Requests.removeRequest(h.pool, b, l.id, first.id)).ok).toBe(true);
  expect(await Requests.listRequests(h.pool, b, l)).toHaveLength(2);
  expect(await Requests.saveRequest(h.pool, b, l.id, { code: "HP-1" })).toEqual({ error: "request_empty" });
  expect(await Requests.saveRequest(h.pool, b, l.id, {})).toEqual({ error: "request_empty" });
});

test("a colleague or another agency can't add, list or remove; the request belongs to the lead's broker", async () => {
  const l = await lead();
  expect(await Requests.saveRequest(h.pool, await row("colleague"), l.id, HP)).toEqual({ error: "not_found" });
  expect(await Requests.saveRequest(h.pool, await row("rival"), l.id, HP)).toEqual({ error: "not_found" });
  // A manager adds one for the broker's lead: it alerts the lead's broker.
  const r = await Requests.saveRequest(h.pool, await row("admin"), l.id, HP);
  expect((await h.query("SELECT broker_id FROM saved_searches WHERE id = $1", [r.request.id]))[0].broker_id).toBe(h.BROKERS.broker.id);
  expect(await Requests.removeRequest(h.pool, await row("colleague"), l.id, r.request.id)).toEqual({ error: "not_found" });
  expect(await Requests.removeRequest(h.pool, await row("broker"), l.id, "x")).toEqual({ error: "not_found" });
});

test("lead requests never show among the broker's saved searches", async () => {
  const l = await lead();
  await Requests.saveRequest(h.pool, await row("broker"), l.id, HP);
  const { signIn } = require("../harness/web");
  const { agent } = await signIn(h, "broker");
  const page = await agent.get("/app/searches");
  expect(page.status).toBe(200);
  expect(page.text).not.toContain("/app/searches/" + (await h.query("SELECT id FROM saved_searches"))[0].id);
});

test("capture saves one tenant request on repeat and matches an annual asking price against the monthly ceiling", async () => {
  const broker = await row("broker");
  await h.insertListing({ code: "RENT-1", compound: "Hyde Park", listing_type: "rent", price_value: 240000, details: { rent_period: "yearly" } });
  await h.insertListing({ code: "RENT-2", compound: "Hyde Park", listing_type: "rent", price_value: 22000 });
  await h.insertListing({ code: "SALE-1", compound: "Hyde Park", listing_type: "sale", price_value: 18000 });
  const input = { phones: "01012345678", kind: "tenant", requestCriteria: { place: "Hyde Park", budget: "٢٠٠٠٠", type: "apartment" } };
  const first = await Leads.captureLead(h.pool, broker, input);
  expect(first.outcome).toBe("created");
  expect(first.requestError).toBeUndefined();
  expect((await Leads.captureLead(h.pool, broker, input)).outcome).toBe("merged");
  const saved = await Requests.listRequests(h.pool, broker, first.lead);
  expect(saved).toHaveLength(1);
  expect(saved[0].filters).toMatchObject({ listing_type: "rent", price_max: 20000, property_types: ["apartment"], currency: "EGP" });
  expect((await Requests.currentMatches(h.pool, broker.agency_id, saved[0].filters)).rows.map((r) => r.code)).toEqual(["RENT-1"]);
});

test("invalid capture budget leaves the lead unsaved and blank criteria create no request", async () => {
  const broker = await row("broker");
  const input = { phones: "01012345678" };
  expect(await Leads.captureLead(h.pool, broker, { ...input, requestCriteria: { budget: "-100" } })).toMatchObject({ outcome: "invalid", error: "request_invalid" });
  const captured = await Leads.captureLead(h.pool, broker, { ...input, requestCriteria: { currency: "USD", place: " " } });
  expect(captured.outcome).toBe("created");
  expect(await Requests.listRequests(h.pool, broker, captured.lead)).toEqual([]);
});

test("paste suggestions prefill editable criteria only when no search restrictions would be lost", () => {
  expect(Requests.captureSuggestion(HP, "buyer", "en")).toMatchObject({ type: "apartment", budget: "9000000", currency: "EGP" });
  expect(Requests.captureSuggestion({ ...HP, bedrooms_min: 3 }, "buyer", "en")).toMatchObject({ bedrooms_min: "3" });
  expect(Requests.captureSuggestion({ ...HP, area_min: 100 }, "buyer", "en")).toBeNull();
  expect(Requests.captureSuggestion({ ...HP, listing_type: "rent" }, "buyer", "en")).toBeNull();
});

test("alerts require buy/rent, subarea or compound, unit type and budget; broad requests save with alerts off", async () => {
  const b = await row("broker");
  const l = await lead();
  expect(Requests.alertEligibility({ listing_type: "sale", places: [{ kind: "area", key: "new_cairo" }], property_types: ["apartment"], price_max: 5000000 })).toEqual({ ok: false, missing: ["location"] });
  expect(Requests.alertEligibility({ listing_type: "sale", places: [{ kind: "compound", key: "hyde_park" }], price_max: 5000000 })).toEqual({ ok: false, missing: ["property_type"] });
  expect(Requests.alertEligibility({ listing_type: "sale", places: [{ kind: "compound", key: "hyde_park" }], property_types: ["apartment"] })).toEqual({ ok: false, missing: ["budget"] });
  expect(Requests.alertEligibility({ places: [{ kind: "compound", key: "hyde_park" }], property_types: ["apartment"], price_max: 5000000 })).toEqual({ ok: false, missing: ["listing_type"] });
  expect(Requests.alertEligibility({ listing_type: "sale", area_scope: { subzones: ["11111111-1111-1111-1111-111111111111"] }, property_types: ["apartment"], price_max: 5000000 })).toEqual({ ok: true, missing: [] });

  const broad = await Requests.saveRequest(h.pool, b, l.id, { places: [{ kind: "area", key: "new_cairo" }], property_types: ["apartment"], price_max: 5000000 });
  expect(broad.ok).toBe(true);
  expect(broad.request.alerts_enabled).toBe(false);
  expect(broad.alertsBlocked).toEqual(["location"]);
});

test("FX loadRateStatus flags unset USD and EUR as using default 55", async () => {
  const Fx = require("../../services/fx");
  const status = await Fx.loadRateStatus(h.pool, h.AGENCY_A);
  expect(status.rates).toEqual({ USD: 55, EUR: 55 });
  expect(status.usingDefault).toEqual(["USD", "EUR"]);
  expect(await Fx.missingRates(h.pool, h.AGENCY_A, status.saved)).toEqual([]);
});

test("captureFilters supports multi-select unit types and preserves single-type compatibility", () => {
  const multi = Requests.captureFilters({ place: "Hyde Park", types: ["apartment", "duplex"], budget: "9000000" }, "buyer");
  expect(multi.filters.property_types).toEqual(["apartment", "duplex"]);
  expect(Requests.alertEligibility(multi.filters)).toEqual({ ok: true, missing: [] });
  const bad = Requests.captureFilters({ place: "Hyde Park", types: ["apartment", "spaceship"] }, "buyer");
  expect(bad).toEqual({ error: "request_invalid" });
});

test("review fixes: disabled alerts skip baseline, editing invalid disables alerts, paused stays paused, dismissed hidden, sendToClient waits for confirmShared", async () => {
  const u1 = await h.insertListing({ code: "RV-1", compound: "Hyde Park", price_value: 8e6 });
  const b = await row("broker");
  const l = await lead();

  // Disabled (broad) request records zero baseline rows.
  const broad = await Requests.saveRequest(h.pool, b, l.id, { places: [{ kind: "area", key: "new_cairo" }], property_types: ["apartment"], price_max: 9e6 });
  expect(broad.request.alerts_enabled).toBe(false);
  expect((await h.query("SELECT count(*)::int AS n FROM lead_matches WHERE search_id = $1", [broad.request.id]))[0].n).toBe(0);

  // Valid alerting request -> edit to broad disables alerts automatically.
  const valid = await Requests.saveRequest(h.pool, b, l.id, HP);
  expect(valid.request.alerts_enabled).toBe(true);
  const edited = await Requests.saveRequest(h.pool, b, l.id, { places: [{ kind: "area", key: "new_cairo" }], property_types: ["apartment"], price_max: 9e6 }, { requestId: valid.request.id });
  expect(edited.request.alerts_enabled).toBe(false);

  // Deliberately paused valid request stays paused after edit.
  const valid2 = await Requests.saveRequest(h.pool, b, l.id, { ...HP, price_max: 10e6 });
  await Requests.setAlertsEnabled(h.pool, b, l.id, valid2.request.id, false);
  const editedPaused = await Requests.saveRequest(h.pool, b, l.id, { ...HP, price_max: 11e6 }, { requestId: valid2.request.id });
  expect(editedPaused.request.alerts_enabled).toBe(false);

  // Dismissed match is hidden by default from currentMatches({ searchId }) and visible with includeDismissed.
  await Requests.setMatchStatus(h.pool, b, l.id, u1.id, { status: "dismissed", dismissReason: "Client rejected" });
  expect((await Requests.currentMatches(h.pool, b.agency_id, valid2.request.filters, { searchId: valid2.request.id })).rows.map((x) => x.code)).not.toContain("RV-1");
  expect((await Requests.currentMatches(h.pool, b.agency_id, valid2.request.filters, { searchId: valid2.request.id, includeDismissed: true })).rows.map((x) => x.code)).toContain("RV-1");

  // sendToClient only prepares link; confirmShared marks sent_to_client and logs timeline event.
  const sentPrep = await Requests.sendToClient(h.pool, b, l.id, u1);
  expect(sentPrep.ok).toBe(true);
  expect((await h.query("SELECT status FROM lead_matches WHERE search_id = $1 AND listing_id = $2", [valid2.request.id, u1.id]))[0].status).toBe("dismissed");
  expect((await h.query("SELECT count(*)::int AS n FROM lead_events WHERE lead_id = $1 AND kind = 'match_sent'", [l.id]))[0].n).toBe(0);
  const confirmed = await Requests.confirmShared(h.pool, b, l.id, u1);
  expect(confirmed.ok).toBe(true);
  expect((await h.query("SELECT status FROM lead_matches WHERE search_id = $1 AND listing_id = $2", [valid2.request.id, u1.id]))[0].status).toBe("sent_to_client");
  expect((await h.query("SELECT count(*)::int AS n FROM lead_events WHERE lead_id = $1 AND kind = 'match_sent'", [l.id]))[0].n).toBe(1);
});

test("shortlist/dismiss work when alerts are disabled, and dismissed non-matching units do not corrupt counts", async () => {
  const activeFit = await h.insertListing({ code: "FIT-1", compound: "Hyde Park", price_value: 8e6 });
  const soldDismissed = await h.insertListing({ code: "OLD-DIS", compound: "Hyde Park", price_value: 8e6, status: "sold" });
  const b = await row("broker");
  const l = await lead();
  const broad = await Requests.saveRequest(h.pool, b, l.id, { places: [{ kind: "area", key: "new_cairo" }], property_types: ["apartment"], price_max: 9e6 });
  expect(broad.request.alerts_enabled).toBe(false);

  // Creates lead_matches row on demand even though alerts are disabled and no baseline exists.
  expect((await Requests.setMatchStatus(h.pool, b, l.id, activeFit.id, { status: "shortlisted", searchId: broad.request.id })).ok).toBe(true);
  expect((await Requests.setMatchStatus(h.pool, b, l.id, soldDismissed.id, { status: "dismissed", searchId: broad.request.id })).ok).toBe(true);

  const got = await Requests.currentMatches(h.pool, b.agency_id, broad.request.filters, { searchId: broad.request.id });
  expect(got.total).toBe(1);
  expect(got.rows.map((r) => r.code)).toEqual(["FIT-1"]);
});
