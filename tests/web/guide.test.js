// tests/web/guide.test.js — Comprehensive verification of /app/guide
// Verifies the start and Telegram pages, the subscription page, bilingual rendering,
// role gates, and strict data sanitization against real Egyptian phone numbers and names.
"use strict";

jest.mock("../../lib/whatsapp", () => require("../harness/fake-whatsapp"));
jest.mock("../../lib/ai", () => require("../harness/fake-ai"));
jest.mock("../../lib/supabase", () => require("../harness/fake-supabase"));

const fs = require("fs");
const path = require("path");
const request = require("supertest");
const { createHarness, closeHarness } = require("../harness/app");
const Guide = require("../../web/routes/guide");

jest.setTimeout(90000);

let h;
beforeAll(async () => {
  h = await createHarness();
});
afterAll(closeHarness);

test("signed out: the guide opens in Arabic by default and in English with ?lang=en", async () => {
  const ar = await request(h.app.app).get("/app/guide");
  expect(ar.status).toBe(200);
  expect(ar.text).toContain('dir="rtl"');
  expect(ar.text).toContain("دليل سريع");
  const en = await request(h.app.app).get("/app/guide?lang=en");
  expect(en.status).toBe(200);
  expect(en.text).toContain("Quick guide");
  // Signed out sees the general sections; the app owner's own section shows only to them.
  for (const s of Guide.SECTIONS.filter((x) => x.who !== "crm")) expect(en.text).toContain(`id="${s.id}"`);
  expect(en.text).not.toContain('id="crm"');
  expect(ar.text).toContain('id="roles"');
  expect(en.text).toContain('id="roles"');
  for (const role of ["مالك الشركة", "مدير", "تيم ليد", "بروكر", "مدخل بيانات"]) expect(ar.text).toContain(role);
  for (const role of ["Owner", "Manager", "Team Lead", "Broker", "Data Entry"]) expect(en.text).toContain(role);
});

test("signed in, the guide shows each role only what it can use", async () => {
  const { signIn } = require("../harness/web");
  const broker = await signIn(h, "broker");
  const bk = (await broker.agent.get("/app/guide?lang=en")).text;
  expect(bk).toContain('id="clients"');
  expect(bk).not.toContain('id="managers"');
  const admin = await signIn(h, "admin");
  expect((await admin.agent.get("/app/guide?lang=en")).text).toContain('id="managers"');
  // Signed out sees the general sections plus the managers' one is hidden only for signed-in non-managers.
  expect((await request(h.app.app).get("/app/guide?lang=en")).text).toContain('id="start"');
});

test("the Telegram page opens, and the old removed tabs show the start page", async () => {
  const bot = await request(h.app.app).get("/app/guide?tab=bot&lang=en");
  expect(bot.text).toContain("Telegram (sign-in)");
  const old = await request(h.app.app).get("/app/guide?tab=leads&lang=en");
  expect(old.status).toBe(200);
  expect(old.text).toContain('id="start"');
});

test("R5: strict data sanitization audit verifies zero real phone numbers or customer names", async () => {
  const guideSource = fs.readFileSync(path.join(__dirname, "../../web/routes/guide.js"), "utf8");
  const enPage = (await request(h.app.app).get("/app/guide?lang=en")).text;
  const arPage = (await request(h.app.app).get("/app/guide")).text;
  const combined = guideSource + "\n" + enPage + "\n" + arPage;

  // 1. Check for real phone numbers from test datasets (RENT - All compounds.xlsx and WhatsApp Chat - ،.zip)
  const forbiddenNumbers = [
    "01069985171",
    "01200510075",
    "01111616455",
    "1111616455",
    "01223940431",
    "01005666779",
    "01140004505",
    "01001428588",
    "01026002778",
    "01123456780"
  ];
  for (const num of forbiddenNumbers) {
    expect(combined).not.toContain(num);
  }

  // 2. Check for real customer / broker names from sample datasets
  const forbiddenNames = [
    "Wafaa Tantawy",
    "Tantawy",
    "ayman",
    "Sherif Helmy",
    "Neveen",
    "Ghada El Sharkawy"
  ];
  for (const name of forbiddenNames) {
    expect(combined).not.toContain(name);
  }

  // 3. Regex assertion: any Egyptian mobile number found MUST be one of the permitted dummy numbers
  const permittedNumbers = new Set([
    "01012345678",
    "201012345678",
    "01000000101",
    "01000000102",
    "01000000103"
  ]);

  const phoneRegex = /(?:01|\+201|201)[0125]\d{8}/g;
  const matches = combined.match(phoneRegex) || [];
  for (const match of matches) {
    const raw = match.replace("+", "");
    expect(permittedNumbers.has(raw) || permittedNumbers.has("0" + raw.slice(2))).toBe(true);
  }
});

test("subscription page: live prices and bundles, and left out when the phone app opens the guide", async () => {
  const Plans = require("../../domain/plans");
  const get = (q) => request(h.app.app).get(`/app/guide?lang=en${q}`);
  const page = (await get("&page=subscription")).text;
  for (const p of Plans.PLANS) expect(page).toContain(`data-guide-plan="${p.id}"`);
  for (const b of Plans.BUNDLES) expect(page).toContain(`data-guide-bundle="${b.id}"`);
  const solo = Plans.planById("solo");
  const before = solo.prices[1];
  solo.prices[1] = 12345;
  try {
    expect((await get("&page=subscription")).text).toContain("12,345 EGP");
  } finally {
    solo.prices[1] = before;
  }
  const fromApp = (await get("&page=subscription&app=1")).text;
  expect(fromApp).not.toContain("data-guide-plan");
  expect(fromApp).not.toContain("data-guide-bundle");
  expect(fromApp).not.toContain("page=subscription");
  expect(fromApp).not.toContain('href="/"');
  expect(fromApp).not.toContain("Plan page");
  expect(fromApp).toContain("Usage page");
  const fromAppStart = (await get("&app=1")).text;
  expect(fromAppStart).toContain('id="roles"');
  expect(fromAppStart).not.toMatch(/payments|المدفوعات/i);
  const fromAppQ = (await request(h.app.app).get("/app/guide?tab=questions&lang=en&app=1")).text;
  expect(fromAppQ).not.toContain('href="/"');
  expect(fromAppQ).not.toContain("page=subscription");
  expect(fromAppQ).toContain('href="?tab=questions&amp;lang=ar&amp;app=1"');
  const webEn = (await get("")).text;
  expect(webEn).toContain('href="/"');
  expect(webEn).toContain("page=subscription");
  expect(webEn).toContain("Plan page");
  const afterLangSwitch = await request(h.app.app).get("/app/guide?lang=ar").set("Referer", "http://x/app/guide?lang=en&app=1");
  expect(afterLangSwitch.text).not.toContain("page=subscription");
});

test("photo sort text shows only while the switch is on", async () => {
  const PhotoSort = require("../../services/photoSort");
  const get = async () => (await request(h.app.app).get("/app/guide?page=browse-catalogue&lang=en")).text;
  expect(await get()).not.toContain("Sort project photos with AI");
  await PhotoSort.setPlatform(h.pool, true, "test");
  expect(await get()).toContain("Sort project photos with AI");
  await PhotoSort.setPlatform(h.pool, false, "test");
});
