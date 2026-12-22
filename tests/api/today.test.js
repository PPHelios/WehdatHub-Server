// tests/api/today.test.js — The app's Today: the signed-in broker's own follow-ups, viewings, hot and new leads.
"use strict";

jest.mock("../../lib/whatsapp", () => require("../harness/fake-whatsapp"));
jest.mock("../../lib/ai", () => require("../harness/fake-ai"));
jest.mock("../../lib/supabase", () => require("../harness/fake-supabase"));

const request = require("supertest");
const { createHarness, closeHarness } = require("../harness/app");
const WebAuth = require("../../lib/webAuth");
const PlanGuard = require("../../lib/planGuard");
const Workspace = require("../../lib/workspace");
const Leads = require("../../services/leads");
const { refLabel } = require("../../domain/leadCard");

jest.setTimeout(90000);

let h;
beforeEach(async () => {
  h = await createHarness();
});
afterAll(() => closeHarness());

const row = async (who) => (await h.query("SELECT * FROM brokers WHERE id = $1", [h.BROKERS[who].id]))[0];
async function token(who) {
  const b = h.BROKERS[who];
  const code = await WebAuth.issueLoginCode(h.pool, { id: b.id, agency_id: b.agency_id });
  return (await request(h.app.app).post("/api/v1/auth/code/verify").send({ phone: b.phone, code })).body.token;
}
const get = async (who) => request(h.app.app).get("/api/v1/today").set("Authorization", `Bearer ${await token(who)}`);
const home = async (who, scope = "") => request(h.app.app).get(`/api/v1/today/home${scope ? `?scope=${scope}` : ""}`).set({ Authorization: `Bearer ${await token(who)}` });
const allTiles = (b) => [...b.tiles.urgent, ...b.tiles.rest];
// Leads with no next step and brokers quiet for 48h come from the harness's seeded people in almost every test;
// these lists check the lead queues, so they leave those two tiles out (the last test here counts them too).
const BACKGROUND = new Set(["no_next_step", "quiet_brokers"]);
const tileKeys = (b) => allTiles(b).filter((t) => !BACKGROUND.has(t.key)).map((t) => [t.key, t.count]);
const tileOf = (b, key) => allTiles(b).find((t) => t.key === key);

test("Today needs a sign-in", async () => {
  expect((await request(h.app.app).get("/api/v1/today")).status).toBe(401);
});

test("Today lists the broker's own late, viewing and call tasks and counts new leads; colleagues' leads never appear", async () => {
  await Leads.captureLead(h.pool, await row("broker"), { phones: "01012345678", name: "Sara Late" });
  await Leads.captureLead(h.pool, await row("broker"), { phones: "01112345678", name: "Omar Viewing" });
  await Leads.captureLead(h.pool, await row("broker"), { phones: "01212345678", name: "Mona New" });
  await Leads.captureLead(h.pool, await row("colleague"), { phones: "01512345678", name: "Not Mine" });
  const hour = 3600 * 1000;
  const set = (name, ms, kind) =>
    h.query("UPDATE leads SET follow_up_status = 'open', next_follow_up_at = $2, follow_up_kind = $3 WHERE name = $1", [name, new Date(Date.now() + ms).toISOString(), kind]);
  await set("Sara Late", -3 * 24 * hour, "call");
  await set("Omar Viewing", hour / 60, "viewing"); // one minute ahead, so it stays "today" in Cairo time even late in the evening
  await set("Not Mine", -3 * 24 * hour, "call");
  const res = await get("broker");
  expect(res.status).toBe(200);
  const byName = Object.fromEntries(res.body.tasks.map((t) => [t.name, t]));
  expect(byName["Sara Late"]).toMatchObject({ kind: "late", phone: "201012345678" });
  expect(byName["Sara Late"].ref).toMatch(/^L-\d{4}$/);
  expect(byName["Omar Viewing"].kind).toBe("viewing");
  expect(byName["Not Mine"]).toBeUndefined();
  expect(res.body.counts.newLeads).toBeGreaterThanOrEqual(1);
  expect(res.body.moreTasks).toBe(0);
});

test("a broker with nothing waiting gets an empty list, not an error", async () => {
  const res = await get("colleague");
  expect(res.status).toBe(200);
  expect(res.body.tasks).toEqual([]);
});

const old = (days) => new Date(Date.now() - days * 24 * 3600 * 1000).toISOString();

test("old units: only data entry sees them on today, private units stay hidden, status never changes", async () => {
  await h.insertListing({ code: "O-1", confirmed_at: old(30) });
  await h.insertListing({ code: "O-2", broker_id: h.BROKERS.colleague.id, confirmed_at: old(25) });
  await h.insertListing({ code: "O-NEW", confirmed_at: old(2) });
  await h.insertListing({ code: "O-P", confirmed_at: old(40), is_private: true });
  await h.query("UPDATE brokers SET role = 'data_entry' WHERE id = $1", [h.BROKERS.colleague.id]);
  await h.seedBroker("manager");
  expect((await get("broker")).body.cards.oldUnits).toBeNull();
  expect((await get("manager")).body.cards.oldUnits).toBeNull();
  const de = await get("colleague");
  expect(de.body.cards.oldUnits.total).toBe(2);
  expect(de.body.tasks).toEqual([]);
  expect((await h.query("SELECT status FROM listings WHERE code = 'O-1'"))[0].status).toBe("active");
});

