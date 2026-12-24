// lib/loginCodes.js — Asking for and typing a six-digit sign-in code, shared by the website (web/routes/auth.js) and the app
// (api/auth.js). Each request gets an id; wrong tries count against that request, so one person's mistakes never lock
// another person out. A code typed without its request id (older apps, a code the bot sent) keeps a small shared allowance per phone.
"use strict";

const WebAuth = require("./webAuth");
const RateLimit = require("./rateLimit");
const { isDemoBroker } = require("./testRole");
const Staging = require("./staging");

const TRIES = 5;
const PER_REQUEST = { limit: TRIES, windowSec: 24 * 3600 }; // an id lives as long as its code (5 minutes)
const PER_PHONE_IP = { limit: TRIES, windowSec: 900 };
const PER_PHONE = { limit: 10, windowSec: 900 };
// Codes sent to one phone by everybody together: with TRIES each, guessing stays hopeless.
const CODES_PER_PHONE = { limit: 30, windowSec: 3600 };

const newRequestId = () => WebAuth.randomToken(24);

/** Counts one code asked for a phone (registered or not): the rate-limit answer. */
const requestGate = (pool, phone) => RateLimit.hit(pool, `login_code_sent:phone:${phone}`, CODES_PER_PHONE);

/**
 * Checks a typed code. `found` is the active broker with this phone, or null; the answer never tells which.
 * @returns {Promise<{ broker, demo } | { limited: { retryAfterSec } } | {}>} an empty answer = wrong, expired or used
 */
async function verify(pool, { found, phone, code, requestId = null, ip = null, env = process.env }) {
  const request = WebAuth.sessionHash(requestId);
  const gate = request
    ? await RateLimit.hit(pool, `login_code_try:req:${request}`, PER_REQUEST)
    : await RateLimit.hit(pool, `login_code_try:phone:${phone}:ip:${ip}`, PER_PHONE_IP);
  if (!gate.allowed) return { limited: gate };
  const own = await WebAuth.consumeLoginCode(pool, found, code, { scope: "own", requestId: request ? requestId : null, ip });
  if (own) return { broker: own, demo: false };
  // Not a code this requester asked for: whatever the IP, one phone gets only a few such guesses.
  const shared = await RateLimit.hit(pool, `login_code_try:phone:${phone}`, PER_PHONE);
  if (!shared.allowed) return request && !isDemoBroker(env, found) ? {} : { limited: shared };
  if (WebAuth.demoLoginAccepted(env, found, code)) return { broker: found, demo: true };
  if (Staging.codeAccepted(found, code, env)) return { broker: found, demo: false };
  const broker = await WebAuth.consumeLoginCode(pool, found, code, { scope: request ? "open" : "any" });
  return broker ? { broker, demo: false } : {};
}

/** Checks a code sent to somebody already signed in (services/accountDeletion.js): only the one that request asked for. */
async function verifyRequested(pool, { broker, code, requestId }) {
  const request = WebAuth.sessionHash(requestId);
  if (!request) return {};
  const gate = await RateLimit.hit(pool, `login_code_try:req:${request}`, PER_REQUEST);
  if (!gate.allowed) return { limited: gate };
  return (await WebAuth.consumeLoginCode(pool, broker, code, { scope: "own", requestId })) ? { ok: true } : {};
}

module.exports = { TRIES, newRequestId, requestGate, verify, verifyRequested };
