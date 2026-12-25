// tests/api/ads.test.js — Ad Studio in the app (api/ads.js): the same text as the website for the same options, warnings as
// positions only, branded photos, who may open what (data entry and other agencies 404; /ads/* managers only), nothing private.
"use strict";

jest.mock("../../lib/whatsapp", () => require("../harness/fake-whatsapp"));
jest.mock("../../lib/ai", () => require("../harness/fake-ai"));
jest.mock("../../lib/supabase", () => require("../harness/fake-supabase"));

const request = require("supertest");
const sharp = require("sharp");
const { createHarness, closeHarness } = require("../harness/app");
const { signIn } = require("../harness/web");
const WebAuth = require("../../lib/webAuth");
const Watermark = require("../../lib/watermark");

jest.setTimeout(90000);

// One harness for the file: a reset would empty map_places (the compound descriptions come from the migrations).
let h;
let place;
let photoId;
const LOGO_URL = "https://logo.test/agency.png";
const realFetch = globalThis.fetch;
const SECRETS = ["01112223334", "Hassan Owner", "B12-3", "Villa 12 Street 9"];

beforeAll(async () => {
  h = await createHarness();
  place = (await h.query("SELECT t.place_id FROM compound_ad_texts t JOIN map_places p ON p.id = t.place_id WHERE lower(p.name_en) = 'mivida'"))[0].place_id;
  const unit = await h.insertListing({
    code: "APIAD-1",
    compound: "ميفيدا",
    place_id: place,
    is_ready: true,
    finishing: "fully_finished",
    details: { owner_phone: "01112223334", owner_name: "Hassan Owner", address: "Villa 12 Street 9", unit_no: "B12-3" }
  });
  const photo = await sharp({ create: { width: 1200, height: 900, channels: 3, background: { r: 30, g: 60, b: 200 } } }).jpeg().toBuffer();
  h.Storage.objects.set("apiad/one.jpg", photo);
  photoId = (await h.query("INSERT INTO listing_images (listing_id, agency_id, position, url) VALUES ($1, $2, 0, $3) RETURNING id", [unit.id, h.AGENCY_A, `${h.Storage.BASE}apiad/one.jpg`]))[0].id;
  await h.query("UPDATE agencies SET phone = '0225556666', name = 'Nile Homes' WHERE id = $1", [h.AGENCY_A]);
});
afterEach(() => {
  globalThis.fetch = realFetch;
  Watermark.clearLogos();
});
afterAll(closeHarness);

// One session per person (sign-in codes are rate limited); the role is read again on every request.
const sessions = {};
async function auth(who) {
  if (sessions[who]) return sessions[who];
  if (h.BROKERS[who].lazy) await h.seedBroker(who);
  const b = h.BROKERS[who];
  const code = await WebAuth.issueLoginCode(h.pool, { id: b.id, agency_id: b.agency_id });
  const r = await request(h.app.app).post("/api/v1/auth/code/verify").send({ phone: b.phone, code });
  sessions[who] = { Authorization: `Bearer ${r.body.token}` };
  return sessions[who];
}
const api = () => request(h.app.app);
const binary = (req) => req.buffer(true).parse((res, cb) => { const c = []; res.on("data", (d) => c.push(d)); res.on("end", () => cb(null, Buffer.concat(c))); });
const unescape = (s) => s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&#x27;/g, "'").replace(/&amp;/g, "&");

