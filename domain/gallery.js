// domain/gallery.js — A project's photo gallery (F23), pure: the prompt that sorts one image or PDF page (a render, an
// amenity, the master plan, or a unit layout with its type, area, bedrooms and label), the answer checked, and the
// rule that matches a layout to the project's units. A match needs the type and the area (within 3%, or the unit's
// area range); anything less certain waits for a manager.
"use strict";

const { normalizeDigits } = require("../lib/text");

const VERSION = "gallery-v1";
const MAX_FILES = 10;
const KINDS = ["render", "amenity", "master_plan", "layout", "other"];
const TYPES = ["apartment", "duplex", "penthouse", "studio", "villa", "townhouse", "chalet", "triplex", "triplex_roof", "sky_loft", "basement", "i_villa", "twin_villa", "maisonette", "office", "shop", "clinic", "roof", "other"];
const AREA_TOLERANCE = 0.03;

const PROMPT = `You look at ONE image or PDF page from an Egyptian real-estate project's marketing material.
Return JSON only: {"kind":"render|amenity|master_plan|layout|other","unit_type":"...","area":120,"bedrooms":3,"label":"Type A"}.
- kind: render = an outside or inside view of the buildings; amenity = club, pool, gym, park; master_plan = the whole
  compound's map; layout = one unit's floor plan; other = anything else (text pages, logos, price lists).
- Only for a layout: unit_type is one of ${TYPES.join(", ")}; area is the total built-up area in m² as written (BUA,
  gross); bedrooms is the number of bedrooms; label is the model or type name written on it (e.g. "Type A", "V2").
- Leave out anything the image does not show. Never guess.`;

const parseJson = (text) => {
  try {
    return JSON.parse(String(text || "").replace(/^```(?:json)?\s*|\s*```$/g, ""));
  } catch {
    return null;
  }
};
const posNum = (v, max) => (Number.isFinite(Number(v)) && Number(v) > 0 && Number(v) <= max ? Number(v) : null);

/** One answer → { result: { kind, layout } } | { error }. */
function classify(text) {
  const d = parseJson(text);
  if (!d || typeof d !== "object") return { error: "AI_BAD_JSON" };
  const kind = KINDS.includes(d.kind) ? d.kind : "other";
  const layout =
    kind === "layout"
      ? {
          unit_type: TYPES.includes(d.unit_type) ? d.unit_type : null,
          area: posNum(d.area, 5000),
          bedrooms: Number.isInteger(Number(d.bedrooms)) && Number(d.bedrooms) >= 0 && Number(d.bedrooms) <= 10 && d.bedrooms !== null && d.bedrooms !== "" ? Number(d.bedrooms) : null,
          label: String(d.label || "").replace(/\s+/g, " ").trim().slice(0, 40) || null
        }
      : {};
  return { result: { kind, layout } };
}

/** The gallery role of a kind: layouts attach to units; text and logos stay hidden; the rest is shared. */
const roleOf = (kind) => (kind === "layout" ? "layout" : kind === "other" ? "hidden" : "shared");

/**
 * The units a layout fits: same type, same bedrooms when both are known, and an area within 3% (or inside the unit's
 * area range). → { status: "matched", ids } when at least one unit fits on type and area; otherwise "unsure".
 */
function matchUnits(layout, units) {
  if (!layout?.area) return { status: "unsure", ids: [] };
  const ids = units
    .filter((u) => !layout.unit_type || !u.property_type || u.property_type === layout.unit_type)
    .filter((u) => layout.bedrooms === null || layout.bedrooms === undefined || u.bedrooms === null || u.bedrooms === undefined || Number(u.bedrooms) === layout.bedrooms)
    .filter((u) => {
      const from = Number(u.area_value);
      if (!from) return false;
      const to = Number(u.details?.area_to) || from;
      return layout.area >= from * (1 - AREA_TOLERANCE) && layout.area <= to * (1 + AREA_TOLERANCE);
    })
    .map((u) => u.id);
  return ids.length ? { status: "matched", ids } : { status: "unsure", ids: [] };
}

const NAME_TYPES = [
  ["townhouse", /town ?house|تاون/], ["penthouse", /penthouse|بنتهاوس/], ["duplex", /duplex|دوبلكس/], ["studio", /studio|ستوديو|استوديو/],
  ["chalet", /chalet|شاليه/], ["villa", /villa|فيلا/], ["apartment", /apartment|\bapt\b|شقة|شقه/]
];

/**
 * A layout read from its file name when AI does not read the file: a unit's code ("BD-12.jpg"), or a size / the word layout
 * ("layout 120m 3BR.png", "مخطط ١٥٠ متر.jpg"). → { layout, match } | null when the name does not say it is a layout.
 */
function fromFileName(fileName, units) {
  const flat = (s) => ` ${normalizeDigits(String(s || "")).toLowerCase().replace(/[_\-.()]+/g, " ").replace(/\s+/g, " ").trim()} `;
  const name = flat(String(fileName || "").replace(/\.[a-z0-9]{2,5}$/i, ""));
  const coded = units.filter((u) => u.code && /\d/.test(u.code) && /\D/.test(u.code) && name.includes(flat(u.code))).map((u) => u.id);
  if (coded.length) return { layout: {}, match: { status: "matched", ids: coded } };
  if (/master|ماستر/.test(name)) return null;
  const word = /layout|floor ?plan|مخطط|لاي ?اوت/.test(name);
  const sized = name.match(/ (\d{2,4}) ?(?:m2|m²|sqm|sq m|متر|م|m)(?![a-z0-9\u0621-\u064a])/) || (word && name.match(/ (\d{2,3}) /));
  if (!word && !sized) return null;
  const bed = name.match(/(\d) ?(?:br|bed|bedrooms?|غرف|غرفة|غرفه|نوم)/);
  const layout = {
    unit_type: NAME_TYPES.find(([, re]) => re.test(name))?.[0] || null,
    area: sized ? posNum(sized[1], 5000) : null,
    bedrooms: bed ? Number(bed[1]) : null,
    label: null
  };
  return { layout, match: matchUnits(layout, units) };
}

module.exports = { VERSION, MAX_FILES, KINDS, TYPES, PROMPT, classify, roleOf, matchUnits, fromFileName };
