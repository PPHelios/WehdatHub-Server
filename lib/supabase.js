// lib/supabase.js — Hardened Storage Client, Defensive Batch File Pruning & Media Pipelines
"use strict";

const crypto = require("crypto");
const { createClient } = require("@supabase/supabase-js");
const { AwsClient } = require("aws4fetch");
const { makeThumbBuffer } = require("./images");
const PrivateStorage = require("./privateStorage");

const supabaseUrl =
  process.env.SUPABASE_URL || "https://placeholder-domain.supabase.co";
const supabaseKey =
  process.env.SUPABASE_SERVICE_ROLE_KEY ||
  process.env.SUPABASE_ANON_KEY ||
  "placeholder-anon-key";

// Cloudflare R2 (S3 API) replaces Supabase Storage when all five settings are present; otherwise Supabase as before (rollback path).
const R2 =
  process.env.R2_ACCOUNT_ID && process.env.R2_ACCESS_KEY_ID && process.env.R2_SECRET_ACCESS_KEY && process.env.R2_BUCKET && process.env.R2_PUBLIC_URL
    ? {
        endpoint: `https://${process.env.R2_ACCOUNT_ID}${process.env.R2_JURISDICTION ? "." + process.env.R2_JURISDICTION : ""}.r2.cloudflarestorage.com`,
        bucket: process.env.R2_BUCKET,
        publicUrl: process.env.R2_PUBLIC_URL.replace(/\/+$/, ""),
        client: new AwsClient({ accessKeyId: process.env.R2_ACCESS_KEY_ID, secretAccessKey: process.env.R2_SECRET_ACCESS_KEY, service: "s3", region: "auto" })
      }
    : null;

if (
  !R2 &&
  (!process.env.SUPABASE_URL || (!process.env.SUPABASE_SERVICE_ROLE_KEY && !process.env.SUPABASE_ANON_KEY))
) {
  // Production must never run on placeholder settings: fail at startup instead.
  if (process.env.NODE_ENV === "production") {
    throw new Error("SUPABASE_URL and a Supabase key (or the R2_* storage settings) are required in production.");
  }
  if (process.env.NODE_ENV !== "test") {
    console.warn(
      "⚠️ Supabase client running in mock/fallback mode: Missing SUPABASE_URL or SUPABASE_KEY."
    );
  }
}

const supabase = createClient(supabaseUrl, supabaseKey, {
  auth: { persistSession: false }
});

const BUCKET = "listing-images";
const SUPABASE_PUBLIC = `${supabaseUrl.replace(/\/+$/, "")}/storage/v1/object/public/${BUCKET}/`;
// Internal files go to a private bucket when one is set (lib/privateStorage.js); their keys start with "private/".
const Private = PrivateStorage.create(R2, String(process.env.R2_PRIVATE_BUCKET || "").trim());
const encodeKey = (key) => key.split("/").map(encodeURIComponent).join("/");
const r2ObjectUrl = (key) => `${R2.endpoint}/${R2.bucket}/${encodeKey(key)}`;

/** Stores one object; { error } like the Supabase client. upsert false never overwrites (R2: If-None-Match). */
async function store(key, body, contentType, upsert) {
  if (!R2) return supabase.storage.from(BUCKET).upload(key, body, { contentType, cacheControl: "31536000, immutable", upsert });
  const headers = { "Content-Type": contentType, "Cache-Control": "public, max-age=31536000, immutable" };
  if (!upsert) headers["If-None-Match"] = "*";
  const res = await R2.client.fetch(r2ObjectUrl(key), { method: "PUT", body, headers });
  return { error: res.ok ? null : { message: `R2 PUT ${res.status}` } };
}

