// services/ownerGrowth.js — Growth for the platform owner: how far trials get, which sign-up months stay, where agencies heard
// about us, and who stopped paying. Test agencies are left out. Counts only: the samples are small.
"use strict";

const Insight = require("./ownerInsight");
const Money = require("./ownerMoney");
const AdminBoard = require("./adminBoard");
const { activeLog, ownerIds } = require("./dashboards");
const Stages = require("../domain/leadStages");
const { USED_EVENTS } = require("../lib/usageLog");

const DAY = 24 * 3600 * 1000;
const MONTHS = 6;

/** Trials started in the last 90 days and how many reached each step (services/adminBoard.js trialCohorts). */
async function funnel(pool, now) {
  const cohorts = await AdminBoard.trialCohorts(pool, new Date(now.getTime() - 90 * DAY).toISOString(), now);
  return [["started", "started"], ["verified", "verified"], ["activated", "activated"], ["week", "day7"], ["paid", "paid"]].map(([id, key]) => ({ id, n: cohorts.reduce((n, c) => n + c[key], 0) }));
}

/**
 * Agencies by sign-up month, and how many were still used 1, 2 and 3 months later: any activity in the 14 days up to N*30 days
 * after sign-up. Detailed logs go back 90 days; older days are read from log_daily_summary. N is null until the month is over and
 * every agency in it is that old.
 */
async function staying(pool, now) {
  const month = Money.monthOf(now);
  const first = Money.shiftMonth(month, 1 - MONTHS);
  const { rows } = await pool.query(
    `WITH c AS (SELECT id, coalesce(signed_up_at, created_at) AS at FROM agencies WHERE approval = 'approved' AND NOT is_test AND coalesce(signed_up_at, created_at) >= $1 AND coalesce(signed_up_at, created_at) <= $2),
      w AS (SELECT c.id, c.at, k, c.at + (k * 30 - 14) * interval '24 hours' AS lo, c.at + k * 30 * interval '24 hours' AS hi FROM c CROSS JOIN generate_series(1, 3) k)
     SELECT to_char(at AT TIME ZONE 'Africa/Cairo', 'YYYY-MM') AS month, k, count(*)::int AS size, max(hi) AS reached, count(*) FILTER (WHERE
         EXISTS (SELECT 1 FROM operation_logs o WHERE o.agency_id = w.id AND o.created_at >= w.lo AND o.created_at <= w.hi AND ${activeLog("o", "$3")})
         OR EXISTS (SELECT 1 FROM usage_events u WHERE u.agency_id = w.id AND u.event = ANY($4::text[]) AND u.created_at >= w.lo AND u.created_at <= w.hi AND u.broker_id IS NOT NULL AND NOT (u.broker_id = ANY($3::uuid[])))
         OR EXISTS (SELECT 1 FROM search_log s WHERE s.agency_id = w.id AND s.created_at >= w.lo AND s.created_at <= w.hi AND s.broker_id IS NOT NULL AND NOT (s.broker_id = ANY($3::uuid[])) AND NOT ('admin_view' = ANY(s.reasons)))
         OR EXISTS (SELECT 1 FROM log_daily_summary d WHERE d.agency_id = w.id AND (d.source = 'search_log' OR (d.source = 'usage_events' AND d.name = ANY($4::text[])))
                     AND d.day >= (w.lo AT TIME ZONE 'Africa/Cairo')::date AND d.day <= (w.hi AT TIME ZONE 'Africa/Cairo')::date))::int AS stayed
       FROM w GROUP BY 1, 2`,
    [Stages.cairoMidnight(`${first}-01`).toISOString(), now.toISOString(), ownerIds(), USED_EVENTS]
  );
  return Array.from({ length: MONTHS }, (_, i) => {
    const key = Money.shiftMonth(first, i);
    const at = (k) => rows.find((r) => r.month === key && r.k === k);
    const kept = (k) => (key < month && at(k) && new Date(at(k).reached) <= now ? at(k).stayed : null);
    return { month: key, size: at(1)?.size || 0, m1: kept(1), m2: kept(2), m3: kept(3) };
  });
}

/** Agencies that signed up in the last 90 days by where they heard about us, and how many of them paid for a plan. */
async function sources(pool, now) {
  const { rows } = await pool.query(
    `SELECT coalesce(a.signup_source, CASE WHEN a.referred_by IS NOT NULL THEN 'referral' END, 'unknown') AS id, count(*)::int AS signups,
            count(*) FILTER (WHERE EXISTS (SELECT 1 FROM payments p WHERE p.agency_id = a.id AND p.kind = 'plan' AND p.status = 'confirmed' AND p.amount_egp > 0))::int AS paid
       FROM agencies a WHERE a.approval <> 'rejected' AND NOT a.is_test AND coalesce(a.signed_up_at, a.created_at) >= $1 AND coalesce(a.signed_up_at, a.created_at) <= $2
      GROUP BY 1 ORDER BY signups DESC, id`,
    [new Date(now.getTime() - 90 * DAY).toISOString(), now.toISOString()]
  );
  return rows;
}

/** Agencies that stopped paying in the last months and have not come back, newest first. `kept` = Money.months() from one month earlier. */
function lost(kept, rows, now) {
  const month = Money.monthOf(now);
  const seen = new Map(rows.map((r) => [r.id, r.lastSeen]));
  const why = new Map(rows.map((r) => [r.id, r.record?.leave_reason]));
  const done = new Set(kept.get(month).map((a) => a.id));
  const out = [];
  for (let i = 0; i < MONTHS; i++) {
    const key = Money.shiftMonth(month, -i);
    const left = Money.movement(kept.get(Money.shiftMonth(key, -1)) || [], kept.get(key) || []).lost.items;
    for (const a of left) {
      if (done.has(a.id)) continue;
      done.add(a.id);
      out.push({ id: a.id, name: a.name, month: key, egp: a.egp, lastSeen: seen.get(a.id) || null, reason: why.get(a.id) || null });
    }
  }
  return out;
}

async function load(pool, { now = new Date(), rows = null } = {}) {
  const data = rows || (await Insight.rows(pool, { now }));
  const [f, s, src, kept] = await Promise.all([funnel(pool, now), staying(pool, now), sources(pool, now), Money.months(pool, data, { since: Money.shiftMonth(Money.monthOf(now), -MONTHS), now })]);
  return { funnel: f, staying: s, sources: src, lost: lost(kept, data, now) };
}

module.exports = { funnel, staying, sources, lost, load };
