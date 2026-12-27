// services/ownerProblems.js — The platform owner's problem list: errors and slow pages grouped by fingerprint, and each user report on its own.
// An error marked fixed is closed and opens again when it happens again (`cameBack`); an ignored one stays closed and silent
// (lib/errorReports.js capture stores it already closed). States live in error_states: an error by its fingerprint, a report as "r:<id>".
"use strict";

const { withTransaction, logOperation } = require("../lib/db");
const { notTest } = require("../lib/testAgencies");

const DAY = 24 * 3600 * 1000;
const ERROR_DAYS = 30;
const MAX = 50;
const MAX_AGENCIES = 5;
const STATES = ["fixed", "ignored", "open"];

const iso = (d) => (d ? new Date(d).toISOString() : null);

// $1 = since, $2 = one agency or null. `kind` is 'error' or 'slow' (our own words, never input). An open error counts only what happened since it was last closed; `people` leaves test
// agencies out unless nobody else met it.
const groupedSql = (kind) => `WITH g AS (
    SELECT e.fingerprint, max(s.state) AS state, bool_or(e.resolved_at IS NULL) AND coalesce(max(s.state), '') <> 'ignored' AS open
      FROM error_events e LEFT JOIN error_states s ON s.fingerprint = e.fingerprint
     WHERE e.kind = '${kind}' AND e.created_at >= $1 AND ($2::uuid IS NULL OR e.agency_id = $2) GROUP BY e.fingerprint
  ), errors AS (
    SELECT g.fingerprint, g.state, g.open, count(*)::int AS n, max(e.id) AS last_id, max(e.created_at) AS last_at, max((e.metadata->>'ms')::int) FILTER (WHERE e.kind = 'slow') AS ms, coalesce(bool_and(coalesce(a.is_test, false)), false) AS is_test,
           coalesce(nullif(count(DISTINCT e.broker_id) FILTER (WHERE a.is_test IS NOT TRUE), 0), count(DISTINCT e.broker_id))::int AS people,
           (array_agg(DISTINCT e.metadata->>'appVersion') FILTER (WHERE e.metadata->>'appVersion' <> ''))[1:5] AS versions,
           (array_agg(DISTINCT e.agency_id) FILTER (WHERE e.agency_id IS NOT NULL))[1:${MAX_AGENCIES}] AS agency_ids
      FROM g JOIN error_events e ON e.fingerprint = g.fingerprint AND e.kind = '${kind}' AND e.created_at >= $1 AND ($2::uuid IS NULL OR e.agency_id = $2) AND (e.resolved_at IS NULL OR NOT g.open)
      LEFT JOIN agencies a ON a.id = e.agency_id GROUP BY g.fingerprint, g.state, g.open
  )`;

async function grouped(pool, kind, { open, agencyId, limit, now }) {
  const { rows } = await pool.query(
    `${groupedSql(kind)} SELECT x.*, l.source, l.message, l.stack, l.path, l.metadata->>'frame' AS frame,
        (SELECT min(f.created_at) FROM error_events f WHERE f.fingerprint = x.fingerprint AND f.kind = '${kind}') AS first_at,
        (SELECT coalesce(json_agg(json_build_object('id', a.id, 'name', a.name) ORDER BY a.is_test, a.name), '[]'::json) FROM agencies a WHERE a.id = ANY(x.agency_ids)) AS agencies
      FROM (SELECT * FROM errors WHERE open = $3 ORDER BY people DESC, last_at DESC LIMIT $4) x JOIN error_events l ON l.id = x.last_id
      ORDER BY x.people DESC, x.last_at DESC`,
    [new Date(now.getTime() - ERROR_DAYS * DAY).toISOString(), agencyId, open, limit]
  );
  return rows.map((r) => ({
    key: `e:${r.fingerprint}`, kind, title: kind === "slow" ? `${r.path} · ${r.ms} ms` : r.message, source: r.source, where: kind === "slow" ? null : r.frame || r.path || null, n: r.n, people: r.people,
    agencies: r.agencies, firstAt: iso(r.first_at), lastAt: iso(r.last_at), state: open ? "open" : r.state || "fixed", cameBack: open && r.state === "fixed",
    isTest: r.is_test, lastId: String(r.last_id), stack: r.stack || null, versions: r.versions || [], reporter: null
  }));
}

async function reports(pool, { open, agencyId, limit }) {
  const { rows } = await pool.query(
    `SELECT e.id, e.source, e.message, e.path, e.created_at, e.metadata, s.state, a.id AS agency_id, a.name AS agency, a.is_test, b.name AS reporter
       FROM error_events e LEFT JOIN error_states s ON s.fingerprint = 'r:' || e.id LEFT JOIN agencies a ON a.id = e.agency_id LEFT JOIN brokers b ON b.id = e.broker_id
      WHERE e.kind = 'report' AND (e.resolved_at IS NULL) = $1 AND ($2::uuid IS NULL OR e.agency_id = $2) ORDER BY e.created_at DESC LIMIT $3`,
    [open, agencyId, limit]
  );
  return rows.map((r) => ({
    key: `r:${r.id}`, kind: "report", title: r.message, source: r.source, where: r.path || null, n: 1, people: r.reporter ? 1 : 0,
    agencies: r.agency_id ? [{ id: r.agency_id, name: r.agency }] : [], firstAt: iso(r.created_at), lastAt: iso(r.created_at), state: open ? "open" : r.state || "fixed", cameBack: false,
    isTest: Boolean(r.is_test), lastId: String(r.id), stack: null, versions: r.metadata?.device?.appVersion ? [String(r.metadata.device.appVersion)] : [],
    reporter: r.reporter ? { name: r.reporter, agency: r.agency || null } : null
  }));
}

