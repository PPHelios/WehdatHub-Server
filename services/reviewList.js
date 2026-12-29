// services/reviewList.js — The review list: text and photos a broker shares into WehdatHub wait here until they save them as a
// unit or a lead, or remove them. Private to that broker (not even managers see it). The type is only suggested
// (domain/reviewKind.js): the broker picks unit or lead. Shares sent close together are kept as one item, and the broker can move photos or text apart, or merge items.
"use strict";

const Supabase = require("../lib/supabase");
const Uploads = require("../lib/unitUploads");
const { kindOf } = require("../domain/reviewKind");

const MAX_POOL = 30; // cap per review item so nobody accumulates 100 photos; the 15-photo cap is enforced when saving a unit
const MAX_TEXT = 4000;
const MAX_BODY = 8000;
const MAX_WAITING = 200;
const JOIN_MS = 2 * 60 * 1000; // a share this soon after the last one belongs with it
const WAITING_DAYS = 30;
const CLOSED_DAYS = 7;
const DAY = 24 * 3600 * 1000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SHARE_KEY = /^[A-Za-z0-9_.:=-]{8,200}$/;
const isId = (v) => UUID.test(String(v || ""));

const joinText = (a, b) => [a, b].filter(Boolean).join("\n\n");

/** One broker's changes run one after another, so two photos arriving together never make two items or overfill one. */
async function inTurn(pool, broker, fn) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT pg_advisory_xact_lock(hashtext('review_list'), hashtext($1))", [String(broker.id)]);
    const out = await fn(client);
    await client.query(out.error ? "ROLLBACK" : "COMMIT");
    return out;
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

const findWaiting = async (db, broker, id) =>
  isId(id) ? (await db.query("SELECT * FROM review_items WHERE id = $1 AND broker_id = $2 AND agency_id = $3 AND status = 'waiting'", [id, broker.id, broker.agency_id])).rows[0] || null : null;

const photoCount = async (db, id) => (await db.query("SELECT count(*)::int AS n FROM unit_photo_uploads WHERE review_item_id = $1 AND attached_at IS NULL", [id])).rows[0].n;

/** Puts photos at the end of an item, in the given order. */
async function hold(db, broker, itemId, keys) {
  if (!keys.length) return;
  await db.query(
    `UPDATE unit_photo_uploads u
        SET review_item_id = $1,
            review_position = k.n + (SELECT coalesce(max(review_position), 0) FROM unit_photo_uploads WHERE review_item_id = $1)
       FROM unnest($2::text[]) WITH ORDINALITY AS k(key, n)
      WHERE u.key = k.key AND u.broker_id = $3 AND u.agency_id = $4 AND u.attached_at IS NULL`,
    [itemId, keys, broker.id, broker.agency_id]
  );
}

const create = async (db, broker, source, body, now) =>
  (await db.query("INSERT INTO review_items (agency_id, broker_id, source, body, created_at, updated_at) VALUES ($1, $2, $3, $4, $5, $5) RETURNING *", [broker.agency_id, broker.id, source, body, now.toISOString()])).rows[0];

/** The last waiting item, when this share clearly belongs with it: same source, minutes ago, never two texts, room for the photos. */
async function joinable(db, broker, { source, text, keys }, now) {
  const { rows } = await db.query(
    "SELECT * FROM review_items WHERE broker_id = $1 AND agency_id = $2 AND source = $3 AND status = 'waiting' ORDER BY updated_at DESC LIMIT 1",
    [broker.id, broker.agency_id, source]
  );
  const last = rows[0];
  if (!last || Math.abs(now.getTime() - new Date(last.updated_at).getTime()) > JOIN_MS || (text && last.body) || (last.photos_done && (keys.length || !last.body))) return null;
  return (await photoCount(db, last.id)) + keys.length <= MAX_POOL ? last : null;
}

/**
 * Keeps one share. Photos are keys of uploads already in storage (lib/unitUploads.js). The same shareKey twice is kept once.
 * `photosDone`: photos sent after it start a new item. `onKept(db)` runs in the same transaction.
 * @returns {Promise<{ id?: string, joined?: boolean, repeat?: boolean, error?: string, keys?: string[] }>}
 */
