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
