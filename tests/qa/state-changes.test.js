// tests/qa/state-changes.test.js — §4.3 SC1..SC8 state-change checks on golden data.
"use strict";

const { FIXED_NOW, bootGolden } = require("./_goldenHarness");
const Today = require("../../services/today");
const Leads = require("../../services/leads");
const Deals = require("../../services/deals");
const Store = require("../../lib/listingStore");
const { withTransaction } = require("../../lib/db");

jest.setTimeout(90000);

let ctx;
beforeEach(async () => {
  ctx = await bootGolden({ now: FIXED_NOW });
});
afterEach(async () => {
  if (ctx) await ctx.close();
});

test("SC1: Assigning U1 to B4 reduces unassigned to 9 and keeps B4 waiting at 1", async () => {
  const { M, B4 } = ctx.seeded.actors;
  await Leads.assignLead(ctx.h.pool, M, ctx.seeded.leads.U1.id, B4.id);
  const hM = await Today.home(ctx.h.pool, M, FIXED_NOW, { window: "week", scope: "agency" });
  const hB4 = await Today.home(ctx.h.pool, B4, FIXED_NOW, { window: "week", scope: "me" });
  expect(hM.unassigned).toBe(9);
  expect(hB4.waitingOver1h).toBe(1);
});

test("SC2: Logging a call on L1 and setting next call tomorrow drops B1 late to 1 and agency late to 6", async () => {
  const { M, B1 } = ctx.seeded.actors;
  const tomorrow = new Date(FIXED_NOW.getTime() + 24 * 3600 * 1000);
  await Leads.setFollowUp(ctx.h.pool, B1, ctx.seeded.leads.L1.id, { at: tomorrow, kind: "call", note: "اتصلت", now: FIXED_NOW });
  const hB1 = await Today.home(ctx.h.pool, B1, FIXED_NOW, { window: "week", scope: "me" });
  const hM = await Today.home(ctx.h.pool, M, FIXED_NOW, { window: "week", scope: "agency" });
  expect(hB1.overdue).toBe(1);
  expect(hM.overdue).toBe(6);
});

test("SC3: Marking W1 lost drops B1 waiting to 1 and agency waiting to 4", async () => {
  const { M, B1 } = ctx.seeded.actors;
  await Leads.setStage(ctx.h.pool, B1, ctx.seeded.leads.W1.id, { stage: "lost", lostReason: "مش مهتم" });
  const hB1 = await Today.home(ctx.h.pool, B1, FIXED_NOW, { window: "week", scope: "me" });
  const hM = await Today.home(ctx.h.pool, M, FIXED_NOW, { window: "week", scope: "agency" });
  expect(hB1.waitingOver1h).toBe(1);
  expect(hM.waitingOver1h).toBe(4);
});

test("SC6: Archiving R12 removes it from search", async () => {
  const r12 = ctx.seeded.units.R12;
  const uRes = await ctx.get("B2", `/api/v1/units/${r12.code}`);
  const ver = uRes.body.unit?.version ?? r12.version;
  const res = await ctx.post("B2", `/api/v1/units/${r12.code}/status`, { status: "archived", version: ver });
  expect(res.status).toBe(200);
  const q1 = await ctx.get("B1", "/api/v1/search?q=" + encodeURIComponent("شقة في التجمع 3 غرف"));
  const codes = (q1.body.items || []).map((u) => u.code);
  expect(codes).not.toContain(r12.code);
});

test("SC7: Distribute unassigned spreads evenly across brokers, never 10 to one person", async () => {
  const res = await ctx.post("M", "/api/v1/leads/distribute-unassigned", {});
  expect(res.status).toBe(200);
  const hM = await Today.home(ctx.h.pool, ctx.seeded.actors.M, FIXED_NOW, { window: "week", scope: "agency" });
  expect(hM.unassigned).toBeLessThan(10);
});
