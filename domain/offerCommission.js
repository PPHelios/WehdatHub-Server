// domain/offerCommission.js — The commission a broker adds when sending a payment offer: "2.5%" is shown as written,
// a plain number is money in the chosen currency. Nothing is calculated. Pure.
"use strict";

const { normalizeDigits } = require("../lib/text");

const CURRENCIES = ["EGP", "USD", "EUR"];
const MIN_AMOUNT = 100;
const MAX_AMOUNT = 1e9;
const MAX_PCT = 20;
const group = (n) => Math.round(n).toLocaleString("en-US");

/** { commission: null | { pct } | { amount, currency } } or { error }. A small number without % is refused, never guessed. */
function parseCommission(raw, currency = "EGP") {
  const text = normalizeDigits(String(raw ?? "")).replace(/[\s,٬]/g, "").replace(/٫/g, ".");
  if (!text) return { commission: null };
  const m = text.match(/^(%|٪)?(\d+(?:\.\d+)?)(%|٪)?$/);
  if (!m) return { error: "commission" };
  const value = Number(m[2]);
  if (m[1] || m[3]) return value > 0 && value <= MAX_PCT ? { commission: { pct: value } } : { error: "commission" };
  return CURRENCIES.includes(currency) && value >= MIN_AMOUNT && value <= MAX_AMOUNT
    ? { commission: { amount: Math.round(value), currency } }
    : { error: "commission" };
}

/** The line the message, the client's page and the PDF show. */
function commissionLines(snapshot, lang) {
  const c = snapshot.commission;
  if (!c) return [];
  const en = lang === "en";
  const label = en ? "Commission" : "العمولة";
  if (c.pct) return [`${label}: ${c.pct}%`];
  return [`${label}: ${group(c.amount)} ${c.currency === "EGP" ? (en ? "EGP" : "ج.م") : c.currency}`];
}

module.exports = { CURRENCIES, parseCommission, commissionLines };
