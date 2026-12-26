// lib/financials.js — Financial Calculations, Schedule Generator & Resale Friction Logic
"use strict";

/**
 * Safely adds N calendar months to a Date object without day overflow.
 * Handles month-end drift (e.g., Jan 31 + 1 month -> Feb 28/29).
 */
function addMonths(date, months) {
  const d = new Date(date);
  if (isNaN(d.getTime())) return new Date();

  const targetMonth = d.getMonth() + Number(months || 0);
  d.setMonth(targetMonth);

  // Handle edge-of-month shifts
  if (d.getMonth() !== ((targetMonth % 12) + 12) % 12) {
    d.setDate(0);
  }
  return d;
}

/**
 * Formats a Date object or timestamp to standard DD/MM/YYYY.
 */
function formatDate(d) {
  const date = new Date(d);
  if (isNaN(date.getTime())) return "-";
  const day = String(date.getDate()).padStart(2, "0");
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const year = date.getFullYear();
  return `${day}/${month}/${year}`;
}

/* ====================================================================== */
/* 0. Frequencies and maintenance terms (data, not prose)                 */
/* ====================================================================== */

// The math itself lives in domain/paymentMath.js (shared with the app); these keep the older shapes.
const PaymentMath = require("../domain/paymentMath");
const { cairoDay } = require("../domain/leadStages");
// Months per installment. Unknown frequencies fall back to quarterly (the market norm for plans).
const { STEP_MONTHS } = PaymentMath;

/** Canonical frequency key: monthly | quarterly | semi_annual | annual. */
function normalizeFrequency(plan = {}) {
  return PaymentMath.frequencyOf(plan.frequency || plan.installment_freq);
}

/**
 * Maintenance terms as data (Q-F): { pct, due, splits }.
 * pct is null when unknown (never an invented 8%). due: "delivery" | "installments" | "contract".
 * Reads plan → listing payment_terms.maintenance → listing.maintenance_pct, first stated wins.
 */
function maintenanceTerms(plan = {}, listing = {}) {
  const fromTerms = listing.payment_terms?.maintenance || {};
  const pctRaw = plan.maintenance_pct ?? plan.maintenancePct ?? fromTerms.pct ?? listing.maintenance_pct;
  const pct = pctRaw === null || pctRaw === undefined || pctRaw === "" ? null : Math.max(0, Number(pctRaw));
  const due = plan.maintenance_due || fromTerms.due || (pct ? "delivery" : "contract");
  const splits = Math.max(1, Number(plan.maintenance_splits || fromTerms.splits || 1));
  return { pct: Number.isFinite(pct) ? pct : null, due, splits };
}

/**
 * Months from today to delivery (the start of its quarter or month): 0 when ready or past, null when unknown. The unit's
 * own date first, then what it inherits: listing.delivery_fallback = [phase, project] (services/catalogue.withDelivery).
 */
function planDeliveryMonths(listing = {}, now = new Date()) {
  if (listing.is_ready === true) return 0;
  const at = [listing, ...(listing.delivery_fallback || [])].find((x) => x && x.delivery_year);
  if (!at) return null;
  const month = at.delivery_month || (at.delivery_quarter ? (at.delivery_quarter - 1) * 3 + 1 : 12);
  const months = (Number(at.delivery_year) - now.getFullYear()) * 12 + (month - (now.getMonth() + 1));
  return Math.max(0, months);
}

/** A stored plan as the math's plan input, with the listing's own maintenance terms. */
function planInput(plan = {}, listing = {}) {
  const m = maintenanceTerms(plan, listing);
  const milestones = Array.isArray(plan.milestones) ? plan.milestones : [];
  return {
    down_payment_pct: Math.max(0, Number(plan.down_payment_pct || plan.downPaymentPct || 0)),
    ...(plan.down_payment_amount !== null && plan.down_payment_amount !== undefined ? { down_payment_amount: Number(plan.down_payment_amount) } : {}),
    discount_pct: Math.max(0, Number(plan.discount_pct || plan.discountPct || 0)),
    years: Math.max(0, Number(plan.years || 0)),
    frequency: normalizeFrequency(plan),
    delivery_pct: Math.max(0, Number(plan.delivery_pct || 0)),
    milestones: milestones.map((x) => ({ pct: Math.max(0, Number(x.pct || 0)), due_after_months: Math.max(0, Number(x.due_after_months || 0)), ...(x.label ? { label: String(x.label) } : {}) })),
    maintenance_pct: m.pct,
    maintenance_due: m.due,
    maintenance_splits: m.splits
  };
}

const today = (d = new Date()) => {
  const at = new Date(d);
  return cairoDay(Number.isNaN(at.getTime()) ? new Date() : at);
};

const UNDATED_MISSING = { balance: "installments", delivery: "delivery", maintenance: "maintenance", fee: "fees" };
const ROW_ORDER = ["down", "cash", "installment", "milestone", "delivery", "balance", "maintenance", "fee", "owner", "transfer", "club"];

