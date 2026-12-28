// web/routes/sources.js — "Lead sources" (managers, /app/sources): per source and period, leads, deals and commission, plus the
// automatic Facebook sources. What was spent is in campaigns (services/campaigns.js).
"use strict";

const Sources = require("../../services/leadSources");
const Intake = require("../../services/leadIntake");
const Stages = require("../../domain/leadStages");
const Commission = require("../../domain/commission");
const Segments = require("../../domain/segments");
const { supportUrl } = require("../../services/onboarding");
const { html } = require("../html");
const Ui = require("../views/ui");
const Kit = require("../views/kit");

const { L } = require("../../lib/copy");
const langOf = (req) => (req.session.broker.preferred_lang === "en" ? "en" : "ar");
const money = (n, lang) => (n === null || n === undefined ? "—" : Commission.money(n, lang));

const ymd = (d) => d.toISOString().slice(0, 10);

/** The quick periods, as Cairo days: [key, from, to, Arabic, English]. */
function presets(now = new Date()) {
  const today = Stages.cairoDay(now);
  const [y, m, d] = today.split("-").map(Number);
  const at = (year, month, day) => ymd(new Date(Date.UTC(year, month - 1, day)));
  return [
    ["month", at(y, m, 1), today, "الشهر ده", "This month"],
    ["last-month", at(y, m - 1, 1), at(y, m, 0), "الشهر اللي فات", "Last month"],
    ["7", at(y, m, d - 6), today, "آخر 7 أيام", "Last 7 days"],
    ["30", at(y, m, d - 29), today, "آخر 30 يوم", "Last 30 days"],
    ["90", at(y, m, d - 89), today, "آخر 90 يوم", "Last 90 days"],
    ["year", at(y, 1, 1), today, "السنة دي", "This year"]
  ];
}

const OUTCOMES = {
  created: ["ليد جديد", "New lead"],
  merged: ["اتضاف لليد موجود", "Added to an existing lead"],
  colleague: ["مع زميل", "With a colleague"],
  repeat: ["اتبعت تاني (اتجاهل)", "Sent again (ignored)"],
  erased_before: ["اتمسح قبل كده", "Erased before"],
  invalid: ["الرقم مش مظبوط", "Invalid phone"],
  test: ["تجربة", "Test"],
  error: ["خطأ مؤقت", "Temporary error"]
};

/** Transparent 3-option card shown before any Facebook Page is connected. */
function facebookSetupCard(lang) {
  const T = (ar, en) => L(lang, ar, en);
  const support = supportUrl() || "/app/settings#support";
  return html`<section class="ui-card stack" id="facebook-leads-setup">
  <h2>${T("ليدز فيسبوك وإنستجرام", "Facebook & Instagram leads")}</h2>
  <div class="stack">
    <div class="stack">
      <div class="row between"><strong>${T("1. استورد من فيسبوك دلوقتي", "1. Import from Facebook now")}</strong><span class="ui-pill">${T("بنفسك · في دقايق", "Self-serve · In minutes")}</span></div>
      <p class="muted">${T("نزّل ملف الليدز من Meta Leads Center وارفعه هنا — من غير أي صلاحية على صفحتك.", "Download your leads from Meta Leads Center and upload them here — no Page access needed.")}</p>
      <p>${Kit.button({ href: "/app/leads/import", label: T("استورد ليدز", "Import leads"), size: "sm" })}</p>
    </div>
    <hr>
    <div class="stack">
      <div class="row between"><strong>${T("2. ربط مباشر تلقائي (بمساعدة الدعم)", "2. Live auto-sync (Assisted setup)")}</strong><span class="ui-pill">${T("متاح الآن", "Available now")}</span></div>
      <p class="muted">${T("الليدز توصل تلقائياً أول ما العميل يبعت الفورم. فريقنا بيربط صفحتك معاك في ~10 دقايق (صلاحية لليدز فقط، وتقدر تلغيها في أي وقت).", "Leads arrive automatically the moment someone submits your form. Our team connects your Page with you in ~10 minutes (Leads-only access, revocable anytime).")}</p>
      <p>${Kit.button({ href: support, label: T("اطلب مساعدة للربط", "Request setup"), variant: "quiet", size: "sm" })}</p>
    </div>
    <hr>
    <div class="stack">
      <div class="row between"><strong>${T("3. الربط التلقائي بضغطة واحدة", "3. 1-Click Auto-Connect")}</strong><span class="ui-pill">${T("قريباً", "Coming soon")}</span></div>
      <p class="muted">${T("الربط الذاتي بفيسبوك مستني حالياً توثيق الشركة ومراجعة Meta الرسمية للتطبيق.", "Self-serve Facebook login is waiting on Meta's business verification and app review.")}</p>
    </div>
  </div>
  <p><a href="/app/guide?page=facebook-leads">${T("اقرأ الدليل الكامل والأمان وروابط فيسبوك الرسمية", "Read the full guide, safety & Meta official docs")}</a></p>
</section>`;
}

