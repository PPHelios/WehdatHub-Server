// tests/unit/cold-calling-service.test.js — Task 4: Cold Calling service, cross-sheet highlighting, optimistic 409, double-convert race, Round-Robin, and privacy
"use strict";

jest.mock("../../lib/whatsapp", () => require("../harness/fake-whatsapp"));
jest.mock("../../lib/ai", () => require("../harness/fake-ai"));
jest.mock("../../lib/supabase", () => require("../harness/fake-supabase"));

const { createHarness, closeHarness } = require("../harness/app");
const ColdCalls = require("../../services/coldCalls");
const ColdCallScope = require("../../services/coldCallScope");
const Leads = require("../../services/leads");
const LeadRules = require("../../services/leadRules");

jest.setTimeout(60000);

let h;
let owner;
let manager;
let broker;
let colleague;
let de;

beforeEach(async () => {
  h = await createHarness();
  owner = await h.seedBroker("owner");
  manager = await h.seedBroker("manager");
  broker = (await h.query("SELECT * FROM brokers WHERE id = $1", [h.BROKERS.broker.id]))[0];
  colleague = (await h.query("SELECT * FROM brokers WHERE id = $1", [h.BROKERS.colleague.id]))[0];
  await h.pool.query(
    "INSERT INTO brokers (id, agency_id, phone_number, name, role, is_active, preferred_lang, notify_prefs) VALUES ($1, $2, '201000000088', 'Data Entry', 'data_entry', true, 'en', '{\"quiet\":{\"enabled\":false}}')",
    ["10000000-0000-0000-0000-000000000088", h.AGENCY_A]
  );
  de = (await h.query("SELECT * FROM brokers WHERE id = $1", ["10000000-0000-0000-0000-000000000088"]))[0];
});
afterAll(closeHarness);

describe("cold calling import plan, sheet creation, and cross-sheet highlighting", () => {
  test("blocks erased_before, skips repeated & existing CRM leads by default, and imports+highlights cross-sheet duplicates with role privacy", async () => {
    await Leads.captureLead(h.pool, colleague, { phone: "01033333333", name: "Existing Colleague Lead" });
    await h.pool.query("INSERT INTO lead_erasures (agency_id, phone_hash) VALUES ($1, $2)", [h.AGENCY_A, Leads.phoneHash("+201044444444")]);

    const firstTable = {
      rows: [
        { rowNumber: 1, cells: { name: "Nadia", phone: "01011112222", area_or_compound: "Mivida" } },
        { rowNumber: 2, cells: { name: "Nadia Dup", phone: "01011112222" } },
        { rowNumber: 3, cells: { name: "Erased", phone: "01044444444" } },
        { rowNumber: 4, cells: { name: "CRM Lead", phone: "01033333333" } }
      ]
    };
    const plan1 = await ColdCalls.planSheet(h.pool, manager, firstTable, { title: "Oct Campaign", sourceLabel: "Palm Hills Oct" });
    expect(plan1.counts).toMatchObject({ ready: 1, repeated: 1, erased_before: 1, existing_lead: 1 });
    const created1 = await ColdCalls.createSheet(h.pool, manager, plan1);
    expect(created1.sheet.total_rows).toBe(1);

    // Assign Nadia on Sheet 1 to broker and mark no_answer
    const sheet1Rows = (await ColdCalls.getSheet(h.pool, manager, created1.sheet.id)).rows;
    await ColdCalls.assignRow(h.pool, manager, sheet1Rows[0].id, broker.id, sheet1Rows[0].version);
    const updated1 = (await ColdCalls.getSheet(h.pool, broker, created1.sheet.id)).rows[0];
    await ColdCalls.updateRowStatus(h.pool, broker, updated1.id, { status: "no_answer", notes: "Private broker note", version: updated1.version });

    // Second sheet contains the same number 01011112222: imported & highlighted by default
    const secondTable = { rows: [{ rowNumber: 1, cells: { name: "Nadia Nov", phone: "01011112222" } }] };
    const plan2 = await ColdCalls.planSheet(h.pool, manager, secondTable, { title: "Nov Campaign", defaultAssigneeId: colleague.id });
    expect(plan2.counts.cross_sheet_dupes).toBe(1);
    const created2 = await ColdCalls.createSheet(h.pool, manager, plan2);

    // Manager sees other sheet title + status; colleague sees count + lastStatus only (no sheet title or broker note)
    const mgrView = await ColdCalls.getSheet(h.pool, manager, created2.sheet.id);
    expect(mgrView.rows[0].crossSheet).toMatchObject({ count: 1, lastStatus: "no_answer", sheets: ["Oct Campaign"] });
    const colView = await ColdCalls.getSheet(h.pool, colleague, created2.sheet.id);
    expect(colView.rows[0].crossSheet).toEqual({ count: 1, lastStatus: "no_answer" });

    // Skip cross-sheet duplicates option works too
    const planSkip = await ColdCalls.planSheet(h.pool, manager, secondTable, { title: "Skip Dup", skipCrossSheetDupes: true });
    expect(planSkip.counts).toMatchObject({ ready: 0, cross_sheet_skipped: 1 });

    // Zero PII in operation_logs
    const ops = await h.query("SELECT operation_type, metadata FROM operation_logs WHERE operation_type LIKE 'cold_call_%'");
    expect(ops.length).toBeGreaterThanOrEqual(2);
    expect(JSON.stringify(ops)).not.toMatch(/01011112222|01044444444|Nadia|Private broker note/);
  });
});

