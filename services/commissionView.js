// services/commissionView.js — The one place that adds up commission for the dashboard, the Commissions page, the app and the
// daily messages: collected, still owed, late, to pay out and what the office keeps. Every number has the list of deals behind
// it, and that list adds up to the number. A deal is read from its agreed amounts (one per side), from the developer tracker
// when it is not linked to them, or from the deal itself when it is older than both.
"use strict";

const { isAgencyOwner, isManager } = require("../lib/authz");
const Vis = require("../lib/visibility");
const DealCounted = require("../lib/dealCounted");
const { estimateEgp, parseMinor, payoutOwed } = require("../domain/dealMoney");
const { toCairoLocal } = require("../domain/leadStages");
const { daysBetween } = require("../domain/commissionTracker");

const VIEWS = ["owed", "late", "collected", "payout", "office"];
const PAGE = 50;
const MONTHS = 12;

const whole = (text) => BigInt(String(text ?? "0").split(".")[0] || "0");
const cairoDay = (at) => (at ? toCairoLocal(new Date(at)).slice(0, 10) : null);
const positive = (minor) => (minor > 0n ? minor : 0n);
const share = (minor, part, total) => (total > 0n ? (minor * part) / total : 0n);

/** Adds an amount to per-currency totals held as decimal strings. */
function addTo(totals, currency, minor) {
  if (minor !== 0n) totals[currency] = (BigInt(totals[currency] || 0) + minor).toString();
  return totals;
}

const LIVE_COMMISSION = "c.agency_id = d.agency_id AND c.deal_id = d.id AND c.status <> 'cancelled' AND c.expected_amount > 0";
const DEAL = `d.id AS deal_id, d.ref, d.client_name, d.client_phone, d.unit_code, d.status, d.signed_at, d.closing_broker_id,
  d.closer_name, d.external_name`;
// Signed and collected deals this viewer may see, as "d". $1 agency, $2 closing brokers or null. A function: who is looking is read per call.
const scopedDeals = () => `(SELECT x.*, closer.name AS closer_name
    FROM deals x LEFT JOIN leads l ON l.id = x.lead_id AND l.agency_id = x.agency_id
    LEFT JOIN brokers closer ON closer.id = x.closing_broker_id AND closer.agency_id = x.agency_id
   WHERE x.agency_id = $1 AND ${Vis.leads("l")} AND x.status IN ('signed', 'paid') AND NOT x.finance_draft
     AND ($2::uuid[] IS NULL OR x.closing_broker_id = ANY($2::uuid[]))) d`;

const lineOf = (row, extra) => ({
  dealId: row.deal_id, ref: row.ref, client: row.client_name, phone: row.client_phone, unit: row.unit_code,
  closerId: row.closing_broker_id, closer: row.closer_name, externalName: row.external_name,
  signedOn: cairoDay(row.signed_at), balanceId: null, commissionId: null, claim: null, payerName: null, dueOn: null, remindOn: null,
  externalPaid: 0n, shares: [], cash: [], held: 0n, settled: false, cancelled: false, untracked: false, ...extra
});

const paymentsOf = (payments) => (Array.isArray(payments) ? payments : [])
  .filter((p) => p?.on && Number(p.amount) > 0)
  .map((p) => ({ day: String(p.on).slice(0, 10), minor: whole(p.amount) * 100n }));

/**
 * One line per amount a deal is owed. `ids` narrows to deals closed by those brokers.
 * A broker's share is `own` when it stays with the office: a lone owner's, or an owner's with no rate of their own.
 */
