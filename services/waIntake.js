// services/waIntake.js — The WhatsApp forwarding number: what a registered broker forwards to it lands in their review list.
// Off unless WHATSAPP_INTAKE says so (config.js). Each message is saved (wa_intake) before Meta gets its answer; a few seconds after
// the broker's last one the batch is put in order, grouped and added to the review list, with one notification and no WhatsApp reply.
// A number that is not an active broker's leaves no trace. Nothing is read by AI and nothing becomes a unit or lead here.
"use strict";

const crypto = require("crypto");
const { getConfig } = require("../config");
const WA = require("../lib/whatsapp");
const WaOwnerOnly = require("../lib/waOwnerOnly");
const Supabase = require("../lib/supabase");
const Images = require("../lib/images");
const Notifications = require("../lib/notifications");
const ReviewList = require("./reviewList");
const Phone = require("../domain/phone");

const MINUTE = 60 * 1000;
const QUIET_MS = 8 * 1000; // no new message for this long: the batch is complete
const MAX_WAIT_MS = 60 * 1000; // a broker who keeps forwarding still sees the first ones
const STUCK_MS = 5 * MINUTE; // taken by a run that died (a restart)
const MAX_TRIES = 4;
const PER_DAY = 2000; // messages a day per broker, far above real use
const BATCH = 300;
const PHOTO_LANES = 4; // photos at the same time, for all brokers together (load test of 2026-12-23)
const KEEP_DAYS = 8; // Meta repeats a message for up to 7 days
const UNREADABLE = ["audio", "video", "document", "contacts", "location"]; // counted in the notification; the rest (reactions, stickers) is ignored

/** Whether the number is open for this phone: "on" for every broker, or a list of phones for a pilot. */
function openFor(phone) {
  const { enabled, intake } = getConfig().whatsapp;
  if (!enabled || !intake) return false;
  return intake === "all" || intake.includes(phone);
}

/** The number to forward to, shown to brokers it is open for; null otherwise. */
function numberFor(broker) {
  const number = Phone.normalizePhone(process.env.WHATSAPP_BUSINESS_PHONE || "");
  return number && openFor(broker.phone_normalized || Phone.normalizePhone(broker.phone_number)) ? `+${number}` : null;
}

/** What to keep of a message: { kind, body, mediaId }, or null when it is a command or nothing a broker forwards. */
function contentOf(message) {
  if (!message?.id || !message.from) return null;
  if (message.type === "text") {
    const body = String(message.text?.body || "").trim();
    return body && !WaOwnerOnly.isCommand(message) ? { kind: "text", body, mediaId: null } : null;
  }
  const file = message.type === "image" ? message.image : message.type === "document" && /^image\//i.test(message.document?.mime_type || "") ? message.document : null;
  if (file?.id) return { kind: "photo", body: String(file.caption || "").trim(), mediaId: String(file.id) };
  return UNREADABLE.includes(message.type) ? { kind: "other", body: "", mediaId: null } : null;
}

const timers = new Map(); // broker id → { timer, since }
const running = new Map(); // broker id → the run in progress

/** Runs the broker's batch once they have been quiet for a moment. A restart loses only the timer: the job below picks it up. */
function schedule(pool, brokerId, { quietMs = QUIET_MS } = {}) {
  const now = Date.now();
  const cur = timers.get(brokerId);
  if (cur) clearTimeout(cur.timer);
  const since = cur?.since ?? now;
  const wait = Math.max(0, Math.min(quietMs, since + MAX_WAIT_MS - now));
  const timer = setTimeout(() => {
    timers.delete(brokerId);
    run(pool, brokerId).catch((err) => require("../lib/errorReports").capture(err, { pool, source: "webhook", metadata: { type: "wa_intake" } }));
  }, wait);
  timer.unref?.();
  timers.set(brokerId, { timer, since });
}

/** Saves the forwarded messages of a verified webhook body. Throws when they could not be saved, so Meta sends them again. */
async function receive(pool, body, { start = true } = {}) {
  if (!getConfig().whatsapp.enabled || !getConfig().whatsapp.intake) return 0;
  const messages = (body?.entry || []).flatMap((e) => e?.changes || []).flatMap((c) => c?.value?.messages || []);
  let kept = 0;
  for (const m of messages) {
    const content = contentOf(m);
    const phone = content && Phone.normalizePhone(m.from);
    if (!phone || !openFor(phone)) continue;
    const sentAt = Number(m.timestamp) > 0 ? new Date(Number(m.timestamp) * 1000) : new Date();
    const { rows } = await pool.query(
      `INSERT INTO wa_intake (msg_id, agency_id, broker_id, kind, body, media_id, sent_at)
       SELECT $1, b.agency_id, b.id, $3, $4, $5, $6 FROM brokers b
        WHERE b.phone_normalized = $2 AND b.is_active = true AND b.role <> 'crm'
          AND (SELECT count(*) FROM wa_intake w WHERE w.broker_id = b.id AND w.received_at > now() - interval '1 day') < $7
        LIMIT 1
       ON CONFLICT (msg_id) DO NOTHING RETURNING broker_id`,
      [String(m.id), phone, content.kind, content.body, content.mediaId, sentAt.toISOString(), PER_DAY]
    );
    if (!rows.length) continue;
    kept++;
    if (start) schedule(pool, rows[0].broker_id);
  }
  return kept;
}

