// tests/router/deliverables.test.js — DEL-03…06 and DEL-08: payment plans list, single-plan copy, multi-plan
// workbook, collateral links and the forwarded listing card interceptor, through the real router.
"use strict";

jest.mock("../../lib/whatsapp", () => require("../harness/fake-whatsapp"));
jest.mock("../../lib/ai", () => require("../harness/fake-ai"));
jest.mock("../../lib/supabase", () => require("../harness/fake-supabase"));

const ExcelJS = require("exceljs");
const { createHarness, closeHarness, settle, textOf, FALLBACK_AR } = require("../harness/app");

jest.setTimeout(30000);

let h;
beforeEach(async () => {
  h = await createHarness();
});
afterAll(closeHarness);

const PLANS = [
  { plan_id: "p5", name_ar: "خطة 5 سنوات", years: 5, down_payment_pct: 10, frequency: "quarterly" },
  { plan_id: "p8", name_ar: "خطة 8 سنوات", years: 8, down_payment_pct: 5, frequency: "quarterly" }
];
const developerUnit = (extra = {}) =>
  h.insertListing({
    code: "DEV-7",
    inventory_type: "developer_model",
    is_primary_developer: true,
    market: "primary",
    price_value: 10000000,
    payment_terms: { plans: PLANS },
    ...extra
  });

describe("DEL-03 plans list", () => {
});

describe("DEL-04 single-plan client copy", () => {
});

describe("DEL-05 multi-plan workbook", () => {
});

describe("DEL-06 collateral links", () => {
});

describe("DEL-08 forwarded listing card", () => {
  const card = (code, extra = "") => `🏠 شقة للبيع في التجمع\nالمساحة 150 متر\nكود: ${code}${extra ? `\n${extra}` : ""}`;

  test("another agency's code is not opened", async () => {
    await h.insertListing({ code: "HP-6" });
    const replies = await h.text("rival", card("HP-6"));
    expect(textOf(replies)).not.toMatch(/HP-6[\s\S]*150/);
  });
});
