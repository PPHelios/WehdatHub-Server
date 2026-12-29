// web/routes/adsPage.js — The agency's Ads page (/app/ads, docs/plans/ad-studio.md §2.2): three tabs.
//   Logo — corner, size and opacity of the logo on ad photos, with a sample photo of our own units.
//   Ad style — which blocks the ad has and in what order, an intro, a closing line, a one-line bio and extra hashtags.
//   Compounds — the compounds of our units: the WehdatHub description, our own version (edit, copy, back to WehdatHub's).
// The agency's owner and managers only (owner, 2026-11-28: not team leads); everyone else gets the ordinary 404. Prepare ad uses all of it.
"use strict";

const Kit = require("../views/kit");

const Authz = require("../../lib/authz");
const Storage = require("../../lib/supabase");
const Watermark = require("../../lib/watermark");
const CompoundAds = require("../../services/compoundAds");
const AdSettings = require("../../services/adSettings");
const AdPrepare = require("../../services/adPrepare");
const { warningsBox } = require("../views/adWarnings");
const { html, raw } = require("../html");
const { icon } = require("../icons");
const { field: filterField, tabBar } = require("../views/ui");
const { guidedEmpty } = require("../views/empty");
const { L } = require("../../lib/copy");

const langOf = (req) => (req.session.broker.preferred_lang === "en" ? "en" : "ar");
const BASE = "/app/ads";
// Where the logo tab may send the user back to: one unit's Prepare ad page, nothing else.
const AD_PAGE = /^\/app\/units\/[\w%.~-]+\/ad$/;
const backOf = (value) => (AD_PAGE.test(String(value || "")) ? String(value) : "");
const TABS = ["compounds", "style", "logo"];
const TAB_NAMES = { compounds: ["الكمبوندات", "Compounds"], style: ["شكل الإعلان", "Ad style"], logo: ["اللوجو على الصور", "Logo on photos"] };
const soloMode = (req) => req.session.broker?.workspace?.mode === "solo";
const soloPair = (pair, solo, soloAlt) => (solo && soloAlt ? soloAlt : pair);
const BLOCK_NAMES = {
  hook: ["جملة الجذب", "Hook"], intro: ["المقدمة", "Intro"], unit: ["بيانات الوحدة", "Unit facts"], price: ["السعر والدفع", "Price and payment"],
  compound: ["وصف الكمبوند", "Compound description"], summary: ["ملخص الوحدة", "Unit summary"], agency: ["سطر الشركة", "Agency line"],
  code: ["كود الوحدة", "Unit code"], contact: ["رقم التواصل", "Contact number"], outro: ["الخاتمة", "Closing line"]
};
const SOLO_BLOCK_NAMES = { agency: ["سطرك", "Your line"] };
const POSITION_NAMES = { tl: ["فوق شمال", "Top left"], tr: ["فوق يمين", "Top right"], bl: ["تحت شمال", "Bottom left"], br: ["تحت يمين", "Bottom right"], center: ["في النص", "Centre"] };
const SIZE_NAMES = { s: ["صغير", "Small"], m: ["وسط", "Medium"], l: ["كبير", "Large"] };
const FILTER_NAMES = { ours: ["فيها وحدات لينا", "Our units"], custom: ["نسختنا", "Customized"], missing: ["مفيش وصف", "No description"], all: ["الكل", "All"] };
const STYLE_TEXTS = { intro_ar: ["مقدمة (عربي)", "Intro (Arabic)"], intro_en: ["مقدمة (إنجليزي)", "Intro (English)"], outro_ar: ["خاتمة (عربي)", "Closing line (Arabic)"], outro_en: ["خاتمة (إنجليزي)", "Closing line (English)"], bio_ar: ["سطر عن الشركة (عربي)", "Agency bio (Arabic)"], bio_en: ["سطر عن الشركة (إنجليزي)", "Agency bio (English)"], about_ar: ["«عن الشركة» لدوبيزل والبوابات (عربي)", "About us for Dubizzle and portals (Arabic)"], about_en: ["«عن الشركة» لدوبيزل والبوابات (إنجليزي)", "About us for Dubizzle and portals (English)"] };
const SOLO_STYLE_TEXTS = { bio_ar: ["سطر عنك (عربي)", "Your bio (Arabic)"], bio_en: ["سطر عنك (إنجليزي)", "Your bio (English)"], about_ar: ["«عنّي» لدوبيزل والبوابات (عربي)", "About me for Dubizzle and portals (Arabic)"], about_en: ["«عنّي» لدوبيزل والبوابات (إنجليزي)", "About me for Dubizzle and portals (English)"] };
const FIELD_NAMES = { short_ar: ["وصف قصير (عربي)", "Short (Arabic)"], short_en: ["وصف قصير (إنجليزي)", "Short (English)"], long_ar: ["وصف كامل (عربي)", "Long (Arabic)"], long_en: ["وصف كامل (إنجليزي)", "Long (English)"] };
const ERRORS = { too_long: ["فيه نص أطول من المسموح.", "A text is longer than allowed."], empty: ["اكتب وصف واحد على الأقل.", "Write at least one description."] };
const pick = (pair, lang) => (lang === "en" ? pair[1] : pair[0]);
const names = (map, lang) => Object.fromEntries(Object.entries(map).map(([k, v]) => [k, pick(v, lang)]));
const placeName = (c, lang) => (lang === "en" ? c.name_en || c.name_ar : c.name_ar || c.name_en) || "—";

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
    tabBar(L(lang, "أقسام الإعلانات", "Ads sections"), TABS.map((t) => [`${BASE}?tab=${t}`, html`${icon({ compounds: "building", style: "edit", logo: "photos" }[t], 17)} ${pick(TAB_NAMES[t], lang)}`, t === current]));
  const shell = (req, res, lang, tab, body, status = 200) => {
    const solo = soloMode(req);
    return page(req, res, { title: L(lang, "الإعلانات", "Ads"), nav: "ads", body: html`<div class="ads-workspace"><header class="workspace-list-header">${Kit.pageHeading({ title: L(lang, "الإعلانات", "Ads"), description: solo ? L(lang, "الإعدادات دي بتظهر في «جهّز إعلان» لكل إعلاناتك.", "Manage the descriptions, ad text and photo branding used in Prepare ad.") : L(lang, "الإعدادات دي بتظهر في «جهّز إعلان» لكل البروكرز في الشركة.", "Manage the descriptions, ad text and photo branding your team uses in Prepare ad.") })}</header>${tabsNav(lang, tab)}${body}</div>` }, status);
  };
  const savedNote = (req, lang) => (req.query.saved === "1" ? Kit.notice({ tone: "ok", text: L(lang, "اتحفظ.", "Saved.") }) : "");
  const errorNote = (lang, error) => (error ? Kit.notice({ tone: "bad", text: ERRORS[error] ? pick(ERRORS[error], lang) : require("../../lib/errorText").ofOrGeneric(error, lang) }) : "");

  // ---- Compounds tab -------------------------------------------------------------------------------------------------------
  async function compoundsTab(req, res, lang) {
    const q = String(req.query.q || "").slice(0, 80);
    const r = await CompoundAds.agencyList(pool, req.session.broker.agency_id, { q, filter: String(req.query.filter || "ours"), page: req.query.page });
    const link = (over) => `${BASE}?${new URLSearchParams({ tab: "compounds", q, filter: r.filter, page: String(r.page), ...over })}`;
    const chip = (c) =>
      c.own && c.updated ? Kit.tag({ text: L(lang, "وحدات هب حدّث الوصف", "Wehdat Hub updated"), tone: "warn", data: { status: "updated" } })
        : c.own ? Kit.tag({ text: L(lang, "نسختنا", "Ours"), data: { status: "ours" } })
          : c.ad_ready ? Kit.tag({ text: L(lang, "وحدات هب", "Wehdat Hub"), data: { status: "library" } })
            : Kit.tag({ text: L(lang, "مفيش وصف", "Missing"), tone: "bad", data: { status: "missing" } });
    return shell(req, res, lang, "compounds", html`
<form method="get" action="${BASE}" class="ui-filter ui-card" role="search">
  <input type="hidden" name="tab" value="compounds">
  ${filterField(L(lang, "بحث عن كمبوند", "Find a compound"), html`<input type="search" name="q" value="${q}" maxlength="80" placeholder="${L(lang, "اسم الكمبوند (عربي أو إنجليزي)", "Compound name (Arabic or English)")}">`)}
  ${filterField(L(lang, "عرض", "Show"), html`<select name="filter">${CompoundAds.AGENCY_FILTERS.map((f) => html`<option value="${f}"${f === r.filter ? raw(" selected") : ""}>${pick(FILTER_NAMES[f], lang)}</option>`)}</select>`)}
  ${Kit.button({ type: "submit", icon: "search", label: L(lang, "بحث", "Search") })}
</form>
${r.items.length ? html`<div class="ads-heading"><h2>${L(lang, "وصف الكمبوندات", "Compound descriptions")}</h2><span>${r.total}</span></div>
<ul data-agency-compounds>${r.items.map((c) => {
  const district = lang === "en" ? c.district_en || c.district_ar : c.district_ar || c.district_en;
  return html`<li><a class="ui-card" href="${BASE}/compounds/${c.place_id}">
    <span class="ads-symbol">${icon("building", 21)}</span>
    <span><strong>${placeName(c, lang)}</strong>${district ? html`<span class="ui-card-sub">${district}</span>` : ""}</span>
    <span class="ads-arrow">${icon("back", 16)}</span>
    <span class="ads-meta">${chip(c)}<span>${icon("units", 15)} ${L(lang, `${c.units} وحدة`, c.units === 1 ? "1 unit" : `${c.units} units`)}</span></span>
  </a></li>`;
})}</ul>`
    : guidedEmpty({
      symbol: "building",
      title: r.filter === "ours" && !q ? L(lang, "مفيش وحدات مربوطة بكمبوند لسه", "No units linked to a compound yet") : L(lang, "مفيش نتايج", "No matching compounds"),
      text: L(lang, "دوّر باسم الكمبوند بالعربي أو الإنجليزي في كل الكمبوندات.", "Search all compounds by their Arabic or English name."),
      href: link({ page: "1", filter: "all", q: "" }), label: L(lang, "كل الكمبوندات", "Browse all compounds")
    })}
${Kit.pager({ page: r.page, pages: r.pages, lang, link: (n) => link({ page: String(n) }) })}`);
  }

  // ---- Ad style tab --------------------------------------------------------------------------------------------------------
  async function styleTab(req, res, lang, mode, { input = null, error = null } = {}, status = 200) {
    const solo = soloMode(req);
    const agency = await agencyOf(req.session.broker.agency_id);
    const s = input || agency.ad_settings || {};
    const blocks = AdSettings.blocksOf(s);
    const edit = mode === "edit";
    const textNames = names(Object.fromEntries(Object.entries(STYLE_TEXTS).map(([k, v]) => [k, soloPair(v, solo, SOLO_STYLE_TEXTS[k])])), lang);
    const blockLabel = (key, l) => pick(soloPair(BLOCK_NAMES[key], solo, SOLO_BLOCK_NAMES[key]), l);
    const saved = req.query.saved === "1";
    const warnings = saved ? AdPrepare.styleWarnings(s, agency) : {};
    const field = (f) => html`<label class="stack"><span>${textNames[f]} <span class="muted ui-small">(${AdSettings.TEXTS[f]})</span></span>${AdSettings.TEXTS[f] > 150
      ? html`<textarea name="${f}" rows="${AdSettings.TEXTS[f] > 300 ? 5 : 2}" maxlength="${AdSettings.TEXTS[f]}" dir="${f.endsWith("_ar") ? "rtl" : "ltr"}"${edit ? "" : raw(" readonly")}>${s[f] || ""}</textarea>`
      : html`<input name="${f}" maxlength="${AdSettings.TEXTS[f]}" dir="${f.endsWith("_ar") ? "rtl" : "ltr"}" value="${s[f] || ""}"${edit ? "" : raw(" readonly")}>`}</label>`;
    return shell(req, res, lang, "style", html`
${errorNote(lang, error)}${saved && !Object.keys(warnings).length ? savedNote(req, lang) : ""}
${Object.keys(warnings).length ? warningsBox(lang, warnings, s, textNames) : ""}
<form method="post" action="${BASE}/style" class="ads-panels" data-post-style-form>
  <section class="ui-card">
    <h2>${icon("board", 18)} ${L(lang, "أجزاء الإعلان وترتيبها", "Ad parts and their order")}</h2>
    <p class="ui-card-sub">${L(lang, "الرقم الأصغر يظهر الأول. الأجزاء الفاضية بتختفي تلقائيًا.", "Lower numbers appear first. Empty sections are skipped.")}</p>
    ${blocks.map((b, i) => html`<div data-block="${b.key}">
    <input type="number" name="pos_${b.key}" value="${i + 1}" min="1" max="20" class="narrow" aria-label="${L(lang, `ترتيب ${blockLabel(b.key, "ar")}`, `Order of ${blockLabel(b.key, "en")}`)}"${edit ? "" : raw(" readonly")}><label>${blockLabel(b.key, lang)}<input type="checkbox" name="on_${b.key}" value="1"${b.on ? raw(" checked") : ""}${!edit || AdSettings.FIXED_BLOCKS.includes(b.key) ? raw(" disabled") : ""}></label>
    </div>`)}
  </section>
  <section class="ui-card ads-copy">
    <h2>${icon("clipboard", 18)} ${L(lang, "نص الإعلان", "Ad copy")}</h2>
    ${field("intro_ar")}${field("intro_en")}${field("outro_ar")}${field("outro_en")}${field("bio_ar")}${field("bio_en")}${field("about_ar")}${field("about_en")}
  <label class="stack">${L(lang, "هاشتاجات إضافية (مسافة بين كل واحد)", "Extra hashtags (space between each)")}<input name="hashtags" maxlength="1200" dir="auto" value="${(s.hashtags || []).join(" ")}"${edit ? "" : raw(" readonly")}></label>
  </section>
  ${edit ? Kit.button({ type: "submit", icon: "check", label: L(lang, "احفظ التغييرات", "Save changes") }) : html`<p class="muted" data-read-only>${L(lang, "المدير أو صاحب الشركة بس يقدر يغيّر.", "Only a manager or the agency owner can change this.")}</p>`}
</form>`, status);
  }

  // ---- Logo tab ------------------------------------------------------------------------------------------------------------
  async function logoTab(req, res, lang, mode) {
    const solo = soloMode(req);
    const agency = await agencyOf(req.session.broker.agency_id);
    const st = Watermark.logoStyle(agency.ad_settings || {});
    const edit = mode === "edit";
    const pct = Math.round(st.opacity * 100);
    const radios = (name, values, labels, current) =>
      html`<fieldset class="ads-options"><legend>${name === "position" ? L(lang, "المكان", "Position") : L(lang, "الحجم", "Size")}</legend>
        <div>${values.map((v) => html`<label>
          <input type="radio" name="${name}" value="${v}"${v === current ? raw(" checked") : ""}${edit ? "" : raw(" disabled")}>
          <span aria-hidden="true" class="ads-mark" data-mark="${v}"></span>${pick(labels[v], lang)}
        </label>`)}</div>
      </fieldset>`;
    const version = Watermark.logoVersion(agency.logo_url, agency.ad_settings || {});
    const preview = `${BASE}/logo-preview?${new URLSearchParams({ position: st.position, size: st.size, opacity: String(pct), v: version })}`;
    const owner = Authz.isAgencyOwner(req.session.broker);
    const back = backOf(req.query.back);
    const notice = { saved: ["اللوجو اتحفظ.", "Logo saved."], bad: ["الصورة مش مفهومة. حمل PNG أو JPG أو WebP أقل من 2 ميجا.", "Unreadable image. Upload a PNG, JPG or WebP under 2 MB."], failed: ["الرفع فشل، جرب تاني.", "The upload failed; try again."] }[req.query.logo];
    return shell(req, res, lang, "logo", html`
${savedNote(req, lang)}
${notice ? Kit.notice({ tone: "auto", text: L(lang, ...notice), data: { "logo-notice": req.query.logo } }) : ""}
${back ? html`<p>${Kit.button({ href: back, variant: "quiet", size: "sm", icon: "back", label: L(lang, "رجوع للإعلان", "Back to the ad"), data: { "back-to-ad": "" } })}</p>` : ""}
${owner ? html`<section class="ui-card stack" data-logo-upload>
  <h2>${solo ? L(lang, "اللوجو", "Logo") : L(lang, "لوجو الشركة", "Agency logo")}</h2>
  ${agency.logo_url ? html`<img class="logo" src="${Storage.photoUrl(agency.logo_url)}" alt="">` : ""}
  <form method="post" action="/app/settings/logo" enctype="multipart/form-data" class="row">
    <input type="hidden" name="from" value="ads"><input type="hidden" name="back" value="${back}">
    <input type="file" name="logo" accept="image/png,image/jpeg,image/webp" aria-label="${solo ? L(lang, "اللوجو", "Logo") : L(lang, "لوجو الشركة", "Agency logo")}" required>
    ${Kit.button({ type: "submit", variant: "quiet", label: agency.logo_url ? L(lang, "غيّر اللوجو", "Change the logo") : L(lang, "رفع اللوجو", "Upload logo") })}
  </form>
</section>` : ""}
<form method="post" action="${BASE}/logo" class="ads-panels" data-post-logo-form data-preview="${BASE}/logo-preview">
  <input type="hidden" name="back" value="${back}">
  <section class="ui-card stack">
    <h2>${icon("settings", 18)} ${L(lang, "إعدادات اللوجو", "Logo settings")}</h2>
    ${radios("position", Watermark.POSITIONS, POSITION_NAMES, st.position)}
    ${radios("size", Object.keys(Watermark.SIZES), SIZE_NAMES, st.size)}
    <label class="ads-opacity">${L(lang, "الشفافية", "Opacity")}
      <span dir="ltr">30% <input type="range" name="opacity" min="30" max="100" step="5" value="${pct}"${edit ? "" : raw(" disabled")}> 100%</span>
    </label>
  </section>
  <section class="ui-card ads-preview">
    <h2>${icon("card", 18)} ${L(lang, "معاينة الصورة", "Photo preview")}</h2>
    ${agency.logo_url ? html`<img src="${preview}" alt="${L(lang, "شكل اللوجو على صورة", "The logo on a sample photo")}" data-logo-preview class="preview">`
      : html`<div data-posts-no-logo>
        <span class="ads-symbol">${icon("building", 24)}</span>
        <strong>${solo ? L(lang, "لسه مفيش لوجو", "No logo yet") : L(lang, "لسه مفيش لوجو للشركة", "No agency logo yet")}</strong>
        <p class="ui-card-sub">${owner ? L(lang, "ارفع اللوجو فوق عشان تشوف شكله على صور الوحدات.", "Upload your logo above to preview it on property photos.") : L(lang, "صاحب الشركة بس يقدر يرفع اللوجو. اطلب منه يضيفه.", "Only the agency owner can upload the logo. Ask them to add it.")}</p>
      </div>`}
  </section>
  ${edit ? Kit.button({ type: "submit", icon: "check", label: L(lang, "احفظ التغييرات", "Save changes") }) : html`<p class="muted" data-read-only>${L(lang, "المدير أو صاحب الشركة بس يقدر يغيّر.", "Only a manager or the agency owner can change this.")}</p>`}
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
    const back = backOf(req.body?.back);
    return res.redirect(303, `${BASE}?tab=logo&saved=1${back ? `&back=${encodeURIComponent(back)}` : ""}`);
  }));

  // The logo on a sample photo (the agency's newest unit photo, or a plain grey square) with the chosen corner, size and opacity.
  web.get("/ads/logo-preview", guarded(async (req, res) => {
    const out = await AdPrepare.logoPreview(pool, req.session.broker, req.query, { path: "/app/ads/logo-preview" });
    if (!out) return res.status(404).send("Not found");
    return res.set({ "Content-Type": "image/jpeg", "Cache-Control": "private, no-cache", "X-Content-Type-Options": "nosniff" }).send(out);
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
    const sample = await AdPrepare.sampleUnit(pool, broker.agency_id, lib.place_id);
    const area = (f, rows) => html`<label class="stack">${fieldNames[f]} <span class="muted ui-small">(${CompoundAds.MAX[f]})</span><textarea name="${f}" rows="${rows}" maxlength="${CompoundAds.MAX[f]}" dir="${f.endsWith("_ar") ? "rtl" : "ltr"}"${edit ? "" : raw(" readonly")}>${v[f] || ""}</textarea></label>`;
    const readOnly = (t) => html`<dl class="stack">${CompoundAds.FIELDS.filter((f) => t[f]).map((f) => html`<dt class="muted ui-small">${fieldNames[f]}</dt><dd dir="${f.endsWith("_ar") ? "rtl" : "ltr"}">${t[f]}</dd>`)}${t.hashtags?.length ? html`<dt class="muted ui-small">${L(lang, "هاشتاجات", "Hashtags")}</dt><dd dir="auto">${t.hashtags.join(" ")}</dd>` : ""}</dl>`;
    return page(req, res, { title: placeName(lib, lang), nav: "ads", body: html`<div class="ads-workspace"><header class="workspace-list-header">${Kit.pageHeading({ title: placeName(lib, lang), description: [lib.name_en, lib.name_ar, lib.developer, lang === "en" ? lib.district_en : lib.district_ar].filter(Boolean).join(" · ") })}</header>
${errorNote(lang, error)}${saved && !Object.keys(warnings).length ? savedNote(req, lang) : ""}
${Object.keys(warnings).length ? warningsBox(lang, warnings, r.own, fieldNames) : ""}
${r.libraryUpdated ? Kit.notice({ tone: "info", text: L(lang, "وحدات هب حدّث وصف الكمبوند ده بعد ما حفظتوا نسختكم. قارن تحت، وخد اللي يعجبك.", "Wehdat Hub updated this compound's text after you saved yours. Compare below and keep what you like."), data: { "library-updated": "" } }) : ""}
<section class="ui-card stack" data-library-text>
  <h2>${L(lang, "وصف وحدات هب", "Wehdat Hub version")}</h2>
  ${libReady ? readOnly(lib) : html`<p class="muted">${L(lang, "لسه مفيش وصف من وحدات هب للكمبوند ده.", "No Wehdat Hub text for this compound yet.")}</p>`}
  ${libReady && edit ? html`<p>${Kit.button({ href: `${BASE}/compounds/${lib.place_id}?copy=1`, variant: "quiet", size: "sm", label: L(lang, "انسخه لنسختنا", "Copy to ours"), data: { "copy-library": "" } })}</p>` : ""}
</section>
<section class="ui-card stack" data-own-text>
  <h2>${L(lang, "نسختنا", "Our version")}</h2>
  <p class="muted ui-small">${r.own ? L(lang, "إعلاناتنا بتستخدم النسخة دي.", "Our ads use this version.") : libReady ? L(lang, "إعلاناتنا بتستخدم وصف وحدات هب لحد ما نعمل نسختنا.", "Our ads use the Wehdat Hub text until we write our own.") : L(lang, "مفيش وصف: الإعلان هيكتب اسم الكمبوند والمطور والمنطقة بس.", "No text: the ad shows only the compound, developer and area.")}</p>
  ${edit ? html`<form method="post" action="${BASE}/compounds/${lib.place_id}" class="stack" data-own-form>
    ${area("short_ar", 3)}${area("short_en", 3)}${area("long_ar", 6)}${area("long_en", 6)}
    <label class="stack">${L(lang, "هاشتاجات (مسافة بين كل واحد)", "Hashtags (space between each)")}<input name="hashtags" maxlength="1200" dir="auto" value="${(v.hashtags || []).join(" ")}"></label>
    <p class="muted ui-small">${L(lang, "نسختكم بتوصل لوحدات هب للمراجعة، وممكن تتضاف للمكتبة من غير اسم الشركة.", "Your version reaches Wehdat Hub for review and may be added to the library without your agency's name.")}</p>
    ${Kit.button({ type: "submit", label: L(lang, "احفظ نسختنا", "Save our version") })}
  </form>
  ${r.own ? html`<form method="post" action="${BASE}/compounds/${lib.place_id}/reset" data-confirm="${L(lang, "نرجع لوصف وحدات هب ونمسح نسختنا؟", "Go back to the Wehdat Hub text and delete our version?")}">${Kit.button({ label: L(lang, "ارجع لوصف وحدات هب", "Back to the Wehdat Hub version"), variant: "quiet", size: "sm", data: { "reset-own": true } })}</form>` : ""}`
    : r.own ? readOnly(r.own) : ""}
</section>
${sample ? html`<p>${Kit.button({ href: `/app/units/${encodeURIComponent(sample)}/ad`, variant: "quiet", size: "sm", icon: "send", label: L(lang, `شوفه في إعلان ${sample}`, `See it in the ad for ${sample}`), data: { "try-ad": "" } })}</p>` : ""}
<p>${Kit.button({ href: `${BASE}?tab=compounds`, label: L(lang, "رجوع للكمبوندات", "Back to compounds"), variant: "quiet", size: "sm" })}</p></div>` }, status);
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

module.exports = { register, backOf };
