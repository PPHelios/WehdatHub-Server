// lib/webAuth.js — Magic-link sign-in and 10-day web sessions (SESSION_DAYS). Tokens and session ids are random,
// sent once, and stored only as SHA-256 hashes; a leaked database row cannot sign anyone in.
"use strict";

const crypto = require("crypto");
const { normalizeDigits } = require("./text");
const { isDemoBroker } = require("./testRole");
const { withTransaction } = require("./db");

const LOGIN_TOKEN_TTL_MINUTES = 15;
const LOGIN_CODE_TTL_MINUTES = 5;
const SESSION_DAYS = 10; // Haytham 2026-11-06: 10 days, no idle timeout (audit logs cover the risk)
const MAX_SESSIONS_PER_BROKER = 3; // phone + tablet + laptop; a 4th sign-in ends the least recently used session
const TOUCH_EVERY_MS = 5 * 60 * 1000;

const sha256 = (s) => crypto.createHash("sha256").update(String(s)).digest("hex");
const randomToken = (bytes = 32) => crypto.randomBytes(bytes).toString("base64url");
const codeHash = (brokerId, code) => sha256(`code:${brokerId}:${code}`);
const looksLikeToken = (t) => typeof t === "string" && /^[A-Za-z0-9_-]{20,100}$/.test(t);

/** Constant-time string comparison (false for different lengths). */
function safeEqual(a, b) {
  const x = Buffer.from(String(a ?? ""));
  const y = Buffer.from(String(b ?? ""));
  return x.length === y.length && x.length > 0 && crypto.timingSafeEqual(x, y);
}

/**
 * New one-time login token for an active broker (valid 15 minutes). Returns the token itself;
 * only its hash is stored.
 * @param {"whatsapp"|"web"} channel - where the link was asked for
 */
async function issueLoginToken(pool, broker, { channel = "whatsapp" } = {}) {
  const token = randomToken();
  await pool.query("DELETE FROM web_login_tokens WHERE broker_id = $1 AND (expires_at < NOW() OR used_at IS NOT NULL)", [broker.id]);
  await pool.query(
    `INSERT INTO web_login_tokens (token_hash, broker_id, agency_id, channel, expires_at)
     VALUES ($1, $2, $3, $4, NOW() + make_interval(mins => $5))`,
    [sha256(token), broker.id, broker.agency_id, channel, LOGIN_TOKEN_TTL_MINUTES]
  );
  return token;
}

const ipHash = (ip) => (ip ? sha256(`ip:${ip}`) : null);

/**
 * A six-digit code for a broker to type on the website (valid 5 minutes, one use). Only its hash is stored.
 * A code asked for on a device remembers that request (requestId, ip): a new code replaces only that requester's older one.
 */
async function issueLoginCode(pool, broker, { requestId = null, ip = null } = {}) {
  const request = sessionHash(requestId);
  await pool.query(
    `DELETE FROM web_login_tokens WHERE broker_id = $1 AND channel = 'code'
       AND (expires_at < NOW() OR used_at IS NOT NULL OR (CASE WHEN $2::text IS NULL THEN request_hash IS NULL ELSE request_ip_hash = $3 END))`,
    [broker.id, request, ipHash(ip)]
  );
  for (let i = 0; i < 5; i++) {
    const code = String(crypto.randomInt(0, 1000000)).padStart(6, "0");
    const { rowCount } = await pool.query(
      `INSERT INTO web_login_tokens (token_hash, broker_id, agency_id, channel, expires_at, request_hash, request_ip_hash)
       VALUES ($1, $2, $3, 'code', NOW() + make_interval(mins => $4), $5, $6) ON CONFLICT (token_hash) DO NOTHING`,
      [codeHash(broker.id, code), broker.id, broker.agency_id, LOGIN_CODE_TTL_MINUTES, request, request ? ipHash(ip) : null]
    );
    if (rowCount) return code;
  }
  throw new Error("Could not issue a sign-in code");
}

