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
const { signIn, csrfOf } = require("../harness/web");
const WaIntake = require("../../services/waIntake");
const ReviewList = require("../../services/reviewList");

jest.setTimeout(90000);

let h;
let jpeg;
let seq = 0;
let photoCache = new Map();
/** Distinct 9x8-friendly pattern per seed so dHash treats different fixtures as different photos, and the same seed as a duplicate. */
async function distinctJpeg(seed) {
  if (photoCache.has(seed)) return photoCache.get(seed);
  const w = 36, ht = 32;
  const raw = Buffer.alloc(w * ht * 3);
  for (let y = 0; y < ht; y++) {
    for (let x = 0; x < w; x++) {
      const bit = ((Math.floor(x / 4) + Math.floor(y / 4) * 3) + seed) % 5;
      const v = ((((seed + 1) * 37 + Math.floor(x / 4) * 19 + Math.floor(y / 4) * 53) ^ (bit * 97)) & 255);
      const i = (y * w + x) * 3;
      raw[i] = v; raw[i + 1] = (v + seed * 41) & 255; raw[i + 2] = (v + 128) & 255;
    }
  }
  const buf = await sharp(raw, { raw: { width: w, height: ht, channels: 3 } }).jpeg().toBuffer();
  photoCache.set(seed, buf);
  return buf;
}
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
afterEach(async () => {
  await WaIntake.drain();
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
const photo = (at, { caption, ok = true, buffer } = {}) => {
  const id = `media-${++seq}`;
  if (ok) h.WA.media.set(id, { buffer: buffer || photoCache.get(`auto-${seq}`) || jpeg, mimeType: "image/jpeg" });
  return msg(at, "image", { id, caption });
};
/** Preloads distinct photo buffers for a test so non-duplicate photos have distinct dHashes. */
async function photoAt(at, opts = {}) {
  const seed = opts.seed ?? (seq + 1);
  const buffer = opts.buffer || (opts.ok === false ? undefined : await distinctJpeg(seed));
  return photo(at, { ...opts, buffer });
}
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
  await forward("broker", await photoAt(0), await photoAt(0), await photoAt(1), text(2, "شقة 150م"), await photoAt(3), await photoAt(3), text(4, "فيلا 300م"));
  await process_("broker");
  expect(await listOf("broker")).toEqual([["شقة 150م", 3], ["فيلا 300م", 2]]);
  expect(await notices("broker")).toHaveLength(1);
  expect(h.WA.outbox).toEqual([]);
  // The text is not kept twice, and nothing is left waiting.
  expect(await h.query("SELECT 1 FROM wa_intake WHERE done_at IS NULL OR body <> ''")).toHaveLength(0);
});

test("duplicate photos in the same forward are skipped automatically", async () => {
  const dupBuf = await distinctJpeg(901);
  const otherBuf = await distinctJpeg(902);
  await forward("broker", photo(0, { buffer: dupBuf }), photo(1, { buffer: dupBuf }), photo(2, { buffer: otherBuf }), text(3, "شقة مكررة"));
  await process_("broker");
  expect(await listOf("broker")).toEqual([["شقة مكررة", 2]]);
});

test("the message first, then its photos; a caption; a gap; and more than 15 photos stay together up to 30", async () => {
  await forward("broker", text(0, "الأولى"), await photoAt(1), await photoAt(2), text(3, "التانية"), await photoAt(4, {}), await photoAt(400, { caption: "بكابشن" }), await photoAt(401));
  await process_("broker");
  expect(await listOf("broker")).toEqual([["الأولى", 2], ["التانية", 1], ["بكابشن", 2]]);
  const seventeen = WaIntake.group(Array.from({ length: 17 }, (_, i) => ({ kind: "photo", body: "", sent_at: new Date(T0 * 1000 + i) })));
  expect(seventeen.map((g) => g.photos)).toEqual([17]);
  const thirtyOne = WaIntake.group(Array.from({ length: 31 }, (_, i) => ({ kind: "photo", body: "", sent_at: new Date(T0 * 1000 + i) })));
  expect(thirtyOne.map((g) => g.photos)).toEqual([30, 1]);
});

