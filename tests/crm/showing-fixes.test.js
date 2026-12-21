// tests/crm/showing-fixes.test.js — Two showing bugs (Dec 21 review): a merge must not leave the client with two open showings,
// and setting a call after a showing must not stop the "how did the showing go?" reminder.
"use strict";

jest.mock("../../lib/whatsapp", () => require("../harness/fake-whatsapp"));
jest.mock("../../lib/ai", () => require("../harness/fake-ai"));
jest.mock("../../lib/supabase", () => require("../harness/fake-supabase"));

const { createHarness, closeHarness } = require("../harness/app");
const Leads = require("../../services/leads");
const Viewings = require("../../services/viewings");
const LeadMerge = require("../../services/leadMerge");
const Reminders = require("../../services/followUpReminders");

jest.setTimeout(90000);

let h;
beforeEach(async () => {
  h = await createHarness();
});
afterAll(closeHarness);

const row = async (who) => (await h.query("SELECT * FROM brokers WHERE id = $1", [h.BROKERS[who].id]))[0];
const DAY = 86400000;

test("merging two records that each have a booked showing keeps one open: the one the kept follow-up points to", async () => {
  const me = await row("broker");
  const a = (await Leads.captureLead(h.pool, me, { phones: "01012340001", name: "Sara" })).lead;
  const b = (await Leads.captureLead(h.pool, me, { phones: "01012340002", name: "Sara again" })).lead;
  const va = await Viewings.schedule(h.pool, me, a.id, { at: new Date(Date.now() + 2 * DAY) });
  const vb = await Viewings.schedule(h.pool, me, b.id, { at: new Date(Date.now() + 3 * DAY) });
  const [ka, kb] = (await h.query("SELECT version FROM leads WHERE id = ANY($1::uuid[]) ORDER BY ref", [[a.id, b.id]])).map((r) => r.version);
  const r = await LeadMerge.merge(h.pool, await row("admin"), a.id, b.id, { confirm: `L-${String(b.ref).padStart(4, "0")}`, keepVersion: ka, dropVersion: kb, followUpChoice: "keep" });
  expect(r.error).toBeUndefined();
  const open = await h.query("SELECT id FROM viewings WHERE lead_id = $1 AND status IN ('proposed', 'confirmed', 'reschedule')", [a.id]);
  expect(open.map((v) => v.id)).toEqual([va.viewing.id]);
  expect((await h.query("SELECT status FROM viewings WHERE id = $1", [vb.viewing.id]))[0].status).toBe("cancelled");
});

test("a call set after a booked showing keeps the post-showing reminder", async () => {
  const me = await row("broker");
  const lead = (await Leads.captureLead(h.pool, me, { phones: "01012340003", name: "Omar" })).lead;
  const showing = await Viewings.schedule(h.pool, me, lead.id, { at: new Date(Date.now() + DAY) });
  const at = new Date(Date.now() - 3 * 3600 * 1000);
  // The showing happened three hours ago; a call for tomorrow was set before it, and nothing was logged after it.
  await h.query("UPDATE viewings SET starts_at = $2, created_at = $3 WHERE id = $1", [showing.viewing.id, at.toISOString(), new Date(at.getTime() - DAY).toISOString()]);
  await h.query(
    "UPDATE leads SET follow_up_status = 'open', follow_up_kind = 'call', next_follow_up_at = $2, last_activity_at = $3 WHERE id = $1",
    [lead.id, new Date(Date.now() + DAY).toISOString(), new Date(at.getTime() - 3600000).toISOString()]
  );
  expect((await Reminders.nudgePostViewing(h.pool, { now: new Date() })).nudged).toBe(1);
});