test("data entry sees the overdue units only while the agency's unit check is on", async () => {
  await h.insertListing({ code: "O-1", confirmed_at: old(30) });
  await h.query("UPDATE brokers SET role = 'data_entry' WHERE id = $1", [h.BROKERS.colleague.id]);
  const deAuth = { Authorization: `Bearer ${await token("colleague")}` };
  const on = (await request(h.app.app).get("/api/v1/today/home").set(deAuth)).body;
  expect(on.units.total).toBe(1);
  expect(on.tiles).toEqual({ urgent: [], rest: [] });
  expect(on.missingPhotos).toBeUndefined();

  await h.query(`UPDATE agencies SET notify_policy = '{"unit_check":{"on":false}}'::jsonb WHERE id = $1`, [h.AGENCY_A]);
  const off = (await request(h.app.app).get("/api/v1/today/home").set(deAuth)).body;
  expect(off.units).toBeNull();
  expect(off.tiles).toEqual({ urgent: [], rest: [] });
  expect((await request(h.app.app).get("/api/v1/today/overdue-units").set(deAuth)).body).toEqual({ total: 0, items: [] });
  expect((await request(h.app.app).get("/api/v1/today").set(deAuth)).body.cards.oldUnits).toBeNull();
});

test("a card with nothing in it is null", async () => {
  const c = (await get("broker")).body.cards;
  expect(c).toMatchObject({ oldUnits: null, ops: null, approvals: null, commissions: null });
});

test("the units list can show just the old units the card points to", async () => {
  await h.insertListing({ code: "O-1", confirmed_at: old(30) });
  await h.insertListing({ code: "O-NEW", confirmed_at: old(2) });
  const res = await request(h.app.app).get("/api/v1/units?status=active&old=1").set("Authorization", `Bearer ${await token("broker")}`);
  expect(res.status).toBe(200);
  expect(res.body.items.map((u) => u.code)).toEqual(["O-1"]);
});

test("data entry home previews the oldest three, counts the full visible queue and refreshes after confirmation", async () => {
  await h.query("UPDATE brokers SET role = 'data_entry' WHERE id = $1", [h.BROKERS.colleague.id]);
  for (const [code, days] of [["NEW", 1], ["O-1", 25], ["O-2", 50], ["O-3", 30], ["O-4", 35]]) {
    await h.insertListing({ code, confirmed_at: old(days) });
  }
  await h.insertListing({ code: "PRIVATE", confirmed_at: old(65), is_private: true });
  const auth = { Authorization: `Bearer ${await token("colleague")}` };
  const load = (suffix) => request(h.app.app).get(`/api/v1/today/${suffix}`).set(auth);
  const brief = await load("home");
  expect(brief.status).toBe(200);
  expect(brief.body.units.total).toBe(4);
  expect(brief.body.units.items.map((u) => u.code)).toEqual(["O-2", "O-4", "O-3"]);
  const queue = await load("overdue-units?offset=1");
  expect(queue.status).toBe(200);
  expect(queue.body.items.map((u) => u.code)).toEqual(["O-4", "O-3", "O-1"]);
  await h.query("UPDATE listings SET confirmed_at = now() WHERE agency_id = $1 AND code = 'O-2'", [h.AGENCY_A]);
  const updated = await load("home");
  expect(updated.body.units.total).toBe(3);
  expect(updated.body.units.items.map((u) => u.code)).toEqual(["O-4", "O-3", "O-1"]);
});

test("the evening brief shows recorded agency deals, and personal counts for a broker", async () => {
  const Today = require("../../services/today");
  const evening = new Date("2026-11-23T18:30:00Z");
  const broker = await Today.home(h.pool, await row("broker"), evening);
  expect(broker).toMatchObject({ hour: 20, completed: 0, tomorrowViewings: 0, ops: null });
  const manager = await Today.home(h.pool, await row("admin"), evening);
  expect(manager).toMatchObject({ hour: 20, completed: 0, tomorrowViewings: 0 });
});

test("home tiles rank a broken source before Waiting > 1h, with the waiting item split by broker", async () => {
  const twoHoursAgo = new Date(Date.now() - 2 * 3600 * 1000).toISOString();
  const broker = await row("broker");
  const admin = await row("admin");
  const lead = await Leads.captureLead(h.pool, broker, { phones: "01055551111", name: "Waiting 2h" });
  await h.query("UPDATE leads SET created_at = $2 WHERE id = $1", [lead.lead.id, twoHoursAgo]);
  await h.query(
    "INSERT INTO lead_intakes (agency_id, source, name, token_hash, token_hint, status) VALUES ($1, 'facebook', 'FB Page 1', 'hash1', 'hint1', 'disconnected')",
    [h.AGENCY_A]
  );

  const mgrRes = await home("admin");
  expect(mgrRes.status).toBe(200);
  expect(mgrRes.body).toMatchObject({ waitingOver1h: 1, intake: { disconnected: 1, failed: 0, channels: [{ name: "FB Page 1", reason: "token_invalid" }] } });
  expect(tileKeys(mgrRes.body)).toEqual([["intake", 1], ["waiting", 1]]);
  expect(mgrRes.body.tiles.urgent.map((t) => t.key)).toEqual(["intake", "waiting"]);
  const [mgrIntake, mgrWaiting] = mgrRes.body.tiles.urgent;
  expect(mgrWaiting).toMatchObject({ canNudge: true, canAssign: true, byBroker: [{ id: broker.id, name: expect.any(String), count: 1 }], lead: { ref: expect.any(String), version: expect.any(Number), assigneeId: broker.id, lastAutoReminderAt: null } });
  expect(JSON.stringify(mgrWaiting.lead)).not.toContain("0105555");
  expect(mgrIntake).not.toHaveProperty("lead");
  expect(mgrIntake).not.toHaveProperty("byBroker");
  expect(mgrRes.body).not.toHaveProperty("priorities");
  expect(mgrRes.body).not.toHaveProperty("mine");
  expect(admin.role).toBe("admin");

  const brokerRes = await home("broker");
  expect(brokerRes.status).toBe(200);
  expect(tileKeys(brokerRes.body)).toEqual([["waiting", 1]]);
  expect(tileOf(brokerRes.body, "waiting")).toMatchObject({ canNudge: false, canAssign: false, open: { leads: { queue: "waiting-over-1h" } } });
  // Uncontacted leads under 1h are distinct from waiting-over-1h; with 0 fresh remaining, new-leads is omitted.
  // newLeads is windowed to the Cairo week (from Saturday): just after it starts, the 2-hour-old lead is last week's.
  const weekStart = require("../../services/leads").windowFilter("week").windowFrom;
  expect(brokerRes.body.newLeads).toBe(twoHoursAgo >= weekStart ? 1 : 0);
});

