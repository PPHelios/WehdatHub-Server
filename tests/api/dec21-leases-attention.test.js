// tests/api/dec21-leases-attention.test.js — Fix plan 21 December: items 1.3, 4.1–4.3, 4.5, 4.6, 4.7 (params), 4.8, 4.9.
"use strict";

jest.mock("../../lib/whatsapp", () => require("../harness/fake-whatsapp"));
jest.mock("../../lib/ai", () => require("../harness/fake-ai"));
jest.mock("../../lib/supabase", () => require("../harness/fake-supabase"));

const request = require("supertest");
const { createHarness, closeHarness } = require("../harness/app");
const { signIn } = require("../harness/web");
const WebAuth = require("../../lib/webAuth");
const Leads = require("../../services/leads");
const Leases = require("../../services/leases");
const SmartAttention = require("../../services/smartAttention");

jest.setTimeout(90000);

let h;
beforeEach(async () => { h = await createHarness(); });
afterAll(() => closeHarness());

const row = async (who) => (await h.query("SELECT * FROM brokers WHERE id = $1", [h.BROKERS[who].id]))[0];
const insight = (sa, id) => sa.items.find((x) => x.id === id);
async function apiAs(who) {
  await h.seedBroker(who);
  const b = h.BROKERS[who];
  const code = await WebAuth.issueLoginCode(h.pool, { id: b.id, agency_id: b.agency_id });
  const { body } = await request(h.app.app).post("/api/v1/auth/code/verify").send({ phone: b.phone, code });
  return (path) => request(h.app.app).get(`/api/v1/${path}`).set({ Authorization: `Bearer ${body.token}` });
}
async function webAs(who) {
  await h.seedBroker(who);
  return (await signIn(h, who)).agent;
}
async function lease(code, brokerId, { priv = false } = {}) {
  await h.insertListing({ code, listing_type: "rent", broker_id: h.BROKERS.broker.id });
  if (priv) await h.query("UPDATE listings SET is_private = true WHERE code = $1 AND agency_id = $2", [code, h.AGENCY_A]);
  await h.query(`INSERT INTO leases (agency_id, listing_id, broker_id, start_date, months, tenant_phone)
    SELECT agency_id, id, $3, CURRENT_DATE - 300, 12, '+201005556667' FROM listings WHERE code = $1 AND agency_id = $2`, [code, h.AGENCY_A, brokerId]);
}

test("1.3 every insight link opens, target ones with their period", async () => {
  const admin = await row("admin");
  await h.query("UPDATE brokers SET target_deals = 10 WHERE id = $1", [admin.id]);
  await lease("LINK-1", h.BROKERS.broker.id);
  await h.insertListing({ code: "STALE-1", broker_id: h.BROKERS.broker.id });
  await h.query("UPDATE listings SET confirmed_at = now() - interval '40 days' WHERE code = 'STALE-1'");
  const sa = await SmartAttention.build(h.pool, admin, { now: new Date("2026-12-20T10:00:00Z") });
  const target = insight(sa, "target_behind");
  expect(target.action.params).toMatchObject({ closedOnly: true, to: "2026-12-20T10:00:00.000Z" });
  expect(target.action.params.from).toBeTruthy();
  const web = await webAs("admin");
  for (const item of sa.items) expect([item.id, (await web.get(item.action.href)).status]).toEqual([item.id, 200]);
});

test("4.1 sharing is equal and reports the private leases that stayed", async () => {
  await h.seedBroker("colleague");
  await h.seedBroker("broker");
  await h.seedBroker("owner");
  const owner = await row("owner");
  const ids = [h.BROKERS.broker.id, h.BROKERS.colleague.id, h.BROKERS.admin.id];
  await h.query("UPDATE brokers SET role = 'broker' WHERE id = ANY($1::uuid[])", [ids]);
  await h.query("UPDATE brokers SET is_active = false WHERE agency_id = $1 AND role = 'broker' AND NOT (id = ANY($2::uuid[]))", [h.AGENCY_A, ids]);
  const codes = Array.from({ length: 10 }, (_, i) => `EQ-${i}`);
  for (const c of codes) await lease(c, ids[0]);
  await Leases.assign(h.pool, owner, { codes, distribute: true });
  const counts = await h.query("SELECT count(*)::int AS n FROM leases WHERE agency_id = $1 GROUP BY broker_id ORDER BY n DESC", [h.AGENCY_A]);
  expect(counts.map((r) => r.n)).toEqual([4, 3, 3]);

  await h.query("DELETE FROM leases WHERE agency_id = $1", [h.AGENCY_A]);
  const mixed = Array.from({ length: 7 }, (_, i) => `MX-${i}`);
  for (const [i, c] of mixed.entries()) await lease(c, null, { priv: i < 2 });
  // Inside the owner's view, as a request is: a job never sees private units.
  expect(await require("../../lib/visibility").run(owner, () => Leases.assign(h.pool, owner, { codes: mixed, distribute: true }))).toEqual({ assigned: 5, kept: 2 });
  const web = await webAs("owner");
  expect((await web.get("/app/leases?kept=2")).text).toContain("data-lease-kept");
});

