// web/routes/ads.js — Ad Studio for brokers (docs/plans/ad-studio.md): Prepare ad (/app/units/:code/ad) builds the text for a
// platform (domain/adText.js) and offers the unit's photos shaped for it, with the agency logo when the broker wants it
// (lib/watermark.js). Choices are the broker's and remembered per platform (cookie aq_ad_prefs). Private details in the text
// are warned about (domain/adWarnings.js), never blocked. Usage: usage_events (counts only), errors: lib/errorReports.
"use strict";

const Kit = require("../views/kit");

const Authz = require("../../lib/authz");
const RateLimit = require("../../lib/rateLimit");
const UsageLog = require("../../lib/usageLog");
const AdText = require("../../domain/adText");
const AdPrepare = require("../../services/adPrepare");
const { logOperation } = require("../../lib/db");
const { getConfig } = require("../../config");
const { warningsBox } = require("../views/adWarnings");
const { html, raw } = require("../html");
const { L } = require("../../lib/copy");

const langOf = (req) => (req.session.broker.preferred_lang === "en" ? "en" : "ar");
const PREFS_COOKIE = "aq_ad_prefs";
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

function register(web, { pool, page }) {
  const unitFor = (req) => AdPrepare.unitFor(pool, req.session.broker, req.params.code);
  const track = (req, event, { ok = true, ms = null, meta = null } = {}) =>
    UsageLog.record(pool, { agencyId: req.session.broker.agency_id, brokerId: req.session.broker.id, channel: "web", events: [{ event, ok, ms, meta }] }).catch(() => 0);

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

    const { ad, warnings, hooks, images, hasLogo, platform: p, source } = await AdPrepare.prepare(pool, listing, broker, opts);
    const code = encodeURIComponent(listing.code);
    const photoSrc = (id) => `/app/units/${code}/ad/photos/${id}?fit=${p.fit}${opts.logo && hasLogo ? "&logo=1" : ""}`;
    const radios = (name, values, names, current) =>
      html`<fieldset class="row"><legend class="muted ui-small">${{ lang: L(lang, "اللغة", "Language"), price: L(lang, "السعر", "Price"), contact: L(lang, "التواصل", "Contact") }[name]}</legend>${values.map((v) => html`<label class="chip"><input type="radio" name="${name}" value="${v}"${v === current ? raw(" checked") : ""}> ${pick(names[v], lang)}</label>`)}</fieldset>`;

    logOperation(pool, { agency_id: broker.agency_id, broker_id: broker.id, listing_code: listing.code, operation_type: "ad_prepared", metadata: { platform, lang: opts.lang, logo: opts.logo, price: opts.price } });
    track(req, "ad_open", { ms: Date.now() - t0, meta: { platform, lang: opts.lang, logo: opts.logo, price: opts.price, warnings: warnings.length, source, photos: images.length } });

    return page(req, res, {
      title: listing.code,
      nav: "units",
      body: html`${Kit.pageHeading({ title: L(lang, `إعلان ${listing.code}`, `Ad for ${listing.code}`) })}
<form method="get" action="/app/units/${code}/ad" class="ui-card stack" data-ad-options>
  <fieldset class="row"><legend class="muted ui-small">${L(lang, "هتنشر فين؟", "Where will you post?")}</legend>${AdText.PLATFORM_KEYS.map((k) => html`<label class="chip"><input type="radio" name="platform" value="${k}"${k === platform ? raw(" checked") : ""}> ${pick(PLATFORM_NAMES[k], lang)}</label>`)}</fieldset>
  ${radios("lang", AdText.LANGS, LANG_NAMES, opts.lang)}
  ${radios("price", AdText.PRICE_MODES, PRICE_NAMES, opts.price)}
  ${radios("contact", AdText.CONTACTS, CONTACT_NAMES, opts.contact)}
  <label><input type="hidden" name="logo" value="0"><input type="checkbox" name="logo" value="1"${opts.logo ? raw(" checked") : ""}> ${L(lang, "لوجو الشركة على الصور", "Agency logo on photos")}</label>
  ${hooks.length ? html`<fieldset class="row"><legend class="muted ui-small">${L(lang, "جملة جذب (من بيانات الوحدة)", "Hook (from the unit's data)")}</legend>${hooks.map((h) => html`<label class="chip"><input type="checkbox" name="hooks" value="${h.key}"${opts.hooks.includes(h.key) ? raw(" checked") : ""}> ${pick([h.ar, h.en], lang)}</label>`)}</fieldset>` : ""}
  ${Kit.button({ type: "submit", variant: "quiet", size: "sm", label: L(lang, "طبّق", "Apply"), data: { "ad-apply": "" } })}
</form>
<section class="ui-card stack" id="ad-box" data-ad-platform="${platform}" data-ad-lang="${opts.lang}" data-ad-logo="${opts.logo && hasLogo ? "1" : "0"}" data-ad-price="${opts.price}" data-ad-name="${listing.code}">
  ${opts.logo && !hasLogo ? html`<p class="muted" data-ad-no-logo>${L(lang, "لسه مفيش لوجو للشركة: الصور هتطلع من غيره. صاحب الشركة يقدر يضيفه من الإعدادات.", "No agency logo yet: photos go without it. The agency owner can add it in Settings.")}</p>` : ""}
  ${images.length
    ? html`<p class="muted ui-small">${L(lang, `اختار الصور (أول صورة هي الغلاف، الحد ${p.photos})`, `Pick the photos (the first is the cover, up to ${p.photos})`)}</p>
  <div class="photos" data-ad-photos>${images.map((i, n) => html`<label><input type="checkbox" value="${i.id}" data-ad-photo${n < p.photos ? raw(" checked") : ""}><img src="${photoSrc(i.id)}" alt="" loading="lazy" data-src="${photoSrc(i.id)}"></label>`)}</div>`
    : html`<p class="muted">${L(lang, "مفيش صور للوحدة دي.", "This unit has no photos.")}</p>`}
  ${ad.format === "listing" ? ad.parts.map((part, i) => html`<div class="stack" data-ad-part="${part.lang}">
    ${ad.parts.length > 1 ? html`<h2>${pick(LANG_NAMES[part.lang], lang)}</h2>` : ""}
    <label class="stack">${L(lang, "العنوان", "Title")} <span class="muted ui-small">(${AdText.TITLE_MAX})</span><input id="ad-title-${part.lang}" value="${part.title}" maxlength="120" dir="${part.lang === "ar" ? "rtl" : "ltr"}" data-ad-title></label>
    ${Kit.button({ type: "button", variant: "quiet", size: "sm", icon: "clipboard", label: L(lang, "انسخ العنوان", "Copy title"), data: { "ad-copy-el": `ad-title-${part.lang}` } })}
    <label class="stack">${L(lang, "الوصف (عدّل براحتك)", "Description (edit freely)")}<textarea id="ad-text-${part.lang}" name="text" rows="16" dir="${part.lang === "ar" ? "rtl" : "ltr"}"${i === 0 ? raw(" data-ad-text") : ""} hx-post="/app/units/${code}/ad/check" hx-trigger="keyup changed delay:800ms" hx-target="#ad-warnings" hx-swap="innerHTML">${part.text}</textarea></label>
    ${Kit.button({ type: "button", variant: "quiet", size: "sm", icon: "clipboard", label: L(lang, "انسخ الوصف", "Copy description"), data: { "ad-copy-el": `ad-text-${part.lang}` } })}
  </div>`)
    : html`<label class="stack">${L(lang, "نص الإعلان (عدّل براحتك)", "Ad text (edit freely)")}<textarea name="text" rows="16" dir="auto" data-ad-text hx-post="/app/units/${code}/ad/check" hx-trigger="keyup changed delay:800ms" hx-target="#ad-warnings" hx-swap="innerHTML">${ad.text}</textarea></label>`}
  <div id="ad-warnings" aria-live="polite">${warningsBox(lang, { text: warnings }, { text: ad.text }, { text: L(lang, "نص الإعلان", "Ad text") }, { title: L(lang, "راجع الأجزاء المعلّمة قبل النشر (مجرد تنبيه):", "Check the marked parts before posting (a warning only):") })}</div>
  <div class="row">
    ${ad.format === "listing" ? "" : Kit.button({ type: "button", icon: "clipboard", label: L(lang, "انسخ النص", "Copy text"), data: { "ad-copy": "" } })}
    ${images.length ? html`${Kit.button({ type: "button", variant: "quiet", icon: "send", label: L(lang, "شارك الصور والنص", "Share photos and text"), data: { "ad-share": "" } })}
    ${Kit.button({ type: "button", variant: "quiet", icon: "photos", label: L(lang, "نزّل الصور", "Download photos"), data: { "ad-download": "" } })}` : ""}
  </div>
  <p class="muted" data-ad-status aria-live="polite"></p>
</section>
<p class="row">${Kit.button({ href: `/app/units/${code}`, label: L(lang, "رجوع للوحدة", "Back to the unit"), variant: "quiet", size: "sm" })}
${Authz.isManager(broker) ? Kit.button({ href: listing.place_id ? `/app/ads/compounds/${listing.place_id}` : "/app/ads?tab=style", variant: "quiet", size: "sm", icon: "edit", label: listing.place_id ? L(lang, "عدّل وصف الكمبوند لشركتك", "Edit the compound text for your agency") : L(lang, "شكل الإعلان", "Ad style"), data: { "edit-ad-settings": "" } }) : ""}</p>`
    });
  });

  // Live warnings while the broker edits the text (htmx): the warnings box, or nothing.
  web.post("/units/:code/ad/check", async (req, res, next) => {
    const lang = langOf(req);
    const listing = await unitFor(req);
    if (!listing) return next();
    const text = String(req.body?.text || "").slice(0, 6000);
    const warnings = AdPrepare.warningsFor(text, listing, req.session.broker, await AdPrepare.agencyOf(pool, listing.agency_id));
    return res.type("html").send(String(warningsBox(lang, { text: warnings }, { text }, { text: L(lang, "نص الإعلان", "Ad text") }, { title: L(lang, "راجع الأجزاء المعلّمة قبل النشر (مجرد تنبيه):", "Check the marked parts before posting (a warning only):") })));
  });

  // A unit photo for an ad: shaped for the platform (?fit=) and with the agency logo (?logo=1). Same access as the unit's photos.
  web.get("/units/:code/ad/photos/:id", async (req, res, next) => {
    const out = await AdPrepare.photo(pool, req.session.broker, { code: req.params.code, id: req.params.id, fit: req.query.fit, logo: req.query.logo }, { channel: "web", path: "/app/units/:code/ad/photos/:id" });
    if (!out) return next();
    return res.set({ "Content-Type": out.type, "Cache-Control": "private, max-age=3600", "X-Content-Type-Options": "nosniff" }).send(out.buffer);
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
