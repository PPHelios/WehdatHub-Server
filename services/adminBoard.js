// services/adminBoard.js — The owner's board: seven tabs of numbers, computed nightly and on a manual refresh (one per
// tab, at most every 10 minutes), then read from stored rows. Numbers only: no client names or phones. Money figures are
// estimates: AI cost is the logged estimate converted at the planning dollar rate (ADMIN_USD_EGP overrides) and fixed costs are what the owner
// enters. Owner only (services/dashboards.js isOwner); the page and the refresh are checked in the route.
"use strict";

const Credits = require("./credits");
const Signup = require("./signup");
const Vis = require("../lib/visibility");
const Stages = require("../domain/leadStages");
const { dueDay } = require("../lib/dailyAt");
const ChatImportReport = require("./chatImportReport");
const PlaceReview = require("./placeReview");
const OpsDaily = require("../lib/opsDaily");
const UsageLog = require("../lib/usageLog");
const { activeLog, ownerIds } = require("./dashboards");
const { notTest } = require("../lib/testAgencies");

const DAY = 24 * 3600 * 1000;
const TABS = ["overview", "money", "ai", "performance", "search", "agencies", "operations", "health", "content"];
// The board shows five views; each groups stored tabs (the first is the one it opens on).
const VIEWS = { today: ["overview", "operations"], agencies: ["agencies", "ai"], money: ["money"], health: ["health", "performance", "search"], content: ["content"] };
// Yesterday (the last 24 hours), 7 days, Month (30 days). Each is stored once per tab.
const PERIODS = [1, 7, 30];
const REFRESH_COOLDOWN_MS = 10 * 60 * 1000;

// The owner's planning rate (Plans page); ADMIN_USD_EGP still overrides it where set.
const usdToEgp = () => Number(process.env.ADMIN_USD_EGP) > 0 ? Number(process.env.ADMIN_USD_EGP) : require("../domain/plans").FX.egpPerUsd;
const round = (n, d = 2) => Math.round((Number(n) || 0) * 10 ** d) / 10 ** d;
const pct = (part, whole) => (whole > 0 ? round((100 * part) / whole, 1) : 0);

async function rows(pool, sql, params = []) {
  return (await pool.query(sql, params)).rows;
}

async function paidIn(pool, since) {
  const [r] = await rows(pool, "SELECT coalesce(sum(COALESCE(received_egp, amount_egp)), 0)::float AS egp FROM payments WHERE status = 'confirmed' AND confirmed_at >= $1 AND " + notTest("payments.agency_id"), [since]);
  return r.egp;
}

async function aiTotals(pool, since) {
  const [r] = await rows(pool, `SELECT coalesce(sum(estimated_cost_usd), 0)::float AS usd, count(*)::int AS calls
    FROM operation_logs WHERE created_at >= $1 AND model_used IS NOT NULL AND ${notTest("operation_logs.agency_id")}`, [since]);
  return { usd: round(r.usd, 4), egp: round(r.usd * usdToEgp()), calls: r.calls };
}

async function computeAdoption(pool, since, now) {
  const previous = new Date(2 * Date.parse(since) - now.getTime()).toISOString();
  const [seats] = await rows(pool, "SELECT count(*)::int AS enabled FROM brokers WHERE is_active AND " + notTest("brokers.agency_id"));
  const features = await rows(pool, `WITH events AS (
    SELECT broker_id, agency_id, created_at, 'search' AS feature
    FROM search_log WHERE created_at >= $3 AND created_at < $2 AND NOT ('admin_view' = ANY(reasons))
    UNION ALL
    SELECT broker_id, agency_id, created_at,
      CASE WHEN operation_type = 'lead_capture' THEN 'lead_created'
           WHEN operation_type = 'web_import_apply' THEN 'web_import'
           ELSE 'unit_saved' END AS feature
    FROM operation_logs WHERE created_at >= $3 AND created_at < $2 AND status = 'success'
      AND (operation_type IN ('app_unit_create', 'app_unit_edit', 'web_unit_create', 'web_unit_edit', 'web_import_apply')
           OR (operation_type = 'lead_capture' AND metadata->>'outcome' = 'created'))
    UNION ALL
    SELECT broker_id, agency_id, created_at, 'app_import' AS feature
    FROM usage_events WHERE channel = 'app' AND event = 'wa_import_add' AND ok AND meta->>'outcome' = 'saved'
      AND created_at >= $3 AND created_at < $2
    UNION ALL
    SELECT broker_id, agency_id, created_at, 'ad_studio' AS feature
    FROM usage_events WHERE channel IN ('web', 'app') AND event IN ('ad_copy', 'ad_share', 'ad_download', 'ad_save_photos') AND ok
      AND created_at >= $3 AND created_at < $2
  ), usage AS (
    SELECT e.feature, e.broker_id, e.agency_id, bool_or(e.created_at >= $1) AS current_period,
      bool_or(e.created_at < $1) AS prior_period
    FROM events e JOIN brokers b ON b.id = e.broker_id AND b.agency_id = e.agency_id AND b.is_active
    WHERE ${notTest("e.agency_id")}
    GROUP BY 1, 2, 3
  )
  SELECT f.feature, count(DISTINCT u.broker_id) FILTER (WHERE u.current_period)::int AS brokers,
    count(DISTINCT u.agency_id) FILTER (WHERE u.current_period)::int AS agencies,
    count(DISTINCT u.broker_id) FILTER (WHERE u.current_period AND u.prior_period)::int AS returned
  FROM (VALUES ('search'), ('unit_saved'), ('web_import'), ('app_import'), ('lead_created'), ('ad_studio')) AS f(feature)
  LEFT JOIN usage u ON u.feature = f.feature GROUP BY f.feature ORDER BY f.feature`, [since, now.toISOString(), previous]);
  return { enabled: seats.enabled, features };
}

