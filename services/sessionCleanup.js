// services/sessionCleanup.js — Daily removal, in batches, of web import plans nobody can use any more and of dead sign-in
// sessions. Nothing a person can still open, undo or be signed in with is touched.
"use strict";

const BATCH = 200; // import plans can be large (their rows go with them)
const MAX_BATCHES = 100; // the rest waits for the next day
const PLAN_KEEP_DAYS = 7; // after a plan that was never applied expired
const APPLIED_KEEP_DAYS = 35; // an applied Excel import can be undone for 30 days (services/imports.js UNDO_DAYS)
const SESSION_KEEP_DAYS = 30; // after a session expired or was signed out

async function inBatches(pool, sql, args) {
  let removed = 0;
  for (let i = 0; i < MAX_BATCHES; i++) {
    const { rowCount } = await pool.query(sql, [...args, BATCH]);
    removed += rowCount || 0;
    if (!rowCount || rowCount < BATCH) break;
  }
  return removed;
}

/** → { imports, sessions } removed in this run. */
async function cleanup(pool, { now = new Date() } = {}) {
  const at = now.toISOString();
  const imports = await inBatches(pool,
    `DELETE FROM web_imports WHERE id IN (
       SELECT id FROM web_imports
        WHERE expires_at < $1::timestamptz - make_interval(days => $2::int)
          AND (applied_at IS NULL OR applied_at < $1::timestamptz - make_interval(days => $3::int))
        LIMIT $4)`,
    [at, PLAN_KEEP_DAYS, APPLIED_KEEP_DAYS]);
  // Each person's newest session stays: services/team.js reads it as "this person has signed in" before it erases an invitation.
  const sessions = await inBatches(pool,
    `DELETE FROM web_sessions WHERE id_hash IN (
       SELECT s.id_hash FROM web_sessions s
        WHERE LEAST(s.expires_at, s.revoked_at) < $1::timestamptz - make_interval(days => $2::int)
          AND EXISTS (SELECT 1 FROM web_sessions n WHERE n.broker_id = s.broker_id AND (n.created_at, n.id_hash) > (s.created_at, s.id_hash))
        LIMIT $3)`,
    [at, SESSION_KEEP_DAYS]);
  return { imports, sessions };
}

const cleanupJob = () => ({ name: "session_cleanup", everyMs: 24 * 3600 * 1000, run: ({ pool, now }) => cleanup(pool, { now }).then((counts) => ({ counts })) });

module.exports = { PLAN_KEEP_DAYS, APPLIED_KEEP_DAYS, SESSION_KEEP_DAYS, cleanup, cleanupJob };
