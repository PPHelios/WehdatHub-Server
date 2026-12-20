// services/trialSignup.js — Self-serve trial signup (Phase 5): no owner approval, no card, no SMS provider.
// 1. start(): the website form (agency, name, Egyptian mobile) stores a pending signup (hashed one-time token, 15 minutes)
//    and returns the bot deep link t.me/<bot>?start=su_<token>.
// 2. begin(): the bot's /start su_<token> ties the pending signup to the Telegram account and asks for the contact share.
// 3. verifyContact(): the OTP equivalent. The shared contact must be the sender's own (contact.user_id == from.id) and its
//    number must equal the typed one. Wrong shares count as attempts (5 max). On success one transaction creates the
//    approved agency on the 14-day `trial` plan, its owner broker (linked to that Telegram account) and the trial_claims row.
// One trial per phone AND per Telegram id, ever (trial_claims has a unique index on each; rows outlive the agency).
// Telegram is free, so the "code" is the platform-verified contact: there is no code to send or hash; only the start token
// (hashed, 15 minutes) and the attempt counter (5) guard it.
// Signup stays behind the owner's existing open/closed switch (services/signup.js isOpen).
"use strict";

const crypto = require("crypto");
const Phone = require("../domain/phone");
const Signup = require("./signup");
const Plans = require("../domain/plans");
const TgLink = require("../lib/tgLink");
const Referrals = require("./referrals");
const { withTransaction } = require("../lib/db");
const { getConfig } = require("../config");

const DAY = 24 * 3600 * 1000;
const TOKEN_PREFIX = "su_";
const LOGIN_TOKEN_PREFIX = "li_";
const TTL_MS = 15 * 60 * 1000;
const MAX_ATTEMPTS = 5;
const LIMITS = { ip: { limit: 5, windowSec: 3600 }, phone: { limit: 3, windowSec: 3600 }, global: { limit: 500, windowSec: 86400 } };
const sha256 = (s) => crypto.createHash("sha256").update(String(s)).digest("hex");
const isLoginToken = (t) => typeof t === "string" && /^li_[A-Za-z0-9_-]{20,60}$/.test(t);

/** Rate gates shared by the app API and the web form: per IP, per phone, and a global daily cap. { allowed, retryAfterSec } */
async function gate(pool, ip, phoneDigits) {
  const RateLimit = require("../lib/rateLimit");
  const buckets = [[`signup:ip:${ip}`, LIMITS.ip], ...(phoneDigits ? [[`signup:phone:${phoneDigits}`, LIMITS.phone]] : []), ["signup:global", LIMITS.global]];
  for (const [bucket, lim] of buckets) {
    const g = await RateLimit.hit(pool, bucket, lim);
    if (!g.allowed) return g;
  }
  return { allowed: true };
}

/** True when a /start payload belongs to a self sign-up (not a broker link token). */
const isSignupToken = (t) => typeof t === "string" && /^su_[A-Za-z0-9_-]{20,60}$/.test(t);

/** Has this phone (digits, 2010...) or Telegram id already used its one trial? */
async function claimed(db, { phone, telegramId }) {
  const e164 = phone ? `+${phone}` : null;
  const { rows } = await db.query("SELECT phone_e164, telegram_id FROM trial_claims WHERE phone_e164 = $1 OR telegram_id = $2 LIMIT 1", [e164, telegramId ?? null]);
  return rows[0] || null;
}

/**
 * Website step. { ok, token, url } or { error: agency|name|phone|referral|phone_taken|trial_used|telegram_off }.
 * @param {Object} input - { agency, name, phone, lang, referral }
 */
