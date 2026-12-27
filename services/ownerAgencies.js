// services/ownerAgencies.js — The app owner's control over agencies (OWNER_BROKER_IDS only; the route checks):
// every agency at a glance, one agency's page, changing its plan or paid-until date, pilot on/off, suspending and
// resuming it (its brokers stop working and come back as they were), an announcement to every manager, and a log of
// the owner's own actions. Prices stay in domain/plans.js.
"use strict";

const Plans = require("../domain/plans");
const Billing = require("./billing");
const Stages = require("../domain/leadStages");
const Notifications = require("../lib/notifications");
const { withTransaction, logOperation } = require("../lib/db");
const Vis = require("../lib/visibility");

const DAY = 86400000;
const ACTIONS = ["owner_plan", "owner_extend", "owner_deletion", "owner_suspend", "owner_resume", "owner_announcement", "owner_founding", "owner_price_lock", "owner_prices", "owner_bundles", "owner_extra_seats", "owner_analytics", "owner_undo_payment", "owner_sign_out", "owner_phone", "owner_refund", "owner_leave_reason", "owner_test_mark", "owner_signup_source", "owner_problem", "owner_targets"];
// The first agencies on the Founding Partner list (flag set here; the extras are operational: no setup fee, migration help).
const FOUNDING_MAX = 20;
// Why an agency stopped, as the owner heard it.
const LEAVE_REASONS = ["price", "missing_feature", "hard_to_use", "not_using", "other_tool", "closed_business", "other"];

/** Every approved or pending agency with its plan in force and its size. guided_pilot: a 14-day pilot the owner made (services/agencyCreate.js pilot14), nothing paid. */
async function list(db, { now = new Date() } = {}) {
  const { rows } = await db.query(
    `SELECT a.id, a.name, a.plan, a.paid_until, a.trial_ends_at, a.pilot, a.approval, a.created_at, a.signed_up_at, a.grace_extra_until, a.extra_seats, a.founding_partner, a.analytics_enabled, a.is_test, a.lock_until, a.price_lock_manual,
            COALESCE(a.signup_source, CASE WHEN a.referred_by IS NOT NULL THEN 'referral' END) AS signup_source,
            (a.paid_until = a.signed_up_at + interval '336 hours' AND NOT EXISTS (SELECT 1 FROM payments p WHERE p.agency_id = a.id AND p.kind = 'plan' AND p.status = 'confirmed')) IS TRUE AS guided_pilot, a.locked_prices IS NOT NULL AS price_locked, a.next_plan, a.next_plan_from, ${Billing.CLOSED_SQL} AS closed,
            (SELECT p.months FROM payments p WHERE p.agency_id = a.id AND p.kind = 'plan' AND p.status = 'confirmed' AND NOT p.gift ORDER BY (p.detail->>'extended' IS NOT NULL AND p.months < 6), p.confirmed_at DESC NULLS LAST LIMIT 1) AS last_months,
            pay.amount_egp AS paid_egp, pay.months AS paid_months, pay.plan AS paid_plan, a.leave_reason,
            (SELECT COALESCE(sum((u.detail->>'toPerMonth')::numeric - (u.detail->>'fromPerMonth')::numeric), 0)::float FROM payments u
              WHERE u.agency_id = a.id AND u.kind = 'upgrade' AND u.status = 'confirmed' AND u.confirmed_at > pay.confirmed_at) AS upgrade_egp,
            (SELECT min(p.created_at) FROM payments p WHERE p.agency_id = a.id AND p.kind = 'plan' AND p.status = 'pending') AS pending_plan_at,
            a.crm_settings->>'suspended_at' AS suspended_at,
            (SELECT count(*)::int FROM brokers b WHERE b.agency_id = a.id AND b.is_active) AS brokers,
            (SELECT count(*)::int FROM listings l WHERE ${Vis.allUnits()} AND l.agency_id = a.id AND l.status = 'active') AS units,
            (SELECT count(*)::int FROM leads x WHERE ${Vis.allLeads()} AND x.agency_id = a.id AND x.created_at > $1::timestamptz - interval '30 days') AS leads30,
            (SELECT max(o.created_at) FROM operation_logs o WHERE o.agency_id = a.id) AS last_seen
       FROM agencies a
       -- The plan payment behind the running period; one from before periods were kept, else the latest.
       LEFT JOIN LATERAL (SELECT COALESCE(p.received_egp, p.amount_egp) AS amount_egp, p.months, p.confirmed_at, p.plan FROM payments p WHERE p.agency_id = a.id AND p.kind = 'plan' AND p.status = 'confirmed'
                           ORDER BY (p.period_start <= $1::timestamptz AND p.period_end > $1::timestamptz) IS TRUE DESC, p.period_end IS NULL DESC, p.confirmed_at DESC NULLS LAST LIMIT 1) pay ON true
      WHERE a.approval <> 'rejected' ORDER BY a.name, a.id`,
    [now.toISOString()]
  );
  return rows.map((a) => ({ ...a, effective: Billing.effectivePlan(a, now) }));
}

