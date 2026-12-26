// Regression test for T3-01: balance_undated fallback must not date delivery-tied items to today.
"use strict";

const F = require("../../lib/financials");

test("balance_undated leaves balance, delivery, delivery-due maintenance and fee undated and out of first12", () => {
  const r = F.computePlan(
    1000000,
    { years: 0, down_payment_pct: 20, delivery_pct: 10, maintenance_pct: 8, maintenance_due: "delivery", maintenance_splits: 3 },
    { start: "2026-12-26", delivery: null, fees: [{ label: "x", amount: 50000, due: "delivery" }] }
  );

  expect(r.ok).toBe(true);
  const byKind = (kind) => r.rows.filter((x) => x.kind === kind);
  expect(byKind("down")).toEqual([expect.objectContaining({ month: 0, date: "2026-12-26", amount: 200000 })]);
  expect(byKind("delivery")).toEqual([expect.objectContaining({ month: null, date: null, amount: 100000 })]);
  expect(byKind("balance")).toEqual([expect.objectContaining({ month: null, date: null, amount: 700000 })]);
  expect(byKind("maintenance")).toEqual([expect.objectContaining({ month: null, date: null, amount: 80000 })]);
  expect(byKind("fee")).toEqual([expect.objectContaining({ month: null, date: null, amount: 50000, label: "x" })]);
  expect(r.grand_total).toBe(1130000);
  expect(r.first12.total).toBe(200000);
  expect(r.first12.missing).toEqual(expect.arrayContaining(["installments", "delivery", "maintenance", "fees"]));
  expect(r.by_year).toEqual([{ year: 1, total: 200000 }]);
});

test("balance_undated keeps contract-due fees/maintenance dated even with matching labels and preserves foreign fee due", () => {
  const r = F.computePlan(
    1000000,
    { years: 0, down_payment_pct: 20, delivery_pct: 10, maintenance_pct: 5, maintenance_due: "contract" },
    {
      start: "2026-12-26",
      delivery: null,
      fees: [
        { label: "Club", amount: 10000, due: "contract" },
        { label: "Club", amount: 50000, due: "delivery" },
        { label: "Permit", amount: 200, currency: "USD", due: "delivery" }
      ]
    }
  );

  expect(r.ok).toBe(true);
  expect(r.rows.filter((x) => x.kind === "maintenance")).toEqual([expect.objectContaining({ month: 0, date: "2026-12-26", amount: 50000 })]);
  const fees = r.rows.filter((x) => x.kind === "fee");
  expect(fees).toEqual([
    expect.objectContaining({ label: "Club", month: 0, date: "2026-12-26", amount: 10000 }),
    expect.objectContaining({ label: "Club", month: null, date: null, amount: 50000 })
  ]);
  expect(r.other_fees).toEqual([{ label: "Permit", amount: 200, currency: "USD", due: "delivery" }]);
  expect(r.grand_total).toBe(1110000);
  expect(r.first12.total).toBe(260000);
  expect(r.first12.missing).toEqual(expect.arrayContaining(["installments", "delivery", "fees"]));
  expect(r.first12.missing).not.toContain("maintenance");
  expect(r.by_year).toEqual([{ year: 1, total: 260000 }]);
});
