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
// WhatsApp (sign-up and sign-in): the user sends the ready message, the server replies to that number with a 6-digit code,
// and only the code together with the starting device's poll token creates the trial or opens a session. The status check
// reports progress only, so whoever started a request for someone else's number gets nothing.
// Signup stays behind the owner's existing open/closed switch (services/signup.js isOpen).
"use strict";

const crypto = require("crypto");
const Phone = require("../domain/phone");
const Signup = require("./signup");
const Plans = require("../domain/plans");
const TgLink = require("../lib/tgLink");
const WaUsage = require("./waUsage");
const WaOwnerOnly = require("../lib/waOwnerOnly");
const RateLimit = require("../lib/rateLimit");
const { normalizeDigits } = require("../lib/text");
const Referrals = require("./referrals");
const WebAuth = require("../lib/webAuth");
const { isDemoBroker } = require("../lib/testRole");
const { withTransaction } = require("../lib/db");
const { getConfig } = require("../config");

const Email = require("../lib/email");
const DAY = 24 * 3600 * 1000;
/** The answers to "How did you hear about us?" (one tap, optional). */
const SOURCES = ["facebook", "instagram", "google", "friend", "referral", "team", "other"];
const TOKEN_PREFIX = "su_";
const LOGIN_TOKEN_PREFIX = "li_";
const TTL_MS = 15 * 60 * 1000;
const MAX_ATTEMPTS = 5;
const CODE_MINUTES = 10;
const CODES_PER_DAY = { limit: 5, windowSec: 86400 }; // per number, sign-in and sign-up together
const LIMITS = { ip: { limit: 5, windowSec: 3600 }, phone: { limit: 3, windowSec: 3600 }, global: { limit: 500, windowSec: 86400 } };
const sha256 = (s) => crypto.createHash("sha256").update(String(s)).digest("hex");
const isLoginToken = (t) => typeof t === "string" && /^li_[A-Za-z0-9_-]{20,60}$/.test(t);

/** Rate gates shared by the app API and the web form: per IP, per phone, and a global daily cap. { allowed, retryAfterSec } */
async function gate(pool, ip, phoneDigits) {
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
  if (rows[0] || !phone) return rows[0] || null;
  // One trial per number counts everyone who was ever on a trial team, not only whoever started it.
  const { rows: seen } = await db.query(
    `SELECT 1 FROM brokers b JOIN agencies a ON a.id = b.agency_id
      WHERE a.trial_ends_at IS NOT NULL AND b.created_at <= a.trial_ends_at
        AND (regexp_replace(COALESCE(b.former_phone, ''), '[^0-9]', '', 'g') = $1 OR (NOT b.is_active AND b.phone_normalized = $1))
      LIMIT 1`,
    [phone]
  );
  return seen.length ? { phone_e164: e164 } : null;
}