/** The math for a stored plan. Stored plans that add up to more than the price keep the down payment and drop the rest. */
function computePlan(price, plan, { start, delivery = null, fees = [], currency = "EGP" } = {}) {
  const input = { price, currency, start: today(start), deliveryMonths: delivery, plan: planInput(plan), fees };
  const r = PaymentMath.compute(input);
  if (r.ok || r.error === "price") return r;
  // Nothing dated can be made of it (no delivery date for the balance): delivery-tied items are shown without a date.
  if (r.error === "balance_undated") {
    const mDue = input.plan.maintenance_due || (Number(input.plan.maintenance_pct) > 0 ? "delivery" : "contract");
    const undateMaintenance = mDue === "delivery";
    const safeFees = (input.fees || []).map((f) => (f.due === "delivery" && (!f.currency || f.currency === input.currency) ? { ...f, due: null } : f));
    const safePlan = undateMaintenance ? { ...input.plan, maintenance_splits: 1 } : input.plan;
    const known = PaymentMath.compute({ ...input, deliveryMonths: 0, plan: safePlan, fees: safeFees });
    const rows = known.rows
      .map((x) => (x.kind === "balance" || x.kind === "delivery" || (undateMaintenance && x.kind === "maintenance") ? { ...x, month: null, date: null } : x))
      .sort((a, b) => (a.month ?? Infinity) - (b.month ?? Infinity) || ROW_ORDER.indexOf(a.kind) - ROW_ORDER.indexOf(b.kind) || a.n - b.n);
    const missing = new Set(known.first12.missing);
    const years = [];
    let first = 0;
    let grand = 0;
    for (const row of rows) {
      grand += row.amount;
      if (row.month === null) {
        if (UNDATED_MISSING[row.kind]) missing.add(UNDATED_MISSING[row.kind]);
        continue;
      }
      if (row.month <= 12) first += row.amount;
      const y = row.month === 0 ? 0 : Math.floor((row.month - 1) / 12);
      while (years.length <= y) years.push(0);
      years[y] += row.amount;
    }
    return {
      ...known,
      grand_total: grand,
      first12: { total: first, missing: [...missing] },
      by_year: years.map((total, i) => ({ year: i + 1, total })),
      rows
    };
  }
  return PaymentMath.compute({ ...input, plan: { ...input.plan, milestones: [], delivery_pct: 0, down_payment_amount: undefined, down_payment_pct: Math.min(100, input.plan.down_payment_pct) } });
}

/* ====================================================================== */
/* 1. Core Plan Mathematics & Discount Calculations                      */
/* ====================================================================== */

/**
 * Calculates a complete financial breakdown for a single payment plan.
 * Anti-drift rounding: all currency values rounded to the nearest integer EGP.
 */
function calculatePlanSummary(basePrice, plan = {}) {
  const base = Math.max(0, Math.round(Number(basePrice) || 0));
  const terms = planInput(plan);
  const computed = base ? computePlan(base, plan) : null;
  const r = computed?.ok ? computed : { net: 0, down: 0, installment: 0, installments: 0, maintenance: null, at_delivery: 0 };
  const { years, frequency, discount_pct: discountPct, down_payment_pct: dpPct } = terms;
  const effectivePrice = r.net;
  const downPayment = r.down;

  const share = (pct) => Math.round(effectivePrice * (pct / 100));
  const normalizedMilestones = (Array.isArray(plan.milestones) ? plan.milestones : []).map((m, idx) => {
    const pct = Math.max(0, Number(m.pct || 0));
    return {
      index: idx + 1,
      type: m.type || "balloon",
      label: m.label || `دفعة مرحلية (${pct}%)`,
      pct,
      amount: share(pct),
      due_after_months: Math.max(0, Number(m.due_after_months || 0))
    };
  });
  const totalMilestonesAmount = normalizedMilestones.reduce((sum, m) => sum + m.amount, 0);

  // Maintenance deposit on the base price before discounts; unknown % stays unknown (F1).
  const maintenancePct = terms.maintenance_pct;
  const totalMaintenance = r.maintenance || 0;
  const maintenanceSplitCount = Math.max(1, Number(plan.maintenance_splits || 3));
  const maintenancePerInstallment = Math.round(totalMaintenance / maintenanceSplitCount);

  return {
    plan_id: plan.plan_id || `${years}yr_${discountPct}disc`,
    planId: plan.plan_id || `${years}yr_${discountPct}disc`,
    name:
      plan.name ||
      plan.name_ar ||
      (years === 0
        ? "الدفع كاش"
        : `تقسيط ${years} سنوات (خصم ${discountPct}%)`),
    nameAr:
      plan.name_ar || (years === 0 ? "الدفع كاش" : `تقسيط ${years} سنوات`),
    nameEn:
      plan.name_en || (years === 0 ? "Cash Payment" : `${years}-Year Plan`),
    years,
    frequency,
    discount_pct: discountPct,
    discountPct,
    base_price: base,
    effective_price: effectivePrice,
    effectivePrice,
    down_payment_pct: dpPct,
    downPaymentPct: dpPct,
    down_payment: downPayment,
    downPaymentValue: downPayment,
    milestones: normalizedMilestones,
    total_milestones_amount: totalMilestonesAmount,
    delivery_payment: r.at_delivery,
    total_installments_count: r.installments,
    totalInstallments: r.installments,
    installment_amount: r.installment,
    installmentValue: r.installment,
    maintenance_pct: maintenancePct,
    maintenancePct,
    maintenance_due: terms.maintenance_due,
    total_maintenance: totalMaintenance,
    maintenanceValue: totalMaintenance,
    maintenance_splits: maintenanceSplitCount,
    maintenance_per_split: maintenancePerInstallment,
    gross_total: effectivePrice + totalMaintenance
  };
}

