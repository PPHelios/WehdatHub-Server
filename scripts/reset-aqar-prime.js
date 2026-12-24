// scripts/reset-aqar-prime.js — Empties the test agency's data (units, leads, deals, owners, calls, viewings, brokers) and keeps
// the broker rows of the role-switch phones, so their sign-in and role switch still work. Audit tables (operation_logs,
// audit_logs) and the agency row are never deleted.
// Usage: node --env-file=.env scripts/reset-aqar-prime.js --agency <id> [--dry-run]
// Dry run prints row counts per table and changes nothing. Without --dry-run the wipe runs in one transaction.
"use strict";

const KEEP_PHONES = ["201119998044", "201119998045"];
const NEVER_DELETE = new Set(["agencies", "operation_logs", "audit_logs"]);

/** Tables that carry an agency_id column, read from the live database (not a hand-kept list). */
async function agencyTables(db) {
  const { rows } = await db.query(
    "SELECT c.table_name FROM information_schema.columns c JOIN information_schema.tables t ON t.table_schema = c.table_schema AND t.table_name = c.table_name WHERE c.table_schema = 'public' AND c.column_name = 'agency_id' AND t.table_type = 'BASE TABLE' GROUP BY c.table_name ORDER BY c.table_name"
  );
  return rows.map((r) => r.table_name).filter((t) => !NEVER_DELETE.has(t) && t !== "brokers");
}

/** Row counts that a wipe would remove, per table, plus the broker rows that would go. */
async function plan(db, agencyId) {
  const counts = {};
  for (const t of await agencyTables(db)) {
    const { rows } = await db.query(`SELECT count(*)::int AS n FROM "${t}" WHERE agency_id = $1`, [agencyId]);
    if (rows[0].n) counts[t] = rows[0].n;
  }
  const { rows: b } = await db.query(
    "SELECT count(*)::int AS n FROM brokers WHERE agency_id = $1 AND phone_normalized <> ALL($2::text[])",
    [agencyId, KEEP_PHONES]
  );
  counts.brokers = b[0].n;
  return counts;
}

/** Deletes the agency's rows. Foreign keys are relaxed for this transaction only (superuser role), so deletion order does not matter. */
async function wipe(db, agencyId, { keepPhones = KEEP_PHONES, keepTables = [] } = {}) {
  await db.query("SET LOCAL session_replication_role = replica");
  for (const t of (await agencyTables(db)).filter((x) => !keepTables.includes(x))) await db.query(`DELETE FROM "${t}" WHERE agency_id = $1`, [agencyId]);
  // Kept brokers may point at a deleted team lead: clear those links, they are rebuilt by the seed.
  await db.query(
    "UPDATE brokers SET team_lead_id = NULL WHERE agency_id = $1 AND phone_normalized = ANY($2::text[])",
    [agencyId, keepPhones]
  );
  const { rowCount } = await db.query(
    "DELETE FROM brokers WHERE agency_id = $1 AND phone_normalized <> ALL($2::text[])",
    [agencyId, keepPhones]
  );
  const { rows: kept } = await db.query(
    "SELECT phone_normalized, role FROM brokers WHERE agency_id = $1 AND phone_normalized = ANY($2::text[])",
    [agencyId, keepPhones]
  );
  return { brokersDeleted: rowCount, kept };
}

async function main() {
  const { createPool, withTransaction } = require("../lib/db");
  const args = process.argv.slice(2);
  const agencyId = args.includes("--agency") ? args[args.indexOf("--agency") + 1] : null;
  if (!agencyId) throw new Error("Pass --agency <id>.");
  const pool = createPool();
  try {
    if (args.includes("--dry-run")) {
      console.log(JSON.stringify(await plan(pool, agencyId), null, 2));
      return;
    }
    const result = await withTransaction(pool, async (db) => ({ before: await plan(db, agencyId), after: await wipe(db, agencyId) }));
    console.log(JSON.stringify(result, null, 2));
  } finally {
    await pool.end();
  }
}

if (require.main === module) main().catch((err) => {
  console.error(err.message);
  process.exitCode = 1;
});

module.exports = { plan, wipe, KEEP_PHONES };
