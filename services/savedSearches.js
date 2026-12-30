// services/savedSearches.js — A broker's saved searches (the same on the website and in the app): save the filters of a search under a name,
// list them with how many units fit and how many are new since last opened, open one (marks what was seen), delete one.
"use strict";

const Search = require("./search");
const SearchLink = require("../domain/searchLink");
const Q = require("../domain/searchQuery");
const Fx = require("./fx");
const { withTransaction } = require("../lib/db");

const MAX_SAVED = 50;
const MAX_ALERTING = 30; // open client requests (alerting searches, tied to a lead or not) per broker
// Shown wherever a request is saved with alerts asked for but too broad to have them.
const ALERTS_OFF = [
  "🔕 اتحفظ من غير تنبيهات. التنبيهات بتشتغل لما تحدد كمبوند أو منطقة فرعية، ونوع الوحدة، والميزانية.",
  "🔕 Saved with alerts off. Alerts turn on when you pick a compound or subarea, a unit type and a budget."
];
const UUID = /^[0-9a-f-]{36}$/;
const mine = "agency_id = $1 AND broker_id = $2 AND lead_id IS NULL AND fulfilled_at IS NULL";

/**
 * The units that fit a saved search right now: the strict filters only, the same ones the match alerts use (no dropped words, no
 * relaxed widening), so the number, "new" and the opened list agree with the alerts. One query. → { rows (first pageSize), ids, total }
 */
async function run(pool, agencyId, filters, { pageSize = 100, fx = null } = {}) {
  const { sql, params } = Search.buildSearchQuery(agencyId, { filters }, { limit: Search.SNAPSHOT_MAX, fx: fx || (await Fx.loadRates(pool, agencyId)) });
  const { rows } = await pool.query(sql, params);
  return { rows: rows.slice(0, pageSize), ids: rows.map((r) => r.id), total: rows.length ? Number(rows[0].total_count) : 0 };
}

/** { ok, id } | { error: 'invalid' | 'limit' }. `token` is the filters token a search gives (domain/searchLink.js). */
async function save(pool, broker, { token, name, alerts = false, clientRequest = false }) {
  const filters = SearchLink.decodeFilters(String(token || ""));
  const label = String(name || "").trim().slice(0, 80);
  if (!filters || !Q.hasAnyFilter({ filters }) || !label) return { error: "invalid" };
  const LeadRequests = require("./leadRequests");
  const wantAlerts = alerts === true || alerts === "1" || alerts === "on" || alerts === "true";
  const elig = wantAlerts ? LeadRequests.alertEligibility(filters) : { ok: true, missing: [] };
  const effectiveAlerts = wantAlerts && elig.ok;
  const out = await run(pool, broker.agency_id, filters);
  // One save at a time per broker: the limits are checked and the row is written under the same lock, and the same name and
  // filters saved again (a retry after a lost answer) gives the saved one back instead of a copy.
  const ins = await withTransaction(pool, async (db) => {
    await db.query("SELECT pg_advisory_xact_lock(hashtext($1))", [`saved_search:${broker.id}`]);
    const same = await db.query(`SELECT id FROM saved_searches WHERE ${mine} AND name = $3 AND filters = $4::jsonb LIMIT 1`, [broker.agency_id, broker.id, label, JSON.stringify(filters)]);
    if (same.rows.length) return { rows: same.rows, existing: true };
    const n = (await db.query(`SELECT count(*)::int AS n FROM saved_searches WHERE ${mine}`, [broker.agency_id, broker.id])).rows[0].n;
    if (n >= MAX_SAVED) return { error: "limit" };
    if (effectiveAlerts && (await db.query("SELECT count(*)::int AS n FROM saved_searches WHERE agency_id = $1 AND broker_id = $2 AND alerts_enabled AND fulfilled_at IS NULL", [broker.agency_id, broker.id])).rows[0].n >= MAX_ALERTING) return { error: "limit_alerts" };
    return db.query(
      "INSERT INTO saved_searches (agency_id, broker_id, name, filters, seen_ids, last_run_at, alerts_enabled, is_client_request) VALUES ($1, $2, $3, $4::jsonb, $5::uuid[], NOW(), $6, $7) RETURNING id",
      [broker.agency_id, broker.id, label, JSON.stringify(filters), out.ids, effectiveAlerts, clientRequest]
    );
  });
  if (ins.error) return { error: ins.error };
  if (ins.existing) return { ok: true, id: ins.rows[0].id };
  // What already fits is recorded as seen (all matches, no 100-unit cap), so only units that newly fit alert the broker.
  if (effectiveAlerts) await LeadRequests.recordBaseline(pool, broker.agency_id, null, ins.rows[0].id, filters);
  return { ok: true, id: ins.rows[0].id, ...(wantAlerts && !elig.ok ? { alertsBlocked: elig.missing } : {}) };
}

