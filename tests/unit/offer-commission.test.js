"use strict";
const { parseCommission, commissionLines } = require("../../domain/offerCommission");

test("% means a percentage, a plain number is money in the chosen currency, a bare small number is refused", () => {
  expect(parseCommission("٢٫٥%")).toEqual({ commission: { pct: 2.5 } });
  expect(parseCommission("50,000")).toEqual({ commission: { amount: 50000, currency: "EGP" } });
  expect(parseCommission("500", "USD")).toEqual({ commission: { amount: 500, currency: "USD" } });
  expect(parseCommission(" ")).toEqual({ commission: null });
  for (const bad of ["2.5", "25%", "abc"]) expect(parseCommission(bad)).toEqual({ error: "commission" });
  expect(parseCommission("500", "XYZ")).toEqual({ error: "commission" });
});

test("shown as written, with nothing calculated", () => {
  expect(commissionLines({ commission: { pct: 2.5 } }, "en")).toEqual(["Commission: 2.5%"]);
  expect(commissionLines({ commission: { amount: 2000, currency: "USD" } }, "ar")).toEqual(["العمولة: 2,000 USD"]);
});
