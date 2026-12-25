// domain/resaleText.js — A resale unit's payment numbers written in its description: what was paid, what is left to the
// developer, one installment and how often. Pure, no AI. Only an amount written next to its own word counts, so a
// year count ("باقي 6 سنين") or a price is never taken for money; the broker sees the numbers before saving them.
"use strict";

const { normalizeDigits } = require("../lib/text");

const MIN = 1000;
const NUMBER = "(\\d{1,3}(?:[,٬]\\d{3})+|\\d+(?:[.٫]\\d+)?)\\s*(مليون|ألف|الف|million\\b|[mk]\\b)?(?:\\s*و\\s*(نص|ربع|\\d{1,3}\\s*(?:ألف|الف)))?";
// Up to a few words between the label and its amount, never another number or a new line.
const after = (label) => new RegExp(`(?:${label})[^\\d\\n،.]{0,25}?${NUMBER}(?!\\s*(?:(?:سنة|سنين|سنوات|شهر)(?![\\u0621-\\u064A])|شهور|years?\\b|months?\\b|%|٪))`, "i");
const LABELS = {
  paid: after("المدفوع|مدفوع|تم دفع|المطلوب كاش|مطلوب كاش|paid"),
  remaining: after("المتبقي|متبقي|المتبقى|متبقى|الباقي|باقي|الباقى|باقى|remaining"),
  installment: after("قيمة القسط|القسط|قسط|أقساط|اقساط|installments?")
};
const FREQUENCY = [
  ["semi_annual", /نص\s*سنو|نصف\s*سنو|كل\s*(?:6|ستة|ست)\s*(?:شهور|أشهر|اشهر)|semi[\s-]?annual/i],
  ["quarterly", /ربع\s*سنو|كل\s*(?:3|تلات|ثلاثة)\s*(?:شهور|أشهر|اشهر)|quarter/i],
  ["monthly", /شهري|شهرى|monthly/i],
  ["annual", /سنوي|سنوى|annual|yearly/i]
];

function amountOf(m) {
  if (!m) return null;
  const [, digits, unit, extra] = m;
  const base = Number(digits.replace(/[,٬]/g, "").replace("٫", "."));
  const scale = !unit ? 1 : /مليون|million|^m$/i.test(unit) ? 1e6 : 1e3;
  const more = !extra ? 0 : extra === "نص" ? scale / 2 : extra === "ربع" ? scale / 4 : parseInt(extra, 10) * 1000;
  const value = Math.round(base * scale + more);
  return value >= MIN && value <= 1e10 ? value : null;
}

/** { paid, remaining, installment, frequency } — only the ones the text states. */
function parseResale(text) {
  const lines = normalizeDigits(String(text || "")).split("\n");
  const out = {};
  for (const line of lines) {
    for (const [key, re] of Object.entries(LABELS)) {
      const value = out[key] ? null : amountOf(line.match(re));
      if (!value) continue;
      out[key] = value;
      if (key === "installment") out.frequency = (FREQUENCY.find(([, f]) => f.test(line)) || [])[0];
    }
  }
  if (!out.frequency) delete out.frequency;
  return out;
}

module.exports = { parseResale };
