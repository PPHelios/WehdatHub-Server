// domain/coldCallImport.js — Cold Call spreadsheet rows (CSV or .xlsx) → row inputs (pure).
"use strict";

const Phone = require("./phone");
const LeadImport = require("./leadImport");
const { normalizeSearch } = require("./searchText");
const SheetImport = require("./sheetImport");

/** Property columns a cold-call sheet may carry, read with the inventory import's own rules. */
const UNIT_KEYS = ["property_type", "area_value", "bedrooms", "price_value"];

const COLUMNS = [
  ["phone2", /^(phone 2|second phone|other phone|mobile 2|phone2|رقم تاني|رقم تان|رقم اخر|تليفون 2|موبايل 2|رقم 2|الرقم التاني)$/],
  ["phone", /^(phone|mobile|phone number|mobile number|whatsapp|tel|telephone|رقم|الرقم|رقم التليفون|التليفون|تليفون|الموبايل|موبايل|رقم الموبايل|واتساب|رقم الواتساب)$/],
  ["name", /^(name|client|client name|customer|customer name|lead name|full name|الاسم|اسم|اسم العميل|العميل|اسم الليد|الليد)$/],
  ["area_or_compound", /^(area|location|compound|project|area or compound|district|city|المنطقه|منطقه|المكان|الكمبوند|كمبوند|المشروع|المنطقه او الكمبوند)$/],
  ["notes", /^(notes|note|comments|remarks|ملاحظات|ملاحظه|تعليق)$/],
  ["assigned", /^(assigned|assigned to|broker|agent|caller|sales|المسوول|البروكر|السمسار|متسلم ل|مسند الي)$/]
];
const KEYS = COLUMNS.map(([k]) => k);

const EMPTY = new Set(["", "-", "—", "n/a", "na", "null", "none", "لا يوجد"]);
const isEmpty = (v) => v === null || v === undefined || EMPTY.has(String(v).trim().toLowerCase());
const text = (v, max) => (isEmpty(v) ? null : String(v).replace(/\s+/g, " ").trim().slice(0, max));


/** Header text → cold call column key (or null). */
function columnFor(header) {
  const h = normalizeSearch(header);
  if (!h) return null;
  for (const [key, re] of COLUMNS) if (re.test(h)) return key;
  const fallback = LeadImport.columnFor(header);
  if (fallback === "location") return "area_or_compound";
  if (fallback && KEYS.includes(fallback)) return fallback;
  const unit = SheetImport.columnFor(header);
  return UNIT_KEYS.includes(unit) ? unit : null;
}

/** A plain number from a cell, or null when missing or ambiguous (a range like "3-4"). */
function sureNumber(v) {
  const { n, note } = SheetImport.numberNote(v);
  return n != null && !note ? n : null;
}

/** Property details from one row: only fields read with confidence; anything unclear stays out. */
function unitFieldsOf(cells = {}) {
  const out = {};
  const type = SheetImport.propertyType(cells.property_type);
  if (type) out.property_type = type;
  const area = sureNumber(cells.area_value);
  if (area > 0 && area < 100000) out.area_value = area;
  const beds = sureNumber(cells.bedrooms);
  if (Number.isInteger(beds) && beds >= 0 && beds <= 20) out.bedrooms = beds;
  const raw = SheetImport.isEmpty(cells.price_value) ? "" : String(cells.price_value);
  const currency = /(\$|usd|dollar|دولار)/i.test(raw) ? "USD" : /(€|\beur\b|euro|يورو)/i.test(raw) ? "EUR" : null;
  const price = SheetImport.money(currency ? raw.replace(/\$|€|usd|eur(o)?|dollars?|دولار|يورو/gi, "").trim() : cells.price_value);
  if (price) {
    out.price_value = price;
    if (currency) out.currency = currency;
  }
  return Object.keys(out).length ? out : null;
}

/**
 * One mapped row → { phones, phone_e164, phone2_e164, name, areaOrCompound, notes, assigned, errors, warnings }.
 */
function rowToColdCall(cells = {}) {
  const errors = [];
  const warnings = [];
  const a = LeadImport.phonesIn(cells.phone);
  const b = LeadImport.phonesIn(cells.phone2);
  const phones = [...new Set([...a.phones, ...b.phones])];
  if (!phones.length) errors.push(isEmpty(cells.phone) && isEmpty(cells.phone2) ? "phone_required" : "phone_invalid");
  else if ([...a.bad, ...b.bad].length) warnings.push("phone_skipped");
  const area = text(cells.area_or_compound ?? cells.location, 120);
  const name = text(cells.name, 60);
  const notes = text(cells.notes, 1000);
  const assigned = text(cells.assigned, 120);
  return {
    phones: phones.slice(0, 2),
    phone_e164: phones[0] || null,
    phone2_e164: phones[1] || null,
    name,
    areaOrCompound: area,
    notes,
    assigned,
    unitFields: unitFieldsOf(cells),
    errors,
    warnings
  };
}

/**
 * A short property line for a new unit's description, from the structured fields and compound only.
 * Never names, phones or call notes: those stay in the owner fields and on the call row.
 */
function propertySummary(fields, compound, lang = "ar") {
  const f = fields || {};
  const en = lang === "en";
  const Describe = require("./describe");
  const parts = [
    f.property_type ? Describe.typeLabel(f, lang) : null,
    f.area_value ? `${f.area_value} ${en ? "m²" : "م²"}` : null,
    f.bedrooms != null ? (en ? `${f.bedrooms} bedrooms` : `${f.bedrooms} غرف`) : null,
    f.price_value ? `${Number(f.price_value).toLocaleString("en")} ${f.currency || (en ? "EGP" : "جنيه")}` : null,
    compound ? (en ? `in ${compound}` : `في ${compound}`) : null
  ].filter(Boolean);
  return parts.length ? parts.join(" · ") : null;
}

module.exports = { COLUMNS, KEYS, UNIT_KEYS, columnFor, rowToColdCall, unitFieldsOf, propertySummary };
