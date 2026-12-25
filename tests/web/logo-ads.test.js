// tests/web/logo-ads.test.js — The agency logo on ad photos with a real upload (saved as a storage key), and the logo
// shortcut from Prepare ad.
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

const realFetch = globalThis.fetch;
let h;
let photoId;
let owner;
const png = (color, w = 300, hh = 150) => sharp({ create: { width: w, height: hh, channels: 4, background: color } }).png().toBuffer();
const binary = (req) => req.buffer(true).parse((res, cb) => { const c = []; res.on("data", (d) => c.push(d)); res.on("end", () => cb(null, Buffer.concat(c))); });
const pixel = async (body, left, top) => [...(await sharp(body).extract({ left, top, width: 1, height: 1 }).raw().toBuffer())];
const upload = async (file, fields = {}) => {
  let r = owner.agent.post("/app/settings/logo").field("_csrf", owner.csrf);
  for (const [k, v] of Object.entries(fields)) r = r.field(k, v);
  return r.attach("logo", file, { filename: "logo.png", contentType: "image/png" });
};
const photo = (who, qs) => binary(who.agent.get(`/app/units/LOGO-1/ad/photos/${photoId}?${qs}`));

beforeAll(async () => {
  h = await createHarness();
  await h.seedBroker("owner");
  const unit = await h.insertListing({ code: "LOGO-1" });
  // A white photo, so a white logo would vanish on it.
  const white = await sharp({ create: { width: 1200, height: 1200, channels: 3, background: { r: 255, g: 255, b: 255 } } }).jpeg().toBuffer();
  h.Storage.objects.set("logo/one.jpg", white);
  photoId = (await h.query("INSERT INTO listing_images (listing_id, agency_id, position, url) VALUES ($1, $2, 0, $3) RETURNING id", [unit.id, h.AGENCY_A, `${h.Storage.BASE}logo/one.jpg`]))[0].id;
  owner = await signIn(h, "owner");
});
beforeEach(async () => {
  // Storage answers full links only, like the real one: fetching a bare key fails.
  globalThis.fetch = jest.fn(async (url) => {
    const buf = String(url).startsWith(h.Storage.BASE) ? h.Storage.objects.get(String(url).slice(h.Storage.BASE.length)) : null;
    if (!buf) throw new Error("not a link");
    return { ok: true, arrayBuffer: async () => buf };
  });
  Watermark.clearLogos();
  await h.query("UPDATE agencies SET logo_url = NULL, ad_settings = $2 WHERE id = $1", [h.AGENCY_A, JSON.stringify({ logo: { position: "tl", size: "l", opacity: 1 } })]);
});
afterAll(async () => {
  globalThis.fetch = realFetch;
  await closeHarness();
});

test("an uploaded logo (a storage key) shows on the ad photo and the preview, under a versioned address", async () => {
  expect((await upload(await png({ r: 255, g: 0, b: 0, alpha: 1 }))).headers.location).toBe("/app/settings?logo=saved#brand");
  const [{ logo_url: key }] = await h.query("SELECT logo_url FROM agencies WHERE id = $1", [h.AGENCY_A]);
  expect(key).not.toMatch(/^https?:/);

  const b = await signIn(h, "broker");
  const page = await b.agent.get("/app/units/LOGO-1/ad?platform=facebook&logo=1");
  const src = page.text.match(/data-src="([^"]+)"/)[1].replace(/&amp;/g, "&");
  const v = src.match(/&v=(\w+)/)[1];
  const r = await binary(b.agent.get(src));
  const [red, green] = await pixel(r.body, 80, 60);
  expect(red).toBeGreaterThan(200);
  expect(green).toBeLessThan(60);
  expect(r.headers["cache-control"]).toBe("private, max-age=3600");
  expect(r.headers["x-logo"]).toBeUndefined();
  expect((await photo(b, "logo=1")).headers["cache-control"]).toBe("private, no-cache"); // no version: ask again

  const preview = await binary(owner.agent.get("/app/ads/logo-preview?position=tl&size=l&opacity=100"));
  expect((await pixel(preview.body, 80, 60))[1]).toBeLessThan(60);

  // A new size changes the address, so the old photo is not shown again.
  await owner.agent.post("/app/ads/logo").type("form").send({ position: "tl", size: "s", opacity: "100", _csrf: owner.csrf });
  expect((await b.agent.get("/app/units/LOGO-1/ad?platform=facebook&logo=1")).text).not.toContain(`v=${v}`);
});

