// domain/paymentMath.js — The math of a payment plan, a resale and their dated rows: pure, no clock, no I/O. The app has the
// same math (WehdatHub-App packages/shared/src/paymentMath.ts) and both run the cases of
// tests/fixtures/payment-math.fixture.json, so a number on the phone is the number the client page shows.
"use strict";

const STEP_MONTHS = { monthly: 1, quarterly: 3, semi_annual: 6, annual: 12 };
// No plan or resale runs longer: the rows stay bounded whatever is typed.
const MAX_YEARS = 30;
const MAX_MONTHS = MAX_YEARS * 12;

/** The canonical frequency; an unknown one is quarterly, the market norm. */
function frequencyOf(raw) {
  const key = String(raw || "").toLowerCase().replace(/[\s-]+/g, "_");
  const name = key === "semiannual" ? "semi_annual" : key === "yearly" ? "annual" : key;
  return STEP_MONTHS[name] ? name : "quarterly";
}

/** "YYYY-MM-DD" + months in UTC, the day held to the end of a shorter month. */
function addMonths(start, months) {
  const [y, m, d] = String(start).slice(0, 10).split("-").map(Number);
  const last = new Date(Date.UTC(y, m - 1 + months + 1, 0)).getUTCDate();
  return new Date(Date.UTC(y, m - 1 + months, Math.min(d, last))).toISOString().slice(0, 10);
}

const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
const positive = (v) => Math.max(0, num(v));
const whole = (v) => Math.round(positive(v));
const given = (v) => v !== null && v !== undefined && v !== "";
const monthOf = (v) => Math.min(MAX_MONTHS, Math.max(0, Math.round(num(v))));

/** `total` in `count` parts: floor each, the last takes the rest. */
function split(total, count) {
  const each = Math.floor(total / count);
  return Array.from({ length: count }, (_, i) => (i === count - 1 ? total - each * (count - 1) : each));
}

const ORDER = ["down", "cash", "installment", "milestone", "delivery", "balance", "maintenance", "fee", "owner", "transfer", "club"];
const MISSING_NAME = {
  down: "down_payment", cash: "down_payment", owner: "down_payment", installment: "installments", milestone: "installments",
  balance: "installments", delivery: "delivery", maintenance: "maintenance", fee: "fees", transfer: "fees", club: "fees"
};

function rowList(start) {
  const rows = [];
  const add = (kind, month, amount, n = 0, label) => {
    if (amount <= 0) return;
    rows.push({ kind, n, month, date: month === null ? null : addMonths(start, month), amount, ...(label ? { label } : {}) });
  };
  return { rows, add };
}

/** Month order, then the kind order above; undated rows last. */
const ordered = (rows) => [...rows].sort((a, b) =>
  (a.month ?? Infinity) - (b.month ?? Infinity) || ORDER.indexOf(a.kind) - ORDER.indexOf(b.kind) || a.n - b.n);

function totals(rows, extraMissing) {
  const missing = new Set(extraMissing);
  const years = [];
  let first = 0;
  let grand = 0;
  for (const r of rows) {
    grand += r.amount;
    if (r.month === null) {
      missing.add(MISSING_NAME[r.kind]);
      continue;
    }
    if (r.month <= 12) first += r.amount;
    const y = r.month === 0 ? 0 : Math.floor((r.month - 1) / 12); // year 1 = months 0 to 12, year k ends at 12k
    while (years.length <= y) years.push(0);
    years[y] += r.amount;
  }
  return { grand_total: grand, first12: { total: first, missing: [...missing] }, by_year: years.map((total, i) => ({ year: i + 1, total })) };
}

/** See the input and result shapes in the payment offer spec; { ok: false, error } when the numbers cannot make a plan. */
function compute(input) {
  const price = Math.round(num(input.price));
  if (price <= 0) return { ok: false, error: "price" };
  return input.resale ? computeResale(input, price, input.resale) : computePlan(input, price);
}

