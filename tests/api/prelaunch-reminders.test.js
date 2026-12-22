// Deleted notifications stay unsent, and a viewing the client asked to move is not reminded at the old time.
"use strict";

jest.mock("../../lib/whatsapp", () => require("../harness/fake-whatsapp"));
jest.mock("../../lib/ai", () => require("../harness/fake-ai"));
jest.mock("../../lib/supabase", () => require("../harness/fake-supabase"));

const request = require("supertest");
const { createHarness, closeHarness } = require("../harness/app");
const Notifications = require("../../lib/notifications");
const Followups = require("../../services/followUpReminders");

jest.setTimeout(120000);

let h;
beforeEach(async () => {
  h = await createHarness();
});
afterAll(closeHarness);

const row = async (who) => (await h.query("SELECT * FROM brokers WHERE id = $1", [h.BROKERS[who].id]))[0];

test("a notification deleted from the Inbox is not delivered later", async () => {
  const broker = await row("broker");
  const now = new Date();
  const { id } = await Notifications.notifyBroker(h.pool, broker, { kind: "follow_up", dedupeKey: "t:1", title: "Call", now, defer: true });
  await Notifications.dismiss(h.pool, broker, id);
  const out = await Notifications.deliverDue(h.pool, { now: new Date(now.getTime() + 3600e3) });
  expect(out.delivered).toBe(0);
});

test("after a reschedule request the old viewing time is not reminded", async () => {
  await h.insertListing({ code: "A-1" });
  const b = h.BROKERS.broker;
  const code = await require("../../lib/webAuth").issueLoginCode(h.pool, { id: b.id, agency_id: b.agency_id });
  const auth = { Authorization: `Bearer ${(await request(h.app.app).post("/api/v1/auth/code/verify").send({ phone: b.phone, code })).body.token}` };
  const lead = (await request(h.app.app).post("/api/v1/leads").set(auth).send({ phone1: "01011112222", name: "Lead", kind: "buyer" })).body.lead;
  const at = new Date(Date.now() + 2 * 86400e3);
  const made = await request(h.app.app).post(`/api/v1/leads/${lead.ref}/viewing`).set(auth).send({ at: at.toISOString(), unitCode: "A-1", version: lead.version });
  expect(made.status).toBe(201);
  await h.query("UPDATE viewings SET status = 'reschedule'");
  await Followups.remindDue(h.pool, { now: new Date(at.getTime() - 30 * 60000) });
  expect(await h.query("SELECT 1 FROM leads WHERE follow_up_reminded_at IS NOT NULL")).toHaveLength(0);
  await h.query("UPDATE viewings SET status = 'confirmed'");
  await Followups.remindDue(h.pool, { now: new Date(at.getTime() - 30 * 60000) });
  expect(await h.query("SELECT 1 FROM leads WHERE follow_up_reminded_at IS NOT NULL")).toHaveLength(1);
});
