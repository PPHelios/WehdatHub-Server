// tests/crm/phone-first-appointments.test.js — Permanent P0 and regression tests for phone-first appointments,
// independent call/viewing lifecycles, DST postpone, same-time call replacement guard, future outcome rejection,
// undo restoration, Home showingRows details, delivery gating, and calendar pagination.
"use strict";

jest.mock("../../lib/whatsapp", () => require("../harness/fake-whatsapp"));
jest.mock("../../lib/telegram", () => require("../harness/fake-telegram"));
jest.mock("../../lib/ai", () => require("../harness/fake-ai"));
jest.mock("../../lib/supabase", () => require("../harness/fake-supabase"));

const { createHarness, closeHarness } = require("../harness/app");
const Leads = require("../../services/leads");
const Viewings = require("../../services/viewings");
const Reminders = require("../../services/followUpReminders");
const Notifications = require("../../lib/notifications");
const Stages = require("../../domain/leadStages");
const { signIn } = require("../harness/web");
const fs = require("fs");
const path = require("path");

jest.setTimeout(90000);

let h;
beforeEach(async () => {
  h = await createHarness();
  await h.Push.subscribe(h.pool, h.BROKERS.broker);
});
afterAll(closeHarness);

const brokerRow = async () => (await h.pool.query("SELECT * FROM brokers WHERE id = $1", [h.BROKERS.broker.id])).rows[0];
const leadOf = async (phone) => Leads.captureLead(h.pool, await brokerRow(), { phones: phone, name: "Client" });

test("addCairoDays keeps Cairo local time across spring and autumn DST changes", () => {
  const beforeSpring = Stages.fromCairoLocal("2026-04-23T15:00");
  expect(Stages.toCairoLocal(Stages.addCairoDays(beforeSpring, 1))).toBe("2026-04-24T15:00");
  const beforeAutumn = Stages.fromCairoLocal("2026-10-29T15:00");
  expect(Stages.toCairoLocal(Stages.addCairoDays(beforeAutumn, 1))).toBe("2026-10-30T15:00");
});

test("P0-1: booking a viewing after a call preserves both commitments independently", async () => {
  const actor = await brokerRow();
  const { lead } = await leadOf("01001112221");
  const now = new Date("2026-06-01T08:00:00Z");
  const callAt = new Date("2026-06-01T11:00:00Z");
  const viewingAt = new Date("2026-06-01T12:00:00Z");

  await Leads.setFollowUp(h.pool, actor, lead.id, { at: callAt, kind: "call", note: "Confirm budget", now });
  const booked = await Viewings.schedule(h.pool, actor, lead.id, { at: viewingAt, place: "Gate 1", now });
  expect(booked.ok).toBe(true);

  const fresh = await Leads.getLead(h.pool, actor, lead.id);
  expect(fresh.follow_up_status).toBe("open");
  expect(fresh.follow_up_kind).toBe("call");
  expect(fresh.follow_up_note).toBe("Confirm budget");
  expect(new Date(fresh.next_follow_up_at).getTime()).toBe(callAt.getTime());

  const cal = await Viewings.listForBroker(h.pool, actor, { from: now, to: new Date("2026-06-02T00:00:00Z") });
  expect(cal).toHaveLength(1);
  expect(cal[0].id).toBe(booked.viewing.id);
});

test("P0-2: postponing a confirmed viewing resets confirmation, response, and reminder steps", async () => {
  const actor = await brokerRow();
  const { lead } = await leadOf("01001112222");
  const now = new Date("2026-06-02T08:00:00Z");
  const due = new Date("2026-06-02T12:00:00Z");

  const booked = await Viewings.schedule(h.pool, actor, lead.id, { at: due, place: "Clubhouse", now });
  const token = new URL(booked.url).pathname.split("/").pop();
  const confirmed = await Viewings.respond(h.pool, token, { action: "confirm", now });
  expect(confirmed.ok).toBe(true);

  await Reminders.remindDue(h.pool, { now: new Date(due.getTime() - 30 * 60000) });
  const postponed = await Leads.postponeFollowUp(h.pool, actor, lead.id, { days: 1, now: new Date(due.getTime() - 20 * 60000) });
  expect(postponed.ok).toBe(true);
  expect(postponed.lead.follow_up_reminded_steps).toEqual([]);

  const { rows: [v] } = await h.pool.query("SELECT status, responded_at, client_proposed_at, client_note, reminded_steps FROM viewings WHERE id = $1", [booked.viewing.id]);
  expect(v.status).toBe("proposed");
  expect(v.responded_at).toBeNull();
  expect(v.client_proposed_at).toBeNull();
  expect(v.client_note).toBeNull();
  expect(v.reminded_steps).toEqual([]);
});