/**
 * Website step. { ok, token, url } or { error: agency|name|phone|referral|phone_taken|trial_used|telegram_off }.
 * @param {Object} input - { agency, name, phone, lang, referral, source } (an unknown source is ignored; an invite code alone means "referral")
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
  const emailParsed = Email.parseOptionalEmail(input.email);
  if (!emailParsed.ok) return { error: "email" };
  const referrer = input.referral ? await Referrals.agencyByCode(pool, input.referral) : null;
  if (input.referral && !referrer) return { error: "referral" };
  const waDigits = Phone.normalizePhone(waNumber);
  if (channel === "telegram" && !TgLink.startLink(username, "x")) return { error: "telegram_off" };
  if (channel === "whatsapp" && !(waDigits && (await WaUsage.authAvailable(pool, { now })))) return { error: "whatsapp_off" };
  if (await claimed(pool, { phone: digits })) return { error: "trial_used" };
  const { rows: taken } = await pool.query(`SELECT 1 FROM brokers b WHERE b.phone_normalized = $1 AND NOT (${Signup.REMOVED})`, [digits]);
  if (taken.length) return { error: "phone_taken" };
  const token = TOKEN_PREFIX + crypto.randomBytes(24).toString("base64url");
  const pollToken = channel === "whatsapp" ? crypto.randomBytes(24).toString("base64url") : undefined;
  await pool.query("DELETE FROM trial_signups WHERE phone_e164 = $1 AND used_at IS NULL", [`+${digits}`]);
  await pool.query(
    `WITH signup AS (
       INSERT INTO trial_signups (token_hash, poll_token_hash, phone_e164, agency_name, owner_name, lang, referred_by, expires_at, tier, source, email)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $13, $14) RETURNING id
     )
     INSERT INTO trial_funnel (signup_id, tier, offered_days, offered_credits, started_at)
     SELECT id, $9, $10, $11, $12 FROM signup`,
    [sha256(token), pollToken ? sha256(pollToken) : null, `+${digits}`, agencyName, name, lang, referrer ? referrer.id : null, new Date(now.getTime() + TTL_MS).toISOString(), tier,
      settings.tiers[tier].days, settings.tiers[tier].credits, now.toISOString(), SOURCES.includes(input.source) ? input.source : referrer ? "referral" : null, emailParsed.email]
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
        ? `SELECT 1 FROM brokers b WHERE (b.phone_normalized = $1 AND NOT (${Signup.REMOVED})) OR (b.telegram_user_id = $2 AND NOT (${Signup.REMOVED}))`
        : `SELECT 1 FROM brokers b WHERE b.phone_normalized = $1 AND NOT (${Signup.REMOVED})`;
      const takenArgs = telegramUserId !== null ? [digits, telegramUserId] : [digits];
      const { rows: taken } = await client.query(takenSql, takenArgs);
      if (taken.length) return { error: "phone_taken" };
      const { rows: a } = await client.query(
        `INSERT INTO agencies (name, plan, pilot, approval, trial_ends_at, signed_up_at, referred_by, trial_ai_credits, signup_source) VALUES ($1, $2, false, 'approved', $3, $4, $5, $6, $7)
         RETURNING id, name, slug, plan, trial_ends_at`,
        [s.agency_name, s.tier === "team" ? "trial_team" : Plans.TRIAL.plan, trialEnds, now.toISOString(), s.referred_by, tier.credits, s.source]
      );
      await Signup.releaseRemoved(client, digits, telegramUserId);
      const { rows: b } = await client.query(
        `INSERT INTO brokers (agency_id, phone_number, name, role, preferred_lang, is_active, telegram_user_id, telegram_chat_id, telegram_linked_at, email)
         VALUES ($1, $2, $3, 'owner', $4, true, $5, $6, ${telegramUserId !== null ? "NOW()" : "NULL"}, $7)
         RETURNING id, agency_id, name, phone_number, phone_normalized, role, preferred_lang, is_active, telegram_user_id, telegram_chat_id, email`,
        [a[0].id, digits, s.owner_name, s.lang, telegramUserId, telegramChatId, s.email || null]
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

const CODE_TEXT = {
  ar: (code) => `كود وحدات هب بتاعك: *${code}*\nاكتبه على الجهاز اللي بدأت منه. صالح ${CODE_MINUTES} دقايق.\n⚠️ متبعتوش لأي حد، حتى لو قال إنه من وحدات هب. لو مش انت اللي طلبته، سيب الرسالة.`,
  en: (code) => `Your Wehdat Hub code: *${code}*\nType it on the device where you started. It works for ${CODE_MINUTES} minutes.\n⚠️ Don't share it with anyone, even if they say they're from Wehdat Hub. If you didn't ask for it, ignore this message.`
};
const codeHash = (row, code) => sha256(`${row.poll_token_hash}:${code}`);
const setFail = (pool, table, id, reason) => pool.query(`UPDATE ${table} SET fail_reason = $2 WHERE id = $1`, [id, reason]);

/** A pending request's sender check: { error } or { phone } when the message came from the number that was entered. */
async function checkSender(pool, table, row, expectedDigits, senderPhone, now) {
  if (!row || !row.poll_token_hash) return { error: "invalid" };
  if (new Date(row.expires_at) <= now) return { error: "expired" };
  if (row.attempts >= MAX_ATTEMPTS) return { error: "locked" };
  const shared = Phone.normalizePhone(senderPhone);
  if (shared && shared === expectedDigits) return { phone: shared };
  // A wrong sender gets no reply.
  const { rows } = await pool.query(`UPDATE ${table} SET attempts = attempts + 1, fail_reason = 'mismatch' WHERE id = $1 RETURNING attempts`, [row.id]);
  return { error: rows[0].attempts >= MAX_ATTEMPTS ? "locked" : "mismatch" };
}