async function lines(db, actor, { ids = null } = {}) {
  const { COLLECTED, DEVELOPER_COLLECTED } = require("./dealMoney");
  const args = [actor.agency_id, ids];
  const deals = scopedDeals();
  const [balances, tracked, older] = await Promise.all([
    db.query(
      `SELECT ${DEAL}, b.id AS balance_id, b.payer, b.currency, b.agreed_minor::text, b.external_minor::text, b.commission_id,
              COALESCE(${DEVELOPER_COLLECTED}, cash.collected)::text AS collected_minor,
              (cash.recorded - cash.collected)::text AS held_minor, COALESCE(c.due_on, b.due_on)::text AS due_on,
              COALESCE(c.remind_on, b.remind_on)::text AS remind_on,
              c.status AS claim, c.payments, v.name AS developer_name
         FROM ${deals} JOIN deal_money_balances b ON b.deal_id = d.id AND b.agency_id = d.agency_id
         LEFT JOIN commissions c ON c.id = b.commission_id AND c.agency_id = b.agency_id
         LEFT JOIN developers v ON v.id = c.developer_id
         CROSS JOIN LATERAL (SELECT ${COLLECTED} AS collected, COALESCE(sum(e.amount_minor), 0) AS recorded FROM deal_money_entries e
           WHERE e.balance_id = b.id AND e.agency_id = b.agency_id AND e.kind = 'collection' AND e.voided_at IS NULL) cash`, args),
    db.query(
      `SELECT ${DEAL}, c.id AS commission_id, c.expected_amount::text, c.paid_amount::text, c.due_on::text, c.remind_on::text, c.status AS claim, c.payments,
              v.name AS developer_name, d.commission_total::text, d.external_share::text
         FROM ${deals} JOIN commissions c ON ${LIVE_COMMISSION}
         LEFT JOIN developers v ON v.id = c.developer_id
        WHERE NOT EXISTS (SELECT 1 FROM deal_money_balances b WHERE b.commission_id = c.id AND b.agency_id = d.agency_id)`, args),
    db.query(
      `SELECT ${DEAL}, d.collected_at, d.commission_total::text, d.external_share::text FROM ${deals}
        WHERE d.commission_total > 0
          AND NOT EXISTS (SELECT 1 FROM deal_money_balances b WHERE b.deal_id = d.id AND b.agency_id = d.agency_id)
          AND NOT EXISTS (SELECT 1 FROM commissions c WHERE ${LIVE_COMMISSION})`, args)
  ]);

  const out = [];
  const byBalance = new Map();
  for (const row of balances.rows) {
    const line = lineOf(row, {
      balanceId: row.balance_id, commissionId: row.commission_id, claim: row.claim, payer: row.payer, payerName: row.developer_name,
      currency: row.currency, agreed: whole(row.agreed_minor), collected: whole(row.collected_minor), external: whole(row.external_minor),
      dueOn: row.due_on, remindOn: row.remind_on, cash: row.commission_id ? paymentsOf(row.payments) : [],
      // A cancelled developer commission is owed no more; what already came in still counts.
      cancelled: row.claim === "cancelled", held: whole(row.held_minor)
    });
    byBalance.set(row.balance_id, line);
    out.push(line);
  }
  const byDeal = new Map(); // lines whose shares come from the deal's own split
  const fromDeal = (row, extra) => {
    const line = lineOf(row, { currency: "EGP", ...extra });
    line.external = share(line.agreed, whole(row.external_share), whole(row.commission_total));
    line.dealTotal = whole(row.commission_total);
    byDeal.set(row.deal_id, line);
    out.push(line);
  };
  for (const row of tracked.rows) {
    const agreed = whole(row.expected_amount) * 100n;
    const paid = whole(row.paid_amount) * 100n;
    // No payouts are recorded against the tracker alone, so these never show as still to pay out.
    fromDeal(row, { commissionId: row.commission_id, claim: row.claim, payer: "developer", payerName: row.developer_name, untracked: true,
      agreed, collected: paid > agreed ? agreed : paid, dueOn: row.due_on, remindOn: row.remind_on, cash: paymentsOf(row.payments) });
  }
  for (const row of older.rows) {
    const agreed = whole(row.commission_total) * 100n;
    const paid = row.status === "paid";
    // Nobody recorded who was paid from these, so they never show as owed to a broker.
    fromDeal(row, { payer: "client", agreed, collected: paid ? agreed : 0n, settled: true,
      cash: paid && row.collected_at ? [{ day: cairoDay(row.collected_at), minor: agreed }] : [] });
  }

  const solo = actor.workspace?.mode === "solo";
  const isOwn = (row) => String(row.role || "").toLowerCase() === "owner" && (solo || row.own_rate_unset);
  if (byBalance.size) {
    const balanceIds = [...byBalance.keys()];
    const [allocations, entries, external] = await Promise.all([
      db.query(
        `SELECT a.balance_id, a.broker_id, br.name, br.role, a.earn_minor::text, COALESCE(p.paid, 0)::text AS paid_minor,
                (a.exception_reason IS NULL AND br.commission_rate_pct IS NULL) AS own_rate_unset,
                (a.rate_pct = 100 AND a.exception_reason IS NULL AND br.commission_rate_pct IS NULL AND ag.default_broker_rate_pct IS NULL) AS no_rate
           FROM deal_money_allocations a JOIN brokers br ON br.id = a.broker_id AND br.agency_id = a.agency_id
           JOIN agencies ag ON ag.id = a.agency_id
           LEFT JOIN LATERAL (SELECT sum(e.amount_minor) AS paid FROM deal_money_entries e WHERE e.balance_id = a.balance_id
             AND e.broker_id = a.broker_id AND e.kind = 'broker_payout' AND e.voided_at IS NULL) p ON true
          WHERE a.agency_id = $1 AND a.balance_id = ANY($2::uuid[])`, [actor.agency_id, balanceIds]),
      db.query(
        `SELECT e.balance_id, e.on_date::text AS day, e.amount_minor::text AS minor FROM deal_money_entries e
          WHERE e.agency_id = $1 AND e.balance_id = ANY($2::uuid[]) AND e.kind = 'collection' AND e.voided_at IS NULL AND e.confirmed_at IS NOT NULL
         UNION ALL
         SELECT e.balance_id, h.received_on::text, h.amount_minor::text FROM deal_money_handovers h JOIN deal_money_entries e ON e.id = h.entry_id
          WHERE e.agency_id = $1 AND e.balance_id = ANY($2::uuid[]) AND e.voided_at IS NULL AND e.confirmed_at IS NULL`, [actor.agency_id, balanceIds]),
      db.query(
        `SELECT balance_id, sum(amount_minor)::text AS minor FROM deal_money_entries
          WHERE agency_id = $1 AND balance_id = ANY($2::uuid[]) AND kind = 'external_payout' AND voided_at IS NULL GROUP BY 1`, [actor.agency_id, balanceIds])
    ]);
    for (const row of allocations.rows) byBalance.get(row.balance_id).shares.push({ brokerId: row.broker_id, name: row.name,
      earn: whole(row.earn_minor), paid: whole(row.paid_minor), own: isOwn(row), noRate: row.no_rate });
    for (const row of entries.rows) {
      const line = byBalance.get(row.balance_id);
      if (!line.commissionId) line.cash.push({ day: row.day, minor: whole(row.minor) });
    }
    for (const row of external.rows) byBalance.get(row.balance_id).externalPaid = whole(row.minor);
  }
  if (byDeal.size) {
    const { rows } = await db.query(
      `SELECT s.deal_id, s.broker_id, br.name, br.role, s.amount::text, COALESCE(s.finance_rate_pct, br.commission_rate_pct, ag.default_broker_rate_pct, 100)::text AS rate,
              br.commission_rate_pct IS NULL AS own_rate_unset,
              (COALESCE(s.finance_rate_pct, 100) = 100 AND br.commission_rate_pct IS NULL AND ag.default_broker_rate_pct IS NULL) AS no_rate
         FROM deal_splits s JOIN brokers br ON br.id = s.broker_id AND br.agency_id = s.agency_id JOIN agencies ag ON ag.id = s.agency_id
        WHERE s.agency_id = $1 AND s.deal_id = ANY($2::uuid[])`, [actor.agency_id, [...byDeal.keys()]]);
    for (const row of rows) {
      const line = byDeal.get(row.deal_id);
      const credit = share(line.agreed, whole(row.amount), line.dealTotal);
      line.shares.push({ brokerId: row.broker_id, name: row.name, earn: credit * parseMinor(row.rate, "EGP") / 10000n, paid: 0n, own: isOwn(row), noRate: row.no_rate });
    }
  }
  return out;
}

