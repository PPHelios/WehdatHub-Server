// tests/crm/reminder-atomic.test.js — The "reminded" stamp and the notification row are written together; sending
// happens after commit; a row left unsent is recovered by deliverDue under the same rules as the normal path.
"use strict";

jest.mock("../../lib/whatsapp", () => require("../harness/fake-whatsapp"));
jest.mock("../../lib/telegram", () => require("../harness/fake-telegram"));
jest.mock("../../lib/ai", () => require("../harness/fake-ai"));
jest.mock("../../lib/supabase", () => require("../harness/fake-supabase"));

const { resetConfig } = require("../../config");
const { createHarness, closeHarness } = require("../harness/app");
const Leads = require("../../services/leads");
const Reminders = require("../../services/followUpReminders");
const Notifications = require("../../lib/notifications");
const Stages = require("../../domain/leadStages");

jest.setTimeout(90000);

let h;
beforeAll(() => {
  process.env.TELEGRAM_BOT_TOKEN = "123:test";
  resetConfig();
});
afterAll(() => {
  delete process.env.TELEGRAM_BOT_TOKEN;
  resetConfig();
});
beforeEach(async () => {
  h = await createHarness();
  await h.query("DROP TRIGGER IF EXISTS zz_boom ON notifications");
  await h.Push.subscribe(h.pool, h.BROKERS.broker);
  await h.Push.subscribe(h.pool, h.BROKERS.colleague);
});
afterAll(closeHarness);

const row = async (who) => (await h.query("SELECT * FROM brokers WHERE id = $1", [h.BROKERS[who].id]))[0];
const day = (hour) => Stages.cairoDayAt(new Date(), 2, hour);
const later = (d, minutes) => new Date(d.getTime() + minutes * 60000);
const sentTo = (who) => h.Push.sent.filter((m) => m.endpoint === `https://push.example.test/${h.BROKERS[who].id}`); // alerts are pushes now
const buttonIds = (m) => (m.keyboard || []).flat().map((b) => b.callback_data);
const rowsOf = (who) => h.query("SELECT * FROM notifications WHERE broker_id = $1 ORDER BY id", [h.BROKERS[who].id]);

/** A database error on one broker's notification rows (op: INSERT = cannot be written, UPDATE = cannot be sent). */
async function breakRows(who, op) {
  await h.query("CREATE OR REPLACE FUNCTION zz_boom() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'boom'; END $$");
  await h.query(`CREATE TRIGGER zz_boom BEFORE ${op} ON notifications FOR EACH ROW WHEN (NEW.broker_id = '${h.BROKERS[who].id}') EXECUTE FUNCTION zz_boom()`);
  return () => h.query("DROP TRIGGER zz_boom ON notifications");
}

let phone = 0;
async function lead(who) {
  return (await Leads.captureLead(h.pool, await row(who), { phones: `0101234${String(5000 + ++phone)}`, name: `Client ${phone}` })).lead;
}
const set = (id, sql, params = []) => h.query(`UPDATE leads SET ${sql} WHERE id = $1`, [id, ...params]);

// Each sweep: make one lead due, and the column that says "already reminded".
const SWEEPS = {
  remindDue: { stamp: "follow_up_reminded_at", due: async (l, now) => set(l.id, "follow_up_status = 'open', next_follow_up_at = $2", [now]) },
  nudgeUntouched: { stamp: "nudged_at", due: async (l, now) => set(l.id, "stage = 'new', created_at = $2", [later(now, -25 * 60)]) },
  nudgeInterested: { stamp: "interest_nudged_at", due: async (l, now) => set(l.id, "stage = 'interested', last_activity_at = $2", [later(now, -25 * 60)]) },
  nudgePostViewing: { stamp: "post_viewing_nudged_at", due: async (l, now) => set(l.id, "follow_up_status = 'open', follow_up_kind = 'viewing', next_follow_up_at = $2, last_activity_at = $3", [later(now, -180), later(now, -240)]) },
  nudgeLinkSilence: {
    stamp: "link_silence_nudged_at",
    due: async (l, now) => {
      await set(l.id, "last_activity_at = $2", [later(now, -600)]);
      await h.query("INSERT INTO lead_events (agency_id, lead_id, kind, created_at) VALUES ($1, $2, 'share_opened', $3)", [l.agency_id, l.id, later(now, -180)]);
    }
  }
};

test.each(Object.keys(SWEEPS))("%s: a row that cannot be written leaves the lead unstamped and does not stop the other brokers", async (name) => {
  const { stamp, due } = SWEEPS[name];
  const now = day(12);
  const mine = await lead("broker");
  const theirs = await lead("colleague");
  await due(mine, now);
  await due(theirs, now);
  const stampOf = async (l) => (await h.query(`SELECT ${stamp} AS s FROM leads WHERE id = $1`, [l.id]))[0].s;

  const heal = await breakRows("broker", "INSERT");
  await Reminders[name](h.pool, { now });
  expect(await stampOf(mine)).toBeNull();
  expect(await stampOf(theirs)).not.toBeNull();
  expect(sentTo("colleague")).toHaveLength(1);

  await heal();
  await Reminders[name](h.pool, { now: later(now, 1) });
  expect(await stampOf(mine)).not.toBeNull();
  expect(sentTo("broker")).toHaveLength(1);
  expect(sentTo("colleague")).toHaveLength(1);
});

