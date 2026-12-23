// tests/domain/matchReasons.test.js — Why a unit fits: only what was asked, a missing detail is "unknown", never a guess.
"use strict";

const { reasonsFor } = require("../../domain/matchReasons");
const states = (f, u) => Object.fromEntries(reasonsFor(f, u, "en").map((r) => [r.key, r.state]));
const unit = { compound: "Mivida", property_type: "apartment", bedrooms: 3, area_value: "150.00", finishing: null, feature_keys: [] };

test("what fits comes first, a missing detail is unknown, and nothing is said about what was not asked", () => {
  const r = reasonsFor({ finishing: ["fully_finished"], price_max: 5e6, bedrooms_min: 3, bedrooms_max: 3, places: [{ kind: "compound", key: "mivida" }] }, unit, "en");
  expect(r.map((x) => x.text)).toEqual(["Within budget", "Mivida", "3 bedrooms", "Finishing not recorded"]);
  expect(r.map((x) => x.state)).toEqual(["yes", "yes", "yes", "unknown"]);
  expect(reasonsFor({}, unit)).toEqual([]);
});

test("a detail that differs is said plainly", () => {
  expect(states({ finishing: ["semi_finished"], furnishing: "furnished" }, { ...unit, finishing: "fully_finished", furnishing: "unfurnished" })).toEqual({ finishing: "no", furnishing: "no" });
  expect(states({ features: ["elevator"] }, unit)).toEqual({ "feature:elevator": "unknown" });
  expect(states({ features: ["elevator"] }, { ...unit, feature_keys: ["elevator"] })).toEqual({ "feature:elevator": "yes" });
});
