// services/ownerMoney.js — The platform owner's money: what came in, the estimated monthly value and how it moved (new, upgraded,
// downgraded, lost), costs and what waits. Money in = confirmed payments of any kind; monthly value = what the
// running plan payment comes to a month (services/ownerOverview.js agencyValue); credits and mid-period extra seats never count in it.
// agency_months keeps each month's paying agencies (monthsJob). Test agencies are kept there and left out when read.
"use strict";

const Insight = require("./ownerInsight");
const Overview = require("./ownerOverview");
const Billing = require("./billing");
const { usdToEgp } = require("./adminBoard");
const Plans = require("../domain/plans");
const Stages = require("../domain/leadStages");
const { withTransaction } = require("../lib/db");
const { notTest } = require("../lib/testAgencies");

const DAY = 24 * 3600 * 1000;
const real = (r) => r.approval === "approved" && !r.isTest;
const sum = (list, key = "egp") => list.reduce((n, x) => n + x[key], 0);

/** "2026-12" plus n months. */
function shiftMonth(month, n) {
  const [y, m] = month.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1 + n, 1)).toISOString().slice(0, 7);
}
const monthOf = (now) => Stages.cairoDay(now).slice(0, 7);

/** The agencies paying now, from ownerInsight.rows(): [{ id, name, plan, egp }]. */
const payingNow = (rows) => rows.filter((r) => real(r) && r.monthlyEgp > 0).map((r) => ({ id: r.id, name: r.name, plan: r.plan, egp: r.monthlyEgp }));

/** How the monthly value went from one list of paying agencies to another: { start, new, upgraded, downgraded, lost, end } (amounts positive). */
function movement(before, after) {
  const was = new Map(before.map((a) => [a.id, a]));
  const is = new Map(after.map((a) => [a.id, a]));
  const move = (items) => ({ egp: sum(items), items: items.sort((a, b) => b.egp - a.egp || a.name.localeCompare(b.name)) });
  const both = after.filter((a) => was.has(a.id)).map((a) => ({ id: a.id, name: a.name, egp: a.egp - was.get(a.id).egp }));
  const item = ({ id, name, egp }) => ({ id, name, egp });
  return {
    start: sum(before),
    new: move(after.filter((a) => !was.has(a.id)).map(item)),
    upgraded: move(both.filter((a) => a.egp > 0)),
    downgraded: move(both.filter((a) => a.egp < 0).map((a) => ({ ...a, egp: -a.egp }))),
    lost: move(before.filter((a) => !is.has(a.id)).map(item)),
    end: sum(after)
  };
}

/**
 * The kept months from `since` ("YYYY-MM") up to last month, with the live agencies as the current one:
 * Map month → [{ id, name, plan, egp }]. A month with nobody paying is missing.
 */
async function months(pool, rows, { since, now = new Date() }) {
  const month = monthOf(now);
  const { rows: kept } = await pool.query(
    `SELECT to_char(m.month, 'YYYY-MM') AS month, m.agency_id AS id, a.name, m.plan, m.monthly_egp AS egp FROM agency_months m JOIN agencies a ON a.id = m.agency_id
      WHERE NOT a.is_test AND m.month >= $1::date AND m.month < $2::date`,
    [`${since}-01`, `${month}-01`]
  );
  const out = new Map();
  for (const { month: key, ...a } of kept) out.set(key, [...(out.get(key) || []), a]);
  return out.set(month, payingNow(rows));
}

/** The first month with anyone paying ("YYYY-MM") or null: before it a change is unknown, not zero. */
async function firstMonth(pool) {
  const { rows } = await pool.query(`SELECT to_char(min(month), 'YYYY-MM') AS m FROM agency_months WHERE ${notTest("agency_months.agency_id")}`);
  return rows[0].m;
}

