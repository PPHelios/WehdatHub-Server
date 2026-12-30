// web/routes/requests.js — Client requests: every request (a saved search with alerts, tied to a lead or not) in
// Pending and Fulfilled tabs. Add one (a description, optionally linked to a lead by code or phone), mark it
// fulfilled, delete it. Same service as the app (services/clientRequests.js).
"use strict";
const UI = require("../views/ui");

const Kit = require("../views/kit");

const Requests = require("../../services/clientRequests");
const Card = require("../../domain/leadCard");
const { html } = require("../html");
const { icon } = require("../icons");

const { L } = require("../../lib/copy");
const langOf = (req) => (req.session.broker.preferred_lang === "en" ? "en" : "ar");
const day = (d) => new Date(d).toISOString().slice(0, 10);

const ERRORS = {
  invalid: ["اكتب وصف الطلب (مثلاً: شقة ٣ غرف في التجمع لحد ٥ مليون).", "Describe the request (for example: 3-bedroom apartment in New Cairo up to 5 million)."],
  lead_not_found: ["مفيش ليد بالكود أو الرقم ده.", "No client with that code or number."],
  too_many_requests: ["الليد ده عنده ٣ طلبات مفتوحة، الحد الأقصى.", "This client already has 3 open requests, the maximum."],
  too_many_requests_broker: ["عندك ٣٠ طلب مفتوح، الحد الأقصى. امسح طلب قديم الأول.", "You have 30 open requests, the maximum. Remove an old one first."],
  forbidden: ["مش مسموح لك تضيف طلب لليد ده.", "You can't add a request to this client."]
};

