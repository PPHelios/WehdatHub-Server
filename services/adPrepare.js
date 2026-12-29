// services/adPrepare.js — What Prepare ad needs, shared by the website (web/routes/ads.js) and the app (api/ads.js): who may open
// a unit's ad, the context the text is built from (compound text, agency, broker, price signals), the warnings, and the unit
// photo shaped for a platform with the agency logo (lib/watermark.js). No HTML here.
"use strict";

const Store = require("../lib/listingStore");
const Vis = require("../lib/visibility");
const AdSettings = require("./adSettings");
const Authz = require("../lib/authz");
const Storage = require("../lib/supabase");
const RateLimit = require("../lib/rateLimit");
const ErrorReports = require("../lib/errorReports");
const UsageLog = require("../lib/usageLog");
const Watermark = require("../lib/watermark");
const AdText = require("../domain/adText");
const Warnings = require("../domain/adWarnings");
const CompoundAds = require("./compoundAds");
const PriceInsights = require("./priceInsights");

const PHOTO_LIMIT = { limit: 300, windowSec: 600 };
const isUuid = (s) => /^[0-9a-f-]{36}$/i.test(String(s || ""));

const agencyOf = async (pool, id) => (await pool.query("SELECT name, phone, logo_url, ad_settings FROM agencies WHERE id = $1", [id])).rows[0] || {};

/** The unit a broker may prepare an ad for: visible, active, and not for data entry; null otherwise (the ordinary 404). */
async function unitFor(pool, broker, code) {
  const listing = await Store.findByCode(pool, broker.agency_id, code);
  if (!listing || !Authz.canView(broker, listing) || listing.status !== "active" || Authz.isDataEntry(broker)) return null;
  return listing;
}

/** What the price data proves: below the median per m² of our units in the compound (5 % or more), or lowered in the last 90 days. */
async function signalsFor(pool, listing) {
  const [m, top] = await Promise.all([
    PriceInsights.forUnit(pool, listing).catch(() => null),
    pool.query("SELECT max(price) AS top FROM listing_prices WHERE listing_id = $1 AND agency_id = $2 AND changed_at > now() - interval '90 days'", [listing.id, listing.agency_id]).then((r) => r.rows[0]?.top).catch(() => null)
  ]);
  const price = Number(listing.price_value);
  return { belowMarket: Boolean(m && m.diffPct !== null && m.diffPct <= -5), priceDrop: price > 0 && Number(top) > price };
}

/** Everything the text needs: the compound's ad text (agency version first), the agency, the broker. */
async function contextFor(pool, listing, broker) {
  const agency = await agencyOf(pool, listing.agency_id);
  let compound = null;
  let source = "none";
  if (listing.place_id) {
    const r = await CompoundAds.resolve(pool, broker.agency_id, listing.place_id);
    if (r?.library) {
      const lib = r.library;
      compound = { name_en: lib.name_en, name_ar: lib.name_ar, developer_en: lib.developer, developer_ar: lib.developer_ar, district_en: lib.district_en, district_ar: lib.district_ar, hashtags: lib.hashtags || [], text: r.text };
      source = r.source || "none";
    }
  }
  const solo = broker?.workspace?.mode === "solo";
  return { ctx: { compound, agency: { name: agency.name, phone: agency.phone, settings: agency.ad_settings || {} }, broker, signals: await signalsFor(pool, listing), solo }, agency, source };
}

const allowedPhones = (broker, agency) => [broker.contact_phone, broker.phone_normalized, broker.phone_number, agency.phone].filter(Boolean);

/** Warnings on an ad text (never blocking): the unit's private values, and phones other than the broker's or the agency's. */
const warningsFor = (text, listing, broker, agency) => Warnings.scan(text, { mode: "ad", privateValues: AdText.privateValues(listing), allowedPhones: allowedPhones(broker, agency) });

/** The ad for one unit and options: { opts, ad, warnings, hooks, images, hasLogo, platform, agency, source }. */
async function prepare(pool, listing, broker, input) {
  const solo = broker?.workspace?.mode === "solo";
  const opts = AdText.normalizeOptions(input, { solo });
  const { ctx, agency, source } = await contextFor(pool, listing, broker);
  const ad = AdText.buildAd(listing, ctx, opts);
  const { rows: images } = await pool.query(`SELECT id FROM listing_images WHERE listing_id = $1 AND agency_id = $2 AND ${Store.SHOWABLE} ORDER BY position`, [listing.id, listing.agency_id]);
  return { opts, ad, warnings: warningsFor(ad.text, listing, broker, agency), hooks: AdText.hooksFor(listing, ctx.signals), images, hasLogo: Boolean(agency.logo_url), logoVersion: Watermark.logoVersion(agency.logo_url, agency.ad_settings || {}), platform: AdText.PLATFORMS[opts.platform], agency, source, solo };
}

/**
 * A unit photo for an ad: shaped for the platform (fit) and with the agency logo (logo "1"). Same access as the unit's photos.
 * { buffer, type, noLogo } or null (the ordinary 404). Busy broker or a failed watermark: the photo as stored, never an error;
 * noLogo says a logo was asked for and is not on it, so the caller can tell the user.
 */
