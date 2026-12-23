// tests/browser/role-sheets.test.js — The main screens of every role, in Arabic and English, on the smallest phone we support, with
// sample data: nothing cut off, overlapping or scrolling sideways. The pictures (screenshots/roles) are what a person looks at before
// a merge. The last test walks the steps of the three short guides (docs/manual) and takes their pictures (screenshots/guides).
"use strict";

jest.mock("../../lib/whatsapp", () => require("../harness/fake-whatsapp"));
jest.mock("../../lib/ai", () => require("../harness/fake-ai"));
jest.mock("../../lib/supabase", () => require("../harness/fake-supabase"));

const fs = require("fs");
const path = require("path");
const { createHarness, closeHarness } = require("../harness/app");
const { SCROLLERS, audit } = require("../harness/layoutAudit");
const WebAuth = require("../../lib/webAuth");
const Leads = require("../../services/leads");
const LeadRequests = require("../../services/leadRequests");
const Offers = require("../../services/leadOffers");
const ReviewList = require("../../services/reviewList");

const PORT = Number(process.env.SHEETS_PORT) || 4591;
const BASE = `http://127.0.0.1:${PORT}`;
const GUIDES = path.join(__dirname, "..", "..", "screenshots", "guides");
const OUT = path.join(__dirname, "..", "..", "screenshots", "roles");
const SCALE = Number(process.env.SHOT_SCALE) || 1; // 2 for pictures a person looks at
process.env.PUBLIC_BASE_URL = BASE;
jest.setTimeout(300000);

const ROLES = { broker: "broker", team_lead: "team_lead", manager: "manager", owner: "owner", data_entry: "data_entry" };
let h, browser, server, leadRef;

const person = async (key) => (await h.query("SELECT * FROM brokers WHERE id = $1", [h.BROKERS[key].id]))[0];

async function sample() {
  await h.seedBroker("owner");
  await h.query("UPDATE agencies SET name = 'شركة النخبة' WHERE id = $1", [h.AGENCY_A]);
  await h.query("UPDATE brokers SET name = 'كريم عادل' WHERE id = $1", [h.BROKERS.broker.id]);
  const units = [["NC-101", "apartment", "sale", 6500000, 145, 3], ["NC-102", "apartment", "sale", 7200000, 160, 3], ["NC-103", "duplex", "sale", 14750000, 240, 4], ["NC-104", "studio", "rent", 18000, 55, 1]];
  for (const [code, property_type, listing_type, price_value, area_value, bedrooms] of units) await h.insertListing({ code, property_type, listing_type, price_value, area_value, bedrooms, market: "resale" });
  const broker = await person("broker");
  const make = async (name, n, set) => {
    const { lead } = await Leads.captureLead(h.pool, broker, { name, phones: `0101234567${n}`, kind: "buyer", source: "Facebook", lawfulBasis: "consent" });
    if (set) await h.query(`UPDATE leads SET ${set} WHERE id = $1`, [lead.id]);
    return lead;
  };
  const sara = await make("سارة محمود", 1, "stage = 'viewing', follow_up_kind = 'call', follow_up_status = 'open', next_follow_up_at = now() - interval '2 days', last_contact_at = now() - interval '4 days'");
  await make("محمد عبد الرحمن السيد إبراهيم", 2, "stage = 'viewing', follow_up_kind = 'viewing', follow_up_status = 'open', next_follow_up_at = now() - interval '1 day', last_contact_at = now() - interval '3 days'");
  await make("منى حسن", 3);
  await make("أحمد سمير", 4, "stage = 'interested', hot_at = now(), last_contact_at = now() - interval '5 days'");
  leadRef = `L-${String(sara.ref).padStart(4, "0")}`;
  await LeadRequests.saveRequest(h.pool, broker, sara.id, { listing_type: "sale", property_types: ["apartment"], property_type: "apartment", compound: "Hyde Park", price_max: 8000000, bedrooms: 3 });
  await Offers.add(h.pool, broker, sara.id, { amount: "6 مليون", unit: "NC-101", deposit: "200000" });
  await Offers.add(h.pool, broker, sara.id, { amount: "6.3 مليون", unit: "NC-101", by: "owner", validUntil: new Date(Date.now() + 2 * 86400000).toISOString().slice(0, 10) });
  for (const who of ["broker", "data_entry"]) {
    const b = await person(who);
    for (const [i, text] of ["شقة للبيع في هايد بارك 150 متر 3 غرف السعر 8 مليون", "عميل عايز شقة في التجمع لحد 7 مليون\nأحمد 01012345679", "صور من امبارح"].entries()) await ReviewList.add(h.pool, b, { key: `sample-${who}-${i}`, text, photos: [], join: false });
  }
}