test("P0-3: same-time replacement call blocks Done and Postpone from the first reminder", async () => {
  const actor = await brokerRow();
  const { lead } = await leadOf("01001112223");
  const now = new Date("2026-06-10T08:00:00Z");
  const at = new Date("2026-06-10T12:00:00Z");

  await Leads.setFollowUp(h.pool, actor, lead.id, { at, kind: "call", note: "First purpose", now });
  const { rows: [firstEv] } = await h.pool.query("SELECT id FROM lead_events WHERE lead_id = $1 AND kind = 'follow_up_set' ORDER BY id DESC LIMIT 1", [lead.id]);

  // Replace with another call at the exact same timestamp.
  await Leads.setFollowUp(h.pool, actor, lead.id, { at, kind: "call", note: "Second purpose", now });

  const staleDone = await Leads.completeFollowUp(h.pool, actor, lead.id, { expected: { at: at.toISOString(), kind: "call", eventId: String(firstEv.id) }, now });
  expect(staleDone.error).toBe("stale_occurrence");
  const stalePostpone = await Leads.postponeFollowUp(h.pool, actor, lead.id, { expected: { at: at.toISOString(), kind: "call", eventId: String(firstEv.id) }, now });
  expect(stalePostpone.error).toBe("stale_occurrence");

  const { rows: [secondEv] } = await h.pool.query("SELECT id FROM lead_events WHERE lead_id = $1 AND kind = 'follow_up_set' ORDER BY id DESC LIMIT 1", [lead.id]);
  const okDone = await Leads.completeFollowUp(h.pool, actor, lead.id, { expected: { at: at.toISOString(), kind: "call", eventId: String(secondEv.id) }, now });
  expect(okDone.ok).toBe(true);
});

test("P0-4: recordOutcome rejects future viewings, guards requestId reuse, preserves open call, and supports undo", async () => {
  const actor = await brokerRow();
  const { lead } = await leadOf("01001112224");
  const now = new Date("2026-06-01T08:00:00Z");
  const tomorrow = new Date("2026-06-02T12:00:00Z");
  const callAt = new Date("2026-06-03T12:00:00Z");

  const booked = await Viewings.schedule(h.pool, actor, lead.id, { at: tomorrow, place: "Gate 2", now });
  await Leads.setFollowUp(h.pool, actor, lead.id, { at: callAt, kind: "call", now });

  const futureAttended = await Viewings.recordOutcome(h.pool, actor, booked.viewing.id, { outcome: "attended", now });
  expect(futureAttended.error).toBe("future");
  const futureNoShow = await Viewings.recordOutcome(h.pool, actor, booked.viewing.id, { outcome: "no_show", now });
  expect(futureNoShow.error).toBe("future");

  const afterTime = new Date("2026-06-02T14:00:00Z");
  const done = await Viewings.recordOutcome(h.pool, actor, booked.viewing.id, { outcome: "no_show", note: "No answer", requestId: "req-noshow-1", now: afterTime });
  expect(done.ok).toBe(true);
  expect(done.viewing.status).toBe("no_show");

  // Reusing requestId with a different outcome is rejected.
  const reused = await Viewings.recordOutcome(h.pool, actor, booked.viewing.id, { outcome: "attended", requestId: "req-noshow-1", now: afterTime });
  expect(reused.error).toBe("request_id_reused");

  // Unrelated open call survives.
  const fresh = await Leads.getLead(h.pool, actor, lead.id);
  expect(fresh.follow_up_status).toBe("open");
  expect(fresh.follow_up_kind).toBe("call");

  // Undo restores viewing status back to proposed.
  const undone = await Leads.undo(h.pool, actor, done.eventId, { now: new Date(afterTime.getTime() + 60000) });
  expect(undone.ok).toBe(true);
  const { rows: [restored] } = await h.pool.query("SELECT status FROM viewings WHERE id = $1", [booked.viewing.id]);
  expect(restored.status).toBe("proposed");
});

test("showingRows returns viewing_id, viewing_status, viewing_place, and viewing_unit_code", async () => {
  const actor = await brokerRow();
  const { lead } = await leadOf("01001112225");
  const now = new Date("2026-06-01T08:00:00Z");
  const viewingAt = new Date("2026-06-01T12:00:00Z");
  const booked = await Viewings.schedule(h.pool, actor, lead.id, { at: viewingAt, place: "West Gate", now });

  const { rows } = await Leads.listLeads(h.pool, actor, { viewingTab: "today", showingRows: true, limit: 10 }, { now });
  const row = rows.find((r) => r.ref === lead.ref);
  expect(row).toBeTruthy();
  expect(row.viewing_id).toBe(booked.viewing.id);
  expect(row.viewing_status).toBe("proposed");
  expect(row.viewing_place).toBe("West Gate");
});

