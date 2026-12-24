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
    // Pages that write a missing row when they open must find nothing missing here.
    const pages = who === "broker" ? ["/today/home", "/deals"] : ["/today/home", "/dashboard", "/deals", "/commissions", "/commissions/money", "/sources", "/team"];
    for (const page of pages) expect([who, page, (await request(h.app.app).get(`/api/v1${page}`).set(as(sid, SAMPLE))).status]).toEqual([who, page, 200]);
    const save = await request(h.app.app).post("/api/v1/leads").set(as(sid, SAMPLE)).send({ name: "x", phone: "01012345678" });
    expect(save.status).toBe(403);
    expect(save.body).toMatchObject({ error: "sample_view", message: expect.any(String) });
    const back = await request(h.app.app).get("/api/v1/me").set(as(sid));
    expect(back.body.sample).toEqual({ on: false, available: true });
  }
  expect(await realCounts()).toEqual(counts);
});

test("tour: every kind's stops open in the sample with the card, linked to each other, and the app gets them there only", async () => {
  const Tour = require("../../domain/tour");
  const seen = new Set();
  const walk = async (who) => {
    const sid = await signIn(who);
    const cookie = `aq_sid=${sid}`;
    const enter = await request(h.app.app).get("/app/sample?tour=1").set("Cookie", cookie);
    expect(enter.status).toBe(303);
    const inSample = `${cookie}; wh_sample=${who.id}`;
    const me = await request(h.app.app).get("/api/v1/me").set(as(sid, SAMPLE));
    const stops = me.body.tour;
    expect((await request(h.app.app).get("/api/v1/me").set(as(sid))).body.tour).toBeUndefined();
    expect(enter.headers.location).toBe(Tour.withStop(stops[0].href, 1));
    seen.add(Tour.kindOf({ ...me.body.broker, workspace: me.body.workspace }));
    for (const [i, s] of stops.entries()) {
      const n = i + 1;
      const res = await request(h.app.app).get(Tour.withStop(s.href, n)).set("Cookie", inSample);
      expect({ role: who.role, href: s.href, status: res.status }).toEqual({ role: who.role, href: s.href, status: 200 });
      expect(res.text).toContain(`data-tour="${n}"`);
      expect(res.text).toContain('role="dialog"');
      expect(res.text.includes("data-tour-back")).toBe(n > 1);
      const last = n === stops.length;
      expect(res.text.includes("data-tour-next")).toBe(!last);
      expect(res.text.includes("data-tour-skip")).toBe(!last);
      expect(res.text.includes("data-tour-stay")).toBe(last);
      if (!last) expect(res.text).toContain(`href="${Tour.withStop(stops[n].href, n + 1).replace("&", "&amp;")}"`);
    }
    for (const q of ["0", String(stops.length + 1), "x"]) expect((await request(h.app.app).get(`/app/units?tour=${q}`).set("Cookie", inSample)).text).not.toContain("data-tour=");
    expect((await request(h.app.app).get("/app/units?tour=1").set("Cookie", cookie)).text).not.toContain("data-tour=");
  };
  // Every role of the team, one of them taking the team lead's and data entry's turn, then a lone owner.
  for (const who of ["owner", "manager", "broker"]) await walk(BROKERS[who]);
  for (const role of ["team_lead", "data_entry"]) {
    await h.pool.query("UPDATE brokers SET role = $2 WHERE id = $1", [BROKERS.colleague.id, role]);
    await walk({ ...BROKERS.colleague, role });
  }
  await h.pool.query("UPDATE brokers SET role = 'owner' WHERE id = $1", [BROKERS.rival.id]);
  await h.pool.query("UPDATE agencies SET pilot = false, plan = 'solo', paid_until = NOW() + INTERVAL '10 days' WHERE id = $1", [BROKERS.rival.agency_id]);
  require("../../lib/workspace").forgetAll();
  await walk({ ...BROKERS.rival, role: "owner" });
  expect([...seen].sort()).toEqual(["broker", "data_entry", "manager", "owner", "solo", "team_lead"]);
}, 60000);
