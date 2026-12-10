// web/routes/adminBoard.js — The CRM owner's board (/app/owner/board): seven tabs read from stored results. Opening the
// board never runs the heavy queries; each tab shows when it was last computed and has its own refresh button (cooldown
// in services/adminBoard.js). Owner only: anyone else gets the ordinary 404. Numbers only, no client names or phones.
"use strict";

const AdminBoard = require("../../services/adminBoard");
const Dash = require("../../services/dashboards");
const { html } = require("../html");
const Charts = require("../views/charts");

const TAB_LABELS = {
  overview: ["نظرة عامة", "Overview"],
  money: ["الفلوس", "Money"],
  ai: ["الذكاء الاصطناعي", "AI"],
  performance: ["الأداء والتأخير", "Performance and delays"],
  search: ["جودة البحث", "Search quality"],
  agencies: ["الشركات", "Agencies"],
  operations: ["التشغيل", "Operations"],
  health: ["الصحة والتحميل", "Health and import"],
  content: ["المحتوى", "Content"]
};
// The five views across the top; each opens on its first tab and lists the others as a second row.
const VIEW_LABELS = { today: ["النهاردة", "Today"], agencies: ["الشركات", "Agencies"], money: ["الفلوس", "Money"], health: ["الصحة", "Health"], content: ["المحتوى", "Content"] };
const viewOf = (tab) => Object.keys(AdminBoard.VIEWS).find((v) => AdminBoard.VIEWS[v].includes(tab)) || "today";
const { L } = require("../../lib/copy");
const langOf = (req) => (req.session.broker.preferred_lang === "en" ? "en" : "ar");
const num = (n) => Number(n || 0).toLocaleString("en-US", { maximumFractionDigits: 2 });
const when = (iso) => (iso ? `${new Date(iso).toLocaleString("en-GB", { timeZone: "Africa/Cairo", hour12: false })} (Cairo)` : "—");
const notFound = (req, res, page) =>
  page(req, res, { title: L(langOf(req), "غير موجود", "Not found"), body: html`<div class="card"><h1>🔍 ${L(langOf(req), "الصفحة غير موجودة", "Page not found")}</h1><p><a class="btn secondary small" href="/app/">${L(langOf(req), "الرئيسية", "Home")}</a></p></div>` }, 404);

const kv = (pairs, lang) => html`<table class="kv"><tbody>${pairs.map(([k, v]) => html`<tr><th>${k}</th><td>${num(v)}</td></tr>`)}</tbody></table>`;
const table = (heads, rows, lang) => (rows.length
  ? html`<div class="table-wrap"><table><thead><tr>${heads.map((h) => html`<th>${h}</th>`)}</tr></thead><tbody>${rows.map((r) => html`<tr>${r.map((c) => html`<td>${c}</td>`)}</tr>`)}</tbody></table></div>`
  : html`<p class="muted">${L(lang, "مفيش بيانات في الفترة دي.", "No data in this period.")}</p>`);