/** One agency with its brokers and recent payments. */
async function get(db, agencyId, { now = new Date() } = {}) {
  const all = await list(db, { now });
  const a = all.find((x) => x.id === agencyId);
  if (!a) return null;
  const [{ rows: brokers }, payments] = await Promise.all([
    db.query("SELECT id, name, role, is_active, preferred_lang, created_at FROM brokers WHERE agency_id = $1 ORDER BY role, name", [agencyId]),
    Billing.paymentsOf(db, agencyId, { limit: 10 })
  ]);
  return { ...a, team: brokers, payments };
}

/** The same day n calendar months later, or that month's last day when it is shorter. */
function addMonths(date, n) {
  const d = new Date(date);
  d.setUTCMonth(d.getUTCMonth() + n, 1);
  d.setUTCDate(Math.min(new Date(date).getUTCDate(), new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate()));
  return d;
}

/** Undo a payment confirmed by mistake (services/billing.js voidPayment), kept in the action log. */
async function undoPayment(pool, owner, id) {
  const out = await Billing.voidPayment(pool, id);
  if (out.ok) logOperation(pool, { agency_id: out.payment.agency_id, broker_id: owner.id, operation_type: "owner_undo_payment", status: "success", metadata: { reference: out.payment.reference, amount_egp: out.payment.amount_egp } });
  return out;
}

async function setLeaveReason(pool, owner, agencyId, reason) {
  if (reason !== null && !LEAVE_REASONS.includes(reason)) return { error: "invalid", field: "reason" };
  const { rowCount } = await pool.query("UPDATE agencies SET leave_reason = $2, updated_at = now() WHERE id = $1", [agencyId, reason]);
  if (rowCount) logOperation(pool, { agency_id: agencyId, broker_id: owner.id, operation_type: "owner_leave_reason", status: "success", metadata: { reason } });
  return rowCount ? { ok: true } : { error: "not_found" };
}

/**
 * Change an agency's plan: a paid plan until a date (or N months from today; 0 ends it), or pilot on/off. One of the two is needed
 * (a pilot has no end, so its dates may stay as they are), and an end before the current one needs `shorten`: paid time is never
 * dropped by an empty field. The money for more time goes through extend().
 */
