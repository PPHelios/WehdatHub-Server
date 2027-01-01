// tests/browser/main-paths.test.js — The main paths that must never break, in a real phone-sized browser, read back from the
// database: add a unit through every step, add a look-alike unit (the duplicate warning accepted at Next never blocks Save),
// a save whose answer is lost on the way back, a save the server never got (Try again saves once), edit a unit, and search
// finds the unit. Each failure says which step stopped and what the page showed. Fake data, fake AI, no outside network.
// Needs Chromium and Playwright. Run: npm run test:browser
"use strict";

jest.mock("../../lib/whatsapp", () => require("../harness/fake-whatsapp"));
jest.mock("../../lib/ai", () => require("../harness/fake-ai"));
jest.mock("../../lib/supabase", () => require("../harness/fake-supabase"));

const { createHarness, closeHarness } = require("../harness/app");
const WebAuth = require("../../lib/webAuth");

const PORT = 4576;
const BASE = `http://127.0.0.1:${PORT}`;
process.env.PUBLIC_BASE_URL = BASE;
jest.setTimeout(180000);

let h, browser, server;

beforeAll(async () => {
  h = await createHarness();
  const { chromium } = require("playwright");
  browser = await chromium.launch({ args: ["--no-sandbox"] });
  server = h.app.app.listen(PORT);
});

afterAll(async () => {
  if (browser) await browser.close();
  if (server) server.close();
  await closeHarness();
});