test("team_lead new-leads priority keeps scoped uncontacted leads under 1h and excludes intake alerts when sources are gated", async () => {
  await h.query("UPDATE brokers SET role = 'team_lead' WHERE id = $1", [h.BROKERS.colleague.id]);
  const broker = await row("broker");
  const tl = await row("colleague");
  await h.query("UPDATE brokers SET team_lead_id = $2 WHERE id = $1", [broker.id, tl.id]);
  await h.query(
    "INSERT INTO lead_intakes (agency_id, source, name, token_hash, token_hint, status) VALUES ($1, 'facebook', 'FB Gated', 'hash2', 'hint2', 'disconnected')",
    [h.AGENCY_A]
  );

  const twoHoursAgo = new Date(Date.now() - 2 * 3600 * 1000).toISOString();
  const teamWait = await Leads.captureLead(h.pool, broker, { phones: "01066661111", name: "Team Wait 2h" });
  await h.query("UPDATE leads SET created_at = $2 WHERE id = $1", [teamWait.lead.id, twoHoursAgo]);
  await Leads.captureLead(h.pool, tl, { phones: "01066662222", name: "TL Fresh" });

  const tlRes = await home("colleague");
  expect(tlRes.status).toBe(200);
  // The team column is the member's lead; the team lead's own fresh lead shows on Me.
  expect(tileKeys(tlRes.body)).toEqual([["waiting", 1]]);
  expect(tileOf(tlRes.body, "waiting").byBroker).toEqual([{ id: broker.id, name: "Broker One", count: 1 }]);

  const Today = require("../../services/today");
  const teamTierViewer = { ...(await row("admin")), workspace: { tier: "team", mode: "team", members: 3, keep: [] } };
  const gatedHome = await Today.home(h.pool, teamTierViewer);
  expect(gatedHome.intake).toEqual({ disconnected: 0, failed: 0, channels: [] });
  expect(allTiles(gatedHome).map((t) => t.key)).not.toContain("intake");
});

test("team lead: the team column counts the members' leads with their split; the lead's own leads are on Me", async () => {
  await h.query("UPDATE brokers SET role = 'team_lead' WHERE id = $1", [h.BROKERS.colleague.id]);
  await h.query("UPDATE brokers SET team_lead_id = $2 WHERE id = $1", [h.BROKERS.broker.id, h.BROKERS.colleague.id]);
  const broker = await row("broker");
  const tl = await row("colleague");
  const wait = (await Leads.captureLead(h.pool, broker, { phones: "01088880001", name: "Member Wait" })).lead;
  await h.query("UPDATE leads SET created_at = $2 WHERE id = $1", [wait.id, new Date(Date.now() - 2 * 3600 * 1000).toISOString()]);
  await Leads.captureLead(h.pool, broker, { phones: "01088880002", name: "Member Fresh" });
  await Leads.captureLead(h.pool, tl, { phones: "01088880003", name: "Lead Own" });

  const res = await home("colleague");
  expect(tileKeys(res.body)).toEqual([["waiting", 1]]);
  expect(tileOf(res.body, "waiting")).toMatchObject({ byBroker: [{ id: broker.id, count: 1 }], lead: { ref: refLabel(wait.ref) } });
  // On Me the live card counts the lead's own new lead, so no new-leads tile there either.
  const me = await home("colleague", "me");
  expect(tileKeys(me.body)).toEqual([]);
});

test("solo owner: one list with no agency split and no unassigned tile", async () => {
  await h.seedBroker("owner");
  await h.query("UPDATE brokers SET is_active = false WHERE agency_id = $1 AND id <> $2", [h.AGENCY_A, h.BROKERS.owner.id]);
  await h.query("UPDATE agencies SET pilot = false, plan = 'solo', paid_until = now() + interval '30 days' WHERE id = $1", [h.AGENCY_A]);
  PlanGuard.forget(h.AGENCY_A);
  Workspace.forgetAll();
  expect((await Workspace.stateOf(h.pool, h.AGENCY_A, { role: "owner" })).mode).toBe("solo");

  const owner = await row("owner");
  const late = (await Leads.captureLead(h.pool, owner, { phones: "01099990001", name: "Solo Late", assignTo: owner.id })).lead;
  await h.query("UPDATE leads SET stage = 'contacted', follow_up_status = 'open', next_follow_up_at = $2, follow_up_kind = 'call' WHERE id = $1", [late.id, old(3)]);
  const call = (await Leads.captureLead(h.pool, owner, { phones: "01099990002", name: "Solo Call", assignTo: owner.id })).lead;
  await h.query("UPDATE leads SET stage = 'contacted', follow_up_status = 'open', next_follow_up_at = $2, follow_up_kind = 'call' WHERE id = $1", [call.id, new Date(Date.now() + 60 * 1000).toISOString()]);
  await Leads.captureLead(h.pool, owner, { phones: "01099990003", name: "Solo New", assignTo: owner.id });
  const loose = (await Leads.captureLead(h.pool, owner, { phones: "01099990004", name: "Solo Loose", assignTo: owner.id })).lead;
  await h.query("UPDATE leads SET assigned_broker_id = NULL WHERE id = $1", [loose.id]);

  const res = await home("owner");
  expect(res.status).toBe(200);
  expect(tileKeys(res.body)).toEqual([["overdue_calls", 1]]);
  expect(allTiles(res.body).some((t) => t.byBroker || t.key === "unassigned")).toBe(false);
});

