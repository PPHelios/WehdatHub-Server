"use strict";

const { isAgencyOwner, isDataEntry, isManager, isTeamLead } = require("../lib/authz");
const { withTransaction } = require("../lib/db");
const { isId } = require("../lib/dealScope");
const { decimalAmount, estimateEgp, latinDigits, parseMinor, payoutOwed } = require("../domain/dealMoney");
const { monthOf } = require("./targets");
const { toCairoLocal } = require("../domain/leadStages");

const PAYERS = new Set(["client", "buyer", "seller", "developer", "other"]);
const CURRENCIES = new Set(["EGP", "USD", "EUR"]); // what a new commission can be agreed in
const COLLECTED = `COALESCE(sum(CASE WHEN e.confirmed_at IS NOT NULL THEN e.amount_minor
  ELSE (SELECT COALESCE(sum(h.amount_minor), 0) FROM deal_money_handovers h WHERE h.entry_id = e.id) END), 0)`;
const DEVELOPER_COLLECTED = "CASE WHEN c.id IS NOT NULL THEN LEAST(b.agreed_minor::numeric, c.paid_amount::numeric * 100) END";

async function agencyOffersDelegation(db, actor) {
  const ws = actor.workspace || await require("../lib/workspace").stateOf(db, actor.agency_id, { role: actor.role });
  return require("../domain/segments").allows(ws, "financeDelegation");
}

async function canRecordMoney(db, actor) {
  if (isManager(actor)) return true;
  if (isDataEntry(actor)) return false;
  const { rows: [row] } = await db.query(
    "SELECT can_record_money FROM brokers WHERE id = $1 AND agency_id = $2 AND is_active",
    [actor.id, actor.agency_id]
  );
  return Boolean(row?.can_record_money && await agencyOffersDelegation(db, actor));
}

async function setMoneyPermission(db, actor, brokerId, enabled) {
  if (!isAgencyOwner(actor)) return { error: "forbidden" };
  if (!isId(brokerId)) return { error: "not_found" };
  if (enabled && !await agencyOffersDelegation(db, actor)) return { error: "plan_feature" };
  const { rows } = await db.query(
    `UPDATE brokers SET can_record_money = $3 WHERE agency_id = $1 AND id = $2
      AND is_active AND lower(role) IN ('broker', 'agent', 'team_lead') RETURNING id`,
    [actor.agency_id, brokerId, enabled]
  );
  return rows.length ? { ok: true } : { error: "not_found" };
}

async function moneyDeal(db, actor, ref) {
  const key = require("./deals").parseRef(ref);
  if (!key || !await canRecordMoney(db, actor)) return null;
  const { rows } = await db.query("SELECT id, ref, status FROM deals WHERE agency_id = $1 AND ref = $2", [actor.agency_id, key]);
  return rows[0] || null;
}

async function brokerRate(db, actor, brokerId, input) {
  if (!isManager(actor)) return { error: "forbidden" };
  if (!isId(brokerId)) return { error: "not_found" };
  const fields = "commission_rate_pct::text, target_deals, target_commission::text, can_record_money";
  let sql = `SELECT ${fields} FROM brokers WHERE agency_id = $1 AND id = $2 AND is_active`;
  const params = [actor.agency_id, brokerId];
  if (input !== undefined) {
    const rank = await require("../lib/authz").memberDenied(db, actor, brokerId);
    if (rank) return rank;
    const rate = String(input.rate ?? "").trim();
    const minor = rate ? parseMinor(rate, "EGP") : null;
    if (rate && (minor === null || minor > 10000n)) return { error: "invalid_rate" };
    sql = `UPDATE brokers SET commission_rate_pct = $3 WHERE agency_id = $1 AND id = $2 AND is_active RETURNING ${fields}`;
    params.push(rate || null);
  }
  const { rows: [row] } = await db.query(sql, params);
  return row ? { ok: true, rate: row.commission_rate_pct, deals: row.target_deals, commission: row.target_commission,
    canRecordMoney: row.can_record_money, canDelegate: isAgencyOwner(actor) && await agencyOffersDelegation(db, actor) } : { error: "not_found" };
}

async function financeDefaults(db, actor, input) {
  if (input !== undefined && !isAgencyOwner(actor)) return { error: "forbidden" };
  const kinds = ["resale", "rental", "developer"];
  if (input !== undefined) {
    const presets = {};
    const { parseCommission } = require("../lib/deals");
    for (const kind of kinds) {
      const value = String(input[kind] ?? "").trim();
      if (value) {
        const parsed = parseCommission(value);
        if (!parsed || value.length > 30 || (parsed.mode === "pct" && (parsed.pct <= 0 || parsed.pct > 100))) return { error: "invalid", field: kind };
        presets[kind] = value;
      }
    }
    const rate = String(input.defaultRate ?? "").trim();
    const minor = rate ? parseMinor(rate, "EGP") : null;
    if (rate && (minor === null || minor > 10000n)) return { error: "invalid_rate" };
    await db.query(
      `UPDATE agencies SET crm_settings = crm_settings || jsonb_build_object('deal_presets', $2::jsonb),
         default_broker_rate_pct = $3 WHERE id = $1`,
      [actor.agency_id, JSON.stringify(presets), rate || null]
    );
    return { ok: true, presets, defaultRate: rate || null };
  }
  const { rows: [agency] } = await db.query(
    "SELECT crm_settings->'deal_presets' AS presets, default_broker_rate_pct::text AS rate FROM agencies WHERE id = $1",
    [actor.agency_id]
  );
  return { ok: true, presets: agency?.presets ?? {}, ...(isManager(actor) ? { defaultRate: agency?.rate ?? null } : {}) };
}

async function lockDeal(db, actor, dealId) {
  const { rows } = await db.query(
    "SELECT id, ref, status, closing_broker_id, commission_total::text, external_share::text, finance_reference_rates FROM deals WHERE id = $1 AND agency_id = $2 FOR UPDATE",
    [dealId, actor.agency_id]
  );
  return rows[0];
}

async function queueMoneyNotice(db, agencyId, ref, event, entryId, brokerId, now) {
  const { rows } = await db.query(
    `SELECT * FROM brokers WHERE agency_id = $1 AND is_active
      AND (($2::uuid IS NOT NULL AND id = $2) OR ($2 IS NULL AND lower(role) IN ('owner', 'manager', 'admin')))`,
    [agencyId, brokerId]
  );
  const titles = {
    handover_pending: ["تحصيل مستني الاستلام", "Collection awaiting handover"],
    handover_received: ["المكتب أكد استلام التحصيل", "Office confirmed a collection"],
    payout_recorded: ["دفعة عمولة اتسجلت لك", "A commission payout was recorded for you"]
  };
  for (const broker of rows) {
    await require("../lib/notifications").notifyBroker(db, broker, {
      kind: "money_activity", dedupeKey: `money:${event}:${entryId}`,
      title: titles[event][broker.preferred_lang === "en" ? 1 : 0],
      url: `/app/deals/D-${String(ref).padStart(4, "0")}#deal-money`, defer: true, now
    });
  }
}

