// services/ownerToday.js — The platform owner's Today: eight numbers with the period before, a target and a tone, what needs
// attention, and the 12-month trend. Also the targets, the owner's settings, and the Sunday 09:00 (Cairo) summary message.
// Every number leaves test agencies out.
"use strict";

const Insight = require("./ownerInsight");
const Money = require("./ownerMoney");
const Problems = require("./ownerProblems");
const Needs = require("./ownerNeeds");
const Billing = require("./billing");
const Credits = require("./credits");
const Signup = require("./signup");
const WaUsage = require("./waUsage");
const LeadIntake = require("./leadIntake");
const { activitySql } = require("./adminBoard");
const Dash = require("./dashboards");
const Period = require("../lib/period");
const Uptime = require("../lib/uptime");
const Stages = require("../domain/leadStages");
const { logOperation } = require("../lib/db");
const { notTest } = require("../lib/testAgencies");

const DAY = 24 * 3600 * 1000;
const TARGETS = "owner_targets";
const MIN_TRIALS = 10; // under this, trial to paid is a count, not a percent

// id → where a tap goes. `less` = a smaller number is better.
const KPIS = {
  monthly_revenue: { open: { screen: "money" } },
  paying: { open: { screen: "agencies", filter: "paying" } },
  trial_paid: { open: { screen: "growth" } },
  active_agencies: { open: { screen: "agencies", filter: "active" } },
  active_people: { open: { screen: "agencies", filter: "active" } },
  at_risk: { open: { screen: "agencies", filter: "risk" }, less: true },
  people_errors: { open: { screen: "agencies", filter: "people_errors" }, less: true },
  uptime: { open: { screen: "quality" } }
};

const web = (path) => ({ screen: "web", path });
const NEED_TARGETS = {
  maintenance: web("/app/owner?tab=more&section=settings"),
  payments: { screen: "money" },
  creditRequests: web("/app/owner?tab=money"),
  endingSoon: { screen: "agencies", filter: "ending" },
  lapsed: { screen: "agencies", filter: "lapsed" },
  quota: { screen: "agencies", filter: "low_credits" },
  aiHigh: { screen: "money" },
  signups: web("/app/owner?tab=more&section=signups"),
  deletions: web("/app/owner?tab=more&section=deletions"),
  dormant: { screen: "agencies", filter: "quiet" },
  newErrors: { screen: "problems", filter: "error" },
  backup: web("/app/owner?tab=more&section=settings"),
  failedJobs: web("/app/owner?tab=quality"),
  stuck: { screen: "quality" },
  fbDown: web("/app/owner?tab=more&section=leads"),
  places: web("/app/owner?tab=more&section=places"),
  searches: web("/app/owner/searches"),
  reports: { screen: "problems", filter: "report" }
};

/** good, warn or bad against `goal`: at least the goal is good, 80% of it a warning. With `less`, at most the goal is good. */
function grade(value, goal, less) {
  if (less ? value <= goal : value >= goal) return "good";
  return (less ? value * 0.8 <= goal : value >= goal * 0.8) ? "warn" : "bad";
}

/** The colour of a number: against its target when it has one, else against the period before; neutral when neither is known or nothing changed. */
function toneOf({ value, prev, target, less = false }) {
  if (value === null) return "neutral";
  if (target !== null) return grade(value, target, less);
  return prev === null || prev === value ? "neutral" : grade(value, prev, less);
}

/** Trials that ended, or were first paid for, in (from, to]; `paid` = those first paid for in it. One that paid earlier is not counted again when its trial ends. */
function trialResult(list, from, to) {
  const inside = (d) => d !== null && d > from && d <= to;
  let trials = 0, paid = 0;
  for (const a of list) {
    const end = new Date(a.trial_ends_at).getTime();
    const first = a.first_paid_at ? new Date(a.first_paid_at).getTime() : null;
    if (inside(first)) paid++;
    if (inside(first) || (inside(end) && !(first !== null && first <= from))) trials++;
  }
  return { trials, paid };
}

/** The saved targets: { kpiId: number }. */
async function targets(pool) {
  const saved = (await Billing.getSetting(pool, TARGETS, {})) || {};
  return Object.fromEntries(Object.entries(saved).filter(([id, n]) => Object.hasOwn(KPIS, id) && Number.isFinite(n)));
}

