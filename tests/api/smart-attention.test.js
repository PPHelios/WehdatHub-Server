// tests/api/smart-attention.test.js — Smart Attention deterministic insights:
// exact count parity with drill-down lists, solo scoping, all-clear state, target pace thresholds.
"use strict";

jest.mock("../../lib/whatsapp", () => require("../harness/fake-whatsapp"));
jest.mock("../../lib/ai", () => require("../harness/fake-ai"));
jest.mock("../../lib/supabase", () => require("../harness/fake-supabase"));

const request = require("supertest");
const { createHarness, closeHarness } = require("../harness/app");
const WebAuth = require("../../lib/webAuth");
const Leads = require("../../services/leads");
const SmartAttention = require("../../services/smartAttention");

jest.setTimeout(90000);

let h;
let tokens;
beforeEach(async () => {
  h = await createHarness();
  tokens = {};
});
afterAll(() => closeHarness());

const row = async (who) => (await h.query("SELECT * FROM brokers WHERE id = $1", [h.BROKERS[who].id]))[0];
async function token(who) {
  if (tokens[who]) return tokens[who];
  const b = h.BROKERS[who];
  const code = await WebAuth.issueLoginCode(h.pool, { id: b.id, agency_id: b.agency_id });
  tokens[who] = (await request(h.app.app).post("/api/v1/auth/code/verify").send({ phone: b.phone, code })).body.token;
  return tokens[who];
}
const call = async (who, method, path) =>
  request(h.app.app)[method](`/api/v1${path}`).set("Authorization", `Bearer ${await token(who)}`);

test("empty workspace returns all-clear Smart Attention with zero items", async () => {
  const res = await call("admin", "get", "/attention");
  expect(res.status).toBe(200);
  expect(res.body).toMatchObject({ scope: "agency", allClear: true, total: 0, top: [], items: [] });
});

test("actionable counts match the exact drill-down lead list counts", async () => {
  const broker = await row("broker");
  const l1 = (await Leads.captureLead(h.pool, broker, { phones: "01077770001", name: "Overdue Viewing" })).lead;
  const l2 = (await Leads.captureLead(h.pool, broker, { phones: "01077770002", name: "Overdue Call" })).lead;
  const l3 = (await Leads.captureLead(h.pool, broker, { phones: "01077770003", name: "No Step" })).lead;
  const l4 = (await Leads.captureLead(h.pool, broker, { phones: "01077770004", name: "Unassigned Lead", assignTo: null })).lead;
  await h.query("UPDATE leads SET created_at = now() - interval '2 hours', follow_up_kind = 'viewing', follow_up_status = 'open', next_follow_up_at = now() - interval '1 hour' WHERE id = $1", [l1.id]);
  await h.query("UPDATE leads SET created_at = now() - interval '2 hours', follow_up_kind = 'call', follow_up_status = 'open', next_follow_up_at = now() - interval '1 hour' WHERE id = $1", [l2.id]);
  await h.query("UPDATE leads SET follow_up_status = NULL WHERE id = $1", [l3.id]);
  await h.query("UPDATE leads SET assigned_broker_id = NULL WHERE id = $1", [l4.id]);

  const res = await call("admin", "get", "/dashboard?days=30");
  expect(res.status).toBe(200);
  const sa = res.body.smartAttention;
  expect(sa.allClear).toBe(false);
  expect(sa.top).toHaveLength(3);

  for (const id of ["overdue_viewings", "overdue_calls", "no_next_step", "unassigned"]) {
    const insight = sa.items.find((x) => x.id === id);
    expect(insight).toBeTruthy();
    const qs = new URLSearchParams(insight.action.params).toString();
    const list = await call("admin", "get", `/leads?${qs}`);
    expect(list.status).toBe(200);
    expect(list.body.total).toBe(insight.count);
  }
});