const outstanding = (line) => (line.cancelled ? 0n : positive(line.agreed - line.collected));
const lateDays = (line, today) => (line.dueOn && line.dueOn < today && outstanding(line) > 0n ? daysBetween(line.dueOn, today) : 0);
const cashIn = (line, { fromDay = null, toDay = null } = {}) =>
  line.cash.reduce((sum, c) => ((!fromDay || c.day >= fromDay) && (!toDay || c.day < toDay) ? sum + c.minor : sum), 0n);

/** Who still has to be paid out of what came in: brokers, and the other office on the deal. */
function payeesOf(line) {
  if (line.settled || line.untracked) return [];
  const due = (earn, paid) => positive(payoutOwed(earn, line.collected, line.agreed, paid));
  const people = line.shares.filter((s) => !s.own).map((s) => ({ type: "broker", brokerId: s.brokerId, name: s.name, noRate: s.noRate, minor: due(s.earn, s.paid) }));
  const office = { type: "external", brokerId: null, name: line.externalName, noRate: false, minor: due(line.external, line.externalPaid) };
  return [...people, office].filter((p) => p.minor > 0n);
}

/** What the office keeps of an amount that came in: after the other office's share and each broker's. */
function officeKeeps(line, minor) {
  return line.shares.filter((s) => !s.own).reduce((left, s) => left - share(minor, s.earn, line.agreed), minor - share(minor, line.external, line.agreed));
}

