// services/leadRequests.js — What a buyer or tenant is looking for (Release 3 step 7). A request is a saved search
// tied to the lead (saved_searches.lead_id, up to 3 per lead, several places each), owned by the lead's broker and
// alerting by default. Saving one records the units that already fit it (lead_matches, status new, shown and never
// alerted), so the match sweep (services/matchSweep.js) only alerts on units that newly fit.
"use strict";
const { roomsOf, roomsSql } = require("../domain/fieldRules");

const Leads = require("./leads");
const Search = require("./search");
const Fx = require("./fx");
const Authz = require("../lib/authz");
const Card = require("../domain/leadCard");
const Phone = require("../domain/phone");
const Q = require("../domain/searchQuery");
const SearchLink = require("../domain/searchLink");
const { withTransaction } = require("../lib/db");
const Vis = require("../lib/visibility");

const { PROPERTY_TYPES } = require("../domain/fieldRules");
const Stages = require("../domain/leadStages");
const { normalizeDigits } = require("../lib/text");

function captureFilters(criteria, kind, token) {
  if (!Stages.WANTS_UNIT.includes(kind)) return {};
  if (token) {
    const filters = SearchLink.decodeFilters(token);
    if (!Q.hasAnyFilter({ filters }) || filters.code) return { error: "request_empty" };
    return { filters: { ...filters, listing_type: kind === "tenant" ? "rent" : "sale" } };
  }
  if (criteria == null) return {};
  if (typeof criteria !== "object" || Array.isArray(criteria)) return { error: "request_invalid" };
  const { place: rawPlace = "", type = "", types: rawTypes = null, budget: rawBudget = "", currency = "EGP" } = criteria;
  if (typeof rawPlace !== "string" || !["string", "number"].includes(typeof rawBudget)) return { error: "request_invalid" };
  const place = rawPlace.trim();
  const budget = normalizeDigits(String(rawBudget)).replace(/[,\s٬]/g, "").trim();
  if (rawTypes !== null && !Array.isArray(rawTypes)) return { error: "request_invalid" };
  const one = typeof type === "string" ? type.trim() : "";
  let listTypes = [...new Set((rawTypes || []).filter((t) => typeof t === "string" && t.trim()).map((t) => t.trim()))];
  // Older apps edit only `type` and send the stored `types` back: the corrected single type wins.
  if (one && !listTypes.includes(one)) listTypes = [one];
  // Rooms: whole numbers from 1 (a studio is 1 room; there is no 0), as on the website.
  const [bedsMin, bedsMax] = ["bedrooms_min", "bedrooms_max"].map((k) => normalizeDigits(String(criteria[k] ?? "")).trim());
  if ([bedsMin, bedsMax].some((v) => v && !(/^[0-9]{1,2}$/.test(v) && Number(v) >= 1 && Number(v) <= 20)) || (bedsMin && bedsMax && Number(bedsMin) > Number(bedsMax))) return { error: "request_invalid" };
  if (!place && !listTypes.length && !budget && !bedsMin && !bedsMax) return {};
  if (place.length > 120 ||
      listTypes.some((t) => !PROPERTY_TYPES.includes(t)) ||
      !["EGP", "USD", "EUR"].includes(currency) ||
      (budget !== "" && !/^[0-9]{1,12}$/.test(String(budget))) ||
      (budget !== "" && Number(budget) <= 0)) return { error: "request_invalid" };
  const filters = SearchLink.filtersFromForm({ place, type: listTypes.length === 1 ? listTypes[0] : listTypes, price_max: budget || undefined, bedrooms_min: bedsMin || undefined, bedrooms_max: bedsMax || undefined });
  if (!Q.hasAnyFilter({ filters })) return { error: "request_invalid" };
  return { filters: SearchLink.sanitizeFilters({ ...filters, listing_type: kind === "tenant" ? "rent" : "sale", currency: budget ? currency : null }) };
}

// Prefill only when the compact form can represent the entire extracted search.
function captureSuggestion(rawFilters, kind, lang) {
  if (!rawFilters || !Stages.WANTS_UNIT.includes(kind)) return null;
  const filters = SearchLink.sanitizeFilters(rawFilters);
  const form = SearchLink.formFromFilters(filters, lang);
  const criteria = {
    place: form.place,
    type: form.type[0] || "",
    ...(form.type.length > 1 ? { types: form.type } : {}),
    budget: String(form.price_max),
    ...roomsOfForm(form),
    currency: filters.currency || "EGP"
  };
  const rebuilt = captureFilters(criteria, kind).filters;
  const expected = {
    ...filters,
    property_type_order: filters.property_types.length === 1 ? rebuilt?.property_type_order : filters.property_type_order,
    listing_type: filters.listing_type || (kind === "tenant" ? "rent" : "sale"),
    currency: filters.price_max === null ? null : filters.currency || "EGP"
  };
  return rebuilt && SearchLink.encodeFilters(rebuilt) === SearchLink.encodeFilters(expected) ? criteria : null;
}

