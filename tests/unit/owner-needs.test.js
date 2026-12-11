// tests/unit/owner-needs.test.js — The owner's trial tiles and "Needs you" rules (services/ownerNeeds.js): pure, no database.
// Small samples stay quiet: a new agency is never dormant, AI cost is judged only once the agency has paid.
"use strict";

const N = require("../../services/ownerNeeds");
const O = require("../../services/ownerOverview");

const DAY = 24 * 3600 * 1000;
const now = new Date("2026-12-10T10:00:00Z");
const at = (ms) => new Date(now.getTime() + ms).toISOString();

test("trial tiles: on trial now, ending within 3 days, ended", () => {
  const trials = [
    { id: 1, trial_ends_at: at(1 * DAY) },
    { id: 2, trial_ends_at: at(3 * DAY) },
    { id: 3, trial_ends_at: at(5 * DAY) },
    { id: 4, trial_ends_at: at(-2 * DAY) }
  ];
  expect(N.trialStats(trials, now)).toEqual({ onTrial: 3, endingSoon: 2, ended: 1 });
  expect(N.trialStats([], now)).toEqual({ onTrial: 0, endingSoon: 0, ended: 0 });
});

// The inbox row and the Overview card share one rule (services/ownerOverview.js dormant), so both show the same number.
test("dormant: a paid, approved agency with no broker active for 7 days; a new agency (under 14 days) never", () => {
  const paid = { id: "a", approval: "approved", created_at: at(-60 * DAY), effective: { source: "paid" } };
  const agencies = [paid, { ...paid, id: "quiet" }, { ...paid, id: "pilot", effective: { source: "pilot" } }, { ...paid, id: "pending", approval: "pending" }, { ...paid, id: "new", created_at: at(-5 * DAY) }];
  const active = new Map([["a", at(-8 * DAY)], ["quiet", at(-2 * DAY)]]);
  expect(O.dormant(agencies, now, active).count).toBe(1);
  expect(O.dormant([{ ...paid, created_at: at(-14 * DAY) }], now, new Map()).count).toBe(1);
  expect(O.dormant([{ ...paid, created_at: at(-13 * DAY) }], now, new Map()).count).toBe(0);
});

test("AI cost: counted only when the agency paid in the same 30 days and cost is over half of it", () => {
  const ai = [
    { id: "over", usd: 10 },   // 10 * 50 = 500 EGP of AI against 800 paid: 62%, counted
    { id: "under", usd: 2 },   // 100 EGP against 800: 12%, not counted
    { id: "nopay", usd: 50 },  // no payment: small sample, not counted
    { id: null, usd: 99 }      // the system row (no agency), never counted
  ];
  const paid = new Map([["over", 800], ["under", 800], ["system", 5000]]);
  expect(N.aiHighCount(ai, paid, 50)).toBe(1);
  expect(N.aiHighCount([{ id: "p", usd: 1 }], new Map([["p", 0.5]]), 50)).toBe(0);
});

test("inbox rows: only counts above zero, in the owner's order", () => {
  expect(N.inboxRows({})).toEqual([]);
  const rows = N.inboxRows({ reports: 2, payments: 1, stuck: 0, newErrors: "3", lapsed: -1 });
  expect(rows).toEqual([
    { id: "payments", count: 1 },
    { id: "newErrors", count: 3 },
    { id: "reports", count: 2 }
  ]);
  expect(N.ORDER.length).toBe(14);
});