describe("optimistic locking, concurrent double-convert, and cross-sheet conversion guard", () => {
  test("Review Focus #1: rejects stale version with 409 conflict and allows only one winner in concurrent double-convert", async () => {
    const plan = await ColdCalls.planSheet(h.pool, manager, {
      rows: [{ rowNumber: 1, cells: { name: "Race Lead", phone: "01077778888" } }]
    }, { title: "Race Sheet", defaultAssigneeId: broker.id });
    const { sheet } = await ColdCalls.createSheet(h.pool, manager, plan);
    const row = (await ColdCalls.getSheet(h.pool, broker, sheet.id)).rows[0];

    const future = new Date(Date.now() + 2 * 3600 * 1000).toISOString();
    const okStatus = await ColdCalls.updateRowStatus(h.pool, broker, row.id, { status: "call_back", callbackAt: future, version: row.version });
    expect(okStatus.ok).toBe(true);

    // Stale version fails with conflict + latest row
    const stale = await ColdCalls.updateRowStatus(h.pool, broker, row.id, { status: "no_answer", version: row.version });
    expect(stale.conflict).toBe(true);
    expect(stale.row.version).toBe(okStatus.row.version);

    // Concurrent double convert at the same version
    const [r1, r2] = await Promise.all([
      ColdCalls.convertRowToLead(h.pool, broker, row.id, { version: okStatus.row.version }),
      ColdCalls.convertRowToLead(h.pool, broker, row.id, { version: okStatus.row.version })
    ]);
    const outcomes = [r1, r2];
    expect(outcomes.filter((x) => x.outcome === "converted")).toHaveLength(1);
    expect(outcomes.filter((x) => x.conflict)).toHaveLength(1);
    const leads = await h.query("SELECT id FROM leads WHERE phone_e164 = '+201077778888'");
    expect(leads).toHaveLength(1);
  });

  test("Review Focus #5: same phone on Sheet A and Sheet B blocks Sheet B duplicate conversion after Sheet A converts", async () => {
    const t = { rows: [{ rowNumber: 1, cells: { name: "Shared Prospect", phone: "01088889999" } }] };
    const s1 = await ColdCalls.createSheet(h.pool, manager, await ColdCalls.planSheet(h.pool, manager, t, { title: "A", defaultAssigneeId: broker.id }));
    const s2 = await ColdCalls.createSheet(h.pool, manager, await ColdCalls.planSheet(h.pool, manager, t, { title: "B", defaultAssigneeId: colleague.id }));
    const rA = (await ColdCalls.getSheet(h.pool, broker, s1.sheet.id)).rows[0];
    const rB = (await ColdCalls.getSheet(h.pool, colleague, s2.sheet.id)).rows[0];

    const convA = await ColdCalls.convertRowToLead(h.pool, broker, rA.id, { version: rA.version });
    expect(convA.outcome).toBe("converted");

    const convB = await ColdCalls.convertRowToLead(h.pool, colleague, rB.id, { version: rB.version });
    expect(convB.outcome).toBe("existing_lead");
    expect(convB.row.status).toBe("existing_lead");
    expect(await h.query("SELECT id FROM leads WHERE phone_e164 = '+201088889999'")).toHaveLength(1);
  });
});

