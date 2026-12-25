// tests/web/prepare-ad.test.js — Prepare ad (/app/units/:code/ad, docs/plans/ad-studio.md): the text per platform with the compound
// description, the broker's choices remembered, warnings (never blocking) on private details, photos shaped and branded with the
// agency logo, who may open it, and the usage events (names and counts only).
"use strict";

jest.mock("../../lib/whatsapp", () => require("../harness/fake-whatsapp"));
jest.mock("../../lib/ai", () => require("../harness/fake-ai"));
jest.mock("../../lib/supabase", () => require("../harness/fake-supabase"));

const sharp = require("sharp");
const { createHarness, closeHarness } = require("../harness/app");
const { signIn } = require("../harness/web");
const Watermark = require("../../lib/watermark");

jest.setTimeout(90000);

// One harness for the file: a reset would empty map_places (the compound descriptions come from the migrations).
let h;
let unit;
let photoId;
const LOGO_URL = "https://logo.test/agency.png";
const realFetch = globalThis.fetch;

beforeAll(async () => {
  h = await createHarness();
  const place = (await h.query("SELECT place_id FROM compound_ad_texts t JOIN map_places p ON p.id = t.place_id WHERE lower(p.name_en) = 'mivida'"))[0].place_id;
  unit = await h.insertListing({
    code: "AD-1",
    compound: "ميفيدا",
    place_id: place,
    is_ready: true,
    finishing: "fully_finished",
    details: { owner_phone: "01112223334", owner_name: "Hassan Owner", address: "Villa 12 Street 9", unit_no: "B12-3", clean_summary: "قريبة من Villa 12 Street 9" }
  });
  const photo = await sharp({ create: { width: 1200, height: 900, channels: 3, background: { r: 30, g: 60, b: 200 } } }).jpeg().toBuffer();
  h.Storage.objects.set("ad/one.jpg", photo);
  photoId = (await h.query("INSERT INTO listing_images (listing_id, agency_id, position, url) VALUES ($1, $2, 0, $3) RETURNING id", [unit.id, h.AGENCY_A, `${h.Storage.BASE}ad/one.jpg`]))[0].id;
  await h.query("UPDATE agencies SET phone = '0225556666', name = 'Nile Homes' WHERE id = $1", [h.AGENCY_A]);
});
afterEach(() => {
  globalThis.fetch = realFetch;
  Watermark.clearLogos();
});
afterAll(closeHarness);

const events = async (name) => h.query("SELECT event, ok, ms, meta FROM usage_events WHERE event = $1 ORDER BY created_at", [name]);

