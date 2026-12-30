// web/routes/accessRequests.js — Private-details requests (/app/access-requests).
"use strict";

const Authz = require("../../lib/authz");
const Queue = require("../../services/accessQueue");
const Offers = require("../../services/paymentOffers");
const PayWords = require("../views/payment");
const Period = require("../../lib/period");
const { html, raw } = require("../html");
const Kit = require("../views/kit");
const UI = require("../views/ui");
const { emptyState } = require("../views/empty");

const { L } = require("../../lib/copy");
const langOf = (req) => (req.session.broker.preferred_lang === "en" ? "en" : "ar");
const PATH = "/app/access-requests";
const STATUS_LABEL = { pending: ["مستني", "Pending"], approved: ["اتوافق", "Approved"], declined: ["اترفض", "Declined"] };
const when = (d) => (d ? new Date(d).toISOString().replace("T", " ").slice(0, 16) : "—");

function register(web, { pool, page }) {
  const guard = (req, res, next) => (Authz.isManager(req.session.broker) ? next() : next("route"));
  const back = (v) => (typeof v === "string" && v.startsWith(PATH) && !v.startsWith("//") ? v : PATH);

  web.get("/access-requests", guard, async (req, res) => {
    const lang = langOf(req);
    const broker = req.session.broker;
    const p = Period.parse(req.query.period);
    const status = [...Queue.STATUSES, "all"].includes(req.query.status) ? req.query.status : "pending";
    const text = String(req.query.q || "").trim().slice(0, 60);
    const changed = req.query.changed === "1";
    const params = { period: p.key, status: status === "pending" ? "" : status, q: text, changed: changed ? "1" : "" };
    const pg = Period.pageOf(req.query.page);
    const win = changed ? { from: new Date(Date.now() - 24 * 3600 * 1000), to: new Date() } : { from: p.from, to: p.to };
    const [sum, out] = await Promise.all([Queue.summary(pool, broker, p), Queue.list(pool, broker, { ...win, status, q: text, offset: pg.offset, limit: pg.size })]);
    const here = `${PATH}${Period.qs(params, { page: pg.page > 1 ? pg.page : "" })}`;
    const act = (id, decision, label, cls = "") =>
      html`<form method="post" action="${PATH}/${id}" class="row"><input type="hidden" name="_csrf" value="${req.session.csrf}"><input type="hidden" name="back" value="${here}">${Kit.button({ type: "submit", variant: cls === "secondary" ? "quiet" : "main", name: "decision", value: decision, label })}</form>`;
    const n = sum.cur;
    const b = sum.prev;
    const statusTabs = UI.tabBar(L(lang, "حالة الطلب", "Request status"), [
      [PATH + Period.qs(params, { status: "", page: "" }), html`${L(lang, "مستني", "Pending")}${sum.pending ? html` <b>${sum.pending}</b>` : ""}`, status === "pending", { status: "pending" }],
      [PATH + Period.qs(params, { status: "approved", page: "" }), L(lang, "اتوافق", "Approved"), status === "approved", { status: "approved" }],
      [PATH + Period.qs(params, { status: "declined", page: "" }), L(lang, "اترفض", "Declined"), status === "declined", { status: "declined" }],
      [PATH + Period.qs(params, { status: "all", page: "" }), L(lang, "الكل", "All"), status === "all", { status: "all" }]
    ], { cls: "access-status", data: { queue: "" } });
    const requestCard = (r) => {
      const name = r.broker_name || L(lang, "عضو في الفريق", "Team member");
      return html`<article class="ui-card access-request" data-request="${r.id}">
        <div class="access-request-main"><div class="access-request-person"><strong>${name}</strong><span class="ui-card-sub">${L(lang, "طلب بيانات الوحدة", "Requested private details")}</span></div>
          <a class="access-request-unit" href="/app/units/${encodeURIComponent(r.code)}#access">${L(lang, "وحدة", "Unit")} ${r.code}</a>
        </div>
        <div class="access-request-meta"><span class="ui-pill ${r.status === "pending" ? "warn" : r.status === "approved" ? "ok" : "bad"}">${L(lang, STATUS_LABEL[r.status][0], STATUS_LABEL[r.status][1])}</span>
          <time class="ui-card-sub" datetime="${new Date(r.created_at).toISOString()}">${when(r.created_at)}</time>${r.decided_by_name ? html`<span class="ui-card-sub">${L(lang, "ردّ", "Answered by")} ${r.decided_by_name}</span>` : ""}</div>
        ${r.status === "pending" && sum.canAnswer ? html`<div class="access-request-actions">${act(r.id, "approve", L(lang, "وافق على الطلب", "Approve request"))}${act(r.id, "decline", L(lang, "ارفض الطلب", "Decline request"), "secondary")}</div>` : ""}
      </article>`;
    };
    const empty = !out.rows.length
      ? emptyState({
        lang,
        total0: true,
        retry: false,
        text: html`<strong>${L(lang, text || changed ? "مفيش طلبات مطابقة" : status === "pending" ? "مفيش طلبات مستنية" : "مفيش طلبات هنا", text || changed ? "No matching requests" : status === "pending" ? "No requests waiting" : "No requests here")}</strong><br>${L(lang, text || changed ? "جرّب تغيّر البحث أو الفلتر علشان تلاقي الطلب اللي بتدور عليه." : status === "pending" ? "لما بروكر يطلب بيانات وحدة خاصة، هتلاقي طلبه هنا وتقدر ترد عليه." : "الطلبات اللي حالتها كده هتظهر هنا.", text || changed ? "Try changing the search or filter to find the request." : status === "pending" ? "When a broker asks for a unit's private details, their request will appear here for you to answer." : "Requests with this status will appear here.")}`,
        action: text || changed || status !== "pending"
          ? Kit.button({ href: `${PATH}${Period.qs({ period: p.key })}`, variant: "quiet", label: L(lang, "امسح الفلاتر", "Clear filters") })
          : Kit.button({ href: "/app/units", variant: "quiet", label: L(lang, "افتح الوحدات", "Browse units") })
      }) : out.rows.map(requestCard);

    // Managers approve payment offers outside the developer's rules; the waiting ones are pointed to here.
    const offers = (await Offers.list(pool, broker, { status: "needs_approval" })).waiting || 0;
    return page(req, res, {
      title: L(lang, "طلبات كشف تفاصيل الوحدات", "Private data requests"),
      nav: "links",
      body: html`<section class="access-requests">
<header class="access-head">${Kit.pageHeading({ title: L(lang, "طلبات كشف تفاصيل الوحدات", "Private data requests"), description: L(lang, "راجع طلبات رؤية بيانات المالك والعنوان، وردّ عليها من مكان واحد.", "Review and answer requests to see owner and address details in one place.") })}</header>
${offers ? Kit.notice({ tone: "warn", data: { "offers-waiting": offers }, text: PayWords.fill(PayWords.t(lang).waitingCount, { n: offers }), action: Kit.button({ href: "/app/payment/offers?status=needs_approval", label: PayWords.t(lang).offers, variant: "quiet", size: "sm" }) }) : ""}
<details class="ui-card access-help" data-howto><summary>${L(lang, "إزاي أستخدم الصفحة دي؟", "How this page works")}</summary><p>${L(lang, "دي طلبات البروكرز لرؤية بيانات الوحدة الخاصة زي المالك والعنوان واللوكيشن. وافق أو ارفض، والبروكر بيتبلّغ. الموافقة بتفضل ٣٠ يوم.", "Brokers ask here to see private unit details such as the owner, address, and location. Approve or decline each request; the broker is notified. Approval lasts 30 days.")}</p>
${sum.canAnswer ? "" : html`<p class="ui-card-sub">${L(lang, "المديرين بيردوا على الطلبات؛ صاحب الشركة بيرد لو مفيش مدير.", "Managers answer requests; the agency owner answers when there is no manager.")}</p>`}</details>
${Period.tabs(PATH, params, p.key, lang)}
<section class="ui-kpis access-kpis" data-summary aria-label="${L(lang, "ملخص الطلبات", "Request summary")}">
${UI.kpi({ label: L(lang, "طلبات", "Asked"), value: n.asked, delta: Period.change(n.asked, b.asked, lang) })}${UI.kpi({ label: L(lang, "اتوافق", "Approved"), value: n.approved, delta: Period.change(n.approved, b.approved, lang) })}${UI.kpi({ label: L(lang, "اترفض", "Declined"), value: n.declined, delta: Period.change(n.declined, b.declined, lang) })}${UI.kpi({ label: L(lang, "متوسط وقت الرد (ساعة)", "Average answer time (h)"), value: n.hours ?? "—" })}
</section>
<div class="access-queue-head"><h2>${L(lang, "قائمة الطلبات", "Request queue")}</h2><span class="ui-pill ${sum.pending ? "warn" : "ok"}">${sum.pending} ${L(lang, "مستني", "waiting")}${sum.oldestHours != null ? ` · ${L(lang, `الأقدم من ${sum.oldestHours} ساعة`, `oldest ${sum.oldestHours} h`)}` : ""}</span></div>
${statusTabs}
${UI.filterBar({ action: PATH, hidden: { period: p.key, status: status === "pending" ? "" : status }, submit: L(lang, "فلتر", "Apply filters"), data: { filters: "" }, cls: "access-filters", fields: [
  UI.field(L(lang, "كود الوحدة أو اسم البروكر", "Unit code or broker"), html`<input type="search" name="q" value="${text}" maxlength="60" placeholder="${L(lang, "كود الوحدة أو اسم البروكر", "Unit code or broker")}">`),
  html`<label class="ui-field access-changed"><span>${L(lang, "التغيير", "Activity")}</span><span class="access-check"><input type="checkbox" name="changed" value="1"${changed ? raw(" checked") : ""}> ${L(lang, "اتغير آخر يوم", "Changed in the last day")}</span></label>`
] })}
<section class="access-list" data-requests aria-live="polite">${empty}</section>
${Period.pager(PATH, params, pg, out.total, lang)}</section>`
    });
  });

  web.post("/access-requests/:id", guard, async (req, res) => {
    const id = /^\d{1,12}$/.test(req.params.id) ? Number(req.params.id) : null;
    if (id && ["approve", "decline"].includes(req.body.decision)) await Queue.answer(pool, req.session.broker, id, req.body.decision === "approve");
    return res.redirect(303, back(req.body.back));
  });
}

module.exports = { register };
