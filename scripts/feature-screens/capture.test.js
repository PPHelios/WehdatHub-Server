// Captures the real app pages (phone size, Arabic and English) for the public feature pages.
// Made-up data only, no outside network. Needs Playwright's Chromium.
// Run: npm run feature-screens   (writes web/static/landing/screens/<slug>-<step>-<lang>.webp)
"use strict";

jest.mock("../../lib/whatsapp", () => require("../../tests/harness/fake-whatsapp"));
jest.mock("../../lib/ai", () => require("../../tests/harness/fake-ai"));
jest.mock("../../lib/supabase", () => require("../../tests/harness/fake-supabase"));

const fs = require("fs");
const { createHarness, closeHarness } = require("../../tests/harness/app");
const WebAuth = require("../../lib/webAuth");
const GUIDES = require("../../web/landing/guides");

const PORT = 4591;
const BASE = `http://127.0.0.1:${PORT}`;
const OUT = process.env.CAPTURE_OUT || "web/static/landing/screens";
const DAY = 86400000;
process.env.PUBLIC_BASE_URL = BASE;
jest.setTimeout(600000);

test("capture", async () => {
  const h = await createHarness();
  const sharp = require("sharp");
  const { chromium } = require("playwright");
  const Leads = require("../../services/leads");
  const Requests = require("../../services/clientRequests");
  const sweep = require("../../services/matchSweep").sweep;
  const problems = [];
  const tryIt = async (name, fn) => {
    try {
      const out = await fn();
      if (out && out.error) problems.push(`${name}: ${out.error}`);
      return out;
    } catch (e) { problems.push(`${name}: ${e.message}`); }
  };
  const server = h.app.app.listen(PORT);
  const browser = await chromium.launch({ args: ["--no-sandbox"] });
  fs.mkdirSync(OUT, { recursive: true });

  await h.seedBroker("manager");
  const names = { broker: "محمد عادل", colleague: "سارة حسن", admin: "أحمد سمير", manager: "منى فؤاد" };
  for (const [k, n] of Object.entries(names)) await h.query("UPDATE brokers SET name = $2 WHERE id = $1", [h.BROKERS[k].id, n]);
  await h.query("UPDATE agencies SET name = 'مكتب النخبة العقاري' WHERE id = $1", [h.AGENCY_A]);
  await h.query("INSERT INTO areas (id, name_key, name_en, name_ar) VALUES ('a0000000-0000-0000-0000-0000000000c2','sheikh zayed','Sheikh Zayed','الشيخ زايد') ON CONFLICT DO NOTHING");
  await h.approvePlaces([["allegria", "Allegria", "أليجريا"], ["mivida", "Mivida", "ميفيدا"], ["narges", "El Narges", "النرجس"], ["lotus", "Lotus", "اللوتس"]]);
  const row = async (who) => (await h.query("SELECT * FROM brokers WHERE id = $1", [h.BROKERS[who].id]))[0];
  const unit = (f) => h.insertListing(f);
  await unit({ code: "A1062", title: "شقة ١٤٥ م في ميفيدا", compound: "Mivida", price_value: 5600000, area_value: 145 });
  await unit({ code: "A1063", title: "شقة ١٥٥ م في اللوتس", compound: "Lotus", price_value: 5900000, area_value: 155 });
  await unit({ code: "A1064", title: "شقة للإيجار في النرجس", compound: "El Narges", listing_type: "rent", price_value: 25000, area_value: 120, bedrooms: 2 });
  const old = new Date(Date.now() - 75 * DAY);
  await unit({ code: "A1040", title: "شقة في اللوتس", compound: "Lotus", price_value: 6400000, area_value: 160, updated_at: old, created_at: old });

  const Campaigns = require("../../services/campaigns");
  const day = (n) => new Date(Date.now() + n * DAY).toISOString().slice(0, 10);
  const campaigns = [];
  for (const [name, platform, cost] of [["شقق التجمع", "Facebook", "6000"], ["شقق زايد", "Instagram", "3500"]]) {
    const made = await tryIt(`campaign ${name}`, async () => Campaigns.create(h.pool, await row("admin"), { name, platform, cost, startDate: day(-20), endDate: day(10) }));
    campaigns.push(made && made.campaign && made.campaign.id);
  }
  await h.query("UPDATE listings SET confirmed_at = $1 WHERE code = 'A1040'", [old]);
  const leads = {};
  const people = [["mariam", "مريم أحمد", "01012345678"], ["nada", "ندى سامي", "01123456789"], ["ziad", "زياد هشام", "01234567890"], ["marwan", "مروان فؤاد", "01512345678"]];
  for (const [k, name, phone] of people) {
    await tryIt(`lead ${k}`, async () => { leads[k] = (await Leads.captureLead(h.pool, await row("broker"), { phones: [phone], name, campaignId: campaigns[Object.keys(leads).length % 2] })).lead; });
  }
  const watermark = {};
  await tryIt("first sweep", () => sweep(h.pool, { watermark }));
  await tryIt("request", async () => Requests.add(h.pool, await row("broker"), { filters: { listing_type: "sale", property_types: ["apartment"], places: [{ kind: "compound", key: "allegria" }], price_max: 5000000, bedrooms_min: 3 }, lead: "01012345678" }));
  await tryIt("matching unit", () => unit({ code: "A1061", title: "شقة ١٤٥ م في أليجريا", compound: "Allegria", price_value: 4800000, area_value: 145 }));
  await tryIt("match sweep", () => sweep(h.pool, { watermark }));
  await h.query("UPDATE listings SET area_id = 'a0000000-0000-0000-0000-0000000000c2' WHERE code = 'A1061'");
  await h.query("UPDATE listings SET area_id = 'a0000000-0000-0000-0000-0000000000c1' WHERE code <> 'A1061'");

  await h.query("UPDATE leads SET created_at = now() - interval '2 hours', assigned_at = now() - interval '2 hours'");
  const at = (days) => new Date(Date.now() + days * DAY);
  await tryIt("follow up", async () => Leads.setFollowUp(h.pool, await row("broker"), leads.nada.ref, { at: at(0.01), kind: "call" }));
  await tryIt("viewing", () => h.query("INSERT INTO viewings (agency_id, lead_id, broker_id, listing_id, starts_at, lang, token_hash, status) VALUES ($1,$2,$3,(SELECT id FROM listings WHERE code = 'A1061'),$4,'ar','demo','confirmed')", [h.AGENCY_A, leads.mariam.id, h.BROKERS.broker.id, `${day(1)}T12:00:00Z`]));
  await tryIt("deal", async () => require("../../services/deals").createDeal(h.pool, await row("admin"), { leadKey: leads.ziad.ref, unitCode: "A1063", price: 5900000, mode: "pct", pct: 2, closingBrokerId: h.BROKERS.broker.id, status: "paid" }));
  await tryIt("target", async () => require("../../services/targets").setTarget(h.pool, await row("admin"), h.BROKERS.broker.id, { deals: "3", commission: "150000" }));
  let pid;
  await tryIt("project", async () => {
    pid = (await h.query("INSERT INTO projects (agency_id, name, name_en, district, city, status, notes) VALUES ($1,'وادي النخيل','Palm Valley','New Cairo','Cairo','selling','مقدم 10% وتقسيط على 6 سنين') RETURNING id", [h.AGENCY_A]))[0].id;
    await h.query("UPDATE projects SET delivery_year = 2028 WHERE id = $1", [pid]);
    await h.query("INSERT INTO project_offers (agency_id, project_id, area, bedrooms, price, down, years) VALUES ($1,$2,145,3,8000000,800000,6)", [h.AGENCY_A, pid]);
    await h.query("INSERT INTO project_plans (agency_id, project_id, name, down_payment_pct, years, frequency, position) VALUES ($1,$2,'مقدم ١٠٪ على ٦ سنين',10,6,'quarterly',0)", [h.AGENCY_A, pid]);
  });
  await tryIt("payment plans & offers", async () => {
    const plan = (name, down_payment_pct, years, frequency) => JSON.stringify({ plans: [{ name, down_payment_pct, years, frequency }] });
    await h.query("UPDATE listings SET payment_terms = $1::jsonb WHERE code = 'A1061'", [plan("مقدم ١٠٪ على ٦ سنين", 10, 6, "monthly")]);
    await h.query("UPDATE listings SET payment_terms = $1::jsonb WHERE code = 'A1062'", [plan("مقدم ١٠٪ على ٦ سنين", 10, 6, "monthly")]);
    await h.query("UPDATE listings SET payment_terms = $1::jsonb WHERE code = 'A1063'", [plan("مقدم ١٥٪ على ٦ سنين", 15, 6, "monthly")]);
    const Offers = require("../../services/paymentOffers");
    const b = await row("broker");
    const o1 = await Offers.create(h.pool, b, { unit: "A1061", lead: leads.mariam.ref, lang: "ar", options: [{ title: "مقدم ١٠٪ على ٦ سنين", key: "u0", plan: { down_payment_pct: 10, years: 6, frequency: "monthly" } }] });
    if (o1?.offer?.id) await Offers.send(h.pool, b, o1.offer.id, { commission: "2.5%" });
    await Offers.create(h.pool, b, { unit: "A1062", lead: leads.nada.ref, lang: "ar", options: [{ title: "مقدم ١٠٪ على ٦ سنين", key: "u0", plan: { down_payment_pct: 10, years: 6, frequency: "monthly" } }] });
  });

  const ref = leads.mariam && leads.mariam.ref;
  const fill = (path) => path.replace("{mariam}", ref).replace("{nada}", leads.nada && leads.nada.ref).replace("{project}", pid);
  // Manager-only pages are opened as the agency admin; the rest as the broker.
  for (const lang of ["ar", "en"]) {
    for (const who of ["broker", "admin"]) {
      await h.query("UPDATE brokers SET preferred_lang = $2 WHERE id = $1", [h.BROKERS[who].id, lang]);
      const { sid } = await WebAuth.createSession(h.pool, await row(who));
      const ctx = await browser.newContext({ viewport: { width: 390, height: 700 }, deviceScaleFactor: 2 });
      await ctx.addCookies([{ name: "aq_sid", value: sid, domain: "127.0.0.1", path: "/" }]);
      const pg = await ctx.newPage();
      for (const guide of GUIDES) {
        if (guide.as !== who) continue;
        for (const [i, { shot: [path, target] }] of guide.steps.entries()) {
          const name = `${guide.slug}-${i + 1}-${lang}`;
          await tryIt(name, async () => {
            const res = await pg.goto(`${BASE}/app/${fill(typeof path === "string" ? path : path[lang])}`, { waitUntil: "load", timeout: 15000 });
            if (res.status() !== 200) problems.push(`${name}: HTTP ${res.status()}`);
            await pg.waitForTimeout(400);
            // A target is what to scroll to, "tap:<selector>" to open something first, or "ask:<question>".
            const goal = target && (typeof target === "string" ? target : target[lang]);
            if (goal && goal.startsWith("ask:")) {
              await pg.fill('textarea[name="q"]', goal.slice(4));
              await Promise.all([pg.waitForLoadState("load"), pg.locator('form:has(textarea[name="q"]) button[type="submit"], form:has(textarea[name="q"]) button:not([type])').first().click()]);
              await pg.waitForTimeout(1500);
              await pg.locator('textarea[name="q"]').evaluate((n) => (n.closest("form").nextElementSibling || n.closest(".ui-card") || n).scrollIntoView({ behavior: "instant" }));
            } else if (goal) {
              for (const one of goal.split("|")) {
                const tap = one.startsWith("tap:");
                const el = pg.locator(tap ? one.slice(4) : one).locator("visible=true").first();
                if (tap) { await el.click({ timeout: 5000 }); await pg.waitForTimeout(400); }
                await el.evaluate((n) => n.scrollIntoView({ behavior: "instant" }), null, { timeout: 5000 });
              }
            }
            await pg.waitForTimeout(600);
            await sharp(await pg.screenshot()).resize(585).webp({ quality: 72 }).toFile(`${OUT}/${name}.webp`);
          });
        }
      }
      await ctx.close();
    }
  }
  fs.writeFileSync(`${OUT}/problems.txt`, problems.join("\n"));
  console.log(problems.join("\n") || "all captured");
  await browser.close();
  server.close();
  await closeHarness();
});
