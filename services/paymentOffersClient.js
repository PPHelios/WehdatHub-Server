// services/paymentOffersClient.js — The client's side of a payment offer: the link (/<agency>/offer/<token>), its PDF,
// and counting opens, PDFs and showing requests by the rules of lib/shareLinks.js (no bots, not the agency's own people,
// one alert every 6 hours, a hot lead).
"use strict";

const { commissionLines } = require("../domain/offerCommission");
const crypto = require("crypto");
const Vis = require("../lib/visibility");
const Share = require("../lib/shareLinks");
const Storage = require("../lib/supabase");
const Notifications = require("../lib/notifications");
const PublicUnit = require("../domain/publicUnit");
const { hidesAvatar } = require("../domain/avatars");
const Stages = require("../domain/leadStages");
const { readCapped } = require("../lib/util");

const MAX_PICTURE_BYTES = 10 * 1024 * 1024;
const SAMPLE_PICTURE = /^sample\/(units|people)\/[a-z0-9-]+\.webp$/;

function isAllowedPictureUrl(value, url) {
  if (typeof url !== "string" || !url || url.includes("..")) return false;
  if (typeof value === "string" && SAMPLE_PICTURE.test(value)) {
    return url.startsWith(`${require("../lib/links").siteOrigin()}/app/static/sample/`);
  }
  const site = require("../lib/links").siteOrigin();
  if (site && url.startsWith(`${site}/app/static/sample/`)) return true;
  const r2 = String(process.env.R2_PUBLIC_URL || "").trim().replace(/\/+$/, "");
  if (r2 && url.startsWith(`${r2}/`)) return true;
  const supa = String(process.env.SUPABASE_URL || (process.env.NODE_ENV === "production" ? "" : "https://placeholder-domain.supabase.co")).trim().replace(/\/+$/, "");
  return Boolean(supa && url.startsWith(`${supa}/storage/v1/object/public/listing-images/`));
}

const sha256 = (s) => crypto.createHash("sha256").update(String(s)).digest("hex");
const day = (d) => (d instanceof Date ? d.toISOString().slice(0, 10) : String(d).slice(0, 10));
const REPEAT_MS = 10 * 1000;

/** The contact the client sees; `photo` only for an active broker whose role shows an avatar. */
function contactWithPhoto(broker, agency) {
  const contact = PublicUnit.contactOf(broker, agency);
  if (!contact) return null;
  return { ...contact, photo: broker?.avatar_path && !hidesAvatar(broker.role) ? Storage.photoUrl(broker.avatar_path) : null };
}

/**
 * What the client page may show, or null (unknown link, never approved, or older than 180 days as share links are). A withdrawn offer carries only the contact.
 * @returns {{ offer, snapshot|null, photos, agency, contact, revoked, unavailable, row } | null} `row` is for the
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
    const b = await pool.query("SELECT id, agency_id, name, role, phone_number, phone_normalized, contact_phone, preferred_lang, is_active, notify_prefs, avatar_path FROM brokers WHERE id = $1 AND agency_id = $2", [offer.broker_id, offer.agency_id]);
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
  const hidden = revoked || unavailable;
  const { photo_keys = [], listed_price: _listed, ...snapshot } = offer.snapshot;
  return {
    offer: { id: offer.id, kind: offer.kind, lang: offer.lang, client_name: offer.client_name },
    snapshot: hidden ? null : snapshot,
    photos: hidden ? [] : photo_keys.map((k) => Storage.photoUrl(k)),
    agency,
    contact: contactWithPhoto(broker?.is_active ? broker : null, agency),
    revoked,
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
      url: `/app/links?focus=offer:${r.id}#sent-link`,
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

/** A stored picture as a data URI, shrunk by `shape` for the PDF; null on any failure or after a few seconds. */
async function pictureData(value, shape, format = "png") {
  const url = value ? Storage.photoUrl(value) : null;
  if (!isAllowedPictureUrl(value, url)) return null;
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(15000) });
    if (!res.ok) return null;
    const body = await readCapped(res, MAX_PICTURE_BYTES);
    if (!body) return null;
    const image = shape(require("../lib/images").openImage(body, { failOn: "none" }).rotate());
    const buffer = await (format === "jpeg" ? image.jpeg({ quality: 90 }) : image.png()).toBuffer();
    return `data:image/${format};base64,${buffer.toString("base64")}`;
  } catch {
    return null;
  }
}

