// tests/crm/dec21-units-requests.test.js — Fix plan 21 Dec 2026: client requests, unit reports and unit API fixes.
"use strict";

jest.mock("../../lib/whatsapp", () => require("../harness/fake-whatsapp"));
jest.mock("../../lib/ai", () => require("../harness/fake-ai"));
jest.mock("../../lib/supabase", () => require("../harness/fake-supabase"));

const fs = require("fs");
const path = require("path");
const request = require("supertest");
const { createHarness, closeHarness } = require("../harness/app");
const { signIn } = require("../harness/web");
const Leads = require("../../services/leads");
const Requests = require("../../services/leadRequests");
const Reports = require("../../services/unitReports");
const Sweep = require("../../services/matchSweep");
const ColdCalls = require("../../services/coldCalls");
const SearchLink = require("../../domain/searchLink");
const WebAuth = require("../../lib/webAuth");

jest.setTimeout(90000);

let h;
let tokens;
beforeEach(async () => {
  h = await createHarness();
  tokens = {};
});
afterAll(closeHarness);

const HP = { listing_type: "sale", property_types: ["apartment"], places: [{ kind: "compound", key: "hyde_park" }], price_max: 9000000 };
const BROAD = { listing_type: "sale", property_types: ["apartment"], places: [{ kind: "area", key: "new_cairo" }], price_max: 9000000 };
const row = async (who) => (await h.query("SELECT * FROM brokers WHERE id = $1", [h.BROKERS[who].id]))[0];
const lead = async (phones = "01012345678") => (await Leads.captureLead(h.pool, await row("broker"), { phones, name: "Sara" })).lead;
const sentEvents = async (id) => (await h.query("SELECT count(*)::int AS n FROM lead_events WHERE lead_id = $1 AND kind = 'match_sent'", [id]))[0].n;

async function api(who, method, url, body) {
  if (!tokens[who]) {
    const b = h.BROKERS[who];
    const code = await WebAuth.issueLoginCode(h.pool, { id: b.id, agency_id: b.agency_id });
    tokens[who] = (await request(h.app.app).post("/api/v1/auth/code/verify").send({ phone: b.phone, code })).body.token;
  }
  const r = request(h.app.app)[method](`/api/v1${url}`).set("Authorization", `Bearer ${tokens[who]}`);
  return body ? r.send(body) : r;
}

test("2.5 a request too broad for alerts still counts as wanting the unit", async () => {
  const unit = await h.insertListing({ code: "W-1", compound: "Hyde Park", price_value: 8e6 });
  const l = await lead();
  await Requests.saveRequest(h.pool, await row("broker"), l.id, { property_types: ["apartment"] });
  const out = await Requests.whoWants(h.pool, await row("broker"), unit);
  expect(out.total).toBe(1);
  expect(out.leads[0].paused).toBe(true);
});

test("2.6 an old app's send is recorded once; a new app's send waits for confirm; confirming twice is one event", async () => {
  await h.insertListing({ code: "S-OLD", compound: "Hyde Park", price_value: 8e6 });
  await h.insertListing({ code: "S-NEW", compound: "Hyde Park", price_value: 8e6 });
  const l = await lead();
  const ref = `L-${String(l.ref).padStart(4, "0")}`;
  await Requests.saveRequest(h.pool, await row("broker"), l.id, BROAD);
  expect((await api("broker", "post", `/leads/${ref}/send`, { code: "S-OLD" })).status).toBe(200);
  expect(await sentEvents(l.id)).toBe(1);
  expect((await api("broker", "post", `/leads/${ref}/send`, { code: "S-NEW", confirm: true })).status).toBe(200);
  expect(await sentEvents(l.id)).toBe(1);
  await api("broker", "post", `/leads/${ref}/send/confirm`, { code: "S-NEW" });
  await api("broker", "post", `/leads/${ref}/send/confirm`, { code: "S-NEW" });
  expect(await sentEvents(l.id)).toBe(2);
  expect(await h.query("SELECT status FROM lead_matches ORDER BY status")).toEqual([{ status: "sent_to_client" }, { status: "sent_to_client" }]);
});

