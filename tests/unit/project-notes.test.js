"use strict";

// Offers written in project notes: how each offer is read, and which offers fit a search (area, place, budget, installment).
const PN = require("../../domain/projectNotes");

const NOTES = "خبر عاجل! 🔥يونت 153م الدور الاول سعرها بعد خصم 15% =3,180,590 مقدم 5% = 159,029 4 دفعات 5% = 159,029 قسط شهري علي 9 سنين = 22,087 __ 🔥يونت 146 الدور الاول سعرها بعد خصم 15% = 3,724,930 مقدم 5% = 186,246 4 دفعات 5% = 186,246 قسط شهري علي 9 سنين = 25,867 __ 🔥يونت ١١٠ الدور التاني سعرها بعد خصم 15% = 2,862,554 مقدم 5% = 143,127";

const JAZEEL = {
  name: "جزيل ريزدنس",
  name_en: "JAZEEL RESIDENCE",
  district: "obour",
  city: "cairo",
  updated_at: "2026-11-07T10:00:00Z"
};

describe("offers in project notes", () => {
  test("each offer line is read with its area, price, down payment and installment", () => {
    const units = PN.parseUnits(NOTES);
    expect(units.map((u) => u.area)).toEqual([153, 146, 110]);
    expect(units[0]).toMatchObject({ price: 3180590, down: 159029, monthly: 22087, years: 9 });
    expect(units[2]).toMatchObject({ area: 110, price: 2862554, down: 143127, floor: "التاني" });
  });

  test("a place of the request matches the project's district (Arabic or English)", () => {
    expect(PN.matchesPlace(JAZEEL, ["obour"])).toBe(true);
    expect(PN.matchesPlace(JAZEEL, ["العبور"])).toBe(true);
    expect(PN.matchesPlace(JAZEEL, ["new cairo"])).toBe(false);
    expect(PN.matchesPlace(JAZEEL, [])).toBe(true);
  });

  test("one area number is a minimum: 110 m or more in Obour finds the 110 m offer and the bigger ones", () => {
    const hits = PN.matchUnits([{ project: JAZEEL, units: PN.parseUnits(NOTES) }], { area_min: 110, area_max: null, locations: ["obour"] });
    expect(hits.map((h) => h.unit.area)).toEqual([110, 153, 146]);
    const exact = PN.matchUnits([{ project: JAZEEL, units: PN.parseUnits(NOTES) }], { area_min: 110, area_max: 110, locations: ["obour"] });
    expect(exact.map((h) => h.unit.area)).toEqual([110]);
    const more = PN.matchUnits([{ project: JAZEEL, units: PN.parseUnits(NOTES) }], { area_min: 120, area_max: null, locations: ["obour"] });
    expect(more.map((h) => h.unit.area)).toEqual([153, 146]);
  });

  test("a budget is a price ceiling and an installment cap is checked against the monthly amount", () => {
    const all = [{ project: JAZEEL, units: PN.parseUnits(NOTES) }];
    expect(PN.matchUnits(all, { price_max: 3000000 }).map((h) => h.unit.area)).toEqual([110]);
    expect(PN.matchUnits(all, { max_installment: 23000 }).map((h) => h.unit.area)).toEqual([153]);
  });

  test("a request with nothing specific (no area, place, budget or installment) lists no notes offers", () => {
    expect(PN.matchUnits([{ project: JAZEEL, units: PN.parseUnits(NOTES) }], { installments: true })).toEqual([]);
  });

  test("rent searches are not answered from notes", () => {
    expect(PN.matchUnits([{ project: JAZEEL, units: PN.parseUnits(NOTES) }], { listing_type: "rent" })).toEqual([]);
  });
});

describe("calculated installment and new place names", () => {
  test("monthly is estimated from price, down payment and years when not written", () => {
    const [u] = PN.parseUnits("وحدة 120 م سعرها = 4,800,000 مقدم 10% = 480,000 تقسيط 8 سنين");
    expect(u).toMatchObject({ monthly: null, monthly_est: 45000 });
    expect(PN.matchUnits([{ project: JAZEEL, units: [u] }], { max_installment: 46000 })).toHaveLength(1);
    expect(PN.matchUnits([{ project: JAZEEL, units: [u] }], { max_installment: 40000 })).toHaveLength(0);
  });

  test("new capital and new Obour spellings find the place", () => {
    expect(PN.matchesPlace({ city: "New Administrative Capital" }, ["العاصمه الاداريه"])).toBe(true);
    expect(PN.matchesPlace({ district: "New Obour" }, ["العبور"])).toBe(true);
  });
});

