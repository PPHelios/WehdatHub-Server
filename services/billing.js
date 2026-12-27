// services/billing.js — Plans, allowances and manual payments (phase 2 step 4).
// The plan in force (effectivePlan): a pilot agency is on Office for free until the POC ends; a paid period runs to
// paid_until; a self sign-up gets the 14-day trial (1 seat, 50 units, 80 AI credits in all). When a paid or trial period ends
// the agency walks down an expiry ladder derived from the dates (no stored state): grace (paid only: everything works, AI on a
// tight quota) → read-only (view, local search, export, pay) → blocked (plan/payment page and export only). The Free plan is
// retired for an agency that ever had a trial or paid period; an agency with neither keeps the old Free behaviour. Nothing is
// ever deleted: past an allowance the AI features stop (lib/ai.js checks before every call) and past the seats no one new can be
// added, while everything already there stays readable.
// Payments are manual (InstaPay or bank transfer): a manager announces one and gets an amount and a reference, the
// owner confirms it on /app/owner and the plan period is extended (a voice pack adds 100 voice notes to that month).
// While a paid period runs only the same plan for the same length (a renewal, queued after the end) or a higher plan (an `upgrade`
// payment, pro-rated to the days left, paid_until unchanged) can be bought; downgrades and length switches wait for the expiry.
// A 12-month payment locks the list prices (agencies.locked_prices until lock_until); a Founding Partner's first one locks 24 months.
// The platform owner can add 1 to 4 extra seats mid-contract (addExtraSeats: 180 EGP a seat a month up front, +400 credits each); a renewal
// charges them again for its period. The owner can also extend the paid time by months, paid or as a gift (extendPaid).
"use strict";

const crypto = require("crypto");
const Plans = require("../domain/plans");
const Credits = require("./credits");
const { withTransaction, logStdout } = require("../lib/db");
const { imageType } = require("../lib/supabase");
const { MANAGER_ROLES, isAgencyOwner } = require("../lib/authz");
const Referrals = require("./referrals");
const Vis = require("../lib/visibility");
const logBilling = (event, meta = {}) => logStdout("info", event, meta);

// lib/planGuard.js remembers an agency's plan state for 15 s: every write of plan or payment state drops it (lazy: planGuard needs this module).
const forgetPlanState = (agencyId) => {
  require("../lib/planGuard").forget(agencyId);
  require("../lib/workspace").forget(agencyId);
};

const DAY = 24 * 3600 * 1000;
// The periods a plan can be sold for; which of them a given plan offers is its price table (domain/plans.js prices).
const MONTHS = [1, 6, 12];
const MAX_PENDING = 3;
// An upgrade is priced for the days left, so an announced one is only good for this long; after that it is cancelled.
const UPGRADE_VALID_MS = 7 * DAY;
const UPGRADE_ROUNDING_EGP = 1;
const MONTH_START = "(date_trunc('month', $2::timestamptz AT TIME ZONE 'Africa/Cairo') AT TIME ZONE 'Africa/Cairo')";
const REF_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const isManager = (b) => MANAGER_ROLES.includes(String(b?.role || "").toLowerCase());

// --- the expiry ladder ----------------------------------------------------------------------------------------------
// Days of grace and of read-only after the period end, by the kind of period that ended: a monthly plan, a plan paid for
// 6 or 12 months (the last confirmed plan payment has months >= 6) and the trial (no grace). After read-only: blocked.
const LADDER = Object.freeze({ monthly: { grace: 3, readonly: 7 }, long: { grace: 7, readonly: 14 }, trial: { grace: 0, readonly: 7 } });
// A plan payment announced but not yet confirmed holds the clock for at most this long (a cancelled one releases it at once).
const PENDING_HOLD_MS = 3 * DAY;
const GRACE_EXTEND_DAYS = [3, 7];
const GRACE_AI_PCT_DEFAULT = 15;
/** The phases in which top-ups (and extra seats) need an active plan. */
const LAPSED = ["grace", "readonly", "blocked"];

/**
 * Where an agency is on the ladder once its period ended (null for a pilot and for an agency that never had a trial or paid
 * period; the phase is "trial" while a pending payment holds a trial's clock): { kind, end, graceEnd, readonlyEnd, phase, paused, pauseMs }.
 * end is the period end; graceEnd is when read-only starts (= end for a trial, which has no grace); readonlyEnd is when blocked starts.
 * A pending plan payment holds the clock for the time it has waited (3 days at most); the owner's grace_extra_until can push grace
 * later. Everything is derived from the row, so `now` can be injected.
 */
function ladderOf(agency, now = new Date()) {
  if (!agency || agency.pilot) return null;
  const paidEnd = agency.paid_until ? new Date(agency.paid_until) : null;
  const trialEnd = agency.trial_ends_at ? new Date(agency.trial_ends_at) : null;
  if (!paidEnd && !trialEnd) return null;
  const trial = !paidEnd || Boolean(trialEnd && trialEnd > paidEnd);
  const end = trial ? trialEnd : paidEnd;
  const kind = trial ? "trial" : Number(agency.last_months) >= 6 ? "long" : "monthly";
  const d = LADDER[kind];
  const skipStoreGrace = Boolean(
    !trial &&
    agency.store_provider &&
    !(agency.web_paid_until && new Date(agency.web_paid_until) > now) &&
    (agency.store_status === "expired" || agency.store_status === "refunded")
  );
  let pause = 0;
  if (agency.pending_plan_at) pause = Math.min(PENDING_HOLD_MS, Math.max(0, now - Math.max(new Date(agency.pending_plan_at), end)));
  const t = now - pause; // the clock the ladder runs on
  let graceEnd = new Date(end.getTime() + (skipStoreGrace ? 0 : d.grace) * DAY);
  if (!trial && !skipStoreGrace && agency.grace_extra_until && new Date(agency.grace_extra_until) > graceEnd) graceEnd = new Date(agency.grace_extra_until);
  const readonlyEnd = new Date(graceEnd.getTime() + d.readonly * DAY);
  // A held trial clock stands exactly at its end (t = end): the trial stays open while the payment waits.
  const phase = trial ? (t < end || (agency.pending_plan_at && t <= end) ? "trial" : t < readonlyEnd ? "readonly" : "blocked") : t < graceEnd ? "grace" : t < readonlyEnd ? "readonly" : "blocked";
  return { kind, end, graceEnd, readonlyEnd, phase, paused: pause > 0, pauseMs: pause };
}

/**
 * The plan in force for an agency row: { plan, source: pilot|paid|trial|grace|readonly|blocked|free, until }.
 * until: the end of the running period, or of the grace / read-only phase (null when blocked, pilot, free). The lapsed sources
 * (grace, readonly, blocked) also carry kind (monthly|long|trial), end (the period end), readonlyStarts and blockedStarts.
 */
/** The paid plan of an agency now: a smaller plan paid ahead takes over when its period starts. */
const planIdOf = (agency, now = new Date()) => (agency.next_plan && agency.next_plan_from && new Date(agency.next_plan_from) <= now ? agency.next_plan : agency.plan);

/** The price and months of the period of `planId` running now, or null when none was kept (an upgrade or extension since). */
function paidPrice(agency, planId, now) {
  let best = null;
  for (const t of agency.terms || []) {
    const from = new Date(t.from);
    if (t.terms.plan === planId && from <= now && (!best || from >= best.from)) best = { from, terms: t.terms };
  }
  return best?.terms.price ? best.terms : null;
}

/** The paid plan with the seats, units and credits its running period was bought with (the live plan when the period kept none). */
function paidPlan(agency, now) {
  const id = planIdOf(agency, now);
  const plan = Plans.planById(id);
  let best = null;
  for (const t of agency.terms || []) {
    const from = new Date(t.from);
    if (t.terms.plan === id && from <= now && (!best || from >= best.from)) best = { from, terms: t.terms };
  }
  if (!best && agency.trial_ends_at && new Date(agency.trial_ends_at) > now) {
    for (const t of agency.terms || []) if (t.terms.plan === id) best = { from: new Date(t.from), terms: t.terms };
  }
  if (!plan || !best) return plan;
  const { seats, units, credits } = best.terms;
  return { ...plan, seats, units, credits, fromTerms: true };
}

function effectivePlan(agency, now = new Date()) {
  if (!agency) return { plan: Plans.FREE, source: "free", until: null };
  if (agency.pilot) {
    // A pilot is on Office, or on its own bigger plan when one was set (NCH is on Agency).
    const office = Plans.planById("office");
    const own = Plans.planById(agency.plan);
    return { plan: own && own.seats >= office.seats ? own : office, source: "pilot", until: null };
  }
  if (agency.paid_until && new Date(agency.paid_until) > now) return { plan: paidPlan(agency, now) || Plans.FREE, source: "paid", until: new Date(agency.paid_until) };
  const baseTrial = Plans.planById(Plans.isTrialPlan(agency.plan) ? agency.plan : Plans.TRIAL.plan);
  const trialPlan = agency.trial_ai_credits == null ? baseTrial : { ...baseTrial, credits: agency.trial_ai_credits };
  if (agency.trial_ends_at && new Date(agency.trial_ends_at) > now) return { plan: trialPlan, source: "trial", until: new Date(agency.trial_ends_at) };
  // The Free plan is retired for an agency that ever had a trial or paid period; one with neither keeps it.
  const l = ladderOf(agency, now);
  if (!l) return { plan: Plans.FREE, source: "free", until: null };
  const plan = (l.kind === "trial" ? trialPlan : paidPlan(agency, now)) || Plans.FREE;
  const info = { kind: l.kind, end: l.end, readonlyStarts: l.graceEnd, blockedStarts: l.readonlyEnd, paused: l.paused };
  if (l.phase === "trial") return { plan, source: "trial", until: l.end, ...info };
  return { plan, source: l.phase, until: l.phase === "grace" ? l.graceEnd : l.phase === "readonly" ? l.readonlyEnd : null, ...info };
}

/** Where an agency's trial began: its credits are one allowance for the whole trial, not a monthly one. */
const trialStart = (agency) => new Date(agency.signed_up_at || agency.created_at || new Date(agency.trial_ends_at) - Plans.TRIAL.days * DAY);

const daysInMonth = (year, month) => new Date(Date.UTC(year, month, 0)).getUTCDate();
function cairoYmd(d) {
  const [year, month, day] = new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Cairo", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(d)).split("-").map(Number);
  return { year, month, day };
}
// DST-safe Cairo 00:00:00 as a UTC Date.
function cairoMidnight(year, month, day) {
  const guess = new Date(Date.UTC(year, month - 1, day, 0, 0, 0));
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-GB", { timeZone: "Africa/Cairo", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false }).formatToParts(guess).map((p) => [p.type, p.value]));
  const asUtc = Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day), Number(parts.hour) % 24, Number(parts.minute));
  return new Date(guess.getTime() - (asUtc - guess.getTime()));
}
function shiftMonth({ year, month }, delta) {
  const total = year * 12 + (month - 1) + delta;
  return { year: Math.floor(total / 12), month: (total % 12) + 1 };
}
/** Start of the running monthly credit cycle tied to paid_until's Cairo day-of-month (clamped on short months); null if not paid. */
function creditCycleStart(agency, now = new Date()) {
  if (!agency?.paid_until || effectivePlan(agency, now).source !== "paid") return null;
  const endDate = new Date(agency.paid_until);
  const end = cairoYmd(endDate);
  const anchor = end.day;
  const cur = cairoYmd(now);
  const clamped = Math.min(anchor, daysInMonth(cur.year, cur.month));
  // On the expiry day itself, keep the cycle that is ending rather than resetting for the last few hours.
  const onExpiryDay = cur.year === end.year && cur.month === end.month && cur.day === clamped && new Date(now) <= endDate;
  if (cur.day >= clamped && !onExpiryDay) return cairoMidnight(cur.year, cur.month, clamped);
  const prev = shiftMonth(cur, -1);
  return cairoMidnight(prev.year, prev.month, Math.min(anchor, daysInMonth(prev.year, prev.month)));
}
/** Start of the credit cycle right before `cycleStart` using the same paid_until anchor day. */
function prevCreditCycleStart(agency, cycleStart) {
  if (!cycleStart || !agency?.paid_until) return null;
  const anchor = cairoYmd(agency.paid_until).day;
  const prev = shiftMonth(cairoYmd(cycleStart), -1);
  return cairoMidnight(prev.year, prev.month, Math.min(anchor, daysInMonth(prev.year, prev.month)));
}