const ROOM_KEYS = ["bedrooms_min", "bedrooms_max"];
/** The rooms a form shows, as text; a side that was not asked is left out. */
const roomsOfForm = (form) => Object.fromEntries(ROOM_KEYS.filter((k) => Number(form[k]) > 0).map((k) => [k, String(form[k])]));

/** A saved request as the app's short form shows it: place, types, rooms, budget and its currency. */
function editableCriteria(filters, lang = "ar") {
  const form = SearchLink.formFromFilters(filters, lang);
  return { place: form.place, type: form.type[0] || "", ...(form.type.length > 1 ? { types: form.type } : {}), budget: String(form.price_max), ...roomsOfForm(form), currency: filters.currency || "EGP" };
}

const PLACE_KEYS = ["places", "place_terms", "area_scope"];
const pickKeys = (from, keys) => Object.fromEntries(keys.map((k) => [k, from[k]]));
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

/**
 * The app's short form edits place, types, rooms and budget. Only what was changed in it replaces the saved value, so area
 * and the other filters of a request made on the website or from a search stay.
 */
function editFromCriteria(old, criteria, kind) {
  const c = criteria && typeof criteria === "object" ? criteria : {};
  const { filters: next, error } = captureFilters(c, kind);
  if (error) return { error };
  if (!next) return { error: "request_empty" };
  const before = editableCriteria(old, c.lang === "en" ? "en" : "ar");
  const typesOf = (x) => [...new Set([x.type, ...(x.types || [])].filter(Boolean))].sort();
  // The short form has no buy/rent choice: the saved one stays.
  const out = { ...old, listing_type: old.listing_type || next.listing_type };
  const placeNow = String(c.place || "").trim();
  if (placeNow !== before.place && placeNow !== editableCriteria(old, c.lang === "en" ? "ar" : "en").place) Object.assign(out, pickKeys(next, PLACE_KEYS));
  if (!same(typesOf(c), typesOf(before))) Object.assign(out, pickKeys(next, ["property_types", "property_type_order"]));
  // An app without the rooms fields sends neither: the saved rooms stay.
  for (const k of ROOM_KEYS) {
    if (c[k] !== undefined && normalizeDigits(String(c[k])).trim() !== (before[k] || "")) out[k] = next[k];
  }
  if (normalizeDigits(String(c.budget ?? "")).replace(/[,\s٬]/g, "").trim() !== before.budget || (c.currency || "EGP") !== before.currency) {
    const others = ["price_min", "max_down_payment", "max_installment"].filter((k) => old[k] != null);
    out.price_max = next.price_max;
    // With the budget emptied, the other money filters keep their currency. A new currency cannot keep the old amounts.
    if (next.price_max == null && others.length) out.currency = old.currency;
    else {
      out.currency = next.currency;
      if ((next.currency || "EGP") !== (old.currency || "EGP")) for (const k of others) out[k] = null;
    }
  }
  return { filters: SearchLink.sanitizeFilters(out) };
}

/** The website's full form. Filters it has no field for (or shows only in part) are kept when their field was left as it was. */
function editFromForm(old, body, lang) {
  const next = SearchLink.filtersFromForm(body);
  const shown = SearchLink.formFromFilters(old, lang);
  const out = { ...next, currency: old.currency, sort: old.sort, payment_years: old.payment_years, payment_down_pct: old.payment_down_pct };
  if (String(body.place || "").trim() === shown.place) Object.assign(out, pickKeys(old, PLACE_KEYS));
  if (same([...next.property_types].sort(), [...old.property_types].sort())) out.property_type_order = old.property_type_order;
  if (String(body.finishing || "") === (old.finishing[0] || "")) out.finishing = old.finishing;
  // The form ticks "Resale" when nothing was chosen.
  if (!old.market && next.market === "resale") out.market = null;
  return SearchLink.sanitizeFilters(out);
}

