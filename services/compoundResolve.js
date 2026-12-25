// services/compoundResolve.js — A unit's compound is normalized on entry: matched to the approved list of places, the
// canonical names written back, details written after the name moved to the unit's notes. A name that does not match
// keeps what was typed and the unit is marked needs_fix (it stays saved and searchable).
"use strict";

const P = require("../domain/mapPlaces");
const A = require("../domain/areas");
const Areas = require("./areas");
const Phases = require("../domain/phases");

/** Approved places, indexed. `db` is a client or the pool. */
async function approvedIndex(db) {
  const { rows } = await db.query("SELECT id, name_en, name_ar, aliases, verified, area_id, subzone_id FROM map_places WHERE approved");
  return { rows, index: P.buildIndex(rows) };
}

/**
 * The unit's area and sub-zone. The compound's own area wins; otherwise the area picked on the unit, then the one its
 * district text names. A sub-zone that is not under the area is dropped.
 */
function locate(areas, fields, place) {
  const index = A.buildIndex(areas);
  let area_id = place?.area_id || null;
  let subzone_id = place?.area_id ? place.subzone_id || null : null;
  // A phase picked on the unit (Madinaty B6) sits below the compound's own area or sub-zone and is kept; the compound stays.
  if (place?.area_id && fields.subzone_id && fields.subzone_id !== subzone_id) {
    const path = A.chain(areas, fields.subzone_id).map((a) => a.id);
    const own = place.subzone_id || place.area_id;
    if (path.includes(own) && path.indexOf(own) < path.length - 1 && Phases.isPhase(areas.find((a) => a.id === fields.subzone_id))) subzone_id = fields.subzone_id;
  }
  if (!area_id && fields.area_id && areas.some((a) => a.id === fields.area_id)) {
    area_id = fields.area_id;
    subzone_id = fields.subzone_id || null;
  }
  if (!area_id) {
    const hit = [fields.district, fields.city].map((t) => (t ? A.resolveArea(index, t) : null)).find((h) => h?.id);
    if (hit) ({ area_id, subzone_id } = A.placement(areas, hit.id));
  }
  if (area_id && subzone_id && !A.checkLocation({ area_id, subzone_id }, { kind: "unit", areas }).ok) subzone_id = null;
  return { area_id, subzone_id };
}

/** A unit with an area and no compound keeps the area's name as its district: place search, titles and the duplicate check read the words. */
function named(areas, fields, loc) {
  const area = areas.find((a) => a.id === (loc.subzone_id || loc.area_id));
  const current = String(fields.district || "").trim();
  // A district that is just another area's name is replaced when the area changes; anything else typed is kept.
  const stale = current && areas.some((a) => a.name_ar === current || a.name_en === current);
  if (!area || (current && !stale)) return loc;
  return { ...loc, district: area.name_ar || area.name_en };
}

/**
 * Column changes for the compound the fields carry. Returns {} when there is nothing to normalize.
 * A typed name that is an area or sub-zone (not a compound) sets the area instead of waiting as a new compound.
 * @param {Object} fields listing columns (compound, compound_en) and details
 */
async function resolve(db, fields) {
  const typed = String(fields.compound || fields.compound_en || "").trim();
  const areas = await Areas.approvedAreas(db);
  if (!typed) {
    // A phase picked with no compound (Madinaty B10) brings its parent compound (Madinaty), as the phase's own compound.
    const phase = areas.find((a) => a.id === fields.subzone_id && a.place_type === "phase");
    const owner = phase ? (await db.query("SELECT id, name_en, name_ar FROM map_places WHERE approved AND area_id = $1 ORDER BY name_en LIMIT 1", [phase.parent_id])).rows[0] : null;
    if (owner) return { place_id: owner.id, compound_state: null, compound: owner.name_ar || owner.name_en, compound_en: owner.name_en || null, ...locate(areas, fields, null) };
    return { place_id: null, compound_state: null, ...named(areas, fields, locate(areas, fields, null)) };
  }
  const { rows, index } = await approvedIndex(db);
  const hit = P.resolveName(index, typed) || P.resolveName(index, fields.compound_en);
  if (!hit || !hit.exact) {
    // A phase in the text ("مدينتي B6", "b6 madinaty"): the unit keeps the compound the text names and gets the phase as its sub-zone.
    const ph = Phases.findPhase(typed, { places: rows, areas });
    if (ph) {
      const comp = Phases.compoundOf(ph.phase, rows, typed);
      const at = A.placement(areas, ph.phase.id);
      const loc = locate(areas, { ...fields, ...at }, comp);
      if (comp) return { place_id: comp.id, compound_state: null, compound: comp.name_ar || comp.name_en, compound_en: comp.name_en || null, ...loc };
      return { place_id: null, compound_state: null, compound: null, compound_en: null, ...loc };
    }
    const { name, extra } = P.splitCompound(typed);
    const asArea = A.resolveArea(A.buildIndex(areas), name || typed);
    if (asArea?.id) return { place_id: null, compound_state: null, compound: null, compound_en: null, ...named(areas, fields, locate(areas, { ...fields, ...A.placement(areas, asArea.id) }, null)), ...(extra ? { extra } : {}) };
    return { place_id: null, compound_state: "needs_fix", compound: name || typed, ...locate(areas, fields, null), ...(extra ? { extra } : {}) };
  }
  const place = rows.find((r) => r.id === hit.id);
  return { place_id: place.id, compound_state: null, compound: place.name_ar || place.name_en, compound_en: place.name_en || null, ...locate(areas, fields, place), ...(hit.extra ? { extra: hit.extra } : {}) };
}

/** `resolve` applied to a fields object: returns the object with the compound columns, place, state, and extra text in details.notes. */
async function normalize(db, fields, { brokerId = null, batch = null } = {}) {
  const r = await resolve(db, fields);
  const { extra, ...cols } = r;
  // An edit that does not name an area keeps the unit's area unless the compound now brings one.
  if (cols.area_id == null && !("area_id" in fields)) {
    delete cols.area_id;
    delete cols.subzone_id;
  }
  // A name that is not on the list waits for the CRM owner (alerted once per name); the unit is saved and flagged.
  if (r.compound_state === "needs_fix") await require("../lib/placeNames").noteUnknown(db, r.compound, { example: "unit", brokerId: brokerId || fields.broker_id || null, batch }).catch(() => {});
  const out = { ...fields, ...cols };
  if (extra) {
    const old = String(fields.details?.notes || "").trim();
    out.details = { ...(fields.details || {}), notes: old.includes(extra) ? old : [old, extra].filter(Boolean).join(" — ") };
  }
  return out;
}

/** The approved places that look most like what was typed (spelling variants), best first. Suggestions only; never applied alone. */
async function suggest(db, typed, limit = 3) {
  const { rows } = await approvedIndex(db);
  const key = P.placeKey(P.splitCompound(typed).name);
  if (!key) return [];
  return rows
    .map((r) => ({ id: r.id, name: r.name_en || r.name_ar, name_ar: r.name_ar, score: Math.max(...P.keysOf(r).map((k) => P.dice(key, k)), 0) }))
    .filter((r) => r.score >= 0.45)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit);
}

module.exports = { resolve, normalize, suggest };
