// services/failures.js — Failed and refused actions for the CRM owner: a filtered list (agency, day, person) and a daily
// Telegram summary. Sources: operation_logs rows of the failure types below.
"use strict";

const { dueDay } = require("../lib/dailyAt");
const { alertOwner } = require("../lib/errorReports");
const { SEVERITIES, SEVERITY_SQL } = require("../lib/failureInfo");

const TYPES = ["web_failed", "app_failed", "unit_write_refused", "swallowed_error"];
const PAGE = 50;
const DAY = 24 * 3600 * 1000;

/** @returns {Promise<Object[]>} newest first; filters: { agency, person, from, to (Date), offset } */
async function list(pool, { agency = null, person = null, from = null, to = null, offset = 0, severity = null } = {}) {
  const { rows } = await pool.query(
    `SELECT o.id, o.created_at, o.operation_type, o.error_code, o.listing_code, o.metadata,
            a.name AS agency_name, b.name AS broker_name
       FROM operation_logs o
       LEFT JOIN agencies a ON a.id = o.agency_id
       LEFT JOIN brokers b ON b.id = o.broker_id
      WHERE o.operation_type = ANY($1)
        AND ($2::uuid IS NULL OR o.agency_id = $2)
        AND ($3::uuid IS NULL OR o.broker_id = $3)
        AND ($4::timestamptz IS NULL OR o.created_at >= $4)
        AND ($5::timestamptz IS NULL OR o.created_at < $5)
        AND ($8::text IS NULL OR (${SEVERITY_SQL}) = $8)
      ORDER BY o.created_at DESC LIMIT $6 OFFSET $7`,
    [TYPES, agency, person, from, to, PAGE + 1, offset, SEVERITIES.includes(severity) ? severity : null]
  );
  return rows;
}

/** Agencies and people that have failures, for the filter lists. */
async function filters(pool) {
  const [agencies, people] = await Promise.all([
    pool.query("SELECT DISTINCT a.id, a.name FROM operation_logs o JOIN agencies a ON a.id = o.agency_id WHERE o.operation_type = ANY($1) ORDER BY a.name", [TYPES]),
    pool.query("SELECT DISTINCT b.id, b.name, b.agency_id FROM operation_logs o JOIN brokers b ON b.id = o.broker_id WHERE o.operation_type = ANY($1) ORDER BY b.name", [TYPES])
  ]);
  return { agencies: agencies.rows, people: people.rows };
}

/** The last 24 hours as text lines: counts by agency and the most common reasons. null when there were none. */
async function summaryText(pool, now = new Date()) {
  const since = new Date(now.getTime() - DAY);
  const { rows } = await pool.query(
    `SELECT COALESCE(a.name, '—') AS agency, o.error_code AS reason, count(*)::int AS n
       FROM operation_logs o LEFT JOIN agencies a ON a.id = o.agency_id
      WHERE o.operation_type = ANY($1) AND o.created_at >= $2
      GROUP BY 1, 2 ORDER BY n DESC LIMIT 40`,
    [TYPES, since]
  );
  if (!rows.length) return null;
  const total = rows.reduce((s, r) => s + r.n, 0);
  const lines = rows.slice(0, 12).map((r) => `${r.n} × ${r.reason || "?"} (${r.agency})`);
  const sev = { high: 0, medium: 0, low: 0 };
  const { rows: bySev } = await pool.query(
    `SELECT (${SEVERITY_SQL}) AS sev, count(*)::int AS n FROM operation_logs o WHERE o.operation_type = ANY($1) AND o.created_at >= $2 GROUP BY 1`,
    [TYPES, since]
  );
  for (const r of bySev) if (r.sev in sev) sev[r.sev] = r.n;
  // Daily Telegram digest is only for real server/swallowed errors; low/medium refusals stay on /app/failures.
  if (sev.high === 0) return null;
  return [`📋 Wehdat Hub failures, last 24 h: ${total} (${sev.high} high, ${sev.medium} medium, ${sev.low} low)`,...lines, "Details: /app/failures"].join("\n");
}

/** Daily failure summary to the owner on Telegram. */
function summaryJob() {
  return {
    name: "failures_daily",
    everyMs: 5 * 60 * 1000,
    run: async ({ pool, now, watermark }) => {
      const at = now ? new Date(now) : new Date();
      // 09:00 Cairo, catching up once if the server was down then.
      const day = dueDay(at, watermark, 9);
      if (watermark && !day) return { counts: { sent: 0 } };
      const text = await summaryText(pool, at);
      const sent = text ? await alertOwner(text, { category: "failures_digest", pool }) : false;
      return { counts: { sent: sent ? 1 : 0 }, watermark: { ...watermark, day } };
    }
  };
}

module.exports = { TYPES, PAGE, list, filters, summaryText, summaryJob };
