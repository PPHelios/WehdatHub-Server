// tests/api/teamDepartures.test.js — When someone leaves (plans/TEAM_DEPARTURE_PLAN.md): only the owner controls managers, a
// suspension releases open leads in one step, restore brings back only what nobody took, only unused invitations are deleted,
// a returning number starts with no old access, and leads nobody holds still remind someone.
"use strict";

jest.mock("../../lib/whatsapp", () => require("../harness/fake-whatsapp"));
jest.mock("../../lib/ai", () => require("../harness/fake-ai"));
jest.mock("../../lib/supabase", () => require("../harness/fake-supabase"));

const request = require("supertest");
const { createHarness, closeHarness } = require("../harness/app");
const WebAuth = require("../../lib/webAuth");
const Leads = require("../../services/leads");

jest.setTimeout(90000);

let h;
beforeEach(async () => {
  h = await createHarness();
  await h.seedBroker("manager");
  await h.seedBroker("owner");
});
afterAll(() => closeHarness());

const api = () => request(h.app.app);
const B = () => h.BROKERS;
async function as(who) {
  const b = B()[who];
  const code = await WebAuth.issueLoginCode(h.pool, { id: b.id, agency_id: b.agency_id });
  const t = (await api().post("/api/v1/auth/code/verify").send({ phone: b.phone, code })).body.token;
  return { Authorization: `Bearer ${t}` };
}
const row = async (id) => (await h.pool.query("SELECT * FROM brokers WHERE id = $1", [id])).rows[0];
const leadOf = async (id) => (await h.pool.query("SELECT * FROM leads WHERE id = $1", [id])).rows[0];
const capture = async (who, phones) => (await Leads.captureLead(h.pool, await row(B()[who].id), { phones, name: "Client" })).lead;

test("a manager cannot suspend, restore, re-link or delete a manager or the owner; the owner can suspend a manager", async () => {
  await h.pool.query("UPDATE brokers SET role = 'manager' WHERE id = $1", [B().colleague.id]);
  const manager = await as("manager");
  for (const target of [B().colleague.id, B().owner.id]) {
    expect((await api().post(`/api/v1/team/${target}/deactivate`).set(manager).send({})).status).toBe(403);
    expect((await api().post(`/api/v1/team/${target}/link`).set(manager).send({})).status).toBe(403);
  }
  // A legacy admin is not the owner either.
  expect((await api().post(`/api/v1/team/${B().colleague.id}/deactivate`).set(await as("admin")).send({})).status).toBe(403);
  const owner = await as("owner");
  expect((await api().post(`/api/v1/team/${B().colleague.id}/deactivate`).set(owner).send({})).status).toBe(200);
  for (const path of ["reactivate", "undo-deactivate", "delete"]) {
    expect((await api().post(`/api/v1/team/${B().colleague.id}/${path}`).set(manager).send({})).status).toBe(403);
  }
  // Nobody suspends the owner, the CLI included.
  const Brokers = require("../../services/brokers");
  expect(await Brokers.deactivateBroker(h.pool, { agencyId: B().owner.agency_id, brokerId: B().owner.id })).toEqual({ error: "owner" });
  // The team list says which members this viewer may act on.
  const team = await require("../../services/team").listTeam(h.pool, await row(B().manager.id));
  expect(team.find((m) => m.id === B().owner.id).canManage).toBe(false);
  expect(team.find((m) => m.id === B().broker.id).canManage).toBe(true);
  // A manager's own target stays theirs; another manager's is the owner's.
  const Targets = require("../../services/targets");
  expect((await Targets.setTarget(h.pool, await row(B().manager.id), B().manager.id, { deals: 3 })).ok).toBe(true);
  await h.pool.query("UPDATE brokers SET is_active = true WHERE id = $1", [B().colleague.id]);
  expect(await Targets.setTarget(h.pool, await row(B().manager.id), B().colleague.id, { deals: 3 })).toEqual({ error: "rank" });
});

test("suspension releases open leads only and says how many; restore brings back only leads nobody has taken since", async () => {
  const open = await capture("colleague", "01012345671");
  const taken = await capture("colleague", "01012345672");
  const closed = await capture("colleague", "01012345673");
  const member = await row(B().colleague.id);
  await Leads.setStage(h.pool, member, closed.id, { stage: "won" });
  const manager = await as("manager");
  const r = await api().post(`/api/v1/team/${B().colleague.id}/deactivate`).set(manager).send({});
  expect(r.body).toEqual({ ok: true, released: 2 });
  expect((await leadOf(open.id)).assigned_broker_id).toBeNull();
  expect((await leadOf(closed.id)).assigned_broker_id).toBe(B().colleague.id);
  await Leads.assignLead(h.pool, await row(B().manager.id), taken.id, B().broker.id);
  const undo = await api().post(`/api/v1/team/${B().colleague.id}/undo-deactivate`).set(manager).send({});
  expect(undo.body).toEqual({ ok: true, restored: 1 });
  expect((await leadOf(open.id)).assigned_broker_id).toBe(B().colleague.id);
  expect((await leadOf(taken.id)).assigned_broker_id).toBe(B().broker.id);
  // A second, empty suspension cannot bring back the first batch.
  await api().post(`/api/v1/team/${B().colleague.id}/deactivate`).set(manager).send({});
  await Leads.assignLead(h.pool, await row(B().manager.id), open.id, null);
  await h.pool.query("UPDATE brokers SET deactivated_at = now() + interval '1 minute' WHERE id = $1", [B().colleague.id]);
  expect((await api().post(`/api/v1/team/${B().colleague.id}/undo-deactivate`).set(manager).send({})).body.restored).toBe(0);
});

