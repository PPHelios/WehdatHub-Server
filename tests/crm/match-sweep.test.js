// tests/crm/match-sweep.test.js — Match alerts (Release 3 step 7): units from every write path alert exactly once,
// a price drop into range alerts, a rollback and a sold unit don't, alerts are grouped and capped per day, the
// sweep finds the same units as search, and nothing crosses agencies.
"use strict";

jest.mock("../../lib/whatsapp", () => require("../harness/fake-whatsapp"));
jest.mock("../../lib/ai", () => require("../harness/fake-ai"));
jest.mock("../../lib/supabase", () => require("../harness/fake-supabase"));

const { createHarness, closeHarness } = require("../harness/app");
const { signIn } = require("../harness/web");
const Leads = require("../../services/leads");
const Requests = require("../../services/leadRequests");
const Sweep = require("../../services/matchSweep");
const Search = require("../../services/search");
const Store = require("../../lib/listingStore");
const Saved = require("../../services/savedSearches");
const SearchLink = require("../../domain/searchLink");

jest.setTimeout(90000);

let h;
let wm;
beforeEach(async () => {
  h = await createHarness();
  wm = { at: new Date(Date.now() - 1000).toISOString() };
});
afterAll(closeHarness);

const row = async (who) => (await h.query("SELECT * FROM brokers WHERE id = $1", [h.BROKERS[who].id]))[0];
const HP = { listing_type: "sale", property_types: ["apartment"], places: [{ kind: "compound", key: "hyde_park" }], price_max: 9000000 };
const run = async (opts = {}) => {
  const out = await Sweep.sweep(h.pool, { now: new Date(Date.now() + 2000), watermark: wm, ...opts });
  wm = out.watermark;
  return out.counts;
};
const alerts = (who = "broker") => h.query("SELECT title, body, lead_id FROM notifications WHERE broker_id = $1 AND kind = 'match' ORDER BY id", [h.BROKERS[who].id]);
const matched = () => h.query("SELECT l.code, m.status FROM lead_matches m JOIN listings l ON l.id = m.listing_id ORDER BY l.code");

async function lead(who = "broker", phones = "01012345678", filters = HP) {
  const l = (await Leads.captureLead(h.pool, await row(who), { phones, name: "Sara" })).lead;
  await Requests.saveRequest(h.pool, await row(who), l.id, filters);
  return l;
}

test("units from the web form (createListing, as the draft and the imports use), a direct insert and a quick update each alert exactly once", async () => {
  await lead();
  const { agent, csrf } = await signIn(h, "broker");
  await agent.post("/app/units/new").field("_csrf", csrf).field("listing_type", "sale").field("market", "resale").field("property_type", "apartment")
    .field("compound", "Hyde Park").field("price_value", "8.5 مليون").field("area_value", "150").field("bedrooms", "3").field("bathrooms", "2").field("owner_name", "Mr Owner").field("owner_phone", "01012345678").field("code", "WEB-1");
  expect((await run()).alerts).toBe(1);
  expect(await run()).toMatchObject({ matches: 0, alerts: 0 });

  // A unit above budget, then a quick price update into range (WhatsApp «سعر»).
  await h.insertListing({ code: "HP-9", compound: "Hyde Park", price_value: 10e6, area_value: 170 });
  expect((await run()).matches).toBe(0);
  await h.query("UPDATE listings SET price_value = 8900000, updated_at = NOW() WHERE code = 'HP-9'");
  expect((await run()).matches).toBe(1);
  // Rolled back above budget, then dropped again: no second alert.
  await h.query("UPDATE listings SET price_value = 10000000, updated_at = NOW() WHERE code = 'HP-9'");
  expect((await run()).matches).toBe(0);
  await h.query("UPDATE listings SET price_value = 8800000, updated_at = NOW() WHERE code = 'HP-9'");
  expect((await run()).matches).toBe(0);
  expect((await matched()).map((m) => m.code)).toEqual(["HP-9", "WEB-1"]);
  expect(await alerts()).toHaveLength(2);
});

