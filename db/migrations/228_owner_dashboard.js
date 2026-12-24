// 228: the platform owner's dashboard. Test agencies (out of every owner number), where a sign-up came from, errors marked
// fixed or ignored, and what each paying agency is worth a month (agency_months: one row per paying agency per month, no row =
// not paying), and the uptime minutes in ops_daily. Past months are filled from the confirmed plan payments; plans the owner gave
// by hand count from now on.
"use strict";

const { cairoDay, cairoMidnight } = require("../../domain/leadStages");

const DAY = 24 * 3600 * 1000;
const DDL = `
ALTER TABLE agencies ADD COLUMN IF NOT EXISTS is_test boolean NOT NULL DEFAULT false;
ALTER TABLE agencies ADD COLUMN IF NOT EXISTS signup_source text
  CHECK (signup_source IN ('facebook', 'instagram', 'google', 'friend', 'referral', 'team', 'other'));
ALTER TABLE trial_signups ADD COLUMN IF NOT EXISTS source text
  CHECK (source IN ('facebook', 'instagram', 'google', 'friend', 'referral', 'team', 'other'));
CREATE TABLE IF NOT EXISTS error_states (
  fingerprint text PRIMARY KEY,
  state text NOT NULL CHECK (state IN ('fixed', 'ignored')),
  changed_at timestamptz NOT NULL DEFAULT now(),
  changed_by uuid REFERENCES brokers(id) ON DELETE SET NULL
);
ALTER TABLE error_states ENABLE ROW LEVEL SECURITY;
CREATE TABLE IF NOT EXISTS agency_months (
  month date NOT NULL,
  agency_id uuid NOT NULL REFERENCES agencies(id) ON DELETE CASCADE,
  plan text NOT NULL,
  monthly_egp integer NOT NULL CHECK (monthly_egp >= 0),
  PRIMARY KEY (month, agency_id)
);
ALTER TABLE agency_months ENABLE ROW LEVEL SECURITY;
CREATE INDEX IF NOT EXISTS payments_confirmed_idx ON payments (confirmed_at) WHERE status = 'confirmed';
ALTER TABLE ops_daily DROP CONSTRAINT IF EXISTS ops_daily_kind_check;
ALTER TABLE ops_daily ADD CONSTRAINT ops_daily_kind_check CHECK (kind IN ('job', 'route', 'uptime'));
`;

/** `at` plus whole months, on the last day of a shorter month (as Postgres does). */
function addMonths(at, months) {
  const d = new Date(at);
  const day = d.getUTCDate();
  d.setUTCDate(1);
  d.setUTCMonth(d.getUTCMonth() + months);
  const last = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
  d.setUTCDate(Math.min(day, last));
  return d;
}

/**
 * One agency's paid months from its confirmed plan and upgrade payments (oldest first): [{ month: "YYYY-MM-01", plan, months }].
 * A month counts when the plan ran at its end (the current month: now). A payment made while the plan runs, or in its grace days
 * (3, or 7 for 6 and 12 months), is added after the old end, as services/billing.js confirmPayment does.
 */
function paidMonths(payments, now = new Date()) {
  const runs = [];
  for (const p of payments.filter((x) => x.kind === "plan")) {
    const at = new Date(p.confirmed_at);
    const prev = runs[runs.length - 1];
    const grace = prev ? (prev.months >= 6 ? 7 : 3) * DAY : 0;
    const start = prev && prev.to.getTime() + grace > at.getTime() ? prev.to : at;
    runs.push({ from: start, to: addMonths(start, p.months), months: p.months });
  }
  const out = [];
  if (!runs.length) return out;
  let [y, m] = cairoDay(runs[0].from).split("-").map(Number);
  for (;;) {
    const month = `${y}-${String(m).padStart(2, "0")}-01`;
    if (month > cairoDay(now)) break;
    [y, m] = m === 12 ? [y + 1, 1] : [y, m + 1];
    const end = Math.min(cairoMidnight(`${y}-${String(m).padStart(2, "0")}-01`).getTime() - 1, now.getTime());
    const run = runs.find((r) => r.from.getTime() <= end && r.to.getTime() > end);
    if (!run) continue;
    const last = payments.filter((p) => new Date(p.confirmed_at).getTime() <= end).pop();
    if (last) out.push({ month, plan: last.plan, months: run.months });
  }
  return out;
}

async function backfill(client, now = new Date()) {
  const { rows } = await client.query(
    `SELECT agency_id, kind, plan, months, amount_egp, confirmed_at FROM payments
      WHERE kind IN ('plan', 'upgrade') AND status = 'confirmed' AND confirmed_at IS NOT NULL ORDER BY agency_id, confirmed_at, id`
  );
  const prices = new Map((await client.query("SELECT id, prices FROM credit_plans")).rows.map((r) => [r.id, r.prices || {}]));
  const byAgency = new Map();
  for (const r of rows) byAgency.set(r.agency_id, [...(byAgency.get(r.agency_id) || []), r]);
  for (const [agencyId, payments] of byAgency) {
    for (const p of paidMonths(payments, now)) {
      // Today's list price, the rule the dashboard uses for the current month: a price edit never looks like an upgrade.
      const table = prices.get(p.plan) || {};
      const months = table[p.months] ? p.months : Math.min(...Object.keys(table).map(Number));
      if (!Number.isFinite(months)) continue;
      await client.query("INSERT INTO agency_months (month, agency_id, plan, monthly_egp) VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING", [p.month, agencyId, p.plan, Math.round(table[months] / months)]);
    }
  }
}

async function up(client) {
  await client.query(DDL);
  await backfill(client);
}

module.exports = { up, backfill, paidMonths };
