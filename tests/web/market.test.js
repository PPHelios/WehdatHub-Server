"use strict";

jest.mock("../../lib/whatsapp", () => require("../harness/fake-whatsapp"));
jest.mock("../../lib/ai", () => require("../harness/fake-ai"));
jest.mock("../../lib/supabase", () => require("../harness/fake-supabase"));

const { createHarness, closeHarness } = require("../harness/app");
const { signIn } = require("../harness/web");

jest.setTimeout(90000);
let h;
beforeEach(async () => { h = await createHarness(); });
afterAll(closeHarness);

test("Market page uses bilingual report workspace and explains the empty state", async () => {
  await h.query("UPDATE agencies SET analytics_enabled = true WHERE id = $1", [h.AGENCY_A]);
  const { agent } = await signIn(h, "admin");
  const en = await agent.get("/app/market?lang=en");
  expect(en.status).toBe(200);
  expect(en.text).toContain('class="report-workspace market-report"');
  expect(en.text).toContain("Market summary");
  expect(en.text).toContain("Start by adding units");
  expect(en.text).toContain('href="#an-funnel"');
  expect(en.text).not.toMatch(/\sstyle=/);
  const ar = await agent.get("/app/market?lang=ar");
  expect(ar.status).toBe(200);
  expect(ar.text).toContain("ملخص السوق");
  expect(ar.text).toContain("ابدأ بإضافة وحدات");
});

test("Market page remains hidden when disabled and from brokers", async () => {
  const { agent } = await signIn(h, "admin");
  expect((await agent.get("/app/market")).status).toBe(404);
  await h.query("UPDATE agencies SET analytics_enabled = true WHERE id = $1", [h.AGENCY_A]);
  const { agent: broker } = await signIn(h, "broker");
  expect((await broker.get("/app/market")).status).toBe(404);
});
