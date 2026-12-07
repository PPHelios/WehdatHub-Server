// domain/assistantFeedback.js — Scrubs a question before it is stored as an assistant miss, and before it reaches an AI prompt: no phone numbers, no emails.
"use strict";

const toLatinDigits = (s) => s.replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x660)).replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x6f0));

/** Emails -> "@", phone-like numbers (Egyptian mobile 01[0125]x, 201x, +20x, 0020x; spaces/dashes allowed) -> "#" (or "******" + last 4 digits with keepLast4). Prices stay. */
function maskContacts(text, keepLast4 = false) {
  return toLatinDigits(String(text || ""))
    .replace(/[^\s@]+@[^\s@]+\.[^\s@]+/g, "@")
    .replace(/(?<!\d)(?:(?:\+|00)[\s-]?)?(?:20[\s-]?)?0?1[0125](?:[\s-]?\d){8}(?!\d)/g, (m) => (keepLast4 ? "******" + m.replace(/\D/g, "").slice(-4) : "#"));
}

/** A question as stored in a miss: phones as ****** + last 4 digits, emails masked, whitespace collapsed, capped at 200 characters. Names stay (owner decision 2026-12-07). */
function scrubQuestion(text) {
  return maskContacts(text, true).replace(/\s+/g, " ").trim().slice(0, 200);
}

module.exports = { scrubQuestion, maskContacts };