// Which of a broker's live codes a typed code may match (lib/loginCodes.js): the ones this requester asked for, the ones
// asked for on no device (sent by the bot), or any.
const CODE_SCOPE = {
  own: "(t.request_hash = $3 OR ($3::text IS NULL AND t.request_ip_hash = $4::text))",
  open: "t.request_hash IS NULL",
  any: "true"
};

/** Uses a typed code once for this broker (atomically). Returns the active broker, or null. */
async function consumeLoginCode(pool, broker, code, { scope = "any", requestId = null, ip = null } = {}) {
  code = normalizeDigits(code).trim(); // Arabic-Indic digits typed on an Arabic keyboard
  if (!broker || !/^\d{6}$/.test(code)) return null;
  const { rows } = await pool.query(
    `UPDATE web_login_tokens t SET used_at = NOW()
     FROM brokers b
     WHERE t.token_hash = $1 AND t.broker_id = $2 AND t.channel = 'code' AND t.used_at IS NULL AND t.expires_at > NOW()
       AND CASE $5::text WHEN 'own' THEN ${CODE_SCOPE.own} WHEN 'open' THEN ${CODE_SCOPE.open} ELSE ${CODE_SCOPE.any} END
       AND b.id = t.broker_id AND b.is_active AND b.agency_id = t.agency_id
     RETURNING ${BROKER_COLS}`,
    [codeHash(broker.id, code), broker.id, sessionHash(requestId), ipHash(ip), scope]
  );
  // Signed in: the other codes still waiting for this person are of no use.
  if (rows[0]) await pool.query("DELETE FROM web_login_tokens WHERE broker_id = $1 AND channel = 'code' AND used_at IS NULL", [broker.id]);
  return rows[0] || null;
}

/**
 * Demo sign-in for store reviewers. Accepts one fixed code for the demo broker only.
 * Everything comes from the environment (never from the repository). Off by default.
 */
function demoLoginAccepted(env, broker, code) {
  if (!isDemoBroker(env, broker) || !env.DEMO_LOGIN_CODE) return false;
  return safeEqual(code, env.DEMO_LOGIN_CODE);
}

const BROKER_COLS ="b.id, b.agency_id, b.name, b.phone_number, b.phone_normalized, b.contact_phone, b.role, b.preferred_lang, b.is_active, b.avatar_path, b.email";

/** The broker a still-valid token belongs to, without using it (the confirm page). */
async function peekLoginToken(pool, token) {
  if (!looksLikeToken(token)) return null;
  const { rows } = await pool.query(
    `SELECT ${BROKER_COLS} FROM web_login_tokens t JOIN brokers b ON b.id = t.broker_id
     WHERE t.token_hash = $1 AND t.used_at IS NULL AND t.expires_at > NOW() AND b.is_active`,
    [sha256(token)]
  );
  return rows[0] || null;
}

/** Uses a token (once, atomically). Returns the active broker, or null. */
async function consumeLoginToken(pool, token) {
  if (!looksLikeToken(token)) return null;
  const { rows } = await pool.query(
    `UPDATE web_login_tokens t SET used_at = NOW()
     FROM brokers b
     WHERE t.token_hash = $1 AND t.used_at IS NULL AND t.expires_at > NOW()
       AND b.id = t.broker_id AND b.is_active AND b.agency_id = t.agency_id
     RETURNING ${BROKER_COLS}`,
    [sha256(token)]
  );
  return rows[0] || null;
}

/** Starts a 30-day session. Returns { sid, csrf, expiresAt }; the sid goes only into the cookie. */
async function createSession(pool, broker, { userAgent = null } = {}) {
  const sid = randomToken();
  const idHash = sha256(sid);
  const csrf = randomToken(24);
  const { rows } = await pool.query(
    `INSERT INTO web_sessions (id_hash, broker_id, agency_id, csrf_token, user_agent, expires_at)
     VALUES ($1, $2, $3, $4, $5, NOW() + make_interval(days => $6)) RETURNING expires_at`,
    [idHash, broker.id, broker.agency_id, csrf, userAgent ? String(userAgent).slice(0, 200) : null, SESSION_DAYS]
  );
  await pool.query(
    `UPDATE web_sessions
     SET revoked_at = NOW()
     WHERE id_hash IN (
       SELECT id_hash FROM web_sessions
       WHERE broker_id = $1 AND id_hash <> $2 AND revoked_at IS NULL AND expires_at > NOW()
       ORDER BY last_seen_at DESC, created_at DESC
       OFFSET $3
     )`,
    [broker.id, idHash, MAX_SESSIONS_PER_BROKER - 1]
  );
  return { sid, csrf, expiresAt: rows[0].expires_at };
}