const agencyRow = async (db, agencyId) => (await agencyRows(db, [agencyId]))[0] || null;

/** What the plan rules read of these agencies, in one query. */
async function agencyRows(db, agencyIds) {
  const { rows } = await db.query(
    `SELECT a.id, a.name, a.plan, a.paid_until, a.trial_ends_at, a.pilot, a.approval, a.grace_extra_until, a.signed_up_at, a.created_at,
            a.extra_seats, a.locked_prices, a.lock_until, a.lock_before, a.founding_partner, a.price_lock_manual, a.next_plan, a.next_plan_from,
            a.web_paid_until, a.store_provider, a.store_product_id, a.store_status, a.store_auto_renew, a.store_expires_at, a.store_billing_issue_at, a.store_management_url, a.store_sandbox, a.store_synced_at,
            (a.paid_until = a.signed_up_at + interval '336 hours' AND NOT EXISTS (SELECT 1 FROM payments p WHERE p.agency_id = a.id AND p.kind = 'plan' AND p.status = 'confirmed')) IS TRUE AS guided_pilot,
            (SELECT jsonb_agg(jsonb_build_object('from', COALESCE(p.period_start, p.confirmed_at), 'terms', p.terms) ORDER BY p.confirmed_at)
               FROM payments p WHERE p.agency_id = a.id AND p.status = 'confirmed' AND p.terms IS NOT NULL) AS terms,
            a.manager_can_renew_plan, a.manager_can_buy_credits, a.trial_ai_credits,
            (SELECT p.months FROM payments p WHERE p.agency_id = a.id AND p.kind = 'plan' AND p.status = 'confirmed' AND NOT p.gift
              ORDER BY (p.detail->>'extended' IS NOT NULL AND p.months < 6), p.confirmed_at DESC NULLS LAST LIMIT 1) AS last_months,
            (SELECT min(p.created_at) FROM payments p WHERE p.agency_id = a.id AND p.kind = 'plan' AND p.status = 'pending') AS pending_plan_at
       FROM agencies a WHERE a.id = ANY($1::uuid[]) ORDER BY a.id`,
    [agencyIds]
  );
  return rows;
}

/** The share (%) of one month's pool a 6 or 12 month plan gets in grace; the owner sets it on the Plans page (app_settings grace_ai_pct). */
async function graceAiPct(db) {
  const n = Number(await getSetting(db, "grace_ai_pct", GRACE_AI_PCT_DEFAULT));
  return Number.isFinite(n) && n >= 0 && n <= 100 ? n : GRACE_AI_PCT_DEFAULT;
}

/**
 * The credits an agency has and what it used: { used, total, plan, bundles, grants }.
 * - Paid, pilot, free: the month's pool (plan + bundles + grants) against this Cairo month's use.
 * - Trial: the plan's credits are ONE allowance for the whole trial: use is counted since the trial began, not per month.
 * - Grace: no monthly refill. The pool is what was left of the last paid month (its pool minus its use up to paid_until); a
 *   6 or 12 month plan gets the greater of that and grace_ai_pct % of one month's plan credits, never both. Use is counted
 *   since paid_until. Bundles and grants of the new month are not added.
 * - Read-only and blocked: 0 (AI is refused before this: checkAllowance).
 */
async function creditState(db, agency, eff, { now = new Date(), includeReserved = false } = {}) {
  const { plan, source } = eff;
  if (source === "grace") {
    const last = new Date(eff.end.getTime() - 1);
    const lastCycle = creditCycleStart(agency, last);
    const lastPrev = prevCreditCycleStart(agency, lastCycle);
    const [pool, usedLast] = await Promise.all([
      Credits.poolFor(db, agency.id, plan.id, { now: last, baseCredits: plan.fromTerms ? plan.credits : undefined, cycleStart: lastCycle, prevCycleStart: lastPrev }),
      Credits.usedThisMonth(db, agency.id, { now: last, since: lastCycle, until: eff.end, includeReserved })
    ]);
    const leftover = Math.max(0, pool.total - usedLast);
    const share = eff.kind === "long" ? Math.round(((plan.credits + Plans.EXTRA_SEAT.credits * Number(agency.extra_seats || 0)) * (await graceAiPct(db))) / 100) : 0;
    const total = Math.max(leftover, share);
    const used = await Credits.usedThisMonth(db, agency.id, { now, since: eff.end, includeReserved });
    return { used, total, plan: total, bundles: 0, grants: 0 };
  }
  if (source === "readonly" || source === "blocked") return { used: 0, total: 0, plan: 0, bundles: 0, grants: 0 };
  const isTrial = source === "trial";
  const cycleStart = source === "paid" ? creditCycleStart(agency, now) : null;
  const prevCycleStart = prevCreditCycleStart(agency, cycleStart);
  const [used, pool] = await Promise.all([
    isTrial
      ? Credits.usedThisMonth(db, agency.id, { now, since: trialStart(agency), includeReserved })
      : Credits.usedThisMonth(db, agency.id, { now, since: cycleStart, includeReserved }),
    Credits.poolFor(db, agency.id, plan.id, {
      now,
      baseCredits: isTrial ? agency.trial_ai_credits : plan.fromTerms ? plan.credits : undefined,
      cycleStart,
      prevCycleStart,
      isTrial
    })
  ]);
  return { used, total: pool.total, plan: pool.plan, bundles: pool.bundles, grants: pool.grants };
}

/** The agency's seats and units now (available, archived and sold; deleted ones don't count). */
async function monthUsage(db, agencyId) {
  const { rows } = await db.query(
    `SELECT
       (SELECT count(*)::int FROM brokers WHERE agency_id = $1 AND is_active) AS seats,
       (SELECT count(*)::int FROM listings WHERE ${Vis.allUnits()} AND agency_id = $1 AND status IN ('active', 'archived', 'sold')) AS units`,
    [agencyId]
  );
  return rows[0];
}

/**
 * The agency's plan and how much of it is used this month.
 * @returns {Promise<{ plan, source, until, credits: { used, limit, plan, bundles, grants }, seats: { used, limit }, units }>}
 */
async function allowance(db, agencyId, { now = new Date() } = {}) {
  const agency = await agencyRow(db, agencyId);
  const eff = effectivePlan(agency, now);
  const { plan, source, until } = eff;
  const [u, cs] = await Promise.all([monthUsage(db, agencyId), creditState(db, agency, eff, { now })]);
  return {
    agency,
    plan,
    source,
    until,
    ladder: LAPSED.includes(source) ? { kind: eff.kind, end: eff.end, readonlyStarts: eff.readonlyStarts, blockedStarts: eff.blockedStarts, paused: eff.paused } : null,
    credits: { used: cs.used, limit: cs.total, plan: cs.plan, bundles: cs.bundles, grants: cs.grants },
    // The seat limit is the plan's seats plus the extra seats the platform owner added (0 to 4; they stay until a new paid period starts after expiry).
    seats: { used: u.seats, limit: plan.seats + Number(agency?.extra_seats || 0) },
    extraSeats: Number(agency?.extra_seats || 0),
    units: { used: u.units, limit: await unitLimit(db, plan) }
  };
}

/** True when the agency has an active auto-renewing store subscription or a paused Google Play subscription. */
function isStoreManaged(agency, now = new Date()) {
  if (!agency?.store_provider) return false;
  if (agency.store_status === "paused") return true;
  return Boolean(
    agency.store_auto_renew === true &&
    ["active", "grace", "billing_issue"].includes(agency.store_status) &&
    agency.store_expires_at &&
    new Date(agency.store_expires_at) > now
  );
}

/**
 * Single source of truth for whether an account may purchase/use Solo Monthly IAP.
 * Allows lone trial, lone trial_team, and expired single-seat owners (seatsUsed <= 1, extra_seats === 0, not pilot, not active non-Solo paid).
 */
function storeEligible(agency, seatsUsed, now = new Date()) {
  if (!agency) return { eligible: false, reason: "no_agency" };
  if (agency.pilot) return { eligible: false, reason: "pilot" };
  if (Number(seatsUsed || 0) > 1) return { eligible: false, reason: "multi_seat" };
  if (Number(agency.extra_seats || 0) > 0) return { eligible: false, reason: "extra_seats" };
  const eff = effectivePlan(agency, now);
  if (eff.source === "paid" && eff.plan.id !== "solo") return { eligible: false, reason: "non_solo_paid" };
  const hasActiveStore = Boolean(
    agency.store_provider &&
    ["active", "grace", "cancelled", "billing_issue", "paused"].includes(agency.store_status) &&
    agency.store_expires_at &&
    new Date(agency.store_expires_at) > now
  );
  if (agency.web_paid_until && new Date(agency.web_paid_until) > now && !hasActiveStore) {
    return { eligible: false, reason: "web_paid_active" };
  }
  return { eligible: true, reason: null };
}

/**
 * What an agency-facing API may show of allowance(): a whitelist. The agency row (founding_partner, locked_prices, lock_until,
 * extra_seats, grace_extra_until, store_original_tx_id ...) and extraSeats stay on the server.
 */
function publicAllowance(a, now = new Date()) {
  if (!a) return null;
  const p = a.plan || {};
  const meter = (m) => ({ used: m.used, limit: m.limit });
  const elig = a.agency ? storeEligible(a.agency, a.seats?.used || 0, now) : null;
  const store = a.agency ? {
    eligible: Boolean(elig?.eligible),
    webPaidActive: elig?.reason === "web_paid_active",
    provider: a.agency.store_provider || null,
    status: a.agency.store_status || null,
    autoRenew: Boolean(a.agency.store_auto_renew),
    expiresAt: a.agency.store_expires_at || null,
    billingIssue: Boolean(a.agency.store_billing_issue_at),
    managementUrl: a.agency.store_management_url || null,
    sandbox: Boolean(a.agency.store_sandbox)
  } : null;
  return {
    plan: { id: p.id, name: p.name, priceEgp: p.priceEgp, seats: p.seats, units: p.units, credits: p.credits, prices: p.prices },
    source: a.source,
    until: a.until,
    ladder: a.ladder,
    credits: { used: a.credits.used, limit: a.credits.limit, plan: a.credits.plan, bundles: a.credits.bundles, grants: a.credits.grants },
    seats: meter(a.seats),
    units: meter(a.units),
    store
  };
}

/** A payment row as an agency-facing API shows it: the audit `detail` (price lock basis) and `seats` stay server-side. */
function publicPayment(p) {
  const { detail, seats, ...rest } = p || {};
  return rest;
}

/** The unit cap per plan ({ free, solo, office, agency, ... } → number): set on the owner's Plans and credits section. */
async function planLimits() {
  const out = {};
  for (const p of Plans.ALL) out[p.id] = p.units;
  return out;
}

async function unitLimit(db, plan) {
  return plan.units;
}

/**
 * Whether one more unit fits the plan: { ok, used, limit, plan }. Available, archived and sold units all count (they all
 * stay in the agency's inventory and take storage); only deleted units don't.
 */
