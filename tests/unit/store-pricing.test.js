// tests/unit/store-pricing.test.js — Solo store price formula (commission, tax, extra buffer, rounding) and manual overrides.
"use strict";

const StorePricing = require("../../services/storePricing");
const Links = require("../../lib/links");

test("computeStorePrice applies commission, tax, extra buffer, and rounding", () => {
  // 199 * 1.14 / (1 - 0.15) = 266.89 -> rounded to nearest 5 = 265
  expect(StorePricing.computeStorePrice(199, { commissionPct: 15, taxPct: 14, extraPct: 0, roundTo: 5 })).toBe(265);
  // rounded to nearest 1 = 267
  expect(StorePricing.computeStorePrice(199, { commissionPct: 15, taxPct: 14, extraPct: 0, roundTo: 1 })).toBe(267);
  // with 5% extra buffer: 199 * 1.14 * 1.05 / 0.85 = 280.24 -> nearest 10 = 280
  expect(StorePricing.computeStorePrice(199, { commissionPct: 15, taxPct: 14, extraPct: 5, roundTo: 10 })).toBe(280);
  // invalid price or impossible commission
  expect(StorePricing.computeStorePrice(0)).toBeNull();
  expect(StorePricing.computeStorePrice(199, { commissionPct: 100 })).toBeNull();
});

test("welcomePlanMessage compares Solo Monthly web vs store and mentions web-only discounts", () => {
  const soloEn = Links.welcomePlanMessage("en", { trialDays: 14, tier: "solo", soloPrices: { store: { 1: 279 } } });
  expect(soloEn).toContain("14-day free trial");
  expect(soloEn).toContain("199 EGP on web vs. ~279 EGP on the store");
  expect(soloEn).toContain("6-month and yearly discounts are also available on web (yearly: 1,990 EGP)");
  expect(soloEn).toContain("/app/billing");

  const soloAr = Links.welcomePlanMessage("ar", { trialDays: 14, tier: "solo", soloPrices: { store: { 1: 279 } } });
  expect(soloAr).toContain("14 يوم");
  expect(soloAr).toContain("199 ج على الموقع بدل ~279 ج على المتجر");
  expect(soloAr).toContain("خصومات الـ 6 شهور والسنوي متاحة على الموقع بس (السنوي: 1,990 ج)");

  const teamEn = Links.welcomePlanMessage("en", { trialDays: 14, tier: "team", soloPrices: { store: { 1: 279 } } });
  expect(teamEn).toContain("599 EGP");
  expect(teamEn).not.toContain("279 EGP");
  expect(teamEn).toContain("Team plans are subscribed directly on our website");
});