const MAX_REQUESTS = 3;
const SHOWN = 5;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Minimum criteria required to turn on automatic alerts: buy/rent + subarea/compound + unit type + budget. */
function alertEligibility(rawFilters) {
  const f = SearchLink.sanitizeFilters(rawFilters || {});
  const missing = [];
  if (!["sale", "rent"].includes(f.listing_type)) missing.push("listing_type");
  const hasSpecificPlace = (f.places || []).some((p) => p.kind === "compound") || (f.area_scope?.subzones || []).length > 0;
  if (!hasSpecificPlace) missing.push("location");
  if (!(f.property_types || []).length) missing.push("property_type");
  if (!(f.price_max > 0) || !["EGP", "USD", "EUR"].includes(f.currency || "EGP")) missing.push("budget");
  return { ok: missing.length === 0, missing };
}

/** Mandatory specification check shared by baseline recording and automatic alert sweep. */
function hasMandatorySpecs(f, u) {
  if ((f.bedrooms_min != null || f.bedrooms_max != null) && roomsOf(u) == null) return false;
  if (f.bathrooms_min != null && u.bathrooms == null) return false;
  if ((f.area_min != null || f.area_max != null) && u.area_value == null) return false;
  if ((f.floor_min != null || f.floor_max != null) && u.floor_level == null) return false;
  return true;
}

function mandatorySpecSql(f, alias = "m") {
  const parts = [];
  if (f.bedrooms_min != null || f.bedrooms_max != null) parts.push(`${roomsSql(alias)} IS NOT NULL`);
  if (f.bathrooms_min != null) parts.push(`${alias}.bathrooms IS NOT NULL`);
  if (f.area_min != null || f.area_max != null) parts.push(`${alias}.area_value IS NOT NULL`);
  if (f.floor_min != null || f.floor_max != null) parts.push(`${alias}.floor_level IS NOT NULL`);
  return parts.length ? parts.join(" AND ") : "TRUE";
}

/** Records every currently matching listing as status 'new' in lead_matches (no cap, same mandatory-spec rules as matchSweep). */
async function recordBaseline(db, agencyId, leadId, searchId, filters, now = new Date(), { pruneNew = false } = {}) {
  const fx = await Fx.loadRates(db, agencyId);
  const { sql, params } = Search.buildSearchQuery(agencyId, { filters }, { limit: null, fx });
  const specSql = mandatorySpecSql(filters, "m");
  if (pruneNew) {
    await db.query(
      `DELETE FROM lead_matches WHERE agency_id = $${params.length + 1} AND search_id = $${params.length + 2} AND status = 'new'
         AND NOT EXISTS (SELECT 1 FROM (${sql}) m WHERE m.id = lead_matches.listing_id AND ${specSql})`,
      [...params, agencyId, searchId]
    );
  }
  await db.query(
    `INSERT INTO lead_matches (agency_id, lead_id, search_id, listing_id, status, created_at)
     SELECT $${params.length + 1}, $${params.length + 2}::uuid, $${params.length + 3}, m.id, 'new', $${params.length + 4}
       FROM (${sql}) m
      WHERE ${specSql}
     ON CONFLICT (search_id, listing_id) DO NOTHING`,
    [...params, agencyId, leadId, searchId, now.toISOString()]
  );
}

/** The lead's requests, oldest first. */
async function listRequests(pool, actor, lead) {
  const { rows } = await pool.query(
    "SELECT id, filters, alerts_enabled, fulfilled_at, created_at, updated_at FROM saved_searches WHERE agency_id = $1 AND lead_id = $2 AND fulfilled_at IS NULL ORDER BY created_at, id",
    [actor.agency_id, lead.id]
  );
  return rows.map((r) => ({ ...r, filters: SearchLink.sanitizeFilters(r.filters) }));
}

/** Units that fit the filters now (the strict search, same SQL as search). → { total, ids, rows (first 5) } */
async function currentMatches(pool, agencyId, filters, { limit = SHOWN, searchId = null, includeDismissed = false } = {}) {
  const fx = await Fx.loadRates(pool, agencyId);
  if (searchId && !includeDismissed) {
    const { sql, params } = Search.buildSearchQuery(agencyId, { filters }, { limit: null, fx });
    const { rows } = await pool.query(
      `SELECT m.*, COUNT(*) OVER() AS filtered_total
         FROM (${sql}) m
        WHERE NOT EXISTS (
          SELECT 1 FROM lead_matches dm
           WHERE dm.agency_id = $${params.length + 1} AND dm.search_id = $${params.length + 2} AND dm.listing_id = m.id AND dm.status = 'dismissed'
        )
        LIMIT $${params.length + 3}`,
      [...params, agencyId, searchId, limit]
    );
    return { total: rows.length ? Number(rows[0].filtered_total) : 0, ids: rows.map((r) => r.id), rows: rows.slice(0, SHOWN) };
  }
  const { sql, params } = Search.buildSearchQuery(agencyId, { filters }, { limit, fx });
  const { rows } = await pool.query(sql, params);
  return { total: rows.length ? Number(rows[0].total_count) : 0, ids: rows.map((r) => r.id), rows: rows.slice(0, SHOWN) };
}

