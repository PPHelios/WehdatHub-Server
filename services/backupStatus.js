// services/backupStatus.js — When the last database backup reached its bucket, for the platform owner. Needs read access to the
// backup bucket in BACKUP_R2_ENDPOINT, BACKUP_R2_BUCKET, BACKUP_R2_ACCESS_KEY_ID and BACKUP_R2_SECRET_ACCESS_KEY.
"use strict";

const STALE_HOURS = 30; // daily backups, with room for a slow one

/** { setUp, ok, at, size, stale } — ok is false when the bucket could not be read. */
async function lastBackup({ env = process.env, fetcher = null, now = new Date() } = {}) {
  const { BACKUP_R2_ENDPOINT: endpoint, BACKUP_R2_BUCKET: bucket, BACKUP_R2_ACCESS_KEY_ID: accessKeyId, BACKUP_R2_SECRET_ACCESS_KEY: secretAccessKey, BACKUP_R2_PREFIX: prefix = "" } = env;
  if (!endpoint || !bucket || !accessKeyId || !secretAccessKey) return { setUp: false };
  try {
    const get = fetcher || (await client(accessKeyId, secretAccessKey));
    let token = "";
    let newest = null;
    for (let page = 0; page < 20; page++) {
      const q = new URLSearchParams({ "list-type": "2", ...(prefix ? { prefix } : {}), ...(token ? { "continuation-token": token } : {}) });
      const res = await get(`${endpoint.replace(/\/$/, "")}/${bucket}?${q}`);
      if (!res.ok) return { setUp: true, ok: false };
      const xml = await res.text();
      for (const m of xml.matchAll(/<Contents>([\s\S]*?)<\/Contents>/g)) {
        const at = new Date(m[1].match(/<LastModified>([^<]+)/)?.[1] || 0);
        if (!newest || at > newest.at) newest = { at, size: Number(m[1].match(/<Size>(\d+)/)?.[1] || 0) };
      }
      token = xml.match(/<NextContinuationToken>([^<]+)/)?.[1] || "";
      if (!token) break;
    }
    return { setUp: true, ok: true, at: newest ? newest.at.toISOString() : null, size: newest?.size || 0, stale: !newest || now - newest.at > STALE_HOURS * 3600000 };
  } catch {
    return { setUp: true, ok: false };
  }
}

async function client(accessKeyId, secretAccessKey) {
  const { AwsClient } = await import("aws4fetch");
  const aws = new AwsClient({ accessKeyId, secretAccessKey, service: "s3", region: "auto" });
  return (url) => aws.fetch(url, { signal: AbortSignal.timeout(8000) });
}

let seen = { at: 0, value: null };
/** lastBackup() for pages that are opened often: the bucket is read at most every 10 minutes. */
async function cachedBackup() {
  if (!seen.value?.setUp || Date.now() - seen.at > 600000) seen = { at: Date.now(), value: await lastBackup() };
  return seen.value;
}

module.exports = { cachedBackup, lastBackup, STALE_HOURS };
