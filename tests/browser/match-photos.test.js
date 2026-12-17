// WhatsApp imports attach selected photos to a review plan. The archive stays in the browser.
"use strict";

jest.mock("../../lib/whatsapp", () => require("../harness/fake-whatsapp"));
jest.mock("../../lib/ai", () => require("../harness/fake-ai"));
jest.mock("../../lib/supabase", () => require("../harness/fake-supabase"));

const fs = require("fs");
const os = require("os");
const path = require("path");
const sharp = require("sharp");
const JSZip = require("jszip");
const { createHarness, closeHarness } = require("../harness/app");
const WebAuth = require("../../lib/webAuth");

process.env.PUBLIC_BASE_URL = "http://127.0.0.1:4573";
jest.setTimeout(240000);

const LOCAL = /^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?\//;
let h, browser, server, dir;

/** Picture k: a random 9×8 brightness grid blown up (never a duplicate of another) at a camera-like size. */
async function distinct(k, size = 2400) {
  let a = 0x9e3779b9 + k * 7919;
  const rnd = () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const grid = Buffer.from(Array.from({ length: 72 }, () => Math.floor(rnd() * 256)));
  return sharp(grid, { raw: { width: 9, height: 8, channels: 1 } }).resize(size, size, { kernel: "nearest" }).jpeg().toBuffer();
}

const T = (hh, mm) => `24/10/2026, ${String(hh).padStart(2, "0")}:${String(mm).padStart(2, "0")}`;
const photo = (n, who = "Ahmed", at = T(10, 14)) => `${at} - ${who}: IMG-${n}.jpg (file attached)`;
const say = (text, who = "Ahmed", at = T(10, 15)) => `${at} - ${who}: ${text}`;

async function makeZip() {
  const chat = [
    photo(1), photo(2), say("شقة NH-V1 للبيع في كمبوند هايد بارك 200 متر 3 غرف السعر 12 مليون 01012345678"),
    photo(3, "Ahmed", T(10, 29)), say("فيلا NH-V2 للبيع في كمبوند هايد بارك 300 متر 4 غرف السعر 25 مليون 01012345678", "Ahmed", T(10, 30)),
    photo(4, "Sara", T(10, 40)), // nobody's description: the tray
    photo(5, "Ahmed", T(11, 29)), // named in the chat but missing from the zip
    say("شقة NH-V3 للبيع في كمبوند هايد بارك 120 متر 2 غرف السعر 6 مليون 01012345678", "Ahmed", T(11, 30))
  ].join("\n");
  const zip = new JSZip();
  zip.file("WhatsApp Chat with Brokers.txt", chat);
  for (const k of [1, 2, 3, 4]) zip.file(`IMG-${k}.jpg`, await distinct(k), { compression: "STORE" });
  const file = path.join(dir, "export.zip");
  fs.writeFileSync(file, await zip.generateAsync({ type: "nodebuffer" }));
  return file;
}

beforeAll(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "match-photos-"));
  await makeZip();
  h = await createHarness();
  await h.seedBroker("manager");
  h.AI.respond((c) => (c.operation === "listing_extraction" ? { listing_type: "sale", market: "resale", property_type: "villa", compound: "Hyde Park", area_value: 300, bedrooms: 4, price_value: 25e6 } : null));
  const { chromium } = require("playwright");
  browser = await chromium.launch({ args: ["--no-sandbox"] });
  server = h.app.app.listen(4573);
});

afterAll(async () => {
  if (browser) await browser.close();
  if (server) server.close();
  fs.rmSync(dir, { recursive: true, force: true });
  await closeHarness();
});

async function openPage() {
  const ctx = await browser.newContext({ viewport: { width: 1100, height: 900 }, serviceWorkers: "block" });
  await ctx.route(/.*/, (route) => (LOCAL.test(route.request().url()) ? route.continue() : route.abort()));
  const pg = await ctx.newPage();
  pg.setDefaultTimeout(20000);
  const errors = [];
  pg.on("pageerror", (e) => /^Transition was (aborted|skipped)/.test(e.message) ? undefined : errors.push(e.message));
  const zipUploads = [];
  pg.on("request", (r) => {
    if (r.method() !== "POST") return;
    const body = r.postDataBuffer();
    if (/application\/zip/.test(r.headers()["content-type"] || "") || body?.includes(Buffer.from([0x50, 0x4b, 3, 4]))) zipUploads.push(r.url());
  });
  const br = h.BROKERS.manager;
  const token = await WebAuth.issueLoginToken(h.pool, { id: br.id, agency_id: br.agency_id });
  await pg.goto(`http://127.0.0.1:4573/app/login/confirm?t=${token}`);
  await pg.click("form button[type=submit], form input[type=submit]");
  await pg.waitForURL((u) => !u.pathname.includes("login"));
  await pg.goto("http://127.0.0.1:4573/app/import", { waitUntil: "networkidle" });
  await pg.click("label[for=import_tab-2]");
  return { ctx, pg, errors, zipUploads };
}

test("WhatsApp is the only photo reader and there is no standalone photo import", async () => {
  const { ctx, pg, errors } = await openPage();
  expect(await pg.locator("[data-cp]").count()).toBe(1);
  expect(await pg.locator("label[for=import_tab-3], [data-unit-url], [data-units-url], [data-unit-remove-url]").count()).toBe(0);
  expect(errors).toEqual([]);
  await ctx.close();
});

test("WhatsApp posts and photos go to review without uploading the archive", async () => {
  const { ctx, pg, errors, zipUploads } = await openPage();
  await pg.setInputFiles("[data-cp-file]", path.join(dir, "export.zip"));
  await pg.selectOption("[data-cp-range]", "custom");
  await pg.fill("[data-cp-since]", "2026-01-01");
  await pg.click("[data-cp-read]");
  await pg.waitForSelector("[data-cp-unit]");
  await pg.waitForSelector("[data-cp-strip] img");
  expect(await pg.locator("[data-cp-post]").count()).toBeGreaterThan(0);
  for (const width of [320, 1100]) {
    await pg.setViewportSize({ width, height: 900 });
    expect(await pg.locator("[data-cp-out]").evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
  }
  // A post is ticked by default once its summary is read (the button counts the ticked units and is off at 0), so wait for it.
  await pg.waitForSelector("[data-cp-apply]:not([disabled])");
  await pg.click("[data-cp-apply]");
  await pg.waitForURL(/\/app\/import\/[0-9a-f-]{36}$/);
  expect(zipUploads).toEqual([]);
  const page = await pg.content();
  expect(page).toMatch(/data-photo-pick="1"[\s\S]*name="keep_1"/);
  expect(errors).toEqual([]);
  await ctx.close();
});