test("shared-unassigned: a broker sees and lists the unassigned leads only while the agency shares leads", async () => {
  const admin = await row("admin");
  const loose = (await Leads.captureLead(h.pool, admin, { phones: "01077770001", name: "Loose Lead" })).lead;
  await h.query("UPDATE leads SET assigned_broker_id = NULL WHERE id = $1", [loose.id]);
  await h.query("UPDATE agencies SET pilot = false, plan = 'team', paid_until = now() + interval '30 days' WHERE id = $1", [h.AGENCY_A]);
  const share = async (on) => {
    await h.query("UPDATE agencies SET crm_settings = $2::jsonb WHERE id = $1", [h.AGENCY_A, JSON.stringify({ brokers_see_all_leads: on, brokers_work_shared_leads: on, team_workflow_configured: on })]);
    PlanGuard.forget(h.AGENCY_A);
    Workspace.forgetAll();
  };
  const queueList = async () => (await request(h.app.app).get("/api/v1/leads?queue=unassigned").set("Authorization", `Bearer ${await token("broker")}`)).body.items;

  await share(true);
  const on = await home("broker");
  expect(tileOf(on.body, "claimable")).toMatchObject({ count: 1, open: { leads: { queue: "unassigned" } }, label: "ليدز من غير بروكر تقدر تاخدها" });
  expect((await queueList()).map((l) => l.name)).toEqual(["Loose Lead"]);

  await share(false);
  const off = await home("broker");
  expect(tileOf(off.body, "claimable")).toBeUndefined();
  expect(await queueList()).toEqual([]);
});

test("a lead stuck past three weeks is urgent; stale units and missing photos are on no home", async () => {
  const broker = await row("broker");
  const old40 = new Date(Date.now() - 40 * 24 * 3600 * 1000).toISOString();
  await h.insertListing({ code: "STALE-1", broker_id: broker.id });
  await h.query("UPDATE listings SET confirmed_at = $2, updated_at = $2 WHERE agency_id = $1 AND code = 'STALE-1'", [h.AGENCY_A, old40]);
  const { lead } = await Leads.captureLead(h.pool, broker, { phones: "01077771111", name: "Stuck" });
  await h.query("UPDATE leads SET stage = 'contacted', last_activity_at = $2 WHERE id = $1", [lead.id, old40]);
  const res = await home("broker");
  expect(res.body.tiles.urgent.map((t) => [t.key, t.count])).toEqual([["stuck", 1]]);
  expect(res.body.tiles.urgent[0].hint).toBeTruthy();
  const admin = await home("admin");
  expect(allTiles(admin.body).map((t) => t.key)).not.toContain("stale-units");
  expect(admin.body.missingPhotos).toBeUndefined();
});

test("owner home: company tiles with byBroker, personal ones only on Me, zero tiles absent", async () => {
  await h.seedBroker("owner");
  const broker = await row("broker");
  const owner = await row("owner");
  const twoHoursAgo = new Date(Date.now() - 2 * 3600 * 1000).toISOString();
  const threeDaysAgo = new Date(Date.now() - 3 * 24 * 3600 * 1000).toISOString(); // past due on any hour of the day
  const soon = new Date(Date.now() + 60 * 1000).toISOString();
  const waiting = (await Leads.captureLead(h.pool, broker, { phones: "01030000001", name: "Owner Wait" })).lead;
  await h.query("UPDATE leads SET created_at = $2 WHERE id = $1", [waiting.id, twoHoursAgo]);
  const late = (await Leads.captureLead(h.pool, broker, { phones: "01030000002", name: "Owner Late" })).lead;
  await h.query(
    "UPDATE leads SET stage = 'negotiation', created_at = $2, follow_up_status = 'open', next_follow_up_at = $2, follow_up_kind = 'call' WHERE id = $1",
    [late.id, threeDaysAgo]
  );
  const mineLate = (await Leads.captureLead(h.pool, owner, { phones: "01030000003", name: "Mine Late", assignTo: owner.id })).lead;
  await h.query("UPDATE leads SET stage = 'contacted', follow_up_status = 'open', next_follow_up_at = $2, follow_up_kind = 'call' WHERE id = $1", [mineLate.id, threeDaysAgo]);
  const mineCall = (await Leads.captureLead(h.pool, owner, { phones: "01030000004", name: "Mine Call", assignTo: owner.id })).lead;
  await h.query("UPDATE leads SET stage = 'contacted', follow_up_status = 'open', next_follow_up_at = $2, follow_up_kind = 'call' WHERE id = $1", [mineCall.id, soon]);

  const res = await home("owner");
  expect(res.status).toBe(200);
  expect(res.body.tiles.urgent.map((t) => t.key)).toEqual(["waiting", "overdue_calls"]);
  const [wait, overdue] = res.body.tiles.urgent;
  expect(wait).toMatchObject({ count: 1, byBroker: [{ id: broker.id, name: "Broker One", count: 1 }] });
  expect(overdue).toMatchObject({
    count: 2,
    byBroker: [{ id: owner.id, name: "Agency Owner", count: 1 }, { id: broker.id, name: "Broker One", count: 1 }]
  });
  expect(overdue.lead.dueAt).toEqual(expect.any(String));
  expect(res.body.tiles.rest.filter((t) => !BACKGROUND.has(t.key)).map((t) => [t.key, t.count])).toEqual([["calls_today", 1]]);
  const me = await home("owner", "me");
  expect(tileKeys(me.body)).toEqual([["overdue_calls", 1]]);
});

