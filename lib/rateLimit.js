// lib/rateLimit.js — Fixed-window rate limits stored in Postgres (shared by every pod and deploy)
"use strict";

const ViewGuard = require("./viewGuard");

/**
 * Counts one hit in the current window of a bucket and says whether it is allowed.
 * @param {Object} pool
 * @param {string} bucket - e.g. "login_request:ip:1.2.3.4"
 * @param {Object} opts - { limit, windowSec }
 * @returns {Promise<{ allowed: boolean, hits: number, retryAfterSec: number }>}
 */
async function hit(pool, bucket, { limit, windowSec, cost = 1 }) {
  // Viewing another agency is read-only: nothing is counted there, so no bucket is written (the view guard would refuse it).
  if (ViewGuard.active()) return { allowed: true, hits: 0, retryAfterSec: windowSec };
  const now = Date.now();
  const start = Math.floor(now / (windowSec * 1000)) * windowSec * 1000;
  const { rows } = await pool.query(
    `INSERT INTO web_rate_limits (bucket, window_start, hits) VALUES ($1, $2, $3)
     ON CONFLICT (bucket, window_start) DO UPDATE SET hits = web_rate_limits.hits + $3
     RETURNING hits`,
    [bucket, new Date(start).toISOString(), Math.max(1, Math.floor(cost))]
  );
  const hits = Number(rows[0].hits);
  return { allowed: hits <= limit, hits, retryAfterSec: Math.max(1, Math.ceil((start + windowSec * 1000 - now) / 1000)) };
}

/** App API gate: counts one hit; true when allowed, else sends the 429 ({ error: "rate_limited" } and Retry-After) and returns false. */
async function apiGate(pool, res, bucket, limit) {
  const gate = await hit(pool, bucket, limit);
  if (gate.allowed) return true;
  res.status(429).set("Retry-After", String(gate.retryAfterSec)).json({ error: "rate_limited" });
  return false;
}

/** Old windows are swept hourly by lib/jobs.js (nothing reads them), not on a request. */
const sweep = (pool) => pool.query("DELETE FROM web_rate_limits WHERE window_start < NOW() - INTERVAL '2 days'");

// Limits of the web app (per bucket key).
const LIMITS = {
  loginRequestIp: { limit: 20, windowSec: 3600 },
  loginRequestPhone: { limit: 5, windowSec: 3600 },
  loginLinkBroker: { limit: 6, windowSec: 3600 },
  loginConfirmIp: { limit: 30, windowSec: 600 },
  searchBroker: { limit: 60, windowSec: 60 },
  extractBroker: { limit: 20, windowSec: 600 },
  publicPageIp: { limit: 120, windowSec: 60 },
  uploadBroker: { limit: 30, windowSec: 600 },
  crmWriteBroker: { limit: 120, windowSec: 60 },
  leadExportBroker: { limit: 10, windowSec: 3600 },
  apiReadBroker: { limit: 120, windowSec: 60 },
  // Search Helper AI calls per broker (lib/ai.js also caps concurrent helper calls per process).
  helperAiBroker: { limit: 20, windowSec: 60 }
};

module.exports = { hit, apiGate, sweep, LIMITS };