async function addBalance(pool, actor, dealId, { payer, currency, amount, idem, linkDeveloper = false } = {}) {
  if (!isManager(actor)) return { error: "forbidden" };
  if (!linkDeveloper && !CURRENCIES.has(currency)) return { error: "invalid", field: "currency" };
  let minor = parseMinor(amount, currency);
  if (!isId(dealId) || !PAYERS.has(payer) || (!linkDeveloper && (minor === null || minor <= 0n)) ||
      (idem != null && !/^[\w-]{8,100}$/.test(idem))) return { error: "invalid" };
  return withTransaction(pool, async (db) => {
    const deal = await lockDeal(db, actor, dealId);
    if (!deal) return { error: "not_found" };
    if (idem != null) {
      const { rows: [prior] } = await db.query(
        "SELECT *, agreed_minor::text, external_minor::text FROM deal_money_balances WHERE deal_id = $1 AND agency_id = $2 AND idem_key = $3",
        [dealId, actor.agency_id, idem]
      );
      if (prior) return prior.payer === payer && prior.currency === currency && prior.agreed_minor === minor.toString()
        ? { ok: true, balance: prior, duplicate: true } : { error: "conflict" };
    }
    if (!["signed", "paid"].includes(deal.status)) return { error: "state" };
    // An amount typed by hand (or the developer tracker) replaces the automatic per-side amounts that have nothing recorded yet.
    await require("./dealSides").clearSideBalances(db, actor.agency_id, dealId);
    let commissionId = null;
    if (payer === "developer") {
      const { rows: [tracked] } = await db.query(
        "SELECT id, expected_amount::text, status FROM commissions WHERE agency_id = $1 AND deal_id = $2 FOR UPDATE",
        [actor.agency_id, dealId]
      );
      if (tracked && !linkDeveloper) return { error: "use_developer_tracker" };
      if (linkDeveloper) {
        if (!tracked || tracked.status === "cancelled" || BigInt(tracked.expected_amount) <= 0n) return { error: "state" };
        const { rows: [prior] } = await db.query(
          "SELECT *, agreed_minor::text, external_minor::text FROM deal_money_balances WHERE agency_id = $1 AND commission_id = $2",
          [actor.agency_id, tracked.id]
        );
        if (prior) return { ok: true, balance: prior, duplicate: true };
        commissionId = tracked.id;
        minor = BigInt(tracked.expected_amount) * 100n;
      }
    }
    const written = await writeBalance(db, actor.agency_id, deal, { payer, currency, minor, idem, commissionId });
    return written.error ? written : { ok: true, balance: written.balance };
  });
}

