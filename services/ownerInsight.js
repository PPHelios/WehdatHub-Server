// services/ownerInsight.js — Every agency as the platform owner reads it: use, value, health and why, the list filters, and one
// agency in depth. The rules (judge, FILTERS) are pure; rows() runs a fixed number of queries however many agencies there are.
"use strict";
const Plans = require("../domain/plans");

const OwnerAgencies = require("./ownerAgencies");
const Overview = require("./ownerOverview");
const Problems = require("./ownerProblems");
const Billing = require("./billing");
const Credits = require("./credits");
const { activitySql, lastUseSql, usdToEgp } = require("./adminBoard");
const { ownerIds } = require("./dashboards");
const Stages = require("../domain/leadStages");
const { normalizeAr } = require("../lib/text");
const UsageLog = require("../lib/usageLog");

const DAY = 24 * 3600 * 1000;
const LIMITS = Object.freeze({ quietDays: 7, quietAgeDays: 14, quietTrialAgeDays: 3, trialEndingDays: 3, planEndingDays: 7, lapsedDays: 14, dropFrom: 10, errors: 5, newDays: 3, newListDays: 30 });
const RISK = ["quiet", "trial_ending", "plan_ending", "lapsed"];
const NOT_IGNORED = "NOT EXISTS (SELECT 1 FROM error_states s WHERE s.fingerprint = e.fingerprint AND s.state = 'ignored')";

const ms = (d) => (d ? new Date(d).getTime() : null);
const iso = (d) => (d ? new Date(d).toISOString() : null);

/** paid | pilot | trial | free (never paid, or its period ended). The owner's 14-day guided pilot is a pilot. */
function sourceOf(a) {
  const s = a.effective.source;
  if (s === "paid") return a.guided_pilot ? "pilot" : "paid";
  return s === "trial" || s === "pilot" ? s : "free";
}

/**
 * Health and its reasons for one agency: `a` is a services/ownerAgencies.js list row, `use` is { lastSeen, week, prevWeek, errors }.
 * risk = quiet, ending with nothing pending, or ended; watch = use halved or many errors; new = under 3 days; none = not judged.
 */
function judge(a, use, now = new Date()) {
  const t = now.getTime();
  const age = (t - ms(a.signed_up_at || a.created_at)) / DAY;
  const eff = a.effective;
  const source = sourceOf(a);
  const ended = Billing.LAPSED.includes(eff.source) && (eff.source === "grace" || t - ms(eff.end) <= LIMITS.lapsedDays * DAY);
  if (a.approval !== "approved" || a.is_test || a.suspended_at || a.closed) return { health: "none", reasons: [] };
  if (source === "free" && !ended) return { health: age < LIMITS.newDays ? "new" : "none", reasons: [] };
  const reasons = [];
  const idle = use.lastSeen ? Math.floor((t - ms(use.lastSeen)) / DAY) : null;
  if ((idle === null || idle >= LIMITS.quietDays) && age >= (source === "trial" ? LIMITS.quietTrialAgeDays : LIMITS.quietAgeDays)) reasons.push({ id: "quiet", days: idle });
  const left = eff.until ? Math.ceil((ms(eff.until) - t) / DAY) : null;
  if (source === "trial" && left <= LIMITS.trialEndingDays && !a.pending_plan_at) reasons.push({ id: "trial_ending", days: Math.max(0, left) });
  if (eff.source === "paid" && left <= LIMITS.planEndingDays && !a.pending_plan_at) reasons.push({ id: "plan_ending", days: Math.max(0, left) });
  if (ended) reasons.push({ id: "lapsed", days: Math.floor((t - ms(eff.end)) / DAY), was: eff.kind === "trial" || a.guided_pilot ? "trial" : "paid" });
  if (use.prevWeek >= LIMITS.dropFrom && use.week <= use.prevWeek / 2) reasons.push({ id: "usage_drop", week: use.week, prevWeek: use.prevWeek });
  if (use.errors >= LIMITS.errors) reasons.push({ id: "errors", n: use.errors });
  const health = reasons.some((r) => RISK.includes(r.id)) ? "risk" : reasons.length ? "watch" : age < LIMITS.newDays ? "new" : "good";
  return { health, reasons };
}

