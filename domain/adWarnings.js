// domain/adWarnings.js — Warnings for ad text (docs/plans/ad-studio.md §5.1): phone numbers, prices, payment terms, delivery
// dates and "ready to move" in a compound description (they go stale: the unit has them), and a unit's private details in an ad.
// Warnings only: nothing here blocks a save or a copy. The rules are tight on purpose (areas, road numbers, "R7", "80%" green
// area and "Vision 2030" are not flagged); tests/unit/ad-warnings.test.js holds the must-flag and must-not-flag cases.
"use strict";

const AR_DIGITS = "٠١٢٣٤٥٦٧٨٩";
const PERSIAN_DIGITS = "۰۱۲۳۴۵۶۷۸۹";
/** Same length as the input (so positions match): Arabic and Persian digits become Latin digits. */
const latinDigits = (s) => String(s ?? "").replace(/[٠-٩۰-۹]/g, (d) => String(AR_DIGITS.indexOf(d) >= 0 ? AR_DIGITS.indexOf(d) : PERSIAN_DIGITS.indexOf(d)));

const NUM = String.raw`\d[\d,.]*(?:\s?(?:k|K|M|ألف|الف|مليون))?`;
// After a number; "ج" alone only as a whole word ("5 ج", never "5 جراجات").
const CURRENCY = String.raw`(?:EGP|LE|L\.E\.?|جنيه|جنية|ج\.م|ج|USD|US\$|\$|دولار|EUR|€|يورو)`;
// Before a number: symbols and codes only.
const CURRENCY_BEFORE = String.raw`(?:EGP|USD|US\$|\$|EUR|€)`;
const RULES = [
  // Egyptian mobiles (01[0125] + 8 digits, optional +20 / 0020), Cairo/Alex landlines (02/03 + 8 digits), never inside a longer number.
  { kind: "phone", re: /(?<![\d])(?:(?:\+|00)\s?20[\s-]?)?0?1[0125](?:[\s-]?\d){8}(?!\d)|(?<![\d])0[23](?:[\s-]?\d){8}(?!\d)/g },
  { kind: "price", re: new RegExp(String.raw`(?<![\p{L}\d])${NUM}\s?${CURRENCY}(?![\p{L}])|${CURRENCY_BEFORE}\s?\d[\d,.]*|(?:السعر|سعر|بسعر|price|priced at|starting from|starts from|يبدأ من|تبدأ من)\s*:?\s*(?:من\s)?${NUM}`, "giu") },
  { kind: "payment", compound: true, re: /\d+(?:\.\d+)?\s?%\s?(?:مقدم|down\s?payment|downpayment|dp\b)|(?:مقدم|down\s?payment|downpayment)\s*:?\s*\d+(?:\.\d+)?\s?%|(?:تقسيط|أقساط|اقساط|installments?|instalments?)\s+(?:على|علي|حتى|لمدة|over|up to|till)\s+\d+/gi },
  { kind: "date", compound: true, re: /(?:تسليم|استلام|التسليم|الاستلام|delivery|deliver(?:ed|s)?|handover|hand-over)(?:\s+[^\s.،,]+){0,3}?\s+(?:20[2-4]\d)\b/gi },
  { kind: "status", compound: true, re: /ready[\s-]to[\s-]move|immediate delivery|جاهز[ةه]? للسكن|استلام فور[يى]/gi },
  { kind: "contact", re: /[\w.+-]+@[\w-]+\.[\w.]+|https?:\/\/\S+|www\.\S+/gi }
];

const digitsOnly = (s) => latinDigits(s).replace(/\D/g, "");
/** The last 9 digits of a phone (01xxxxxxxx and 201xxxxxxxxx compare equal). */
const phoneTail = (s) => digitsOnly(s).slice(-9);