test.each([["ar", 360], ["en", 360], ["en", 1280]])("feature page steps through its screens in %s", async (lang, width) => {
  const pg = await browser.newPage({ viewport: { width, height: 820 } });
  try {
    await pg.goto(`${BASE}/features/buyer-matching?lang=${lang}`);
    for (const step of [0, 1, 2]) {
      const current = pg.locator("[data-scene]:visible");
      expect(await current.getAttribute("data-scene")).toBe(String(step));
      expect(await pg.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      if (step !== 2) await current.locator(".bm-next").click();
    }
    await pg.click('.bm-stages button[data-go="0"]');
    expect(await pg.locator('[data-scene="0"]').isVisible()).toBe(true);
  } finally {
    await pg.close();
  }
});

test("feature menu sits above the guide text and illustration", async () => {
  const pg = await browser.newPage({ colorScheme: "dark", viewport: { width: 1440, height: 900 } });
  try {
    await pg.goto(BASE + "/features/ai-assistant?lang=en");
    await pg.click(".feature-menu summary");
    expect(await pg.locator(".feature-panel a").evaluateAll(links => links.every(link => {
      const r = link.getBoundingClientRect();
      return link.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
    }))).toBe(true);
  } finally {
    await pg.close();
  }
});

test.each([["en", 1440, true], ["ar", 375, false]])("landing tour, audience and signup availability in %s", async (lang, width, open) => {
  const Signup = require("../../services/signup");
  const ctx = await browser.newContext({ viewport: { width, height: 860 }, reducedMotion: "reduce" });
  try {
    await Signup.setOpen(h.pool, open);
    const pg = await ctx.newPage();
    const errors = [];
    pg.on("pageerror", (e) => errors.push(e.message));
    await pg.goto(`${BASE}/?lang=${lang}`);
    expect(await pg.locator(".ai h3:visible").textContent()).toBe(lang === "en" ? "Your AI credits" : "رصيدك للذكاء الاصطناعي");
    expect(await pg.locator("#roles").isVisible()).toBe(false);
    expect(await pg.locator("#s2").isVisible()).toBe(true);
    expect(await pg.locator(".trial").isVisible()).toBe(open);
    expect(await pg.locator(".trial").textContent()).not.toMatch(/team|فريق/i);
    expect(await pg.locator(".nav-in").evaluate((nav) => nav.scrollWidth <= nav.clientWidth)).toBe(true);
    expect(await pg.locator(".actions .btn:visible").getAttribute("href")).toBe(open ? "/app/signup?lang=en" : "#book");
    if (width < 980) await pg.click("#menuB");
    const features = pg.locator(width < 980 ? "#menu .feature-menu" : ".links .feature-menu");
    await features.locator(":scope > summary").click();
    if (width < 980) await features.locator("details summary").first().click();
    expect(await features.locator("a").count()).toBe(23);
    expect(await features.locator("a").first().isVisible()).toBe(true);
    await pg.keyboard.press("Escape");
    for (const option of await pg.locator(".scenario-options button").all()) {
      await option.click();
      const example = pg.locator(".scenario-result:visible");
      expect(await example.getAttribute("id")).toBe(await option.getAttribute("aria-controls"));
      // the sample screen is shown by default
      expect(await example.locator("img").isVisible()).toBe(true);
      await example.locator("img").evaluate(img => img.decode());
      expect(await example.locator("img").getAttribute("src")).toContain(`-${lang}.webp`);
    }
    await pg.goto(`${BASE}/#try`);
    expect(await pg.locator("#bkForm").isVisible()).toBe(true);
    expect(await pg.locator("#f-team").isDisabled()).toBe(true);
    await pg.goto(`${BASE}/?lang=${lang}`);
    await pg.click(".watch");
    await pg.click('#tour a[href="#gp"]');
    await pg.waitForFunction(() => document.querySelector("#gp .dev-sc.on .kv")?.shadowRoot?.querySelector(".ph"));
    expect(await pg.locator(".grp:visible").count()).toBe(1);
    await pg.click('#viewSeg [data-view="agency"]');
    expect(await pg.locator(".ai .lead:visible").textContent()).toMatch(/company owner|صاحب الشركة/);
    expect(await pg.locator("#roles").isVisible()).toBe(true);
    // The agency story includes real dashboard screenshots for this language.
    expect(await pg.locator(".match-row").count()).toBe(3);
    await pg.click("#incoming");
    await pg.click("[data-log]");
    expect(await pg.locator("[data-log]").count()).toBe(0);
    await pg.click('[data-role="lead"]');
    await pg.click('[data-widget="visits"]');
    expect(await pg.locator(".smart-detail p").count()).toBe(3);
    await pg.click("[data-back]");
    await pg.click('[data-report="week"]');
    expect(await pg.locator("#captures [data-zoom] img").getAttribute("src")).toContain(`week-${lang}.webp`);
    await pg.click('[data-shot="campaigns"]');
    const reports = await pg.locator("#captures [data-zoom] img").evaluateAll((images) => images.map((img) => img.src));
    expect(reports).toHaveLength(3);
    expect(reports[1]).toContain(`platform-${lang}.webp`);
    expect(reports[2]).toContain(`campaign-table-${lang}.webp`);
    await pg.click('[data-shot="targets"]');
    await pg.click("#captures [data-zoom]");
    expect(await pg.locator("#enlarge img").getAttribute("src")).toContain(`targets-${lang}.webp`);
    await pg.keyboard.press("Escape");
    expect(await pg.locator("#s4").isVisible()).toBe(true);
    expect(await pg.locator(".grp:visible").count()).toBe(1);
    await pg.click("#lang");
    await pg.click(".actions .btn:visible");
    expect(await pg.locator("#bkForm").getAttribute("action")).toBe(open ? "/try?lang=ar" : "/try?lang=en");
    expect(await pg.locator("#f-team").isEnabled()).toBe(true);
    expect(errors).toEqual([]);
  } finally {
    await ctx.close();
    await Signup.setOpen(h.pool, false);
  }
});

test.each([["en", "ltr"], ["ar", "rtl"]])("sign-up page is the install page, no form, QR hidden on mobile in %s", async (lang, dir) => {
  const Signup = require("../../services/signup");
  await Signup.setOpen(h.pool, true);
  process.env.APP_ANDROID_URL = "https://play.google.com/store/apps/details?id=com.wehdathub";
  // Both stores together, and a channel that can send the code (services/signinChannels.js).
  process.env.APP_IOS_URL = "https://apps.apple.com/app/id1234567890";
  const bot = process.env.TELEGRAM_BOT_USERNAME;
  process.env.TELEGRAM_BOT_USERNAME = "Wehdat_Hub_bot";
  require("../../config").resetConfig();
  const ctx = await browser.newContext({ serviceWorkers: "block", viewport: { width: 390, height: 844 } });
  try {
    const pg = await ctx.newPage();
    await pg.goto(`${BASE}/app/signup?lang=${lang}`);
    expect(await pg.locator(".ui-install").evaluate((el) => getComputedStyle(el).direction)).toBe(dir);
    expect(await pg.locator("#signup").count()).toBe(0);
    expect(await pg.locator("[data-install]").first().isVisible()).toBe(true);
    expect(await pg.locator("[data-qr]").first().isVisible()).toBe(false);
  } finally {
    await ctx.close();
    delete process.env.APP_ANDROID_URL;
    delete process.env.APP_IOS_URL;
    if (bot === undefined) delete process.env.TELEGRAM_BOT_USERNAME; else process.env.TELEGRAM_BOT_USERNAME = bot;
    require("../../config").resetConfig();
    await Signup.setOpen(h.pool, false);
  }
});

const unit = async (code) => (await h.query("SELECT * FROM listings WHERE code = $1", [code]))[0];
const countLike = async (prefix) => (await h.query("SELECT count(*)::int AS n FROM listings WHERE code LIKE $1", [`${prefix}%`]))[0].n;

/** A signed-in broker on a phone-sized page; script errors are collected so a test can fail on them. */
async function openAs(who = "broker") {
  const ctx = await browser.newContext({ serviceWorkers: "block", viewport: { width: 390, height: 844 }, reducedMotion: "reduce" });
  const pg = await ctx.newPage();
  const errors = [];
  pg.on("pageerror", (e) => { if (/^Transition was (aborted|skipped)/.test(e.message)) return; errors.push(String(e.message || e)); CONSOLE.push(`pageerror ${e.message || e}`); });
  pg.on("console", (m) => { if (m.type() === "error" || m.type() === "warning") CONSOLE.push(`${m.type()} ${m.text().slice(0, 200)}`); });
  pg.on("requestfinished", async (r) => { if (/step-check/.test(r.url())) CHECKS.push(`${(await r.response())?.status()} ${(await (await r.response())?.text().catch(() => "")) ?.slice(0, 200)}`); });
  pg.on("requestfailed", (r) => { if (/step-check/.test(r.url())) CHECKS.push(`failed ${r.failure()?.errorText}`); });
  const br = h.BROKERS[who];
  // This file signs in more often than the real per-IP limit (30 / 10 min) allows.
  await h.pool.query("DELETE FROM web_rate_limits WHERE bucket LIKE 'login_confirm:%'");
  const token = await WebAuth.issueLoginToken(h.pool, { id: br.id, agency_id: br.agency_id });
  await pg.goto(`${BASE}/app/login/confirm?t=${token}`);
  await pg.click("form button[type=submit], form input[type=submit]");
  await pg.waitForLoadState("networkidle");
  return { ctx, pg, errors };
}

test.each([["en", "01055501971"], ["ar", "01055501972"]])("commission handover and payout on a phone viewport in %s", async (lang, phone) => {
  const Deals = require("../../services/deals");
  const Leads = require("../../services/leads");
  const Money = require("../../services/dealMoney");
  const [closer] = await h.query("SELECT * FROM brokers WHERE id = $1", [h.BROKERS.broker.id]);
  const [manager] = await h.query("SELECT * FROM brokers WHERE id = $1", [h.BROKERS.admin.id]);
  const lead = (await Leads.captureLead(h.pool, closer, { phones: phone, name: "Finance browser test" })).lead;
  const { deal } = await Deals.createDeal(h.pool, closer, { leadKey: lead.ref, price: 2000000, mode: "pct", pct: 2, status: "signed" });
  // Signing makes a client EGP balance; drop it so the forms below act on the USD balance only.
  await require("../../services/dealSides").clearSideBalances(h.pool, manager.agency_id, deal.id);
  await Money.addBalance(h.pool, manager, deal.id, { payer: "seller", currency: "USD", amount: "100.25" });
  const ref = Deals.refLabel(deal.ref);
  const broker = await openAs("broker");
  const office = await openAs("admin");
  const form = (pg, action) => pg.locator(`#deal-money form:has(input[name=moneyAction][value="${action}"])`).first();
  const submit = (pg, element) => Promise.all([pg.waitForNavigation(), element.locator("button[type=submit]").click()]);
  try {
    await broker.pg.goto(`${BASE}/app/deals/${ref}?lang=${lang}`);
    const collect = form(broker.pg, "collect");
    await collect.locator("[name=amount]").fill("75.25");
    await submit(broker.pg, collect);
    await office.pg.goto(`${BASE}/app/deals/${ref}?lang=${lang}`);
    const confirm = form(office.pg, "confirm");
    await confirm.evaluate((node) => { node.closest("details").open = true; });
    await confirm.locator("[name=amount]").fill("60.25");
    await submit(office.pg, confirm);
    expect(await office.pg.locator("#deal-money").textContent()).toContain("15 USD");
    const payout = form(office.pg, "pay");
    await payout.evaluate((node) => { node.closest("details").open = true; });
    await payout.locator("[name=amount]").fill("60.25");
    await submit(office.pg, payout);
    await broker.pg.reload();
    expect(await broker.pg.locator("#deal-money").textContent()).toContain("60.25 USD");
    expect(broker.errors.concat(office.errors)).toEqual([]);
  } finally {
    await broker.ctx.close();
    await office.ctx.close();
  }
});

/** What the page says right now (step error, refusal banner, save status, fields the browser refuses, a busy Next, the last
 * step checks and their answers), for failure messages. */
const pageSays = (pg) => pg.evaluate(() => {
  const out = [...document.querySelectorAll("#unit-form :is(.notice, .ui-notice).bad, [data-step-error], [data-save-status], .step-err")]
    .filter((n) => !n.hidden && n.textContent.trim()).map((n) => n.textContent.trim());
  const parts = [...document.querySelectorAll("#unit-form [data-step]")].filter((n) => !n.hidden);
  for (const f of parts.flatMap((p) => [...p.querySelectorAll("input, select, textarea")])) {
    if (f.willValidate && !f.checkValidity()) out.push(`invalid ${f.name}="${f.value}": ${f.validationMessage} [${f.outerHTML.slice(0, 160)}] options=${f.options ? f.options.length : "-"}`);
  }
  const nx = [...document.querySelectorAll("#unit-form button[type=button]")].find((b) => /^(Next|التالي)$/.test(b.textContent.trim()));
  if (nx && (nx.disabled || nx.classList.contains("is-busy"))) out.push("Next is busy (waiting for the step check)");
  return out.join(" | ");
}).then((t) => `${t}${CHECKS.length ? ` | step checks: ${CHECKS.slice(-3).join(", ")}` : " | no step check sent"}${CONSOLE.length ? ` | console: ${CONSOLE.slice(-5).join(" / ")}` : ""}`);
const CHECKS = [];
const CONSOLE = [];

const visibleStep = (pg) => pg.evaluate(() => {
  const s = [...document.querySelectorAll("#unit-form [data-step]")].find((n) => !n.hidden);
  return s ? Number(s.getAttribute("data-step")) : 0;
});

/** Taps Next and waits for the next step; fails with what the page showed if the step does not move. */
async function next(pg, label) {
  const from = await visibleStep(pg);
  const nextBtn = pg.locator("#unit-form button[type=button]", { hasText: /^(Next|التالي)$/ }).first();
  await nextBtn.click();
  // A look-alike unit is a warning with a link; tapping Next again accepts it (the same unit in Arabic and English is now recognised).
  const warned = await pg.waitForFunction(() => { const e = document.querySelector("#unit-form .step-err:not([hidden])"); return !!e && /looks like|شكلها نفس/.test(e.textContent || ""); }, null, { timeout: 4000 }).then(() => true, () => false);
  if (warned) await nextBtn.click();
  try {
    await pg.waitForFunction((f) => {
      const s = [...document.querySelectorAll("#unit-form [data-step]")].find((n) => !n.hidden);
      return s && Number(s.getAttribute("data-step")) > f;
    }, from, { timeout: 15000 });
  } catch {
    throw new Error(`${label}: Next did not move past step ${from}. Page says: ${await pageSays(pg)}`);
  }
}

/** Fills step 1 (unit and place) of the add form: the code, sale, the type, and the place through the one box. */
async function fillUnit(pg, { code, price = "9 مليون", area = "150", phone = "01012345678" }) {
  await pg.goto(`${BASE}/app/units/new?lang=en`, { waitUntil: "networkidle" });
  await pg.fill('#unit-form [name="code"]', code);
  await pg.selectOption('#unit-form [name="listing_type"]', "sale");
  await pg.selectOption('#unit-form [name="property_type"]', "apartment");
  await pg.fill("#unit-form [data-ubox-input]", "Hyde Park");
  await pg.locator("#unit-form [data-ubox-list] [data-i]", { hasText: /^Hyde Park/ }).first().click();
  return { phone, price, area };
}

/** Fills step 2 (size and price). */
async function fillSize(pg, { price, area }) {
  await pg.fill('#unit-form [name="price_value"]', price);
  await pg.fill('#unit-form [name="area_value"]', area);
  await pg.fill('#unit-form [name="bedrooms"]', "3");
  await pg.fill('#unit-form [name="bathrooms"]', "2");
  await pg.selectOption('#unit-form [name="finishing"]', "fully_finished");
}

/** Goes from step `from` (1 = unit and place) to the last step (owner, check and save), filling size and owner on the way. */
async function toSave(pg, opts, label, { from = 1 } = {}) {
  if (from <= 1) await next(pg, `${label} step 1`);
  if (from <= 2) {
    await fillSize(pg, opts);
    await next(pg, `${label} step 2`);
  }
  await next(pg, `${label} step 3`);
  await pg.fill('#unit-form [name="owner_name"]', "Mr Owner");
  await pg.fill('#unit-form [name="owner_phone"]', opts.phone);
  await pg.waitForSelector("#unit-form [data-review]", { timeout: 15000 });
  await pg.waitForFunction(() => {
    const b = document.querySelector("#unit-form [data-save-row] button[type=submit]");
    const ack = document.querySelector("#unit-form [data-warn-ack]");
    return b && (!b.disabled || (ack && !ack.checked));
  }, null, { timeout: 15000 });
  if (await pg.locator("#unit-form [data-warn-ack]").count()) await pg.check("#unit-form [data-warn-ack]");
}

/** Taps Save and waits for the unit page; fails with what the page showed if it never gets there. */
async function save(pg, label, timeout = 30000) {
  await pg.click("#unit-form [data-save-row] button[type=submit]");
  try {
    await pg.waitForURL(/\/app\/units\/[^/?]+\?saved=1/, { timeout });
  } catch {
    throw new Error(`${label}: Save did not open the saved unit. Page says: ${await pageSays(pg)}`);
  }
  return decodeURIComponent(pg.url().match(/units\/([^?]+)/)[1]);
}

test("add a unit through every step: it is saved with what was typed", async () => {
  const { ctx, pg, errors } = await openAs();
  const opts = await fillUnit(pg, { code: "MP-ADD1", phone: "01011110001" });
  await toSave(pg, opts, "add");
  const code = await save(pg, "add");
  expect(code).toBe("MP-ADD1");
  const u = await unit("MP-ADD1");
  expect(u).toBeTruthy();
  expect(Number(u.price_value)).toBe(9e6);
  expect(Number(u.area_value)).toBe(150);
  expect(u.bedrooms).toBe(3);
  expect(u.agency_id).toBe(h.BROKERS.broker.agency_id);
  expect(errors).toEqual([]);
  await ctx.close();
});

test("a look-alike unit: the warning shows at Next, Next again accepts it, and Save is never blocked by it", async () => {
  await h.insertListing({ code: "MP-DUP0", title: "MP-DUP0", compound: "Hyde Park", price_value: 7e6, area_value: 133, bedrooms: 3, bathrooms: 2 });
  const { ctx, pg, errors } = await openAs();
  // Same compound, type, rooms, size and price as MP-DUP0: the server calls it a look-alike.
  const opts = await fillUnit(pg, { code: "MP-DUP1", price: "7 مليون", area: "133", phone: "01022220001" });
  await next(pg, "duplicate step 1");
  // The look-alike is found when the size and price are known: leaving step 2.
  await fillSize(pg, opts);
  await pg.locator("#unit-form button[type=button]", { hasText: /^(Next|التالي)$/ }).first().click();
  await pg.waitForFunction(() => /MP-DUP0/.test(document.querySelector("#unit-form")?.textContent || ""), null, { timeout: 15000 }).catch(async () => {
    throw new Error(`duplicate: no look-alike warning at Next. Page says: ${await pageSays(pg)}`);
  });
  expect(await visibleStep(pg)).toBe(2);
  await next(pg, "duplicate: Next again after the warning");
  await toSave(pg, opts, "duplicate", { from: 3 });
  const code = await save(pg, "duplicate accepted");
  expect(code).toBe("MP-DUP1");
  expect(await countLike("MP-DUP")).toBe(2);
  expect(errors).toEqual([]);
  await ctx.close();
});

test("the server saves but its answer is lost: the page checks and opens the saved unit, saved once", async () => {
  const { ctx, pg, errors } = await openAs();
  const opts = await fillUnit(pg, { code: "MP-LOST1", phone: "01033330001" });
  await toSave(pg, opts, "lost answer");
  // The save reaches the server, then the connection drops before the answer gets back.
  await pg.route("**/app/units/new", async (route) => {
    if (route.request().method() !== "POST") return route.continue();
    await route.fetch();
    await route.abort("connectionreset");
  });
  const code = await save(pg, "lost answer");
  expect(code).toBe("MP-LOST1");
  expect(await countLike("MP-LOST")).toBe(1);
  expect(errors).toEqual([]);
  await ctx.close();
});

test("the server never gets the save: the page says not saved, keeps the form, and Try again saves once", async () => {
  const { ctx, pg, errors } = await openAs();
  const opts = await fillUnit(pg, { code: "MP-NET1", phone: "01044440001" });
  await toSave(pg, opts, "no connection");
  await pg.route("**/app/units/new", (route) => (route.request().method() === "POST" ? route.abort("connectionfailed") : route.continue()));
  await pg.click("#unit-form [data-save-row] button[type=submit]");
  const retry = pg.locator("#unit-form [data-save-status] button", { hasText: /Try again|جرب تاني|حاول/ });
  await retry.waitFor({ timeout: 30000 }).catch(async () => {
    throw new Error(`no connection: no "not saved" message with Try again. Page says: ${await pageSays(pg)}`);
  });
  expect(await countLike("MP-NET")).toBe(0);
  // The form is kept as typed.
  expect(await pg.inputValue('#unit-form [name="code"]')).toBe("MP-NET1");
  await pg.unroute("**/app/units/new");
  await retry.click();
  await pg.waitForURL(/\/app\/units\/MP-NET1\?saved=1/, { timeout: 30000 }).catch(async () => {
    throw new Error(`no connection: Try again did not save. Page says: ${await pageSays(pg)}`);
  });
  expect(await countLike("MP-NET")).toBe(1);
  expect(errors).toEqual([]);
  await ctx.close();
});

test("edit a unit: the new price is saved and the unit page opens", async () => {
  await h.insertListing({ code: "MP-EDIT1", title: "MP-EDIT1", compound: "Hyde Park", price_value: 5e6, area_value: 120, bedrooms: 2, bathrooms: 1 });
  const { ctx, pg, errors } = await openAs();
  await pg.goto(`${BASE}/app/units/MP-EDIT1/edit?lang=en`, { waitUntil: "networkidle" });
  await pg.fill('#unit-form [name="price_value"]', "6 مليون");
  // The edit form may be stepped or one page; walk to Save either way.
  for (let i = 0; i < 5 && !(await pg.locator("#unit-form [data-save-row] button[type=submit]").isVisible()); i++) {
    await next(pg, `edit step ${i + 1}`);
  }
  await pg.waitForSelector("#unit-form [data-review]", { timeout: 15000 });
  if (await pg.locator("#unit-form [data-warn-ack]").count()) await pg.check("#unit-form [data-warn-ack]");
  const code = await save(pg, "edit");
  expect(code).toBe("MP-EDIT1");
  expect(Number((await unit("MP-EDIT1")).price_value)).toBe(6e6);
  expect(errors).toEqual([]);
  await ctx.close();
});

test("search: a typed search finds a unit of this agency and never another agency's", async () => {
  const listing = await h.insertListing({ code: "MP-FIND1", title: "MP-FIND1", compound: "Hyde Park", price_value: 8e6, area_value: 160, bedrooms: 3, bathrooms: 2 });
  await h.insertListing({ code: "MP-RIVAL1", title: "MP-RIVAL1", compound: "Hyde Park", price_value: 8e6, area_value: 160, bedrooms: 3, bathrooms: 2, agency_id: h.BROKERS.rival.agency_id });
  await h.insertListing({ code: "MP-PRIMARY", title: "MP-PRIMARY", compound: "Hyde Park", market: "primary", price_value: 8e6, area_value: 160, bedrooms: 3 });
  for (let i = 0; i < 6; i++) {
    await h.query("INSERT INTO listing_images (listing_id, agency_id, position, url) VALUES ($1, $2, $3, $4)", [listing.id, listing.agency_id, i, `https://storage.test/listing-images/browser-${i}.png`]);
  }
  const { ctx, pg, errors } = await openAs();
  const photo = (route) => route.fulfill({ path: "web/static/icons/icon-192.png" });
  await pg.route("https://storage.test/**", photo);
  await pg.goto(`${BASE}/app/?lang=en`, { waitUntil: "networkidle" });
  const workspace = pg.locator(".today-workspace");
  // One column on a phone.
  expect(await workspace.evaluate((el) => getComputedStyle(el).gridTemplateColumns.split(" ").length)).toBe(1);
  await pg.setViewportSize({ width: 1440, height: 900 });
  expect(await workspace.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  await pg.setViewportSize({ width: 390, height: 844 });
  const box = pg.locator('form [name="q"]').first();
  await box.fill("apartment in Hyde Park 3 bedrooms");
  await box.press("Enter");
  await pg.waitForLoadState("networkidle");
  const text = await pg.textContent("body");
  if (!/MP-FIND1/.test(text)) throw new Error(`search: MP-FIND1 not in the results. Page says: ${text.replace(/\s+/g, " ").slice(0, 400)}`);
  expect(text).not.toMatch(/MP-RIVAL1/);
  const resultUrl = pg.url();
  const result = pg.locator('a[href="/app/units/MP-FIND1"]').first();
  await result.click();
  await pg.goBack();
  expect(pg.url()).toBe(resultUrl);
  expect(await result.isVisible()).toBe(true);
  await result.click();
  await pg.locator('.car-slide[id] img[loading="eager"]').nth(4).waitFor({ state: "attached" });
  expect(await pg.locator('.car-slide[id] img[loading="eager"]').count()).toBe(5);
  await pg.goto(pg.url().split("#")[0] + "/share");
  await pg.locator("[data-share-form] button[type=submit]").click();
  const link = (await pg.locator("[data-share-url]").innerText()).trim();
  const guest = await browser.newPage();
  try {
    await guest.route("https://storage.test/**", photo);
    expect((await guest.goto(link)).ok()).toBe(true);
    await guest.locator('.car-slide[id] img[loading="eager"]').nth(4).waitFor({ state: "attached" });
    expect(await guest.locator('.car-slide[id] img[loading="eager"]').count()).toBe(5);
    expect(await guest.locator("body").innerText()).toMatch(/Hyde Park/i);
  } finally {
    await guest.close();
  }
  expect((await pg.goto(resultUrl)).ok()).toBe(true);
  expect(await pg.locator('a[href="/app/units/MP-FIND1"]').first().isVisible()).toBe(true);
  await box.fill("apartment in Hyde Park 3 bedrooms");
  const scope = pg.getByLabel("Search scope");
  await scope.selectOption("primary");
  expect(await box.inputValue()).toBe("apartment in Hyde Park 3 bedrooms");
  await box.press("Enter");
  await pg.locator('a[href="/app/units/MP-PRIMARY"]').first().waitFor();
  expect(await pg.locator('a[href="/app/units/MP-FIND1"]').count()).toBe(0);
  expect(await scope.inputValue()).toBe("primary");
  expect(errors).toEqual([]);
  await ctx.close();
});

test("Unit details, add and edit fit both directions with lease and private controls", async () => {
  const code = "MP-DETAIL-RENT";
  await h.insertListing({ code, listing_type: "rent", price_value: 42000, compound: "Palm Hills New Cairo – Phase 3" });
  const { ctx, pg, errors } = await openAs("broker");
  try {
    for (const [width, lang] of [[320, "en"], [390, "ar"], [1366, "en"]]) {
      await pg.setViewportSize({ width, height: 900 });
      for (const path of [code, "new", code + "/edit"]) {
        await pg.goto(`${BASE}/app/units/${path}?lang=${lang}`);
        if (path === code) {
          for (const id of ["private", "lease"]) {
            const section = pg.locator(`.unit-sections > details:has(#${id})`);
            await section.locator("summary").first().click({ timeout: 4000 });
            expect(await pg.locator(`#${id} form`).first().isVisible()).toBe(true);
          }
        } else {
          expect(await pg.locator("#unit-form").isVisible()).toBe(true);
        }
        const overflow = await pg.evaluate(() => document.documentElement.scrollWidth - innerWidth);
        expect({ width, path, overflow }).toEqual({ width, path, overflow: 0 });
      }
    }
    expect(errors).toEqual([]);
  } finally {
    await ctx.close();
  }
});

test("Units stays card-only with working filters on phones and desktops", async () => {
  for (const code of ["MP-CARDS-A", "MP-CARDS-B"]) {
    await h.insertListing({ code, compound: "Hyde Park", property_type: "apartment", price_value: 2450000, broker_id: h.BROKERS.broker.id });
  }
  const { ctx, pg, errors } = await openAs("admin");
  try {
    await pg.emulateMedia({ reducedMotion: "reduce" });
    for (const [width, lang] of [[320, "en"], [390, "ar"], [1280, "en"]]) {
      await pg.setViewportSize({ width, height: 900 });
      await pg.goto(`${BASE}/app/units?lang=${lang}&q=MP-CARDS`);
      const workspace = pg.locator(".units-workspace");
      expect(await workspace.locator("table, a[href*='view=table']").count()).toBe(0);
      const cards = workspace.locator(".inventory-unitcard");
      expect(await cards.count()).toBe(2);
      expect(await cards.evaluateAll((items) => items.every((card) => {
        const photo = card.querySelector(".uc-photo");
        return photo.offsetTop === 0 && photo.offsetHeight === card.clientHeight;
      }))).toBe(true);
      const [first, second] = await Promise.all([cards.nth(0).boundingBox(), cards.nth(1).boundingBox()]);
      expect(width < 820 ? second.y > first.y : second.y === first.y).toBe(true);
      const statusTabs = await workspace.locator(".units-status a").all();
      expect(statusTabs).toHaveLength(4);
      const [active, sold, archived, deleted] = await Promise.all(statusTabs.map((tab) => tab.boundingBox()));
      // Shared chip row: chips keep their own width and sit side by side, never a grid of wide boxes.
      expect(active.y).toBe(sold.y);
      expect(Math.max(active.height, sold.height, archived.height, deleted.height) - Math.min(active.height, sold.height, archived.height, deleted.height)).toBeLessThan(2);
      expect(active.width).toBeLessThan(width / 2);
      const [search, filters] = await Promise.all([
        workspace.locator(".searchbox").boundingBox(),
        workspace.locator(".workspace-filters").boundingBox()
      ]);
      expect(search.y).toBeCloseTo(filters.y, 0);
      expect(await pg.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width); // the chip row slides on its own
    }
    await pg.locator(".workspace-filters summary").click();
    const search = pg.locator("#unit-q");
    await search.fill("MP-CARDS-A");
    await pg.waitForURL(/q=MP-CARDS-A/);
    expect(await pg.locator(".inventory-unitcard").count()).toBe(1);
    await pg.locator(".inventory-unitcard input.pick").check();
    expect(await pg.locator("#bulk").isVisible()).toBe(true);
    expect(errors).toEqual([]);
  } finally {
    await ctx.close();
  }
});

test("Owners search and linked units work across phone and desktop layouts", async () => {
  const broker = h.BROKERS.broker;
  const listing = await h.insertListing({ code: "MP-OWNERS-UNIT", broker_id: broker.id, details: { owner_name: "MP Owner", owner_phone: "01081234071" } });
  const brokerRow = (await h.query("SELECT * FROM brokers WHERE id = $1", [broker.id]))[0];
  await require("../../services/unitOwners").syncFromListing(h.pool, brokerRow, listing);
  const { ctx, pg, errors } = await openAs("admin");
  try {
    for (const [width, lang] of [[320, "ar"], [1280, "en"]]) {
      await pg.setViewportSize({ width, height: 850 });
      await pg.goto(`${BASE}/app/owners?lang=${lang}`);
      const directory = pg.locator(".owners-workspace");
      expect(await directory.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
      const [search, filters] = await Promise.all([directory.locator(".searchbox").boundingBox(), directory.locator(".owner-filters").boundingBox()]);
      expect(width < 820 ? filters.y > search.y : Math.abs(filters.y - search.y) < 1).toBe(true);
      const entry = directory.locator("[data-owner]").filter({ hasText: "MP Owner" });
      expect(await entry.textContent()).not.toContain("201081234071");
      await entry.locator(".owner-identity").click();
      const profile = pg.locator("[data-owner-profile]");
      expect(await profile.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
      const [summary, portfolio] = await Promise.all([profile.locator(".owner-summary").boundingBox(), profile.locator(".owner-units-panel").boundingBox()]);
      expect(width < 820 ? portfolio.y > summary.y : portfolio.y === summary.y).toBe(true);
      await profile.locator('[data-owner-units] a[href="/app/units/MP-OWNERS-UNIT"]').click();
      expect(new URL(pg.url()).pathname).toBe("/app/units/MP-OWNERS-UNIT");
    }
    await pg.goto(`${BASE}/app/owners?lang=en&cold_call_unitless=1`);
    await pg.locator("#owner-q").fill("MP Owner");
    await pg.waitForURL((url) => url.searchParams.get("q") === "MP Owner");
    expect(new URL(pg.url()).searchParams.get("cold_call_unitless")).toBe("1");
    expect(errors).toEqual([]);
  } finally {
    await ctx.close();
  }
});

test("Data entry confirms an old unit from the units page strip", async () => {
  await h.insertListing({ code: "MP-OLD-INLINE", confirmed_at: new Date(Date.now() - 24 * 86400000), broker_id: h.BROKERS.broker.id });
  // Only data entry gets the old-units card (services/today.js), and their home is /app/units, where it shows as a strip.
  await h.pool.query("UPDATE brokers SET role = 'data_entry' WHERE id = $1", [h.BROKERS.colleague.id]);
  const { ctx, pg } = await openAs("colleague");
  try {
    await pg.goto(`${BASE}/app/units`);
    const row = pg.locator('[data-today-card="old-units"] li').filter({ hasText: "MP-OLD-INLINE" });
    await row.locator('[name="status"][value="active"]').click();
    await pg.waitForLoadState("networkidle");
    expect(Date.now() - new Date((await unit("MP-OLD-INLINE")).confirmed_at).getTime()).toBeLessThan(60000);
  } finally {
    await ctx.close();
    await h.pool.query("UPDATE brokers SET role = 'broker' WHERE id = $1", [h.BROKERS.colleague.id]);
  }
});

test("agency admin can move from Today to Dashboard on a wide screen", async () => {
  const { ctx, pg, errors } = await openAs("admin");
  try {
    await pg.setViewportSize({ width: 1440, height: 900 });
    await pg.goto(`${BASE}/app/?lang=en`);
    const workspace = pg.locator(".today-workspace");
    expect(await workspace.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
    await pg.locator("main").getByRole("link", { name: "Agency dashboard", exact: true }).click();
    expect(new URL(pg.url()).pathname).toBe("/app/dashboard");
    expect(await pg.locator("main").isVisible()).toBe(true);
    expect(errors).toEqual([]);
  } finally {
    await ctx.close();
  }
});

test("Inbox marks read inline and respects confirmation before deleting", async () => {
  const broker = h.BROKERS.broker;
  await require("../../lib/notifications").notifyBroker(h.pool, broker, { kind: "match", title: "MP inbox inline", dedupeKey: "mp-inbox-inline", url: "/app/notifications" });
  const { ctx, pg } = await openAs("broker");
  try {
    await pg.goto(`${BASE}/app/notifications`);
    await pg.evaluate(() => { window.inboxInline = true; });
    const row = pg.locator("#inbox-panel [data-notification]").filter({ hasText: "MP inbox inline" });
    const before = await pg.locator("#inbox-bell").getAttribute("aria-label");
    await row.locator('form[hx-post*="/read"] button').click();
    await row.locator('form[hx-post*="/read"]').waitFor({ state: "detached" });
    expect(await pg.locator("#inbox-bell").getAttribute("aria-label")).not.toBe(before);
    const remove = row.locator("[data-delete-notification]");
    pg.once("dialog", (dialog) => dialog.dismiss());
    await remove.click();
    expect(await row.isVisible()).toBe(true);
    pg.once("dialog", (dialog) => dialog.accept());
    await remove.click();
    await row.waitFor({ state: "detached" });
    expect(await pg.evaluate(() => window.inboxInline)).toBe(true);
  } finally {
    await ctx.close();
  }
});

test("the capsule clears floating Search in Arabic and English, and the desktop rail takes over", async () => {
  const { ctx, pg } = await openAs("broker");
  try {
    await pg.setViewportSize({ width: 320, height: 720 });
    for (const [lang, dir, colorScheme] of [["en", "ltr", "light"], ["ar", "rtl", "dark"]]) {
      await pg.emulateMedia({ colorScheme });
      await pg.goto(`${BASE}/app/search?lang=${lang}`);
      await pg.keyboard.press("Tab");
      const skip = pg.locator('.skip-main');
      expect(await skip.evaluate((el) => el === document.activeElement)).toBe(true);
      await pg.keyboard.press("Enter");
      expect(await pg.locator("#main").evaluate((el) => el === document.activeElement)).toBe(true);
      const bar = pg.locator(".tabbar");
      expect(await bar.evaluate((el) => getComputedStyle(el).direction)).toBe(dir);
      expect(await bar.evaluate((el) => [...el.querySelectorAll("a")].every((tab) => tab.scrollWidth <= tab.clientWidth))).toBe(true);
      const floating = pg.locator(".searchbox.float").first();
      if (await floating.isVisible()) {
        const [search, tabs] = await Promise.all([floating.boundingBox(), bar.boundingBox()]);
        expect(search.y + search.height).toBeLessThan(tabs.y);
      }
    }
    await pg.setViewportSize({ width: 1280, height: 800 });
    expect(await pg.locator(".tabbar").isVisible()).toBe(false);
    expect(await pg.locator(".sidemenu").isVisible()).toBe(true);
  } finally {
    await ctx.close();
  }
});

test("mobile lead queue filters stay on one row that slides, in English and Arabic", async () => {
  const { ctx, pg } = await openAs("admin");
  try {
    for (const [width, lang] of [[320, "en"], [390, "ar"]]) {
      await pg.setViewportSize({ width, height: 800 });
      await pg.goto(`${BASE}/app/leads?lang=${lang}`);
      const items = await pg.locator(".lead-queue-filters > a").all();
      // The cards rise into place: measure after that, or the four boxes are read at different frames.
      await pg.locator(".lead-queue-filters > a").evaluateAll((els) => Promise.all(els.flatMap((e) => e.getAnimations()).map((an) => an.finished)));
      expect(items).toHaveLength(4);
      const [first, second, third, fourth] = await Promise.all(items.map((item) => item.boundingBox()));
      expect(new Set([first, second, third, fourth].map((box) => box.y)).size).toBe(1);
      expect(await pg.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    }
  } finally {
    await ctx.close();
  }
});

test("the bulk assignment bar stays above the mobile navigation when a lead is selected", async () => {
  const broker = h.BROKERS.broker;
  const { lead } = await require("../../services/leads").captureLead(h.pool, broker, { name: "MP bulk lead", phones: "01034123000" }, { quiet: true });
  const { ctx, pg } = await openAs("admin");
  try {
    await pg.setViewportSize({ width: 320, height: 720 });
    await pg.goto(`${BASE}/app/leads?lang=en`);
    const bar = pg.locator("#lead-bulk");
    expect(await bar.isVisible()).toBe(false);
    await pg.locator(".leadcard").filter({ hasText: "MP bulk lead" }).locator('input[name="lead"]').check();
    expect(await bar.isVisible()).toBe(true);
    const [bulk, tabs] = await Promise.all([bar.boundingBox(), pg.locator(".tabbar").boundingBox()]);
    expect(bulk.y + bulk.height).toBeLessThan(tabs.y);
    await bar.locator("select").selectOption(h.BROKERS.colleague.id);
    await Promise.all([pg.waitForNavigation(), bar.locator("button").click()]);
    const [current] = await h.query("SELECT assigned_broker_id FROM leads WHERE id = $1", [lead.id]);
    expect(current.assigned_broker_id).toBe(h.BROKERS.colleague.id);
  } finally {
    await ctx.close();
  }
});

test("catalogue media and facts adapt to the viewport and keep project tools reachable", async () => {
  const admin = h.BROKERS.admin;
  const project = (await h.query("INSERT INTO projects (agency_id, name, status) VALUES ($1, 'Browser Project', 'selling') RETURNING id", [admin.agency_id]))[0];
  await h.query("INSERT INTO project_images (agency_id, project_id, url, mime, role, position) VALUES ($1, $2, 'https://img.example/project.jpg', 'image/jpeg', 'shared', 0)", [admin.agency_id, project.id]);
  const { ctx, pg } = await openAs("admin");
  try {
    await pg.route("https://img.example/**", (route) => route.fulfill({ path: "web/static/icons/icon-192.png" }));
    const path = BASE + "/app/catalogue/projects/" + project.id;
    for (const dir of ["ltr", "rtl"]) {
      await pg.goto(path + (dir === "rtl" ? "?lang=ar" : "?lang=en"));
      const overview = pg.locator(".project-overview");
      await pg.setViewportSize({ width: 390, height: 844 });
      const positions = () => overview.evaluate((el) => {
        const [media, facts] = [...el.children].map((child) => child.getBoundingClientRect());
        return { mediaX: media.x, mediaBottom: media.bottom, factsX: facts.x, factsY: facts.y, direction: getComputedStyle(el).direction };
      });
      const narrow = await positions();
      expect(narrow.direction).toBe(dir);
      expect(narrow.factsY).toBeGreaterThanOrEqual(narrow.mediaBottom);
      await pg.setViewportSize({ width: 768, height: 900 });
      const tablet = await positions();
      expect(tablet.factsY).toBeGreaterThanOrEqual(tablet.mediaBottom);
      expect(await overview.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
      await pg.setViewportSize({ width: 1440, height: 900 });
      const wide = await positions();
      expect(dir === "rtl" ? wide.mediaX : wide.factsX).toBeGreaterThan(dir === "rtl" ? wide.factsX : wide.mediaX);
    }
    await pg.locator('.hub-tabs a[href="/app/ask?mode=primary"]').click();
    expect(await pg.locator('select[name="mode"]').inputValue()).toBe("primary");
    await pg.goBack();
    await pg.locator("[data-present-link]").click();
    await pg.waitForURL(/\/present(\?|$)/); // the click navigates; isVisible() does not wait for the new page
    expect(await pg.locator("[data-presentation]").isVisible()).toBe(true);
    await pg.goBack();
    await pg.locator("[data-calc-link]").click();
    await pg.waitForURL(/\/app\/payment\?/);
    expect(new URL(pg.url()).searchParams.get("project")).toBe(project.id);
  } finally {
    await ctx.close();
  }
});

test.each([["admin", "admin"], ["team lead", "colleague"]])("Leads opens the Pipeline and Client requests the saved searches; Compare sits under Units for %s", async (role, who) => {
  const changed = role === "team lead";
  if (changed) {
    await h.query("UPDATE brokers SET role = 'team_lead' WHERE id = $1", [h.BROKERS[who].id]);
    await h.query("UPDATE agencies SET team_style = 'structured' WHERE id = $1", [h.AGENCY_A]);
  }
  let ctx;
  try {
    const session = await openAs(who);
    ctx = session.ctx;
    const { pg } = session;
    await pg.goto(BASE + "/app/leads?lang=en");
    const tabs = pg.locator(".hub-tabs");
    expect(await tabs.locator('[aria-current="page"]').getAttribute("href")).toBe("/app/leads");
    await tabs.locator('a[href="/app/leads/board"]').click();
    expect(await tabs.locator('[aria-current="page"]').getAttribute("href")).toBe("/app/leads/board");
    await pg.goto(BASE + "/app/requests");
    await tabs.locator('a[href="/app/searches"]').click();
    expect(await tabs.locator('[aria-current="page"]').getAttribute("href")).toBe("/app/searches");
    expect(await tabs.locator('a[href="/app/compare"]').count()).toBe(0);
    await pg.goto(BASE + "/app/units?lang=en");
    await pg.locator('.hub-tabs a[href="/app/compare"]').click();
    expect(new URL(pg.url()).pathname).toBe("/app/compare");
    if (changed) {
      expect((await pg.goto(BASE + "/app/team")).ok()).toBe(true);
      expect(await pg.locator("[data-lead-rules]").count()).toBe(0);
    }
  } finally {
    if (ctx) await ctx.close();
    if (changed) {
      await h.query("UPDATE brokers SET role = 'broker' WHERE id = $1", [h.BROKERS[who].id]);
      await h.query("UPDATE agencies SET team_style = DEFAULT WHERE id = $1", [h.AGENCY_A]);
    }
  }
});

test("mobile pipeline can move a lead using the stage control", async () => {
  const { lead } = await require("../../services/leads").captureLead(
    h.pool, h.BROKERS.broker, { name: "Browser stage lead", phones: "01034123001" }, { quiet: true }
  );
  const ref = "L-" + String(lead.ref).padStart(4, "0");
  const { ctx, pg } = await openAs("admin");
  try {
    await pg.goto(BASE + "/app/leads/board?lang=en");
    const card = pg.locator('[data-lead="' + ref + '"]');
    await card.locator("summary").click();
    await card.getByLabel("Move " + ref + " to stage").selectOption("contacted");
    await card.getByRole("button", { name: "Move", exact: true }).press("Enter");
    await pg.locator("#col-contacted").locator(card).waitFor();
    expect((await h.query("SELECT stage FROM leads WHERE id = $1", [lead.id]))[0].stage).toBe("contacted");
  } finally {
    await ctx.close();
  }
});

test("Deals keeps deals, commissions and leases together", async () => {
  const { ctx, pg } = await openAs("broker");
  try {
    await pg.goto(BASE + "/app/deals?lang=en");
    const tabs = pg.locator(".hub-tabs");
    expect(await tabs.locator('[aria-current="page"]').getAttribute("href")).toBe("/app/deals");
    for (const target of ["/app/leases", "/app/commissions", "/app/deals"]) {
      await tabs.locator('a[href="' + target + '"]').click();
      expect(new URL(pg.url()).pathname).toBe(target);
      expect(await tabs.locator('[aria-current="page"]').getAttribute("href")).toBe(target);
    }
  } finally {
    await ctx.close();
  }
});

test("chat import keeps the source message beside the editor on desktop", async () => {
  const { ctx, pg } = await openAs("admin");
  try {
    const plan = await require("../../services/chatPlan").planChat(h.pool, h.BROKERS.admin, [
      { text: "شقة للبيع في ميفيدا 175 متر 3 غرف السعر 12 مليون 01012345678" }
    ]);
    // The dialog slides up on open: measured mid-slide, the two boxes come from different frames.
    await pg.emulateMedia({ reducedMotion: "reduce" });
    await pg.goto(BASE + "/app/import/" + plan.id);
    await pg.locator("[data-edit-open]").first().click();
    const dialog = pg.locator("dialog[open]");
    const source = dialog.locator(".ie-original");
    const editor = dialog.locator("[data-importeditor]");
    await source.waitFor();
    expect((await editor.boundingBox()).y).toBeGreaterThan((await source.boundingBox()).y);
    await pg.setViewportSize({ width: 1440, height: 900 });
    const [original, fields] = await Promise.all([source.boundingBox(), editor.boundingBox()]);
    expect(Math.abs(original.y - fields.y)).toBeLessThan(2);
    expect(Math.abs(original.x - fields.x)).toBeGreaterThan(100);
    await dialog.locator("[data-edit-close]").click();
    await pg.locator('input[name="rows"][value="1"]').check({ timeout: 5000 });
    await pg.locator("[data-save-button]").click({ timeout: 5000 });
    await pg.locator("[data-undo-link]").waitFor({ timeout: 12000 });
    expect(await pg.locator("[data-apply-summary]").innerText()).toContain("1 units applied");
    await pg.locator("[data-undo-link]").click();
    await pg.locator("[data-undo-confirm-button]").click();
    expect(await pg.locator("[data-undone]").isVisible()).toBe(true);
  } finally {
    await ctx.close();
  }
});

test("public Guide and legal pages fit the viewport in both languages", async () => {
  const pg = await browser.newPage({ viewport: { width: 390, height: 844 } });
  try {
    // The guide has a sidebar, so its box is wider than a one-column reading page.
    for (const [path, lang, dir, box, max] of [["/app/guide", "en", "ltr", ".guide-shell", 1221], ["/privacy", "ar", "rtl", ".reading-page", 1000], ["/terms", "en", "ltr", ".reading-page", 1000]]) {
      expect((await pg.goto(BASE + path + "?lang=" + lang)).ok()).toBe(true);
      const content = pg.locator(box);
      expect(await content.evaluate((el) => getComputedStyle(el).direction)).toBe(dir);
      expect((await content.boundingBox()).width).toBeLessThanOrEqual(390);
      await pg.setViewportSize({ width: 1440, height: 900 });
      expect((await content.boundingBox()).width).toBeLessThan(max);
      await pg.setViewportSize({ width: 390, height: 844 });
    }
  } finally {
    await pg.close();
  }
});

test.each([["en", "ltr", 1], ["ar", "rtl", -1]])("carousel touch wraps both directions in %s", async (lang, dir, previous) => {
  const pg = await browser.newPage({ isMobile: true, hasTouch: true, viewport: { width: 390, height: 800 } });
  try {
    const fs = require("node:fs");
    const { carousel } = require("../../web/views/carousel");
    const image = "data:image/png;base64," + fs.readFileSync("web/static/icons/icon-192.png").toString("base64");
    const slides = Array.from({ length: 15 }, (_, i) => image + "#" + i);
    await pg.setContent('<meta name="viewport" content="width=device-width"><style>' + fs.readFileSync("web/static/app.css", "utf8") + '</style><main dir="' + dir + '">' + carousel(slides, lang) + "</main>");
    await pg.addScriptTag({ path: "web/static/carousel.js" });
    const photos = pg.locator('.car-slide[id] img[loading="eager"]');
    expect(await photos.count()).toBe(5);
    expect(await pg.locator("#car-1 .car-next").isVisible()).toBe(true);
    const counter = pg.locator("#car-1 .car-count");
    expect(await counter.textContent()).toBe("1 / 15");
    expect(await counter.evaluate((el) => getComputedStyle(el).direction)).toBe("ltr");
    await pg.emulateMedia({ reducedMotion: "reduce" });
    expect(await pg.locator(".car-track").evaluate((el) => getComputedStyle(el).scrollBehavior)).toBe("auto");
    await pg.emulateMedia({ reducedMotion: "no-preference" });
    const cdp = await pg.context().newCDPSession(pg);
    const track = pg.locator(".car-track");
    const { x, y, width, height } = await track.boundingBox();
    for (const [direction, expected] of [[previous, 15], [-previous, 1]]) {
      const start = x + (direction > 0 ? 18 : width - 18);
      const swipeY = y + height / 4;
      await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: start, y: swipeY }] });
      for (let step = 1; step <= 12; step++) {
        const point = start + direction * step * (width - 36) / 12;
        await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: point, y: swipeY }] });
        await new Promise((resolve) => setTimeout(resolve, 30));
      }
      // Rest before lifting: a release with leftover velocity starts a fling that fights the loop's instant jump.
      await new Promise((resolve) => setTimeout(resolve, 150));
      await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
      await pg.waitForFunction((index) => {
        const el = document.querySelector(".car-track");
        return Math.abs(Math.abs(el.scrollLeft) - index * el.clientWidth) < 2;
      }, expected, { timeout: 5000 }).catch(async (error) => {
        const position = await track.evaluate((el) => el.scrollLeft / el.clientWidth);
        throw new Error(`Swipe expected slide ${expected}, settled at ${position}`, { cause: error });
      });
    }
    expect(await photos.count()).toBe(6);
    await pg.emulateMedia({ reducedMotion: "reduce" });
    for (const [arrow, expected] of [["#car-1 .car-prev", 15], ["#car-15 .car-next", 1]]) {
      await pg.locator(arrow).tap();
      await pg.waitForFunction((index) => {
        const el = document.querySelector(".car-track");
        return Math.abs(Math.abs(el.scrollLeft) - index * el.clientWidth) < 2;
      }, expected, { timeout: 5000 });
      await pg.waitForFunction((index) => {
        const thumb = document.querySelector('.car-thumbs [aria-current="true"]');
        if (thumb?.hash !== "#car-" + index) return false;
        const strip = thumb.parentElement.getBoundingClientRect(), r = thumb.getBoundingClientRect();
        return r.left >= strip.left && r.right <= strip.right;
      }, expected, { timeout: 3000 });
      expect(new URL(pg.url()).hash).toBe("");
    }
    for (const [key, expected] of [[dir === "rtl" ? "ArrowRight" : "ArrowLeft", 15], [dir === "rtl" ? "ArrowLeft" : "ArrowRight", 1]]) {
      await track.press(key);
      await pg.waitForFunction((index) => {
        const el = document.querySelector(".car-track");
        return Math.abs(Math.abs(el.scrollLeft) - index * el.clientWidth) < 2;
      }, expected, { timeout: 5000 });
    }
    await pg.setContent('<style>' + fs.readFileSync("web/static/app.css", "utf8") + '</style><main dir="' + dir + '">' + carousel(slides.slice(0, 4), lang) + "</main>");
    const offset = await pg.locator(".car-thumbs").evaluate((strip) => {
      const first = strip.firstElementChild.getBoundingClientRect(), last = strip.lastElementChild.getBoundingClientRect();
      const rect = strip.getBoundingClientRect();
      return Math.abs(first.left + last.right - rect.left - rect.right);
    });
    expect(offset).toBeLessThan(2);
  } finally {
    await pg.close();
  }
});

