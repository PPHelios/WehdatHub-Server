// lib/formChecks.js — What the final save also refuses, as blockers, and what an edit is about to change. Shared by the
// website form and the app so both show the same list before anything is saved.
"use strict";

const { normalizePhone } = require("../domain/phone");
const Describe = require("../domain/describe");

const { L: L10n } = require("./copy");
const { normalizeDigits, parseEgyptianPrice } = require("./text");
const item = (lang, field, ar, en) => ({ field, label_ar: ar, label_en: en, label: L10n(lang, ar, en) });

/**
 * The owner's phone (a new unit needs it) and name (needed with a phone, or always for a new unit; the "use the phone as
 * the name" tick clears it).
 * @param {Object} listing - composed listing (details.owner_name / owner_phone)
 * @param {Object} body - the submitted fields (owner_name_from_phone)
 */
function ownerBlockers(listing, body, lang, { isNew }) {
  const d = (listing && listing.details) || {};
  const phone = String(d.owner_phone || "").trim();
  const tick = ["1", "true", "on", "yes"].includes(String((body && body.owner_name_from_phone) ?? ""));
  const out = [];
  if (isNew && !normalizePhone(phone)) {
    // A typed number that is not an Egyptian mobile says so; an empty one is just needed.
    out.push(phone ? item(lang, "owner_phone", "تليفون المالك: مش موبايل مصري صحيح (01xxxxxxxxx)", "Owner phone: not a valid Egyptian mobile (01xxxxxxxxx)") : item(lang, "owner_phone", "تليفون المالك", "Owner phone"));
  }
  if (!String(d.owner_name || "").trim() && (isNew || phone) && !tick) {
    out.push(item(lang, "owner_name", "اسم المالك (أو علّم \"استخدم التليفون كاسم\")", "Owner name (or tick \"use the phone as the name\")"));
  }
  return out;
}

const CHANGE_FIELDS = [["price_value", "السعر", "Price"], ["area_value", "المساحة", "Area"], ["bedrooms", "الغرف", "Bedrooms"], ["bathrooms", "الحمامات", "Bathrooms"], ["compound", "الكمبوند", "Compound"], ["listing_type", "بيع/إيجار", "Sale/rent"], ["property_type", "النوع", "Type"], ["finishing", "التشطيب", "Finishing"], ["floor_level", "الدور", "Floor"]];

const SIDE = { sale: ["بيع", "Sale"], rent: ["إيجار", "Rent"] };

/** One value of a changed field in both languages: enum values (type, deal, finishing) use the app's label maps. */
function shownValue(field, v) {
  if (v === null || v === undefined || v === "") return { ar: "—", en: "—" };
  const maps = { property_type: Describe.TYPE_LABELS, finishing: Describe.FINISHING_LABELS, furnishing: Describe.FURNISHING_LABELS, listing_type: SIDE };
  const pair = maps[field] && maps[field][String(v).toLowerCase()];
  return pair ? { ar: pair[0], en: pair[1] } : { ar: String(v), en: String(v) };
}

/** An edit's main fields that differ, as { field, ar, en, from, to, from_ar, from_en, to_ar, to_en } (from/to are in `lang`). */
function changesOf(existing, next, lang = "ar") {
  if (!existing || !next) return [];
  const show = (v) => (v === null || v === undefined || v === "" ? "—" : String(v));
  return CHANGE_FIELDS.filter(([f]) => show(existing[f]) !== show(next[f])).map(([field, ar, en]) => {
    const a = shownValue(field, existing[field]), b = shownValue(field, next[field]);
    return { field, ar, en, from: lang === "en" ? a.en : a.ar, to: lang === "en" ? b.en : b.ar, from_ar: a.ar, from_en: a.en, to_ar: b.ar, to_en: b.en };
  });
}

// The form field that holds what the person typed for a blocker's field.
const RAW_OF = { price_value: "price_value", monthly_rent: "price_value", area_value: "area_value", bua: "area_value", bedrooms: "bedrooms", bathrooms: "bathrooms", floor: "floor_level", land_area: "land_area" };
const AMOUNT = new Set(["price_value", "monthly_rent"]);