/** Current match counts for one page of requests, in input order. */
async function matchCounts(pool, agencyId, filtersList) {
  if (!filtersList.length) return [];
  const fx = await Fx.loadRates(pool, agencyId);
  const args = [];
  const queries = filtersList.map((filters, index) => {
    const { sql, params } = Search.buildSearchQuery(agencyId, { filters }, { limit: 1, fx });
    const offset = args.length;
    args.push(...params);
    const query = sql.replace(/\$(\d+)/g, (_, n) => "$" + (offset + Number(n)));
    return `SELECT ${index} AS idx, COALESCE((SELECT total_count FROM (${query}) matches), 0) AS total`;
  });
  const { rows } = await pool.query(queries.join(" UNION ALL "), args);
  const totals = [];
  for (const r of rows) totals[r.idx] = Number(r.total);
  return totals;
}

/**
 * Adds a request to a lead, or replaces one (requestId).
 * @returns {Promise<{ ok, request, lead, matches: { total, rows } } | { error: "not_found"|"forbidden"|"request_empty"|"too_many_requests" }>}
 */
async function saveRequest(pool, actor, leadKey, rawFilters, { requestId = null, now = new Date(), alerts = true } = {}) {
  const lead = await Leads.getLead(pool, actor, leadKey);
  if (!lead) return { error: "not_found" };
  if (!Authz.canEditLead(actor, lead)) return { error: "forbidden" };
  const sanitized = SearchLink.sanitizeFilters(rawFilters || {});
  if (!sanitized || !Q.hasAnyFilter({ filters: sanitized }) || sanitized.code) return { error: "request_empty" };
  const derivedType = lead.kind === "tenant" ? "rent" : lead.kind === "buyer" ? "sale" : null;
  const filters = !sanitized.listing_type && derivedType ? { ...sanitized, listing_type: derivedType } : sanitized;
  if (requestId && !UUID.test(String(requestId))) return { error: "not_found" };
  const elig = alertEligibility(filters);
  const effectiveAlerts = Boolean(alerts) && elig.ok;
  const name = Card.requestSummary(filters, "ar").replace(/\s+/g, " ").trim().slice(0, 80) || "طلب";
  const owner = lead.assigned_broker_id || actor.id;
  const found = await currentMatches(pool, actor.agency_id, filters);

  const out = await withTransaction(pool, (client) => writeRequest(client, actor, lead, filters, { requestId, name, owner, now, alerts: effectiveAlerts }));
  if (out.error) return out;
  // The timeline (and the 10-minute undo of the event itself; the request stays until removed).
  const ev = await Leads.noteRequest(pool, actor, lead.id, filters, { now, requestId: out.request.id });
  return { ok: true, request: { ...out.request, filters }, lead: ev.lead || lead, matches: { total: found.total, rows: found.rows }, ...(alerts && !elig.ok ? { alertsBlocked: elig.missing } : {}) };
}

// Used by captureLead within the transaction that created or locked the lead.
async function saveCapturedRequest(client, actor, lead, filters, now) {
  const name = Card.requestSummary(filters, "ar").replace(/\s+/g, " ").trim().slice(0, 80) || "طلب";
  const owner = lead.assigned_broker_id || (Authz.isDataEntry(actor) ? null : actor.id);
  if (!owner) return { error: "request_forbidden" };
  const elig = alertEligibility(filters);
  return writeRequest(client, actor, lead, filters, { name, owner, now, dedupe: true, alerts: elig.ok });
}

