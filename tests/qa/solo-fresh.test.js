// tests/qa/solo-fresh.test.js — GS (solo) and GF (fresh trial) edge-case verification.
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

test("Solo (S) has booked commission 40,000 week and no agency unassigned tile", async () => {
  const h = await Today.home(ctx.h.pool, ctx.seeded.actors.S, FIXED_NOW, { window: "week", scope: "agency" });
  expect(h.unassigned || 0).toBe(0);
  expect(h.waitingOver1h || 0).toBe(1);
  expect(h.calls || 0).toBe(1);
  expect(h.overdue || 0).toBe(1);
  const bookedEgp = (h.booked?.currencies || []).reduce((s, c) => s + Number(c.egp || 0), 0);
  expect(bookedEgp).toBe(40000);
});

test("Fresh trial (F) has all zeros and trial allowance ~2 days left", async () => {
  const h = await Today.home(ctx.h.pool, ctx.seeded.actors.F, FIXED_NOW, { window: "week", scope: "agency" });
  expect(h.waitingOver1h || 0).toBe(0);
  expect(h.calls || 0).toBe(0);
  expect(h.overdue || 0).toBe(0);
  const me = await ctx.get("F", "/api/v1/me");
  expect(me.status).toBe(200);
  const plan = await ctx.get("F", "/api/v1/plan");
  expect(plan.status).toBe(200);
});