function trialFunnel(trials, lang) {
  const tierName = (tier) => tier === "team" ? L(lang, "فريق", "Team") : L(lang, "سولو", "Solo");
  const withRate = (n, denominator) => denominator ? `${num(n)} / ${num(denominator)} (${num(100 * n / denominator)}%)` : "—";
  return html`<section class="card" id="trial-funnel">
    <h3>${L(lang, "متابعة التجارب", "Trial funnel")}</h3>
    <p class="muted">${L(lang, "الأرقام حسب تاريخ قبول كل محاولة تسجيل على الموقع. أول استخدام يعني بحث أو إضافة وحدة أو ليد أو استخدام ميزة مسجّلة. نشاط اليوم السابع بيتحسب للتجارب اللي عدى عليها ٧ أيام قبل ما تخلص أو تتحول لاشتراك مدفوع.", "Grouped by the date of each accepted website sign-up attempt. First use means a search, a unit or lead created, or a successful tracked feature action. Day 7 includes agencies that stayed on trial for seven full days.")}</p>
    ${table([
      L(lang, "التجربة", "Trial"), L(lang, "الأيام", "Days offered"), L(lang, "الرصيد", "Credits offered"),
      L(lang, "التسجيلات", "Sign-ups"), L(lang, "بدأوا على تيليجرام", "Started on Telegram"), L(lang, "أكدوا الرقم", "Verified"),
      L(lang, "أول استخدام", "First use"), L(lang, "نشاط اليوم السابع", "Day 7 active"),
      L(lang, "زميل بدأ يستخدم", "Teammate joined"), L(lang, "دفعوا لباقـة", "Paid subscription")
    ], trials.cohorts.map((r) => [
      tierName(r.tier), num(r.offered_days), num(r.offered_credits), num(r.started), withRate(r.opened, r.started),
      withRate(r.verified, r.opened), withRate(r.activated, r.verified), withRate(r.day7, r.day7_eligible),
      r.tier === "team" ? withRate(r.teammate, r.verified) : "—", withRate(r.paid, r.verified)
    ]), lang)}
    <p class="muted small">${L(lang, "الزميل بيتحسب لما يربط تيليجرام أو يستخدم ميزة مسجّلة خلال التجربة. الاشتراك المدفوع بيتحسب لحد وقت تحديث التقرير.", "A teammate counts after linking Telegram or using a tracked feature during the trial. Confirmed subscription payments count through the report refresh time.")}</p>
    <h4>${L(lang, "استخدام المميزات أثناء التجربة", "Feature use during the trial")}</h4>
    ${table([
      L(lang, "التجربة", "Trial"), L(lang, "الحدث", "Event"), L(lang, "الشركات", "Agencies"),
      L(lang, "المحاولات", "Events"), L(lang, "المحاولات اللي فشلت", "Failed")
    ], trials.features.map((r) => [tierName(r.tier), r.event, num(r.agencies), num(r.uses), num(r.failed)]), lang)}
  </section>`;
}

