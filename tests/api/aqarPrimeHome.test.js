// tests/api/aqarPrimeHome.test.js — Home tiles, the Home question box and the dashboard on the Aqar Prime test agency.
// Every expected number is counted from tests/fixtures/aqar-prime (dataset.js + crm.js), never from the code under test.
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

const { expect_: X } = CRM;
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

const personOf = (key) => PEOPLE.find((p) => p.key === key);
async function tokenFor(key) {
  if (tokens[key]) return tokens[key];
  const p = personOf(key);
  const rows = await h.query("SELECT id, agency_id FROM brokers WHERE agency_id = $1 AND phone_normalized = $2", [agencyId, `2${p.phone}`]);
  const code = await WebAuth.issueLoginCode(h.pool, { id: rows[0].id, agency_id: rows[0].agency_id });
  tokens[key] = (await request(h.app.app).post("/api/v1/auth/code/verify").send({ phone: p.phone, code })).body.token;
  return tokens[key];
}
const get = async (who, path) => request(h.app.app).get(path).set("Authorization", `Bearer ${await tokenFor(who)}`);
const post = async (who, path, body) => request(h.app.app).post(path).set("Authorization", `Bearer ${await tokenFor(who)}`).send(body);

/** The Home question box: one question, the answer as the app gets it. */
async function ask(who, q) {
  const res = await post(who, "/api/v1/assistant/query", { q, mode: "auto", lang: personOf(who).lang });
  expect(res.status).toBe(200);
  return res.body;
}
const countOfLabel = (l) => Number(String(l.label).split(" · ").pop());
const headlineCount = (body) => {
  const link = (body.links || []).find((l) => / · \d+$/.test(l.label));
  return link ? countOfLabel(link) : null;
};

describe("Home tiles (GET /api/v1/today/home)", () => {
  test("owner, agency scope, this week", async () => {
    const r = await get("owner", "/api/v1/today/home?window=week");
    expect(r.status).toBe(200);
    expect(r.body.scope).toBe("agency");
    expect(r.body).toMatchObject({
      viewingsToday: X.viewingsToday(),
      overdueViewings: X.overdueViewings(),
      calls: X.callsAheadToday(),
      overdue: X.overdueCalls(),
      unassigned: X.unassigned(),
      waitingOver1h: X.waitingOver1h(),
      newLeads: X.uncontactedIn("this_week")
    });
  });

  test("broker b1, own scope, this week", async () => {
    const r = await get("b1", "/api/v1/today/home?window=week");
    expect(r.status).toBe(200);
    expect(r.body.scope).toBe("me");
    expect(r.body).toMatchObject({
      calls: X.callsAheadToday("b1"),
      overdue: X.overdueCalls("b1"),
      waitingOver1h: X.waitingOver1h("b1"),
      newLeads: X.uncontactedIn("this_week", "b1")
    });
  });
});

describe("Home tile = the list behind its tap", () => {
  test.each([
    ["unassigned", "queue=unassigned", X.unassigned()],
    ["waiting over 1 h", "queue=waiting-over-1h", X.waitingOver1h()],
    ["overdue calls", "tab=overdue_calls&window=week", X.overdueCalls()],
    ["calls today", "tab=calls_today", X.callsAheadToday()]
  ])("%s", async (_name, query, want) => {
    const res = await get("owner", `/api/v1/leads?${query}`);
    expect(res.status).toBe(200);
    expect(res.body.total).toBe(want);
  });
});

describe("Home question box: the number equals its own list", () => {
  test("lead funnel: one count per stage, agency", async () => {
    const body = await ask("owner", "الفانل عامل إيه؟");
    const rows = (body.cards || []).flatMap((c) => c.rows || []);
    const got = Object.fromEntries(rows.map((r) => [r.key, r.count]));
    // The home funnel shows open stages only (won and lost are not in it).
    for (const stage of CRM.OPEN_STAGES) expect(got[stage] ?? 0).toBe(X.stageCounts()[stage] || 0);
    expect(rows.map((r) => r.key).sort()).toEqual([...CRM.OPEN_STAGES].sort()); // every open stage is shown, even at 0
  });

  test.each([
    ["جالنا كام ليد النهارده", "today"],
    ["how many new leads this week", "this_week"],
    ["جالنا كام ليد الشهر ده", "this_month"]
  ])("%s", async (q, win) => {
    const body = await ask("owner", q);
    expect(headlineCount(body)).toBe(X.createdIn(win));
  });

  test("the broker's own new leads today", async () => {
    const body = await ask("b1", "جالنا كام ليد النهارده");
    expect(headlineCount(body)).toBe(X.createdIn("today", "b1"));
  });
});

describe("Dashboard (GET /api/v1/dashboard)", () => {
  test("owner, last 30 days: pipeline, new leads, counted deals, active units", async () => {
    const r = await get("owner", "/api/v1/dashboard?days=30");
    expect(r.status).toBe(200);
    expect(r.body.pipeline).toMatchObject(X.stageCounts());
    expect(r.body.leads).toBe(CRM.LEADS.length);
    const counted = X.countedDeals();
    expect(r.body.deals.n).toBe(counted.n);
    expect(r.body.deals.value).toBe(counted.value);
    // Sold or archived in the seed (no st = active): AQP-004, AQP-005, AQP-014; sold by the deals: AQP-021 and AQP-023.
    expect(r.body.units.active).toBe(UNITS.filter((u) => !u.st).length - 2);
  });
});
