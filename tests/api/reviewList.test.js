// tests/api/reviewList.test.js — The review list: keep a share, join close shares, split, merge, remove and undo, save as a unit or a lead, private to its broker; the web page.
"use strict";

jest.mock("../../lib/whatsapp", () => require("../harness/fake-whatsapp"));
jest.mock("../../lib/ai", () => require("../harness/fake-ai"));
jest.mock("../../lib/supabase", () => require("../harness/fake-supabase"));

const request = require("supertest");
const { createHarness, closeHarness } = require("../harness/app");
const { signIn } = require("../harness/web");
const Fake = require("../harness/fake-supabase");
const WebAuth = require("../../lib/webAuth");
const ReviewList = require("../../services/reviewList");
const Uploads = require("../../lib/unitUploads");

jest.setTimeout(90000);

const FIELDS = { listing_type: "sale", market: "resale", property_type: "apartment", compound: "Hyde Park", price_value: "9 مليون", area_value: "150", bedrooms: "3", bathrooms: "2", finishing: "fully_finished", force: "1", owner_name: "Mr Owner", owner_phone: "01012345678" };
const MIN = 60 * 1000;

let h;
let tokens;
beforeEach(async () => {
  h = await createHarness();
  tokens = {};
});
afterAll(() => closeHarness());

async function token(who) {
  if (tokens[who]) return tokens[who];
  const b = h.BROKERS[who];
  const code = await WebAuth.issueLoginCode(h.pool, { id: b.id, agency_id: b.agency_id });
  tokens[who] = (await request(h.app.app).post("/api/v1/auth/code/verify").send({ phone: b.phone, code })).body.token;
  return tokens[who];
}
const call = async (who, method, path, body) => {
  const r = request(h.app.app)[method](`/api/v1${path}`).set("Authorization", `Bearer ${await token(who)}`);
  return body ? r.send(body) : r;
};
async function photos(who, count) {
  const { uploads } = (await call(who, "post", "/units/photo-upload", { count })).body;
  for (const u of uploads) Fake.objects.set((await h.query("SELECT path FROM unit_photo_uploads WHERE key = $1", [u.key]))[0].path, Buffer.from("jpeg-bytes"));
  return uploads.map((u) => u.key);
}
const items = async (who = "broker") => (await call(who, "get", "/review-list")).body.items;
const keysOf = (item) => item.photos.map((p) => p.key);
const later = (ms) => new Date(Date.now() + ms);

test("a share is kept once; photos then their message join; a second message starts a new item", async () => {
  const keys = await photos("broker", 3);
  const first = await call("broker", "post", "/review-list", { photo_keys: keys, share_key: "share-0001" });
  expect(first.status).toBe(201);
  expect((await call("broker", "post", "/review-list", { photo_keys: keys, share_key: "share-0001" })).body).toMatchObject({ id: first.body.id, repeat: true });
  expect((await call("broker", "post", "/review-list", { text: "شقة 150م" })).body).toMatchObject({ id: first.body.id, joined: true });
  expect((await call("broker", "post", "/review-list", { text: "فيلا 300م" })).body.joined).toBe(false);
  const list = await items();
  expect(list.map((i) => i.text)).toEqual(["فيلا 300م", "شقة 150م"]);
  expect(keysOf(list[1])).toEqual(keys);
});

test("later shares stay apart; more than 15 photos stay in one item and can merge up to 30", async () => {
  const broker = h.BROKERS.broker;
  const a = await ReviewList.add(h.pool, broker, { text: "one" });
  expect((await ReviewList.add(h.pool, broker, { keys: await photos("broker", 10), now: later(3 * MIN) })).id).not.toBe(a.id);
  const more = await ReviewList.add(h.pool, broker, { keys: await photos("broker", 8), now: later(3 * MIN) });
  expect(more.joined).toBe(true);
  expect((await items()).find((i) => i.id === more.id).photos).toHaveLength(18);
  const extra = await ReviewList.add(h.pool, broker, { keys: await photos("broker", 12), now: later(6 * MIN) });
  expect((await call("broker", "post", `/review-list/${extra.id}/move`, { all: true, to: more.id })).status).toBe(200);
  expect((await items()).find((i) => i.id === more.id).photos).toHaveLength(30);
  const overflow = await ReviewList.add(h.pool, broker, { keys: await photos("broker", 1), now: later(6 * MIN) });
  expect(overflow.joined).toBe(false);
  expect((await call("broker", "post", `/review-list/${overflow.id}/move`, { all: true, to: more.id })).body.error).toBe("too_many_photos");
});

test("ten photos shared one by one at the same moment make one item with all ten", async () => {
  const keys = await photos("broker", 10);
  await Promise.all(keys.map((k) => ReviewList.add(h.pool, h.BROKERS.broker, { keys: [k] })));
  const list = await items();
  expect(list).toHaveLength(1);
  expect(keysOf(list[0]).sort()).toEqual([...keys].sort());
});

test("nobody else sees or touches an item, not even a manager, and a stranger's photo is refused", async () => {
  const keys = await photos("broker", 1);
  const { id } = (await call("broker", "post", "/review-list", { text: "سر", photo_keys: keys })).body;
  for (const who of ["admin", "colleague"]) {
    expect(await items(who)).toEqual([]);
    for (const act of ["move", "remove", "restore"]) expect((await call(who, "post", `/review-list/${id}/${act}`, { all: true })).status).toBe(404);
    expect((await call(who, "post", `/review-list/${id}/done`)).body.ok).toBe(false);
    expect((await call(who, "post", "/review-list", { photo_keys: keys })).status).toBe(422);
  }
  expect(await items()).toHaveLength(1);
});