/**
 * The signed-in broker for a session id: { broker, agency, csrf, expiresAt } or null when the
 * session is unknown, expired or revoked, or the broker was deactivated.
 */
async function getSession(pool, sid) {
  if (!looksLikeToken(sid)) return null;
  const { rows } = await pool.query(
    `SELECT s.csrf_token, s.expires_at, s.last_seen_at, s.created_at AS signed_in_at, ${BROKER_COLS},
            a.name AS agency_name, a.slug AS agency_slug, a.logo_url AS agency_logo_url, a.phone AS agency_phone
     FROM web_sessions s
     JOIN brokers b ON b.id = s.broker_id AND b.agency_id = s.agency_id
     JOIN agencies a ON a.id = b.agency_id
     WHERE s.id_hash = $1 AND s.revoked_at IS NULL AND s.expires_at > NOW() AND b.is_active`,
    [sha256(sid)]
  );
  const r = rows[0];
  if (!r) return null;
  if (Date.now() - new Date(r.last_seen_at).getTime() > TOUCH_EVERY_MS) {
    pool.query("UPDATE web_sessions SET last_seen_at = NOW() WHERE id_hash = $1", [sha256(sid)]).catch(() => {});
  }
  const { csrf_token, expires_at, last_seen_at, signed_in_at, agency_name, agency_slug, agency_logo_url, agency_phone, ...broker } = r;
  return {
    broker,
    agency: { id: broker.agency_id, name: agency_name, slug: agency_slug, logo_url: agency_logo_url ? require("./supabase").photoUrl(agency_logo_url) : null, phone: agency_phone },
    csrf: csrf_token,
    expiresAt: expires_at,
    signedInAt: signed_in_at
  };
}

async function revokeSession(pool, sid) {
  if (!looksLikeToken(sid)) return;
  await pool.query("UPDATE web_sessions SET revoked_at = NOW() WHERE id_hash = $1 AND revoked_at IS NULL", [sha256(sid)]);
}

/** "Sign out of all devices": every session of the broker ends, with its phones, browsers and unused sign-in links and codes. Returns how many sessions ended. */
async function revokeAllSessions(pool, brokerId) {
  return withTransaction(pool, async (client) => {
    const { rowCount } = await client.query("UPDATE web_sessions SET revoked_at = NOW() WHERE broker_id = $1 AND revoked_at IS NULL AND expires_at > NOW()", [brokerId]);
    await client.query("DELETE FROM web_login_tokens WHERE broker_id = $1", [brokerId]);
    await client.query("DELETE FROM device_tokens WHERE broker_id = $1", [brokerId]);
    await client.query("DELETE FROM push_subscriptions WHERE broker_id = $1", [brokerId]);
    return rowCount;
  });
}

/** What a phone or browser registered for alerts keeps of its session (lib/liveSession.js); null for anything that is not a token. */
const sessionHash = (sid) => (looksLikeToken(sid) ? sha256(sid) : null);

module.exports = {
  LOGIN_CODE_TTL_MINUTES,
  issueLoginCode,
  consumeLoginCode,
  demoLoginAccepted,
  LOGIN_TOKEN_TTL_MINUTES,
  SESSION_DAYS,
  MAX_SESSIONS_PER_BROKER,
  sha256,
  randomToken,
  safeEqual,
  issueLoginToken,
  peekLoginToken,
  consumeLoginToken,
  createSession,
  getSession,
  revokeSession,
  revokeAllSessions,
  sessionHash
};
