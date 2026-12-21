// services/unitReports.js — Broker reports for resale/rental units they cannot edit directly
// (price change / sold / unavailable). Grouped per (agency, listing, kind) while open so duplicates never spam.
"use strict";

const Authz = require("../lib/authz");
const Vis = require("../lib/visibility");

const KINDS = ["price_change", "sold", "unavailable"];
const CURRENCIES = ["EGP", "USD", "EUR"];
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const isPrimary = (l) => l.inventory_type === "developer_model" || Boolean(l.is_primary_developer);

/** File (or increment) a pending report on a resale/rental unit. Never mutates the listing itself. */
async function report(pool, actor, listing, { kind, suggestedPrice = null, suggestedCurrency = "EGP", note = "", now = new Date() } = {}) {
  if (!listing || listing.agency_id !== actor.agency_id) return { error: "not_found" };
  if (isPrimary(listing)) return { error: "primary_not_supported" };
  if (!KINDS.includes(kind)) return { error: "invalid_kind" };
  const cur = String(suggestedCurrency || "EGP").toUpperCase();
  if (!CURRENCIES.includes(cur)) return { error: "invalid_currency" };
  let price = null;
  if (kind === "price_change") {
    const n = Number(suggestedPrice);
    if (!Number.isFinite(n) || n <= 0 || n > 1e13) return { error: "invalid_price" };
    price = Math.round(n);
  }
  const cleanNote = String(note || "").trim().slice(0, 500) || null;
  const ts = now.toISOString();
  const { rows } = await pool.query(
    `INSERT INTO unit_reports (agency_id, listing_id, reported_by, kind, suggested_price, suggested_currency, note, report_count, status, created_at, updated_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, 1, 'open', $8, $8)
     ON CONFLICT (agency_id, listing_id, kind) WHERE status = 'open'
     DO UPDATE SET
       suggested_price = COALESCE(EXCLUDED.suggested_price, unit_reports.suggested_price),
       suggested_currency = CASE WHEN EXCLUDED.suggested_price IS NOT NULL THEN EXCLUDED.suggested_currency ELSE unit_reports.suggested_currency END,
       note = COALESCE(EXCLUDED.note, unit_reports.note),
       report_count = unit_reports.report_count + 1,
       updated_at = EXCLUDED.updated_at
     RETURNING id, listing_id, kind, suggested_price, suggested_currency, note, report_count, status, updated_at`,
    [actor.agency_id, listing.id, actor.id, kind, price, price !== null ? cur : null, cleanNote, ts]
  );
  const row = rows[0];
  return { ok: true, report: row, grouped: row.report_count > 1 };
}

/** Open report counts/kinds per listing id (for "Update pending review" badges). */
async function openForListings(pool, agencyId, listingIds) {
  const ids = [...new Set((listingIds || []).filter((id) => UUID.test(String(id || ""))))];
  if (!ids.length) return new Map();
  const { rows } = await pool.query(
    `SELECT listing_id, kind, suggested_price, suggested_currency, report_count, updated_at
       FROM unit_reports
      WHERE agency_id = $1 AND status = 'open' AND listing_id = ANY($2::uuid[])
      ORDER BY updated_at DESC`,
    [agencyId, ids]
  );
  const out = new Map();
  for (const r of rows) {
    if (!out.has(r.listing_id)) out.set(r.listing_id, []);
    out.get(r.listing_id).push(r);
  }
  return out;
}

const PAGE = 100;

/** Managers & data entry review open reports for their agency, 100 a page. */
async function listOpen(pool, actor, { offset = 0 } = {}) {
  if (!Authz.isManager(actor) && !Authz.isDataEntry(actor)) return { error: "forbidden" };
  const { rows } = await pool.query(
    `SELECT r.id, r.listing_id, l.code, l.title, r.kind, r.suggested_price, r.suggested_currency, r.note, r.report_count,
            r.created_at, r.updated_at, b.name AS reported_by_name, count(*) OVER()::int AS total
       FROM unit_reports r
       JOIN listings l ON l.id = r.listing_id AND l.agency_id = r.agency_id
       JOIN brokers b ON b.id = r.reported_by AND b.agency_id = r.agency_id
      WHERE ${Vis.units("l")} AND r.agency_id = $1 AND r.status = 'open'
      ORDER BY r.updated_at DESC, r.id
      LIMIT ${PAGE} OFFSET $2`,
    [actor.agency_id, Math.max(0, Math.min(Number.parseInt(offset, 10) || 0, 100000))]
  );
  return { ok: true, total: rows[0]?.total || 0, items: rows.map(({ total, ...r }) => r) };
}

/** Close an open report as resolved or dismissed (managers & data entry only). */
async function resolve(pool, actor, reportId, { status = "resolved", now = new Date() } = {}) {
  if (!Authz.isManager(actor) && !Authz.isDataEntry(actor)) return { error: "forbidden" };
  if (!UUID.test(String(reportId || ""))) return { error: "not_found" };
  if (!["resolved", "dismissed"].includes(status)) return { error: "invalid_status" };
  const { rows } = await pool.query(
    `UPDATE unit_reports SET status = $3, resolved_by = $4, resolved_at = $5, updated_at = $5
      WHERE id = $1 AND agency_id = $2 AND status = 'open'
      RETURNING id, status, resolved_at`,
    [reportId, actor.agency_id, status, actor.id, now.toISOString()]
  );
  return rows[0] ? { ok: true, report: rows[0] } : { error: "not_found" };
}

module.exports = { KINDS, PAGE, report, openForListings, listOpen, resolve };
