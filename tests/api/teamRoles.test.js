// tests/api/teamRoles.test.js — The app's team roles match the website: the owner moves people between broker, manager
// and data entry; a manager makes a broker a team lead (or takes it back) and puts brokers in a team. Same services
// (services/team.js), so the same refusals.
"use strict";

jest.mock("../../lib/whatsapp", () => require("../harness/fake-whatsapp"));
jest.mock("../../lib/ai", () => require("../harness/fake-ai"));
jest.mock("../../lib/supabase", () => require("../harness/fake-supabase"));

const request = require("supertest");
const { createHarness, closeHarness } = require("../harness/app");
const WebAuth = require("../../lib/webAuth");

jest.setTimeout(90000);

let h;
beforeEach(async () => {
  h = await createHarness();
  await h.seedBroker("manager");
  await h.seedBroker("owner");
});
afterAll(() => closeHarness());

const api = () => request(h.app.app);
async function as(who) {
  const b = h.BROKERS[who];
  const code = await WebAuth.issueLoginCode(h.pool, { id: b.id, agency_id: b.agency_id });
  const t = (await api().post("/api/v1/auth/code/verify").send({ phone: b.phone, code })).body.token;
  return { Authorization: `Bearer ${t}` };
}
const roleOf = async (id) => (await h.pool.query("SELECT role, team_lead_id FROM brokers WHERE id = $1", [id])).rows[0];
const B = () => h.BROKERS;

test("the owner moves a broker to data entry and back", async () => {
  const owner = await as("owner");
  expect((await api().post(`/api/v1/team/${B().colleague.id}/role`).set(owner).send({ role: "data_entry" })).status).toBe(200);
  expect((await roleOf(B().colleague.id)).role).toBe("data_entry");
  expect((await api().post(`/api/v1/team/${B().colleague.id}/role`).set(owner).send({ role: "broker" })).status).toBe(200);
  expect((await roleOf(B().colleague.id)).role).toBe("broker");
});

test("a manager makes a broker a team lead, puts another broker in the team, then takes the role back", async () => {
  const manager = await as("manager");
  const on = await api().post(`/api/v1/team/${B().colleague.id}/team-role`).set(manager).send({ on: true });
  expect(on.status).toBe(200);
  expect(on.body).toMatchObject({ ok: true, to: "team_lead" });
  expect((await api().post(`/api/v1/team/${B().colleague.id}/team-role`).set(manager).send({ on: true })).status).toBe(409);

  expect((await api().post(`/api/v1/team/${B().broker.id}/team`).set(manager).send({ teamLeadId: B().colleague.id })).status).toBe(200);
  expect((await roleOf(B().broker.id)).team_lead_id).toBe(B().colleague.id);
  const board = (await api().get("/api/v1/team").set(manager)).body.items;
  expect(board.find((m) => m.id === B().broker.id).teamLeadId).toBe(B().colleague.id);

  expect((await api().post(`/api/v1/team/${B().colleague.id}/team-role`).set(manager).send({ on: false })).status).toBe(200);
  expect((await roleOf(B().colleague.id)).role).toBe("broker");
  expect((await roleOf(B().broker.id)).team_lead_id).toBe(null);
});

test("a switched-off team lead's brokers show as no team, and undo brings the team back", async () => {
  const manager = await as("manager");
  await api().post(`/api/v1/team/${B().colleague.id}/team-role`).set(manager).send({ on: true });
  await api().post(`/api/v1/team/${B().broker.id}/team`).set(manager).send({ teamLeadId: B().colleague.id });
  const teamOf = async () => (await api().get("/api/v1/team").set(manager)).body.items.find((m) => m.id === B().broker.id).teamLeadId;
  await api().post(`/api/v1/team/${B().colleague.id}/deactivate`).set(manager).send({});
  expect(await teamOf()).toBe(null);
  await api().post(`/api/v1/team/${B().colleague.id}/undo-deactivate`).set(manager).send({});
  expect(await teamOf()).toBe(B().colleague.id);
});

test("brokers cannot change team roles or teams; nobody reaches another agency's people", async () => {
  const broker = await as("broker");
  expect((await api().post(`/api/v1/team/${B().colleague.id}/team-role`).set(broker).send({ on: true })).status).toBe(403);
  expect((await api().post(`/api/v1/team/${B().colleague.id}/team`).set(broker).send({ teamLeadId: null })).status).toBe(403);
  const manager = await as("manager");
  expect((await api().post(`/api/v1/team/${B().rival.id}/team-role`).set(manager).send({ on: true })).status).toBe(404);
  expect((await api().post(`/api/v1/team/${B().rival.id}/team`).set(manager).send({ teamLeadId: null })).status).toBe(404);
  expect((await api().post(`/api/v1/team/${B().broker.id}/team`).set(manager).send({ teamLeadId: B().colleague.id })).status).toBe(404);
  expect((await roleOf(B().rival.id)).role).toBe("broker");
});

