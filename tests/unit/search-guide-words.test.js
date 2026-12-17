// The guide's unit questions: ordinary words are not places, and a large budget means a purchase.
"use strict";

const Q = require("../../domain/searchQuery");

const read = (text) => Q.fallbackParse(text).filters;

test("«الأول», «متاحة» and «جديدة» are not read as a developer or a place", () => {
  expect(read("شقق الأرخص الأول")).toMatchObject({ places: [], place_terms: [], sort: "price_asc" });
  expect(read("مشاريع جديدة").place_terms).toEqual([]);
  expect(read("كام شقة متاحة").place_terms).toEqual([]);
});

test("a budget of a million or more is a sale, a small one is left open", () => {
  const listing = (text) => Q.enforceSaleForPayment({ filters: read(text) }, text).filters.listing_type;
  expect(listing("شقة في التجمع تحت 9 مليون")).toBe("sale");
  expect(listing("شقة ايجار تحت 2 مليون")).toBe("rent");
  expect(listing("شقة في التجمع تحت 30 الف")).toBeFalsy();
  expect(Q.enforceSaleForPayment({ filters: { listing_type: "rent", price_max: 2e6 } }, "مكتب").filters.listing_type).toBe("rent");
});