test("a suspended broker cannot be given a lead, and a closed lead they held is free again once it reopens", async () => {
  const closed = await capture("colleague", "01012345674");
  await Leads.setStage(h.pool, await row(B().colleague.id), closed.id, { stage: "lost", lostReason: "price" });
  await api().post(`/api/v1/team/${B().colleague.id}/deactivate`).set(await as("manager")).send({});
  const manager = await row(B().manager.id);
  expect(await Leads.assignLead(h.pool, manager, closed.id, B().colleague.id)).toEqual({ error: "assignee" });
  const r = await Leads.setStage(h.pool, manager, closed.id, { stage: "interested" });
  expect(r.ok).toBe(true);
  expect(r.lead.assigned_broker_id).toBeNull();
});

test("only an invitation nobody used is deleted; a used account stays suspended", async () => {
  const manager = await as("manager");
  const fresh = await api().post("/api/v1/team/invite").set(manager).send({ name: "New", phone: "01098765432", role: "broker" });
  expect(fresh.status).toBe(200);
  await api().post(`/api/v1/team/${fresh.body.broker.id}/deactivate`).set(manager).send({});
  expect((await api().post(`/api/v1/team/${fresh.body.broker.id}/delete`).set(manager).send({})).status).toBe(200);
  await capture("colleague", "01012345675");
  await api().post(`/api/v1/team/${B().colleague.id}/deactivate`).set(manager).send({});
  const used = await api().post(`/api/v1/team/${B().colleague.id}/delete`).set(manager).send({});
  expect(used.status).toBe(409);
  expect(used.body.error).toBe("has_records");
  expect(await row(B().colleague.id)).toBeTruthy();
});

test("a returning number asks whether it is the same person; yes brings them back with no old access, no starts someone new", async () => {
  const manager = await as("manager");
  await h.tgLink("colleague");
  await h.pool.query("UPDATE brokers SET can_record_money = true WHERE id = $1", [B().colleague.id]);
  await api().post(`/api/v1/team/${B().colleague.id}/deactivate`).set(manager).send({});
  const ask = await api().post("/api/v1/team/invite").set(manager).send({ name: "Back", phone: B().colleague.phone, role: "data_entry" });
  expect(ask.status).toBe(409);
  expect(ask.body).toMatchObject({ error: "former_member", name: "Broker Two" });
  expect(ask.body.message).toMatch(/restore them from the suspended list|رجّعه من قايمة الموقوفين/);
  const yes = await api().post("/api/v1/team/invite").set(manager).send({ name: "Back", phone: B().colleague.phone, role: "data_entry", samePerson: true });
  expect(yes.status).toBe(200);
  expect(yes.body.broker.id).toBe(B().colleague.id);
  const back = await row(B().colleague.id);
  expect(back).toMatchObject({ is_active: true, role: "data_entry", can_record_money: false, telegram_chat_id: null, team_lead_id: null });

  await api().post(`/api/v1/team/${B().colleague.id}/deactivate`).set(manager).send({});
  const no = await api().post("/api/v1/team/invite").set(manager).send({ name: "Someone Else", phone: B().colleague.phone, role: "broker", samePerson: false });
  expect(no.status).toBe(200);
  expect(no.body.broker.id).not.toBe(B().colleague.id);
  const old = await row(B().colleague.id);
  expect(old.phone_number).toBeNull();
  expect(old.former_phone).toBe(B().colleague.phone);
  expect(old.name).toBe("Back");
  const restore = await api().post(`/api/v1/team/${B().colleague.id}/reactivate`).set(manager).send({});
  expect(restore.status).toBe(409);
  expect(restore.body.error).toBe("number_moved");
});

test("another agency can invite someone who left; an active member's number needs their consent", async () => {
  const Team = require("../../services/team");
  const rivalOwner = { id: B().rival.id, agency_id: B().rival.agency_id, role: "owner", name: "Rival" };
  await h.pool.query("UPDATE brokers SET role = 'owner' WHERE id = $1", [B().rival.id]);
  expect((await Team.invite(h.pool, rivalOwner, { name: "Two", phone: B().colleague.phone, role: "broker" })).pending).toBe(true);
  expect((await row(B().colleague.id)).phone_number).toBe(B().colleague.phone);
  await api().post(`/api/v1/team/${B().colleague.id}/deactivate`).set(await as("manager")).send({});
  const r = await Team.invite(h.pool, rivalOwner, { name: "Two", phone: B().colleague.phone, role: "broker" });
  expect(r.ok).toBe(true);
  expect(r.created).toBe(true);
  expect((await row(B().colleague.id)).phone_number).toBeNull();
});