test("a broker's lead under an hour old is on no company tile; the broker's Me shows new leads only beside a waiting one", async () => {
  await h.seedBroker("owner");
  const broker = await row("broker");
  await Leads.captureLead(h.pool, broker, { phones: "01040000001", name: "Fresh For Owner" });
  for (const who of ["owner", "admin"]) expect(tileKeys((await home(who)).body)).toEqual([]);
  expect(tileKeys((await home("broker")).body)).toEqual([]);
});

test("a broker's new-leads card and its sample lead are the under-1h lead, not the one waiting over an hour", async () => {
  const broker = await row("broker");
  const stale = await Leads.captureLead(h.pool, broker, { phones: "01050000001", name: "Sample Old" });
  await h.query("UPDATE leads SET created_at = $2 WHERE id = $1", [stale.lead.id, new Date(Date.now() - 2 * 3600 * 1000).toISOString()]);
  const fresh = await Leads.captureLead(h.pool, broker, { phones: "01050000002", name: "Sample Fresh" });
  const res = await home("broker");
  expect(tileOf(res.body, "waiting")).toMatchObject({ count: 1, lead: { ref: refLabel(stale.lead.ref) } });
  expect(tileOf(res.body, "new_leads")).toMatchObject({ count: 1, lead: { ref: refLabel(fresh.lead.ref) } });
});

test("a negotiation lead with a past-due follow-up counts only under overdue, never as waiting or uncontacted", async () => {
  await h.seedBroker("owner");
  const broker = await row("broker");
  const late = (await Leads.captureLead(h.pool, broker, { phones: "01060000001", name: "Negotiating" })).lead;
  await h.query(
    "UPDATE leads SET stage = 'negotiation', created_at = $2, follow_up_status = 'open', next_follow_up_at = $3, follow_up_kind = 'call' WHERE id = $1",
    [late.id, new Date(Date.now() - 3 * 3600 * 1000).toISOString(), new Date(Date.now() - 2 * 24 * 3600 * 1000).toISOString()]
  );
  const res = await home("owner");
  expect(tileKeys(res.body)).toEqual([["overdue_calls", 1]]);
});

test("every home lead card counts exactly the list it opens", async () => {
  const broker = await row("broker");
  const old40 = new Date(Date.now() - 40 * 24 * 3600 * 1000).toISOString();
  const add = async (phones, name, set) => {
    const { lead } = await Leads.captureLead(h.pool, broker, { phones, name });
    await h.query(`UPDATE leads SET ${set} WHERE id = $1`, [lead.id]);
  };
  await add("01077771111", "Stuck", `stage = 'contacted', last_activity_at = '${old40}'`);
  await add("01077772222", "Late Call", `stage = 'contacted', follow_up_status = 'open', follow_up_kind = 'call', next_follow_up_at = '${old40}'`);
  await add("01077773333", "Late Viewing", `stage = 'viewing', follow_up_status = 'open', follow_up_kind = 'viewing', next_follow_up_at = '${old40}'`);
  const auth = { Authorization: `Bearer ${await token("broker")}` };
  const cards = allTiles((await home("broker")).body).filter((t) => t.open?.leads);
  // The late showing is also a late after-showing follow-up; the stuck lead has no next step.
  expect(cards.map((t) => t.key).sort()).toEqual(["after_viewing", "no_next_step", "overdue_calls", "stuck"]);
  for (const t of cards) {
    const list = await request(h.app.app).get("/api/v1/leads").query({ ...t.open.leads, broker: broker.id }).set(auth);
    expect([t.key, list.body.items.length]).toEqual([t.key, t.count]);
  }
});

test("GET /api/v1/today supports agenda filters, nextViewing flag and paging, matching Today.build agendaTasks", async () => {
  const broker = await row("broker");
  const hour = 3600 * 1000;
  const callLead = (await Leads.captureLead(h.pool, broker, { phones: "01081110001", name: "Agenda Call" })).lead;
  const viewLead = (await Leads.captureLead(h.pool, broker, { phones: "01081110002", name: "Agenda Viewing" })).lead;
  const lateLead = (await Leads.captureLead(h.pool, broker, { phones: "01081110003", name: "Agenda Late" })).lead;
  const soon1 = new Date(Date.now() + 2 * 60_000).toISOString();
  const soon2 = new Date(Date.now() + 5 * 60_000).toISOString();
  await h.query("UPDATE leads SET stage = 'contacted', follow_up_status = 'open', follow_up_kind = 'call', next_follow_up_at = $2 WHERE id = $1", [callLead.id, soon2]);
  await h.query("UPDATE leads SET stage = 'viewing', follow_up_status = 'open', follow_up_kind = 'viewing', next_follow_up_at = $2 WHERE id = $1", [viewLead.id, soon1]);
  await h.query("UPDATE leads SET stage = 'contacted', follow_up_status = 'open', follow_up_kind = 'call', next_follow_up_at = $2 WHERE id = $1", [lateLead.id, new Date(Date.now() - 2 * 24 * hour).toISOString()]);

  const auth = { Authorization: `Bearer ${await token("broker")}` };
  const all = (await request(h.app.app).get("/api/v1/today?agenda=all").set(auth)).body;
  const callsOnly = (await request(h.app.app).get("/api/v1/today?agenda=calls").set(auth)).body;
  const viewingsOnly = (await request(h.app.app).get("/api/v1/today?agenda=viewings").set(auth)).body;
  const page1 = (await request(h.app.app).get("/api/v1/today?agenda=all&limit=2&offset=0").set(auth)).body;
  const page2 = (await request(h.app.app).get("/api/v1/today?agenda=all&limit=2&offset=2").set(auth)).body;

  expect(viewingsOnly.tasks).toMatchObject([{ name: "Agenda Viewing", kind: "viewing", nextViewing: true }]);
  expect(callsOnly.tasks.map((t) => t.name).sort()).toEqual(["Agenda Call", "Agenda Late"]);
  expect(all.tasks.find((t) => t.name === "Agenda Viewing")).toMatchObject({ nextViewing: true });
  expect(page1.tasks).toHaveLength(2);
  expect(page1.moreTasks).toBe(all.tasks.length - 2);
  expect(page2.tasks).toHaveLength(all.tasks.length - 2);
});

