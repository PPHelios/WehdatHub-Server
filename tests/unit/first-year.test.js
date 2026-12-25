// Cash needed in the first 12 months: worked by hand, and never guessed.
"use strict";

const { firstYear } = require("../../domain/firstYear");

const now = new Date("2026-12-23T00:00:00Z");
const resale = (extra = {}, details = { maintenance_paid: true }) => ({
  listing_type: "sale",
  price_value: 6e6,
  down_payment_value: 2e6,
  remaining_amount: 4e6,
  installment_value: 120000,
  payment_frequency: "quarterly",
  details,
  ...extra
});

test("resale: cash now, a year of installments and the fees", () => {
  expect(firstYear(resale({}, { over_price: 300000, transfer_fee: 100000, maintenance_fee: 200000 }), { now })).toEqual({
    total: 2e6 + 300000 + 100000 + 4 * 120000 + 200000,
    monthly: 40000,
    largest: 2e6 + 300000 + 100000,
    missing: []
  });
});

test("installments that end within the year stop there", () => {
  expect(firstYear(resale({ installments_end: "2027-06-23" }), { now }).total).toBe(2e6 + 2 * 120000);
});

test("a missing part is named, not guessed", () => {
  const r = firstYear(resale({ installment_value: null }, {}), { now });
  expect(r.total).toBe(2e6);
  expect(r.missing).toEqual(["installments", "maintenance"]);
});

test("a cash unit is its price", () => {
  expect(firstYear(resale({ remaining_amount: 0, installment_value: null, down_payment_value: null }), { now }).total).toBe(6e6);
});

test("developer plan: what the schedule asks within the year", () => {
  const r = firstYear({ listing_type: "sale", price_value: 8e6, details: {}, payment_terms: { plans: [{ down_payment_pct: 10, years: 8, frequency: "annual", maintenance_pct: 8 }] } }, { now });
  expect(r.total).toBeGreaterThanOrEqual(800000);
  expect(r.total).toBeLessThan(8e6);
  // The installment due in month 12 belongs to the first year.
  expect(r.total).toBe(800000 + 900000);
  expect(r.monthly).toBeGreaterThan(0);
  // Maintenance is due at delivery and this unit has no delivery date: it is named, not counted.
  expect(r.missing).toEqual(["maintenance"]);
});

test("rent, foreign currency and empty units have no total", () => {
  expect(firstYear(resale({ listing_type: "rent" }), { now })).toBeNull();
  expect(firstYear(resale({}, { currency: "USD" }), { now })).toBeNull();
  expect(firstYear({ listing_type: "sale", details: {} }, { now })).toBeNull();
});