async function unitCapacity(db, agencyId, { adding = 1, now = new Date() } = {}) {
  const agency = await agencyRow(db, agencyId);
  const { plan } = effectivePlan(agency, now);
  const { rows } = await db.query("SELECT count(*)::int AS n FROM listings WHERE " + Vis.allUnits() + " AND agency_id = $1 AND status IN ('active', 'archived', 'sold')", [agencyId]);
  const limit = await unitLimit(db, plan);
  return { ok: rows[0].n + adding <= limit, used: rows[0].n, limit, plan };
}

// The unit cap warns at these percentages (soft warning at 85, then the cap itself at 100); never for an unlimited plan.
const UNIT_HINT_LEVELS = [85, 100];

/** The highest unit warning level reached by { used, limit } (85 or 100), or null (also for a plan with no unit cap). */
function unitLevel({ used, limit }) {
  if (!(limit > 0) || limit >= Plans.UNLIMITED) return null;
  const pct = (used * 100) / limit;
  let out = null;
  for (const l of UNIT_HINT_LEVELS) if (pct >= l) out = l;
  return out;
}

/** Approved agencies with enough units to reach a warning on the smallest plan, in one query. */
async function agenciesNearCap(db) {
  const floor = Math.ceil((Math.min(...Plans.ALL.map((p) => p.units)) * UNIT_HINT_LEVELS[0]) / 100);
  const { rows } = await db.query(
    "SELECT a.id FROM agencies a JOIN listings ON listings.agency_id = a.id WHERE " + Vis.allUnits() + " AND a.approval = 'approved' AND listings.status IN ('active', 'archived', 'sold') GROUP BY a.id HAVING count(*) >= $1",
    [floor]
  );
  return rows.map((r) => r.id);
}

/** The agency's unit use for the banners: { used, limit, plan, level } (level: see unitLevel). */
async function unitStatus(db, agencyId, { now = new Date() } = {}) {
  const c = await unitCapacity(db, agencyId, { adding: 0, now });
  return { used: c.used, limit: c.limit, plan: c.plan, level: unitLevel(c) };
}

/**
 * Throws PLAN_QUOTA_EXCEEDED (handled like the daily AI caps) when the agency has used this month's credits (the plan's
 * pool plus bundles and grants; services/credits.js), or, in the agency's per-person mode, when this person (brokerId)
 * has used their own allowance (err.kind "user"; services/aiUserLimits.js). Both must pass: the pool still caps the agency. Only AI calls are checked, so searches fall back to the local
 * parser and the website forms keep working with no AI when the credits are gone.
 */
async function checkAllowance(db, agencyId, { now = new Date(), brokerId = null, includeReserved = true, needed = 1, warnDb = db } = {}) {
  const agency = await agencyRow(db, agencyId);
  const eff = effectivePlan(agency, now);
  // Read-only and blocked: no AI at all. Callers fall back to the local parser / forms and say how to pay (lib/aiBlock.js kind "plan").
  if (eff.source === "readonly" || eff.source === "blocked") {
    const err = new Error(`AI is off: the plan period ended (${eff.source})`);
    err.code = "PLAN_EXPIRED";
    err.phase = eff.source;
    throw err;
  }
  const pool = await creditState(db, agency, eff, { now, includeReserved });
  const used = pool.used;
  warnLevel(warnDb, agencyId, used, pool.total, now);
  if (used + needed > pool.total) {
    const err = new Error(eff.source === "grace" ? "AI credits used up for the grace period" : eff.source === "trial" ? "AI credits of the trial used up" : "AI credits used up for the month");
    err.code = "PLAN_QUOTA_EXCEEDED";
    err.kind = "credits";
    if (eff.source === "grace") err.grace = true;
    if (eff.source === "trial") err.trial = true;
    err.limit = pool.total;
    err.used = used;
    throw err;
  }
  if (brokerId) {
    const own = await require("./aiUserLimits").overOwnLimit(db, agencyId, brokerId, { now, includeReserved, needed });
    if (own.blocked) {
      const err = new Error("AI credits used up for this person this month");
      err.code = "PLAN_QUOTA_EXCEEDED";
      err.kind = "user";
      err.limit = own.allowance;
      err.used = own.used;
      throw err;
    }
  }
  return { used, limit: pool.total };
}

/**
 * Serializes allowance checking and credit reservation at the agency row so concurrent requests cannot overspend
 * the last credits. External AI calls must run outside this transaction.
 */
async function reserveAgencyCredits(pool, { agencyId, brokerId = null, credits = 1, now = new Date(), runner }) {
  return withTransaction(pool, async (client) => {
    await client.query("SELECT id FROM agencies WHERE id = $1 FOR UPDATE", [agencyId]);
    // The warning goes out on the pool: it must not depend on this transaction.
    await checkAllowance(client, agencyId, { now, brokerId, includeReserved: true, needed: credits, warnDb: pool });
    return runner(client);
  });
}

// Levels already told this process run (agency:month:level); the notification itself is deduped per month as well.
const warned = new Set();
/** At 80% and 100% of the month's AI credits the managers hear once (lib/notifications.js aiCreditWarning). Never blocks. */
function warnLevel(db, agencyId, used, limit, now) {
  if (!limit || limit <= 0) return;
  const level = used >= limit ? 100 : used / limit >= 0.8 ? 80 : 0;
  if (!level) return;
  const key = `${agencyId}:${Credits.monthKey(now)}:${level}`;
  if (warned.has(key)) return;
  if (warned.size >= 5000) warned.clear();
  warned.add(key);
  Promise.resolve()
    .then(() => require("../lib/notifications").aiCreditWarning(db, agencyId, { level, used, limit, now }))
    .catch(() => warned.delete(key));
}

/** Whether one more active broker fits the plan. */
async function seatAvailable(db, agencyId, { now = new Date() } = {}) {
  const a = await allowance(db, agencyId, { now });
  const next = a.agency?.next_plan && new Date(a.agency.next_plan_from) > now ? Plans.planById(a.agency.next_plan) : null;
  return a.seats.used < (next ? Math.min(a.seats.limit, next.seats + a.extraSeats) : a.seats.limit);
}

// --- owner settings -------------------------------------------------------------------------------------------------

async function getSetting(db, key, fallback) {
  const { rows } = await db.query("SELECT value FROM app_settings WHERE key = $1", [key]);
  return rows[0] ? rows[0].value : fallback;
}

async function setSetting(db, key, value) {
  await db.query(
    "INSERT INTO app_settings (key, value, updated_at) VALUES ($1, $2::jsonb, NOW()) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()",
    [key, JSON.stringify(value)]
  );
}

/** Where agencies pay: { instapay, bank } as the owner typed them (shown to managers with the amount and reference). */
async function payTo(db) {
  const v = await getSetting(db, "pay_to", {});
  return { instapay: String(v.instapay || ""), bank: String(v.bank || "") };
}

async function paymentChannels(db) {
  const value = await getSetting(db, "payment_channels", {});
  return { sms: value?.sms === true, telegram: value?.telegram === true };
}

/** Platform-wide channels for agency billing, credit top-up, and expiry notices (CRM owner controls). */
async function billingNotifyChannels(db) {
  const value = await getSetting(db, "billing_notify_channels", {});
  return {
    app: value?.app !== false,
    email: value?.email === true,
    telegram: value?.telegram === true
  };
}

async function savePayTo(db, { instapay, bank }) {
  const before = await payTo(db);
  const after = { instapay: String(instapay || "").trim().slice(0, 120), bank: String(bank || "").trim().slice(0, 300) };
  await setSetting(db, "pay_to", after);
  return { before, after };
}

// --- payments -------------------------------------------------------------------------------------------------------

function newReference() {
  const bytes = crypto.randomBytes(6);
  return `WH-${[...bytes].map((b) => REF_ALPHABET[b % REF_ALPHABET.length]).join("")}`;
}

/** The plans this agency may buy: those on sale, plus its own when the platform owner switched it off. */
const plansFor = (agency) => Plans.plansFor(agency?.plan);

/** The amount for a plan and months from the plan's price table, or an extra credit bundle; null for a period the plan doesn't offer (`agency`: its own switched-off plan counts too). */
function priceOf({ kind, plan, months, bundle }, agency = null) {
  if (kind === "credit_bundle") return Plans.bundleById(bundle)?.priceEgp ?? null;
  const p = plansFor(agency).find((x) => x.id === plan);
  return p && MONTHS.includes(months) ? Plans.priceFor(p, months) : null;
}

/** The price lock in force, { plan: { months: EGP } }. After the owner's manual lock runs out, an earned one kept in lock_before counts again. */
const lockOf = (agency, now) => {
  if (agency?.locked_prices && agency.lock_until && new Date(agency.lock_until) > now) return agency.locked_prices;
  const earned = agency?.price_lock_manual ? agency.lock_before : null;
  return earned && new Date(earned.until) > now ? earned.prices : null;
};

/**
 * The price an agency pays for a plan and period: the list price, or its locked price (agencies.locked_prices while lock_until
 * is in the future) when that is lower. { amount, locked } or null for a period the plan doesn't offer.
 */
function priceAt(agency, planId, months, now = new Date()) {
  const list = priceOf({ kind: "plan", plan: planId, months: Number(months) }, agency);
  if (!list) return null;
  const lock = Number(lockOf(agency, now)?.[planId]?.[months]);
  return Number.isFinite(lock) && lock > 0 && lock < list ? { amount: lock, locked: true } : { amount: list, locked: false };
}

/**
 * What a plan payment costs this agency: priceAt, plus its extra seats for the period when it renews while the plan runs (they stay
 * with it; a payment after the end starts without them). { amount, locked, extraSeats: { seats, perSeat, amount } | null } or null.
 */
function renewalPrice(agency, planId, months, now = new Date()) {
  const p = priceAt(agency, planId, months, now);
  if (!p) return null;
  const seats = keptSeats(agency, effectivePlan(agency, now));
  if (!seats) return { ...p, extraSeats: null };
  const extra = Plans.EXTRA_SEAT.priceEgp * seats * Number(months);
  return { ...p, amount: p.amount + extra, extraSeats: { seats, perSeat: Plans.EXTRA_SEAT.priceEgp, amount: extra } };
}

/** The extra seats an agency keeps through a plan payment made now: only while its paid period runs. */
const keptSeats = (agency, eff) => (eff.source === "paid" ? Number(agency.extra_seats || 0) : 0);

/** A plan too small for the team that is active now (`paidSeats`: extra seats the payment covers): { error: "seats_over", used, limit, remove }, or null when everyone fits. */
async function seatsOver(db, agency, eff, planId, paidSeats = 0) {
  const { rows } = await db.query("SELECT count(*)::int AS n FROM brokers WHERE agency_id = $1 AND is_active", [agency.id]);
  const limit = Plans.planById(planId).seats + Math.max(keptSeats(agency, eff), paidSeats);
  return rows[0].n > limit ? { error: "seats_over", used: rows[0].n, limit, remove: rows[0].n - limit } : null;
}

/** A closed account: nobody active is left (deleted, or its owner joined another team) and it is not only suspended, or its owner confirmed its deletion. */
const CLOSED_SQL = `((NOT EXISTS (SELECT 1 FROM brokers cb WHERE cb.agency_id = a.id AND cb.is_active) AND a.crm_settings->>'suspended_at' IS NULL)
  OR EXISTS (SELECT 1 FROM account_deletion_requests cr WHERE cr.agency_id = a.id AND cr.scope = 'agency' AND cr.confirmed_at IS NOT NULL AND cr.handled_at IS NULL))`;

async function isClosed(db, agencyId) {
  const { rows } = await db.query(
    `SELECT ${CLOSED_SQL} AS closed FROM agencies a WHERE a.id = $1`,
    [agencyId]
  );
  return Boolean(rows[0]?.closed);
}

/** Cancels every waiting payment of an account that closes (inside the caller's transaction). */
async function cancelPending(db, agencyId) {
  const { rowCount } = await db.query("UPDATE payments SET status = 'cancelled' WHERE agency_id = $1 AND status = 'pending' AND proof_at IS NULL", [agencyId]);
  if (rowCount) forgetPlanState(agencyId);
  return rowCount;
}

