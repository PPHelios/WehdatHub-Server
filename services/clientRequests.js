// services/clientRequests.js — The client requests page (website and app): every request (a saved search with alerts,
// tied to a lead or not) in Pending and Fulfilled tabs, add one (a text description, optionally linked to a lead by
// code or phone), mark one fulfilled, delete one. Brokers see their own; managers see the whole agency.
"use strict";

const Leads = require("./leads");
const LeadRequests = require("./leadRequests");
const Saved = require("./savedSearches");
const Dash = require("./dashboards");
const Card = require("../domain/leadCard");
const Q = require("../domain/searchQuery");
const SearchLink = require("../domain/searchLink");
const Vis = require("../lib/visibility");

const PAGE = 20;
const UUID = /^[0-9a-f-]{36}$/i;
const IS_REQUEST = "(s.is_client_request OR s.lead_id IS NOT NULL OR s.alerts_enabled OR s.fulfilled_at IS NOT NULL)";

// A request on a lead belongs to the lead's current broker (it moves with the lead); a lead hidden from this viewer (the owner's
// private one) hides its requests too. A request without a lead belongs to the broker who saved it.
const LEAD_VISIBLE = `(s.lead_id IS NULL OR EXISTS (SELECT 1 FROM leads vl WHERE vl.id = s.lead_id AND vl.agency_id = s.agency_id AND ${Vis.leads("vl")}))`;
function scope(actor) {
  return Dash.isManager(actor)
    ? { sql: ` AND ${LEAD_VISIBLE}`, params: [] }
    : { sql: ` AND ${LEAD_VISIBLE} AND (CASE WHEN s.lead_id IS NULL THEN s.broker_id ELSE (SELECT sl.assigned_broker_id FROM leads sl WHERE sl.id = s.lead_id AND sl.agency_id = s.agency_id AND ${Vis.leads("sl")}) END) = $2`, params: [actor.id] };
}

/** → { items: [{ id, filters, token, lead: {ref,name,phone_e164}|null, broker_name, alerts, matches, created_at, fulfilled_at }], page, pages, total, pending, fulfilled } */
async function list(pool, actor, { tab = "pending", page = 1 } = {}) {
  const sc = scope(actor);
  const base = [actor.agency_id, ...sc.params];
  const counts = await pool.query(
    `SELECT count(*) FILTER (WHERE s.fulfilled_at IS NULL)::int AS pending, count(*) FILTER (WHERE s.fulfilled_at IS NOT NULL)::int AS fulfilled
       FROM saved_searches s WHERE s.agency_id = $1${sc.sql} AND ${IS_REQUEST}`,
    base
  );
  const fulfilledTab = tab === "fulfilled";
  const total = counts.rows[0][fulfilledTab ? "fulfilled" : "pending"];
  const pages = Math.max(1, Math.ceil(total / PAGE));
  const p = Math.min(Math.max(1, Number(page) || 1), pages);
  const { rows } = await pool.query(
    `SELECT s.id, s.filters, s.alerts_enabled, s.created_at, s.fulfilled_at, s.lead_id, l.ref AS lead_ref, l.name AS lead_name, l.phone_e164 AS lead_phone, b.name AS broker_name
       FROM saved_searches s
       LEFT JOIN leads l ON l.id = s.lead_id AND l.agency_id = s.agency_id AND ${Vis.leads("l")}
       LEFT JOIN brokers b ON b.id = s.broker_id AND b.agency_id = s.agency_id
      WHERE s.agency_id = $1${sc.sql} AND ${IS_REQUEST} AND s.fulfilled_at IS ${fulfilledTab ? "NOT NULL" : "NULL"}
      ORDER BY COALESCE(s.fulfilled_at, s.created_at) DESC, s.id
      LIMIT ${PAGE} OFFSET ${(p - 1) * PAGE}`,
    base
  );
  const pageFilters = rows.map((r) => SearchLink.sanitizeFilters(r.filters));
  const totals = fulfilledTab ? [] : await LeadRequests.matchCounts(pool, actor.agency_id, pageFilters);
  const items = rows.map((r, i) => {
    const filters = pageFilters[i];
    return {
      id: r.id,
      filters,
      token: SearchLink.encodeFilters(filters),
      lead: r.lead_ref != null ? { ref: Card.refLabel(r.lead_ref), name: r.lead_name || "", phone_e164: r.lead_phone } : null,
      broker_name: r.broker_name || "",
      alerts: r.alerts_enabled,
      matches: totals[i] ?? 0,
      created_at: r.created_at,
      fulfilled_at: r.fulfilled_at
    };
  });
  return { items, page: p, pages, total, pending: counts.rows[0].pending, fulfilled: counts.rows[0].fulfilled };
}