async function writeRequest(client, actor, lead, filters, { requestId, name, owner, now, dedupe, alerts = true }) {
  // One writer per lead, so two taps can't make a fourth request.
  await client.query("SELECT 1 FROM leads WHERE " + Vis.leads("leads") + " AND id = $1 AND agency_id = $2 FOR UPDATE", [lead.id, actor.agency_id]);
  if (dedupe) {
    const { rows } = await client.query(
      "SELECT id FROM saved_searches WHERE agency_id = $1 AND lead_id = $2 AND fulfilled_at IS NULL AND filters = $3::jsonb",
      [actor.agency_id, lead.id, JSON.stringify(filters)]
    );
    if (rows[0]) return { request: rows[0], duplicate: true };
  }
  let request;
  if (requestId) {
    const { rows: prevRows } = await client.query(
      "SELECT alerts_enabled FROM saved_searches WHERE id = $1 AND agency_id = $2 AND lead_id = $3 FOR UPDATE",
      [requestId, actor.agency_id, lead.id]
    );
    if (!prevRows[0]) return { error: "not_found" };
    // Preserve deliberately paused alerts; disable alerts if edited filters no longer meet minimum requirements.
    const nextAlerts = Boolean(prevRows[0].alerts_enabled) && alertEligibility(filters).ok;
    const { rows } = await client.query(
      `UPDATE saved_searches SET filters = $4::jsonb, name = $5, broker_id = $6, alerts_enabled = $8, updated_at = $7
        WHERE id = $1 AND agency_id = $2 AND lead_id = $3 RETURNING id, filters, alerts_enabled, created_at`,
      [requestId, actor.agency_id, lead.id, JSON.stringify(filters), name, owner, now.toISOString(), nextAlerts]
    );
    request = rows[0];
    // Only record/refresh baseline when alerts are enabled; never bloat lead_matches for disabled alerts.
    if (nextAlerts) await recordBaseline(client, actor.agency_id, lead.id, request.id, filters, now, { pruneNew: true });
    return { request };
  }
  const { rows: n } = await client.query("SELECT count(*)::int AS n FROM saved_searches WHERE agency_id = $1 AND lead_id = $2 AND fulfilled_at IS NULL", [actor.agency_id, lead.id]);
  if (n[0].n >= MAX_REQUESTS) return { error: "too_many_requests" };
  // A broker holds at most 30 open client requests (tied to a lead or not).
  if (alerts && (await require("./savedSearches").alertingCount(client, { agency_id: actor.agency_id, id: owner })) >= require("./savedSearches").MAX_ALERTING) return { error: "too_many_requests_broker" };
  const { rows } = await client.query(
    `INSERT INTO saved_searches (agency_id, broker_id, lead_id, name, filters, alerts_enabled, last_run_at, created_at, updated_at)
     VALUES ($1, $2, $3, $4, $5::jsonb, $7, $6, $6, $6) RETURNING id, filters, alerts_enabled, created_at`,
    [actor.agency_id, owner, lead.id, name, JSON.stringify(filters), now.toISOString(), alerts]
  );
  request = rows[0];
  if (alerts) await recordBaseline(client, actor.agency_id, lead.id, request.id, filters, now);
  return { request };
}

/**
 * Edits a saved request in place (alerts stay as they were). `build(oldFilters)` returns { filters } or { error }.
 * The same permission as adding and removing.
 */
async function editRequest(pool, actor, leadKey, requestId, build) {
  const lead = await Leads.getLead(pool, actor, leadKey);
  if (!lead) return { error: "not_found" };
  if (!Authz.canEditLead(actor, lead)) return { error: "forbidden" };
  const old = (await listRequests(pool, actor, lead)).find((r) => r.id === String(requestId));
  if (!old) return { error: "not_found" };
  const { filters, error } = build(old.filters, lead);
  if (error) return { error };
  return saveRequest(pool, actor, lead.id, filters, { requestId: old.id });
}

/** Removes a request (and its recorded matches). */
async function removeRequest(pool, actor, leadKey, requestId) {
  const lead = await Leads.getLead(pool, actor, leadKey);
  if (!lead) return { error: "not_found" };
  if (!Authz.canEditLead(actor, lead)) return { error: "forbidden" };
  if (!UUID.test(String(requestId))) return { error: "not_found" };
  const { rowCount } = await pool.query("DELETE FROM saved_searches WHERE id = $1 AND agency_id = $2 AND lead_id = $3", [requestId, actor.agency_id, lead.id]);
  return rowCount ? { ok: true, lead } : { error: "not_found" };
}

const WANT_BATCH = 100;

/**
 * Which of these requests the unit fits, as positions in `requests` (the same SQL as search, on this unit only). Requests
 * with the same filters are asked once, and many are asked in one query, so the time does not grow per request.
 */
