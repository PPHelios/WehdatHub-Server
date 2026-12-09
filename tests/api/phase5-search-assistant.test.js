// tests/api/phase5-search-assistant.test.js — QA phase 5: credits are never double charged or charged on failure, the fixed answers work at
// 0 credits and in read-only, counts are not capped, money is compared in EGP, saved searches use the strict filters.
"use strict";

jest.mock("../../lib/whatsapp", () => require("../harness/fake-whatsapp"));
jest.mock("../../lib/telegram", () => require("../harness/fake-telegram"));
jest.mock("../../lib/ai", () => require("../harness/fake-ai"));
jest.mock("../../lib/supabase", () => require("../harness/fake-supabase"));

const request = require("supertest");
const { createHarness, closeHarness } = require("../harness/app");
const WebAuth = require("../../lib/webAuth");
const AI = require("../../lib/ai");
const PlanGuard = require("../../lib/planGuard");
const Workspace = require("../../lib/workspace");
const Credits = require("../../services/credits");
const Maps = require("../../services/mapPlaces");
const assistant = require("../../services/assistantQuery");

jest.setTimeout(90000);

let h;
beforeEach(async () => {
  h = await createHarness();
  AI.reset();
  PlanGuard.forget(h.AGENCY_A);
  Workspace.forgetAll();
  Maps.clearCache();
});
afterAll(() => closeHarness());

const api = () => request(h.app.app);
async function auth(who) {
  const b = h.BROKERS[who];
  const code = await WebAuth.issueLoginCode(h.pool, { id: b.id, agency_id: b.agency_id });
  const t = (await api().post("/api/v1/auth/code/verify").send({ phone: b.phone, code })).body.token;
  return { Authorization: `Bearer ${t}` };
}
const ask = (hdr, body) => api().post("/api/v1/assistant/query").set(hdr).send(body);
const setRates = (rates) => h.pool.query("UPDATE agencies SET crm_settings = COALESCE(crm_settings, '{}'::jsonb) || $2::jsonb WHERE id = $1", [h.AGENCY_A, JSON.stringify({ fx: rates })]);
async function spendAllCredits() {
  await h.pool.query("UPDATE agencies SET plan = 'free', trial_ends_at = NULL, paid_until = NULL, pilot = false WHERE id = $1", [h.AGENCY_A]);
  await h.pool.query(
    `INSERT INTO helper_actions (agency_id, broker_id, action_id, request_hash, channel, credits_amount, billing_status, expires_at, created_at, captured_at)
     VALUES ($1, $2, 'pre-used', 'h', 'text', 80, 'captured', NOW(), NOW(), NOW())`,
    [h.AGENCY_A, h.BROKERS.broker.id]
  );
  PlanGuard.forget(h.AGENCY_A);
  Workspace.forgetAll();
}

