// services/ownerGrowth.js — Growth for the platform owner: how far trials get, which sign-up months stay, where agencies heard
// about us, and who stopped paying. Test agencies are left out. Counts only: the samples are small.
"use strict";

const Insight = require("./ownerInsight");
const Money = require("./ownerMoney");
const AdminBoard = require("./adminBoard");
const { activeLog, ownerIds } = require("./dashboards");
const Stages = require("../domain/leadStages");
const { USED_EVENTS, SIGNUP_EVENTS } = require("../lib/usageLog");
const { notTest } = require("../lib/testAgencies");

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

/** New approved agencies (last 90 days) missing their first unit, first lead, or second teammate. */
async function featureDropoff(pool, now) {
  const { rows: [r] } = await pool.query(
    `SELECT /* vis:exempt */ count(*)::int AS total,
            count(*) FILTER (WHERE NOT EXISTS (SELECT 1 FROM listings l WHERE l.agency_id = a.id AND l.deleted_at IS NULL))::int AS no_unit,
            count(*) FILTER (WHERE NOT EXISTS (SELECT 1 FROM leads x WHERE x.agency_id = a.id))::int AS no_lead,
            count(*) FILTER (WHERE (SELECT count(*) FROM brokers b WHERE b.agency_id = a.id AND b.is_active) < 2)::int AS single_seat
       FROM agencies a
      WHERE a.approval = 'approved' AND NOT a.is_test
        AND coalesce(a.signed_up_at, a.created_at) >= $1 AND coalesce(a.signed_up_at, a.created_at) <= $2`,
    [new Date(now.getTime() - 90 * DAY).toISOString(), now.toISOString()]
  );
  const total = r?.total || 0;
  const pct = (n) => (total ? Math.round((100 * n) / total) : 0);
  return { total, noUnit: r?.no_unit || 0, noUnitPct: pct(r?.no_unit || 0), noLead: r?.no_lead || 0, noLeadPct: pct(r?.no_lead || 0), singleSeat: r?.single_seat || 0, singleSeatPct: pct(r?.single_seat || 0) };
}

/** Counts of leave_reason across non-test agencies that recorded one. */
async function churnReasons(pool) {
  const { rows } = await pool.query(
    `SELECT leave_reason AS reason, count(*)::int AS count
       FROM agencies WHERE NOT is_test AND leave_reason IS NOT NULL
      GROUP BY 1 ORDER BY count DESC, 1`
  );
  return rows;
}

/** Trial sign-ups and conversions to paid in the last 90 days, grouped by current plan. */
async function trialByPlan(pool, now) {
  const { rows } = await pool.query(
    `SELECT a.plan, count(*)::int AS signups,
            count(*) FILTER (WHERE EXISTS (SELECT 1 FROM payments p WHERE p.agency_id = a.id AND p.kind = 'plan' AND p.status = 'confirmed' AND p.amount_egp > 0))::int AS paid
       FROM agencies a
      WHERE a.approval = 'approved' AND NOT a.is_test AND a.trial_ends_at IS NOT NULL
        AND coalesce(a.signed_up_at, a.created_at) >= $1 AND coalesce(a.signed_up_at, a.created_at) <= $2
      GROUP BY 1 ORDER BY signups DESC, 1`,
    [new Date(now.getTime() - 90 * DAY).toISOString(), now.toISOString()]
  );
  return rows;
}

/** Sign-up & download funnel from usage_events (last 30 days): page views, store clicks, submissions, verifications, plus failure reasons. */
async function signupTrack(pool, now) {
  const since = new Date(now.getTime() - 30 * DAY).toISOString();
  const { rows } = await pool.query(
    `SELECT event, ok, coalesce(meta->>'reason', '') AS reason, count(*)::int AS n
       FROM usage_events
      WHERE created_at >= $1 AND event = ANY($2::text[]) AND ${notTest("usage_events.agency_id")}
      GROUP BY 1, 2, 3`,
    [since, SIGNUP_EVENTS]
  );
  const okMap = new Map();
  const failMap = new Map();
  for (const r of rows) {
    if (r.ok) okMap.set(r.event, (okMap.get(r.event) || 0) + r.n);
    else {
      const key = r.reason || "other";
      failMap.set(key, (failMap.get(key) || 0) + r.n);
    }
  }
  return {
    steps: SIGNUP_EVENTS.map((id) => ({ id, n: okMap.get(id) || 0 })),
    failures: [...failMap.entries()].map(([reason, n]) => ({ reason, n })).sort((a, b) => b.n - a.n).slice(0, 6)
  };
}