/**
 * A blocker for a value the person typed but the form could not read ("abc" as a price, 99 bedrooms) says what is wrong
 * ("Price: not a valid amount"); a blocker for an empty field keeps its plain name, which reads as "needed".
 * Shared by the website and the app's API, so both show the same words.
 */
function explainInvalid(blockers, body, lang) {
  return [...explainTyped(blockers, body, lang), ...lengthBlockers(body, lang), ...rangeBlockers(body, lang)];
}

// Typed numbers that cannot be real: a minus sign, an absurd size, or more paid than the whole price.
const MAX_MONEY = 10_000_000_000;
const MAX_AREA = 1_000_000;
const MONEY_FIELDS = [["price_value", "السعر", "Price"], ["down_payment_value", "المدفوع", "Paid"], ["remaining_amount", "المتبقي", "Remaining"], ["cash_price", "سعر الكاش", "Cash price"]];
const AREA_FIELDS = [["area_value", "المساحة", "Area"], ["land_area", "مساحة الأرض", "Land area"]];

function rangeBlockers(body, lang) {
  if (!body) return [];
  const typed = (f) => normalizeDigits(String(Array.isArray(body[f]) ? body[f].join("") : body[f] ?? "").trim());
  const amount = (f) => parseEgyptianPrice(typed(f))?.priceValue || 0;
  const out = [];
  for (const [f, ar, en] of MONEY_FIELDS) {
    if (/^[-−–—]/.test(typed(f)) || amount(f) > MAX_MONEY) out.push(item(lang, f, `${ar}: مش مبلغ صحيح`, `${en}: not a valid amount`));
  }
  for (const [f, ar, en] of AREA_FIELDS) {
    if (Number(typed(f).replace(/,/g, "")) > MAX_AREA) out.push(item(lang, f, `${ar}: رقم كبير قوي`, `${en}: the number is too large`));
  }
  if (amount("price_value") > 0 && amount("down_payment_value") > amount("price_value")) {
    out.push(item(lang, "down_payment_value", "المدفوع أكبر من السعر", "Paid is more than the price"));
  }
  return out;
}

function explainTyped(blockers, body, lang) {
  return (blockers || []).map((b) => {
    const raw = RAW_OF[b.field];
    const typed = raw && body && body[raw] !== undefined && body[raw] !== null && String(Array.isArray(body[raw]) ? body[raw].join("") : body[raw]).trim() !== "";
    if (!typed) return b;
    const why = AMOUNT.has(b.field) ? L10n(lang, "مش مبلغ صحيح", "not a valid amount") : L10n(lang, "مش رقم صحيح", "not a valid number");
    const whyEn = AMOUNT.has(b.field) ? "not a valid amount" : "not a valid number";
    const whyAr = AMOUNT.has(b.field) ? "مش مبلغ صحيح" : "مش رقم صحيح";
    return { ...b, label_ar: `${b.label_ar}: ${whyAr}`, label_en: `${b.label_en}: ${whyEn}`, label: `${lang === "en" ? b.label_en : b.label_ar}: ${why}` };
  });
}

// The longest text each free-text field of the unit form keeps (the form cuts there); a longer one is refused with the maximum.
const MAX_TEXT = { code: [30, "الكود", "Code"], compound: [120, "الكمبوند", "Compound"], owner_name: [120, "اسم المالك", "Owner name"], address: [200, "العنوان", "Address"], notes: [1000, "الملاحظات", "Notes"], clean_summary: [600, "الوصف", "Description"], description_extra: [300, "إضافة للوصف", "Description extra"] };

/** A blocker for every free-text field typed longer than the form keeps. */
function lengthBlockers(body, lang) {
  const out = [];
  for (const [field, [max, ar, en]] of Object.entries(MAX_TEXT)) {
    const raw = body && body[field];
    const text = String(Array.isArray(raw) ? raw[raw.length - 1] : raw ?? "").trim();
    if (text.length > max) out.push(item(lang, field, `${ar}: طويل قوي (${max} حرف بالكتير)`, `${en}: too long (${max} characters at most)`));
  }
  return out;
}

module.exports = { ownerBlockers, changesOf, explainInvalid, lengthBlockers, MAX_TEXT };
