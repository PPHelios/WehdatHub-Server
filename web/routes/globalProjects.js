// web/routes/globalProjects.js — The global project library. Managers (/app/library) browse the published projects and
// copy one into their agency; the CRM owner (/app/owner/library) publishes or hides each one. Copies are the agency's own.
"use strict";

const Kit = require("../views/kit");

const Dash = require("../../services/dashboards");
const Lib = require("../../services/globalProjects");
const { isManager } = require("../../lib/authz");
const { pageHeading } = require("../views/ui");
const { html } = require("../html");

const { L } = require("../../lib/copy");
const langOf = (req) => (req.session.broker.preferred_lang === "en" ? "en" : "ar");

const facts = (g) => [g.developer, g.region, g.status, g.unit_types].filter(Boolean).join(" · ");

// Search box with name suggestions (a datalist, so it works without script), and previous/next links.
const searchBox = (lang, action, q, suggestions) => html`<form method="get" action="${action}" class="ui-card row library-search" role="search" data-library-search>
  <input type="search" name="q" value="${q}" maxlength="80" list="library-suggestions" placeholder="${L(lang, "ابحث باسم المشروع أو المطور", "Search by name or developer")}" aria-label="${L(lang, "بحث", "Search")}">
  <datalist id="library-suggestions">${suggestions.map((n) => html`<option value="${n}"></option>`)}</datalist>
  ${Kit.button({ label: L(lang, "ابحث", "Search"), variant: "quiet", size: "sm" })}
</form>`;
const pager = (lang, action, q, page, pages) => (pages <= 1 ? "" : html`<nav class="row" aria-label="${L(lang, "صفحات", "Pages")}" data-library-pages>
  ${page > 1 ? html`${Kit.button({ href: `${action}?q=${encodeURIComponent(q)}&page=${page - 1}`, label: L(lang, "السابقة", "Previous"), variant: "quiet", size: "sm" })}` : ""}
  <span class="muted">${page} / ${pages}</span>
  ${page < pages ? html`${Kit.button({ href: `${action}?q=${encodeURIComponent(q)}&page=${page + 1}`, label: L(lang, "التالية", "Next"), variant: "quiet", size: "sm" })}` : ""}
</nav>`);
const askedPage = (req) => Math.max(1, Number.parseInt(req.query.page, 10) || 1);
const askedQ = (req) => String(req.query.q || "").slice(0, 80);
const fieldsForm = (lang, action, g = {}) => html`<form method="post" action="${action}" class="stack" data-library-form>
  <label>${L(lang, "الاسم", "Name")} <input name="name" required maxlength="120" value="${g.name || ""}"></label>
  <label>${L(lang, "المطور", "Developer")} <input name="developer" maxlength="120" value="${g.developer || ""}"></label>
  <label>${L(lang, "المنطقة", "Region")} <input name="region" maxlength="120" value="${g.region || ""}"></label>
  <label>${L(lang, "الحالة", "Status")} <input name="status" maxlength="60" value="${g.status || ""}"></label>
  <label>${L(lang, "أنواع الوحدات", "Unit types")} <input name="unit_types" maxlength="300" value="${g.unit_types || ""}"></label>
  <label>${L(lang, "المساحة (فدان)", "Area (acres)")} <input name="area_acres" inputmode="decimal" dir="ltr" value="${g.area_acres ?? ""}"></label>
  <label>${L(lang, "معلومات عامة", "General facts")} <textarea name="facts" rows="4" maxlength="2000">${g.facts || ""}</textarea></label>
  ${Kit.button({ label: L(lang, "احفظ", "Save") })}
</form>`;
const LIB_MSG = (lang) => ({
  created: L(lang, "اتضاف المشروع للمكتبة كمسودة. انشره لما تكون راضي عنه.", "Added to the library as a draft. Publish it when you are happy with it."),
  saved: L(lang, "اتحفظ التعديل. حالة النشر ماتغيرتش.", "Saved. The publish status did not change."),
  empty: L(lang, "الاسم مطلوب.", "A name is required."),
  too_long: L(lang, "فيه خانة أطول من المسموح.", "A field is longer than allowed."),
  area: L(lang, "المساحة لازم تكون رقم.", "Area must be a number."),
  duplicate: L(lang, "فيه مشروع بنفس الاسم في مشاريع المطورين.", "A project with this name is already in the library."),
  not_found: L(lang, "مالقيناش المشروع ده.", "That project was not found.")
});

