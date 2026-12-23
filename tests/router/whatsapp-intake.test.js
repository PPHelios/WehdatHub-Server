// tests/router/whatsapp-intake.test.js — The forwarding number: off by default; when open, a broker's forwarded texts and photos land in
// their own review list, grouped as sent, once each, with one app notification and no WhatsApp reply.
"use strict";

jest.mock("../../lib/whatsapp", () => require("../harness/fake-whatsapp"));
jest.mock("../../lib/ai", () => require("../harness/fake-ai"));
jest.mock("../../lib/supabase", () => require("../harness/fake-supabase"));

const crypto = require("crypto");
const request = require("supertest");
const sharp = require("sharp");

const SECRET = "test-app-secret";
process.env.WHATSAPP_APP_SECRET = SECRET;
process.env.WHATSAPP_VERIFY_TOKEN = "verify-me";

const { resetConfig } = require("../../config");
const { createHarness, closeHarness } = require("../harness/app");
const { signIn } = require("../harness/web");
const WaIntake = require("../../services/waIntake");
const ReviewList = require("../../services/reviewList");

jest.setTimeout(90000);

let h;
let jpeg;
let seq = 0;
const ENV = { WHATSAPP_INTAKE: "on", WHATSAPP_OWNER_ONLY: "true", WHATSAPP_BUSINESS_PHONE: "201099990000" };
const before = {};
const setIntake = (v) => {
  process.env.WHATSAPP_INTAKE = v;
  resetConfig();
};
beforeAll(async () => {
  jpeg = await sharp({ create: { width: 40, height: 30, channels: 3, background: "#888" } }).jpeg().toBuffer();
});
beforeEach(async () => {
  for (const [k, v] of Object.entries(ENV)) {
    before[k] = process.env[k];
    process.env[k] = v;
  }
  resetConfig();
  h = await createHarness();
});
afterEach(() => {
  for (const k of Object.keys(ENV)) {
    if (before[k] === undefined) delete process.env[k];
    else process.env[k] = before[k];
  }
  resetConfig();
});
afterAll(closeHarness);

const T0 = Math.floor(Date.now() / 1000) - 3600;
const msg = (at, type, content) => ({ id: `wamid.f.${++seq}`, timestamp: String(T0 + at), type, [type]: content });
const text = (at, body) => msg(at, "text", { body });
const photo = (at, { caption, ok = true } = {}) => {
  const id = `media-${++seq}`;
  if (ok) h.WA.media.set(id, { buffer: jpeg, mimeType: "image/jpeg" });
  return msg(at, "image", { id, caption });
};
/** Meta's webhook, signed, one message per call. */
async function forward(who, ...messages) {
  const from = h.BROKERS[who]?.phone || who;
  let status;
  for (const m of messages) {
    const raw = JSON.stringify({ entry: [{ changes: [{ value: { messages: [{ from, ...m }] } }] }] });
    const sig = "sha256=" + crypto.createHmac("sha256", SECRET).update(raw).digest("hex");
    status = (await request(h.app.app).post("/webhook").set("Content-Type", "application/json").set("X-Hub-Signature-256", sig).send(raw)).status;
  }
  return status;
}
const idOf = async (who) => (await h.query("SELECT id, agency_id FROM brokers WHERE phone_normalized = $1", [h.BROKERS[who].phone]))[0];
const process_ = async (who) => WaIntake.run(h.pool, (await idOf(who)).id);
/** The broker's list, oldest first, as [text, number of photos]. */
const listOf = async (who) => {
  const items = await ReviewList.list(h.pool, await idOf(who));
  return items.reverse().map((i) => [i.text, i.photos.length]);
};
const notices = async (who) => h.query("SELECT * FROM notifications WHERE broker_id = $1 AND url = '/app/review' ORDER BY created_at", [(await idOf(who)).id]);

test("off unless switched on: nothing is saved, for anyone", async () => {
  for (const v of ["", "off", "false"]) {
    setIntake(v);
    expect(await forward("broker", text(0, "شقة 150م"))).toBe(200);
  }
  expect(await h.query("SELECT 1 FROM wa_intake")).toHaveLength(0);
});

test("two units forwarded in one go become two items, photos in order, one notification, no WhatsApp reply", async () => {
  await forward("broker", photo(0), photo(0), photo(1), text(2, "شقة 150م"), photo(3), photo(3), text(4, "فيلا 300م"));
  await process_("broker");
  expect(await listOf("broker")).toEqual([["شقة 150م", 3], ["فيلا 300م", 2]]);
  expect(await notices("broker")).toHaveLength(1);
  expect(h.WA.outbox).toEqual([]);
  // The text is not kept twice, and nothing is left waiting.
  expect(await h.query("SELECT 1 FROM wa_intake WHERE done_at IS NULL OR body <> ''")).toHaveLength(0);
});

test("the message first, then its photos; a caption; a gap; and more than 15 photos", async () => {
  await forward("broker", text(0, "الأولى"), photo(1), photo(2), text(3, "التانية"), photo(4, {}), photo(400, { caption: "بكابشن" }), photo(401));
  await process_("broker");
  expect(await listOf("broker")).toEqual([["الأولى", 2], ["التانية", 1], ["بكابشن", 2]]);
  const many = WaIntake.group(Array.from({ length: 17 }, (_, i) => ({ kind: "photo", body: "", sent_at: new Date(T0 * 1000 + i) })));
  expect(many.map((g) => g.photos)).toEqual([15, 2]);
});