test("a message that arrives late still joins its photos, and the unit is then complete", async () => {
  await forward("broker", await photoAt(0), await photoAt(1));
  await process_("broker");
  await forward("broker", text(5, "شقة"));
  await process_("broker");
  await forward("broker", await photoAt(8));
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
  await forward("broker", await photoAt(0), bad, text(2, "ناقصة"), text(200, "سليمة"));
  await process_("broker");
  expect(await listOf("broker")).toEqual([["سليمة", 0]]);
  h.WA.media.set(bad.image.id, { buffer: await distinctJpeg(777), mimeType: "image/jpeg" });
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
  expect(n.body).toMatch(/صورة واحدة/);
  expect(n.body).toMatch(/رسالة واحدة/);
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

const unit = (at, n) => text(at, `شقة ${n} للبيع في التجمع 150 متر 3 غرف السعر 5 مليون جنيه`);
test("20 units per forward, over several batches: the rest is left out with its photos, clients are always kept", async () => {
  await forward("broker", ...Array.from({ length: 15 }, (_, i) => unit(i, i + 1)));
  await process_("broker");
  await forward("broker", ...Array.from({ length: 5 }, (_, i) => unit(20 + i, i + 16)), unit(30, 21), photo(31, { ok: false }), text(32, "عميل عايز شقة 01012345678"), unit(33, 22));
  const r = await process_("broker");
  expect(r).toMatchObject({ added: 6, lost: 0 });
  expect(await listOf("broker")).toHaveLength(21);
  // Photos that come later belong to a unit that was left out, not to the one before it.
  await forward("broker", photo(34));
  await process_("broker");
  expect((await listOf("broker")).every(([, photos]) => photos === 0)).toBe(true);
  const [, n] = await notices("broker");
  expect(n.body).toMatch(/2 ما اتضافوش، من أول «شقة 21/);
  expect(n.body).toContain("بعد 10 دقايق");
  expect(n.body).toContain("الوحدات لوحدها");
  // The next forward starts again.
  await forward("broker", unit(1500, 23));
  await process_("broker");
  expect(await listOf("broker")).toHaveLength(22);
});

test("photos of the 20th unit that arrive in the next batch still join it; a manager is sent to WhatsApp import", async () => {
  await forward("admin", ...Array.from({ length: 20 }, (_, i) => unit(i, i + 1)));
  await process_("admin");
  await forward("admin", photo(21));
  await process_("admin");
  await forward("admin", unit(22, 21));
  await process_("admin");
  expect((await listOf("admin")).at(-1)[1]).toBe(1);
  expect((await notices("admin")).at(-1).body).toMatch(/استيراد من واتساب|WhatsApp import/);
});

test("a separator line ends a unit and is not kept, in one batch or across two", async () => {
  await forward("broker", photo(0), text(1, "الأولى"), text(2, "🔻🔻🔻"), photo(3), text(4, "التانية"), text(5, "---"));
  await process_("broker");
  await forward("broker", photo(6), text(7, "التالتة"));
  await process_("broker");
  expect(await listOf("broker")).toEqual([["الأولى", 1], ["التانية", 1], ["التالتة", 1]]);
});

test("tabs count each type; data entry has no Clients tab", async () => {
  await forward("broker", unit(0, 1), text(1, "عميل عايز شقة 01012345678"), text(200, "تمام"));
  await process_("broker");
  const { agent } = await signIn(h, "broker");
  const page = (await agent.get("/app/review?tab=lead").expect(200)).text;
  for (const label of ["الكل (3)", "وحدات (1)", "ليدز (1)", "مش واضح (1)"]) expect(page).toContain(label);
  expect(page.match(/data-review-item/g)).toHaveLength(1);
});

test("the owner's switch: chosen phones, off, everyone, at once; it wins over the server setting; only the owner", async () => {
  setIntake("off");
  process.env.OWNER_BROKER_IDS = h.BROKERS.admin.id;
  resetConfig();
  const { agent } = await signIn(h, "admin");
  const page = (await agent.get("/app/owner?lang=en&tab=more&section=settings")).text;
  expect(page).toContain('id="whatsapp-forwarding"');
  expect(page).toMatch(/name="mode" value="off" checked/);
  const _csrf = csrfOf(page);
  const set = (mode, phones) => agent.post("/app/owner/whatsapp-forwarding").type("form").send({ _csrf, mode, phones });
  const saved = async () => (await h.query("SELECT count(*)::int AS n FROM wa_intake"))[0].n;
  await forward("broker", text(0, "شقة للبيع"));
  expect(await saved()).toBe(0);
  expect((await set("list", "")).status).toBe(422);
  expect((await set("list", "12")).status).toBe(422);
  const pilot = await set("list", `+${h.BROKERS.broker.phone}\n01099999998`);
  expect(pilot.status).toBe(200);
  expect(pilot.text).toContain("+201099999998"); // told: not an active broker
  await forward("broker", text(1, "شقة للبيع"));
  await forward("colleague", text(2, "فيلا للبيع"));
  expect(await saved()).toBe(1);
  await set("off", h.BROKERS.broker.phone);
  process.env.WHATSAPP_INTAKE = "on";
  resetConfig();
  await forward("broker", text(3, "دوبلكس للبيع"));
  expect(await saved()).toBe(1);
  await set("all", "");
  await forward("colleague", text(4, "فيلا للبيع"));
  expect(await saved()).toBe(2);
  delete process.env.OWNER_BROKER_IDS;
  resetConfig();
  expect((await set("off", "")).status).toBe(404);
});

test("any message of symbols alone separates units; words and numbers never do", () => {
  const rows = (...bodies) => bodies.map((body, i) => ({ kind: body === null ? "photo" : "text", body: body || "", sent_at: new Date(T0 * 1000 + i * 1000) }));
  for (const mark of ["*", "-", "🔴", "🔻🔻🔻", "= = ="]) {
    const parts = WaIntake.group(rows("شقة", null, mark, null, "فيلا"));
    expect(parts.filter((p) => !p.divider).map((p) => [p.text, p.photos])).toEqual([["شقة", 1], ["فيلا", 1]]);
    expect(parts.filter((p) => p.divider)).toHaveLength(1);
  }
  expect(WaIntake.group(rows("شقة 3 غرف", "01000000009")).some((p) => p.divider)).toBe(false);
});