test.each(["rtl", "ltr"])("photos open full screen, zoom with two fingers and close with a pull (%s)", async (dir) => {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  const pg = await ctx.newPage();
  try {
    const fs = require("node:fs");
    const { carousel } = require("../../web/views/carousel");
    const image = "data:image/png;base64," + fs.readFileSync("web/static/icons/icon-192.png").toString("base64");
    const css = ["app", "ui"].map((name) => fs.readFileSync(`web/static/${name}.css`, "utf8")).join("\n");
    await pg.setContent(`<html dir="${dir}"><meta name="viewport" content="width=device-width"><style>${css}</style><main>${carousel([0, 1, 2, 3].map((i) => image + "#" + i), "en")}</main></html>`);
    await pg.addScriptTag({ path: "web/static/carousel.js" });
    const cdp = await ctx.newCDPSession(pg);
    const drag = async (from, to) => {
      await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: from });
      for (let i = 1; i <= 8; i++) {
        await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: from.map((p, n) => ({ ...p, x: p.x + (to[n].x - p.x) * i / 8, y: p.y + (to[n].y - p.y) * i / 8 })) });
        await pg.waitForTimeout(16);
      }
      await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    };
    const viewer = pg.locator("dialog.viewer");
    await pg.locator("#car-1 img").tap();
    await viewer.waitFor();
    expect(await viewer.locator(".viewer-count").textContent()).toContain("1 / 4");
    await drag([{ x: 150, y: 400, id: 1 }, { x: 240, y: 400, id: 2 }], [{ x: 90, y: 400, id: 1 }, { x: 300, y: 400, id: 2 }]);
    await viewer.locator(".viewer-stage.is-zoomed").waitFor({ timeout: 3000 });
    await viewer.locator(".viewer-thumbs button").nth(2).tap();
    await pg.waitForFunction(() => document.querySelector(".viewer-count").textContent.includes("3 / 4"));
    expect(await viewer.locator(".is-zoomed").count()).toBe(0);
    await drag([{ x: 195, y: 250 }], [{ x: 195, y: 450 }]);
    await viewer.waitFor({ state: "hidden", timeout: 3000 });
    // The page shows the photo that was last on screen.
    await pg.waitForFunction(() => { const el = document.querySelector(".car-track"); return Math.round(Math.abs(el.scrollLeft) / el.clientWidth) === 3; }, null, { timeout: 3000 });
  } finally {
    await ctx.close();
  }
});