// Usage events that mean a person used the app: a page opened ('active', once a day) or a main action (lib/usageLog.js).
const USED = "(usage_events.event = 'active' OR usage_events.event LIKE 'did\\_%')";
/**
 * SQL rows (agency_id, broker_id, created_at) of who did anything since $1: a successful logged action or a usage event. $2 = the
 * platform owner's ids, left out. Test agencies are left out too, unless `test` (an agency's own page).
 */
const activitySql = ({ test = false } = {}) => `SELECT agency_id, broker_id, created_at FROM operation_logs WHERE created_at >= $1 AND ${activeLog("", "$2")}${test ? "" : ` AND ${notTest("operation_logs.agency_id")}`}
  UNION ALL SELECT agency_id, broker_id, created_at FROM usage_events WHERE created_at >= $1 AND ${USED} AND broker_id IS NOT NULL AND NOT (broker_id = ANY($2::uuid[]))${test ? "" : ` AND ${notTest("usage_events.agency_id")}`}`;
const ACTIVITY = activitySql();

/** SQL: the last time anyone in the agency (or, with who = "broker_id", that person) used the app. One index read per event and agency. */
const lastUseSql = (id, owners, who = "agency_id") => `GREATEST(
      (SELECT max(o.created_at) FROM operation_logs o WHERE o.${who} = ${id} AND ${activeLog("o", owners)}),
      (SELECT max(u.created_at) FROM usage_events u WHERE u.${who} = ${id} AND u.event = ANY(ARRAY[${UsageLog.USED_EVENTS.map((e) => `'${e}'`).join(", ")}]) AND u.broker_id IS NOT NULL AND NOT (u.broker_id = ANY(${owners}::uuid[]))))`;

/** People and agencies active today, in the last 7 and 30 days, and the day browsing started to count. */
async function computeActive(pool, now) {
  const out = {};
  const today = Stages.cairoDayAt(now, 0, 0).getTime();
  for (const [key, back] of [["day", 0], ["week", 6], ["month", 29]]) {
    const [r] = await rows(pool, `SELECT count(DISTINCT broker_id)::int AS people, count(DISTINCT agency_id)::int AS agencies FROM (${ACTIVITY}) x`, [new Date(today - back * DAY).toISOString(), ownerIds()]);
    out[key] = r;
  }
  const [first] = await rows(pool, "SELECT to_char(min(created_at) AT TIME ZONE 'Africa/Cairo', 'YYYY-MM-DD') AS day FROM usage_events WHERE event = 'active'");
  return { ...out, since: first?.day || null };
}

/** Main actions by month: the daily totals kept after 90 days together with the rows still in detail. */
async function usageByMonth(pool) {
  return rows(pool, `SELECT month, sum(n)::int AS uses FROM (
      SELECT to_char(day, 'YYYY-MM') AS month, n FROM log_daily_summary WHERE source = 'usage_events' AND name LIKE 'did\\_%' AND ${notTest("log_daily_summary.agency_id")}
      UNION ALL
      SELECT to_char(created_at AT TIME ZONE 'Africa/Cairo', 'YYYY-MM'), 1 FROM usage_events WHERE event LIKE 'did\\_%' AND ${notTest("usage_events.agency_id")}
    ) x GROUP BY month ORDER BY month DESC LIMIT 12`);
}

