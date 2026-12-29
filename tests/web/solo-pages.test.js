// tests/web/solo-pages.test.js — A one-person account sees "your account" instead of "the company" in fixed Arabic phrases.
"use strict";

jest.mock("../../lib/whatsapp", () => require("../harness/fake-whatsapp"));
jest.mock("../../lib/ai", () => require("../harness/fake-ai"));
jest.mock("../../lib/supabase", () => require("../harness/fake-supabase"));

const { createHarness, closeHarness } = require("../harness/app");
const { signIn } = require("../harness/web");
const Credits = require("../../lib/credits");

jest.setTimeout(60000);
let h;
beforeEach(async () => {
  Credits.clearSoloCache();
  h = await createHarness();
  await h.seedBroker("manager");
});
afterAll(closeHarness);

test("a team sees 'ملخص الشركة'; the same agency down to one user sees 'ملخص شغلي'", async () => {
  const { agent } = await signIn(h, "manager");
  const team = await agent.get("/app/dashboard");
  expect(team.text).toContain("ملخص الشركة");
  await h.query("UPDATE brokers SET is_active = false WHERE agency_id = $1 AND id <> $2", [h.BROKERS.manager.agency_id, h.BROKERS.manager.id]);
  Credits.clearSoloCache();
  const solo = await agent.get("/app/dashboard");
  expect(solo.text).not.toContain("ملخص الشركة");
  expect(solo.text).toContain("ملخص شغلي");
});

test("a lone account reads about itself in English too, and the guide drops what needs a team", async () => {
  await h.query("UPDATE brokers SET preferred_lang = 'en'");
  await h.query("UPDATE brokers SET is_active = false WHERE agency_id = $1 AND id <> $2", [h.BROKERS.manager.agency_id, h.BROKERS.manager.id]);
  Credits.clearSoloCache();
  const { agent } = await signIn(h, "manager");
  const dashboard = await agent.get("/app/dashboard");
  expect(dashboard.text).toContain("Your numbers");
  expect(dashboard.text).not.toContain("Your agency&#39;s numbers");
  const guide = await agent.get("/app/guide");
  expect(guide.text).not.toContain("For managers");
  expect(guide.text).not.toContain('id="roles"');
  const questions = await agent.get("/app/guide?tab=questions");
  expect(questions.text).not.toContain("best brokers");
  expect(questions.text).not.toContain("data-qhelp-my-role");
});
