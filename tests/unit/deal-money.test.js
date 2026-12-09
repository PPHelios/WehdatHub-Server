const { parseMinor, payoutOwed, estimateEgp } = require("../../domain/dealMoney");

test("parses exact amounts within currency precision and the storage limit", () => {
  expect(parseMinor("9.123", "KWD")).toBe(9123n);
  expect(parseMinor("123", "JPY")).toBe(123n);
  expect(parseMinor("123.1", "JPY")).toBeNull();
  expect(parseMinor("92233720368547758.07", "EGP")).toBe(9223372036854775807n);
  expect(parseMinor("92233720368547758.08", "EGP")).toBeNull();
  expect(parseMinor("2", "ZZZ")).toBeNull();
});

test("keeps payout eligibility exact and exposes overpaid amounts after a reversal", () => {
  expect(payoutOwed(6400n, 9000n, 18000n, 1000n)).toBe(2200n);
  expect(payoutOwed(6400n, 0n, 18000n, 1000n)).toBe(-1000n);
});

test("converts original balances with workspace reference rates and flags missing rates", () => {
  expect(estimateEgp({ EGP: "10000000", USD: "200000", JPY: "5", KWD: "1000" }, { USD: 50, JPY: "0.305" })).toEqual({
    totalMinor: "20000153",
    missing: ["KWD"],
    appliedRates: { USD: "50", JPY: "0.305" }
  });
});

test("USD and EUR estimates use the workspace default when no override is set", () => {
  expect(estimateEgp({ USD: "100", EUR: "200" }, { USD: null })).toEqual({
    totalMinor: "16500", missing: [], appliedRates: { USD: "55", EUR: "55" }
  });
});