test("app /today/home and web Today counts and performance agree for solo owner, agency owner, team lead and broker", async () => {
  await h.seedBroker("owner");
  await h.query("UPDATE brokers SET role = 'team_lead' WHERE id = $1", [h.BROKERS.colleague.id]);
  await h.query("UPDATE brokers SET team_lead_id = $2 WHERE id = $1", [h.BROKERS.broker.id, h.BROKERS.colleague.id]);
  const Today = require("../../services/today");
  const broker = await row("broker");
  const old40 = new Date(Date.now() - 40 * 24 * 3600 * 1000).toISOString();
  const oldUncontacted = (await Leads.captureLead(h.pool, broker, { phones: "01082220001", name: "Old Uncontacted" })).lead;
  await h.query("UPDATE leads SET created_at = $2 WHERE id = $1", [oldUncontacted.id, old40]);
  const noNext = (await Leads.captureLead(h.pool, broker, { phones: "01082220002", name: "No Next Step" })).lead;
  await h.query("UPDATE leads SET stage = 'contacted', last_contact_at = now(), follow_up_status = NULL WHERE id = $1", [noNext.id]);

  const now = new Date();
  for (const [who, asked] of [["owner", "agency"], ["owner", "me"], ["colleague", "team"], ["colleague", "me"], ["broker", "agency"]]) {
    const auth = { Authorization: `Bearer ${await token(who)}` };
    const appHome = (await request(h.app.app).get(`/api/v1/today/home?window=week&scope=${asked}`).set(auth)).body;
    const viewer = await row(who);
    const scope = Today.homeScope(viewer, asked);
    expect(appHome.scope).toBe(scope);
    const webCounts = await Leads.countTabs(h.pool, viewer, Today.homeLeadScope(viewer, scope), {
      overdue_calls: Leads.HOME_CALL_TABS.overdue_calls,
      overdue_viewings: Leads.HOME_CALL_TABS.overdue_viewings,
      calls_today: Leads.HOME_CALL_TABS.calls_today,
      viewings_today: Leads.HOME_CALL_TABS.viewings_today,
      waiting: { queue: "waiting-over-1h" },
      uncontacted: { queue: "uncontacted" },
      no_next_step: { noNextStep: true },
      ...(scope === "agency" ? { unassigned: { queue: "unassigned" } } : {})
    }, { now });
    expect({
      overdue: appHome.overdue,
      overdueViewings: appHome.overdueViewings,
      calls: appHome.calls,
      viewingsToday: appHome.viewingsToday,
      waiting: appHome.waitingOver1h,
      uncontacted: appHome.uncontacted,
      noNextStep: appHome.noNextStep,
      ...(scope === "agency" ? { unassigned: appHome.unassigned } : {})
    }).toEqual({
      overdue: webCounts.overdue_calls,
      overdueViewings: webCounts.overdue_viewings,
      calls: webCounts.calls_today,
      viewingsToday: webCounts.viewings_today,
      waiting: webCounts.waiting,
      uncontacted: webCounts.uncontacted,
      noNextStep: webCounts.no_next_step,
      ...(scope === "agency" ? { unassigned: webCounts.unassigned } : {})
    });
    const webPerf = await Today.performance(h.pool, viewer, now, scope, "week");
    expect({
      leads: appHome.newLeadsSeries.week.total,
      primary: appHome.closings.primary.total,
      resale: appHome.closings.resale.total,
      leases: appHome.closings.leases.total
    }).toEqual({
      leads: webPerf.leads.total,
      primary: webPerf.primary.total,
      resale: webPerf.resale.total,
      leases: webPerf.leases.total
    });
  }

  // All-time uncontacted stays steady across today/week/month even for a 40-day-old lead outside the current calendar month.
  const brokerAuth = { Authorization: `Bearer ${await token("broker")}` };
  const todayWin = (await request(h.app.app).get("/api/v1/today/home?window=today").set(brokerAuth)).body;
  const monthWin = (await request(h.app.app).get("/api/v1/today/home?window=month").set(brokerAuth)).body;
  expect(todayWin.uncontacted).toBe(1);
  expect(monthWin.uncontacted).toBe(1);
  expect(todayWin.newLeads).toBe(0);
  expect(monthWin.newLeads).toBe(0);

  // Solo owner clamps "agency" to "me" on the server.
  await h.query("UPDATE brokers SET is_active = false WHERE agency_id = $1 AND id <> $2", [h.AGENCY_A, h.BROKERS.owner.id]);
  await h.query("UPDATE agencies SET pilot = false, plan = 'solo', paid_until = now() + interval '30 days' WHERE id = $1", [h.AGENCY_A]);
  PlanGuard.forget(h.AGENCY_A);
  Workspace.forgetAll();
  const soloHome = (await request(h.app.app).get("/api/v1/today/home?scope=agency").set("Authorization", `Bearer ${await token("owner")}`)).body;
  expect(soloHome.scope).toBe("me");
});

