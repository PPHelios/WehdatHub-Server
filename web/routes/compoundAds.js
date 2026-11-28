// web/routes/compoundAds.js — The WehdatHub compound ad library for the platform owner (/app/owner/compound-ads): search the
// compounds, edit the short and long descriptions (Arabic and English) and hashtags, mark a compound ready for ads.
// Saving bumps the version (agencies with their own copy see "WehdatHub updated"). Warnings show after save; they never block.
// Owner only: anyone else gets the ordinary 404. Plan: docs/plans/ad-studio.md.
"use strict";

const Dash = require("../../services/dashboards");
const Ads = require("../../services/compoundAds");
const { warningsBox } = require("../views/adWarnings");
const { html, raw } = require("../html");
const { L } = require("../../lib/copy");

const langOf = (req) => (req.session.broker.preferred_lang === "en" ? "en" : "ar");
const BASE = "/app/owner/compound-ads";
const NAMES = (lang) => ({
  short_ar: L(lang, "وصف قصير (عربي)", "Short (Arabic)"),
  short_en: L(lang, "وصف قصير (إنجليزي)", "Short (English)"),
  long_ar: L(lang, "وصف كامل (عربي)", "Long (Arabic)"),
  long_en: L(lang, "وصف كامل (إنجليزي)", "Long (English)")
});
const FILTER_NAMES = (lang) => ({ all: L(lang, "الكل", "All"), ready: L(lang, "جاهز للإعلانات", "Ready for ads"), held: L(lang, "مستني وصف", "Needs text"), pending: L(lang, "نسخ المكاتب للمراجعة", "Agency versions to review") });
const ERRORS = (lang) => ({ too_long: L(lang, "فيه وصف أطول من المسموح.", "A description is longer than allowed."), not_found: L(lang, "مالقيناش الكمبوند ده.", "That compound was not found.") });

const name = (c, lang) => (lang === "en" ? c.name_en || c.name_ar : c.name_ar || c.name_en) || "—";

