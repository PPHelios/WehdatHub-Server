// tests/unit/cold-calling-p3.test.js — phase 3 fixes: convert uses the callable number (P3-02), coverage never passes 100%
// (P3-03), the outcome drill-down counts all rows and says when it is capped (P3-04), the callback reminder dials the
// callable number (P3-10).
"use strict";

jest.mock("../../lib/whatsapp", () => require("../harness/fake-whatsapp"));
jest.mock("../../lib/ai", () => require("../harness/fake-ai"));
jest.mock("../../lib/supabase", () => require("../harness/fake-supabase"));

const { createHarness, closeHarness } = require("../harness/app");
const ColdCalls = require("../../services/coldCalls");
const Runs = require("../../services/coldCallRuns");
const Results = require("../../services/coldCallResults");
const UnitOwners = require("../../services/unitOwners");

jest.setTimeout(60000);

let h;
let manager;
let broker;
beforeEach(async () => {
  h = await createHarness();
  manager = await h.seedBroker("manager");
  broker = (await h.query("SELECT * FROM brokers WHERE id = $1", [h.BROKERS.broker.id]))[0];
});
afterAll(closeHarness);

async function sheetWith(n) {
  const rows = Array.from({ length: n }, (_, i) => ({ rowNumber: i + 1, cells: { name: `P${i}`, phone: `0107080${String(9000 + i)}` } }));
  const plan = await ColdCalls.planSheet(h.pool, manager, { rows }, { title: "P3", defaultAssigneeId: broker.id, skipExistingLeads: false });
  const { sheet } = await ColdCalls.createSheet(h.pool, manager, plan);
  return { sheet, rows: (await ColdCalls.getSheet(h.pool, broker, sheet.id)).rows };
}
const fresh = async (id) => ColdCalls.getRow(h.pool, broker, id);
const mark = async (row, status, extra = {}) => (await ColdCalls.updateRowStatus(h.pool, broker, row.id, { status, version: (await fresh(row.id)).version, ...extra })).row;

test("convert: a wrong first number is never stored on the owner, and another owner holding it is left alone", async () => {
  const { rows } = await sheetWith(1);
  const dead = rows[0].phone_e164;
  const good = "+201099990000";
  // Someone else's private owner holds the dead number.
  const vip = await UnitOwners.findOrCreate(h.pool, h.AGENCY_A, { phone: dead, name: "Secret Owner", brokerId: manager.id });
  await h.query("UPDATE unit_owners SET is_private = true, notes = 'keep me' WHERE id = $1", [vip.id]);
  await h.query("UPDATE cold_call_rows SET phone1_wrong = true, phone2_e164 = $2 WHERE id = $1", [rows[0].id, good]);

  const row = await fresh(rows[0].id);
  const conv = await ColdCalls.convertRowToOwner(h.pool, broker, row.id, { version: row.version });
  expect(conv.outcome).toBe("created");
  expect(JSON.stringify(conv)).not.toContain("Secret Owner");
  const [owner] = await h.query("SELECT phones FROM unit_owners WHERE id = $1", [conv.owner.id]);
  expect(owner.phones).toHaveLength(1);
  expect(owner.phones[0].endsWith("1099990000")).toBe(true);
  expect(owner.phones.some((p) => p.endsWith(dead.slice(-10)))).toBe(false);
  expect(conv.owner.id).not.toBe(vip.id);
  expect((await h.query("SELECT notes FROM unit_owners WHERE id = $1", [vip.id]))[0].notes).toBe("keep me");
});

test("coverage stays at or under 100% when called rows were converted afterwards; the drill-down reports all rows", async () => {
  const { sheet, rows } = await sheetWith(3);
  await Runs.startRun(h.pool, manager, sheet.id, "Spring");
  for (const r of rows) await mark(r, "no_answer");
  // Two rows leave the callable pool after being called.
  await h.query("UPDATE cold_call_rows SET status = 'converted' WHERE id = ANY($1::uuid[])", [[rows[0].id, rows[1].id]]);
  const out = await Results.results(h.pool, manager, sheet.id);
  expect(out.attempted).toBe(3);
  expect(out.coverage).toBeLessThanOrEqual(100);
  expect(out.eligible).toBeGreaterThanOrEqual(out.attempted);

  const drill = await Results.outcomeRows(h.pool, manager, sheet.id, { kind: "no_answer", limit: 2 });
  expect(drill.rows).toHaveLength(2);
  expect(drill.total).toBe(3);
  expect(drill.more).toBe(true);
  expect(drill.callers).toEqual([{ name: broker.name, count: 3 }]);
});