async function start(pool, input = {}, { now = new Date(), username = getConfig().telegram.botUsername, waNumber = process.env.WHATSAPP_BUSINESS_PHONE || "" } = {}) {
  const agencyName = String(input.agency || "").trim().slice(0, 120);
  const name = String(input.name || "").trim().slice(0, 80);
  const digits = Phone.normalizePhone(input.phone);
  const lang = input.lang === "en" ? "en" : "ar";
  const tier = input.tier === "team" ? "team" : "solo";
  const channel = input.channel === "whatsapp" ? "whatsapp" : "telegram";
  const settings = await Signup.trialSettings(pool);
  if (!settings.enabled || !settings.tiers[tier].enabled) return { error: "closed" };
  if (!agencyName) return { error: "agency" };
  if (!name) return { error: "name" };
  if (!digits || !Phone.isEgyptMobile(digits)) return { error: "phone" };
  const referrer = input.referral ? await Referrals.agencyByCode(pool, input.referral) : null;
  if (input.referral && !referrer) return { error: "referral" };
  const waDigits = Phone.normalizePhone(waNumber);
  if (channel === "telegram" && !TgLink.startLink(username, "x")) return { error: "telegram_off" };
  if (channel === "whatsapp" && !waDigits) return { error: "whatsapp_off" };
  if (await claimed(pool, { phone: digits })) return { error: "trial_used" };
  const { rows: taken } = await pool.query("SELECT 1 FROM brokers WHERE phone_normalized = $1", [digits]);
  if (taken.length) return { error: "phone_taken" };
  const token = TOKEN_PREFIX + crypto.randomBytes(24).toString("base64url");
  const pollToken = channel === "whatsapp" ? crypto.randomBytes(24).toString("base64url") : undefined;
  await pool.query("DELETE FROM trial_signups WHERE phone_e164 = $1 AND used_at IS NULL", [`+${digits}`]);
  await pool.query(
    `WITH signup AS (
       INSERT INTO trial_signups (token_hash, poll_token_hash, phone_e164, agency_name, owner_name, lang, referred_by, expires_at, tier)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING id
     )
     INSERT INTO trial_funnel (signup_id, tier, offered_days, offered_credits, started_at)
     SELECT id, $9, $10, $11, $12 FROM signup`,
    [sha256(token), pollToken ? sha256(pollToken) : null, `+${digits}`, agencyName, name, lang, referrer ? referrer.id : null, new Date(now.getTime() + TTL_MS).toISOString(), tier,
      settings.tiers[tier].days, settings.tiers[tier].credits, now.toISOString()]
  );
  const url = channel === "whatsapp"
    ? `https://wa.me/${waDigits}?text=${encodeURIComponent(`VERIFY ${token}`)}`
    : TgLink.startLink(username, token);
  return { ok: true, token, pollToken, channel, url, phone: `+${digits}` };
}

/** Bot step 1: /start su_<token>. { ok, signup } or { error: invalid|expired|locked|trial_used|has_account }. */
async function begin(pool, token, ids, { now = new Date() } = {}) {
  if (!isSignupToken(token)) return { error: "invalid" };
  const { rows } = await pool.query("SELECT * FROM trial_signups WHERE token_hash = $1 AND used_at IS NULL", [sha256(token)]);
  const s = rows[0];
  if (!s) return { error: "invalid" };
  if (new Date(s.expires_at) <= now) return { error: "expired" };
  if (s.attempts >= MAX_ATTEMPTS) return { error: "locked" };
  if (await claimed(pool, { telegramId: ids.userId })) return { error: "trial_used" };
  if (await TgLink.findBroker(pool, ids.userId)) return { error: "has_account" };
  await pool.query(
    `WITH signup AS (
       UPDATE trial_signups SET telegram_id = $2, chat_id = $3 WHERE id = $1 AND used_at IS NULL RETURNING id
     )
     UPDATE trial_funnel SET telegram_opened_at = COALESCE(telegram_opened_at, $4)
     WHERE signup_id = (SELECT id FROM signup)`,
    [s.id, ids.userId, ids.chatId, now.toISOString()]
  );
  return { ok: true, signup: s };
}

/** The open signup a Telegram user started (null when none): the next contact share belongs to it. */
async function pendingFor(pool, userId) {
  const { rows } = await pool.query("SELECT * FROM trial_signups WHERE telegram_id = $1 AND used_at IS NULL ORDER BY id DESC LIMIT 1", [userId]);
  return rows[0] || null;
}

