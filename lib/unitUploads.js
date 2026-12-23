// lib/unitUploads.js — Photos that go straight from the phone to storage while a unit is added or edited.
// The server only hands out one-time upload links (sign), checks at Save that each named photo really is there and is the
// broker's own (verify), copies them to a key of their own that no upload link was ever made for (take: the unit keeps that one),
// and marks them used inside the unit's transaction (attach). Unused ones and the first copies are cleaned up daily.
"use strict";

const crypto = require("crypto");
const Supabase = require("./supabase");
const { MAX_PHOTOS } = require("./images");

const KEY = /^[A-Za-z0-9_-]{8,64}$/;
const MAX_BYTES = 10 * 1024 * 1024; // the bucket's own limit
const MAX_THUMB_BYTES = 1024 * 1024; // a 360x270 copy is about 20 KB
const SERVER_MADE = /^listings\/[^/]+\/whatsapp\//; // stored by the server itself (services/waIntake.js): no link was made for it
const PURGE_BATCH = 500;
const LINKS_PER_HOUR = 90; // 6 full units of photos an hour is far above real use
const HOUR = 3600 * 1000;

/** The photo keys named in a form or JSON body: an array, a repeated field, a JSON text or one key; valid and unique, in order. */
function keysOf(body) {
  let v = body && body.photo_keys;
  if (typeof v === "string") {
    try {
      const j = JSON.parse(v);
      if (Array.isArray(j)) v = j;
    } catch {
      /* a single key */
    }
  }
  const all = [].concat(v || []).filter((k) => typeof k === "string" && KEY.test(k));
  return [...new Set(all)].slice(0, MAX_PHOTOS);
}

/** { uploads: [{ key, upload_url, thumb_key, thumb_upload_url }] }, or { limited } / { failed }. */
async function sign(pool, broker, count, source = "web") {
  const n = Math.max(1, Math.min(Number(count) || 1, MAX_PHOTOS));
  const recent = (await pool.query("SELECT count(*)::int AS n FROM unit_photo_uploads WHERE broker_id = $1 AND created_at > now() - interval '1 hour' AND path NOT LIKE '%/whatsapp/%'", [broker.id])).rows[0].n;
  if (recent + n > LINKS_PER_HOUR) return { limited: true };
  const made = [];
  for (let i = 0; i < n; i++) {
    const key = crypto.randomBytes(12).toString("base64url");
    const path = `listings/${broker.agency_id}/${source}/${broker.id}/${Date.now()}_${key}.jpg`;
    const thumbPath = Supabase.thumbKey(path);
    const [url, thumbUrl] = await Promise.all([Supabase.createSignedUpload(path), Supabase.createSignedUpload(thumbPath)]);
    if (!url) return { failed: true };
    made.push({ key, path, thumbPath, url, thumbUrl });
  }
  for (const m of made) {
    await pool.query("INSERT INTO unit_photo_uploads (key, agency_id, broker_id, path, thumb_path) VALUES ($1, $2, $3, $4, $5)", [m.key, broker.agency_id, broker.id, m.path, m.thumbPath]);
  }
  return { uploads: made.map((m) => ({ key: m.key, upload_url: m.url, thumb_key: m.thumbPath, thumb_upload_url: m.thumbUrl || null })) };
}

/**
 * Before the transaction: each key must be this broker's own, unused, recent, and really in storage as an image within the size
 * limit. { paths (same order as keys), missing: [keys that failed] }.
 */
async function verify(pool, broker, keys) {
  if (!keys.length) return { paths: [], missing: [] };
  const { rows } = await pool.query(
    `SELECT key, path, stored_path FROM unit_photo_uploads
      WHERE key = ANY($1::text[]) AND broker_id = $2 AND agency_id = $3 AND attached_at IS NULL AND (created_at > now() - interval '24 hours' OR review_item_id IS NOT NULL)`,
    [keys, broker.id, broker.agency_id]
  );
  const pathOf = new Map(rows.map((r) => [r.key, r.path]));
  const storedOf = new Map(rows.map((r) => [r.key, r.stored_path]));
  const missing = [];
  await Promise.all(
    keys.map(async (k) => {
      const path = pathOf.get(k);
      const info = path ? await Supabase.objectInfo(path) : null;
      if (!info || !info.size || info.size > MAX_BYTES || !Supabase.IMAGE_TYPE.test(info.contentType)) missing.push(k);
    })
  );
  return { paths: keys.map((k) => pathOf.get(k)), stored: keys.map((k) => storedOf.get(k) || null), missing: keys.filter((k) => missing.includes(k)) };
}