/** The last `n` months, oldest first: [{ month, collected, monthly }]. `kept` = months() that reaches back that far. */
async function trend(pool, kept, { n = 12, now = new Date() } = {}) {
  const month = monthOf(now);
  const first = shiftMonth(month, 1 - n);
  const { rows } = await pool.query(
    `SELECT to_char(confirmed_at AT TIME ZONE 'Africa/Cairo', 'YYYY-MM') AS month, sum(COALESCE(received_egp, amount_egp))::int AS egp FROM payments
      WHERE status = 'confirmed' AND confirmed_at >= $1 AND confirmed_at <= $2 AND ${notTest("payments.agency_id")} GROUP BY 1`,
    [Stages.cairoMidnight(`${first}-01`).toISOString(), now.toISOString()]
  );
  const paid = new Map(rows.map((r) => [r.month, r.egp]));
  return Array.from({ length: n }, (_, i) => shiftMonth(first, i)).map((m) => ({ month: m, collected: paid.get(m) || 0, monthly: sum(kept.get(m) || []) }));
}

/** The Money page (docs: the owner dashboard's GET /platform/money). */
async function load(pool, { now = new Date(), rows = null } = {}) {
  const data = rows || (await Insight.rows(pool, { now }));
  const month = monthOf(now);
  const monthStart = Stages.cairoMonthStart(now).toISOString();
  const kept = await months(pool, data, { since: shiftMonth(month, -11), now });
  const since30 = new Date(now.getTime() - 30 * DAY).toISOString();
  const [line, { rows: [cost] }, pending, { rows: paid }, { rows: [payOps] }] = await Promise.all([
    trend(pool, kept, { now }),
    pool.query(
      `WITH ai AS (
         SELECT o.agency_id AS id, a.name,
                sum(o.estimated_cost_usd) FILTER (WHERE o.created_at >= $1) AS usd_30,
                sum(o.estimated_cost_usd) FILTER (WHERE o.created_at >= $2) AS usd_month
           FROM operation_logs o
           LEFT JOIN agencies a ON a.id = o.agency_id
          WHERE o.model_used IS NOT NULL
            AND o.created_at >= LEAST($1::timestamptz, $2::timestamptz)
            AND o.created_at <= $3
            AND NOT COALESCE(a.is_test, false)
          GROUP BY o.agency_id, a.name
       )
       SELECT coalesce((SELECT sum(usd_month) FROM ai), 0)::float AS ai_usd,
              (SELECT coalesce(sum(amount_egp), 0)::float FROM fixed_costs WHERE month = $4::date) AS fixed,
              coalesce((SELECT json_agg(t ORDER BY t.usd DESC, t.name) FROM (SELECT id, name, usd_30::float AS usd FROM ai WHERE id IS NOT NULL AND name IS NOT NULL AND usd_30 > 0 ORDER BY usd_30 DESC, name LIMIT 20) t), '[]'::json) AS top`,
      [since30, monthStart, now.toISOString(), `${month}-01`]
    ),
    Billing.pendingPayments(pool),
    pool.query(`SELECT agency_id, sum(COALESCE(received_egp, amount_egp))::int AS egp FROM payments WHERE status = 'confirmed' AND confirmed_at >= $1 AND ${notTest("payments.agency_id")} GROUP BY 1`, [since30]),
    pool.query(
      `SELECT count(*)::int AS total,
              count(*) FILTER (WHERE status = 'confirmed')::int AS confirmed,
              count(*) FILTER (WHERE status = 'cancelled' AND cancel_reason = 'expired')::int AS expired,
              count(*) FILTER (WHERE status = 'rejected')::int AS rejected,
              avg(EXTRACT(EPOCH FROM (confirmed_at - COALESCE(proof_at, created_at))) / 3600.0)
                FILTER (WHERE status = 'confirmed' AND NOT gift AND confirmed_at IS NOT NULL AND confirmed_at >= COALESCE(proof_at, created_at))::float AS avg_hours
         FROM payments
        WHERE created_at >= $1 AND ${notTest("payments.agency_id")}`,
      [new Date(now.getTime() - 90 * DAY).toISOString()]
    )
  ]);
  const ai = cost.top;
  const now_ = kept.get(month);
  const collected = line[line.length - 1].collected;
  const aiEgp = Math.round(cost.ai_usd * usdToEgp());
  const fixedEgp = Math.round(cost.fixed);
  const paidBy = new Map(paid.map((r) => [r.agency_id, r.egp]));
  const value = Overview.monthlyValue(data.filter(real).map((r) => r.record));
  return {
    month, collected, monthly: sum(now_),
    movement: movement(kept.get(shiftMonth(month, -1)) || [], now_),
    aiEgp, fixedEgp, profit: collected - aiEgp - fixedEgp,
    // The month as the paying plans are worth it, so a yearly payment does not swing it.
    monthlyProfit: sum(now_) - aiEgp - fixedEgp,
    byPlan: value.byPlan.map((p) => ({ ...p, name: { ar: p.name[0], en: p.name[1] } })),
    costs: ai.map((a) => {
      const aiCost = Math.round(a.usd * usdToEgp());
      const paidEgp = paidBy.get(a.id) || 0;
      return { id: a.id, name: a.name, aiEgp: aiCost, paidEgp, netEgp: paidEgp - aiCost, monthlyEgp: now_.find((x) => x.id === a.id)?.egp || 0 };
    }),
    paymentStats: {
      total: payOps?.total || 0,
      confirmed: payOps?.confirmed || 0,
      expired: payOps?.expired || 0,
      rejected: payOps?.rejected || 0,
      avgHours: payOps?.avg_hours != null ? Math.round(payOps.avg_hours * 10) / 10 : null,
      expiredPct: payOps?.total ? Math.round((100 * payOps.expired) / payOps.total) : 0,
      rejectedPct: payOps?.total ? Math.round((100 * payOps.rejected) / payOps.total) : 0
    },
    trend: line,
    pending: pending.filter((p) => !p.is_test).map((p) => ({ id: String(p.id), agencyId: p.agency_id, agencyName: p.agency_name, kind: p.kind, plan: p.plan || null, months: p.months, proofRef: p.proof_ref || null, reported: Boolean(p.proof_at), refUsed: Boolean(p.ref_used), hasImage: Boolean(p.has_image), amountEgp: Number(p.amount_egp), reference: p.reference, at: new Date(p.created_at).toISOString() }))
  };
}

