// services/leadRequests.js — What a buyer or tenant is looking for (Release 3 step 7). A request is a saved search
// tied to the lead (saved_searches.lead_id, up to 3 per lead, several places each), owned by the lead's broker and
// alerting by default. Saving one records the units that already fit it (lead_matches, status new, shown and never
// alerted), so the match sweep (services/matchSweep.js) only alerts on units that newly fit.
"use strict";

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
  const { place: rawPlace = "", type = "", budget: rawBudget = "", currency = "EGP" } = criteria;
  if (typeof rawPlace !== "string" || !["string", "number"].includes(typeof rawBudget)) return { error: "request_invalid" };
  const place = rawPlace.trim();
  const budget = normalizeDigits(String(rawBudget)).trim();
  if (!place && !type && !budget) return {};
  if (place.length > 120 ||
      (type && !PROPERTY_TYPES.includes(type)) ||
      !["EGP", "USD", "EUR"].includes(currency) ||
      (budget !== "" && !/^[0-9]{1,12}$/.test(String(budget))) ||
      (budget !== "" && Number(budget) <= 0)) return { error: "request_invalid" };
  const filters = SearchLink.filtersFromForm({ place, type, price_max: budget || undefined });
  if (!Q.hasAnyFilter({ filters })) return { error: "request_invalid" };
  return { filters: SearchLink.sanitizeFilters({ ...filters, listing_type: kind === "tenant" ? "rent" : "sale", currency: budget ? currency : null }) };
}

// Prefill only when the compact form can represent the entire extracted search.
function captureSuggestion(rawFilters, kind, lang) {
  if (!rawFilters || !Stages.WANTS_UNIT.includes(kind)) return null;
  const filters = SearchLink.sanitizeFilters(rawFilters);
  const form = SearchLink.formFromFilters(filters, lang);
  const criteria = { place: form.place, type: form.type[0] || "", budget: String(form.price_max), currency: filters.currency || "EGP" };
  const rebuilt = captureFilters(criteria, kind).filters;
  const expected = {
    ...filters,
    property_type_order: filters.property_types.length === 1 ? rebuilt?.property_type_order : filters.property_type_order,
    listing_type: filters.listing_type || (kind === "tenant" ? "rent" : "sale"),
    currency: filters.price_max === null ? null : filters.currency || "EGP"
  };
  return rebuilt && SearchLink.encodeFilters(rebuilt) === SearchLink.encodeFilters(expected) ? criteria : null;
}

const MAX_REQUESTS = 3;
const SHOWN = 5;
const RECORDED = 200; // matches recorded when a request is saved (more are simply never alerted)
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The lead's requests, oldest first. */
async function listRequests(pool, actor, lead) {
  const { rows } = await pool.query(
    "SELECT id, filters, alerts_enabled, created_at, updated_at FROM saved_searches WHERE agency_id = $1 AND lead_id = $2 ORDER BY created_at, id",
    [actor.agency_id, lead.id]
  );
  return rows.map((r) => ({ ...r, filters: SearchLink.sanitizeFilters(r.filters) }));
}

/** Units that fit the filters now (the strict search, same SQL as search). → { total, ids, rows (first 5) } */
async function currentMatches(pool, agencyId, filters, { limit = RECORDED } = {}) {
  const fx = await Fx.loadRates(pool, agencyId);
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
  const filters = SearchLink.sanitizeFilters(rawFilters || {});
  if (!filters || !Q.hasAnyFilter({ filters }) || filters.code) return { error: "request_empty" };
  if (requestId && !UUID.test(String(requestId))) return { error: "not_found" };
  const name = Card.requestSummary(filters, "ar").replace(/\s+/g, " ").trim().slice(0, 80) || "طلب";
  const owner = lead.assigned_broker_id || actor.id;
  const found = await currentMatches(pool, actor.agency_id, filters);

  const out = await withTransaction(pool, (client) => writeRequest(client, actor, lead, filters, { requestId, name, owner, found, now, alerts }));
  if (out.error) return out;
  // The timeline (and the 10-minute undo of the event itself; the request stays until removed).
  const ev = await Leads.noteRequest(pool, actor, lead.id, filters, { now, requestId: out.request.id });
  return { ok: true, request: { ...out.request, filters }, lead: ev.lead || lead, matches: { total: found.total, rows: found.rows } };
}

// Used by captureLead within the transaction that created or locked the lead.
async function saveCapturedRequest(client, actor, lead, filters, now) {
  const name = Card.requestSummary(filters, "ar").replace(/\s+/g, " ").trim().slice(0, 80) || "طلب";
  const owner = lead.assigned_broker_id || (Authz.isDataEntry(actor) ? null : actor.id);
  if (!owner) return { error: "request_forbidden" };
  const found = await currentMatches(client, actor.agency_id, filters);
  return writeRequest(client, actor, lead, filters, { name, owner, found, now, dedupe: true });
}