/** L7: the agency's automatic sources (Facebook lead ads) and their newest requests (no phones). */
function intakeSection(intakes, log, lang) {
  if (!intakes.length) return facebookSetupCard(lang);
  const at = (d) => (d ? Stages.toCairoLocal(d).replace("T", " ") : "—");
  return html`<section class="ui-card" id="intake">
  <h2>${L(lang, "مصادر أوتوماتيك", "Automatic sources")}</h2>
  ${intakes.filter(i => i.status === "disconnected" && !i.revoked_at).map(i => {
    const reason = (Intake.REASONS[i.disconnect_reason] || Intake.REASONS.token_invalid)[lang === "en" ? 1 : 0];
    const support = supportUrl();
    return html`<div class="ui-card ui-notice bad" id="intake-${i.id}" data-intake-detail data-intake-banner>
      <h3>${i.name} · ${L(lang, "ربط فيسبوك وقف", "Facebook connection stopped")}</h3>
      <p>${reason} ${L(lang, "الليدز الجديدة من الصفحة مش هتوصل لحد ما الربط يرجع.", "New leads will not arrive until the connection is restored.")}</p>
      <p>${L(lang, "ابعت لدعم وحدات هب توصّل الصفحة تاني.", "Ask Wehdat Hub support to reconnect the Page.")}</p>
      ${Kit.button({ href: support || "/app/settings#support", variant: "quiet", label: L(lang, "تواصل مع الدعم لإعادة الربط", "Contact support to reconnect") })}
    </div>`;
  })}
  <div class="scroll"><table>
  <thead><tr><th>${L(lang, "الاسم", "Name")}</th><th>${L(lang, "المصدر", "Source")}</th><th>${L(lang, "آخر ليد", "Last lead")}</th><th>${L(lang, "30 يوم", "30 days")}</th></tr></thead>
  <tbody>${intakes.map((i) => html`<tr data-intake="${i.id}"><td>${i.name}${i.revoked_at ? html` <span class="muted">(${L(lang, "متوقف", "stopped")})</span>` : i.status === "disconnected" ? html` <span class="bad">(${L(lang, "واقف", "disconnected")})</span>` : ""}</td><td>${Stages.sourceLabel(i.source, lang)}</td><td dir="ltr">${at(i.last_lead_at)}</td><td>${i.created_30}${i.failed_30 ? html` · <span class="bad">${i.failed_30} ${L(lang, "فشل", "failed")}</span>` : ""}</td></tr>`)}</tbody></table></div>
  ${intakes.some(i => !i.revoked_at && i.status !== "disconnected" && i.failed_recent > 0) ? html`<div id="intake-failures">
    <h3>${L(lang, "طلبات ليدز فشلت آخر 24 ساعة", "Failed lead submissions in the last 24 hours")}</h3>
    <ul>${intakes.filter(i => !i.revoked_at && i.status !== "disconnected" && i.failed_recent > 0).map(i => html`<li>${i.name} · ${i.failed_recent}</li>`)}</ul>
    <a href="${supportUrl() || "/app/settings#support"}">${L(lang, "تواصل مع الدعم لو المشكلة مستمرة", "Contact support if the issue continues")}</a>
  </div>` : ""}
  ${log.length
    ? html`<h3>${L(lang, "آخر الطلبات", "Latest requests")}</h3><div class="scroll"><table>
  <thead><tr><th>${L(lang, "الوقت", "Time")}</th><th>${L(lang, "المصدر", "Source")}</th><th>${L(lang, "النتيجة", "Result")}</th><th>${L(lang, "الليد", "Lead")}</th></tr></thead>
  <tbody>${log.map((g) => html`<tr data-intake-log="${g.id}"><td dir="ltr">${at(g.received_at)}</td><td>${g.intake_name}</td><td>${(OUTCOMES[g.outcome] || [g.outcome, g.outcome])[lang === "en" ? 1 : 0]}</td>
    <td>${g.lead_ref ? html`<a href="/app/leads/L-${String(g.lead_ref).padStart(4, "0")}">L-${String(g.lead_ref).padStart(4, "0")}</a>` : g.phone_tail ? html`<span dir="ltr">…${g.phone_tail}</span>` : "—"}</td></tr>`)}</tbody></table></div>`
    : html`<p class="muted">${L(lang, "لسه مفيش طلبات.", "No requests yet.")}</p>`}
  <p class="muted">${L(lang, "لو مفيش ليدز من مصدر لعدد الأيام المحدد، بيوصلك تنبيه.", "If a source sends no leads for its set number of days, you get an alert.")}</p>
</section>`;
}