test("4.2 reopening a lease costs one phone view per person", async () => {
  await lease("ONCE-1", h.BROKERS.broker.id);
  await h.query("UPDATE listings SET details = coalesce(details, '{}'::jsonb) || '{\"owner_name\":\"Owner\",\"owner_phone\":\"01005550001\"}'::jsonb WHERE code = 'ONCE-1'");
  await h.query("UPDATE brokers SET role = 'data_entry' WHERE id = $1", [h.BROKERS.broker.id]);
  const actor = await row("broker");
  const listing = (await h.query("SELECT * FROM listings WHERE code = 'ONCE-1'"))[0];
  for (let i = 0; i < 3; i++) {
    const out = await Leases.contacts(h.pool, actor, listing, await Leases.forListing(h.pool, listing));
    expect(out.tenant && out.owner).toBeTruthy();
  }
  const [{ hits }] = await h.query("SELECT sum(hits)::int AS hits FROM web_rate_limits WHERE bucket = $1", [`owner_phones:broker:${actor.id}`]);
  expect(hits).toBe(2);
});

test("4.3 a filtered dashboard does not show the manager's own target", async () => {
  await h.seedBroker("broker");
  const admin = await row("admin");
  await h.query("UPDATE brokers SET target_deals = 10 WHERE id = $1", [admin.id]);
  const now = new Date("2026-12-20T10:00:00Z");
  expect(insight(await SmartAttention.build(h.pool, admin, { now }), "target_behind")).toBeTruthy();
  expect(insight(await SmartAttention.build(h.pool, admin, { now, brokerId: h.BROKERS.broker.id }), "target_behind")).toBeUndefined();
});

test("4.5 the bottleneck share counts every broker, not the top five", async () => {
  const admin = await row("admin");
  await h.seedBroker("broker");
  const add = async (brokerId, n) => h.query(
    `INSERT INTO leads (agency_id, ref, name, phone_e164, phones, assigned_broker_id, lawful_basis) VALUES ($1, $2, 'L', $4, ARRAY[$4::text], $3, 'client_request')`, [h.AGENCY_A, n, brokerId, `+2010000${n}0`]);
  let ref = 500;
  for (let i = 0; i < 9; i++) await add(h.BROKERS.broker.id, ref++);
  for (let i = 0; i < 11; i++) {
    const [b] = await h.query(`INSERT INTO brokers (agency_id, name, role, phone_number) VALUES ($1, $2, 'broker', $3) RETURNING id`, [h.AGENCY_A, `B${i}`, `2010000009${String(i).padStart(2, "0")}`]);
    await add(b.id, ref++);
  }
  expect(insight(await SmartAttention.build(h.pool, admin), "broker_bottleneck")).toBeUndefined();
});

test("4.6 and 4.7: with a broker filter the insight, card and list agree; app params carry the scope", async () => {
  await h.seedBroker("broker");
  await h.seedBroker("colleague");
  await lease("F-1", h.BROKERS.broker.id);
  await lease("F-2", h.BROKERS.colleague.id);
  await h.insertListing({ code: "STALE-2", broker_id: h.BROKERS.broker.id });
  await h.query("UPDATE listings SET confirmed_at = now() - interval '40 days' WHERE code = 'STALE-2'");
  const scope = { brokerId: h.BROKERS.broker.id };
  const sa = await SmartAttention.build(h.pool, await row("admin"), scope);
  const ends = insight(sa, "leases_ending");
  expect(ends.count).toBe(1);
  expect(ends.action.params).toEqual({ soon: true, broker: scope.brokerId });
  expect(insight(sa, "stale_units").action.params).toEqual({ dashboard: "review", broker: scope.brokerId, old: true });

  const web = await webAs("admin");
  const page = (await web.get(ends.action.href)).text;
  expect(page).toContain('data-lease-end="F-1"');
  expect(page).not.toContain('data-lease-end="F-2"');
  const admin = await apiAs("admin");
  expect((await admin(`leases?soon=1&broker=${scope.brokerId}`)).body.items.map((r) => r.code)).toEqual(["F-1"]);
  expect((await admin(`leases?soon=1&team=${h.BROKERS.colleague.id}`)).body.items.map((r) => r.code)).toEqual(["F-2"]);
  expect((await admin("leases?broker=x")).status).toBe(400);
  const broker = await apiAs("broker");
  expect((await broker(`leases?broker=${h.BROKERS.colleague.id}`)).body.items.map((r) => r.code)).toEqual(["F-1"]);
});

test("4.8 the unused attention endpoint is gone", async () => {
  const admin = await apiAs("admin");
  expect((await admin("attention")).status).toBe(404);
});

test("4.9 a solo broker's response-time insight has no link and still renders", async () => {
  const admin = await row("admin");
  for (let i = 0; i < 20; i++) {
    const l = (await Leads.captureLead(h.pool, admin, { phones: `010991100${String(i).padStart(2, "0")}`, name: `R${i}` })).lead;
    await h.query("UPDATE leads SET assigned_broker_id = $3, created_at = $2::timestamptz, last_contact_at = $2::timestamptz + ($4 || ' minutes')::interval WHERE id = $1",
      [l.id, i < 10 ? "2026-12-01T10:00:00Z" : "2026-12-15T10:00:00Z", admin.id, i < 10 ? "10" : "60"]);
  }
  const soloActor = { ...admin, workspace: { mode: "solo", tier: "solo", members: 1 } };
  const item = insight(await SmartAttention.build(h.pool, soloActor, { now: new Date("2026-12-21T10:00:00Z") }), "response_slower");
  expect(item.action).toEqual({ href: null, screen: null, params: {} });
  const html = String(require("../../web/views/smartAttention").smartAttentionCard({ items: [item], top: [item] }, "ar"));
  expect(html).toContain('data-smart-insight="response_slower"');
  expect(html).not.toContain("<a ");
});