/** Sends this request's one code to the verified sender. { ok } or { error: already|capped|too_many|send_failed }. */
async function sendCode(pool, table, row, phone, lang, now, after = "") {
  const fail = async (error) => {
    await setFail(pool, table, row.id, error);
    return { error };
  };
  if (!(await WaUsage.switchOn(pool))) return fail("capped");
  const code = String(crypto.randomInt(1000000)).padStart(6, "0");
  // The claim makes a repeated webhook delivery send nothing.
  const { rows } = await pool.query(`UPDATE ${table} SET code_hash = $2, fail_reason = NULL WHERE id = $1 AND code_hash IS NULL AND used_at IS NULL RETURNING id`, [row.id, codeHash(row, code)]);
  if (!rows.length) return { error: "already" };
  if (!(await RateLimit.hit(pool, `wa_code:phone:${phone}`, CODES_PER_DAY)).allowed) return fail("too_many");
  const kind = table === "trial_signups" ? "signup_code" : "login_code";
  const sent = await WaOwnerOnly.sendAuthCode(phone, CODE_TEXT[lang === "en" ? "en" : "ar"](code) + after, { kind });
  if (sent !== "sent") return fail(sent);
  await pool.query(`UPDATE ${table} SET code_expires_at = $2 WHERE id = $1`, [row.id, new Date(now.getTime() + CODE_MINUTES * 60000).toISOString()]);
  return { ok: true };
}

/** Progress only: pending|mismatch|code_sent|not_found|capped|send_failed|too_many|locked|expired (or a sign-up reason). Never a session. */
async function statusOf(pool, table, pollToken, now) {
  if (typeof pollToken !== "string" || pollToken.length < 20) return { status: "expired" };
  const { rows } = await pool.query(`SELECT expires_at, attempts, used_at, code_attempts, code_expires_at, fail_reason FROM ${table} WHERE poll_token_hash = $1 LIMIT 1`, [sha256(pollToken)]);
  const r = rows[0];
  if (!r || r.used_at) return { status: "expired" };
  if (r.code_attempts >= MAX_ATTEMPTS || r.attempts >= MAX_ATTEMPTS) return { status: "locked" };
  if (r.code_expires_at) {
    if (new Date(r.code_expires_at) <= now) return { status: "expired" };
    return { status: r.fail_reason || "code_sent" };
  }
  if (new Date(r.expires_at) <= now) return { status: "expired" };
  return { status: r.fail_reason || "pending" };
}

/**
 * Counts one of the 5 guesses before comparing. { row } when the code is right, else { error: wrong_code|locked|expired }.
 * A code already sent keeps working until it expires, also when WhatsApp was switched off meanwhile.
 */
async function checkCode(pool, table, pollToken, code, now) {
  if (typeof pollToken !== "string" || pollToken.length < 20) return { error: "expired" };
  const { rows } = await pool.query(
    `UPDATE ${table} SET code_attempts = code_attempts + 1
      WHERE poll_token_hash = $1 AND used_at IS NULL AND code_attempts < $2 AND code_expires_at > $3 RETURNING *`,
    [sha256(pollToken), MAX_ATTEMPTS, now.toISOString()]
  );
  const row = rows[0];
  if (!row) return { error: (await statusOf(pool, table, pollToken, now)).status === "locked" ? "locked" : "expired" };
  if (!WebAuth.safeEqual(row.code_hash, codeHash(row, normalizeDigits(String(code || "")).trim()))) return { error: row.code_attempts >= MAX_ATTEMPTS ? "locked" : "wrong_code" };
  return { row };
}