test("coldCallCallbackSweep: same, for cold-call rows", async () => {
  const now = day(12);
  const [sheet] = await h.query("INSERT INTO cold_call_sheets (agency_id, title) VALUES ($1, 'S') RETURNING id", [h.AGENCY_A]);
  const add = async (who, n) =>
    (await h.query("INSERT INTO cold_call_rows (agency_id, sheet_id, row_num, phone_e164, assigned_broker_id, status, callback_at) VALUES ($1, $2, $3, $4, $5, 'call_back', $6) RETURNING id", [h.AGENCY_A, sheet.id, n, `20101111000${n}`, h.BROKERS[who].id, now]))[0].id;
  const mine = await add("broker", 1);
  const theirs = await add("colleague", 2);
  const stampOf = async (id) => (await h.query("SELECT callback_reminded_at AS s FROM cold_call_rows WHERE id = $1", [id]))[0].s;

  await breakRows("broker", "INSERT");
  await Reminders.coldCallCallbackSweep(h.pool, { now });
  expect(await stampOf(mine)).toBeNull();
  expect(await stampOf(theirs)).not.toBeNull();
  expect(sentTo("colleague")).toHaveLength(1);
});

test("a reminder written but not sent is delivered later by deliverDue, once, even in quiet hours", async () => {
  await h.query(`UPDATE brokers SET notify_prefs = '{"quiet":{"enabled":true,"start":22,"end":8}}' WHERE id = $1`, [h.BROKERS.broker.id]);
  const l = await lead("broker");
  const now = day(23);
  await SWEEPS.remindDue.due(l, now);

  const heal = await breakRows("broker", "UPDATE"); // the server "stops" before sending
  await Reminders.remindDue(h.pool, { now });
  await heal();
  expect(await rowsOf("broker")).toEqual([expect.objectContaining({ status: "pending", urgent: true })]);
  expect(sentTo("broker")).toHaveLength(0);

  await Notifications.deliverDue(h.pool, { now: later(now, 1) }); // too fresh: the sweep may still be sending
  expect(sentTo("broker")).toHaveLength(0);
  await Notifications.deliverDue(h.pool, { now: later(now, 6) });
  await Notifications.deliverDue(h.pool, { now: later(now, 20) });
  expect(sentTo("broker")).toHaveLength(1);
  expect(buttonIds(sentTo("broker")[0])).toEqual([]); // no buttons: the bot no longer handles taps
});

describe("recovery of a pending row obeys the normal rules", () => {
  const pending = (key, extra = {}) => {
    const r = { urgent: false, push: null, claimed_at: null, ...extra };
    return h.query(
      "INSERT INTO notifications (agency_id, broker_id, kind, dedupe_key, title, body, urgent, push, claimed_at, created_at) VALUES ($1, $2, $3, $4, 't', 'b', $5, $6, $7, $8)",
      [h.AGENCY_A, h.BROKERS.broker.id, r.kind || "follow_up", key, r.urgent, r.push, r.claimed_at, later(day(23), -10)]
    );
  };
  const recover = async () => {
    await Notifications.deliverDue(h.pool, { now: day(23) });
    return (await rowsOf("broker"))[0];
  };
  const prefs = (json) => h.query("UPDATE brokers SET notify_prefs = $2 WHERE id = $1", [h.BROKERS.broker.id, json]);

  test("switched off by the manager: kept in the inbox", async () => {
    await prefs({ off: ["follow_up"] });
    await pending("a", { urgent: true });
    expect(await recover()).toMatchObject({ status: "skipped", reason: "switched_off" });
    expect(sentTo("broker")).toHaveLength(0);
  });
  test("batched frequency: waits for its slot", async () => {
    await prefs({ frequency: { match: "daily" } });
    await pending("a", { kind: "match" });
    expect(await recover()).toMatchObject({ status: "held", reason: "batched" });
    expect(sentTo("broker")).toHaveLength(0);
  });
  test("not urgent in quiet hours: held", async () => {
    await prefs({ quiet: { enabled: true, start: 22, end: 8 } });
    await pending("a");
    expect(await recover()).toMatchObject({ status: "held", reason: "quiet_hours" });
  });
  test("two rows: one now, the next merged", async () => {
    await pending("a", { urgent: true });
    await pending("b", { urgent: true });
    await recover();
    expect((await rowsOf("broker")).map((r) => r.status)).toEqual(["sent", "queued"]);
    expect(sentTo("broker")).toHaveLength(1);
  });
  test("a row someone is sending right now is left alone", async () => {
    await pending("a", { urgent: true, claimed_at: later(day(23), -1) });
    expect(await recover()).toMatchObject({ status: "pending" });
    expect(sentTo("broker")).toHaveLength(0);
  });
  test("a row from before the payload columns is still delivered", async () => {
    await prefs({ quiet: { enabled: false } });
    await pending("a");
    expect(await recover()).toMatchObject({ status: "sent", reason: "recovered" });
    expect(buttonIds(sentTo("broker")[0])).toEqual([]);
  });
});

test("lease reminders: a row that cannot be written leaves the lease unclaimed", async () => {
  const Leases = require("../../services/leases");
  const now = day(12);
  const unit = await h.insertListing({ agency_id: h.AGENCY_A, broker_id: h.BROKERS.broker.id, listing_type: "rent", code: "ZZ-1" });
  await h.query("INSERT INTO leases (agency_id, listing_id, broker_id, start_date, months, remind) VALUES ($1, $2, $3, $4, 12, true)", [h.AGENCY_A, unit.id, h.BROKERS.broker.id, later(now, -330 * 24 * 60).toISOString().slice(0, 10)]);
  await breakRows("broker", "INSERT");
  await Leases.remindDue(h.pool, { now });
  expect((await h.query("SELECT reminded FROM leases"))[0].reminded).toEqual([]);
});
