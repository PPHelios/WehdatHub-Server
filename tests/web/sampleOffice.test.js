// tests/web/sampleOffice.test.js — The sample offices: loaded beside real data, looked at read-only, with today's dates.
"use strict";

const request = require("supertest");

jest.mock("../../lib/whatsapp", () => require("../harness/fake-whatsapp"));
jest.mock("../../lib/ai", () => require("../harness/fake-ai"));
jest.mock("../../lib/supabase", () => ({ ...require("../harness/fake-supabase"), photoUrl: jest.requireActual("../../lib/supabase").photoUrl }));

const { createHarness, closeHarness, BROKERS } = require("../harness/app");
const WebAuth = require("../../lib/webAuth");
const Sample = require("../../services/sampleOffice");
const ViewGuard = require("../../lib/viewGuard");

let h, counts;
const realCounts = async () => (await h.pool.query("SELECT (SELECT count(*)::int FROM listings) AS units, (SELECT count(*)::int FROM leads) AS leads, (SELECT count(*)::int FROM brokers) AS people, (SELECT count(*)::int FROM agencies) AS agencies")).rows[0];

beforeAll(async () => {
  h = await createHarness();
  await h.seedBroker("owner");
  await h.seedBroker("manager");
  counts = await realCounts();
  await Sample.prepare(h.pool);
}, 60000);
afterAll(closeHarness);

async function signIn(who) {
  const { sid } = await WebAuth.createSession(h.pool, who);
  return sid;
}
const as = (sid, extra = {}) => ({ Authorization: `Bearer ${sid}`, ...extra });
const SAMPLE = { "X-Sample-Office": "1" };

test("the offices load beside the real tables, with dates around today, and move on the next day", async () => {
  expect(await realCounts()).toEqual(counts);
  const ages = async () => (await h.pool.query("SELECT max(created_at) AS newest, (SELECT count(*)::int FROM sample.viewings WHERE starts_at > now()) AS coming FROM sample.leads")).rows[0];
  const before = await ages();
  expect(Date.now() - new Date(before.newest).getTime()).toBeLessThan(3 * 86400000);
  expect(before.coming).toBeGreaterThan(5);
  expect(await Sample.prepare(h.pool)).toEqual({ loaded: false, days: 0 });
  expect(await Sample.prepare(h.pool, { now: new Date(Date.now() + 86400000) })).toEqual({ loaded: false, days: 1 });
  expect(new Date((await ages()).newest) - new Date(before.newest)).toBe(86400000);
  await Sample.prepare(h.pool);
});

test("no phone in the offices is a real number", async () => {
  const { rows } = await h.pool.query("SELECT phone_number AS p FROM sample.brokers UNION ALL SELECT phone_e164 FROM sample.leads UNION ALL SELECT unnest(phones) FROM sample.unit_owners");
  expect(rows.length).toBeGreaterThan(200);
  for (const { p } of rows) expect(p).toMatch(/^\+?(20|0)14000\d{5}$/);
});

test("a read in the sample office sees its tables only, and can never write", async () => {
  const count = () => h.pool.query("SELECT count(*)::int AS n FROM listings").then((r) => r.rows[0].n);
  const real = await count();
  expect(await ViewGuard.runSample(count)).toBe(148);
  expect(await count()).toBe(real);
  await expect(ViewGuard.runSample(() => h.pool.query("DELETE FROM listings"))).rejects.toThrow(/Read only/);
  await expect(ViewGuard.runSample(async () => (await h.pool.connect()).query("BEGIN"))).rejects.toThrow(/Read only/);
});

test("app: each role sees the office of its kind as itself; saving is refused; the real account is untouched", async () => {
  for (const who of ["owner", "manager", "broker"]) {
    const sid = await signIn(BROKERS[who]);
    const me = await request(h.app.app).get("/api/v1/me").set(as(sid, SAMPLE));
    expect(me.status).toBe(200);
    expect(me.body.sample).toEqual({ on: true, available: true });
    expect(me.body.broker).toMatchObject({ role: BROKERS[who].role, name: BROKERS[who].name });
    expect(me.body.checklist.open).toBe(false);
    const units = await request(h.app.app).get("/api/v1/units?scope=all").set(as(sid, SAMPLE));
    expect(units.status).toBe(200);
    expect(JSON.stringify(units.body)).toContain("AQP-");
    const save = await request(h.app.app).post("/api/v1/leads").set(as(sid, SAMPLE)).send({ name: "x", phone: "01012345678" });
    expect(save.status).toBe(403);
    expect(save.body).toMatchObject({ error: "sample_view", message: expect.any(String) });
    const back = await request(h.app.app).get("/api/v1/me").set(as(sid));
    expect(back.body.sample).toEqual({ on: false, available: true });
  }
  expect(await realCounts()).toEqual(counts);
});
