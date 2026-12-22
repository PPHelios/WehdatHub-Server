// tests/api/home-insights.test.js — Home insights: bulk distribute and nudge (one digest per broker, honest counts),
// the new-leads chart counted in SQL, and a bad dashboard period that says so instead of showing every lead.
"use strict";

jest.mock("../../lib/whatsapp", () => require("../harness/fake-whatsapp"));
jest.mock("../../lib/ai", () => require("../harness/fake-ai"));
jest.mock("../../lib/supabase", () => require("../harness/fake-supabase"));

const request = require("supertest");
const { createHarness, closeHarness } = require("../harness/app");
const WebAuth = require("../../lib/webAuth");

jest.setTimeout(90000);

let h;
let tokens;
beforeEach(async () => {
  h = await createHarness();
  tokens = {};
});
afterAll(() => closeHarness());

async function token(who) {
  if (tokens[who]) return tokens[who];
  const b = h.BROKERS[who];
  const code = await WebAuth.issueLoginCode(h.pool, { id: b.id, agency_id: b.agency_id });
  tokens[who] = (await request(h.app.app).post("/api/v1/auth/code/verify").send({ phone: b.phone, code })).body.token;
  return tokens[who];
}
const call = async (who, method, path, body) => {
  const r = request(h.app.app)[method](`/api/v1${path}`).set("Authorization", `Bearer ${await token(who)}`);
  return body ? r.send(body) : r;
};
async function addLeads(n, prefix = "Lead") {
  const refs = [];
  for (let i = 0; i < n; i++) {
    const add = await call("broker", "post", "/leads", { phone1: `0101234${String(5000 + i)}`, name: `${prefix} ${i}`, kind: "buyer", lawfulBasis: "client_request" });
    expect(add.status).toBe(201);
    refs.push(add.body.lead.ref);
  }
  return refs;
}

test("distribute spreads unassigned leads evenly and sends each broker one digest, not one card per lead", async () => {
  await h.seedBroker("manager");
  const refs = await addLeads(4, "Spread");
  await h.pool.query("UPDATE leads SET assigned_broker_id = NULL WHERE agency_id = $1 AND ref = ANY($2)", [h.AGENCY_A, refs.map((r) => Number(r.slice(2)))]);

  const out = await call("manager", "post", "/leads/distribute-unassigned", {});
  expect(out.status).toBe(200);
  expect(out.body.assigned).toBe(4);
  const per = await h.pool.query("SELECT assigned_broker_id, count(*)::int AS n FROM leads WHERE agency_id = $1 AND ref = ANY($2) GROUP BY 1", [h.AGENCY_A, refs.map((r) => Number(r.slice(2)))]);
  expect(per.rows.map((r) => r.n).sort()).toEqual([2, 2]);
  const digests = await h.pool.query("SELECT broker_id FROM notifications WHERE agency_id = $1 AND kind = 'assignment'", [h.AGENCY_A]);
  expect(digests.rows).toHaveLength(2);
  expect(new Set(digests.rows.map((r) => r.broker_id)).size).toBe(2);

  // Nothing left unassigned: a second run assigns nothing.
  expect((await call("manager", "post", "/leads/distribute-unassigned", {})).body).toEqual({ assigned: 0 });

  // Back to the pool and out again: the second digest must still go out, not be dropped as a duplicate.
  await h.pool.query("UPDATE leads SET assigned_broker_id = NULL WHERE agency_id = $1 AND ref = ANY($2)", [h.AGENCY_A, refs.map((r) => Number(r.slice(2)))]);
  expect((await call("manager", "post", "/leads/distribute-unassigned", {})).body.assigned).toBe(4);
  const second = await h.pool.query("SELECT broker_id FROM notifications WHERE agency_id = $1 AND kind = 'assignment'", [h.AGENCY_A]);
  expect(second.rows).toHaveLength(4);
});

test("only managers and team leads can distribute", async () => {
  const denied = await call("broker", "post", "/leads/distribute-unassigned", {});
  expect(denied.status).toBe(403);
  expect(denied.body.error).toBe("forbidden");
});

test("nudge-overdue reports what it did, with nothing overdue", async () => {
  await h.seedBroker("manager");
  const out = await call("manager", "post", "/leads/nudge-overdue", {});
  expect(out.status).toBe(200);
  expect(out.body).toEqual({ nudged: 0, skipped: 0, totalBrokers: 0, capped: false });
});

test("Home's new-leads chart counts today, this week and this month from the database", async () => {
  await addLeads(2, "Chart");
  const home = await call("broker", "get", "/today/home");
  expect(home.status).toBe(200);
  const s = home.body.newLeadsSeries;
  expect(s.today).toMatchObject({ total: 2, labels: ["00", "04", "08", "12", "16", "20"] });
  expect(s.today.values.reduce((a, b) => a + b, 0)).toBe(2);
  expect(s.week.values).toHaveLength(7);
  expect(s.week.total).toBe(2);
  expect(s.month.values).toHaveLength(4);
  expect(s.month.total).toBe(2);
});