test("a broker gets the same text as the website for the same options; nothing private; the shape the app codes against", async () => {
  const a = await auth("broker");
  const qs = "platform=facebook&lang=ar&price=show&contact=me&logo=0&hooks=ready";
  const r = await api().get(`/api/v1/units/APIAD-1/ad?${qs}`).set(a);
  expect(r.status).toBe(200);
  const web = await signIn(h, "broker");
  const page = await web.agent.get(`/app/units/APIAD-1/ad?${qs}`);
  expect(r.body.text).toBe(unescape(page.text.match(/<textarea name="text"[^>]*>([\s\S]*?)<\/textarea>/)[1]));
  expect(r.body.text.split("\n")[0]).toBe("📌 للبيع شقة #استلام_فوري في #ميفيدا");
  for (const s of SECRETS) expect(JSON.stringify(r.body)).not.toContain(s);
  expect(r.body).toMatchObject({ format: "post", hasLogo: false, maxPhotos: 10, fit: "original", canEditAgency: false, compoundPlaceId: place, options: { platform: "facebook", lang: "ar", logo: false, hooks: ["ready"] } });
  expect(r.body.parts).toEqual([{ lang: "ar", title: null, text: r.body.text }]);
  expect(r.body.hooks.length).toBeGreaterThan(0);
  for (const hk of r.body.hooks) expect(Object.keys(hk).sort()).toEqual(["ar", "en", "key"]);
  expect(r.body.photos).toEqual([{ id: photoId, url: `/api/v1/units/APIAD-1/ad/photos/${photoId}?fit=original` }]);
  expect(Array.isArray(r.body.warnings)).toBe(true);

  const portal = await api().get("/api/v1/units/APIAD-1/ad?platform=portal&lang=both").set(a);
  expect(portal.body.format).toBe("listing");
  expect(portal.body.parts.map((p) => p.lang)).toEqual(["ar", "en"]);
  expect(portal.body.parts.every((p) => p.title && p.text)).toBe(true);

  const manager = await api().get("/api/v1/units/APIAD-1/ad").set(await auth("admin"));
  expect(manager.body.canEditAgency).toBe(true);
});

test("warnings: positions only, never the text; the broker's own number is fine", async () => {
  const a = await auth("broker");
  const text = "كلمني 01009998887 أو 01000000001";
  const flagged = await api().post("/api/v1/units/APIAD-1/ad/check").set(a).send({ text });
  expect(flagged.status).toBe(200);
  expect(flagged.body.warnings).toHaveLength(1);
  const [w] = flagged.body.warnings;
  expect(Object.keys(w).sort()).toEqual(["end", "kind", "start"]);
  expect(w.kind).toBe("phone");
  expect(text.slice(w.start, w.end)).toContain("01009998887");
  expect((await api().post("/api/v1/units/APIAD-1/ad/check").set(a).send({ text: "كلمني 01000000001" })).body.warnings).toEqual([]);
  // The owner's phone typed into the text is flagged.
  expect((await api().post("/api/v1/units/APIAD-1/ad/check").set(a).send({ text: "01112223334" })).body.warnings).toHaveLength(1);
});

test("photos: shaped, branded with the agency logo as a JPEG", async () => {
  const a = await auth("broker");
  const logo = await sharp({ create: { width: 300, height: 150, channels: 4, background: { r: 255, g: 0, b: 0, alpha: 1 } } }).png().toBuffer();
  globalThis.fetch = jest.fn(async () => ({ ok: true, arrayBuffer: async () => logo }));
  await h.query("UPDATE agencies SET logo_url = $2, ad_settings = $3 WHERE id = $1", [h.AGENCY_A, LOGO_URL, JSON.stringify({ logo: { position: "tl", size: "l", opacity: 1 } })]);
  const ad = await api().get("/api/v1/units/APIAD-1/ad?platform=instagram&logo=1").set(a);
  expect(ad.body.hasLogo).toBe(true);
  expect(ad.body.photos[0].url).toContain(`/api/v1/units/APIAD-1/ad/photos/${photoId}?fit=portrait&logo=1&v=`);
  const r = await binary(api().get(`/api/v1/units/APIAD-1/ad/photos/${photoId}?fit=square&logo=1`).set(a));
  expect(r.status).toBe(200);
  expect(r.headers["content-type"]).toMatch(/^image\/jpeg/);
  expect(await sharp(r.body).metadata()).toMatchObject({ width: 1080, height: 1080 });
  const corner = await sharp(r.body).extract({ left: 40, top: 40, width: 1, height: 1 }).raw().toBuffer();
  expect(corner[0]).toBeGreaterThan(200);
  expect(corner[2]).toBeLessThan(80);
  expect((await api().get(`/api/v1/units/APIAD-1/ad/photos/${photoId}`)).status).toBe(401);
  await h.query("UPDATE agencies SET logo_url = NULL, ad_settings = '{}' WHERE id = $1", [h.AGENCY_A]);
});

