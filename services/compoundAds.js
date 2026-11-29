// services/compoundAds.js — The compound ad library (docs/plans/ad-studio.md): the WehdatHub description of each compound
// (compound_ad_texts, edited by the platform owner) and an agency's own version (agency_compound_ad_texts, at most one per
// compound, edited by the agency's owner or managers). Every saved agency version waits in the owner's review queue.
// Warnings (domain/adWarnings.js) are returned with each save and never block it. Usage goes to usage_events (counts only).
"use strict";

const Warnings = require("../domain/adWarnings");
const { placeKey } = require("../domain/mapPlaces");
const { isManager } = require("../lib/authz");
const UsageLog = require("../lib/usageLog");
const Vis = require("../lib/visibility");

const FIELDS = ["short_en", "short_ar", "long_en", "long_ar"];
const MAX = { short_en: 600, short_ar: 600, long_en: 1500, long_ar: 1500 };
const MAX_TAGS = 20;
const PAGE = 30;
const FILTERS = ["all", "ready", "held", "pending"];

const clean = (v) => {
  const s = String(v ?? "").replace(/\r\n?/g, "\n").replace(/[ \t]+/g, " ").trim();
  return s || null;
};

/** "#a #b, c" → ["#a", "#b", "#c"]: deduped (case-insensitive), at most 20, each at most 60 characters. */
function parseHashtags(input) {
  const list = Array.isArray(input) ? input : String(input ?? "").split(/[\s,،]+/);
  const seen = new Set();
  const out = [];
  for (const raw of list) {
    const t = String(raw || "").trim().replace(/^#+/, "").replace(/[^\p{L}\p{N}_]/gu, "");
    if (!t || t.length > 60 || seen.has(t.toLowerCase())) continue;
    seen.add(t.toLowerCase());
    out.push(`#${t}`);
    if (out.length === MAX_TAGS) break;
  }
  return out;
}

/** { ok, text } | { error: 'too_long', field }. Text fields trimmed, hashtags parsed. */
function readInput(input = {}) {
  const text = {};
  for (const f of FIELDS) {
    text[f] = clean(input[f]);
    if (text[f] && text[f].length > MAX[f]) return { error: "too_long", field: f };
  }
  text.hashtags = parseHashtags(input.hashtags);
  return { ok: true, text };
}

/** Warnings per text field: { short_en: [...], ... } (empty fields left out). */
function warningsFor(text) {
  const out = {};
  for (const f of FIELDS) {
    const w = Warnings.scan(text?.[f], { mode: "compound" });
    if (w.length) out[f] = w;
  }
  return out;
}
const countWarnings = (byField) => Object.values(byField).reduce((n, w) => n + w.length, 0);

function track(pool, broker, event, meta) {
  return UsageLog.record(pool, { agencyId: broker?.agency_id, brokerId: broker?.id, channel: "web", events: [{ event, ok: true, ms: null, meta }] }).catch(() => 0);
}

const SELECT = `SELECT p.id AS place_id, p.name_en, p.name_ar, p.developer, t.short_en, t.short_ar, t.long_en, t.long_ar, t.developer_ar,
  t.district_en, t.district_ar, COALESCE(t.hashtags, '{}') AS hashtags, COALESCE(t.ad_ready, false) AS ad_ready, t.version, t.updated_at,
  (t.place_id IS NOT NULL) AS in_library`;

/** The owner's list: { items, page, pages, total }. filter: all | ready | held | pending (agency versions to review). */
async function list(pool, { q = "", filter = "all", page = 1 } = {}) {
  const f = FILTERS.includes(filter) ? filter : "all";
  const args = [];
  const where = ["(t.place_id IS NOT NULL OR EXISTS (SELECT 1 FROM agency_compound_ad_texts a WHERE a.place_id = p.id))"];
  const term = String(q || "").trim().slice(0, 80);
  if (term) {
    args.push(`%${placeKey(term) || term.toLowerCase()}%`, `%${term}%`);
    where.push(`(p.name_key LIKE $${args.length - 1} OR p.name_ar ILIKE $${args.length} OR p.name_en ILIKE $${args.length} OR array_to_string(p.aliases, ' ') ILIKE $${args.length})`);
  }
  if (f === "ready") where.push("t.ad_ready");
  if (f === "held") where.push("NOT COALESCE(t.ad_ready, false)");
  if (f === "pending") where.push("EXISTS (SELECT 1 FROM agency_compound_ad_texts a WHERE a.place_id = p.id AND a.review = 'pending')");
  const from = `FROM map_places p LEFT JOIN compound_ad_texts t ON t.place_id = p.id WHERE ${where.join(" AND ")}`;
  const total = (await pool.query(`SELECT count(*)::int AS n ${from}`, args)).rows[0].n;
  const pages = Math.max(1, Math.ceil(total / PAGE));
  const pageNo = Math.min(Math.max(1, Number(page) || 1), pages);
  const { rows } = await pool.query(
    `${SELECT}, (SELECT count(*)::int FROM agency_compound_ad_texts a WHERE a.place_id = p.id AND a.review = 'pending') AS pending
     ${from} ORDER BY ${f === "pending" ? "(SELECT max(a.updated_at) FROM agency_compound_ad_texts a WHERE a.place_id = p.id AND a.review = 'pending') DESC, " : ""}lower(p.name_en) NULLS LAST, p.id
     LIMIT ${PAGE} OFFSET ${(pageNo - 1) * PAGE}`,
    args
  );
  return { items: rows, page: pageNo, pages, total, filter: f };
}

const AGENCY_FILTERS = ["ours", "custom", "missing", "all"];

/**
 * An agency's list (Ads page, Compounds tab): { items, page, pages, total, filter }. Each item has `units` (our active units
 * there), `own` (we keep our version), `ad_ready` and `updated` (WehdatHub changed its text after we saved ours).
 * filter: ours (compounds with our units, the default) | custom (our versions) | missing (our units, no usable text) | all.
 */
async function agencyList(pool, agencyId, { q = "", filter = "ours", page = 1 } = {}) {
  const f = AGENCY_FILTERS.includes(filter) ? filter : "ours";
  const args = [agencyId];
  const units = `(SELECT count(*)::int FROM listings l WHERE l.agency_id = $1 AND l.place_id = p.id AND l.status = 'active' AND ${Vis.units("l")})`;
  const where = [];
  const term = String(q || "").trim().slice(0, 80);
  if (term) {
    args.push(`%${placeKey(term) || term.toLowerCase()}%`, `%${term}%`);
    where.push(`(p.name_key LIKE $${args.length - 1} OR p.name_ar ILIKE $${args.length} OR p.name_en ILIKE $${args.length} OR array_to_string(p.aliases, ' ') ILIKE $${args.length})`);
  }
  if (f === "ours") where.push(`${units} > 0`);
  if (f === "custom") where.push("a.place_id IS NOT NULL");
  if (f === "missing") where.push(`${units} > 0 AND a.place_id IS NULL AND NOT COALESCE(t.ad_ready, false)`);
  // All: the library and our own versions; a search also reaches any compound on the map (to write the first text for it).
  if (f === "all" && !term) where.push("(t.place_id IS NOT NULL OR a.place_id IS NOT NULL)");
  const from = `FROM map_places p LEFT JOIN compound_ad_texts t ON t.place_id = p.id
    LEFT JOIN agency_compound_ad_texts a ON a.agency_id = $1 AND a.place_id = p.id ${where.length ? `WHERE ${where.join(" AND ")}` : ""}`;
  const total = (await pool.query(`SELECT count(*)::int AS n ${from}`, args)).rows[0].n;
  const pages = Math.max(1, Math.ceil(total / PAGE));
  const pageNo = Math.min(Math.max(1, Number(page) || 1), pages);
  const { rows } = await pool.query(
    `SELECT p.id AS place_id, p.name_en, p.name_ar, t.district_en, t.district_ar, COALESCE(t.ad_ready, false) AS ad_ready, ${units} AS units,
       (a.place_id IS NOT NULL) AS own, (a.place_id IS NOT NULL AND t.version IS NOT NULL AND a.based_on_version IS NOT NULL AND t.version > a.based_on_version) AS updated
     ${from} ORDER BY ${units} DESC, lower(p.name_en) NULLS LAST, p.id LIMIT ${PAGE} OFFSET ${(pageNo - 1) * PAGE}`,
    args
  );
  return { items: rows, page: pageNo, pages, total, filter: f };
}

/** The WehdatHub version of one compound (with the compound's names), or null when the compound does not exist. */
async function libraryText(pool, placeId) {
  if (!/^[0-9a-f-]{36}$/i.test(String(placeId))) return null;
  const { rows } = await pool.query(`${SELECT} FROM map_places p LEFT JOIN compound_ad_texts t ON t.place_id = p.id WHERE p.id = $1`, [placeId]);
  return rows[0] || null;
}

/** The platform owner saves the WehdatHub version: { ok, version, warnings } | { error }. Callers check the owner first. */
async function saveLibrary(pool, broker, placeId, input) {
  const place = await libraryText(pool, placeId);
  if (!place) return { error: "not_found" };
  const read = readInput(input);
  if (!read.ok) return read;
  const t = read.text;
  const adReady = input.ad_ready === true || input.ad_ready === "1" || input.ad_ready === "on";
  const { rows } = await pool.query(
    `INSERT INTO compound_ad_texts (place_id, short_en, short_ar, long_en, long_ar, hashtags, ad_ready, updated_by, updated_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, NOW())
     ON CONFLICT (place_id) DO UPDATE SET short_en = EXCLUDED.short_en, short_ar = EXCLUDED.short_ar, long_en = EXCLUDED.long_en,
       long_ar = EXCLUDED.long_ar, hashtags = EXCLUDED.hashtags, ad_ready = EXCLUDED.ad_ready, updated_by = EXCLUDED.updated_by,
       updated_at = NOW(), version = compound_ad_texts.version + 1
     RETURNING version`,
    [placeId, t.short_en, t.short_ar, t.long_en, t.long_ar, t.hashtags, adReady, broker?.id || null]
  );
  const warnings = warningsFor(t);
  await track(pool, broker, "compound_ad_library_save", { warnings: countWarnings(warnings), ready: adReady });
  return { ok: true, version: rows[0].version, warnings };
}

/** The agency's own version of a compound, or null. */
async function agencyText(pool, agencyId, placeId) {
  if (!agencyId || !/^[0-9a-f-]{36}$/i.test(String(placeId))) return null;
  const { rows } = await pool.query("SELECT * FROM agency_compound_ad_texts WHERE agency_id = $1 AND place_id = $2", [agencyId, placeId]);
  return rows[0] || null;
}

/**
 * The text an agency's ads use for a compound: { source: 'agency' | 'library' | null, text, library, own, libraryUpdated }.
 * The agency's version wins; the WehdatHub version is used only when it is marked ready; null when neither exists.
 */
async function resolve(pool, agencyId, placeId) {
  const [library, own] = await Promise.all([libraryText(pool, placeId), agencyText(pool, agencyId, placeId)]);
  if (!library) return null;
  const libraryUsable = library.in_library && library.ad_ready;
  const source = own ? "agency" : libraryUsable ? "library" : null;
  const pick = own || (libraryUsable ? library : null);
  const text = pick ? Object.fromEntries([...FIELDS, "hashtags"].map((f) => [f, pick[f] ?? (f === "hashtags" ? [] : null)])) : null;
  // The library's hashtags still apply when the agency kept none of its own.
  if (text && own && !own.hashtags?.length) text.hashtags = library.hashtags || [];
  return { source, text, library, own, libraryUpdated: Boolean(own && library.version && own.based_on_version != null && library.version > own.based_on_version) };
}

/** An agency's owner or manager saves the agency's version (it goes to the owner's review queue): { ok, warnings } | { error }. */
async function saveAgency(pool, broker, placeId, input) {
  if (!isManager(broker) || !broker.agency_id) return { error: "forbidden" };
  const library = await libraryText(pool, placeId);
  if (!library) return { error: "not_found" };
  const read = readInput(input);
  if (!read.ok) return read;
  const t = read.text;
  if (!FIELDS.some((f) => t[f])) return { error: "empty" };
  await pool.query(
    `INSERT INTO agency_compound_ad_texts (agency_id, place_id, short_en, short_ar, long_en, long_ar, hashtags, based_on_version, updated_by, updated_at, review, reviewed_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, NOW(), 'pending', NULL)
     ON CONFLICT (agency_id, place_id) DO UPDATE SET short_en = EXCLUDED.short_en, short_ar = EXCLUDED.short_ar, long_en = EXCLUDED.long_en,
       long_ar = EXCLUDED.long_ar, hashtags = EXCLUDED.hashtags, based_on_version = EXCLUDED.based_on_version, updated_by = EXCLUDED.updated_by,
       updated_at = NOW(), review = 'pending', reviewed_at = NULL`,
    [broker.agency_id, placeId, t.short_en, t.short_ar, t.long_en, t.long_ar, t.hashtags, library.version || null, broker.id]
  );
  const warnings = warningsFor(t);
  await track(pool, broker, "compound_ad_save", { warnings: countWarnings(warnings), had_library: Boolean(library.in_library) });
  return { ok: true, warnings };
}

/** Back to the WehdatHub version: the agency's own version is removed. */
async function resetAgency(pool, broker, placeId) {
  if (!isManager(broker) || !broker.agency_id) return { error: "forbidden" };
  const r = await pool.query("DELETE FROM agency_compound_ad_texts WHERE agency_id = $1 AND place_id = $2", [broker.agency_id, placeId]);
  if (r.rowCount) await track(pool, broker, "compound_ad_reset", null);
  return { ok: true, removed: r.rowCount };
}

// ---- The platform owner's review queue (callers check the owner first) ----------------------------------------------------

/**
 * One compound's agency versions waiting for review, newest first, without the agency's name (only an opaque key to act on):
 * { pending: [{ key, short_en, …, hashtags, updated_at, based_on_version, warnings }], agencies } — agencies = how many keep a version.
 */
async function pendingFor(pool, placeId) {
  if (!/^[0-9a-f-]{36}$/i.test(String(placeId))) return { pending: [], agencies: 0 };
  const { rows } = await pool.query(
    `SELECT agency_id AS key, short_en, short_ar, long_en, long_ar, hashtags, updated_at, based_on_version, review
       FROM agency_compound_ad_texts WHERE place_id = $1 ORDER BY updated_at DESC`,
    [placeId]
  );
  return { pending: rows.filter((r) => r.review === "pending").map((r) => ({ ...r, warnings: warningsFor(r) })), agencies: rows.length };
}

/** Marks a version reviewed; an adopted one is also marked as based on the library's new version (no false "WehdatHub updated"). */
async function markReviewed(pool, placeId, agencyId, review, version = null) {
  const r = await pool.query(
    `UPDATE agency_compound_ad_texts SET review = $3, reviewed_at = NOW(), based_on_version = COALESCE($4, based_on_version)
      WHERE place_id = $1 AND agency_id = $2 AND review = 'pending'`,
    [placeId, agencyId, review, version]
  );
  return r.rowCount;
}

/**
 * Adopt an agency's version into the WehdatHub library as it is: each text it has replaces the library's (empty ones keep the
 * library's), its hashtags when it has any; the compound becomes ready for ads. { ok, version } | { error }.
 */
async function adopt(pool, broker, placeId, agencyId) {
  if (!/^[0-9a-f-]{36}$/i.test(String(agencyId))) return { error: "not_found" };
  const [own, library] = await Promise.all([agencyText(pool, agencyId, placeId), libraryText(pool, placeId)]);
  if (!own || !library || own.review !== "pending") return { error: "not_found" };
  const input = Object.fromEntries(FIELDS.map((f) => [f, own[f] || library[f]]));
  input.hashtags = own.hashtags?.length ? own.hashtags : library.hashtags;
  input.ad_ready = true;
  const saved = await saveLibrary(pool, broker, placeId, input);
  if (!saved.ok) return saved;
  await markReviewed(pool, placeId, agencyId, "adopted", saved.version);
  await track(pool, broker, "compound_ad_adopt", { edited: false });
  return { ok: true, version: saved.version };
}

/** After the owner edited an agency's version in the library editor and saved: mark it adopted. */
async function adoptedAfterEdit(pool, broker, placeId, agencyId, version) {
  if (!/^[0-9a-f-]{36}$/i.test(String(agencyId))) return 0;
  const n = await markReviewed(pool, placeId, agencyId, "adopted", version);
  if (n) await track(pool, broker, "compound_ad_adopt", { edited: true });
  return n;
}

async function dismiss(pool, broker, placeId, agencyId) {
  if (!/^[0-9a-f-]{36}$/i.test(String(agencyId))) return { error: "not_found" };
  const n = await markReviewed(pool, placeId, agencyId, "dismissed");
  if (!n) return { error: "not_found" };
  await track(pool, broker, "compound_ad_dismiss", null);
  return { ok: true };
}

/** How many agency versions wait for review (all compounds). */
async function pendingCount(pool) {
  return (await pool.query("SELECT count(*)::int AS n FROM agency_compound_ad_texts WHERE review = 'pending'")).rows[0].n;
}

module.exports = {
  FIELDS, MAX, FILTERS, AGENCY_FILTERS, parseHashtags, readInput, warningsFor, list, agencyList, libraryText, saveLibrary, agencyText, resolve,
  saveAgency, resetAgency, pendingFor, adopt, adoptedAfterEdit, dismiss, pendingCount
};
