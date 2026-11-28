// tests/web/compound-ads.test.js — The compound ad library (docs/plans/ad-studio.md): the seed loaded by migration 154, the owner's
// editor (/app/owner/compound-ads: owner only, version bump, warnings shown but never blocking), and the agency version
// (wins over the library, waits for review, "WehdatHub updated", back to the WehdatHub version). Usage goes to usage_events.
"use strict";

jest.mock("../../lib/whatsapp", () => require("../harness/fake-whatsapp"));
jest.mock("../../lib/ai", () => require("../harness/fake-ai"));
jest.mock("../../lib/supabase", () => require("../harness/fake-supabase"));

const { createHarness, closeHarness } = require("../harness/app");
const { signIn } = require("../harness/web");
const { resetConfig } = require("../../config");
const Ads = require("../../services/compoundAds");

jest.setTimeout(90000);

// One harness for the file: a reset would empty map_places (the seed comes from the migrations). Each test uses its own compound.
let h;
beforeAll(async () => {
  h = await createHarness();
  process.env.OWNER_BROKER_IDS = h.BROKERS.admin.id;
  resetConfig();
});
afterAll(async () => {
  delete process.env.OWNER_BROKER_IDS;
  resetConfig();
  await closeHarness();
});

const placeOf = async (nameEn) => (await h.pool.query("SELECT p.id FROM map_places p JOIN compound_ad_texts t ON t.place_id = p.id WHERE lower(p.name_en) = lower($1)", [nameEn])).rows[0].id;

test("the seed is loaded: ready compounds have both languages, held ones have hashtags only", async () => {
  const { rows } = await h.pool.query("SELECT count(*)::int AS n, count(*) FILTER (WHERE ad_ready)::int AS ready FROM compound_ad_texts");
  expect(rows[0].ready).toBeGreaterThan(150);
  const mivida = await Ads.libraryText(h.pool, await placeOf("Mivida"));
  expect(mivida).toMatchObject({ ad_ready: true, version: 1 });
  expect(mivida.short_ar).toMatch(/ميفيدا/);
  expect(mivida.hashtags).toContain("#Mivida");
  const held = (await h.pool.query("SELECT short_en, hashtags FROM compound_ad_texts WHERE NOT ad_ready LIMIT 1")).rows[0];
  expect(held.short_en).toBeNull();
  expect(held.hashtags.length).toBeGreaterThan(0);
});

test("only the platform owner opens the editor; others get the ordinary 404", async () => {
  const id = await placeOf("Mivida");
  const owner = await signIn(h, "admin");
  const list = await owner.agent.get("/app/owner/compound-ads?q=mivida");
  expect(list.status).toBe(200);
  expect(list.text).toContain(`/app/owner/compound-ads/${id}`);
  for (const who of ["broker", "manager"]) {
    const s = await signIn(h, who).catch(() => null);
    if (!s) continue;
    expect((await s.agent.get("/app/owner/compound-ads")).status).toBe(404);
    expect((await s.agent.post(`/app/owner/compound-ads/${id}`).type("form").send({ short_en: "x", _csrf: s.csrf })).status).toBe(404);
  }
});

test("the owner saves: the version goes up, warnings are shown with the flagged part marked, and the text is still saved", async () => {
  const id = await placeOf("Mivida");
  const owner = await signIn(h, "admin");
  const r = await owner.agent.post(`/app/owner/compound-ads/${id}`).type("form").send({
    short_ar: "ميفيدا على التسعين. للحجز 01001234567",
    short_en: "Mivida on South 90th, 5 minutes from AUC.",
    hashtags: "#Mivida Mivida ميفيدا #NewCairo",
    ad_ready: "1",
    _csrf: owner.csrf
  });
  expect(r.status).toBe(303);
  const page = await owner.agent.get(r.headers.location);
  expect(page.text).toContain("data-ad-warnings");
  expect(page.text).toContain('<mark data-warn="phone"');
  const saved = await Ads.libraryText(h.pool, id);
  expect(saved).toMatchObject({ version: 2, short_en: "Mivida on South 90th, 5 minutes from AUC.", ad_ready: true });
  expect(saved.hashtags).toEqual(["#Mivida", "#ميفيدا", "#NewCairo"]);
  const ev = await h.pool.query("SELECT event, meta FROM usage_events WHERE event = 'compound_ad_library_save'");
  expect(ev.rows[0].meta).toMatchObject({ warnings: 1 });
  expect(JSON.stringify(ev.rows[0].meta)).not.toMatch(/0100/);
});

test("an over-long description is refused and the typed text kept", async () => {
  const id = await placeOf("Eastown");
  const owner = await signIn(h, "admin");
  const r = await owner.agent.post(`/app/owner/compound-ads/${id}`).type("form").send({ short_en: "x".repeat(700), _csrf: owner.csrf });
  expect(r.status).toBe(400);
  expect(r.text).toContain("longer than allowed");
  expect((await Ads.libraryText(h.pool, id)).version).toBe(1);
});

test("the agency version wins, waits for review, sees 'WehdatHub updated', and resets to the WehdatHub version", async () => {
  const id = await placeOf("Villette");
  const manager = { ...h.BROKERS.admin, role: "manager" };
  const broker = { ...h.BROKERS.broker, role: "broker" };
  expect(await Ads.saveAgency(h.pool, broker, id, { short_ar: "x" })).toEqual({ error: "forbidden" });
  expect(await Ads.saveAgency(h.pool, manager, id, { short_ar: "  " })).toEqual({ error: "empty" });

  const saved = await Ads.saveAgency(h.pool, manager, id, { short_ar: "فيليت: كمبوند هادي جنب الجامعة الأمريكية", hashtags: "" });
  expect(saved).toEqual({ ok: true, warnings: {} });
  let r = await Ads.resolve(h.pool, manager.agency_id, id);
  expect(r.source).toBe("agency");
  expect(r.text.short_ar).toContain("هادي");
  expect(r.text.hashtags).toContain("#Villette"); // no own hashtags: the library's apply
  expect(r.own.review).toBe("pending");
  expect(r.libraryUpdated).toBe(false);

  await Ads.saveLibrary(h.pool, h.BROKERS.admin, id, { short_en: "New owner text", ad_ready: "1" });
  r = await Ads.resolve(h.pool, manager.agency_id, id);
  expect(r.libraryUpdated).toBe(true);
  expect((await Ads.list(h.pool, { filter: "pending", q: "villette" })).items[0].pending).toBe(1);

  expect(await Ads.resetAgency(h.pool, manager, id)).toEqual({ ok: true, removed: 1 });
  r = await Ads.resolve(h.pool, manager.agency_id, id);
  expect(r.source).toBe("library");
  expect(r.text.short_en).toBe("New owner text");
});

test("a compound not ready for ads gives no text to the agency until it writes its own", async () => {
  const held = (await h.pool.query("SELECT place_id FROM compound_ad_texts WHERE NOT ad_ready LIMIT 1")).rows[0].place_id;
  const manager = { ...h.BROKERS.admin, role: "manager" };
  expect((await Ads.resolve(h.pool, manager.agency_id, held)).source).toBeNull();
  await Ads.saveAgency(h.pool, manager, held, { long_en: "Our own words." });
  expect((await Ads.resolve(h.pool, manager.agency_id, held)).source).toBe("agency");
  expect(await Ads.resolve(h.pool, manager.agency_id, "not-a-uuid")).toBeNull();
});