/** Which rows each filter keeps. Test agencies are only in "all" and "test". */
const FILTERS = {
  all: () => true,
  paying: (r) => r.monthlyEgp > 0,
  trial: (r) => r.source === "trial",
  ending: (r) => r.isEnding,
  low_credits: (r) => r.lowCredits,
  risk: (r) => r.health === "risk",
  quiet: (r) => r.reasons.some((x) => x.id === "quiet"),
  new: (r) => r.isNew,
  lost: (r) => r.lost,
  lapsed: (r) => r.lapsed,
  test: (r) => r.isTest,
  suspended: (r) => r.suspended,
  people_errors: (r) => r.peopleErrors > 0,
  active: (r) => r.activeWeek > 0
};
const keeps = (id, r) => (id === "all" || id === "test" || !r.isTest) && FILTERS[id](r);

/** The JSON of a row (the working fields stay here). */
const publicRow = ({ approval, isEnding, lowCredits, isNew, lost, lapsed, peopleErrors, errors, week, prevWeek, record, ...r }) => r; // eslint-disable-line no-unused-vars

/** Every approved or waiting agency with its use, value and health. Working fields: approval, isNew, lost, peopleErrors, errors, week, prevWeek, record (the list row). */
async function rows(pool, { now = new Date() } = {}) {
  const today = Stages.cairoDayAt(now, 0, 0).getTime();
  const back = (days) => new Date(now.getTime() - days * DAY).toISOString();
  const owners = ownerIds();
  const byId = async (sql, args) => new Map((await pool.query(sql, args)).rows.map((r) => [r.agency_id, r]));
  const [list, active, last, acts, errs] = await Promise.all([
    OwnerAgencies.list(pool, { now }),
    byId(`SELECT agency_id, count(DISTINCT broker_id)::int AS people FROM (${activitySql({ test: true })}) x WHERE created_at <= $3 GROUP BY agency_id`, [new Date(today - 6 * DAY).toISOString(), owners, now.toISOString()]),
    byId(`SELECT a.id AS agency_id, ${lastUseSql("a.id", "$1")} AS at FROM agencies a`, [owners]),
    byId(
      `SELECT agency_id, count(*) FILTER (WHERE created_at >= $2)::int AS week, count(*) FILTER (WHERE created_at < $2)::int AS prev FROM usage_events
        WHERE event LIKE 'did\\_%' AND created_at >= $1 AND created_at <= $3 AND NOT (broker_id = ANY($4::uuid[])) GROUP BY agency_id`,
      [back(14), back(7), now.toISOString(), owners]
    ),
    byId(
      `SELECT e.agency_id, count(*)::int AS n, count(DISTINCT e.broker_id) FILTER (WHERE NOT (e.broker_id = ANY($2::uuid[])))::int AS people FROM error_events e
        WHERE e.kind = 'error' AND e.created_at >= $1 AND e.agency_id IS NOT NULL AND ${NOT_IGNORED} GROUP BY e.agency_id`,
      [back(7), owners]
    )
  ]);
  return list.map((a) => {
    const lastSeen = last.get(a.id)?.at || null;
    const use = { lastSeen, week: acts.get(a.id)?.week || 0, prevWeek: acts.get(a.id)?.prev || 0, errors: errs.get(a.id)?.n || 0 };
    const source = sourceOf(a);
    const { id: plan } = a.effective.plan; // shown, not a tier test
    return {
      id: a.id, name: a.name, plan, source, until: iso(a.effective.until), monthlyEgp: Overview.agencyValue(a) || 0,
      brokers: a.brokers, activeWeek: active.get(a.id)?.people || 0, units: a.units, leads30: a.leads30, lastSeen: iso(lastSeen), ...judge(a, use, now),
      canExtend: Plans.tierOf(a.plan) >= 0, nextPlan: a.next_plan || null, nextPlanFrom: a.next_plan ? iso(a.next_plan_from) : null,
      isTest: a.is_test, suspended: Boolean(a.suspended_at), signupSource: a.signup_source || null,
      approval: a.approval, isEnding: source === "trial" && ms(a.effective.until) - now.getTime() <= LIMITS.trialEndingDays * DAY, isNew: now.getTime() - ms(a.signed_up_at || a.created_at) < LIMITS.newListDays * DAY,
      lost: source === "free" && (Number(a.last_months) > 0 || (Boolean(a.paid_until) && !a.guided_pilot)),
      // Paid and past the end: in grace, read-only or blocked (what "lapsed" counts on the home card).
      lapsed: Billing.LAPSED.includes(a.effective.source) && Boolean(a.paid_until),
      peopleErrors: errs.get(a.id)?.people || 0, errors: use.errors, week: use.week, prevWeek: use.prevWeek, record: a
    };
  });
}

