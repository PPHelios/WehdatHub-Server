// tests/unit/store-subscriptions-schema.test.js — Migration 242 schema invariants, constraints, RLS, and zero-PII ledger.
"use strict";

const { createTestDb } = require("../harness/db");

jest.setTimeout(60000);

let pool;
beforeAll(async () => { ({ pool } = await createTestDb()); });
afterAll(async () => { if (pool) await pool.end(); });

test("agencies has web_paid_until and all 10 store_* columns with valid CHECK constraints", async () => {
  const { rows } = await pool.query(
    `SELECT column_name FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'agencies'`
  );
  const cols = new Set(rows.map((r) => r.column_name));
  for (const c of [
    "web_paid_until",
    "store_provider",
    "store_product_id",
    "store_original_tx_id",
    "store_status",
    "store_auto_renew",
    "store_expires_at",
    "store_billing_issue_at",
    "store_management_url",
    "store_sandbox",
    "store_synced_at"
  ]) {
    expect(cols.has(c)).toBe(true);
  }

  const { rows: a } = await pool.query("INSERT INTO agencies (name, slug) VALUES ('Schema Test', 'schema-test-242') RETURNING id");
  await expect(pool.query("UPDATE agencies SET store_provider = 'stripe' WHERE id = $1", [a[0].id])).rejects.toThrow();
  await expect(pool.query("UPDATE agencies SET store_status = 'unknown' WHERE id = $1", [a[0].id])).rejects.toThrow();
  await pool.query("UPDATE agencies SET store_provider = 'app_store', store_status = 'active' WHERE id = $1", [a[0].id]);
  await pool.query("DELETE FROM agencies WHERE id = $1", [a[0].id]);
});

test("store_webhook_events enforces outcome check, event_id PK, RLS, and stores zero PII columns", async () => {
  const { rows: colsRows } = await pool.query(
    `SELECT column_name FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'store_webhook_events'`
  );
  const cols = new Set(colsRows.map((r) => r.column_name));
  expect(cols.size).toBeGreaterThan(0);
  for (const forbidden of ["phone", "phone_number", "email", "name", "subscriber_attributes"]) {
    expect(cols.has(forbidden)).toBe(false);
  }

  const { rows: rls } = await pool.query(
    `SELECT relrowsecurity FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public' AND c.relname = 'store_webhook_events'`
  );
  expect(rls[0]?.relrowsecurity).toBe(true);

  await expect(
    pool.query("INSERT INTO store_webhook_events (event_id, event_type, environment, outcome) VALUES ('ev_bad', 'TEST', 'SANDBOX', 'bad')")
  ).rejects.toThrow();

  await pool.query(
    "INSERT INTO store_webhook_events (event_id, event_type, environment, outcome) VALUES ('ev_dup', 'TEST', 'SANDBOX', 'processing')"
  );
  const dup = await pool.query(
    "INSERT INTO store_webhook_events (event_id, event_type, environment, outcome) VALUES ('ev_dup', 'TEST', 'SANDBOX', 'processing') ON CONFLICT (event_id) DO NOTHING RETURNING event_id"
  );
  expect(dup.rowCount).toBe(0);
  await pool.query("DELETE FROM store_webhook_events WHERE event_id = 'ev_dup'");
});
