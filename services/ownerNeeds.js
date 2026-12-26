// services/ownerNeeds.js — The owner's trial tiles and "Needs you" inbox (ODP phase 5, rules 1-14). The rules are pure functions
// over counts the owner page already loads; collect() adds only the few counts that no loaded list gives. Small samples: a new
// agency (under 14 days) is never dormant, and AI cost is judged only for an agency that paid in the same 30 days.
"use strict";

const Review = require("./searchReview");
const Overview = require("./ownerOverview");
const PlaceReview = require("./placeReview");
const { notTest } = require("../lib/testAgencies");

const DAY = 24 * 3600 * 1000;
const ENDING_DAYS = 3;
const AI_SHARE = 0.5;

/** Trial tiles from the trial rows (Billing.trialAgencies): on trial now, ending within 3 days, ended (and not paid). */
function trialStats(trials, now = new Date()) {
  const t = now.getTime();
  let onTrial = 0, endingSoon = 0, ended = 0;
  for (const x of trials) {
    const end = new Date(x.trial_ends_at).getTime();
    if (end > t) {
      onTrial++;
      if (end <= t + ENDING_DAYS * DAY) endingSoon++;
    } else ended++;
  }
  return { onTrial, endingSoon, ended };
}

/** Agencies whose AI cost (USD over 30 days, times the EGP rate) is over half of their confirmed payments in the same 30 days. */
function aiHighCount(aiRows, paidEgp, fx) {
  return aiRows.filter((a) => {
    const paid = paidEgp.get(a.id);
    return a.id && paid >= 1 && a.usd * fx > AI_SHARE * paid;
  }).length;
}

/** The inbox order: money, then the agency, then what is broken, then content. Only counts above zero. */
const ORDER = ["payments", "creditRequests", "endingSoon", "lapsed", "aiHigh", "signups", "deletions", "dormant", "newErrors", "failedJobs", "stuck", "fbDown", "places", "searches", "reports"];
function inboxRows(counts) {
  return ORDER.map((id) => ({ id, count: Number(counts[id]) || 0 })).filter((r) => r.count > 0);
}

/**
 * Everything the owner page needs for the tiles and the inbox. The inputs are the lists the page already loaded (`d` is the
 * ownerDashboard result, `credits` the credits overview); the queries here are four small counts and one sum per agency.
 */
async function collect(pool, { now = new Date(), period, agencies, ai, trials, lapsed, signups, payments, credits, intakes, delivery, jobs, worth = new Map(), listed = {} }) {
  const one = (sql, args) => pool.query(sql, args).then((r) => r.rows[0]);
  const since1 = new Date(now.getTime() - DAY).toISOString();
  const since30 = new Date(now.getTime() - 30 * DAY).toISOString();
  const [errs, paid, renewed, search, places, deletions] = await Promise.all([
    one(
      `SELECT (SELECT count(*)::int FROM (SELECT e.fingerprint FROM error_events e WHERE e.kind = 'error' AND e.created_at >= $1 AND e.resolved_at IS NULL AND ${notTest("e.agency_id")}
                GROUP BY e.fingerprint HAVING NOT EXISTS (SELECT 1 FROM error_events x WHERE x.kind = 'error' AND x.fingerprint = e.fingerprint AND x.created_at < $1)) f) AS new_errors,
              (SELECT count(*)::int FROM error_events WHERE kind = 'report' AND resolved_at IS NULL AND ${notTest("error_events.agency_id")}) AS reports`,
      [since1]
    ),
    pool.query(`SELECT agency_id, sum(COALESCE(received_egp, amount_egp))::float AS egp FROM payments WHERE status = 'confirmed' AND confirmed_at >= $1 AND ${notTest("payments.agency_id")} GROUP BY agency_id`, [since30]).then((r) => r.rows),
    one(`SELECT count(DISTINCT agency_id)::int AS n FROM payments WHERE kind = 'plan' AND status = 'confirmed' AND NOT gift AND confirmed_at >= $1 AND confirmed_at < $2 AND ${notTest("payments.agency_id")}`, [period.from, period.to]),
    Review.openCounts(pool),
    PlaceReview.counts(pool, since1),
    one("SELECT count(*)::int AS n FROM account_deletion_requests WHERE handled_at IS NULL AND confirmed_at IS NOT NULL")
  ]);
  const t = trialStats(trials, now);
  const lastActive = new Map(ai.filter((a) => a.id).map((a) => [a.id, a.lastActive]));
  const paidEgp = new Map(paid.map((p) => [p.agency_id, p.egp]));
  const counts = {
    payments: payments.filter((p) => !p.is_test).length,
    creditRequests: credits.requests.filter((r) => !r.is_test).length,
    endingSoon: t.endingSoon,
    lapsed: lapsed.length,
    // A yearly payer is judged by what it is worth a month, not only by money in the last 30 days.
    aiHigh: aiHighCount(ai, new Map([...paidEgp, ...worth]), credits.fx),
    signups: signups.length,
    deletions: deletions.n,
    dormant: Overview.dormant(agencies, now, lastActive).count,
    newErrors: errs.new_errors,
    failedJobs: Overview.overdueJobs(jobs, now, Overview.everyMsByName()).count,
    stuck: delivery.stuck,
    fbDown: intakes.summary.disconnected,
    places: places.total,
    searches: search.words + search.reports + search.audit,
    reports: errs.reports,
    // Counts that open a list of agencies are that list's own counts.
    ...listed
  };
  return { trial: { ...t, renewed: renewed.n }, rows: inboxRows(counts) };
}

module.exports = { trialStats, aiHighCount, inboxRows, collect, ORDER };
