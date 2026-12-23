// An installment cap is a monthly amount, however often the broker or the unit counts it.
"use strict";

const Q = require("../../domain/searchQuery");

test.each([
  ["قسط ربع سنوي ١٢٠ ألف", 40000],
  ["قسط كل 3 شهور 120 الف", 40000],
  ["قسط 120 الف ربع سنوي", 40000],
  ["quarterly installment 120k", 40000],
  ["قسط نص سنوي 240 ألف", 40000],
  ["قسط سنوي 480 ألف", 40000],
  ["قسط 40 ألف", 40000],
  ["قسط شهري 40000", 40000],
  ["installment 120k every 3 months", 40000],
  ["installment 120k per quarter", 40000],
  ["installment 240k half yearly", 40000]
])("%s", (text, monthly) => {
  expect(Q.fallbackParse(text).filters.max_installment).toBe(monthly);
});

test("an AI reading that kept the quarterly figure is corrected", () => {
  const parsed = { filters: { max_installment: 120000 } };
  expect(Q.enforceInstallmentPeriod(parsed, "قسط ربع سنوي 120 ألف").filters.max_installment).toBe(40000);
});

test("the half in the amount is not read as a half-yearly period", () => {
  expect(Q.fallbackParse("قسط مليون ونص سنوي").filters.max_installment).toBe(125000);
});