/** Writes who pays this month and how much: agencies that stopped paying leave the month, so a closed month is its last state. */
async function saveMonth(pool, { now = new Date() } = {}) {
  const month = `${monthOf(now)}-01`;
  const list = (await require("./ownerAgencies").list(pool, { now })).filter((a) => a.approval === "approved").map((a) => ({ id: a.id, plan: Plans.planById(a.plan)?.id, egp: Overview.agencyValue(a) })).filter((a) => a.egp !== null && a.plan);
  const ids = list.map((a) => a.id);
  await withTransaction(pool, async (client) => {
    await client.query("DELETE FROM agency_months WHERE month = $1::date AND NOT (agency_id = ANY($2::uuid[]))", [month, ids]);
    await client.query(
      `INSERT INTO agency_months (month, agency_id, plan, monthly_egp) SELECT $1::date, x.id, x.plan, x.egp FROM unnest($2::uuid[], $3::text[], $4::int[]) AS x(id, plan, egp)
       ON CONFLICT (month, agency_id) DO UPDATE SET plan = EXCLUDED.plan, monthly_egp = EXCLUDED.monthly_egp`,
      [month, ids, list.map((a) => a.plan), list.map((a) => a.egp)]
    );
  });
  return list.length;
}

/** Hourly, so a payment on the last evening of a month is in that month. */
const monthsJob = () => ({ name: "agency_months", everyMs: 60 * 60 * 1000, run: async ({ pool, now }) => ({ counts: { paying: await saveMonth(pool, { now }) } }) });

module.exports = { shiftMonth, monthOf, payingNow, movement, months, firstMonth, trend, load, saveMonth, monthsJob };
