// tests/api/aqarPrimeSignIn.test.js — Sign-in on the Aqar Prime test agency, by web login code and through Telegram: the login
// link comes to the broker's Telegram chat, and the website inside Telegram (Mini App) signs in from the signed initData.
"use strict";

jest.mock("../../lib/whatsapp", () => require("../harness/fake-whatsapp"));
jest.mock("../../lib/telegram", () => require("../harness/fake-telegram"));
jest.mock("../../lib/ai", () => require("../harness/fake-ai"));
jest.mock("../../lib/supabase", () => require("../harness/fake-supabase"));

const request = require("supertest");
const { createHarness, closeHarness } = require("../harness/app");
const { resetConfig } = require("../../config");
const TgInit = require("../../domain/tgInitData");
const { seedAqarPrime } = require("../../scripts/seed-aqar-prime");
const CRM = require("../fixtures/aqar-prime/crm");

jest.setTimeout(180000);

const NOW = new Date(CRM.NOW_ISO);
const TOKEN = "123:aqar-test";
const B1_PHONE = "01012340005";
const B1_TG = 7001;
let h;

beforeAll(async () => {
  process.env.TELEGRAM_BOT_TOKEN = TOKEN;
  resetConfig();
  jest.useFakeTimers({ now: NOW, doNotFake: ["nextTick", "setImmediate", "clearImmediate", "setTimeout", "clearTimeout", "setInterval", "clearInterval", "queueMicrotask", "hrtime", "performance"] });
  h = await createHarness();
  await seedAqarPrime(h.pool, h.AGENCY_A, { now: NOW });
  await h.query("UPDATE brokers SET telegram_user_id = $2, telegram_chat_id = $2 WHERE agency_id = $1 AND phone_normalized = $3", [h.AGENCY_A, B1_TG, `2${B1_PHONE}`]);
});
afterAll(() => {
  delete process.env.TELEGRAM_BOT_TOKEN;
  resetConfig();
  jest.useRealTimers();
  return closeHarness();
});

const toTelegram = (userId) => h.TG.outbox.filter((e) => e.method === "sendMessage" && e.chatId === String(userId));
const initFor = (userId) => TgInit.sign({ auth_date: String(Math.floor(NOW.getTime() / 1000)), query_id: `q${userId}${Math.random()}`, user: JSON.stringify({ id: userId, first_name: "B" }) }, TOKEN);

test("web login by phone: the sign-in link goes to the broker's Telegram chat, and it signs in once", async () => {
  const agent = request.agent(h.app.app);
  const form = await agent.get("/app/login");
  const pre = form.text.match(/name="_csrf" value="([^"]+)"/)[1];
  const sent = await agent.post("/app/login").type("form").send({ phone: B1_PHONE, _csrf: pre });
  expect(sent.status).toBe(200);
  const link = toTelegram(B1_TG).map((e) => e.text).join("\n").match(/\/app\/login\/confirm\?t=([A-Za-z0-9_-]+)/);
  expect(link).not.toBeNull();
  const token = link[1];

  const confirm = await agent.get(`/app/login/confirm?t=${token}`);
  expect(confirm.status).toBe(200);
  const pre2 = confirm.text.match(/name="_csrf" value="([^"]+)"/)[1];
  const done = await agent.post("/app/login/confirm").type("form").send({ t: token, _csrf: pre2 });
  expect(done.status).toBe(303);
  expect(done.headers.location).toBe("/app/");
  expect((await agent.get("/app/")).status).toBe(200);

  // One use only: the same link again is expired.
  const again = await agent.post("/app/login/confirm").type("form").send({ t: token, _csrf: pre2 });
  expect(again.status).toBe(410);
});

test("website inside Telegram: signed initData of a linked broker signs in once", async () => {
  const agent = request.agent(h.app.app);
  const data = initFor(B1_TG);
  const r = await agent.post("/app/tg/session").type("form").send({ initData: data, next: "/app/leads" });
  expect(r.status).toBe(200);
  expect(r.body).toEqual({ next: "/app/leads" });
  expect(r.headers["set-cookie"].join(";")).toMatch(/aq_sid=/);
  expect((await agent.get("/app/")).status).toBe(200);
  expect((await request.agent(h.app.app).post("/app/tg/session").type("form").send({ initData: data })).status).toBe(403); // replay
});

test("website inside Telegram: a Telegram user not linked to any broker is refused", async () => {
  const r = await request.agent(h.app.app).post("/app/tg/session").type("form").send({ initData: initFor(7999) });
  expect(r.status).toBe(403);
});

test("website inside Telegram: a forged signature is refused", async () => {
  const r = await request.agent(h.app.app).post("/app/tg/session").type("form").send({ initData: initFor(B1_TG).replace(String(B1_TG), "7002") });
  expect(r.status).toBe(403);
});
