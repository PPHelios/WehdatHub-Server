// lib/supabase.js — Hardened Storage Client, Defensive Batch File Pruning & Media Pipelines
"use strict";

const crypto = require("crypto");
const { createClient } = require("@supabase/supabase-js");
const { AwsClient } = require("aws4fetch");
const { makeThumbBuffer } = require("./images");
const { readCapped } = require("./util");
const PrivateStorage = require("./privateStorage");

const SAMPLE_PICTURE = /^sample\/(units|people)\/[a-z0-9-]+\.webp$/;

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
const MAX_IMAGE_BYTES = 15 * 1024 * 1024; // the largest stored picture read into memory
const IMAGE_TYPE = /^image\/(jpe?g|png|webp)\b/i;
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
  const res = await R2.client.fetch(r2ObjectUrl(key), { method: "PUT", body, headers, signal: AbortSignal.timeout(30000) });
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
    headers: { "Content-Type": "application/xml", "Content-MD5": crypto.createHash("md5").update(xml).digest("base64") },
    signal: AbortSignal.timeout(15000)
  });
  const text = await res.text();
  return { error: res.ok && !text.includes("<Error>") ? null : { message: `R2 delete ${res.status}` } };
}

/**
 * One page (up to 1,000) of what the R2 bucket holds under a prefix: { files: [{ key, size, modified }], next }. next is the token
 * of the following page, null at the end. Throws when R2 is off or refuses: a half-read list must never pass for a full one.
 */
async function listFiles(prefix, token = null) {
  if (!R2) throw new Error("R2 storage is not configured");
  const url = new URL(`${R2.endpoint}/${R2.bucket}`);
  url.searchParams.set("list-type", "2");
  url.searchParams.set("prefix", prefix);
  if (token) url.searchParams.set("continuation-token", token);
  const res = await R2.client.fetch(url.toString(), { method: "GET", signal: AbortSignal.timeout(30000) });
  const xml = await res.text();
  if (!res.ok || !xml.includes("<ListBucketResult")) throw new Error(`R2 list ${res.status}`);
  const tag = (s, name) => (new RegExp(`<${name}>([^<]*)</${name}>`).exec(s) || [])[1];
  const plain = (s) => s.replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n))).replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, "&");
  const files = [...xml.matchAll(/<Contents>([\s\S]*?)<\/Contents>/g)].map(([, c]) => ({ key: plain(tag(c, "Key") || ""), size: Number(tag(c, "Size")) || 0, modified: new Date(tag(c, "LastModified")) }));
  const next = tag(xml, "IsTruncated") === "true" ? plain(tag(xml, "NextContinuationToken") || "") : null;
  if (next === "") throw new Error("R2 list has no next page token");
  return { files, next };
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
  // The sample office's pictures are the site's own files (web/static/sample).
  if (SAMPLE_PICTURE.test(value)) return `${require("./links").siteOrigin()}/app/static/${value}`;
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

/** The picture type its first bytes say it is (JPEG, PNG or WebP), or null. */
function imageType(head) {
  if (head.length >= 3 && head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff) return "image/jpeg";
  if (head.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "image/png";
  if (head.length >= 12 && head.toString("latin1", 0, 4) === "RIFF" && head.toString("latin1", 8, 12) === "WEBP") return "image/webp";
  return null;
}

/** What a stored picture really is, from its first bytes: { size, type, contentType }, or null (missing, too big, not JPEG/PNG/WebP). */
async function probeImage(key, maxBytes) {
  const res = await fetch(photoUrl(key), { headers: { Range: "bytes=0-31" }, signal: AbortSignal.timeout(8000) });
  if (!res.ok || !res.body) return null;
  const size = Number(res.status === 206 ? /\/(\d+)$/.exec(res.headers.get("content-range") || "")?.[1] : res.headers.get("content-length")) || 0;
  let head = Buffer.alloc(0);
  for await (const chunk of res.body) {
    head = Buffer.concat([head, chunk.subarray(0, 32)]);
    if (head.length >= 12) break; // storage that ignores the range is not read to its end
  }
  const type = imageType(head);
  return type && size > 0 && size <= maxBytes ? { size, type, contentType: String(res.headers.get("content-type") || "") } : null;
}

/**
 * Copies a stored picture to a new key inside storage (the bytes never pass through here) and checks the copy itself: its size and
 * that it is a JPEG, PNG or WebP. True when the copy is there and good; a copy that is not is removed. Never throws.
 */
async function copyImage(from, to, maxBytes) {
  const source = normalizeStoragePath(from);
  const target = normalizeStoragePath(to);
  try {
    const first = await probeImage(source, maxBytes);
    if (!first) return false;
    if (R2) {
      const res = await R2.client.fetch(r2ObjectUrl(target), {
        method: "PUT",
        signal: AbortSignal.timeout(30000),
        headers: {
          "x-amz-copy-source": `/${R2.bucket}/${encodeKey(source)}`,
          "x-amz-metadata-directive": "REPLACE",
          "Content-Type": first.type,
          "Cache-Control": "public, max-age=31536000, immutable"
        }
      });
      // A copy can answer 200 and still carry an error in its body.
      if (!res.ok || (await res.text()).includes("<Error>")) return false;
    } else {
      const { error } = await supabase.storage.from(BUCKET).copy(source, target);
      if (error) return false;
    }
    const copy = await probeImage(target, maxBytes);
    if (copy && copy.type === first.type && IMAGE_TYPE.test(copy.contentType)) return true;
  } catch (err) {
    console.warn("Photo copy failed:", err.message);
  }
  await removeKeys([target]).catch(() => {});
  return false;
}

/**
 * Uploads listing photography to designated storage path.
 * Zero overwrite (`upsert: false`) to prevent accidental photo collisions.
 */
async function uploadListingImage(agencyId, storagePath, buffer, timings, { thumb = true } = {}) {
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

    if (thumb) await uploadThumb(cleanPath, buffer, timings);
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
    const buffer = await readCapped(res, MAX_IMAGE_BYTES);
    return buffer ? { buffer, mimeType: res.headers.get("content-type") || "image/jpeg" } : null;
  } catch {
    return null;
  }
}

/** One stored file from R2 as a fetch Response, or null without R2. */
const r2File = (key) => (R2 ? R2.client.fetch(r2ObjectUrl(key), { signal: AbortSignal.timeout(15000) }) : null);

module.exports = {
  supabase,
  r2File,
  photoUrl,
  thumbKey,
  isR2: Boolean(R2),
  thumbUrl,
  uploadThumb,
  createSignedUpload,
  listFiles,
  objectInfo,
  copyImage,
  imageType,
  IMAGE_TYPE,
  downloadListingImage,
  uploadListingImage,
  uploadFlyerImage,
  uploadAgencyLogo,
  uploadProjectFile,
  copyForPrivacy,
  hasPrivateBucket: Private.on,
  deleteStorageFiles
};