/** Price lock snapshot written when a 12-month payment is confirmed: { plan: { months: EGP } } of every plan this agency may buy now. */
const priceSnapshot = (agency) => Object.fromEntries(plansFor(agency).map((p) => [p.id, Object.fromEntries(Plans.periodsOf(p).map((m) => [m, Plans.priceFor(p, m)]))]));

/**
 * What the rules allow while a paid period still runs (paid_until in the future): only the same plan renewed for the same length
 * (queued after the end) or a higher tier through an upgrade. Returns an error code or null. Never applies in grace, read-only,
 * blocked (any plan and period may be chosen then), on a trial, or on a pilot.
 *   A lower plan is allowed: it starts when the current period ends.  upgrade_required: a higher plan bought as a plain plan payment (use the pro-rated upgrade).
 *   period_switch: the same plan for another length (6 to 12 months and so on).
 */
function planChangeError(agency, eff, planId, months, now = new Date()) {
  if (eff.source !== "paid" || agency.guided_pilot) return null;
  const cur = Plans.tierOf(agency.next_plan || agency.plan);
  const next = Plans.tierOf(planId);
  if (cur < 0 || next < 0) return null;
  if (next < cur) return agency.next_plan && new Date(agency.next_plan_from) > now ? "downgrade_queued" : null;
  if (next > cur) return "upgrade_required";
  const last = Number(agency.last_months);
  const daysLeft = Math.ceil((new Date(agency.paid_until) - now) / DAY);
  // 6/12-month plans renew only in the last 30 days (same length); monthly plans stack at most 1 month ahead and may switch to 6 or 12 months.
  if (last >= 6) {
    if (daysLeft > 30) return "renewal_too_early";
    if (Number(months) !== last && Plans.priceFor(Plans.planById(planId), last) !== null) return "period_switch";
  } else if (last === 1) {
    if (daysLeft > 31) return "renewal_too_early";
  } else if (last && Number(months) !== last && Plans.priceFor(Plans.planById(planId), last) !== null) {
    return "period_switch";
  }
  return null;
}

/**
 * The pro-rated price of moving a paid agency to a higher plan for the rest of its period:
 * (new plan per month - current plan per month) x remaining days / 30, rounded to whole EGP. Per month = the explicit price of
 * the period divided by its months: the current plan at the length of the current period (the last confirmed plan payment; the
 * monthly price when unknown), the new plan at the same length (its shortest period when it is not sold for that length, e.g.
 * Agency is never monthly). A price lock counts as the price paid. paid_until does not move.
 * @returns {{ ok, amount, detail } | { error }} error: lapsed | not_paid | plan | same_plan | downgrade | amount
 */
function quoteUpgrade(agency, planId, now = new Date()) {
  const eff = effectivePlan(agency, now);
  if (LAPSED.includes(eff.source)) return { error: "lapsed" };
  if (eff.source !== "paid" || agency.guided_pilot) return { error: "not_paid" };
  if (agency.next_plan && planIdOf(agency, now) !== agency.next_plan) return { error: "downgrade_queued" };
  const target = Plans.PLANS.find((x) => x.id === planId);
  const cur = Plans.planById(planIdOf(agency, now));
  if (!target || !cur || Plans.tierOf(cur.id) < 0) return { error: "plan" };
  const dt = Plans.tierOf(target.id) - Plans.tierOf(cur.id);
  if (dt === 0) return { error: "same_plan" };
  if (dt < 0) return { error: "downgrade" };
  const last = Number(agency.last_months);
  const curMonths = last && Plans.priceFor(cur, last) ? last : 1;
  // What the running period cost, so a later price change doesn't move the difference; the price today when it kept none.
  const bought = paidPrice(agency, cur.id, now);
  const curPaid = bought && bought.months === curMonths ? { amount: bought.price, locked: false } : priceAt(agency, cur.id, curMonths, now) || { amount: cur.priceEgp, locked: false };
  const toMonths = Plans.priceFor(target, curMonths) ? curMonths : Plans.periodsOf(target)[0];
  const toPrice = priceAt(agency, target.id, toMonths, now);
  if (!toPrice) return { error: "plan" };
  const fromPerMonth = curPaid.amount / curMonths;
  const toPerMonth = toPrice.amount / toMonths;
  const remainingDays = Math.max(0, Math.ceil((new Date(agency.paid_until) - now) / DAY));
  const amount = Math.round(((toPerMonth - fromPerMonth) * remainingDays) / 30);
  if (!(amount > 0)) return { error: "amount" };
  return {
    ok: true,
    amount,
    detail: { from: cur.id, to: target.id, fromMonths: curMonths, toMonths, fromPerMonth: Math.round(fromPerMonth * 100) / 100, toPerMonth: Math.round(toPerMonth * 100) / 100, remainingDays, locked: Boolean(curPaid.locked || toPrice.locked) }
  };
}

/** The upgrades open to an agency now, for the Plan page: { planId: quote } for every higher plan (empty when not on a paid period). */
function upgradeQuotes(agency, now = new Date()) {
  const out = {};
  for (const p of Plans.PLANS) {
    const q = quoteUpgrade(agency, p.id, now);
    if (q.ok) out[p.id] = q;
  }
  return out;
}

const upgradeWaiting = async (db, agencyId) =>
  (await db.query("SELECT 1 FROM payments WHERE agency_id = $1 AND kind = 'upgrade' AND status = 'pending' LIMIT 1", [agencyId])).rows.length > 0;

/** Cancels upgrades announced more than 7 days ago and never confirmed (one agency's, or all of them in the hourly billing job). */
async function expireUpgrades(db, { agencyId = null, now = new Date() } = {}) {
  const { rows } = await db.query(
    `UPDATE payments SET status = 'cancelled', cancel_reason = 'expired'
      WHERE kind = 'upgrade' AND status = 'pending' AND proof_at IS NULL AND created_at < $1 AND ($2::uuid IS NULL OR agency_id = $2::uuid) RETURNING agency_id`,
    [new Date(now.getTime() - UPGRADE_VALID_MS).toISOString(), agencyId]
  );
  for (const r of rows) forgetPlanState(r.agency_id);
  return rows.length;
}

/** Whether an announced upgrade still fits the agency as it stands now: not expired, still an upgrade, and not worth more than was paid. */
function upgradeStillGood(agency, payment, now) {
  const asOf = payment.proof_at ? new Date(payment.proof_at) : now;
  if (asOf - new Date(payment.created_at) > UPGRADE_VALID_MS || !(new Date(agency.paid_until) > now)) return false;
  const end = payment.detail?.paidUntil;
  if (end && new Date(end).getTime() !== new Date(agency.paid_until).getTime()) return false; // time was added after it was priced
  if (payment.proof_at) return Plans.tierOf(payment.plan) > Plans.tierOf(planIdOf(agency, now)) && !(agency.next_plan && planIdOf(agency, now) !== agency.next_plan);
  const q = quoteUpgrade(agency, payment.plan, asOf);
  // "amount": nothing left to charge for the days remaining, so what was paid covers it.
  return q.ok ? q.amount <= Number(payment.amount_egp) + UPGRADE_ROUNDING_EGP : q.error === "amount";
}

/**
 * A manager announces a payment: { ok, payment } with its amount and reference, or { error }.
 * @param {Object} input - { kind: plan|upgrade|credit_bundle, plan, months, bundle }
 * Error codes beyond plan / forbidden / too_many / lapsed: downgrade, upgrade_required, period_switch, same_plan, not_paid,
 * upgrade_pending (also for a renewal: one waits for the other), amount (see planChangeError and quoteUpgrade), account_closed,
 * seats_over (the plan has fewer seats than the active team; with used, limit and remove).
 */
const requestPayment = (pool, manager, input = {}, opts = {}) =>
  withTransaction(pool, async (client) => {
    await client.query("SELECT 1 FROM agencies WHERE id = $1 FOR UPDATE", [manager.agency_id]);
    const r = await createRequest(client, manager, input, opts);
    if (r?.error) logBilling("billing.request_blocked", { agencyId: manager?.agency_id, role: manager?.role, kind: input.kind, plan: input.plan, months: input.months, bundle: input.bundle, error: r.error });
    return r;
  });

async function createRequest(db, manager, input, { now = new Date() } = {}) {
  const isOwner = isAgencyOwner(manager);
  const isMgr = isManager(manager);
  if (!isOwner && !isMgr) return { error: "forbidden" };
  const kind = input.kind === "credit_bundle" ? "credit_bundle" : input.kind === "upgrade" ? "upgrade" : "plan";
  const months = kind === "plan" ? Number(input.months) : 1;
  const plan = kind === "plan" || kind === "upgrade" ? String(input.plan || "") : null;
  const bundle = kind === "credit_bundle" ? String(input.bundle || "") : null;
  const agency = await agencyRow(db, manager.agency_id);
  if (kind !== "upgrade" && !priceOf({ kind, plan, months, bundle }, agency)) return { error: "plan" };
  if (!agency || agency.approval !== "approved") return { error: "forbidden" };
  if (!isOwner) {
    if ((kind === "plan" || kind === "upgrade") && !agency.manager_can_renew_plan) {
      return { error: "owner_only" };
    }
    if (kind === "credit_bundle" && !agency.manager_can_buy_credits) {
      return { error: "owner_only" };
    }
  }
  if (await isClosed(db, agency.id)) return { error: "account_closed" };
  if (kind === "plan" && plan === "solo" && isStoreManaged(agency, now)) return { error: "store_managed" };
  const eff = effectivePlan(agency, now);
  await expireUpgrades(db, { agencyId: manager.agency_id, now });
  await expirePayments(db, { agencyId: manager.agency_id, now });
  // Top-ups (and extra seats) need an active plan: not in grace, read-only or blocked. A plan payment is always allowed.
  if (kind === "credit_bundle" && LAPSED.includes(eff.source)) return { error: "lapsed" };
  let amount;
  let rowMonths = months;
  let detail = null;
  if (kind === "upgrade") {
    const q = quoteUpgrade(agency, plan, now);
    if (q.error) return { error: q.error };
    const over = await seatsOver(db, agency, eff, plan);
    if (over) return over;
    if (await upgradeWaiting(db, manager.agency_id)) return { error: "upgrade_pending" };
    amount = q.amount;
    rowMonths = q.detail.fromMonths;
    detail = { ...q.detail, paidUntil: new Date(agency.paid_until).toISOString() };
  } else if (kind === "plan") {
    const why = planChangeError(agency, eff, plan, months, now);
    if (why) return { error: why };
    const over = await seatsOver(db, agency, eff, plan);
    if (over) return over;
    // Only while the paid period runs: once it ended the upgrade can't be confirmed any more, and renewing must stay open.
    const p = renewalPrice(agency, plan, months, now);
    if (p.locked) {
      const { rows: held } = await db.query("SELECT 1 FROM payments WHERE agency_id = $1 AND status = 'pending' AND detail->>'locked' = 'true' LIMIT 1", [manager.agency_id]);
      if (held.length) return { error: "lock_pending" };
    }
    const { rows: planWaiting } = await db.query("SELECT 1 FROM payments WHERE agency_id = $1 AND kind = 'plan' AND status = 'pending' LIMIT 1", [manager.agency_id]);
    if (planWaiting.length) return { error: "plan_pending" };
    amount = p.amount;
    if (p.locked || p.extraSeats) detail = { ...(p.locked ? { locked: true, list: priceOf({ kind, plan, months }, agency) } : {}), ...(p.extraSeats ? { extraSeats: p.extraSeats } : {}) };
  } else {
    amount = priceOf({ kind, plan, months, bundle });
  }
  if (kind === "credit_bundle") detail = { credits: Plans.bundleById(bundle)?.credits };
  const { rows: open } = await db.query("SELECT count(*)::int AS n FROM payments WHERE agency_id = $1 AND status = 'pending'", [manager.agency_id]);
  if (open[0].n >= MAX_PENDING) return { error: "too_many" };
  for (let i = 0; i < 5; i++) {
    const { rows } = await db.query(
      `INSERT INTO payments (agency_id, kind, plan, months, amount_egp, reference, requested_by, bundle_id, detail)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb) ON CONFLICT (reference) DO NOTHING RETURNING *`,
      [manager.agency_id, kind, plan, rowMonths, amount, newReference(), manager.id, bundle, detail ? JSON.stringify(detail) : null]
    );
    if (rows[0]) {
      forgetPlanState(manager.agency_id);
      logBilling("billing.request_created", { agencyId: manager.agency_id, role: manager.role, kind, plan, months: rowMonths, bundle, amount, paymentId: rows[0].id });
      return { ok: true, payment: rows[0], agency };
    }
  }
  throw new Error("Could not allocate a payment reference");
}