beforeAll(async () => {
  h = await createHarness();
  // The roles the harness does not have, in the same agency.
  for (const [key, id, phone] of [["team_lead", "10000000-0000-0000-0000-000000000021", "201000000021"], ["data_entry", "10000000-0000-0000-0000-000000000022", "201000000022"]]) {
    h.BROKERS[key] = { ...h.BROKERS.broker, id, phone, role: key, name: key };
    await h.seedBroker(key);
  }
  await h.seedBroker("manager");
  await h.query("UPDATE brokers SET team_lead_id = $1 WHERE id = $2", [h.BROKERS.team_lead.id, h.BROKERS.broker.id]);
  await sample();
  for (const dir of [OUT, GUIDES]) fs.mkdirSync(dir, { recursive: true });
  const { chromium } = require("playwright");
  browser = await chromium.launch({ args: ["--no-sandbox"] });
  server = h.app.app.listen(PORT);
});
afterAll(async () => {
  if (browser) await browser.close();
  if (server) server.close();
  delete h.BROKERS.team_lead;
  delete h.BROKERS.data_entry;
  await closeHarness();
});

const PAGES = {
  broker: () => [["home", "/"], ["leads", "/leads"], ["lead", `/leads/${leadRef}`], ["units", "/units"], ["review", "/review"], ["search", "/search"], ["calendar", "/calendar"], ["compare", `/compare?codes=NC-101,NC-102&lead=${leadRef}`], ["owner-ask", "/units/NC-101/ask-owner"], ["confirm", "/units/confirm"], ["add", "/units/new"]],
  team_lead: () => [["home", "/"], ["team", "/team"], ["leads", "/leads"]],
  manager: () => [["home", "/"], ["dashboard", "/dashboard"], ["lead", `/leads/${leadRef}`], ["team", "/team"]],
  owner: () => [["home", "/"], ["dashboard", "/dashboard"], ["leads", "/leads"]],
  data_entry: () => [["home", "/"], ["units", "/units"], ["review", "/review"], ["add", "/units/new"]]
};

async function signedIn(key, lang, viewport = { width: Number(process.env.SHEETS_WIDTH) || 320, height: 700 }) {
  const id = h.BROKERS[key].id;
  await h.query("UPDATE brokers SET preferred_lang = $2, welcomed_at = COALESCE(welcomed_at, now()) WHERE id = $1", [id, lang]).catch(() => h.query("UPDATE brokers SET preferred_lang = $2 WHERE id = $1", [id, lang]));
  const ctx = await browser.newContext({ serviceWorkers: "block", viewport, deviceScaleFactor: SCALE, reducedMotion: "reduce" });
  const pg = await ctx.newPage();
  pg.setDefaultTimeout(10000);
  const token = await WebAuth.issueLoginToken(h.pool, { id, agency_id: h.AGENCY_A });
  await pg.goto(`${BASE}/app/login/confirm?t=${token}`);
  await pg.click("form button[type=submit], form input[type=submit]");
  await pg.waitForLoadState("networkidle");
  return { ctx, pg };
}