/** The part of a line that a view counts. */
function countedIn(line, view, { today, ...range }) {
  if (view === "owed") return outstanding(line);
  if (view === "late") return lateDays(line, today) ? outstanding(line) : 0n;
  if (view === "collected") return cashIn(line, range);
  if (view === "payout") return payeesOf(line).reduce((sum, p) => sum + p.minor, 0n);
  return officeKeeps(line, cashIn(line, range));
}

const totalsOf = (all, view, ctx) => all.reduce((totals, line) => addTo(totals, line.currency, countedIn(line, view, ctx)), {});

/** One entry per deal for a view: all its sides together, the amount the view counts, and what is needed to act on it. */
function dealsOf(all, view, ctx) {
  const deals = new Map();
  const inView = new Set(all.filter((line) => countedIn(line, view, ctx) !== 0n).map((line) => line.dealId));
  for (const line of all) {
    // A cancelled side that never received anything is not a side any more.
    if (!inView.has(line.dealId) || (line.cancelled && line.collected === 0n)) continue;
    const minor = countedIn(line, view, ctx);
    const deal = deals.get(line.dealId) || { dealId: line.dealId, ref: line.ref, client: line.client, phone: line.phone, unit: line.unit, closer: line.closer, closerId: line.closerId,
      total: {}, dueOn: null, daysLate: 0, parties: [], payees: [], canReceive: false, signedOn: line.signedOn };
    addTo(deal.total, line.currency, minor);
    deal.parties.push({ payer: line.payer, name: line.payerName, currency: line.currency, balanceId: line.balanceId, commissionId: line.commissionId, claim: line.claim,
      agreed_minor: (line.cancelled ? line.collected : line.agreed).toString(), collected_minor: line.collected.toString(), outstanding_minor: outstanding(line).toString(),
      with_brokers_minor: (line.held < outstanding(line) ? line.held : outstanding(line)).toString(), due_on: line.dueOn, remind_on: line.remindOn, daysLate: lateDays(line, ctx.today) });
    if (view === "payout") deal.payees.push(...payeesOf(line).map((p) => ({ ...p, minor: p.minor.toString(), currency: line.currency })));
    if (!line.commissionId && outstanding(line) > 0n) deal.canReceive = true;
    if (outstanding(line) > 0n && line.dueOn && (!deal.dueOn || line.dueOn < deal.dueOn)) deal.dueOn = line.dueOn;
    deal.daysLate = Math.max(deal.daysLate, lateDays(line, ctx.today));
    deals.set(line.dealId, deal);
  }
  return [...deals.values()].sort((a, b) => b.daysLate - a.daysLate || (a.dueOn || "9999").localeCompare(b.dueOn || "9999") || b.ref - a.ref);
}

