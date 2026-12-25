// tests/web/compound-ads.test.js — The compound ad library (docs/plans/ad-studio.md): the seed loaded by migration 154, the owner's
// editor (/app/owner/compound-ads: owner only, version bump, warnings shown but never blocking), and the agency version
// (wins over the library, waits for review, "Wehdat Hub updated", back to the Wehdat Hub version). Usage goes to usage_events.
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
  expect(page.text).toContain("data-post-warnings");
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

test("the agency version wins, waits for review, sees 'Wehdat Hub updated', and resets to the Wehdat Hub version", async () => {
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

// Two compounds no other test touches.
const freshPlaces = async () => (await h.pool.query("SELECT t.place_id FROM compound_ad_texts t JOIN map_places p ON p.id = t.place_id WHERE t.ad_ready ORDER BY p.name_en OFFSET 20 LIMIT 2")).rows.map((r) => r.place_id);
const managerOf = (who) => ({ ...h.BROKERS[who], role: "manager" });

test("review queue: agency versions wait without the agency's name; adopt as is, edit then adopt, dismiss", async () => {
  const [one, two] = await freshPlaces();
  await Ads.saveAgency(h.pool, managerOf("admin"), one, { short_ar: "نسخة ألفا للكمبوند.", short_en: "Alpha's text.", hashtags: "#AlphaTag" });
  await Ads.saveAgency(h.pool, managerOf("rival"), one, { short_ar: "نسخة بيتا، كلمنا 01009998887" });
  await Ads.saveAgency(h.pool, managerOf("rival"), two, { long_en: "Beta's long text for the second compound." });

  const owner = await signIn(h, "admin");
  const list = await owner.agent.get("/app/owner/compound-ads");
  expect(list.text).toContain("data-review-waiting");
  const queue = await owner.agent.get("/app/owner/compound-ads?filter=pending");
  expect(queue.text).toContain(`/app/owner/compound-ads/${one}#review`);

  const page = await owner.agent.get(`/app/owner/compound-ads/${one}`);
  expect((page.text.match(/data-review-item/g) || []).length).toBe(2);
  expect(page.text).not.toMatch(/Agency Alpha|Agency Beta/); // names hidden
  expect(page.text).toContain('<mark data-warn="phone"'); // Beta's phone flagged in the queue
  expect(page.text).toContain("2 agencies keep their own version");

  // Adopt Alpha's as it is: the library takes its texts and hashtags, and Alpha does not see "Wehdat Hub updated".
  const before = await Ads.libraryText(h.pool, one);
  const adopt = await owner.agent.post(`/app/owner/compound-ads/${one}/review`).type("form").send({ key: h.AGENCY_A, action: "adopt", _csrf: owner.csrf });
  expect(adopt.status).toBe(303);
  const after = await Ads.libraryText(h.pool, one);
  expect(after).toMatchObject({ short_ar: "نسخة ألفا للكمبوند.", short_en: "Alpha's text.", hashtags: ["#AlphaTag"], ad_ready: true, version: before.version + 1 });
  expect(after.long_ar).toBe(before.long_ar); // Alpha left it empty: the library keeps its own
  expect((await Ads.resolve(h.pool, h.AGENCY_A, one)).libraryUpdated).toBe(false);
  expect((await Ads.resolve(h.pool, h.AGENCY_B, one)).libraryUpdated).toBe(true);

  // Dismiss Beta's: it leaves the queue, Beta keeps using it.
  expect((await owner.agent.post(`/app/owner/compound-ads/${one}/review`).type("form").send({ key: h.AGENCY_B, action: "dismiss", _csrf: owner.csrf })).status).toBe(303);
  expect((await owner.agent.get(`/app/owner/compound-ads/${one}`)).text).not.toContain("data-review-item");
  expect((await Ads.resolve(h.pool, h.AGENCY_B, one)).source).toBe("agency");
  // Already reviewed: nothing to act on.
  expect((await owner.agent.post(`/app/owner/compound-ads/${one}/review`).type("form").send({ key: h.AGENCY_B, action: "adopt", _csrf: owner.csrf })).status).toBe(404);

  // Edit then adopt: the editor opens with Beta's text; saving adopts it.
  const edit = await owner.agent.get(`/app/owner/compound-ads/${two}?from=${h.AGENCY_B}`);
  expect(edit.text).toContain("data-adopting");
  expect(edit.text).toContain("Beta&#39;s long text") ;
  const saved = await owner.agent.post(`/app/owner/compound-ads/${two}`).type("form")
    .send({ long_en: "Beta's long text, tidied by the owner.", short_ar: "وصف قصير.", ad_ready: "1", adopt_from: h.AGENCY_B, _csrf: owner.csrf });
  expect(saved.headers.location).toContain("reviewed=adopted");
  expect((await h.pool.query("SELECT review FROM agency_compound_ad_texts WHERE agency_id = $1 AND place_id = $2", [h.AGENCY_B, two])).rows[0].review).toBe("adopted");
  expect((await Ads.libraryText(h.pool, two)).long_en).toBe("Beta's long text, tidied by the owner.");

  const events = (await h.pool.query("SELECT meta FROM usage_events WHERE event = 'compound_ad_adopt' ORDER BY created_at")).rows.map((r) => r.meta.edited);
  expect(events).toEqual([false, true]);
  expect((await h.pool.query("SELECT 1 FROM usage_events WHERE event = 'compound_ad_dismiss'")).rows).toHaveLength(1);

  // Nobody else reaches the queue.
  const broker = await signIn(h, "broker");
  expect((await broker.agent.post(`/app/owner/compound-ads/${two}/review`).type("form").send({ key: h.AGENCY_B, action: "dismiss", _csrf: broker.csrf })).status).toBe(404);
});