function register(web, { pool, page }) {
  web.get("/requests", async (req, res) => {
    const lang = langOf(req);
    const { broker } = req.session;
    const tab = req.query.tab === "fulfilled" ? "fulfilled" : "pending";
    const out = await Requests.list(pool, broker, { tab, page: req.query.page });
    const err = ERRORS[String(req.query.error || "")];
    const csrf = req.session.csrf;
    const link = (t, p = 1) => `/app/requests?tab=${t}${p > 1 ? `&page=${p}` : ""}`;
    const summary = (it) => Card.requestSummary(it.filters, lang) || "—";
    return page(req, res, {
      title: L(lang, "طلبات الليدز", "Client requests"),
      nav: "requests",
      body: html`${Kit.pageHeading({ title: L(lang, "طلبات الليدز", "Client requests") })}
${req.query.alertsOff ? Kit.notice({ tone: "warn", text: L(lang, ...require("../../services/savedSearches").ALERTS_OFF) }) : ""}
${err ? Kit.notice({ tone: "bad", text: err[lang === "en" ? 1 : 0], data: { error: "" } }) : ""}
<details class="ui-card sheet request-new-card"${req.query.error ? " open" : ""}>
  <summary><span class="ui-row">${icon("plus", 18)} ${L(lang, "طلب جديد", "New request")}</span></summary>
  <form method="post" action="/app/requests" class="ui-compact-form request-form" data-add-request>
    <input type="hidden" name="_csrf" value="${csrf}">
    <label class="request-q">${L(lang, "الليد عايز إيه؟", "What does the client want?")}<input name="q" required maxlength="300" placeholder="${L(lang, "شقة ٣ غرف في التجمع لحد ٥ مليون", "3-bedroom apartment in New Cairo up to 5 million")}"></label>
    <label>${L(lang, "الليد (اختياري): الكود أو الموبايل", "Client (optional): reference or phone")}<input name="lead" maxlength="40" dir="ltr" placeholder="L-0042 / 01012345678"></label>
    ${Kit.button({ type: "submit", label: L(lang, "حفظ الطلب", "Save the request") })}
  </form>
</details>
${UI.seg(L(lang, "طلبات الليدز", "Client requests"), [[link("pending"), `${L(lang, "الحالية", "Pending")} (${out.pending})`, tab === "pending"], [link("fulfilled"), `${L(lang, "اتنفذت", "Fulfilled")} (${out.fulfilled})`, tab === "fulfilled"]], "", { data: { "request-tabs": "" } })}
${out.items.length
  ? html`<ul class="request-list">${out.items.map(
      (it) => html`<li class="ui-card request-card" data-request="${it.id}">
  <p class="request-title"><strong>${summary(it)}</strong>${it.alerts ? html`<span class="request-alert" title="${L(lang, "هيوصلك تنبيه لما تنزل وحدة مناسبة", "You'll get an alert when a unit fits")}" aria-label="${L(lang, "التنبيهات شغالة", "Alerts on")}">${icon("bell", 15)}</span>` : ""}</p>
  ${it.lead ? html`<a class="ui-chip request-lead" href="/app/leads/${it.lead.ref}" data-lead-link><bdi dir="ltr">${it.lead.ref}</bdi> · <bdi>${Card.displayName({ name: it.lead.name, phone_e164: it.lead.phone_e164 }, lang)}</bdi></a>` : html`<span class="ui-muted">${L(lang, "من غير ليد", "No client linked")}</span>`}
  <p class="ui-muted request-meta">${broker.id && it.broker_name && req.query.all !== "0" ? html`<bdi>${it.broker_name}</bdi> · ` : ""}${day(it.fulfilled_at || it.created_at)}</p>
  <div class="ui-row request-actions">
    ${tab === "pending" ? Kit.button({ href: `/app/search?f=${it.token}`, variant: "quiet", size: "sm", icon: "home", label: `${it.matches} ${L(lang, "وحدة مناسبة", "fit now")}` }) : Kit.button({ href: `/app/search?f=${it.token}`, variant: "quiet", size: "sm", icon: "search", label: L(lang, "ابحث تاني", "Search again") })}
    ${tab === "pending" ? html`<form method="post" action="/app/requests/${it.id}/fulfil"><input type="hidden" name="_csrf" value="${csrf}">${Kit.button({ type: "submit", variant: "quiet", size: "sm", icon: "check", label: L(lang, "اتنفذ", "Mark fulfilled") })}</form>` : ""}
    <form method="post" action="/app/requests/${it.id}/delete" class="request-delete" data-confirm="${L(lang, `تمسح الطلب «${summary(it)}»؟ مش هينفع ترجع.`, `Delete the request “${summary(it)}”? This can't be undone.`)}"><input type="hidden" name="_csrf" value="${csrf}">${Kit.button({ type: "submit", variant: "quiet", size: "sm", icon: "trash", label: L(lang, "امسح", "Delete"), attrs: { "aria-label": L(lang, "امسح الطلب", "Delete the request") } })}</form>
  </div>
  ${tab === "pending" ? html`<details class="request-edit"><summary class="ui-small">${L(lang, "تعديل الطلب", "Edit request")}</summary>
    <form method="post" action="/app/requests/${it.id}/edit" class="ui-compact-form request-form" data-edit-request>
      <input type="hidden" name="_csrf" value="${csrf}">
      <label class="request-q">${L(lang, "الليد عايز إيه؟", "What does the client want?")}<input name="q" required maxlength="300" value="${summary(it) === "—" ? "" : summary(it)}"></label>
      <label>${L(lang, "الليد (اختياري): الكود أو الموبايل", "Client (optional): reference or phone")}<input name="lead" maxlength="40" dir="ltr" value="${it.lead ? it.lead.ref : ""}" placeholder="L-0042 / 01012345678"></label>
      ${Kit.button({ type: "submit", size: "sm", label: L(lang, "حفظ التعديل", "Save changes") })}
    </form>
  </details>` : ""}
</li>`
    )}</ul>
${out.pages > 1
  ? Kit.pager({ page: out.page, pages: out.pages, lang, link: (n) => link(tab, n) })
  : ""}`
  : html`<p class="ui-card ui-muted" data-empty>${tab === "pending" ? L(lang, "مفيش طلبات مفتوحة. ضيف طلب وهبلغك أول ما تنزل وحدة تناسبه.", "No open requests. Add one and you'll hear when a unit that fits comes in.") : L(lang, "مفيش طلبات اتنفذت لسه.", "Nothing fulfilled yet.")}</p>`}`
    });
  });

  web.post("/requests", async (req, res) => {
    const out = await Requests.add(pool, req.session.broker, { q: req.body.q, lead: req.body.lead });
    if (out.error) return res.redirect(303, `/app/requests?error=${out.error}`);
    if (out.alertsBlocked) return res.redirect(303, "/app/requests?alertsOff=1");
    return res.redirect(303, out.lead ? `/app/leads/${out.lead.ref}#requests` : "/app/requests");
  });

  web.post("/requests/:id/edit", async (req, res) => {
    const out = await Requests.update(pool, req.session.broker, req.params.id, { q: req.body.q, lead: req.body.lead });
    if (out.error) return res.redirect(303, `/app/requests?error=${out.error}`);
    return res.redirect(303, "/app/requests");
  });

  web.post("/requests/:id/fulfil", async (req, res) => {
    await Requests.fulfil(pool, req.session.broker, req.params.id);
    return res.redirect(303, "/app/requests?tab=fulfilled");
  });

  web.post("/requests/:id/delete", async (req, res) => {
    await Requests.remove(pool, req.session.broker, req.params.id);
    return res.redirect(303, req.get("referer") && /tab=fulfilled/.test(req.get("referer")) ? "/app/requests?tab=fulfilled" : "/app/requests");
  });
}

module.exports = { register };
