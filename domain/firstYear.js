// domain/firstYear.js — What a buyer pays in the first 12 months of a unit (pure). A missing part is never guessed:
// the total then reads "at least" and names what is missing.
"use strict";

const ClientPlans = require("./clientPlans");

const STEP = { monthly: 1, quarterly: 3, semi_annual: 6, annual: 12 };
const MISSING = {
  down_payment: ["المقدم", "down payment"],
  installments: ["الأقساط", "installments"],
  maintenance: ["الصيانة", "maintenance"]
};
const amount = (v) => (Number(v) > 0 ? Math.round(Number(v)) : 0);
const inOneYear = (from) => new Date(Date.UTC(from.getUTCFullYear() + 1, from.getUTCMonth(), from.getUTCDate()));

/** A developer unit: the first plan's dated schedule, plus its extra fees. */
function fromPlan(listing, plan, now) {
  const out = ClientPlans.schedule(listing, plan.index, { lang: "en", start: now });
  if (!out) return null;
  const until = inOneYear(now);
  // The schedule dates read DD/MM/YYYY.
  const due = out.rows.filter((r) => new Date(r.date.split("/").reverse().join("-")) < until);
  const fees = plan.fees.filter((f) => f.currency === "EGP").reduce((sum, f) => sum + f.amount, 0);
  const installment = amount(plan.summary.installment);
  return {
    total: due.reduce((sum, r) => sum + r.total, 0) + fees,
    monthly: installment ? Math.round(installment / (STEP[plan.frequency] || 3)) : null,
    largest: Math.max(...due.map((r) => r.total), 0),
    missing: plan.summary.maintenance_pct ? [] : ["maintenance"]
  };
}

/** A resale unit: cash to the owner now, the installments left to the developer, and the known fees. */
function fromResale(listing, now) {
  const d = listing.details || {};
  const price = amount(listing.price_value);
  const remaining = amount(listing.remaining_amount);
  const installment = amount(listing.installment_value);
  const paid = amount(listing.down_payment_value);
  const owes = remaining > 0 || installment > 0;
  const fees = amount(d.over_price) + amount(d.club_fee) + amount(d.transfer_fee);
  const missing = [];
  // With installments left, the cash asked now is the down payment; without any, it is the whole price.
  const cash = amount(d.total_upfront_cash) || (owes ? (paid ? paid + fees : 0) : price ? price + amount(d.club_fee) + amount(d.transfer_fee) : 0);
  if (!cash) missing.push("down_payment");

  let year = 0;
  let monthly = null;
  const step = STEP[listing.payment_frequency];
  if (owes) {
    if (installment && step) {
      let months = 12;
      if (listing.installments_end) {
        const end = new Date(listing.installments_end);
        months = Math.min(12, Math.max(0, (end.getUTCFullYear() - now.getUTCFullYear()) * 12 + end.getUTCMonth() - now.getUTCMonth()));
      }
      const count = Math.ceil(months / step);
      year = installment * count;
      if (remaining) year = Math.min(year, remaining);
      monthly = Math.round(installment / step);
    } else missing.push("installments");
  }

  let maintenance = 0;
  if (d.maintenance_paid !== true) {
    maintenance = amount(d.maintenance_fee);
    if (!maintenance) missing.push("maintenance");
  }
  if (!cash && !year) return null;
  const single = [cash, installment, maintenance].filter(Boolean);
  return { total: cash + year + maintenance, monthly, largest: Math.max(...single), missing };
}

/**
 * @returns {{ total, monthly, largest, missing: string[] } | null} null for rent, foreign currency, or no usable numbers.
 */
function firstYear(listing, { now = new Date() } = {}) {
  if (listing.listing_type === "rent" || (listing.details?.currency && listing.details.currency !== "EGP")) return null;
  const plan = ClientPlans.clientPlans(listing, "en")[0];
  return plan ? fromPlan(listing, plan, now) : fromResale(listing, now);
}

module.exports = { MISSING, firstYear };
