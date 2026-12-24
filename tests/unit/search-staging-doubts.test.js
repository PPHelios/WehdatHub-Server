// Three readings found wrong while planning the staging test run (2026-12-24).
"use strict";
const Q = require("../../domain/searchQuery");
const read = (q) => Q.fallbackParse(q).filters;

test("Nasr City is a place, not the developer Madinet Masr", () => {
  expect(read("شقة للإيجار في مدينة نصر")).toMatchObject({ places: [], place_terms: ["مدينه نصر"] });
  expect(read("apartment in Nasr City").places).toEqual([]);
  expect(read("شقة في مدينة مصر").places).toEqual([{ kind: "developer", key: "madinet_masr" }]);
});

test("a price range typed backwards keeps both ends", () => {
  expect(read("apartment from 9M to 5M")).toMatchObject({ price_min: 5000000, price_max: 9000000 });
});

test("a unit code typed with a space is a code; a place or type with a number is not", () => {
  expect(read("aqp 161").code).toBe("AQP-161");
  expect(read("zed 161").code).toBeNull();
  expect(read("villa 200").code).toBeNull();
});
