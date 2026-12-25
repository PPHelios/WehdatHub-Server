// services/paymentOffersClient.js — The client's side of a payment offer: the link (/<agency>/offer/<token>), its PDF,
// and counting opens, PDFs and showing requests by the rules of lib/shareLinks.js (no bots, not the agency's own people,
// one alert every 6 hours, a hot lead).
"use strict";

const crypto = require("crypto");
const Share = require("../lib/shareLinks");
const Storage = require("../lib/supabase");
const Notifications = require("../lib/notifications");
const PublicUnit = require("../domain/publicUnit");
const Stages = require("../domain/leadStages");

const sha256 = (s) => crypto.createHash("sha256").update(String(s)).digest("hex");
const day = (d) => (d instanceof Date ? d.toISOString().slice(0, 10) : String(d).slice(0, 10));
const REPEAT_MS = 10 * 1000;

/**
 * What the client page may show, or null (unknown link, never approved, or older than 180 days as share links are). A withdrawn offer carries only the contact.
 * @returns {{ offer, snapshot|null, photos, agency, contact, revoked, expired, unavailable, row } | null} `row` is for the
 *   record functions and renderPdf, never for the page.
 */
async function resolveByToken(pool, slug, token, { now = new Date() } = {}) {
  if (!/^[A-Za-z0-9_-]{16,64}$/.test(String(token || ""))) return null;
  const { rows } = await pool.query(
    `SELECT o.*, a.name AS agency_name, a.logo_url AS agency_logo_url, a.phone AS agency_phone, a.slug AS agency_slug
     FROM payment_offers o JOIN agencies a ON a.id = o.agency_id
     WHERE o.token_hash = $1 AND a.slug = $2 AND o.status IN ('ready', 'revoked') AND o.created_at > $3::timestamptz - INTERVAL '180 days'`,
    [sha256(token), String(slug || "").toLowerCase(), now.toISOString()]
  );
  const r = rows[0];
  if (!r) return null;
  const { agency_name, agency_logo_url, agency_phone, agency_slug, ...offer } = r;
  const agency = { id: offer.agency_id, name: agency_name, logo_url: agency_logo_url ? Storage.photoUrl(agency_logo_url) : null, phone: agency_phone, slug: agency_slug };
  let broker = null;
  if (offer.broker_id) {
    const b = await pool.query("SELECT id, agency_id, name, role, phone_number, phone_normalized, contact_phone, preferred_lang, is_active, notify_prefs FROM brokers WHERE id = $1 AND agency_id = $2", [offer.broker_id, offer.agency_id]);
    broker = b.rows[0] || null;
  }
  // Checked on every open, as share links are: a sold, private or held back unit says so.
  let unavailable = false;
  if (offer.listing_id) {
    // The offer's own unit, only whether it is still available.
    const u = await pool.query("SELECT status, is_private, compound_state FROM listings /* vis:exempt */ WHERE id = $1 AND agency_id = $2", [offer.listing_id, offer.agency_id]);
    unavailable = !u.rows[0] || Boolean(Share.unshareable(u.rows[0]));
  }
  const revoked = offer.status === "revoked";
  const { photo_keys = [], listed_price: _listed, ...snapshot } = offer.snapshot;
  return {
    offer: { id: offer.id, kind: offer.kind, lang: offer.lang, client_name: offer.client_name, valid_until: day(offer.valid_until) },
    snapshot: revoked ? null : snapshot,
    photos: revoked ? [] : photo_keys.map((k) => Storage.photoUrl(k)),
    agency,
    contact: PublicUnit.contactOf(broker?.is_active ? broker : null, agency),
    revoked,
    expired: day(offer.valid_until) < Stages.toCairoLocal(now).slice(0, 10),
    unavailable,
    row: { ...offer, broker }
  };
}

/** Why a visit is not the client's: 'team' (signed in to the agency), 'preview' (a bot or a link preview), else null. */
function skipped(row, { userAgent = "", viewerAgencyId = null } = {}) {
  if (viewerAgencyId === row.agency_id) return "team";
  return Share.isBot(userAgent) || Share.isPreviewWindow(row.sent_at || row.created_at) ? "preview" : null;
}