/** The agency owner toggles whether managers can renew the plan or purchase credits. */
async function updateBillingPermissions(db, owner, agencyId, { managerCanRenewPlan, managerCanBuyCredits }) {
  if (!isAgencyOwner(owner) || owner.agency_id !== agencyId) return { error: "forbidden" };
  const sets = [];
  const args = [agencyId];
  if (typeof managerCanRenewPlan === "boolean") {
    args.push(managerCanRenewPlan);
    sets.push(`manager_can_renew_plan = $${args.length}`);
  }
  if (typeof managerCanBuyCredits === "boolean") {
    args.push(managerCanBuyCredits);
    sets.push(`manager_can_buy_credits = $${args.length}`);
  }
  if (!sets.length) return { ok: true };
  const { rows } = await db.query(
    `UPDATE agencies SET ${sets.join(", ")}, updated_at = NOW() WHERE id = $1 RETURNING manager_can_renew_plan, manager_can_buy_credits`,
    args
  );
  forgetPlanState(agencyId);
  return {
    ok: true,
    permissions: {
      managerCanRenewPlan: Boolean(rows[0]?.manager_can_renew_plan),
      managerCanBuyCredits: Boolean(rows[0]?.manager_can_buy_credits)
    }
  };
}

/**
 * Hidden admin override (the platform owner only, not on the website): adds 1 to 4 extra seats mid-contract at 180 EGP a seat a
 * month, billed up front for the months left (ceil(days left / 30)); each seat adds 400 credits a month to the pool. Writes an
 * already confirmed 'extra_seats' payment with a reference (the audit trail). Not in grace, read-only or blocked, not on a pilot,
 * not beyond 4 extra seats in all, and not while a renewal waits (it was priced without them). { ok, payment, extraSeats } or { error }:
 * forbidden | invalid | not_found | pilot | lapsed | not_paid | limit | renewal_pending.
 */
// What an owner can undo: the agency's plan fields just before and after a confirmed payment, kept on the payment itself.
const UNDO_COLS = "plan, paid_until, next_plan, next_plan_from, extra_seats, pilot, grace_extra_until, locked_prices, lock_until, lock_before, price_lock_manual";
const snapshot = async (db, agencyId) => (await db.query(`SELECT to_jsonb(x) AS s FROM (SELECT ${UNDO_COLS} FROM agencies WHERE id = $1) x`, [agencyId])).rows[0]?.s;
const keepUndo = async (db, paymentId, agencyId, before) =>
  db.query("UPDATE payments SET detail = coalesce(detail, '{}'::jsonb) || jsonb_build_object('undo', jsonb_build_object('before', $2::jsonb, 'after', $3::jsonb)) WHERE id = $1",
    [paymentId, JSON.stringify(before), JSON.stringify(await snapshot(db, agencyId))]);

/** The one payment of an agency that can still be undone: its last confirmed one, when it kept what was there before. */
async function undoable(db, agencyId) {
  const { rows } = await db.query("SELECT id, detail->'undo' AS undo FROM payments WHERE agency_id = $1 AND status = 'confirmed' ORDER BY confirmed_at DESC NULLS LAST, id DESC LIMIT 1", [agencyId]);
  return rows[0]?.undo ? rows[0] : null;
}

/** The platform owner undoes a payment confirmed by mistake: it stops counting and the agency goes back to what it had before. */
async function voidPayment(pool, id) {
  const pid = /^\d{1,12}$/.test(String(id ?? "")) ? Number(id) : null;
  if (!pid) return { error: "not_found" };
  const { rows: meta } = await pool.query("SELECT agency_id FROM payments WHERE id = $1", [pid]);
  if (!meta[0]) return { error: "not_found" };
  const agencyId = meta[0].agency_id;
  const out = await withTransaction(pool, async (client) => {
    await client.query("SELECT 1 FROM agencies WHERE id = $1 FOR UPDATE", [agencyId]);
    const last = await undoable(client, agencyId);
    if (!last || Number(last.id) !== pid) return { error: "not_undoable" };
    const same = await client.query(
      `SELECT 1 FROM agencies a, jsonb_populate_record(NULL::agencies, $2::jsonb) w WHERE a.id = $1
          AND (a.plan, a.paid_until, a.extra_seats, a.next_plan) IS NOT DISTINCT FROM (w.plan, w.paid_until, w.extra_seats, w.next_plan)`,
      [agencyId, JSON.stringify(last.undo.after)]
    );
    if (!same.rows[0]) return { error: "not_undoable" };
    await client.query(
      `UPDATE agencies SET (${UNDO_COLS}) = (SELECT ${UNDO_COLS} FROM jsonb_populate_record(NULL::agencies, $2::jsonb)), updated_at = NOW() WHERE id = $1`,
      [agencyId, JSON.stringify(last.undo.before)]
    );
    const { rows } = await client.query("UPDATE payments SET status = 'cancelled', cancel_reason = 'voided' WHERE id = $1 RETURNING *", [pid]);
    return { ok: true, payment: rows[0] };
  });
  if (out.ok) forgetPlanState(agencyId);
  return out;
}

async function addExtraSeats(pool, owner, agencyId, seats, { now = new Date() } = {}) {
  if (!require("./dashboards").isOwner(owner)) return { error: "forbidden" };
  const n = Number(seats);
  if (!Number.isInteger(n) || n < 1 || n > Plans.EXTRA_SEAT.max) return { error: "invalid" };
  return withTransaction(pool, async (client) => {
    await client.query("SELECT 1 FROM agencies WHERE id = $1 FOR UPDATE", [agencyId]);
    const agency = await agencyRow(client, agencyId);
    if (!agency) return { error: "not_found" };
    if (agency.pilot) return { error: "pilot" };
    const eff = effectivePlan(agency, now);
    if (LAPSED.includes(eff.source)) return { error: "lapsed" };
    if (eff.source !== "paid") return { error: "not_paid" };
    if (Number(agency.extra_seats || 0) + n > Plans.EXTRA_SEAT.max) return { error: "limit" };
    if (agency.pending_plan_at) return { error: "renewal_pending" };
    const monthsLeft = Math.min(60, Math.max(1, Math.ceil((new Date(agency.paid_until) - now) / DAY / 30)));
    const amount = Plans.EXTRA_SEAT.priceEgp * n * monthsLeft;
    const detail = JSON.stringify({ seats: n, perSeat: Plans.EXTRA_SEAT.priceEgp, monthsLeft, credits: Plans.EXTRA_SEAT.credits * n, before: Number(agency.extra_seats || 0), paid_until: agency.paid_until });
    const before = await snapshot(client, agencyId);
    let payment = null;
    for (let i = 0; i < 5 && !payment; i++) {
      const { rows } = await client.query(
        `INSERT INTO payments (agency_id, kind, months, amount_egp, reference, status, requested_by, confirmed_at, seats, detail)
         VALUES ($1, 'extra_seats', $2, $3, $4, 'confirmed', $5, $6, $7, $8::jsonb) ON CONFLICT (reference) DO NOTHING RETURNING *`,
        [agencyId, monthsLeft, amount, newReference(), owner.id, now.toISOString(), n, detail]
      );
      payment = rows[0] || null;
    }
    if (!payment) throw new Error("Could not allocate a payment reference");
    const { rows: a } = await client.query("UPDATE agencies SET extra_seats = extra_seats + $2, updated_at = NOW() WHERE id = $1 RETURNING extra_seats", [agencyId, n]);
    await keepUndo(client, payment.id, agencyId, before);
    return { ok: true, payment, extraSeats: a[0].extra_seats };
  });
}

/** Writes on the payment what its period gets from the plan as it is now. */
const keepTerms = (db, paymentId, planId) =>
  db.query(
    `UPDATE payments SET terms = (SELECT jsonb_build_object('plan', id, 'seats', seats, 'units', units, 'credits', credits) FROM credit_plans WHERE id = $2)
       || CASE WHEN kind = 'plan' AND NOT gift AND detail->>'extended' IS NULL AND COALESCE(detail->>'channel', '') <> 'store'
            THEN jsonb_build_object('price', amount_egp - COALESCE((detail->'extraSeats'->>'amount')::int, 0), 'months', months) ELSE '{}'::jsonb END
      WHERE id = $1`,
    [paymentId, planId]
  );

/** Moves agencies whose smaller plan has started onto it. */
async function applyPlanChanges(db, { now = new Date() } = {}) {
  const { rows } = await db.query(
    "UPDATE agencies SET plan = next_plan, next_plan = NULL, next_plan_from = NULL, updated_at = NOW() WHERE next_plan IS NOT NULL AND next_plan_from <= $1 RETURNING id",
    [now.toISOString()]
  );
  for (const r of rows) forgetPlanState(r.id);
  return rows.length;
}

/** The platform owner keeps an agency's prices of today for 12 months (monthly or yearly), or takes the lock off. { ok, until } or { error }. */
async function setPriceLock(pool, owner, agencyId, on, { now = new Date() } = {}) {
  if (!require("./dashboards").isOwner(owner)) return { error: "forbidden" };
  const out = await withTransaction(pool, async (client) => {
    await client.query("SELECT 1 FROM agencies WHERE id = $1 FOR UPDATE", [agencyId]);
    const agency = await agencyRow(client, agencyId);
    if (!agency) return { error: "not_found" };
    if (!on && !agency.price_lock_manual) return { ok: true, until: agency.lock_until };
    if (!on) {
      const { rows } = await client.query(
        `UPDATE agencies SET locked_prices = lock_before->'prices', lock_until = (lock_before->>'until')::timestamptz, lock_before = NULL,
                price_lock_manual = false, updated_at = NOW() WHERE id = $1 RETURNING lock_until`,
        [agencyId]
      );
      return { ok: true, until: rows[0].lock_until };
    }
    const prices = priceSnapshot(agency);
    if (lockOf(agency, now)) {
      for (const [plan, periods] of Object.entries(lockOf(agency, now))) {
        for (const [months, price] of Object.entries(periods)) prices[plan] = { ...prices[plan], [months]: Math.min(price, prices[plan]?.[months] ?? price) };
      }
    }
    const { rows } = await client.query(
      `UPDATE agencies SET lock_before = CASE WHEN price_lock_manual THEN lock_before WHEN lock_until > $3::timestamptz THEN jsonb_build_object('prices', locked_prices, 'until', lock_until) END,
              locked_prices = $2::jsonb, lock_until = GREATEST(lock_until, $3::timestamptz + interval '12 months'),
              price_lock_manual = true, updated_at = NOW() WHERE id = $1 RETURNING lock_until`,
      [agencyId, JSON.stringify(prices), now.toISOString()]
    );
    return { ok: true, until: rows[0].lock_until };
  });
  if (out.ok) forgetPlanState(agencyId);
  return out;
}

