// services/ownerOverview.js — The platform owner's Overview numbers (P20: adoption, money, errors, jobs; P22: search summary).
// The rules are pure functions over rows the owner page already loads (services/ownerAgencies.js list, services/dashboards.js
// ownerDashboard jobs, services/searchReview.js summary, the stored search tab of services/adminBoard.js). load() adds one
// query for the first unit, lead and deal per agency and one for the error fingerprints of the last 7 days.
// Numbers only: no client names or phones. Below a sample minimum a row shows counts and never a % (MIN).
"use strict";

const Plans = require("../domain/plans");
const Vis = require("../lib/visibility");
const DealCounted = require("../lib/dealCounted");
const Review = require("./searchReview");
const AdminBoard = require("./adminBoard");
const Period = require("../lib/period");
const UsageLog = require("../lib/usageLog");

const { notTest } = require("../lib/testAgencies");

const DAY = 24 * 3600 * 1000;
// Minimum sample before a % is shown: cohorts of agencies, and events for a rate.
const MIN = Object.freeze({ cohort: 10, rate: 20, agencyAgeDays: 14, quietDays: 7, trialEndsDays: 14 });

const ts = (v) => (v ? new Date(v).getTime() : null);

/** counts always; `pct` only when the sample holds at least `min` (else null, and the page says "Not enough data yet"). */
function rate(part, whole, min = MIN.rate) {
  const enough = whole >= min;
  return { part, whole, enough, pct: enough && whole > 0 ? Math.round((100 * part) / whole) : null };
}

/** Activation: verified agencies (the cohort) and how many did a first unit, lead and deal after they verified. Rows carry the first times (null = never). */
function funnel(rows, { min = MIN.cohort } = {}) {
  const cohort = rows.filter((r) => ts(r.verified_at) !== null);
  const did = (key) => cohort.filter((r) => ts(r[key]) !== null && ts(r[key]) >= ts(r.verified_at)).length;
  const steps = [["unit", "first_unit"], ["lead", "first_lead"], ["deal", "first_deal"]].map(([key, col]) => ({ key, ...rate(did(col), cohort.length, min) }));
  return { verified: cohort.length, min, enough: cohort.length >= min, steps };
}

/**
 * Dormant agencies: an approved agency at least 14 days old with no activity for 7 days, that is paid now or on a trial
 * ending within 14 days. Younger agencies are counted as `fresh` ("New" pill) and never scored as dormant.
 * `agencies` rows come from services/ownerAgencies.js list(): approval, created_at, effective { source, until }. `lastActive` maps
 * agency id to the last time anyone there used the app (services/adminBoard.js lastUseSql: the owner's own actions do not count). Test agencies are left out.
 */
function dormant(agencies, now = new Date(), lastActive = new Map()) {
  const t = now.getTime();
  const out = [];
  let fresh = 0;
  for (const a of agencies) {
    if (a.approval !== "approved" || a.is_test) continue;
    if (t - ts(a.created_at) < MIN.agencyAgeDays * DAY) {
      fresh += 1;
      continue;
    }
    const seen = ts(lastActive.get(a.id));
    if (seen !== null && t - seen < MIN.quietDays * DAY) continue;
    const src = a.effective?.source;
    const endingSoon = src === "trial" && ts(a.effective.until) - t <= MIN.trialEndsDays * DAY;
    if (src === "paid" || endingSoon) out.push({ id: a.id, name: a.name });
  }
  return { count: out.length, agencies: out, fresh };
}

/** One paid agency's estimated value a month in EGP; null when it does not pay (pilots, the owner's 14-day guided pilots, trials, ended). */
function agencyValue(a) {
  if (a.effective?.source !== "paid" || a.guided_pilot) return null;
  const { plan } = a.effective;
  const last = Number(a.last_months) || 0;
  const months = Plans.priceFor(plan, last) !== null ? last : Plans.periodsOf(plan)[0];
  return months ? Plans.perMonth(Plans.priceFor(plan, months), months) : null;
}

/**
 * Estimated monthly value of the paid agencies, by plan. A paid agency's value is its plan's price for the period it last
 * paid (or its shortest sold period when unknown), divided into months (Plans.perMonth). Pilots pay nothing and are left out, and so are test agencies.
 * This is an estimate, not revenue: the page labels it so.
 */
function monthlyValue(agencies) {
  const byPlan = new Map();
  let total = 0;
  let paying = 0;
  for (const a of agencies) {
    const egp = a.is_test ? null : agencyValue(a);
    if (egp === null) continue;
    paying += 1;
    total += egp;
    const { id, name } = a.effective.plan; // a price bucket, not a tier test
    const row = byPlan.get(id) || { id, name, count: 0, egp: 0 };
    row.count += 1;
    row.egp += egp;
    byPlan.set(id, row);
  }
  return { enough: paying > 0, paying, totalEgp: total, byPlan: [...byPlan.values()].sort((x, y) => y.egp - x.egp) };
}