/* ====================================================================== */
/* 2. Interactive Cash-Flow Matching (Budget Filter)                      */
/* ====================================================================== */

/* ====================================================================== */
/* 3. Chronological Cash Flow Schedule Generator                          */
/* ====================================================================== */

/**
 * Builds the exact chronological schedule table: dates, installment types,
 * balloon payments, and scheduled maintenance milestones.
 * Supports quarterly, monthly, and semi-annual intervals.
 * Corrects fractional difference on the final installment.
 */
const ROW_TYPE = { down: "down_payment", cash: "cash_payment", installment: "installment", milestone: "milestone", delivery: "delivery", balance: "balance" };
const FREQ_LABEL = { monthly: "الشهري", quarterly: "الربع سنوي", semi_annual: "النصف سنوي", annual: "السنوي" };

function generateDetailedSchedule(basePrice, plan, startDate = new Date()) {
  const base = Math.max(0, Math.round(Number(basePrice) || 0));
  const terms = planInput(plan);
  const after = plan.delivery_after_months;
  const delivery = after === null || after === undefined ? null : Number(after);
  const computed = base ? computePlan(base, plan, { start: startDate, delivery }) : null;
  const r = computed?.ok ? computed : { net: 0, down: 0, installment: 0, maintenance: null, milestones_total: 0, rows: [] };
  const step = STEP_MONTHS[terms.frequency];
  const label = {
    down: () => "الدفعة المقدمة (Down Payment)",
    cash: () => "الدفع كاش (Cash Payment)",
    installment: (x) => `القسط ${FREQ_LABEL[terms.frequency]} ${x.n}`,
    milestone: (x) => x.label || "دفعة مرحلية",
    delivery: () => "دفعة الاستلام (Delivery)",
    balance: () => "باقي المبلغ (Balance)"
  };
  const at = (iso) => (iso ? iso.split("-").reverse().join("/") : null);

  const rows = r.rows.filter((x) => x.kind !== "maintenance" && x.kind !== "fee").map((x) => ({
    period: x.kind === "installment" ? x.n : x.month === null ? null : Math.ceil(x.month / step),
    month: x.month,
    due_date: at(x.date),
    type: ROW_TYPE[x.kind],
    label: label[x.kind](x),
    amount: x.amount,
    maintenance_amount: 0,
    total_outflow: x.amount,
    running_total: 0
  }));
  // F1/F2: maintenance is scheduled only when its date is known: beside the payment of that month, else on its own line.
  for (const m of r.rows.filter((x) => x.kind === "maintenance" && x.month !== null)) {
    let row = rows.find((x) => x.month === m.month);
    if (!row) {
      const next = rows.findIndex((x) => x.month === null || x.month > m.month);
      const i = next < 0 ? rows.length : next;
      row = { period: Math.ceil(m.month / step), month: m.month, due_date: at(m.date), type: "maintenance", label: "الصيانة (Maintenance)", amount: 0, maintenance_amount: 0, total_outflow: 0, running_total: 0 };
      rows.splice(i, 0, row);
    }
    row.maintenance_amount += m.amount;
    row.total_outflow += m.amount;
  }
  let running = 0;
  for (const row of rows) {
    running += row.total_outflow;
    row.running_total = running;
  }

  return {
    summary: {
      base_price: base,
      effective_price: r.net,
      down_payment: r.down,
      installment_amount: r.installment,
      total_milestones_amount: r.milestones_total,
      total_maintenance: r.maintenance || 0,
      maintenance_pct: terms.maintenance_pct,
      maintenance_due: terms.maintenance_due,
      maintenance_scheduled: rows.some((row) => row.maintenance_amount > 0),
      frequency: terms.frequency,
      gross_total: r.net + (r.maintenance || 0)
    },
    rows
  };
}

/* ====================================================================== */
/* 4. Resale Balances & Friction Calculator                              */
/* ====================================================================== */

/* ====================================================================== */
/* 5. Client WhatsApp Ad Copy Formatter                                  */
/* ====================================================================== */

module.exports = {
  STEP_MONTHS,
  normalizeFrequency,
  planDeliveryMonths,
  maintenanceTerms,
  planInput,
  computePlan,
  addMonths,
  formatDate,
  calculatePlanSummary,
  generateDetailedSchedule,
};