test("the inbox opens the alert channel controls directly", async () => {
  const { ctx, pg } = await openAs("broker");
  try {
    await pg.goto(BASE + "/app/notifications?lang=en");
    await pg.locator('#inbox-panel a[href="/app/settings#alert-preferences"]').click();
    const channels = pg.locator("details#alert-preferences");
    expect(await channels.evaluate((el) => el.open)).toBe(true);
    expect(await channels.locator("select").first().isVisible()).toBe(true);
  } finally {
    await ctx.close();
  }
});

test("solo owner sees personal navigation at tablet width", async () => {
  const broker = h.BROKERS.rival;
  await h.query("UPDATE brokers SET role = 'owner' WHERE id = $1", [broker.id]);
  await h.query("UPDATE agencies SET pilot = false, plan = 'solo', paid_until = NOW() + INTERVAL '10 days' WHERE id = $1", [broker.agency_id]);
  let ctx;
  try {
    const session = await openAs("rival");
    ctx = session.ctx;
    const { pg } = session;
    await pg.setViewportSize({ width: 768, height: 900 });
    await pg.goto(BASE + "/app/?lang=en");
    const tabs = pg.locator(".tabbar");
    expect(await tabs.locator('a[href="/app/"]').isVisible()).toBe(true);
    expect(await tabs.locator('a[href="/app/team"], a[href="/app/dashboard"]').count()).toBe(0);
    await pg.goto(BASE + "/app/settings?lang=en");
    expect(await pg.locator('a[href="#plan"]').first().isVisible()).toBe(true);
  } finally {
    if (ctx) await ctx.close();
    await h.query("UPDATE brokers SET role = 'broker' WHERE id = $1", [broker.id]);
    await h.query("UPDATE agencies SET pilot = true, plan = DEFAULT, paid_until = NULL WHERE id = $1", [broker.agency_id]);
  }
});