/**
 * Messages in the order they were sent, as the items they most likely make: a second message, a 2-minute gap or a 16th photo starts a
 * new item, and so do photos after "photos, then their message". The broker can split and merge afterwards.
 */
function group(rows) {
  const out = [];
  let cur = null;
  let last = 0;
  for (const m of rows) {
    const at = new Date(m.sent_at).getTime();
    const photo = m.kind === "photo";
    if (!cur || at - last > ReviewList.JOIN_MS || (m.body && cur.text) || (photo && (cur.photosDone || cur.photos === Images.MAX_PHOTOS))) {
      cur = { text: "", photos: 0, photosDone: false, rows: [], at: null };
      out.push(cur);
    }
    if (m.body) {
      cur.text = m.body;
      cur.photosDone = cur.photos > 0;
    }
    if (photo) cur.photos++;
    cur.rows.push(m);
    cur.at = new Date(at);
    last = at;
  }
  return out;
}

let lanes = 0;
const waiting = [];
async function inLane(fn) {
  if (lanes >= PHOTO_LANES) await new Promise((r) => waiting.push(r)); // the lane is handed over, so the count stays
  else lanes++;
  try {
    return await fn();
  } finally {
    const next = waiting.shift();
    if (next) next();
    else lanes--;
  }
}

/** Fetches one photo from Meta into storage and remembers its key, so a retry never fetches it again. */
async function storePhoto(pool, broker, row) {
  if (row.photo_key) return row.photo_key;
  const file = await WA.downloadMedia(row.media_id);
  const jpeg = await Images.normalizeImageBuffer(file); // refuses anything that is not a picture
  const key = crypto.randomBytes(12).toString("base64url");
  const path = `listings/${broker.agency_id}/whatsapp/${broker.id}/${Date.now()}_${key}.jpg`;
  if (!(await Supabase.uploadListingImage(broker.agency_id, path, jpeg))) throw new Error("storage_failed");
  await pool.query("INSERT INTO unit_photo_uploads (key, agency_id, broker_id, path, thumb_path) VALUES ($1, $2, $3, $4, $5)", [key, broker.agency_id, broker.id, path, Supabase.thumbKey(path)]);
  await pool.query("UPDATE wa_intake SET photo_key = $2 WHERE msg_id = $1", [row.msg_id, key]);
  return key;
}

const finish = async (db, rows) => (await db.query("UPDATE wa_intake SET done_at = now(), body = '', media_id = NULL, claimed_at = NULL WHERE msg_id = ANY($1::text[]) AND done_at IS NULL", [rows.map((r) => r.msg_id)])).rowCount;

/** One item with its photos. "later": a photo could not be fetched yet, so the whole item is tried again and never shown half done. */
async function addItem(pool, broker, item) {
  let lost = 0;
  const failed = [];
  const keys = (await Promise.all(item.rows.filter((r) => r.kind === "photo").map((r) => inLane(() => storePhoto(pool, broker, r)).catch(() => {
    if (r.attempts + 1 >= MAX_TRIES) lost++;
    else failed.push(r);
    return null;
  })))).filter(Boolean);
  if (failed.length) {
    await pool.query("UPDATE wa_intake SET attempts = attempts + 1, claimed_at = NULL, next_try_at = now() + (attempts + 1) * interval '1 minute' WHERE msg_id = ANY($1::text[])", [item.rows.map((r) => r.msg_id)]);
    return { later: true };
  }
  if (!item.text && !keys.length) {
    await finish(pool, item.rows);
    return { lost };
  }
  const out = await ReviewList.add(pool, broker, {
    text: item.text, keys, source: "whatsapp", photosDone: item.photosDone, now: item.at,
    // In the same transaction, so a restart can neither lose the item nor add it twice.
    onKept: async (db) => { if ((await finish(db, item.rows)) !== item.rows.length) throw new Error("wa_intake: already added"); }
  });
  if (out.error === "review_full") {
    await finish(pool, item.rows);
    return { lost, full: true };
  }
  if (out.error) throw new Error(`wa_intake: ${out.error}`);
  return { lost, added: !out.joined }; // joined: the broker was already told about that item
}

