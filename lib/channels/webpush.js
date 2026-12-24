// lib/channels/webpush.js — Notification channel: web push to every browser the broker turned it on in
"use strict";

const webpush = require("web-push");
const { getConfig } = require("../../config");
const { liveSession } = require("../liveSession");

const name = "webpush";
const TIMEOUT_MS = 10000; // a push service not answering must not hold the notification job
let sender = (sub, payload, opts) => webpush.sendNotification(sub, payload, opts);

/** Test hook: replace the push sender ((subscription, payload, opts) → Promise). */
function setSenderForTests(fn) {
  sender = fn || ((sub, payload, opts) => webpush.sendNotification(sub, payload, opts));
}

const configured = (cfg = getConfig().webPush) => Boolean(cfg.publicKey && cfg.privateKey);

// Push payloads leave our servers (browser vendors' push services): no phone numbers, ever (P3).
const scrub = (s, max) =>
  String(s || "")
    .replace(/[+\d٠-٩][\d٠-٩\s\-().]{6,}[\d٠-٩]/g, "••")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, max);

/** The exact JSON a browser receives: a title, a short body and an /app/ URL. */
function payloadOf(message) {
  const p = message.push || {};
  const url = typeof message.url === "string" && message.url.startsWith("/app/") ? message.url : "/app/notifications";
  return JSON.stringify({ title: scrub(p.title || message.title, 80), body: scrub(p.body ?? "", 140), url, ...(/^\d+$/.test(String(message.id || "")) ? { id: String(message.id) } : {}) });
}

/**
 * @param {Object} broker
 * @param {Object} message - { title, body, url, push: { title, body } }
 * @param {Object} deps - { pool }
 * @returns {Promise<{ ok: boolean, sent?: number, error?: string }>}
 */
async function send(broker, message, { pool }) {
  const cfg = getConfig().webPush;
  if (!configured(cfg)) return { ok: false, error: "not_configured" };
  const { rows } = await pool.query(
    `SELECT p.id, p.endpoint, p.p256dh, p.auth FROM push_subscriptions p WHERE p.broker_id = $1 AND p.agency_id = $2 AND ${liveSession("p")} ORDER BY p.id`,
    [broker.id, broker.agency_id]
  );
  if (!rows.length) return { ok: false, error: "no_subscription" };
  const payload = payloadOf(message);
  const opts = { TTL: 6 * 3600, timeout: TIMEOUT_MS, urgency: "normal", vapidDetails: { subject: cfg.subject, publicKey: cfg.publicKey, privateKey: cfg.privateKey } };
  let sent = 0;
  let retryable = false; // some subscription failed for a reason that may pass (rate limit, push service down, no answer)
  let status = null;
  for (const s of rows) {
    try {
      await sender({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, payload, opts);
      sent++;
      await pool.query("UPDATE push_subscriptions SET last_ok_at = NOW(), failed_count = 0 WHERE id = $1", [s.id]);
    } catch (err) {
      // 404/410: the browser dropped the subscription; anything else counts as a failure.
      if (err && (err.statusCode === 404 || err.statusCode === 410)) {
        await pool.query("DELETE FROM push_subscriptions WHERE id = $1", [s.id]);
      } else {
        status = err?.statusCode || status;
        if (retryableStatus(err?.statusCode)) retryable = true;
        await pool.query("UPDATE push_subscriptions SET failed_count = failed_count + 1 WHERE id = $1", [s.id]).catch(() => {});
      }
    }
  }
  if (sent) return { ok: true, sent };
  // Every subscription was dropped (404/410) → "no_subscription": nothing left to send to, so nothing to retry.
  return { ok: false, error: retryable || status ? `webpush_${status || "network"}` : "no_subscription", retryable };
}

/** 429, 5xx or no HTTP status at all (network, timeout) may pass on a second try; other 4xx will not. */
const retryableStatus = (code) => !code || code === 429 || code >= 500;

module.exports = { name, send, payloadOf, configured, setSenderForTests };