/** Changes the targets sent, keeps the others; null removes one. → { ok, targets } or { error: "invalid", field } */
async function saveTargets(pool, owner, input) {
  const entries = input && typeof input === "object" && !Array.isArray(input) ? Object.entries(input) : [];
  if (!entries.length) return { error: "invalid", field: "targets" };
  const next = await targets(pool);
  for (const [id, n] of entries) {
    const max = id === "uptime" || id === "trial_paid" ? 100 : 1e9;
    if (!Object.hasOwn(KPIS, id) || (n !== null && !(typeof n === "number" && n >= 0 && n <= max))) return { error: "invalid", field: id.slice(0, 40) };
    if (n === null) delete next[id];
    else next[id] = n;
  }
  await Billing.setSetting(pool, TARGETS, next);
  logOperation(pool, { agency_id: null, broker_id: owner.id, operation_type: "owner_targets", status: "success", metadata: { targets: next } });
  return { ok: true, targets: next };
}

async function settings(pool) {
  const [signupOpen, paymentChannels, saved, waUsage, waEnabled, waAllowOverCap] = await Promise.all([
    Signup.isOpen(pool),
    Billing.paymentChannels(pool),
    targets(pool),
    WaUsage.usage(pool),
    WaUsage.switchOn(pool),
    WaUsage.allowOverCap(pool)
  ]);
  return {
    signupOpen,
    paymentChannels,
    targets: saved,
    whatsapp: {
      ...waUsage,
      enabled: waEnabled,
      allowOverCap: waAllowOverCap,
      authCap: WaUsage.AUTH_CAP,
      totalCap: WaUsage.TOTAL_CAP,
      free: WaUsage.FREE,
      warnAt: WaUsage.WARN_AT
    }
  };
}

/** The numbers and what they were made from: { kpis, rows, kept, movement }. A fixed number of queries. */
async function snapshot(pool, { now = new Date() } = {}) {
  const t = now.getTime();
  const today = Stages.cairoDayAt(now, 0, 0);
  const at = (days) => new Date(today.getTime() - days * DAY).toISOString();
  const ago = (days) => new Date(t - days * DAY).toISOString();
  const month = Money.monthOf(now);
  const lastMonth = Money.shiftMonth(month, -1);
  const owners = Dash.ownerIds();
  const rows = await Insight.rows(pool, { now });
  const [kept, first, goals, { rows: [use] }, { rows: [errs] }, { rows: trials }, { rows: [cash] }, up, upBefore] = await Promise.all([
    Money.months(pool, rows, { since: Money.shiftMonth(month, -11), now }),
    Money.firstMonth(pool),
    targets(pool),
    pool.query(
      `SELECT count(DISTINCT agency_id) FILTER (WHERE created_at >= $3)::int AS agencies, count(DISTINCT agency_id) FILTER (WHERE created_at < $3 AND created_at >= $4)::int AS agencies_before,
              count(DISTINCT broker_id) FILTER (WHERE created_at >= $3)::int AS people, count(DISTINCT broker_id) FILTER (WHERE created_at < $3 AND created_at >= $4)::int AS people_before,
              count(DISTINCT broker_id) FILTER (WHERE created_at >= $5)::int AS day, count(DISTINCT broker_id)::int AS month FROM (${activitySql()}) x WHERE created_at <= $6`,
      [at(29), owners, at(6), at(13), today.toISOString(), now.toISOString()]
    ),
    pool.query(
      `SELECT count(DISTINCT e.broker_id) FILTER (WHERE e.created_at >= $2)::int AS now, count(DISTINCT e.broker_id) FILTER (WHERE e.created_at < $2)::int AS before FROM error_events e
        WHERE e.kind = 'error' AND e.created_at >= $1 AND e.created_at <= $4 AND NOT (e.broker_id = ANY($3::uuid[])) AND ${notTest("e.agency_id")} AND ${Insight.NOT_IGNORED}`,
      [ago(14), ago(7), owners, now.toISOString()]
    ),
    pool.query(
      `SELECT a.trial_ends_at, (SELECT min(p.confirmed_at) FROM payments p WHERE p.agency_id = a.id AND p.kind = 'plan' AND p.status = 'confirmed' AND p.amount_egp > 0) AS first_paid_at
         FROM agencies a WHERE a.approval = 'approved' AND NOT a.is_test AND a.trial_ends_at IS NOT NULL`
    ),
    pool.query(`SELECT coalesce(sum(COALESCE(received_egp, amount_egp)), 0)::int AS egp FROM payments WHERE status = 'confirmed' AND confirmed_at >= $1 AND confirmed_at <= $2 AND ${notTest("payments.agency_id")}`, [Stages.cairoMonthStart(now).toISOString(), now.toISOString()]),
    Uptime.uptime(pool, { now }),
    Uptime.uptime(pool, { offset: 30, now })
  ]);
  const live = rows.filter((r) => r.approval === "approved" && !r.isTest && !r.suspended);
  const known = first !== null && first <= lastMonth;
  const before = kept.get(lastMonth) || [];
  const paying = kept.get(month);
  const movement = Money.movement(before, paying);
  const won = trialResult(trials, t - 30 * DAY, t);
  const wonBefore = trialResult(trials, t - 60 * DAY, t - 30 * DAY);
  const pct = won.trials >= MIN_TRIALS;
  const pctOf = (r) => Math.round((100 * r.paid) / r.trials);
  const risk = live.filter((r) => r.health === "risk");
  const list = [
    ["monthly_revenue", "egp", movement.end, known ? movement.start : null, { collected: cash.egp }],
    ["paying", "count", paying.length, known ? before.length : null, { new: known ? movement.new.items.length : null, lost: known ? movement.lost.items.length : null }],
    ["trial_paid", pct ? "pct" : "count", pct ? pctOf(won) : won.paid, pct ? (wonBefore.trials >= MIN_TRIALS ? pctOf(wonBefore) : null) : wonBefore.paid, { trials: won.trials, paid: won.paid }],
    ["active_agencies", "count", use.agencies, use.agencies_before, { total: live.length }],
    ["active_people", "count", use.people, use.people_before, { day: use.day, month: use.month }],
    ["at_risk", "count", risk.length, null, { watch: live.filter((r) => r.health === "watch").length }],
    ["people_errors", "count", errs.now, errs.before, { active: use.people }],
    ["uptime", "pct", up.pct, upBefore.pct, { downMinutes: up.downMinutes }]
  ];
  const kpis = list.map(([id, unit, value, prev, extra]) => {
    const { open, less } = KPIS[id];
    const target = goals[id] ?? null;
    const small = id === "trial_paid" && !pct;
    return { id, value, unit, prev, target, tone: small ? "neutral" : toneOf({ value, prev, target, less }), extra, open };
  });
  return { kpis, rows, kept, movement };
}

