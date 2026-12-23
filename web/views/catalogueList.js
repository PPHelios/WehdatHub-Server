// web/views/catalogueList.js — The catalogue's list page: one search box (the unit box's suggestions: places and features, plus developers
// and projects) with chips and a few filters, then the matching projects as cards, then the developers.
"use strict";

const Kit = require("./kit");

const Features = require("../../domain/features");
const Describe = require("../../domain/describe");
const { html, raw } = require("../html");
const { ICON } = require("./unitForm");
const { guidedEmpty } = require("./empty");
const { projectCard } = require("./projectCard");

const { L } = require("../../lib/copy");
const STATUS = { launching: ["لونش جديد", "New launch"], selling: ["متاح", "Selling"], sold_out: ["اتباع بالكامل", "Sold out"] };
const money = (n, lang) => {
  const v = Number(n);
  if (!(v > 0)) return null;
  const m = v / 1e6;
  const s = m >= 1 ? `${Number(m.toFixed(m >= 10 ? 1 : 2))}${L(lang, " مليون", "M")}` : `${Math.round(v / 1000)}${L(lang, " ألف", "K")}`;
  return `${s} ${L(lang, "ج.م", "EGP")}`;
};
const devName = (p, lang) => (lang === "en" ? p.developer_name_en || p.developer_name_ar : p.developer_name_ar || p.developer_name_en);
const bedText = (b, lang) => (b && b.length ? `${b.length > 1 ? `${Math.min(...b)}–${Math.max(...b)}` : b[0]} ${L(lang, "غرف", "bed")}` : null);

/** The query string of the search state, without one parameter (a chip's remove link) or with changes. */
function qs(state, drop = {}) {
  const u = new URLSearchParams();
  const s = { ...state, ...drop };
  for (const k of ["pq", "pl", "dev", "bed", "max"]) if (s[k]) u.set(k, s[k]);
  for (const f of s.f || []) u.append("f", f);
  if (s.archived) u.set("archived", "1");
  const t = u.toString();
  return t ? `?${t}` : "";
}

function chips(lang, state, labels) {
  const link = (cls, text, href, icon = "") => html`<a class="ui-token ${cls}" href="/app/catalogue${href}">${icon}<span>${text}</span><span class="ui-token-x" aria-label="${L(lang, "شيل", "Remove")}">${ICON.x}</span></a>`;
  return html`${state.pl ? link("ui-token-place", labels.place || "—", qs(state, { pl: "" }), ICON.pin) : ""}${(state.f || []).map((k) => link("ui-token-feature", Features.featureLabel(k, lang) || k, qs(state, { f: state.f.filter((x) => x !== k) })))}${state.dev ? link("ui-token-other", labels.developer || "—", qs(state, { dev: "" })) : ""}`;
}

/**
 * @param {Object} d - { projects, projPage, developers (all), devPage, state ({pq, pl, f[], dev, bed, max, archived}), labels ({place, developer}), dq, notice, manager, developerForm }
 */
