// tests/web/quotas.test.js — The agency's limits (users, units, AI credits) show as meters on the Usage page; the
// manager dashboard links there; the guide explains them.
"use strict";

jest.mock("../../lib/whatsapp", () => require("../harness/fake-whatsapp"));
jest.mock("../../lib/ai", () => require("../harness/fake-ai"));
jest.mock("../../lib/supabase", () => require("../harness/fake-supabase"));

const { createHarness, closeHarness } = require("../harness/app");
const { signIn } = require("../harness/web");

jest.setTimeout(60000);

let h;
beforeEach(async () => {
  h = await createHarness();
});
afterAll(closeHarness);

test("the manager dashboard links to the limits; brokers can't open it; the guide explains them", async () => {
  const { agent } = await signIn(h, "admin");
  const dash = await agent.get("/app/dashboard?lang=en");
  expect(dash.status).toBe(200);
  expect(dash.text).toContain('href="/app/usage"'); // limits now live on the usage page (Dec 21)
  await h.seedBroker("owner");
  const plan = await (await signIn(h, "owner")).agent.get("/app/usage?lang=en"); // the credit request is the agency owner's
  for (const k of ["seats", "units", "credits"]) expect(plan.text).toContain(`data-meter="${k}"`);
  expect(plan.text).toContain("data-credit-table");
  expect(plan.text).not.toContain("data-credit-request");
  const guide = await agent.get("/app/guide?lang=en");
  expect(guide.text).toContain('id="limits"');
  const b = await signIn(h, "broker");
  expect((await b.agent.get("/app/dashboard")).status).toBe(403);
});