/** Typical and slowest 5% time to show each main screen. Every slow load is sent but only 1 in 10 of the others, so those count ten times. */
async function screenSpeed(pool, since) {
  return rows(pool, `SELECT channel, meta->>'screen' AS screen, count(*)::int AS sent,
      round(percentile_cont(0.5) WITHIN GROUP (ORDER BY ms))::int AS p50_ms, round(percentile_cont(0.95) WITHIN GROUP (ORDER BY ms))::int AS p95_ms
    FROM usage_events CROSS JOIN LATERAL generate_series(1, CASE WHEN ms > 3000 THEN 1 ELSE 10 END) w
    WHERE event = 'screen_load' AND ms IS NOT NULL AND created_at >= $1 AND ${notTest("usage_events.agency_id")} GROUP BY 1, 2 ORDER BY 1, 2`, [since]);
}

async function computeOverview(pool, since, now) {
  const [ai, paid] = [await aiTotals(pool, since), await paidIn(pool, since)];
  const [counts] = await rows(pool, `SELECT
      (SELECT count(DISTINCT agency_id)::int FROM (${ACTIVITY}) x) AS agencies,
      (SELECT count(DISTINCT broker_id)::int FROM (${ACTIVITY}) x) AS brokers,
      (SELECT count(*)::int FROM listings WHERE ${Vis.allUnits()} AND created_at >= $1 AND ${notTest("listings.agency_id")}) AS units,
      (SELECT count(*)::int FROM leads WHERE ${Vis.allLeads()} AND created_at >= $1 AND ${notTest("leads.agency_id")}) AS leads,
      (SELECT count(*)::int FROM error_events WHERE created_at >= $1 AND kind = 'error' AND ${notTest("error_events.agency_id")}) AS errors`, [since, ownerIds()]);
  return { paidInEgp: round(paid), aiUsd: ai.usd, aiEgp: ai.egp, aiCalls: ai.calls, ...counts, active: await computeActive(pool, now), history: await usageByMonth(pool), adoption: await computeAdoption(pool, since, now) };
}

async function computeMoney(pool, since, now) {
  const paid = await paidIn(pool, since);
  const ai = await aiTotals(pool, since);
  // A month counts when it starts inside the period, and the running month always does. Prorate fixed costs for sub-30-day windows.
  const windowDays = Math.max(1, (now.getTime() - new Date(since).getTime()) / (24 * 3600 * 1000));
  const [fixed] = await rows(pool, "SELECT coalesce(sum(amount_egp), 0)::float AS egp FROM fixed_costs WHERE month <= $2::date AND (month >= $1::timestamptz::date OR month = date_trunc('month', $2::date)::date)", [since, Stages.cairoDay(now)]);
  const [pending] = await rows(pool, "SELECT count(*)::int AS n FROM payments WHERE status = 'pending' AND " + notTest("payments.agency_id"));
  const fixedEgp = round(windowDays < 28 ? fixed.egp * (windowDays / 30) : fixed.egp);
  return {
    paidInEgp: round(paid),
    aiEgp: ai.egp,
    fixedEgp,
    netEgp: round(paid - ai.egp - fixedEgp),
    pendingPayments: pending.n,
    note: "AI cost is an estimate at the planning dollar rate; fixed costs are prorated for windows shorter than a month."
  };
}

async function computeAi(pool, since, now) {
  const perAgency = await rows(pool, `SELECT a.id, a.name, a.plan, count(o.*)::int AS calls,
      count(o.*) FILTER (WHERE o.status = 'failed')::int AS failed, coalesce(sum(o.estimated_cost_usd), 0)::float AS usd
    FROM agencies a LEFT JOIN operation_logs o ON o.agency_id = a.id AND o.created_at >= $1 AND o.model_used IS NOT NULL
    WHERE NOT a.is_test GROUP BY a.id, a.name, a.plan ORDER BY usd DESC, a.name`, [since]);
  const [total, usage] = await Promise.all([aiTotals(pool, since), Credits.usageByAgency(pool, { now, includeInactive: true })]);
  const usageMap = new Map(usage.map((u) => [u.id, u]));
  const agencies = perAgency.map((a) => {
    const q = usageMap.get(a.id) || { used: 0, total: 0, pct: 0 };
    return { id: a.id, name: a.name, plan: a.plan, calls: a.calls, failed: a.failed, usd: round(a.usd, 4), egp: round(a.usd * usdToEgp()), sharePct: pct(a.usd, total.usd), quotaUsed: q.used, quotaTotal: q.total, quotaPct: q.pct };
  });
  const actions = (await rows(pool, `SELECT operation_type AS action, count(*)::int AS calls, coalesce(sum(estimated_cost_usd), 0)::float AS usd,
      coalesce(sum((metadata->>'cached_input_tokens')::bigint), 0)::float AS cached,
      coalesce(sum(tokens_input) FILTER (WHERE metadata->>'cached_input_tokens' IS NOT NULL), 0)::float AS measured_input
    FROM operation_logs WHERE created_at >= $1 AND model_used IS NOT NULL AND ${notTest("operation_logs.agency_id")} GROUP BY 1 ORDER BY usd DESC, calls DESC LIMIT 20`, [since])).map((r) => ({
    action: r.action, calls: r.calls, usd: round(r.usd, 4), egp: round(r.usd * usdToEgp()), sharePct: pct(r.usd, total.usd),
    cachedPct: r.measured_input > 0 ? pct(r.cached, r.measured_input) : null
  }));
  return { totalUsd: total.usd, totalEgp: total.egp, totalCalls: total.calls, agencies, actions };
}

