// services/dealSides.js — Who pays a deal's commission (the buyer, the seller or both; optional) and a status that follows
// the money. A signed deal gets one agreed amount per side (or one from the client); it turns Collected by itself once
// every agreed amount is in, and back to Signed when a receipt is voided. "All received" records what is left in one go.
"use strict";

const { isManager } = require("../lib/authz");
const { withTransaction } = require("../lib/db");
const { isId } = require("../lib/dealScope");
const { estimateEgp, payoutOwed } = require("../domain/dealMoney");
const { toCairoLocal } = require("../domain/leadStages");

const SIDES = ["buyer", "seller"];
const whole = (text) => BigInt(String(text ?? "0").split(".")[0] || "0");
const money = () => require("./dealMoney");

/**
 * The commission from its sides: { buyer: { mode, pct|amount } | null, seller: ... } → what Commission.compute takes plus
 * each side's whole amount. null when no side is given (the single commission field is used then).
 * @returns {null | { error } | { mode, pct, amount, buyer, seller }}
 */
function fromSides(price, sides) {
  if (!sides) return null;
  const given = SIDES.filter((side) => sides[side]);
  if (!given.length) return null;
  if (sides.invalid) return { error: "commission_side" };
  const amounts = {};
  for (const side of given) {
    const s = sides[side];
    const value = s.mode === "pct" ? Math.round(Number(price) * Number(s.pct) / 100) : Math.round(Number(s.amount));
    if (!Number.isFinite(value) || value <= 0) return { error: "commission_side" };
    amounts[side] = value;
  }
  const out = { buyer: amounts.buyer ?? null, seller: amounts.seller ?? null };
  if (given.length === 1) {
    const s = sides[given[0]];
    return { ...out, mode: s.mode, pct: s.mode === "pct" ? s.pct : null, amount: s.mode === "amount" ? s.amount : null };
  }
  return { ...out, mode: "amount", pct: null, amount: amounts.buyer + amounts.seller };
}

/** The agreed amounts a deal should have: one per side, or one from the client for the whole commission. */
function wantedSides(deal) {
  const sides = SIDES.map((side) => [side, whole(deal[`${side}_commission`])]).filter(([, amount]) => amount > 0n);
  return sides.length ? sides : [["client", whole(deal.commission_total)]];
}

/** A signed deal's agreed amounts per side, unless a manager typed their own or the developer commission tracker has it. */
async function ensureSideBalances(db, agencyId, dealId) {
  const { rows: [deal] } = await db.query(
    `SELECT id, status, finance_draft, closing_broker_id, commission_total::text, external_share::text, buyer_commission::text,
            seller_commission::text, finance_reference_rates FROM deals WHERE id = $1 AND agency_id = $2`,
    [dealId, agencyId]
  );
  if (!deal || deal.finance_draft || !["signed", "paid"].includes(deal.status) || whole(deal.commission_total) <= 0n) return;
  const { rows: tracked } = await db.query(
    "SELECT 1 FROM commissions WHERE agency_id = $1 AND deal_id = $2 AND status <> 'cancelled' AND expected_amount > 0",
    [agencyId, dealId]
  );
  if (tracked.length) return;
  const { rows: existing } = await db.query("SELECT idem_key FROM deal_money_balances WHERE agency_id = $1 AND deal_id = $2", [agencyId, dealId]);
  if (existing.some((b) => !String(b.idem_key || "").startsWith("side:"))) return;
  const have = new Set(existing.map((b) => b.idem_key));
  for (const [payer, amount] of wantedSides(deal)) {
    if (have.has(`side:${payer}`)) continue;
    await money().writeBalance(db, agencyId, deal, { payer, currency: "EGP", minor: amount * 100n, idem: `side:${payer}` });
  }
}

/** Removes the per-side agreed amounts that have nothing recorded yet (before a money correction or a cancel). */
async function clearSideBalances(db, agencyId, dealId) {
  const empty = `SELECT b.id FROM deal_money_balances b WHERE b.agency_id = $1 AND b.deal_id = $2 AND b.idem_key LIKE 'side:%'
    AND NOT EXISTS (SELECT 1 FROM deal_money_entries e WHERE e.balance_id = b.id AND e.agency_id = b.agency_id)`;
  await db.query(`DELETE FROM deal_money_allocations WHERE agency_id = $1 AND balance_id IN (${empty})`, [agencyId, dealId]);
  await db.query(`DELETE FROM deal_money_balances WHERE agency_id = $1 AND id IN (${empty})`, [agencyId, dealId]);
}

