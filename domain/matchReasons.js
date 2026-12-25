// domain/matchReasons.js — Why a unit is in a client's matches: each thing the client asked for, as "yes", "unknown" (the unit does not
// say) or "no" (search still shows it, only later in the list). Pure. It explains a match that services/search.js already made: it never
// hides a unit, never guesses a missing detail, and gives no score. Web and app show the same list.
"use strict";
const { roomsOf } = require("./fieldRules");

const Describe = require("./describe");
const Features = require("./features");
const { L } = require("../lib/copy");

const blank = (v) => v === null || v === undefined || v === "";
const within = (v, min, max) => (min == null || v >= min) && (max == null || v <= max);

/** @returns {{ key: string, state: "yes"|"unknown"|"no", text: string }[]} what fits first, then what is unknown, then what does not. */
function reasonsFor(filters, unit, lang = "ar") {
  const f = filters || {};
  if (f.code) return [];
  const i = lang === "en" ? 1 : 0;
  const out = [];
  const add = (key, state, text) => out.push({ key, state, text });
  /** A detail the unit may not have: unknown says which one, so the broker can ask the owner. */
  const detail = (key, value, name, ok, text) => (blank(value) ? add(key, "unknown", L(lang, `${name[0]} مش مكتوبة`, `${name[1]} not recorded`)) : add(key, ok ? "yes" : "no", text));

  if (f.price_min != null || f.price_max != null) add("price", "yes", L(lang, "في الميزانية", "Within budget"));
  if (f.max_installment != null) add("installment", "yes", L(lang, "القسط مناسب", "Installment fits"));
  if (f.max_down_payment != null) add("down_payment", "yes", L(lang, "المقدم مناسب", "Down payment fits"));
  const place = unit.compound || unit.district || unit.city;
  if ((f.places || []).length || (f.place_terms || []).length || f.area_scope) add("place", "yes", place || L(lang, "المكان المطلوب", "The place asked for"));
  if ((f.property_types || []).length && unit.property_type) add("type", "yes", Describe.TYPE_LABELS[unit.property_type]?.[i] || unit.property_type);
  if (f.bedrooms_min != null || f.bedrooms_max != null) {
    const rooms = roomsOf(unit);
    const askedStudio = unit.property_type === "studio" && f.bedrooms_min === 0;
    if (!askedStudio) detail("bedrooms", rooms, ["الغرف", "Bedrooms"], within(Number(rooms), f.bedrooms_min, f.bedrooms_max), L(lang, `${rooms} غرف`, `${rooms} bedrooms`));
  }
  if (f.area_min != null || f.area_max != null) detail("area", unit.area_value, ["المساحة", "Area"], within(Number(unit.area_value), f.area_min, f.area_max), `${Number(unit.area_value)} ${L(lang, "م²", "m²")}`);
  if (f.bathrooms_min != null) detail("bathrooms", unit.bathrooms, ["الحمامات", "Bathrooms"], Number(unit.bathrooms) >= f.bathrooms_min, L(lang, `${unit.bathrooms} حمام`, `${unit.bathrooms} bathrooms`));
  if (f.floor_min != null || f.floor_max != null) detail("floor", unit.floor_level, ["الدور", "Floor"], within(Number(unit.floor_level), f.floor_min, f.floor_max), L(lang, "الدور مناسب", "Floor fits"));
  if ((f.finishing || []).length) detail("finishing", unit.finishing, ["التشطيب", "Finishing"], f.finishing.includes(unit.finishing), Describe.FINISHING_LABELS[unit.finishing]?.[i] || unit.finishing);
  if (f.furnishing) detail("furnishing", unit.furnishing, ["الفرش", "Furnishing"], f.furnishing === unit.furnishing, Describe.FURNISHING_LABELS[unit.furnishing]?.[i] || unit.furnishing);
  if (f.delivery_ready === true) add("delivery", "yes", L(lang, "استلام فوري", "Ready to move"));
  else if (f.delivery_ready === false) detail("delivery", unit.is_ready, ["حالة الاستلام", "Delivery"], !unit.is_ready, L(lang, "تحت الإنشاء", "Off plan"));
  if (f.delivery_by_year != null) add("delivery_year", "yes", unit.is_ready ? L(lang, "استلام فوري", "Ready to move") : L(lang, `استلام ${unit.delivery_year}`, `Delivery ${unit.delivery_year}`));
  const has = new Set(unit.feature_keys || []);
  for (const k of f.features || []) {
    const label = Features.featureLabel(k, lang);
    if (!label || (f.furnishing && k === "furnished")) continue;
    // Strict ones (a view, a layout) are always there, and Lake View units count for the lake view: search made sure. An extra may not be recorded.
    const yes = has.has(k) || k === "view_lagoon";
    add(`feature:${k}`, yes ? "yes" : "unknown", yes ? label : L(lang, `${label}: مش مكتوبة`, `${label}: not recorded`));
  }
  const order = { yes: 0, unknown: 1, no: 2 };
  return out.sort((a, b) => order[a.state] - order[b.state]);
}

module.exports = { reasonsFor };