async function setPlan(db, owner, agencyId, { plan, months = null, until = null, pilot = null, shorten = false, now = new Date() } = {}) {
  const p = Plans.planById(plan);
  if (!p || p.id === "free") return { error: "invalid", field: "plan" };
  const { rows: cur } = await db.query("SELECT paid_until, plan, next_plan, next_plan_from FROM agencies WHERE id = $1", [agencyId]);
  if (!cur[0]) return { error: "not_found" };
  const current = cur[0].paid_until ? new Date(cur[0].paid_until) : null;
  let paidUntil = null;
  // The form opens with the current end in the date: left alone it keeps that exact end, and typed months win over it.
  const sameDay = Boolean(until && current && [current.toLocaleDateString("en-CA", { timeZone: "Africa/Cairo" }), current.toISOString().slice(0, 10)].includes(until));
  const typedMonths = months !== null && months !== "";
  if (sameDay && !typedMonths) {
    paidUntil = current;
  } else if (until && !sameDay) {
    const d = new Date(Stages.cairoDayAt(new Date(`${until}T12:00:00Z`), 1, 0).getTime() - 1000);
    if (Number.isNaN(d.getTime())) return { error: "invalid", field: "until" };
    paidUntil = d;
  } else if (typedMonths) {
    const m = Number(months);
    if (!Number.isInteger(m) || m < 0 || m > 36) return { error: "invalid", field: "months" };
    paidUntil = m === 0 ? null : addMonths(now, m);
  } else if (pilot === true) {
    paidUntil = current;
  } else return { error: "invalid", field: "until" };
  // A smaller plan that is already paid and waiting stays when the plan is left as it is; changing the plan drops it, so it asks first.
  const queued = cur[0].next_plan && new Date(cur[0].next_plan_from) > now;
  const keepQueue = Boolean(queued && p.id === cur[0].plan && paidUntil && paidUntil > new Date(cur[0].next_plan_from));
  if (current && current > now && (!(paidUntil && paidUntil >= current) || (queued && !keepQueue)) && shorten !== true) return { error: "shortens_paid_time" };
  const { rows } = await db.query(
    `UPDATE agencies SET plan = $2, next_plan = CASE WHEN $5::boolean THEN next_plan END, next_plan_from = CASE WHEN $5::boolean THEN next_plan_from END, paid_until = $3, web_paid_until = $3, pilot = COALESCE($4, pilot), updated_at = now()
      WHERE id = $1 RETURNING id, name, plan, paid_until, pilot`,
    [agencyId, p.id, paidUntil ? paidUntil.toISOString() : null, pilot === null ? null : Boolean(pilot), keepQueue]
  );
  if (!rows[0]) return { error: "not_found" };
  require("../lib/planGuard").forget(agencyId);
  logOperation(db, { agency_id: agencyId, broker_id: owner.id, operation_type: "owner_plan", status: "success", metadata: { plan: p.id, paid_until: rows[0].paid_until, pilot: rows[0].pilot } });
  return { ok: true, agency: rows[0] };
}

/** Adds months to an agency's paid time, with the amount received or as a gift (services/billing.js extendPaid), and the action is logged. */
async function extend(pool, owner, agencyId, { months, amount, gift = false } = {}, { now = new Date() } = {}) {
  const out = await Billing.extendPaid(pool, owner, agencyId, { months, amount, gift }, { now });
  if (out.ok) logOperation(pool, { agency_id: agencyId, broker_id: owner.id, operation_type: "owner_extend", status: "success", metadata: { plan: out.payment.plan, months: out.payment.months, amount_egp: out.payment.amount_egp, gift: out.payment.gift, reference: out.payment.reference, paid_until: out.agency.paid_until } });
  return out;
}

/** Marks an agency as a test: it leaves every owner number (lib/testAgencies.js) and stays in the list. */
async function setTest(pool, owner, agencyId, on) {
  const { rowCount } = await pool.query("UPDATE agencies SET is_test = $2, updated_at = now() WHERE id = $1", [agencyId, Boolean(on)]);
  if (!rowCount) return { error: "not_found" };
  logOperation(pool, { agency_id: agencyId, broker_id: owner.id, operation_type: "owner_test_mark", status: "success", metadata: { on: Boolean(on) } });
  return { ok: true };
}

/** Where the agency heard about us (services/trialSignup.js SOURCES); null clears it. */
async function setSource(pool, owner, agencyId, source) {
  const { SOURCES } = require("./trialSignup");
  if (source !== null && !SOURCES.includes(source)) return { error: "invalid", field: "source" };
  const { rowCount } = await pool.query("UPDATE agencies SET signup_source = $2, updated_at = now() WHERE id = $1", [agencyId, source]);
  if (!rowCount) return { error: "not_found" };
  logOperation(pool, { agency_id: agencyId, broker_id: owner.id, operation_type: "owner_signup_source", status: "success", metadata: { source } });
  return { ok: true };
}