function sourcesPage(r, lang, { notice = null, intakes = [], log = [], solo = false } = {}) {
  const from = Stages.cairoDay(new Date(r.since));
  const to = Stages.cairoDay(new Date(Date.parse(r.until) - 1));
  // The lists behind a number: same source, same instants.
  const drill = (page, x, extra) => `/app/${page}?${new URLSearchParams({ ...extra, source: x.source, from: r.since, to: r.until })}`;
  const count = (n, href, what) => (n ? html`<a href="${href}" data-drill="${what}">${n}</a>` : n);
  const name = (s) => (s === Sources.NONE ? L(lang, "من غير مصدر", "No source") : Stages.sourceLabel(s, lang));
  const T = (ar, en) => L(lang, ar, en);
  const periods = presets().map(([, f, t, ar, en]) => [`/app/sources?from=${f}&to=${t}`, T(ar, en), f === from && t === to]);
  const rows = r.rows.slice().sort((a, b) => b.leads - a.leads);
  const leadsChart = Ui.hbars(rows.filter((x) => x.leads > 0).slice(0, 8).map((x) => ({ label: name(x.source), value: x.leads, text: String(x.leads) })), {
    title: T("الليدز حسب المصدر", "Leads by source"), name: "source-leads", heads: [T("المصدر", "Source"), T("ليدز", "Leads")], lang
  });
  const commLabel = solo ? T("عمولتي", "My commission") : T("عمولة الشركة", "Agency commission");
  return html`<div class="report-workspace">${Kit.pageHeading({ title: T("مصادر الليدز", "Lead sources"), glyph: "funnel" })}
${notice || ""}
${Ui.dateFilter({ action: "/app/sources", en: lang === "en", from, to, periods, data: { "source-filter": "" } })}
<div class="ui-kpis" data-kpis>${Ui.kpi({ label: T("ليدز", "Leads"), value: r.totals.leads })}${Ui.kpi({ label: T("صفقات محسوبة", "Counted deals"), value: r.totals.deals })}${Ui.kpi({ label: commLabel, value: money(r.totals.commission, lang) })}</div>
${!(r.totals.leads || r.totals.deals) ? Ui.card({ body: html`<div class="ui-empty" data-empty><p>${T("مفيش ليدز في الفترة دي لسه. سجّل أول ليد عشان تتابع المصادر والصفقات والعمولة.", "No leads in this period yet. Add a lead to start tracking sources, deals and commission.")}</p>${Kit.button({ href: "/app/leads/new", label: T("ضيف أول ليد", "Add your first lead") })}</div>` }) : ""}
${leadsChart ? Ui.card({ title: T("أعلى المصادر", "Top sources"), id: "source-chart", body: leadsChart }) : ""}
${Ui.card({ title: T("الأداء حسب المصدر", "Performance by source"), id: "source-performance", body: Ui.table({
  head: [T("المصدر", "Source"), T("ليدز", "Leads"), T("صفقات", "Deals"), commLabel],
  body: html`${r.rows.map((x) => html`<tr data-source="${x.source}"><td class="primary">${name(x.source)}</td><td class="num" data-label="${T("ليدز", "Leads")}">${count(x.leads, drill("leads", x, {}), "leads")}</td><td class="num" data-label="${T("صفقات", "Deals")}">${count(x.deals, drill("deals", x, { counted: "1" }), "deals")}</td><td class="num" data-label="${commLabel}">${money(x.commission, lang)}</td></tr>`)}`,
  foot: html`<tr data-total><th>${T("الإجمالي", "Total")}</th><th>${r.totals.leads}</th><th>${r.totals.deals}</th><th>${money(r.totals.commission, lang)}</th></tr>`
})})}
<p class="ui-muted">${T("الليدز: المسجّلة في الفترة. الصفقات: المحسوبة في الفترة (المشروعات عند التوقيع، والريسيل والإيجار بعد اكتمال التحصيل) مع ليد من المصدر.", "Leads are those added in this period. Deals are counted in this period (new projects when signed; resale and rent after full collection) and linked to a lead from the source.")}</p>
${intakeSection(intakes, log, lang)}</div>`;
}

function register(web, { pool, page }) {
  const render = async (req, res, extra = {}, status = 200) => {
    const lang = langOf(req);
    const broker = req.session.broker;
    if (broker.workspace && !Segments.allows(broker.workspace, "sources")) return res.status(403).type("text/plain").send(L(lang, "المصادر مش متاحة في الباقة", "Sources are unavailable on this plan"));
    // Nothing asked: this month so far. An old ?month= link still shows that whole month.
    const [, from, to] = presets()[0];
    const q = req.query;
    let r = await Sources.report(pool, req.session.broker, q.from || q.to ? { from: q.from, to: q.to } : q.month ? { month: q.month } : { from, to });
    if (r?.error) { status = 422; r = await Sources.report(pool, req.session.broker, { from, to }); }
    if (!r) return res.status(403).type("text/plain").send(L(lang, "للمديرين بس", "Managers only"));
    const agencyId = req.session.broker.agency_id;
    const [intakes, log] = await Promise.all([Intake.listForAgency(pool, agencyId), Intake.log(pool, agencyId, { limit: 20 })]);
    return page(req, res, { title: L(lang, "مصادر الليدز", "Lead sources"), body: sourcesPage(r, lang, { intakes, log, solo: broker.workspace?.mode === "solo", ...extra }) }, status);
  };

  web.get("/sources", (req, res) => render(req, res));
}

module.exports = { register };