/** Each amount the deal is owed (agreed amounts and an unlinked developer commission): agreed, in, and the last day money came in. */
async function moneyState(db, agencyId, dealId) {
  const { COLLECTED, DEVELOPER_COLLECTED } = money();
  const lastPayment = "(SELECT max((p->>'on')::date) FROM jsonb_array_elements(COALESCE(c.payments, '[]'::jsonb)) p)";
  const { rows } = await db.query(
    `SELECT b.agreed_minor::text AS agreed, COALESCE(${DEVELOPER_COLLECTED}, cash.collected)::text AS got,
            (CASE WHEN c.id IS NOT NULL THEN ${lastPayment} ELSE cash.last_on END)::text AS last_on
       FROM deal_money_balances b
       LEFT JOIN commissions c ON c.id = b.commission_id AND c.agency_id = b.agency_id
       CROSS JOIN LATERAL (
         SELECT ${COLLECTED} AS collected,
                GREATEST(max(e.on_date) FILTER (WHERE e.confirmed_at IS NOT NULL),
                  (SELECT max(h.received_on) FROM deal_money_handovers h JOIN deal_money_entries x ON x.id = h.entry_id
                    WHERE x.balance_id = b.id AND x.voided_at IS NULL)) AS last_on
           FROM deal_money_entries e
          WHERE e.balance_id = b.id AND e.agency_id = b.agency_id AND e.kind = 'collection' AND e.voided_at IS NULL
       ) cash
      WHERE b.agency_id = $1 AND b.deal_id = $2
     UNION ALL
     SELECT (c.expected_amount * 100)::text, (c.paid_amount * 100)::text, ${lastPayment}::text
       FROM commissions c
      WHERE c.agency_id = $1 AND c.deal_id = $2 AND c.status <> 'cancelled' AND c.expected_amount > 0
        AND NOT EXISTS (SELECT 1 FROM deal_money_balances l WHERE l.commission_id = c.id)`,
    [agencyId, dealId]
  );
  return rows;
}

/**
 * The deal's status from its money: Signed → Collected once every amount is fully in (dated the day the last money came
 * in), Collected → Signed when it no longer is. Pending, cancelled and draft deals, and deals with no amounts, stay as they are.
 * @returns {Promise<string|null>} the status now
 */
async function syncStatus(db, agencyId, dealId, now = new Date()) {
  const { rows: [deal] } = await db.query("SELECT status, finance_draft FROM deals WHERE id = $1 AND agency_id = $2 FOR UPDATE", [dealId, agencyId]);
  if (!deal) return null;
  if (deal.finance_draft || !["signed", "paid"].includes(deal.status)) return deal.status;
  const items = await moneyState(db, agencyId, dealId);
  if (!items.length) return deal.status;
  const full = items.every((item) => whole(item.got) >= whole(item.agreed));
  if (full && deal.status === "signed") {
    const last = items.map((item) => item.last_on).filter(Boolean).sort().at(-1) || null;
    await db.query(
      `UPDATE deals SET status = 'paid', updated_at = $4, version = version + 1,
         collected_at = LEAST($4::timestamptz, COALESCE(($3::date + time '12:00') AT TIME ZONE 'Africa/Cairo', $4::timestamptz))
       WHERE id = $1 AND agency_id = $2`,
      [dealId, agencyId, last, now.toISOString()]
    );
    return "paid";
  }
  if (!full && deal.status === "paid") {
    await db.query("UPDATE deals SET status = 'signed', collected_at = NULL, updated_at = $3, version = version + 1 WHERE id = $1 AND agency_id = $2", [dealId, agencyId, now.toISOString()]);
    return "signed";
  }
  return deal.status;
}