const RANK = { risk: 0, watch: 1 };
/** The Agencies list: { items, counts }: agencies at risk first, then by name. `data` = rows() when the caller already has them. */
async function list(pool, { filter = "all", q = "", now = new Date(), data = null } = {}) {
  const all = (data || (await rows(pool, { now }))).filter((r) => r.approval === "approved");
  const id = Object.hasOwn(FILTERS, filter) ? filter : "all";
  // Credit use is several reads per agency, so it is read (and counted) only when this filter is the one opened.
  if (id === "low_credits") {
    const low = new Set((await Credits.nearLimit(pool, { now })).map((a) => a.id));
    for (const r of all) r.lowCredits = low.has(r.id);
  }
  const word = normalizeAr(String(q || "")).toLowerCase().trim();
  // The search also finds an agency by one of its people: their name or phone number.
  const digits = String(q || "").replace(/\D/g, "").replace(/^0/, "");
  const byPerson = new Set(!word ? [] : (await pool.query("SELECT DISTINCT agency_id FROM brokers WHERE name ILIKE $1 OR ($2 <> '' AND phone_normalized LIKE '%' || $2 || '%')", [`%${String(q).trim().replace(/[\\%_]/g, "\\$&")}%`, digits.length >= 6 ? digits : ""])).rows.map((r) => r.agency_id));
  const items = all
    .filter((r) => keeps(id, r) && (!word || normalizeAr(r.name).toLowerCase().includes(word) || byPerson.has(r.id)))
    .sort((a, b) => (RANK[a.health] ?? 2) - (RANK[b.health] ?? 2) || a.name.localeCompare(b.name))
    .map(publicRow);
  return { items, counts: Object.fromEntries(Object.keys(FILTERS).filter((f) => f !== "low_credits" || id === f).map((f) => [f, all.filter((r) => keeps(f, r)).length])) };
}

const paymentRow = (p) => ({ id: String(p.id), kind: p.kind, plan: p.plan || null, months: p.months, amountEgp: Number(p.received_egp ?? p.amount_egp), status: p.status, gift: Boolean(p.gift), at: iso(p.confirmed_at || p.created_at), proofRef: p.proof_ref || null, reported: Boolean(p.proof_at) });

