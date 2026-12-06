"use strict";

const R = require("../../domain/assistantRouter");

const TEAM = [{ id: 1, name: "Mansour Adel" }, { id: 2, name: "Mona" }, { id: 3, name: "Mona Adel" }, { id: 4, name: "Manal" }];

test("«مني» is Mona, not Mansour whose name only begins alike", () => {
  expect(R.findMatchingBrokers(TEAM.slice(0, 2), "مني").map((b) => b.name)).toEqual(["Mona"]);
  expect(R.findMatchingBrokers(TEAM, "منى").map((b) => b.name)).toEqual(["Mona", "Mona Adel"]);
});

test("«مستوى منى» is read as her performance, not a unit search", () => {
  for (const text of ["مستوي مني الشهر ده", "مستوى منى الشهر ده", "قارن مستوي مني الشهر ده"]) {
    expect(R.classifyAssistantQuery({ text, now: new Date("2026-12-05T10:00:00Z") }).route).not.toMatch(/unit_search|^compare$/);
  }
});
