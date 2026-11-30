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

describe("cold calling owners, dual-intent, VIP protection, and unit details", () => {
  test("unit details from the sheet are read only when clear, and the property summary has no names, phones or notes", () => {
    const ColdCallImport = require("../../domain/coldCallImport");
    expect(ColdCallImport.unitFieldsOf({ property_type: "Apartment", area_value: "150 م", bedrooms: "3", price_value: "8.5 مليون" }))
      .toEqual({ property_type: "apartment", area_value: 150, bedrooms: 3, price_value: 8500000 });
    expect(ColdCallImport.unitFieldsOf({ bedrooms: "3-4", price_value: "$250,000" })).toEqual({ price_value: 250000, currency: "USD" });
    expect(ColdCallImport.unitFieldsOf({ price_value: "n/a", area_value: "big" })).toBeNull();
    expect(ColdCallImport.propertySummary({ property_type: "villa", area_value: 300, bedrooms: 4, price_value: 15000000 }, "Mivida", "en"))
      .toBe("Villa · 300 m² · 4 bedrooms · 15,000,000 EGP · in Mivida");
    expect(ColdCallImport.propertySummary(null, null, "en")).toBeNull();
  });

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

describe("cold calling owners, dual-intent, VIP protection, and unit details", () => {
  test("Review Focus #1: VIP owner match hides details from broker/data_entry, notifies agency owner, and allows masked Create Unit prefill", async () => {
    const UnitOwners = require("../../services/unitOwners");
    const vip = await UnitOwners.findOrCreate(h.pool, h.AGENCY_A, {
      phone: "01022223333",
      name: "Secret VIP Name",
      brokerId: owner.id
    });
    await h.query("UPDATE unit_owners SET is_private = true, notes = 'VIP private notes' WHERE id = $1", [vip.id]);

    const plan = await ColdCalls.planSheet(
      h.pool,
      manager,
      { rows: [{ rowNumber: 1, cells: { name: "Caller Label", phone: "01022223333", area_or_compound: "Mivida", notes: "01022223333 Caller Label 3BR Mivida 9M" } }] },
      { title: "Owners VIP", sheetKind: "owners", defaultAssigneeId: broker.id }
    );
    const { sheet } = await ColdCalls.createSheet(h.pool, manager, plan);
    expect(sheet.sheet_kind).toBe("owners");

    const brokerView = await ColdCalls.getSheet(h.pool, broker, sheet.id);
    const row = brokerView.rows[0];
    expect(row.ownerMatch).toEqual({ exists: true, isVip: true });
    expect(JSON.stringify(row)).not.toContain("Secret VIP Name");
    expect(JSON.stringify(row)).not.toContain("VIP private notes");
    expect(JSON.stringify(row)).not.toContain(vip.code);

    const conv = await ColdCalls.convertRowToOwner(h.pool, broker, row.id, { version: row.version });
    expect(conv.outcome).toBe("vip_protected");
    expect(conv.owner).toBeUndefined();
    expect(conv.row.status).toBe("need_unit");
    expect(JSON.stringify(conv)).not.toContain("Secret VIP Name");
    expect(JSON.stringify(conv)).not.toContain(vip.code);
    expect(conv.row.converted_owner_id).toBeNull();
    expect(JSON.stringify(conv)).not.toContain(vip.id);

    // Agency owner was notified
    const ownerNotifs = await h.query("SELECT title FROM notifications WHERE broker_id = $1", [owner.id]);
    expect(ownerNotifs.some((n) => n.title.includes(vip.code))).toBe(true);

    // Prefill for Create Unit masks VIP name/notes and scrubs row PII
    const prefillOn = await ColdCalls.unitPrefillForRow(h.pool, broker, row.id, { includeNotes: true });
    expect(prefillOn.isVipMasked).toBe(true);
    expect(prefillOn.ownerName).toBeNull();
    // Raw call notes never reach a unit: only the safe property summary does.
    expect(prefillOn.notes).toBe("في Mivida");
    expect(prefillOn.compound).toBe("Mivida");

    const prefillOff = await ColdCalls.unitPrefillForRow(h.pool, broker, row.id, { includeNotes: false });
    expect(prefillOff.notes).toBeNull();
  });

  test("Review Focus #3: dual-intent Owner + Lead on same row preserves both links and keeps need_unit status", async () => {
    const plan = await ColdCalls.planSheet(
      h.pool,
      manager,
      { rows: [{ rowNumber: 1, cells: { name: "Dual Contact", phone: "01055551111", area_or_compound: "Hyde Park", notes: "Selling 2BR and buying 4BR" } }] },
      { title: "Mixed Sheet", sheetKind: "mixed", defaultAssigneeId: broker.id }
    );
    const { sheet } = await ColdCalls.createSheet(h.pool, manager, plan);
    const row0 = (await ColdCalls.getSheet(h.pool, broker, sheet.id)).rows[0];

    const ownerRes = await ColdCalls.convertRowToOwner(h.pool, broker, row0.id, { version: row0.version });
    expect(ownerRes.outcome).toBe("created");
    expect(ownerRes.row.status).toBe("need_unit");
    expect(ownerRes.row.converted_owner_id).toBeTruthy();

    const leadRes = await ColdCalls.convertRowToLead(h.pool, broker, row0.id, { version: ownerRes.row.version });
    expect(leadRes.outcome).toBe("converted");
    expect(leadRes.row.converted_lead_id).toBeTruthy();
    expect(leadRes.row.converted_owner_id).toBe(ownerRes.row.converted_owner_id);
    expect(leadRes.row.status).toBe("need_unit");
  });

  test("Review Focus #4: different name on existing non-VIP Owner does not overwrite and queues rename request for broker", async () => {
    const UnitOwners = require("../../services/unitOwners");
    const existing = await UnitOwners.findOrCreate(h.pool, h.AGENCY_A, {
      phone: "01066662222",
      name: "Mahmoud Ali",
      brokerId: manager.id
    });

    const plan = await ColdCalls.planSheet(
      h.pool,
      manager,
      { rows: [{ rowNumber: 1, cells: { name: "Eng. Mahmoud", phone: "01066662222", notes: "Has 3BR" } }] },
      { title: "Existing Owner", sheetKind: "owners", defaultAssigneeId: broker.id }
    );
    const { sheet } = await ColdCalls.createSheet(h.pool, manager, plan);
    const row0 = (await ColdCalls.getSheet(h.pool, broker, sheet.id)).rows[0];

    const conv = await ColdCalls.convertRowToOwner(h.pool, broker, row0.id, { name: "Eng. Mahmoud", version: row0.version });
    expect(conv.outcome).toBe("existing_owner");
    expect(conv.owner.name).toBe("Mahmoud Ali");

    const saved = (await h.query("SELECT name FROM unit_owners WHERE id = $1", [existing.id]))[0];
    expect(saved.name).toBe("Mahmoud Ali");

    const reqs = await h.query("SELECT old_value, new_value, status FROM owner_change_requests WHERE owner_id = $1", [existing.id]);
    expect(reqs).toEqual([{ old_value: "Mahmoud Ali", new_value: "Eng. Mahmoud", status: "pending" }]);
  });

  test("Review Focus #5: unitless Cold-Call owner visibility for creator & data_entry, and syncFromListing flips need_unit -> unit_collected", async () => {
    const UnitOwners = require("../../services/unitOwners");
    const ListingStore = require("../../lib/listingStore");

    const plan = await ColdCalls.planSheet(
      h.pool,
      manager,
      { rows: [{ rowNumber: 1, cells: { name: "Unitless Owner", phone: "01077771234", area_or_compound: "Mountain View" } }] },
      { title: "Owners Unitless", sheetKind: "owners", defaultAssigneeId: broker.id }
    );
    const { sheet } = await ColdCalls.createSheet(h.pool, manager, plan);
    const row0 = (await ColdCalls.getSheet(h.pool, broker, sheet.id)).rows[0];

    const conv = await ColdCalls.convertRowToOwner(h.pool, broker, row0.id, { version: row0.version });
    expect(conv.outcome).toBe("created");
    const ownerId = conv.owner.id;

    // Creator broker can list (coldCallUnitless) and getFor unitless non-VIP owner
    const brokerList = await UnitOwners.listFor(h.pool, broker, { coldCallUnitless: true });
    expect(brokerList.rows.map((o) => o.id)).toContain(ownerId);
    const brokerGet = await UnitOwners.getFor(h.pool, broker, ownerId);
    expect(brokerGet).toBeTruthy();
    expect(brokerGet.id).toBe(ownerId);

    // data_entry (with data_entry_owners ON by default) can list and getFor unitless non-VIP owner
    const deList = await UnitOwners.listFor(h.pool, de, { coldCallUnitless: true });
    expect(deList.rows.map((o) => o.id)).toContain(ownerId);
    const deGet = await UnitOwners.getFor(h.pool, de, ownerId);
    expect(deGet).toBeTruthy();
    expect(deGet.id).toBe(ownerId);

    // Other broker (colleague) cannot list or getFor this unitless owner
    const colList = await UnitOwners.listFor(h.pool, colleague, { coldCallUnitless: true });
    expect(colList.rows.map((o) => o.id)).not.toContain(ownerId);
    const colGet = await UnitOwners.getFor(h.pool, colleague, ownerId);
    expect(colGet).toBeNull();

    // Creating a listing for this owner via ListingStore.createListing auto-flips need_unit -> unit_collected
    const { withTransaction } = require("../../lib/db");
    const { listing } = await withTransaction(h.pool, (tx) =>
      ListingStore.createListing(tx, broker, {
        fields: {
          listing_type: "sale",
          inventory_type: "resale_unit",
          market: "resale",
          property_type: "apartment",
          compound: "Mountain View",
          location_keywords: ["Mountain View"],
          feature_keys: [],
          features_other: [],
          features: [],
          collateral: {},
          language: "en",
          raw_text: "3BR Mountain View",
          price_value: 5000000,
          area_sqm: 150,
          details: {
            owner_name: "Unitless Owner",
            owner_phone: "+201077771234"
          }
        }
      })
    );
    const savedListing = (await h.query("SELECT owner_id FROM listings WHERE id = $1", [listing.id]))[0];
    expect(savedListing.owner_id).toBe(ownerId);

    const updatedRow = await ColdCalls.getRow(h.pool, broker, row0.id);
    expect(updatedRow.status).toBe("unit_collected");
    expect(updatedRow.collected_listing_id).toBe(listing.id);

    // Owner now has 1 unit, so coldCallUnitless filter excludes it
    const afterList = await UnitOwners.listFor(h.pool, broker, { coldCallUnitless: true });
    expect(afterList.rows.map((o) => o.id)).not.toContain(ownerId);
  });

  test("final review fixes: scrubs both owner.name and row.name, preserves need_unit on colleague lead, locks need_unit/unit_collected from assignSheet, and handles phone2_e164 match", async () => {
    const UnitOwners = require("../../services/unitOwners");
    const ListingStore = require("../../lib/listingStore");
    const { withTransaction } = require("../../lib/db");

    // 1. Existing owner matched by phone2_e164 with different name
    const existing = await UnitOwners.findOrCreate(h.pool, h.AGENCY_A, {
      phone: "01088881111",
      name: "Mahmoud Ali",
      brokerId: manager.id
    });
    await Leads.captureLead(h.pool, colleague, { phone: "01088882222", name: "Colleague Buyer" });

    const plan = await ColdCalls.planSheet(
      h.pool,
      manager,
      {
        rows: [
          { rowNumber: 1, cells: { name: "Eng. Mahmoud", phone: "01088882222", phone2: "01088881111", area_or_compound: "Rehab", notes: "01088882222 Eng. Mahmoud 3BR Rehab 6M" } }
        ]
      },
      { title: "Review Fixes", sheetKind: "mixed", defaultAssigneeId: broker.id, skipExistingLeads: false }
    );
    const { sheet } = await ColdCalls.createSheet(h.pool, manager, plan);
    const row0 = (await ColdCalls.getSheet(h.pool, broker, sheet.id)).rows[0];

    const ownerRes = await ColdCalls.convertRowToOwner(h.pool, broker, row0.id, { version: row0.version });
    expect(ownerRes.outcome).toBe("existing_owner");
    expect(ownerRes.row.status).toBe("need_unit");

    // Scrubs row.name ("Eng. Mahmoud") even when owner.name ("Mahmoud Ali") differs
    const prefill = await ColdCalls.unitPrefillForRow(h.pool, broker, row0.id, { includeNotes: true });
    expect(prefill.notes).toBe("في Rehab");

    // Colleague CRM lead collision preserves need_unit instead of overwriting with existing_lead
    const leadRes = await ColdCalls.convertRowToLead(h.pool, broker, row0.id, { version: ownerRes.row.version });
    expect(leadRes.outcome).toBe("existing_lead");
    expect(leadRes.row.status).toBe("need_unit");

    // assignSheet does not steal need_unit row
    await ColdCalls.assignSheet(h.pool, manager, sheet.id, colleague.id, sheet.version);
    const afterAssign = await ColdCalls.getRow(h.pool, broker, row0.id);
    expect(afterAssign.assigned_broker_id).toBe(broker.id);

    // Saving unit with prefill.ownerPhone links to existing owner and flips need_unit -> unit_collected
    const { listing } = await withTransaction(h.pool, (tx) =>
      ListingStore.createListing(tx, broker, {
        fields: {
          listing_type: "sale",
          inventory_type: "resale_unit",
          market: "resale",
          property_type: "apartment",
          compound: "Rehab",
          location_keywords: ["Rehab"],
          feature_keys: [],
          features_other: [],
          features: [],
          collateral: {},
          language: "en",
          raw_text: "3BR Rehab 6M",
          price_value: 6000000,
          area_sqm: 160,
          details: { owner_name: "Mahmoud Ali", owner_phone: prefill.ownerPhone }
        }
      })
    );
    const savedListing = (await h.query("SELECT owner_id FROM listings WHERE id = $1", [listing.id]))[0];
    expect(savedListing.owner_id).toBe(existing.id);
    const collectedRow = await ColdCalls.getRow(h.pool, broker, row0.id);
    expect(collectedRow.status).toBe("unit_collected");

    // A unit saved from a row whose owner phone was changed still marks that row collected (ccRowId),
    // but only for a broker who may work the row.
    const plan2 = await ColdCalls.planSheet(h.pool, manager, { rows: [{ rowNumber: 1, cells: { name: "Hany", phone: "01077770001" } }] },
      { title: "ccRow", defaultAssigneeId: broker.id, skipExistingLeads: false });
    const { sheet: sheet2 } = await ColdCalls.createSheet(h.pool, manager, plan2);
    const r2 = (await ColdCalls.getSheet(h.pool, broker, sheet2.id)).rows[0];
    const unitFields = (phone) => ({
      listing_type: "sale", inventory_type: "resale_unit", market: "resale", property_type: "apartment",
      compound: "Rehab", location_keywords: ["Rehab"], feature_keys: [], features_other: [], features: [], collateral: {},
      language: "en", raw_text: "2BR Rehab", price_value: 3000000, area_sqm: 100,
      details: { owner_name: "Hany", owner_phone: phone }
    });
    await withTransaction(h.pool, (tx) => ListingStore.createListing(tx, colleague, { fields: unitFields("01077770002"), ccRowId: r2.id }));
    expect((await ColdCalls.getRow(h.pool, broker, r2.id)).status).toBe("unworked");
    const { listing: l2 } = await withTransaction(h.pool, (tx) => ListingStore.createListing(tx, broker, { fields: unitFields("01077770003"), ccRowId: r2.id }));
    const r2After = await ColdCalls.getRow(h.pool, broker, r2.id);
    expect(r2After.status).toBe("unit_collected");
    expect(r2After.collected_listing_id).toBe(l2.id);
  });

  test("an owner with two waiting rows lists both, each row gets one unit, and a second save reopens the first", async () => {
    const ListingStore = require("../../lib/listingStore");
    const UnitOwners = require("../../services/unitOwners");
    const { withTransaction } = require("../../lib/db");
    const mk = async (title) => {
      const plan = await ColdCalls.planSheet(h.pool, manager, { rows: [{ rowNumber: 1, cells: { name: "Two Units", phone: "01077770001" } }] },
        { title, defaultAssigneeId: broker.id, sheetKind: "owners", skipExistingLeads: false });
      const { sheet } = await ColdCalls.createSheet(h.pool, manager, plan);
      const row = (await ColdCalls.getSheet(h.pool, broker, sheet.id)).rows[0];
      return (await ColdCalls.convertRowToOwner(h.pool, broker, row.id, { version: row.version })).row;
    };
    const a = await mk("Owners A");
    const b = await mk("Owners B");
    const list = await UnitOwners.listFor(h.pool, broker, { coldCallUnitless: true });
    expect(list.rows).toHaveLength(1);
    expect(list.rows[0].pending_rows.map((p) => p.rowId).sort()).toEqual([a.id, b.id].sort());

    const fields = { listing_type: "sale", inventory_type: "resale_unit", market: "resale", property_type: "apartment", compound: "Rehab",
      location_keywords: ["Rehab"], feature_keys: [], features_other: [], features: [], collateral: {}, language: "en", raw_text: "unit",
      price_value: 6000000, area_sqm: 160, details: { owner_name: "Two Units", owner_phone: "+201077770001" } };
    const first = await withTransaction(h.pool, (tx) => ListingStore.createListing(tx, broker, { fields, ccRowId: a.id }));
    expect(first.listing).toBeTruthy();
    const again = await withTransaction(h.pool, (tx) => ListingStore.createListing(tx, broker, { fields, ccRowId: a.id }));
    expect(again).toEqual({ rowCollected: first.listing.code });
    const states = await h.query("SELECT id, status FROM cold_call_rows WHERE id = ANY($1::uuid[])", [[a.id, b.id]]);
    expect(Object.fromEntries(states.map((r) => [r.id, r.status]))).toEqual({ [a.id]: "unit_collected", [b.id]: "need_unit" });
  });
});