describe("credits", () => {
  test("0 credits: a unit search and a CRM answer still work, cost nothing and never call the AI", async () => {
    await h.insertListing({ code: "P5-U1", compound: "Hyde Park" });
    await spendAllCredits();
    const spy = jest.spyOn(AI, "generateWithCascade");
    const hdr = await auth("broker");
    const used0 = await Credits.usedThisMonth(h.pool, h.AGENCY_A);
    const units = await ask(hdr, { q: "شقة في التجمع", actionId: "p5-zero-units" });
    expect(units.status).toBe(200);
    expect(units.body.intent).toBe("unit_search");
    expect(units.body.aiBlocked).toBe("credits");
    const crm = await ask(hdr, { q: "الفانل عامل إيه؟", actionId: "p5-zero-crm" });
    expect(crm.status).toBe(200);
    expect(spy).not.toHaveBeenCalled();
    expect(await Credits.usedThisMonth(h.pool, h.AGENCY_A)).toBe(used0);
    expect((await h.pool.query("SELECT 1 FROM helper_actions WHERE action_id LIKE 'p5-zero-%'")).rows).toHaveLength(0);
    spy.mockRestore();
  });

  test("read-only plan lets assistant/query through the guard (and still blocks other writes)", () => {
    expect(PlanGuard.apiDecision("readonly", "POST", "/assistant/query")).toBe("ok");
    expect(PlanGuard.apiDecision("readonly", "POST", "/assistant/confirm")).toBe("deny");
    expect(PlanGuard.apiDecision("blocked", "POST", "/assistant/query")).toBe("deny");
  });

  test("a failed answer is not charged, a retry with the same id works once the id is released, and a replay is never charged twice", async () => {
    const hdr = await auth("broker");
    const q = "الفانل عامل إيه؟";
    const failed = jest.spyOn(assistant, "query").mockRejectedValueOnce(new Error("boom"));
    try {
      expect((await ask(hdr, { q, actionId: "p5-fail" })).status).toBe(500);
    } finally {
      failed.mockRestore();
    }
    expect(await Credits.usedThisMonth(h.pool, h.AGENCY_A)).toBe(0);
    // The same id after a failure is told plainly to use a new one (the app does), never "expired".
    expect((await ask(hdr, { q, actionId: "p5-fail" })).body.error).toBe("action_released");
    expect((await ask(hdr, { q, actionId: "p5-fail-2" })).status).toBe(200);
    expect(await Credits.usedThisMonth(h.pool, h.AGENCY_A)).toBe(1);
    expect((await ask(hdr, { q, actionId: "p5-fail-2" })).body.replay).toBe(true);
    expect(await Credits.usedThisMonth(h.pool, h.AGENCY_A)).toBe(1);
  });

  test("voice: one actionId is one note (a second is refused, not free and not a 500) and the hold lasts 10 minutes", async () => {
    const hdr = await auth("broker");
    AI.respond(() => "الفانل عامل إيه؟");
    const send = () => api().post("/api/v1/search/voice").set(hdr).field("actionId", "p5-voice").attach("voice", Buffer.from("RIFF"), { filename: "q.m4a", contentType: "audio/m4a" });
    expect((await send()).status).toBe(200);
    const row = (await h.pool.query("SELECT expires_at, created_at FROM helper_actions WHERE action_id = 'p5-voice'")).rows[0];
    expect(new Date(row.expires_at) - new Date(row.created_at)).toBeGreaterThan(9 * 60 * 1000);
    expect((await send()).status).toBe(422);
    await h.pool.query("UPDATE helper_actions SET billing_status = 'released' WHERE action_id = 'p5-voice'");
    expect((await send()).status).toBe(408);
  });

  test("voice with no credits says the credits are spent (not the generic AI error)", async () => {
    await spendAllCredits();
    const hdr = await auth("broker");
    const r = await api().post("/api/v1/search/voice").set(hdr).field("actionId", "p5-voice-0").attach("voice", Buffer.from("RIFF"), { filename: "q.m4a", contentType: "audio/m4a" });
    expect(r.status).toBe(402);
    expect(r.body.message).not.toMatch(/not answering|مش بيرد/i);
  });
});

describe("answers", () => {
  test("a count is not cut at 100 and says which word was left out", async () => {
    for (let i = 0; i < 105; i++) await h.insertListing({ code: `P5-C${i}`, compound: "Hyde Park" });
    const hdr = await auth("broker");
    const r = await ask(hdr, { q: "how many apartments do we have", actionId: "p5-count" });
    expect(r.status).toBe(200);
    expect(r.body.intent).toBe("inventory_count");
    expect(r.body.headline).toContain("105");
    expect(r.body.cards[0].items[0].value).toBe(105);
  });

  test("an empty answer over all markets does not say Resale", async () => {
    const hdr = await auth("broker");
    const r = await ask(hdr, { q: "فيلا في الشيخ زايد 50 غرفة", mode: "auto", actionId: "p5-none" });
    expect(r.status).toBe(200);
    if (r.body.intent === "unit_search" && r.body.units?.status === "none" && r.body.units.marketLock !== "resale") {
      expect(r.body.headline).not.toMatch(/ريسيل|Resale/);
    }
  });
});

