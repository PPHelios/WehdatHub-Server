// tests/web/landing.test.js — Phase 2 step 3: the landing page at / in Arabic and English (no Arabic left in English),
// the plans from domain/plans.js, "Open in Telegram", the "Try it" form (kept, owner sees it on /app/owner; honeypot,
// cross-site and rate limit), and the brand tokens stylesheet generated from domain/brand.js.
"use strict";

jest.mock("../../lib/whatsapp", () => require("../harness/fake-whatsapp"));
jest.mock("../../lib/ai", () => require("../harness/fake-ai"));
jest.mock("../../lib/supabase", () => require("../harness/fake-supabase"));

const request = require("supertest");
const { createHarness, closeHarness } = require("../harness/app");
const { signIn } = require("../harness/web");
const { resetConfig } = require("../../config");
const Plans = require("../../domain/plans");
const Signup = require("../../services/signup");
const { BRAND } = require("../../domain/brand");

jest.setTimeout(90000);

let h;
beforeAll(() => {
  process.env.TELEGRAM_BOT_USERNAME = "Wehdat_Hub_bot";
  resetConfig();
});
beforeEach(async () => {
  h = await createHarness();
});
afterAll(async () => {
  delete process.env.TELEGRAM_BOT_USERNAME;
  delete process.env.OWNER_BROKER_IDS;
  resetConfig();
  await closeHarness();
});

const post = (body, headers = {}, q = "") => request(h.app.app).post("/try" + q).set(headers).type("form").send(body);
const dataOf = (html) => JSON.parse(html.match(/<script type="application\/json" id="wh-data">([\s\S]*?)<\/script>/)[1]);