test("home sends one ordered tile list whose counts match the website's Today", async () => {
  await Leads.captureLead(h.pool, await row("broker"), { phones: "01012345678", name: "Sara Late" });
  await h.query("UPDATE leads SET follow_up_status = 'open', next_follow_up_at = $1, follow_up_kind = 'call' WHERE name = 'Sara Late'", [new Date(Date.now() - 3 * 86400000).toISOString()]);
  const body = (await home("broker")).body;
  expect(body.attention.scope).toBe("me");
  expect(body.tiles.urgent[0]).toMatchObject({ key: "overdue_calls", count: 1, open: { leads: { tab: "overdue_calls" } } });
  const Today = require("../../services/today");
  const counts = await Today.attentionCounts(h.pool, await row("broker"), new Date(), "me");
  for (const t of allTiles(body)) if (t.key in counts) expect([t.key, t.count]).toEqual([t.key, counts[t.key]]);
  expect(counts.quiet_brokers).toBe(0); // a broker's own view never counts colleagues

  // A late call after a showing counts once, under After showing; a client who keeps opening links is hot until contacted.
  await h.query("UPDATE leads SET stage = 'viewing' WHERE name = 'Sara Late'");
  await Leads.captureLead(h.pool, await row("broker"), { phones: "01112345678", name: "Hot Client" });
  await h.query("UPDATE leads SET hot_at = now() - interval '1 hour' WHERE name = 'Hot Client'");
  const after = await Today.attentionCounts(h.pool, await row("broker"), new Date(), "me");
  expect(after).toMatchObject({ overdue_calls: 0, after_viewing: 1, hot: 1 });
  expect(tileKeys((await home("broker")).body)).toEqual(expect.arrayContaining([["after_viewing", 1], ["hot", 1]]));
  await h.query("UPDATE leads SET last_contact_at = now() WHERE name = 'Hot Client'");
  expect((await Today.attentionCounts(h.pool, await row("broker"), new Date(), "me")).hot).toBe(0);
});

test("home's live lead card: a new lead waiting for the broker shows with the seconds left, the manager sees unassigned leads with a suggested broker", async () => {
  await h.query("UPDATE agencies SET lead_rules = $2::jsonb WHERE id = $1", [h.BROKERS.broker.agency_id, JSON.stringify({ enabled: true, wait_minutes: 30, start: 0, end: 24, days: [0, 1, 2, 3, 4, 5, 6] })]);
  await Leads.captureLead(h.pool, await row("broker"), { phones: "01012345678", name: "Fresh Lead" });
  await h.query("UPDATE leads SET assigned_at = now(), response_due_at = now() + interval '20 minutes' WHERE name = 'Fresh Lead'");
  const live = (await home("broker")).body.liveLeads;
  expect(live).toMatchObject({ kind: "countdown", total: 1, more: 0 });
  expect(live.items[0]).toMatchObject({ name: "Fresh Lead", broker: { me: true }, timer: { totalSeconds: 1800, running: true } });
  expect(live.items[0].timer.secondsLeft).toBeGreaterThan(17 * 60);
  expect(live.items[0].timer.secondsLeft).toBeLessThanOrEqual(20 * 60);
  expect((await home("colleague")).body.liveLeads).toBeNull();
  await h.query("UPDATE leads SET assigned_broker_id = NULL WHERE name = 'Fresh Lead'");
  const assign = (await home("admin")).body.liveLeads;
  expect(assign).toMatchObject({ kind: "assign", total: 1 });
  expect(assign.items[0].broker).toBeNull();
  expect(assign.suggested).toEqual(expect.objectContaining({ id: expect.any(String), openLeads: expect.any(Number) }));
});

test("live card keeps old leads, newest then longest waiting, and distribution can be previewed", async () => {
  // Distributing needs an office plan; an earlier test leaves the agency solo.
  await h.query("UPDATE agencies SET pilot = false, plan = 'team', paid_until = now() + interval '30 days' WHERE id = $1", [h.AGENCY_A]);
  PlanGuard.forget(h.AGENCY_A);
  Workspace.forgetAll();
  const actor = await row("broker");
  for (let i = 0; i < 4; i++) await Leads.captureLead(h.pool, actor, { phones: "0101777000" + i, name: "Old " + i });
  await h.query("UPDATE leads SET assigned_broker_id = NULL, assigned_at = NULL, created_at = now() - ((900 - right(name, 1)::int) || ' days')::interval WHERE name LIKE 'Old %'");
  const live = (await home("admin")).body.liveLeads;
  expect(live.items.map((i) => i.name)).toEqual(["Old 3", "Old 0", "Old 1"]);
  expect(live.total).toBeGreaterThanOrEqual(4);
  const auth = "Bearer " + await token("admin");
  const preview = await request(h.app.app).get("/api/v1/leads/distribute-unassigned").set("Authorization", auth);
  expect(preview.status).toBe(200);
  expect(preview.body.total).toBeGreaterThanOrEqual(4);
  expect(preview.body.recipients.reduce((n, r) => n + r.count, 0)).toBe(preview.body.total);
  const [{ n }] = await h.query("SELECT count(*)::int AS n FROM leads WHERE name LIKE 'Old %' AND assigned_broker_id IS NULL");
  expect(n).toBe(4);
});