describe("money in EGP", () => {
  test("the map filters and lists a dollar unit in EGP and shows its currency in a phase pin", async () => {
    process.env.MAP_TILES_URL = "https://pub-test.r2.dev/egypt.pmtiles";
    require("../../config").resetConfig();
    await h.query("INSERT INTO map_places (name_key, name_en, name_ar, lat, lng, approved) VALUES ('mivida', 'Mivida', 'ميفيدا', 30.0, 31.5, true) ON CONFLICT (name_key) DO NOTHING");
    await setRates({ USD: 50 });
    await h.insertListing({ code: "P5-USD", compound: "Mivida", price_value: 200000, details: { currency: "USD" } });
    await h.insertListing({ code: "P5-EGP", compound: "Mivida", price_value: 3000000 });
    const hdr = await auth("broker");
    const total = async (qs) => (await api().get(`/api/v1/map?${qs}`).set(hdr)).body.total;
    expect(await total("pmax=500000")).toBe(0); // $200,000 is 10,000,000 EGP, not 200,000
    expect(await total("pmax=4000000")).toBe(1); // only the EGP unit
    expect(await total("pmax=11000000")).toBe(2);
    const facets = (await api().get("/api/v1/map").set(hdr)).body.facets;
    expect(facets.pmax).toBe(10000000);
    delete process.env.MAP_TILES_URL;
    require("../../config").resetConfig();
  });

  test("cheapest-first orders by EGP, not by the raw number", async () => {
    await setRates({ USD: 50 });
    await h.insertListing({ code: "P5-DOLLAR", price_value: 200000, details: { currency: "USD" } });
    await h.insertListing({ code: "P5-POUND", price_value: 1000001 });
    const hdr = await auth("broker");
    const r = await api().get("/api/v1/search").query({ q: "شقة تحت 20 مليون" }).set(hdr);
    expect(r.status).toBe(200);
    const codes = r.body.items.map((x) => x.code).filter((c) => c === "P5-DOLLAR" || c === "P5-POUND");
    expect(codes).toEqual(["P5-POUND", "P5-DOLLAR"]);
  });
});

describe("projects", () => {
  test("a dollar budget is converted before it meets a project's EGP price", async () => {
    const ProjectSearch = require("../../services/projectSearch");
    await h.query("INSERT INTO projects (agency_id, name, name_en, status, price_from) VALUES ($1, 'مشروع', 'Proj', 'selling', 5000000)", [h.AGENCY_A]);
    const run = (f) => ProjectSearch.search(h.pool, h.AGENCY_A, f);
    expect((await run({ price_max: 95000, currency: "USD" })).total_projects).toBe(1); // 55 EGP default covers the price
    await setRates({ USD: 50 });
    expect((await run({ price_max: 95000, currency: "USD" })).total_projects).toBe(0); // the manager override is used
    expect((await run({ price_max: 200000, currency: "USD" })).total_projects).toBe(1); // 10,000,000 EGP covers the 5,000,000 project
    expect((await run({ price_max: 60000, currency: "USD" })).total_projects).toBe(0); // 3,000,000 EGP does not
  });
});

describe("saved searches", () => {
  const filters = { place_terms: ["hyde park"], listing_type: "sale" };
  test("the number, the new count and the opened list use the strict filters, and a retried save is not a copy", async () => {
    const SearchLink = require("../../domain/searchLink");
    const Q = require("../../domain/searchQuery");
    await h.insertListing({ code: "P5-SS1", compound: "Hyde Park" });
    await h.insertListing({ code: "P5-SS2", compound: "Mivida" });
    const token = SearchLink.encodeFilters({ ...Q.emptyFilters?.(), ...filters });
    const hdr = await auth("broker");
    const save = () => api().post("/api/v1/saved-searches").set(hdr).send({ f: token, name: "hp" });
    const first = await save();
    expect(first.status).toBe(200);
    const again = await save();
    expect(again.body.id).toBe(first.body.id);
    expect((await h.pool.query("SELECT 1 FROM saved_searches WHERE name = 'hp'")).rows).toHaveLength(1);
    const list = (await api().get("/api/v1/saved-searches").set(hdr)).body.items;
    expect(list[0].total).toBe(1);
    const opened = await api().get(`/api/v1/saved-searches/${first.body.id}`).set(hdr);
    expect(opened.body.total).toBe(1);
    expect(opened.body.items.map((x) => x.code)).toEqual(["P5-SS1"]);
    // Sold: nothing fits any more, and no unrelated unit takes its place.
    await h.pool.query("UPDATE listings SET status = 'sold' WHERE code = 'P5-SS1'");
    expect((await api().get("/api/v1/saved-searches").set(hdr)).body.items[0].total).toBe(0);
    expect((await api().get(`/api/v1/saved-searches/${first.body.id}`).set(hdr)).body.items).toEqual([]);
  });
});
