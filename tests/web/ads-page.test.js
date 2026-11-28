// tests/web/ads-page.test.js — The agency's Ads page (/app/ads, docs/plans/ad-studio.md §2.2): who may open and edit it, our own
// compound text (saved with warnings, never blocked; back to the WehdatHub version; "WehdatHub updated"), the ad style and the
// logo place, and that Prepare ad uses all of it.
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
let place;
const realFetch = globalThis.fetch;
const adText = (r) => r.text.match(/<textarea name="text"[^>]*>([\s\S]*?)<\/textarea>/)[1];

beforeAll(async () => {
  h = await createHarness();
  place = (await h.query("SELECT t.place_id, p.name_en FROM compound_ad_texts t JOIN map_places p ON p.id = t.place_id WHERE lower(p.name_en) = 'eastown'"))[0];
  await h.insertListing({ code: "ADS-1", compound: "إيستاون", place_id: place.place_id });
});
afterEach(() => {
  globalThis.fetch = realFetch;
  Watermark.clearLogos();
});
afterAll(closeHarness);

test("brokers get the ordinary 404; a team lead reads without forms; a manager edits", async () => {
  const broker = await signIn(h, "broker");
  expect((await broker.agent.get("/app/ads")).status).toBe(404);
  expect((await broker.agent.get(`/app/ads/compounds/${place.place_id}`)).status).toBe(404);
  expect((await broker.agent.get("/app/units/ADS-1/ad")).text).not.toContain("data-edit-ad-settings");

  await h.query("UPDATE brokers SET role = 'team_lead' WHERE id = $1", [h.BROKERS.colleague.id]);
  const lead = await signIn(h, "colleague");
  const style = await lead.agent.get("/app/ads?tab=style");
  expect(style.status).toBe(200);
  expect(style.text).toContain("data-read-only");
  expect((await lead.agent.post("/app/ads/style").type("form").send({ intro_ar: "x", _csrf: lead.csrf })).status).toBe(404);
  expect((await lead.agent.get(`/app/ads/compounds/${place.place_id}`)).text).not.toContain("data-own-form");
  await h.query("UPDATE brokers SET role = 'broker' WHERE id = $1", [h.BROKERS.colleague.id]);

  const admin = await signIn(h, "admin");
  const list = await admin.agent.get("/app/ads");
  expect(list.status).toBe(200);
  expect(list.text).toContain(`/app/ads/compounds/${place.place_id}`); // our unit's compound, under "Our units"
  expect(list.text).toContain('data-status="library"');
  expect((await admin.agent.get("/app/units/ADS-1/ad")).text).toContain("data-edit-ad-settings");
});

test("our compound text: saved with warnings (never blocked), used by Prepare ad, flagged when WehdatHub updates, reset", async () => {
  const admin = await signIn(h, "admin");
  const tooLong = await admin.agent.post(`/app/ads/compounds/${place.place_id}`).type("form").send({ short_ar: "ا".repeat(700), _csrf: admin.csrf });
  expect(tooLong.status).toBe(400);
  expect(tooLong.text).toContain("ا".repeat(700)); // the input is kept

  const copy = await admin.agent.get(`/app/ads/compounds/${place.place_id}?copy=1`);
  expect(copy.text).toContain("data-own-form");

  const saved = await admin.agent.post(`/app/ads/compounds/${place.place_id}`).type("form")
    .send({ short_ar: "نسختنا لإيستاون، كلمنا 01009998887", short_en: "Our Eastown text.", hashtags: "#Eastown #عرضنا", _csrf: admin.csrf });
  expect(saved.status).toBe(303);
  const after = await admin.agent.get(saved.headers.location);
  expect(after.text).toContain('<mark data-warn="phone"'); // a warning, the text still saved
  expect(after.text).toContain("data-reset-own");
  const row = (await h.query("SELECT review FROM agency_compound_ad_texts WHERE agency_id = $1 AND place_id = $2", [h.AGENCY_A, place.place_id]))[0];
  expect(row.review).toBe("pending"); // waits in the platform owner's queue

  expect(adText(await admin.agent.get("/app/units/ADS-1/ad?platform=facebook&lang=ar&price=show&contact=me&logo=0"))).toContain("نسختنا لإيستاون");
  expect((await admin.agent.get("/app/ads?filter=custom")).text).toContain('data-status="ours"');

  await h.query("UPDATE compound_ad_texts SET version = version + 1 WHERE place_id = $1", [place.place_id]);
  expect((await admin.agent.get(`/app/ads/compounds/${place.place_id}`)).text).toContain("data-library-updated");
  expect((await admin.agent.get("/app/ads?filter=custom")).text).toContain('data-status="updated"');

  const reset = await admin.agent.post(`/app/ads/compounds/${place.place_id}/reset`).type("form").send({ _csrf: admin.csrf });
  expect(reset.status).toBe(303);
  expect(await h.query("SELECT 1 FROM agency_compound_ad_texts WHERE agency_id = $1", [h.AGENCY_A])).toEqual([]);
  expect(adText(await admin.agent.get("/app/units/ADS-1/ad?platform=facebook&lang=ar&price=show&contact=me&logo=0"))).not.toContain("نسختنا");
});

