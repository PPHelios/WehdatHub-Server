// tests/api/aqarPrimeScreens.test.js — What the old bot command words (عملائي, متابعات, مخزون, a unit code, a lead ref) show in the
// app, on the Aqar Prime test agency. Channel: the app's JSON API with a sign-in, not WhatsApp or Telegram. Expected values are
// counted from tests/fixtures/aqar-prime (dataset.js, crm.js).
"use strict";

jest.mock("../../lib/whatsapp", () => require("../harness/fake-whatsapp"));
jest.mock("../../lib/ai", () => require("../harness/fake-ai"));
jest.mock("../../lib/supabase", () => require("../harness/fake-supabase"));

const request = require("supertest");
const { createHarness, closeHarness } = require("../harness/app");
const WebAuth = require("../../lib/webAuth");
const { seedAqarPrime } = require("../../scripts/seed-aqar-prime");
const { PEOPLE, UNITS } = require("../fixtures/aqar-prime/dataset");
const CRM = require("../fixtures/aqar-prime/crm");

jest.setTimeout(180000);

const NOW = new Date(CRM.NOW_ISO);
let h;
let agencyId;
const tokens = {};

beforeAll(async () => {
  jest.useFakeTimers({ now: NOW, doNotFake: ["nextTick", "setImmediate", "clearImmediate", "setTimeout", "clearTimeout", "setInterval", "clearInterval", "queueMicrotask", "hrtime", "performance"] });
  h = await createHarness();
  agencyId = h.AGENCY_A;
  await seedAqarPrime(h.pool, agencyId, { now: NOW });
});
afterAll(() => {
  jest.useRealTimers();
  return closeHarness();
});

async function tokenFor(key) {
  if (tokens[key]) return tokens[key];
  const p = PEOPLE.find((x) => x.key === key);
  const rows = await h.query("SELECT id, agency_id FROM brokers WHERE agency_id = $1 AND phone_normalized = $2", [agencyId, `2${p.phone}`]);
  const code = await WebAuth.issueLoginCode(h.pool, { id: rows[0].id, agency_id: rows[0].agency_id });
  tokens[key] = (await request(h.app.app).post("/api/v1/auth/code/verify").send({ phone: p.phone, code })).body.token;
  return tokens[key];
}
const get = async (who, path) => request(h.app.app).get(path).set("Authorization", `Bearer ${await tokenFor(who)}`);

// Leads of broker b1, counted from the seed table (open and lost).
const B1_MY_LEADS = CRM.LEADS.filter((l) => l.who === "b1").map((l) => `L-${String(l.ref).padStart(4, "0")}`).sort();
const codesOf = (items) => items.map((i) => i.code).sort();

test("my leads: all of the broker's leads", async () => {
  const r = await get("b1", "/api/v1/leads");
  expect(r.status).toBe(200);
  expect(r.body.total).toBe(B1_MY_LEADS.length);
  expect(r.body.items.map((i) => i.ref).sort()).toEqual(B1_MY_LEADS);
});

test("follow-ups: the broker's overdue calls", async () => {
  const r = await get("b1", "/api/v1/leads?tab=overdue_calls");
  expect(r.status).toBe(200);
  expect(r.body.total).toBe(CRM.expect_.overdueCalls("b1"));
  expect(r.body.items.map((i) => i.ref)).toEqual(["L-0015"]);
});

test("inventory: active, sold and archived units", async () => {
  const sold = await get("owner", "/api/v1/units?status=sold");
  const archived = await get("owner", "/api/v1/units?status=archived");
  const active = await get("owner", "/api/v1/units?status=active");
  const seeded = (st) => UNITS.filter((u) => u.st === st).map((u) => u.code);
  expect(sold.body.total).toBe(seeded("sold").length + 2); // + AQP-021 and AQP-023 sold by the deals
  expect(codesOf(sold.body.items)).toEqual([...seeded("sold"), "AQP-021", "AQP-023"].sort());
  expect(archived.body.total).toBe(seeded("archived").length);
  expect(active.body.total).toBe(UNITS.length - sold.body.total - archived.body.total);
});

test("a unit code: the unit's card with price, rooms and area", async () => {
  const r = await get("b1", "/api/v1/units/AQP-001");
  expect(r.status).toBe(200);
  expect(r.body).toMatchObject({ code: "AQP-001", status: "active", price: 8500000, bedrooms: 3, area: 150 });
});

test("a lead ref: the broker's own lead opens, a colleague's does not", async () => {
  const own = await get("b5", "/api/v1/leads/3");
  expect(own.status).toBe(200);
  expect(own.body.lead.name).toBe("Youssef Hany");
  const other = await get("b1", "/api/v1/leads/3");
  expect(other.status).toBe(404);
});