async function activateSignup(pool, s, { telegramUserId = null, telegramChatId = null, now = new Date() } = {}) {
  const digits = s.phone_e164.slice(1);
  try {
    return await withTransaction(pool, async (client) => {
      const current = await client.query("SELECT id FROM trial_signups WHERE id = $1 AND used_at IS NULL FOR UPDATE", [s.id]);
      if (!current.rows.length) return { error: "invalid" };
      const settings = await Signup.trialSettings(client);
      const tier = settings.tiers[s.tier || "solo"];
      if (!settings.enabled || !tier.enabled) return { error: "closed" };
      const trialEnds = new Date(now.getTime() + tier.days * DAY).toISOString();
      if (await claimed(client, { phone: digits, telegramId: telegramUserId })) return { error: "trial_used" };
      const takenSql = telegramUserId !== null
        ? "SELECT 1 FROM brokers WHERE phone_normalized = $1 OR telegram_user_id = $2"
        : "SELECT 1 FROM brokers WHERE phone_normalized = $1";
      const takenArgs = telegramUserId !== null ? [digits, telegramUserId] : [digits];
      const { rows: taken } = await client.query(takenSql, takenArgs);
      if (taken.length) return { error: "phone_taken" };
      const { rows: a } = await client.query(
        `INSERT INTO agencies (name, plan, pilot, approval, trial_ends_at, signed_up_at, referred_by, trial_ai_credits) VALUES ($1, $2, false, 'approved', $3, $4, $5, $6)
         RETURNING id, name, slug, trial_ends_at`,
        [s.agency_name, s.tier === "team" ? "trial_team" : Plans.TRIAL.plan, trialEnds, now.toISOString(), s.referred_by, tier.credits]
      );
      const { rows: b } = await client.query(
        `INSERT INTO brokers (agency_id, phone_number, name, role, preferred_lang, is_active, telegram_user_id, telegram_chat_id, telegram_linked_at)
         VALUES ($1, $2, $3, 'owner', $4, true, $5, $6, ${telegramUserId !== null ? "NOW()" : "NULL"})
         RETURNING id, agency_id, name, phone_number, phone_normalized, role, preferred_lang, is_active, telegram_user_id, telegram_chat_id`,
        [a[0].id, digits, s.owner_name, s.lang, telegramUserId, telegramChatId]
      );
      await client.query("INSERT INTO trial_claims (phone_e164, telegram_id, agency_id) VALUES ($1, $2, $3)", [s.phone_e164, telegramUserId, a[0].id]);
      await client.query("UPDATE trial_signups SET used_at = NOW(), verified_broker_id = $2 WHERE id = $1", [s.id, telegramUserId === null ? b[0].id : null]);
      await client.query(
        "UPDATE trial_funnel SET verified_at = $2, agency_id = $3, granted_days = $4, granted_credits = $5 WHERE signup_id = $1",
        [s.id, now.toISOString(), a[0].id, tier.days, tier.credits]
      );
      return { ok: true, agency: a[0], broker: b[0], trialDays: tier.days };
    });
  } catch (e) {
    if (e && e.code === "23505") return { error: "trial_used" }; // a concurrent claim won the unique index
    throw e;
  }
}

/**
 * Bot step 2: the shared contact. { ok, agency, broker } or
 * { error: none|expired|locked|not_own|mismatch|trial_used|phone_taken }. not_own and mismatch use up one of the 5 attempts.
 */
async function verifyContact(pool, contact, ids, { now = new Date() } = {}) {
  const s = await pendingFor(pool, ids.userId);
  if (!s) return { error: "none" };
  if (new Date(s.expires_at) <= now) return { error: "expired" };
  if (s.attempts >= MAX_ATTEMPTS) return { error: "locked" };
  const fail = async (error) => {
    const { rows } = await pool.query("UPDATE trial_signups SET attempts = attempts + 1 WHERE id = $1 RETURNING attempts", [s.id]);
    return { error: rows[0].attempts >= MAX_ATTEMPTS ? "locked" : error };
  };
  if (!contact || contact.user_id === undefined || Number(contact.user_id) !== Number(ids.userId)) return fail("not_own");
  const shared = Phone.normalizePhone(contact.phone_number);
  if (!shared || `+${shared}` !== s.phone_e164) return fail("mismatch");
  return activateSignup(pool, s, { telegramUserId: ids.userId, telegramChatId: ids.chatId, now });
}