/** Paid agencies whose period ends within `days`, soonest first, with what their renewal would cost (same plan and length). */
async function renewalsDue(db, { now = new Date(), days = 60 } = {}) {
  const { rows } = await db.query(
    `SELECT a.id FROM agencies a WHERE NOT a.pilot AND NOT a.is_test AND a.approval = 'approved' AND a.paid_until > $1 AND a.paid_until <= $2
        AND a.crm_settings->>'suspended_at' IS NULL AND NOT ${CLOSED_SQL} ORDER BY a.paid_until`,
    [now.toISOString(), new Date(now.getTime() + days * DAY).toISOString()]
  );
  const byId = new Map((await agencyRows(db, rows.map((r) => r.id))).map((a) => [a.id, a]));
  return rows.map(({ id }) => {
    const a = byId.get(id);
    const plan = a.next_plan || a.plan;
    const months = a.last_months && Plans.priceFor(Plans.planById(plan), a.last_months) !== null ? a.last_months : Plans.periodsOf(Plans.planById(plan))[0];
    return { id, name: a.name, plan, months: months || null, until: a.paid_until, egp: months ? renewalPrice(a, plan, months, now)?.amount ?? null : null };
  });
}

/** The price of the next renewal when it differs from what the running period cost: { from, to, months } or null. */
async function priceChange(db, agencyId, { now = new Date() } = {}) {
  const agency = await agencyRow(db, agencyId);
  if (!agency || agency.next_plan) return null;
  const { rows } = await db.query(
    `SELECT plan, months, amount_egp, detail FROM payments WHERE agency_id = $1 AND kind = 'plan' AND status = 'confirmed' AND NOT gift
      AND COALESCE(detail->>'channel', '') <> 'store'
      ORDER BY confirmed_at DESC NULLS LAST LIMIT 1`,
    [agencyId]
  );
  const last = rows[0];
  if (!last || last.plan !== agency.plan || last.detail?.extended) return null;
  const next = priceAt(agency, last.plan, last.months, now);
  const from = last.amount_egp - Number(last.detail?.extraSeats?.amount || 0);
  return next && next.amount !== from ? { from, to: next.amount, months: last.months } : null;
}

const MAX_EXTEND_MONTHS = 36;
const MAX_EXTEND_EGP = 10000000;

/**
 * The platform owner extends an agency's paid time by whole months, from its current end (or from now when it has ended), and the
 * money received is kept as a confirmed plan payment; a gift is recorded with amount 0 and never counts as revenue.
 * { ok, payment, agency } or { error }: forbidden | invalid (field months or amount) | not_found | pilot | no_plan | account_closed.
 */
async function extendPaid(pool, owner, agencyId, { months, amount, gift = false } = {}, { now = new Date() } = {}) {
  if (!require("./dashboards").isOwner(owner)) return { error: "forbidden" };
  const whole = (v) => (/^\d+$/.test(String(v ?? "").trim()) ? Number(v) : NaN);
  const n = whole(months);
  if (!(n >= 1 && n <= MAX_EXTEND_MONTHS)) return { error: "invalid", field: "months" };
  const typed = String(amount ?? "").trim();
  const egp = gift === true && !typed ? 0 : whole(typed);
  if (gift === true ? egp !== 0 : !(egp >= 1 && egp <= MAX_EXTEND_EGP)) return { error: "invalid", field: "amount" };
  const out = await withTransaction(pool, async (client) => {
    await client.query("SELECT 1 FROM agencies WHERE id = $1 FOR UPDATE", [agencyId]);
    const agency = await agencyRow(client, agencyId);
    if (!agency) return { error: "not_found" };
    if (agency.pilot) return { error: "pilot" };
    if (Plans.tierOf(agency.plan) < 0) return { error: "no_plan" };
    if (await isClosed(client, agencyId)) return { error: "account_closed" };
    if (await upgradeWaiting(client, agencyId)) return { error: "upgrade_first" }; // added months would outdate its price
    // Guard against reload / two-tab double submit within 30 seconds.
    const { rows: dup } = await client.query(
      `SELECT * FROM payments WHERE agency_id = $1 AND kind = 'plan' AND status = 'confirmed' AND detail->>'extended' = 'true'
         AND months = $2 AND amount_egp = $3 AND gift = $4 AND confirmed_at >= $5::timestamptz - interval '30 seconds'
       ORDER BY confirmed_at DESC LIMIT 1`,
      [agencyId, n, egp, gift === true, now.toISOString()]
    );
    if (dup[0]) return { ok: true, payment: dup[0], agency: { id: agency.id, name: agency.name, plan: agency.plan, paid_until: agency.paid_until }, duplicate: true };
    // With a smaller plan paid and waiting, added months come after it starts: they are that plan's.
    const extended = agency.next_plan && new Date(agency.next_plan_from) > now ? agency.next_plan : planIdOf(agency, now);
    const start = new Date(Math.max(agency.paid_until ? new Date(agency.paid_until).getTime() : 0, now.getTime()));
    const before = await snapshot(client, agencyId);
    const { rows: a } = await client.query(
      `UPDATE agencies SET paid_until = $2::timestamptz + make_interval(months => $3), web_paid_until = $2::timestamptz + make_interval(months => $3), grace_extra_until = NULL, updated_at = NOW()
        WHERE id = $1 RETURNING id, name, plan, paid_until`,
      [agencyId, start.toISOString(), n]
    );
    let payment = null;
    for (let i = 0; i < 5 && !payment; i++) {
      const { rows } = await client.query(
        `INSERT INTO payments (agency_id, kind, plan, months, amount_egp, gift, reference, status, requested_by, confirmed_at, period_start, period_end, detail)
         VALUES ($1, 'plan', $2, $3, $4, $5, $6, 'confirmed', $7, $8, $9, $10, $11::jsonb) ON CONFLICT (reference) DO NOTHING RETURNING *`,
        [agencyId, extended, n, egp, gift === true, newReference(), owner.id, now.toISOString(), start.toISOString(), new Date(a[0].paid_until).toISOString(), JSON.stringify({ extended: true, before: agency.paid_until })]
      );
      payment = rows[0] || null;
    }
    if (!payment) throw new Error("Could not allocate a payment reference");
    await keepTerms(client, payment.id, extended);
    await keepUndo(client, payment.id, agencyId, before);
    return { ok: true, payment, agency: a[0] };
  });
  if (out.ok) forgetPlanState(agencyId);
  return out;
}

async function paymentsOf(db, agencyId, { limit = 20 } = {}) {
  const { rows } = await db.query("SELECT * FROM payments WHERE agency_id = $1 ORDER BY created_at DESC LIMIT $2", [agencyId, limit]);
  return rows;
}

async function pendingPayments(db) {
  const { rows } = await db.query(
    `SELECT p.*, a.name AS agency_name, a.is_test, EXISTS (SELECT 1 FROM payment_proofs x WHERE x.payment_id = p.id) AS has_image,
            coalesce(p.proof_ref <> '' AND EXISTS (SELECT 1 FROM payments o WHERE o.id <> p.id AND o.proof_ref = p.proof_ref AND o.status IN ('pending', 'confirmed')), false) AS ref_used
       FROM payments p JOIN agencies a ON a.id = p.agency_id
      WHERE p.status = 'pending' ORDER BY p.created_at`
  );
  return rows;
}

/**
 * The owner confirms a payment: a plan payment extends paid_until by its months from the later of now and the current
 * end (and the agency is no longer a free pilot), plus any referral months it earns (services/referrals.js); a credit
 * bundle adds its credits for the month it is confirmed in; an upgrade changes the plan only (paid_until stays).
 * Also on a plan payment: a 12-month payment writes the price lock (locked_prices / lock_until), a payment that used the lock
 * consumes it, and extra_seats goes back to the seats it paid for (0 without any) when the period had ended (a new paid period after expiry).
 * Errors: not_found, not_pending, upgrade_stale (the agency is no longer on a paid period, is already on that tier, the upgrade
 * is over 7 days old, or its price for the period as it stands now is higher than the amount paid),
 * not_allowed (the payment would now be a downgrade or period switch; cancel it), account_closed, seats_over (the active team is
 * bigger than the plan: the agency owner removes people first).
 * @returns {Promise<{ ok, payment, agency, referral } | { error }>}
 */