/** What needs the owner, in the inbox order (services/ownerNeeds.js), each with the screen that handles it. */
async function needs(pool, rows, { now = new Date() } = {}) {
  const since30 = new Date(now.getTime() - 30 * DAY).toISOString();
  const [trials, lapsed, signups, payments, requests, fx, intakes, delivery, { rows: jobs }, { rows: ai }] = await Promise.all([
    Billing.trialAgencies(pool, { now }), Billing.lapsedAgencies(pool, { now }), Signup.pending(pool), Billing.pendingPayments(pool), Credits.pendingRequests(pool), Credits.planningRate(pool),
    LeadIntake.tracking(pool, { now }), Dash.deliveryHealth(pool, now), pool.query("SELECT name, last_status, last_finished_at FROM crm_jobs"),
    pool.query("SELECT agency_id AS id, sum(estimated_cost_usd)::float AS usd FROM operation_logs WHERE agency_id IS NOT NULL AND model_used IS NOT NULL AND created_at >= $1 GROUP BY 1", [since30])
  ]);
  const usd = new Map(ai.map((a) => [a.id, a.usd]));
  const out = await Needs.collect(pool, {
    now, period: Period.parse(undefined, now), agencies: rows.map((r) => r.record), ai: rows.filter((r) => !r.isTest).map((r) => ({ id: r.id, usd: usd.get(r.id) || 0, lastActive: r.lastSeen })),
    trials, lapsed, signups, payments, credits: { requests, fx }, intakes, delivery, jobs,
    worth: new Map(rows.filter((r) => r.monthlyEgp > 0).map((r) => [r.id, r.monthlyEgp])),
    listed: await Insight.list(pool, { data: rows, now }).then(({ counts }) => ({ endingSoon: counts.ending, lapsed: counts.lapsed, dormant: counts.quiet }))
  });
  return out.rows.map((r) => ({ ...r, target: NEED_TARGETS[r.id] }));
}

async function load(pool, { now = new Date() } = {}) {
  const { kpis, rows, kept } = await snapshot(pool, { now });
  const [inbox, trend] = await Promise.all([needs(pool, rows, { now }), Money.trend(pool, kept, { now })]);
  return { asOf: now.toISOString(), kpis, needs: inbox, trend };
}

const LABELS = {
  monthly_revenue: ["الدخل الشهري (تقديري)", "Monthly revenue (estimate)"],
  paying: ["شركات بتدفع", "Paying agencies"],
  trial_paid: ["تجارب دفعت", "Trials that paid"],
  active_agencies: ["شركات نشطة الأسبوع ده", "Active agencies this week"],
  active_people: ["ناس نشطة الأسبوع ده", "Active people this week"],
  at_risk: ["شركات في خطر", "Agencies at risk"],
  people_errors: ["ناس قابلها عطل (7 أيام)", "People who hit an error (7 days)"],
  uptime: ["الخدمة شغالة (30 يوم)", "Service working (30 days)"]
};
const num = (n) => Number(n).toLocaleString("en-US");