/** One agency in depth (the agency page): its row plus people, main actions, 14 days, open errors, money and who to call. null when unknown. */
async function insight(pool, agencyId, { now = new Date() } = {}) {
  const row = (await rows(pool, { now })).find((r) => r.id === agencyId);
  if (!row) return null;
  const back = (days) => new Date(now.getTime() - days * DAY).toISOString();
  const owners = ownerIds();
  const q = async (sql, args) => (await pool.query(sql, args)).rows;
  const from14 = Stages.cairoDayAt(now, -13, 0);
  const [people, acts, days, errors, [money], payments, pending, contacts, undo] = await Promise.all([
    q(`SELECT b.id, b.name, b.role, ${lastUseSql("b.id", "$2", "broker_id")} AS last_active FROM brokers b WHERE b.agency_id = $1 AND b.is_active ORDER BY b.role, b.name`, [agencyId, owners]),
    q("SELECT event, count(*) FILTER (WHERE created_at >= $3)::int AS week, count(*) FILTER (WHERE created_at < $3)::int AS prev FROM usage_events WHERE agency_id = $1 AND event LIKE 'did\\_%' AND created_at >= $2 AND NOT (broker_id = ANY($4::uuid[])) GROUP BY event", [agencyId, back(14), back(7), owners]),
    q("SELECT to_char(created_at AT TIME ZONE 'Africa/Cairo', 'YYYY-MM-DD') AS day, count(*)::int AS n FROM usage_events WHERE agency_id = $1 AND event LIKE 'did\\_%' AND created_at >= $2 AND NOT (broker_id = ANY($3::uuid[])) GROUP BY 1", [agencyId, from14.toISOString(), owners]),
    Problems.list(pool, { kind: "error", agencyId, limit: 10, now }),
    q(`SELECT (SELECT coalesce(sum(estimated_cost_usd), 0)::float FROM operation_logs WHERE agency_id = $1 AND created_at >= $2 AND model_used IS NOT NULL) AS ai_usd,
              (SELECT coalesce(sum(COALESCE(received_egp, amount_egp)), 0)::int FROM payments WHERE agency_id = $1 AND status = 'confirmed' AND confirmed_at >= $2) AS paid30,
              (SELECT coalesce(sum(COALESCE(received_egp, amount_egp)), 0)::int FROM payments WHERE agency_id = $1 AND status = 'confirmed') AS paid_all`, [agencyId, back(30)]),
    Billing.paymentsOf(pool, agencyId, { limit: 10 }),
    q("SELECT * FROM payments WHERE agency_id = $1 AND status = 'pending' ORDER BY created_at", [agencyId]),
    q("SELECT name, phone_normalized FROM brokers WHERE agency_id = $1 AND role = 'owner' AND phone_normalized <> '' ORDER BY is_active DESC, created_at LIMIT 1", [agencyId]),
    Billing.undoable(pool, agencyId)
  ]);
  const actBy = new Map(acts.map((r) => [r.event, r]));
  const dayBy = new Map(days.map((r) => [r.day, r.n]));
  return {
    ...publicRow(row),
    undoId: undo ? String(undo.id) : null,
    leaveReason: row.record.leave_reason || null,
    founding: Boolean(row.record.founding_partner),
    priceLocked: Boolean(row.record.price_lock_manual && new Date(row.record.lock_until) > now),
    people: people.map((p) => ({ id: p.id, name: p.name, role: p.role, lastActive: iso(p.last_active) })),
    actions: UsageLog.KEY_ACTIONS.map(([id]) => ({ id, week: actBy.get(UsageLog.DID + id)?.week || 0, prevWeek: actBy.get(UsageLog.DID + id)?.prev || 0 })),
    days: Array.from({ length: 14 }, (_, i) => Stages.cairoDay(Stages.cairoDayAt(now, i - 13, 12))).map((day) => ({ day, n: dayBy.get(day) || 0 })),
    errors: errors.items,
    aiEgp30: Math.round(money.ai_usd * usdToEgp()),
    paidEgp30: money.paid30,
    paidEgpAll: money.paid_all,
    payments: payments.map(paymentRow),
    pending: pending.map(paymentRow),
    contact: contacts[0] ? { name: contacts[0].name, phone: contacts[0].phone_normalized } : null
  };
}

module.exports = { LIMITS, NOT_IGNORED, FILTERS, sourceOf, judge, rows, list, insight };