/** Status checks: per token and per IP. { allowed, retryAfterSec } */
async function pollGate(pool, ip, pollToken) {
  const byIp = await RateLimit.hit(pool, `wa_poll:ip:${ip}`, { limit: 1200, windowSec: 300 });
  if (!byIp.allowed) return byIp;
  return RateLimit.hit(pool, `wa_poll:token:${sha256(pollToken || "")}`, { limit: 200, windowSec: 900 });
}

/**
 * WhatsApp sign-up, message received: "VERIFY <token>" from the entered number gets a code. Creates nothing.
 */
async function verifyWhatsApp(pool, token, senderPhone, { now = new Date() } = {}) {
  if (!isSignupToken(token)) return { error: "invalid" };
  const { rows } = await pool.query("SELECT * FROM trial_signups WHERE token_hash = $1 AND used_at IS NULL", [sha256(token)]);
  const s = rows[0];
  const sender = await checkSender(pool, "trial_signups", s, s?.phone_e164.slice(1), senderPhone, now);
  if (sender.error) return sender;
  // Sign-up happens in the app only, so its code message links back there.
  return sendCode(pool, "trial_signups", s, sender.phone, s.lang, now, `\n\n${s.lang === "en" ? "Back to the app" : "ارجع للتطبيق"}: ${require("../lib/links").appUrl("open")}`);
}

const signupStatus = (pool, pollToken, { now = new Date() } = {}) => statusOf(pool, "trial_signups", pollToken, now);

/** Builds the shared welcome/pricing message for a newly activated trial (WhatsApp, Telegram, Email). */
async function buildWelcomeMessage(pool, broker, trialDays, tier = "solo") {
  const lang = broker?.preferred_lang === "en" ? "en" : "ar";
  const soloPrices = tier === "team" ? null : await require("./storePricing").soloStorePrices(pool).catch(() => null);
  return require("../lib/links").welcomePlanMessage(lang, { trialDays, tier, soloPrices });
}

/** The typed code: creates the trial. { ok, agency, broker, trialDays } or { error } (the row stays and keeps the reason). */
async function confirmSignup(pool, pollToken, code, { now = new Date() } = {}) {
  const c = await checkCode(pool, "trial_signups", pollToken, code, now);
  if (c.error) return c;
  const result = await activateSignup(pool, c.row, { now });
  if (!result.ok) {
    await setFail(pool, "trial_signups", c.row.id, result.error);
    return result;
  }
  const tier = c.row.tier === "team" ? "team" : "solo";
  const message = await buildWelcomeMessage(pool, result.broker, result.trialDays, tier);
  if (await WaUsage.switchOn(pool)) {
    await WaOwnerOnly.sendAuthCode(result.broker.phone_normalized, message, { kind: "welcome" }).catch(() => {});
  }
  welcomeEmail(result.broker, result.trialDays, { message });
  return result;
}

/** The welcome mail, when an address was given (a no-op while email isn't set up). */
function welcomeEmail(broker, trialDays, { message = null } = {}) {
  if (!broker.email) return;
  const en = broker.preferred_lang === "en";
  const text = message || (() => {
    const note = require("../lib/links").directPlanNote(en ? "en" : "ar");
    return en ? `Hi ${broker.name}, your ${trialDays}-day free trial has started.\n\n${note}` : `أهلاً ${broker.name}، تجربتك المجانية لمدة ${trialDays} يوم بدأت.\n\n${note}`;
  })();
  Email.send({
    to: broker.email,
    subject: en ? "Welcome to Wehdat Hub" : "أهلاً بيك في وحدات هب",
    text
  }).catch(() => {});
}