/** A name inside a sentence of the other language, so the amount after it keeps its place. */
const isolate = (name) => (name ? `\u2068${name}\u2069` : "—");

/** Who to chase for a deal's late money: the developer, or the client (with the seller's side named when only that one is late). */
function owedBy(deal, en) {
  const parties = deal.parties.filter((p) => p.daysLate);
  if (parties.length && parties.every((p) => p.payer === "developer")) return isolate(parties[0].name || deal.client);
  const seller = parties.length && parties.every((p) => p.payer === "seller");
  return `${isolate(deal.client)}${seller ? (en ? " (seller's side)" : " (جهة البائع)") : ""}`;
}

const fxOf = async (db, agencyId) => (await db.query("SELECT crm_settings->'fx' AS fx FROM agencies WHERE id = $1", [agencyId])).rows[0]?.fx;
/** An EGP estimate in whole pounds; a currency with no rate is left out. */
const pounds = (totals, fx) => Math.round(Number(estimateEgp(totals, fx).totalMinor) / 100);

/** Cairo days [fromDay, toDay) of two instants; an end inside a day keeps that day. */
function dayRange(from, to) {
  if (!to) return { fromDay: cairoDay(from), toDay: null };
  const last = cairoDay(new Date(new Date(to).getTime() - 1));
  return { fromDay: cairoDay(from), toDay: new Date(Date.parse(`${last}T12:00:00Z`) + 86400000).toISOString().slice(0, 10) };
}

/** The five numbers over loaded lines. What the office keeps is for the agency owner only. */
function summaryOf(all, ctx, { fx, owner }) {
  const summary = {};
  const estimates = {};
  for (const view of VIEWS) {
    if (view === "office" && !owner) { summary.office = null; estimates.office = null; continue; }
    summary[view] = totalsOf(all, view, ctx);
    estimates[view] = pounds(summary[view], fx);
  }
  const open = all.filter((line) => outstanding(line) > 0n);
  const dealCount = (list) => new Set(list.map((line) => line.dealId)).size;
  const noRate = new Map();
  for (const line of all) for (const s of line.shares) if (s.noRate && !s.own && !line.settled) noRate.set(s.brokerId, { brokerId: s.brokerId, name: s.name });
  return {
    summary, estimates,
    counts: { owed: dealCount(open), late: dealCount(open.filter((line) => lateDays(line, ctx.today))), noDate: dealCount(open.filter((line) => !line.dueOn)) },
    noRate: [...noRate.values()].sort((a, b) => a.name.localeCompare(b.name))
  };
}