async function confirmPayment(pool, id, { now = new Date(), received = null, allowShort = false } = {}) {
  const pid = /^\d{1,12}$/.test(String(id ?? "").trim()) ? Number(String(id).trim()) : null;
  if (!pid) return { error: "not_found" };
  const got = String(received ?? "").trim();
  if (got && !/^[1-9]\d{0,7}$/.test(got)) return { error: "invalid_amount" };
  const { rows: meta } = await pool.query("SELECT agency_id FROM payments WHERE id = $1", [pid]);
  if (!meta[0]) return { error: "not_found" };
  const out = await withTransaction(pool, async (client) => {
    // Lock order matches requestPayment / addExtraSeats / extendPaid: agencies -> payments.
    await client.query("SELECT 1 FROM agencies WHERE id = $1 FOR UPDATE", [meta[0].agency_id]);
    const { rows } = await client.query("SELECT * FROM payments WHERE id = $1 AND agency_id = $2 FOR UPDATE", [pid, meta[0].agency_id]);
    const p = rows[0];
    if (!p) return { error: "not_found" };
    if (p.status !== "pending") return { error: "not_pending", payment: p };
    if (got && !allowShort && Number(got) < Number(p.amount_egp)) return { error: "short_amount", payment: p };
    // Where the agency stood before this payment (the row is read while the payment is still pending, as the agency saw it).
    const isPlan = p.kind === "plan";
    const before = isPlan || p.kind === "upgrade" ? await agencyRow(client, p.agency_id) : null;
    const was = before ? effectivePlan(before, now) : null;
    if (await isClosed(client, p.agency_id)) return { error: "account_closed", payment: p };
    if (p.kind === "upgrade" && !upgradeStillGood(before, p, now)) return { error: "upgrade_stale", payment: p };
    if (isPlan && planChangeError(before, was, p.plan, p.months, now)) return { error: "not_allowed", payment: p };
    // Extra seats the renewal paid for stay, also when the period ended before it was confirmed.
    const paidSeats = Math.trunc(Number(p.detail?.extraSeats?.seats) || 0);
    // A waiting upgrade is confirmed before a renewal: they are handled in order.
    if (isPlan && was.source === "paid" && (await upgradeWaiting(client, p.agency_id))) return { error: "upgrade_first", payment: p };
    const over = before ? await seatsOver(client, before, was, p.plan, paidSeats) : null;
    if (over) return { ...over, payment: p };
    if (p.kind === "plan" && p.detail?.locked && !lockOf(before, now)) return { error: "lock_gone" };
    const undo = await snapshot(client, p.agency_id);
    const { rows: done } = await client.query("UPDATE payments SET status = 'confirmed', confirmed_at = $2, received_egp = $3 WHERE id = $1 RETURNING *", [id, now.toISOString(), got ? Number(got) : null]);
    if (isPlan || p.kind === "upgrade") await keepTerms(client, id, p.plan);
    let agency;
    let referral = null;
    let restored = null;
    if (isPlan) {
      referral = await Referrals.onPlanPayment(client, p.agency_id, { now });
      // The new period starts at the old paid_until when paid inside grace (grace days are not free days, but only the plan's own ones
      // are charged: days the platform owner added, or that the payment waited, are not), and from the later of now and the current
      // end otherwise (a payment while the plan still runs is queued after it; after read-only it starts today).
      const oldEnd = before.paid_until ? new Date(before.paid_until) : null;
      // Days left of a running trial are kept: the paid period starts when the trial would have ended.
      const trialLeft = was.source === "trial" && before.trial_ends_at ? new Date(before.trial_ends_at).getTime() : 0;
      const start = was.source === "grace" && oldEnd ? new Date(Math.max(oldEnd.getTime(), now.getTime() - LADDER[was.kind].grace * DAY)) : new Date(Math.max(oldEnd ? oldEnd.getTime() : 0, trialLeft, now.getTime()));
      // A smaller plan paid while the current one runs starts with its period, not now.
      const later = was.source === "paid" && Plans.tierOf(p.plan) < Plans.tierOf(planIdOf(before, now));
      const queuedFrom = later && before.next_plan === p.plan && new Date(before.next_plan_from) > now ? new Date(before.next_plan_from) : null;
      // The price lock: a payment that was priced from the lock uses it up; a fresh 12-month payment locks today's prices for 12
      // months (24 for a Founding Partner's first 12-month payment: its first renewal cycle is covered too).
      let lock = { sql: "", args: [] };
      if (before.price_lock_manual && before.lock_until && new Date(before.lock_until) > now) {
        // The owner's 12 month lock stays for every payment until it runs out. A year bought meanwhile is kept for after it.
        if (p.months === 12) {
          const { rows: prior } = await client.query("SELECT count(*)::int AS n FROM payments WHERE agency_id = $1 AND kind = 'plan' AND status = 'confirmed' AND NOT gift AND months = 12 AND id <> $2", [p.agency_id, p.id]);
          const lockMonths = before.founding_partner && prior[0].n === 0 ? 24 : 12;
          lock = { sql: ", lock_before = jsonb_build_object('prices', $6::jsonb, 'until', $3::timestamptz + make_interval(months => $7))", args: [JSON.stringify(priceSnapshot(before)), lockMonths] };
        }
      } else if (p.detail?.locked) {
        lock = { sql: ", locked_prices = NULL, lock_until = NULL, lock_before = NULL, price_lock_manual = false", args: [] };
      } else if (p.months === 12) {
        const { rows: prior } = await client.query("SELECT count(*)::int AS n FROM payments WHERE agency_id = $1 AND kind = 'plan' AND status = 'confirmed' AND NOT gift AND months = 12 AND id <> $2", [p.agency_id, p.id]);
        const lockMonths = before.founding_partner && prior[0].n === 0 ? 24 : 12;
        lock = { sql: `, price_lock_manual = false, lock_before = NULL, locked_prices = $6::jsonb, lock_until = GREATEST($3::timestamptz + make_interval(months => $7), $3::timestamptz + make_interval(months => $4, days => ${Math.max(0, Math.trunc(referral.days || 0))}))`, args: [JSON.stringify(priceSnapshot(before)), lockMonths] };
      }
      const { rows: a } = await client.query(
        `UPDATE agencies SET plan = ${later ? "plan" : "$2"}, next_plan = ${later ? "$2" : "NULL"}, next_plan_from = ${queuedFrom ? "next_plan_from" : later ? "$3::timestamptz" : "NULL"}, pilot = false, grace_extra_until = NULL,
                paid_until = $3::timestamptz + make_interval(months => $4, days => ${Math.max(0, Math.trunc(referral.days || 0))}),
                web_paid_until = $3::timestamptz + make_interval(months => $4, days => ${Math.max(0, Math.trunc(referral.days || 0))}),
                extra_seats = CASE WHEN $5::boolean THEN ${paidSeats} ELSE extra_seats END${lock.sql},
                updated_at = NOW()
          WHERE id = $1 RETURNING id, name, plan, paid_until, trial_ends_at, pilot, approval, extra_seats`,
        [p.agency_id, p.plan, start.toISOString(), p.months + referral.bonus, was.source !== "paid", ...lock.args]
      );
      agency = a[0];
      const { rows: dated } = await client.query("UPDATE payments SET period_start = $2, period_end = $3 WHERE id = $1 RETURNING *", [id, start.toISOString(), new Date(agency.paid_until).toISOString()]);
      done[0] = dated[0];
      if (LAPSED.includes(was.source)) restored = { from: was.source };
    } else if (p.kind === "upgrade") {
      // Reset extra seats if the new tier already covers the active team.
      const { rows: seatRows } = await client.query("SELECT count(*)::int AS n FROM brokers WHERE agency_id = $1 AND is_active", [p.agency_id]);
      const neededExtra = Math.max(0, seatRows[0].n - (Plans.planById(p.plan)?.seats || 0));
      const nextExtra = Math.min(Number(before.extra_seats || 0), neededExtra);
      const { rows: a } = await client.query(
        "UPDATE agencies SET plan = $2, next_plan = NULL, next_plan_from = NULL, extra_seats = $3, updated_at = NOW() WHERE id = $1 RETURNING id, name, plan, paid_until, trial_ends_at, pilot, approval, extra_seats",
        [p.agency_id, p.plan, nextExtra]
      );
      agency = a[0];
    } else {
      agency = await agencyRow(client, p.agency_id);
    }
    await keepUndo(client, done[0].id, p.agency_id, undo);
    return { ok: true, payment: done[0], agency, referral, restored };
  });
  if (out.ok) {
    forgetPlanState(out.payment.agency_id);
    if (out.referral?.referrer) forgetPlanState(out.referral.referrer.id);
    Referrals.flagRepeat(pool, out.referral?.flag);
    logBilling("billing.payment_confirmed", { agencyId: out.payment.agency_id, kind: out.payment.kind, plan: out.payment.plan, months: out.payment.months, amount: out.payment.amount_egp, paymentId: out.payment.id });
  }
  return out;
}

async function cancelPayment(db, id) {
  const { rows } = await db.query("UPDATE payments SET status = 'cancelled' WHERE id = $1 AND status = 'pending' RETURNING *", [id]);
  if (rows[0]) forgetPlanState(rows[0].agency_id);
  return rows[0] ? { ok: true, payment: rows[0] } : { error: "not_pending" };
}

// A request nobody answered or reported a transfer for is closed after 7 days; the owner can reopen it if the money turns up.
const PAYMENT_VALID_MS = 7 * DAY;
async function expirePayments(db, { agencyId = null, now = new Date() } = {}) {
  const { rows } = await db.query(
    `UPDATE payments SET status = 'cancelled', cancel_reason = 'expired'
      WHERE kind IN ('plan', 'credit_bundle') AND status = 'pending' AND proof_at IS NULL AND created_at < $1 AND ($2::uuid IS NULL OR agency_id = $2::uuid) RETURNING agency_id`,
    [new Date(now.getTime() - PAYMENT_VALID_MS).toISOString(), agencyId]
  );
  for (const r of rows) forgetPlanState(r.agency_id);
  return rows.length;
}

/** The waiting payment of the manager's own agency that they may act on, or { error }. */
async function ownPending(db, manager, id, { forUpdate = false } = {}) {
  if (!isManager(manager)) return { error: "forbidden" };
  const { rows } = await db.query(
    `SELECT * FROM payments WHERE id = $1 AND agency_id = $2 AND status = 'pending'${forUpdate ? " FOR UPDATE" : ""}`,
    [Number(id) || 0, manager.agency_id]
  );
  const p = rows[0];
  if (!p) return { error: "not_pending" };
  const agency = await agencyRow(db, manager.agency_id);
  if (!isAgencyOwner(manager) && !(p.kind === "credit_bundle" ? agency.manager_can_buy_credits : agency.manager_can_renew_plan)) return { error: "owner_only" };
  return { ok: true, payment: p, agency };
}

/** "I've transferred": the bank or InstaPay reference and/or a screenshot. { ok, payment, agency } or { error }: forbidden, owner_only, not_pending, proof_type, proof_missing. */
async function submitProof(pool, manager, id, { reference = "", file = null } = {}) {
  const ref = String(reference || "").trim().slice(0, 60);
  let image = null;
  if (file) {
    const mime = file.buffer?.length ? imageType(file.buffer) : null;
    if (!mime) return { error: "proof_type" };
    image = { mime, buffer: file.buffer };
    if (image.buffer.length > 200 * 1024) {
      try {
        const buffer = await require("sharp")(image.buffer)
          .rotate()
          .resize(1280, 1280, { fit: "inside", withoutEnlargement: true })
          .webp({ quality: 78 })
          .toBuffer();
        image = { mime: "image/webp", buffer };
      } catch {
        // Keep the verified original buffer if Sharp cannot decode an unusual valid header.
      }
    }
  }
  if (!ref && !image) return { error: "proof_missing" };
  return withTransaction(pool, async (client) => {
    const own = await ownPending(client, manager, id, { forUpdate: true });
    if (own.error) return own;
    const { rows } = await client.query("UPDATE payments SET proof_ref = COALESCE(NULLIF($2, ''), proof_ref), proof_at = now() WHERE id = $1 AND status = 'pending' RETURNING *", [own.payment.id, ref]);
    if (!rows[0]) return { error: "not_pending" };
    if (image) {
      await client.query(
        "INSERT INTO payment_proofs (payment_id, mime, bytes) VALUES ($1, $2, $3) ON CONFLICT (payment_id) DO UPDATE SET mime = EXCLUDED.mime, bytes = EXCLUDED.bytes",
        [own.payment.id, image.mime, image.buffer]
      );
    }
    logBilling("billing.proof_uploaded", { agencyId: manager.agency_id, role: manager.role, kind: own.payment.kind, paymentId: own.payment.id, hasImage: Boolean(image), hasRef: Boolean(ref) });
    return { ok: true, payment: rows[0], agency: own.agency };
  });
}

/** The payer takes a pending request back (also allowed after reporting a transfer; caller notifies the owner if proof was sent). */
async function cancelOwn(db, manager, id) {
  const own = await ownPending(db, manager, id);
  if (own.error) return own;
  const { rows } = await db.query("UPDATE payments SET status = 'cancelled', cancel_reason = 'payer' WHERE id = $1 AND status = 'pending' RETURNING *", [own.payment.id]);
  if (!rows[0]) return { error: "not_pending" };
  forgetPlanState(manager.agency_id);
  logBilling("billing.request_cancelled", { agencyId: manager.agency_id, role: manager.role, kind: rows[0].kind, paymentId: rows[0].id, hadProof: Boolean(rows[0].proof_at) });
  return { ok: true, payment: rows[0], hadProof: Boolean(rows[0].proof_at), agency: own.agency };
}

/** The platform owner refuses a transfer report, with the reason the payer is told. */
async function rejectPayment(db, id, reason) {
  const why = String(reason || "").trim().slice(0, 200);
  if (!why) return { error: "reason_missing" };
  const { rows } = await db.query("UPDATE payments SET status = 'cancelled', cancel_reason = 'rejected', reject_reason = $2 WHERE id = $1 AND status = 'pending' RETURNING *", [id, why]);
  if (rows[0]) {
    forgetPlanState(rows[0].agency_id);
    logBilling("billing.payment_rejected", { agencyId: rows[0].agency_id, kind: rows[0].kind, paymentId: rows[0].id });
  }
  return rows[0] ? { ok: true, payment: rows[0] } : { error: "not_pending" };
}

/** A late transfer: the owner puts an expired request back in the queue. */
async function reopenPayment(pool, id, { now = new Date() } = {}) {
  const pid = /^\d{1,12}$/.test(String(id ?? "").trim()) ? Number(String(id).trim()) : null;
  if (!pid) return { error: "not_expired" };
  const { rows: meta } = await pool.query("SELECT agency_id FROM payments WHERE id = $1", [pid]);
  if (!meta[0]) return { error: "not_expired" };
  const out = await withTransaction(pool, async (client) => {
    await client.query("SELECT 1 FROM agencies WHERE id = $1 FOR UPDATE", [meta[0].agency_id]);
    const { rows: cur } = await client.query("SELECT * FROM payments WHERE id = $1 AND agency_id = $2 FOR UPDATE", [pid, meta[0].agency_id]);
    const p = cur[0];
    if (!p || p.status !== "cancelled" || p.cancel_reason !== "expired") return { error: "not_expired" };
    if (await isClosed(client, p.agency_id)) return { error: "account_closed" };
    if (p.detail?.locked) {
      const { rows: used } = await client.query(
        `SELECT 1 FROM agencies a WHERE a.id = $1 AND (a.locked_prices IS NULL OR a.lock_until <= $2)
            AND NOT COALESCE(a.price_lock_manual AND (a.lock_before->>'until')::timestamptz > $2::timestamptz, false)`,
        [p.agency_id, now.toISOString()]
      );
      if (used.length) return { error: "lock_gone" };
    }
    if (p.kind === "plan") {
      const { rows: planWaiting } = await client.query("SELECT 1 FROM payments WHERE agency_id = $1 AND kind = 'plan' AND status = 'pending' LIMIT 1", [p.agency_id]);
      if (planWaiting.length) return { error: "plan_pending" };
    }
    const { rows } = await client.query("UPDATE payments SET status = 'pending', cancel_reason = NULL, created_at = $2 WHERE id = $1 AND status = 'cancelled' AND cancel_reason = 'expired' RETURNING *", [pid, now.toISOString()]);
    return rows[0] ? { ok: true, payment: rows[0] } : { error: "not_expired" };
  });
  if (out.ok) forgetPlanState(out.payment.agency_id);
  return out;
}