async function add(pool, broker, { text = "", keys = [], source = "app", shareKey = null, photosDone = false, onKept = null, now = new Date() } = {}) {
  const body = String(text || "").trim().slice(0, MAX_TEXT);
  if (!body && !keys.length) return { error: "nothing_to_keep" };
  const share = SHARE_KEY.test(String(shareKey || "")) ? String(shareKey) : null;
  if (share) {
    const seen = (await pool.query("SELECT item_id FROM review_shares WHERE broker_id = $1 AND share_key = $2", [broker.id, share])).rows[0];
    if (seen) return { id: seen.item_id, repeat: true };
  }
  const staged = await Uploads.verify(pool, broker, keys);
  if (staged.missing.length) return { error: "photo_missing", keys: staged.missing };
  return inTurn(pool, broker, async (db) => {
    if (share) {
      const seen = (await db.query("SELECT item_id FROM review_shares WHERE broker_id = $1 AND share_key = $2", [broker.id, share])).rows[0];
      if (seen) return { id: seen.item_id, repeat: true };
    }
    let item = await joinable(db, broker, { source, text: body, keys }, now);
    const joined = Boolean(item);
    // WhatsApp only: the message that follows its photos completes the unit.
    const closes = source === "whatsapp" && (photosDone || Boolean(joined && body && !keys.length && (await photoCount(db, item.id))));
    if (item) await db.query("UPDATE review_items SET body = $2, updated_at = $3 WHERE id = $1", [item.id, joinText(item.body, body), now.toISOString()]);
    else {
      const waiting = (await db.query("SELECT count(*)::int AS n FROM review_items WHERE broker_id = $1 AND status = 'waiting'", [broker.id])).rows[0].n;
      if (waiting >= MAX_WAITING) return { error: "review_full" };
      item = await create(db, broker, source, body, now);
    }
    await hold(db, broker, item.id, keys);
    if (closes) await db.query("UPDATE review_items SET photos_done = true WHERE id = $1", [item.id]);
    if (onKept) await onKept(db);
    if (share) await db.query("INSERT INTO review_shares (broker_id, share_key, item_id) VALUES ($1, $2, $3)", [broker.id, share, item.id]);
    return { id: item.id, joined };
  });
}

/** A separator line was forwarded: what comes next is a new item. */
const closeLast = (db, broker, source) =>
  db.query("UPDATE review_items SET photos_done = true WHERE id = (SELECT id FROM review_items WHERE broker_id = $1 AND agency_id = $2 AND source = $3 AND status = 'waiting' ORDER BY updated_at DESC LIMIT 1)", [broker.id, broker.agency_id, source]);

/** Whether this share would complete the item before it instead of starting a new one. */
const joins = async (db, broker, share, now) => Boolean(await joinable(db, broker, share, now));

/** The items one source made since then, saved and removed ones too: [{ kind, photos }]. */
async function madeSince(db, broker, source, since) {
  const { rows } = await db.query("SELECT body FROM review_items WHERE broker_id = $1 AND agency_id = $2 AND source = $3 AND created_at > $4", [broker.id, broker.agency_id, source, since.toISOString()]);
  return rows.map((r) => ({ text: r.body, kind: kindOf(r.body) }));
}

/** Items with their photos (key, url, thumb), in the given order. */
async function withPhotos(db, items) {
  if (!items.length) return [];
  const { rows } = await db.query("SELECT key, path, review_item_id FROM unit_photo_uploads WHERE review_item_id = ANY($1::uuid[]) AND attached_at IS NULL ORDER BY review_position, created_at", [items.map((i) => i.id)]);
  const of = new Map(items.map((i) => [i.id, []]));
  for (const r of rows) of.get(r.review_item_id).push({ key: r.key, url: Supabase.photoUrl(r.path), thumb: Supabase.thumbUrl(r.path) });
  return items.map((i) => ({ id: i.id, source: i.source, text: i.body, kind: kindOf(i.body), createdAt: i.created_at, photos: of.get(i.id) }));
}

/** The broker's waiting items, newest first. */
async function list(pool, broker) {
  const { rows } = await pool.query("SELECT * FROM review_items WHERE broker_id = $1 AND agency_id = $2 AND status = 'waiting' ORDER BY updated_at DESC, id LIMIT $3", [broker.id, broker.agency_id, MAX_WAITING]);
  return withPhotos(pool, rows);
}

/** How many items wait for the broker. */
const count = async (pool, broker) => (await pool.query("SELECT count(*)::int AS n FROM review_items WHERE broker_id = $1 AND agency_id = $2 AND status = 'waiting'", [broker.id, broker.agency_id])).rows[0].n;

