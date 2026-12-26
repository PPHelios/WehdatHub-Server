// domain/paymentMath.js: the cases shared with the app, sums worked by hand, and the rows adding up over many plans.
"use strict";

const PaymentMath = require("../../domain/paymentMath");
const Text = require("../../domain/paymentOfferText");
const F = require("../../lib/financials");
const ClientPlans = require("../../domain/clientPlans");
const fx = require("../fixtures/payment-math.fixture.json");

test.each(fx.cases.map((c) => [c.name, c]))("%s", (_name, c) => {
  expect(PaymentMath.compute(c.input)).toEqual(c.result);
});

test("the fixture carries the one disclaimer", () => {
  expect(fx.cases.length).toBeGreaterThanOrEqual(24);
  expect(fx.disclaimer).toEqual({ ar: Text.disclaimer("ar"), en: Text.disclaimer("en"), short_ar: Text.disclaimerShort("ar"), short_en: Text.disclaimerShort("en") });
});

const compute = (plan, extra = {}) => PaymentMath.compute({ price: 6700000, start: "2026-01-15", deliveryMonths: 36, plan, ...extra });

test("worked by hand: 6,700,000 with 15% off, 10% down, 8 years quarterly, 8% maintenance", () => {
  const r = compute({ discount_pct: 15, down_payment_pct: 10, years: 8, frequency: "quarterly", maintenance_pct: 8 });
  // 6,700,000 × 85% = 5,695,000; 10% = 569,500; 5,125,500 / 32 = 160,171.875
  expect(r).toMatchObject({ net: 5695000, down: 569500, installments: 32, installment: 160171, last_installment: 160199, maintenance: 536000, grand_total: 6231000 });
  // Year 1 is months 0 to 12 inclusive: the down payment and four quarters, and 8 years show as exactly 8.
  expect(r.first12.total).toBe(569500 + 4 * 160171);
  expect(r.by_year).toHaveLength(8);
  expect(r.by_year[0].total).toBe(r.first12.total);
});

test("the older schedule and the client plans give the same numbers", () => {
  const plan = { down_payment_pct: 10, years: 8, frequency: "quarterly", discount_pct: 15, maintenance_pct: 8 };
  const r = compute(plan);
  expect(F.calculatePlanSummary(6700000, plan)).toMatchObject({ effective_price: r.net, down_payment: r.down, installment_amount: r.installment, total_maintenance: r.maintenance });
  const s = F.generateDetailedSchedule(6700000, { ...plan, delivery_after_months: 36 }, new Date("2026-01-15"));
  expect(s.rows.reduce((a, x) => a + x.total_outflow, 0)).toBe(r.grand_total);
});

test("a delivery date that has passed is now, and the project's date is inherited", () => {
  const now = new Date("2026-12-25");
  expect(F.planDeliveryMonths({ delivery_year: 2025 }, now)).toBe(0);
  expect(F.planDeliveryMonths({}, now)).toBeNull();
  expect(F.planDeliveryMonths({ delivery_fallback: [{ delivery_year: null }, { delivery_year: 2027, delivery_quarter: 1 }] }, now)).toBe(1);
});

test("a unit with more than 8 plans shows them all", () => {
  const plans = Array.from({ length: 11 }, (_, i) => ({ name: `P${i}`, down_payment_pct: 10, years: i + 1 }));
  expect(ClientPlans.clientPlans({ listing_type: "sale", price_value: 5e6, payment_terms: { plans } }, "en")).toHaveLength(11);
});

test("over thousands of plans the contract rows sum to the price and all rows to the total", () => {
  const contract = ["down", "cash", "installment", "milestone", "delivery", "balance"];
  let n = 0;
  for (const price of [999999, 1000002, 3250001, 7777777, 12000000])
    for (const down_payment_pct of [0, 5, 33.3, 50])
      for (const years of [0, 1.5, 7, 10])
        for (const frequency of ["monthly", "quarterly", "semi_annual", "annual"])
          for (const discount_pct of [0, 7.5])
            for (const delivery_pct of [0, 25])
              for (const deliveryMonths of [null, 0, 37]) {
                const r = PaymentMath.compute({ price, start: "2026-01-31", deliveryMonths, plan: { down_payment_pct, years, frequency, discount_pct, delivery_pct, maintenance_pct: 8, maintenance_due: "installments", milestones: [{ pct: 25, due_after_months: 14 }] }, fees: [{ label: "x", amount: 500, due: "contract" }] });
                if (!r.ok) {
                  expect(r.error).toBe("balance_undated");
                  continue;
                }
                n += 1;
                const sum = (rows) => rows.reduce((s, x) => s + x.amount, 0);
                expect(sum(r.rows.filter((x) => contract.includes(x.kind)))).toBe(r.net);
                expect(sum(r.rows)).toBe(r.grand_total);
                expect(r.grand_total).toBe(r.net + r.maintenance + r.fees_total);
                expect(sum(r.rows.filter((x) => x.month !== null))).toBe(r.by_year.reduce((s, y) => s + y.total, 0));
                expect(r.first12.total).toBe(r.by_year[0].total);
              }
  expect(n).toBeGreaterThan(3000);
});

test("rejects discount_pct below 0 or above 100 with over_100", () => {
  expect(compute({ discount_pct: 120, years: 5 })).toEqual({ ok: false, error: "over_100" });
  expect(compute({ discount_pct: -5, years: 5 })).toEqual({ ok: false, error: "over_100" });
});
