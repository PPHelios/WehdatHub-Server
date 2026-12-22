// Home tiles (domain/urgency.js): the one ordered list web and app draw. Cases shared with the app in tests/fixtures/home-tiles.json.
"use strict";

const Urgency = require("../../domain/urgency");
const fixture = require("../fixtures/home-tiles.json");

const now = new Date(fixture.now);

describe("domain/urgency.homeTiles: shared cases", () => {
  test.each(fixture.cases.map((c) => [c.name, c]))("%s", (_name, c) => {
    const out = Urgency.homeTiles({ ...c.input, now });
    expect(out.urgent.map((t) => t.key)).toEqual(c.urgent);
    expect(out.rest.map((t) => t.key)).toEqual(c.rest);
  });
});

describe("domain/urgency.homeTiles: tile fields", () => {
  test("a tile carries its words, count, tone, oldest time and where it opens", () => {
    const out = Urgency.homeTiles({ column: "me", counts: { overdue_calls: 2 }, oldest: { overdue_calls: "2026-12-20T10:00:00Z" }, open: { overdue_calls: { leads: { tab: "overdue_calls" } } }, now, lang: "en" });
    expect(out.urgent).toEqual([{ key: "overdue_calls", label: "Overdue calls", hint: "Still need follow-up", count: 2, tone: "urgent", oldestAt: "2026-12-20T10:00:00.000Z", open: { leads: { tab: "overdue_calls" } } }]);
  });

  test("the leases tile keeps its three numbers apart and has no total", () => {
    const [tile] = Urgency.homeTiles({ column: "company", leases: { expired: 1, soon: 2, unassigned: 3 }, now }).urgent;
    expect(tile).toMatchObject({ key: "leases", count: null, leases: { expired: 1, soon: 2, unassigned: 3 } });
  });

  test("Arabic words by default", () => {
    expect(Urgency.homeTiles({ column: "me", counts: { overdue_calls: 1 }, now }).urgent[0].label).toBe("مكالمات فات ميعادها");
  });
});

describe("domain/urgency.homeColumn", () => {
  test.each([
    [{ role: "owner", scope: "agency" }, "company"],
    [{ role: "manager", scope: "me" }, "me"],
    [{ role: "team_lead", scope: "team" }, "team"],
    [{ role: "broker", scope: "me" }, "me"],
    [{ role: "owner", scope: "agency", solo: true }, "solo"],
    [{ role: "data_entry", scope: "me" }, "entry"]
  ])("%j is %s", (input, column) => expect(Urgency.homeColumn(input)).toBe(column));
});