/** One waiting item of this broker, or null. */
async function get(pool, broker, id) {
  const item = await findWaiting(pool, broker, id);
  return item ? (await withPhotos(pool, [item]))[0] : null;
}

/**
 * Moves photos (by key) and/or the text of an item to another one, or to a new item when `to` is empty. `all` moves everything
 * (a merge). An item left with nothing is deleted.
 */
async function move(pool, broker, id, { keys = [], text = false, all = false, to = null, now = new Date() } = {}) {
  if (to && String(to) === String(id)) return { error: "same_item" };
  return inTurn(pool, broker, async (db) => {
    const from = await findWaiting(db, broker, id);
    const target = to ? await findWaiting(db, broker, to) : null;
    if (!from || (to && !target)) return { error: "not_found" };
    const held = (await db.query("SELECT key FROM unit_photo_uploads WHERE review_item_id = $1 AND attached_at IS NULL ORDER BY review_position, created_at", [from.id])).rows.map((r) => r.key);
    const moving = all ? held : held.filter((k) => keys.includes(k));
    const body = all || text ? from.body : "";
    if (!moving.length && !body) return { error: "nothing_to_move" };
    const empties = moving.length === held.length && (Boolean(body) || !from.body);
    if (!target && empties) return { error: "nothing_to_move" }; // the whole item into a new one changes nothing
    if (target && (await photoCount(db, target.id)) + moving.length > MAX_POOL) return { error: "too_many_photos" };
    if (target && joinText(target.body, body).length > MAX_BODY) return { error: "text_too_long" };
    const into = target || (await create(db, broker, from.source, body, now));
    if (target && body) await db.query("UPDATE review_items SET body = $2, updated_at = $3 WHERE id = $1", [target.id, joinText(target.body, body), now.toISOString()]);
    await hold(db, broker, into.id, moving);
    if (empties) {
      await db.query("UPDATE review_shares SET item_id = $2 WHERE item_id = $1", [from.id, into.id]); // a late repeat of that share still finds it
      await db.query("DELETE FROM review_items WHERE id = $1", [from.id]);
    } else if (body) await db.query("UPDATE review_items SET body = '' WHERE id = $1", [from.id]);
    return { id: into.id };
  });
}

/** The item became a unit or a lead: it leaves the list. Safe to call with no id, and inside the save's own transaction. */
async function markSaved(db, broker, id, as, ref) {
  if (!isId(id)) return false;
  const r = await db.query("UPDATE review_items SET status = 'saved', saved_as = $4, saved_ref = $5, updated_at = now() WHERE id = $1 AND broker_id = $2 AND agency_id = $3 AND status = 'waiting'", [id, broker.id, broker.agency_id, as, ref == null ? null : String(ref)]);
  return r.rowCount > 0;
}

/** Removes an item from the list; it can be put back for 7 days. */
async function remove(pool, broker, id) {
  if (!isId(id)) return { error: "not_found" };
  const r = await pool.query("UPDATE review_items SET status = 'removed', updated_at = now() WHERE id = $1 AND broker_id = $2 AND agency_id = $3 AND status = 'waiting'", [id, broker.id, broker.agency_id]);
  return r.rowCount ? { id } : { error: "not_found" };
}

async function restore(pool, broker, id) {
  if (!isId(id)) return { error: "not_found" };
  const r = await pool.query("UPDATE review_items SET status = 'waiting', updated_at = now() WHERE id = $1 AND broker_id = $2 AND agency_id = $3 AND status = 'removed'", [id, broker.id, broker.agency_id]);
  return r.rowCount ? { id } : { error: "not_found" };
}

/** Daily: saved and removed items go after 7 days, forgotten ones after 30. Their unused photos go with the next photo clean-up. */
async function purgeOld(pool, { now = new Date() } = {}) {
  const ago = (days) => new Date(now.getTime() - days * DAY).toISOString();
  const r = await pool.query("DELETE FROM review_items WHERE (status <> 'waiting' AND updated_at < $1) OR (status = 'waiting' AND updated_at < $2)", [ago(CLOSED_DAYS), ago(WAITING_DAYS)]);
  return { reviewItemsPurged: r.rowCount };
}

module.exports = { closeLast, joins, madeSince, add, list, count, get, move, markSaved, remove, restore, purgeOld, isId, WAITING_DAYS, JOIN_MS, MAX_POOL };
