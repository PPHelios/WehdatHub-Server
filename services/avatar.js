// services/avatar.js — A broker's own profile photo, shared by the app (PUT/DELETE /api/v1/me/avatar) and the web (/app/settings/avatar).
// Memory only: the upload is re-encoded to a 512px JPEG and sent to Supabase Storage at avatars/<agency>/<broker>-<ts>.jpg; nothing touches disk.
"use strict";

const Supabase = require("../lib/supabase");
const { makeAvatarBuffer } = require("../lib/images");
const { logOperation } = require("../lib/db");
const { hidesAvatar } = require("../domain/avatars");

/** @returns {Promise<{ok: true, avatarUrl: string} | {error: "photo_missing" | "bad_image" | "storage_unavailable"}>} */
async function setAvatar(pool, broker, file, via = "app") {
  if (!file || !file.buffer) return { error: "photo_missing" };
  let jpeg;
  try {
    jpeg = await makeAvatarBuffer(file.buffer);
  } catch {
    return { error: "bad_image" };
  }
  const path = await Supabase.uploadListingImage(broker.agency_id, `avatars/${broker.agency_id}/${broker.id}-${Date.now()}.jpg`, jpeg, undefined, { thumb: false });
  if (!path) return { error: "storage_unavailable" };
  const old = (await pool.query("SELECT avatar_path FROM brokers WHERE id = $1 AND agency_id = $2", [broker.id, broker.agency_id])).rows[0]?.avatar_path;
  await pool.query("UPDATE brokers SET avatar_path = $3, avatar_updated_at = now() WHERE id = $1 AND agency_id = $2", [broker.id, broker.agency_id, path]);
  if (old) Supabase.deleteStorageFiles([old]).catch(() => {});
  logOperation(pool, { agency_id: broker.agency_id, broker_id: broker.id, operation_type: `${via}_avatar_set` });
  return { ok: true, avatarUrl: hidesAvatar(broker.role) ? null : Supabase.photoUrl(path) };
}

async function clearAvatar(pool, broker, via = "app") {
  const old = (await pool.query("SELECT avatar_path FROM brokers WHERE id = $1 AND agency_id = $2", [broker.id, broker.agency_id])).rows[0]?.avatar_path;
  await pool.query("UPDATE brokers SET avatar_path = NULL, avatar_updated_at = now() WHERE id = $1 AND agency_id = $2", [broker.id, broker.agency_id]);
  if (old) Supabase.deleteStorageFiles([old]).catch(() => {});
  logOperation(pool, { agency_id: broker.agency_id, broker_id: broker.id, operation_type: `${via}_avatar_removed` });
  return { ok: true };
}

async function currentUrl(pool, broker) {
  const path = (await pool.query("SELECT avatar_path FROM brokers WHERE id = $1 AND agency_id = $2", [broker.id, broker.agency_id])).rows[0]?.avatar_path;
  return path && !hidesAvatar(broker.role) ? Supabase.photoUrl(path) : null;
}

module.exports = { setAvatar, clearAvatar, currentUrl };