/**
 * WhatsApp send-first fallback: broker sends "VERIFY <token>" from their own WhatsApp number.
 * Verifies senderPhone matches the pending signup and returns { ok, agency, broker, trialDays }.
 */
async function verifyWhatsApp(pool, token, senderPhone, { now = new Date() } = {}) {
  if (!isSignupToken(token)) return { error: "invalid" };
  const { rows } = await pool.query("SELECT * FROM trial_signups WHERE token_hash = $1 AND used_at IS NULL", [sha256(token)]);
  const s = rows[0];
  if (!s) return { error: "invalid" };
  if (new Date(s.expires_at) <= now) return { error: "expired" };
  if (s.attempts >= MAX_ATTEMPTS) return { error: "locked" };
  const shared = Phone.normalizePhone(senderPhone);
  if (!shared || `+${shared}` !== s.phone_e164) {
    const { rows: inc } = await pool.query("UPDATE trial_signups SET attempts = attempts + 1 WHERE id = $1 RETURNING attempts", [s.id]);
    return { error: inc[0].attempts >= MAX_ATTEMPTS ? "locked" : "mismatch" };
  }
  const result = await activateSignup(pool, s, { now });
  if (!result.ok) await pool.query("DELETE FROM trial_signups WHERE id = $1 AND used_at IS NULL", [s.id]);
  return result;
}

/** App poll for zero-outbound WhatsApp signup verification. Consumes poll_token_hash once verified. */
async function consumeVerifiedSignup(pool, pollToken, { now = new Date() } = {}) {
  if (typeof pollToken !== "string" || pollToken.length < 20) return { status: "expired" };
  const hash = sha256(pollToken);
  const { rows } = await pool.query(
    "SELECT id, verified_broker_id, expires_at, attempts, used_at FROM trial_signups WHERE poll_token_hash = $1 LIMIT 1",
    [hash]
  );
  const s = rows[0];
  if (!s) return { status: "expired" };
  if (s.attempts >= MAX_ATTEMPTS || new Date(s.expires_at) <= now) return { status: "expired" };
  if (s.verified_broker_id) {
    const { rows: claimed } = await pool.query(
      "UPDATE trial_signups SET poll_token_hash = NULL WHERE id = $1 AND poll_token_hash = $2 RETURNING verified_broker_id",
      [s.id, hash]
    );
    if (!claimed[0]) return { status: "expired" };
    const { rows: b } = await pool.query(
      "SELECT id, agency_id, name, phone_number, phone_normalized, role, preferred_lang FROM brokers WHERE id = $1 AND is_active = true LIMIT 1",
      [claimed[0].verified_broker_id]
    );
    return b[0] ? { status: "verified", broker: b[0] } : { status: "expired" };
  }
  return { status: "pending" };
}

/** Zero-outbound inbound WhatsApp login for returning users (LOGIN li_<token>). */
async function startWaLogin(pool, phone, { waNumber = process.env.WHATSAPP_BUSINESS_PHONE || "", now = new Date() } = {}) {
  const digits = Phone.normalizePhone(phone);
  const waDigits = Phone.normalizePhone(waNumber);
  if (!waDigits) return { error: "whatsapp_off" };
  if (!digits || !Phone.isEgyptMobile(digits)) return { error: "phone" };
  const token = LOGIN_TOKEN_PREFIX + crypto.randomBytes(24).toString("base64url");
  const pollToken = crypto.randomBytes(24).toString("base64url");
  await pool.query("DELETE FROM wa_login_requests WHERE phone_normalized = $1 AND used_at IS NULL", [digits]);
  await pool.query(
    `INSERT INTO wa_login_requests (token_hash, poll_token_hash, phone_normalized, expires_at)
     VALUES ($1, $2, $3, $4)`,
    [sha256(token), sha256(pollToken), digits, new Date(now.getTime() + TTL_MS).toISOString()]
  );
  return { ok: true, token, pollToken, url: `https://wa.me/${waDigits}?text=${encodeURIComponent(`LOGIN ${token}`)}` };
}