const ADOPTION_EVENTS = [
  "checklist_step_tapped", "checklist_step_done", "checklist_closed", "checklist_reopened",
  "daily_tip_shown", "daily_tip_try", "daily_tip_got_it", "daily_tip_dismiss", "daily_tip_paused",
  "lead_flag_sent", "lead_flag_done"
];

/** Adoption & usage metrics (last 30 days, excluding test agencies): checklist, daily tips, Ask for help, and channel split. */
async function adoptionTrack(pool, now) {
  const since = new Date(now.getTime() - 30 * DAY).toISOString();
  const [{ rows }, { rows: openRows }] = await Promise.all([
    pool.query(
      `SELECT event, channel, coalesce(meta->>'tip', '') AS tip, coalesce(meta->>'part', '') AS part, count(*)::int AS n
         FROM usage_events
        WHERE created_at >= $1 AND event = ANY($2::text[]) AND ${notTest("usage_events.agency_id")}
        GROUP BY 1, 2, 3, 4`,
      [since, ADOPTION_EVENTS]
    ),
    pool.query(`SELECT count(*)::int AS n FROM lead_requests r JOIN agencies a ON a.id = r.agency_id WHERE r.handled_at IS NULL AND NOT a.is_test`).catch(() => ({ rows: [{ n: 0 }] }))
  ]);
  const counts = {};
  const channels = { web: 0, app: 0 };
  const tipTry = new Map();
  const tipDismiss = new Map();
  const stepTap = new Map();
  for (const r of rows) {
    counts[r.event] = (counts[r.event] || 0) + r.n;
    if (r.channel === "web" || r.channel === "app") channels[r.channel] += r.n;
    if (r.event === "daily_tip_try" && r.tip) tipTry.set(r.tip, (tipTry.get(r.tip) || 0) + r.n);
    if (r.event === "daily_tip_dismiss" && r.tip) tipDismiss.set(r.tip, (tipDismiss.get(r.tip) || 0) + r.n);
    if (r.event === "checklist_step_tapped" && r.part) stepTap.set(r.part, (stepTap.get(r.part) || 0) + r.n);
  }
  const top = (m) => [...m.entries()].map(([id, n]) => ({ id, n })).sort((a, b) => b.n - a.n).slice(0, 5);
  return {
    counts,
    channels,
    openFlags: openRows[0]?.n || 0,
    topTipsTried: top(tipTry),
    topTipsDismissed: top(tipDismiss),
    topStepsTapped: top(stepTap)
  };
}

async function load(pool, { now = new Date(), rows = null } = {}) {
  const data = rows || (await Insight.rows(pool, { now }));
  const [f, s, src, kept, dropoff, reasons, byPlan, track, adoption] = await Promise.all([
    funnel(pool, now), staying(pool, now), sources(pool, now),
    Money.months(pool, data, { since: Money.shiftMonth(Money.monthOf(now), -MONTHS), now }),
    featureDropoff(pool, now), churnReasons(pool), trialByPlan(pool, now),
    signupTrack(pool, now),
    adoptionTrack(pool, now)
  ]);
  return { funnel: f, staying: s, sources: src, lost: lost(kept, data, now), dropoff, churnReasons: reasons, trialByPlan: byPlan, signupTrack: track, adoption };
}

module.exports = { funnel, staying, sources, lost, featureDropoff, churnReasons, trialByPlan, signupTrack, adoptionTrack, load };
