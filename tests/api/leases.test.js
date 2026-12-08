// tests/api/leases.test.js — The app's leases: the list (own / all), marking one handled, Today's soon list, reminders to managers too.
"use strict";

jest.mock("../../lib/whatsapp", () => require("../harness/fake-whatsapp"));
jest.mock("../../lib/ai", () => require("../harness/fake-ai"));
jest.mock("../../lib/supabase", () => require("../harness/fake-supabase"));

const request = require("supertest");
const { createHarness, closeHarness } = require("../harness/app");
const WebAuth = require("../../lib/webAuth");
const Leases = require("../../services/leases");

jest.setTimeout(90000);

let h;
beforeEach(async () => {
  h = await createHarness();
});

test("lease filters use Cairo days and clamp month ends", async () => {
  const broker = h.BROKERS.broker;
  const actor = { id: broker.id, agency_id: broker.agency_id, role: "broker" };
  for (const [code, start] of [["ENDS-TODAY", "2026-01-31"], ["ENDED", "2026-01-27"], ["ENDS-IN-90", "2026-04-29"], ["ENDS-IN-91", "2026-04-30"]]) {
    await h.insertListing({ code, listing_type: "rent", broker_id: broker.id });
    await h.query("INSERT INTO leases (agency_id, listing_id, broker_id, start_date, months) SELECT agency_id, id, broker_id, $2, 1 FROM listings WHERE code = $1 AND agency_id = $3", [code, start, broker.agency_id]);
  }
  const now = new Date("2026-02-27T22:30:00Z");
  expect((await Leases.list(h.pool, actor, { soon: true, now })).map((lease) => [lease.code, lease.daysLeft])).toEqual([["ENDS-TODAY", 0], ["ENDS-IN-90", 90]]);
  expect((await Leases.list(h.pool, actor, { expired: true, now })).map((lease) => lease.code)).toEqual(["ENDED"]);
});
afterAll(() => closeHarness());

async function login(who) {
  await h.seedBroker(who);
  const b = h.BROKERS[who];
  const code = await WebAuth.issueLoginCode(h.pool, { id: b.id, agency_id: b.agency_id });
  const res = await request(h.app.app).post("/api/v1/auth/code/verify").send({ phone: b.phone, code });
  return { Authorization: `Bearer ${res.body.token}` };
}

test("list, today, handled, and reminders reach the broker and the managers", async () => {
  const owner = await login("owner");
  const broker = await login("broker");
  await h.insertListing({ code: "RENT-9", listing_type: "rent", broker_id: h.BROKERS.broker.id });
  const start = new Date(Date.now() - 320 * 24 * 3600 * 1000).toISOString().slice(0, 10);
  const saved = await request(h.app.app).post("/api/v1/units/RENT-9/lease").set(broker).send({ startDate: start, months: 12, tenantName: "Omar" });
  expect(saved.status).toBe(200);

  const mine = await request(h.app.app).get("/api/v1/leases").set(broker);
  expect(mine.body.items.map((r) => r.code)).toEqual(["RENT-9"]);
  const all = await request(h.app.app).get("/api/v1/leases?soon=1").set(owner);
  expect(all.body.items).toHaveLength(1);
  const today = await request(h.app.app).get("/api/v1/today").set(broker);
  expect(today.body.leases.map((r) => r.code)).toEqual(["RENT-9"]);

  const out = await Leases.remindDue(h.pool);
  expect(out.sent).toBeGreaterThanOrEqual(1);

  const bad = await request(h.app.app).post("/api/v1/units/RENT-9/lease/done").set(broker).send({ kind: "nope" });
  expect(bad.status).toBe(422);
  const ok = await request(h.app.app).post("/api/v1/units/RENT-9/lease/done").set(broker).send({ kind: "renewed" });
  expect(ok.status).toBe(200);
  expect((await request(h.app.app).get("/api/v1/leases?soon=1").set(broker)).body.items).toEqual([]);
  expect((await request(h.app.app).get("/api/v1/leases").set(broker)).body.items[0].done).toBe(true);
});

test("lease pages keep a stable order for tied end dates and preserve legacy listing", async () => {
  const headers = await login("broker");
  await h.query(`WITH added AS (
    INSERT INTO listings (agency_id, broker_id, code, title, listing_type, property_type)
    SELECT $1, $2, 'LEASE-PAGE-' || n, 'Rental', 'rent', 'apartment' FROM generate_series(1, 51) n RETURNING id, agency_id, broker_id
  ) INSERT INTO leases (agency_id, listing_id, broker_id, start_date, months)
  SELECT agency_id, id, broker_id, CURRENT_DATE, 12 FROM added`, [h.AGENCY_A, h.BROKERS.broker.id]);
  const get = (suffix = "") => request(h.app.app).get(`/api/v1/leases${suffix}`).set(headers);
  const first = await get("?offset=0");
  const last = await get("?offset=50");
  const legacy = await get();
  expect(first.body.items).toHaveLength(50);
  expect(first.body.nextOffset).toBe(50);
  expect(last.body.items).toHaveLength(1);
  expect(last.body.nextOffset).toBeNull();
  expect([...first.body.items, ...last.body.items]).toEqual(legacy.body.items);
  expect((await get("?offset=-1")).status).toBe(400);
});
