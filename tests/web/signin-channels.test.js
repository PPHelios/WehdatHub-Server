// tests/web/signin-channels.test.js — WhatsApp and Telegram on or off: the sign-in page, the trial page, the app's options and
// the team invite each show only the channels that work.
"use strict";

jest.mock("../../lib/whatsapp", () => require("../harness/fake-whatsapp"));
jest.mock("../../lib/telegram", () => require("../harness/fake-telegram"));
jest.mock("../../lib/ai", () => require("../harness/fake-ai"));
jest.mock("../../lib/supabase", () => require("../harness/fake-supabase"));

const request = require("supertest");
const { createHarness, closeHarness } = require("../harness/app");
const { resetConfig } = require("../../config");
const Signup = require("../../services/signup");
const WaUsage = require("../../services/waUsage");
const Team = require("../../services/team");
const { channels } = require("../../services/signinChannels");

jest.setTimeout(90000);

const saved = { tg: process.env.TELEGRAM_BOT_USERNAME, wa: process.env.WHATSAPP_BUSINESS_PHONE };
const put = (key, value) => { if (value === undefined) delete process.env[key]; else process.env[key] = value; };
let h;
beforeAll(async () => {
  process.env.WHATSAPP_BUSINESS_PHONE = "201099990000";
  resetConfig();
  h = await createHarness();
  await Signup.setOpen(h.pool, true);
});
afterAll(async () => {
  put("TELEGRAM_BOT_USERNAME", saved.tg);
  put("WHATSAPP_BUSINESS_PHONE", saved.wa);
  resetConfig();
  await closeHarness();
});

const set = async ({ whatsapp, telegram }) => {
  put("TELEGRAM_BOT_USERNAME", telegram ? "Wehdat_Hub_bot" : undefined);
  resetConfig();
  await WaUsage.setSwitch(h.pool, whatsapp);
};
const main = (r) => r.text.match(/<main[\s\S]*<\/main>/)[0];
const get = async (path) => main(await request(h.app.app).get(`${path}?lang=en`));

test.each([
  [true, true],
  [false, true],
  [true, false],
  [false, false]
])("WhatsApp %s, Telegram %s: every place names only what works", async (whatsapp, telegram) => {
  await set({ whatsapp, telegram });
  const login = await get("/app/login");
  const signup = await get("/app/signup");
  const options = (await request(h.app.app).get("/api/v1/auth/trial-options?waCode=1")).body;
  expect({ wa: options.waAvailable, tg: options.tgAvailable }).toEqual({ wa: whatsapp, tg: telegram });
  for (const page of [login, signup]) {
    expect(/WhatsApp/.test(page)).toBe(whatsapp);
    expect(/Telegram/.test(page)).toBe(telegram);
  }
  expect(login).toContain("Get the app and start a free trial");
  expect(/Sign-up is paused/.test(signup)).toBe(!whatsapp && !telegram);
  // The first submit button is the main way (also what Enter does): WhatsApp whenever it is on, otherwise Telegram code.
  const first = (login.match(/name="mode" value="(\w+)"/) || login.match(/value="(\w+)"[^>]*name="mode"/) || [])[1];
  expect(first).toBe(whatsapp ? "whatsapp" : telegram ? "code" : undefined);
});

test("the month's WhatsApp cap counts as off", async () => {
  await set({ whatsapp: true, telegram: true });
  await h.query("INSERT INTO wa_usage (month, total, auth) VALUES ($1, $2, $2) ON CONFLICT (month) DO UPDATE SET total = $2", [WaUsage.monthOf(), WaUsage.AUTH_CAP]);
  expect(await channels(h.pool)).toEqual({ whatsapp: false, telegram: true, any: true });
  await h.query("DELETE FROM wa_usage");
});

test("the team invite describes the app, and offers WhatsApp only while it works", () => {
  const broker = { name: "Mona", preferred_lang: "en" };
  const both = Team.inviteText(broker, "https://t.me/x", "Delta Homes", { whatsapp: true, telegram: true });
  const tg = Team.inviteText(broker, "https://t.me/x", "Delta Homes", { whatsapp: false, telegram: true });
  expect(both).toContain("the app for your units and clients");
  expect(both).toContain("No Telegram? Sign in with WhatsApp");
  expect(tg).not.toContain("WhatsApp");
});

test("the return link opens the app, with a way to the store", async () => {
  const page = await get("/app/open");
  expect(page).toContain('href="wehdathub://open"');
  expect(page).toContain('href="/app/signup"');
});