/** Records everything still owed as received today (money a broker holds is marked handed over). Inside a transaction. */
async function collectAll(db, actor, dealId, idem, now = new Date()) {
  const today = toCairoLocal(now).slice(0, 10);
  await ensureSideBalances(db, actor.agency_id, dealId);
  const { rows: held } = await db.query(
    `SELECT e.id, (e.amount_minor - COALESCE((SELECT sum(h.amount_minor) FROM deal_money_handovers h WHERE h.entry_id = e.id), 0))::text AS left_minor
       FROM deal_money_entries e JOIN deal_money_balances b ON b.id = e.balance_id AND b.agency_id = e.agency_id
      WHERE b.deal_id = $1 AND b.agency_id = $2 AND e.kind = 'collection' AND e.confirmed_at IS NULL AND e.voided_at IS NULL`,
    [dealId, actor.agency_id]
  );
  for (const entry of held) {
    if (whole(entry.left_minor) <= 0n) continue;
    await db.query(
      `INSERT INTO deal_money_handovers (entry_id, amount_minor, received_on, received_by, idem_key)
       VALUES ($1, $2, $3, $4, $5) ON CONFLICT (entry_id, idem_key) DO NOTHING`,
      [entry.id, entry.left_minor, today, actor.id, `receive_all:${idem}`]
    );
  }
  const { rows: open } = await db.query(
    `SELECT b.id, (b.agreed_minor - (SELECT COALESCE(sum(e.amount_minor), 0) FROM deal_money_entries e
        WHERE e.balance_id = b.id AND e.agency_id = b.agency_id AND e.kind = 'collection' AND e.voided_at IS NULL))::text AS left_minor
       FROM deal_money_balances b WHERE b.deal_id = $1 AND b.agency_id = $2 AND b.commission_id IS NULL`,
    [dealId, actor.agency_id]
  );
  for (const balance of open) {
    if (whole(balance.left_minor) <= 0n) continue;
    await db.query(
      `INSERT INTO deal_money_entries (agency_id, balance_id, kind, amount_minor, on_date, created_by, idem_key, confirmed_at, confirmed_by)
       VALUES ($1, $2, 'collection', $3, $4, $5, $6, now(), $5) ON CONFLICT (agency_id, idem_key) DO NOTHING`,
      [actor.agency_id, balance.id, balance.left_minor, today, actor.id, `collection:${actor.id}:${balance.id}:${idem}`]
    );
  }
  return syncStatus(db, actor.agency_id, dealId, now);
}

/** The "All received" button: everything still owed on a signed deal is in. */
async function receiveAll(pool, actor, dealId, { idem } = {}, now = new Date()) {
  if (!isId(dealId) || !/^[\w-]{8,100}$/.test(idem || "")) return { error: "invalid" };
  if (!await money().canRecordMoney(pool, actor)) return { error: "forbidden" };
  return withTransaction(pool, async (db) => {
    const deal = await money().lockDeal(db, actor, dealId);
    if (!deal) return { error: "not_found" };
    if (!["signed", "paid"].includes(deal.status)) return { error: "state" };
    const status = await collectAll(db, actor, dealId, idem, now);
    return { ok: true, status };
  });
}

const cairoDay = (iso) => (iso ? toCairoLocal(new Date(iso)).slice(0, 10) : null);
const addTo = (totals, currency, minor) => {
  totals[currency] = ((totals[currency] ? BigInt(totals[currency]) : 0n) + BigInt(minor)).toString();
};

/**
 * The money view of the Commissions page (for those who record money): what the office is owed, what came in during the
 * period, what it owes each broker and what developers owe on claims; each total per currency and as an EGP estimate.
 * @returns {Promise<{ ok, totals, estimates, brokers, rows } | { error }>}
 */