test("Home separates recent failed submissions from disconnected, revoked and recovered intakes", async () => {
  // Earlier tests can change the agency plan; sources requires the agency tier.
  await h.query("UPDATE agencies SET pilot = true WHERE id = $1", [h.AGENCY_A]);
  require("../../lib/planGuard").forget(h.AGENCY_A);
  require("../../lib/workspace").forget(h.AGENCY_A);
  const insert = async (name, status, revoked = false) => (await h.query(
    "INSERT INTO lead_intakes (agency_id, source, name, token_hash, token_hint, status, revoked_at) VALUES ($1, 'facebook', $2, $2, 'hint', $3, CASE WHEN $4 THEN now() ELSE NULL END) RETURNING id",
    [h.AGENCY_A, name, status, revoked]
  ))[0].id;
  const active = await insert("Active", "active");
  const down = await insert("Down", "disconnected");
  await insert("Revoked", "disconnected", true);
  for (const [id, outcome, ext, age] of [
    [active, "error", "retry", "2 hours"], [active, "created", "retry", "1 hour"],
    [active, "invalid", null, "1 hour"], [active, "error", null, "2 days"],
    [down, "error", null, "1 hour"]
  ]) await h.query("INSERT INTO lead_intake_log (intake_id, agency_id, outcome, external_id, received_at) VALUES ($1, $2, $3, $4, now() - $5::interval)", [id, h.AGENCY_A, outcome, ext, age]);
  const res = await home("admin");
  expect(res.body.intake).toMatchObject({ disconnected: 1, failed: 1, channels: [{ id: down, name: "Down" }], failedChannels: [{ id: active, name: "Active", count: 1 }] });
  expect(res.body.tiles.urgent.map((t) => t.key)).toEqual(["intake"]);
  expect(res.body.tiles.rest.find((t) => t.key === "intake_failed")).toMatchObject({ count: 1, open: { screen: "sources", anchor: "intake-failures" } });
});

describe("Home phase 1: a section that fails says so", () => {
  const Today = require("../../services/today");
  test.each([
    ["leases", () => jest.spyOn(require("../../services/leases"), "list")],
    ["money", () => jest.spyOn(require("../../services/dealMoney"), "monthlySummary")],
    ["coldCalls", () => jest.spyOn(require("../../services/coldCallResults"), "dueCallsFor")],
    ["agenda", () => jest.spyOn(require("../../services/dailyDigest"), "briefData")]
  ])("%s failing alone is the only section in failed", async (name, spy) => {
    const s = spy().mockRejectedValueOnce(new Error("boom"));
    try {
      const out = await Today.build(h.pool, await row("broker"), new Date());
      expect(out.failed).toEqual([name]);
    } finally {
      s.mockRestore();
    }
  });

  test("nothing failing gives an empty failed list on /today", async () => {
    const r = await get("broker");
    expect(r.status).toBe(200);
    expect(r.body.failed).toEqual([]);
  });
});

describe("Home phase 3: right people, right scope", () => {
  const Today = require("../../services/today");

  test("a manager switches between Company and Me; Me never shows another broker's lead or a split", async () => {
    const broker = await row("broker");
    const admin = await row("admin");
    const theirs = (await Leads.captureLead(h.pool, broker, { phones: "01091110001", name: "Their late" })).lead;
    const mine = (await Leads.captureLead(h.pool, admin, { phones: "01091110002", name: "My late", assignTo: admin.id })).lead;
    for (const id of [theirs.id, mine.id]) await h.query("UPDATE leads SET stage = 'contacted', follow_up_status = 'open', follow_up_kind = 'call', next_follow_up_at = now() - interval '2 days' WHERE id = $1", [id]);
    const company = (await home("admin")).body;
    expect(company.attention.scopes).toEqual(["agency", "me"]);
    expect(tileOf(company, "overdue_calls").count).toBe(2);
    const me = (await home("admin", "me")).body;
    expect(me.scope).toBe("me");
    const late = tileOf(me, "overdue_calls");
    expect(late).toMatchObject({ count: 1, canNudge: false, lead: { ref: refLabel(mine.ref), assigneeId: null } });
    expect(allTiles(me).some((t) => t.byBroker)).toBe(false);
    expect(me.reminder).toBeNull();
  });

  test("the reminder is the viewer's own showing from now to 60 minutes ahead, across midnight", async () => {
    const admin = await row("admin");
    const broker = await row("broker");
    const now = new Date("2026-12-22T21:30:00Z"); // 23:30 in Cairo
    const showing = async (who, name, phones, at) => {
      const { lead } = await Leads.captureLead(h.pool, who, { phones, name, assignTo: who.id });
      await h.query("UPDATE leads SET stage = 'viewing', follow_up_status = 'open', follow_up_kind = 'viewing', next_follow_up_at = $2 WHERE id = $1", [lead.id, at]);
      return lead;
    };
    await showing(broker, "Not mine", "01091120001", "2026-12-22T21:40:00Z");
    expect(await Today.reminderFor(h.pool, admin, now)).toBeNull();
    const late = await showing(admin, "After midnight", "01091120002", "2026-12-22T22:30:00Z"); // 00:30 Cairo, 60 min ahead
    expect(await Today.reminderFor(h.pool, admin, now)).toMatchObject({ ref: refLabel(late.ref), name: "After midnight", at: "2026-12-22T22:30:00.000Z" });
    expect(await Today.reminderFor(h.pool, admin, new Date(now.getTime() - 60_000))).toBeNull(); // 61 minutes ahead
    expect(await Today.reminderFor(h.pool, admin, new Date("2026-12-22T22:30:00Z"))).toMatchObject({ name: "After midnight" }); // 0 minutes
    expect(await Today.reminderFor(h.pool, admin, new Date("2026-12-22T22:31:00Z"))).toBeNull(); // already past
  });

  test("a calendar booking with no follow-up is a reminder too", async () => {
    const admin = await row("admin");
    const { lead } = await Leads.captureLead(h.pool, admin, { phones: "01091130001", name: "Booked only", assignTo: admin.id });
    const at = new Date(Date.now() + 20 * 60_000).toISOString();
    await h.query("INSERT INTO viewings (agency_id, lead_id, broker_id, starts_at, lang, token_hash, created_at, updated_at) VALUES ($1, $2, $3, $4, 'ar', 'x', now(), now())", [h.AGENCY_A, lead.id, admin.id, at]);
    const company = (await home("admin")).body;
    expect(company.reminder).toMatchObject({ ref: refLabel(lead.ref), name: "Booked only" });
  });
});