/** The screenshot sent with a payment: { mime, bytes } or null. */
async function proofOf(db, id) {
  const { rows } = await db.query("SELECT mime, bytes FROM payment_proofs WHERE payment_id = $1", [id]);
  return rows[0] || null;
}

/** Requests that ran out in the last 60 days, for the owner to reopen. */
async function expiredPayments(db, { now = new Date() } = {}) {
  const { rows } = await db.query(
    `SELECT p.*, a.name AS agency_name FROM payments p JOIN agencies a ON a.id = p.agency_id
      WHERE p.status = 'cancelled' AND p.cancel_reason = 'expired' AND NOT a.is_test AND p.created_at >= $1 ORDER BY p.created_at DESC LIMIT 20`,
    [new Date(now.getTime() - 60 * DAY).toISOString()]
  );
  return rows;
}

// Days before the end of the period when managers and the owner are reminded: the trial (day 11 and day 13 of 14),
// a monthly plan, and a plan paid for 6 or 12 months (last confirmed plan payment of 6+ months).
const REMINDER_DAYS = { trial: [3, 1], monthly: [7, 3, 1], long: [30, 14, 7, 3, 1] };

/**
 * The reminder due for a period that ends in `remainingMs`: the tightest day count (3, 7, 30, ...) still ahead, so a job
 * that runs late sends one notice, not all of them. { days } or null when none is due yet (or the period already ended).
 */
function reminderDue(kind, remainingMs) {
  if (!(remainingMs > 0)) return null;
  const left = remainingMs / DAY;
  const days = [...REMINDER_DAYS[kind]].sort((a, b) => a - b).find((d) => left <= d);
  return days ? { days } : null;
}

/** Agencies whose trial or paid period ends within `days` (for the reminder job), with last_months: months of the last confirmed plan payment. */
async function endingSoon(db, { now = new Date(), days = 30 } = {}) {
  const until = new Date(now.getTime() + days * DAY).toISOString();
  const { rows } = await db.query(
    `SELECT a.id, a.name, a.plan, a.paid_until, a.trial_ends_at, a.pilot, a.approval,
            a.store_auto_renew, a.store_status, a.store_expires_at,
            (SELECT p.months FROM payments p WHERE p.agency_id = a.id AND p.kind = 'plan' AND p.status = 'confirmed' AND NOT p.gift
              ORDER BY (p.detail->>'extended' IS NOT NULL AND p.months < 6), p.confirmed_at DESC NULLS LAST LIMIT 1) AS last_months
       FROM agencies a
      WHERE NOT a.pilot AND a.approval = 'approved'
        AND ((a.paid_until > $1 AND a.paid_until <= $2) OR ((a.paid_until IS NULL OR a.paid_until <= $1) AND a.trial_ends_at > $1 AND a.trial_ends_at <= $2))`,
    [now.toISOString(), until]
  );
  return rows;
}

/** Agencies on a trial, or whose trial ended in the last 30 days without paying (for the owner's "extend" buttons; test agencies left out). */
async function trialAgencies(db, { now = new Date() } = {}) {
  const { rows } = await db.query(
    `SELECT id, name, trial_ends_at FROM agencies
      WHERE NOT pilot AND NOT is_test AND approval = 'approved' AND trial_ends_at IS NOT NULL AND trial_ends_at > $1::timestamptz - interval '30 days'
        AND (paid_until IS NULL OR paid_until <= $1)
      ORDER BY trial_ends_at`,
    [now.toISOString()]
  );
  return rows;
}

const EXTEND_DAYS = [7, 14];

/** The owner extends an agency's trial by 7 or 14 days from the later of now and its current end. */
async function extendTrial(db, agencyId, days, { now = new Date() } = {}) {
  if (!EXTEND_DAYS.includes(Number(days))) return { error: "days" };
  const { rows } = await db.query(
    `UPDATE agencies SET trial_ends_at = GREATEST(COALESCE(trial_ends_at, $2::timestamptz), $2::timestamptz) + make_interval(days => $3), updated_at = NOW()
      WHERE id = $1 AND NOT pilot AND approval = 'approved' RETURNING id, name, trial_ends_at`,
    [agencyId, now.toISOString(), Number(days)]
  );
  if (rows[0]) forgetPlanState(agencyId);
  return rows[0] ? { ok: true, agency: rows[0] } : { error: "not_found" };
}

/**
 * The owner extends an agency's grace by 3 or 7 days from the later of now and its current grace end (a paid agency whose
 * period ended and that is still within its read-only or blocked phase goes back to full access for those days).
 * Stored as grace_extra_until; cleared when the agency pays.
 */
async function extendGrace(db, agencyId, days, { now = new Date() } = {}) {
  if (!GRACE_EXTEND_DAYS.includes(Number(days))) return { error: "days" };
  const agency = await agencyRow(db, agencyId);
  if (!agency || agency.pilot || agency.approval !== "approved") return { error: "not_found" };
  const l = ladderOf(agency, now);
  // Only a paid period can have grace (a trial has none: extend the trial instead).
  if (!l || l.kind === "trial") return { error: "not_lapsed" };
  const from = new Date(Math.max(now.getTime(), l.graceEnd.getTime()));
  const until = new Date(from.getTime() + Number(days) * DAY);
  await db.query("UPDATE agencies SET grace_extra_until = $2, updated_at = NOW() WHERE id = $1", [agencyId, until.toISOString()]);
  forgetPlanState(agencyId);
  return { ok: true, agency: { id: agency.id, name: agency.name, grace_extra_until: until } };
}

/** Paid agencies whose period ended and that are still on the ladder (for the owner's "extend grace" buttons). */
async function lapsedAgencies(db, { now = new Date() } = {}) {
  const { rows } = await db.query(
    `SELECT id FROM agencies WHERE NOT pilot AND NOT is_test AND approval = 'approved' AND paid_until IS NOT NULL AND paid_until <= $1 AND paid_until > $1::timestamptz - interval '60 days'`,
    [now.toISOString()]
  );
  const out = [];
  for (const a of await agencyRows(db, rows.map((r) => r.id))) {
    const l = ladderOf(a, now);
    if (l && l.kind !== "trial") out.push({ id: a.id, name: a.name, phase: l.phase, end: l.end, graceEnd: l.graceEnd, readonlyEnd: l.readonlyEnd });
  }
  return out;
}

// What the owner, managers (and some brokers) are told along the ladder, as offsets from the phase boundaries. Each notice has an id
// (the dedupe key part). Monthly and 6/12 month plans: grace starts at the period end (T0), the day before read-only, read-only starts,
// 3 days before blocked, the last day, blocked. A trial has no grace: the day after it ended (read-only notice), 3 days before blocked,
// the last day, blocked. Brokers hear only when read-only starts, when blocked starts and when access is restored.
function ladderNotices(l) {
  const at = (d, ms = 0) => new Date(d.getTime() + ms);
  if (l.kind === "trial") {
    return [
      { id: "ro_notice", at: at(l.end, DAY), brokers: false },
      { id: "block_3", at: at(l.readonlyEnd, -3 * DAY), brokers: false },
      { id: "block_1", at: at(l.readonlyEnd, -DAY), brokers: false },
      { id: "blocked", at: l.readonlyEnd, brokers: true }
    ];
  }
  return [
    { id: "grace", at: l.end, brokers: false },
    { id: "ro_eve", at: at(l.graceEnd, -DAY), brokers: false },
    { id: "ro_start", at: l.graceEnd, brokers: true },
    { id: "block_3", at: at(l.readonlyEnd, -3 * DAY), brokers: false },
    { id: "block_1", at: at(l.readonlyEnd, -DAY), brokers: false },
    { id: "blocked", at: l.readonlyEnd, brokers: true }
  ];
}

/**
 * The one notice due now for an agency that is past its period end: the tightest (latest) notice whose time has come, so a job that
 * ran late sends one notice and not the whole backlog. { notice, ladder } or null (nothing due, or the agency is not on the ladder).
 */
function ladderNoticeDue(agency, now = new Date()) {
  const l = ladderOf(agency, now);
  if (!l) return null;
  const t = new Date(now - l.pauseMs); // the ladder's own clock (held while a plan payment is pending)
  const due = ladderNotices(l).filter((n) => n.at <= t);
  const notice = due[due.length - 1];
  return notice ? { notice, ladder: l } : null;
}

/** Agencies past their period end (up to 60 days) with what the ladder needs, for the notice job. */
async function lapsedForNotices(db, { now = new Date() } = {}) {
  const { rows } = await db.query(
    `SELECT a.id FROM agencies a
      WHERE NOT a.pilot AND a.approval = 'approved'
        AND ((a.paid_until IS NOT NULL AND a.paid_until <= $1 AND a.paid_until > $1::timestamptz - interval '60 days')
          OR (a.trial_ends_at IS NOT NULL AND a.trial_ends_at <= $1 AND a.trial_ends_at > $1::timestamptz - interval '60 days'))`,
    [now.toISOString()]
  );
  if (!rows.length) return [];
  return agencyRows(db, rows.map((r) => r.id));
}

module.exports = { voidPayment, undoable, CLOSED_SQL,
  GRACE_EXTEND_DAYS,
  LADDER,
  LAPSED,
  PENDING_HOLD_MS,
  ladderOf,
  ladderNotices,
  ladderNoticeDue,
  lapsedForNotices,
  lapsedAgencies,
  extendGrace,
  graceAiPct,
  creditCycleStart,
  creditState,
  agencyRow,
  EXTEND_DAYS,
  trialAgencies,
  extendTrial,
  MONTHS,
  MAX_PENDING,
  effectivePlan,
  allowance,
  checkAllowance,
  reserveAgencyCredits,
  seatAvailable,
  planLimits,
  unitCapacity,
  unitStatus, agenciesNearCap,
  unitLevel,
  UNIT_HINT_LEVELS,
  getSetting,
  setSetting,
  paymentChannels,
  billingNotifyChannels,
  payTo,
  savePayTo,
  priceOf,
  priceAt,
  renewalPrice,
  plansFor,
  isClosed,
  cancelPending,
  extendPaid,
  planChangeError,
  applyPlanChanges,
  setPriceLock,
  priceChange,
  renewalsDue,
  planIdOf,
  expirePayments,
  submitProof,
  cancelOwn,
  rejectPayment,
  reopenPayment,
  proofOf,
  expiredPayments,
  quoteUpgrade,
  upgradeQuotes,
  addExtraSeats,
  requestPayment,
  expireUpgrades,
  updateBillingPermissions,
  paymentsOf,
  publicAllowance,
  publicPayment,
  storeEligible,
  isStoreManaged,
  keepTerms,
  pendingPayments,
  confirmPayment,
  cancelPayment,
  endingSoon,
  reminderDue,
  REMINDER_DAYS
};
