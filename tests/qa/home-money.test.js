// tests/qa/home-money.test.js — §4.2 closings, hero money, finance highlights, and monthly targets.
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

const sumEgp = (fig) => (fig?.currencies || []).reduce((s, c) => s + Number(c.egp || 0), 0);

test("§4.2 Owner agency hero booked commission (today/week/month) and default EUR rate", async () => {
  const O = ctx.seeded.actors.O;
  const hToday = await Today.home(ctx.h.pool, O, FIXED_NOW, { window: "today", scope: "agency" });
  const hWeek = await Today.home(ctx.h.pool, O, FIXED_NOW, { window: "week", scope: "agency" });
  const hMonth = await Today.home(ctx.h.pool, O, FIXED_NOW, { window: "month", scope: "agency" });

  expect(sumEgp(hToday.booked)).toBe(0);
  // Week = Saturday 19 Dec..today. D1 100,000 + D5 4,000 USD * 50 + D4 lease (Sunday 20 Dec) 20,000 = 320,000
  expect(sumEgp(hWeek.booked)).toBe(320000);
  expect(hWeek.booked.missing).toEqual([]);
  expect(hMonth.booked.missing).toEqual([]);
  expect(hMonth.booked.currencies).toContainEqual(expect.objectContaining({ currency: "EUR", rate: "55", egp: "165000.00" }));
});

test("§4.2 Owner agency closings grid (today / week / month)", async () => {
  const O = ctx.seeded.actors.O;
  const hToday = await Today.home(ctx.h.pool, O, FIXED_NOW, { window: "today", scope: "agency" });
  const hWeek = await Today.home(ctx.h.pool, O, FIXED_NOW, { window: "week", scope: "agency" });
  const hMonth = await Today.home(ctx.h.pool, O, FIXED_NOW, { window: "month", scope: "agency" });

  expect([hToday.closings.primary.total, hToday.closings.resale.total, hToday.closings.leases.total]).toEqual([1, 0, 0]);
  expect([hWeek.closings.primary.total, hWeek.closings.resale.total, hWeek.closings.leases.total]).toEqual([1, 2, 1]);
  expect([hMonth.closings.primary.total, hMonth.closings.resale.total, hMonth.closings.leases.total]).toEqual([2, 4, 1]);
});

test("§4.2 Finance highlights: Owner sees cash + developer, Manager sees developer only, Broker sees neither", async () => {
  const O = ctx.seeded.actors.O;
  const M = ctx.seeded.actors.M;
  const B1 = ctx.seeded.actors.B1;

  const hO = await Today.home(ctx.h.pool, O, FIXED_NOW, { window: "week", scope: "agency" });
  expect(sumEgp(hO.cash.received)).toBe(180000); // 60,000 EGP + 2,000 USD * 50 + D4 lease paid Sunday 20 Dec 20,000
  expect(sumEgp(hO.cash.paid)).toBe(20000);
  expect(hO.developer.overdue).toBe(1);
  expect(hO.developer.claimable).toBe(1);

  const hM = await Today.home(ctx.h.pool, M, FIXED_NOW, { window: "week", scope: "agency" });
  expect(hM.cash).toBeNull();
  expect(hM.developer).toBeTruthy();

  const hB1 = await Today.home(ctx.h.pool, B1, FIXED_NOW, { window: "week", scope: "me" });
  expect(hB1.cash).toBeNull();
  expect(hB1.developer).toBeNull();
  expect(sumEgp(hB1.booked)).toBe(115000); // 40,000 + 1,500 USD * 50
});
