"use strict";
const { parseCommission, commissionLines, fits } = require("../../domain/offerCommission");

test("% means a percentage, a plain number is money, a bare small number is refused", () => {
  expect(parseCommission("٢٫٥%")).toEqual({ commission: { pct: 2.5 } });
  expect(parseCommission("50,000")).toEqual({ commission: { amount: 50000 } });
  expect(parseCommission(" ")).toEqual({ commission: null });
  for (const bad of ["2.5", "25%", "abc"]) expect(parseCommission(bad)).toEqual({ error: "commission" });
});

test("a percentage is of the paid amount on a resale, of the down payment otherwise", () => {
  const resale = { currency: "EGP", commission: { pct: 2 }, options: [{ result: { down: 9, current: { paid: 1500000 } } }] };
  expect(commissionLines(resale, "en")).toEqual(["Commission: 2% of the paid amount = 30,000 EGP"]);
  expect(commissionLines({ ...resale, options: [{ result: { down: 600000 } }] }, "en")).toEqual(["Commission: 2% of the down payment = 12,000 EGP"]);
  expect(fits({ pct: 2 }, { options: [{ result: { down: 9, current: { paid: null } } }] })).toBe(false);
});