test("ad style: block order and on/off (the unit's facts stay on), intro and hashtags reach Prepare ad", async () => {
  const admin = await signIn(h, "admin");
  const r = await admin.agent.post("/app/ads/style").type("form").send({
    on_intro: "1", pos_intro: "1", pos_unit: "2", on_contact: "1", pos_contact: "3", on_hook: "", on_price: "", pos_price: "4",
    intro_ar: "عرض الأسبوع من نايل", hashtags: "#نايل_هومز", _csrf: admin.csrf
  });
  expect(r.status).toBe(303);
  const settings = (await h.query("SELECT ad_settings FROM agencies WHERE id = $1", [h.AGENCY_A]))[0].ad_settings;
  expect(settings.blocks).toEqual(["intro", "unit", "contact"]);
  expect(settings.hashtags).toEqual(["#نايل_هومز"]);

  const text = adText(await admin.agent.get("/app/units/ADS-1/ad?platform=facebook&lang=ar&price=show&contact=me&logo=0"));
  expect(text.startsWith("عرض الأسبوع من نايل")).toBe(true);
  expect(text).not.toContain("💰");
  // Facebook keeps 3 hashtags (the compound's come first); Instagram has room for the agency's.
  expect(adText(await admin.agent.get("/app/units/ADS-1/ad?platform=instagram&lang=ar&price=show&contact=me&logo=0"))).toContain("#نايل_هومز");

  const tooLong = await admin.agent.post("/app/ads/style").type("form").send({ on_intro: "1", bio_ar: "x".repeat(200), _csrf: admin.csrf });
  expect(tooLong.status).toBe(400);
  await h.query("UPDATE agencies SET ad_settings = '{}' WHERE id = $1", [h.AGENCY_A]);
});

test("logo: place, size and opacity saved; the sample photo needs a logo", async () => {
  const admin = await signIn(h, "admin");
  const tab = await admin.agent.get("/app/ads?tab=logo");
  expect(tab.text).toContain("data-ads-no-logo");
  expect((await admin.agent.get("/app/ads/logo-preview?position=tl")).status).toBe(404);

  expect((await admin.agent.post("/app/ads/logo").type("form").send({ position: "tl", size: "l", opacity: "50", _csrf: admin.csrf })).status).toBe(303);
  const settings = (await h.query("SELECT ad_settings FROM agencies WHERE id = $1", [h.AGENCY_A]))[0].ad_settings;
  expect(settings.logo).toEqual({ position: "tl", size: "l", opacity: 0.5 });

  const logo = await sharp({ create: { width: 300, height: 150, channels: 4, background: { r: 255, g: 0, b: 0, alpha: 1 } } }).png().toBuffer();
  globalThis.fetch = jest.fn(async () => ({ ok: true, arrayBuffer: async () => logo }));
  await h.query("UPDATE agencies SET logo_url = 'https://logo.test/a.png' WHERE id = $1", [h.AGENCY_A]);
  const preview = await admin.agent.get("/app/ads/logo-preview?position=tl&size=l&opacity=100").buffer(true)
    .parse((res, cb) => { const c = []; res.on("data", (d) => c.push(d)); res.on("end", () => cb(null, Buffer.concat(c))); });
  expect(preview.status).toBe(200);
  const corner = await sharp(preview.body).extract({ left: 40, top: 40, width: 1, height: 1 }).raw().toBuffer();
  expect(corner[0]).toBeGreaterThan(200);
  expect((await admin.agent.get("/app/ads?tab=logo")).text).toContain("data-logo-preview");
  await h.query("UPDATE agencies SET logo_url = NULL, ad_settings = '{}' WHERE id = $1", [h.AGENCY_A]);
});
