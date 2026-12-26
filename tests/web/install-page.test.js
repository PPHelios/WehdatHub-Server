// tests/web/install-page.test.js — /app/signup is the install-the-app page (web sign-up form is gone; the app signs up via the API).
"use strict";

jest.mock("../../lib/whatsapp", () => require("../harness/fake-whatsapp"));
jest.mock("../../lib/telegram", () => require("../harness/fake-telegram"));
jest.mock("../../lib/ai", () => require("../harness/fake-ai"));
jest.mock("../../lib/supabase", () => require("../harness/fake-supabase"));

const request = require("supertest");
const { createHarness, closeHarness } = require("../harness/app");
const { resetConfig } = require("../../config");
const Signup = require("../../services/signup");

jest.setTimeout(90000);

const ANDROID = "https://play.google.com/store/apps/details?id=com.wehdathub";
const IOS = "https://testflight.apple.com/join/abc123";
const IPHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15";
const PIXEL = "Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 Chrome/130 Mobile";
let h;
beforeAll(async () => {
  process.env.TELEGRAM_BOT_USERNAME = "Wehdat_Hub_bot"; // a channel must work, else the page says sign-up is paused
  resetConfig();
  h = await createHarness();
  await Signup.setOpen(h.pool, true);
});
afterAll(async () => {
  delete process.env.APP_ANDROID_URL;
  delete process.env.APP_IOS_URL;
  delete process.env.TELEGRAM_BOT_USERNAME;
  resetConfig();
  await closeHarness();
});
const get = (ua, qs = "") => request(h.app.app).get(`/app/signup?lang=en${qs}`).set("User-Agent", ua || "curl");
const setLinks = (a, i) => {
  if (a) process.env.APP_ANDROID_URL = a; else delete process.env.APP_ANDROID_URL;
  if (i) process.env.APP_IOS_URL = i; else delete process.env.APP_IOS_URL;
  resetConfig();
};
const order = (text) => [...text.matchAll(/data-install="(\w+)"/g)].map((m) => m[1]);

test("env unset: coming soon, no cards, no QR", async () => {
  setLinks();
  const r = await get(PIXEL);
  expect(r.text).toContain("The app is coming soon.");
  expect(r.text).not.toContain("data-install");
  expect(r.text).not.toContain("ui-qr");
});

test("device decides which card comes first; desktop shows both with a QR each; no inline style", async () => {
  setLinks(ANDROID, IOS);
  const android = await get(PIXEL);
  expect(order(android.text)).toEqual(["android", "ios"]);
  expect(android.headers.vary).toMatch(/User-Agent/i);
  expect(order((await get(IPHONE)).text)).toEqual(["ios", "android"]);
  const desktop = await get("Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/130");
  expect(order(desktop.text)).toEqual(["android", "ios"]);
  expect(desktop.text.match(/<svg[^>]*class="ui-qr"/g)).toHaveLength(2);
  expect(desktop.text).toContain("Google Play");
  expect((await get(PIXEL)).text).not.toContain("ui-qr");
  expect(desktop.text).toContain("TestFlight");
  expect(desktop.text).not.toContain("<form");
  expect(desktop.text.match(/<main[\s\S]*<\/main>/)[0]).not.toMatch(/style=/);
});

test("one good link alone stays coming soon (the apps launch together); the old form POST is gone; ?ref= shows the code", async () => {
  setLinks("http://example.com/app.apk", IOS);
  expect((await get(PIXEL)).text).toContain("The app is coming soon.");
  for (const bad of ["javascript:alert(1)", "data:text/html,x"]) { setLinks(bad, IOS); expect(order((await get(PIXEL)).text)).toEqual([]); }
  expect((await request(h.app.app).post("/app/signup").type("form").send({ agency: "X", name: "Y", phone: "01055556666" })).status).toBe(404);
  expect((await get(PIXEL, "&ref=ab12cd")).text).toContain('data-copy-src>AB12CD</b>');
});

test("ad tracking: allowed on this page, and a store button click sends only the platform", async () => {
  setLinks(ANDROID, IOS);
  const r = await get(PIXEL, "&ref=ABC123");
  expect(r.headers["content-security-policy"]).toMatch(/script-src 'self' https:\/\/www\.googletagmanager\.com/);
  expect(r.text).toMatch(/landing\/tags\.js/);
  expect(r.text.match(/data-store="android"/g)).toHaveLength(2); // the top button and the Android card

  const code = require("fs").readFileSync(require("path").join(__dirname, "../../web/static/landing/tags.js"), "utf8");
  const run = (href) => {
    const seen = { urls: [] };
    const window = {};
    const document = { createElement: () => ({}), head: { appendChild: () => {} }, addEventListener: (_type, fn) => (seen.click = fn) };
    const history = { replaceState: (_state, _title, url) => seen.urls.push(url) };
    require("vm").runInNewContext(code, { window, document, history, location: new URL(href), URL });
    return { seen, window };
  };

  expect(run("https://staging.wehdathub.com/app/signup").seen.click).toBeUndefined();
  const { seen, window } = run("https://wehdathub.com/app/signup?lang=en&ref=ABC123");
  expect(seen.urls).toEqual(["/app/signup?lang=en"]);
  seen.click({ target: { closest: () => ({ dataset: { store: "ios" } }) } });
  expect(Array.from(window.dataLayer.at(-1))).toEqual(["event", "install_click", { platform: "ios" }]);
  expect(Array.from(window.fbq.queue.at(-1))).toEqual(["trackCustom", "InstallClick", { platform: "ios" }]);
});