test.each(Object.keys(ROLES).flatMap((r) => [[r, "ar"], [r, "en"]]))("%s in %s: the main screens fit the smallest phone", async (role, lang) => {
  const { ctx, pg } = await signedIn(role, lang);
  const wrong = [];
  try {
    for (const [name, url] of PAGES[role]()) {
      const res = await pg.goto(`${BASE}/app${url}`, { waitUntil: "networkidle" });
      if (res.status() >= 400) wrong.push(`${url}: ${res.status()}`);
      for (const f of await pg.evaluate(audit, SCROLLERS)) wrong.push(`${name}: ${f.replace(/\s+/g, " ")}`);
      await pg.screenshot({ path: path.join(OUT, `${role}-${name}.${lang}.png`), fullPage: true });
      if (role === "broker" && name === "home") {
        await pg.locator("details[data-ease=start] > summary").first().click();
        for (const f of await pg.evaluate(audit, SCROLLERS)) wrong.push(`${name} open row: ${f.replace(/\s+/g, " ")}`);
        await pg.screenshot({ path: path.join(OUT, `${role}-home-open.${lang}.png`), fullPage: true });
      }
    }
  } finally {
    await ctx.close();
  }
  expect(wrong).toEqual([]);
});

test.each(["ar", "en"])("the guides' steps work, and give their pictures, in %s", async (lang) => {
  const { ctx, pg } = await signedIn("broker", lang, { width: 375, height: 812 });
  const guest = await browser.newContext({ serviceWorkers: "block", viewport: { width: 375, height: 812 }, deviceScaleFactor: SCALE });
  const out = await guest.newPage();
  out.setDefaultTimeout(10000);
  const shot = (p, name, at = null) => (at ? p.locator(at).first().evaluate((e) => window.scrollTo(0, e.getBoundingClientRect().top + window.scrollY - 90)) : Promise.resolve()).then(() => p.evaluate((from) => { for (const e of document.querySelectorAll("[data-compare-url], [data-owner-link]")) e.textContent = e.textContent.replace(from, "https://wehdathub.com"); }, BASE)).then(() => p.screenshot({ path: path.join(GUIDES, `${name}.${lang}.png`) }));
  const go = (p, url) => p.goto(url.startsWith("http") ? url : `${BASE}/app${url}`, { waitUntil: "networkidle" });
  const submit = async (p, button) => { await Promise.all([p.waitForNavigation({ waitUntil: "networkidle" }), button.click()]); };
  try {
    await go(pg, "/review");
    await pg.locator("details.tip summary").click();
    expect(await pg.locator(".tip-more a").getAttribute("href")).toBe("/app/guide?page=to-review");
    await pg.locator("details.tip summary").click();
    await shot(pg, "to-review--step-2");
    await pg.locator(".portal-list details summary").first().click();
    await shot(pg, "to-review--step-4", ".portal-list details");

    await go(pg, `/leads/${leadRef}`);
    await pg.locator("label[for=lt-req]").click();
    await pg.locator("[data-match] input[type=checkbox]").nth(0).check();
    await pg.locator("[data-match] input[type=checkbox]").nth(1).check();
    await shot(pg, "client-shortlist--step-1", "[data-match]");
    await submit(pg, pg.locator("#shortlist button"));
    if (!(await pg.locator("[data-compare-url]").count())) await submit(pg, pg.locator("form[action='/app/compare'] button.ui-btn").last());
    const link = (await pg.locator("[data-compare-url]").textContent()).trim();
    await shot(pg, "client-shortlist--step-3");
    await go(out, `${link}${link.includes("?") ? "&" : "?"}lang=${lang}`);
    await shot(out, "client-shortlist--step-4", "[data-answer]");

    await go(pg, "/units/NC-102/ask-owner");
    await submit(pg, pg.locator("form[action$='/ask-owner'] button"));
    const ask = (await pg.locator("[data-owner-link]").textContent()).trim();
    await shot(pg, "owner-confirm--step-2");
    await go(out, `${ask}?lang=${lang}`);
    await out.locator("select[name=answer]").selectOption("price");
    await out.locator("input[name=price]").fill("7000000");
    await shot(out, "owner-confirm--step-3");
    await submit(out, out.locator("form button"));
    await go(pg, "/units/confirm");
    await shot(pg, "owner-confirm--step-1");
    await go(pg, "/units/NC-102");
    await shot(pg, "owner-confirm--step-4", "[data-owner-answer]");
    await submit(pg, pg.locator("[data-owner-answer] form").nth(1).locator("button"));
  } finally {
    await ctx.close();
    await guest.close();
  }
});
