// tests/unit/campaigns-domain.test.js — cost spread per day, cost per lead/deal, the verdict chip
"use strict";

const C = require("../../domain/campaigns");

const camp = (o = {}) => ({ start_date: "2026-12-01", end_date: "2026-12-10", cost_egp: 10000, ...o });

test("cost is spread evenly over the campaign's days; only overlapping days count", () => {
  expect(C.dailyCost(camp(), "2026-12-31")).toBe(1000);
  expect(C.costIn(camp(), "2026-12-01", "2026-12-10", "2026-12-31")).toBe(10000);
  expect(C.costIn(camp(), "2026-12-06", "2026-12-20", "2026-12-31")).toBe(5000);
  expect(C.costIn(camp(), "2026-11-01", "2026-11-30", "2026-12-31")).toBe(0);
  expect(C.costIn(camp(), "2026-12-11", "2026-12-12", "2026-12-31")).toBe(0);
});

test("a running campaign spreads its cost up to today", () => {
  const open = camp({ end_date: null });
  expect(C.costIn(open, "2026-12-01", "2026-12-31", "2026-12-05")).toBe(10000);
  expect(C.costIn(open, "2026-12-01", "2026-12-02", "2026-12-05")).toBe(4000);
  // a campaign that starts in the future has one day so far
  expect(C.dailyCost(camp({ start_date: "2026-12-20", end_date: null }), "2026-12-05")).toBe(10000);
});

test("dates are validated strictly", () => {
  expect(C.isYmd("2026-02-28")).toBe(true);
  expect(C.isYmd("2026-02-30")).toBe(false);
  expect(C.isYmd("26-02-01")).toBe(false);
  expect(C.isYmd(undefined)).toBe(false);
});

test("per() and median()", () => {
  expect(C.per(1000, 4)).toBe(250);
  expect(C.per(0, 4)).toBeNull();
  expect(C.per(1000, 0)).toBeNull();
  expect(C.median([3, 1, 2])).toBe(2);
  expect(C.median([1, 2, 3, 4])).toBe(2.5);
  expect(C.median([])).toBeNull();
});

test("verdict: new, stop, watch, scale, keep", () => {
  const row = (o) => ({ spend: 5000, leads: 10, deals: 1, perLead: 500, ...o });
  expect(C.verdict(row({ spend: 500 }), 500, 10)).toBe("new");
  expect(C.verdict(row(), 500, 2)).toBe("new");
  expect(C.verdict(row({ leads: 0, perLead: null }), 500, 10)).toBe("stop");
  expect(C.verdict(row({ leads: 12, deals: 0 }), 500, 10)).toBe("watch");
  expect(C.verdict(row({ perLead: 900 }), 500, 10)).toBe("watch");
  expect(C.verdict(row({ perLead: 300 }), 500, 10)).toBe("scale");
  expect(C.verdict(row({ perLead: 300, deals: 0, leads: 5 }), 500, 10)).toBe("keep");
  expect(C.verdict(row(), 500, 10)).toBe("keep");
});
