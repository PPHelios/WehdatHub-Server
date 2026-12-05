// services/aiCharge.js — One price per user action: a typed search or client command is 1 credit however many AI calls run
// behind it (those calls are logged "free" with their real cost), and a voice note's 3 credits cover its follow-ups.
"use strict";

const crypto = require("crypto");
const Billing = require("./billing");
const Db = require("../lib/db");
const TestRole = require("../lib/testRole");
const ViewGuard = require("../lib/viewGuard");

// shortcut: a per-process key, so a restart voids tokens (the follow-up then costs 1 more); use a shared secret if there are ever two instances.
const KEY = crypto.randomBytes(32);
const VOICE_TTL_MS = 5 * 60 * 1000;
const READ_TTL_MS = 30 * 60 * 1000;
const SAME_SEARCH_MINUTES = 30;

const textHash = (text) => crypto.createHash("sha256").update(require("./search").normalizeQuery(text)).digest("base64url");
const mac = (parts) => crypto.createHmac("sha256", KEY).update(parts.join("|")).digest("base64url");

function sign(kind, brokerId, extra, ttl, now) {
  const exp = now + ttl;
  const nonce = crypto.randomBytes(9).toString("base64url");
  return `${exp}.${nonce}.${mac([kind, brokerId, extra, exp, nonce])}`;
}

/** The token's nonce when it is genuine, unexpired and was made for this broker and extra; else null. */
function open(token, kind, brokerId, extra, now) {
  const [exp, nonce, sig] = String(token || "").split(".");
  if (!sig || !(Number(exp) > now)) return null;
  const want = Buffer.from(mac([kind, brokerId, extra, Number(exp), nonce]));
  const got = Buffer.from(sig);
  return want.length === got.length && crypto.timingSafeEqual(want, got) ? nonce : null;
}

/** Proof that this broker's voice note was heard as this text (so its follow-up reads are already paid). */
const voiceToken = (brokerId, text, now = Date.now()) => sign("voice", brokerId, textHash(text), VOICE_TTL_MS, now);
const voicePaid = (token, brokerId, text, now = Date.now()) => Boolean(open(token, "voice", brokerId, textHash(text), now));
/** Proof that a typed client command was already charged when it was read. */
const readToken = (brokerId, now = Date.now()) => sign("read", brokerId, "", READ_TTL_MS, now);
const readNonce = (token, brokerId, now = Date.now()) => open(token, "read", brokerId, "", now);

/** Throws (as the AI gateway would) when this broker has no credits or may not use the AI. */
async function assertCredits(pool, broker) {
  if (String(process.env.DEMO_LOGIN_ENABLED || "").toLowerCase() === "true") {
    const { rows } = await pool.query("SELECT agency_id, phone_normalized FROM brokers WHERE id = $1", [broker.id]);
    if (TestRole.isDemoBroker(process.env, rows[0])) throw Object.assign(new Error("AI is off for the demo account"), { code: "AI_OFF" });
  }
  await Db.checkAiQuota(pool, broker.agency_id, broker.id);
  await Billing.checkAllowance(pool, broker.agency_id, { brokerId: broker.id });
}

/** One line per user action. services/credits.js counts it as a text request unless free. Never holds the words themselves. */
async function record(pool, broker, operationType, metadata = {}) {
  if (ViewGuard.active()) return;
  await pool.query(
    "INSERT INTO operation_logs (agency_id, broker_id, operation_type, status, model_used, estimated_cost_usd, metadata, created_at) VALUES ($1, $2, $3, 'success', 'action', 0, $4::jsonb, NOW())",
    [broker.agency_id, broker.id, operationType, JSON.stringify(metadata)]
  );
}

/** The same words again within half an hour: paging, another status or order, "search without them". */
async function searchedRecently(pool, broker, text) {
  const { rows } = await pool.query(
    `SELECT 1 FROM operation_logs WHERE agency_id = $1 AND operation_type = 'search_action' AND broker_id = $2 AND metadata->>'qh' = $3
       AND created_at > NOW() - make_interval(mins => $4) LIMIT 1`,
    [broker.agency_id, broker.id, textHash(text), SAME_SEARCH_MINUTES]
  );
  return rows.length > 0;
}

const recordSearch = (pool, broker, text, { free = false } = {}) => record(pool, broker, "search_action", { qh: textHash(text), ...(free ? { free: true } : {}) });

/** A search answered outside parseRequest's own charging: 1 credit when this broker may be charged, once for the same words. */
async function chargeSearch(pool, broker, text, { voicePaid = false } = {}) {
  if (!(await require("./aiSwitches").isOn(pool, broker.agency_id, "search_ai")) || (await searchedRecently(pool, broker, text))) return;
  if (voicePaid) return recordSearch(pool, broker, text, { free: true });
  try {
    await assertCredits(pool, broker);
  } catch (err) {
    if (err.code) return;
    throw err;
  }
  await recordSearch(pool, broker, text);
}

module.exports = { voiceToken, voicePaid, readToken, readNonce, assertCredits, record, searchedRecently, recordSearch, chargeSearch };