test("GET / serves the static landing: #wh-data JSON with the live plans, no inline script, self-hosted assets only", async () => {
  const res = await request(h.app.app).get("/?lang=en");
  expect(res.status).toBe(200);
  expect(res.headers["cache-control"]).toBe("no-cache");
  const data = dataOf(res.text);
  expect(data.lang).toBe("en");
  expect(data.plans.map((p) => p.id)).toEqual(Plans.PLANS.map((p) => p.id));
  expect(data.plans[0].prices).toEqual(Plans.PLANS[0].prices);
  expect(data.bundles).toContainEqual({ credits: 2500, price: 899 });
  expect(data.trial.days).toBeGreaterThan(0);
  expect(typeof data.signupOpen).toBe("boolean");
  expect(data.sent).toBe(false);
  for (const capture of Object.values(data.screens)) {
    for (const lang of ["ar", "en"]) {
      expect(capture[lang]).toContain(`-${lang}.webp`);
      expect((await request(h.app.app).get(capture[lang])).type).toBe("image/webp");
    }
  }
  expect(data.err).toBeNull();
  const ar = await request(h.app.app).get("/");
  expect(ar.text).toContain('id="bkForm"');
  // The footer links the legal pages (the app stores ask for them), and those pages answer.
  for (const page of ["/privacy", "/terms"]) {
    expect(ar.text).toContain(`href="${page}" data-lhref="${page}"`);
    expect((await request(h.app.app).get(page)).status).toBe(200);
  }
  expect(dataOf(ar.text).lang).toBeNull();
  // CSP: no inline <script> code, every script/stylesheet/font is a same-origin file that is served.
  // JSON data blocks (page data, schema.org for search engines) never run, so CSP allows them.
  expect([...res.text.matchAll(/<script([^>]*)>/g)].filter((m) => !/\bsrc=|type="application\/(ld\+)?json"/.test(m[1]))).toEqual([]);
  // Search engines: canonical address, both languages, and the plans as schema.org offers.
  expect(res.text).toContain('<link rel="canonical" href="https://wehdathub.com/?lang=en">');
  expect(res.text).toContain('hreflang="en" href="https://wehdathub.com/?lang=en"');
  const ld = JSON.parse(res.text.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/)[1]);
  expect(ld["@type"]).toBe("SoftwareApplication");
  expect(ld.offers.map((o) => o.name)).toEqual(["Solo", "Team", "Office", "Agency"]);
  expect(res.text).not.toMatch(/__[A-Z]+__/);
  expect(res.text).not.toMatch(/<style\b/);
  // Only the canonical and language links point at the public address; nothing loads from another site.
  expect(res.text.replace(/<link rel="(?:canonical|alternate)"[^>]*>/g, "")).not.toMatch(/(?:src|href)="https?:\/\//);
  expect(res.headers["content-security-policy"]).toContain("script-src 'self'");
  const assets = [...res.text.matchAll(/(?:src|href)="(\/app\/static\/[^"]+)"/g)].map((m) => m[1]);
  expect(assets.length).toBeGreaterThanOrEqual(4);
  for (const a of assets) expect((await request(h.app.app).get(a)).status).toBe(200);
  const css = await request(h.app.app).get(assets.find((a) => a.includes("site.css")));
  expect(css.text).not.toMatch(/url\(\s*["']?https?:/);
  expect((await request(h.app.app).get("/app/static/fonts/readex-arabic.woff2")).status).toBe(200);
});

test("a hand-made copy of the 2,500-credit pack is switched off once, the agency pack stays and is listed once", async () => {
  const sql = require("fs").readFileSync(require("path").join(__dirname, "../../db/migrations/227_one_agency_bundle.sql"), "utf8");
  await h.query("INSERT INTO credit_bundles (id, name_ar, name_en, price_egp, credits, sort) VALUES ('copy', 'نسخة', 'Copy', 899, 2500, 9), ('other', 'تانية', 'Other', 950, 2500, 10)");
  await h.query(sql);
  expect(await h.query("SELECT id FROM credit_bundles WHERE active AND credits = 2500 ORDER BY id")).toEqual([{ id: "agency" }, { id: "other" }]);
});

test("the data block cannot be broken out of, and ?sent and ?err are echoed (known fields only)", async () => {
  expect(dataOf((await request(h.app.app).get("/?sent=1&err=phone")).text)).toMatchObject({ sent: true, err: "phone" });
  const bad = await request(h.app.app).get("/?err=%3C%2Fscript%3E");
  expect(dataOf(bad.text).err).toBeNull();
});

test("app.css starts with the brand colours (brand.css is folded into it) and every page links it", async () => {
  const page = await request(h.app.app).get("/app/login");
  const m = page.text.match(/href="(\/app\/static\/app\.css\?v=\w+)"/);
  expect(m).not.toBeNull();
  expect(page.text).not.toContain("brand.css");
  const css = await request(h.app.app).get(m[1]);
  expect(css.text).toContain(`--brand: ${BRAND.colors.brand}`);
  expect(css.text).toContain(`--accent: ${BRAND.colors.accent}`);
});

test("a demo request is kept and listed for the owner; honeypot, cross-site and the rate limit keep nothing more", async () => {
  const ok = await post({ name: "Ahmed", agency: "Nile Homes", phone: "01012345678", team: "6" });
  expect(ok.status).toBe(303);
  expect(ok.headers.location).toBe("/?lang=ar&sent=1#book");
  expect((await post({ name: "Eva", agency: "", phone: "01012345679", team: "" }, {}, "?lang=en")).headers.location).toBe("/?lang=en&sent=1#book");
  // the page posts team twice (hidden 1 + the count): the count wins; solo leaves agency empty
  expect((await post("name=Sam&phone=01012345670&team=1&team=8")).status).toBe(303);
  expect(await h.query("SELECT name, agency_name, phone_e164, team_size, kind FROM demo_requests ORDER BY id")).toEqual([
    { name: "Ahmed", agency_name: "Nile Homes", phone_e164: "+201012345678", team_size: 6, kind: "demo" },
    { name: "Eva", agency_name: null, phone_e164: "+201012345679", team_size: 1, kind: "demo" },
    { name: "Sam", agency_name: null, phone_e164: "+201012345670", team_size: 8, kind: "demo" }
  ]);
  const err = async (body, field) => {
    const r = await post(body, {}, "?lang=en");
    expect(r.status).toBe(303);
    expect(r.headers.location).toBe(`/?lang=en&err=${field}#book`);
  };
  await err({ name: "", phone: "01012345678" }, "name");
  await err({ name: "X", phone: "12" }, "phone");
  await err({ name: "X", phone: "01012345678", team: "0" }, "team");
  await err({ name: "X", phone: "01012345678", team: "5000" }, "team");
  await err({ name: "X", phone: "01012345678", team: "abc" }, "team");
  const bot = await post({ name: "Bot", agency: "X", phone: "01012345678", team: "20", website: "x" });
  expect(bot.status).toBe(303);
  expect(bot.headers.location).toBe("/?lang=ar&sent=1#book");
  expect((await post({ name: "X", agency: "X", phone: "01012345678", team: "20" }, { "Sec-Fetch-Site": "cross-site" })).status).toBe(403);
  expect((await h.query("SELECT count(*)::int AS n FROM demo_requests"))[0].n).toBe(3);
  expect((await post({ name: "N4", agency: "Nile Homes", phone: "01012345678", team: "20" })).headers.location).toContain("sent=1");
  expect((await post({ name: "N5", agency: "X", phone: "01012345678", team: "20" })).headers.location).toContain("sent=1");
  expect((await post({ name: "Late", agency: "X", phone: "01012345678", team: "20" })).headers.location).toBe("/?lang=ar&err=rate#book");
  expect((await h.query("SELECT count(*)::int AS n FROM demo_requests"))[0].n).toBe(5);

  process.env.OWNER_BROKER_IDS = h.BROKERS.admin.id;
  resetConfig();
  const a = await signIn(h, "admin");
  const owner = await a.agent.get("/app/owner?tab=more&section=signups&lang=en");
  expect(owner.text).toMatch(/id="demos"[\s\S]*Nile Homes/);
});

test("public feature guides have localized links, canonical URLs and sitemap entries", async () => {
  const web = request(h.app.app);
  const home = (await web.get("/").expect(200)).text;
  const sitemap = (await web.get("/sitemap.xml").expect(200)).text;
  expect((await web.get("/robots.txt")).text).toContain("Sitemap:");
  const paths = new Set(Array.from(home.matchAll(/href="(\/features\/[a-z-]+)"/g), m => m[1]));
  expect(paths.size).toBe(20);
  expect(home).not.toContain('id="feature-guides"');
  expect(home.match(/class="feature-menu"/g)).toHaveLength(2);
  expect(home.match(/class="scenario-result"/g)).toHaveLength(6);
  const images = new Set();
  const titles = new Set();
  for (const path of paths) {
    for (const lang of ["ar", "en"]) {
      const suffix = lang === "en" ? "?lang=en" : "";
      const page = (await web.get(path + suffix).expect(200)).text;
      expect(page).toContain(`<html lang="${lang}" dir="${lang === "ar" ? "rtl" : "ltr"}"`);
      const canonical = page.match(/rel="canonical" href="([^"]+)"/)[1];
      expect(new URL(canonical).pathname + new URL(canonical).search).toBe(path + suffix);
      expect(sitemap).toContain(`<loc>${canonical}</loc>`);
      expect(page.match(/<h1>/g)).toHaveLength(1);
      expect(page).not.toMatch(/__[A-Z_]+__|>undefined</);
      // Every step is a real app screen that the site serves, and every page offers a next one.
      const screens = Array.from(page.matchAll(/<img class="bm-shot" src="([^"]+)"/g), m => m[1]);
      expect(screens.length).toBeGreaterThan(0);
      for (const src of screens) await web.get(src).expect(200).expect("Content-Type", /image\/webp/);
      expect(page).toMatch(/class="bm-after" href="\/features\/[a-z-]+/);
      expect(page).toContain('BreadcrumbList');
      const image = new URL(page.match(/property="og:image" content="([^"]+)"/)[1]);
      expect(image.pathname).toBe(`/app/static/landing/guides/${path.split("/").pop()}-${lang}.webp`);
      await web.get(image.pathname + image.search).expect(200).expect("Content-Type", /image\/webp/);
      images.add(image.pathname);
      titles.add(page.match(/<title>(.*?)<\/title>/)[1]);
    }
  }
  expect(titles.size).toBe(40);
  expect(images.size).toBe(40);
});

test("search and sharing: English home has its own head, icons and preview card are served, public pages are in the sitemap", async () => {
  const web = request(h.app.app);
  for (const [lang, url] of [["ar", "https://wehdathub.com/"], ["en", "https://wehdathub.com/?lang=en"]]) {
    const page = (await web.get(`/?lang=${lang}`).expect(200)).text;
    expect(page).toContain(`<html lang="${lang}" dir="${lang === "ar" ? "rtl" : "ltr"}"`);
    expect(page).toContain(`<link rel="canonical" href="${url}">`);
    expect(page).not.toMatch(/__[A-Z_]+__|>undefined</);
    const icon = page.match(/rel="icon" type="image\/svg\+xml" href="([^"]+)"/)[1];
    await web.get(icon).expect(200);
    const card = page.match(/property="og:image" content="https:\/\/wehdathub\.com([^"]+)"/)[1];
    expect(card).toContain(`og-${lang}.jpg`);
    await web.get(card).expect(200).expect("Content-Type", /image\/jpeg/);
  }
  expect((await web.get("/?lang=en")).text).toContain("<title>Wehdat Hub | Real estate CRM");
  await web.get("/favicon.ico").expect(200);
  const sitemap = (await web.get("/sitemap.xml")).text;
  for (const path of ["/?lang=en", "/privacy", "/terms", "/delete-account"]) expect(sitemap).toContain(`<loc>https://wehdathub.com${path}</loc>`);
  for (const path of ["/privacy", "/terms", "/delete-account"]) {
    const page = (await web.get(path).expect(200)).text;
    expect(page).toContain('<meta name="description"');
    expect(page).toContain(`<link rel="canonical" href="https://wehdathub.com${path}">`);
  }
});

test("GET /new: the new design has the live plans, its own files and the feature pages, and stays out of search results", async () => {
  const web = request(h.app.app);
  for (const lang of ["ar", "en"]) {
    const res = await web.get(`/new?lang=${lang}`).expect(200);
    expect(res.headers["content-security-policy"]).toContain("style-src-attr 'unsafe-inline'");
    expect(res.text).toContain(`<html lang="${lang}" dir="${lang === "ar" ? "rtl" : "ltr"}"`);
    expect(res.text).toContain('<meta name="robots" content="noindex">');
    expect(res.text).not.toMatch(/__[A-Z_]+__|undefined|<style|(src|href)="https?:/);
    const data = JSON.parse(res.text.match(/id="wh-data">(.*?)<\/script>/s)[1]);
    expect(data.plans.map((p) => p.id || p.name[1])).toHaveLength(4);
    expect(res.text).toContain(`<title>${data.titles[lang]}</title>`);
    expect(data.titles.ar).not.toBe(data.titles.en);
    // One look, day and night: without this a dark-mode device gets white text on the white cards.
    expect(res.text).toMatch(/<html[^>]* data-theme="light"/);
    const files = [...res.text.matchAll(/(?:src|href)="(\/app\/static\/[^"]+)"/g)].map((m) => m[1]);
    for (const url of [...files, data.kitCss, ...data.appCss, ...data.demos]) await web.get(url).expect(200);
    // The saved website screens are text for the mocks: they carry no script and cannot open as pages.
    for (const page of Object.values(data.pages)) {
      const saved = await web.get(page[lang]).expect(200).expect("Content-Type", /text\/plain/);
      expect(saved.text).not.toMatch(/<script|csrf|\son[a-z]+=/i);
    }
    for (const path of res.text.match(/\/features\/[a-z-]+/g)) await web.get(path).expect(200);
  }
  expect((await web.get("/sitemap.xml")).text).not.toContain("/new");
  // With solo switched off, the trial days are the team tier's.
  await Signup.saveTrialSettings(h.pool, { solo_days: "7", solo_credits: "10", team_days: "30", team_credits: "10", team_enabled: "1" });
  expect(dataOf((await web.get("/new")).text).trialDays).toBe(30);
});