const xmlEscape = (s) => s.replace(/[<>&'"]/g, (c) => `&#${c.charCodeAt(0)};`);

/** Removes up to 1000 keys in one call (DeleteObjects); { error } like the Supabase client. */
async function removeKeys(keys, bucket = R2?.bucket) {
  if (!R2) return supabase.storage.from(BUCKET).remove(keys);
  const xml = `<Delete><Quiet>true</Quiet>${keys.map((k) => `<Object><Key>${xmlEscape(k)}</Key></Object>`).join("")}</Delete>`;
  const res = await R2.client.fetch(`${R2.endpoint}/${bucket}?delete`, {
    method: "POST",
    body: xml,
    headers: { "Content-Type": "application/xml", "Content-MD5": crypto.createHash("md5").update(xml).digest("base64") }
  });
  const text = await res.text();
  return { error: res.ok && !text.includes("<Error>") ? null : { message: `R2 delete ${res.status}` } };
}

/**
 * Normalizes a storage path or full public URL into a clean bucket object key.
 */
function normalizeStoragePath(rawPath) {
  if (!rawPath || typeof rawPath !== "string") return "";
  const trimmed = rawPath.trim();
  if (R2 && trimmed.startsWith(`${R2.publicUrl}/`)) return trimmed.slice(R2.publicUrl.length + 1);
  const bucketMarker = `/${BUCKET}/`;
  if (trimmed.includes(bucketMarker)) {
    return trimmed.split(bucketMarker)[1];
  }
  return trimmed.replace(/^\/+/, "");
}

/**
 * The browser-facing link for a stored photo or file. The database keeps only the storage key
 * (e.g. "listings/<agency>/…jpg"); a full https link is returned as it is (links saved before keys).
 */
function photoUrl(value) {
  if (!value || typeof value !== "string") return null;
  if (PrivateStorage.isPrivate(value)) return Private.link(value);
  // Old full links to the Supabase bucket: the same key was copied to R2.
  if (R2 && value.startsWith(SUPABASE_PUBLIC)) return `${R2.publicUrl}/${value.slice(SUPABASE_PUBLIC.length)}`;
  if (/^https?:\/\//i.test(value)) return value;
  const key = normalizeStoragePath(value);
  if (!key) return null;
  return `${R2 ? `${R2.publicUrl}/` : SUPABASE_PUBLIC}${encodeKey(key)}`;
}

/** Where the small copy of a stored photo lives: the same key under "thumbs/". Links saved before keys have none (null). */
function thumbKey(value) {
  if (!value || typeof value !== "string" || /^https?:\/\//i.test(value) || PrivateStorage.isPrivate(value)) return null;
  const key = normalizeStoragePath(value);
  return key ? `thumbs/${key}` : null;
}

/** The link of the small copy; the full photo when there is no small copy to point to. */
function thumbUrl(value) {
  const key = thumbKey(value);
  return key ? photoUrl(key) : photoUrl(value);
}

/** Stores the small copy next to a photo. Never throws and never blocks the photo: a missing thumbnail falls back to the full photo. */
async function uploadThumb(storagePath, buffer, timings) {
  try {
    const key = thumbKey(storagePath);
    if (!key) return false;
    const processing = Date.now();
    const small = await makeThumbBuffer(buffer).finally(() => { if (timings) timings.imageMs += Date.now() - processing; });
    const uploading = Date.now();
    const { error } = await store(key, small, "image/jpeg", false).finally(() => { if (timings) timings.uploadMs += Date.now() - uploading; });
    return !error;
  } catch {
    return false;
  }
}

/**
 * A one-time link for the browser or the app to PUT one file straight to storage (valid 2 hours, no sign-in needed), so the
 * photo never passes through our server. Returns the full link or null.
 */
async function createSignedUpload(storagePath) {
  try {
    if (R2) {
      // Only the host is signed: clients send Content-Type (and the web x-upsert) unsigned, so any of them is accepted.
      const url = new URL(r2ObjectUrl(normalizeStoragePath(storagePath)));
      url.searchParams.set("X-Amz-Expires", "7200");
      return (await R2.client.sign(url.toString(), { method: "PUT", aws: { signQuery: true } })).url;
    }
    const { data, error } = await supabase.storage.from(BUCKET).createSignedUploadUrl(normalizeStoragePath(storagePath));
    return error || !data ? null : data.signedUrl;
  } catch {
    return null;
  }
}

/** What storage holds at a key: { size, contentType } or null when nothing is there (a read-only HEAD of the public link). */
async function objectInfo(keyOrUrl) {
  const url = photoUrl(keyOrUrl);
  if (!url) return null;
  try {
    const res = await fetch(url, { method: "HEAD", signal: AbortSignal.timeout(5000) });
    if (!res.ok) return null;
    return { size: Number(res.headers.get("content-length")) || 0, contentType: String(res.headers.get("content-type") || "") };
  } catch {
    return null;
  }
}

/**
 * Uploads listing photography to designated storage path.
 * Zero overwrite (`upsert: false`) to prevent accidental photo collisions.
 */
async function uploadListingImage(agencyId, storagePath, buffer, timings) {
  if (!buffer || !storagePath) return null;
  const cleanPath = normalizeStoragePath(storagePath);

  try {
    const uploading = Date.now();
    const { error } = await store(cleanPath, buffer, "image/jpeg", false).finally(() => { if (timings) timings.uploadMs += Date.now() - uploading; });

    if (error) {
      console.error(
        JSON.stringify({
          t: new Date().toISOString(),
          level: "error",
          msg: "Supabase image upload failed",
          path: cleanPath,
          agencyId,
          err: error.message
        })
      );
      return null;
    }

    await uploadThumb(cleanPath, buffer, timings);
    return cleanPath;
  } catch (err) {
    console.error(
      JSON.stringify({
        t: new Date().toISOString(),
        level: "error",
        msg: "Unexpected error during listing image upload",
        path: cleanPath,
        agencyId,
        err: err.message
      })
    );
    return null;
  }
}

/**
 * Uploads on-demand flyer brochure buffer (overwriting stale versions cleanly).
 */
async function uploadFlyerImage(agencyId, storagePath, buffer) {
  if (!buffer || !storagePath) return null;
  const cleanPath = normalizeStoragePath(storagePath);

  try {
    const { error } = await store(cleanPath, buffer, "image/jpeg", true);

    if (error) {
      console.error(
        JSON.stringify({
          t: new Date().toISOString(),
          level: "error",
          msg: "Supabase flyer upload failed",
          path: cleanPath,
          agencyId,
          err: error.message
        })
      );
      throw error;
    }

    return cleanPath;
  } catch (err) {
    console.error(
      JSON.stringify({
        t: new Date().toISOString(),
        level: "error",
        msg: "Unexpected error during flyer upload",
        path: cleanPath,
        agencyId,
        err: err.message
      })
    );
    throw err;
  }
}

/** C7: the agency's logo (PNG, keeps transparency) at <agency>/brand/logo-<hash>.png; returns its public URL or null. */
async function uploadAgencyLogo(agencyId, storagePath, buffer) {
  if (!buffer || !storagePath) return null;
  const cleanPath = normalizeStoragePath(storagePath);
  try {
    const { error } = await store(cleanPath, buffer, "image/png", true);
    if (error) {
      console.error(JSON.stringify({ t: new Date().toISOString(), level: "error", msg: "Supabase logo upload failed", path: cleanPath, agencyId, err: error.message }));
      return null;
    }
    return cleanPath;
  } catch (err) {
    console.error(JSON.stringify({ t: new Date().toISOString(), level: "error", msg: "Unexpected error during logo upload", path: cleanPath, agencyId, err: err.message }));
    return null;
  }
}

/** F20: a project file (PDF or image) at <agency>/projects/<project>/<random>-<name>; returns its key or null. internal: kept in the private bucket when there is one. */
async function uploadProjectFile(agencyId, storagePath, buffer, contentType, { internal = false } = {}) {
  if (!buffer || !storagePath) return null;
  const cleanPath = normalizeStoragePath(storagePath);
  try {
    if (internal && Private.on) return await Private.put(cleanPath, buffer, contentType);
    const { error } = await store(cleanPath, buffer, contentType, false);
    if (error) {
      console.error(JSON.stringify({ t: new Date().toISOString(), level: "error", msg: "Supabase project file upload failed", path: cleanPath, agencyId, err: error.message }));
      return null;
    }
    return cleanPath;
  } catch (err) {
    console.error(JSON.stringify({ t: new Date().toISOString(), level: "error", msg: "Unexpected error during project file upload", path: cleanPath, agencyId, err: err.message }));
    return null;
  }
}

/**
 * Copies a stored file to the side it belongs on now (private or public). Returns the key to save; the same key when it is
 * already there, is an outside link, or there is no private bucket; null when the copy failed. The caller saves the key, then deletes the old one.
 */
async function copyForPrivacy(value, internal) {
  if (!value || PrivateStorage.isPrivate(value) === Boolean(internal)) return value;
  if (!Private.on) return PrivateStorage.isPrivate(value) ? null : value;
  const key = PrivateStorage.isPrivate(value) ? value : normalizeStoragePath(value);
  if (/^https?:\/\//i.test(key)) return value;
  return Private.copy(key, Boolean(internal)).catch((err) => {
    console.warn("File move failed:", err.message);
    return null;
  });
}

/**
 * Permanently deletes media and flyer files from Supabase Storage in safe chunks.
 * Handles both relative paths and full CDN URLs gracefully.
 */
async function deleteStorageFiles(paths = []) {
  if (!paths || !Array.isArray(paths) || !paths.length) return true;

  const hidden = paths.filter(PrivateStorage.isPrivate).map(PrivateStorage.bare);
  if (hidden.length) {
    const rest = await deleteStorageFiles(paths.filter((p) => !PrivateStorage.isPrivate(p)));
    const { error } = Private.on ? await removeKeys(hidden, Private.bucket).catch((err) => ({ error: err })) : { error: { message: "private bucket is off" } };
    if (error) console.error(JSON.stringify({ t: new Date().toISOString(), level: "error", msg: "Private file delete failed", err: error.message, chunkCount: hidden.length }));
    return rest && !error;
  }

  // A photo's small copy goes with it, or it stays publicly downloadable (deleting a missing key is harmless).
  const cleanPaths = [
    ...new Set(
      paths
        .map(normalizeStoragePath)
        .filter((p) => Boolean(p && p.length > 2))
        .flatMap((p) => (/\.(jpe?g|png|webp)$/i.test(p) && !p.startsWith("thumbs/") ? [p, thumbKey(p)] : [p]))
    )
  ];

  if (!cleanPaths.length) return true;

  // Process in batches of 50 to prevent URI/payload truncation (R2 DeleteObjects takes up to 1000)
  const CHUNK_SIZE = R2 ? 1000 : 50;
  let allSuccess = true;

  for (let i = 0; i < cleanPaths.length; i += CHUNK_SIZE) {
    const chunk = cleanPaths.slice(i, i + CHUNK_SIZE);
    try {
      const { error } = await removeKeys(chunk);

      if (error) {
        console.error(
          JSON.stringify({
            t: new Date().toISOString(),
            level: "error",
            msg: "Supabase batch delete files failed",
            err: error.message,
            chunkCount: chunk.length
          })
        );
        allSuccess = false;
      }
    } catch (err) {
      console.error(
        JSON.stringify({
          t: new Date().toISOString(),
          level: "error",
          msg: "Exception in Supabase deleteStorageFiles",
          err: err.message,
          chunkCount: chunk.length
        })
      );
      allSuccess = false;
    }
  }

  return allSuccess;
}

/**
 * Bytes of one of our listing images, for the web share page (the browser may only fetch same-origin).
 * Only URLs under our bucket's public prefix are fetched; anything else is null.
 */
async function downloadListingImage(keyOrUrl) {
  const prefix = R2 ? `${R2.publicUrl}/` : SUPABASE_PUBLIC;
  const url = photoUrl(keyOrUrl);
  if (typeof url !== "string" || !(url.startsWith(prefix) || PrivateStorage.isPrivate(keyOrUrl)) || url.includes("..")) return null;
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(20000) });
    if (!res.ok) return null;
    const buffer = Buffer.from(await res.arrayBuffer());
    return buffer.length <= 15 * 1024 * 1024 ? { buffer, mimeType: res.headers.get("content-type") || "image/jpeg" } : null;
  } catch {
    return null;
  }
}

module.exports = {
  supabase,
  photoUrl,
  thumbKey,
  isR2: Boolean(R2),
  thumbUrl,
  uploadThumb,
  createSignedUpload,
  objectInfo,
  downloadListingImage,
  uploadListingImage,
  uploadFlyerImage,
  uploadAgencyLogo,
  uploadProjectFile,
  copyForPrivacy,
  hasPrivateBucket: Private.on,
  deleteStorageFiles
};