/** WhatsApp sign-in, start: the wa.me link with the LOGIN token, and this device's poll token. */
async function startWaLogin(pool, phone, { waNumber = process.env.WHATSAPP_BUSINESS_PHONE || "", now = new Date() } = {}) {
  const digits = Phone.normalizePhone(phone);
  const waDigits = Phone.normalizePhone(waNumber);
  if (!waDigits || !(await WaUsage.authAvailable(pool, { now }))) return { error: "whatsapp_off" };
  if (!digits || !Phone.isEgyptMobile(digits)) return { error: "phone" };
  const token = LOGIN_TOKEN_PREFIX + crypto.randomBytes(24).toString("base64url");
  const pollToken = crypto.randomBytes(24).toString("base64url");
  await pool.query(
    `INSERT INTO wa_login_requests (token_hash, poll_token_hash, phone_normalized, expires_at)
     VALUES ($1, $2, $3, $4)`,
    [sha256(token), sha256(pollToken), digits, new Date(now.getTime() + TTL_MS).toISOString()]
  );
  return { ok: true, token, pollToken, url: `https://wa.me/${waDigits}?text=${encodeURIComponent(`LOGIN ${token}`)}` };
}

const activeBroker = async (pool, column, value) =>
  (await pool.query(`SELECT id, agency_id, name, phone_number, phone_normalized, role, preferred_lang FROM brokers WHERE ${column} = $1 AND is_active = true LIMIT 1`, [value])).rows[0] || null;

/** WhatsApp sign-in, message received: "LOGIN <token>" from the entered number gets a code. Signs nothing in. */
async function verifyWaLogin(pool, token, senderPhone, { now = new Date() } = {}) {
  if (!isLoginToken(token)) return { error: "invalid" };
  const { rows } = await pool.query("SELECT * FROM wa_login_requests WHERE token_hash = $1 AND used_at IS NULL", [sha256(token)]);
  const r = rows[0];
  const sender = await checkSender(pool, "wa_login_requests", r, r?.phone_normalized, senderPhone, now);
  if (sender.error) return sender;
  const broker = await activeBroker(pool, "phone_normalized", sender.phone);
  if (!broker || isDemoBroker(process.env, broker)) {
    await setFail(pool, "wa_login_requests", r.id, "not_found");
    return { error: "not_found" };
  }
  return sendCode(pool, "wa_login_requests", r, sender.phone, broker.preferred_lang, now);
}

const loginStatus = (pool, pollToken, { now = new Date() } = {}) => statusOf(pool, "wa_login_requests", pollToken, now);

/** The typed code from the device that started: { ok, broker } or { error }. Used once. */
async function confirmWaLogin(pool, pollToken, code, { now = new Date() } = {}) {
  const c = await checkCode(pool, "wa_login_requests", pollToken, code, now);
  if (c.error) return c;
  const { rows } = await pool.query("UPDATE wa_login_requests SET used_at = NOW() WHERE id = $1 AND used_at IS NULL RETURNING phone_normalized", [c.row.id]);
  if (!rows[0]) return { error: "expired" };
  const broker = await activeBroker(pool, "phone_normalized", rows[0].phone_normalized);
  return broker ? { ok: true, broker } : { error: "expired" };
}

/** Drops finished and long-expired pending signups (privacy job). */
async function purge(pool) {
  const { rowCount } = await pool.query("DELETE FROM trial_signups WHERE (used_at IS NOT NULL AND (poll_token_hash IS NULL OR expires_at <= NOW())) OR expires_at < NOW() - INTERVAL '1 day'");
  await pool.query("DELETE FROM wa_login_requests WHERE expires_at < NOW() - INTERVAL '1 day'");
  return rowCount || 0;
}

module.exports = { SOURCES, TOKEN_PREFIX, LOGIN_TOKEN_PREFIX, TTL_MS, MAX_ATTEMPTS, LIMITS, gate, isSignupToken, isLoginToken, claimed, start, begin, pendingFor, verifyContact, verifyWhatsApp, signupStatus, confirmSignup, buildWelcomeMessage, welcomeEmail, startWaLogin, verifyWaLogin, loginStatus, confirmWaLogin, pollGate, purge };