const L = (en, ar, english) => (en ? english : ar);
/** One notification for the batch: how many wait, and plainly what did not make it. */
async function tell(pool, broker, { added, lost, unread, full, id }) {
  if (!added && !lost && !unread && !full) return;
  const en = broker.preferred_lang === "en";
  const notes = [
    full && L(en, "القائمة وصلت 200 عنصر. احفظ أو شيل منها وابعت الباقي تاني.", "Your list reached 200 items. Save or remove some, then forward the rest again."),
    lost && L(en, `${lost} صور ما وصلتش. ابعتها تاني.`, `${lost} photos did not arrive. Forward them again.`),
    unread && L(en, `${unread} رسايل مش نص ولا صور، ومش بناخدها.`, `${unread} messages were not text or photos, so they were left out.`)
  ].filter(Boolean);
  await Notifications.notifyBroker(pool, broker, {
    kind: "system_alert",
    dedupeKey: `wa_intake:${id}`,
    title: added ? L(en, `${added} جديد من واتساب مستني مراجعتك`, `${added} new from WhatsApp to review`) : L(en, "رسايل واتساب ما اتضافتش", "WhatsApp messages were not added"),
    body: notes.join("\n"),
    url: "/app/review",
    urgent: true
  });
}

async function runOnce(pool, brokerId) {
  const { rows } = await pool.query(
    `UPDATE wa_intake SET claimed_at = now()
      WHERE msg_id IN (SELECT msg_id FROM wa_intake WHERE broker_id = $1 AND done_at IS NULL AND next_try_at <= now() AND (claimed_at IS NULL OR claimed_at < now() - $2 * interval '1 millisecond')
                        ORDER BY sent_at, seq LIMIT $3 FOR UPDATE SKIP LOCKED)
      RETURNING *`,
    [brokerId, STUCK_MS, BATCH]
  );
  if (!rows.length) return { added: 0 };
  const broker = (await pool.query("SELECT * FROM brokers WHERE id = $1 AND is_active = true", [brokerId])).rows[0];
  // Moved to another agency or switched off since: what was sent for the old one is not carried over.
  const mine = broker ? rows.filter((r) => r.agency_id === broker.agency_id) : [];
  if (mine.length < rows.length) await finish(pool, rows.filter((r) => !mine.includes(r)));
  if (!mine.length) return { added: 0 };
  mine.sort((a, b) => new Date(a.sent_at) - new Date(b.sent_at) || Number(a.seq) - Number(b.seq));
  const other = mine.filter((r) => r.kind === "other");
  if (other.length) await finish(pool, other);
  const sum = { added: 0, lost: 0, unread: other.length, full: false, id: `${mine[0].msg_id}:${mine[0].attempts}` };
  for (const item of group(mine.filter((r) => r.kind !== "other"))) {
    try {
      const r = await addItem(pool, broker, item);
      sum.added += r.added ? 1 : 0;
      sum.lost += r.lost || 0;
      sum.full = sum.full || Boolean(r.full);
    } catch (err) {
      // This item waits for the next try; the others go on.
      await pool.query("UPDATE wa_intake SET attempts = attempts + 1, claimed_at = NULL, next_try_at = now() + (attempts + 1) * interval '1 minute' WHERE msg_id = ANY($1::text[]) AND done_at IS NULL", [item.rows.map((r) => r.msg_id)]);
      await require("../lib/errorReports").capture(err, { pool, source: "webhook", broker, metadata: { type: "wa_intake" } });
    }
  }
  await tell(pool, broker, sum);
  return sum;
}

/** One broker's batches run one after another, so their order is kept. */
function run(pool, brokerId) {
  clearTimeout(timers.get(brokerId)?.timer);
  timers.delete(brokerId);
  const next = (running.get(brokerId) || Promise.resolve()).catch(() => {}).then(() => runOnce(pool, brokerId));
  running.set(brokerId, next);
  const clear = () => { if (running.get(brokerId) === next) running.delete(brokerId); };
  next.then(clear, clear);
  return next;
}

/** Every minute: retries that are due, and what a restart left behind. */
async function sweep(pool) {
  const { rows } = await pool.query(
    `SELECT broker_id FROM wa_intake WHERE done_at IS NULL AND next_try_at <= now() AND (claimed_at IS NULL OR claimed_at < now() - $1 * interval '1 millisecond')
      GROUP BY broker_id HAVING max(received_at) < now() - $2 * interval '1 millisecond' OR min(received_at) < now() - $3 * interval '1 millisecond' LIMIT 100`,
    [STUCK_MS, 3 * QUIET_MS, 2 * MAX_WAIT_MS]
  );
  for (const r of rows) await run(pool, r.broker_id);
  return { brokers: rows.length };
}
const sweepJob = () => ({ name: "wa_intake", everyMs: MINUTE, run: ({ pool }) => sweep(pool).then((counts) => ({ counts })) });

/** Daily: finished rows are forgotten once Meta can no longer repeat them; one that never finished goes with them. */
async function purgeOld(pool, { now = new Date() } = {}) {
  const r = await pool.query("DELETE FROM wa_intake WHERE received_at < $1", [new Date(now.getTime() - KEEP_DAYS * 24 * 60 * MINUTE).toISOString()]);
  return { waIntakePurged: r.rowCount };
}

module.exports = { receive, run, sweep, sweepJob, purgeOld, group, contentOf, numberFor };
