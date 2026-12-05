// tests/web/photo-order.test.js — P3: a broker drags a unit's photos into their own order on the web edit form (the
// first is the cover). No AI ever orders photos.
"use strict";

jest.mock("../../lib/whatsapp", () => require("../harness/fake-whatsapp"));
jest.mock("../../lib/ai", () => require("../harness/fake-ai"));
jest.mock("../../lib/supabase", () => require("../harness/fake-supabase"));

const AI = require("../../lib/ai");
const { createHarness, closeHarness } = require("../harness/app");
const { signIn } = require("../harness/web");

jest.setTimeout(60000);

let h;
beforeEach(async () => {
  h = await createHarness();
  AI.reset();
  AI.respond(() => new Error("no AI expected"));
});
afterAll(closeHarness);

async function unitWithPhotos(n) {
  const l = await h.insertListing({ code: "PO-1", compound: "Hyde Park", property_type: "apartment", listing_type: "sale", bedrooms: 3, area_value: 150, price_value: 9e6 });
  for (let i = 0; i < n; i++) {
    await h.query("INSERT INTO listing_images (listing_id, agency_id, position, url, role) VALUES ($1, $2, $3, $4, NULL)", [l.id, l.agency_id, i, `https://img.test/${i}.jpg`]);
  }
  return l;
}
const urls = async (l) => (await h.query("SELECT url FROM listing_images WHERE listing_id = $1 ORDER BY position", [l.id])).map((r) => r.url.replace("https://img.test/", ""));
const ids = async (l) => (await h.query("SELECT id FROM listing_images WHERE listing_id = $1 ORDER BY position", [l.id])).map((r) => r.id);

function post(agent, url, csrf, fields) {
  let r = agent.post(url).field("_csrf", csrf);
  for (const [k, v] of Object.entries(fields)) for (const one of [].concat(v)) r = r.field(k, String(one));
  return r;
}
const FIELDS = { listing_type: "sale", market: "resale", property_type: "apartment", compound: "Hyde Park", price_value: "9 مليون", area_value: "150", bedrooms: "3", owner_name: "Mr Owner", owner_phone: "01012345678" };

test("the edit form saves the dragged order; no AI is called", async () => {
  const l = await unitWithPhotos(3);
  const [a, b, c] = await ids(l);
  const { agent, csrf } = await signIn(h, "admin");
  const page = await agent.get("/app/units/PO-1/edit");
  expect(page.text).toContain("data-sortable");
  const version = page.text.match(/name="version" value="(\d+)"/)[1];

  // Saving without moving anything keeps the order and leaves AI ordering on.
  expect((await post(agent, "/app/units/PO-1/edit", csrf, { ...FIELDS, version, photo_order: [a, b, c] })).status).toBe(303);
  expect((await h.query("SELECT details FROM listings WHERE id = $1", [l.id]))[0].details.photo_order).toBeUndefined();

  const v2 = (await agent.get("/app/units/PO-1/edit")).text.match(/name="version" value="(\d+)"/)[1];
  expect((await post(agent, "/app/units/PO-1/edit", csrf, { ...FIELDS, version: v2, photo_order: [c, a, b], remove_photo: b })).status).toBe(303);
  expect(await urls(l)).toEqual(["2.jpg", "0.jpg"]);
  const row = (await h.query("SELECT hero_position, details FROM listings WHERE id = $1", [l.id]))[0];
  expect(row).toMatchObject({ hero_position: 0, details: expect.objectContaining({ photo_order: "manual" }) });

  expect(AI.calls).toHaveLength(0);
});

test("managers and brokers cannot open or save the AI features page", async () => {
  const { agent, csrf } = await signIn(h, "admin");
  expect((await agent.get("/app/usage/ai")).status).toBe(403);
  expect((await agent.post("/app/usage/ai").type("form").send({ _csrf: csrf })).status).toBe(403);
});

test("My units shows a small cover photo on each unit card, with the full photo as the fallback", async () => {
  const l = await unitWithPhotos(2);
  await h.query("UPDATE listing_images SET url = 'listings/a/web/0.jpg' WHERE listing_id = $1 AND position = 0", [l.id]);
  const { agent } = await signIn(h, "admin");
  const page = await agent.get("/app/units");
  expect(page.text).toContain('class="uc-thumb"');
  expect(page.text).toMatch(/src="[^"]*thumbs\/listings\/a\/web\/0\.jpg"/);
  expect(page.text).toMatch(/data-full="[^"]*\/listings\/a\/web\/0\.jpg"/);
});