test("catalogue managers can open the existing payment-plan editor", async () => {
  const admin = h.BROKERS.admin;
  const catalogue = require("../../services/catalogue");
  const project = (await h.query("INSERT INTO projects (agency_id, name, status) VALUES ($1, 'Plan browser project', 'selling') RETURNING id", [admin.agency_id]))[0];
  const { plan } = await catalogue.savePlan(h.pool, admin, project.id, { name: "Fixture payment plan", down_payment_pct: "10", years: "8" });
  const { ctx, pg } = await openAs("admin");
  try {
    await pg.goto(BASE + "/app/catalogue/projects/" + project.id + "?lang=en");
    await pg.locator("label").getByText("Payment plans", { exact: true }).click();
    await pg.locator('[data-plan="' + plan.id + '"] a').click();
    expect(await pg.locator("h1").innerText()).toContain("Fixture payment plan");
    expect(await pg.locator("[data-plan-form]").isVisible()).toBe(true);
  } finally {
    await ctx.close();
  }
});

test("catalogue price sheets preview valid and invalid rows before applying prices", async () => {
  const admin = h.BROKERS.admin;
  const { project } = await require("../../services/catalogue").saveProject(h.pool, admin, { name: "Browser prices", delivery_year: "2028" });
  const { ctx, pg } = await openAs("admin");
  try {
    await pg.goto(BASE + "/app/catalogue/projects/" + project.id + "?lang=en");
    await pg.locator("#prices-fold > summary").click();
    const upload = pg.locator("[data-sheet-upload]");
    await upload.locator('[name="sheet"]').setInputFiles({
      name: "prices.csv",
      mimeType: "text/csv",
      buffer: Buffer.from([
        "Unit Code,Building,Type,Floor,Area,Bedrooms,Price,Status,Owner Phone",
        "QA-P01,B12,Apartment,3,165,3,9200000,Available,01012345678",
        "QA-P02,B12,Apartment,4,165,3,,Available,01012345678",
      ].join("\n")),
    });
    await upload.locator("button[type=submit]").click();
    await pg.waitForURL(/\/sheets\/[0-9a-f-]+$/);
    expect(await pg.locator("[data-new-price]").count()).toBe(1);
    expect(await pg.locator("[data-invalid-row]").count()).toBe(1);
    expect(await h.query("SELECT id FROM listings WHERE developer_unit_code = $1", ["QA-P01"])).toHaveLength(0);
    await pg.locator('form[action$="/apply"] button[type=submit]').click();
    await pg.locator("[data-prices-fresh]").waitFor();
    expect(await h.query("SELECT id FROM listings WHERE developer_unit_code = $1", ["QA-P01"])).toHaveLength(1);
  } finally {
    await ctx.close();
  }
});