test("a backlog of units with the same timestamp advances beyond the batch limit", async () => {
  const now = new Date();
  await h.query(`INSERT INTO listings (agency_id, broker_id, code, title, listing_type, property_type, status, updated_at)
    SELECT $1, $2, 'BATCH-' || n, 'Unit', 'sale', 'apartment', 'active', $3 FROM generate_series(1, 2001) n`,
    [h.AGENCY_A, h.BROKERS.broker.id, now.toISOString()]);
  expect((await run({ now })).units).toBe(2000);
  expect(wm.cursor).toBeDefined();
  expect((await run({ now: new Date(now.getTime() + 300000) })).units).toBe(1);
  expect(wm).toEqual({ at: now.toISOString() });
});

test("a sweep that runs out of time carries on with the next request and alerts each match once", async () => {
  await lead("broker", "01012345678");
  await lead("broker", "01112345678", { ...HP, price_max: 20e6 });
  await lead("rival", "01212345678");
  await h.insertListing({ code: "HP-1", compound: "Hyde Park" });
  await h.insertListing({ code: "RIVAL-1", agency_id: h.AGENCY_B, broker_id: h.BROKERS.rival.id, compound: "Hyde Park" });
  const now = new Date(Date.now() + 2000);
  let matches = 0;
  let runs = 0;
  do { // no time at all: one request a run
    matches += (await run({ now: new Date(now.getTime() + runs * 1000), budgetMs: 0 })).matches;
    runs++;
  } while (wm.resume && runs < 10);
  expect(runs).toBeGreaterThan(1);
  expect(wm).toEqual({ at: now.toISOString() });
  expect(matches).toBe(3);
  expect(await matched()).toHaveLength(3);
  expect((await alerts("broker")).flatMap((a) => a.body.split("\n"))).toHaveLength(2);
  expect(await alerts("rival")).toHaveLength(1);
});

test("one failing request or alert does not stop the sweep or the watermark", async () => {
  await lead("broker", "01012345678");
  await lead("broker", "01112345678", { ...HP, price_max: 20e6 });
  await h.insertListing({ code: "HP-1", compound: "Hyde Park" });
  const real = Search.buildSearchQuery;
  let calls = 0;
  const spy = jest.spyOn(Search, "buildSearchQuery").mockImplementation((...a) => {
    if (++calls === 1) throw new Error("boom");
    return real(...a);
  });
  const warn = jest.spyOn(console, "warn").mockImplementation(() => {});
  const c = await run();
  spy.mockRestore();
  warn.mockRestore();
  expect(c).toMatchObject({ errors: 1, matches: 1, alerts: 1 });
  expect(wm.cursor).toBeUndefined();
});

test("a sold unit never alerts; a won or lost lead's request is quiet", async () => {
  await h.insertListing({ code: "SOLD", compound: "Hyde Park", status: "sold" });
  const l = await lead();
  expect((await run()).matches).toBe(0);
  await Leads.setStage(h.pool, await row("broker"), l.id, { stage: "won" });
  await h.insertListing({ code: "HP-2", compound: "Hyde Park" });
  expect((await run()).matches).toBe(0);
});

test("several units for several leads: one grouped alert per broker", async () => {
  await lead("broker", "01012345678");
  await lead("broker", "01112345678", { ...HP, price_max: 20e6 });
  await h.insertListing({ code: "HP-1", compound: "Hyde Park" });
  await h.insertListing({ code: "HP-2", compound: "Hyde Park", area_value: 160 });
  const c = await run();
  expect(c).toMatchObject({ matches: 4, alerts: 1 });
  const [a] = await alerts();
  expect(a.title).toMatch(/4 وحدة جديدة تناسب 2 من الليدز بتوعك/);
  expect(a.body.split("\n")).toHaveLength(4);
});

test("the daily cap holds; the matches are still recorded", async () => {
  await lead();
  for (let i = 1; i <= 3; i++) {
    await h.insertListing({ code: `HP-${i}`, compound: "Hyde Park", area_value: 140 + i });
    await run({ dailyCap: 2 });
  }
  expect(await alerts()).toHaveLength(2);
  const all = await matched();
  expect(all).toHaveLength(3);
  expect(all.filter((m) => m.status === "new")).toHaveLength(1);
  expect(all.filter((m) => m.status === "alerted")).toHaveLength(2);
});

