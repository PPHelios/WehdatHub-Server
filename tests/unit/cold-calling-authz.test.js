// tests/unit/cold-calling-authz.test.js — Task 2: Cold Calling authz, owner switch, nav, notifications, and PDPL scrub
"use strict";

jest.mock("../../lib/whatsapp", () => require("../harness/fake-whatsapp"));
jest.mock("../../lib/ai", () => require("../harness/fake-ai"));
jest.mock("../../lib/supabase", () => require("../harness/fake-supabase"));

const { createTestDb } = require("../harness/db");
const Authz = require("../../lib/authz");
const Nav = require("../../lib/navSpec");
const Notifications = require("../../lib/notifications");
const Entitlements = require("../../lib/entitlements");
const Privacy = require("../../services/privacy");
const Leads = require("../../services/leads");
const ColdCallScope = require("../../services/coldCallScope");

jest.setTimeout(60000);

describe("cold calling authz, scope switch, nav, notifications, and PDPL scrub", () => {
  const A = "a0000000-0000-0000-0000-00000000000a";
  const B = "b0000000-0000-0000-0000-00000000000b";
  const owner = { id: "10000000-0000-0000-0000-000000000001", agency_id: A, role: "owner" };
  const manager = { id: "10000000-0000-0000-0000-000000000002", agency_id: A, role: "manager" };
  const tl = { id: "10000000-0000-0000-0000-000000000003", agency_id: A, role: "team_lead" };
  const broker = { id: "10000000-0000-0000-0000-000000000004", agency_id: A, role: "broker", team_lead_id: tl.id };
  const otherBroker = { id: "10000000-0000-0000-0000-000000000005", agency_id: A, role: "broker" };
  const de = { id: "10000000-0000-0000-0000-000000000006", agency_id: A, role: "data_entry" };

  test("enforces role matrix across Cold Call sheets and rows", () => {
    const deSheet = { id: "s1", agency_id: A, created_by_broker_id: de.id };
    const mgrSheet = { id: "s2", agency_id: A, created_by_broker_id: manager.id };
    const rowAssignedBroker = { id: "r1", agency_id: A, sheet_id: "s1", assigned_broker_id: broker.id, assignee_team_lead_id: tl.id, status: "no_answer" };
    const rowConverted = { ...rowAssignedBroker, id: "r2", status: "converted" };
    const rowAssignedDe = { id: "r3", agency_id: A, sheet_id: "s2", assigned_broker_id: de.id, status: "unworked" };

    expect(Authz.canWorkColdCallRow(manager, rowAssignedBroker)).toBe(true);
    expect(Authz.canWorkColdCallRow(tl, rowAssignedBroker)).toBe(true);
    expect(Authz.canWorkColdCallRow(broker, rowAssignedBroker)).toBe(true);
    expect(Authz.canWorkColdCallRow(otherBroker, rowAssignedBroker)).toBe(false);
    expect(Authz.canWorkColdCallRow(de, rowAssignedBroker)).toBe(false);
    expect(Authz.canWorkColdCallRow(de, rowAssignedDe)).toBe(true);
    expect(Authz.canWorkColdCallRow(broker, { ...rowAssignedBroker, agency_id: B })).toBe(false);

    expect(Authz.canManageColdCallSheet(de, deSheet, false)).toBe(false);
    expect(Authz.canManageColdCallSheet(de, deSheet, true)).toBe(true);
    expect(Authz.canManageColdCallSheet(de, mgrSheet, true)).toBe(false);
    expect(Authz.canManageColdCallSheet(manager, deSheet, false)).toBe(true);

    expect(Authz.canAssignColdCallRow(de, rowAssignedBroker, deSheet, true)).toBe(true);
    expect(Authz.canAssignColdCallRow(de, rowConverted, deSheet, true)).toBe(false);
    expect(Authz.canAssignColdCallRow(de, rowAssignedBroker, mgrSheet, true)).toBe(false);
    expect(Authz.canAssignColdCallRow(tl, rowAssignedBroker, mgrSheet, false)).toBe(true);

    expect(Authz.canViewColdCallNotes(de, rowAssignedBroker, deSheet)).toBe(false);
    expect(Authz.canViewColdCallNotes(de, rowAssignedDe, mgrSheet)).toBe(true);
    expect(Authz.canViewColdCallNotes(broker, rowAssignedBroker, deSheet)).toBe(true);
  });

  test("navSpec exposes coldcalls to work roles and data_entry without exposing leads", () => {
    const deItems = Nav.forBroker(de).groups.flatMap((g) => g.items.map((i) => i.key));
    expect(deItems).toContain("coldcalls");
    expect(deItems).not.toContain("leads");
    expect(deItems).not.toContain("leadimport");
    expect(Entitlements.featuresOf("web", "/cold-calls/s1/assign")).toContain("assignLeads");
    expect(Entitlements.featuresOf("api", "/cold-calls/rows/r1/assign")).toContain("assignLeads");
  });

  test("notifications enable cold call kinds for data_entry while excluding CRM lead kinds", () => {
    expect(Notifications.kindsFor(de)).toEqual(["cold_call_assignment", "cold_call_callback"]);
    expect(Notifications.kindsFor(broker)).toEqual([
      "assignment",
      "follow_up",
      "match",
      "share_opened",
      "hot_client",
      "money_activity",
      "cold_call_assignment",
      "cold_call_callback"
    ]);
  });

  describe("database integration (owner toggle & PDPL scrub)", () => {
    let db;

    beforeAll(async () => {
      db = await createTestDb({ snapshot: false });
      await db.pool.query("INSERT INTO agencies (id, name, phone, pilot) VALUES ($1, 'A', '0221111111', true), ($2, 'B', '0222222222', true)", [A, B]);
      for (const b of [owner, manager, de]) {
        await db.pool.query(
          "INSERT INTO brokers (id, agency_id, phone_number, name, role, is_active) VALUES ($1, $2, $3, $4, $5, true)",
          [b.id, b.agency_id, `20100000000${b.id.slice(-1)}`, b.role, b.role]
        );
      }
    });

    afterAll(async () => {
      await db.pool.end();
    });

    test("data_entry_cold_call_manage switch is owner-only", async () => {
      expect(await ColdCallScope.dataEntryManageOn(db.pool, A)).toBe(false);
      expect(await ColdCallScope.setDataEntryManage(db.pool, manager, true)).toEqual({ ok: false, reason: "not_allowed" });
      expect(await ColdCallScope.setDataEntryManage(db.pool, owner, true)).toEqual({ ok: true, allowed: true });
      expect(await ColdCallScope.dataEntryManageOn(db.pool, A)).toBe(true);
    });

    test("PDPL eraseInTx removes matching cold_call_rows in the same agency only", async () => {
      const sheetA = (await db.pool.query("INSERT INTO cold_call_sheets (agency_id, title, total_rows) VALUES ($1, 'S1', 2) RETURNING id", [A])).rows[0].id;
      const sheetB = (await db.pool.query("INSERT INTO cold_call_sheets (agency_id, title, total_rows) VALUES ($1, 'SB', 1) RETURNING id", [B])).rows[0].id;
      await db.pool.query(
        `INSERT INTO cold_call_rows (agency_id, sheet_id, row_num, name, phone_e164)
         VALUES ($1, $2, 1, 'Erase Me', '+201055512345'), ($1, $2, 2, 'Keep Me', '+201055599999'), ($3, $4, 1, 'Other Agency', '+201055512345')`,
        [A, sheetA, B, sheetB]
      );
      const leadRes = await Leads.captureLead(db.pool, manager, { phone: "01055512345", name: "Erase Me" });
      await Privacy.eraseInTx(db.pool, A, leadRes.lead, { byBrokerId: manager.id });

      const aRows = (await db.pool.query("SELECT phone_e164 FROM cold_call_rows WHERE agency_id = $1 ORDER BY row_num", [A])).rows;
      expect(aRows).toEqual([{ phone_e164: "+201055599999" }]);
      const bRows = (await db.pool.query("SELECT phone_e164 FROM cold_call_rows WHERE agency_id = $1", [B])).rows;
      expect(bRows).toEqual([{ phone_e164: "+201055512345" }]);
    });
  });
});