/**
 * Warnings in `text`: [{ kind, start, end, match }], sorted, never overlapping.
 * mode "compound" (a compound description) checks every kind; mode "ad" (an ad a broker posts) skips prices, payment, dates and
 * status (they belong in an ad), skips the broker's and agency's own numbers (`allowedPhones`), and flags `privateValues`
 * (the unit's owner phone, address, unit number…) wherever they appear, as kind "private".
 */
function scan(text, { mode = "compound", privateValues = [], allowedPhones = [] } = {}) {
  const src = String(text ?? "");
  if (!src.trim()) return [];
  const flat = latinDigits(src);
  const allowed = new Set(allowedPhones.map(phoneTail).filter((t) => t.length === 9));
  const found = [];
  for (const rule of RULES) {
    if (mode === "ad" && (rule.compound || rule.kind === "price")) continue;
    for (const m of flat.matchAll(rule.re)) {
      const match = src.slice(m.index, m.index + m[0].length).trim();
      if (!match) continue;
      if (rule.kind === "phone" && allowed.has(phoneTail(match))) continue;
      found.push({ kind: rule.kind, start: m.index, end: m.index + m[0].length, match });
    }
  }
  if (mode === "ad") {
    const lower = flat.toLowerCase();
    for (const v of privateValues) {
      const needle = latinDigits(String(v ?? "")).trim().toLowerCase();
      // Short values ("3", "B") would match everywhere: a private value is checked only when it is specific enough.
      if (needle.length < 4) continue;
      for (let i = lower.indexOf(needle); i >= 0; i = lower.indexOf(needle, i + needle.length)) found.push({ kind: "private", start: i, end: i + needle.length, match: src.slice(i, i + needle.length) });
    }
  }
  found.sort((a, b) => a.start - b.start || b.end - a.end);
  const out = [];
  for (const w of found) if (!out.length || w.start >= out[out.length - 1].end) out.push(w);
  return out;
}

/** The text cut into pieces for display: [{ text, kind? }], `kind` set on a flagged piece (the page wraps it in <mark>). */
function segments(text, warnings) {
  const src = String(text ?? "");
  const out = [];
  let at = 0;
  for (const w of warnings) {
    if (w.start > at) out.push({ text: src.slice(at, w.start) });
    out.push({ text: src.slice(w.start, w.end), kind: w.kind });
    at = w.end;
  }
  if (at < src.length) out.push({ text: src.slice(at) });
  return out;
}

const LABELS = {
  phone: ["رقم تليفون", "Phone number"],
  price: ["سعر", "Price"],
  payment: ["نظام سداد", "Payment terms"],
  date: ["ميعاد تسليم", "Delivery date"],
  status: ["حالة الاستلام", "Delivery status"],
  contact: ["إيميل أو لينك", "Email or link"],
  private: ["بيانات خاصة بالوحدة", "Private unit detail"]
};
const HINTS = {
  phone: ["الأرقام بتتغير. رقم التواصل بيتحط لوحده في الإعلان.", "Numbers change. The contact number is added to each ad for you."],
  price: ["الأسعار بتتغير. سعر الوحدة بيتحط لوحده.", "Prices change. The unit's price is added for you."],
  payment: ["أنظمة السداد بتتغير. نظام الوحدة بيتحط لوحده.", "Payment plans change. The unit's plan is added for you."],
  date: ["مواعيد التسليم بتتغير. موعد الوحدة بيتحط لوحده.", "Delivery dates change. The unit's date is added for you."],
  status: ["دي حالة الوحدة مش الكمبوند.", "That describes the unit, not the compound."],
  contact: ["العميل ممكن يروح لحد تاني.", "Clients may go elsewhere."],
  private: ["اتأكد إنك عايز تنشر ده.", "Make sure you want to publish this."]
};
const label = (kind, lang = "ar") => (LABELS[kind] || [kind, kind])[lang === "en" ? 1 : 0];
const hint = (kind, lang = "ar") => (HINTS[kind] || ["", ""])[lang === "en" ? 1 : 0];

module.exports = { scan, segments, label, hint, latinDigits, KINDS: Object.keys(LABELS) };