test("the sweep finds the same units as search for the same filters", async () => {
  await lead();
  const specs = [
    { code: "A", compound: "Hyde Park", price_value: 8e6 },
    { code: "B", compound: "Hyde Park", price_value: 9e6 },
    { code: "C", compound: "Hyde Park", price_value: 9.5e6 },
    { code: "D", compound: "Mivida", price_value: 8e6 },
    { code: "E", compound: "Hyde Park", price_value: 8e6, property_type: "villa" },
    { code: "F", compound: "Hyde Park", price_value: 8e6, listing_type: "rent" }
  ];
  for (const s of specs) await h.insertListing(s);
  await run();
  const viaSearch = await Search.runSearch(h.pool, h.AGENCY_A, { filters: { ...require("../../domain/searchQuery").emptyFilters(), ...HP } });
  const codes = (await h.query("SELECT code FROM listings WHERE id = ANY($1::uuid[]) ORDER BY code", [viaSearch.ids])).map((r) => r.code);
  expect((await matched()).map((m) => m.code)).toEqual(codes);
  expect(codes).toEqual(["A", "B"]);
});

test("another agency's unit never alerts, and their requests never see ours", async () => {
  await lead();
  await lead("rival", "01212345678");
  await h.insertListing({ code: "RIVAL-1", agency_id: h.AGENCY_B, broker_id: h.BROKERS.rival.id, compound: "Hyde Park" });
  await run();
  expect(await alerts("broker")).toHaveLength(0);
  expect(await alerts("rival")).toHaveLength(1);
  const rows = await h.query("SELECT m.agency_id, l.agency_id AS unit_agency FROM lead_matches m JOIN listings l ON l.id = m.listing_id");
  expect(rows.every((r) => r.agency_id === r.unit_agency)).toBe(true);
});

test("the alert goes to the lead's current broker after a reassignment and syncs request ownership", async () => {
  const l = await lead();
  await Leads.assignLead(h.pool, await row("admin"), l.id, h.BROKERS.colleague.id);
  const [reqRow] = await h.query("SELECT broker_id FROM saved_searches WHERE lead_id = $1", [l.id]);
  expect(reqRow.broker_id).toBe(h.BROKERS.colleague.id);
  await h.insertListing({ code: "HP-1", compound: "Hyde Park" });
  await run();
  expect(await alerts("broker")).toHaveLength(0);
  expect(await alerts("colleague")).toHaveLength(1);
});

test("overlapping requests on one lead deduplicate the same unit in the alert", async () => {
  const l = (await Leads.captureLead(h.pool, await row("broker"), { phones: "01012345678", name: "Sara" })).lead;
  await Requests.saveRequest(h.pool, await row("broker"), l.id, HP);
  await Requests.saveRequest(h.pool, await row("broker"), l.id, { ...HP, price_max: 12000000 });
  await h.insertListing({ code: "HP-DEDUPE", compound: "Hyde Park", price_value: 8e6, area_value: 150 });
  await run();
  const [a] = await alerts();
  expect(a.body.split("\n")).toHaveLength(1);
});

test("saving a request baselines more than 200 existing matches so editing match #201 does not false-alert", async () => {
  await h.query(`INSERT INTO listings (agency_id, broker_id, code, title, listing_type, property_type, compound, compound_key, price_value, status)
    SELECT $1, $2, 'BULK-' || n, 'Unit', 'sale', 'apartment', 'Hyde Park', 'hyde_park', 8000000, 'active' FROM generate_series(1, 205) n`,
    [h.AGENCY_A, h.BROKERS.broker.id]);
  await lead();
  const [{ n }] = await h.query("SELECT count(*)::int AS n FROM lead_matches");
  expect(n).toBe(205);
  await h.query("UPDATE listings SET title = 'Edited', updated_at = NOW() WHERE code = 'BULK-205'");
  expect((await run()).alerts).toBe(0);
});

test("automatic alerts exclude units missing mandatory requested specs (e.g. unknown bedrooms)", async () => {
  await lead("broker", "01012345678", { ...HP, bedrooms_min: 3 });
  await h.insertListing({ code: "NO-BED", compound: "Hyde Park", price_value: 8e6, bedrooms: null });
  await h.insertListing({ code: "HAS-BED", compound: "Hyde Park", price_value: 8e6, bedrooms: 3 });
  await run();
  const got = await matched();
  expect(got.map((m) => m.code)).toEqual(["HAS-BED"]);
});

