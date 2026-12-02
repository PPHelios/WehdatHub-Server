// tests/qa/golden-seed.test.js — §3.9 independent SQL verification gate on PGlite harness.
"use strict";

const { FIXED_NOW, bootGolden, verifyGolden } = require("./_goldenHarness");

jest.setTimeout(90000);

let ctx;
beforeAll(async () => {
  ctx = await bootGolden({ now: FIXED_NOW });
});
afterAll(async () => {
  if (ctx) await ctx.close();
});

test("§3.9 golden seed verification gate passes with exact counts", async () => {
  const r = await verifyGolden(ctx.h.pool);
  expect(r.diffs).toEqual([]);
  expect(r.ok).toBe(true);
});