/** Up to four short facts for the PDF's cover: the unit's area, rooms and delivery, then floor and finishing. */
function coverFacts(s) {
  const lines = [...(s.specs || [])].filter((x) => /^(📐|🏢)/u.test(x)).sort((a, b) => Number(b.startsWith("📐")) - Number(a.startsWith("📐")));
  const facts = lines.flatMap((x) => x.replace(/^\S+\s*/u, "").split(" · ")).filter((x) => x && !x.includes("❔"));
  return (facts.length ? facts : [s.place, s.delivery, s.project?.developer].filter(Boolean)).slice(0, 4);
}

/** The PDF of an offer row (the client page's resolved.row, or the broker's): { filename, pdf }. */
async function renderPdf(pool, r) {
  const { rows } = await pool.query("SELECT name, logo_url, phone FROM agencies WHERE id = $1", [r.agency_id]);
  const agency = rows[0] || {};
  const b = r.broker_id ? (await pool.query("SELECT name, role, avatar_path, contact_phone, phone_normalized, phone_number, is_active FROM brokers WHERE id = $1 AND agency_id = $2", [r.broker_id, r.agency_id])).rows[0] : null;
  const s = r.snapshot;
  const Pdf = require("../lib/schedulePdf");
  const broker = b?.is_active ? b : null;
  // A role that shows no photo (domain/avatars) gets no initials circle either.
  const hideAvatar = Boolean(broker && hidesAvatar(broker.role));
  const [logo, photo, face] = await Promise.all([
    pictureData(agency.logo_url, (i) => i.resize(240, 240, { fit: "inside" })),
    pictureData(s.photo_keys?.[0], (i) => i.resize(Pdf.COVER.width, Pdf.COVER.height, { fit: "cover", position: "attention" }), "jpeg"),
    pictureData(hideAvatar ? null : broker?.avatar_path, (i) => i.resize(184, 184, { fit: "cover", position: "attention" }))
  ]);
  // A white logo would vanish on the header's white tile: it gets a dark one, as on ad photos (lib/watermark).
  const { isLightLogo } = require("../lib/flyerAssets");
  const logoLight = logo ? await isLightLogo(Buffer.from(logo.split(",")[1], "base64")).catch(() => false) : false;
  const pdf = await Pdf.renderSchedulePdf({
    lang: r.lang,
    agency: { name: agency.name, logo, logoLight },
    photo,
    facts: coverFacts(s),
    unit: s.code ? { code: s.code, headline: s.title } : null,
    title: s.title,
    price: s.price,
    currency: s.currency,
    price_date: s.price_date,
    options: s.options.map((o) => ({ title: o.title, result: o.result })),
    commission: commissionLines(s, r.lang),
    contact: { ...PublicUnit.contactOf(broker, agency), photo: face, hideAvatar },
    today: Stages.toCairoLocal(new Date()).slice(0, 10)
  });
  return { filename: `payment-offer-${String(s.code || r.id.slice(0, 8)).replace(/[^A-Za-z0-9_-]/g, "")}.pdf`, pdf };
}

/** The offer's own lead, for a showing request sent from its link; null when it is gone or hidden. */
async function leadOf(db, row) {
  const { rows } = await db.query(`SELECT id, agency_id, ref, name, phone_e164, assigned_broker_id FROM leads WHERE ${Vis.leads("leads")} AND id = $1 AND agency_id = $2`, [row.lead_id, row.agency_id]);
  return rows[0] || null;
}

module.exports = { leadOf, pictureData, coverFacts, resolveByToken, recordOpen, recordPdf, recordShowing, renderPdf };
