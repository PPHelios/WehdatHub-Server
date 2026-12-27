// services/mobileBiometric.js — Mobile biometric re-sign-in keys. Tokens are random 32-byte base64url strings stored
// only as SHA-256 hashes; the phone keeps the raw token in Keychain/Keystore gated by biometrics/passcode.
"use strict";

const crypto = require("crypto");
const WebAuth = require("../lib/webAuth");

const BIOMETRIC_TTL_DAYS = 90;
const MAX_KEYS_PER_BROKER = 5;
const looksLikeToken = (t) => typeof t === "string" && /^[A-Za-z0-9_-]{20,100}$/.test(t);

const cleanLabel = (v) => {
  const s = String(v || "").trim().slice(0, 120);
  return s || null;
};

/**
 * Issues a new biometric sign-in token for the broker (valid 90 days, rolling on use).
 * Keeps at most MAX_KEYS_PER_BROKER active keys per broker by revoking the oldest ones.
 */
async function register(pool, broker, { deviceLabel = null } = {}) {
  const biometricToken = crypto.randomBytes(32).toString("base64url");
  const hash = WebAuth.sha256(biometricToken);
  const label = cleanLabel(deviceLabel);

  // Revoke oldest active keys so after inserting this one the broker has at most MAX_KEYS_PER_BROKER active keys.
  await pool.query(
    `UPDATE mobile_biometric_keys
     SET revoked_at = NOW()
     WHERE id IN (
       SELECT id FROM mobile_biometric_keys
       WHERE broker_id = $1 AND revoked_at IS NULL
       ORDER BY last_used_at DESC, id DESC
       OFFSET $2
     )`,
    [broker.id, MAX_KEYS_PER_BROKER - 1]
  );

  const { rows } = await pool.query(
    `INSERT INTO mobile_biometric_keys (broker_id, agency_id, token_hash, device_label, expires_at)
     VALUES ($1, $2, $3, $4, NOW() + make_interval(days => $5))
     RETURNING expires_at`,
    [broker.id, broker.agency_id, hash, label, BIOMETRIC_TTL_DAYS]
  );

  return { biometricToken, expiresAt: rows[0].expires_at };
}

/**
 * Verifies a biometric token, extends its rolling expiry, and returns the active broker.
 * Returns null if missing, malformed, revoked, expired, or belonging to an inactive broker.
 */
async function verify(pool, biometricToken) {
  if (!looksLikeToken(biometricToken)) return null;
  const hash = WebAuth.sha256(biometricToken);
  const { rows } = await pool.query(
    `UPDATE mobile_biometric_keys k
     SET last_used_at = NOW(),
         expires_at = NOW() + make_interval(days => $2)
     FROM brokers b
     WHERE k.token_hash = $1
       AND k.broker_id = b.id
       AND k.revoked_at IS NULL
       AND k.expires_at > NOW()
       AND b.is_active = true
     RETURNING b.id, b.agency_id, b.name, b.phone_number, b.phone_normalized, b.role, b.preferred_lang`,
    [hash, BIOMETRIC_TTL_DAYS]
  );
  return rows[0] ? { broker: rows[0] } : null;
}

/** Revokes a single biometric token (optionally scoped to brokerId). */
async function revoke(pool, biometricToken, brokerId = null) {
  if (!looksLikeToken(biometricToken)) return 0;
  const hash = WebAuth.sha256(biometricToken);
  const { rowCount } = brokerId
    ? await pool.query(
        "UPDATE mobile_biometric_keys SET revoked_at = NOW() WHERE token_hash = $1 AND broker_id = $2 AND revoked_at IS NULL",
        [hash, brokerId]
      )
    : await pool.query(
        "UPDATE mobile_biometric_keys SET revoked_at = NOW() WHERE token_hash = $1 AND revoked_at IS NULL",
        [hash]
      );
  return rowCount || 0;
}

/** Revokes every active biometric key of a broker (used on sign out of all devices). */
async function revokeAll(pool, brokerId) {
  const { rowCount } = await pool.query(
    "UPDATE mobile_biometric_keys SET revoked_at = NOW() WHERE broker_id = $1 AND revoked_at IS NULL",
    [brokerId]
  );
  return rowCount || 0;
}

module.exports = {
  BIOMETRIC_TTL_DAYS,
  MAX_KEYS_PER_BROKER,
  register,
  verify,
  revoke,
  revokeAll
};