function listPage(lang, d) {
  const { projects, projPage, devPage, state, labels, notice, manager, developerForm } = d;
  const filtered = Boolean(state.pq || state.pl || (state.f || []).length || state.dev || state.bed || state.max);
  const page = (n) => `${qs(state)}${qs(state) ? "&" : "?"}pp=${n}`;
  return html`${Kit.pageHeading({ title: L(lang, "كتالوج المطورين", "Developer catalogue"), glyph: "building", actions: html`${manager && !state.archived ? Kit.button({ href: "/app/catalogue/projects/new", label: L(lang, "مشروع جديد", "New project"), data: { "new-project": true } }) : ""}${manager ? html`${Kit.button({ href: "/app/library", label: L(lang, "مكتبة المشاريع", "Project library"), variant: "quiet" })}${Kit.button({ href: "/app/catalogue/updates", label: L(lang, "تحديث سريع", "Quick update"), variant: "quiet", data: { "quick-updates": true } })}` : ""}${Kit.button({ href: `/app/catalogue${state.archived ? "" : "?archived=1"}`, label: state.archived ? L(lang, "المشاريع الحالية", "Current projects") : L(lang, "المؤرشفة", "Archived"), variant: "quiet" })}` })}
${notice || ""}
<form method="get" action="/app/catalogue" class="ui-card stack csearch" role="search" data-csearch data-url="/app/catalogue/search-box"
  data-msg-places="${L(lang, "الأماكن", "Places")}" data-msg-features="${L(lang, "المميزات", "Features")}" data-msg-developers="${L(lang, "المطورين", "Developers")}" data-msg-projects="${L(lang, "المشاريع", "Projects")}" data-msg-text="${L(lang, "دوّر على «%s» في كل التفاصيل", "Search “%s” in every detail")}">
  <div class="ubox">
    <div class="ubox-field" data-csearch-field>
      ${chips(lang, state, labels)}
      <input type="search" class="ubox-input" name="pq" value="${state.pq || ""}" maxlength="80" autocomplete="off" data-csearch-input aria-label="${L(lang, "بحث", "Search")}" placeholder="${L(lang, "دوّر: مكان، ميزة، مطور، اسم مشروع…", "Search: a place, a feature, a developer, a project…")}">
    </div>
    <div class="ubox-list" data-csearch-list role="listbox" hidden></div>
  </div>
  ${state.pl ? html`<input type="hidden" name="pl" value="${state.pl}">` : ""}${(state.f || []).map((k) => html`<input type="hidden" name="f" value="${k}">`)}${state.dev ? html`<input type="hidden" name="dev" value="${state.dev}">` : ""}${state.archived ? html`<input type="hidden" name="archived" value="1">` : ""}
  <div class="row wrap">
    <label>${L(lang, "الغرف", "Bedrooms")} <select name="bed"><option value="">—</option>${[1, 2, 3, 4, 5, 6].map((n) => html`<option value="${n}"${String(state.bed) === String(n) ? raw(" selected") : ""}>${n}</option>`)}</select></label>
    <label>${L(lang, "السعر لحد (ج.م)", "Price up to (EGP)")} <input name="max" inputmode="decimal" dir="ltr" size="10" value="${state.max || ""}" placeholder="5,000,000"></label>
    ${Kit.button({ label: L(lang, "بحث", "Search") })}
    ${filtered ? html`${Kit.button({ href: `/app/catalogue${state.archived ? "?archived=1" : ""}`, label: L(lang, "مسح البحث", "Clear"), variant: "quiet" })}` : ""}
  </div>
</form>
<section class="stack" aria-label="${L(lang, "المشاريع", "Projects")}">
  <h2>${state.archived ? L(lang, "مؤرشفة", "Archived") : L(lang, "المشاريع", "Projects")} <span class="muted ui-small">(${projPage.total_projects})</span></h2>
  ${projects.length ? html`<div class="pj-grid">${projects.map((p) => projectCard(lang, p, { browse: true }))}</div>` : guidedEmpty({
    symbol: "building",
    title: filtered ? L(lang, "مفيش مشروع بالبحث ده", "No matching projects") : L(lang, "مفيش مشاريع هنا لسه", "No projects here yet"),
    text: filtered ? L(lang, "امسح الفلاتر وجرب بحث تاني.", "Clear the filters to start a fresh search.") : "",
    href: manager && !filtered && !state.archived ? "/app/catalogue/projects/new" : state.archived && filtered ? "/app/catalogue?archived=1" : "/app/catalogue",
    label: filtered ? L(lang, "امسح البحث", "Clear search") : manager && !state.archived ? L(lang, "ضيف مشروع", "Add a project") : L(lang, "المشاريع الحالية", "Current projects")
  })}
  ${Kit.pager({ page: projPage.page, pages: projPage.pages, lang, label: L(lang, "صفحات المشاريع", "Project pages"), link: (n) => `/app/catalogue${page(n)}` })}
</section>
<section class="ui-card stack">
  <h2>${L(lang, "المطورين", "Developers")}</h2>
  ${devPage.items.length
    ? html`<ul class="dev-list">${devPage.items.map((x) => html`<li data-developer="${x.id}"><a href="${qsDev(x.id)}">${x.name}</a>${x.name_en ? html` <span class="muted">${x.name_en}</span>` : ""} <span class="muted ui-small">· ${x.projects} ${L(lang, "مشروع", "projects")}</span>${manager ? html` ${Kit.button({ href: `/app/catalogue/developers/${x.id}`, label: L(lang, "تعديل", "Edit"), variant: "quiet", size: "sm" })}` : ""}</li>`)}</ul>
      ${Kit.pager({ page: devPage.page, pages: devPage.pages, lang, label: L(lang, "صفحات المطورين", "Developer pages"), link: (n) => `/app/catalogue?dp=${n}` })}`
    : html`<p class="muted">${L(lang, "لسه مفيش مطورين. بيتضافوا وإنت بتضيف مشروع.", "No developers yet. They are added as you add a project.")}</p>`}
  ${manager ? html`<details><summary>${L(lang, "مطور جديد", "New developer")}</summary>${developerForm}</details>` : ""}
</section>`;
}
const qsDev = (id) => `/app/catalogue?dev=${id}`;

module.exports = { listPage, STATUS, money };
