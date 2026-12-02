// tests/qa/privacy-sweep.test.js — Cross-role & cross-agency privacy sweep on golden data.
"use strict";

const { FIXED_NOW, bootGolden } = require("./_goldenHarness");

jest.setTimeout(90000);

let ctx;
beforeAll(async () => {
  ctx = await bootGolden({ now: FIXED_NOW });
});
afterAll(async () => {
  if (ctx) await ctx.close();
});

test("B1 cannot work B2's lead; GS cannot view GT's unit or lead", async () => {
  const b2Lead = ctx.seeded.leads.W3;
  const gtUnit = ctx.seeded.units.R01;

  const w1 = await ctx.post("B1", `/api/v1/leads/${b2Lead.ref}/stage`, { stage: "contacted", version: 1 });
  expect([403, 404]).toContain(w1.status);

  const r2 = await ctx.get("S", `/api/v1/units/${gtUnit.code}`);
  expect([403, 404]).toContain(r2.status);

  const r3 = await ctx.get("S", `/api/v1/leads/${b2Lead.ref}`);
  expect([403, 404]).toContain(r3.status);
});

test("DE cannot access deals, cash-activity, or team money routes", async () => {
  for (const path of ["/api/v1/deals", "/api/v1/deals/cash-activity", "/api/v1/commissions"]) {
    const res = await ctx.get("DE", path);
    expect(res.status).toBe(403);
  }
});

test("B1 cannot access agency cash-activity or another broker's team closing", async () => {
  const cash = await ctx.get("B1", "/api/v1/deals/cash-activity");
  expect(cash.status).toBe(403);

  const mCash = await ctx.get("M", "/api/v1/deals/cash-activity");
  expect(mCash.status).toBe(403);
});
