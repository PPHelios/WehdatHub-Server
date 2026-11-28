// domain/coldCallImport.js — Cold Call spreadsheet rows (CSV or .xlsx) → row inputs (pure).
"use strict";

const Phone = require("./phone");
const LeadImport = require("./leadImport");
const { normalizeSearch } = require("./searchText");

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
  return fallback && KEYS.includes(fallback) ? fallback : null;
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
    errors,
    warnings
  };
}

module.exports = { COLUMNS, KEYS, columnFor, rowToColdCall };