async function unitMatches(pool, agencyId, listingId, requests, fx) {
  const asked = new Map(); // query text and values → { sql, params, rows: positions }
  requests.forEach((r, i) => {
    const q = Search.buildSearchQuery(agencyId, { filters: SearchLink.sanitizeFilters(r.filters) }, { onlyIds: [listingId], limit: 1, fx });
    const key = JSON.stringify([q.sql, q.params]);
    if (!asked.has(key)) asked.set(key, { sql: q.sql, params: q.params, rows: [] });
    asked.get(key).rows.push(i);
  });
  const queries = [...asked.values()];
  const matching = new Set();
  for (let start = 0; start < queries.length; start += WANT_BATCH) {
    const args = [];
    const parts = queries.slice(start, start + WANT_BATCH).map((q, n) => {
      const offset = args.length;
      args.push(...q.params);
      return `SELECT ${start + n} AS idx WHERE EXISTS (${q.sql.replace(/\$(\d+)/g, (_, k) => "$" + (offset + Number(k)))})`;
    });
    for (const { idx } of (await pool.query(parts.join(" UNION ALL "), args)).rows) queries[idx].rows.forEach((i) => matching.add(i));
  }
  return matching;
}

/**
 * "🔥 N clients want this unit": the agency's open leads with an open request (alerting or not) this unit fits (the
 * same SQL as search, on this unit only). The count is the agency's; the leads listed are only those the broker may see.
 * @returns {Promise<{ total, leads: [{ id, ref, name, phone_e164 }], others }>}
 */
async function whoWants(pool, actor, listing, { cap = null, lang = null } = {}) {
  if (!listing?.id || listing.agency_id !== actor.agency_id) return { total: 0, leads: [], others: 0 };
  const { rows } = await pool.query(
    `SELECT s.filters, s.alerts_enabled, l.id, l.ref, l.name, l.phone_e164, l.agency_id, l.assigned_broker_id, b.team_lead_id AS assignee_team_lead_id
       FROM saved_searches s JOIN leads l ON l.id = s.lead_id AND l.agency_id = s.agency_id
       LEFT JOIN brokers b ON b.id = l.assigned_broker_id AND b.agency_id = l.agency_id
      WHERE ${Vis.leads("l")} AND s.agency_id = $1 AND s.fulfilled_at IS NULL AND l.stage NOT IN ${Stages.CLOSED_SQL}
      ORDER BY l.last_activity_at DESC, s.id LIMIT $2`,
    [actor.agency_id, cap === null ? null : cap + 1]
  );
  const fx = await Fx.loadRates(pool, actor.agency_id);
  const checked = cap === null ? rows : rows.slice(0, cap);
  const matching = await unitMatches(pool, actor.agency_id, listing.id, checked, fx);
  const fits = new Map();
  checked.forEach((r, i) => { if (matching.has(i) && !fits.has(r.id)) fits.set(r.id, r); });
  const all = [...fits.values()];
  const open = await require("./leadScope").open(pool, actor);
  const visible = all.filter((l) => Authz.canViewLead(actor, l, open)).map(({ id, ref, name, phone_e164, filters, alerts_enabled }) => ({ id, ref, name, phone_e164, paused: !alerts_enabled, ...(lang ? { reason: Card.requestSummary(SearchLink.sanitizeFilters(filters), lang) } : {}) }));
  return { total: all.length, leads: visible, others: all.length - visible.length, ...(cap === null ? {} : { partial: rows.length > cap }) };
}

/**
 * "Send to client / ابعت للعميل": the client copy and a share link that carries the lead (so the client's opens
 * count for the hot signal), as a wa.me link to the client's number. `record` (apps without a confirm step) also
 * marks the match sent; otherwise confirmShared does that.
 * @returns {Promise<{ ok, url, lead } | { error: "not_found"|"forbidden"|"unit" }>}
 */