test("solo workspace never emits team/unassigned/quiet-broker insights but surfaces personal risks", async () => {
  const admin = await row("admin");
  const l = (await Leads.captureLead(h.pool, admin, { phones: "01077770010", name: "Solo Client" })).lead;
  await h.query("UPDATE leads SET assigned_broker_id = $2, created_at = now() - interval '2 hours', follow_up_status = NULL WHERE id = $1", [l.id, admin.id]);
  const soloActor = { ...admin, workspace: { mode: "solo", tier: "solo", members: 1 } };
  const sa = await SmartAttention.build(h.pool, soloActor, { now: new Date() });
  const ids = sa.items.map((x) => x.id);
  expect(sa.scope).toBe("me");
  expect(ids).toContain("no_next_step");
  expect(ids).not.toContain("waiting_over_1h");
  expect(ids).not.toContain("unassigned");
  expect(ids).not.toContain("quiet_brokers");
});

test("target pace warning respects minimum elapsed days and emits positive insight at >= 80%", async () => {
  const admin = await row("admin");
  await h.query("UPDATE brokers SET target_deals = 10 WHERE id = $1", [admin.id]);

  // Day 2 of month: too early for shortfall warning.
  const early = await SmartAttention.build(h.pool, admin, { now: new Date("2026-12-02T10:00:00Z") });
  expect(early.items.find((x) => x.id === "target_behind")).toBeUndefined();

  // Day 20 of month with 0/10 deals: behind pace warning fires.
  const late = await SmartAttention.build(h.pool, admin, { now: new Date("2026-12-20T10:00:00Z") });
  expect(late.items.find((x) => x.id === "target_behind")).toBeTruthy();

  // Positive insight when achieved >= 80% (e.g. target = 1, 1 counted deal).
  await h.query("UPDATE brokers SET target_deals = 1 WHERE id = $1", [admin.id]);
  const Deals = require("../../services/deals");
  await h.insertListing({ code: "SA-1", broker_id: admin.id });
  const l = (await Leads.captureLead(h.pool, admin, { phones: "01077770020", name: "Win Client" })).lead;
  const created = await Deals.createDeal(h.pool, admin, { leadKey: l.ref, unitCode: "SA-1", price: 1000000, mode: "pct", pct: 2, closingBrokerId: admin.id });
  expect(created.ok).toBe(true);
  await h.query("UPDATE deals SET status = 'paid', signed_at = '2026-12-10T10:00:00Z', collected_at = '2026-12-10T10:00:00Z' WHERE id = $1", [created.deal.id]);
  const won = await SmartAttention.build(h.pool, admin, { now: new Date("2026-12-20T10:00:00Z") });
  expect(won.items.find((x) => x.id === "target_ahead")).toBeTruthy();
  expect(won.items.find((x) => x.id === "target_behind")).toBeUndefined();
});

test("manager broker/team filters keep exact Smart Attention count parity and reject foreign IDs", async () => {
  const broker = await row("broker");
  const colleague = await row("colleague");
  const l1 = (await Leads.captureLead(h.pool, broker, { phones: "01077770031", name: "Broker Late" })).lead;
  const l2 = (await Leads.captureLead(h.pool, colleague, { phones: "01077770032", name: "Colleague Late" })).lead;
  await h.query("UPDATE leads SET follow_up_kind = 'call', follow_up_status = 'open', next_follow_up_at = now() - interval '2 hours' WHERE id IN ($1, $2)", [l1.id, l2.id]);
  await h.query("UPDATE brokers SET role = 'team_lead' WHERE id = $1", [colleague.id]);
  await h.query("UPDATE brokers SET team_lead_id = $1 WHERE id = $2", [colleague.id, broker.id]);

  // Broker scope sees ONLY broker's 1 overdue call, not colleague's.
  const bRes = await call("admin", "get", `/attention?broker=${broker.id}`);
  expect(bRes.status).toBe(200);
  const bOverdue = bRes.body.items.find((x) => x.id === "overdue_calls");
  expect(bOverdue.count).toBe(1);
  expect(bOverdue.action.params).toMatchObject({ tab: "overdue_calls", broker: broker.id });

  // Team scope sees BOTH team lead + member (2 overdue calls) and scopes stale_units params.
  const tRes = await call("admin", "get", `/attention?team=${colleague.id}`);
  expect(tRes.status).toBe(200);
  const tOverdue = tRes.body.items.find((x) => x.id === "overdue_calls");
  expect(tOverdue.count).toBe(2);
  expect(tOverdue.action.params).toMatchObject({ tab: "overdue_calls", team: colleague.id });

  // Foreign broker ID is ignored safely (falls back to agency scope, never leaks rival data).
  const fRes = await call("admin", "get", `/attention?broker=${h.BROKERS.rival.id}`);
  expect(fRes.status).toBe(200);
  expect(fRes.body.scope).toBe("agency");
});