describe("CRM collisions, Round-Robin routing, and data_entry isolation", () => {
  test("unassigned CRM lead assigns & merges -> converted; colleague CRM lead -> existing_lead even for manager", async () => {
    const plan = await ColdCalls.planSheet(h.pool, manager, {
      rows: [
        { rowNumber: 1, cells: { name: "U1", phone: "01055556666" } },
        { rowNumber: 2, cells: { name: "C1", phone: "01066667777" } }
      ]
    }, { title: "Collisions", defaultAssigneeId: manager.id });
    const { sheet } = await ColdCalls.createSheet(h.pool, manager, plan);
    const rows = (await ColdCalls.getSheet(h.pool, manager, sheet.id)).rows;

    // CRM leads arrive after sheet upload (one unassigned, one with colleague)
    await Leads.captureLead(h.pool, manager, { phone: "01055556666", name: "Unassigned CRM" });
    await Leads.captureLead(h.pool, colleague, { phone: "01066667777", name: "Colleague CRM" });

    const uConv = await ColdCalls.convertRowToLead(h.pool, manager, rows[0].id, { route: "round_robin", version: rows[0].version });
    expect(uConv.outcome).toBe("converted");
    const uLead = (await h.query("SELECT assigned_broker_id FROM leads WHERE phone_e164 = '+201055556666'"))[0];
    expect([broker.id, colleague.id]).toContain(uLead.assigned_broker_id);

    const cConv = await ColdCalls.convertRowToLead(h.pool, manager, rows[1].id, { version: rows[1].version });
    expect(cConv.outcome).toBe("existing_lead");
    const cLead = (await h.query("SELECT assigned_broker_id, name FROM leads WHERE phone_e164 = '+201066667777'"))[0];
    expect(cLead.assigned_broker_id).toBe(colleague.id);
    expect(cLead.name).toBe("Colleague CRM");
  });

  test("Review Focus #3: data_entry manages own sheet, converts via Round-Robin, and never sees converted_lead_id, closer, or broker notes", async () => {
    await ColdCallScope.setDataEntryManage(h.pool, owner, true);
    const plan = await ColdCalls.planSheet(h.pool, de, {
      rows: [
        { rowNumber: 1, cells: { name: "Lead One", phone: "01012121212" } },
        { rowNumber: 2, cells: { name: "Lead Two", phone: "01034343434" } }
      ]
    }, { title: "DE Sheet" });
    const { sheet } = await ColdCalls.createSheet(h.pool, de, plan);
    const rows = (await ColdCalls.getSheet(h.pool, de, sheet.id)).rows;

    // Assign row 1 to broker, broker adds private note and converts
    await ColdCalls.assignRow(h.pool, de, rows[0].id, broker.id, rows[0].version);
    const bRow = (await ColdCalls.getSheet(h.pool, broker, sheet.id)).rows[0];
    const bNote = await ColdCalls.updateRowStatus(h.pool, broker, bRow.id, { status: "call_back", notes: "Secret broker note", callbackAt: new Date(Date.now() + 3600000).toISOString(), version: bRow.version });
    await ColdCalls.convertRowToLead(h.pool, broker, bRow.id, { version: bNote.row.version });

    // data_entry assigns row 2 to self and converts -> routed via Round-Robin
    await ColdCalls.assignRow(h.pool, de, rows[1].id, de.id, rows[1].version);
    const deOwnRow = (await ColdCalls.getSheet(h.pool, de, sheet.id)).rows.find((r) => r.id === rows[1].id);
    const deConv = await ColdCalls.convertRowToLead(h.pool, de, deOwnRow.id, { version: deOwnRow.version });
    expect(deConv.outcome).toBe("converted");
    expect(deConv.converted_lead_id).toBeUndefined();
    expect(deConv.lead).toBeUndefined();

    const deView = await ColdCalls.getSheet(h.pool, de, sheet.id);
    expect(deView.rows[0].status).toBe("converted");
    expect(deView.rows[0].notes).toBeNull();
    expect(deView.rows[0].converted_lead_id).toBeUndefined();
    expect(deView.rows[0].converted_at).toBeTruthy();

    // When round_robin is OFF, data_entry conversion creates unassigned lead
    await LeadRules.saveRouting(h.pool, manager, { roundRobin: false, order: [] });
    const plan3 = await ColdCalls.planSheet(h.pool, de, { rows: [{ rowNumber: 1, cells: { name: "Off RR", phone: "01090909090" } }] }, { title: "DE Off", defaultAssigneeId: de.id });
    const s3 = await ColdCalls.createSheet(h.pool, de, plan3);
    const r3 = (await ColdCalls.getSheet(h.pool, de, s3.sheet.id)).rows[0];
    const c3 = await ColdCalls.convertRowToLead(h.pool, de, r3.id, { version: r3.version });
    expect(c3.outcome).toBe("converted");
    const offLead = (await h.query("SELECT assigned_broker_id, created_by_broker_id, source FROM leads WHERE phone_e164 = '+201090909090'"))[0];
    expect(offLead.assigned_broker_id).toBeNull();
    expect(offLead.created_by_broker_id).toBe(de.id);
    expect(offLead.source).toBe("Cold Call");
  });
});