async function computePerformance(pool, since) {
  const byAction = (await rows(pool, `SELECT operation_type AS action, count(*)::int AS calls, count(*) FILTER (WHERE status IN ('failed', 'error') AND coalesce(error_code, '') !~ '^http_4' AND operation_type <> 'unit_write_refused')::int AS failed,
      count(*) FILTER (WHERE status IN ('failed', 'error') AND (coalesce(error_code, '') ~ '^http_4' OR operation_type = 'unit_write_refused'))::int AS refused,
      percentile_cont(0.5) WITHIN GROUP (ORDER BY total_duration_ms) FILTER (WHERE total_duration_ms IS NOT NULL)::float AS p50,
      percentile_cont(0.95) WITHIN GROUP (ORDER BY total_duration_ms) FILTER (WHERE total_duration_ms IS NOT NULL)::float AS p95
    FROM operation_logs WHERE created_at >= $1 AND ${notTest("operation_logs.agency_id")} GROUP BY 1 ORDER BY calls DESC LIMIT 25`, [since])).map((r) => ({ action: r.action, calls: r.calls, failed: r.failed, refused: r.refused, errorPct: ["app_failed", "web_failed", "unit_write_refused", "swallowed_error"].includes(r.action) ? null : pct(r.failed, r.calls), p50Ms: round(r.p50, 0), p95Ms: round(r.p95, 0) }));
  const [delays] = await rows(pool, `SELECT round(avg(gemini_ms))::int AS ai_ms, round(avg(db_ms))::int AS db_ms, round(avg(media_download_ms))::int AS media_ms,
      round(avg(flyer_render_ms))::int AS flyer_ms, round(avg(storage_upload_ms))::int AS storage_ms FROM operation_logs WHERE created_at >= $1 AND ${notTest("operation_logs.agency_id")}`, [since]);
  const [mediaP95Ms] = await rows(pool, `SELECT
    round(percentile_cont(0.95) WITHIN GROUP (ORDER BY image_process_ms) FILTER (WHERE image_process_ms > 0))::int AS image_ms,
    round(percentile_cont(0.95) WITHIN GROUP (ORDER BY flyer_render_ms) FILTER (WHERE flyer_render_ms > 0))::int AS flyer_ms,
    round(percentile_cont(0.95) WITHIN GROUP (ORDER BY storage_upload_ms) FILTER (WHERE storage_upload_ms > 0))::int AS storage_ms
    FROM operation_logs WHERE created_at >= $1 AND ${notTest("operation_logs.agency_id")}`, [since]);
  const voiceStages = await rows(pool, `SELECT coalesce(meta->>'stage', event) AS stage,
    coalesce(meta->>'outcome', CASE WHEN ok THEN 'success' ELSE 'failed' END) AS outcome,
    count(*)::int AS calls, round(percentile_cont(0.95) WITHIN GROUP (ORDER BY ms))::int AS p95_ms
    FROM usage_events WHERE created_at >= $1 AND event IN ('voice_transcript_outcome', 'server_voice_request', 'server_voice_upload', 'server_voice_transcription') AND ${notTest("usage_events.agency_id")}
    GROUP BY 1, 2 ORDER BY 1, 2`, [since]);
  const routes = await OpsDaily.table(pool, "route", since);
  const jobs = await OpsDaily.table(pool, "job", since);
  return { byAction, avgMs: delays, mediaP95Ms, voiceStages, routes, jobs, screens: await screenSpeed(pool, since) };
}