/** Counts a client's open and alerts the maker, at most once per Share.ALERT_EVERY_HOURS. visit: { userAgent, viewerAgencyId, ip }. */
async function recordOpen(pool, resolved, visit = {}, { now = new Date() } = {}) {
  const r = resolved.row;
  const skip = resolved.revoked ? "revoked" : skipped(r, visit);
  if (skip) return { counted: false, alerted: false, opens: r.open_count, skipped: skip };
  const at = now.toISOString();
  // As share links tell visitors apart; only the last one is kept.
  const visitor = Share.visitorOf(r.token_hash, visit.ip, visit.userAgent);
  const { rows } = await pool.query(
    `UPDATE payment_offers SET last_visitor = $5, open_count = open_count + 1, first_opened_at = COALESCE(first_opened_at, $2), last_opened_at = $2,
       last_alert_at = CASE WHEN last_alert_at IS NULL OR last_alert_at < $3 THEN $2 ELSE last_alert_at END
     WHERE id = $1 AND (last_opened_at IS NULL OR last_opened_at < $4 OR last_visitor IS DISTINCT FROM $5)
     RETURNING open_count, (last_alert_at = last_opened_at) AS alert`,
    [r.id, at, new Date(now.getTime() - Share.ALERT_EVERY_HOURS * 3600000).toISOString(), new Date(now.getTime() - REPEAT_MS).toISOString(), visitor]
  );
  // The same visitor loading twice within a few seconds is one open.
  if (!rows[0]) return { counted: false, alerted: false, opens: r.open_count };
  const opens = rows[0].open_count;
  const what = r.snapshot.code || r.snapshot.title;
  const b = r.broker;
  const alerted = Boolean(rows[0].alert && b?.is_active);
  if (alerted) {
    const en = b.preferred_lang === "en";
    await Notifications.notifyBroker(pool, b, {
      kind: "share_opened",
      dedupeKey: `payment_offer_opened:${r.id}:${opens}`,
      title: en ? `👀 Your client opened the payment offer (${what})${opens > 1 ? ` (${opens} opens)` : ""}. A good moment to follow up.` : `👀 الليد فتح عرض السداد (${what})${opens > 1 ? ` (${opens} مرات)` : ""}. وقت مناسب تتابع معاه.`,
      url: `/app/payment/offers/${r.id}`,
      listingId: r.listing_id,
      push: { title: en ? "👀 Client opened a payment offer" : "👀 الليد فتح عرض السداد", body: "" }
    }).catch((e) => console.warn("Payment offer open notification failed:", e.message));
  }
  if (r.lead_id) await Share.leadOpened(pool, r.lead_id, { code: what }).catch((e) => console.warn("Hot-client check failed:", e.message));
  return { counted: true, alerted, opens };
}

async function count(pool, resolved, column, visit) {
  if (resolved.revoked || skipped(resolved.row, visit)) return { counted: false };
  await pool.query(`UPDATE payment_offers SET ${column} = ${column} + 1 WHERE id = $1`, [resolved.row.id]);
  return { counted: true };
}
const recordPdf = (pool, resolved, visit = {}) => count(pool, resolved, "pdf_count", visit);
const recordShowing = (pool, resolved, visit = {}) => count(pool, resolved, "showing_count", visit);

/** The agency logo as a data URI for the PDF, or null. */
async function logoData(url) {
  if (!url) return null;
  try {
    const res = await fetch(url);
    if (!res.ok) return null;
    const png = await require("../lib/images").openImage(Buffer.from(await res.arrayBuffer()), { failOn: "none" }).resize(240, 240, { fit: "inside" }).png().toBuffer();
    return `data:image/png;base64,${png.toString("base64")}`;
  } catch {
    return null;
  }
}

/** The PDF of an offer row (the client page's resolved.row, or the broker's): { filename, pdf }. */
async function renderPdf(pool, r) {
  const { rows } = await pool.query("SELECT name, logo_url, phone FROM agencies WHERE id = $1", [r.agency_id]);
  const agency = rows[0] || {};
  const b = r.broker_id ? (await pool.query("SELECT name, contact_phone, phone_normalized, phone_number, is_active FROM brokers WHERE id = $1 AND agency_id = $2", [r.broker_id, r.agency_id])).rows[0] : null;
  const s = r.snapshot;
  const pdf = await require("../lib/schedulePdf").renderSchedulePdf({
    lang: r.lang,
    agency: { name: agency.name, logo: await logoData(agency.logo_url ? Storage.photoUrl(agency.logo_url) : null) },
    unit: s.code ? { code: s.code, headline: s.title } : null,
    title: s.title,
    price: s.price,
    currency: s.currency,
    price_date: s.price_date,
    valid_until: day(r.valid_until),
    options: s.options.map((o) => ({ title: o.title, result: o.result })),
    contact: PublicUnit.contactOf(b?.is_active ? b : null, agency),
    today: Stages.toCairoLocal(new Date()).slice(0, 10)
  });
  return { filename: `payment-offer-${String(s.code || r.id.slice(0, 8)).replace(/[^A-Za-z0-9_-]/g, "")}.pdf`, pdf };
}

module.exports = { resolveByToken, recordOpen, recordPdf, recordShowing, renderPdf };
