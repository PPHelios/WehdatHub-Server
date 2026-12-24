// services/imports/text.js — part of services/imports.js (moved unchanged; use services/imports.js from outside).
"use strict";

const L = require("../../lib/listing");
const Edits = require("../../lib/edits");
const Describe = require("../../domain/describe");
const Features = require("../../domain/features");
const Delivery = require("../../domain/delivery");
const { normalizeSearch } = require("../../domain/searchText");
const { pick, STATUS } = require("./shared");

const MONEY = ["price_value", "down_payment_value", "remaining_amount", "installment_value"];
const DETAIL_LABELS = { owner_name: ["المالك", "Owner"], owner_phone: ["تليفون المالك", "Owner phone"], notes: ["ملاحظات", "Notes"], clean_summary: ["الوصف", "Description"], summary_en: ["الوصف بالإنجليزي", "English summary"], floor: ["الدور", "Floor"] };
const SIDE = { sale: ["بيع", "Sale"], rent: ["إيجار", "Rent"] };

function display(col, v, lang) {
  if (v === null || v === undefined || v === "" || (Array.isArray(v) && !v.length)) return "—";
  if (MONEY.includes(col)) return Describe.money(v, lang) || String(v);
  if (col === "feature_keys") return v.map((k) => Features.featureLabel(k, lang)).join("، ");
  if (col === "finishing") return pick(Describe.FINISHING_LABELS[v], lang) || v;
  if (col === "status") return pick(STATUS[v], lang) || v;
  if (col === "listing_type") return pick(SIDE[v], lang) || v;
  if (col === "furnishing") return pick(Describe.FURNISHING_LABELS[v], lang) || v;
  if (col === "property_type") return pick(Describe.TYPE_LABELS[v], lang) || v;
  if (col === "installments_end") return String(v instanceof Date ? v.toISOString() : v).slice(0, 7);
  if (Array.isArray(v)) return v.join("، ");
  return String(v);
}

const DELIVERY_COLS = ["delivery_year", "delivery_quarter", "delivery_month", "is_ready", "delivery_raw"];
const HIDDEN_COLS = ["payment_terms", "inventory_type", "location_keywords", "price_display"];

/** Human list of what a patch changes: [{ field, label, from, to }]. */
function describeChanges(listing, patch, lang = "ar") {
  const out = [];
  for (const [col, to] of Object.entries(patch)) {
    if (HIDDEN_COLS.includes(col) || DELIVERY_COLS.includes(col)) continue;
    if (col === "details") {
      for (const k of Object.keys(DETAIL_LABELS)) {
        const a = listing.details?.[k] ?? null;
        const b = to?.[k] ?? null;
        if (JSON.stringify(a) !== JSON.stringify(b)) out.push({ field: `details.${k}`, label: pick(DETAIL_LABELS[k], lang), from: display(k, a, lang), to: display(k, b, lang) });
      }
      continue;
    }
    const label = col === "status" ? pick(["الحالة", "Status"], lang) : pick(Edits.FIELD_LABELS[col], lang) || col;
    out.push({ field: col, label, from: display(col, listing[col], lang), to: display(col, to, lang) });
  }
  if (DELIVERY_COLS.some((c) => c in patch)) {
    const show = (l) => Delivery.formatDelivery(l, lang, { icon: false }) || "—";
    out.push({ field: "delivery", label: pick(["التسليم", "Delivery"], lang), from: show(listing), to: show({ ...listing, ...patch }) });
  }
  return out;
}

/**
 * An Excel re-import keeps what the app already holds: notes and description the unit has are not overwritten by the sheet
 * (the sheet is not the only place they are written), and a sold or archived status stays. Mutates `patch`.
 * shortcut: only notes, description, English summary and status; price and other fields still take the sheet's value.
 */
function keepAppText(existing, patch) {
  if (patch.details) {
    const d = { ...patch.details };
    for (const k of ["notes", "clean_summary", "summary_en"]) if (existing.details?.[k]) d[k] = existing.details[k];
    patch.details = d;
  }
  // Returns the status the unit keeps (the sheet's one is skipped), or null.
  if (patch.status && existing.status && existing.status !== "active") {
    const kept = existing.status;
    delete patch.status;
    return kept;
  }
  return null;
}

const same = (a, b) => Boolean(a) && Boolean(b) && normalizeSearch(a) === normalizeSearch(b);

/**
 * The agency export (lib/excel.js) writes the English compound and title when known and the raw text as
 * the description; such a value is the unit's own, not a change.
 */
function dropEchoes(existing, draft) {
  const d = existing.details || {};
  if (draft.compound && [existing.compound, existing.compound_en, d.compound_en].some((v) => same(v, draft.compound))) delete draft.compound;
  if (draft.title && [existing.title, d.title_en].some((v) => same(v, draft.title))) delete draft.title;
  if (draft.details?.clean_summary && [d.clean_summary, existing.raw_text].some((v) => same(v, draft.details.clean_summary))) delete draft.details.clean_summary;
  if (draft.details?.summary_en && same(d.summary_en, draft.details.summary_en)) delete draft.details.summary_en;
  if (draft.district && [existing.district, existing.city, existing.location].some((v) => same(v, draft.district))) delete draft.district;
  return draft;
}

/** A sheet row states the features column exactly (no union with the stored keys). */
function composeRow(existing, draft, lang) {
  const composed = L.composeFields({ existing, draft, lang });
  if ("feature_keys" in draft) {
    composed.feature_keys = Features.sortKeys(draft.feature_keys);
    composed.features_other = draft.features_other || [];
  }
  return composed;
}

const ERROR_CELL = { code: "code", property_type: "property_type", price_value: "price_value", area_value: "area_value" };

/** The reason for an unreadable cell, with what the cell says ("Invalid price: wait price"). */
function quoted(e, cells, lang) {
  const label = pick(ERROR_LABELS[e], lang) || e;
  const v = cells[ERROR_CELL[e]];
  return v === undefined || v === null || String(v).trim() === "" ? label : `${label}: «${String(v).replace(/\s+/g, " ").trim().slice(0, 40)}»`;
}

const ERROR_LABELS = {
  code: ["كود غير صالح", "Invalid code"],
  property_type: ["نوع الوحدة", "Unit type"],
  price_value: ["سعر غير صحيح", "Invalid price"],
  currency: ["السعر بعملة غير الجنيه (لازم جنيه مصري)", "Price not in EGP (must be Egyptian pounds)"],
  area_value: ["مساحة غير صحيحة", "Invalid area"]
};

module.exports = { describeChanges, keepAppText, dropEchoes, composeRow, quoted };
