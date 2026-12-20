// tests/unit/urgency.test.js — Role-dynamic SearchHome priority ranking (domain/urgency.js).
"use strict";

const Urgency = require("../../domain/urgency");

describe("domain/urgency.buildPriorities: team lead, solo owner and shared unassigned leads", () => {
  test("team lead: the team section has the members' leads only (no calls, no viewing)", () => {
    const out = Urgency.buildPriorities({ role: "team_lead", overdue: 1, calls: 2, nextViewing: { ref: "L-1", at: "2026-11-25T15:00:00Z" }, waitingOver1h: 1, newLeads: 2, stuckLeads: 3, tomorrowViewings: 1 });
    expect(out.map((p) => [p.id, p.count])).toEqual([["waiting-over-1h", 1], ["overdue", 1], ["new-leads", 1], ["stuck-leads", 3], ["tomorrow-viewings", 1]]);
  });

  test("solo owner: one list in order, no unassigned item", () => {
    const out = Urgency.buildPriorities({
      role: "owner", solo: true, ops: { unassigned: 4, uncontactedOld: 2 }, overdue: 1, calls: 1, waitingOver1h: 0,
      nextViewing: { ref: "L-2", at: "2026-11-25T15:00:00Z" }, newUnder1h: 3, stuckLeads: 1, intake: { disconnected: 1, failed: 0 },
      commissions: { overdue: 1, registrations: 0 }, leasesSoon: 1, tomorrowViewings: 1
    });
    expect(out.map((p) => p.id)).toEqual(["overdue", "uncontacted-old", "next-viewing", "calls", "new-leads", "stuck-leads", "intake", "commissions", "leases-soon", "tomorrow-viewings"]);
    expect(out.some((p) => p.byBroker || p.id === "unassigned")).toBe(false);
  });

  test("broker: shared-unassigned comes after new-leads, with the take wording", () => {
    const out = Urgency.buildPriorities({ role: "broker", newLeads: 1, sharedUnassigned: 3, lang: "en" });
    expect(out.map((p) => [p.id, p.urgency])).toEqual([["new-leads", "medium"], ["shared-unassigned", "medium"]]);
    expect(out[1]).toMatchObject({ count: 3, action: { kind: "queue", queue: "unassigned" }, why: "3 unassigned lead(s) you can take" });
  });
});

describe("domain/urgency.buildPriorities", () => {
  test("manager: agency items only, ranked by urgency; zero-count items omitted", () => {
    const out = Urgency.buildPriorities({
      role: "owner",
      ops: { unassigned: 2, uncontactedOld: 1, overdue: 4 },
      waitingOver1h: 3,
      newUnder1h: 5,
      intake: { disconnected: 1, failed: 2 },
      approvals: { access: 1, names: 1 },
      commissions: { overdue: 2, registrations: 0 },
      leasesSoon: 1,
      // personal items never appear in the agency list
      calls: 5,
      nextViewing: { ref: "L-10", name: "Mona", at: "2026-11-25T15:00:00Z" }
    });
    expect(out.map((p) => p.id)).toEqual([
      "unassigned",
      "waiting-over-1h",
      "overdue",
      "new-leads",
      "intake",
      "intake-failed",
      "approvals",
      "owner-names",
      "commissions",
      "leases-soon"
    ]);
    expect(out.find((p) => p.id === "waiting-over-1h").extra).toEqual({ over24h: 1 });
    expect(out.find((p) => p.id === "new-leads")).toMatchObject({ count: 5, urgency: "medium", action: { kind: "queue", queue: "new-under-1h" } });
    expect(out.find((p) => p.id === "intake")).toMatchObject({ count: 1, urgency: "high", action: { kind: "intake" } });
    expect(out.find((p) => p.id === "intake-failed")).toMatchObject({ count: 2, urgency: "low", action: { kind: "intake" } });
    expect(out.find((p) => p.id === "approvals")).toMatchObject({ count: 1, action: { kind: "screen", screen: "Requests" } });
    expect(out.find((p) => p.id === "owner-names")).toMatchObject({ count: 1, action: { kind: "screen", screen: "Owners" } });
  });

  test("broker & team_lead deduplicate waiting-over-1h against new-leads, which opens the under-1h queue", () => {
    const exact = Urgency.buildPriorities({ role: "broker", overdue: 1, waitingOver1h: 2, newLeads: 2, calls: 0 });
    expect(exact.map((p) => p.id)).toEqual(["overdue", "waiting-over-1h"]);

    const withFresh = Urgency.buildPriorities({ role: "team_lead", waitingOver1h: 2, newLeads: 5 });
    expect(withFresh.map((p) => [p.id, p.count, p.action.queue])).toEqual([
      ["waiting-over-1h", 2, "waiting-over-1h"],
      ["new-leads", 3, "new-under-1h"]
    ]);
  });

  test("data_entry prioritizes overdue units only", () => {
    expect(Urgency.buildPriorities({ role: "data_entry", overdueUnitsTotal: 4, overdue: 99 }).map((p) => p.id)).toEqual(["overdue-units"]);
    expect(Urgency.buildPriorities({ role: "data_entry", overdueUnitsTotal: 0 })).toEqual([]);
  });

  test("broker adds stuck-leads with a why line in the viewer's language, and no stale-units", () => {
    const br = Urgency.buildPriorities({ role: "broker", stuckLeads: 2, lang: "en" });
    expect(br.map((p) => [p.id, p.count])).toEqual([["stuck-leads", 2]]);
    expect(br[0].why).toBe("2 lead(s) with no stage move for 14+ days");
    expect(Urgency.buildPriorities({ role: "owner", stuckLeads: 5 })).toEqual([]);
    expect(Urgency.buildPriorities({ role: "broker", overdue: 1 })[0].why).toBe("متابعة معادها فات ولسه ماتسجّلش تحديث");
  });

  test("mineItems: the manager's own overdue, calls, next viewing and uncontacted leads; zero items omitted", () => {
    const next = { ref: "L-7", name: "Omar", unitCode: "A1", phone: "201000000000", at: "2026-11-25T15:00:00Z" };
    const mine = Urgency.mineItems({ overdue: 2, calls: 0, newLeads: 1, nextViewing: next, lang: "en" });
    expect(mine.map((p) => [p.id, p.count])).toEqual([["overdue", 2], ["next-viewing", 1], ["new-leads", 1]]);
    expect(mine[1].extra).toMatchObject({ ref: "L-7", unitCode: "A1" });
    expect(Urgency.mineItems({})).toEqual([]);
  });
});

test("data entry gets the owner name changes waiting for them", () => {
  expect(require("../../domain/urgency").buildPriorities({ role: "data_entry", approvals: { names: 2 } }).map((p) => [p.id, p.count])).toEqual([["owner-names", 2]]);
});
