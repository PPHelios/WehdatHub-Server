// web/routes/ads.js — Ad Studio for brokers (docs/plans/ad-studio.md): Prepare ad (/app/units/:code/ad) builds the text for a
// platform (domain/adText.js) and offers the unit's photos shaped for it, with the agency logo when the broker wants it
// (lib/watermark.js). Choices are the broker's and remembered per platform (cookie aq_ad_prefs). Private details in the text
// are warned about (domain/adWarnings.js), never blocked. Usage: usage_events (counts only), errors: lib/errorReports.
"use strict";

const Store = require("../../lib/listingStore");
const Authz = require("../../lib/authz");
const Storage = require("../../lib/supabase");
const RateLimit = require("../../lib/rateLimit");
const ErrorReports = require("../../lib/errorReports");
const UsageLog = require("../../lib/usageLog");
const Watermark = require("../../lib/watermark");
const AdText = require("../../domain/adText");
const Warnings = require("../../domain/adWarnings");
const CompoundAds = require("../../services/compoundAds");
const PriceInsights = require("../../services/priceInsights");
const { logOperation } = require("../../lib/db");
const { getConfig } = require("../../config");
const { warningsBox } = require("../views/adWarnings");
const { html, raw } = require("../html");
const { L } = require("../../lib/copy");

const langOf = (req) => (req.session.broker.preferred_lang === "en" ? "en" : "ar");
const PREFS_COOKIE = "aq_ad_prefs";
const PHOTO_LIMIT = { limit: 300, windowSec: 600 };
const EVENT_LIMIT = { limit: 120, windowSec: 600 };
// Browser-side events this page sends (POST /app/usage-events): names and meta keys allowlisted, never text.
const WEB_EVENTS = new Set(["ad_copy", "ad_share", "ad_download", "share_media_logo"]);
const META_KEYS = ["platform", "lang", "logo", "price", "photos", "edited", "result", "part"];

const PLATFORM_NAMES = { facebook: ["فيسبوك", "Facebook"], instagram: ["إنستجرام", "Instagram"], whatsapp: ["حالة واتساب", "WhatsApp status"], dubizzle: ["دوبيزل", "Dubizzle"], portal: ["بوابات العقارات", "Property portals"] };
const LANG_NAMES = { ar: ["عربي", "Arabic"], en: ["إنجليزي", "English"], both: ["الاتنين", "Both"] };
const PRICE_NAMES = { show: ["اظهر السعر", "Show price"], request: ["السعر عند التواصل", "On request"], down: ["المقدم بس", "Down payment only"] };
const CONTACT_NAMES = { me: ["رقمي", "My number"], whatsapp: ["لينك واتساب بتاعي", "My WhatsApp link"], agency: ["رقم الشركة", "Agency number"], none: ["من غير رقم", "No number"] };
const pick = (pair, lang) => (lang === "en" ? pair[1] : pair[0]);

function readPrefs(req) {
  try {
    const p = JSON.parse(req.cookies?.[PREFS_COOKIE] || "{}");
    return p && typeof p === "object" ? p : {};
  } catch {
    return {};
  }
}

const isUuid = (s) => /^[0-9a-f-]{36}$/i.test(String(s || ""));

