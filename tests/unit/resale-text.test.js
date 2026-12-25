"use strict";
const { parseResale } = require("../../domain/resaleText");

test("reads the amounts written next to their words", () => {
  expect(parseResale("المدفوع ١٫٥ مليون\nالمتبقي 3,200,000 على 5 سنين\nالقسط ربع سنوي 160 ألف")).toEqual({ paid: 1500000, remaining: 3200000, installment: 160000, frequency: "quarterly" });
  expect(parseResale("Paid 2M, remaining 4,000,000. Installment 45,000 monthly")).toMatchObject({ paid: 2000000, remaining: 4000000, installment: 45000 });
});

test("a year count, a percent and a price are not money", () => {
  expect(parseResale("باقي 6 سنين\nقسط على 24 شهر\nالسعر 5,000,000")).toEqual({});
});