test("the Facebook ad: unit facts, data-backed hooks, the compound description, the broker's number; nothing private", async () => {
  const b = await signIn(h, "broker");
  const r = await b.agent.get("/app/units/AD-1/ad?platform=facebook&lang=ar&price=show&contact=me&logo=0&hooks=ready&hooks=made-up");
  expect(r.text).not.toMatch(/data-ads?-|(id|class)="ads?-(box|text|title|warnings)/); // ad blockers hide these
  expect(r.status).toBe(200);
  const text = r.text.match(/<textarea name="text"[^>]*>([\s\S]*?)<\/textarea>/)[1];
  expect(text.split("\n")[0]).toBe("📌 للبيع شقة #استلام_فوري في #ميفيدا");
  expect(text).toContain("ميفيدا");
  expect(text).toContain("+201000000001");
  expect(text).toContain("#Mivida");
  for (const secret of ["01112223334", "Hassan Owner", "B12-3"]) expect(text).not.toContain(secret);
  expect(r.text).toContain('value="finished"'); // offered: the unit is finished
  expect(r.text).not.toContain('value="furnished"'); // not offered: no data for it

  expect(r.text).toContain("data-post-copy");

  const [open] = await events("ad_open");
  expect(open.meta).toMatchObject({ platform: "facebook", lang: "ar", logo: false, price: "show", warnings: 0, source: "library", photos: 1 });
  expect(JSON.stringify(open.meta)).not.toMatch(/Villa|0111/);
  const ops = await h.query("SELECT metadata FROM operation_logs WHERE operation_type = 'ad_prepared' AND listing_code = 'AD-1'");
  expect(ops[0].metadata).toMatchObject({ platform: "facebook" });
});

test("Dubizzle: no number by default, the logo allowed; choices are remembered per platform", async () => {
  const b = await signIn(h, "broker");
  const r = await b.agent.get("/app/units/AD-1/ad?platform=dubizzle&lang=en&price=request&contact=none&logo=1");
  const text = r.text.match(/<textarea[^>]*name="text"[^>]*>([\s\S]*?)<\/textarea>/)[1];
  expect(text).toContain("Price on request");
  expect(text).not.toContain("8.5M");
  expect(text).not.toContain("+20100");
  expect(r.text).not.toContain("data-post-dubizzle"); // Dubizzle takes watermarked photos: no warning
  expect(r.text).toContain("data-post-no-logo"); // the agency has no logo yet: photos go without it, said plainly

  const again = await b.agent.get("/app/units/AD-1/ad?platform=dubizzle");
  expect(again.text).toMatch(/name="lang" value="en" checked/);
  expect(again.text).toMatch(/name="price" value="request" checked/);
  const last = await b.agent.get("/app/units/AD-1/ad");
  expect(last.text).toMatch(/name="platform" value="dubizzle" checked/);

  // The summary (Dubizzle and portals) repeats the private address: a warning with the part marked, the text still there to copy.
  expect((await b.agent.get("/app/units/AD-1/ad?platform=dubizzle&lang=ar&price=request&contact=none&logo=1")).text).toContain('<mark data-warn="private"');
});

test("portals: a title and a description per language, each with its own copy button; a price cut is offered as a hook", async () => {
  const b = await signIn(h, "broker");
  const r = await b.agent.get("/app/units/AD-1/ad?platform=portal&lang=both&price=show&contact=none&logo=0");
  expect(r.text).toContain('data-post-part="ar"');
  expect(r.text).toContain('data-post-part="en"');
  expect(r.text).toContain('data-post-copy-el="post-title-en"');
  expect(r.text).toContain('data-post-copy-el="post-text-ar"');
  expect(r.text).not.toContain("data-post-copy>"); // no single "copy all" on portals
  expect(r.text).toMatch(/<input id="post-title-ar" value="شقة [^"]*ميفيدا/);
  expect(r.text).toContain('name="contact" value="whatsapp"');
  expect(r.text).not.toContain('value="price_drop"');

  await h.query("INSERT INTO listing_prices (agency_id, listing_id, price, source) VALUES ($1, $2, 9900000, 'edit')", [h.AGENCY_A, unit.id]);
  const cut = await b.agent.get("/app/units/AD-1/ad?platform=facebook&lang=ar&price=show&contact=me&logo=0&hooks=price_drop");
  expect(cut.text).toContain('value="price_drop"');
  expect(cut.text.match(/<textarea name="text"[^>]*>([\s\S]*?)<\/textarea>/)[1].split("\n")[0]).toContain("#نزل_سعرها");
  await h.query("DELETE FROM listing_prices WHERE listing_id = $1", [unit.id]);
});

test("live check: another phone in the edited text is flagged, the broker's own and the agency's are not", async () => {
  const b = await signIn(h, "broker");
  const flagged = await b.agent.post("/app/units/AD-1/ad/check").type("form").send({ text: "كلمني 01009998887 أو 01000000001", _csrf: b.csrf });
  expect(flagged.status).toBe(200);
  expect(flagged.text).toContain('<mark data-warn="phone"');
  expect(flagged.text).toContain("01009998887");
  const clean = await b.agent.post("/app/units/AD-1/ad/check").type("form").send({ text: "كلمني 01000000001 أو 02 2555 6666", _csrf: b.csrf });
  expect(clean.text.trim()).toBe("");
});

