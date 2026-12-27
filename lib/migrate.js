// lib/migrate.js — Ordered SQL migrations (db/migrations/NNN_name.sql) applied once each
"use strict";

const fs = require("fs");
const path = require("path");

const MIGRATIONS_DIR = path.join(__dirname, "..", "db", "migrations");
// Serializes concurrent boots (several pods) on one database.
const MIGRATION_LOCK_KEY = 727001;
// Historical duplicate prefixes already recorded in schema_migrations (frozen: do not rename or add a third file).
const LEGACY_DUPLICATE_PREFIXES = new Set(["061", "064", "077", "104", "110", "220", "241"]);
const prefixOf = (file) => /^(\d{3,})_/.exec(file)?.[1] || "0";

/**
 * Migration files in apply order: [{ version, file, sql | up }].
 * Sorted numerically by prefix (then filename as tie-breaker). Rejects new duplicate prefixes.
 * A .sql file is run as one script; a .js file exports up(client) for data backfills that
 * need application code (e.g. the feature dictionary).
 */
function listMigrations(dir = MIGRATIONS_DIR) {
  if (!fs.existsSync(dir)) return [];
  const files = fs
    .readdirSync(dir)
    .filter((f) => /^\d{3,}_[\w-]+\.(sql|js)$/.test(f))
    .sort((a, b) => {
      const diff = Number(prefixOf(a)) - Number(prefixOf(b));
      return diff !== 0 ? diff : a < b ? -1 : a > b ? 1 : 0;
    });
  const byPrefix = new Map();
  for (const file of files) {
    const p = prefixOf(file);
    const list = byPrefix.get(p) || [];
    list.push(file);
    byPrefix.set(p, list);
  }
  const isDefaultDir = path.resolve(dir) === path.resolve(MIGRATIONS_DIR);
  for (const [prefix, list] of byPrefix) {
    if (list.length <= 1) continue;
    if (isDefaultDir && LEGACY_DUPLICATE_PREFIXES.has(prefix) && list.length <= 2) continue;
    throw new Error(`Duplicate migration prefix "${prefix}": ${list.join(", ")}`);
  }
  return files.map((file) => {
    const full = path.join(dir, file);
    const isJs = file.endsWith(".js");
    return {
      version: file.replace(/\.(sql|js)$/, ""),
      file,
      sql: isJs ? null : fs.readFileSync(full, "utf8"),
      up: isJs ? require(full).up : null
    };
  });
}

/**
 * Applies every pending migration, each in its own transaction, and records it in
 * schema_migrations. Returns the versions applied by this call.
 */
async function runMigrations(pool, { dir = MIGRATIONS_DIR, log = () => {} } = {}) {
  const lockClient = await pool.connect();
  const applied = [];
  try {
    await lockClient.query("SELECT pg_advisory_lock($1)", [MIGRATION_LOCK_KEY]);
    await lockClient.query(
      `CREATE TABLE IF NOT EXISTS schema_migrations (
         version text PRIMARY KEY,
         applied_at timestamptz NOT NULL DEFAULT now()
       )`
    );
    // A slow backfill or index build must not hit the 10 s request timeout of the pool (reset below).
    await lockClient.query("SET statement_timeout = 0");
    const { rows } = await lockClient.query("SELECT version FROM schema_migrations");
    const done = new Set(rows.map((r) => r.version));

    for (const m of listMigrations(dir)) {
      if (done.has(m.version)) continue;
      await lockClient.query("BEGIN");
      try {
        if (m.up) await m.up(lockClient);
        else await lockClient.query(m.sql);
        await lockClient.query("INSERT INTO schema_migrations (version) VALUES ($1)", [m.version]);
        await lockClient.query("COMMIT");
      } catch (err) {
        await lockClient.query("ROLLBACK").catch(() => {});
        err.message = `Migration ${m.file} failed: ${err.message}`;
        throw err;
      }
      applied.push(m.version);
      log(`applied ${m.file}`);
    }
  } finally {
    await lockClient.query("RESET statement_timeout").catch(() => {});
    await lockClient.query("SELECT pg_advisory_unlock($1)", [MIGRATION_LOCK_KEY]).catch(() => {});
    lockClient.release();
  }
  return applied;
}

module.exports = { MIGRATIONS_DIR, listMigrations, runMigrations };