test("a message that arrives late still joins its photos, and the unit is then complete", async () => {
  await forward("broker", photo(0), photo(1));
  await process_("broker");
  await forward("broker", text(5, "شقة"));
  await process_("broker");
  await forward("broker", photo(8));
  await process_("broker");
  expect(await listOf("broker")).toEqual([["شقة", 2], ["", 1]]);
});

test("each broker sees only their own, whatever arrives at the same time", async () => {
  await forward("broker", photo(0));
  await forward("admin", text(0, "بتاعة المدير"));
  await forward("broker", text(1, "بتاعة البروكر"));
  await Promise.all([process_("broker"), process_("admin")]);
  expect(await listOf("broker")).toEqual([["بتاعة البروكر", 1]]);
  expect(await listOf("admin")).toEqual([["بتاعة المدير", 0]]);
});

test("a number we do not know, a switched-off broker, and sign-in or help words leave no trace", async () => {
  await forward("201234567890", text(0, "شقة"));
  await forward("broker", text(0, "login"), text(0, "مساعدة"), text(0, "VERIFY su_abcdefghijklmnopqrstuvwxyz012345"));
  await h.query("UPDATE brokers SET is_active = false WHERE phone_normalized = $1", [h.BROKERS.broker.phone]);
  await forward("broker", text(0, "شقة"));
  expect(await h.query("SELECT body FROM wa_intake")).toEqual([]);
});

test("a pilot list opens it for those numbers only, and only they see the number", async () => {
  setIntake(`0${h.BROKERS.broker.phone.slice(2)}`);
  await forward("broker", text(0, "شقة"));
  await forward("admin", text(0, "شقة"));
  expect(await h.query("SELECT 1 FROM wa_intake")).toHaveLength(1);
  const page = async (who) => (await (await signIn(h, who)).agent.get("/app/review").expect(200)).text;
  expect(await page("broker")).toContain("+201099990000");
  expect(await page("admin")).not.toContain("+201099990000");
});

test("Meta sending the same message again, before or after it was added, adds nothing", async () => {
  const m = text(0, "شقة");
  await forward("broker", m, m);
  await process_("broker");
  await forward("broker", m);
  await process_("broker");
  expect(await listOf("broker")).toEqual([["شقة", 0]]);
});

test("a photo that fails holds its unit back, not the others; it is added once the photo arrives", async () => {
  const bad = photo(1, { ok: false });
  await forward("broker", photo(0), bad, text(2, "ناقصة"), text(200, "سليمة"));
  await process_("broker");
  expect(await listOf("broker")).toEqual([["سليمة", 0]]);
  h.WA.media.set(bad.image.id, { buffer: jpeg, mimeType: "image/jpeg" });
  await h.query("UPDATE wa_intake SET next_try_at = now() - interval '1 second', received_at = received_at - interval '5 minutes' WHERE done_at IS NULL");
  await WaIntake.sweep(h.pool);
  expect(await listOf("broker")).toEqual([["ناقصة", 2], ["سليمة", 0]]);
  expect(await h.query("SELECT 1 FROM unit_photo_uploads")).toHaveLength(2); // the first photo was not fetched twice
  expect(await notices("broker")).toHaveLength(2);
});

test("a photo that never arrives is given up on, and the broker is told; so is a voice note", async () => {
  await forward("broker", photo(0, { ok: false }), text(1, "شقة"), msg(2, "audio", { id: "a1" }), msg(2, "reaction", { emoji: "👍" }));
  await h.query("UPDATE wa_intake SET attempts = 3 WHERE kind = 'photo'");
  await process_("broker");
  expect(await listOf("broker")).toEqual([["شقة", 0]]);
  const [n] = await notices("broker");
  expect(n.body).toMatch(/1 صور/);
  expect(n.body).toMatch(/1 رسايل/);
});

test("after a restart in the middle, the minute job finishes the work, once", async () => {
  await forward("broker", photo(0), text(1, "شقة"));
  await h.query("UPDATE wa_intake SET claimed_at = now() - interval '6 minutes', received_at = now() - interval '6 minutes'");
  await Promise.all([WaIntake.sweep(h.pool), WaIntake.sweep(h.pool)]);
  expect(await listOf("broker")).toEqual([["شقة", 1]]);
});

test("when a message cannot be saved, Meta is asked to send it again", async () => {
  await h.query("ALTER TABLE wa_intake RENAME TO wa_intake_gone");
  try {
    expect(await forward("broker", text(0, "شقة"))).toBe(500);
  } finally {
    await h.query("ALTER TABLE wa_intake_gone RENAME TO wa_intake");
  }
});

test("finished rows are forgotten after 8 days", async () => {
  await forward("broker", text(0, "شقة"));
  await process_("broker");
  expect(await WaIntake.purgeOld(h.pool)).toEqual({ waIntakePurged: 0 });
  expect(await WaIntake.purgeOld(h.pool, { now: new Date(Date.now() + 9 * 24 * 3600 * 1000) })).toEqual({ waIntakePurged: 1 });
});