test("photos: shaped for the platform and branded with the agency logo; without a logo they still come", async () => {
  const b = await signIn(h, "broker");
  const plain = await b.agent.get(`/app/units/AD-1/ad/photos/${photoId}?fit=portrait&logo=1`).buffer(true).parse((res, cb) => { const c = []; res.on("data", (d) => c.push(d)); res.on("end", () => cb(null, Buffer.concat(c))); });
  expect(plain.status).toBe(200);
  expect(await sharp(plain.body).metadata()).toMatchObject({ width: 1080, height: 1350 });

  const logo = await sharp({ create: { width: 300, height: 150, channels: 4, background: { r: 255, g: 0, b: 0, alpha: 1 } } }).png().toBuffer();
  globalThis.fetch = jest.fn(async () => ({ ok: true, arrayBuffer: async () => logo }));
  await h.query("UPDATE agencies SET logo_url = $2, ad_settings = $3 WHERE id = $1", [h.AGENCY_A, LOGO_URL, JSON.stringify({ logo: { position: "tl", size: "l", opacity: 1 } })]);
  const branded = await b.agent.get(`/app/units/AD-1/ad/photos/${photoId}?fit=square&logo=1`).buffer(true).parse((res, cb) => { const c = []; res.on("data", (d) => c.push(d)); res.on("end", () => cb(null, Buffer.concat(c))); });
  const corner = await sharp(branded.body).extract({ left: 40, top: 40, width: 1, height: 1 }).raw().toBuffer();
  expect(corner[0]).toBeGreaterThan(200); // red logo in the top-left corner
  expect(corner[2]).toBeLessThan(80);
  expect(globalThis.fetch).toHaveBeenCalledWith(LOGO_URL, expect.anything());

  const photoEvents = await events("ad_photo");
  expect(photoEvents.map((e) => e.meta.logo)).toEqual([false, true]);
  expect(photoEvents.every((e) => e.ok && Number.isInteger(e.ms))).toBe(true);
  await h.query("UPDATE agencies SET logo_url = NULL, ad_settings = '{}' WHERE id = $1", [h.AGENCY_A]);
});

test("Send photos to a client offers the logo switch only when the agency has a logo", async () => {
  const b = await signIn(h, "broker");
  expect((await b.agent.get("/app/units/AD-1/share-media")).text).not.toContain("data-photo-logo");
  await h.query("UPDATE agencies SET logo_url = $2 WHERE id = $1", [h.AGENCY_A, LOGO_URL]);
  const r = await b.agent.get("/app/units/AD-1/share-media");
  expect(r.text).toContain("data-photo-logo");
  expect(r.text).toContain(`data-branded="/app/units/AD-1/ad/photos/${photoId}?logo=1&v=`);
  await h.query("UPDATE agencies SET logo_url = NULL WHERE id = $1", [h.AGENCY_A]);
});

test("the unit page links to Prepare ad; other agencies and sold units get the ordinary 404", async () => {
  const b = await signIn(h, "broker");
  expect((await b.agent.get("/app/units/AD-1")).text).toContain("data-prepare-ad");
  const rival = await signIn(h, "rival");
  expect((await rival.agent.get("/app/units/AD-1/ad")).status).toBe(404);
  expect((await rival.agent.get(`/app/units/AD-1/ad/photos/${photoId}?logo=1`)).status).toBe(404);
  await h.insertListing({ code: "AD-SOLD", status: "sold" });
  expect((await b.agent.get("/app/units/AD-SOLD/ad")).status).toBe(404);
});

test("browser usage events: allowlisted names and fields only", async () => {
  const b = await signIn(h, "broker");
  for (const body of [
    { event: "ad_copy", platform: "facebook", lang: "ar", logo: "true", edited: "true", text: "secret text 01112223334" },
    { event: "ad_share", platform: "instagram", photos: "4", result: "shared" },
    { event: "ad_copy", platform: "portal", part: "title" },
    { event: "drop_table", platform: "x" }
  ]) expect((await b.agent.post("/app/usage-events").type("form").send({ ...body, _csrf: b.csrf })).status).toBe(204);
  const [copy, title] = await events("ad_copy");
  expect(copy.meta).toEqual({ platform: "facebook", lang: "ar", logo: true, edited: true });
  expect(title.meta).toEqual({ platform: "portal", part: "title" });
  const [share] = await events("ad_share");
  expect(share.meta).toEqual({ platform: "instagram", photos: 4, result: "shared" });
  expect(await events("drop_table")).toEqual([]);
});
