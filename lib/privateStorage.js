// lib/privateStorage.js — Files that are never public (contract and document photos, a project's internal files) in a second,
// private R2 bucket. On only when R2 is in use and R2_PRIVATE_BUCKET is set; otherwise nothing changes. The database keeps the
// key with a "private/" prefix; lib/supabase.js turns it into a link that works for 10 minutes, so callers check first who may see it.
"use strict";

const crypto = require("crypto");

const PREFIX = "private/";
const LINK_SECONDS = 600;

const isPrivate = (value) => typeof value === "string" && value.startsWith(PREFIX);
const bare = (value) => (isPrivate(value) ? value.slice(PREFIX.length) : value);
const encodeKey = (key) => key.split("/").map((p) => encodeURIComponent(p).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)).join("/");
const hmac = (key, s) => crypto.createHmac("sha256", key).update(s).digest();

/** An S3 signed GET link (AWS Signature v4, query form). Pure; node:crypto so that building a page's links needs no await. */
function presignGet({ endpoint, bucket, key, accessKeyId, secretAccessKey, seconds = LINK_SECONDS, now = new Date() }) {
  const url = new URL(`${endpoint}/${bucket}/${encodeKey(key)}`);
  const stamp = now.toISOString().replace(/[-:]|\.\d{3}/g, "");
  const day = stamp.slice(0, 8);
  const scope = `${day}/auto/s3/aws4_request`;
  const query = [
    ["X-Amz-Algorithm", "AWS4-HMAC-SHA256"],
    ["X-Amz-Credential", `${accessKeyId}/${scope}`],
    ["X-Amz-Date", stamp],
    ["X-Amz-Expires", String(seconds)],
    ["X-Amz-SignedHeaders", "host"]
  ].map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join("&");
  const request = ["GET", url.pathname, query, `host:${url.host}`, "", "host", "UNSIGNED-PAYLOAD"].join("\n");
  const toSign = ["AWS4-HMAC-SHA256", stamp, scope, crypto.createHash("sha256").update(request).digest("hex")].join("\n");
  const signature = crypto.createHmac("sha256", hmac(hmac(hmac(hmac(`AWS4${secretAccessKey}`, day), "auto"), "s3"), "aws4_request")).update(toSign).digest("hex");
  return `${url.origin}${url.pathname}?${query}&X-Amz-Signature=${signature}`;
}

/** The private bucket next to the public one (R2 = lib/supabase.js's settings, or null). */
function create(R2, bucket) {
  const on = Boolean(R2 && bucket && bucket !== R2.bucket);
  const objectUrl = (b, key) => `${R2.endpoint}/${b}/${encodeKey(key)}`;

  /** The short-lived link of a private file; null when the private bucket is off. */
  function link(value) {
    if (!on) return null;
    return presignGet({ endpoint: R2.endpoint, bucket, key: bare(value), accessKeyId: R2.client.accessKeyId, secretAccessKey: R2.client.secretAccessKey });
  }

  /** Stores a file; the key to keep in the database, or null. Never overwrites. */
  async function put(key, body, contentType) {
    const res = await R2.client.fetch(objectUrl(bucket, key), { method: "PUT", body, headers: { "Content-Type": contentType, "Cache-Control": "private, max-age=600", "If-None-Match": "*" }, signal: AbortSignal.timeout(30000) });
    return res.ok ? PREFIX + key : null;
  }

  /** Copies a file into or out of the private bucket; its new key, or null. The original stays: remove it once the new key is saved. */
  async function copy(value, toPrivate) {
    const key = bare(value);
    const [from, to] = toPrivate ? [R2.bucket, bucket] : [bucket, R2.bucket];
    const res = await R2.client.fetch(objectUrl(to, key), { method: "PUT", headers: { "x-amz-copy-source": `/${from}/${encodeKey(key)}` }, signal: AbortSignal.timeout(30000) });
    // A copy can answer 200 and still carry an error in its body.
    return res.ok && !(await res.text()).includes("<Error>") ? (toPrivate ? PREFIX + key : key) : null;
  }

  return { on, bucket, link, put, copy };
}

module.exports = { PREFIX, LINK_SECONDS, isPrivate, bare, presignGet, create };