async function writeRequest(client, actor, lead, filters, { requestId, name, owner, found, now, dedupe, alerts = true }) {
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
    const { rows } = await client.query(
      `UPDATE saved_searches SET filters = $4::jsonb, name = $5, broker_id = $6, updated_at = $7
        WHERE id = $1 AND agency_id = $2 AND lead_id = $3 RETURNING id, filters, alerts_enabled, created_at`,
      [requestId, actor.agency_id, lead.id, JSON.stringify(filters), name, owner, now.toISOString()]
    );
    if (!rows[0]) return { error: "not_found" };
    request = rows[0];
    // Units that fit the old request but not the new one may alert later if they come to fit; nothing else changes.
    await client.query("DELETE FROM lead_matches WHERE agency_id = $1 AND search_id = $2 AND status = 'new' AND NOT (listing_id = ANY($3::uuid[]))", [
      actor.agency_id,
      request.id,
      found.ids
    ]);
  } else {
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
  }
  if (found.ids.length) {
    await client.query(
      `INSERT INTO lead_matches (agency_id, lead_id, search_id, listing_id, status, created_at)
       SELECT $1, $2, $3, unnest($4::uuid[]), 'new', $5 ON CONFLICT (search_id, listing_id) DO NOTHING`,
      [actor.agency_id, lead.id, request.id, found.ids, now.toISOString()]
    );
  }
  return { request };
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

/**
 * "🔥 N clients want this unit": the agency's open leads with an alerting request this unit fits (the same SQL as
 * search, on this unit only). The count is the agency's; the leads listed are only those the broker may see.
 * @returns {Promise<{ total, leads: [{ id, ref, name, phone_e164 }], others }>}
 */
async function whoWants(pool, actor, listing, { cap = null, lang = null } = {}) {
  if (!listing?.id || listing.agency_id !== actor.agency_id) return { total: 0, leads: [], others: 0 };
  const { rows } = await pool.query(
    `SELECT s.filters, l.id, l.ref, l.name, l.phone_e164, l.agency_id, l.assigned_broker_id, b.team_lead_id AS assignee_team_lead_id
       FROM saved_searches s JOIN leads l ON l.id = s.lead_id AND l.agency_id = s.agency_id
       LEFT JOIN brokers b ON b.id = l.assigned_broker_id AND b.agency_id = l.agency_id
      WHERE ${Vis.leads("l")} AND s.agency_id = $1 AND s.alerts_enabled AND l.stage NOT IN ${Stages.CLOSED_SQL}
      ORDER BY l.last_activity_at DESC, s.id LIMIT $2`,
    [actor.agency_id, cap === null ? null : cap + 1]
  );
  const fx = await Fx.loadRates(pool, actor.agency_id);
  const fits = new Map();
  for (const r of cap === null ? rows : rows.slice(0, cap)) {
    if (fits.has(r.id)) continue;
    const { sql, params } = Search.buildSearchQuery(actor.agency_id, { filters: SearchLink.sanitizeFilters(r.filters) }, { onlyIds: [listing.id], limit: 1, fx });
    if ((await pool.query(sql, params)).rows.length) fits.set(r.id, r);
  }
  const all = [...fits.values()];
  const open = await require("./leadScope").open(pool, actor);
  const visible = all.filter((l) => Authz.canViewLead(actor, l, open)).map(({ id, ref, name, phone_e164, filters }) => ({ id, ref, name, phone_e164, ...(lang ? { reason: Card.requestSummary(SearchLink.sanitizeFilters(filters), lang) } : {}) }));
  return { total: all.length, leads: visible, others: all.length - visible.length, ...(cap === null ? {} : { partial: rows.length > cap }) };
}

/**
 * "Send to client / ابعت للعميل": the client copy and a share link that carries the lead (so the client's opens
 * count for the hot signal), as a wa.me link to the client's number; a match_sent event; the match marked sent.
 * @returns {Promise<{ ok, url, lead } | { error: "not_found"|"forbidden"|"unit" }>}
 */
async function sendToClient(pool, actor, leadKey, listing, { lang = "ar", now = new Date() } = {}) {
  const lead = await Leads.getLead(pool, actor, leadKey);
  if (!lead) return { error: "not_found" };
  if (!Authz.canEditLead(actor, lead)) return { error: "forbidden" };
  if (!listing || listing.agency_id !== actor.agency_id || listing.status !== "active") return { error: "unit" };
  const clientLang = lead.lang || lang;
  const T = require("../lib/text");
  const ShareLinks = require("../lib/shareLinks");
  const { url } = await ShareLinks.createShareLink(pool, actor, listing, { channel: "whatsapp", lang: clientLang, leadId: lead.id, source: "lead", recipient: { phone: Phone.normalizePhone(lead.phone_e164), leadId: lead.id } });
  const text = `${T.formatClientListingText(listing, actor, clientLang)}\n\n🔗 ${clientLang === "en" ? "Photos and details" : "الصور والتفاصيل"}: ${url}`;
  const wa = Phone.waMeUrl(lead.phone_e164, text);
  await pool.query("UPDATE lead_matches SET status = 'sent_to_client' WHERE agency_id = $1 AND lead_id = $2 AND listing_id = $3", [actor.agency_id, lead.id, listing.id]);
  const ev = await Leads.logMatchSent(pool, actor, lead.id, listing, { now });
  return { ok: true, url: wa, lead: ev.lead || lead };
}

module.exports = { captureFilters, captureSuggestion, saveCapturedRequest, MAX_REQUESTS, listRequests, currentMatches, matchCounts, saveRequest, removeRequest, whoWants, sendToClient };
