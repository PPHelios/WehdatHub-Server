// domain/offerCommission.js — The commission a broker adds when sending a payment offer: "2.5%" is a percentage of the
// paid amount (a resale) or of the down payment (a developer's plan); a plain number is money. Pure.
"use strict";

const { normalizeDigits } = require("../lib/text");

const MIN_AMOUNT = 1000;
const MAX_AMOUNT = 1e9;
const MAX_PCT = 20;
const group = (n) => Math.round(n).toLocaleString("en-US");

/** { commission: null | { pct } | { amount } } or { error }. A small number without % is refused, never guessed. */
function parseCommission(raw) {
  const text = normalizeDigits(String(raw ?? "")).replace(/[\s,٬]/g, "").replace(/٫/g, ".");
  if (!text) return { commission: null };
  const m = text.match(/^(%|٪)?(\d+(?:\.\d+)?)(%|٪)?$/);
  if (!m) return { error: "commission" };
  const value = Number(m[2]);
  if (m[1] || m[3]) return value > 0 && value <= MAX_PCT ? { commission: { pct: value } } : { error: "commission" };
  return value >= MIN_AMOUNT && value <= MAX_AMOUNT ? { commission: { amount: Math.round(value) } } : { error: "commission" };
}

/** What a percentage is taken of, per option; null when a resale stores no paid amount. */
const baseOf = (result) => (result.current ? result.current.paid : result.down) || null;

/** The lines the message, the client's page and the PDF show: one, or one per option when the percentage differs. */
function commissionLines(snapshot, lang) {
  const c = snapshot.commission;
  if (!c) return [];
  const en = lang === "en";
  const currency = snapshot.currency === "EGP" || !snapshot.currency ? (en ? "EGP" : "ج.م") : snapshot.currency;
  const label = en ? "Commission" : "العمولة";
  if (c.amount) return [`${label}: ${group(c.amount)} ${currency}`];
  const lines = snapshot.options.map((o) => {
    const base = baseOf(o.result);
    if (!base) return null;
    const of = o.result.current ? (en ? "of the paid amount" : "من المدفوع") : (en ? "of the down payment" : "من المقدم");
    return `${c.pct}% ${of} = ${group((base * c.pct) / 100)} ${currency}`;
  });
  const different = new Set(lines).size > 1;
  return lines.flatMap((line, i) => (!line || (!different && i) ? [] : [`${label}${different ? ` (${en ? "option" : "اختيار"} ${i + 1})` : ""}: ${line}`]));
}

/** May this commission go on this offer? A percentage needs something to be taken of. */
const fits = (commission, snapshot) => !commission?.pct || snapshot.options.every((o) => baseOf(o.result));

module.exports = { parseCommission, commissionLines, fits };
