// tests/web/empty-tiles.test.js — A number tile with nothing in it is not shown (web/html.js isBlankFigure).
"use strict";

jest.mock("../../lib/whatsapp", () => require("../harness/fake-whatsapp"));
jest.mock("../../lib/ai", () => require("../harness/fake-ai"));
jest.mock("../../lib/supabase", () => require("../harness/fake-supabase"));

const { createHarness, closeHarness } = require("../harness/app");
const { signIn } = require("../harness/web");
const { isBlankFigure } = require("../../web/html");

jest.setTimeout(60000);
afterAll(closeHarness);

test("zero and missing figures are blank; real numbers and rates are not", () => {
  for (const v of [0, "0", "0 EGP", "0 ج.م", "—", null]) expect(isBlankFigure(v)).toBe(true);
  for (const v of [3, "0 / 5", "10,000 EGP", "0%", "١٠"]) expect(isBlankFigure(v)).toBe(false);
});

test("the win and loss page of a new agency shows no zero tiles", async () => {
  const h = await createHarness();
  const manager = await signIn(h, "admin");
  const res = await manager.agent.get("/app/winloss");
  expect(res.status).toBe(200);
  expect(res.text).not.toMatch(/data-kpi="(won|lost|rate)"/);
});
