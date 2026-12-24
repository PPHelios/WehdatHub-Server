// tests/domain/tour.test.js — The guided tour's stops (domain/tour.js).
"use strict";

const Tour = require("../../domain/tour");

test("every kind has its stops in both languages, each with a page", () => {
  for (const kind of Object.keys(Tour.STOPS)) {
    for (const lang of ["ar", "en"]) {
      const stops = Tour.build(kind, lang);
      expect(stops.length).toBe(kind === "data_entry" ? 3 : 5);
      for (const s of stops) for (const v of [s.id, s.title, s.text, s.target, s.href]) expect(v).toBeTruthy();
      for (const s of stops) expect(s.title.split(" ").length).toBeLessThanOrEqual(5);
    }
  }
});

test("a person gets the stops of their role; a team lead has their own; a lone owner the solo ones", () => {
  const kind = (role, mode) => Tour.kindOf({ role, workspace: { mode } });
  expect([kind("owner", "solo"), kind("owner", "agency"), kind("admin", "agency"), kind("team_lead", "agency"), kind("agent", "team"), kind("data_entry", "agency")])
    .toEqual(["solo", "owner", "manager", "team_lead", "broker", "data_entry"]);
  expect(Tour.withStop("/app/units/confirm?tab=details", 3)).toBe("/app/units/confirm?tab=details&tour=3");
});