/** The Commissions page's money view: the five numbers and the page of deals behind the picked one. For those who record money. */
async function view(db, actor, { view: asked = "owed", from = null, to = null, ids = null, page = 0, size = PAGE, now = new Date() } = {}) {
  if (!await require("./dealMoney").canRecordMoney(db, actor)) return { error: "forbidden" };
  const owner = isAgencyOwner(actor);
  const picked = VIEWS.includes(asked) && (asked !== "office" || owner) ? asked : "owed";
  const ctx = { today: cairoDay(now), ...dayRange(from, to) };
  const [all, fx] = await Promise.all([lines(db, actor, { ids }), fxOf(db, actor.agency_id)]);
  const deals = dealsOf(all, picked, ctx);
  const shown = deals.slice(page * size, (page + 1) * size);
  // A client's phone is for managers and the broker who closed the deal; someone who only records money sees the name.
  for (const deal of shown) if (!isManager(actor) && deal.closerId !== actor.id) deal.phone = null;
  return { ok: true, view: picked, all, ctx, fx, ...summaryOf(all, ctx, { fx, owner }), deals: shown, dealsTotal: deals.length, page, pageSize: size };
}

/** The last 12 Cairo months, oldest first: counted deals, their commission, what came in, and what is still owed on deals signed then. */
async function monthsOf(db, actor, all, { ids = null, fx, now = new Date() }) {
  const today = cairoDay(now);
  const keys = Array.from({ length: MONTHS }, (_, i) => new Date(Date.UTC(Number(today.slice(0, 4)), Number(today.slice(5, 7)) - MONTHS + i, 1)).toISOString().slice(0, 7));
  const month = `to_char(${DealCounted.countedAt("d")} AT TIME ZONE 'Africa/Cairo', 'YYYY-MM')`;
  const { rows } = await db.query(
    `SELECT ${month} AS month, count(*)::int AS deals, COALESCE(sum(d.commission_total - d.external_share), 0)::bigint AS commission
       FROM deals d LEFT JOIN leads l ON l.id = d.lead_id AND l.agency_id = d.agency_id
      WHERE d.agency_id = $1 AND ${Vis.leads("l")} AND ($2::uuid[] IS NULL OR d.closing_broker_id = ANY($2::uuid[]))
        AND ${DealCounted.counted("d")} AND ${month} >= $3 GROUP BY 1`,
    [actor.agency_id, ids, keys[0]]
  );
  const booked = new Map(rows.map((r) => [r.month, r]));
  const cash = new Map(keys.map((k) => [k, {}]));
  const owed = new Map(keys.map((k) => [k, {}]));
  for (const line of all) {
    for (const c of line.cash) if (cash.has(c.day.slice(0, 7))) addTo(cash.get(c.day.slice(0, 7)), line.currency, c.minor);
    const signed = line.signedOn?.slice(0, 7);
    if (owed.has(signed)) addTo(owed.get(signed), line.currency, outstanding(line));
  }
  return keys.map((k) => ({ month: k, deals: booked.get(k)?.deals || 0, commission: Number(booked.get(k)?.commission || 0), collected: pounds(cash.get(k), fx), owed: pounds(owed.get(k), fx) }));
}

/** The dashboard's commission block: the five numbers for the period, the oldest late deals, the months, and late amounts per closing broker. */
async function dashboard(db, actor, { from, to, ids = null, now = new Date() }) {
  const out = await view(db, actor, { view: "late", from, to, ids, now });
  if (out.error) return null;
  const lateByBroker = new Map();
  for (const line of out.all) if (lateDays(line, out.ctx.today)) lateByBroker.set(line.closerId, addTo(lateByBroker.get(line.closerId) || {}, line.currency, outstanding(line)));
  return {
    summary: out.summary, estimates: out.estimates, counts: out.counts, noRate: out.noRate,
    late: out.deals.slice(0, 5).map(({ ref, client, unit, total, daysLate, parties }) => ({ ref, client, unit, total, daysLate, parties })),
    months: await monthsOf(db, actor, out.all, { ids, fx: out.fx, now }),
    lateByBroker: new Map([...lateByBroker].map(([id, totals]) => [id, pounds(totals, out.fx)]))
  };
}

module.exports = { VIEWS, PAGE, owedBy, addTo, lines, outstanding, payeesOf, view, dashboard };