/** How many agencies are Founding Partners now: { used, max }. */
async function foundingCount(db) {
  const { rows } = await db.query("SELECT count(*)::int AS n FROM agencies WHERE founding_partner");
  return { used: rows[0].n, max: FOUNDING_MAX };
}

/**
 * The platform owner switches the Founding Partner flag of an agency on or off. Turning it on is refused (error "full") once 20
 * agencies hold it; turning it on again for one that already has it is not counted twice.
 */
/** The owner's 12 month price lock on or off (services/billing.js setPriceLock), kept in the action log. */
async function setPriceLock(pool, owner, agencyId, on) {
  const r = await Billing.setPriceLock(pool, owner, agencyId, on);
  if (r.ok) logOperation(pool, { agency_id: agencyId, broker_id: owner.id, operation_type: "owner_price_lock", status: "success", metadata: { on: Boolean(on) } });
  return r;
}

async function setFounding(pool, owner, agencyId, on) {
  const out = await withTransaction(pool, async (client) => {
    // One lock for the count, so two owners' clicks cannot both take the last place.
    await client.query("SELECT pg_advisory_xact_lock(hashtext('founding_partner'))");
    const { rows } = await client.query("SELECT founding_partner FROM agencies WHERE id = $1 FOR UPDATE", [agencyId]);
    if (!rows[0]) return { error: "not_found" };
    const want = Boolean(on);
    if (want && !rows[0].founding_partner) {
      const { used } = await foundingCount(client);
      if (used >= FOUNDING_MAX) return { error: "full", used, max: FOUNDING_MAX };
    }
    await client.query("UPDATE agencies SET founding_partner = $2, updated_at = now() WHERE id = $1", [agencyId, want]);
    return { ok: true, founding: want, ...(await foundingCount(client)) };
  });
  if (out.ok) require("../lib/planGuard").forget(agencyId);
  if (out.ok) logOperation(pool, { agency_id: agencyId, broker_id: owner.id, operation_type: "owner_founding", status: "success", metadata: { founding: out.founding } });
  return out;
}

/** The platform owner adds extra seats to an agency (services/billing.js addExtraSeats) and the action is logged. */
async function addExtraSeats(pool, owner, agencyId, seats, { now = new Date() } = {}) {
  const out = await Billing.addExtraSeats(pool, owner, agencyId, seats, { now });
  if (out.ok) logOperation(pool, { agency_id: agencyId, broker_id: owner.id, operation_type: "owner_extra_seats", status: "success", metadata: { seats: out.payment.seats, reference: out.payment.reference, amount_egp: out.payment.amount_egp, extra_seats: out.extraSeats } });
  return out;
}

/** Suspend: every active broker stops working (remembered so resume brings back the same people). Never the platform owner's own agency: they would lock themselves out. */
async function suspend(pool, owner, agencyId, { now = new Date() } = {}) {
  const { rows: own } = await pool.query("SELECT 1 FROM brokers WHERE agency_id = $1 AND id = ANY($2::uuid[]) LIMIT 1", [agencyId, [owner.id, ...require("./dashboards").ownerIds()]]);
  if (own.length) return { error: "own_agency" };
  const out = await withTransaction(pool, async (client) => {
    const { rows } = await client.query("SELECT crm_settings FROM agencies WHERE id = $1 FOR UPDATE", [agencyId]);
    if (!rows[0]) return { error: "not_found" };
    if (rows[0].crm_settings?.suspended_at) return { error: "already" };
    const { rows: off } = await client.query("UPDATE brokers SET is_active = false WHERE agency_id = $1 AND is_active RETURNING id", [agencyId]);
    await client.query(
      "UPDATE agencies SET crm_settings = crm_settings || jsonb_build_object('suspended_at', $2::text, 'suspended_brokers', $3::jsonb), updated_at = now() WHERE id = $1",
      [agencyId, now.toISOString(), JSON.stringify(off.map((b) => b.id))]
    );
    return { ok: true, brokers: off.length };
  });
  if (out.ok) logOperation(pool, { agency_id: agencyId, broker_id: owner.id, operation_type: "owner_suspend", status: "success", metadata: { brokers: out.brokers } });
  return out;
}

