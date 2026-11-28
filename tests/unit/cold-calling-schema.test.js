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
    expect(Stages.sourceLabel("Cold Call", "ar")).toBe("مكالمة باردة");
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
});
