// tests/domain/refusals.test.js — What earlier refusals say about a match: a line only when both units have the detail.
"use strict";

const { refusalReasons } = require("../../domain/refusals");

const past = { id: "p", code: "P-1", listing_type: "sale", property_type: "apartment", price_value: "5000000", area_value: "150", compound: "Mivida", is_ready: false, delivery_year: 2028, details: {} };
const unit = (over) => ({ ...past, id: "u", code: "U-1", ...over });
const lines = (reason, over, was = {}) => refusalReasons([{ reason, unit: { ...past, ...was } }], unit(over), "en").map((r) => `${r.state} ${r.text}`);

test("price: cheaper is said as good news, a similar price as a warning", () => {
  expect(lines("price", { price_value: 4000000 })).toEqual(["yes Cheaper than the one they refused (P-1)"]);
  expect(lines("price", { price_value: 4900000 })).toEqual(["no Refused a similar unit: price (P-1)"]);
  expect(lines("price", { price_value: 5500000 })).toHaveLength(1);
});

test("nothing is said across another class, currency or deal, or when a detail is missing", () => {
  expect(lines("price", { price_value: 9000000 })).toEqual([]);
  expect(lines("price", { price_value: null })).toEqual([]);
  expect(lines("price", { price_value: 4000000, details: { currency: "USD" } })).toEqual([]);
  expect(lines("price", { price_value: 4000000, listing_type: "rent" })).toEqual([]);
  expect(lines("size", { area_value: null })).toEqual([]);
  expect(lines("location", { compound: null, district: null }, { compound: null, district: null })).toEqual([]);
  expect(lines(null, {})).toEqual([]);
  expect(refusalReasons([], unit({}))).toEqual([]);
});

test("location, size, delivery and payment plan", () => {
  expect(lines("location", { compound: "MIVIDA" })).toEqual(["no Refused a similar unit: location (P-1)"]);
  expect(lines("location", { compound: "Hyde Park" })).toEqual([]);
  expect(lines("size", { area_value: 160 })).toHaveLength(1);
  expect(lines("size", { area_value: 200 })).toEqual([]);
  expect(lines("delivery", { delivery_year: 2027 })).toEqual(["yes Earlier delivery than the one they refused (P-1)"]);
  expect(lines("delivery", { is_ready: true, delivery_year: null })).toHaveLength(1);
  expect(lines("delivery", {})).toEqual(["no Refused a similar unit: delivery (P-1)"]);
  expect(lines("payment", {})).toEqual(["no Refused a similar unit: payment plan (P-1)"]);
});

test("the same unit is named once, and there are never more than two lines", () => {
  expect(refusalReasons([{ reason: "price", unit: past }], past, "en")).toEqual([{ key: "refused:unit", state: "no", text: "Refused this unit before: price" }]);
  expect(refusalReasons(["price", "location", "size"].map((reason) => ({ reason, unit: past })), unit({}), "en")).toHaveLength(2);
});