test("2.7 a corrected single type from an old app wins over the stored types", () => {
  const out = Requests.captureFilters({ type: "villa", types: ["apartment", "duplex"] }, "buyer");
  expect(out.filters.property_types).toContain("villa");
  expect(out.filters.property_types).not.toContain("apartment");
});

test("2.11 the migration clears cached flyers only on units with internal images alone", async () => {
  const bad = await h.insertListing({ code: "F-BAD" });
  const good = await h.insertListing({ code: "F-OK" });
  for (const [l, role, pos] of [[bad, "document", 0], [good, "document", 0], [good, null, 1]]) {
    await h.query("INSERT INTO listing_images (agency_id, listing_id, url, position, role) VALUES ($1, $2, 'x.jpg', $4, $3)", [l.agency_id, l.id, role, pos]);
  }
  await h.query(`UPDATE listings SET flyer_cache = '{"k":"u"}'::jsonb`);
  await h.query(fs.readFileSync(path.join(__dirname, "..", "..", "db", "migrations", "199_flyer_cache_documents.sql"), "utf8"));
  expect(await h.query("SELECT code, flyer_cache FROM listings ORDER BY code")).toEqual([{ code: "F-BAD", flyer_cache: {} }, { code: "F-OK", flyer_cache: { k: "u" } }]);
});

test("2.13 managers and data entry resolve reports on a page; a broker and another agency cannot; back_to is ignored", async () => {
  const unit = await h.insertListing({ code: "R-1" });
  const report = (await Reports.report(h.pool, await row("colleague"), unit, { kind: "price_change", suggestedPrice: 7e6, note: "owner lowered it" })).report;
  const broker = await signIn(h, "broker");
  expect((await broker.agent.get("/app/unit-reports")).status).toBe(403);
  const boss = await signIn(h, "admin");
  expect((await boss.agent.get("/app/units")).text).toContain('href="/app/unit-reports"');
  const page = await boss.agent.get("/app/unit-reports");
  expect(page.text).toContain("owner lowered it");
  expect(page.text).toContain("Broker Two");
  expect(await Reports.listOpen(h.pool, { agency_id: h.BROKERS.rival.agency_id, role: "admin" })).toMatchObject({ total: 0, items: [] });
  const done = await boss.agent.post(`/app/unit-reports/${report.id}/resolve`).type("form").send({ _csrf: boss.csrf, status: "resolved", back_to: "https://evil.example" });
  expect(done.headers.location).toBe("/app/unit-reports");
  expect((await boss.agent.get("/app/unit-reports")).text).not.toContain("owner lowered it");
  await h.query("UPDATE brokers SET role = 'data_entry' WHERE id = $1", [h.BROKERS.colleague.id]);
  expect((await (await signIn(h, "colleague")).agent.get("/app/unit-reports")).status).toBe(200);
  expect((await broker.agent.get("/app/units/R-1?reported=1")).text).toContain("بلاغك وصل للمدير");
});

test("2.14 the app is told which units are developer units", async () => {
  await h.insertListing({ code: "DEV-1", inventory_type: "developer_model" });
  await h.insertListing({ code: "RES-1" });
  expect((await api("broker", "get", "/units/DEV-1")).body.isPrimary).toBe(true);
  expect((await api("broker", "get", "/units/RES-1")).body.isPrimary).toBe(false);
});

test("2.15 saving a broad request with alerts on says why they are off, and it is still saved", async () => {
  const token = SearchLink.encodeFilters(BROAD);
  const saved = await api("broker", "post", "/saved-searches", { f: token, name: "broad", alerts: true });
  expect(saved.body).toMatchObject({ ok: true, alertsBlocked: ["location"] });
  expect((await api("broker", "post", "/client-requests", { filters: BROAD })).body.alertsBlocked).toEqual(["location"]);
  const web = await signIn(h, "colleague");
  const post = await web.agent.post("/app/searches").type("form").send({ _csrf: web.csrf, f: token, name: "broad", alerts: "1" });
  expect(post.headers.location).toBe("/app/searches?alertsOff=1");
  expect((await web.agent.get(post.headers.location)).text).toContain("اتحفظ من غير تنبيهات");
});

