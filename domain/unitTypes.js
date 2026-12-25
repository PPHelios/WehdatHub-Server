// domain/unitTypes.js — A project's available units grouped into the types a client is shown (type and rooms): how many,
// the lowest price and the area range, pure. Used by the presentation page and project payment offers.
"use strict";

/** A studio has one room; a unit with no rooms (an office, a shop) has none to show, never "0". */
const roomsOf = (u) => (u.property_type === "studio" ? 1 : Number(u.bedrooms) > 0 ? Number(u.bedrooms) : null);

/** Priced units → [{ type, rooms, count, from, area_min, area_max }] (areas null when unknown), cheapest first. */
function unitTypes(units = []) {
  const types = new Map();
  for (const u of units) {
    const price = Number(u.price_value);
    if (!(price > 0)) continue;
    const type = u.property_type || "other";
    const rooms = roomsOf(u);
    const key = `${type}|${rooms ?? ""}`;
    const t = types.get(key) || { type, rooms, count: 0, from: Infinity, area_min: null, area_max: null };
    t.count += 1;
    t.from = Math.min(t.from, price);
    const area = Number(u.area_value);
    if (area > 0) {
      t.area_min = t.area_min === null ? area : Math.min(t.area_min, area);
      t.area_max = t.area_max === null ? area : Math.max(t.area_max, area);
    }
    types.set(key, t);
  }
  return [...types.values()].sort((a, b) => a.from - b.from);
}

module.exports = { roomsOf, unitTypes };
