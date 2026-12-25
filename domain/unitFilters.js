// domain/unitFilters.js — The units list's filters, one copy for the website (web/routes/units.js) and the app
// (api/units.js), so both offer the same choices and read them the same way (QA round 3, finding 90). Pure: it returns the
// SQL conditions with ? placeholders and their values; the caller numbers them after its own leading parameters.
"use strict";

const Deal = require("./dealType");
const Places = require("./places");
const { codeWordPatterns, codeKey, codeKeySql } = require("./searchText");
const { PROPERTY_TYPES } = require("./fieldRules");
const { FURNISHING_STATUSES, FINISHING_STATUSES } = require("./furnishingStatus");

const OLD_AFTER_DAYS = 21; // "Units to check" (services/today.js uses the same number)
const DAY = 24 * 3600 * 1000;
const oneOf = (v, list) => (list.includes(String(v || "")) ? String(v) : "");

/** The area a typed word names exactly ("Sheikh Zayed", "التجمع"), or null. */
function areaOf(text) {
  const hit = String(text || "").trim() ? Places.resolvePlace(text) : null;
  return hit?.kind === "area" ? hit.key : null;
}

/**
 * Units of a whole area: by their own area key (district, city, compound) or by the area picked for them in the areas tree,
 * so a unit that names only a district inside New Cairo is still in New Cairo. add(value) returns the value's placeholder.
 */
function areaSql(alias, key, add) {
  const c = (name) => (alias ? `${alias}.${name}` : name);
  const names = (Places.AREAS[key] || []).map((n) => n.toLowerCase());
  return `(${c("area_key")} = ${add(key)} OR ${c("area_id")} IN (SELECT id FROM areas WHERE parent_id IS NULL AND status = 'approved' AND (lower(name_en) = ANY(${add(names)}::text[]) OR name_ar = ANY(${add(names)}::text[]))))`;
}

/**
 * Reads the filter query: the values a page needs to keep in its links, all cleaned.
 * isOwner: only the agency owner may ask for private (VIP) units.
 */
function read(q = {}, { isOwner = false, status = "active" } = {}) {
  const staleDays = parseInt(q.staleDays, 10);
  const bedrooms = parseInt(q.bedrooms, 10);
  return {
    mine: q.mine === "1" || q.mine === true,
    old: (q.old === "1" || q.old === true) && status === "active",
    onlyPrivate: (q.private === "1" || q.private === true) && isOwner,
    staleDays: staleDays >= 1 && staleDays <= 3650 ? staleDays : 0,
    type: oneOf(q.type, PROPERTY_TYPES),
    furnishing: oneOf(q.furnishing, [...FURNISHING_STATUSES, "none"]),
    finishing: oneOf(q.finishing, [...FINISHING_STATUSES, "none"]),
    deal: Deal.clean(q.deal),
    pmin: String(q.pmin || "").slice(0, 20),
    pmax: String(q.pmax || "").slice(0, 20),
    bedrooms: bedrooms >= 0 && bedrooms <= 20 ? bedrooms : null,
    q: String(q.q || "").trim().slice(0, 40)
  };
}

/**
 * The conditions for read()'s filters → [{ sql, values }]. alias: the listings table's alias ("" for none). compound: the
 * exact compound name the caller resolved (or ""). now: for "units to check" and "not updated for N days".
 */
function conditions(f, { brokerId, alias = "", compound = "", compoundPart = false, area = null, now = new Date() } = {}) {
  const c = (name) => (alias ? `${alias}.${name}` : name);
  const out = [];
  const add = (sql, ...values) => out.push({ sql, values });
  if (f.mine) add(`${c("broker_id")} = ?`, brokerId);
  if (f.onlyPrivate) add(`${c("is_private")}`);
  if (f.old) {
    add(`${c("inventory_type")} IS DISTINCT FROM 'developer_model'`);
    add(`COALESCE(${c("confirmed_at")}, ${c("updated_at")}, ${c("created_at")}) < ?`, new Date(now.getTime() - OLD_AFTER_DAYS * DAY).toISOString());
  }
  if (f.staleDays) add(`COALESCE(${c("updated_at")}, ${c("created_at")}) < ?`, new Date(now.getTime() - f.staleDays * DAY).toISOString());
  if (area) {
    const values = [];
    add(areaSql(alias, area, (v) => (values.push(v), "?")), ...values);
  }
  if (compound) {
    const key = codeKey(compound);
    if (!key) add(`${c("compound")} = ?`, compound);
    // A name not in the list matches part of the Arabic or English compound name.
    else if (compoundPart) add(`(${codeKeySql(c("compound"))} || '|' || ${codeKeySql(c("compound_en"))}) LIKE '%' || ? || '%'`, key);
    else add(`${codeKeySql(c("compound"))} = ?`, key);
  }
  if (f.type) add(`${c("property_type")} = ?`, f.type);
  if (f.furnishing === "none") add(`${c("furnishing")} IS NULL`);
  else if (f.furnishing) add(`${c("furnishing")} = ?`, f.furnishing);
  if (f.finishing === "none") add(`${c("finishing")} IS NULL`);
  else if (f.finishing) add(`${c("finishing")} = ?`, f.finishing);
  if (f.deal) add(Deal.sql(f.deal, alias));
  const pmin = Deal.parseMoney(f.pmin);
  const pmax = Deal.parseMoney(f.pmax);
  // The range is in EGP: a USD or EUR unit's number is not comparable, so those units are left out while a price range is set.
  if (pmin || pmax) add(`COALESCE(${c("details")}->>'currency', 'EGP') NOT IN ('USD', 'EUR')`);
  if (pmin) add(`${c("price_value")} >= ?`, pmin);
  if (pmax) add(`${c("price_value")} <= ?`, pmax);
  // A studio is one room; 0 is an old link asking for studios.
  if (f.bedrooms === 0) add(`${c("property_type")} = ?`, "studio");
  else if (f.bedrooms !== null && f.bedrooms !== undefined) add(`(CASE WHEN ${c("property_type")} = 'studio' THEN 1 ELSE ${c("bedrooms")} END) = ?`, f.bedrooms);
  if (f.q) {
    const words = codeWordPatterns(f.q);
    if (words.length) {
      // Code, developer code and compound names with spaces and dashes removed. "qqq" keeps the fields apart; one pass of
      // normalize_search over all of them keeps it quick.
      const all = `concat_ws(' qqq ', ${c("code")}, ${c("developer_unit_code")}, ${c("compound")}, ${c("compound_en")})`;
      add(`replace(${codeKeySql(all)}, 'qqq', '|') LIKE ALL(?::text[])`, words);
    } else {
      const like = f.q.replace(/[%_\\]/g, (ch) => `\\${ch}`);
      add(`(${c("code")} ILIKE '%' || ? || '%' OR ${c("developer_unit_code")} ILIKE '%' || ? || '%' OR ${c("compound")} ILIKE '%' || ? || '%')`, like, like, like);
    }
  }
  return out;
}

/** Appends conditions to a caller's where list and args (Postgres $n numbering). */
function appendTo(where, args, list) {
  for (const { sql, values } of list) {
    let s = sql;
    for (const v of values) {
      args.push(v);
      s = s.replace("?", `$${args.length}`);
    }
    where.push(s);
  }
}

module.exports = { areaOf, areaSql, read, conditions, appendTo, OLD_AFTER_DAYS };