async function computeSearch(pool, since) {
  const [t] = await rows(pool, `SELECT count(*)::int AS total,
      count(*) FILTER (WHERE total = 0 AND coalesce(cardinality(asked), 0) = 0)::int AS no_result,
      count(*) FILTER (WHERE cardinality(disagree) > 0)::int AS disagreed,
      count(*) FILTER (WHERE cardinality(asked) > 0)::int AS asked,
      count(*) FILTER (WHERE guesses IS NOT NULL)::int AS guessed,
      count(*) FILTER (WHERE ai_error IS NOT NULL)::int AS ai_errors
    FROM search_log WHERE created_at >= $1 AND ${notTest("search_log.agency_id")}`, [since]);
  const bySource = await rows(pool, `SELECT coalesce(source, 'unknown') AS source, count(*)::int AS n FROM search_log WHERE created_at >= $1 AND ${notTest("search_log.agency_id")} GROUP BY 1 ORDER BY n DESC`, [since]);
  const [rep] = await rows(pool, `SELECT count(*)::int AS n FROM search_reports WHERE created_at >= $1 AND ${notTest("search_reports.agency_id")}`, [since]);
  const asked = await rows(pool, `SELECT w, count(*)::int AS n FROM search_log, unnest(asked) AS w WHERE created_at >= $1 AND ${notTest("search_log.agency_id")} GROUP BY w ORDER BY n DESC LIMIT 15`, [since]);
  const disagree = await rows(pool, `SELECT f, count(*)::int AS n FROM search_log, unnest(disagree) AS f WHERE created_at >= $1 AND ${notTest("search_log.agency_id")} GROUP BY f ORDER BY n DESC LIMIT 10`, [since]);
  const guesses = await rows(pool, `SELECT g->>'typed' AS typed, g->>'as' AS as_place, count(*)::int AS n
    FROM search_log, jsonb_array_elements(guesses) AS g WHERE created_at >= $1 AND guesses IS NOT NULL AND ${notTest("search_log.agency_id")} GROUP BY 1, 2 ORDER BY n DESC LIMIT 15`, [since]);
  return {
    total: t.total, noResult: t.no_result, noResultPct: pct(t.no_result, t.total), disagreed: t.disagreed, asked: t.asked, guessed: t.guessed, aiErrors: t.ai_errors, reports: rep.n,
    bySource, askedWords: asked, disagreedFilters: disagree, guessedSpellings: guesses.map((g) => ({ typed: g.typed, as: g.as_place, n: g.n }))
  };
}

async function computeAgencies(pool, since) {
  const list = await rows(pool, `SELECT a.id, a.name, a.plan,
      (SELECT count(*)::int FROM brokers b WHERE b.agency_id = a.id AND b.is_active) AS brokers,
      ${lastUseSql("a.id", "$2")} AS last_active,
      (SELECT count(*)::int FROM listings l WHERE ${Vis.allUnits()} AND l.agency_id = a.id AND l.created_at >= $1) AS units,
      (SELECT count(*)::int FROM leads l WHERE ${Vis.allLeads()} AND l.agency_id = a.id AND l.created_at >= $1) AS leads,
      (SELECT count(DISTINCT o.broker_id)::int FROM operation_logs o WHERE o.agency_id = a.id AND o.created_at >= $1 AND ${activeLog("o", "$2")}) AS active_brokers,
      (SELECT coalesce(sum(o.estimated_cost_usd), 0)::float FROM operation_logs o WHERE o.agency_id = a.id AND o.created_at >= $1) AS usd
    FROM agencies a WHERE NOT a.is_test ORDER BY a.name`, [since, ownerIds()]);
  return list.map((a) => ({ id: a.id, name: a.name, plan: a.plan, brokers: a.brokers, lastActive: a.last_active, units: a.units, leads: a.leads, activeBrokers: a.active_brokers, aiEgp: round(a.usd * usdToEgp()) }));
}

async function computeOperations(pool, since) {
  const [errs] = await rows(pool, `SELECT count(*) FILTER (WHERE kind = 'error' AND resolved_at IS NULL)::int AS open_errors,
      count(*) FILTER (WHERE kind = 'report' AND resolved_at IS NULL)::int AS open_reports FROM error_events WHERE created_at >= $1 AND ${notTest("error_events.agency_id")}`, [since]);
  const [pay] = await rows(pool, "SELECT count(*)::int AS n FROM payments WHERE status = 'pending' AND " + notTest("payments.agency_id"));
  const credits = await Credits.pendingRequests(pool);
  const signups = await Signup.pending(pool);
  return { openErrors: errs.open_errors, openReports: errs.open_reports, pendingPayments: pay.n, pendingCreditRequests: credits.filter((r) => !r.is_test).length, pendingSignups: signups.length };
}