function register(web, { pool, page }) {
  const ownerOnly = (fn) => async (req, res, next) => {
    try {
      if (!Dash.isOwner(req.session.broker)) return res.status(404).send("Not found");
      return await fn(req, res, langOf(req));
    } catch (e) {
      return next(e);
    }
  };

  web.get("/owner/compound-ads", ownerOnly(async (req, res, lang) => {
    const q = String(req.query.q || "").slice(0, 80);
    const r = await Ads.list(pool, { q, filter: String(req.query.filter || "all"), page: req.query.page });
    const link = (over) => `${BASE}?${new URLSearchParams({ q, filter: r.filter, page: String(r.page), ...over })}`;
    const chip = (c) =>
      !c.in_library ? L(lang, "مفيش وصف", "Missing") : c.ad_ready ? L(lang, "جاهز", "Ready") : L(lang, "مستني وصف", "Needs text");
    return page(req, res, { title: L(lang, "وصف الكمبوندات للإعلانات", "Compound ad texts"), nav: "ownerlibrary", body: html`<h1>📣 ${L(lang, "وصف الكمبوندات للإعلانات", "Compound ad texts")}</h1>
<p class="muted">${L(lang, "الوصف ده بيظهر في إعلانات كل المكاتب (لو جاهز). أي مكتب يقدر يعمل نسخته، وبتوصلك هنا للمراجعة.", "This text goes into every agency's ads (when ready). An agency may keep its own version; it reaches you here for review.")}</p>
<form method="get" action="${BASE}" class="row" role="search">
  <input type="search" name="q" value="${q}" maxlength="80" placeholder="${L(lang, "اسم الكمبوند (عربي أو إنجليزي)", "Compound name (Arabic or English)")}" aria-label="${L(lang, "بحث", "Search")}">
  <select name="filter" aria-label="${L(lang, "عرض", "Show")}">${Ads.FILTERS.map((f) => html`<option value="${f}"${f === r.filter ? raw(" selected") : ""}>${FILTER_NAMES(lang)[f]}</option>`)}</select>
  <button type="submit" class="secondary small">${L(lang, "اعرض", "Show")}</button>
</form>
<p class="muted small">${L(lang, `${r.total} كمبوند`, `${r.total} compounds`)}</p>
${r.items.length ? html`<ul class="stack" data-compound-ads>${r.items.map((c) => html`<li class="card row"><a href="${BASE}/${c.place_id}"><strong>${name(c, lang)}</strong></a>
  <span class="muted small">${lang === "en" ? c.district_en || "" : c.district_ar || ""}</span>
  <span class="chip small" data-status>${chip(c)}</span>${c.pending ? html` <span class="chip small" data-pending>${L(lang, `${c.pending} نسخة للمراجعة`, `${c.pending} to review`)}</span>` : ""}</li>`)}</ul>` : html`<p class="muted">${L(lang, "مفيش نتايج.", "Nothing found.")}</p>`}
${r.pages > 1 ? html`<nav class="row" aria-label="${L(lang, "صفحات", "Pages")}">${r.page > 1 ? html`<a href="${link({ page: String(r.page - 1) })}">${L(lang, "السابقة", "Previous")}</a>` : ""}<span class="muted">${r.page} / ${r.pages}</span>${r.page < r.pages ? html`<a href="${link({ page: String(r.page + 1) })}">${L(lang, "التالية", "Next")}</a>` : ""}</nav>` : ""}
<p><a class="btn secondary small" href="/app/owner/library">${L(lang, "مكتبة المشاريع", "Project library")}</a></p>` });
  }));

  async function editView(req, res, lang, { input = null, error = null, warnings = null } = {}, status = 200) {
    const c = await Ads.libraryText(pool, req.params.placeId);
    if (!c) return res.status(404).send("Not found");
    const v = input || c;
    const names = NAMES(lang);
    const saved = req.query.saved === "1";
    const shown = warnings || (saved ? Ads.warningsFor(c) : null);
    const area = (f, rows) => html`<label class="stack">${names[f]} <span class="muted small">(${Ads.MAX[f]})</span><textarea name="${f}" rows="${rows}" maxlength="${Ads.MAX[f]}" dir="${f.endsWith("_ar") ? "rtl" : "ltr"}">${v[f] || ""}</textarea></label>`;
    return page(req, res, { title: name(c, lang), nav: "ownerlibrary", body: html`<h1>📣 ${name(c, lang)}</h1>
<p class="muted">${[c.name_en, c.name_ar, c.developer, lang === "en" ? c.district_en : c.district_ar].filter(Boolean).join(" · ")}${c.version ? ` · v${c.version}` : ""}</p>
${error ? html`<p class="card notice bad" role="alert">❌ ${ERRORS(lang)[error] || error}</p>` : ""}
${saved && !(shown && Object.keys(shown).length) ? html`<p class="card ok" role="status">✅ ${L(lang, "اتحفظ.", "Saved.")}</p>` : ""}
${shown ? warningsBox(lang, shown, v, names) : ""}
<form method="post" action="${BASE}/${c.place_id}" class="stack card" data-compound-ad-form>
  ${area("short_ar", 3)}${area("short_en", 3)}${area("long_ar", 6)}${area("long_en", 6)}
  <label class="stack">${L(lang, "هاشتاجات (مسافة بين كل واحد)", "Hashtags (space between each)")}<input name="hashtags" maxlength="1200" dir="auto" value="${(v.hashtags || []).join(" ")}"></label>
  <label><input type="checkbox" name="ad_ready" value="1"${v.ad_ready ? raw(" checked") : ""}> ${L(lang, "جاهز للإعلانات (المكاتب تشوفه)", "Ready for ads (agencies see it)")}</label>
  <button type="submit">${L(lang, "احفظ", "Save")}</button>
</form>
<p><a class="btn secondary small" href="${BASE}">${L(lang, "رجوع للقائمة", "Back to the list")}</a></p>` }, status);
  }

  web.get("/owner/compound-ads/:placeId", ownerOnly((req, res, lang) => editView(req, res, lang)));

  web.post("/owner/compound-ads/:placeId", ownerOnly(async (req, res, lang) => {
    const r = await Ads.saveLibrary(pool, req.session.broker, req.params.placeId, req.body || {});
    if (r.error === "not_found") return res.status(404).send("Not found");
    if (r.error) return editView(req, res, lang, { input: { ...req.body, hashtags: Ads.parseHashtags(req.body?.hashtags), ad_ready: Boolean(req.body?.ad_ready) }, error: r.error }, 400);
    return res.redirect(303, `${BASE}/${req.params.placeId}?saved=1`);
  }));
}

module.exports = { register };