function tabBody(tab, data, lang, { agency = "", days = 7 } = {}) {
  if (tab === "health") {
    const i = data.imports;
    const pc = (v) => (v === null || v === undefined ? "—" : `${v}%`);
    return html`${data.trials ? trialFunnel(data.trials, lang) : ""}<div class="charts">${Charts.bars(data.series, "active_brokers", { title: L(lang, "بروكرز نشطين كل يوم", "Active brokers per day"), lang })}
${Charts.bars(data.series, "units", { title: L(lang, "وحدات جديدة", "New units"), lang })}
${Charts.bars(data.series, "leads", { title: L(lang, "ليدز جديدة", "New leads"), lang })}
${Charts.bars(data.series, "ai_calls", { title: L(lang, "مكالمات الذكاء", "AI calls"), lang })}
${Charts.bars(data.series, "errors", { title: L(lang, "أخطاء", "Errors"), lang })}</div>
<h3>${L(lang, "الأخطاء حسب المصدر", "Errors by source")}</h3>
${table([L(lang, "المصدر", "Source"), L(lang, "مرات", "Times"), ""], data.errorsBySource.map((x) => [x.source, num(x.n), html`<a class="secondary button small" href="/app/failures">${L(lang, "افتح", "Open")}</a>`]), lang)}
<h3>${L(lang, "تحميل واتساب", "WhatsApp import")}</h3>
${kv([[L(lang, "بوستات اتقرت", "Posts read"), i.posts], [L(lang, "القارئ العادي كفى %", "Parser alone was enough %"), pc(i.parserCompletePct)], [L(lang, "اتستخدم الذكاء %", "AI used %"), pc(i.aiUsedPct)], [L(lang, "فشل الذكاء %", "AI failed %"), pc(i.aiErrorPct)], [L(lang, "اتفاق الذكاء والقارئ %", "AI and parser agree %"), pc(i.agreePct)], [L(lang, "صفوف اتعدلت في المراجعة %", "Rows edited in review %"), pc(i.editedPct)], [L(lang, "مرات الحفظ", "Saves"), i.applies], [L(lang, "صفوف محفوظة", "Rows saved"), i.rows]], lang)}
<h3>${L(lang, "خانات اختلفوا فيها", "Cells they differ on")}</h3>
${table([L(lang, "الخانة", "Cell"), L(lang, "اختلاف", "Differ"), L(lang, "اتفاق %", "Agree %")], i.differCells.map((c) => [c.cell, num(c.differ), pc(c.agreePct)]), lang)}
<h3>${L(lang, "خانات اتصلحت يدويًا", "Cells people corrected")}</h3>
${table([L(lang, "الخانة", "Cell"), L(lang, "مرات", "Times")], i.cellsCorrected.map((c) => [c.cell, num(c.times)]), lang)}
<h3>${L(lang, "خطوات التحميل", "Import steps")}</h3>
${table([L(lang, "الخطوة", "Step"), L(lang, "مرات", "Times"), L(lang, "نجح %", "OK %"), "p50 ms", "p95 ms"], i.steps.map((s) => [s.step, num(s.n), pc(s.okPct), num(s.p50), num(s.p95)]), lang)}
<h3>${L(lang, "أخطاء الخطوات", "Step errors")}</h3>
${table([L(lang, "الخطوة", "Step"), L(lang, "الكود", "Code"), L(lang, "مرات", "Times")], i.stepErrors.map((s) => [s.step, s.error_code, num(s.n)]), lang)}
<h3>${L(lang, "التطبيق", "App")}</h3>
${table([L(lang, "الحدث", "Event"), L(lang, "مرات", "Times"), L(lang, "نجح %", "OK %")], i.app.map((e) => [e.event, num(e.n), pc(e.okPct)]), lang)}`;
  }
  if (tab === "content") {
    const row = (label, n, href, cta) => [label, num(n), n ? html`<a class="secondary button small" href="${href}">${cta}</a>` : ""];
    return table([L(lang, "البند", "Item"), L(lang, "العدد", "Count"), ""], [
      row(L(lang, "أماكن مستنية موافقة", "Places waiting for approval"), data.placesWaiting, "/app/owner/queue", L(lang, "راجع", "Review")),
      row(L(lang, "بلاغات بحث مفتوحة", "Open search reports"), data.openReports, "/app/owner/searches", L(lang, "راجع", "Review")),
      row(L(lang, "كلمات جديدة مستنية", "New words waiting"), data.newWords, "/app/owner/searches", L(lang, "راجع", "Review")),
      row(L(lang, "مشاريع في المكتبة", "Projects in the library"), data.libraryProjects, "/app/owner/library", L(lang, "افتح", "Open"))
    ], lang);
  }
  if (tab === "overview") {
    const adoption = data.adoption;
    const featureNames = {
      search: L(lang, "البحث", "Search"),
      unit_saved: L(lang, "حفظ وحدة", "Unit saved (web or app)"),
      app_import: L(lang, "استيراد من واتساب", "Unit saved from WhatsApp import (app)"),
      web_import: L(lang, "الاستيراد", "Import applied (web)"),
      ad_studio: L(lang, "إعلانات اتنسخت أو اتشاركت", "Ads copied or shared"),
      lead_created: L(lang, "تسجيل ليد", "Lead created")
    };
    return html`${kv([[L(lang, "المدفوع (ج.م)", "Paid in (EGP)"), data.paidInEgp], [L(lang, "تكلفة الذكاء (ج.م تقريبًا)", "AI cost (EGP, est.)"), data.aiEgp], [L(lang, "مكالمات الذكاء", "AI calls"), data.aiCalls], [L(lang, "شركات نشطة", "Active agencies"), data.agencies], [L(lang, "بروكرز نشطين", "Active brokers"), data.brokers], [L(lang, "وحدات جديدة", "New units"), data.units], [L(lang, "ليدز جديدة", "New leads"), data.leads], [L(lang, "أخطاء", "Errors"), data.errors]], lang)}
${adoption ? html`<h3>${L(lang, "استخدام المميزات", "Feature adoption")}</h3>
<p class="muted small">${L(lang, "الحسابات المفعّلة", "Enabled broker accounts")} ${num(adoption.enabled)}. ${L(lang, "الاستخدام المتكرر يغطي الفترة دي واللي قبلها.", "Repeat use means use in this period and the preceding period of the same length.")}</p>
${table([L(lang, "المميزة", "Feature"), L(lang, "بروكرز", "Brokers"), L(lang, "شركات", "Agencies"), L(lang, "استخدام متكرر", "Repeat brokers")],
  adoption.features.map((r) => [featureNames[r.feature], num(r.brokers), num(r.agencies), num(r.returned)]), lang)}` : ""}`;
  }
  if (tab === "money") {
    return html`${kv([[L(lang, "المدفوع (ج.م)", "Paid in (EGP)"), data.paidInEgp], [L(lang, "تكلفة الذكاء (ج.م)", "AI cost (EGP)"), data.aiEgp], [L(lang, "تكاليف ثابتة (ج.م)", "Fixed costs (EGP)"), data.fixedEgp], [L(lang, "الصافي (ج.م)", "Net (EGP)"), data.netEgp], [L(lang, "مدفوعات مستنية", "Payments waiting"), data.pendingPayments]], lang)}
<p class="muted small">${data.note}</p>`;
  }
  if (tab === "ai") {
    const list = data.agencies.filter((a) => !agency || a.id === agency);
    return html`${kv([[L(lang, "إجمالي تقريبي (دولار)", "Total (USD, est.)"), data.totalUsd], [L(lang, "إجمالي (ج.م)", "Total (EGP)"), data.totalEgp], [L(lang, "مكالمات", "Calls"), data.totalCalls]], lang)}
<h3>${L(lang, "الحصة من الباقة لكل شركة", "Quota used per agency")}</h3>
${table([L(lang, "الشركة", "Agency"), L(lang, "الباقة", "Plan"), L(lang, "مكالمات", "Calls"), L(lang, "فشل", "Failed"), L(lang, "ج.م", "EGP"), L(lang, "نسبة من الإجمالي", "Share %"), L(lang, "الباقة المستخدمة", "Quota used"), L(lang, "نسبة الباقة", "Quota %")],
    list.map((a) => [a.name, a.plan, num(a.calls), num(a.failed), num(a.egp), `${a.sharePct}%`, `${num(a.quotaUsed)} / ${num(a.quotaTotal)}`, `${a.quotaPct}%`]), lang)}
<h3>${L(lang, "أكتر إجراءات بتكلف", "Most expensive actions")}</h3>
${table([L(lang, "الإجراء", "Action"), L(lang, "مكالمات", "Calls"), L(lang, "ج.م", "EGP"), L(lang, "نسبة %", "Share %"), L(lang, "نسبة التوكنز من الكاش", "Cached input %")], data.actions.map((x) => [x.action, num(x.calls), num(x.egp), `${x.sharePct}%`, x.cachedPct == null ? "—" : `${x.cachedPct}%`]), lang)}`;
  }
  if (tab === "performance") {
    return html`<h3>${L(lang, "الصفحات والطلبات (ms)", "Web routes (ms)")}</h3>
${table([L(lang, "المسار", "Route"), L(lang, "طلبات", "Requests"), L(lang, "أخطاء", "Errors"), "avg ms", "p95 ms", "max ms"], (data.routes || []).map((x) => [x.name, num(x.runs), num(x.errors), num(x.avgMs), x.p95Ms == null ? "—" : num(x.p95Ms), num(x.maxMs)]), lang)}
<h3>${L(lang, "المهام المجدولة (ms)", "Scheduled jobs (ms)")}</h3>
${table([L(lang, "المهمة", "Job"), L(lang, "تشغيلات", "Runs"), L(lang, "أخطاء", "Errors"), "avg ms", "p95 ms", "max ms"], (data.jobs || []).map((x) => [x.name, num(x.runs), num(x.errors), num(x.avgMs), x.p95Ms == null ? "—" : num(x.p95Ms), num(x.maxMs)]), lang)}
<h3>${L(lang, "متوسط الوقت لكل مرحلة (ms)", "Average time per stage (ms)")}</h3>
${kv(Object.entries(data.avgMs || {}).map(([k, v]) => [k, v]), lang)}
<h3>${L(lang, "وقت تجهيز الصور والفلايرات (p95 ms)", "Image and flyer stages (p95 ms)")}</h3>
${kv(Object.entries(data.mediaP95Ms || {}).map(([k, v]) => [k, v]), lang)}
<h3>${L(lang, "مراحل البحث بالصوت", "Voice search stages")}</h3>
${table([L(lang, "المرحلة", "Stage"), L(lang, "النتيجة", "Outcome"), L(lang, "العدد", "Count"), "p95 ms"], (data.voiceStages || []).map((x) => [x.stage, x.outcome, num(x.calls), x.p95_ms == null ? "—" : num(x.p95_ms)]), lang)}
<h3>${L(lang, "الإجراءات", "Actions")}</h3>
${table([L(lang, "الإجراء", "Action"), L(lang, "مكالمات", "Calls"), L(lang, "فشل %", "Error %"), L(lang, "أخطاء", "Errors"), L(lang, "مرفوض", "Refusals"), "p50 ms", "p95 ms"], data.byAction.map((x) => [x.action, num(x.calls), x.errorPct == null ? "—" : `${x.errorPct}%`, num(x.failed), num(x.refused ?? 0), num(x.p50Ms), num(x.p95Ms)]), lang)}`;
  }
  if (tab === "search") {
    return html`${kv([[L(lang, "بحثات", "Searches"), data.total], [L(lang, "من غير نتيجة", "No result"), data.noResult], [L(lang, "القارئ والذكاء اختلفوا", "Quick reader and AI disagreed"), data.disagreed], [L(lang, "سألها البوت عن كلمة", "Bot asked about a word"), data.asked], [L(lang, "تهجئة قريبة اتقبلت", "Close spellings accepted"), data.guessed], [L(lang, "فشل قراءة الذكاء", "AI read failed"), data.aiErrors], [L(lang, "بلاغات", "Reports"), data.reports]], lang)}
<h3>${L(lang, "كلمات البوت سألها", "Words the bot asked about")}</h3>
${table([L(lang, "الكلمة", "Word"), L(lang, "مرات", "Times")], data.askedWords.map((x) => [x.w, num(x.n)]), lang)}
<h3>${L(lang, "فلاتر اختلف عليها", "Filters they disagreed on")}</h3>
${table([L(lang, "الفلتر", "Filter"), L(lang, "مرات", "Times")], data.disagreedFilters.map((x) => [x.f, num(x.n)]), lang)}
<h3>${L(lang, "تهجئات قريبة اتقبلت", "Close spellings accepted")}</h3>
${table([L(lang, "المكتوب", "Typed"), L(lang, "اتقرى على إنه", "Read as"), L(lang, "مرات", "Times")], data.guessedSpellings.map((x) => [x.typed, x.as, num(x.n)]), lang)}`;
  }
  if (tab === "agencies") {
    return table([L(lang, "الشركة", "Agency"), L(lang, "الباقة", "Plan"), L(lang, "بروكرز", "Brokers"), L(lang, "نشطين", "Active"), L(lang, "وحدات", "Units"), L(lang, "ليدز", "Leads"), L(lang, "ذكاء (ج.م)", "AI (EGP)"), L(lang, "آخر نشاط", "Last active"), ""],
      data.filter((a) => !agency || a.id === agency).map((a) => [a.name, a.plan, num(a.brokers), num(a.activeBrokers), num(a.units), num(a.leads), num(a.aiEgp), when(a.lastActive), html`<a class="secondary button small" href="${link("ai", days, a.id)}">${L(lang, "استخدام الذكاء", "AI use")}</a>`]), lang);
  }
  return kv([[L(lang, "أخطاء مفتوحة", "Open errors"), data.openErrors], [L(lang, "بلاغات مفتوحة", "Open reports"), data.openReports], [L(lang, "مدفوعات مستنية", "Payments waiting"), data.pendingPayments], [L(lang, "طلبات رصيد مستنية", "Credit requests waiting"), data.pendingCreditRequests], [L(lang, "تسجيلات مستنية", "Sign-ups waiting"), data.pendingSignups]], lang);
}