test("split, merge, remove and undo; an unknown id or an empty share is refused", async () => {
  const keys = await photos("broker", 3);
  const { id } = (await call("broker", "post", "/review-list", { text: "شقتين", photo_keys: keys })).body;
  const split = await call("broker", "post", `/review-list/${id}/move`, { photo_keys: [keys[2]] });
  expect(split.status).toBe(200);
  let list = await items();
  expect(keysOf(list.find((i) => i.id === id))).toEqual(keys.slice(0, 2));
  expect(keysOf(list.find((i) => i.id === split.body.id))).toEqual([keys[2]]);
  expect((await call("broker", "post", `/review-list/${split.body.id}/move`, { all: true, to: id })).status).toBe(200);
  list = await items();
  expect(list).toHaveLength(1);
  expect(keysOf(list[0])).toEqual(keys);
  expect((await call("broker", "post", `/review-list/${id}/remove`)).status).toBe(200);
  expect(await items()).toEqual([]);
  expect((await call("broker", "post", `/review-list/${id}/restore`)).status).toBe(200);
  expect(await items()).toHaveLength(1);
  expect((await call("broker", "post", "/review-list/nope/remove")).status).toBe(404);
  expect((await call("broker", "post", "/review-list", {})).body.error).toBe("nothing_to_keep");
});

test("held photos outlive the 24-hour clean-up; a forgotten item goes after 30 days and its photos with it", async () => {
  const [held, loose] = await photos("broker", 2);
  await call("broker", "post", "/review-list", { photo_keys: [held] });
  await h.query("UPDATE unit_photo_uploads SET created_at = now() - interval '2 days'");
  const left = async () => (await h.query("SELECT key FROM unit_photo_uploads")).map((r) => r.key);
  await Uploads.purgeOld(h.pool, {});
  expect(await left()).toEqual([held]);
  expect(await left()).not.toContain(loose);
  await ReviewList.purgeOld(h.pool, { now: later(29 * 24 * 60 * MIN) });
  expect(await items()).toHaveLength(1);
  await ReviewList.purgeOld(h.pool, { now: later(31 * 24 * 60 * MIN) });
  await Uploads.purgeOld(h.pool, {});
  expect(await items()).toEqual([]);
  expect(await left()).toEqual([]);
});

test("the app saves an item as a lead and it leaves the list", async () => {
  const { id } = (await call("broker", "post", "/review-list", { text: "أحمد 01012345679 عايز شقة" })).body;
  const r = await call("broker", "post", "/leads", { name: "أحمد", phone1: "01012345679", kind: "buyer", lawfulBasis: "client_request", reviewItem: id });
  expect(r.status).toBeLessThan(300);
  expect(await items()).toEqual([]);
});

test("the website page: the item opens in the unit form with its text and photos, and saving takes it off the list", async () => {
  const { agent, csrf } = await signIn(h, "broker");
  expect((await agent.get("/app/review")).text).toContain("data-empty");
  const keys = await photos("broker", 2);
  const { id } = (await call("broker", "post", "/review-list", { text: "شقة <b>150م</b>", photo_keys: keys })).body;
  const page = (await agent.get("/app/review")).text;
  expect(page).toContain(`data-review-item="${id}"`);
  expect(page).not.toContain("<b>150م</b>");
  const form = (await agent.get(`/app/units/new?review=${id}`)).text;
  expect(form).toContain(`name="review_item" value="${id}"`);
  expect(form).toContain(`data-photo-start="${keys.join(" ")}"`);
  let post = agent.post("/app/units/new").field("_csrf", csrf).field("review_item", id);
  for (const [k, v] of Object.entries(FIELDS)) post = post.field(k, v);
  for (const k of keys) post = post.field("photo_keys", k);
  const saved = await post;
  expect(saved.status).toBe(303);
  expect(await items()).toEqual([]);
  expect((await h.query("SELECT saved_as, saved_ref FROM review_items WHERE id = $1", [id]))[0]).toMatchObject({ saved_as: "unit" });
  expect((await agent.get(`/app/units/new?review=${id}`)).headers.location).toContain("/app/review?error=not_found");
});

test("the website page: split, merge, remove and undo, and the lead form", async () => {
  const { agent, csrf } = await signIn(h, "broker");
  const keys = await photos("broker", 2);
  const { id } = (await call("broker", "post", "/review-list", { text: "عميل 01012345679", photo_keys: keys })).body;
  const post = (path, body = {}) => agent.post(path).type("form").send({ _csrf: csrf, ...body });
  await post(`/app/review/${id}/move`, { photo_keys: keys[0], to: "" });
  const other = (await items()).find((i) => i.id !== id);
  expect(keysOf(other)).toEqual([keys[0]]);
  await post(`/app/review/${other.id}/move`, { all: "1", to: id });
  expect(await items()).toHaveLength(1);
  const gone = await post(`/app/review/${id}/remove`);
  expect((await agent.get(gone.headers.location)).text).toContain(`/app/review/${id}/restore`);
  await post(`/app/review/${id}/restore`);
  expect((await agent.get(`/app/leads/new?review=${id}`)).text).toContain(`name="review_item" value="${id}"`);
});