test("a promoted team lead or manager leaves their own team", async () => {
  const Team = require("../../services/team");
  const owner = await row(B().owner.id);
  await Team.setTeamLeadRole(h.pool, owner, B().broker.id, true);
  await Team.setTeam(h.pool, owner, B().colleague.id, B().broker.id);
  await Team.changeRole(h.pool, owner, B().colleague.id, "manager");
  expect((await row(B().colleague.id)).team_lead_id).toBeNull();
  const open = (await h.pool.query("SELECT count(*)::int AS n FROM broker_team_history WHERE broker_id = $1 AND to_at IS NULL", [B().colleague.id])).rows[0].n;
  expect(open).toBe(0);
});

test("a lone owner takes any open lead nobody holds, in either team style", async () => {
  const lead = await capture("colleague", "01012345676");
  for (const who of ["broker", "colleague", "admin", "manager"]) await h.pool.query("UPDATE brokers SET is_active = false WHERE id = $1", [B()[who].id]);
  await h.pool.query("UPDATE leads SET assigned_broker_id = NULL WHERE id = $1", [lead.id]);
  require("../../lib/workspace").forget(B().owner.agency_id);
  const owner = { ...(await row(B().owner.id)), workspace: await require("../../lib/workspace").stateOf(h.pool, B().owner.agency_id, { role: "owner" }) };
  expect(require("../../lib/authz").canClaimLead(owner, { ...lead, assigned_broker_id: null, is_private: true })).toBe(true);
  const r = await Leads.claimLead(h.pool, await row(B().owner.id), lead.id);
  expect(r.ok).toBe(true);
  expect(r.lead.assigned_broker_id).toBe(B().owner.id);
});

test("a booked call on a lead nobody holds reminds the managers and the owner, and stops once someone holds it", async () => {
  const Reminders = require("../../services/followUpReminders");
  const lead = await capture("colleague", "01012345677");
  const at = new Date(Date.now() + 3 * 3600 * 1000);
  await Leads.setFollowUp(h.pool, await row(B().colleague.id), lead.id, { at });
  await api().post(`/api/v1/team/${B().colleague.id}/deactivate`).set(await as("manager")).send({});
  await Reminders.remindDue(h.pool, { now: new Date(at.getTime() - 60 * 60000) });
  const told = (await h.pool.query("SELECT broker_id, body FROM notifications WHERE dedupe_key LIKE 'fu:%'")).rows;
  expect(told.map((n) => n.broker_id).sort()).toEqual([B().admin.id, B().manager.id, B().owner.id].sort());
  expect(told[0].body).toMatch(/Nobody holds|محدش ماسك/);
});

test("the client's showing page never shows a broker who left: it shows the agency and its phone", async () => {
  const Viewings = require("../../services/viewings");
  const lead = await capture("colleague", "01012345678");
  const token = "t".repeat(24);
  const hash = require("crypto").createHash("sha256").update(token).digest("hex");
  await h.pool.query(
    "INSERT INTO viewings (agency_id, lead_id, broker_id, starts_at, status, token_hash) VALUES ($1, $2, $3, now() + interval '1 day', 'proposed', $4)",
    [B().colleague.agency_id, lead.id, B().colleague.id, hash]
  );
  await api().post(`/api/v1/team/${B().colleague.id}/deactivate`).set(await as("manager")).send({});
  const v = await Viewings.byToken(h.pool, token);
  expect(v.broker_name).toBeNull();
  expect(v.broker_phone).toBe("0221111111");
});

test("undoing a close brings back the showing it cancelled; undoing a replaced showing brings back the old one", async () => {
  const Viewings = require("../../services/viewings");
  const lead = await capture("broker", "01012345679");
  const me = await row(B().broker.id);
  const at = new Date(Date.now() + 2 * 86400000);
  const first = await Viewings.schedule(h.pool, me, lead.id, { at });
  expect(first.ok).toBe(true);
  const closed = await Leads.setStage(h.pool, me, lead.id, { stage: "lost", lostReason: "price" });
  expect((await h.pool.query("SELECT status FROM viewings WHERE id = $1", [first.viewing.id])).rows[0].status).toBe("cancelled");
  expect((await Leads.undo(h.pool, me, closed.eventId)).ok).toBe(true);
  expect((await h.pool.query("SELECT status FROM viewings WHERE id = $1", [first.viewing.id])).rows[0].status).toBe("proposed");

  const second = await Viewings.schedule(h.pool, me, lead.id, { at: new Date(at.getTime() + 3600000) });
  const setEvent = (await h.pool.query("SELECT id FROM lead_events WHERE lead_id = $1 AND kind = 'follow_up_set' ORDER BY id DESC LIMIT 1", [lead.id])).rows[0].id;
  expect((await Leads.undo(h.pool, me, setEvent)).ok).toBe(true);
  const statuses = Object.fromEntries((await h.pool.query("SELECT id, status FROM viewings WHERE lead_id = $1", [lead.id])).rows.map((r) => [r.id, r.status]));
  expect(statuses[first.viewing.id]).toBe("proposed");
  expect(statuses[second.viewing.id]).toBe("cancelled");
});