/** The broker's open client requests: every alerting search of theirs, tied to a lead or not. */
async function alertingCount(pool, broker) {
  const { rows } = await pool.query("SELECT count(*)::int AS n FROM saved_searches WHERE agency_id = $1 AND broker_id = $2 AND alerts_enabled AND fulfilled_at IS NULL", [broker.agency_id, broker.id]);
  return rows[0].n;
}

/** [{ id, name, filters, total, fresh }]: each search with how many units fit now and how many are new since it was last opened. */
async function list(pool, broker) {
  const { rows } = await pool.query(`SELECT id, name, filters, seen_ids, alerts_enabled FROM saved_searches WHERE ${mine} ORDER BY created_at DESC`, [broker.agency_id, broker.id]);
  const items = [];
  const fx = rows.length ? await Fx.loadRates(pool, broker.agency_id) : null;
  for (const s of rows) {
    const filters = SearchLink.sanitizeFilters(s.filters);
    const out = await run(pool, broker.agency_id, filters, { pageSize: 0, fx });
    const seen = new Set(s.seen_ids || []);
    items.push({ id: s.id, name: s.name, alerts: s.alerts_enabled, filters, total: out.total, fresh: out.ids.filter((id) => !seen.has(id)).length });
  }
  return items;
}

/** The saved search row with its sanitized filters, or null. */
async function get(pool, broker, id) {
  if (!UUID.test(String(id))) return null;
  const { rows } = await pool.query(`SELECT * FROM saved_searches WHERE id = $3 AND ${mine}`, [broker.agency_id, broker.id, id]);
  return rows[0] ? { ...rows[0], filters: SearchLink.sanitizeFilters(rows[0].filters) } : null;
}

/** Marks the ids as seen (the search was just opened). */
async function markSeen(pool, id, ids) {
  if (require("../lib/viewGuard").active()) return;
  await pool.query("UPDATE saved_searches SET seen_ids = $2::uuid[], last_run_at = NOW() WHERE id = $1", [id, ids]);
}

async function rename(pool, broker, id, name) {
  if (!UUID.test(String(id))) return { error: "not_found" };
  const label = String(name || "").trim().slice(0, 80);
  if (!label) return { error: "invalid" };
  const r = await pool.query(`UPDATE saved_searches SET name = $4 WHERE id = $3 AND ${mine}`, [broker.agency_id, broker.id, id, label]);
  return r.rowCount > 0 ? { ok: true, name: label } : { error: "not_found" };
}

async function remove(pool, broker, id) {
  if (!UUID.test(String(id))) return false;
  const r = await pool.query(`DELETE FROM saved_searches WHERE id = $3 AND ${mine}`, [broker.agency_id, broker.id, id]);
  return r.rowCount > 0;
}

module.exports = { ALERTS_OFF, run, MAX_ALERTING, alertingCount, MAX_SAVED, save, list, get, markSeen, rename, remove };