async function resume(pool, owner, agencyId) {
  const out = await withTransaction(pool, async (client) => {
    const { rows } = await client.query("SELECT crm_settings FROM agencies WHERE id = $1 FOR UPDATE", [agencyId]);
    if (!rows[0]) return { error: "not_found" };
    const ids = rows[0].crm_settings?.suspended_brokers || [];
    if (!rows[0].crm_settings?.suspended_at) return { error: "not_suspended" };
    const { rowCount } = await client.query("UPDATE brokers SET is_active = true WHERE agency_id = $1 AND id = ANY($2::uuid[])", [agencyId, ids]);
    await client.query("UPDATE agencies SET crm_settings = crm_settings - 'suspended_at' - 'suspended_brokers', updated_at = now() WHERE id = $1", [agencyId]);
    return { ok: true, brokers: rowCount };
  });
  if (out.ok) logOperation(pool, { agency_id: agencyId, broker_id: owner.id, operation_type: "owner_resume", status: "success", metadata: { brokers: out.brokers } });
  return out;
}

/** An announcement to every active manager (inbox, plus Telegram/WhatsApp by their settings). */
async function announce(pool, owner, { title, body = "", agencyId = null, now = new Date() } = {}) {
  const t = String(title || "").trim().slice(0, 120);
  if (!t) return { error: "invalid", field: "title" };
  const b = String(body || "").trim().slice(0, 600);
  // One agency's managers when the owner picked one, else every approved agency's.
  const { rows: agencies } = await pool.query("SELECT id FROM agencies WHERE approval = 'approved' AND (id = $1 OR ($1::uuid IS NULL AND NOT is_test))", [agencyId]);
  if (agencyId && !agencies.length) return { error: "not_found" };
  const key = `announce:${now.getTime()}`;
  let sent = 0;
  let failed = 0;
  for (const a of agencies) {
    for (const m of await Notifications.managersOf(pool, a.id)) {
      await Notifications.notifyBroker(pool, m, { kind: "manager_alert", dedupeKey: key, title: `📢 ${t}`, body: b, url: "/app/notifications", now }).then(() => { sent += 1; }, (e) => { failed += 1; console.warn("Announcement failed:", e.message); });
    }
  }
  logOperation(pool, { agency_id: agencyId, broker_id: owner.id, operation_type: "owner_announcement", status: "success", metadata: { title: t, sent, failed } });
  return { ok: true, sent, failed };
}

const LOGGED_FIELDS = ["price_egp", "prices", "seats", "units", "credits", "active"];

/** One log entry per plan or bundle that changed, each field as "old → new". */
async function logChanges(pool, owner, type, before, after) {
  const old = new Map(before.map((x) => [x.id, x]));
  for (const x of after) {
    const was = old.get(x.id);
    const changes = LOGGED_FIELDS.filter((f) => f in x && JSON.stringify(was?.[f]) !== JSON.stringify(x[f]))
      .map((f) => `${f}: ${was ? JSON.stringify(was[f]) : "—"} → ${JSON.stringify(x[f])}`);
    if (changes.length) await logOperation(pool, { agency_id: null, broker_id: owner.id, operation_type: type, status: "success", metadata: { id: x.id, changes } });
  }
}

/** The owner's own actions, newest first. */
async function auditLog(db, { limit = 50 } = {}) {
  const { rows } = await db.query(
    `SELECT o.created_at, o.operation_type, o.metadata, a.name AS agency FROM operation_logs o LEFT JOIN agencies a ON a.id = o.agency_id
      WHERE o.operation_type = ANY($1::text[]) ORDER BY o.created_at DESC LIMIT $2`,
    [ACTIONS, limit]
  );
  return rows;
}

module.exports = { LEAVE_REASONS, addMonths, undoPayment, setLeaveReason, logChanges, setPriceLock, ACTIONS, setTest, setSource, FOUNDING_MAX, foundingCount, setFounding, addExtraSeats, list, get, setPlan, extend, suspend, resume, announce, auditLog };