/** Applies a write only to a request this actor currently handles. */
async function writeRequest(pool, actor, id, action) {
  if (!UUID.test(String(id))) return { error: "not_found" };
  const sc = scope(actor);
  const { rowCount } = await pool.query(
    `${action} WHERE s.id = $${sc.params.length + 2} AND s.agency_id = $1${sc.sql} AND ${IS_REQUEST}`,
    [actor.agency_id, ...sc.params, id]
  );
  return rowCount ? { ok: true } : { error: "not_found" };
}

async function remove(pool, actor, id) {
  return writeRequest(pool, actor, id, "DELETE FROM saved_searches s");
}

async function fulfil(pool, actor, id) {
  return writeRequest(pool, actor, id, "UPDATE saved_searches s SET fulfilled_at = COALESCE(s.fulfilled_at, now()), alerts_enabled = false, updated_at = now()");
}

/** Updates an open request's filters (and optionally its linked lead). */
async function update(pool, actor, id, { q, filters, lead: leadText } = {}) {
  if (!UUID.test(String(id))) return { error: "not_found" };
  const f = SearchLink.sanitizeFilters(filters || (q ? Q.fallbackParse(String(q).slice(0, 500)).filters : {}));
  if (!f || !Q.hasAnyFilter({ filters: f }) || f.code) return { error: "invalid" };
  const sc = scope(actor);
  const { rows } = await pool.query(
    `SELECT s.id, s.lead_id FROM saved_searches s WHERE s.id = $${sc.params.length + 2} AND s.agency_id = $1${sc.sql} AND ${IS_REQUEST} AND s.fulfilled_at IS NULL`,
    [actor.agency_id, ...sc.params, id]
  );
  if (!rows.length) return { error: "not_found" };
  let leadId = rows[0].lead_id;
  if (leadText !== undefined) {
    const key = String(leadText || "").trim();
    if (!key) leadId = null;
    else {
      let lead = Card.parseRef(key) ? await Leads.getLead(pool, actor, key) : null;
      if (!lead) lead = (await Leads.findByPhone(pool, actor, key)).lead;
      if (!lead) return { error: "lead_not_found" };
      leadId = lead.id;
    }
  }
  const name = Card.requestSummary(f, "ar").replace(/\s+/g, " ").trim().slice(0, 80) || "طلب";
  const { rowCount } = await pool.query(
    `UPDATE saved_searches SET filters = $3::jsonb, name = $4, lead_id = $5, updated_at = now()
      WHERE id = $1 AND agency_id = $2 AND fulfilled_at IS NULL`,
    [id, actor.agency_id, JSON.stringify(f), name, leadId]
  );
  return rowCount ? { ok: true, id } : { error: "not_found" };
}

/**
 * Adds a request from a text description ({ q }) or filters ({ filters }), optionally linked to a lead by code (L-0042) or phone.
 * @returns {{ ok, id, lead } | { error: "invalid"|"lead_not_found"|"forbidden"|"too_many_requests"|"too_many_requests_broker" }}
 */
async function add(pool, actor, { q, filters, lead: leadText, alerts = true } = {}) {
  const f = SearchLink.sanitizeFilters(filters || (q ? Q.fallbackParse(String(q).slice(0, 500)).filters : {}));
  if (!f || !Q.hasAnyFilter({ filters: f }) || f.code) return { error: "invalid" };
  const key = String(leadText || "").trim();
  if (!key) {
    const name = Card.requestSummary(f, "ar").replace(/\s+/g, " ").trim().slice(0, 80) || "طلب";
    const out = await Saved.save(pool, actor, { token: SearchLink.encodeFilters(f), name, alerts, clientRequest: true });
    if (out.error === "limit_alerts" || out.error === "limit") return { error: "too_many_requests_broker" };
    if (out.error) return { error: "invalid" };
    return { ok: true, id: out.id, lead: null, ...(out.alertsBlocked ? { alertsBlocked: out.alertsBlocked } : {}) };
  }
  let lead = Card.parseRef(key) ? await Leads.getLead(pool, actor, key) : null;
  if (!lead) lead = (await Leads.findByPhone(pool, actor, key)).lead;
  if (!lead) return { error: "lead_not_found" };
  const r = await LeadRequests.saveRequest(pool, actor, lead.id, f, { alerts });
  if (r.error) return { error: r.error === "not_found" ? "lead_not_found" : r.error === "request_empty" ? "invalid" : r.error };
  return { ok: true, id: r.request.id, lead: { ref: Card.refLabel(lead.ref), name: lead.name || "" }, ...(r.alertsBlocked ? { alertsBlocked: r.alertsBlocked } : {}) };
}

module.exports = { PAGE, list, add, update, remove, fulfil };
