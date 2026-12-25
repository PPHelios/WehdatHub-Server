"use strict";

const Rules = require("../../domain/fieldRules");
const { canonical, emptyFilters } = require("../../domain/searchQuery");
const { parseCommission } = require("../../lib/deals");

test("a studio is one room, and 0 rooms is asked, never saved or turned into a studio", () => {
  const studio = Rules.evaluate({ property_type: "studio", bedrooms: 0 });
  expect(studio.listing.bedrooms).toBe(1);
  const flat = Rules.evaluate({ property_type: "apartment", bedrooms: 0 });
  expect(flat.listing.property_type).toBe("apartment");
  expect(flat.listing.bedrooms).toBeNull();
  expect(flat.blockers.map((b) => b.field)).toContain("bedrooms");
  expect(Rules.roomsOf({ property_type: "studio", bedrooms: 0 })).toBe(1);
});

test("a studio search asks by type only, and the old 0-room form still means studio", () => {
  for (const f of [{ property_types: ["studio"] }, { bedrooms_min: 0, bedrooms_max: 0 }]) {
    const out = canonical({ ...emptyFilters(), ...f });
    expect(out.property_types).toEqual(["studio"]);
    expect(out.bedrooms_min).toBeNull();
    expect(out.bedrooms_max).toBeNull();
  }
});

test("a small bare commission is a percentage; amounts stay amounts", () => {
  expect(parseCommission("2.5")).toEqual({ mode: "pct", pct: 2.5 });
  expect(parseCommission("١٠")).toEqual({ mode: "pct", pct: 10 });
  expect(parseCommission("5000")).toEqual({ mode: "amount", amount: 5000 });
  expect(parseCommission("2.5 مليون")).toEqual({ mode: "amount", amount: 2500000 });
});