test("a unit missing bedrooms when the request was saved alerts once bedrooms are filled in later", async () => {
  const missing = await h.insertListing({ code: "LATER-3", compound: "Hyde Park", price_value: 8e6, bedrooms: null });
  await lead("broker", "01012345678", { ...HP, bedrooms_min: 3 });
  // Not recorded in baseline because bedrooms was NULL.
  expect((await h.query("SELECT count(*)::int AS n FROM lead_matches WHERE listing_id = $1", [missing.id]))[0].n).toBe(0);
  // Fill in bedrooms = 3: now alerts exactly once.
  await h.query("UPDATE listings SET bedrooms = 3, updated_at = NOW() WHERE id = $1", [missing.id]);
  expect((await run()).alerts).toBe(1);
  expect((await matched()).map((m) => m.code)).toEqual(["LATER-3"]);
});

test("a lead moved back to the unassigned pool alerts nobody (not the broker who saved the request)", async () => {
  const l = await lead();
  await Leads.assignLead(h.pool, await row("admin"), l.id, null);
  await h.insertListing({ code: "HP-1", compound: "Hyde Park" });
  await run();
  expect(await alerts("broker")).toHaveLength(0);
  expect((await h.query("SELECT count(*)::int AS n FROM lead_matches"))[0].n).toBe(1);
});

test("the job is registered", () => {
  expect(require("../../lib/jobs").buildJobs().map((j) => j.name)).toContain("match_sweep");
  expect(Store.findDuplicate).toBeInstanceOf(Function);
});

test("N3: a client quiet for 60 days gets the line in the alert; each user can switch it off in Settings", async () => {
  const l = await lead();
  await h.query("UPDATE leads SET last_contact_at = now() - interval '75 days', created_at = now() - interval '90 days' WHERE id = $1", [l.id]);
  await h.insertListing({ code: "HP-Q1", compound: "Hyde Park", price_value: 8e6, area_value: 150 });
  await run();
  expect((await alerts()).pop().body).toMatch(/بقالك 75 يوم مكلمتوش/);

  const { agent, csrf } = await signIn(h, "broker");
  expect((await agent.get("/app/settings")).text).toContain('id="quiet-line"');
  await agent.post("/app/settings/quiet-line").type("form").send({ _csrf: csrf });
  await h.insertListing({ code: "HP-Q2", compound: "Hyde Park", price_value: 8e6, area_value: 150 });
  await run();
  expect((await alerts()).pop().body).not.toMatch(/يوم/);

  // A recent call: no line even when switched on.
  await agent.post("/app/settings/quiet-line").type("form").send({ _csrf: csrf, on: "1" });
  await h.query("UPDATE leads SET last_contact_at = now() - interval '5 days' WHERE id = $1", [l.id]);
  await h.insertListing({ code: "HP-Q3", compound: "Hyde Park", price_value: 8e6, area_value: 150 });
  await run();
  expect((await alerts()).pop().body).not.toMatch(/مكلمتوش/);
});

test("a client request that is not tied to a lead alerts once per new unit, and a broker holds at most 30", async () => {
  const broker = await row("broker");
  await h.insertListing({ code: "OLD-1", compound: "Hyde Park", price_value: 8e6, area_value: 150 });
  const token = SearchLink.encodeFilters ? SearchLink.encodeFilters(HP) : null;
  const out = await Saved.save(h.pool, broker, { token, name: "Hyde Park under 9M", alerts: true });
  expect(out.ok).toBe(true);
  // What already fits does not alert.
  expect((await run()).alerts).toBe(0);
  await h.insertListing({ code: "NEW-1", compound: "Hyde Park", price_value: 8.4e6, area_value: 160 });
  const c = await run();
  expect(c.alerts).toBe(1);
  const got = await alerts();
  expect(got[0].body).toContain("Hyde Park under 9M");
  expect(await run()).toMatchObject({ matches: 0, alerts: 0 });
  // The cap: 30 alerting requests per broker.
  for (let i = 1; i < 30; i++) expect((await Saved.save(h.pool, broker, { token, name: `r${i}`, alerts: true })).ok).toBe(true);
  expect((await Saved.save(h.pool, broker, { token, name: "one too many", alerts: true })).error).toBe("limit_alerts");
});