test("a white logo gets a dark plate, so it shows on a bright photo", async () => {
  // White shape on transparency.
  const logo = await sharp({ create: { width: 300, height: 300, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } })
    .composite([{ input: await png({ r: 255, g: 255, b: 255, alpha: 1 }, 200, 100), left: 50, top: 100 }]).png().toBuffer();
  await upload(logo);
  const r = await photo(owner, "logo=1");
  expect((await pixel(r.body, 45, 126))[0]).toBeLessThan(160); // the plate, left of the white shape
});

test("a logo that cannot be added is said, and that photo is not kept", async () => {
  await h.query("UPDATE agencies SET logo_url = 'gone/logo.png' WHERE id = $1", [h.AGENCY_A]);
  const r = await photo(owner, "logo=1&v=abc");
  expect(r.status).toBe(200);
  expect(r.headers["x-logo"]).toBe("missing");
  expect(r.headers["cache-control"]).toBe("no-store");
  expect((await photo(owner, "fit=square")).headers["x-logo"]).toBeUndefined();
});

test("Prepare ad leads to the logo settings and back: the owner uploads, a manager sets, a broker only switches it", async () => {
  await h.seedBroker("manager");
  const manager = await signIn(h, "manager");
  const broker = await signIn(h, "broker");
  const back = "/app/units/LOGO-1/ad";
  const tabUrl = `/app/ads?tab=logo&back=${encodeURIComponent(back)}`;

  expect((await owner.agent.get(back)).text).toContain(`href="${tabUrl.replace(/&/g, "&amp;")}"`);
  expect((await broker.agent.get(back)).text).not.toContain("data-logo-settings");
  expect((await broker.agent.get(tabUrl)).status).toBe(404);

  const mine = (await owner.agent.get(tabUrl)).text;
  expect(mine).toContain("data-logo-upload");
  expect(mine).toContain("data-back-to-ad");
  const theirs = (await manager.agent.get(tabUrl)).text;
  expect(theirs).not.toContain("data-logo-upload");
  expect(theirs).not.toContain("/app/settings#brand");
  expect(theirs).toContain("صاحب الشركة بس يقدر يرفع اللوجو");
  expect((await manager.agent.post("/app/settings/logo").field("_csrf", manager.csrf).field("from", "ads").attach("logo", await png({ r: 1, g: 1, b: 1, alpha: 1 }), { filename: "l.png", contentType: "image/png" })).status).toBe(403);

  const up = await upload(await png({ r: 255, g: 0, b: 0, alpha: 1 }), { from: "ads", back });
  expect(up.headers.location).toBe(`/app/ads?tab=logo&logo=saved&back=${encodeURIComponent(back)}`);
  const saved = await manager.agent.post("/app/ads/logo").type("form").send({ position: "br", size: "m", opacity: "80", back, _csrf: manager.csrf });
  expect(saved.headers.location).toBe(`/app/ads?tab=logo&saved=1&back=${encodeURIComponent(back)}`);
  expect((await manager.agent.get("/app/ads?tab=logo&back=https://evil.test")).text).not.toContain("data-back-to-ad");

  const code = await WebAuth.issueLoginCode(h.pool, { id: h.BROKERS.owner.id, agency_id: h.AGENCY_A });
  const token = (await request(h.app.app).post("/api/v1/auth/code/verify").send({ phone: h.BROKERS.owner.phone, code })).body.token;
  const settings = await request(h.app.app).get("/api/v1/ads/settings").set({ Authorization: `Bearer ${token}` });
  expect(settings.body).toMatchObject({ canUploadLogo: true, hasLogo: true, logoVersion: expect.any(String) });
});

test("the form's logo pair keeps the logo on, and unticking the last hook stays unticked", async () => {
  await upload(await png({ r: 255, g: 0, b: 0, alpha: 1 }));
  const get = async (qs) => (await owner.agent.get(`/app/units/LOGO-1/ad?platform=facebook&${qs}`)).text;
  expect(await get("lang=en&logo=0&logo=1")).toContain('data-post-logo="1"');
  expect(await get("")).toContain('data-post-logo="1"'); // remembered
  expect(await get("lang=en&logo=0")).toContain('data-post-logo="0"');
});
