// services/ownerOverview.js — Rules the platform owner's numbers share: who is dormant, what an agency is worth a month and
// which timed jobs need a look. Pure functions over rows already loaded (services/ownerAgencies.js list, crm_jobs).
// Numbers only: no client names or phones.
"use strict";

const Plans = require("../domain/plans");

const DAY = 24 * 3600 * 1000;
const MIN = Object.freeze({ agencyAgeDays: 14, quietDays: 7, trialEndsDays: 14 });

const ts = (v) => (v ? new Date(v).getTime() : null);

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
    if (a.approval !== "approved" || a.is_test || a.closed) continue;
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

/**
 * What one paid agency pays a month in EGP: the confirmed payment behind its running period divided by its months, plus the monthly
 * difference of upgrades since (services/ownerAgencies.js list: paid_egp, paid_months, upgrade_egp). A list price never counts, so a price
 * change does not move it. null when it does not pay: pilots (also the owner's 14-day ones), trials, ended, suspended, gifts and
 * plans set by hand with no payment.
 */
function agencyValue(a) {
  if (a.effective?.source !== "paid" || a.guided_pilot || a.suspended_at || a.closed || !(a.paid_egp > 0)) return null;
  return Math.round(a.paid_egp / a.paid_months + (Number(a.upgrade_egp) || 0));
}

/**
 * Monthly value of the paying agencies, by plan (agencyValue). Test agencies are left out.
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
    // The bucket of the plan that was paid: a plan set by hand since does not move the money to another one.
    const paid = !(Number(a.upgrade_egp) > 0) && a.paid_plan ? Plans.planById(a.paid_plan) : null;
    const { id, name } = paid || a.effective.plan; // a price bucket, not a tier test
    const row = byPlan.get(id) || { id, name, count: 0, egp: 0 };
    row.count += 1;
    row.egp += egp;
    byPlan.set(id, row);
  }
  return { enough: paying > 0, paying, totalEgp: total, byPlan: [...byPlan.values()].sort((x, y) => y.egp - x.egp) };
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

// Lazy: lib/jobs pulls in every service, and only the owner page needs the intervals.
const everyMsByName = () => Object.fromEntries(require("../lib/jobs").buildJobs().map((j) => [j.name, j.everyMs]));

module.exports = { agencyValue, everyMsByName, MIN, dormant, monthlyValue, overdueJobs };
