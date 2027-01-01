// lib/channels/apppush.js — Notification channel: alerts to the mobile app through Firebase Cloud Messaging (HTTP v1).
// The phone's token is saved by POST /api/v1/devices. Like web push, a payload carries a title and a short body with no phone numbers.
"use strict";

const crypto = require("crypto");
const { getConfig } = require("../../config");
const { liveSession } = require("../liveSession");

const name = "apppush";
const SCOPE = "https://www.googleapis.com/auth/firebase.messaging";
const TIMEOUT_MS = 10000; // Google not answering must not hold the notification job
let tokenCache = null;
// Only phones whose sign-in still stands (signed out, expired and revoked sessions get nothing).
const LIVE_PHONES = `SELECT d.id, d.token, d.platform FROM device_tokens d WHERE d.broker_id = $1 AND d.agency_id = $2 AND ${liveSession("d")} ORDER BY d.id`;

const b64 = (x) => Buffer.from(typeof x === "string" ? x : JSON.stringify(x)).toString("base64url");

/** A short-lived Google access token from the service account (signed JWT, RS256). */
async function accessToken(sa, fetchFn = fetch) {
  if (tokenCache && tokenCache.exp > Date.now() + 60000 && tokenCache.email === sa.clientEmail) return tokenCache.token;
  const now = Math.floor(Date.now() / 1000);
  const head = b64({ alg: "RS256", typ: "JWT" });
  const claim = b64({ iss: sa.clientEmail, scope: SCOPE, aud: "https://oauth2.googleapis.com/token", iat: now, exp: now + 3600 });
  const sig = crypto.sign("RSA-SHA256", Buffer.from(`${head}.${claim}`), sa.privateKey).toString("base64url");
  const res = await fetchFn("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion: `${head}.${claim}.${sig}` }),
    signal: AbortSignal.timeout(TIMEOUT_MS)
  });
  const j = await res.json().catch(() => ({}));
  if (!res.ok || !j.access_token) throw new Error("fcm_auth_failed");
  tokenCache = { token: j.access_token, exp: Date.now() + (Number(j.expires_in) || 3600) * 1000, email: sa.clientEmail };
  return tokenCache.token;
}

/** One message to one phone → { ok } or { gone: true } when Firebase says the token is dead. */
let sender = async (sa, token, payload) => {
  const bearer = await accessToken(sa); // before the send's own timeout starts
  const shown = !payload.quiet && !payload.dataOnly;
  const message = {
    token,
    ...(shown ? { notification: { title: payload.title, body: payload.body } } : {}),
    ...(shown || payload.sound ? { apns: { payload: { aps: { sound: "default" } } } } : {}),
    data: payload.data,
    android: { priority: "high", ...(shown ? { notification: { channel_id: "general", visibility: "PRIVATE", sound: "default" } } : {}) }
  };
  const res = await fetch(`https://fcm.googleapis.com/v1/projects/${sa.projectId}/messages:send`, {
    method: "POST",
    signal: AbortSignal.timeout(TIMEOUT_MS),
    headers: { Authorization: `Bearer ${bearer}`, "Content-Type": "application/json" },
    // A quiet message (read sync) has data only: the phone shows nothing, the app updates its tray and icon number.
    // A lead alert with buttons is data only too (Android): the app shows it itself, with Call and "I reached them".
    body: JSON.stringify({ message })
  });
  if (res.ok) return { ok: true };
  // 404 = the token is unregistered (dead). 400 is a bad request (our payload or a malformed token), not proof the phone is gone.
  if (res.status === 404) return { gone: true };
  throw Object.assign(new Error(`fcm_${res.status}`), { status: res.status });
};

// A token Firebase keeps refusing as malformed (400) is dropped after this many failures in a row.
const MAX_BAD_TOKEN_FAILS = 5;
/**
 * iOS does not wake the app for a data-only alert, so an iPhone gets the lead alert as a normal notification
 * (no buttons; a tap opens the lead). Android draws it itself, with the buttons.
 */
const forPhone = (payload, platform) => {
  if (platform !== "ios") return payload;
  const out = payload.dataOnly ? { ...payload, dataOnly: false, sound: true } : { ...payload };
  if (out.body) out.body = forIphone(out.body);
  if (out.data?.body) out.data = { ...out.data, body: forIphone(out.data.body) };
  return out;
};
// Apple does not allow sending people to another way to pay: these lines are left out on iPhones (other channels keep them).
const WEB_PAY_LINES = /\s*(التجديد من الموقع\.|ترقية الباقة من الموقع\.|Renewals happen on the website\.|Plan upgrades happen on the website\.)/g;
const forIphone = (text) => String(text || "").replace(WEB_PAY_LINES, "");

