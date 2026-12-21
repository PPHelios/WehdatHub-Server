// tests/browser/wa-code.test.js — WhatsApp sign-in on the website: wrong-number and wrong-code messages, then the code signs in.
"use strict";

jest.mock("../../lib/whatsapp", () => require("../harness/fake-whatsapp"));
jest.mock("../../lib/ai", () => require("../harness/fake-ai"));
jest.mock("../../lib/supabase", () => require("../harness/fake-supabase"));

const { createHarness, closeHarness } = require("../harness/app");
const { resetConfig } = require("../../config");

const BASE = "http://127.0.0.1:4588";
process.env.PUBLIC_BASE_URL = BASE;
process.env.WHATSAPP_ENABLED = "true";
process.env.WHATSAPP_BUSINESS_PHONE = "201099990000";
resetConfig();
jest.setTimeout(120000);

let h, browser, server;

beforeAll(async () => {
  h = await createHarness();
  await require("../../services/waUsage").setSwitch(h.pool, true);
  const { chromium } = require("playwright");
  browser = await chromium.launch({ args: ["--no-sandbox"] });
  server = h.app.app.listen(4588);
});

afterAll(async () => {
  if (browser) await browser.close();
  if (server) server.close();
  await closeHarness();
});

const waSend = (from, text) => h.app.handleWebhookBody({ entry: [{ changes: [{ value: { messages: [{ id: "m" + Math.random(), from, type: "text", text: { body: text } }] } }] }] });

test.each([
  ["ar", "light", "الرسالة جت من رقم تاني", "بعتنالك الكود", "الكود مش صح"],
  ["en", "dark", "came from another number", "We sent your code", "That code isn't right"]
])("%s %s: typed code signs in on a small phone", async (lang, colorScheme, wrongNumber, sent, wrongCode) => {
  h.WA.reset();
  await h.query("DELETE FROM web_rate_limits");
  const context = await browser.newContext({ serviceWorkers: "block", viewport: { width: 360, height: 640 }, colorScheme });
  const pg = await context.newPage();
  await pg.goto(`${BASE}/app/login?lang=${lang}`);
  await pg.fill("input[name=phone]", h.BROKERS.broker.phone.slice(1));
  await pg.click("[data-wa-login-btn]");
  const message = decodeURIComponent((await pg.getAttribute("[data-wa-open]", "href")).split("text=")[1]);
  await pg.locator("input[name=code]").waitFor({ state: "visible" });
  expect(await pg.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);

  await waSend("201288887777", message);
  await pg.locator("[data-wa-status]", { hasText: wrongNumber }).waitFor({ timeout: 20000 });
  await waSend(h.BROKERS.broker.phone, message);
  await pg.locator("[data-wa-status]", { hasText: sent }).waitFor({ timeout: 20000 });

  const code = h.WA.outbox.find((e) => e.type === "authCode").text.match(/\b\d{6}\b/)[0];
  const submit = "form[action='/app/login/whatsapp/verify'] button";
  await pg.fill("input[name=code]", code === "000000" ? "111111" : "000000");
  await pg.click(submit);
  await pg.locator("#main").getByText(wrongCode).waitFor();
  await pg.fill("input[name=code]", code);
  await Promise.all([pg.waitForURL((u) => !u.pathname.startsWith("/app/login")), pg.click(submit)]);
  expect((await context.cookies()).some((c) => c.name === "aq_sid")).toBe(true);
  await context.close();
});
