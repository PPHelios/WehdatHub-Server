// tests/web/login-code-limits.test.js — typed sign-in code: one phone gets a few guesses whatever the IP; Arabic digits work
"use strict";

jest.mock("../../lib/whatsapp", () => require("../harness/fake-whatsapp"));
jest.mock("../../lib/telegram", () => require("../harness/fake-telegram"));
jest.mock("../../lib/ai", () => require("../harness/fake-ai"));
jest.mock("../../lib/supabase", () => require("../harness/fake-supabase"));

const request = require("supertest");
const { createHarness, closeHarness } = require("../harness/app");
const { preOf } = require("../harness/web");
const WebAuth = require("../../lib/webAuth");

jest.setTimeout(60000);

let h;
beforeEach(async () => { h = await createHarness(); });
afterEach(() => {
  delete process.env.TELEGRAM_BOT_TOKEN;
  require("../../config").resetConfig();
});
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

test("wrong tries count against the request that made them: another person's guesses do not lock the owner of the phone out", async () => {
  h.app.app.set("trust proxy", true);
  const phone = h.BROKERS.broker.phone;
  await h.query("UPDATE brokers SET telegram_user_id = 990012, telegram_chat_id = 990012 WHERE id = $1", [h.BROKERS.broker.id]);
  process.env.TELEGRAM_BOT_TOKEN = "test-token"; // the faked Telegram is used only when a bot is configured
  require("../../config").resetConfig();
  const Tg = require("../../lib/telegram");
  const post = (path, ip, body) => request(h.app.app).post(`/api/v1/auth/code/${path}`).set("X-Forwarded-For", ip).send(body);
  const mine = await post("request", "10.1.0.1", { phone });
  expect(mine.body.requestId).toMatch(/^[A-Za-z0-9_-]{20,}$/);
  const code = Tg.outbox.map((m) => String(m.text || "").match(/\b(\d{6})\b/)).filter(Boolean).pop()[1];
  const wrong = code === "000000" ? "111111" : "000000";
  // Somebody else asks for codes and guesses from many addresses: the first person's code stays valid.
  const other = await post("request", "10.2.0.1", { phone });
  for (let i = 0; i < 12; i++) await post("verify", `10.3.0.${i + 1}`, { phone, code: wrong });
  const tries = [];
  for (let i = 0; i < 6; i++) tries.push((await post("verify", "10.2.0.1", { phone, code: wrong, requestId: other.body.requestId })).status);
  expect(tries).toEqual([401, 401, 401, 401, 401, 429]);
  // Knowing the digits is not enough with another request's id.
  const third = await post("request", "10.4.0.1", { phone });
  expect((await post("verify", "10.4.0.1", { phone, code, requestId: third.body.requestId })).status).toBe(401);
  expect((await post("verify", "10.1.0.9", { phone, code, requestId: mine.body.requestId })).status).toBe(200);
});

test("asking for a code answers the same for a number nobody registered", async () => {
  const r = await request(h.app.app).post("/api/v1/auth/code/request").send({ phone: "01099999999" });
  expect(Object.keys(r.body).sort()).toEqual(["codeMinutes", "ok", "requestId"]);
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
