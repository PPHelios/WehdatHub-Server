// lib/waOwnerOnly.js — WhatsApp is for the CRM owner's number only, and only for two things: the sign-in link
// ("login") and help. Every other sender is ignored (no reply, nothing stored), and nothing is sent on WhatsApp to any
// other number. Telegram and the website are unaffected. The number: WHATSAPP_ALLOWED_NUMBER (no default: unset means no number).
"use strict";

const config = require("../config");

const digits = (raw) => String(raw || "").replace(/\D/g, "");
const isOwnerNumber = (raw) => {
  const d = digits(raw);
  return Boolean(d) && d === config.getConfig().whatsapp.ownerNumber;
};

// The same words the router uses for sign-in (lib/registry.js WEB_LOGIN) and for help (lib/leadIntake.js HELP).
const HELP = /^(مساعدة|help|اوامر|الأوامر|menu|قائمة)$/i;

/** Whether an inbound message may be handled: the owner's number, a text, and only login or help. */
function inboundAllowed(message) {
  if (!config.getConfig().whatsapp.ownerOnly) return true;
  if (!message || !isOwnerNumber(message.from) || message.type !== "text") return false;
  const text = String(message.text?.body || "").trim().replace(/\s+/g, " ");
  const { WEB_LOGIN } = require("./registry");
  return WEB_LOGIN.test(text) || HELP.test(text);
}

/** A text that is for the bot itself (sign-in, help, a sign-up or login code), so never something a broker forwards. */
function isCommand(message) {
  const text = String(message?.text?.body || "").trim().replace(/\s+/g, " ");
  return Boolean(extractTrialVerifyToken(message) || extractLoginVerifyToken(message)) || require("./registry").WEB_LOGIN.test(text) || HELP.test(text);
}

const TRIAL_VERIFY_RE = /^VERIFY\s+(su_[A-Za-z0-9_-]{20,60})$/i;
const LOGIN_VERIFY_RE = /^LOGIN\s+(li_[A-Za-z0-9_-]{20,60})$/i;

function extractTrialVerifyToken(message) {
  if (!message || message.type !== "text") return null;
  const m = String(message.text?.body || "").trim().match(TRIAL_VERIFY_RE);
  return m ? m[1] : null;
}

function extractLoginVerifyToken(message) {
  if (!message || message.type !== "text") return null;
  const m = String(message.text?.body || "").trim().match(LOGIN_VERIFY_RE);
  return m ? m[1] : null;
}

function outboundAllowed(to) {
  return !config.getConfig().whatsapp.ownerOnly || isOwnerNumber(to);
}

/**
 * The one message allowed to a number that is not the owner's: a sign-in or sign-up code, only ever as a reply to that
 * number's own verified message (services/trialSignup.js). Returns "sent" | "capped" | "send_failed".
 */
function sendAuthCode(to, text, opts) {
  return require("./whatsapp").sendWhatsAppAuthCode(to, text, opts);
}

module.exports = { sendAuthCode, inboundAllowed, isCommand, outboundAllowed, isOwnerNumber, extractTrialVerifyToken, extractLoginVerifyToken, HELP };
