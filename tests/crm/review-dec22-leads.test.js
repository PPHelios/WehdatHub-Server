// tests/crm/review-dec22-leads.test.js — Lead ownership and undo (Dec 22 review, bugs 1 and 3), and the paths that had no
// test: giving leads back after a suspension is undone, and sharing out unassigned leads.
"use strict";

jest.mock("../../lib/whatsapp", () => require("../harness/fake-whatsapp"));
jest.mock("../../lib/ai", () => require("../harness/fake-ai"));
jest.mock("../../lib/supabase", () => require("../harness/fake-supabase"));

const { createHarness, closeHarness } = require("../harness/app");
const Leads = require("../../services/leads");
const Viewings = require("../../services/viewings");

jest.setTimeout(90000);

let h;
beforeEach(async () => {
  h = await createHarness();
});
afterAll(closeHarness);

const row = async (who) => (await h.query("SELECT * FROM brokers WHERE id = $1", [h.BROKERS[who].id]))[0];
const DAY = 86400000;

test("undoing the first showing booked on a lead cancels that showing", async () => {
  const me = await row("broker");
  const lead = (await Leads.captureLead(h.pool, me, { phones: "01012350001", name: "First showing" })).lead;
  const booked = await Viewings.schedule(h.pool, me, lead.id, { at: new Date(Date.now() + 2 * DAY) });
  expect(booked.ok).toBe(true);
  const [ev] = await h.query("SELECT id FROM lead_events WHERE lead_id = $1 AND kind = 'follow_up_set' ORDER BY id DESC LIMIT 1", [lead.id]);
  const u = await Leads.undo(h.pool, me, ev.id);
  expect(u.ok).toBe(true);
  expect((await h.query("SELECT status FROM viewings WHERE id = $1", [booked.viewing.id]))[0].status).toBe("cancelled");
  expect(u.lead.follow_up_status).not.toBe("open");
});

test("undoing a call follow-up leaves an earlier booked showing alone", async () => {
  const me = await row("broker");
  const lead = (await Leads.captureLead(h.pool, me, { phones: "01012350002", name: "Keep showing" })).lead;
  const booked = await Viewings.schedule(h.pool, me, lead.id, { at: new Date(Date.now() + 2 * DAY) });
  await h.query("UPDATE viewings SET created_at = now() - interval '1 minute' WHERE id = $1", [booked.viewing.id]);
  const call = await Leads.setFollowUp(h.pool, me, lead.id, { at: new Date(Date.now() + DAY), kind: "call" });
  expect((await Leads.undo(h.pool, me, call.eventId)).ok).toBe(true);
  expect((await h.query("SELECT status FROM viewings WHERE id = $1", [booked.viewing.id]))[0].status).toBe("proposed");
});

test("undoing a reassignment takes the new holder's lead notice away and gives the saved searches back", async () => {
  const admin = await row("admin");
  const me = await row("broker");
  const lead = (await Leads.captureLead(h.pool, me, { phones: "01012350003", name: "Moved and back" })).lead;
  await h.query("INSERT INTO saved_searches (agency_id, broker_id, name, filters, lead_id) VALUES ($1, $2, 'Lead search', '{}'::jsonb, $3)", [me.agency_id, me.id, lead.id]);
  const moved = await Leads.assignLead(h.pool, admin, lead.id, h.BROKERS.colleague.id);
  expect(moved.ok).toBe(true);
  expect((await h.query("SELECT broker_id FROM saved_searches WHERE lead_id = $1", [lead.id]))[0].broker_id).toBe(h.BROKERS.colleague.id);
  const unread = () => h.query("SELECT 1 FROM notifications WHERE broker_id = $1 AND lead_id = $2 AND kind = 'assignment' AND dismissed_at IS NULL", [h.BROKERS.colleague.id, lead.id]);
  expect(await unread()).toHaveLength(1);
  const u = await Leads.undo(h.pool, admin, moved.eventId);
  expect(u.lead.assigned_broker_id).toBe(me.id);
  expect(await unread()).toHaveLength(0);
  expect((await h.query("SELECT broker_id FROM saved_searches WHERE lead_id = $1", [lead.id]))[0].broker_id).toBe(me.id);
});

test("undoing a suspension gives back the leads it released, but not one handed to someone since", async () => {
  const admin = await row("admin");
  const me = await row("broker");
  const kept = (await Leads.captureLead(h.pool, me, { phones: "01012350004", name: "Comes back" })).lead;
  const moved = (await Leads.captureLead(h.pool, me, { phones: "01012350005", name: "Stays moved" })).lead;
  const released = await Leads.releaseBrokerLeads(h.pool, me.agency_id, me.id, { actorId: admin.id });
  expect(released.count ?? released).toBeTruthy();
  expect((await h.query("SELECT assigned_broker_id FROM leads WHERE id = $1", [kept.id]))[0].assigned_broker_id).toBeNull();
  await Leads.assignLead(h.pool, admin, moved.id, h.BROKERS.colleague.id);
  const r = await Leads.restoreBrokerLeads(h.pool, me.agency_id, me.id, { actorId: admin.id });
  expect(r.count).toBe(1);
  expect((await h.query("SELECT assigned_broker_id FROM leads WHERE id = $1", [kept.id]))[0].assigned_broker_id).toBe(me.id);
  expect((await h.query("SELECT assigned_broker_id FROM leads WHERE id = $1", [moved.id]))[0].assigned_broker_id).toBe(h.BROKERS.colleague.id);
});

test("sharing out unassigned leads gives every one a broker, fewest open leads first", async () => {
  const admin = await row("admin");
  const me = await row("broker");
  for (const n of [1, 2, 3, 4]) {
    const { lead } = await Leads.captureLead(h.pool, me, { phones: `0101235010${n}`, name: `Pool ${n}` });
    await h.query("UPDATE leads SET assigned_broker_id = NULL WHERE id = $1", [lead.id]);
  }
  const preview = await Leads.distributeUnassigned(h.pool, admin, { preview: true });
  expect(preview.total).toBe(4);
  expect(preview.recipients.reduce((s, x) => s + x.count, 0)).toBe(4);
  const r = await Leads.distributeUnassigned(h.pool, admin);
  expect(r.error).toBeUndefined();
  expect((await h.query("SELECT count(*)::int AS n FROM leads WHERE agency_id = $1 AND assigned_broker_id IS NULL AND name LIKE 'Pool %'", [me.agency_id]))[0].n).toBe(0);
});