const PATH = "/app/owner/board";
const link = (tab, days, agency) => `${PATH}?tab=${tab}&days=${days}${agency ? `&agency=${agency}` : ""}`;

function register(web, { pool, page }) {
  const ownerOnly = (handler) => async (req, res) => {
    if (!Dash.isOwner(req.session.broker)) return notFound(req, res, page);
    return handler(req, res, langOf(req));
  };
  // ?tab= names a stored tab; ?view= names one of the five views and opens on its first tab.
  const tabOf = (v, view) => (AdminBoard.TABS.includes(v) ? v : AdminBoard.VIEWS[view] ? AdminBoard.VIEWS[view][0] : "overview");
  const daysOf = (v) => (AdminBoard.PERIODS.includes(Number(v)) ? Number(v) : 7);

  const boardView = async (req, res, lang, { notice = null, status = 200, tab: tabIn = req.query.tab, days: daysIn = req.query.days } = {}) => {
    const tab = tabOf(tabIn, req.query.view);
    const days = daysOf(daysIn);
    const agency = /^[0-9a-f-]{36}$/i.test(String(req.query.agency || "")) ? String(req.query.agency) : "";
    const stored = await AdminBoard.readTab(pool, tab, days);
    const agencies = stored && tab === "ai" ? stored.data.agencies : [];
    const csrf = req.session.csrf;
    const money = tab === "money" ? await AdminBoard.listFixedCosts(pool) : [];
    const view = viewOf(tab);
    const nav = Object.keys(AdminBoard.VIEWS).map((v) => html`<a href="${link(AdminBoard.VIEWS[v][0], days, agency)}"${v === view ? html` aria-current="page"` : ""} data-view="${v}">${L(lang, VIEW_LABELS[v][0], VIEW_LABELS[v][1])}</a>`);
    const subnav = AdminBoard.VIEWS[view].length > 1 ? AdminBoard.VIEWS[view].map((t) => html`<a href="${link(t, days, agency)}"${t === tab ? html` aria-current="page"` : ""}>${L(lang, TAB_LABELS[t][0], TAB_LABELS[t][1])}</a>`) : null;
    const PERIOD_LABEL = { 1: [L(lang, "آخر ٢٤ ساعة", "Last 24 hours"), 1], 7: [L(lang, "٧ أيام", "7 days"), 7], 30: [L(lang, "٣٠ يوم", "30 days"), 30] };
    const periods = AdminBoard.PERIODS.map((d) => html`<a href="${link(tab, d, agency)}"${d === days ? html` aria-current="page"` : ""} data-period="${d}">${PERIOD_LABEL[d][0]}</a>`);
    const body = stored ? tabBody(tab, stored.data, lang, { agency, days }) : html`<p class="muted">${L(lang, "الرقم لسه متحسبش. دوس تحديث.", "Not computed yet. Press refresh.")}</p>`;
    const fixed = tab === "money" ? html`<section class="card" id="fixed-costs">
  <h3>${L(lang, "تكاليف ثابتة", "Fixed costs")}</h3>
  <form method="post" action="/app/owner/board/fixed-costs" class="row" data-fixed-cost>
    <input type="hidden" name="_csrf" value="${csrf}">
    <input type="month" name="month" required aria-label="${L(lang, "الشهر", "Month")}">
    <input name="label" required maxlength="120" placeholder="${L(lang, "مثال: Render", "e.g. Render")}" aria-label="${L(lang, "البند", "Label")}">
    <input name="amount" type="number" min="0" step="any" required placeholder="${L(lang, "ج.م", "EGP")}" aria-label="${L(lang, "المبلغ", "Amount")}">
    <button type="submit">${L(lang, "ضيف", "Add")}</button>
  </form>
  ${table([L(lang, "الشهر", "Month"), L(lang, "البند", "Label"), L(lang, "ج.م", "EGP"), ""], money.map((c) => [c.month, c.label, num(c.amount), html`<form method="post" action="/app/owner/board/fixed-costs/${c.id}/delete" data-confirm="${L(lang, "تمسح البند ده؟", "Delete this cost?")}"><input type="hidden" name="_csrf" value="${csrf}"><button type="submit" class="secondary">${L(lang, "امسح", "Delete")}</button></form>`]), lang)}
</section>` : "";
    const agencyPick = ["ai", "agencies"].includes(tab) ? html`<form method="get" action="${PATH}" class="row"><input type="hidden" name="tab" value="${tab}"><input type="hidden" name="days" value="${days}">
  <select name="agency" data-autosubmit aria-label="${L(lang, "الشركة", "Agency")}"><option value="">${L(lang, "كل الشركات", "All agencies")}</option>${agencies.map((a) => html`<option value="${a.id}"${a.id === agency ? html` selected` : ""}>${a.name}</option>`)}</select></form>` : "";
    const refresh = html`<form method="post" action="/app/owner/board/refresh" class="row"><input type="hidden" name="_csrf" value="${csrf}"><input type="hidden" name="tab" value="${tab}"><input type="hidden" name="days" value="${days}">
  <button type="submit" class="secondary">🔄 ${L(lang, "حدّث التبويب دي", "Refresh this tab")}</button>
  <span class="muted small">${L(lang, "آخر تحديث", "Last updated")}: <time>${stored ? when(stored.computedAt) : L(lang, "أبدًا", "never")}</time></span></form>`;
    return page(req, res, {
      title: L(lang, "لوحة المالك", "Owner board"), nav: "owner",
      body: html`<p><a class="btn secondary small" href="/app/owner">${L(lang, "→", "←")} ${L(lang, "متابعة التطبيق", "App tracking")}</a></p>
${notice || ""}
<nav class="seg" aria-label="${L(lang, "التبويبات", "Tabs")}">${nav}</nav>
${subnav ? html`<nav class="seg" aria-label="${L(lang, "الأقسام", "Sections")}" data-subnav>${subnav}</nav>` : ""}
<nav class="seg" aria-label="${L(lang, "الفترة", "Period")}">${periods}</nav>
<section class="card" data-board="${tab}">
  <div class="row">${agencyPick}${refresh}</div>
  ${body}
  ${fixed}
</section>`
    }, status);
  };

  web.get("/owner/board", ownerOnly((req, res, lang) => boardView(req, res, lang)));

  web.post("/owner/board/refresh", ownerOnly(async (req, res, lang) => {
    const tab = tabOf(req.body.tab);
    const r = await AdminBoard.refreshTab(pool, tab);
    const notice = r.error === "cooldown"
      ? html`<p class="card notice bad" role="alert">❌ ${L(lang, "اتحدّثت من شوية. استنى شوية وجرّب تاني.", "Refreshed a moment ago. Wait a bit and try again.")}</p>`
      : html`<p class="card notice ok" role="status">✅ ${L(lang, "اتحدّث.", "Refreshed.")}</p>`;
    return boardView(req, res, lang, { notice, status: r.error ? 429 : 200, tab, days: req.body.days });
  }));

  web.post("/owner/board/fixed-costs", ownerOnly(async (req, res, lang) => {
    const r = await AdminBoard.addFixedCost(pool, { month: req.body.month, label: req.body.label, amount: req.body.amount });
    const notice = r.error
      ? html`<p class="card notice bad" role="alert">❌ ${L(lang, "راجع الشهر والبند والمبلغ.", "Check the month, label and amount.")}</p>`
      : html`<p class="card notice ok" role="status">✅ ${L(lang, "اتضاف.", "Added.")}</p>`;
    return boardView(req, res, lang, { notice, status: r.error ? 422 : 200, tab: "money", days: req.body.days });
  }));

  web.post("/owner/board/fixed-costs/:id/delete", ownerOnly(async (req, res, lang) => {
    if (!/^[0-9a-f-]{36}$/i.test(req.params.id)) return notFound(req, res, page);
    const gone = await AdminBoard.deleteFixedCost(pool, req.params.id);
    const notice = gone
      ? html`<p class="card notice ok" role="status">✅ ${L(lang, "اتمسح.", "Deleted.")}</p>`
      : html`<p class="card notice bad" role="alert">❌ ${L(lang, "مش لاقيه.", "Not found.")}</p>`;
    return boardView(req, res, lang, { notice, status: gone ? 200 : 404, tab: "money" });
  }));
}

module.exports = { register };