test("QA round 4: deactivate then undo-deactivate gives the leads and the broker back; a broker cannot; unknown id is 404", async () => {
  const Leads = require("../../services/leads");
  const manager = await as("manager");
  const owner = (await h.pool.query("SELECT * FROM brokers WHERE id = $1", [B().colleague.id])).rows[0];
  await Leads.captureLead(h.pool, owner, { phones: "01012345678", name: "Sara" });
  expect((await api().post(`/api/v1/team/${B().colleague.id}/deactivate`).set(manager).send({})).status).toBe(200);
  expect((await h.pool.query("SELECT assigned_broker_id FROM leads")).rows[0].assigned_broker_id).toBeNull();
  const broker = await as("broker");
  expect((await api().post(`/api/v1/team/${B().colleague.id}/undo-deactivate`).set(broker).send({})).status).toBe(403);
  const undo = await api().post(`/api/v1/team/${B().colleague.id}/undo-deactivate`).set(manager).send({});
  expect(undo.body).toEqual({ ok: true, restored: 1 });
  expect((await h.pool.query("SELECT assigned_broker_id FROM leads")).rows[0].assigned_broker_id).toBe(B().colleague.id);
  expect((await roleOf(B().colleague.id)).role).toBe("broker");
  expect((await api().post(`/api/v1/team/${B().rival.id}/undo-deactivate`).set(manager).send({})).status).toBe(404);
});

test("QA phase 1: a manager cannot change another manager's team role (M3)", async () => {
  await h.pool.query("UPDATE brokers SET role = 'manager' WHERE id = $1", [B().colleague.id]);
  const manager = await as("manager");
  for (const on of [true, false]) {
    expect((await api().post(`/api/v1/team/${B().colleague.id}/team-role`).set(manager).send({ on })).status).toBe(403);
  }
  expect((await roleOf(B().colleague.id)).role).toBe("manager");
  const owner = await as("owner");
  expect((await api().post(`/api/v1/team/${B().broker.id}/team-role`).set(owner).send({ on: true })).status).toBe(200);
});

test("QA phase 1: an invite cannot demote a deactivated manager unless the owner sends it (M3)", async () => {
  await h.pool.query("UPDATE brokers SET role = 'manager', is_active = false WHERE id = $1", [B().colleague.id]);
  const manager = await as("manager");
  const r = await api().post("/api/v1/team/invite").set(manager).send({ name: "X", phone: B().colleague.phone, role: "broker" });
  expect(r.status).toBe(403);
  expect((await roleOf(B().colleague.id)).role).toBe("manager");
});

test("QA phase 1: a refused role change or delete writes no audit row (S2)", async () => {
  const count = async () => Number((await h.pool.query("SELECT count(*)::int AS n FROM audit_logs WHERE action IN ('team_role_change','team_member_delete')")).rows[0].n);
  const before = await count();
  const broker = await as("broker");
  expect((await api().post(`/api/v1/team/${B().colleague.id}/role`).set(broker).send({ role: "manager" })).status).toBe(403);
  expect((await api().post(`/api/v1/team/${B().colleague.id}/delete`).set(broker).send({})).status).toBe(403);
  const manager = await as("manager");
  expect((await api().post(`/api/v1/team/${B().colleague.id}/role`).set(manager).send({ role: "manager" })).status).toBe(403);
  expect(await count()).toBe(before);
});

test("QA phase 1 (S9, G7): a manager gets a new start link for an unlinked member; invites are limited", async () => {
  process.env.TELEGRAM_BOT_USERNAME = "Wehdat_Hub_bot";
  require("../../config").resetConfig();
  try {
    const manager = await as("manager");
    const r = await api().post(`/api/v1/team/${B().colleague.id}/link`).set(manager).send({});
    expect(r.status).toBe(200);
    expect(r.body.url).toMatch(/^https:\/\/t\.me\/Wehdat_Hub_bot\?start=/);
    expect((await api().post(`/api/v1/team/${B().colleague.id}/link`).set(await as("broker")).send({})).status).toBe(403);
    expect((await api().post(`/api/v1/team/${B().rival.id}/link`).set(manager).send({})).status).toBe(404);
    let last = 0;
    for (let i = 0; i < 31; i++) last = (await api().post("/api/v1/team/invite").set(manager).send({ name: "N", phone: "0100000" + String(1000 + i), role: "broker" })).status;
    expect(last).toBe(429);
  } finally {
    delete process.env.TELEGRAM_BOT_USERNAME;
    require("../../config").resetConfig();
  }
});

test("QA phase 1 (G11): data entry cannot read leases (tenant names and phones)", async () => {
  await h.pool.query("UPDATE brokers SET role = 'data_entry' WHERE id = $1", [B().colleague.id]);
  const de = await as("colleague");
  expect((await api().get("/api/v1/leases").set(de)).status).toBe(403);
});

test("QA phase 1 (G2): deactivating ends the member's session for good; reactivating needs a fresh sign-in", async () => {
  const member = await as("colleague");
  expect((await api().get("/api/v1/me").set(member)).status).toBe(200);
  const manager = await as("manager");
  expect((await api().post(`/api/v1/team/${B().colleague.id}/deactivate`).set(manager).send({})).status).toBe(200);
  expect((await api().get("/api/v1/me").set(member)).status).toBe(401);
  expect((await api().post(`/api/v1/team/${B().colleague.id}/reactivate`).set(manager).send({})).status).toBe(200);
  expect((await api().get("/api/v1/me").set(member)).status).toBe(401);
  expect((await api().get("/api/v1/me").set(await as("colleague"))).status).toBe(200);
  // undo-deactivate also needs a fresh sign-in
  expect((await api().post(`/api/v1/team/${B().colleague.id}/deactivate`).set(manager).send({})).status).toBe(200);
  expect((await api().post(`/api/v1/team/${B().colleague.id}/undo-deactivate`).set(manager).send({})).status).toBe(200);
  expect((await api().get("/api/v1/me").set(await as("colleague"))).status).toBe(200);
});