function register(web, { pool, page }) {
  async function unitFor(req) {
    const { broker } = req.session;
    const listing = await Store.findByCode(pool, broker.agency_id, req.params.code);
    if (!listing || !Authz.canView(broker, listing) || listing.status !== "active" || Authz.isDataEntry(broker)) return null;
    return listing;
  }
  const agencyOf = async (id) => (await pool.query("SELECT name, phone, logo_url, ad_settings FROM agencies WHERE id = $1", [id])).rows[0] || {};
  const track = (req, event, { ok = true, ms = null, meta = null } = {}) =>
    UsageLog.record(pool, { agencyId: req.session.broker.agency_id, brokerId: req.session.broker.id, channel: "web", events: [{ event, ok, ms, meta }] }).catch(() => 0);

  /** Everything the text needs: the compound's ad text (agency version first), the agency, the broker. */
  async function contextFor(listing, broker) {
    const agency = await agencyOf(listing.agency_id);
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
    return { ctx: { compound, agency: { name: agency.name, phone: agency.phone, settings: agency.ad_settings || {} }, broker, signals: await signalsFor(listing) }, agency, source };
  }

  /** What the price data proves: below the median per m² of our units in the compound (5 % or more), or lowered in the last 90 days. */
  async function signalsFor(listing) {
    const [m, top] = await Promise.all([
      PriceInsights.forUnit(pool, listing).catch(() => null),
      pool.query("SELECT max(price) AS top FROM listing_prices WHERE listing_id = $1 AND agency_id = $2 AND changed_at > now() - interval '90 days'", [listing.id, listing.agency_id]).then((r) => r.rows[0]?.top).catch(() => null)
    ]);
    const price = Number(listing.price_value);
    return { belowMarket: Boolean(m && m.diffPct !== null && m.diffPct <= -5), priceDrop: price > 0 && Number(top) > price };
  }

  const allowedPhones = (broker, agency) => [broker.contact_phone, broker.phone_normalized, broker.phone_number, agency.phone].filter(Boolean);

  web.get("/units/:code/ad", async (req, res, next) => {
    const t0 = Date.now();
    const lang = langOf(req);
    const { broker } = req.session;
    const listing = await unitFor(req);
    if (!listing) return next();
    const prefs = readPrefs(req);
    const platform = AdText.PLATFORM_KEYS.includes(req.query.platform) ? req.query.platform : AdText.PLATFORM_KEYS.includes(prefs.last) ? prefs.last : "facebook";
    const explicit = ["lang", "price", "contact", "logo"].some((k) => req.query[k] !== undefined);
    const saved = prefs[platform] || {};
    const opts = AdText.normalizeOptions({ platform, ...(explicit ? req.query : saved), hooks: req.query.hooks !== undefined ? [].concat(req.query.hooks) : saved.hooks });
    res.cookie(PREFS_COOKIE, JSON.stringify({ ...prefs, last: platform, [platform]: { lang: opts.lang, price: opts.price, contact: opts.contact, logo: opts.logo ? "1" : "0", hooks: opts.hooks } }), { path: "/app", maxAge: 365 * 24 * 3600 * 1000, sameSite: "lax", secure: Boolean(getConfig().isProd), httpOnly: true });

    const { ctx, agency, source } = await contextFor(listing, broker);
    const ad = AdText.buildAd(listing, ctx, opts);
    const warnings = Warnings.scan(ad.text, { mode: "ad", privateValues: AdText.privateValues(listing), allowedPhones: allowedPhones(broker, agency) });
    const p = AdText.PLATFORMS[platform];
    const { rows: images } = await pool.query("SELECT id FROM listing_images WHERE listing_id = $1 AND agency_id = $2 ORDER BY position", [listing.id, listing.agency_id]);
    const code = encodeURIComponent(listing.code);
    const hasLogo = Boolean(agency.logo_url);
    const photoSrc = (id) => `/app/units/${code}/ad/photos/${id}?fit=${p.fit}${opts.logo && hasLogo ? "&logo=1" : ""}`;
    const hooks = AdText.hooksFor(listing, ctx.signals);
    const radios = (name, values, names, current) =>
      html`<fieldset class="row"><legend class="muted small">${{ lang: L(lang, "اللغة", "Language"), price: L(lang, "السعر", "Price"), contact: L(lang, "التواصل", "Contact") }[name]}</legend>${values.map((v) => html`<label class="chip"><input type="radio" name="${name}" value="${v}"${v === current ? raw(" checked") : ""}> ${pick(names[v], lang)}</label>`)}</fieldset>`;

    logOperation(pool, { agency_id: broker.agency_id, broker_id: broker.id, listing_code: listing.code, operation_type: "ad_prepared", metadata: { platform, lang: opts.lang, logo: opts.logo, price: opts.price } });
    track(req, "ad_open", { ms: Date.now() - t0, meta: { platform, lang: opts.lang, logo: opts.logo, price: opts.price, warnings: warnings.length, source, photos: images.length } });

    return page(req, res, {
      title: listing.code,
      nav: "units",
      body: html`<h1>📣 ${L(lang, `إعلان ${listing.code}`, `Ad for ${listing.code}`)}</h1>
<form method="get" action="/app/units/${code}/ad" class="card stack" data-ad-options>
  <fieldset class="row"><legend class="muted small">${L(lang, "هتنشر فين؟", "Where will you post?")}</legend>${AdText.PLATFORM_KEYS.map((k) => html`<label class="chip"><input type="radio" name="platform" value="${k}"${k === platform ? raw(" checked") : ""}> ${pick(PLATFORM_NAMES[k], lang)}</label>`)}</fieldset>
  ${radios("lang", AdText.LANGS, LANG_NAMES, opts.lang)}
  ${radios("price", AdText.PRICE_MODES, PRICE_NAMES, opts.price)}
  ${radios("contact", AdText.CONTACTS, CONTACT_NAMES, opts.contact)}
  <label><input type="hidden" name="logo" value="0"><input type="checkbox" name="logo" value="1"${opts.logo ? raw(" checked") : ""}> ${L(lang, "لوجو الشركة على الصور", "Agency logo on photos")}</label>
  ${hooks.length ? html`<fieldset class="row"><legend class="muted small">${L(lang, "جملة جذب (من بيانات الوحدة)", "Hook (from the unit's data)")}</legend>${hooks.map((h) => html`<label class="chip"><input type="checkbox" name="hooks" value="${h.key}"${opts.hooks.includes(h.key) ? raw(" checked") : ""}> ${pick([h.ar, h.en], lang)}</label>`)}</fieldset>` : ""}
  <button type="submit" class="secondary small" data-ad-apply>${L(lang, "طبّق", "Apply")}</button>
</form>
<section class="card stack" id="ad-box" data-ad-platform="${platform}" data-ad-lang="${opts.lang}" data-ad-logo="${opts.logo && hasLogo ? "1" : "0"}" data-ad-price="${opts.price}" data-ad-name="${listing.code}">
  ${opts.logo && !hasLogo ? html`<p class="muted" data-ad-no-logo>${L(lang, "لسه مفيش لوجو للشركة: الصور هتطلع من غيره. صاحب الشركة يقدر يضيفه من الإعدادات.", "No agency logo yet: photos go without it. The agency owner can add it in Settings.")}</p>` : ""}
  ${images.length
    ? html`<p class="muted small">${L(lang, `اختار الصور (أول صورة هي الغلاف، الحد ${p.photos})`, `Pick the photos (the first is the cover, up to ${p.photos})`)}</p>
  <div class="photos" data-ad-photos>${images.map((i, n) => html`<label><input type="checkbox" value="${i.id}" data-ad-photo${n < p.photos ? raw(" checked") : ""}><img src="${photoSrc(i.id)}" alt="" loading="lazy" data-src="${photoSrc(i.id)}"></label>`)}</div>`
    : html`<p class="muted">${L(lang, "مفيش صور للوحدة دي.", "This unit has no photos.")}</p>`}
  ${ad.format === "listing" ? ad.parts.map((part, i) => html`<div class="stack" data-ad-part="${part.lang}">
    ${ad.parts.length > 1 ? html`<h2>${pick(LANG_NAMES[part.lang], lang)}</h2>` : ""}
    <label class="stack">${L(lang, "العنوان", "Title")} <span class="muted small">(${AdText.TITLE_MAX})</span><input id="ad-title-${part.lang}" value="${part.title}" maxlength="120" dir="${part.lang === "ar" ? "rtl" : "ltr"}" data-ad-title></label>
    <button type="button" class="secondary small" data-ad-copy-el="ad-title-${part.lang}">📋 ${L(lang, "انسخ العنوان", "Copy title")}</button>
    <label class="stack">${L(lang, "الوصف (عدّل براحتك)", "Description (edit freely)")}<textarea id="ad-text-${part.lang}" name="text" rows="16" dir="${part.lang === "ar" ? "rtl" : "ltr"}"${i === 0 ? raw(" data-ad-text") : ""} hx-post="/app/units/${code}/ad/check" hx-trigger="keyup changed delay:800ms" hx-target="#ad-warnings" hx-swap="innerHTML">${part.text}</textarea></label>
    <button type="button" class="secondary small" data-ad-copy-el="ad-text-${part.lang}">📋 ${L(lang, "انسخ الوصف", "Copy description")}</button>
  </div>`)
    : html`<label class="stack">${L(lang, "نص الإعلان (عدّل براحتك)", "Ad text (edit freely)")}<textarea name="text" rows="16" dir="auto" data-ad-text hx-post="/app/units/${code}/ad/check" hx-trigger="keyup changed delay:800ms" hx-target="#ad-warnings" hx-swap="innerHTML">${ad.text}</textarea></label>`}
  <div id="ad-warnings" aria-live="polite">${warningsBox(lang, { text: warnings }, { text: ad.text }, { text: L(lang, "نص الإعلان", "Ad text") }, { title: L(lang, "راجع الأجزاء المعلّمة قبل النشر (مجرد تنبيه):", "Check the marked parts before posting (a warning only):") })}</div>
  <div class="row">
    ${ad.format === "listing" ? "" : html`<button type="button" data-ad-copy>📋 ${L(lang, "انسخ النص", "Copy text")}</button>`}
    ${images.length ? html`<button type="button" class="secondary" data-ad-share>📤 ${L(lang, "شارك الصور والنص", "Share photos and text")}</button>
    <button type="button" class="secondary" data-ad-download>⬇️ ${L(lang, "نزّل الصور", "Download photos")}</button>` : ""}
  </div>
  <p class="muted" data-ad-status aria-live="polite"></p>
</section>
<p class="row"><a class="btn secondary small" href="/app/units/${code}">${L(lang, "رجوع للوحدة", "Back to the unit")}</a>
${Authz.isManager(broker) ? html`<a class="btn secondary small" href="${listing.place_id ? `/app/ads/compounds/${listing.place_id}` : "/app/ads?tab=style"}" data-edit-ad-settings>✏️ ${listing.place_id ? L(lang, "عدّل وصف الكمبوند لشركتك", "Edit the compound text for your agency") : L(lang, "شكل الإعلان", "Ad style")}</a>` : ""}</p>`
    });
  });

  // Live warnings while the broker edits the text (htmx): the warnings box, or nothing.
  web.post("/units/:code/ad/check", async (req, res, next) => {
    const lang = langOf(req);
    const listing = await unitFor(req);
    if (!listing) return next();
    const text = String(req.body?.text || "").slice(0, 6000);
    const agency = await agencyOf(listing.agency_id);
    const warnings = Warnings.scan(text, { mode: "ad", privateValues: AdText.privateValues(listing), allowedPhones: allowedPhones(req.session.broker, agency) });
    return res.type("html").send(String(warningsBox(lang, { text: warnings }, { text }, { text: L(lang, "نص الإعلان", "Ad text") }, { title: L(lang, "راجع الأجزاء المعلّمة قبل النشر (مجرد تنبيه):", "Check the marked parts before posting (a warning only):") })));
  });

  // A unit photo for an ad: shaped for the platform (?fit=) and with the agency logo (?logo=1). Same access as the unit's photos.
  web.get("/units/:code/ad/photos/:id", async (req, res, next) => {
    const t0 = Date.now();
    const { broker } = req.session;
    if (!isUuid(req.params.id)) return next();
    const listing = await Store.findByCode(pool, broker.agency_id, req.params.code);
    if (!listing || !Authz.canView(broker, listing)) return next();
    const { rows } = await pool.query("SELECT url FROM listing_images WHERE id = $1 AND listing_id = $2 AND agency_id = $3", [req.params.id, listing.id, listing.agency_id]);
    const file = rows[0] ? await Storage.downloadListingImage(rows[0].url) : null;
    if (!file) return next();
    const fit = Object.hasOwn(Watermark.FITS, req.query.fit) ? req.query.fit : "original";
    const wantsLogo = req.query.logo === "1";
    const plain = () => res.set({ "Content-Type": /^image\/(jpeg|png|webp)$/.test(file.mimeType) ? file.mimeType : "image/jpeg", "Cache-Control": "private, max-age=3600", "X-Content-Type-Options": "nosniff" }).send(file.buffer);
    if (fit === "original" && !wantsLogo) return plain();
    // Busy broker: the photo as stored (no work on the server), never an error.
    const gate = await RateLimit.hit(pool, `adphoto:${broker.id}`, PHOTO_LIMIT).catch(() => ({ allowed: true }));
    if (!gate.allowed) return plain();
    let out;
    try {
      const agency = wantsLogo ? await agencyOf(listing.agency_id) : {};
      const logo = wantsLogo ? await Watermark.logoFor(agency.logo_url) : null;
      out = await Watermark.adPhoto(file.buffer, { logo, fit, settings: agency.ad_settings || {} });
    } catch (e) {
      ErrorReports.capture(e, { pool, source: "ads", broker, path: "/app/units/:code/ad/photos/:id", metadata: { step: "watermark", fit } }).catch(() => {});
      track(req, "ad_photo", { ok: false, ms: Date.now() - t0, meta: { fit, logo: wantsLogo } });
      return plain();
    }
    track(req, "ad_photo", { ms: Date.now() - t0, meta: { fit, logo: out.branded } });
    return res.set({ "Content-Type": "image/jpeg", "Cache-Control": "private, max-age=3600", "X-Content-Type-Options": "nosniff" }).send(out.buffer);
  });

  // Browser-side usage (copy, share, download): allowlisted names and meta, 120 per 10 minutes, nothing else stored.
  web.post("/usage-events", async (req, res) => {
    const event = String(req.body?.event || "");
    if (!WEB_EVENTS.has(event)) return res.sendStatus(204);
    const gate = await RateLimit.hit(pool, `webusage:${req.session.broker.id}`, EVENT_LIMIT).catch(() => ({ allowed: false }));
    if (!gate.allowed) return res.sendStatus(204);
    const meta = {};
    for (const k of META_KEYS) {
      const v = req.body?.[k];
      if (v === undefined || v === "") continue;
      meta[k] = /^\d+$/.test(String(v)) ? Number(v) : v === "true" || v === "false" ? v === "true" : String(v).slice(0, 20);
    }
    await track(req, event, { ok: req.body?.ok !== "false", meta: Object.keys(meta).length ? meta : null });
    return res.sendStatus(204);
  });
}

module.exports = { register, WEB_EVENTS };
