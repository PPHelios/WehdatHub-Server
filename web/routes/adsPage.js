// web/routes/adsPage.js — The agency's Ads page (/app/ads, docs/plans/ad-studio.md §2.2): three tabs.
//   Logo — corner, size and opacity of the logo on ad photos, with a sample photo of our own units.
//   Ad style — which blocks the ad has and in what order, an intro, a closing line, a one-line bio and extra hashtags.
//   Compounds — the compounds of our units: the WehdatHub description, our own version (edit, copy, back to WehdatHub's).
// The agency's owner and managers only (owner, 2026-11-28: not team leads); everyone else gets the ordinary 404. Prepare ad uses all of it.
"use strict";

const Authz = require("../../lib/authz");
const Vis = require("../../lib/visibility");
const Storage = require("../../lib/supabase");
const RateLimit = require("../../lib/rateLimit");
const ErrorReports = require("../../lib/errorReports");
const Watermark = require("../../lib/watermark");
const Warnings = require("../../domain/adWarnings");
const CompoundAds = require("../../services/compoundAds");
const AdSettings = require("../../services/adSettings");
const { warningsBox } = require("../views/adWarnings");
const { html, raw } = require("../html");
const { L } = require("../../lib/copy");

const langOf = (req) => (req.session.broker.preferred_lang === "en" ? "en" : "ar");
const BASE = "/app/ads";
const TABS = ["compounds", "style", "logo"];
const TAB_NAMES = { compounds: ["الكمبوندات", "Compounds"], style: ["شكل الإعلان", "Ad style"], logo: ["اللوجو على الصور", "Logo on photos"] };
const BLOCK_NAMES = {
  hook: ["جملة الجذب", "Hook"], intro: ["المقدمة", "Intro"], unit: ["بيانات الوحدة", "Unit facts"], price: ["السعر والدفع", "Price and payment"],
  compound: ["وصف الكمبوند", "Compound description"], summary: ["ملخص الوحدة", "Unit summary"], agency: ["سطر الشركة", "Agency line"],
  code: ["كود الوحدة", "Unit code"], contact: ["رقم التواصل", "Contact number"], outro: ["الخاتمة", "Closing line"]
};
const POSITION_NAMES = { tl: ["فوق شمال", "Top left"], tr: ["فوق يمين", "Top right"], bl: ["تحت شمال", "Bottom left"], br: ["تحت يمين", "Bottom right"], center: ["في النص", "Centre"] };
const SIZE_NAMES = { s: ["صغير", "Small"], m: ["وسط", "Medium"], l: ["كبير", "Large"] };
const FILTER_NAMES = { ours: ["فيها وحدات لينا", "Our units"], custom: ["نسختنا", "Customized"], missing: ["مفيش وصف", "No description"], all: ["الكل", "All"] };
const STYLE_TEXTS = { intro_ar: ["مقدمة (عربي)", "Intro (Arabic)"], intro_en: ["مقدمة (إنجليزي)", "Intro (English)"], outro_ar: ["خاتمة (عربي)", "Closing line (Arabic)"], outro_en: ["خاتمة (إنجليزي)", "Closing line (English)"], bio_ar: ["سطر عن الشركة (عربي)", "Agency bio (Arabic)"], bio_en: ["سطر عن الشركة (إنجليزي)", "Agency bio (English)"], about_ar: ["«عن الشركة» لدوبيزل والبوابات (عربي)", "About us for Dubizzle and portals (Arabic)"], about_en: ["«عن الشركة» لدوبيزل والبوابات (إنجليزي)", "About us for Dubizzle and portals (English)"] };
const FIELD_NAMES = { short_ar: ["وصف قصير (عربي)", "Short (Arabic)"], short_en: ["وصف قصير (إنجليزي)", "Short (English)"], long_ar: ["وصف كامل (عربي)", "Long (Arabic)"], long_en: ["وصف كامل (إنجليزي)", "Long (English)"] };
const ERRORS = { too_long: ["فيه نص أطول من المسموح.", "A text is longer than allowed."], empty: ["اكتب وصف واحد على الأقل.", "Write at least one description."] };
const pick = (pair, lang) => (lang === "en" ? pair[1] : pair[0]);
const names = (map, lang) => Object.fromEntries(Object.entries(map).map(([k, v]) => [k, pick(v, lang)]));
const placeName = (c, lang) => (lang === "en" ? c.name_en || c.name_ar : c.name_ar || c.name_en) || "—";
const PREVIEW_LIMIT = { limit: 300, windowSec: 600 };

