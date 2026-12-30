// domain/clientPlans.js — A unit's payment plans as a client may see them (Release A, C7), pure: the plan terms that
// matter to a buyer (down payment, years, frequency, milestones, maintenance, extra fees) and their worked numbers
// (lib/financials.js), never a plan's source, ids or notes. schedule() is the dated table behind the PDF.
"use strict";

const F = require("../lib/financials");

const FREQ = { monthly: ["شهري", "monthly"], quarterly: ["ربع سنوي", "quarterly"], semi_annual: ["نص سنوي", "semi-annual"], annual: ["سنوي", "annual"] };
const { L } = require("../lib/copy");
const { CURRENCIES } = require("./fx");
const known = (v) => v !== null && v !== undefined && v !== "" && !Number.isNaN(Number(v));

/** A stored plan with enough to work its numbers. */
const usable = (p) => known(p.down_payment_pct) || known(p.years);

/** The plan with the unit's own maintenance and delivery (the same merge as the Excel export). */
function withTerms(plan, listing, start) {
  const m = F.maintenanceTerms(plan, listing);
  return { ...plan, maintenance_pct: m.pct, maintenance_due: m.due, maintenance_splits: m.splits, delivery_after_months: plan.delivery_after_months ?? F.planDeliveryMonths(listing, start) };
}

/** The sale price the plans run on (0 when none). */
const basePrice = (listing) => (listing.listing_type === "rent" ? 0 : Math.round(Number(listing.price_value) || 0));

// Far above what a project offers; a page never drops a plan in silence below this.
const MAX_PLANS = 20;

/** Build one resale payment plan from the unit's own columns when no developer plan list exists and installments apply. */
function resalePlanOf(listing, lang) {
  if (listing.listing_type === "rent") return null;
  const price = basePrice(listing);
  const remaining = Number(listing.remaining_amount) || 0;
  const years = Number(listing.installment_years) || 0;
  if (!price || (remaining <= 0 && years <= 0)) return null;
  const dp = Math.max(0, Number(listing.down_payment_value) || 0);
  const dpPct = Math.round((dp / price) * 10000) / 100;
  const freq = F.normalizeFrequency({ payment_frequency: listing.payment_frequency, frequency: listing.payment_frequency });
  return {
    name: L(lang, "خطة سداد الريسيل", "Resale payment plan"),
    down_payment_pct: dpPct,
    years: years || 0,
    frequency: freq,
    payment_frequency: freq,
    maintenance_pct: known(listing.maintenance_pct) ? Number(listing.maintenance_pct) : null,
  };
}

/** Client-safe plans with their numbers: [{ index, name, down_payment_pct, years, frequency, frequency_label, summary, fees }]. */
function clientPlans(listing, lang = "ar") {
  const price = basePrice(listing);
  if (!price) return [];
  const rawPlans = (listing.payment_terms?.plans || []).filter(usable);
  const resale = rawPlans.length ? null : resalePlanOf(listing, lang);
  const plans = rawPlans.length ? rawPlans : resale ? [resale] : [];
  return plans.slice(0, MAX_PLANS).map((p, index) => {
    const merged = withTerms(p, listing);
    const s = F.calculatePlanSummary(price, merged);
    const frequency = F.normalizeFrequency(merged);
    return {
      index,
      currency: CURRENCIES.includes(listing.details?.currency) ? listing.details.currency : "EGP",
      name: String(p.name || (Number(s.years) ? `${s.down_payment_pct}% / ${s.years}y` : L(lang, "كاش", "Cash"))).slice(0, 80),
      down_payment_pct: s.down_payment_pct,
      years: s.years,
      frequency,
      frequency_label: L(lang, ...(FREQ[frequency] || FREQ.quarterly)),
      discount_pct: s.discount_pct,
      summary: {
        price: s.effective_price,
        down_payment: resale && !Number(s.years) && Number(listing.down_payment_value) > 0 ? Math.round(Number(listing.down_payment_value)) : s.down_payment,
        installments: s.total_installments_count,
        installment: s.installment_amount,
        milestones: s.milestones.map((m) => ({ pct: m.pct, amount: m.amount, months: m.due_after_months })),
        at_delivery: s.delivery_payment,
        maintenance: s.maintenance_pct ? s.total_maintenance : null,
        maintenance_pct: s.maintenance_pct
      },
      fees: (p.extra_fees || []).filter((f) => f && f.label && Number(f.amount) > 0).slice(0, 4).map((f) => ({ label: String(f.label).slice(0, 60), amount: Math.round(Number(f.amount)), currency: CURRENCIES.includes(f.currency) ? f.currency : "EGP" }))
    };
  });
}

/** The dated schedule of one plan from a start day: { plan, rows: [{ n, date, label, amount, maintenance, total }], totals }. */
function schedule(listing, index, { lang = "ar", start = new Date() } = {}) {
  const plans = clientPlans(listing, lang);
  const plan = plans[index];
  if (!plan) return null;
  const raw = (listing.payment_terms?.plans || []).filter(usable)[index];
  const out = F.generateDetailedSchedule(basePrice(listing), withTerms(raw, listing, start), start);
  const WORD = { milestone: ["دفعة", "Milestone payment"], delivery: ["دفعة الاستلام", "Payment at delivery"], balance: ["باقي المبلغ", "Balance"] };
  const rows = out.rows.map((r) => ({
    n: r.type === "installment" ? r.period : 0,
    date: r.due_date,
    label:
      r.type === "down_payment"
        ? L(lang, "المقدم", "Down payment")
        : r.type === "cash_payment"
          ? L(lang, "الدفع كاش", "Cash payment")
          : r.type === "maintenance"
            ? L(lang, "الصيانة", "Maintenance")
            : WORD[r.type]
              ? (r.type === "milestone" && raw.milestones?.some((m) => m.label === r.label) ? r.label : L(lang, ...WORD[r.type]))
              : `${L(lang, "قسط", "Installment")} ${r.period}`,
    amount: r.amount,
    maintenance: r.maintenance_amount || 0,
    total: r.total_outflow
  }));
  return {
    plan,
    rows,
    totals: { price: out.summary.effective_price, maintenance: out.summary.total_maintenance, maintenance_scheduled: out.summary.maintenance_scheduled, gross: out.summary.gross_total }
  };
}

module.exports = { MAX_PLANS, usable, withTerms, clientPlans, schedule, basePrice };