test("2.16 a match saved before rent periods were recorded still alerts on a 10% drop", async () => {
  const unit = await h.insertListing({ code: "RENT-1", compound: "Hyde Park", listing_type: "rent", price_value: 30000 });
  const l = await lead();
  await Requests.saveRequest(h.pool, await row("broker"), l.id, { ...HP, listing_type: "rent", price_max: 40000 });
  await h.query("UPDATE lead_matches SET alerted_price = 30000, alerted_currency = NULL, alerted_rent_period = NULL");
  await h.query("UPDATE listings SET price_value = 27000, updated_at = NOW() WHERE id = $1", [unit.id]);
  const out = await Sweep.sweep(h.pool, { now: new Date(Date.now() + 2000), watermark: { at: new Date(Date.now() - 1000).toISOString() } });
  expect(out.counts.drops).toBe(1);
});

test("4.7 dashboard=review lists stale and auto-hidden units; a broker cannot use it", async () => {
  const old = new Date(Date.now() - 40 * 86400000).toISOString();
  for (let i = 0; i < 6; i++) await h.insertListing({ code: `ST-${i}`, confirmed_at: old, updated_at: old });
  for (let i = 0; i < 4; i++) await h.insertListing({ code: `HID-${i}`, confirmed_at: old, updated_at: old, status: "archived", stale_hidden_at: old, stale_asked_at: old });
  await h.insertListing({ code: "FRESH", confirmed_at: new Date().toISOString() });
  const out = await api("admin", "get", `/units?dashboard=review&old=true&broker=${h.BROKERS.broker.id}&limit=50`);
  expect(out.body.total).toBe(10);
  expect(out.body.items).toHaveLength(10);
  expect((await api("broker", "get", `/units?dashboard=review&broker=${h.BROKERS.colleague.id}`)).status).toBe(403);
});

test("4.20 a paused request cannot be resumed past 30 alerting ones", async () => {
  const b = await row("broker");
  const l = await lead();
  const saved = await Requests.saveRequest(h.pool, b, l.id, HP);
  await Requests.setAlertsEnabled(h.pool, b, l.id, saved.request.id, false);
  for (let i = 0; i < 30; i++) await h.query("INSERT INTO saved_searches (agency_id, broker_id, name, filters, alerts_enabled) VALUES ($1, $2, $3, '{}', true)", [b.agency_id, b.id, `n${i}`]);
  expect((await Requests.setAlertsEnabled(h.pool, b, l.id, saved.request.id, true)).error).toBe("too_many_requests_broker");
  expect((await h.query("SELECT alerts_enabled FROM saved_searches WHERE id = $1", [saved.request.id]))[0].alerts_enabled).toBe(false);
});

test("4.21 cold-call rows say their sheet kind, and contracts do not use up the photo limit", async () => {
  const boss = await row("admin");
  const sheet = (await h.query("INSERT INTO cold_call_sheets (agency_id, title, sheet_kind, created_by_broker_id) VALUES ($1, 'Owners', 'owners', $2) RETURNING id", [boss.agency_id, boss.id]))[0];
  await h.query("INSERT INTO cold_call_rows (agency_id, sheet_id, row_num, phone_e164, assigned_broker_id) VALUES ($1, $2, 1, '201099999999', $3)", [boss.agency_id, sheet.id, boss.id]);
  expect((await ColdCalls.nextRow(h.pool, boss, sheet.id)).row.sheet_kind).toBe("owners");

  const unit = await h.insertListing({ code: "PH-1" });
  for (let i = 0; i < 5; i++) await h.query("INSERT INTO listing_images (agency_id, listing_id, url, position, role) VALUES ($1, $2, 'd.jpg', $3, 'document')", [unit.agency_id, unit.id, i]);
  for (let i = 0; i < 14; i++) await h.query("INSERT INTO listing_images (agency_id, listing_id, url, position) VALUES ($1, $2, 'p.jpg', $3)", [unit.agency_id, unit.id, 5 + i]);
  const jpg = await require("sharp")({ create: { width: 20, height: 20, channels: 3, background: "#fff" } }).jpeg().toBuffer();
  await api("broker", "get", "/units/PH-1"); // signs in
  const added = await request(h.app.app).post("/api/v1/units/PH-1/photos").set("Authorization", `Bearer ${tokens.broker}`).attach("photos", jpg, "a.jpg");
  expect(added.status).toBe(200);
});
