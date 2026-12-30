// domain/reviewKind.js — What a shared or forwarded message most likely is: "unit", "lead", or "unsure". A suggestion only: it picks the
// tab and which button stands out in "To review"; the broker still saves each item as either (web, app and the WhatsApp number use this).
"use strict";

const { looksLikeListing, latin } = require("./chatParse");
const { looksLikeLead } = require("./leadIntake");

// «مطلوب 5 مليون» is the owner's price, not a client asking for a unit.
const ASKING_PRICE = /مطلوب(?=\s*[:\-]?\s*\d[\d.,]*\s*(?:مليون|ألف|الف|جنيه|ج|m\b|k\b|egp|\d{3}))/gi;
const CLIENT_ASKS = /(?:^|\s)(?:مطلوب|عايز|عايزة|عايزه|عاوز|عاوزة|عاوزه|محتاج|محتاجة|محتاجه|بدور على|بندور على|looking for|wanted|new lead from)(?=\s|$)/i;

function kindOf(text) {
  const t = latin(String(text || "")).replace(ASKING_PRICE, "السعر").trim();
  if (!t) return "unsure";
  if (CLIENT_ASKS.test(t) || (looksLikeLead(t) && !looksLikeListing(t))) return "lead";
  if (looksLikeListing(t)) return "unit";
  return "unsure";
}

module.exports = { kindOf };