/** 429, 5xx or no HTTP status at all (network, auth token fetch) may pass on a second try. */
const retryableStatus = (code) => !code || code === 429 || code >= 500;

/** Test hook: replace the sender ((serviceAccount, token, payload) → Promise<{ok}|{gone}>). */
function setSenderForTests(fn) {
  tokenCache = null;
  sender = fn;
}

const scrub = (s, max) =>
  String(s || "")
    .replace(/[+\d٠-٩][\d٠-٩\s\-().]{6,}[\d٠-٩]/g, "••")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, max);

/** What the phone shows, and the screen it opens (a lead ref or unit code only; never a number). */
function payloadOf(message) {
  const p = message.push || {};
  const url = typeof message.url === "string" && message.url.startsWith("/app/") ? message.url : "/app/notifications";
  const title = scrub(p.title || message.title, 80);
  const body = scrub(p.body ?? "", 140);
  const b = p.buttons;
  // The inbox row this push is for, so a tap can mark it read (a grouped push has none).
  const nid = /^\d+$/.test(String(message.id || "")) ? { nid: String(message.id) } : {};
  if (b?.kind === "lead" && /^[A-Za-z0-9-]{1,40}$/.test(String(b.ref || ""))) {
    return { title, body, dataOnly: true, data: { url, kind: "lead_alert", ref: String(b.ref), title, body, call: scrub(b.call, 20), reached: scrub(b.reached, 30), ...nid } };
  }
  return { title, body, data: { url, ...nid } };
}

/**
 * @param {Object} broker
 * @param {Object} message - { title, body, url, push: { title, body } }
 * @param {Object} deps - { pool }
 * @returns {Promise<{ ok: boolean, sent?: number, error?: string }>}
 */
async function send(broker, message, { pool }) {
  const sa = getConfig().appPush.serviceAccount;
  if (!sa) return { ok: false, error: "not_configured" };
  const { rows } = await pool.query(LIVE_PHONES, [broker.id, broker.agency_id]);
  if (!rows.length) return { ok: false, error: "no_device" };
  const payload = payloadOf(message);
  let sent = 0;
  let gone = 0;
  let retryable = false;
  let status = null;
  for (const d of rows) {
    try {
      const r = await sender(sa, d.token, forPhone(payload, d.platform));
      if (r.gone) {
        gone++;
        await pool.query("DELETE FROM device_tokens WHERE id = $1", [d.id]);
      } else {
        sent++;
        await pool.query("UPDATE device_tokens SET last_ok_at = NOW(), failed_count = 0 WHERE id = $1", [d.id]);
      }
    } catch (err) {
      status = err?.status || status;
      if (retryableStatus(err?.status)) retryable = true;
      const n = await pool.query("UPDATE device_tokens SET failed_count = failed_count + 1 WHERE id = $1 RETURNING failed_count", [d.id]).catch(() => null);
      if (err?.status === 400 && n?.rows[0]?.failed_count >= MAX_BAD_TOKEN_FAILS) await pool.query("DELETE FROM device_tokens WHERE id = $1", [d.id]).catch(() => {});
    }
  }
  if (sent) return { ok: true, sent };
  // Every token was unregistered (404): nothing left to send to, nothing to retry.
  if (gone === rows.length) return { ok: false, error: "no_device", retryable: false };
  return { ok: false, error: `apppush_${status || "network"}`, retryable };
}

/**
 * Read sync: a quiet data-only message to every phone of the broker after they read or delete notifications anywhere,
 * so the app can clear its tray and set the icon number. Best effort: dead tokens are dropped, nothing is retried.
 * @param {Object} broker
 * @param {{ unread: number }} state
 * @param {Object} deps - { pool }
 */
async function sendQuiet(broker, { unread }, { pool }) {
  const sa = getConfig().appPush.serviceAccount;
  if (!sa) return { ok: false, error: "not_configured" };
  const { rows } = await pool.query(LIVE_PHONES, [broker.id, broker.agency_id]);
  if (!rows.length) return { ok: false, error: "no_device" };
  const payload = { quiet: true, data: { kind: "read_sync", unread: String(Math.max(0, Number(unread) || 0)) } };
  let sent = 0;
  for (const d of rows) {
    const r = await sender(sa, d.token, payload).catch(() => null);
    if (r?.gone) await pool.query("DELETE FROM device_tokens WHERE id = $1", [d.id]).catch(() => {});
    else if (r?.ok) sent++;
  }
  return { ok: sent > 0, sent };
}

module.exports = { name, send, sendQuiet, payloadOf, setSenderForTests, forIphone };