describe("P3-18 checks", () => {
  const Today = require("../../services/today");
  const Removals = require("../../services/coldCallRemovals");

  test("Today counts every due callback, not just the 20 it lists", async () => {
    const { sheet, rows } = await sheetWith(25);
    await h.query("UPDATE cold_call_rows SET status = 'call_back', callback_at = now() - interval '1 hour' WHERE sheet_id = $1", [sheet.id]);
    const today = await Today.build(h.pool, broker, new Date());
    expect(rows).toHaveLength(25);
    expect(today.counts.coldCallCallbacks).toBe(25);
  });

  test("a number with a pending removal request is not copied to the CRM", async () => {
    const { rows } = await sheetWith(1);
    await h.query("UPDATE cold_call_rows SET phone2_e164 = '+201099990000' WHERE id = $1", [rows[0].id]);
    expect((await Removals.requestRemoval(h.pool, broker, rows[0].id, { phoneSlot: 1 })).ok).toBe(true);
    const row = await fresh(rows[0].id);
    const conv = await ColdCalls.convertRowToOwner(h.pool, broker, row.id, { version: row.version });
    const [owner] = await h.query("SELECT phones FROM unit_owners WHERE id = $1", [conv.owner.id]);
    expect(owner.phones).toHaveLength(1);
    expect(owner.phones[0].endsWith("1099990000")).toBe(true);
  });

  test("managers hear about a removal request", async () => {
    const { rows } = await sheetWith(1);
    expect((await Removals.requestRemoval(h.pool, broker, rows[0].id, { phoneSlot: 1, reason: "dead" })).ok).toBe(true);
    const n = await h.query("SELECT 1 FROM notifications WHERE broker_id = $1 AND kind = 'manager_alert' AND dedupe_key LIKE 'cc_removal:%'", [manager.id]);
    expect(n).toHaveLength(1);
  });

  test("a row is not skipped because an unassigned row for the same person is a callback", async () => {
    const { rows } = await sheetWith(1);
    const plan = await ColdCalls.planSheet(h.pool, manager, { rows: [{ rowNumber: 1, cells: { name: "Dup", phone: rows[0].phone_e164.replace("+20", "0") } }] }, { title: "Other", skipExistingLeads: false, skipCrossSheetDupes: false });
    const { sheet: other } = await ColdCalls.createSheet(h.pool, manager, plan);
    await h.query("UPDATE cold_call_rows SET status = 'call_back', callback_at = now() + interval '1 day', assigned_broker_id = NULL WHERE sheet_id = $1", [other.id]);
    const next = await ColdCalls.nextRow(h.pool, broker, null);
    expect(next.row?.id).toBe(rows[0].id);
  });

  test("reassigning a sheet lets the new person get the callback reminder", async () => {
    const { sheet, rows } = await sheetWith(1);
    await h.query("UPDATE cold_call_rows SET status = 'call_back', callback_at = now() - interval '1 hour', callback_reminded_at = now() WHERE id = $1", [rows[0].id]);
    const colleague = (await h.query("SELECT id FROM brokers WHERE id = $1", [h.BROKERS.colleague.id]))[0];
    const out = await ColdCalls.assignSheet(h.pool, manager, sheet.id, colleague.id);
    expect(out.ok).toBe(true);
    expect((await h.query("SELECT callback_reminded_at FROM cold_call_rows WHERE id = $1", [rows[0].id]))[0].callback_reminded_at).toBeNull();
  });
});

test("archive hides a sheet from the active list and restore brings it back; only managers can", async () => {
  const { sheet } = await sheetWith(1);
  expect((await ColdCalls.setSheetArchived(h.pool, broker, sheet.id, true)).error).toBe("forbidden");
  const s = (await h.query("SELECT version FROM cold_call_sheets WHERE id = $1", [sheet.id]))[0];
  expect((await ColdCalls.setSheetArchived(h.pool, manager, sheet.id, true, s.version + 5)).conflict).toBe(true);
  expect((await ColdCalls.setSheetArchived(h.pool, manager, sheet.id, true, s.version)).ok).toBe(true);
  expect((await ColdCalls.listSheets(h.pool, manager)).sheets).toHaveLength(0);
  expect((await ColdCalls.listSheets(h.pool, manager, { status: "archived" })).sheets).toHaveLength(1);
  expect((await ColdCalls.setSheetArchived(h.pool, manager, sheet.id, false)).ok).toBe(true);
  expect((await ColdCalls.listSheets(h.pool, manager)).sheets).toHaveLength(1);
});

test("do-not-contact search understands Arabic digits and never returns the whole list for letters", async () => {
  await h.query("INSERT INTO cold_call_do_not_contact (agency_id, phone_e164) VALUES ($1, '+201011112222'), ($1, '+201055556666')", [h.AGENCY_A]);
  const find = async (q) => (await ColdCalls.listDoNotContact(h.pool, manager, { q })).numbers.map((n) => n.phone_e164);
  expect(await find("")).toHaveLength(2);
  expect(await find("٠١٠١١١١٢٢٢٢")).toEqual(["+201011112222"]);
  expect(await find("abc")).toEqual([]);
});
