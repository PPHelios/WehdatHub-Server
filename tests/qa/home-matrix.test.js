// tests/qa/home-matrix.test.js — §4.1 & §4.2 viewer x scope x window Home numbers matrix + query-count guard.
"use strict";

const { FIXED_NOW, bootGolden } = require("./_goldenHarness");
const Today = require("../../services/today");

jest.setTimeout(90000);

let ctx;
beforeAll(async () => {
  ctx = await bootGolden({ now: FIXED_NOW });
});
afterAll(async () => {
  if (ctx) await ctx.close();
});

const LIVE_CASES = [
  // [key, scope, unassigned, waitingOver1h, calls, overdue, viewingsToday, overdueViewings, expiredLeases]
  ["O", "agency", 10, 5, 6, 7, 2, 1, 1],
  ["O", "me", 0, 0, 0, 0, 0, 0, 0],
  ["M", "agency", 10, 5, 6, 7, 2, 1, 1],
  ["TL1", "team", 0, 3, 3, 3, 1, 1, 0],
  ["TL1", "me", 0, 0, 1, 1, 0, 0, 0],
  ["TL2", "team", 0, 1, 0, 2, 1, 0, 1],
  ["B1", "me", 0, 2, 1, 2, 1, 0, 0],
  ["B2", "me", 0, 1, 2, 1, 0, 1, 0],
  ["B3", "me", 0, 1, 0, 2, 1, 0, 1],
  ["B4", "me", 0, 1, 1, 1, 0, 0, 0],
  ["S", "me", 0, 1, 1, 1, 0, 0, 0],
  ["F", "me", 0, 0, 0, 0, 0, 0, 0],
];

test.each(LIVE_CASES)(
  "§4.1 live tiles: %s (%s)",
  async (key, scope, unassigned, waiting, calls, overdue, viewingsToday, overdueViewings, expiredLeases) => {
    const actor = ctx.seeded.actors[key];
    const h = await Today.home(ctx.h.pool, actor, FIXED_NOW, { window: "week", scope });
    expect(h.unassigned || 0).toBe(unassigned);
    expect(h.waitingOver1h || 0).toBe(waiting);
    expect(h.calls || 0).toBe(calls);
    expect(h.overdue || 0).toBe(overdue);
    expect(h.viewingsToday || 0).toBe(viewingsToday);
    expect(h.overdueViewings || 0).toBe(overdueViewings);
    expect(h.expiredLeases || 0).toBe(expiredLeases);
  }
);

const NEW_LEADS_CASES = [
  // [key, scope, today, week, month]
  ["O", "agency", 11, 23, 32],
  ["M", "agency", 11, 23, 32],
  ["TL1", "team", 3, 9, 14],
  ["TL1", "me", 0, 1, 2],
  ["TL2", "team", 2, 2, 4],
  ["B1", "me", 2, 5, 8],
  ["B2", "me", 1, 4, 6],
  ["B3", "me", 2, 2, 4],
  ["B4", "me", 0, 2, 2],
  ["O", "me", 0, 0, 0],
];

test.each(NEW_LEADS_CASES)(
  "§4.2 newLeadsSeries totals: %s (%s)",
  async (key, scope, todayN, weekN, monthN) => {
    const actor = ctx.seeded.actors[key];
    const h = await Today.home(ctx.h.pool, actor, FIXED_NOW, { window: "week", scope });
    expect(h.newLeadsSeries.today.total).toBe(todayN);
    expect(h.newLeadsSeries.week.total).toBe(weekN);
    expect(h.newLeadsSeries.month.total).toBe(monthN);
  }
);

test("§4.2 Data Entry (DE) sees unitsAdded, oldUnits, missingPhotos, and zero money/leads", async () => {
  const actor = ctx.seeded.actors.DE;
  const h = await Today.home(ctx.h.pool, actor, FIXED_NOW, { window: "week" });
  expect(h.unitsAdded.total).toBe(2); // R06, R13 in week
  expect(h.units.total).toBe(2); // R10, R11 stale
  const mp = await ctx.get("DE", "/api/v1/units?missingPhotos=true");
  expect(mp.status).toBe(200);
  expect(mp.body.total).toBe(2); // R03, R13
  expect(h.booked).toBeUndefined();
  expect(h.cash).toBeUndefined();
  expect(h.unassigned).toBeUndefined();
});

// Queries per Home call, measured on the golden seed on Dec 22 (O 62, M 55, TL1 48, B1 41, DE 11) plus 3 (plans/HOME_WORKFLOW_PLAN.md: "the app call must
// not go up"). A change that needs more must raise the figure here on purpose.
const HOME_QUERY_BUDGET = { O: 65, M: 58, TL1: 51, B1: 44, DE: 14 };

test("N+1 query-count guard on Today.home per role", async () => {
  const origQuery = ctx.h.pool.query.bind(ctx.h.pool);
  const counts = {};
  for (const [key, scope] of [["O", "agency"], ["M", "agency"], ["TL1", "team"], ["B1", "me"], ["DE", "me"]]) {
    let count = 0;
    ctx.h.pool.query = (...args) => {
      count++;
      return origQuery(...args);
    };
    await Today.home(ctx.h.pool, ctx.seeded.actors[key], FIXED_NOW, { window: "week", scope });
    ctx.h.pool.query = origQuery;
    counts[key] = count;
  }
  // On failure the message names each role over its budget with its count, so the figure can be set from it.
  const over = Object.keys(counts).filter((k) => counts[k] > HOME_QUERY_BUDGET[k]).map((k) => `${k}: ${counts[k]} > ${HOME_QUERY_BUDGET[k]}`);
  expect(over).toEqual([]);
});