/** Errors in the last 7 days split by fingerprint: a fingerprint whose first occurrence is in the last 24 hours is new. Rows: { fingerprint, first_at, n }. */
function newVsRecurring(rows, now = new Date()) {
  const dayAgo = now.getTime() - DAY;
  let newFingerprints = 0;
  let newEvents = 0;
  let events = 0;
  for (const r of rows) {
    events += Number(r.n) || 0;
    if (ts(r.first_at) >= dayAgo) {
      newFingerprints += 1;
      newEvents += Number(r.n) || 0;
    }
  }
  return { fingerprints: rows.length, newFingerprints, recurringFingerprints: rows.length - newFingerprints, newEvents, events };
}

/**
 * Jobs that need a look: the last run failed, or the last finish is older than twice the job's interval. `everyMs` maps a
 * job name to its interval (lib/jobs.js buildJobs); a job with no interval is only judged by its failure.
 */
function overdueJobs(jobs, now = new Date(), everyMs = {}) {
  const late = [];
  for (const j of jobs || []) {
    const every = everyMs[j.name];
    const finished = ts(j.last_finished_at);
    const failed = j.last_status === "failed";
    const stale = Boolean(every) && finished !== null && now.getTime() - finished > 2 * every; // no finish yet = first run, not late
    if (failed || stale) late.push({ name: j.name, failed });
  }
  return { total: (jobs || []).length, count: late.length, jobs: late };
}

/** P22 search row: the open queues (new words, wrong-search reports, nightly findings), zero results as a rate, the nightly check time and the top words the helper could not resolve. */
function searchInsights({ summary, words = [] }) {
  const now = summary.now || {};
  return {
    open: { words: summary.open?.words || 0, reports: summary.open?.reports || 0, audit: summary.open?.audit || 0 },
    zero: rate(now.zero || 0, now.searches || 0),
    searches: now.searches || 0,
    lastChecked: summary.lastChecked ? new Date(summary.lastChecked).toISOString() : null,
    topWords: words.slice(0, 5).map((w) => ({ word: w.w, n: w.n }))
  };
}

// Lazy: lib/jobs pulls in every service, and only the owner page needs the intervals.
const everyMsByName = () => Object.fromEntries(require("../lib/jobs").buildJobs().map((j) => [j.name, j.everyMs]));

/**
 * The loader for the owner page: first unit/lead/deal per approved agency, and the errors of the last 7 days by
 * fingerprint. `agencies` (services/ownerAgencies.js list) and `jobs` (the owner dashboard's crm_jobs) are passed in.
 */
async function load(pool, { now = new Date(), agencies = [], jobs = [], lastActive = new Map() } = {}) {
  const [{ rows: funnelRows }, { rows: errorRows }, summary, board, actions] = await Promise.all([
    pool.query(`SELECT a.id, tf.verified_at,
        (SELECT min(l.created_at) FROM listings l WHERE ${Vis.allUnits()} AND l.agency_id = a.id) AS first_unit,
        (SELECT min(l.created_at) FROM leads l WHERE ${Vis.allLeads()} AND l.agency_id = a.id) AS first_lead,
        (SELECT min(d.created_at) FROM deals d WHERE d.agency_id = a.id AND ${DealCounted.counted("d")}) AS first_deal
      FROM agencies a LEFT JOIN LATERAL (SELECT min(f.verified_at) AS verified_at FROM trial_funnel f WHERE f.agency_id = a.id) tf ON true
      WHERE a.approval = 'approved' AND NOT a.is_test`),
    pool.query(
      // first_at is all-time (a fingerprint quiet for weeks and back today is not new); n counts only the last 7 days.
      `SELECT fingerprint, min(created_at) AS first_at, count(*) FILTER (WHERE created_at >= $1)::int AS n FROM error_events
        WHERE kind = 'error' AND fingerprint IN (SELECT fingerprint FROM error_events WHERE kind = 'error' AND created_at >= $1)
          AND ${notTest("error_events.agency_id")} AND NOT EXISTS (SELECT 1 FROM error_states s WHERE s.fingerprint = error_events.fingerprint AND s.state = 'ignored') GROUP BY fingerprint`,
      [new Date(now.getTime() - 7 * DAY).toISOString()]
    ),
    Review.summary(pool, Period.parse(undefined, now)),
    AdminBoard.readTab(pool, "search", 7),
    UsageLog.actionCounts(pool, { now })
  ]);
  return {
    actions,
    funnel: funnel(funnelRows),
    dormant: dormant(agencies, now, lastActive),
    value: monthlyValue(agencies),
    errors: newVsRecurring(errorRows, now),
    jobs: overdueJobs(jobs, now, everyMsByName()),
    search: searchInsights({ summary, words: board?.data?.askedWords || [] })
  };
}

module.exports = { agencyValue, everyMsByName, MIN, rate, funnel, dormant, monthlyValue, newVsRecurring, overdueJobs, searchInsights, load };