async function moneyView(db, actor, { from = null, to = null } = {}) {
  if (!await money().canRecordMoney(db, actor)) return { error: "forbidden" };
  const { COLLECTED, DEVELOPER_COLLECTED } = money();
  const agencyId = actor.agency_id;
  const { rows: balances } = await db.query(
    `SELECT b.id, b.deal_id, d.ref, d.client_name, d.unit_code, b.payer, b.currency, b.agreed_minor::text,
            COALESCE(${DEVELOPER_COLLECTED}, cash.collected)::text AS collected_minor,
            COALESCE(c.due_on, b.due_on)::text AS due_on
       FROM deal_money_balances b
       JOIN deals d ON d.id = b.deal_id AND d.agency_id = b.agency_id
       LEFT JOIN commissions c ON c.id = b.commission_id AND c.agency_id = b.agency_id
       CROSS JOIN LATERAL (
         SELECT ${COLLECTED} AS collected FROM deal_money_entries e
          WHERE e.balance_id = b.id AND e.agency_id = b.agency_id AND e.kind = 'collection' AND e.voided_at IS NULL
       ) cash
      WHERE b.agency_id = $1 AND d.status IN ('signed', 'paid') AND NOT d.finance_draft`,
    [agencyId]
  );
  const owed = {};
  const rows = [];
  const byId = new Map();
  for (const b of balances) {
    const outstanding = whole(b.agreed_minor) - whole(b.collected_minor);
    byId.set(b.id, b);
    if (outstanding <= 0n) continue;
    addTo(owed, b.currency, outstanding);
    rows.push({ dealId: b.deal_id, ref: b.ref, client: b.client_name, unit: b.unit_code, payer: b.payer, currency: b.currency,
      agreed_minor: b.agreed_minor, collected_minor: whole(b.collected_minor).toString(), outstanding_minor: outstanding.toString(), due_on: b.due_on });
  }
  rows.sort((a, b) => (a.due_on || "9999").localeCompare(b.due_on || "9999") || b.ref - a.ref);

  const brokerOwed = {};
  const people = new Map();
  if (balances.length) {
    const { rows: allocations } = await db.query(
      `SELECT a.balance_id, a.broker_id, br.name, a.earn_minor::text, COALESCE(p.paid, 0)::text AS paid_minor
         FROM deal_money_allocations a JOIN brokers br ON br.id = a.broker_id AND br.agency_id = a.agency_id
         LEFT JOIN LATERAL (SELECT sum(e.amount_minor) AS paid FROM deal_money_entries e WHERE e.balance_id = a.balance_id
           AND e.broker_id = a.broker_id AND e.kind = 'broker_payout' AND e.voided_at IS NULL) p ON true
        WHERE a.agency_id = $1 AND a.balance_id = ANY($2::uuid[])`,
      [agencyId, balances.map((b) => b.id)]
    );
    for (const a of allocations) {
      const b = byId.get(a.balance_id);
      const due = payoutOwed(whole(a.earn_minor), whole(b.collected_minor), whole(b.agreed_minor), whole(a.paid_minor));
      if (due <= 0n) continue;
      addTo(brokerOwed, b.currency, due);
      const person = people.get(a.broker_id) || { brokerId: a.broker_id, name: a.name, owed: {} };
      addTo(person.owed, b.currency, due);
      people.set(a.broker_id, person);
    }
  }

  const fromDay = cairoDay(from);
  const toDay = cairoDay(to);
  const { rows: inflow } = await db.query(
    `SELECT b.currency, sum(x.amount)::text AS minor FROM (
       SELECT e.balance_id, e.amount_minor AS amount, e.on_date AS day FROM deal_money_entries e
        WHERE e.agency_id = $1 AND e.kind = 'collection' AND e.voided_at IS NULL AND e.confirmed_at IS NOT NULL
       UNION ALL
       SELECT e.balance_id, h.amount_minor, h.received_on FROM deal_money_handovers h JOIN deal_money_entries e ON e.id = h.entry_id
        WHERE e.agency_id = $1 AND e.voided_at IS NULL
     ) x JOIN deal_money_balances b ON b.id = x.balance_id AND b.agency_id = $1
     WHERE ($2::date IS NULL OR x.day >= $2::date) AND ($3::date IS NULL OR x.day < $3::date)
     GROUP BY b.currency`,
    [agencyId, fromDay, toDay]
  );
  const collected = {};
  for (const row of inflow) addTo(collected, row.currency, whole(row.minor));
  const { rows: [developer] } = await db.query(
    `SELECT COALESCE((SELECT sum((p->>'amount')::numeric) FROM commissions c, jsonb_array_elements(COALESCE(c.payments, '[]'::jsonb)) p
               WHERE c.agency_id = $1 AND c.status <> 'cancelled'
                 AND ($2::date IS NULL OR (p->>'on')::date >= $2::date) AND ($3::date IS NULL OR (p->>'on')::date < $3::date)), 0)::text AS paid,
            COALESCE((SELECT sum(GREATEST(c.expected_amount - c.paid_amount, 0)) FROM commissions c
               WHERE c.agency_id = $1 AND c.status IN ('claimable', 'claimed', 'partly_paid')), 0)::text AS claims`,
    [agencyId, fromDay, toDay]
  );
  if (whole(developer.paid) > 0n) addTo(collected, "EGP", whole(developer.paid) * 100n);
  const claims = whole(developer.claims) > 0n ? { EGP: (whole(developer.claims) * 100n).toString() } : {};

  const { rows: [agency] } = await db.query("SELECT crm_settings->'fx' AS fx FROM agencies WHERE id = $1", [agencyId]);
  const estimate = (totals) => {
    const r = estimateEgp(totals, agency?.fx);
    return r.missing.length ? null : r.totalMinor;
  };
  const totals = { owed, collected, brokers: brokerOwed, developers: claims };
  return {
    ok: true,
    totals,
    estimates: Object.fromEntries(Object.entries(totals).map(([key, value]) => [key, estimate(value)])),
    brokers: [...people.values()].sort((a, b) => a.name.localeCompare(b.name)),
    rows: rows.slice(0, 100),
    more: rows.length > 100,
    canConfigure: isManager(actor)
  };
}

module.exports = { SIDES, fromSides, ensureSideBalances, clearSideBalances, syncStatus, collectAll, receiveAll, moneyView };