test("data entry, other agencies and sold units get the ordinary 404", async () => {
  const rival = await auth("rival");
  expect((await api().get("/api/v1/units/APIAD-1/ad").set(rival)).status).toBe(404);
  expect((await api().post("/api/v1/units/APIAD-1/ad/check").set(rival).send({ text: "x" })).status).toBe(404);
  expect((await api().get(`/api/v1/units/APIAD-1/ad/photos/${photoId}?logo=1`).set(rival)).status).toBe(404);
  await h.insertListing({ code: "APIAD-SOLD", status: "sold" });
  expect((await api().get("/api/v1/units/APIAD-SOLD/ad").set(await auth("broker"))).status).toBe(404);

  await h.query("UPDATE brokers SET role = 'data_entry' WHERE id = $1", [h.BROKERS.colleague.id]);
  const de = await auth("colleague");
  expect((await api().get("/api/v1/units/APIAD-1/ad").set(de)).status).toBe(404);
  expect((await api().get("/api/v1/ads/compounds").set(de)).status).toBe(404);
  await h.query("UPDATE brokers SET role = 'broker' WHERE id = $1", [h.BROKERS.colleague.id]);
});

test("/ads/*: brokers and team leads 404; a manager lists, saves, resets compounds and the ad settings", async () => {
  const broker = await auth("broker");
  await h.query("UPDATE brokers SET role = 'team_lead' WHERE id = $1", [h.BROKERS.colleague.id]);
  const lead = await auth("colleague");
  for (const a of [broker, lead]) {
    expect((await api().get("/api/v1/ads/compounds").set(a)).status).toBe(404);
    expect((await api().get(`/api/v1/ads/compounds/${place}`).set(a)).status).toBe(404);
    expect((await api().put(`/api/v1/ads/compounds/${place}`).set(a).send({ short_ar: "x" })).status).toBe(404);
    expect((await api().delete(`/api/v1/ads/compounds/${place}`).set(a)).status).toBe(404);
    expect((await api().get("/api/v1/ads/settings").set(a)).status).toBe(404);
    expect((await api().put("/api/v1/ads/settings/style").set(a).send({ intro_ar: "x" })).status).toBe(404);
    expect((await api().put("/api/v1/ads/settings/logo").set(a).send({ position: "tl" })).status).toBe(404);
    expect((await api().get("/api/v1/ads/logo-preview").set(a)).status).toBe(404);
  }
  await h.query("UPDATE brokers SET role = 'broker' WHERE id = $1", [h.BROKERS.colleague.id]);

  const m = await auth("admin");
  const list = await api().get("/api/v1/ads/compounds").set(m);
  expect(list.status).toBe(200);
  expect(list.body).toMatchObject({ page: 1, filter: "ours" });
  expect(list.body.items.find((c) => c.place_id === place)).toMatchObject({ units: 1, own: false, ad_ready: true });

  const one = await api().get(`/api/v1/ads/compounds/${place}`).set(m);
  expect(one.body).toMatchObject({ own: null, libraryUpdated: false, sampleUnit: "APIAD-1", library: { place_id: place, ad_ready: true } });

  expect((await api().put(`/api/v1/ads/compounds/${place}`).set(m).send({})).body).toMatchObject({ error: "empty" });
  const long = await api().put(`/api/v1/ads/compounds/${place}`).set(m).send({ short_ar: "ا".repeat(700) });
  expect(long.status).toBe(422);
  expect(long.body).toMatchObject({ error: "too_long", field: "short_ar" });
  const saved = await api().put(`/api/v1/ads/compounds/${place}`).set(m).send({ short_ar: "كمبوند هادي، كلمنا 01009998887", hashtags: "#Mivida #ميفيدا" });
  expect(saved.status).toBe(200);
  expect(saved.body.warnings.short_ar[0]).toEqual({ kind: "phone", start: expect.any(Number), end: expect.any(Number) });
  expect((await api().get(`/api/v1/ads/compounds/${place}`).set(m)).body.own).toMatchObject({ short_ar: "كمبوند هادي، كلمنا 01009998887", hashtags: ["#Mivida", "#ميفيدا"] });
  expect((await api().get("/api/v1/units/APIAD-1/ad?platform=instagram&lang=ar").set(broker)).body.text).toContain("كمبوند هادي");
  expect((await api().delete(`/api/v1/ads/compounds/${place}`).set(m)).body).toEqual({ ok: true, removed: 1 });
  expect((await api().get(`/api/v1/ads/compounds/${place}`).set(m)).body.own).toBeNull();
  expect((await api().get("/api/v1/ads/compounds/not-a-place").set(m)).status).toBe(404);

  const s0 = await api().get("/api/v1/ads/settings").set(m);
  expect(s0.body).toMatchObject({ fixedBlocks: ["unit"], hasLogo: false, hashtags: [], logo: { position: expect.any(String) } });
  expect(s0.body.blocks.every((b) => b.on)).toBe(true);
  const blocks = [{ key: "unit", on: true }, { key: "intro", on: true }, ...s0.body.blocks.filter((b) => !["unit", "intro", "code"].includes(b.key)), { key: "code", on: false }];
  const style = await api().put("/api/v1/ads/settings/style").set(m).send({ blocks, intro_ar: "عروض حصرية", hashtags: "#NileHomes", outro_ar: "كلم 01009998887" });
  expect(style.status).toBe(200);
  expect(style.body.warnings.outro_ar[0].kind).toBe("phone");
  const s1 = (await api().get("/api/v1/ads/settings").set(m)).body;
  expect(s1.blocks.slice(0, 2)).toEqual([{ key: "unit", on: true }, { key: "intro", on: true }]);
  expect(s1.blocks.find((b) => b.key === "code").on).toBe(false);
  expect(s1.texts.intro_ar).toBe("عروض حصرية");
  expect(s1.hashtags).toEqual(["#NileHomes"]);
  expect((await api().put("/api/v1/ads/settings/style").set(m).send({ intro_ar: "x".repeat(400) })).body).toMatchObject({ error: "too_long", field: "intro_ar" });

  const logo = await api().put("/api/v1/ads/settings/logo").set(m).send({ position: "br", size: "s", opacity: 60 });
  expect(logo.body).toEqual({ ok: true, logo: { position: "br", size: "s", opacity: 0.6 } });
  expect((await api().get("/api/v1/ads/settings").set(m)).body.logo).toEqual({ position: "br", size: "s", opacity: 0.6 });

  expect((await api().get("/api/v1/ads/logo-preview").set(m)).status).toBe(404); // no logo yet
  const png = await sharp({ create: { width: 200, height: 100, channels: 4, background: { r: 255, g: 0, b: 0, alpha: 1 } } }).png().toBuffer();
  globalThis.fetch = jest.fn(async () => ({ ok: true, arrayBuffer: async () => png }));
  await h.query("UPDATE agencies SET logo_url = $2 WHERE id = $1", [h.AGENCY_A, LOGO_URL]);
  const preview = await binary(api().get("/api/v1/ads/logo-preview?position=tl&size=l&opacity=100").set(m));
  expect(preview.status).toBe(200);
  expect(preview.headers["content-type"]).toMatch(/^image\/jpeg/);
  await h.query("UPDATE agencies SET logo_url = NULL, ad_settings = '{}' WHERE id = $1", [h.AGENCY_A]);
});

test("app usage events: the Ad Studio names and kind / platform / part, never text", async () => {
  const a = await auth("broker");
  const r = await api().post("/api/v1/usage-events").set(a).send({ events: [
    { event: "ad_copy", meta: { platform: "portal", part: "title", text: "secret 01112223334" } },
    { event: "copy", meta: { kind: "phone" } },
    { event: "ad_save_photos", meta: { platform: "instagram", photos: 3 } }
  ] });
  expect(r.status).toBeLessThan(300);
  const rows = await h.query("SELECT event, meta FROM usage_events WHERE channel = 'app' AND event IN ('ad_copy', 'copy', 'ad_save_photos') ORDER BY event");
  expect(rows).toEqual([{ event: "ad_copy", meta: { platform: "portal", part: "title" } }, { event: "ad_save_photos", meta: { platform: "instagram", photos: 3 } }, { event: "copy", meta: { kind: "phone" } }]);
});