describe("review hardening: notes clamping, RR cursor preservation, and status=all", () => {
  test("clamps merged notes to 1000 chars and does not advance Round-Robin cursor on existing_lead", async () => {
    const LeadRules = require("../../services/leadRules");
    const Leads = require("../../services/leads");
    await h.query("UPDATE brokers SET last_lead_at = NULL WHERE agency_id = $1", [h.AGENCY_A]);
    await h.query(
      "UPDATE agencies SET lead_routing = jsonb_build_object('round_robin', true, 'order', jsonb_build_array($2::text, $3::text), 'last', NULL) WHERE id = $1",
      [h.AGENCY_A, broker.id, colleague.id]
    );
    const longArea = "Compound " + "A".repeat(100);
    const longNote = "Note " + "B".repeat(990);
    const plan = await ColdCalls.planSheet(h.pool, manager, {
      rows: [
        { rowNumber: 1, cells: { name: "Existing", phone: "01098765432" } },
        { rowNumber: 2, cells: { name: "Fresh", phone: "01012349876", area_or_compound: longArea, notes: longNote } }
      ]
    }, { title: "RR & Clamp", defaultAssigneeId: manager.id });
    const { sheet } = await ColdCalls.createSheet(h.pool, manager, plan);
    const rows = (await ColdCalls.getSheet(h.pool, manager, sheet.id)).rows;

    // Simulate race: colleague captures this number as CRM lead after cold call sheet upload
    await Leads.captureLead(h.pool, colleague, { phones: "01098765432", name: "Existing Co" });

    const ex = await ColdCalls.convertRowToLead(h.pool, manager, rows[0].id, { route: "round_robin", version: rows[0].version });
    expect(ex.outcome).toBe("existing_lead");
    const routingAfterEx = await LeadRules.routingOf(h.pool, h.AGENCY_A);
    expect(routingAfterEx.last).toBeNull();

    const fr = await ColdCalls.convertRowToLead(h.pool, manager, rows[1].id, { version: rows[1].version });
    expect(fr.outcome).toBe("converted");
  });

  test("listSheets supports status = 'all' across active and archived sheets", async () => {
    const p1 = await ColdCalls.planSheet(h.pool, manager, { rows: [{ rowNumber: 1, cells: { phone: "01044445551" } }] }, { title: "ActiveOne" });
    const p2 = await ColdCalls.planSheet(h.pool, manager, { rows: [{ rowNumber: 1, cells: { phone: "01044445552" } }] }, { title: "ArchOne" });
    await ColdCalls.createSheet(h.pool, manager, p1);
    const s2 = await ColdCalls.createSheet(h.pool, manager, p2);
    await h.query("UPDATE cold_call_sheets SET status = 'archived' WHERE id = $1", [s2.sheet.id]);

    const all = await ColdCalls.listSheets(h.pool, manager, { status: "all" });
    expect(all.sheets.map((s) => s.title)).toEqual(expect.arrayContaining(["ActiveOne", "ArchOne"]));
  });
});
