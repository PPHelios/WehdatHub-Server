// tests/unit/cold-calling-schema.test.js — Task 1: migration 155 schema, RLS, Cold Call source, and ErrorText copy
"use strict";

const { createTestDb } = require("../harness/db");
const Stages = require("../../domain/leadStages");
const ErrorText = require("../../lib/errorText");

jest.setTimeout(60000);

describe("cold calling schema, source, and error copy", () => {
  let db;

  beforeAll(async () => {
    db = await createTestDb({ snapshot: false });
  });

  afterAll(async () => {
    await db.pool.end();
  });

  test("adds Cold Call to Stages.SOURCES", () => {
    expect(Stages.SOURCES.some(([en, ar]) => en === "Cold Call" && Boolean(ar))).toBe(true);
    expect(Stages.sourceLabel("Cold Call", "en")).toBe("Cold Call");
    expect(Stages.sourceLabel("Cold Call", "ar")).toBe("قوائم المكالمات");
  });

  test("provides Arabic and English ErrorText copy for every cold call error code", () => {
    const codes = [
      "conflict",
      "erased_before",
      "cold_call_already_converted",
      "cold_call_existing_lead",
      "cold_call_invalid_callback",
      "cold_call_no_phones",
      "cold_call_file_unreadable",
      "cold_call_row_forbidden"
    ];
    for (const code of codes) {
      expect(ErrorText.of(code, "ar")).toBeTruthy();
      expect(ErrorText.of(code, "en")).toBeTruthy();
    }
  });

  test("creates cold_call_sheets, cold_call_rows, and agencies.data_entry_cold_call_manage with RLS", async () => {
    const { rows: cols } = await db.pool.query(
      `SELECT column_name FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'agencies' AND column_name = 'data_entry_cold_call_manage'`
    );
    expect(cols).toHaveLength(1);

    const { rows: tables } = await db.pool.query(
      `SELECT c.relname, c.relrowsecurity
         FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'public' AND c.relname IN ('cold_call_sheets', 'cold_call_rows')
        ORDER BY c.relname`
    );
    expect(tables).toEqual([
      { relname: "cold_call_rows", relrowsecurity: true },
      { relname: "cold_call_sheets", relrowsecurity: true }
    ]);
  });

  test("adds sheet_kind, owner conversion columns, unit_owners source/cold_call_row_id, and need_unit/unit_collected statuses", async () => {
    const { rows: sheetCols } = await db.pool.query(
      `SELECT column_name FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'cold_call_sheets' AND column_name = 'sheet_kind'`
    );
    expect(sheetCols).toHaveLength(1);

    const { rows: rowCols } = await db.pool.query(
      `SELECT column_name FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'cold_call_rows'
          AND column_name IN ('converted_owner_id', 'collected_listing_id')
        ORDER BY column_name`
    );
    expect(rowCols.map((r) => r.column_name)).toEqual(["collected_listing_id", "converted_owner_id"]);

    const { rows: ownerCols } = await db.pool.query(
      `SELECT column_name FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'unit_owners'
          AND column_name IN ('source', 'cold_call_row_id')
        ORDER BY column_name`
    );
    expect(ownerCols.map((r) => r.column_name)).toEqual(["cold_call_row_id", "source"]);

    const { rows: [agency] } = await db.pool.query(
      `INSERT INTO agencies (name) VALUES ('Schema Test Agency') RETURNING id`
    );
    const { rows: [sheet] } = await db.pool.query(
      `INSERT INTO cold_call_sheets (agency_id, title, sheet_kind)
       VALUES ($1, 'Owners Sheet', 'owners') RETURNING id, sheet_kind`,
      [agency.id]
    );
    expect(sheet.sheet_kind).toBe("owners");

    const { rows: [row1] } = await db.pool.query(
      `INSERT INTO cold_call_rows (agency_id, sheet_id, row_num, phone_e164, status)
       VALUES ($1, $2, 1, '201012345678', 'need_unit') RETURNING status`,
      [agency.id, sheet.id]
    );
    expect(row1.status).toBe("need_unit");

    const { rows: [row2] } = await db.pool.query(
      `INSERT INTO cold_call_rows (agency_id, sheet_id, row_num, phone_e164, status)
       VALUES ($1, $2, 2, '201012345679', 'unit_collected') RETURNING status`,
      [agency.id, sheet.id]
    );
    expect(row2.status).toBe("unit_collected");
  });
});