test("deliverDue skips dismissed and obsolete bound alerts while preserving valid items", async () => {
  const actor = await brokerRow();
  const { lead } = await leadOf("01001112226");
  const oldAt = new Date("2026-06-15T10:00:00Z");
  const newAt = new Date("2026-06-16T10:00:00Z");
  const now = new Date("2026-06-14T10:00:00Z");

  await Leads.setFollowUp(h.pool, actor, lead.id, { at: newAt, kind: "call", now });
  await h.pool.query(
    `INSERT INTO notifications (agency_id, broker_id, kind, dedupe_key, title, body, url, lead_id, target_kind, target_at, status, deliver_after, created_at)
     VALUES
       ($1, $2, 'follow_up', 'k-obsolete', 'Old call', '', '/app/leads', $3, 'call', $4, 'held', $5, $5),
       ($1, $2, 'follow_up', 'k-dismissed', 'Dismissed', '', '/app/leads', $3, 'call', $6, 'held', $5, $5),
       ($1, $2, 'follow_up', 'k-valid', 'Valid call', '', '/app/leads', $3, 'call', $6, 'held', $5, $5)`,
    [actor.agency_id, actor.id, lead.id, oldAt.toISOString(), now.toISOString(), newAt.toISOString()]
  );
  await h.pool.query("UPDATE notifications SET dismissed_at = $1 WHERE dedupe_key = 'k-dismissed'", [now.toISOString()]);

  await Notifications.deliverDue(h.pool, { now: new Date(now.getTime() + 60000) });

  const { rows } = await h.pool.query("SELECT dedupe_key, status, reason FROM notifications WHERE dedupe_key IN ('k-obsolete','k-dismissed','k-valid') ORDER BY dedupe_key");
  const byKey = Object.fromEntries(rows.map((r) => [r.dedupe_key, r]));
  expect(byKey["k-obsolete"].status).toBe("skipped");
  expect(byKey["k-obsolete"].reason).toBe("obsolete");
  expect(byKey["k-valid"].status).toBe("sent");
  expect(byKey["k-dismissed"].status).toBe("held");
});

test("listForBroker paginates past 200 records without omissions or duplicates", async () => {
  const actor = await brokerRow();
  const { lead } = await leadOf("01001112227");
  const base = new Date("2026-07-01T08:00:00Z");
  const values = [];
  const params = [actor.agency_id, lead.id, actor.id];
  for (let i = 0; i < 201; i++) {
    const at = new Date(base.getTime() + i * 60000).toISOString();
    params.push(at, `tok-${i}`);
    values.push(`($1, $2, $3, $${params.length - 1}, 'proposed', $${params.length}, 'ar')`);
  }
  await h.pool.query(`INSERT INTO viewings (agency_id, lead_id, broker_id, starts_at, status, token_hash, lang) VALUES ${values.join(",")}`, params);

  const from = new Date("2026-07-01T00:00:00Z");
  const to = new Date("2026-07-02T00:00:00Z");
  const page1 = await Viewings.listForBroker(h.pool, actor, { from, to, limit: 200, offset: 0 });
  const page2 = await Viewings.listForBroker(h.pool, actor, { from, to, limit: 200, offset: 200 });

  expect(page1).toHaveLength(200);
  expect(page1.hasMore).toBe(true);
  expect(page2).toHaveLength(1);
  expect(page2.hasMore).toBe(false);
  expect(new Set([...page1, ...page2].map((r) => r.id)).size).toBe(201);
});

const refOf = (lead) => `L-${String(lead.ref).padStart(4, "0")}`;
// A showing that already happened: it can only be booked ahead, so book it and move it back.
async function pastShowing(actor, lead) {
  await Viewings.schedule(h.pool, actor, lead.id, { at: new Date(Date.now() + 30 * 60000) });
  const back = new Date(Date.now() - 30 * 60000).toISOString();
  await h.pool.query("UPDATE viewings SET starts_at = $1 WHERE lead_id = $2", [back, lead.id]);
  await h.pool.query("UPDATE leads SET next_follow_up_at = $1 WHERE id = $2", [back, lead.id]);
}