function computePlan(input, price) {
  const plan = input.plan || {};
  const currency = input.currency || "EGP";
  const years = Number(plan.years ?? 0);
  if (!Number.isFinite(years) || years < 0 || years > MAX_YEARS) return { ok: false, error: "years" };
  const delivery = input.deliveryMonths === null || input.deliveryMonths === undefined ? null : monthOf(input.deliveryMonths);
  const discountPct = given(plan.discount_pct) ? num(plan.discount_pct) : 0;
  if (discountPct < 0 || discountPct > 100) return { ok: false, error: "over_100" };
  const net = Math.round(price * (1 - discountPct / 100));
  const share = (pct) => Math.round(net * (positive(pct) / 100));
  const frequency = frequencyOf(plan.frequency);
  const step = STEP_MONTHS[frequency];
  const milestones = (plan.milestones || [])
    .map((m) => ({ amount: share(m.pct), month: monthOf(m.due_after_months), label: m.label }))
    .filter((m) => m.amount > 0);
  let atDelivery = share(plan.delivery_pct);
  const cashOnly = years === 0 && !milestones.length && !atDelivery;
  const byAmount = plan.down_payment_amount !== undefined && plan.down_payment_amount !== null;
  let down = cashOnly ? net : byAmount ? Math.min(net, whole(plan.down_payment_amount)) : share(plan.down_payment_pct);
  let excess = down + milestones.reduce((sum, m) => sum + m.amount, 0) + atDelivery - net;
  if (excess > 0) {
    // Parts of 100% or less can round to a few pounds above the price: the last part gives them back.
    const downPct = byAmount ? (net ? (down * 100) / net : 0) : positive(plan.down_payment_pct);
    const pct = (plan.milestones || []).reduce((sum, m) => sum + positive(m.pct), downPct + positive(plan.delivery_pct));
    if (cashOnly || pct > 100 + 1e-9) return { ok: false, error: "over_100" };
    const take = (amount) => {
      const t = Math.min(amount, excess);
      excess -= t;
      return amount - t;
    };
    atDelivery = take(atDelivery);
    for (let i = milestones.length - 1; i >= 0; i--) milestones[i].amount = take(milestones[i].amount);
    down = take(down);
  }
  const milestonesTotal = milestones.reduce((sum, m) => sum + m.amount, 0);
  const balance = net - down - milestonesTotal - atDelivery;

  const { rows, add } = rowList(input.start);
  let parts = [];
  if (cashOnly) add("cash", 0, net);
  else add("down", 0, down);
  for (const m of milestones) add("milestone", m.month, m.amount, 0, m.label);
  add("delivery", delivery, atDelivery);
  if (years > 0) {
    if (balance > 0) {
      parts = split(balance, Math.max(1, Math.round((years * 12) / step)));
      parts.forEach((amount, i) => add("installment", (i + 1) * step, amount, i + 1));
    }
  } else if (balance > 0) {
    if (delivery === null) return { ok: false, error: "balance_undated" };
    add("balance", delivery, balance);
  }

  // Maintenance is on the price before the discount; an unknown percentage stays unknown.
  const pct = plan.maintenance_pct;
  const known = given(pct) && Number.isFinite(Number(pct));
  const maintenance = known ? Math.round(price * (positive(pct) / 100)) : null;
  if (maintenance) {
    const due = plan.maintenance_due || (positive(pct) ? "delivery" : "contract");
    const splits = Math.min(MAX_MONTHS, Math.trunc(positive(plan.maintenance_splits)));
    if (due === "delivery") {
      const count = Math.max(1, splits);
      if (delivery === null) add("maintenance", null, maintenance);
      else split(maintenance, count).forEach((amount, i) => add("maintenance", Math.max(0, delivery - (count - 1 - i) * step), amount));
    } else if (due === "installments" && parts.length) {
      const count = splits ? Math.min(splits, parts.length) : parts.length;
      split(maintenance, count).forEach((amount, i) => add("maintenance", (i + 1) * step, amount));
    } else add("maintenance", 0, maintenance);
  }

  const extra = known ? [] : ["maintenance"];
  let feesTotal = 0;
  const otherFees = [];
  for (const f of input.fees || []) {
    const amount = whole(f.amount);
    // Another currency is never added to the total: listed apart, and named as missing from it.
    if (f.currency && f.currency !== currency) {
      extra.push("fees");
      otherFees.push({ label: f.label, amount, currency: f.currency, due: f.due || null });
      continue;
    }
    feesTotal += amount;
    add("fee", f.due === "contract" ? 0 : f.due === "delivery" ? delivery : null, amount, 0, f.label);
  }

  const all = ordered(rows);
  const installment = parts[0] ?? 0;
  return {
    ok: true, currency, price, discount: price - net, net, down, down_pct: net ? Math.round((down * 1000) / net) / 10 : 0,
    installment, installments: parts.length, last_installment: parts[parts.length - 1] ?? 0, frequency,
    monthly: Math.round(installment / step), milestones_total: milestonesTotal, at_delivery: atDelivery,
    maintenance, fees_total: feesTotal, other_fees: otherFees, ...totals(all, extra), rows: all
  };
}

