// tests/qa/search-golden.test.js — §4.4 Q1..Q21 search & parser answer key (no AI cost).
"use strict";

const { FIXED_NOW, bootGolden } = require("./_goldenHarness");

jest.setTimeout(90000);

let ctx;
let codeToKey = {};
beforeAll(async () => {
  ctx = await bootGolden({ now: FIXED_NOW });
  codeToKey = Object.fromEntries(Object.entries(ctx.seeded.units).map(([k, u]) => [u.code, k]));
});
afterAll(async () => {
  if (ctx) await ctx.close();
});

const keysOf = (res) => (res.body.items || res.body.units || []).map((u) => codeToKey[u.code]).filter(Boolean).sort();

test("§4.4 resale search queries return exact qa_key sets and never archived/sold", async () => {
  const q1 = await ctx.get("B1", "/api/v1/search?q=" + encodeURIComponent("شقة في التجمع 3 غرف"));
  expect(q1.status).toBe(200);
  expect(keysOf(q1)).toEqual(["R01", "R03", "R07", "R11", "R12"]);

  const q3 = await ctx.get("B1", "/api/v1/search?q=" + encodeURIComponent("فيلا في زايد"));
  expect(keysOf(q3)).toEqual(["R04"]);

  const q4 = await ctx.get("B1", "/api/v1/search?q=" + encodeURIComponent("شقة في التجمع مش دور أرضي"));
  expect(keysOf(q4)).toEqual(["R01", "R03", "R07", "R08", "R11", "R12"]);

  const q6 = await ctx.get("B1", "/api/v1/search?q=" + encodeURIComponent("شقة إيجار في التجمع"));
  expect(keysOf(q6)).toEqual(["R08"]);

  const q7 = await ctx.get("B1", "/api/v1/search?q=" + encodeURIComponent("شقة متشطبة في التجمع"));
  expect(keysOf(q7)).toEqual(["R01", "R03", "R07", "R08", "R12"]);

  const q10 = await ctx.get("B1", "/api/v1/search?q=" + encodeURIComponent("sha2a fel tagamo3 3 ghoraf"));
  expect(keysOf(q10)).toEqual(["R01", "R03", "R07", "R11", "R12"]);

  const q13 = await ctx.get("B1", "/api/v1/search?q=" + encodeURIComponent("شقة في العاصمة متشطبة"));
  expect(keysOf(q13)).toEqual(["R13"]); // NULL finishing is included after exact matches, never invented
  expect(q13.body.items[0].finishing).toBeNull();

  const q14 = await ctx.get("B1", "/api/v1/search?q=" + encodeURIComponent("شقة في العاصمة"));
  expect(keysOf(q14)).toEqual(["R13"]);
});