async function photo(pool, broker, { code, id, fit: fitIn, logo: logoIn }, { channel, path }) {
  const t0 = Date.now();
  const track = (ok, meta) => UsageLog.record(pool, { agencyId: broker.agency_id, brokerId: broker.id, channel, events: [{ event: "ad_photo", ok, ms: Date.now() - t0, meta }] }).catch(() => 0);
  if (!isUuid(id)) return null;
  const listing = await Store.findByCode(pool, broker.agency_id, code);
  if (!listing || !Authz.canView(broker, listing)) return null;
  const { rows } = await pool.query(`SELECT url FROM listing_images WHERE id = $1 AND listing_id = $2 AND agency_id = $3 AND ${Store.SHOWABLE}`, [id, listing.id, listing.agency_id]);
  const file = rows[0] ? await Storage.downloadListingImage(rows[0].url) : null;
  if (!file) return null;
  const fit = Object.hasOwn(Watermark.FITS, fitIn) ? fitIn : "original";
  const wantsLogo = logoIn === "1";
  const plain = { buffer: file.buffer, type: /^image\/(jpeg|png|webp)$/.test(file.mimeType) ? file.mimeType : "image/jpeg" };
  if (fit === "original" && !wantsLogo) return plain;
  const gate = await RateLimit.hit(pool, `adphoto:${broker.id}`, PHOTO_LIMIT).catch(() => ({ allowed: true }));
  const unbranded = { ...plain, noLogo: wantsLogo };
  if (!gate.allowed) return unbranded;
  let out;
  try {
    const agency = wantsLogo ? await agencyOf(pool, listing.agency_id) : {};
    const logo = wantsLogo ? await Watermark.logoFor(agency.logo_url) : null;
    out = await Watermark.adPhoto(file.buffer, { logo, fit, settings: agency.ad_settings || {} });
  } catch (e) {
    ErrorReports.capture(e, { pool, source: "ads", broker, path, metadata: { step: "watermark", fit } }).catch(() => {});
    track(false, { fit, logo: wantsLogo });
    return unbranded;
  }
  track(true, { fit, logo: out.branded });
  return { buffer: out.buffer, type: "image/jpeg", noLogo: wantsLogo && !out.branded };
}

/**
 * Headers of an ad photo. With a logo, a browser may keep it for an hour only under a versioned address (?v=, which changes
 * with the logo and its settings); otherwise it asks again. A photo that should have had the logo is flagged and never kept.
 */
function photoHeaders(out, query) {
  const cache = out.noLogo ? "no-store" : query.logo === "1" && !query.v ? "private, no-cache" : "private, max-age=3600";
  return { "Content-Type": out.type, "Cache-Control": cache, ...(out.noLogo ? { "X-Logo": "missing" } : {}) };
}

/** Warnings per Ad style text field ({ intro_ar: [...], … }, empty ones left out); the agency's own number is allowed. */
function styleWarnings(settings, agency) {
  const out = {};
  for (const f of Object.keys(AdSettings.TEXTS)) {
    const w = Warnings.scan(settings[f], { mode: "ad", allowedPhones: [agency.phone].filter(Boolean) });
    if (w.length) out[f] = w;
  }
  return out;
}

/** The code of our newest visible active unit in a compound (to try its text in an ad), or null. */
async function sampleUnit(pool, agencyId, placeId) {
  const { rows } = await pool.query(`SELECT code FROM listings WHERE agency_id = $1 AND place_id = $2 AND status = 'active' AND ${Vis.units()} ORDER BY updated_at DESC NULLS LAST LIMIT 1`, [agencyId, placeId]);
  return rows[0]?.code || null;
}

/** The logo on a sample photo (the agency's newest visible unit photo, or a plain grey square) with the chosen corner, size and opacity: a JPEG buffer, or null (no logo, busy, or failed). */
async function logoPreview(pool, broker, query, { path }) {
  const agency = await agencyOf(pool, broker.agency_id);
  const gate = await RateLimit.hit(pool, `adphoto:${broker.id}`, PHOTO_LIMIT).catch(() => ({ allowed: true }));
  if (!agency.logo_url || !gate.allowed) return null;
  try {
    const { rows } = await pool.query(`SELECT i.url FROM listing_images i JOIN listings l ON l.id = i.listing_id WHERE i.agency_id = $1 AND l.status = 'active' AND (i.role IS NULL OR i.role NOT IN ('document', 'unrelated')) AND ${Vis.units("l")} ORDER BY l.updated_at DESC, i.position LIMIT 1`, [broker.agency_id]);
    const file = rows[0] ? await Storage.downloadListingImage(rows[0].url).catch(() => null) : null;
    const sharp = require("sharp");
    const sample = file?.buffer || (await sharp({ create: { width: 1080, height: 1080, channels: 3, background: { r: 200, g: 205, b: 210 } } }).jpeg().toBuffer());
    const logo = await Watermark.logoFor(agency.logo_url);
    return (await Watermark.adPhoto(sample, { logo, fit: "square", settings: { logo: AdSettings.readLogo(query) } })).buffer;
  } catch (e) {
    ErrorReports.capture(e, { pool, source: "ads", broker, path, metadata: { step: "preview" } }).catch(() => {});
    return null;
  }
}

module.exports = { agencyOf, unitFor, signalsFor, contextFor, allowedPhones, warningsFor, prepare, photo, photoHeaders, styleWarnings, sampleUnit, logoPreview };