async function sendToClient(pool, actor, leadKey, listing, { lang = "ar", now = new Date(), record = false } = {}) {
  const lead = await Leads.getLead(pool, actor, leadKey);
  if (!lead) return { error: "not_found" };
  if (!Authz.canEditLead(actor, lead)) return { error: "forbidden" };
  if (!listing || listing.agency_id !== actor.agency_id || require("../lib/shareLinks").unshareable(listing)) return { error: "unit" };
  const clientLang = lead.lang || lang;
  const T = require("../lib/text");
  const ShareLinks = require("../lib/shareLinks");
  const { url } = await ShareLinks.createShareLink(pool, actor, listing, { channel: "whatsapp", lang: clientLang, leadId: lead.id, source: "lead", recipient: { phone: Phone.normalizePhone(lead.phone_e164), leadId: lead.id } });
  const text = `${T.formatClientListingText(listing, actor, clientLang)}\n\n🔗 ${clientLang === "en" ? "Photos and details" : "الصور والتفاصيل"}: ${url}`;
  const wa = Phone.waMeUrl(lead.phone_e164, text);
  return { ok: true, url: wa, lead: record ? await markSent(pool, actor, lead, listing, now) : lead };
}

/** Records a match the sweep never wrote (requests with alerts off), on the named request or the lead's oldest. → false without one */
async function insertMatch(pool, actor, lead, listingId, { status, reason = null, searchId = null, ts }) {
  const { rows } = await pool.query(
    searchId
      ? "SELECT id FROM saved_searches WHERE id = $1 AND agency_id = $2 AND lead_id = $3 AND fulfilled_at IS NULL"
      : "SELECT id FROM saved_searches WHERE agency_id = $1 AND lead_id = $2 AND fulfilled_at IS NULL ORDER BY created_at, id LIMIT 1",
    searchId ? [searchId, actor.agency_id, lead.id] : [actor.agency_id, lead.id]
  );
  if (!rows[0]) return false;
  await pool.query(
    `INSERT INTO lead_matches (agency_id, lead_id, search_id, listing_id, status, dismiss_reason, created_at, updated_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $7)
     ON CONFLICT (search_id, listing_id) DO UPDATE
       SET status = EXCLUDED.status, dismiss_reason = EXCLUDED.dismiss_reason, updated_at = EXCLUDED.updated_at`,
    [actor.agency_id, lead.id, rows[0].id, listingId, status, reason, ts]
  );
  return true;
}

/** Marks the match sent and writes one match_sent event (none if it was already sent). → the lead */
async function markSent(pool, actor, lead, listing, now) {
  const ts = now.toISOString();
  const { rows } = await pool.query(
    "SELECT status FROM lead_matches WHERE agency_id = $1 AND lead_id = $2 AND listing_id = $3",
    [actor.agency_id, lead.id, listing.id]
  );
  if (rows.length) {
    await pool.query(
      "UPDATE lead_matches SET status = 'sent_to_client', updated_at = $4 WHERE agency_id = $1 AND lead_id = $2 AND listing_id = $3",
      [actor.agency_id, lead.id, listing.id, ts]
    );
  } else await insertMatch(pool, actor, lead, listing.id, { status: "sent_to_client", ts });
  if (rows.some((r) => r.status === "sent_to_client")) return lead;
  const ev = await Leads.logMatchSent(pool, actor, lead.id, listing, { now });
  return ev.lead || lead;
}

async function confirmShared(pool, actor, leadKey, listing, { now = new Date() } = {}) {
  const lead = await Leads.getLead(pool, actor, leadKey);
  if (!lead) return { error: "not_found" };
  if (!Authz.canEditLead(actor, lead)) return { error: "forbidden" };
  if (!listing || listing.agency_id !== actor.agency_id) return { error: "unit" };
  const ts = now.toISOString();
  const after = await markSent(pool, actor, lead, listing, now);
  // Confirmed share = available for resale/rental only; primary/developer catalogue stays separate.
  const isPrimary = listing.inventory_type === "developer_model" || Boolean(listing.is_primary_developer);
  if (!isPrimary) {
    await pool.query(
      "UPDATE listings SET confirmed_at = $3, updated_at = $3 WHERE agency_id = $1 AND id = $2 AND status = 'active'",
      [actor.agency_id, listing.id, ts]
    );
  }
  return { ok: true, refreshedAvailability: !isPrimary, lead: after };
}