/** A resale: cash to the owner now, then the installments still owed to the developer. */
function computeResale(input, price, resale) {
  const values = [resale.to_owner, resale.remaining, resale.transfer_fee ?? 0, resale.club_fee ?? 0, resale.installment ?? 0, resale.maintenance ?? 0];
  if (values.some((v) => v !== null && (!Number.isFinite(Number(v)) || Number(v) < 0))) return { ok: false, error: "resale" };
  const toOwner = whole(resale.to_owner);
  const remaining = whole(resale.remaining);
  const each = whole(resale.installment);
  const frequency = frequencyOf(resale.frequency);
  const step = STEP_MONTHS[frequency];
  const { rows, add } = rowList(input.start);
  add("owner", 0, toOwner);
  add("transfer", 0, whole(resale.transfer_fee));
  add("club", 0, whole(resale.club_fee));
  const parts = [];
  if (remaining > 0) {
    if (each > 0 && resale.frequency) {
      const endsInTime = resale.end && resale.end < addMonths(input.start, MAX_MONTHS + step);
      if (Math.ceil(remaining / each) * step > MAX_MONTHS && !endsInTime) return { ok: false, error: "resale" };
      let left = remaining;
      for (let n = 1; left > 0; n++) {
        if (resale.end && addMonths(input.start, n * step) > resale.end) break;
        const amount = Math.min(each, left);
        parts.push(amount);
        add("installment", n * step, amount, n);
        left -= amount;
      }
      // The end date comes first: the rest is still owed, with no date.
      add("installment", null, left, parts.length + 1);
    } else add("installment", null, remaining, 1);
  }
  const maintenance = resale.maintenance === undefined || resale.maintenance === null ? null : whole(resale.maintenance);
  if (maintenance) add("maintenance", 0, maintenance);

  const all = ordered(rows);
  const installment = parts[0] ?? 0;
  return {
    ok: true, currency: input.currency || "EGP", price, discount: 0, net: price, down: toOwner,
    down_pct: Math.round((toOwner * 1000) / price) / 10,
    installment, installments: parts.length, last_installment: parts[parts.length - 1] ?? 0, frequency,
    monthly: Math.round(installment / step), milestones_total: 0, at_delivery: 0, maintenance,
    fees_total: whole(resale.transfer_fee) + whole(resale.club_fee), other_fees: [],
    ...totals(all, maintenance === null ? ["maintenance"] : []), rows: all
  };
}

module.exports = { STEP_MONTHS, MAX_YEARS, frequencyOf, addMonths, split, compute };