/** How many problems are in that state: { errors, reports, slow }. `real` leaves out what only test agencies met. */
async function counts(pool, { state = "open", agencyId = null, real = false, now = new Date() } = {}) {
  const only = real ? ` AND ${notTest("e.agency_id")}` : "";
  const groups = (kind) => `(SELECT count(*)::int FROM (SELECT 1 FROM error_events e LEFT JOIN error_states s ON s.fingerprint = e.fingerprint
                WHERE e.kind = '${kind}' AND e.created_at >= $1 AND ($2::uuid IS NULL OR e.agency_id = $2)${only}
                GROUP BY e.fingerprint HAVING (bool_or(e.resolved_at IS NULL) AND coalesce(max(s.state), '') <> 'ignored') = $3) f)`;
  const { rows } = await pool.query(
    `SELECT ${groups("error")} AS errors, ${groups("slow")} AS slow,
            (SELECT count(*)::int FROM error_events e WHERE e.kind = 'report' AND (e.resolved_at IS NULL) = $3 AND ($2::uuid IS NULL OR e.agency_id = $2)${only}) AS reports`,
    [new Date(now.getTime() - ERROR_DAYS * DAY).toISOString(), agencyId, state !== "closed"]
  );
  return rows[0];
}

/**
 * The problems of one state, the ones that reached most people first (50 at most), and how many there are in all.
 * @param {Object} o - { state: "open"|"closed", kind: "error"|"report"|"slow"|null (all), agencyId?, limit? }
 * @returns {Promise<{ items: Object[], counts: { errors: number, reports: number, slow: number } }>}
 */
async function list(pool, { state = "open", kind = null, agencyId = null, limit = MAX, now = new Date() } = {}) {
  const o = { open: state !== "closed", agencyId, limit: Math.min(MAX, limit), now };
  const want = (k) => !kind || kind === k;
  const [errs, slow, reps, n] = await Promise.all([want("error") ? grouped(pool, "error", o) : [], want("slow") ? grouped(pool, "slow", o) : [], want("report") ? reports(pool, o) : [], counts(pool, { state, agencyId, now })]);
  const items = [...errs, ...slow, ...reps].sort((a, b) => b.people - a.people || (a.lastAt < b.lastAt ? 1 : -1)).slice(0, o.limit);
  return { items, counts: n };
}

/** Closes (fixed, ignored) or opens a problem again: { ok } or { error: invalid|not_found }. Logged with the owner's other actions. */
async function setState(pool, owner, { key, state, reply = "" } = {}) {
  const m = String(key ?? "").match(/^([er]):(.{1,210})$/);
  if (!STATES.includes(state)) return { error: "invalid", field: "state" };
  if (!m || (m[1] === "r" && !/^\d{1,15}$/.test(m[2]))) return { error: "invalid", field: "key" };
  // The rows this key names, and the name its state is kept under.
  const [where, id, name] = m[1] === "r" ? ["kind = 'report' AND id = $1::bigint", m[2], `r:${m[2]}`] : ["kind IN ('error', 'slow') AND fingerprint = $1", m[2], m[2]];
  const out = await withTransaction(pool, async (client) => {
    const { rows } = await client.query(`SELECT 1 FROM error_events WHERE ${where} LIMIT 1`, [id]);
    if (!rows[0]) return { error: "not_found" };
    if (state === "open") {
      await client.query("DELETE FROM error_states WHERE fingerprint = $1", [name]);
      await client.query(`UPDATE error_events SET resolved_at = NULL WHERE ${where} AND resolved_at IS NOT NULL`, [id]);
    } else {
      await client.query(
        `INSERT INTO error_states (fingerprint, state, changed_at, changed_by) VALUES ($1, $2, now(), $3)
         ON CONFLICT (fingerprint) DO UPDATE SET state = EXCLUDED.state, changed_at = EXCLUDED.changed_at, changed_by = EXCLUDED.changed_by`,
        [name, state, owner.id]
      );
      await client.query(`UPDATE error_events SET resolved_at = now() WHERE ${where} AND resolved_at IS NULL`, [id]);
    }
    return { ok: true };
  });
  // A user's report closed with an answer: the person who sent it is told.
  const answer = String(reply || "").trim().slice(0, 500);
  if (out.ok && answer && m[1] === "r" && state !== "open") {
    const { rows } = await pool.query("SELECT b.* FROM error_events e JOIN brokers b ON b.id = e.broker_id WHERE e.id = $1::bigint AND b.is_active", [m[2]]);
    if (rows[0]) await require("../lib/notifications").notifyBroker(pool, rows[0], { kind: "system_alert", dedupeKey: `report_reply:${m[2]}`, title: rows[0].preferred_lang === "en" ? "About your report" : "بخصوص بلاغك", body: answer, url: "/app/notifications" })
      .catch((e) => console.warn("Report reply failed:", e.message));
  }
  if (out.ok) logOperation(pool, { agency_id: null, broker_id: owner.id, operation_type: "owner_problem", status: "success", metadata: { key: name, state } });
  return out;
}

module.exports = { ERROR_DAYS, MAX, STATES, list, counts, setState };
