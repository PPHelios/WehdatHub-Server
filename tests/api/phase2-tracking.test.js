// tests/api/phase2-tracking.test.js — Home and work tracking: showings follow the lead, the calendar lists the holder's
// showings, dashboard tiles use the list's scope, saving one notification setting keeps the other channels.
"use strict";

jest.mock("../../lib/whatsapp", () => require("../harness/fake-whatsapp"));
jest.mock("../../lib/telegram", () => require("../harness/fake-telegram"));
jest.mock("../../lib/ai", () => require("../harness/fake-ai"));
jest.mock("../../lib/supabase", () => require("../harness/fake-supabase"));

const { createHarness, closeHarness } = require("../harness/app");
const { seedSharedHelperFixture, CLOCK, IDS } = require("../fixtures/sharedHelperFixture");
const Viewings = require("../../services/viewings");
const Leads = require("../../services/leads");
const Dash = require("../../services/dashboards");
const Notifications = require("../../lib/notifications");

jest.setTimeout(120000);

let h;
beforeAll(async () => {
  h = await createHarness();
});
beforeEach(async () => {
  await seedSharedHelperFixture(h.pool);
});
afterAll(() => closeHarness());

const broker = async (id) => (await h.query("SELECT * FROM brokers WHERE id = $1", [id]))[0];
const lead = async (name) => (await h.query("SELECT * FROM leads WHERE agency_id = $1 AND name = $2", [IDS.AGENCY_A, name]))[0];
const AT = new Date("2026-12-07T13:00:00Z");
const open = (id) => h.query("SELECT id, status, starts_at FROM viewings WHERE lead_id = $1 AND status IN ('proposed','confirmed','reschedule')", [id]);

test("P2-02 postpone moves the open showing; a lost lead closes it", async () => {
  const mona = await broker(IDS.ACTORS.mona);
  const l = await lead("Abd El Rahman Hassan");
  // No open call here: an open call would stay the follow-up and the postpone would move it, not the showing.
  await h.query("UPDATE leads SET follow_up_status = 'done' WHERE id = $1", [l.id]);
  await Viewings.schedule(h.pool, mona, l.id, { at: AT, version: l.version, now: CLOCK });
  const p = await Leads.postponeFollowUp(h.pool, mona, l.id, { days: 1, now: CLOCK });
  expect(p.ok).toBe(true);
  const rows = await open(l.id);
  expect(rows).toHaveLength(1);
  expect(new Date(rows[0].starts_at).toISOString()).toBe(new Date(AT.getTime() + 86400000).toISOString());
  const cur = await lead("Abd El Rahman Hassan");
  await Leads.setStage(h.pool, mona, l.id, { stage: "lost", lostReason: "price", version: cur.version, now: CLOCK });
  expect(await open(l.id)).toHaveLength(0);
});

test("P2-03 the calendar lists the showings of the leads you hold, not the ones you booked for others", async () => {
  const manager = await broker(IDS.ACTORS.manager);
  const mona = await broker(IDS.ACTORS.mona);
  const l = await lead("Abd El Rahman Hassan");
  await Viewings.schedule(h.pool, manager, l.id, { at: AT, version: l.version, now: CLOCK });
  const range = { from: new Date("2026-12-05T00:00:00Z"), to: new Date("2026-12-20T00:00:00Z") };
  const names = async (b) => (await Viewings.listForBroker(h.pool, b, range)).map((r) => r.name);
  expect(await names(mona)).toContain("Abd El Rahman Hassan");
  expect(await names(manager)).not.toContain("Abd El Rahman Hassan");
});

test("P2-17 a client answer cannot bring a cancelled showing back", async () => {
  const mona = await broker(IDS.ACTORS.mona);
  const l = await lead("Abd El Rahman Hassan");
  const r = await Viewings.schedule(h.pool, mona, l.id, { at: AT, version: l.version, now: CLOCK });
  const token = r.url.split("/").pop();
  await h.query("UPDATE viewings SET status = 'cancelled' WHERE id = $1", [r.viewing.id]);
  expect(await Viewings.respond(h.pool, token, { action: "confirm", now: CLOCK })).toEqual({ error: "gone" });
  expect((await h.query("SELECT status FROM viewings WHERE id = $1", [r.viewing.id]))[0].status).toBe("cancelled");
});

test("P2-07 and P2-08 a team's tiles count the team lead's own leads; top sources stop at the range end", async () => {
  const manager = await broker(IDS.ACTORS.manager);
  const team = await Dash.agencyDashboard(h.pool, manager, { days: 30, now: CLOCK, teamLeadId: IDS.ACTORS.dina });
  const listed = await Leads.listLeads(h.pool, manager, { countOnly: true, teamLeadId: IDS.ACTORS.dina, stage: "new" }, { now: CLOCK });
  expect(team.pipeline.new).toBe(listed.total);
  await h.query("UPDATE leads SET source = 'facebook' WHERE agency_id = $1", [IDS.AGENCY_A]);
  const past = await Dash.agencyDashboard(h.pool, manager, { from: "2026-01-01", to: "2026-01-31", now: CLOCK });
  expect(past.leads).toBe(0);
  expect(past.sources).toEqual([]);
});

test("P2-01 saving the reminder time keeps the other alert channels at their default", async () => {
  const mona = await broker(IDS.ACTORS.mona);
  const out = await Notifications.savePrefs(h.pool, mona, { reminderMinutes: [30] });
  expect(out.channels).toEqual({});
  const after = await broker(IDS.ACTORS.mona);
  await Notifications.savePrefs(h.pool, after, { channels: { follow_up: "app" } });
  expect((await broker(IDS.ACTORS.mona)).notify_prefs.channels).toEqual({ follow_up: "app" });
});