function register(web, { pool, page }) {
  /** Owner and managers edit; null = the ordinary 404. (The read-only views below stay for a future read role.) */
  const access = (broker) => (Authz.isManager(broker) ? "edit" : null);
  const guarded = (fn) => async (req, res, next) => {
    try {
      const mode = access(req.session.broker);
      if (!mode || !req.session.broker.agency_id) return next();
      return await fn(req, res, langOf(req), mode);
    } catch (e) {
      return next(e);
    }
  };
  const agencyOf = async (id) => (await pool.query("SELECT name, phone, logo_url, ad_settings FROM agencies WHERE id = $1", [id])).rows[0] || {};
  const tabsNav = (lang, current) =>
    html`<nav class="tabnav" aria-label="${L(lang, "أقسام الإعلانات", "Ads sections")}">${TABS.map((t) => html`<a href="${BASE}?tab=${t}"${t === current ? raw(' aria-current="page"') : ""}>${pick(TAB_NAMES[t], lang)}</a>`)}</nav>`;
  const shell = (req, res, lang, tab, body, status = 200) =>
    page(req, res, { title: L(lang, "الإعلانات", "Ads"), nav: "ads", body: html`<h1>📣 ${L(lang, "الإعلانات", "Ads")}</h1>
<p class="muted">${L(lang, "الإعدادات دي بتظهر في «جهّز إعلان» لكل البروكرز في الشركة.", "These settings shape Prepare ad for every broker in the agency.")}</p>
${tabsNav(lang, tab)}${body}` }, status);
  const savedNote = (req, lang) => (req.query.saved === "1" ? html`<p class="card ok" role="status">✅ ${L(lang, "اتحفظ.", "Saved.")}</p>` : "");
  const errorNote = (lang, error) => (error ? html`<p class="card notice bad" role="alert">❌ ${ERRORS[error] ? pick(ERRORS[error], lang) : error}</p>` : "");

  // ---- Compounds tab -------------------------------------------------------------------------------------------------------
  async function compoundsTab(req, res, lang) {
    const q = String(req.query.q || "").slice(0, 80);
    const r = await CompoundAds.agencyList(pool, req.session.broker.agency_id, { q, filter: String(req.query.filter || "ours"), page: req.query.page });
    const link = (over) => `${BASE}?${new URLSearchParams({ tab: "compounds", q, filter: r.filter, page: String(r.page), ...over })}`;
    const chip = (c) =>
      c.own && c.updated ? html`<span class="chip small warn" data-status="updated">${L(lang, "WehdatHub حدّث الوصف", "WehdatHub updated")}</span>`
        : c.own ? html`<span class="chip small" data-status="ours">${L(lang, "نسختنا", "Ours")}</span>`
          : c.ad_ready ? html`<span class="chip small" data-status="library">WehdatHub</span>`
            : html`<span class="chip small bad" data-status="missing">${L(lang, "مفيش وصف", "Missing")}</span>`;
    return shell(req, res, lang, "compounds", html`
<form method="get" action="${BASE}" class="row" role="search">
  <input type="hidden" name="tab" value="compounds">
  <input type="search" name="q" value="${q}" maxlength="80" placeholder="${L(lang, "اسم الكمبوند (عربي أو إنجليزي)", "Compound name (Arabic or English)")}" aria-label="${L(lang, "بحث", "Search")}">
  <select name="filter" aria-label="${L(lang, "عرض", "Show")}">${CompoundAds.AGENCY_FILTERS.map((f) => html`<option value="${f}"${f === r.filter ? raw(" selected") : ""}>${pick(FILTER_NAMES[f], lang)}</option>`)}</select>
  <button type="submit" class="secondary small">${L(lang, "اعرض", "Show")}</button>
</form>
<p class="muted small">${L(lang, `${r.total} كمبوند`, `${r.total} compounds`)}</p>
${r.items.length ? html`<ul class="stack" data-agency-compounds>${r.items.map((c) => html`<li class="card row"><a href="${BASE}/compounds/${c.place_id}"><strong>${placeName(c, lang)}</strong></a>
  <span class="muted small">${lang === "en" ? c.district_en || "" : c.district_ar || ""}</span>
  ${c.units ? html`<span class="muted small">${L(lang, `${c.units} وحدة`, `${c.units} units`)}</span>` : ""} ${chip(c)}</li>`)}</ul>`
    : html`<p class="muted">${r.filter === "ours" && !q ? L(lang, "مفيش وحدات مربوطة بكمبوند لسه. دوّر على أي كمبوند من «الكل».", "No units linked to a compound yet. Search any compound under All.") : L(lang, "مفيش نتايج.", "Nothing found.")}</p>`}
${r.pages > 1 ? html`<nav class="row" aria-label="${L(lang, "صفحات", "Pages")}">${r.page > 1 ? html`<a href="${link({ page: String(r.page - 1) })}">${L(lang, "السابقة", "Previous")}</a>` : ""}<span class="muted">${r.page} / ${r.pages}</span>${r.page < r.pages ? html`<a href="${link({ page: String(r.page + 1) })}">${L(lang, "التالية", "Next")}</a>` : ""}</nav>` : ""}`);
  }

  // ---- Ad style tab --------------------------------------------------------------------------------------------------------
  async function styleTab(req, res, lang, mode, { input = null, error = null } = {}, status = 200) {
    const agency = await agencyOf(req.session.broker.agency_id);
    const s = input || agency.ad_settings || {};
    const blocks = AdSettings.blocksOf(s);
    const edit = mode === "edit";
    const textNames = names(STYLE_TEXTS, lang);
    const saved = req.query.saved === "1";
    const warnings = {};
    if (saved) {
      for (const f of Object.keys(AdSettings.TEXTS)) {
        const w = Warnings.scan(s[f], { mode: "ad", allowedPhones: [agency.phone].filter(Boolean) });
        if (w.length) warnings[f] = w;
      }
    }
    const field = (f) => html`<label class="stack">${textNames[f]} <span class="muted small">(${AdSettings.TEXTS[f]})</span>${AdSettings.TEXTS[f] > 150
      ? html`<textarea name="${f}" rows="${AdSettings.TEXTS[f] > 300 ? 5 : 2}" maxlength="${AdSettings.TEXTS[f]}" dir="${f.endsWith("_ar") ? "rtl" : "ltr"}"${edit ? "" : raw(" readonly")}>${s[f] || ""}</textarea>`
      : html`<input name="${f}" maxlength="${AdSettings.TEXTS[f]}" dir="${f.endsWith("_ar") ? "rtl" : "ltr"}" value="${s[f] || ""}"${edit ? "" : raw(" readonly")}>`}</label>`;
    return shell(req, res, lang, "style", html`
${errorNote(lang, error)}${saved && !Object.keys(warnings).length ? savedNote(req, lang) : ""}
${Object.keys(warnings).length ? warningsBox(lang, warnings, s, textNames) : ""}
<form method="post" action="${BASE}/style" class="stack card" data-ad-style-form>
  <fieldset class="stack"><legend>${L(lang, "أجزاء الإعلان وترتيبها", "Ad parts and their order")}</legend>
  <p class="muted small">${L(lang, "الجزء اللي مفيهوش بيانات بيختفي لوحده. الرقم الأصغر يطلع الأول.", "A part with no data is left out on its own. The smaller number comes first.")}</p>
  ${blocks.map((b, i) => html`<div class="row" data-block="${b.key}"><label><input type="checkbox" name="on_${b.key}" value="1"${b.on ? raw(" checked") : ""}${!edit || AdSettings.FIXED_BLOCKS.includes(b.key) ? raw(" disabled") : ""}> ${pick(BLOCK_NAMES[b.key], lang)}</label>
    <input type="number" name="pos_${b.key}" value="${i + 1}" min="1" max="20" class="narrow" aria-label="${L(lang, `ترتيب ${pick(BLOCK_NAMES[b.key], "ar")}`, `Order of ${pick(BLOCK_NAMES[b.key], "en")}`)}"${edit ? "" : raw(" readonly")}></div>`)}
  </fieldset>
  ${field("intro_ar")}${field("intro_en")}${field("outro_ar")}${field("outro_en")}${field("bio_ar")}${field("bio_en")}${field("about_ar")}${field("about_en")}
  <label class="stack">${L(lang, "هاشتاجات إضافية (مسافة بين كل واحد)", "Extra hashtags (space between each)")}<input name="hashtags" maxlength="1200" dir="auto" value="${(s.hashtags || []).join(" ")}"${edit ? "" : raw(" readonly")}></label>
  ${edit ? html`<button type="submit">${L(lang, "احفظ", "Save")}</button>` : html`<p class="muted" data-read-only>${L(lang, "المدير أو صاحب الشركة بس يقدر يغيّر.", "Only a manager or the agency owner can change this.")}</p>`}
</form>`, status);
  }

  // ---- Logo tab ------------------------------------------------------------------------------------------------------------
  async function logoTab(req, res, lang, mode) {
    const agency = await agencyOf(req.session.broker.agency_id);
    const st = Watermark.logoStyle(agency.ad_settings || {});
    const edit = mode === "edit";
    const pct = Math.round(st.opacity * 100);
    const radios = (name, values, labels, current) =>
      html`<fieldset class="row"><legend class="muted small">${name === "position" ? L(lang, "المكان", "Position") : L(lang, "الحجم", "Size")}</legend>${values.map((v) => html`<label class="chip"><input type="radio" name="${name}" value="${v}"${v === current ? raw(" checked") : ""}${edit ? "" : raw(" disabled")}> ${pick(labels[v], lang)}</label>`)}</fieldset>`;
    const preview = `${BASE}/logo-preview?${new URLSearchParams({ position: st.position, size: st.size, opacity: String(pct) })}`;
    return shell(req, res, lang, "logo", html`
${savedNote(req, lang)}
${agency.logo_url ? "" : html`<p class="card notice" data-ads-no-logo>${L(lang, "لسه مفيش لوجو للشركة. ضيفه من الإعدادات وبعدها اختار مكانه هنا.", "No agency logo yet. Add it in Settings, then choose its place here.")} <a href="/app/settings#brand">${L(lang, "الإعدادات", "Settings")}</a></p>`}
<form method="post" action="${BASE}/logo" class="stack card" data-ad-logo-form data-preview="${BASE}/logo-preview">
  ${radios("position", Watermark.POSITIONS, POSITION_NAMES, st.position)}
  ${radios("size", Object.keys(Watermark.SIZES), SIZE_NAMES, st.size)}
  <label class="stack">${L(lang, "الشفافية", "Opacity")} <input type="range" name="opacity" min="30" max="100" step="5" value="${pct}"${edit ? "" : raw(" disabled")}></label>
  ${agency.logo_url ? html`<img src="${preview}" alt="${L(lang, "شكل اللوجو على صورة", "The logo on a sample photo")}" data-logo-preview class="preview">` : ""}
  ${edit ? html`<button type="submit">${L(lang, "احفظ", "Save")}</button>` : html`<p class="muted" data-read-only>${L(lang, "المدير أو صاحب الشركة بس يقدر يغيّر.", "Only a manager or the agency owner can change this.")}</p>`}
</form>`);
  }

  web.get("/ads", guarded((req, res, lang, mode) => {
    const tab = TABS.includes(req.query.tab) ? req.query.tab : "compounds";
    if (tab === "style") return styleTab(req, res, lang, mode);
    if (tab === "logo") return logoTab(req, res, lang, mode);
    return compoundsTab(req, res, lang);
  }));

  web.post("/ads/style", guarded(async (req, res, lang, mode) => {
    if (mode !== "edit") return res.status(404).send("Not found");
    const r = await AdSettings.saveStyle(pool, req.session.broker, req.body || {});
    if (r.error === "forbidden") return res.status(404).send("Not found");
    if (r.error) return styleTab(req, res, lang, mode, { input: { ...req.body, blocks: r.style.blocks, hashtags: r.style.hashtags }, error: r.error }, 400);
    return res.redirect(303, `${BASE}?tab=style&saved=1`);
  }));

  web.post("/ads/logo", guarded(async (req, res, lang, mode) => {
    if (mode !== "edit") return res.status(404).send("Not found");
    const r = await AdSettings.saveLogo(pool, req.session.broker, req.body || {});
    if (r.error) return res.status(404).send("Not found");
    return res.redirect(303, `${BASE}?tab=logo&saved=1`);
  }));

  // The logo on a sample photo (the agency's newest unit photo, or a plain grey square) with the chosen corner, size and opacity.
  web.get("/ads/logo-preview", guarded(async (req, res) => {
    const { broker } = req.session;
    const agency = await agencyOf(broker.agency_id);
    const gate = await RateLimit.hit(pool, `adphoto:${broker.id}`, PREVIEW_LIMIT).catch(() => ({ allowed: true }));
    if (!agency.logo_url || !gate.allowed) return res.status(404).send("Not found");
    try {
      const { rows } = await pool.query(`SELECT i.url FROM listing_images i JOIN listings l ON l.id = i.listing_id WHERE i.agency_id = $1 AND l.status = 'active' AND ${Vis.units("l")} ORDER BY l.updated_at DESC, i.position LIMIT 1`, [broker.agency_id]);
      const file = rows[0] ? await Storage.downloadListingImage(rows[0].url).catch(() => null) : null;
      const sharp = require("sharp");
      const photo = file?.buffer || (await sharp({ create: { width: 1080, height: 1080, channels: 3, background: { r: 200, g: 205, b: 210 } } }).jpeg().toBuffer());
      const logo = await Watermark.logoFor(agency.logo_url);
      const out = await Watermark.adPhoto(photo, { logo, fit: "square", settings: { logo: AdSettings.readLogo(req.query) } });
      return res.set({ "Content-Type": "image/jpeg", "Cache-Control": "private, max-age=60", "X-Content-Type-Options": "nosniff" }).send(out.buffer);
    } catch (e) {
      ErrorReports.capture(e, { pool, source: "ads", broker, path: "/app/ads/logo-preview", metadata: { step: "preview" } }).catch(() => {});
      return res.status(404).send("Not found");
    }
  }));

  // ---- One compound --------------------------------------------------------------------------------------------------------
  async function compoundView(req, res, lang, mode, { input = null, error = null } = {}, status = 200) {
    const { broker } = req.session;
    const r = await CompoundAds.resolve(pool, broker.agency_id, req.params.placeId);
    if (!r) return res.status(404).send("Not found");
    const lib = r.library;
    const libReady = lib.in_library && lib.ad_ready;
    const edit = mode === "edit";
    const fieldNames = names(FIELD_NAMES, lang);
    const copy = req.query.copy === "1" && libReady;
    const v = input || (copy ? { ...lib } : r.own) || {};
    const saved = req.query.saved === "1";
    const warnings = saved && r.own ? CompoundAds.warningsFor(r.own) : {};
    const { rows: units } = await pool.query(`SELECT code FROM listings WHERE agency_id = $1 AND place_id = $2 AND status = 'active' AND ${Vis.units()} ORDER BY updated_at DESC NULLS LAST LIMIT 1`, [broker.agency_id, lib.place_id]);
    const area = (f, rows) => html`<label class="stack">${fieldNames[f]} <span class="muted small">(${CompoundAds.MAX[f]})</span><textarea name="${f}" rows="${rows}" maxlength="${CompoundAds.MAX[f]}" dir="${f.endsWith("_ar") ? "rtl" : "ltr"}"${edit ? "" : raw(" readonly")}>${v[f] || ""}</textarea></label>`;
    const readOnly = (t) => html`<dl class="stack">${CompoundAds.FIELDS.filter((f) => t[f]).map((f) => html`<dt class="muted small">${fieldNames[f]}</dt><dd dir="${f.endsWith("_ar") ? "rtl" : "ltr"}">${t[f]}</dd>`)}${t.hashtags?.length ? html`<dt class="muted small">${L(lang, "هاشتاجات", "Hashtags")}</dt><dd dir="auto">${t.hashtags.join(" ")}</dd>` : ""}</dl>`;
    return page(req, res, { title: placeName(lib, lang), nav: "ads", body: html`<h1>📣 ${placeName(lib, lang)}</h1>
<p class="muted">${[lib.name_en, lib.name_ar, lib.developer, lang === "en" ? lib.district_en : lib.district_ar].filter(Boolean).join(" · ")}</p>
${errorNote(lang, error)}${saved && !Object.keys(warnings).length ? savedNote(req, lang) : ""}
${Object.keys(warnings).length ? warningsBox(lang, warnings, r.own, fieldNames) : ""}
${r.libraryUpdated ? html`<p class="card notice" data-library-updated>🔄 ${L(lang, "WehdatHub حدّث وصف الكمبوند ده بعد ما حفظتوا نسختكم. قارن تحت، وخد اللي يعجبك.", "WehdatHub updated this compound's text after you saved yours. Compare below and keep what you like.")}</p>` : ""}
<section class="card stack" data-library-text>
  <h2>${L(lang, "وصف WehdatHub", "WehdatHub version")}</h2>
  ${libReady ? readOnly(lib) : html`<p class="muted">${L(lang, "لسه مفيش وصف من WehdatHub للكمبوند ده.", "No WehdatHub text for this compound yet.")}</p>`}
  ${libReady && edit ? html`<p><a class="btn secondary small" href="${BASE}/compounds/${lib.place_id}?copy=1" data-copy-library>${L(lang, "انسخه لنسختنا", "Copy to ours")}</a></p>` : ""}
</section>
<section class="card stack" data-own-text>
  <h2>${L(lang, "نسختنا", "Our version")}</h2>
  <p class="muted small">${r.own ? L(lang, "إعلاناتنا بتستخدم النسخة دي.", "Our ads use this version.") : libReady ? L(lang, "إعلاناتنا بتستخدم وصف WehdatHub لحد ما نعمل نسختنا.", "Our ads use the WehdatHub text until we write our own.") : L(lang, "مفيش وصف: الإعلان هيكتب اسم الكمبوند والمطور والمنطقة بس.", "No text: the ad shows only the compound, developer and area.")}</p>
  ${edit ? html`<form method="post" action="${BASE}/compounds/${lib.place_id}" class="stack" data-own-form>
    ${area("short_ar", 3)}${area("short_en", 3)}${area("long_ar", 6)}${area("long_en", 6)}
    <label class="stack">${L(lang, "هاشتاجات (مسافة بين كل واحد)", "Hashtags (space between each)")}<input name="hashtags" maxlength="1200" dir="auto" value="${(v.hashtags || []).join(" ")}"></label>
    <p class="muted small">${L(lang, "نسختكم بتوصل لـ WehdatHub للمراجعة، وممكن تتضاف للمكتبة من غير اسم الشركة.", "Your version reaches WehdatHub for review and may be added to the library without your agency's name.")}</p>
    <button type="submit">${L(lang, "احفظ نسختنا", "Save our version")}</button>
  </form>
  ${r.own ? html`<form method="post" action="${BASE}/compounds/${lib.place_id}/reset" data-confirm="${L(lang, "نرجع لوصف WehdatHub ونمسح نسختنا؟", "Go back to the WehdatHub text and delete our version?")}"><button type="submit" class="link" data-reset-own>${L(lang, "ارجع لوصف WehdatHub", "Back to the WehdatHub version")}</button></form>` : ""}`
    : r.own ? readOnly(r.own) : ""}
</section>
${units.length ? html`<p><a class="btn secondary small" href="/app/units/${encodeURIComponent(units[0].code)}/ad" data-try-ad>👀 ${L(lang, `شوفه في إعلان ${units[0].code}`, `See it in the ad for ${units[0].code}`)}</a></p>` : ""}
<p><a class="btn secondary small" href="${BASE}?tab=compounds">${L(lang, "رجوع للكمبوندات", "Back to compounds")}</a></p>` }, status);
  }

  web.get("/ads/compounds/:placeId", guarded((req, res, lang, mode) => compoundView(req, res, lang, mode)));

  web.post("/ads/compounds/:placeId", guarded(async (req, res, lang, mode) => {
    if (mode !== "edit") return res.status(404).send("Not found");
    const r = await CompoundAds.saveAgency(pool, req.session.broker, req.params.placeId, req.body || {});
    if (r.error === "not_found" || r.error === "forbidden") return res.status(404).send("Not found");
    if (r.error) return compoundView(req, res, lang, mode, { input: { ...req.body, hashtags: CompoundAds.parseHashtags(req.body?.hashtags) }, error: r.error }, 400);
    return res.redirect(303, `${BASE}/compounds/${req.params.placeId}?saved=1`);
  }));

  web.post("/ads/compounds/:placeId/reset", guarded(async (req, res, lang, mode) => {
    if (mode !== "edit" || !/^[0-9a-f-]{36}$/i.test(req.params.placeId)) return res.status(404).send("Not found");
    await CompoundAds.resetAgency(pool, req.session.broker, req.params.placeId);
    return res.redirect(303, `${BASE}/compounds/${req.params.placeId}`);
  }));
}

module.exports = { register };
