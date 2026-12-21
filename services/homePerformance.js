"use strict";

const Leads = require("./leads");
const Stages = require("../domain/leadStages");

const tabs = Object.fromEntries(Stages.STAGES.map((stage) => [stage, { stage }]));

async function leadStages(pool, actor, { created = null, now = new Date() } = {}) {
  const counts = await Leads.countTabs(pool, actor, { created }, tabs, { now });
  return Object.entries(counts)
    .filter(([stage]) => created || (!Stages.isClosed(stage)))
    .map(([stage, count]) => ({ stage, count }));
}

async function advisoryTarget(pool, actor, scope, now = new Date()) {
  const Authz = require("../lib/authz");
  if (scope === "team" || (scope === "agency" && !Authz.isAgencyOwner(actor)) || Authz.isDataEntry(actor)) return null;
  const Targets = require("./targets");
  const { start } = Targets.monthOf(now);
  const result = await Targets.summary(pool, actor, { now, group: scope === "agency" });
  return result.target_deals !== null || result.target_commission !== null
    ? { ...result, from: start.toISOString(), to: now.toISOString() }
    : null;
}

async function closingSeries(pool, actor, scope, range) {
  const Vis = require("../lib/visibility");
  const fromMs = Date.parse(range.from);
  const toMs = Date.parse(range.to);
  const span = Math.max(0, toMs - fromMs);
  const sameDayToday = Stages.cairoDay(new Date(fromMs)) === Stages.cairoDay(new Date(toMs)) &&
    Stages.toCairoLocal(new Date(fromMs)).endsWith("T00:00");
  const prevSinceDate = sameDayToday ? Stages.cairoDayAt(new Date(fromMs), -1, 0) : new Date(fromMs - span);
  const prevUntilDate = sameDayToday ? new Date(Math.min(prevSinceDate.getTime() + span, fromMs)) : new Date(fromMs);
  const args = [actor.agency_id, range.from, range.to, prevSinceDate.toISOString(), prevUntilDate.toISOString()];
  const DealCounted = require("../lib/dealCounted");
  const at = DealCounted.countedAt("d");
  const where = ["d.agency_id = $1", DealCounted.counted("d"), `((${at} >= $2 AND ${at} < $3) OR (${at} >= $4 AND ${at} < $5))`];
  require("../lib/homeClosingScope").addClosingScope(where, args, actor, scope);
  const { rows } = await pool.query(
    `SELECT (${at} AT TIME ZONE 'Africa/Cairo')::date::text AS day, ${at} >= $2 AS current,
            count(*) FILTER (WHERE d.deal_type = 'sale' AND d.market = 'primary')::int AS primary,
            count(*) FILTER (WHERE d.deal_type = 'sale' AND d.market = 'resale')::int AS resale,
            count(*) FILTER (WHERE d.deal_type = 'rent')::int AS leases,
            count(*) FILTER (WHERE d.deal_type = 'sale')::int AS sales
       FROM deals d LEFT JOIN leads l ON l.id = d.lead_id AND l.agency_id = d.agency_id
       WHERE ${where.join(" AND ")} AND ${Vis.leads("l")} GROUP BY 1, 2 ORDER BY 1`,
    args
  );
  const days = [];
  for (let d = Stages.cairoDay(new Date(range.from)); d <= Stages.cairoDay(new Date(range.to)); d = require("../domain/assistantRouter").addCairoDaysYmd(d, 1)) days.push(d);
  const byDay = new Map(rows.filter((row) => row.current).map((row) => [row.day, row]));
  const earlier = rows.filter((row) => !row.current);
  return Object.fromEntries(["primary", "resale", "leases", "sales"].map((key) => {
    const values = days.map((day) => byDay.get(day)?.[key] ?? 0);
    return [key, { values, total: values.reduce((sum, count) => sum + count, 0),
      previous: earlier.reduce((sum, row) => sum + row[key], 0) }];
  }));
}

async function developerPerformance(pool, actor, range, now = new Date()) {
  const Commissions = require("./commissions");
  const [period, live] = await Promise.all([
    Commissions.pageCommissions(pool, actor, { ...range, now, trackedOnly: true, summaryOnly: true }),
    Commissions.pageCommissions(pool, actor, { now, trackedOnly: true, summaryOnly: true })
  ]);
  return { ...range, expected: period.totals.expected, count: period.totals.count,
    claimable: live.totals.claimableCount, overdue: live.totals.overdue };
}