/** One number per day for the last `days` days: new units, new leads, AI calls, active brokers, errors. Numbers only. */
async function dailySeries(pool, since, now) {
  // Cairo days (not UTC): each source is grouped once by its Cairo date, then joined to the day list.
  const cairo = (c) => `(${c} AT TIME ZONE 'Africa/Cairo')::date`;
  return rows(pool, `WITH d AS (SELECT generate_series(${cairo("$1::timestamptz")}, ${cairo("$2::timestamptz")}, interval '1 day')::date AS day),
    u AS (SELECT ${cairo("l.created_at")} AS day, count(*)::int AS n FROM listings l WHERE ${Vis.allUnits()} AND l.created_at >= $1 AND ${notTest("l.agency_id")} GROUP BY 1),
    l AS (SELECT ${cairo("l.created_at")} AS day, count(*)::int AS n FROM leads l WHERE ${Vis.allLeads()} AND l.created_at >= $1 AND ${notTest("l.agency_id")} GROUP BY 1),
    a AS (SELECT ${cairo("o.created_at")} AS day, count(*)::int AS n FROM operation_logs o WHERE o.model_used IS NOT NULL AND o.created_at >= $1 AND ${notTest("o.agency_id")} GROUP BY 1),
    b AS (SELECT ${cairo("o.created_at")} AS day, count(DISTINCT o.broker_id)::int AS n FROM operation_logs o WHERE ${activeLog("o", "$3")} AND o.created_at >= $1 AND ${notTest("o.agency_id")} GROUP BY 1),
    e AS (SELECT ${cairo("e.created_at")} AS day, count(*)::int AS n FROM error_events e WHERE e.kind = 'error' AND e.created_at >= $1 AND ${notTest("e.agency_id")} GROUP BY 1)
    SELECT to_char(d.day, 'YYYY-MM-DD') AS day, coalesce(u.n, 0) AS units, coalesce(l.n, 0) AS leads, coalesce(a.n, 0) AS ai_calls,
      coalesce(b.n, 0) AS active_brokers, coalesce(e.n, 0) AS errors
    FROM d LEFT JOIN u USING (day) LEFT JOIN l USING (day) LEFT JOIN a USING (day) LEFT JOIN b USING (day) LEFT JOIN e USING (day) ORDER BY d.day`,
    [since, now.toISOString(), ownerIds()]);
}

const TRIALS_SQL = `WITH trials AS (
    SELECT f.*, payment.first_paid_at,
      LEAST($2::timestamptz, f.verified_at + f.granted_days * interval '24 hours', payment.first_paid_at) AS activity_until
    FROM trial_funnel f
    LEFT JOIN LATERAL (
      SELECT min(p.confirmed_at) AS first_paid_at
      FROM payments p WHERE p.agency_id = f.agency_id AND p.kind = 'plan' AND p.status = 'confirmed'
        AND p.amount_egp > 0 AND p.confirmed_at >= f.verified_at AND p.confirmed_at <= $2
    ) payment ON true
    WHERE f.started_at >= $1 AND f.started_at <= $2 AND ${notTest("f.agency_id")}
  )`;

/** Trials started since `since`, by the offer shown when the website accepted the registration, and how far each got. */
const trialCohorts = (pool, since, now) => rows(pool, `${TRIALS_SQL}
  SELECT t.tier, t.offered_days, t.offered_credits,
    count(*)::int AS started,
    count(t.telegram_opened_at)::int AS opened,
    count(t.verified_at)::int AS verified,
    count(*) FILTER (WHERE a.first_action IS NOT NULL)::int AS activated,
    count(*) FILTER (WHERE t.activity_until >= t.verified_at + interval '168 hours')::int AS day7_eligible,
    count(*) FILTER (WHERE a.day7 AND t.activity_until >= t.verified_at + interval '168 hours')::int AS day7,
    count(*) FILTER (WHERE t.tier = 'team' AND a.teammate)::int AS teammate,
    count(t.first_paid_at)::int AS paid
  FROM trials t
  LEFT JOIN LATERAL (
    SELECT min(events.at) AS first_action,
      bool_or(events.at >= t.verified_at + interval '144 hours' AND events.at < t.verified_at + interval '168 hours') AS day7,
      EXISTS (
        SELECT 1 FROM brokers b
        WHERE b.agency_id = t.agency_id AND b.role <> 'owner'
          AND (b.telegram_linked_at >= t.verified_at AND b.telegram_linked_at < t.activity_until
            OR EXISTS (
              SELECT 1 FROM usage_events u WHERE u.agency_id = t.agency_id AND u.broker_id = b.id AND u.ok
                AND u.event <> 'screen_slow' AND u.created_at >= t.verified_at AND u.created_at < t.activity_until
            ))
      ) AS teammate
    FROM (
      SELECT created_at AS at FROM listings WHERE ${Vis.allUnits()} AND agency_id = t.agency_id AND created_at >= t.verified_at AND created_at < t.activity_until
      UNION ALL SELECT created_at FROM leads WHERE ${Vis.allLeads()} AND agency_id = t.agency_id AND created_at >= t.verified_at AND created_at < t.activity_until
      UNION ALL SELECT created_at FROM search_log WHERE agency_id = t.agency_id AND created_at >= t.verified_at AND created_at < t.activity_until
      UNION ALL SELECT created_at FROM usage_events WHERE agency_id = t.agency_id AND ok AND event <> 'screen_slow'
        AND created_at >= t.verified_at AND created_at < t.activity_until
    ) events
  ) a ON true
  GROUP BY t.tier, t.offered_days, t.offered_credits ORDER BY 1, 2, 3`, [since, now.toISOString()]);