test("Win and loss date controls retain the selected range and flag reversed dates", async () => {
  const { ctx, pg } = await openAs("admin");
  try {
    await pg.goto(BASE + "/app/winloss?lang=en");
    await pg.getByText("Custom dates").click();
    const from = pg.getByLabel("From date");
    const to = pg.getByLabel("To date");
    const submit = pg.getByRole("button", { name: "Apply date range" });
    await from.fill("2026-10-15");
    await to.fill("2026-10-16");
    await submit.click();
    expect(await from.inputValue()).toBe("2026-10-15");
    expect(await pg.locator("main").getByRole("alert").count()).toBe(0);
    await to.fill("2026-10-14");
    await submit.click();
    expect(await pg.locator("main").getByRole("alert").innerText()).toMatch(/valid start and end date/);
    expect(await pg.locator('[data-kpi="won"]').count()).toBe(0);
  } finally {
    await ctx.close();
  }
});

test("Lead Sources applies a date range and a quick period on a phone", async () => {
  const { ctx, pg } = await openAs("admin");
  try {
    await pg.goto(BASE + "/app/sources?lang=en");
    const filters = pg.locator('form[method="get"][action="/app/sources"]');
    await filters.getByText("Custom dates").click();
    await filters.getByLabel("From date").fill("2026-10-01");
    await filters.getByLabel("To date").fill("2026-10-31");
    await filters.getByRole("button", { name: "Apply date range" }).click();
    expect(await filters.getByLabel("From date").inputValue()).toBe("2026-10-01");
    expect(await filters.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
    await pg.getByRole("link", { name: "Last month" }).click();
    expect(await filters.getByLabel("From date").inputValue()).toMatch(/-01$/);
    expect(await pg.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  } finally {
    await ctx.close();
  }
});

test.each(["broker", "team"])("Dashboard keeps %s scope when applying a custom date range", async (scope) => {
  const { ctx, pg } = await openAs("admin");
  const team = h.BROKERS.colleague.id;
  try {
    if (scope === "team") await h.query("UPDATE brokers SET role = 'team_lead' WHERE id = $1", [team]);
    const broker = scope === "team" ? team : h.BROKERS.broker.id;
    await pg.goto(BASE + "/app/dashboard?lang=en&" + scope + "=" + broker);
    const filters = pg.locator("[data-dash-filters]");
    await filters.getByText("Custom dates").click();
    await filters.getByLabel("From date").fill("2026-10-15");
    await filters.getByLabel("To date").fill("2026-10-16");
    await filters.getByRole("button", { name: "Apply date range" }).click();
    expect(new URL(pg.url()).searchParams.get(scope)).toBe(broker);
    expect(await filters.getByLabel("From date").inputValue()).toBe("2026-10-15");
    expect(await filters.getByLabel("To date").inputValue()).toBe("2026-10-16");
    expect(await pg.locator("main").getByRole("alert").count()).toBe(0);
    await filters.getByRole("link", { name: "30 days", exact: true }).click();
    expect(new URL(pg.url()).searchParams.get(scope)).toBe(broker);
    expect(await filters.getByLabel("From date").inputValue()).toBe("");
  } finally {
    await ctx.close();
    if (scope === "team") await h.query("UPDATE brokers SET role = 'broker' WHERE id = $1", [team]);
  }
});

test("Settings Support opens the guide and problem report", async () => {
  const { ctx, pg } = await openAs("broker");
  try {
    await pg.goto(BASE + "/app/settings?lang=en#support");
    const support = pg.locator("#support");
    await support.getByRole("link", { name: "Open guide" }).click();
    expect(new URL(pg.url()).pathname).toBe("/app/guide");
    await pg.goBack();
    await support.getByRole("link", { name: "Report a problem" }).click();
    expect(new URL(pg.url()).pathname).toBe("/app/report");
    expect(await pg.locator('textarea[name="text"]').isVisible()).toBe(true);
  } finally {
    await ctx.close();
  }
});

test("platform owner can open daily report values and ordinary agency owner cannot", async () => {
  const { resetConfig } = require("../../config");
  const previous = process.env.OWNER_BROKER_IDS;
  process.env.OWNER_BROKER_IDS = h.BROKERS.admin.id;
  resetConfig();
  let platform, owner;
  try {
    await h.seedBroker("owner");
    await require("../../services/adminBoard").computeAll(h.pool, new Date());
    platform = await openAs("admin");
    const { pg } = platform;
    await pg.goto(BASE + "/app/owner?lang=en");
    await pg.locator('[data-owner-tab="growth"]').first().click();
    await pg.locator('[data-owner-tab="quality"]').click();
    await pg.locator('a[data-sub="daily"]').click();
    const chart = pg.locator('[data-chart="active_brokers"]');
    await chart.getByText("Daily values", { exact: true }).click();
    expect(await chart.locator("tbody tr").first().isVisible()).toBe(true);
    expect(await chart.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
    owner = await openAs("owner");
    expect((await owner.pg.goto(BASE + "/app/owner/board")).status()).toBe(404);
  } finally {
    await platform?.ctx.close();
    await owner?.ctx.close();
    if (previous === undefined) delete process.env.OWNER_BROKER_IDS;
    else process.env.OWNER_BROKER_IDS = previous;
    resetConfig();
  }
});

test("Dashboard fits long labels and large totals across languages and screen sizes", async () => {
  const { ctx, pg } = await openAs("admin");
  try {
    const [broker] = await h.query("SELECT * FROM brokers WHERE id = $1", [h.BROKERS.broker.id]);
    await require("../../services/leads").captureLead(h.pool, broker, { name: "Dashboard sample", phones: "01034123098" }, { quiet: true });
    for (const [width, lang] of [[1440, "ar"], [320, "ar"], [390, "en"], [768, "en"]]) {
      await pg.setViewportSize({ width, height: 900 });
      await pg.goto(BASE + "/app/dashboard?lang=" + lang);
      await pg.evaluate(() => document.fonts.ready);
      await pg.locator("#agency-kpis .ui-kpi").first().evaluate(el => {
        el.querySelector(".ui-kpi-label").textContent = "فريق " + "LongName".repeat(18);
        el.querySelector(".ui-kpi-val").textContent = "1,234,567,890,000 EGP";
      });
      expect(await pg.locator(".agency-dashboard, .ui-metrics, .ui-metrics .ui-kpi, .ui-toolbar").evaluateAll(els =>
        els.filter(el => el.scrollWidth > el.clientWidth + 1).map(el => [el.className, el.scrollWidth, el.clientWidth])
      )).toEqual([]);
    }
    await pg.locator("#weekly .chart-link").last().click({ timeout: 5000 });
    await pg.locator("[data-created-range]").waitFor({ timeout: 5000 });
    expect(new URL(pg.url()).searchParams.get("from")).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(await pg.locator("[data-lead]").count()).toBeGreaterThan(0);
  } finally {
    await ctx.close();
  }
});

test("Smart Home refreshes Search priorities without touching a draft", async () => {
  const { ctx, pg } = await openAs("broker");
  try {
    await pg.goto(BASE + "/app/search?lang=en");
    const search = pg.locator("#inventory-search input[name=q]");
    await search.fill("draft apartment search");
    const [person] = await h.query("SELECT * FROM brokers WHERE id = $1", [h.BROKERS.broker.id]);
    const { lead } = await require("../../services/leads").captureLead(h.pool, person, { name: "Priority sample", phones: "01034121019" }, { quiet: true });
    await h.query("UPDATE leads SET follow_up_kind='call', follow_up_status='open', next_follow_up_at=now()-interval '1 hour' WHERE id=$1", [lead.id]);
    const panel = pg.locator("[data-home-priorities]");
    await panel.waitFor({ timeout: 4000 });
    const before = await panel.innerText();
    const updated = pg.waitForResponse(r => r.url().includes("priorities=1"), { timeout: 5000 });
    await pg.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
    expect((await updated).status()).toBe(200);
    await pg.waitForFunction(previous => document.querySelector("[data-home-priorities]")?.innerText !== previous, before, { timeout: 4000 });
    expect(await search.inputValue()).toBe("draft apartment search");
    expect(await panel.locator('[data-priority="overdue_calls"]').count()).toBe(1);
  } finally {
    await ctx.close();
  }
});

test("Clients pages fit phones and desktops and the lead filters keep their selection", async () => {
  const { ctx, pg } = await openAs("admin");
  try {
    for (const [width, lang] of [[320, "ar"], [1440, "en"]]) {
      await pg.setViewportSize({ width, height: 850 });
      for (const path of ["calendar", "leads/board", "requests", "compare", "leads?tab=portal", "leads/import", "leads/new", "leads"]) {
        const response = await pg.goto(BASE + "/app/" + path + (path.includes("?") ? "&" : "?") + "lang=" + lang);
        expect(response.status()).toBe(200);
        await pg.locator("main.clients-workspace").waitFor();
        expect(await pg.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      }
      const filters = pg.locator(".workspace-filters");
      await filters.locator("summary").click();
      const kind = filters.locator("select[name=kind]");
      const [value] = await kind.selectOption({ index: 1 });
      await filters.locator("button[type=submit]").click();
      await pg.waitForURL(url => url.searchParams.get("kind") === value);
      expect(await kind.inputValue()).toBe(value);
      expect(await pg.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      await filters.locator("summary").click();
      await filters.locator(".sheet-actions a").click();
      await pg.waitForURL(url => !url.searchParams.has("kind"));
    }
  } finally {
    await ctx.close();
  }
});

test("Lead cards and details keep the source and creator in their own places", async () => {
  await require("../../services/leads").captureLead(h.pool, h.BROKERS.broker, {
    name: "History sample", phones: "01034123871", source: "Instagram"
  }, { quiet: true });
  const { ctx, pg } = await openAs("admin");
  try {
    for (const [width, lang] of [[320, "ar"], [320, "en"], [1440, "ar"], [1440, "en"]]) {
      await pg.setViewportSize({ width, height: 800 });
      await pg.goto(BASE + "/app/leads?q=History&lang=" + lang);
      const card = pg.locator(".leadcard").filter({ hasText: "History sample" });
      expect(await card.locator(".lead-source").textContent()).toContain(lang === "ar" ? "إنستجرام" : "Instagram");
      await pg.evaluate(() => document.fonts.ready);
      expect(await card.locator(".tags").evaluate(el => getComputedStyle(el).alignItems)).toBe("center");
      const calendarOffset = await card.locator(".lead-followup > .ui-small").evaluate(el => {
        const icon = el.querySelector("svg").getBoundingClientRect();
        const range = document.createRange();
        range.selectNodeContents(Array.from(el.childNodes).find(n => n.nodeType === Node.TEXT_NODE && n.textContent.trim()));
        const text = range.getBoundingClientRect();
        return Math.abs(icon.top + icon.height / 2 - text.top - text.height / 2);
      });
      expect(calendarOffset).toBeLessThan(2);
      if (width <= 520) {
        const stage = await card.locator(".tags > .ui-pill").boundingBox();
        const source = await card.locator(".lead-source").boundingBox();
        expect(source.y).toBeGreaterThanOrEqual(stage.y + stage.height);
        expect(await card.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
      }
      for (const selector of width > 520
        ? [".tags > .ui-pill, .tags > .muted, .lead-source", ".lead-followup > span"]
        : [".tags > .ui-pill, .tags > .muted"]) {
        const centers = await card.locator(selector).evaluateAll(items => items.map(item => {
          const box = item.getBoundingClientRect();
          return box.top + box.height / 2;
        }));
        expect(centers.length).toBeGreaterThan(1);
        expect(Math.max(...centers) - Math.min(...centers)).toBeLessThan(1);
      }
      await card.locator(".lc-main").click();
      await pg.locator(".leadhead").waitFor();
      expect(await pg.locator(".leadhead .lead-initial,.leadcard .lead-avatar").count()).toBe(0);
      expect(await pg.locator("#viewing input[name=at]").count()).toBe(1);
      expect(await pg.locator("#viewing").isVisible()).toBe(false);
      const row = (id) => pg.locator(`.acc:has(#${id}) > summary`);
      await row("follow-up").click();
      // The date picker and hour buttons set the field that is sent.
      await pg.locator("#follow-up .slot-grid").waitFor();
      await pg.locator('#follow-up button[value="17"]').click();
      expect(await pg.locator("#follow-up input[name=at]").inputValue()).toMatch(/T17:00$/);
      await pg.locator("#follow-up input[type=date]").fill("2030-05-03");
      expect(await pg.locator("#follow-up input[name=at]").inputValue()).toBe("2030-05-03T17:00");
      await pg.locator("#follow-up input[name=note]").fill("Call after lunch");
      await row("viewing").click();
      await pg.locator("#viewing input[name=place]").fill("Gate 2");
      expect(await pg.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      await pg.locator('label[for="lt-req"]').click();
      expect(await pg.locator("#follow-up").isVisible()).toBe(false);
      await pg.locator('label[for="lt-next"]').click();
      expect(await pg.locator("#follow-up input[name=note]").inputValue()).toBe("Call after lunch");
      expect(await pg.locator("#viewing input[name=place]").inputValue()).toBe("Gate 2");
      const hint = pg.locator(".ui-action-hint");
      const buttonBox = await hint.locator("button").boundingBox();
      const infoBox = await hint.locator("summary").boundingBox();
      expect(Math.abs(buttonBox.y + buttonBox.height/2 - infoBox.y - infoBox.height/2)).toBeLessThan(3);
      await pg.locator(".lead-extra summary").click();
      expect(await pg.locator("[data-lang-switch]").isVisible()).toBe(true);
      expect(await pg.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      await pg.locator(".lead-extra summary").click();
      expect(await pg.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      await pg.locator('label[for="lt-hist"]').click();
      await pg.locator('#timeline [data-event="created"]').waitFor({ timeout: 4000 });
      expect(await pg.locator('#timeline [data-event="created"] .event-meta').textContent()).toMatch(/Added by|أضافه/);
      expect(await pg.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    }
  } finally {
    await ctx.close();
  }
});

test("a single stage click saves, while Lost requires a reason", async () => {
  const { lead } = await require("../../services/leads").captureLead(h.pool, h.BROKERS.broker, {
    name: "Stage click", phones: "01034123711"
  }, { quiet: true });
  const { ctx, pg } = await openAs("admin");
  const saved = async () => (await h.query("SELECT stage, lost_reason FROM leads WHERE id=$1", [lead.id]))[0];
  try {
    await pg.goto(BASE + "/app/leads?q=Stage%20click&lang=en");
    await pg.locator(".leadcard .lc-main").filter({ hasText: "Stage click" }).click();
    await pg.locator("#stage > summary").click();
    await pg.locator('.stage-choice[value="interested"]').click();
    await pg.locator('.stage-choice[value="interested"][aria-pressed=true]').waitFor({ state: "attached", timeout: 5000 });
    expect((await saved()).stage).toBe("interested");
    await pg.locator("#stage > summary").click();
    await pg.locator(".stage-loss summary").click();
    expect((await saved()).stage).toBe("interested");
    await pg.locator(".stage-loss input[name=lost_reason]").fill("Outside budget");
    await pg.locator(".stage-loss button").click();
    await pg.locator(".stage-loss summary[aria-current]").waitFor({ state: "attached", timeout: 5000 });
    expect(await saved()).toMatchObject({ stage: "lost", lost_reason: "Outside budget" });
  } finally {
    await ctx.close();
  }
});
test.each([["en", "light"], ["ar", "dark"]])("Sent Links works on a phone in %s and %s mode", async (lang, theme) => {
  const [broker] = await h.query("SELECT * FROM brokers WHERE id = $1", [h.BROKERS.broker.id]);
  const longTitle = "Long Compound Name ".repeat(6);
  const unit = await h.insertListing({ code: `SENT-${lang}`, compound: longTitle, broker_id: broker.id });
  const { token } = await require("../../lib/shareLinks").createShareLink(h.pool, broker, unit, { channel: "web", lang });
  const hash = require("node:crypto").createHash("sha256").update(token).digest("hex");
  await h.query("UPDATE share_links SET open_count = 1, last_opened_at = now() WHERE token_hash = $1", [hash]);
  const { ctx, pg, errors } = await openAs();
  try {
    await pg.setViewportSize({ width: 360, height: 760 });
    await pg.emulateMedia({ colorScheme: theme });
    await pg.goto(`${BASE}/app/links?lang=${lang}`);
    expect(await pg.locator("html").getAttribute("dir")).toBe(lang === "ar" ? "rtl" : "ltr");
    expect(await pg.locator("html").getAttribute("data-theme")).toBe(theme);
    const tabs = pg.locator("nav.chipbar");
    expect(await tabs.locator("a").count()).toBe(4);
    await tabs.locator('a[href*="kind=unit"]').click();
    expect(await tabs.locator('[aria-current="page"]').getAttribute("href")).toContain("kind=unit");
    const filters = pg.locator('[data-links-filters] details');
    await filters.locator("summary").click();
    await filters.locator('[name="status"]').selectOption("opened");
    await filters.locator('button[type="submit"]').click();
    expect(await pg.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await pg.locator(`[data-opened-link] a[href$="/SENT-${lang}"]`).locator("xpath=../..").locator('a[href*="focus="]').click();
    expect(await pg.locator("#sent-link").isVisible()).toBe(true);
    expect(await pg.locator("#sent-link").textContent()).toContain(`SENT-${lang}`);
    expect(await pg.locator("#sent-link [data-opens-detail]").getAttribute("open")).not.toBeNull();
    expect(errors).toEqual([]);
  } finally {
    await ctx.close();
  }
});
