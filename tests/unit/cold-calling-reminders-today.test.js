// tests/unit/cold-calling-reminders-today.test.js — Task 5: Today Cold Call callbacks, scheduled reminder sweep, and away-broker escalation
"use strict";

jest.mock("../../lib/whatsapp", () => require("../harness/fake-whatsapp"));
jest.mock("../../lib/ai", () => require("../harness/fake-ai"));
jest.mock("../../lib/supabase", () => require("../harness/fake-supabase"));

const { createHarness, closeHarness } = require("../harness/app");
const ColdCalls = require("../../services/coldCalls");
const ColdCallScope = require("../../services/coldCallScope");
const Today = require("../../services/today");
const FollowUpReminders = require("../../services/followUpReminders");

jest.setTimeout(60000);

let h;
let owner;
let manager;
let broker;
let de;

beforeEach(async () => {
  h = await createHarness();
  owner = await h.seedBroker("owner");
  manager = await h.seedBroker("manager");
  broker = (await h.query("SELECT * FROM brokers WHERE id = $1", [h.BROKERS.broker.id]))[0];
  await h.pool.query(
    "INSERT INTO brokers (id, agency_id, phone_number, name, role, is_active, preferred_lang, notify_prefs) VALUES ($1, $2, '201000000088', 'Nada DE', 'data_entry', true, 'en', '{\"quiet\":{\"enabled\":false}}')",
    ["10000000-0000-0000-0000-000000000088", h.AGENCY_A]
  );
  de = (await h.query("SELECT * FROM brokers WHERE id = $1", ["10000000-0000-0000-0000-000000000088"]))[0];
});
afterAll(closeHarness);

test("surfaces due call_back rows on Today for callers including data_entry, and delivers reminders once with away escalation", async () => {
  await ColdCallScope.setDataEntryManage(h.pool, owner, true);
  const now = new Date();
  const dueAt = new Date(now.getTime() + 5 * 60 * 1000); // 5 min ahead when scheduled, due when sweep runs at +10 min

  const pDe = await ColdCalls.planSheet(h.pool, de, { rows: [{ rowNumber: 1, cells: { name: "DE Callback", phone: "01011110001" } }] }, { title: "DE Callbacks", defaultAssigneeId: de.id });
  const sDe = await ColdCalls.createSheet(h.pool, de, pDe);
  const rDe = (await ColdCalls.getSheet(h.pool, de, sDe.sheet.id)).rows[0];
  await ColdCalls.updateRowStatus(h.pool, de, rDe.id, { status: "call_back", callbackAt: dueAt.toISOString(), version: rDe.version }, { now });

  const pBr = await ColdCalls.planSheet(h.pool, manager, { rows: [{ rowNumber: 1, cells: { name: "Away Callback", phone: "01011110002" } }] }, { title: "Broker Callbacks", defaultAssigneeId: broker.id });
  const sBr = await ColdCalls.createSheet(h.pool, manager, pBr);
  const rBr = (await ColdCalls.getSheet(h.pool, broker, sBr.sheet.id)).rows[0];
  await ColdCalls.updateRowStatus(h.pool, broker, rBr.id, { status: "call_back", callbackAt: dueAt.toISOString(), version: rBr.version }, { now });

  // Mark broker away before sweep
  await h.pool.query("UPDATE brokers SET away_until = $2 WHERE id = $1", [broker.id, new Date(now.getTime() + 86400000).toISOString()]);

  const sweepTime = new Date(now.getTime() + 10 * 60 * 1000);

  // Today includes coldCallCallbacks for data_entry while keeping CRM leads empty
  const deToday = await Today.build(h.pool, de, sweepTime);
  expect(deToday.tasks).toEqual([]);
  expect(deToday.counts.coldCallCallbacks).toBe(1);
  expect(deToday.coldCallCallbacks).toHaveLength(1);
  expect(deToday.coldCallCallbacks[0]).toMatchObject({ id: rDe.id, sheetId: sDe.sheet.id, name: "DE Callback" });

  // Sweep notifies data_entry directly and escalates away broker's callback to manager
  const run1 = await FollowUpReminders.coldCallCallbackSweep(h.pool, { now: sweepTime });
  expect(run1.reminded).toBe(2);

  const notifs = await h.query("SELECT broker_id, kind, title FROM notifications WHERE kind = 'cold_call_callback' ORDER BY created_at");
  expect(notifs.some((n) => n.broker_id === de.id)).toBe(true);
  expect(notifs.some((n) => n.broker_id === manager.id && (n.title.includes("إجازة") || n.title.includes("away")))).toBe(true);

  // Second sweep sends 0 (idempotent via callback_reminded_at)
  const run2 = await FollowUpReminders.coldCallCallbackSweep(h.pool, { now: sweepTime });
  expect(run2.reminded).toBe(0);
});