async function computeTrials(pool, since, now) {
  const cohorts = await trialCohorts(pool, since, now);
  const features = await rows(pool, `${TRIALS_SQL}
    SELECT t.tier, u.event, count(DISTINCT t.agency_id)::int AS agencies,
    count(*)::int AS uses, count(*) FILTER (WHERE NOT u.ok)::int AS failed
    FROM trials t JOIN usage_events u ON u.agency_id = t.agency_id AND u.event <> 'active'
      AND u.created_at >= t.verified_at AND u.created_at < t.activity_until
    GROUP BY t.tier, u.event ORDER BY 1, uses DESC, u.event`, [since, now.toISOString()]);
  return { cohorts, features };
}

/** Health: adoption and errors over time, errors by source, and the WhatsApp import report (parser, AI, review, app). */
async function computeHealth(pool, since, now) {
  const days = Math.max(1, Math.round((now.getTime() - new Date(since).getTime()) / DAY));
  const series = await dailySeries(pool, since, now);
  const bySource = await rows(pool, `SELECT source, count(*)::int AS n FROM error_events WHERE kind = 'error' AND created_at >= $1 AND ${notTest("error_events.agency_id")} GROUP BY 1 ORDER BY n DESC LIMIT 10`, [since]);
  const [imp, trials] = await Promise.all([ChatImportReport.report(pool, { days, skipTest: true }), computeTrials(pool, since, now)]);
  return {
    series, errorsBySource: bySource, trials,
    imports: {
      posts: imp.parser.posts, parserCompletePct: imp.parser.complete_pct, aiUsedPct: imp.parser.ai_used_pct, aiErrorPct: imp.parser.ai_error_pct,
      agreePct: imp.ai_vs_parser.agree_pct, editedPct: imp.review.edited_pct, applies: imp.review.applies, rows: imp.review.rows,
      cellsCorrected: imp.review.cells_corrected.slice(0, 10), steps: imp.steps.map((s) => ({ step: s.step, n: s.n, okPct: s.ok_pct, p50: s.p50, p95: s.p95 })),
      stepErrors: imp.step_errors.slice(0, 10), differCells: imp.ai_vs_parser.by_cell.filter((c) => c.differ > 0).slice(0, 10).map((c) => ({ cell: c.cell, differ: c.differ, agreePct: c.agree_pct })),
      app: imp.app.events.map((e) => ({ event: e.event, n: e.n, okPct: e.ok_pct }))
    }
  };
}

/** Content: what waits for a review (new places, search reports, new words) and what the library holds. */
async function computeContent(pool, since) {
  const places = await PlaceReview.counts(pool, since);
  const [r] = await rows(pool, `SELECT
      (SELECT count(*)::int FROM search_reports WHERE status = 'open' AND ${notTest("search_reports.agency_id")}) AS open_reports,
      (SELECT count(*)::int FROM search_aliases WHERE status = 'pending') AS new_words,
      (SELECT count(*)::int FROM global_projects) AS projects`);
  return { placesWaiting: places.total, placesNew: places.fresh, openReports: r.open_reports, newWords: r.new_words, libraryProjects: r.projects };
}