function register(web, { pool, page }) {
  // The library file is read once per process, the first time someone opens the library (never at start-up).
  let synced = null;
  const syncOnce = () => (synced ||= Lib.syncFile(pool).catch((e) => { synced = null; console.warn("Library sync failed:", e.message); }));
  const guard = (check, fn) => async (req, res, next) => {
    try {
      // The app's own "page not found" (both languages) answers instead.
      if (!check(req.session.broker)) return next("route");
      return await fn(req, res, langOf(req));
    } catch (e) {
      return next(e);
    }
  };

  web.get("/library", guard(isManager, async (req, res, lang) => {
    await syncOnce();
    const q = askedQ(req);
    const { items, page: pageNo, pages, suggestions } = await Lib.listPage(pool, { agencyId: req.session.broker.agency_id, q, page: askedPage(req) });
    const msg = { copied: L(lang, "اتنسخ لمشاريعك.", "Copied to your projects."), duplicate: L(lang, "المشروع ده عندك بالفعل.", "You already have this project.") }[req.query.msg];
    return page(req, res, { title: L(lang, "مكتبة المشاريع", "Project library"), nav: "catalogue", body: html`${pageHeading({ title: L(lang, "مكتبة المشاريع", "Project library"), glyph: "book" })}
${msg ? html`<p class="ok" role="status">${msg}</p>` : ""}
<p class="muted">${L(lang, "معلومات عامة بس. بتنسخ المشروع لمشاريعك وتعدّل عليه براحتك، ومحدش غيرك بيشوف التعديل.", "General facts only. Copy a project into yours and edit it freely; nobody else sees your changes.")}</p>
${searchBox(lang, "/app/library", q, suggestions)}
${items.length ? html`<ul class="library-grid">${items.map((g) => html`<li class="ui-card library-item"><strong>${g.name}</strong> <span class="muted">${facts(g)}</span>
  ${g.facts ? html`<p>${g.facts}</p>` : ""}
  ${g.used ? html`<span class="muted">${L(lang, "عندك نسخة", "You have a copy")}</span>` : html`<form method="post" action="/app/library/${g.id}/use">${Kit.button({ label: L(lang, "انسخ لمشاريعك", "Copy to my projects"), size: "sm" })}</form>`}</li>`)}</ul>` : html`<p class="muted">${q ? L(lang, "مفيش مشروع بالاسم ده.", "No project matches that search.") : L(lang, "مفيش مشاريع مطورين لسه.", "The library is empty for now.")}</p>`}
${pager(lang, "/app/library", q, pageNo, pages)}` });
  }));

  web.post("/library/:id/use", guard(isManager, async (req, res) => {
    const r = await Lib.use(pool, req.session.broker, req.params.id);
    if (r.ok) return res.redirect(303, `/app/catalogue/projects/${r.project.id}`);
    return res.redirect(303, `/app/library?msg=${r.error === "duplicate" ? "duplicate" : "missing"}`);
  }));

  web.get("/owner/library", guard(Dash.isOwner, async (req, res, lang) => {
    await syncOnce();
    const q = askedQ(req);
    const { items, page: pageNo, pages, suggestions } = await Lib.listPage(pool, { q, page: askedPage(req) });
    const msg = LIB_MSG(lang)[req.query.msg];
    return page(req, res, { title: L(lang, "مكتبة المشاريع", "Project library"), nav: "ownerlibrary", body: html`${pageHeading({ title: L(lang, "مكتبة المشاريع", "Project library"), glyph: "book" })}
${msg ? Kit.notice({ tone: req.query.msg === "created" || req.query.msg === "saved" ? "ok" : "bad", text: msg }) : ""}
<p class="muted">${L(lang, "راجع كل مشروع وانشره. المنشور بس بيظهر للمكاتب. التعديل مابينشرش حاجة.", "Check each project, then publish it. Only published ones show to agencies. Editing never publishes.")}</p>
<p>${Kit.button({ href: "/app/owner/compound-ads", label: L(lang, "وصف الكمبوندات للإعلانات", "Compound ad texts"), variant: "quiet", size: "sm" })}</p>
<details class="ui-card"><summary>${L(lang, "ضيف مشروع للمكتبة", "Add a project to the library")}</summary>${fieldsForm(lang, "/app/owner/library")}</details>
${searchBox(lang, "/app/owner/library", q, suggestions)}
${items.length ? html`<ul class="library-grid">${items.map((g) => html`<li class="ui-card library-item"><strong>${g.name}</strong> <span class="muted">${facts(g)}</span> <span class="muted">${g.published ? L(lang, "منشور", "Published") : L(lang, "مسودة", "Draft")}</span>
  ${g.facts ? html`<p>${g.facts}</p>` : ""}
  <p class="row">${Kit.button({ href: `/app/owner/library/${g.id}/edit`, label: L(lang, "تعديل", "Edit"), variant: "quiet", size: "sm" })}
  <form method="post" action="/app/owner/library/${g.id}/${g.published ? "hide" : "publish"}">${Kit.button({ label: g.published ? L(lang, "اخفِ", "Hide") : L(lang, "انشر", "Publish"), variant: g.published ? "quiet" : "main", size: "sm" })}</form></p></li>`)}</ul>` : html`<p class="muted">${q ? L(lang, "مفيش مشروع بالاسم ده.", "No project matches that search.") : L(lang, "مفيش مشاريع مطورين لسه.", "The library is empty for now.")}</p>`}
${pager(lang, "/app/owner/library", q, pageNo, pages)}` });
  }));

  web.post("/owner/library", guard(Dash.isOwner, async (req, res) => {
    const r = await Lib.create(pool, req.session.broker, req.body);
    return res.redirect(303, `/app/owner/library?msg=${r.ok ? "created" : r.error || "not_found"}`);
  }));

  web.get("/owner/library/:id/edit", guard(Dash.isOwner, async (req, res, lang) => {
    const g = await Lib.getOne(pool, req.session.broker, req.params.id);
    if (!g) return res.status(404).send("Not found");
    return page(req, res, { title: L(lang, "تعديل المشروع", "Edit project"), nav: "ownerlibrary", body: html`${pageHeading({ title: g.name, glyph: "book" })}
<p class="muted">${L(lang, "التعديل مابينشرش المشروع. النشر والإخفاء من صفحة مشاريع المطورين.", "Editing does not publish. Publish or hide from the library page.")}</p>
${fieldsForm(lang, `/app/owner/library/${g.id}/edit`, g)}` });
  }));

  web.post("/owner/library/:id/edit", guard(Dash.isOwner, async (req, res) => {
    const r = await Lib.update(pool, req.session.broker, req.params.id, req.body);
    return res.redirect(303, `/app/owner/library?msg=${r.ok ? "saved" : r.error || "not_found"}`);
  }));

  for (const [action, value] of [["publish", true], ["hide", false]]) {
    web.post(`/owner/library/:id/${action}`, guard(Dash.isOwner, async (req, res) => {
      await Lib.setPublished(pool, req.params.id, value);
      return res.redirect(303, "/app/owner/library");
    }));
  }
}

module.exports = { register };