/**
 * verify(), then the key each unit photo is kept under: a checked copy, remembered on the row so a second try of the same save uses
 * it again. The small copy goes along when it is a good picture; without one the pages show the full photo.
 * { paths (same order as keys), missing: [keys that failed] }.
 */
async function take(pool, broker, keys) {
  const v = await verify(pool, broker, keys);
  if (v.missing.length) return v;
  const paths = await Promise.all(keys.map((k, i) => v.stored[i] || (SERVER_MADE.test(v.paths[i]) ? v.paths[i] : keep(pool, broker, k, v.paths[i]))));
  return { paths, missing: keys.filter((_, i) => !paths[i]) };
}

async function keep(pool, broker, key, path) {
  const to = `listings/${broker.agency_id}/units/${broker.id}/${Date.now()}_${crypto.randomBytes(12).toString("base64url")}.jpg`;
  const [ok] = await Promise.all([Supabase.copyImage(path, to, MAX_BYTES), Supabase.copyImage(Supabase.thumbKey(path), Supabase.thumbKey(to), MAX_THUMB_BYTES)]);
  const saved = ok && (await pool.query("UPDATE unit_photo_uploads SET stored_path = $2 WHERE key = $1 AND attached_at IS NULL AND stored_path IS NULL RETURNING key", [key, to])).rowCount;
  if (saved) return to;
  Supabase.deleteStorageFiles([to]).catch(() => {});
  if (!ok) return null;
  // Another try of the same save kept it first.
  return (await pool.query("SELECT stored_path FROM unit_photo_uploads WHERE key = $1 AND attached_at IS NULL", [key])).rows[0]?.stored_path || null;
}

/** Inside the unit's transaction: marks the keys used. False when any of them was used meanwhile (a second save). */
async function attach(client, broker, keys) {
  if (!keys.length) return true;
  const { rows } = await client.query(
    "UPDATE unit_photo_uploads SET attached_at = now() WHERE key = ANY($1::text[]) AND broker_id = $2 AND agency_id = $3 AND attached_at IS NULL RETURNING key",
    [keys, broker.id, broker.agency_id]
  );
  return rows.length === keys.length;
}

/** For a page that reopens with photos already uploaded (a reload, a closed tab): the keys that are still good, with their links. */
async function ready(pool, broker, keys) {
  const v = await verify(pool, broker, keys);
  return keys
    .map((k, i) => ({ key: k, path: v.paths[i] }))
    .filter((r) => r.path && !v.missing.includes(r.key))
    .map((r) => ({ key: r.key, url: Supabase.photoUrl(r.path), thumb: Supabase.thumbUrl(r.path) }));
}

/** Deletes the files of the rows `where` picks, then the rows, a batch at a time. The count of rows removed. */
async function purge(pool, where, before, filesOf) {
  let n = 0;
  for (let i = 0; i < 10; i++) {
    const { rows } = await pool.query(`SELECT key, path, thumb_path, stored_path FROM unit_photo_uploads WHERE ${where} LIMIT ${PURGE_BATCH}`, [before.toISOString()]);
    if (!rows.length || !(await Supabase.deleteStorageFiles(rows.flatMap(filesOf).filter(Boolean)))) break;
    await pool.query("DELETE FROM unit_photo_uploads WHERE key = ANY($1::text[])", [rows.map((r) => r.key)]);
    n += rows.length;
    if (rows.length < PURGE_BATCH) break;
  }
  return n;
}

/**
 * Daily: photos never attached are removed after 24 hours (with their copies), unless the review list holds them. Two days after a
 * save the uploaded file goes too, since the unit keeps its own copy (stored_path); other used rows are forgotten after 7 days.
 */
async function purgeOld(pool, { now = new Date() } = {}) {
  const ago = (hours) => new Date(now.getTime() - hours * HOUR);
  const purged = await purge(pool, "attached_at IS NULL AND review_item_id IS NULL AND created_at < $1", ago(24), (r) => [r.path, r.thumb_path, r.stored_path]);
  const used = await purge(pool, "attached_at < $1 AND stored_path IS NOT NULL", ago(48), (r) => [r.path, r.thumb_path]);
  const old = await pool.query("DELETE FROM unit_photo_uploads WHERE attached_at < $1 AND stored_path IS NULL", [ago(7 * 24).toISOString()]);
  return { uploadsPurged: purged, uploadsForgotten: used + old.rowCount };
}

module.exports = { keysOf, sign, verify, take, attach, ready, purgeOld };