test("broker bottleneck detects concentration >= 60% with exact drill-down parity", async () => {
  const broker = await row("broker");
  const colleague = await row("colleague");
  for (let i = 1; i <= 4; i++) {
    const l = (await Leads.captureLead(h.pool, broker, { phones: `0108888000${i}`, name: `B${i}` })).lead;
    await h.query("UPDATE leads SET follow_up_status = NULL WHERE id = $1", [l.id]);
  }
  const c = (await Leads.captureLead(h.pool, colleague, { phones: "01088880009", name: "C1" })).lead;
  await h.query("UPDATE leads SET follow_up_status = NULL WHERE id = $1", [c.id]);

  const res = await call("admin", "get", "/attention");
  expect(res.status).toBe(200);
  const bottleneck = res.body.items.find((x) => x.id === "broker_bottleneck");
  expect(bottleneck).toBeTruthy();
  expect(bottleneck.count).toBe(4);
  expect(bottleneck.action.params).toMatchObject({ tab: "no_next_step", broker: broker.id });

  const qs = new URLSearchParams(bottleneck.action.params).toString();
  const list = await call("admin", "get", `/leads?${qs}`);
  expect(list.body.total).toBe(4);
});

test("response time trend requires >= 10 observations per period before alerting", async () => {
  const broker = await row("broker");
  const now = new Date("2026-12-21T10:00:00Z");
  // Seed only 5 leads per period -> must NOT alert.
  for (let i = 0; i < 5; i++) {
    const p = (await Leads.captureLead(h.pool, broker, { phones: `0109911000${i}`, name: `P${i}` })).lead;
    await h.query("UPDATE leads SET created_at = $2::timestamptz, last_contact_at = $2::timestamptz + interval '10 minutes' WHERE id = $1", [p.id, "2026-12-01T10:00:00Z"]);
    const c = (await Leads.captureLead(h.pool, broker, { phones: `0109922000${i}`, name: `C${i}` })).lead;
    await h.query("UPDATE leads SET created_at = $2::timestamptz, last_contact_at = $2::timestamptz + interval '60 minutes' WHERE id = $1", [c.id, "2026-12-15T10:00:00Z"]);
  }
  const small = await SmartAttention.build(h.pool, await row("admin"), { now });
  expect(small.items.find((x) => x.id === "response_slower")).toBeUndefined();

  // Top up to 10 leads per period -> now alert fires.
  for (let i = 5; i < 10; i++) {
    const p = (await Leads.captureLead(h.pool, broker, { phones: `0109911000${i}`, name: `P${i}` })).lead;
    await h.query("UPDATE leads SET created_at = $2::timestamptz, last_contact_at = $2::timestamptz + interval '10 minutes' WHERE id = $1", [p.id, "2026-12-01T10:00:00Z"]);
    const c = (await Leads.captureLead(h.pool, broker, { phones: `0109922000${i}`, name: `C${i}` })).lead;
    await h.query("UPDATE leads SET created_at = $2::timestamptz, last_contact_at = $2::timestamptz + interval '60 minutes' WHERE id = $1", [c.id, "2026-12-15T10:00:00Z"]);
  }
  const enough = await SmartAttention.build(h.pool, await row("admin"), { now });
  expect(enough.items.find((x) => x.id === "response_slower")).toBeTruthy();
});

test("dashboard returns cohort conversion summary matching won/total leads in window", async () => {
  const broker = await row("broker");
  const w1 = (await Leads.captureLead(h.pool, broker, { phones: "01066660001", name: "Won 1" })).lead;
  await Leads.captureLead(h.pool, broker, { phones: "01066660002", name: "Open 1" });
  await h.query("UPDATE leads SET stage = 'won' WHERE id = $1", [w1.id]);

  const res = await call("admin", "get", "/dashboard?days=30");
  expect(res.status).toBe(200);
  expect(res.body.conversion).toEqual({ total: 2, won: 1, rate: 50 });
});