async function setMatchStatus(pool, actor, leadKey, listingId, { status, dismissReason = null, searchId = null, now = new Date() } = {}) {
  const lead = await Leads.getLead(pool, actor, leadKey);
  if (!lead) return { error: "not_found" };
  if (!Authz.canEditLead(actor, lead)) return { error: "forbidden" };
  if (!["new", "shortlisted", "dismissed"].includes(status)) return { error: "invalid_status" };
  if (!UUID.test(String(listingId || ""))) return { error: "unit" };
  const reason = status === "dismissed" ? (String(dismissReason || "").trim().slice(0, 200) || null) : null;
  const ts = now.toISOString();
  const validSearch = searchId && UUID.test(String(searchId)) ? String(searchId) : null;
  const { rowCount } = await pool.query(
    validSearch
      ? `UPDATE lead_matches SET status = $4, dismiss_reason = $5, updated_at = $6
          WHERE agency_id = $1 AND lead_id = $2 AND listing_id = $3 AND search_id = $7`
      : `UPDATE lead_matches SET status = $4, dismiss_reason = $5, updated_at = $6
          WHERE agency_id = $1 AND lead_id = $2 AND listing_id = $3`,
    validSearch ? [actor.agency_id, lead.id, listingId, status, reason, ts, validSearch] : [actor.agency_id, lead.id, listingId, status, reason, ts]
  );
  // No row yet (requests with alerts disabled skip baseline rows): create it on demand.
  if (!rowCount && !(await insertMatch(pool, actor, lead, listingId, { status, reason, searchId: validSearch, ts }))) return { error: "match_not_found" };
  return { ok: true, status, dismissReason: reason };
}

async function setAlertsEnabled(pool, actor, leadKey, requestId, enabled, { now = new Date() } = {}) {
  const lead = await Leads.getLead(pool, actor, leadKey);
  if (!lead) return { error: "not_found" };
  if (!Authz.canEditLead(actor, lead)) return { error: "forbidden" };
  if (!UUID.test(String(requestId || ""))) return { error: "not_found" };
  const { rows } = await pool.query(
    "SELECT id, filters FROM saved_searches WHERE id = $1 AND agency_id = $2 AND lead_id = $3 AND fulfilled_at IS NULL",
    [requestId, actor.agency_id, lead.id]
  );
  if (!rows[0]) return { error: "not_found" };
  const want = Boolean(enabled);
  if (want) {
    const elig = alertEligibility(rows[0].filters);
    if (!elig.ok) return { error: "alerts_blocked", alertsBlocked: elig.missing };
  }
  const full = await withTransaction(pool, async (client) => {
    if (want) {
      const { rows: [s] } = await client.query("SELECT broker_id, alerts_enabled FROM saved_searches WHERE id = $1 AND agency_id = $2 FOR UPDATE", [requestId, actor.agency_id]);
      if (s && !s.alerts_enabled) {
        const Saved = require("./savedSearches");
        // The same per-broker lock savedSearches.save takes, so the two paths cannot pass the limit together.
        await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [`saved_search:${s.broker_id}`]);
        if ((await Saved.alertingCount(client, { agency_id: actor.agency_id, id: s.broker_id })) >= Saved.MAX_ALERTING) return true;
      }
    }
    await client.query(
      "UPDATE saved_searches SET alerts_enabled = $4, updated_at = $5 WHERE id = $1 AND agency_id = $2 AND lead_id = $3",
      [requestId, actor.agency_id, lead.id, want, now.toISOString()]
    );
    // Establish baseline when turning alerts on (preserving any existing broker actions).
    if (want) await recordBaseline(client, actor.agency_id, lead.id, requestId, SearchLink.sanitizeFilters(rows[0].filters), now);
    return false;
  });
  if (full) return { error: "too_many_requests_broker" };
  return { ok: true, alertsEnabled: want };
}

async function fulfilRequest(pool, actor, leadKey, requestId, { now = new Date() } = {}) {
  const lead = await Leads.getLead(pool, actor, leadKey);
  if (!lead) return { error: "not_found" };
  if (!Authz.canEditLead(actor, lead)) return { error: "forbidden" };
  if (!UUID.test(String(requestId || ""))) return { error: "not_found" };
  const { rowCount } = await pool.query(
    "UPDATE saved_searches SET fulfilled_at = COALESCE(fulfilled_at, $4), alerts_enabled = false, updated_at = $4 WHERE id = $1 AND agency_id = $2 AND lead_id = $3",
    [requestId, actor.agency_id, lead.id, now.toISOString()]
  );
  return rowCount ? { ok: true } : { error: "not_found" };
}

module.exports = { editableCriteria, editFromCriteria, editFromForm, editRequest, hasMandatorySpecs, alertEligibility, recordBaseline, captureFilters, captureSuggestion, saveCapturedRequest, MAX_REQUESTS, listRequests, currentMatches, matchCounts, saveRequest, removeRequest, whoWants, sendToClient, confirmShared, setMatchStatus, setAlertsEnabled, fulfilRequest };
