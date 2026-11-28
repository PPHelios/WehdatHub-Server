// web/routes/compoundAds.js — The WehdatHub compound ad library for the platform owner (/app/owner/compound-ads): search the
// compounds, edit the short and long descriptions (Arabic and English) and hashtags, mark a compound ready for ads.
// Saving bumps the version (agencies with their own copy see "WehdatHub updated"). Warnings show after save; they never block.
// Review queue (phase 4): agency versions wait here, newest first, without the agency's name — Adopt (into the library as it
// is), Edit then adopt (opens it in the editor), or Dismiss. Owner only: anyone else gets the ordinary 404. Plan: docs/plans/ad-studio.md.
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
const isUuid = (s) => /^[0-9a-f-]{36}$/i.test(String(s || ""));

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
    const [r, waiting] = await Promise.all([Ads.list(pool, { q, filter: String(req.query.filter || "all"), page: req.query.page }), Ads.pendingCount(pool)]);
    const link = (over) => `${BASE}?${new URLSearchParams({ q, filter: r.filter, page: String(r.page), ...over })}`;
    const chip = (c) =>
      !c.in_library ? L(lang, "مفيش وصف", "Missing") : c.ad_ready ? L(lang, "جاهز", "Ready") : L(lang, "مستني وصف", "Needs text");
    return page(req, res, { title: L(lang, "وصف الكمبوندات للإعلانات", "Compound ad texts"), nav: "ownerlibrary", body: html`<h1>📣 ${L(lang, "وصف الكمبوندات للإعلانات", "Compound ad texts")}</h1>
<p class="muted">${L(lang, "الوصف ده بيظهر في إعلانات كل المكاتب (لو جاهز). أي مكتب يقدر يعمل نسخته، وبتوصلك هنا للمراجعة.", "This text goes into every agency's ads (when ready). An agency may keep its own version; it reaches you here for review.")}</p>
${waiting && r.filter !== "pending" ? html`<p class="card notice" data-review-waiting>📝 ${L(lang, `${waiting} نسخة من المكاتب مستنية مراجعتك.`, `${waiting} agency versions are waiting for your review.`)} <a href="${BASE}?filter=pending">${L(lang, "راجعها", "Review them")}</a></p>` : ""}
<form method="get" action="${BASE}" class="row" role="search">
  <input type="search" name="q" value="${q}" maxlength="80" placeholder="${L(lang, "اسم الكمبوند (عربي أو إنجليزي)", "Compound name (Arabic or English)")}" aria-label="${L(lang, "بحث", "Search")}">
  <select name="filter" aria-label="${L(lang, "عرض", "Show")}">${Ads.FILTERS.map((f) => html`<option value="${f}"${f === r.filter ? raw(" selected") : ""}>${FILTER_NAMES(lang)[f]}</option>`)}</select>
  <button type="submit" class="secondary small">${L(lang, "اعرض", "Show")}</button>
</form>
<p class="muted small">${L(lang, `${r.total} كمبوند`, `${r.total} compounds`)}</p>
${r.items.length ? html`<ul class="stack" data-compound-ads>${r.items.map((c) => html`<li class="card row"><a href="${BASE}/${c.place_id}${c.pending ? "#review" : ""}"><strong>${name(c, lang)}</strong></a>
  <span class="muted small">${lang === "en" ? c.district_en || "" : c.district_ar || ""}</span>
  <span class="chip small" data-status>${chip(c)}</span>${c.pending ? html` <span class="chip small" data-pending>${L(lang, `${c.pending} نسخة للمراجعة`, `${c.pending} to review`)}</span>` : ""}</li>`)}</ul>` : html`<p class="muted">${r.filter === "pending" ? L(lang, "مفيش نسخ مستنية مراجعة.", "Nothing waiting for review.") : L(lang, "مفيش نتايج.", "Nothing found.")}</p>`}
${r.pages > 1 ? html`<nav class="row" aria-label="${L(lang, "صفحات", "Pages")}">${r.page > 1 ? html`<a href="${link({ page: String(r.page - 1) })}">${L(lang, "السابقة", "Previous")}</a>` : ""}<span class="muted">${r.page} / ${r.pages}</span>${r.page < r.pages ? html`<a href="${link({ page: String(r.page + 1) })}">${L(lang, "التالية", "Next")}</a>` : ""}</nav>` : ""}
<p><a class="btn secondary small" href="/app/owner/library">${L(lang, "مكتبة المشاريع", "Project library")}</a></p>` });
  }));

  /** The agency versions waiting for review: no agency name, each with Adopt / Edit then adopt / Dismiss. */
  function reviewSection(lang, c, queue, names) {
    if (!queue.pending.length) return "";
    const fields = (v) => html`<dl class="stack">${Ads.FIELDS.filter((f) => v[f]).map((f) => html`<dt class="muted small">${names[f]}</dt><dd dir="${f.endsWith("_ar") ? "rtl" : "ltr"}">${v[f]}</dd>`)}${v.hashtags?.length ? html`<dt class="muted small">${L(lang, "هاشتاجات", "Hashtags")}</dt><dd dir="auto">${v.hashtags.join(" ")}</dd>` : ""}</dl>`;
    return html`<section class="stack" id="review" data-review>
  <h2>📝 ${L(lang, "نسخ المكاتب للمراجعة", "Agency versions to review")}</h2>
  <p class="muted small">${L(lang, `${queue.agencies} مكتب عامل نسخته للكمبوند ده. اسم المكتب مش ظاهر عشان المراجعة تبقى على النص بس.`, `${queue.agencies} agencies keep their own version of this compound. Agency names are hidden so the review is about the text only.`)}</p>
  ${queue.pending.map((v, i) => html`<article class="card stack" data-review-item>
    <h3>${L(lang, `نسخة ${i + 1}`, `Version ${i + 1}`)} <span class="muted small">· ${new Date(v.updated_at).toISOString().slice(0, 10)}${v.based_on_version ? ` · ${L(lang, "مبنية على", "based on")} v${v.based_on_version}` : ""}</span></h3>
    ${Object.keys(v.warnings).length ? warningsBox(lang, v.warnings, v, names) : ""}
    ${fields(v)}
    <div class="row">
      <form method="post" action="${BASE}/${c.place_id}/review"><input type="hidden" name="key" value="${v.key}"><input type="hidden" name="action" value="adopt"><button type="submit" data-adopt>✅ ${L(lang, "اعتمدها في المكتبة", "Adopt into the library")}</button></form>
      <a class="btn secondary" href="${BASE}/${c.place_id}?from=${v.key}" data-edit-adopt>✏️ ${L(lang, "عدّل وبعدين اعتمد", "Edit, then adopt")}</a>
      <form method="post" action="${BASE}/${c.place_id}/review"><input type="hidden" name="key" value="${v.key}"><input type="hidden" name="action" value="dismiss"><button type="submit" class="secondary" data-dismiss>${L(lang, "تجاهل", "Dismiss")}</button></form>
    </div>
  </article>`)}
</section>`;
  }

  async function editView(req, res, lang, { input = null, error = null, warnings = null } = {}, status = 200) {
    const c = await Ads.libraryText(pool, req.params.placeId);
    if (!c) return res.status(404).send("Not found");
    const queue = await Ads.pendingFor(pool, c.place_id);
    // "Edit, then adopt": the editor opens with the agency's version (its empty fields keep the library's text).
    const from = !input && isUuid(req.query.from) ? queue.pending.find((v) => v.key === req.query.from) : null;
    const v = input || (from ? { ...c, ...Object.fromEntries(Ads.FIELDS.map((f) => [f, from[f] || c[f]])), hashtags: from.hashtags?.length ? from.hashtags : c.hashtags, ad_ready: true } : c);
    const adoptKey = input?.adopt_from || from?.key || "";
    const names = NAMES(lang);
    const saved = req.query.saved === "1";
    const shown = warnings || (saved ? Ads.warningsFor(c) : null);
    const area = (f, rows) => html`<label class="stack">${names[f]} <span class="muted small">(${Ads.MAX[f]})</span><textarea name="${f}" rows="${rows}" maxlength="${Ads.MAX[f]}" dir="${f.endsWith("_ar") ? "rtl" : "ltr"}">${v[f] || ""}</textarea></label>`;
    const notes = { adopted: L(lang, "✅ اتعتمدت في المكتبة.", "✅ Adopted into the library."), dismissed: L(lang, "اتجاهلت.", "Dismissed.") };
    return page(req, res, { title: name(c, lang), nav: "ownerlibrary", body: html`<h1>📣 ${name(c, lang)}</h1>
<p class="muted">${[c.name_en, c.name_ar, c.developer, lang === "en" ? c.district_en : c.district_ar].filter(Boolean).join(" · ")}${c.version ? ` · v${c.version}` : ""}</p>
${error ? html`<p class="card notice bad" role="alert">❌ ${ERRORS(lang)[error] || error}</p>` : ""}
${notes[req.query.reviewed] ? html`<p class="card ok" role="status" data-reviewed="${req.query.reviewed}">${notes[req.query.reviewed]}</p>` : ""}
${saved && !(shown && Object.keys(shown).length) ? html`<p class="card ok" role="status">✅ ${L(lang, "اتحفظ.", "Saved.")}</p>` : ""}
${shown ? warningsBox(lang, shown, v, names) : ""}
${adoptKey ? html`<p class="card notice" data-adopting>✏️ ${L(lang, "بتعدّل نسخة مكتب: الحفظ هيعتمدها في المكتبة.", "You are editing an agency's version: saving adopts it into the library.")}</p>` : ""}
<form method="post" action="${BASE}/${c.place_id}" class="stack card" data-compound-ad-form>
  ${adoptKey ? html`<input type="hidden" name="adopt_from" value="${adoptKey}">` : ""}
  ${area("short_ar", 3)}${area("short_en", 3)}${area("long_ar", 6)}${area("long_en", 6)}
  <label class="stack">${L(lang, "هاشتاجات (مسافة بين كل واحد)", "Hashtags (space between each)")}<input name="hashtags" maxlength="1200" dir="auto" value="${(v.hashtags || []).join(" ")}"></label>
  <label><input type="checkbox" name="ad_ready" value="1"${v.ad_ready ? raw(" checked") : ""}> ${L(lang, "جاهز للإعلانات (المكاتب تشوفه)", "Ready for ads (agencies see it)")}</label>
  <button type="submit">${adoptKey ? L(lang, "احفظ واعتمد", "Save and adopt") : L(lang, "احفظ", "Save")}</button>
</form>
${reviewSection(lang, c, queue, names)}
<p><a class="btn secondary small" href="${BASE}">${L(lang, "رجوع للقائمة", "Back to the list")}</a></p>` }, status);
  }

  web.get("/owner/compound-ads/:placeId", ownerOnly((req, res, lang) => editView(req, res, lang)));

  web.post("/owner/compound-ads/:placeId", ownerOnly(async (req, res, lang) => {
    const r = await Ads.saveLibrary(pool, req.session.broker, req.params.placeId, req.body || {});
    if (r.error === "not_found") return res.status(404).send("Not found");
    if (r.error) return editView(req, res, lang, { input: { ...req.body, hashtags: Ads.parseHashtags(req.body?.hashtags), ad_ready: Boolean(req.body?.ad_ready) }, error: r.error }, 400);
    const adopted = req.body?.adopt_from ? await Ads.adoptedAfterEdit(pool, req.session.broker, req.params.placeId, req.body.adopt_from, r.version) : 0;
    return res.redirect(303, `${BASE}/${req.params.placeId}?saved=1${adopted ? "&reviewed=adopted" : ""}`);
  }));

  // Adopt as it is, or dismiss: the next version waiting for this compound shows under the editor.
  web.post("/owner/compound-ads/:placeId/review", ownerOnly(async (req, res) => {
    const { key, action } = req.body || {};
    const r = action === "adopt" ? await Ads.adopt(pool, req.session.broker, req.params.placeId, key)
      : action === "dismiss" ? await Ads.dismiss(pool, req.session.broker, req.params.placeId, key) : { error: "not_found" };
    if (r.error) return res.status(404).send("Not found");
    return res.redirect(303, `${BASE}/${req.params.placeId}?reviewed=${action === "adopt" ? "adopted" : "dismissed"}#review`);
  }));
}

module.exports = { register };