/** Writes one agreed amount and each broker's share of it (pro rata to the deal's shares; the closer takes the rounding). */
async function writeBalance(db, agencyId, deal, { payer, currency, minor, idem = null, commissionId = null }) {
  const { rows: splits } = await db.query(
    `SELECT s.broker_id, s.amount::text, COALESCE(s.finance_rate_pct, b.commission_rate_pct, a.default_broker_rate_pct, 100)::text AS rate,
            a.crm_settings->'fx' AS reference_rates
       FROM deal_splits s JOIN brokers b ON b.id = s.broker_id AND b.agency_id = s.agency_id
       JOIN agencies a ON a.id = s.agency_id
      WHERE s.deal_id = $1 AND s.agency_id = $2`,
    [deal.id, agencyId]
  );
  if (!splits.some((split) => split.broker_id === deal.closing_broker_id)) return { error: "state" };
  const original = BigInt(deal.commission_total);
  if (original <= 0n) return { error: "state" };
  const external = minor * BigInt(deal.external_share) / original;
  const allocations = splits.map((split) => ({ ...split, credit: minor * BigInt(split.amount) / original }));
  const closer = allocations.find((allocation) => allocation.broker_id === deal.closing_broker_id);
  closer.credit += minor - external - allocations.reduce((total, allocation) => total + allocation.credit, 0n);
  const { rows } = await db.query(
    `INSERT INTO deal_money_balances (agency_id, deal_id, payer, currency, agreed_minor, external_minor, idem_key, commission_id)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING *, agreed_minor::text, external_minor::text`,
    [agencyId, deal.id, payer, currency, minor.toString(), external.toString(), idem ?? null, commissionId]
  );
  for (const allocation of allocations) {
    const rate = parseMinor(allocation.rate, "EGP");
    const earnings = allocation.credit * rate / 10000n;
    const reference = estimateEgp({ [currency]: allocation.credit }, deal.finance_reference_rates ?? allocation.reference_rates);
    const creditEgp = reference.missing.length || BigInt(reference.totalMinor) > 9223372036854775807n ? null : reference.totalMinor;
    await db.query(
      `INSERT INTO deal_money_allocations (balance_id, agency_id, broker_id, credit_minor, rate_pct, earn_minor, credit_egp_minor, credit_egp_rate)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [rows[0].id, agencyId, allocation.broker_id, allocation.credit.toString(), allocation.rate, earnings.toString(),
        creditEgp, creditEgp === null ? null : currency === "EGP" ? "1" : reference.appliedRates[currency]]
    );
  }
  return { balance: rows[0] };
}

async function recordCollection(pool, actor, dealId, balanceId, input = {}, now = new Date()) {
  if (!isId(dealId) || !isId(balanceId) || !/^[\w-]{8,100}$/.test(input.idem || "")) return { error: "invalid" };
  const today = toCairoLocal(now).slice(0, 10);
  const date = input.onDate ?? today;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || date < "1900-01-01" || date > today) return { error: "invalid", field: "onDate" };
  const instant = new Date(date + "T00:00:00Z");
  if (!Number.isFinite(+instant) || instant.toISOString().slice(0, 10) !== date) return { error: "invalid", field: "onDate" };
  return withTransaction(pool, async (db) => {
    const deal = await lockDeal(db, actor, dealId);
    if (!deal) return { error: "not_found" };
    const manager = await canRecordMoney(db, actor);
    if (!manager && deal.closing_broker_id !== actor.id) {
      const { rows: participants } = await db.query("SELECT 1 FROM deal_splits WHERE agency_id = $1 AND deal_id = $2 AND broker_id = $3", [actor.agency_id, dealId, actor.id]);
      if (!participants.length) return { error: "forbidden" };
    }
    const { rows: balances } = await db.query(
      `SELECT b.currency, b.payer, b.commission_id, b.agreed_minor::text,
        (SELECT COALESCE(sum(e.amount_minor), 0)::text FROM deal_money_entries e
         WHERE e.agency_id = b.agency_id AND e.balance_id = b.id AND e.kind = 'collection' AND e.voided_at IS NULL) AS recorded
       FROM deal_money_balances b WHERE b.id = $1 AND b.agency_id = $2 AND b.deal_id = $3`,
      [balanceId, actor.agency_id, dealId]
    );
    const balance = balances[0];
    if (!balance) return { error: "not_found" };
    if (balance.commission_id) return { error: "use_developer_tracker" };
    if (!manager && balance.payer === "developer") return { error: "forbidden" };
    const minor = parseMinor(input.amount, balance.currency);
    if (minor === null || minor <= 0n) return { error: "invalid", field: "amount" };
    const key = `collection:${actor.id}:${balanceId}:${input.idem}`;
    const { rows: prior } = await db.query(
      "SELECT id, amount_minor::text, on_date::text FROM deal_money_entries WHERE agency_id = $1 AND idem_key = $2",
      [actor.agency_id, key]
    );
    if (prior[0]) {
      return prior[0].amount_minor === minor.toString() && prior[0].on_date === date
        ? { ok: true, id: prior[0].id, duplicate: true }
        : { error: "conflict" };
    }
    if (!["signed", "paid"].includes(deal.status)) return { error: "state" };
    if (BigInt(balance.recorded) + minor > BigInt(balance.agreed_minor)) return { error: "over_balance" };
    const { rows } = await db.query(
      `INSERT INTO deal_money_entries
         (agency_id, balance_id, kind, amount_minor, on_date, created_by, idem_key, confirmed_at, confirmed_by)
       VALUES ($1, $2, 'collection', $3, $4, $5, $6, CASE WHEN $7 THEN now() END, CASE WHEN $7 THEN $5::uuid END)
       RETURNING id`,
      [actor.agency_id, balanceId, minor.toString(), date, actor.id, key, manager]
    );
    if (!manager) await queueMoneyNotice(db, actor.agency_id, deal.ref, "handover_pending", rows[0].id, null, now);
    return { ok: true, id: rows[0].id, duplicate: false };
  });
}

async function confirmCollection(pool, actor, dealId, entryId, input = {}, now = new Date()) {
  if (!await canRecordMoney(pool, actor)) return { error: "forbidden" };
  if (!isId(dealId) || !isId(entryId)) return { error: "invalid" };
  const all = input.amount == null;
  if (!all && !/^[\w-]{8,100}$/.test(input.idem || "")) return { error: "invalid", field: "idem" };
  const key = all ? "remaining" : `partial:${input.idem}`;
  const today = toCairoLocal(now).slice(0, 10);
  const date = input.receivedOn ?? today;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || date > today) return { error: "invalid", field: "receivedOn" };
  const instant = new Date(date + "T00:00:00Z");
  if (!Number.isFinite(+instant) || instant.toISOString().slice(0, 10) !== date) return { error: "invalid", field: "receivedOn" };
  return withTransaction(pool, async (db) => {
    const deal = await lockDeal(db, actor, dealId);
    if (!deal) return { error: "not_found" };
    const { rows: [entry] } = await db.query(
      `SELECT e.id, e.confirmed_at, e.voided_at, e.created_by, e.amount_minor::text, e.on_date::text, b.currency FROM deal_money_entries e
        JOIN deal_money_balances b ON b.id = e.balance_id AND b.agency_id = e.agency_id
       WHERE e.id = $1 AND e.agency_id = $2 AND b.deal_id = $3 AND e.kind = 'collection'`,
      [entryId, actor.agency_id, dealId]
    );
    if (!entry) return { error: "not_found" };
    if (entry.voided_at) return { error: "state" };
    if (entry.confirmed_at) return all ? { ok: true, id: entry.id, duplicate: true } : { error: "state" };
    const requested = all ? null : parseMinor(input.amount, entry.currency);
    if (!all && (requested === null || requested <= 0n)) return { error: "invalid", field: "amount" };
    const { rows: [handovers] } = await db.query(
      `SELECT COALESCE(sum(amount_minor), 0)::text AS received,
              max(amount_minor) FILTER (WHERE idem_key = $2)::text AS prior_amount,
              max(received_on) FILTER (WHERE idem_key = $2)::text AS prior_date
         FROM deal_money_handovers WHERE entry_id = $1`,
      [entryId, key]
    );
    if (handovers.prior_amount !== null) {
      if ((!all && handovers.prior_amount !== requested.toString()) ||
          (input.receivedOn != null && handovers.prior_date !== date)) return { error: "conflict" };
      return { ok: true, id: entry.id, duplicate: true };
    }
    if (!["signed", "paid"].includes(deal.status)) return { error: "state" };
    if (date < entry.on_date) return { error: "invalid", field: "receivedOn" };
    const remaining = BigInt(entry.amount_minor) - BigInt(handovers.received);
    if (remaining === 0n && all) return { ok: true, id: entry.id, duplicate: true };
    const amount = requested ?? remaining;
    if (amount > remaining) return { error: "over_balance" };
    const { rows: [handover] } = await db.query(
      `INSERT INTO deal_money_handovers (entry_id, amount_minor, received_on, received_by, idem_key)
       VALUES ($1, $2, $3, $4, $5) RETURNING id`,
      [entryId, amount.toString(), date, actor.id, key]
    );
    await queueMoneyNotice(db, actor.agency_id, deal.ref, "handover_received", handover.id, entry.created_by, now);
    return { ok: true, id: entry.id, duplicate: false };
  });
}

async function listBalances(db, actor, dealId) {
  if (!await canRecordMoney(db, actor)) return { error: "forbidden" };
  if (!isId(dealId)) return { error: "invalid" };
  const { rows } = await db.query(
    `SELECT b.id, b.currency, b.payer, b.commission_id, b.agreed_minor::text, b.external_minor::text,
            COALESCE(c.due_on, b.due_on)::text AS due_on, COALESCE(c.remind_on, b.remind_on)::text AS remind_on,
            COALESCE(${DEVELOPER_COLLECTED}, collected)::text AS collected_minor,
            (recorded - collected)::text AS with_brokers_minor,
            (b.agreed_minor - COALESCE(${DEVELOPER_COLLECTED}, collected))::text AS outstanding_minor,
            (SELECT count(*)::int FROM deal_money_entries x WHERE x.balance_id = b.id AND x.agency_id = b.agency_id) AS entry_count
       FROM deal_money_balances b
       LEFT JOIN commissions c ON c.id = b.commission_id AND c.agency_id = b.agency_id
       CROSS JOIN LATERAL (
         SELECT COALESCE(sum(e.amount_minor), 0) AS recorded,
                ${COLLECTED} AS collected
           FROM deal_money_entries e
          WHERE e.balance_id = b.id AND e.agency_id = b.agency_id
            AND e.kind = 'collection' AND e.voided_at IS NULL
       ) cash
      WHERE b.agency_id = $1 AND b.deal_id = $2
      ORDER BY b.created_at, b.id`,
    [actor.agency_id, dealId]
  );
  const { rows: [developer] } = await db.query(
    "SELECT id FROM commissions WHERE agency_id = $1 AND deal_id = $2 AND status <> 'cancelled' AND expected_amount > 0",
    [actor.agency_id, dealId]
  );
  const developerCommissionId = developer?.id ?? null;
  const canConfigure = isManager(actor);
  if (!rows.length) return { ok: true, balances: rows, developerCommissionId, canConfigure };
  const { rows: pending } = await db.query(
    `SELECT e.id, e.balance_id, e.on_date::text, b.name AS collector_name,
            (e.amount_minor - COALESCE(h.received, 0))::text AS remaining_minor
       FROM deal_money_entries e JOIN brokers b ON b.id = e.created_by AND b.agency_id = e.agency_id
       LEFT JOIN LATERAL (
         SELECT sum(amount_minor) AS received FROM deal_money_handovers WHERE entry_id = e.id
       ) h ON true
      WHERE e.agency_id = $1 AND e.balance_id = ANY($2::uuid[])
        AND e.kind = 'collection' AND e.confirmed_at IS NULL AND e.voided_at IS NULL
        AND e.amount_minor > COALESCE(h.received, 0)
      ORDER BY e.on_date, e.id`,
    [actor.agency_id, rows.map((row) => row.id)]
  );
  const { rows: allocations } = await db.query(
    `SELECT a.balance_id, a.broker_id, b.name, a.earn_minor::text, a.rate_pct::text, a.exception_reason, a.scheduled_on::text,
            COALESCE(p.paid, 0)::text AS paid_minor
       FROM deal_money_allocations a JOIN brokers b ON b.id = a.broker_id AND b.agency_id = a.agency_id
       LEFT JOIN LATERAL (
         SELECT sum(e.amount_minor) AS paid FROM deal_money_entries e
          WHERE e.balance_id = a.balance_id AND e.broker_id = a.broker_id AND e.kind = 'broker_payout' AND e.voided_at IS NULL
       ) p ON true
      WHERE a.agency_id = $1 AND a.balance_id = ANY($2::uuid[])
      ORDER BY b.name, b.id`,
    [actor.agency_id, rows.map((row) => row.id)]
  );
  const balances = new Map(rows.map((row) => [row.id, row]));
  for (const allocation of allocations) {
    const balance = balances.get(allocation.balance_id);
    allocation.eligible_minor = payoutOwed(BigInt(allocation.earn_minor), BigInt(balance.collected_minor),
      BigInt(balance.agreed_minor), BigInt(allocation.paid_minor)).toString();
  }
  const { rows: entries } = await db.query(
    `SELECT id, balance_id, kind, amount_minor::text, on_date::text
       FROM deal_money_entries WHERE agency_id = $1 AND balance_id = ANY($2::uuid[]) AND voided_at IS NULL
      ORDER BY on_date DESC, created_at DESC, id LIMIT 50`,
    [actor.agency_id, rows.map((row) => row.id)]
  );
  return { ok: true, balances: rows, pending, allocations, entries: canConfigure ? entries : [], developerCommissionId, canConfigure };
}

async function listPersonalBalances(db, actor, dealId) {
  if (!isId(dealId)) return { error: "invalid" };
  const { rows } = await db.query(
    `SELECT b.id, b.currency, b.payer, a.credit_minor::text, a.earn_minor::text, a.rate_pct::text,
            CASE WHEN a.earn_minor > pay.paid THEN a.scheduled_on::text END AS scheduled_on,
            pay.paid::text AS paid_minor,
            (floor(a.earn_minor::numeric * COALESCE(${DEVELOPER_COLLECTED}, cash.collected) / b.agreed_minor) - pay.paid)::text AS eligible_minor,
            own.with_broker::text AS with_broker_minor,
            (b.payer <> 'developer' AND d.status IN ('signed', 'paid') AND cash.recorded < b.agreed_minor) AS can_collect
       FROM deal_money_balances b
       JOIN deals d ON d.id = b.deal_id AND d.agency_id = b.agency_id
       JOIN deal_money_allocations a ON a.balance_id = b.id AND a.agency_id = b.agency_id
       LEFT JOIN commissions c ON c.id = b.commission_id AND c.agency_id = b.agency_id
       CROSS JOIN LATERAL (
         SELECT ${COLLECTED} AS collected, COALESCE(sum(e.amount_minor), 0) AS recorded
           FROM deal_money_entries e
          WHERE e.balance_id = b.id AND e.kind = 'collection' AND e.voided_at IS NULL
       ) cash
       CROSS JOIN LATERAL (
         SELECT COALESCE(sum(amount_minor), 0) AS paid
           FROM deal_money_entries WHERE balance_id = b.id AND kind = 'broker_payout' AND broker_id = $3 AND voided_at IS NULL
       ) pay
       CROSS JOIN LATERAL (
         SELECT COALESCE(sum(e.amount_minor - COALESCE(
           (SELECT sum(h.amount_minor) FROM deal_money_handovers h WHERE h.entry_id = e.id), 0)), 0) AS with_broker
           FROM deal_money_entries e
          WHERE e.balance_id = b.id AND e.kind = 'collection' AND e.created_by = $3
            AND e.confirmed_at IS NULL AND e.voided_at IS NULL
       ) own
      WHERE b.agency_id = $1 AND b.deal_id = $2 AND a.broker_id = $3
      ORDER BY b.created_at, b.id`,
    [actor.agency_id, dealId, actor.id]
  );
  return { ok: true, balances: [], personal: rows };
}

async function recordPayout(pool, actor, dealId, balanceId, input = {}, now = new Date()) {
  if (!await canRecordMoney(pool, actor)) return { error: "forbidden" };
  const brokerId = input.brokerId || null;
  if (!isId(dealId) || !isId(balanceId) || (brokerId && !isId(brokerId)) ||
      !/^[\w-]{8,100}$/.test(input.idem || "")) return { error: "invalid" };
  const today = toCairoLocal(now).slice(0, 10);
  const date = input.onDate ?? today;
  const instant = new Date(date + "T00:00:00Z");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || date < "1900-01-01" || date > today ||
      !Number.isFinite(+instant) || instant.toISOString().slice(0, 10) !== date) return { error: "invalid", field: "onDate" };
  const kind = brokerId ? "broker_payout" : "external_payout";
  const key = `payout:${actor.id}:${balanceId}:${input.idem}`;
  return withTransaction(pool, async (db) => {
    const deal = await lockDeal(db, actor, dealId);
    if (!deal) return { error: "not_found" };
    const { rows: [balance] } = await db.query(
      `SELECT b.currency, b.agreed_minor::text,
              (CASE WHEN $4::uuid IS NULL THEN b.external_minor ELSE a.earn_minor END)::text AS earnings,
              COALESCE(${DEVELOPER_COLLECTED}, (SELECT ${COLLECTED} FROM deal_money_entries e
                WHERE e.balance_id = b.id AND e.kind = 'collection' AND e.voided_at IS NULL))::text AS collected,
              (SELECT COALESCE(sum(e.amount_minor), 0)::text FROM deal_money_entries e
                WHERE e.balance_id = b.id AND e.kind = $5 AND e.broker_id IS NOT DISTINCT FROM $4::uuid
                  AND e.voided_at IS NULL) AS paid
         FROM deal_money_balances b LEFT JOIN deal_money_allocations a ON a.balance_id = b.id AND a.broker_id = $4
         LEFT JOIN commissions c ON c.id = b.commission_id AND c.agency_id = b.agency_id
        WHERE b.id = $1 AND b.agency_id = $2 AND b.deal_id = $3`,
      [balanceId, actor.agency_id, dealId, brokerId, kind]
    );
    if (!balance || balance.earnings === null) return { error: "not_found" };
    const minor = parseMinor(input.amount, balance.currency);
    if (minor === null || minor <= 0n) return { error: "invalid", field: "amount" };
    const { rows: [prior] } = await db.query(
      "SELECT id, broker_id, amount_minor::text, on_date::text FROM deal_money_entries WHERE agency_id = $1 AND idem_key = $2",
      [actor.agency_id, key]
    );
    if (prior) return prior.broker_id === brokerId && prior.amount_minor === minor.toString() && prior.on_date === date
      ? { ok: true, id: prior.id, duplicate: true } : { error: "conflict" };
    if (!["signed", "paid"].includes(deal.status)) return { error: "state" };
    const owed = payoutOwed(BigInt(balance.earnings), BigInt(balance.collected), BigInt(balance.agreed_minor), BigInt(balance.paid));
    if (minor > owed) return { error: "over_balance" };
    const { rows: [entry] } = await db.query(
      `INSERT INTO deal_money_entries
         (agency_id, balance_id, kind, broker_id, amount_minor, on_date, created_by, idem_key, confirmed_at, confirmed_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, now(), $7)
       RETURNING id`,
      [actor.agency_id, balanceId, kind, brokerId, minor.toString(), date, actor.id, key]
    );
    if (brokerId) await queueMoneyNotice(db, actor.agency_id, deal.ref, "payout_recorded", entry.id, brokerId, now);
    return { ok: true, id: entry.id, duplicate: false };
  });
}

async function postponeCollection(pool, actor, dealId, balanceId, input = {}, now = new Date()) {
  if (!await canRecordMoney(pool, actor)) return { error: "forbidden" };
  const date = input.remindOn;
  const today = toCairoLocal(now).slice(0, 10);
  if (!isId(dealId) || !isId(balanceId) || !/^\d{4}-\d{2}-\d{2}$/.test(date ?? "") || date <= today) {
    return { error: "invalid", field: "remindOn" };
  }
  const instant = new Date(date + "T00:00:00Z");
  if (!Number.isFinite(+instant) || instant.toISOString().slice(0, 10) !== date) {
    return { error: "invalid", field: "remindOn" };
  }
  return withTransaction(pool, async (db) => {
    const deal = await lockDeal(db, actor, dealId);
    if (!deal) return { error: "not_found" };
    if (!["signed", "paid"].includes(deal.status)) return { error: "state" };
    const { rowCount } = await db.query(
      "UPDATE deal_money_balances SET remind_on = $4 WHERE id = $1 AND agency_id = $2 AND deal_id = $3",
      [balanceId, actor.agency_id, dealId, date]
    );
    return rowCount ? { ok: true } : { error: "not_found" };
  });
}

/** The agreed due date of one amount, or of every side of the deal when no amount is named (they are usually collected together). */
async function setDueDate(pool, actor, dealId, { balanceId, dueOn } = {}) {
  if (!await canRecordMoney(pool, actor)) return { error: "forbidden" };
  if (!isId(dealId) || (balanceId && !isId(balanceId)) || !/^\d{4}-\d{2}-\d{2}$/.test(dueOn ?? "") ||
      dueOn < "1900-01-01") return { error: "invalid", field: "dueOn" };
  const date = new Date(dueOn + "T00:00:00Z");
  if (!Number.isFinite(+date) || date.toISOString().slice(0, 10) !== dueOn) return { error: "invalid", field: "dueOn" };
  return withTransaction(pool, async (db) => {
    const deal = await lockDeal(db, actor, dealId);
    if (!deal) return { error: "not_found" };
    if (!["signed", "paid"].includes(deal.status)) return { error: "state" };
    if (!balanceId) await require("./dealSides").ensureSideBalances(db, actor.agency_id, dealId);
    const { rowCount } = await db.query(
      "UPDATE deal_money_balances SET due_on = $4, remind_on = NULL WHERE agency_id = $2 AND deal_id = $3 AND (id = $1 OR ($1::uuid IS NULL AND commission_id IS NULL))",
      [balanceId || null, actor.agency_id, dealId, dueOn]
    );
    return rowCount ? { ok: true } : { error: "not_found" };
  });
}

// The moves that change how much is in: the deal's status follows them (services/dealSides.js syncStatus).
const MOVES_MONEY = new Set(["add_balance", "link_developer", "collect", "confirm", "void_entry", "void_balance"]);

async function command(pool, actor, dealId, input) {
  const result = await runCommand(pool, actor, dealId, input);
  // A repeat syncs too: the first try may have saved the money and failed here.
  if (result.ok && MOVES_MONEY.has(input.action)) {
    await withTransaction(pool, (db) => require("./dealSides").syncStatus(db, actor.agency_id, dealId));
  }
  return result;
}

function runCommand(pool, actor, dealId, input) {
  // Dates typed with Arabic digits read the same as 0-9.
  for (const key of ["onDate", "receivedOn", "dueOn", "scheduledOn"]) if (typeof input[key] === "string") input = { ...input, [key]: latinDigits(input[key]).trim() };
  switch (input.action) {
    case "receive_all": return require("./dealSides").receiveAll(pool, actor, dealId, input);
    case "add_balance": return addBalance(pool, actor, dealId, input);
    case "link_developer": return addBalance(pool, actor, dealId, { payer: "developer", currency: "EGP", linkDeveloper: true });
    case "collect": return recordCollection(pool, actor, dealId, input.balanceId, input);
    case "confirm": return confirmCollection(pool, actor, dealId, input.entryId, input);
    case "pay": return recordPayout(pool, actor, dealId, input.balanceId, input);
    case "postpone": return postponeCollection(pool, actor, dealId, input.balanceId, input);
    case "set_due_date": return setDueDate(pool, actor, dealId, input);
    case "schedule_payout": return schedulePayout(pool, actor, dealId, input);
    case "override_rate": return overrideRate(pool, actor, dealId, input);
    case "void_entry": return voidEntry(pool, actor, dealId, input);
    case "void_balance": return voidBalance(pool, actor, dealId, input);
    default: return { error: "invalid", field: "action" };
  }
}

/** A manager removes an agreed amount typed by mistake. Only while it has no entries at all (collected, paid or voided), so no money history is lost. */
async function voidBalance(pool, actor, dealId, { balanceId, reason }) {
  if (!isManager(actor)) return { error: "forbidden" };
  const explanation = String(reason ?? "").trim();
  if (!isId(dealId) || !isId(balanceId) || !explanation || explanation.length > 300) return { error: "invalid" };
  return withTransaction(pool, async (db) => {
    const deal = await lockDeal(db, actor, dealId);
    if (!deal) return { error: "not_found" };
    const { rows: [balance] } = await db.query(
      "SELECT id, payer, currency, agreed_minor::text FROM deal_money_balances WHERE id = $1 AND agency_id = $2 AND deal_id = $3 FOR UPDATE",
      [balanceId, actor.agency_id, dealId]
    );
    if (!balance) return { error: "not_found" };
    const { rows: [used] } = await db.query("SELECT 1 FROM deal_money_entries WHERE balance_id = $1 AND agency_id = $2 LIMIT 1", [balanceId, actor.agency_id]);
    if (used) return { error: "state" };
    await db.query("DELETE FROM deal_money_allocations WHERE balance_id = $1 AND agency_id = $2", [balanceId, actor.agency_id]);
    await db.query("DELETE FROM deal_money_balances WHERE id = $1 AND agency_id = $2", [balanceId, actor.agency_id]);
    // The audit log keeps what was removed and why (amounts only, no client details).
    await require("./audit").recordStrict(db, { agencyId: actor.agency_id, brokerId: actor.id, action: "deal_money_balance_void", severity: "info", targetType: "deal", targetId: dealId, payload: { payer: balance.payer, currency: balance.currency, agreed_minor: balance.agreed_minor, reason: explanation } });
    return { ok: true };
  });
}

async function voidEntry(pool, actor, dealId, { entryId, reason }) {
  if (!isManager(actor)) return { error: "forbidden" };
  const explanation = String(reason ?? "").trim();
  if (!isId(dealId) || !isId(entryId) || !explanation || explanation.length > 300) return { error: "invalid" };
  return withTransaction(pool, async (db) => {
    if (!await lockDeal(db, actor, dealId)) return { error: "not_found" };
    const { rows: [entry] } = await db.query(
      `SELECT e.kind, e.voided_at, e.void_reason, e.balance_id, b.agreed_minor::text, b.external_minor::text
         FROM deal_money_entries e JOIN deal_money_balances b ON b.id = e.balance_id AND b.agency_id = e.agency_id
        WHERE e.id = $1 AND e.agency_id = $2 AND b.deal_id = $3`,
      [entryId, actor.agency_id, dealId]
    );
    if (!entry) return { error: "not_found" };
    if (entry.voided_at) return entry.void_reason === explanation ? { ok: true, duplicate: true } : { error: "conflict" };
    if (entry.kind === "collection") {
      const { rows: [{ collected }] } = await db.query(
        `SELECT ${COLLECTED}::text AS collected FROM deal_money_entries e
          WHERE e.balance_id = $1 AND e.agency_id = $2 AND e.kind = 'collection' AND e.id <> $3 AND e.voided_at IS NULL`,
        [entry.balance_id, actor.agency_id, entryId]
      );
      const { rows: payees } = await db.query(
        `WITH payees AS (
           SELECT broker_id, earn_minor AS earnings FROM deal_money_allocations WHERE balance_id = $1 AND agency_id = $2
           UNION ALL SELECT NULL::uuid, $3::bigint
         )
         SELECT p.earnings::text, COALESCE(sum(e.amount_minor), 0)::text AS paid
           FROM payees p LEFT JOIN deal_money_entries e ON e.balance_id = $1 AND e.agency_id = $2
            AND e.broker_id IS NOT DISTINCT FROM p.broker_id AND e.kind IN ('broker_payout', 'external_payout')
            AND e.voided_at IS NULL GROUP BY p.broker_id, p.earnings`,
        [entry.balance_id, actor.agency_id, entry.external_minor]
      );
      if (payees.some((payee) => payoutOwed(BigInt(payee.earnings), BigInt(collected),
        BigInt(entry.agreed_minor), BigInt(payee.paid)) < 0n)) return { error: "payout_already_recorded" };
    }
    await db.query(
      "UPDATE deal_money_entries SET voided_at = now(), voided_by = $3, void_reason = $4 WHERE id = $1 AND agency_id = $2",
      [entryId, actor.agency_id, actor.id, explanation]
    );
    return { ok: true };
  });
}

async function overrideRate(pool, actor, dealId, { balanceId, brokerId, rate, reason }) {
  if (!isManager(actor)) return { error: "forbidden" };
  const minor = parseMinor(rate, "EGP");
  const explanation = String(reason ?? "").trim();
  if (!isId(dealId) || !isId(balanceId) || !isId(brokerId) || minor === null || minor > 10000n ||
      !explanation || explanation.length > 300) return { error: "invalid" };
  return withTransaction(pool, async (db) => {
    const deal = await lockDeal(db, actor, dealId);
    if (!deal) return { error: "not_found" };
    if (!["signed", "paid"].includes(deal.status)) return { error: "state" };
    const { rows: [updated] } = await db.query(
      `UPDATE deal_money_allocations a
          SET rate_pct = $5, earn_minor = floor(a.credit_minor::numeric * $5::numeric / 100), exception_reason = $6
        FROM deal_money_balances b
        WHERE b.id = a.balance_id AND b.agency_id = a.agency_id AND b.agency_id = $1
          AND b.deal_id = $2 AND b.id = $3 AND a.broker_id = $4
          AND NOT EXISTS (SELECT 1 FROM deal_money_entries e WHERE e.balance_id = b.id
            AND e.broker_id = a.broker_id AND e.kind = 'broker_payout' AND e.voided_at IS NULL)
        RETURNING a.broker_id`,
      [actor.agency_id, dealId, balanceId, brokerId, String(rate).trim(), explanation]
    );
    if (!updated) return { error: "state" };
    await require("./audit").record(db, {
      agencyId: actor.agency_id, brokerId: actor.id, action: "deal_rate_override", severity: "info",
      targetType: "deal", targetId: dealId, payload: { balanceId, brokerId, rate: String(rate).trim() }
    });
    return { ok: true };
  });
}

async function schedulePayout(pool, actor, dealId, { balanceId, brokerId, scheduledOn }, now = new Date()) {
  if (!await canRecordMoney(pool, actor)) return { error: "forbidden" };
  const today = toCairoLocal(now).slice(0, 10);
  if (!isId(dealId) || !isId(balanceId) || !isId(brokerId) ||
      !/^\d{4}-\d{2}-\d{2}$/.test(scheduledOn ?? "") || scheduledOn < today) return { error: "invalid", field: "scheduledOn" };
  const date = new Date(scheduledOn + "T00:00:00Z");
  if (!Number.isFinite(+date) || date.toISOString().slice(0, 10) !== scheduledOn) return { error: "invalid", field: "scheduledOn" };
  return withTransaction(pool, async (db) => {
    const deal = await lockDeal(db, actor, dealId);
    if (!deal) return { error: "not_found" };
    if (!["signed", "paid"].includes(deal.status)) return { error: "state" };
    const { rowCount } = await db.query(
      `UPDATE deal_money_allocations a SET scheduled_on = $5
        FROM deal_money_balances b WHERE b.id = a.balance_id AND b.agency_id = a.agency_id
          AND b.agency_id = $1 AND b.deal_id = $2 AND b.id = $3 AND a.broker_id = $4`,
      [actor.agency_id, dealId, balanceId, brokerId, scheduledOn]
    );
    return rowCount ? { ok: true } : { error: "not_found" };
  });
}

/** Cairo days [from, to) of this month, or of a picked range (a range ending mid-day includes that day). */
function moneyDays(now, range) {
  const { start, end } = range ? { start: range.from, end: new Date(new Date(range.to).getTime() - 1) } : monthOf(now);
  const day = (d) => toCairoLocal(new Date(d)).slice(0, 10);
  return [day(start), range ? day(new Date(new Date(`${day(end)}T12:00:00Z`).getTime() + 86400000)) : day(end)];
}

async function monthlySummary(db, actor, now = new Date(), range = null) {
  const manager = !isTeamLead(actor) && await canRecordMoney(db, actor);
  const [from, to] = moneyDays(now, range);
  const [{ rows }, { rows: [agency] }] = await Promise.all([
    db.query(
      `WITH money_events AS (
         SELECT b.currency, e.amount_minor, e.on_date AS day, 'received' AS metric
           FROM deal_money_entries e JOIN deal_money_balances b ON b.id = e.balance_id AND b.agency_id = e.agency_id
          WHERE $4 AND e.agency_id = $1 AND e.kind = 'collection' AND e.confirmed_at IS NOT NULL AND e.voided_at IS NULL
         UNION ALL
         SELECT b.currency, h.amount_minor, h.received_on, 'received'
           FROM deal_money_handovers h JOIN deal_money_entries e ON e.id = h.entry_id
           JOIN deal_money_balances b ON b.id = e.balance_id AND b.agency_id = e.agency_id
          WHERE $4 AND e.agency_id = $1 AND e.voided_at IS NULL
         UNION ALL
         SELECT b.currency, e.amount_minor, e.on_date, 'paid'
           FROM deal_money_entries e JOIN deal_money_balances b ON b.id = e.balance_id AND b.agency_id = e.agency_id
          WHERE e.agency_id = $1 AND e.kind IN ('broker_payout', 'external_payout')
            AND ($4 OR e.broker_id = $5) AND e.voided_at IS NULL
         UNION ALL
         SELECT 'EGP', (p.value->>'amount')::numeric * 100, (p.value->>'on')::date, 'received'
           FROM commissions c CROSS JOIN LATERAL jsonb_array_elements(c.payments) p
          WHERE $4 AND c.agency_id = $1 AND p.value ? 'amount' AND p.value ? 'on'
         UNION ALL
         SELECT b.currency, e.amount_minor - COALESCE(h.received, 0), e.on_date, 'with_brokers'
           FROM deal_money_entries e JOIN deal_money_balances b ON b.id = e.balance_id AND b.agency_id = e.agency_id
           LEFT JOIN LATERAL (SELECT sum(amount_minor) AS received FROM deal_money_handovers WHERE entry_id = e.id) h ON true
          WHERE e.agency_id = $1 AND e.kind = 'collection' AND e.confirmed_at IS NULL AND e.voided_at IS NULL
            AND ($4 OR e.created_by = $5) AND e.amount_minor > COALESCE(h.received, 0)
       )
       SELECT metric, currency, CASE WHEN GROUPING(floor((m.day - $2::date) / 7.0)) = 0
              THEN floor((m.day - $2::date) / 7.0)::int END AS week,
              sum(m.amount_minor)::text AS amount
         FROM money_events m
        WHERE m.metric = 'with_brokers' OR (m.day >= $2::date AND m.day < $3::date) -- held cash is a balance, however old
        GROUP BY GROUPING SETS ((metric, currency), (metric, currency, floor((m.day - $2::date) / 7.0)))
        ORDER BY metric, currency, week NULLS FIRST`,
      [actor.agency_id, from, to, manager, actor.id]
    ),
    db.query("SELECT crm_settings->'fx' AS rates FROM agencies WHERE id = $1", [actor.agency_id])
  ]);
  const figures = {};
  for (const metric of manager ? ["received", "paid", "with_brokers"] : ["paid", "with_brokers"]) {
    const amounts = Object.fromEntries(rows.filter((row) => row.metric === metric && row.week === null).map((row) => [row.currency, row.amount]));
    const egp = estimateEgp(amounts, agency?.rates);
    figures[metric] = {
      amounts,
      original: Object.entries(amounts).map(([currency, value]) => `${decimalAmount(value, currency)} ${currency}`),
      egp: { ...egp, display: `${decimalAmount(egp.totalMinor, "EGP")} EGP` },
      weekly: rows.filter((row) => row.metric === metric && row.week !== null)
        .map(({ currency, week, amount }) => ({ currency, week, amount: decimalAmount(amount, currency) }))
    };
  }
  return { scope: manager ? "agency" : "personal", from, to, ...figures };
}

/** This month's money per broker: what each was paid ("paid"), or client money each still holds ("with_brokers"). Managers only. */
async function byBroker(db, actor, metric, now = new Date(), range = null) {
  if (isTeamLead(actor) || !await canRecordMoney(db, actor)) return [];
  const month = moneyDays(now, range);
  const { rows } = await db.query(metric === "paid"
    ? `SELECT br.id, br.name, b.currency, sum(e.amount_minor)::text AS amount
         FROM deal_money_entries e JOIN deal_money_balances b ON b.id = e.balance_id AND b.agency_id = e.agency_id
         JOIN brokers br ON br.id = e.broker_id AND br.agency_id = e.agency_id
        WHERE e.agency_id = $1 AND e.kind = 'broker_payout' AND e.voided_at IS NULL AND e.on_date >= $2::date AND e.on_date < $3::date
        GROUP BY br.id, br.name, b.currency ORDER BY sum(e.amount_minor) DESC`
    : `SELECT br.id, br.name, b.currency, sum(e.amount_minor - COALESCE(h.received, 0))::text AS amount
         FROM deal_money_entries e JOIN deal_money_balances b ON b.id = e.balance_id AND b.agency_id = e.agency_id
         JOIN brokers br ON br.id = e.created_by AND br.agency_id = e.agency_id
         LEFT JOIN LATERAL (SELECT sum(amount_minor) AS received FROM deal_money_handovers WHERE entry_id = e.id) h ON true
        WHERE e.agency_id = $1 AND e.kind = 'collection' AND e.confirmed_at IS NULL AND e.voided_at IS NULL
          AND e.amount_minor > COALESCE(h.received, 0)
        GROUP BY br.id, br.name, b.currency ORDER BY sum(e.amount_minor - COALESCE(h.received, 0)) DESC`,
  [actor.agency_id, ...(metric === "paid" ? month : [])]);
  return rows.map((row) => ({ id: row.id, name: row.name, total: `${decimalAmount(row.amount, row.currency)} ${row.currency}` }));
}

async function dueFollowUps(db, actor, now = new Date()) {
  if (!await canRecordMoney(db, actor)) return [];
  const today = toCairoLocal(now).slice(0, 10);
  const { rows } = await db.query(
    `SELECT DISTINCT d.ref
       FROM deal_money_balances b JOIN deals d ON d.id = b.deal_id AND d.agency_id = b.agency_id
      WHERE b.agency_id = $1 AND d.status IN ('signed', 'paid') AND b.commission_id IS NULL
        AND COALESCE(b.remind_on, b.due_on) <= $2::date
        AND b.agreed_minor > (SELECT ${COLLECTED} FROM deal_money_entries e
          WHERE e.balance_id = b.id AND e.kind = 'collection' AND e.voided_at IS NULL)
      ORDER BY d.ref LIMIT 5`,
    [actor.agency_id, today]
  );
  return rows.map((row) => `D-${String(row.ref).padStart(4, "0")}`);
}

// An owner's share with no rate of their own stays with the office, so it is never a payout (services/commissionView.js counts it the same way).
const paidOut = (solo) => `EXISTS (SELECT 1 FROM brokers p WHERE p.id = a.broker_id AND p.agency_id = a.agency_id
          AND NOT (lower(p.role) = 'owner' AND (${solo} OR (p.commission_rate_pct IS NULL AND a.exception_reason IS NULL))))`;
const loneOwner = (actor) => actor.workspace?.mode === "solo";

async function upcomingPayouts(db, actor) {
  const { rows } = await db.query(
    `SELECT d.ref, b.currency, a.scheduled_on::text,
            (floor(a.earn_minor::numeric * COALESCE(${DEVELOPER_COLLECTED}, cash.collected) / b.agreed_minor) - paid.total)::text AS eligible
       FROM deal_money_allocations a
       JOIN deal_money_balances b ON b.id = a.balance_id AND b.agency_id = a.agency_id
       JOIN deals d ON d.id = b.deal_id AND d.agency_id = b.agency_id
       LEFT JOIN commissions c ON c.id = b.commission_id AND c.agency_id = b.agency_id
       CROSS JOIN LATERAL (
         SELECT ${COLLECTED} AS collected FROM deal_money_entries e
          WHERE e.balance_id = b.id AND e.kind = 'collection' AND e.voided_at IS NULL
       ) cash
       CROSS JOIN LATERAL (
         SELECT COALESCE(sum(amount_minor), 0) AS total FROM deal_money_entries
          WHERE balance_id = b.id AND kind = 'broker_payout' AND broker_id = a.broker_id AND voided_at IS NULL
       ) paid
      WHERE a.agency_id = $1 AND a.broker_id = $2 AND a.earn_minor > paid.total AND ${paidOut("$3::boolean")}
        AND d.status IN ('signed', 'paid')
      ORDER BY a.scheduled_on NULLS LAST, d.ref, b.id LIMIT 5`,
    [actor.agency_id, actor.id, loneOwner(actor)]
  );
  return rows.map((row) => ({
    ref: `D-${String(row.ref).padStart(4, "0")}`,
    eligible: `${decimalAmount(row.eligible, row.currency)} ${row.currency}`,
    scheduledOn: row.scheduled_on
  }));
}

async function duePayouts(db, actor, now = new Date()) {
  if (!await canRecordMoney(db, actor)) return [];
  const today = toCairoLocal(now).slice(0, 10);
  const { rows } = await db.query(
    `SELECT DISTINCT d.ref
       FROM deal_money_allocations a
       JOIN deal_money_balances b ON b.id = a.balance_id AND b.agency_id = a.agency_id
       JOIN deals d ON d.id = b.deal_id AND d.agency_id = b.agency_id
       LEFT JOIN commissions c ON c.id = b.commission_id AND c.agency_id = b.agency_id
      WHERE a.agency_id = $1 AND d.status IN ('signed', 'paid') AND ${paidOut("$3::boolean")}
        AND (a.scheduled_on IS NULL OR a.scheduled_on <= $2::date)
        AND floor(a.earn_minor::numeric * COALESCE(${DEVELOPER_COLLECTED}, (
          SELECT ${COLLECTED} FROM deal_money_entries e
          WHERE e.balance_id = b.id AND e.kind = 'collection' AND e.voided_at IS NULL
        )) / b.agreed_minor) > (
          SELECT COALESCE(sum(amount_minor), 0) FROM deal_money_entries
          WHERE balance_id = b.id AND kind = 'broker_payout' AND broker_id = a.broker_id AND voided_at IS NULL
        )
      ORDER BY d.ref LIMIT 5`,
    [actor.agency_id, today, loneOwner(actor)]
  );
  return rows.map((row) => `D-${String(row.ref).padStart(4, "0")}`);
}

async function pendingHandovers(db, actor) {
  if (!await canRecordMoney(db, actor)) return [];
  const { rows } = await db.query(
    `SELECT DISTINCT d.ref
       FROM deal_money_entries e
       JOIN deal_money_balances b ON b.id = e.balance_id AND b.agency_id = e.agency_id
       JOIN deals d ON d.id = b.deal_id AND d.agency_id = b.agency_id
      WHERE e.agency_id = $1 AND e.kind = 'collection' AND e.confirmed_at IS NULL AND e.voided_at IS NULL
        AND d.status IN ('signed', 'paid')
        AND e.amount_minor > (SELECT COALESCE(sum(h.amount_minor), 0) FROM deal_money_handovers h WHERE h.entry_id = e.id)
      ORDER BY d.ref LIMIT 5`,
    [actor.agency_id]
  );
  return rows.map((row) => `D-${String(row.ref).padStart(4, "0")}`);
}

module.exports = { COLLECTED, DEVELOPER_COLLECTED, PAYERS, lockDeal, writeBalance, addBalance, recordCollection, confirmCollection, listBalances, listPersonalBalances, recordPayout, postponeCollection, command, monthlySummary, byBroker, dueFollowUps, upcomingPayouts, duePayouts, pendingHandovers, brokerRate, canRecordMoney, setMoneyPermission, moneyDeal, financeDefaults };