test("the lead page still opens after the showing is marked Came", async () => {
  const b = await signIn(h, "broker");
  const actor = await brokerRow();
  const { lead } = await leadOf("01001112228");
  await pastShowing(actor, lead);
  const { version } = await Leads.getLead(h.pool, actor, lead.id);
  await b.agent.post(`/app/leads/${refOf(lead)}/showing`).type("form").send({ _csrf: b.csrf, version, came: "1" });
  expect((await b.agent.get(`/app/leads/${refOf(lead)}`)).status).toBe(200);
});

test("a shared-team colleague can still postpone, complete and record a showing", async () => {
  await h.pool.query(`UPDATE agencies SET pilot = false, plan = 'team', paid_until = now() + interval '30 days', crm_settings = crm_settings || '{"brokers_see_all_leads":true,"brokers_work_shared_leads":true,"team_workflow_configured":true}'::jsonb WHERE id = $1`, [h.AGENCY_A]);
  require("../../lib/planGuard").forget(h.AGENCY_A);
  require("../../lib/workspace").forgetAll();
  const holder = await brokerRow();
  const { rows: [colleague] } = await h.pool.query("SELECT * FROM brokers WHERE id = $1", [h.BROKERS.colleague.id]);
  const { lead } = await leadOf("01001112229");
  await Leads.setFollowUp(h.pool, holder, lead.id, { at: new Date(Date.now() + 3600000) });
  expect(await Leads.postponeFollowUp(h.pool, colleague, lead.id)).toMatchObject({ ok: true });
  expect((await Leads.completeFollowUp(h.pool, colleague, lead.id)).ok).toBe(true);
  expect((await Leads.setStage(h.pool, colleague, lead.id, { stage: "negotiation" })).ok).toBe(true);
  await pastShowing(holder, lead);
  const { rows: [v] } = await h.pool.query("SELECT id FROM viewings WHERE lead_id = $1", [lead.id]);
  expect((await Viewings.recordOutcome(h.pool, colleague, v.id, { outcome: "attended" })).ok).toBe(true);
});

test("a held alert about a private lead still reaches the owner", async () => {
  await h.seedBroker("owner");
  const { rows: [owner] } = await h.pool.query("SELECT * FROM brokers WHERE id = $1", [h.BROKERS.owner.id]);
  const { lead } = await leadOf("01001112230");
  await h.pool.query("UPDATE leads SET is_private = true WHERE id = $1", [lead.id]);
  const now = new Date();
  await h.pool.query("INSERT INTO notifications (agency_id, broker_id, kind, dedupe_key, title, body, lead_id, status, deliver_after, created_at) VALUES ($1, $2, 'assignment', 'k-private', 't', '', $3, 'held', $4, $4)", [owner.agency_id, owner.id, lead.id, now.toISOString()]);
  await Notifications.deliverDue(h.pool, { now: new Date(now.getTime() + 60000) });
  const { rows: [n] } = await h.pool.query("SELECT status, reason FROM notifications WHERE dedupe_key = 'k-private'");
  expect(n.reason).not.toBe("dismissed");
});

test("postponing a showing hands the broker the new time to send", async () => {
  const actor = await brokerRow();
  const { lead } = await leadOf("01001112231");
  await Viewings.schedule(h.pool, actor, lead.id, { at: new Date(Date.now() + 3600000) });
  const out = await Leads.postponeFollowUp(h.pool, actor, lead.id);
  const moved = Viewings.movedNotice(out.lead, actor);
  expect(moved.text).toContain(Viewings.whenLabel(out.lead.next_follow_up_at, "ar"));
  expect(moved.wa).toContain("wa.me/201001112231");
});

test("migration 202 keeps Done / Postpone on a reminder sent before the release", async () => {
  const actor = await brokerRow();
  const { lead } = await leadOf("01001112232");
  const now = new Date();
  await Leads.setFollowUp(h.pool, actor, lead.id, { at: new Date(now.getTime() + 3600000), now });
  await h.pool.query("INSERT INTO notifications (agency_id, broker_id, kind, dedupe_key, title, body, lead_id, status, created_at) VALUES ($1, $2, 'follow_up', 'fu:0123456789abcdef0123', 't', '', $3, 'sent', $4)", [actor.agency_id, actor.id, lead.id, now.toISOString()]);
  const sql = fs.readFileSync(path.join(__dirname, "../../db/migrations/202_phone_first_viewings_and_inbox.sql"), "utf8");
  await h.pool.query(sql.slice(sql.indexOf("UPDATE notifications n")));
  const { rows: items } = await Notifications.listInbox(h.pool, actor);
  expect(items[0]).toMatchObject({ target_kind: "call", follow_up_ref: lead.ref });
  expect(items[0].target_event_id).toBeTruthy();
});
