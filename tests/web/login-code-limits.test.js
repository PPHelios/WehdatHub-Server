// tests/web/login-code-limits.test.js — typed sign-in code: one phone gets a few guesses whatever the IP; Arabic digits work
"use strict";

jest.mock("../../lib/whatsapp", () => require("../harness/fake-whatsapp"));
jest.mock("../../lib/ai", () => require("../harness/fake-ai"));
jest.mock("../../lib/supabase", () => require("../harness/fake-supabase"));

const request = require("supertest");
const { createHarness, closeHarness } = require("../harness/app");
const { preOf } = require("../harness/web");
const WebAuth = require("../../lib/webAuth");

jest.setTimeout(60000);

let h;
beforeEach(async () => { h = await createHarness(); });
afterAll(closeHarness);

test("many IPs cannot add up to unlimited guesses for one phone", async () => {
  h.app.app.set("trust proxy", true);
  const code = await WebAuth.issueLoginCode(h.pool, h.BROKERS.broker);
  const wrong = code === "000000" ? "111111" : "000000";
  const statuses = [];
  for (let i = 0; i < 12; i++) {
    const agent = request.agent(h.app.app);
    const pre = preOf((await agent.get("/app/login")).text);
    const r = await agent.post("/app/login/code").set("X-Forwarded-For", `10.0.0.${i + 1}`).type("form").send({ _csrf: pre, phone: h.BROKERS.broker.phone, code: wrong });
    statuses.push(r.status);
  }
  expect(statuses.slice(0, 10).every((s) => s === 422)).toBe(true);
  expect(statuses[10]).toBe(429);
});

test("a code typed with Arabic digits signs in", async () => {
  const agent = request.agent(h.app.app);
  const pre = preOf((await agent.get("/app/login")).text);
  const code = await WebAuth.issueLoginCode(h.pool, h.BROKERS.broker);
  const ar = code.replace(/\d/g, (d) => "٠١٢٣٤٥٦٧٨٩"[d]);
  const ok = await agent.post("/app/login/code").type("form").send({ _csrf: pre, phone: h.BROKERS.broker.phone, code: ar });
  expect(ok.status).toBe(303);
});

test("a blocked-plan broker can still open the report page (S12)", async () => {
  const PlanGuard = require("../../lib/planGuard");
  expect(PlanGuard.webDecision("blocked", "GET", "/report")).toBe("ok");
  expect(PlanGuard.webDecision("blocked", "POST", "/report")).toBe("ok");
});