function moneyFigure(range, amounts, agency) {
  const { estimateEgp, decimalAmount } = require("../domain/dealMoney");
  const egp = estimateEgp(amounts, agency?.rates);
  const currencies = Object.entries(amounts).map(([currency, amount]) => {
    const rate = egp.appliedRates[currency];
    const rateSavedAt = rate && Array.isArray(agency?.rate_log)
      ? [...agency.rate_log].reverse().find((entry) => entry.changes?.some((change) => change.currency === currency))?.at
      : null;
    return { currency, amount: decimalAmount(amount, currency), rate: rate ?? null, rateSavedAt: rateSavedAt || null,
      egp: currency === "EGP" || rate ? decimalAmount(estimateEgp({ [currency]: amount }, agency?.rates).totalMinor, "EGP") : null };
  });
  return { ...range, display: decimalAmount(egp.totalMinor, "EGP") + " EGP", missing: egp.missing,
    original: currencies.map(({ currency, amount }) => amount + " " + currency), currencies };
}

async function cashActivity(pool, actor, range, { metric = null, offset = 0 } = {}) {
  const { isAgencyOwner } = require("../lib/authz");
  if (!isAgencyOwner(actor)) return null;
  const { decimalAmount } = require("../domain/dealMoney");
  const fromDay = Stages.cairoDay(new Date(range.from));
  const untilLocal = Stages.toCairoLocal(new Date(range.to));
  const untilDay = untilLocal.endsWith("T00:00") ? untilLocal.slice(0, 10) :
    require("../domain/assistantRouter").addCairoDaysYmd(untilLocal.slice(0, 10), 1);
  const cte = [
    "WITH cash AS (",
    "SELECT e.id::text, d.ref, e.on_date AS day, b.currency, e.amount_minor AS amount,",
    "CASE WHEN e.kind = 'collection' THEN 'received' ELSE 'paid' END AS metric",
    "FROM deal_money_entries e JOIN deal_money_balances b ON b.id = e.balance_id AND b.agency_id = e.agency_id",
    "JOIN deals d ON d.id = b.deal_id AND d.agency_id = e.agency_id",
    "WHERE e.agency_id = $1 AND e.voided_at IS NULL AND ((e.kind = 'collection' AND e.confirmed_at IS NOT NULL)",
    "OR e.kind IN ('broker_payout', 'external_payout'))",
    "UNION ALL",
    "SELECT h.id::text, d.ref, h.received_on, b.currency, h.amount_minor, 'received'",
    "FROM deal_money_handovers h JOIN deal_money_entries e ON e.id = h.entry_id",
    "JOIN deal_money_balances b ON b.id = e.balance_id AND b.agency_id = e.agency_id",
    "JOIN deals d ON d.id = b.deal_id AND d.agency_id = e.agency_id",
    "WHERE e.agency_id = $1 AND e.voided_at IS NULL AND e.confirmed_at IS NULL",
    "UNION ALL",
    "SELECT c.id::text || ':' || p.ordinality, d.ref, (p.value->>'on')::date, 'EGP', (p.value->>'amount')::numeric * 100, 'received'",
    "FROM commissions c JOIN deals d ON d.id = c.deal_id AND d.agency_id = c.agency_id",
    "CROSS JOIN LATERAL jsonb_array_elements(c.payments) WITH ORDINALITY p(value, ordinality)",
    "WHERE c.agency_id = $1 AND p.value ? 'amount' AND p.value ? 'on'",
    ") SELECT"
  ].join(" ");
  const baseParams = [actor.agency_id, fromDay, untilDay];
  const window = " FROM cash WHERE day >= $2::date AND day < $3::date";
  if (metric) {
    const { rows } = await pool.query(cte + " id, ref, day::text, currency, amount::text" + window +
      " AND metric = $4 ORDER BY day DESC, id LIMIT 31 OFFSET $5", [...baseParams, metric, offset]);
    return { items: rows.slice(0, 30).map((row) => ({ ...row, amount: decimalAmount(row.amount, row.currency) })),
      more: rows.length > 30 };
  }
  const [{ rows }, { rows: [agency] }] = await Promise.all([
    pool.query(cte + " metric, currency, SUM(amount)::text AS amount" + window + " GROUP BY metric, currency", baseParams),
    pool.query("SELECT crm_settings->'fx' AS rates, crm_settings->'fx_log' AS rate_log FROM agencies WHERE id = $1", [actor.agency_id])
  ]);
  return Object.fromEntries(["received", "paid"].map((key) => {
    const amounts = Object.fromEntries(rows.filter((row) => row.metric === key).map((row) => [row.currency, row.amount]));
    return [key, moneyFigure(range, amounts, agency)];
  }));
}