const COMPUTE = {
  overview: computeOverview,
  money: (pool, since, now) => computeMoney(pool, since, now),
  ai: (pool, since, now) => computeAi(pool, since, now),
  performance: (pool, since) => computePerformance(pool, since),
  search: (pool, since) => computeSearch(pool, since),
  agencies: (pool, since) => computeAgencies(pool, since),
  operations: (pool, since) => computeOperations(pool, since),
  health: (pool, since, now) => computeHealth(pool, since, now),
  content: (pool, since) => computeContent(pool, since)
};

/** Computes one tab for every period and stores each result. */
async function computeTab(pool, tab, now = new Date()) {
  for (const days of PERIODS) {
    const since = new Date(now.getTime() - days * DAY).toISOString();
    const data = await COMPUTE[tab](pool, since, now);
    await pool.query(
      `INSERT INTO admin_board_snapshots (tab, period_days, payload, computed_at) VALUES ($1, $2, $3, $4)
       ON CONFLICT (tab, period_days) DO UPDATE SET payload = EXCLUDED.payload, computed_at = EXCLUDED.computed_at`,
      [tab, days, JSON.stringify({ data, since }), now.toISOString()]
    );
  }
}

/** Every tab, every period (the nightly job). */
async function computeAll(pool, now = new Date()) {
  for (const tab of TABS) await computeTab(pool, tab, now);
  return TABS.length;
}

/**
 * Manual refresh of one tab. Refused within 10 minutes of the last computation of that tab unless `force` (the Money tab
 * is recomputed after a fixed cost is added). Returns { ok: true } or { error: "cooldown", retryAt }.
 */
async function refreshTab(pool, tab, { now = new Date(), force = false } = {}) {
  if (!TABS.includes(tab)) return { error: "unknown_tab" };
  const [last] = await rows(pool, "SELECT max(computed_at) AS at FROM admin_board_snapshots WHERE tab = $1", [tab]);
  const at = last && last.at ? new Date(last.at).getTime() : 0;
  if (!force && at && now.getTime() - at < REFRESH_COOLDOWN_MS) return { error: "cooldown", retryAt: new Date(at + REFRESH_COOLDOWN_MS).toISOString() };
  await computeTab(pool, tab, now);
  return { ok: true };
}

/** The stored result of one tab for one period: { data, since, computedAt } or null when never computed. */
async function readTab(pool, tab, days) {
  const [r] = await rows(pool, "SELECT payload, computed_at FROM admin_board_snapshots WHERE tab = $1 AND period_days = $2", [tab, days]);
  if (!r) return null;
  return { data: r.payload.data, since: r.payload.since, computedAt: new Date(r.computed_at).toISOString() };
}

/** Cash flow: fixed costs entered by the owner. month is YYYY-MM. */
async function addFixedCost(pool, { month, label, amount }) {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(String(month || ""))) return { error: "month" };
  const text = String(label || "").trim();
  if (!text || text.length > 120) return { error: "label" };
  const n = Number(amount);
  if (!Number.isFinite(n) || n < 0 || n > 1e9) return { error: "amount" };
  await pool.query("INSERT INTO fixed_costs (month, label, amount_egp) VALUES ($1::date, $2, $3)", [`${month}-01`, text, n]);
  await refreshTab(pool, "money", { force: true });
  return { ok: true };
}

async function deleteFixedCost(pool, id) {
  const { rowCount } = await pool.query("DELETE FROM fixed_costs WHERE id = $1", [id]);
  await refreshTab(pool, "money", { force: true });
  return rowCount > 0;
}

async function listFixedCosts(pool) {
  return rows(pool, "SELECT id, to_char(month, 'YYYY-MM') AS month, label, amount_egp::float AS amount FROM fixed_costs ORDER BY month DESC, created_at DESC LIMIT 60");
}

/** Nightly job: computes every tab (once a day; a sleeping instance catches up on wake). */
function adminBoardJob() {
  // 04:00 Cairo, catching up once if the server was down then (the day is kept in the watermark, like daily_digest).
  return {
    name: "admin_board_nightly",
    everyMs: 5 * 60 * 1000,
    run: async ({ pool, now, watermark }) => {
      const at = now || new Date();
      const day = dueDay(at, watermark, 4);
      if (watermark && !day) return { counts: { tabs: 0 } };
      return { counts: { tabs: await computeAll(pool, at) }, watermark: { ...watermark, day } };
    }
  };
}

module.exports = { activitySql, lastUseSql, screenSpeed, trialCohorts, dailySeries, TABS, VIEWS, PERIODS, REFRESH_COOLDOWN_MS, computeAll, computeTab, refreshTab, readTab, addFixedCost, deleteFixedCost, listFixedCosts, adminBoardJob, usdToEgp };