/** The weekly message in one language: { title, body }. Agency names only, no client data. */
function summaryText({ kpis, risk, movement, problems }, lang) {
  const en = lang === "en";
  const L = (ar, enText) => (en ? enText : ar);
  const show = (k, n) => (k.unit === "egp" ? L(`${num(n)} جنيه`, `EGP ${num(n)}`) : k.unit === "pct" ? `${num(n)}%` : num(n));
  const lines = kpis.map((k) => {
    if (k.value === null) return `${LABELS[k.id][en ? 1 : 0]}: —`;
    const diff = k.prev === null ? null : Math.round((k.value - k.prev) * 10) / 10;
    const change = diff ? ` (${diff > 0 ? "+" : "-"}${num(Math.abs(diff))})` : "";
    const of = k.id === "trial_paid" ? L(` من ${num(k.extra.trials)}`, ` of ${num(k.extra.trials)}`) : "";
    return `${LABELS[k.id][en ? 1 : 0]}: ${show(k, k.value)}${of}${change}`;
  });
  const names = (list) => list.slice(0, 5).map((a) => a.name).join(L("، ", ", ")) + (list.length > 5 ? L(` و${list.length - 5} كمان`, ` and ${list.length - 5} more`) : "");
  if (risk.length) lines.push(`${L("في خطر", "At risk")}: ${names(risk)}`);
  if (movement.new.items.length) lines.push(`${L("بدأوا يدفعوا الشهر ده", "New paying this month")}: ${names(movement.new.items)}`);
  if (movement.lost.items.length) lines.push(`${L("وقفوا دفع الشهر ده", "Stopped paying this month")}: ${names(movement.lost.items)}`);
  lines.push(L(`مشاكل مفتوحة: ${num(problems.errors)} أعطال، ${num(problems.reports)} بلاغات`, `Open problems: ${num(problems.errors)} errors, ${num(problems.reports)} reports`));
  return { title: L("📊 ملخص الأسبوع", "📊 Your week in numbers"), body: lines.join("\n") };
}

/** The last Sunday 09:00 in Cairo that has passed. */
function summarySlot(now) {
  const back = (Stages.cairoWeekBackDays(now) + 6) % 7; // days since Sunday
  const slot = Stages.cairoDayAt(now, -back, 9);
  return slot <= now ? slot : Stages.cairoDayAt(now, -back - 7, 9);
}

/**
 * Sends the summary once a week to each platform owner, late if the server was down on Sunday. The watermark keeps the week
 * handled; the notification's own key stops a second copy when a failed run is repeated.
 */
async function sendSummary(pool, { now = new Date(), watermark = {} } = {}) {
  const week = Stages.cairoDay(summarySlot(now));
  if (watermark?.week === week) return { counts: { sent: 0 } };
  const done = { week };
  // The first run ever (a deploy in the middle of a week) only takes note of the week.
  if (!watermark?.week && Stages.cairoDay(now) !== week) return { counts: { sent: 0 }, watermark: done };
  const list = await require("./systemAlerts").recipients(pool);
  if (!list.length || !(await require("../lib/ownerAlerts").allowed(pool, "weekly_summary"))) return { counts: { sent: 0 }, watermark: done };
  const { kpis, rows, movement } = await snapshot(pool, { now });
  const problems = await Problems.counts(pool, { real: true, now });
  const risk = rows.filter((r) => r.approval === "approved" && r.health === "risk").sort((a, b) => b.monthlyEgp - a.monthlyEgp || a.name.localeCompare(b.name));
  const Notifications = require("../lib/notifications");
  let sent = 0;
  for (const owner of list) {
    const r = await Notifications.notifyBroker(pool, owner, { kind: "system_alert", dedupeKey: `system:weekly_summary:${week}`, ...summaryText({ kpis, risk, movement, problems }, owner.preferred_lang), url: "/app/owner", now });
    if (r && !r.duplicate) sent += 1;
  }
  return { counts: { sent }, watermark: done };
}

const summaryJob = () => ({ name: "owner_weekly_summary", everyMs: 10 * 60 * 1000, run: ({ pool, now, watermark }) => sendSummary(pool, { now, watermark }) });

module.exports = { KPIS, LABELS, NEED_TARGETS, toneOf, trialResult, targets, saveTargets, settings, snapshot, needs, load, summaryText, summarySlot, sendSummary, summaryJob };