test("a dashboard period with a bad range says so instead of listing every lead", async () => {
  await addLeads(1, "Range");
  const bad = await call("broker", "get", "/leads?from=2026-03-10&to=2026-03-01");
  expect(bad.status).toBe(422);
  expect(bad.body.error).toBe("invalid_range");
  const good = await call("broker", "get", "/leads?days=7");
  expect(good.status).toBe(200);
  expect((await call("broker", "get", "/leads/counts?from=2026-03-10&to=2026-03-01")).status).toBe(422);
});

test("bulk nudge says when the 100-lead cap may have left brokers out", async () => {
  await h.seedBroker("manager");
  for (let i = 0; i < 100; i++) {
    const add = await call("broker", "post", "/leads", { phone1: `0102${String(1000000 + i)}`, name: `Cap ${i}`, kind: "buyer", lawfulBasis: "client_request" });
    expect(add.status).toBe(201);
  }
  await h.pool.query("UPDATE leads SET follow_up_status = 'open', next_follow_up_at = now() - interval '1 day' WHERE agency_id = $1", [h.AGENCY_A]);
  const out = await call("manager", "post", "/leads/nudge-overdue", {});
  expect(out.status).toBe(200);
  expect(out.body).toMatchObject({ nudged: 1, totalBrokers: 1, capped: true });
});

test("dashboard bounds reproduce the headline in the lead drilldown", async () => {
  await h.seedBroker("manager");
  const [included, excluded] = await addLeads(2, "Boundary");
  const from = "2026-09-01T10:30:00Z";
  const to = "2026-09-01T11:30:00Z";
  await h.query("UPDATE leads SET created_at = $3 WHERE agency_id = $1 AND ref = $2", [h.AGENCY_A, Number(included.slice(2)), from]);
  await h.query("UPDATE leads SET created_at = $3 WHERE agency_id = $1 AND ref = $2", [h.AGENCY_A, Number(excluded.slice(2)), to]);
  const report = await call("manager", "get", "/dashboard?" + new URLSearchParams({ from, to }));
  expect(report.status).toBe(200);
  expect(report.body).toMatchObject({ leads: 1, window: { from: new Date(from).toISOString(), to: new Date(to).toISOString() } });
  const list = await call("manager", "get", "/leads?" + new URLSearchParams(report.body.window));
  expect(list.body.total).toBe(report.body.leads);
  expect(list.body.items.map((lead) => lead.ref)).toEqual([included]);
});

test("Home's unassigned card points at the oldest unassigned lead", async () => {
  await h.seedBroker("manager");
  const [older, newer] = await addLeads(2, "Oldest");
  await h.pool.query("UPDATE leads SET assigned_broker_id = NULL, created_at = now() - interval '5 days' WHERE agency_id = $1 AND ref = $2", [h.AGENCY_A, Number(older.slice(2))]);
  await h.pool.query("UPDATE leads SET assigned_broker_id = NULL WHERE agency_id = $1 AND ref = $2", [h.AGENCY_A, Number(newer.slice(2))]);
  const home = await call("manager", "get", "/today/home");
  const card = home.body.tiles.urgent.find((t) => t.key === "unassigned");
  expect(card.lead.ref).toBe(older);
});

test("GET /config tells the app how many leads one distribute press moves", async () => {
  const r = await request(h.app.app).get("/api/v1/config");
  expect(r.status).toBe(200);
  expect(r.body.distributeBatch).toBe(100);
});

test("a team lead distributes unassigned leads to themselves and their team, not to the whole agency", async () => {
  await h.seedBroker("manager");
  await h.pool.query("UPDATE brokers SET role = 'team_lead' WHERE id = $1", [h.BROKERS.colleague.id]);
  await h.pool.query("UPDATE brokers SET team_lead_id = $1 WHERE id = $2", [h.BROKERS.colleague.id, h.BROKERS.broker.id]);
  await h.pool.query("UPDATE agencies SET crm_settings = crm_settings || '{\"brokers_see_all_leads\": true}'::jsonb WHERE id = $1", [h.AGENCY_A]);
  const refs = (await addLeads(2, "TL")).map((r) => Number(r.slice(2)));
  await h.pool.query("UPDATE leads SET assigned_broker_id = NULL WHERE agency_id = $1 AND ref = ANY($2)", [h.AGENCY_A, refs]);
  const out = await call("colleague", "post", "/leads/distribute-unassigned", {});
  expect(out.status).toBe(200);
  expect(out.body).toMatchObject({ assigned: 2 });
  const owners = await h.pool.query("SELECT DISTINCT assigned_broker_id FROM leads WHERE agency_id = $1 AND ref = ANY($2)", [h.AGENCY_A, refs]);
  for (const o of owners.rows) expect([h.BROKERS.colleague.id, h.BROKERS.broker.id]).toContain(o.assigned_broker_id);
});