async function verifyWaLogin(pool, token, senderPhone, { now = new Date() } = {}) {
  if (!isLoginToken(token)) return { error: "invalid" };
  const { rows } = await pool.query("SELECT * FROM wa_login_requests WHERE token_hash = $1 AND used_at IS NULL", [sha256(token)]);
  const r = rows[0];
  if (!r) return { error: "invalid" };
  if (new Date(r.expires_at) <= now) return { error: "expired" };
  if (r.attempts >= MAX_ATTEMPTS) return { error: "locked" };
  const shared = Phone.normalizePhone(senderPhone);
  if (!shared || shared !== r.phone_normalized) {
    const { rows: inc } = await pool.query("UPDATE wa_login_requests SET attempts = attempts + 1 WHERE id = $1 RETURNING attempts", [r.id]);
    return { error: inc[0].attempts >= MAX_ATTEMPTS ? "locked" : "mismatch" };
  }
  const { rows: b } = await pool.query(
    "SELECT id, agency_id, name, phone_number, phone_normalized, role, preferred_lang FROM brokers WHERE phone_normalized = $1 AND is_active = true LIMIT 1",
    [shared]
  );
  if (!b[0]) {
    await pool.query("UPDATE wa_login_requests SET used_at = NOW() WHERE id = $1", [r.id]);
    return { error: "not_found" };
  }
  await pool.query("UPDATE wa_login_requests SET verified_broker_id = $2, used_at = NOW() WHERE id = $1", [r.id, b[0].id]);
  return { ok: true, broker: b[0] };
}

async function consumeWaLogin(pool, pollToken, { now = new Date() } = {}) {
  if (typeof pollToken !== "string" || pollToken.length < 20) return { status: "expired" };
  const hash = sha256(pollToken);
  const { rows } = await pool.query(
    "SELECT id, verified_broker_id, expires_at, attempts, used_at FROM wa_login_requests WHERE poll_token_hash = $1 LIMIT 1",
    [hash]
  );
  const r = rows[0];
  if (!r) return { status: "expired" };
  if (r.attempts >= MAX_ATTEMPTS || new Date(r.expires_at) <= now) return { status: "expired" };
  if (r.used_at && !r.verified_broker_id) return { status: "not_found" };
  if (r.verified_broker_id) {
    const { rows: claimed } = await pool.query(
      "UPDATE wa_login_requests SET poll_token_hash = NULL WHERE id = $1 AND poll_token_hash = $2 RETURNING verified_broker_id",
      [r.id, hash]
    );
    if (!claimed[0]) return { status: "expired" };
    const { rows: b } = await pool.query(
      "SELECT id, agency_id, name, phone_number, phone_normalized, role, preferred_lang FROM brokers WHERE id = $1 AND is_active = true LIMIT 1",
      [claimed[0].verified_broker_id]
    );
    return b[0] ? { status: "verified", broker: b[0] } : { status: "expired" };
  }
  return { status: "pending" };
}

/** Drops finished and long-expired pending signups (privacy job). */
async function purge(pool) {
  const { rowCount } = await pool.query("DELETE FROM trial_signups WHERE (used_at IS NOT NULL AND (poll_token_hash IS NULL OR expires_at <= NOW())) OR expires_at < NOW() - INTERVAL '1 day'");
  await pool.query("DELETE FROM wa_login_requests WHERE expires_at < NOW() - INTERVAL '1 day'");
  return rowCount || 0;
}

module.exports = { TOKEN_PREFIX, LOGIN_TOKEN_PREFIX, TTL_MS, MAX_ATTEMPTS, LIMITS, gate, isSignupToken, isLoginToken, claimed, start, begin, pendingFor, verifyContact, verifyWhatsApp, consumeVerifiedSignup, startWaLogin, verifyWaLogin, consumeWaLogin, purge };