async function bookedCommission(pool, actor, range) {
  if (!require("../lib/authz").isAgencyOwner(actor)) return null;
  const { BOOKED } = require("../lib/homeClosingScope");
  const DealCounted = require("../lib/dealCounted");
  const Vis = require("../lib/visibility");
  const [{ rows }, { rows: [agency] }] = await Promise.all([
    pool.query(
      `WITH eligible AS (
         SELECT d.id, d.agency_id, d.commission_total, d.external_share
           FROM deals d LEFT JOIN leads l ON l.id = d.lead_id AND l.agency_id = d.agency_id
          WHERE d.agency_id = $1 AND ${DealCounted.countedIn("d", "$2", "$3")} AND ${BOOKED} AND ${Vis.leads("l")}
       ), amounts AS (
         SELECT b.currency, b.agreed_minor::numeric - b.external_minor AS amount
           FROM deal_money_balances b JOIN eligible d ON d.id = b.deal_id AND d.agency_id = b.agency_id
         UNION ALL
         SELECT 'EGP', (d.commission_total::numeric - d.external_share) * 100
           FROM eligible d
          WHERE NOT EXISTS (SELECT 1 FROM deal_money_balances b WHERE b.deal_id = d.id AND b.agency_id = d.agency_id)
       ) SELECT currency, sum(amount)::text AS amount FROM amounts GROUP BY currency`,
      [actor.agency_id, range.from, range.to]
    ),
    pool.query("SELECT crm_settings->'fx' AS rates, crm_settings->'fx_log' AS rate_log FROM agencies WHERE id = $1", [actor.agency_id])
  ]);
  const amounts = Object.fromEntries(rows.map((row) => [row.currency, row.amount]));
  return moneyFigure(range, amounts, agency);
}

async function personalCommission(pool, actor, range) {
  const DealCounted = require("../lib/dealCounted");
  const Vis = require("../lib/visibility");
  const [{ rows }, { rows: [agency] }] = await Promise.all([
    pool.query(
      `WITH eligible AS (
        SELECT d.id, d.agency_id, s.amount FROM deals d
        JOIN deal_splits s ON s.agency_id = d.agency_id AND s.deal_id = d.id AND s.broker_id = $2
        LEFT JOIN leads l ON l.id = d.lead_id AND l.agency_id = d.agency_id
        WHERE d.agency_id = $1 AND ${DealCounted.countedIn("d", "$3", "$4")} AND ${Vis.leads("l")}
      ), amounts AS (
        SELECT b.currency, a.credit_minor::numeric AS amount FROM deal_money_balances b
        JOIN eligible d ON d.id = b.deal_id AND d.agency_id = b.agency_id
        JOIN deal_money_allocations a ON a.balance_id = b.id AND a.agency_id = b.agency_id AND a.broker_id = $2
        UNION ALL
        SELECT 'EGP', d.amount::numeric * 100 FROM eligible d
        WHERE NOT EXISTS (SELECT 1 FROM deal_money_balances b WHERE b.deal_id = d.id AND b.agency_id = d.agency_id)
      ) SELECT currency, sum(amount)::text AS amount FROM amounts GROUP BY currency`,
      [actor.agency_id, actor.id, range.from, range.to]
    ),
    pool.query("SELECT crm_settings->'fx' AS rates, crm_settings->'fx_log' AS rate_log FROM agencies WHERE id = $1", [actor.agency_id])
  ]);
  const amounts = Object.fromEntries(rows.map((row) => [row.currency, row.amount]));
  return moneyFigure(range, amounts, agency);
}

async function coldOutputs(pool, actor, scope, range, { kind = null, offset = 0 } = {}) {
  const Authz = require("../lib/authz");
  if ((scope === "agency" && !Authz.isManager(actor)) ||
      (scope === "team" && !Authz.isTeamLead(actor)) || !["agency", "team", "me"].includes(scope)) return null;
  const args = [actor.agency_id, range.from, range.to];
  const where = ["e.agency_id = $1", "e.occurred_at >= $2 AND e.occurred_at < $3", "e.kind IN ('lead_created', 'unit_created')"];
  if (scope === "me") where.push("e.broker_id = $" + args.push(actor.id));
  if (scope === "team") where.push("b.team_lead_id = $" + args.push(actor.id) + " AND b.id <> b.team_lead_id");
  if (kind) where.push("e.kind = $" + args.push(kind));
  const source = " FROM cold_call_run_events e JOIN cold_call_runs r ON r.id = e.run_id AND r.agency_id = e.agency_id" +
    " JOIN cold_call_sheets s ON s.id = r.sheet_id AND s.agency_id = e.agency_id" +
    " LEFT JOIN brokers b ON b.id = e.broker_id AND b.agency_id = e.agency_id WHERE " + where.join(" AND ");
  if (kind) {
    const { rows } = await pool.query("SELECT e.id, e.occurred_at, s.title AS sheet, b.name AS broker" + source +
      " ORDER BY e.occurred_at DESC, e.id LIMIT 31 OFFSET $" + args.push(offset), args);
    return { items: rows.slice(0, 30), more: rows.length > 30 };
  }
  const { rows: [counts] } = await pool.query(
    "SELECT count(*) FILTER (WHERE e.kind = 'lead_created')::int AS leads, count(*) FILTER (WHERE e.kind = 'unit_created')::int AS units" + source, args);
  return { ...range, scope, ...counts };
}

module.exports = { leadStages, advisoryTarget, closingSeries, developerPerformance, cashActivity, bookedCommission, personalCommission, coldOutputs, moneyFigure };