describe("offers in other phrasings and at scale", () => {
  test("a price written as 'بسعر' and a down payment written without a percentage are read", () => {
    const [u] = PN.parseUnits("يونت 153 متر الدور الأول بسعر 3,180,590 ومقدم 159,029");
    expect(u).toMatchObject({ area: 153, price: 3180590, down: 159029 });
  });

  test("a percentage with no amount is not read as a down payment", () => {
    const [u] = PN.parseUnits("وحدة 120 م سعرها = 2,400,000 مقدم 10%");
    expect(u.down).toBeNull();
  });

  test("offers from many projects are matched together, cheapest first", () => {
    const many = Array.from({ length: 120 }, (_, i) => ({
      project: { name: `P${i}`, district: "Obour", city: "Cairo", notes: "" },
      units: PN.parseUnits(`يونت 110 م سعرها = ${2000000 + i * 1000} مقدم 10% = 200,000`)
    }));
    const hits = PN.matchUnits(many, { area_min: 110, locations: ["obour"] });
    expect(hits).toHaveLength(120);
    expect(hits[0].unit.price).toBe(2000000);
  });
});

describe("offer layouts: prices in words, installments in words, price-only lines, sizes", () => {
  test("a price in words is read ('3 مليون ونص', '3 مليون و200 ألف', '850 ألف')", () => {
    expect(PN.parseUnits("شقة سعرها 3 مليون ونص مقدم 10%")[0].price).toBe(3500000);
    expect(PN.parseUnits("يونت 120 م بسعر 3 مليون و200 ألف")[0]).toMatchObject({ area: 120, price: 3200000 });
    expect(PN.parseUnits("بسعر 850 ألف مقدم 85 ألف")[0].price).toBe(850000);
  });

  test("an installment in words ('قسط 25 ألف') is read", () => {
    expect(PN.parseUnits("يونت 110 م سعرها = 2,900,000 قسط 25 ألف")[0].monthly).toBe(25000);
  });

  test("a size with a superscript ('110 م²') is read", () => {
    expect(PN.parseUnits("يونت 110 م² سعرها = 2,900,000")[0].area).toBe(110);
  });

  test("a price-only line is kept: price searches find it, area searches do not", () => {
    const all = [{ project: JAZEEL, units: PN.parseUnits("شقة بسعر 850 ألف") }];
    expect(PN.matchUnits(all, { price_max: 900000 })).toHaveLength(1);
    expect(PN.matchUnits(all, { area_min: 110 })).toHaveLength(0);
  });

  test("a price under 100,000 is still not an offer", () => {
    expect(PN.parseUnits("سعر المتر 45 ألف")).toEqual([]);
  });
});

describe("property type parsing and filtering", () => {
  test("parseUnits reads property_type from each offer line and keeps null when unstated", () => {
    const units = PN.parseUnits("شقة 3 غرف 150 م سعرها = 4,000,000\nفيلا 300 م سعرها = 12,000,000\nيونت 110 م سعرها = 2,900,000");
    expect(units.map((u) => u.property_type)).toEqual(["apartment", "villa", null]);
  });

  test("unitFits filters by property_types (plural) and excludes unknown type when a type is requested", () => {
    const apt = { type: "apartment", area: 150, bedrooms: 3, price: 4000000 };
    const villa = { type: "villa", area: 300, bedrooms: 5, price: 12000000 };
    const unknown = { type: null, area: 150, bedrooms: 3, price: 4000000 };
    expect(PN.unitFits(apt, { property_types: ["villa"] })).toBe(false);
    expect(PN.unitFits(villa, { property_types: ["villa"] })).toBe(true);
    expect(PN.unitFits(unknown, { property_types: ["villa"] })).toBe(false);
    expect(PN.unitFits(unknown, { property_types: [] })).toBe(true);
  });

  test("Arabic بمقدم 10% parses payment_down_pct without leaking بمقدم into place_terms", () => {
    const Q = require("../../domain/searchQuery");
    const r = Q.fallbackParse("شقة في الشيخ زايد بمقدم 10% على 8 سنين");
    expect(r.filters.payment_down_pct).toBe(10);
    expect(r.filters.payment_years).toBe(8);
    expect(r.filters.place_terms).not.toContain("بمقدم");
  });
});
