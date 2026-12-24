// web/routes/dashboard.js — The agency dashboard and leaderboard (7.2, managers: /app/dashboard) and the owner's tracking
// dashboard (5.4, OWNER_BROKER_IDS only: /app/owner; everyone else gets the ordinary 404). Numbers only: no client's name
// or phone appears on either page. Queries live in services/dashboards.js. The owner page also switches PDF and photo
// price-list reading on per agency with its monthly pages (Release B C5).
"use strict";

const Kit = require("../views/kit");

const { guidedEmpty } = require("../views/empty");
const Period = require("../../lib/period");

const PriceReading = require("../../services/priceReading");
const Credits = require("../../services/credits");
const Leases = require("../../services/leases");
const Targets = require("../../services/targets");
const Reading = require("../../domain/priceReading");
const { resolveInterval, MAX_FILTER_DAYS, thisYear } = require("../../domain/assistantRouter");
const Dash = require("../../services/dashboards");
const OwnerNeeds = require("../../services/ownerNeeds");
const OwnerNeedsView = require("../views/ownerNeeds");
const Onboarding = require("../../services/onboarding");
const Stages = require("../../domain/leadStages");
const Commission = require("../../domain/commission");
const Billing = require("../../services/billing");
const BillingNotices = require("../../services/billingNotices");
const Signup = require("../../services/signup");
const WaUsage = require("../../services/waUsage");
const WaIntake = require("../../services/waIntake");
const AppFixes = require("../../services/appFixes");
const { getConfig } = require("../../config");
const { switchField, choiceField } = require("../views/switches");
const PlaceReview = require("../../services/placeReview");
const Referrals = require("../../services/referrals");
const Intake = require("../../services/leadIntake");
const Plans = require("../../domain/plans");
const UI = require("../views/ui");
const AdminBoardView = require("./adminBoard");
const OwnerCharts = require("../views/ownerCharts");
const OwnerBar = require("../views/ownerBar");
const OwnerOverview = require("../../services/ownerOverview");
const OwnerOverviewView = require("../views/ownerOverview");
const Phone = require("../../domain/phone");
const MoneyView = require("../views/commissionMoney");
const Growth = require("../views/commissionGrowth");
const { html } = require("../html");
const { tabs } = require("../views/tabs");
const { icon } = require("../icons");
const Privacy = require("../../services/unitPrivacy");
const Rights = require("../../services/unitRights");
const OwnerAgencies = require("../../services/ownerAgencies");
const Analytics = require("../../services/analytics");
const AnalyticsView = require("../views/analytics");
const AgencyCreate = require("../../services/agencyCreate");
const { isManager, isAgencyOwner } = require("../../lib/authz");
const { logOperation } = require("../../lib/db");
const Audit = require("../../services/audit");
const Vis = require("../../lib/visibility");

const { L } = require("../../lib/copy");
const { phoneField } = require("../views/phoneHelp");
const langOf = (req) => (req.session.broker.preferred_lang === "en" ? "en" : "ar");
const money = (n, lang) => Commission.money(n, lang);
const minutes = (m, lang) => {
  if (m === null || m === undefined) return "—";
  if (m < 60) return L(lang, `${m} د`, `${m} min`);
  if (m < 48 * 60) return L(lang, `${Math.round(m / 60)} س`, `${Math.round(m / 60)} h`);
  return L(lang, `${Math.round(m / 1440)} يوم`, `${Math.round(m / 1440)} d`);
};
const notFound = (req, res, page) =>
  page(req, res, { title: L(langOf(req), "غير موجود", "Not found"), body: Kit.errorPage({ code: 404, title: L(langOf(req), "الصفحة غير موجودة", "Page not found"), text: "", action: Kit.button({ href: "/app/", label: L(langOf(req), "الرئيسية", "Home"), variant: "quiet", size: "sm" }) }) }, 404);

/** N6: this month's progress against each broker's target. */
function targetsSection(rows, lang) {
  const bar = (n, of) => (of ? html`<progress max="100" value="${Math.min(100, Targets.pct(n, of))}" aria-label="${Targets.pct(n, of)}%"></progress><span class="ui-small">${Targets.pct(n, of)}%</span>` : "—");
  return UI.card({ title: `${L(lang, "أهداف الشهر", "This month's targets")}`, id: "targets", body: rows.length
    ? UI.table({ head: [L(lang, "البروكر", "Broker"), L(lang, "صفقات", "Deals"), "", L(lang, "العمولة", "Commission"), ""], body: rows.map((r) => html`<tr data-target="${r.id}"><td class="primary">${r.name}</td><td class="num" data-label="${L(lang, "صفقات", "Deals")}">${r.deals}${r.target_deals ? ` / ${r.target_deals}` : ""}</td><td data-label="${L(lang, "تقدم الصفقات", "Deals progress")}">${bar(r.deals, r.target_deals)}</td><td class="num" data-label="${L(lang, "العمولة", "Commission")}">${money(r.commission, lang)}${r.target_commission ? html` / ${money(r.target_commission, lang)}` : ""}</td><td data-label="${L(lang, "تقدم العمولة", "Commission progress")}">${bar(r.commission, r.target_commission)}</td></tr>`) })
    : html`<p class="ui-empty">${L(lang, "مفيش أهداف. حط هدف لكل بروكر من صفحة الفريق.", "No targets yet. Set one per broker on the Team page.")} <a href="/app/team">${L(lang, "الفريق", "Team")}</a></p>` });
}

/** N4: rented units whose lease ends in the next 90 days. */
function leaseEnds(rows, lang) {
  return UI.card({ title: `${L(lang, "عقود إيجار بتخلص خلال 90 يوم", "Leases ending in the next 90 days")}`, id: "lease-ends", body: rows.length
    ? UI.table({ head: [L(lang, "الوحدة", "Unit"), L(lang, "بتخلص", "Ends"), L(lang, "المستأجر", "Tenant"), L(lang, "البروكر", "Broker"), L(lang, "الإيجار", "Rent")], body: rows.map((r) => html`<tr data-lease-end="${r.code}"><td class="primary"><a href="/app/units/${encodeURIComponent(r.code)}#lease">${r.code}</a></td><td dir="ltr" data-label="${L(lang, "بتخلص", "Ends")}">${r.end.toISOString().slice(0, 10)}</td><td data-label="${L(lang, "المستأجر", "Tenant")}">${r.tenant_name || "—"}</td><td data-label="${L(lang, "البروكر", "Broker")}">${r.broker_name || "—"}${r.remind ? "" : ""}</td><td class="num" data-label="${L(lang, "الإيجار", "Rent")}">${r.rent ? money(r.rent, lang) : "—"}</td></tr>`) })
    : html`<p class="ui-empty">${L(lang, "مفيش. سجّل عقد الإيجار من صفحة الوحدة المؤجرة.", "None. Enter a lease on the rented unit's page.")}</p>` });
}

function dashboardTitle(d, lang) {
  if (d.mode === "solo") return L(lang, "ملخص شغلي", "My summary");
  if (d.mode === "team") return L(lang, "ملخص الفريق", "Team dashboard");
  return L(lang, "ملخص الشركة", "Agency dashboard");
}

function preEndBanner(allowance, lang) {
  if (!allowance || (allowance.source !== "paid" && allowance.source !== "trial")) return "";
  const end = allowance.until ? new Date(allowance.until) : null;
  if (!end) return "";
  const remainingMs = end.getTime() - Date.now();
  if (remainingMs <= 0) return "";
  const daysLeft = Math.ceil(remainingMs / (24 * 3600 * 1000));
  const isTrial = allowance.source === "trial";
  const threshold = isTrial ? 3 : 7;
  if (daysLeft > threshold) return "";
  const dStr = end.toISOString().slice(0, 10);
  const daysText = daysLeft === 1 ? L(lang, "فاضل يوم", "1 day left") : daysLeft === 2 ? L(lang, "فاضل يومين", "2 days left") : daysLeft <= 10 ? L(lang, `فاضل ${daysLeft} أيام`, `${daysLeft} days left`) : L(lang, `فاضل ${daysLeft} يوم`, `${daysLeft} days left`);
  const title = isTrial
    ? L(lang, `التجربة المجانية بتخلص ${dStr} (${daysText}). اختار باقة عشان تكمّل.`, `Your free trial ends on ${dStr} (${daysText}). Pick a plan to carry on.`)
    : L(lang, `باقتك بتخلص ${dStr} (${daysText}). جدّدها من صفحة الباقة.`, `Your plan ends on ${dStr} (${daysText}). Renew it on the Plan page.`);
  return html`<div class="ui-notice warn" role="status" data-plan-pre-end><strong>${title}</strong> ${Kit.button({ href: "/app/billing", label: isTrial ? L(lang, "اختار باقة وادفع", "Choose a plan and pay") : L(lang, "جدّد وادفع", "Renew and pay"), attrs: { "data-plan-pay-link": "" } })}</div>`;
}

function recoveryCard(r, lang) {
  if (!r || (!r.neglected && !r.futureOpportunity && !r.reopened && !r.lostTotal)) return "";
  const reasons = (r.lostReasons || []).length
    ? html`<ul class="ui-inbox">${r.lostReasons.map((x) => html`<li><span>${x.reason === "unspecified" ? L(lang, "بدون سبب", "Unspecified") : x.reason}</span><b>${x.count}</b></li>`)}</ul>`
    : "";
  return UI.card({
    title: L(lang, "المتابعة والاسترداد", "Recovery & neglected leads"),
    id: "recovery-summary",
    sub: L(lang, "أسباب الخسارة والليدز المهملة (14+ يوم بدون متابعة)", "Loss reasons & quiet leads (14+ days without follow-up)"),
    body: html`${UI.recordFacts([
      [L(lang, "مهملة (14+ يوم)", "Neglected (14+ days)"), String(r.neglected)],
      [L(lang, "فرصة مستقبلية", "Future opportunity"), String(r.futureOpportunity)],
      [L(lang, "اتفتحت تاني", "Reopened"), String(r.reopened)],
      [L(lang, "ما تمّتش", "Lost"), String(r.lostTotal)]
    ])}${reasons}`
  });
}

// Attention insight → the "Needs action" row that counts the same leads or units.
const TODO_OF = { waiting_over_1h: "waiting", overdue_viewings: "overdue-viewings", no_next_step: "no-next-step", overdue_calls: "overdue", unassigned: "unassigned", stale_units: "stale" };

function agencyPage(d, lang, { team = "", leasesCard = "", open = 0, unitWarning = "", planWarning = "", from = "", to = "", smartAttention = null, recovery = null, owner = false } = {}) {
  const { smartAttentionCard } = require("../views/smartAttention");
  const maxCommission = d.board.reduce((max, broker) => Math.max(max, broker.commission), 0);
  // count: a whole number to count up (the <strong> stays the text a test or a no-script reader sees).
  const Charts = require("../views/charts");
  // "↑ 12% vs the previous 30 days": the equivalent period just before; "New activity" when previous was zero.
  const vsText = from && to ? L(lang, "عن الفترة اللي قبلها", "vs the period before")
    : Number(d.days) === 1 ? L(lang, "عن امبارح", "vs yesterday") : L(lang, `عن الـ ${d.days} يوم قبلها`, `vs the previous ${d.days} days`);
  const delta = (attr) => {
    const now = attr === "commission" ? d.deals.commission : attr === "deals" ? d.deals.n : attr === "leads" ? d.leads : null;
    const before = d.previous ? d.previous[attr] : null;
    if (now === null || before === null || before === undefined) return "";
    if (!before) return now > 0 ? html`<span class="ui-delta" data-delta-new>${L(lang, "نشاط جديد", "New activity")}</span>` : "";
    const pct = Math.round(((now - before) / before) * 100);
    const tone = pct > 0 ? "good" : pct < 0 ? "bad" : "";
    return html`<span class="ui-delta${tone ? ` ${tone}` : ""}" dir="ltr">${pct > 0 ? "↑" : pct < 0 ? "↓" : ""} ${Math.abs(pct)}%</span>`;
  };
  const kpi = (label, value, attr, count) => {
    const symbol = { leads: "leads", commission: "money", units: "units", deals: "deal" }[attr];
    const hint = attr === "units" ? L(lang, "متاحة الآن", "Available now") : attr === "commission" ? L(lang, "من الصفقات المحسوبة، بعد نصيب المكاتب التانية", "On counted deals, after other offices' share") :
      attr === "deals" ? L(lang, "صفقات محتسبة", "Counted deals") : L(lang, "خلال الفترة", "In selected period");
    const trendLabel = attr === "units" ? L(lang, "إضافات آخر ٨ أسابيع من الوحدات المتاحة", "Active units added over 8 weeks") : L(lang, "آخر ٨ أسابيع", "Last 8 weeks");
    return html`<div class="ui-kpi" data-kpi="${attr}" data-figure>
      <span class="ui-kpi-label">${label}<span class="metric-symbol">${icon(symbol, 18)}</span></span>
      <span class="ui-kpi-val" dir="ltr">${count === undefined ? html`<strong>${value}</strong>` : html`<span data-count-to="${Number(count)}" data-count-key="dash-${attr}"><strong>${value}</strong></span>`}${delta(attr)}</span>
      <span class="metric-foot"><span>${delta(attr) ? vsText : hint}</span>${Charts.sparkline(d.trends[attr], trendLabel)}</span>
    </div>`;
  };
  const q = d.brokerId ? `&broker=${d.brokerId}` : d.teamLeadId ? `&team=${d.teamLeadId}` : "";
  const dealsLink = `/app/deals?counted=1&${new URLSearchParams(d.window)}${q}`;
  const todo = [
    ["waiting", d.mode !== "solo" && d.waitingOver1h, L(lang, "ليدز مستنية رد أكتر من ساعة", "Waiting over an hour for first contact"), `/app/leads?queue=waiting-over-1h${q}`],
    ["overdue-viewings", d.overdueViewings, L(lang, "معاينات متأخرة", "Overdue showings"), `/app/leads?tab=overdue_viewings${q}`],
    ["uncontacted", d.uncontacted, L(lang, "ليدز جديدة من غير تواصل", "New leads nobody called"), `/app/leads?queue=uncontacted${q}`],
    ["no-answer", d.noAnswer, L(lang, "اتجرب ومردش", "Tried, no answer"), `/app/leads?tab=no_answer${q}`],
    ["no-next-step", d.disciplineSummary?.totalNoNextStep, L(lang, "ليدز من غير خطوة جاية", "Leads without a next step"), `/app/leads?tab=no_next_step${q}`],
    ["overdue", d.overdue, L(lang, "مكالمات متأخرة", "Overdue calls"), `/app/leads?tab=overdue_calls${q}`],
    ["unassigned", d.unassigned, q ? L(lang, "ليدز من غير بروكر · كل الشركة", "Unassigned · whole agency") : L(lang, "ليدز من غير بروكر", "Leads with no broker"), "/app/leads?queue=unassigned"],
    ["stale", d.units.stale, L(lang, "وحدات قديمة (21 يوم)", "Old units (21 days)"), `/app/units?dashboard=review${q}`]
  ].filter(([key]) => key !== "unassigned" || d.mode !== "solo" || d.unassigned > 0);
  const actionIcons = { waiting: "bell", "overdue-viewings": "calendar", uncontacted: "phone", "no-answer": "phone", "no-next-step": "clipboard", overdue: "phone", unassigned: "leads", stale: "units" };
  // A lead alert already in "Needs your attention" above is not listed a second time.
  const shownAbove = new Set((smartAttention?.items || []).map((i) => TODO_OF[i.id]).filter(Boolean));
  const todoLeft = todo.filter(([k, n]) => n && !shownAbove.has(k));
  const todoCard = (title) => shownAbove.size && !todoLeft.length ? "" : UI.card({ title, id: "needs-action", sub: L(lang, "الحالة الحالية بغض النظر عن الفترة", "Current workload across all dates"), body: todoLeft.length
    ? html`<ul class="ui-inbox">${todoLeft.map(
        ([k, n, label, href]) => html`<li data-kpi="${k}"><a${["overdue", "overdue-viewings", "waiting", "uncontacted"].includes(k) ? html` class="bad"` : ""} href="${href}">${icon(actionIcons[k], 16)}<span>${label}</span><b>${n}</b></a></li>`
      )}</ul>`
    : html`<p class="ui-empty agency-dashboard-clear">${L(lang, "مفيش حاجة محتاجة متابعة دلوقتي.", "Nothing needs your attention right now.")}</p>` });
  const solo = d.mode === "solo";
  const windowDays = `&from=${Stages.cairoDay(new Date(d.window.from))}&to=${Stages.cairoDay(new Date(Date.parse(d.window.to) - 1))}`;
  const commissionsLink = (view) => `/app/commissions?kind=money&view=${view}${["collected", "office"].includes(view) ? windowDays : "&period=all"}${q}`;
  const moneyCards = d.commission ? html`${UI.card({ title: solo ? L(lang, "عمولاتي", "My commission") : L(lang, "العمولات", "Commission"), id: "money-summary",
    sub: L(lang, "«اتحصّل» والصافي في الفترة المختارة، والباقي لحد النهارده", "Collected and kept are for the selected period; the rest is as of today"),
    body: html`${MoneyView.tiles(d.commission, { lang, solo, link: commissionsLink })}${MoneyView.noRateNotice(d.commission.noRate, lang, owner)}
    <p>${Kit.button({ href: dealsLink, label: L(lang, `الصفقات المحسوبة (${d.deals.n})`, `Counted deals (${d.deals.n})`), variant: "quiet", size: "sm" })}</p>` })}
${Growth.monthsCard(d.commission.months, lang, q)}
${Growth.adsCard(d.commission.ads, lang)}` : "";
  const maxStage = Math.max(0, ...Object.values(d.pipeline));
  return html`<div class="agency-dashboard report-workspace">
<header class="agency-dashboard-head">
${Kit.pageHeading({ title: dashboardTitle(d, lang) })}
${UI.dateFilter({ action: "/app/dashboard", en: lang === "en", data: { "dash-filters": "" }, from, to, hidden: { days: d.days },
  periods: [...Dash.PERIODS.map((p) => [`/app/dashboard?days=${p}${q}`, L(lang, `${p} يوم`, p === 1 ? "1 day" : `${p} days`), !from && !to && p === d.days]), [`/app/dashboard?from=${thisYear().from}&to=${thisYear().to}${q}`, L(lang, "السنة دي", "This year"), from === thisYear().from && to === thisYear().to]],
  more: html`
  ${d.team.length ? html`<select name="broker" data-autosubmit aria-label="${L(lang, "البروكر", "Broker")}"><option value="">${L(lang, "كل الفريق", "Whole team")}</option>${d.team.map((b) => html`<option value="${b.id}"${b.id === d.brokerId ? html` selected` : ""}>${b.name}</option>`)}</select>` : ""}
  ${d.teamLeads.length ? html`<select name="team" data-autosubmit aria-label="${L(lang, "فريق تيم ليد", "Team lead's team")}"><option value="">${L(lang, "كل الشركة", "Whole agency")}</option>${d.teamLeads.map((t) => html`<option value="${t.id}"${t.id === d.teamLeadId ? html` selected` : ""}>${L(lang, `فريق ${t.name}`, `${t.name}'s team`)}</option>`)}</select>` : ""}
  <noscript>${Kit.button({ type: "submit", label: L(lang, "تطبيق", "Apply") })}</noscript>`})}
</header>
${planWarning}
${unitWarning}
<div class="ui-kpis ui-kpis-wrap ui-metrics" id="agency-kpis">
  <a class="ui-metric-link" href="/app/leads?${new URLSearchParams(d.window).toString()}${q}">${kpi(L(lang, "ليدز جديدة", "New leads"), d.leads, "leads", d.leads)}</a>
  <a class="ui-metric-link" href="${dealsLink}">${kpi(L(lang, "صفقات", "Deals"), d.deals.n, "deals", d.deals.n)}</a>
  <a class="ui-metric-link" href="${dealsLink}">${kpi(L(lang, "العمولة", "Commission"), Number(d.deals.commission).toLocaleString("en-US"), "commission")}</a>
  <a class="ui-metric-link" href="/app/units?dashboard=active${q}">${kpi(L(lang, "وحدات متاحة", "Active units"), d.units.active, "units", d.units.active)}</a>
</div>
${smartAttentionCard(smartAttention, lang)}
${recoveryCard(recovery, lang)}
${tabs("dash_tab", d.mode === "solo" ? [
  [L(lang, "ملخص شغلي", "My overview"), html`<div class="agency-dashboard-overview">
${todoCard(L(lang, "أولوياتي دلوقتي", "My priorities"))}
${d.weekly && d.weekly.some(Boolean)
  ? UI.card({ title: L(lang, "تطوّر الليدز الجديدة", "New lead trends"), id: "weekly", sub: L(lang, "أسابيع سبت–جمعة · اختار أسبوع لعرض الليدز", "Sat–Fri weeks · select a week to see leads"), body: Charts.trendChart(d.weekly.map((value, i) => ({
    value, previous: d.trends.previous[i], label: `${d.weeklyRanges[i].label}${d.weeklyRanges[i].partial ? L(lang, " (جاري)", " (in progress)") : ""}`,
    end: new Intl.DateTimeFormat(lang === "en" ? "en-GB" : "ar-EG-u-nu-latn", {day:"numeric", month:"short", timeZone:"UTC"}).format(new Date(d.weeklyRanges[i].to)),
    href: `/app/leads?from=${d.weeklyRanges[i].from}&to=${d.weeklyRanges[i].to}${q}`
  })), lang) })
  : ""}
</div>`],
  [L(lang, "ليدزي", "My clients"), html`<div class="agency-dashboard-overview">
${d.conversion && d.conversion.total > 0 ? UI.card({ title: L(lang, "نسبة التحويل", "Conversion rate"), id: "conversion", sub: L(lang, "من الليدز اللي اتضافت في الفترة المختارة", "Of leads created in the selected period"), body: html`<p><strong dir="ltr">${d.conversion.rate}%</strong> <span class="muted">(${d.conversion.won} / ${d.conversion.total})</span></p>` }) : ""}
${UI.card({ title: L(lang, "المراحل دلوقتي", "Pipeline now"), id: "funnel", body: !maxStage ? guidedEmpty({
  symbol: "leads", title: L(lang, "ابدأ بأول ليد", "Start with your first lead"),
  text: L(lang, "سجّل بيانات الليد وحدد ميعاد المتابعة عشان يظهر هنا.", "Add a contact to see their stage here, then schedule a follow-up."),
  href: "/app/leads/new", label: L(lang, "إضافة ليد", "Add a lead")
}) : html`<ul class="ui-progs ui-stage-bars">${Stages.STAGES.map((s) => html`<li class="ui-prog" data-stage="${s}"><a href="/app/leads?tab=${s}${q}">${Stages.stageLabel(s, lang)}</a><b>${d.pipeline[s]}</b><progress aria-label="${Stages.stageLabel(s, lang)}" max="${maxStage}" value="${d.pipeline[s]}"></progress></li>`)}</ul>` })}
${leasesCard}
</div>`],
  [L(lang, "عمولاتي", "My earnings"), html`<div class="agency-dashboard-overview">
${moneyCards}
${team}
</div>`]
] : [
  [L(lang, "نظرة عامة", "Overview"), html`<div class="agency-dashboard-overview">
${todoCard(L(lang, "محتاج تتصرف", "Needs action"))}
${d.weekly && d.weekly.some(Boolean)
  ? UI.card({ title: L(lang, "تطوّر الليدز الجديدة", "New lead trends"), id: "weekly", sub: L(lang, "أسابيع سبت–جمعة · اختار أسبوع لعرض الليدز", "Sat–Fri weeks · select a week to see leads"), body: Charts.trendChart(d.weekly.map((value, i) => ({
    value, previous: d.trends.previous[i], label: `${d.weeklyRanges[i].label}${d.weeklyRanges[i].partial ? L(lang, " (جاري)", " (in progress)") : ""}`,
    end: new Intl.DateTimeFormat(lang === "en" ? "en-GB" : "ar-EG-u-nu-latn", {day:"numeric", month:"short", timeZone:"UTC"}).format(new Date(d.weeklyRanges[i].to)),
    href: `/app/leads?from=${d.weeklyRanges[i].from}&to=${d.weeklyRanges[i].to}${q}`
  })), lang) })
  : ""}
${d.board.length ? UI.card({ title: L(lang, "أداء الفريق", "Team performance"), id: "team-snapshot",
  sub: L(lang, "أفضل ٥ حسب الترتيب", "Top 5 by rank"), body: UI.table({ head: [L(lang, "البروكر", "Broker"), L(lang, "ليدز جديدة", "New leads"), L(lang, "معاينات", "Showings"), L(lang, "صفقات", "Deals")],
    body: d.board.slice(0,5).map(b => html`<tr><td class="primary"><a href="/app/dashboard?broker=${b.id}&days=${d.days}&from=${from}&to=${to}">${b.name}</a></td><td class="num" data-label="${L(lang, "ليدز جديدة", "New leads")}">${b.leads}</td><td class="num" data-label="${L(lang, "معاينات", "Showings")}">${b.viewings}</td><td class="num" data-label="${L(lang, "صفقات", "Deals")}">${b.deals}</td></tr>`) }) }) : ""}
</div>`],
  [L(lang, "المبيعات", "Sales"), html`<div class="agency-dashboard-overview">
${d.conversion && d.conversion.total > 0 ? UI.card({ title: L(lang, "نسبة التحويل", "Conversion rate"), id: "conversion", sub: L(lang, "من الليدز اللي اتضافت في الفترة المختارة", "Of leads created in the selected period"), body: html`<p><strong dir="ltr">${d.conversion.rate}%</strong> <span class="muted">(${d.conversion.won} / ${d.conversion.total})</span></p>` }) : ""}
${UI.card({ title: L(lang, "المراحل دلوقتي", "Pipeline now"), id: "funnel", body: !maxStage ? guidedEmpty(q ? {
  symbol: "funnel", title: L(lang, "مفيش ليدز بالفلتر ده", "No leads in this selection"),
  text: L(lang, "اعرض كل الفريق عشان تشوف باقي الليدز.", "Clear the team or broker filter to see the full pipeline."),
  href: from && to ? `/app/dashboard?from=${from}&to=${to}` : `/app/dashboard?days=${d.days}`, label: L(lang, "عرض الكل", "Show all")
} : {
  symbol: "leads", title: L(lang, "ابدأ بأول ليد", "Start with your first lead"),
  text: L(lang, "سجّل بيانات الليد وحدد ميعاد المتابعة عشان يظهر هنا.", "Add a contact to see their stage here, then schedule a follow-up."),
  href: "/app/leads/new", label: L(lang, "إضافة ليد", "Add a lead")
}) : html`<ul class="ui-progs ui-stage-bars">${Stages.STAGES.map((s) => html`<li class="ui-prog" data-stage="${s}"><a href="/app/leads?tab=${s}${q}">${Stages.stageLabel(s, lang)}</a><b>${d.pipeline[s]}</b><progress aria-label="${Stages.stageLabel(s, lang)}" max="${maxStage}" value="${d.pipeline[s]}"></progress></li>`)}</ul>` })}
${d.coldCalls && (d.coldCalls.worked || d.coldCalls.converted || d.coldCalls.callbacks)
  ? UI.card({ title: L(lang, "قوائم المكالمات", "Cold calling"), id: "cold-calls-dash", body: html`<p class="muted">${L(lang, "اتكلمت", "Worked")}: <b>${d.coldCalls.worked}</b> · ${L(lang, "معاودة اتصال", "Callbacks")}: <b>${d.coldCalls.callbacks}</b> · ${L(lang, "تحولت لليدز", "Converted")}: <b>${d.coldCalls.converted}</b> (${d.coldCalls.conversionPct}%)</p>
  ${(d.coldCalls.byCaller || []).length ? UI.table({ head: [L(lang, "البروكر", "Broker"), L(lang, "اتكلمت", "Worked"), L(lang, "تحولت لليدز", "Converted")], body: d.coldCalls.byCaller.map((c) => html`<tr><td class="primary">${c.name}</td><td class="num" data-label="${L(lang, "اتكلمت", "Worked")}">${c.worked}</td><td class="num" data-label="${L(lang, "تحولت لليدز", "Converted")}">${c.converted}</td></tr>`) }) : ""}` })
  : ""}
${d.sources && d.sources.length
  ? UI.card({ title: L(lang, "أكتر مصادر الليدز", "Top lead sources"), id: "top-sources", sub: html`<a href="/app/campaigns">${L(lang, "تقارير الحملات", "Campaign reports")}</a>`, body: (() => { const top = Math.max(...d.sources.map((x) => Number(x.n)), 1); return html`<ul class="ui-progs ui-stage-bars ui-source-bars">${d.sources.map((x) => { const label = x.source === "-" ? L(lang, "من غير مصدر", "No source") : Stages.sourceLabel(x.source, lang); return html`<li class="ui-prog"><span>${label}</span><b>${x.n}</b><progress aria-label="${label}" max="${top}" value="${Number(x.n)}"></progress></li>`; })}</ul>`; })() })
  : ""}
${leasesCard}
</div>`],
  [L(lang, "الفريق", "Team"), html`${Growth.teamsCard(d.commission?.teams, lang, { minutes, period: from && to ? `&from=${from}&to=${to}` : `&days=${d.days}` })}
${UI.card({ title: from && to ? L(lang, `ترتيب البروكرز (${from} – ${to})`, `Leaderboard (${from} – ${to})`) : L(lang, `ترتيب البروكرز (آخر ${d.days} يوم)`, `Leaderboard (last ${d.days} days)`), id: "leaderboard", body: html`${d.board.length
    ? html`${UI.table({ head: [L(lang, "البروكر", "Broker"), L(lang, "صفقات", "Deals"), L(lang, "العمولة", "Commission"), L(lang, "تحصيل متأخر", "Late collections"), L(lang, "ليدز جديدة", "New leads"), L(lang, "مكالمات", "Contacted"), L(lang, "تحريك للأمام", "Moved forward"), L(lang, "معاينات", "Showings"), L(lang, "وحدات أضافها", "Units added"), L(lang, "وقت الرد", "Response time"), L(lang, "ليدز مفتوحين", "Open leads")], body: d.board.map((b, i) => html`<tr data-broker="${b.id}"><td class="primary"><span class="ui-person"><span class="ui-avatar ui-rank">${i + 1}</span><strong>${b.name}</strong></span></td><td class="num" data-label="${L(lang, "صفقات", "Deals")}">${b.deals}</td><td class="num" data-label="${L(lang, "العمولة", "Commission")}">${UI.amountBar(money(b.commission, lang), b.commission, maxCommission)}</td><td class="num" data-label="${L(lang, "تحصيل متأخر", "Late collections")}">${b.late ? html`<a href="/app/commissions?kind=money&view=late&period=all&broker=${b.id}">${money(b.late, lang)}</a>` : "—"}</td><td class="num" data-label="${L(lang, "ليدز جديدة", "New leads")}">${b.leads}</td><td class="num" data-label="${L(lang, "مكالمات", "Contacted")}">${b.contacted}</td><td class="num" data-label="${L(lang, "تحريك للأمام", "Moved forward")}">${b.forward}</td><td class="num" data-label="${L(lang, "معاينات", "Showings")}">${b.viewings}</td><td class="num" data-label="${L(lang, "وحدات أضافها", "Units added")}">${b.units}</td><td class="num" data-label="${L(lang, "وقت الرد", "Response time")}">${minutes(b.responseMin, lang)}</td><td class="num" data-label="${L(lang, "ليدز مفتوحين", "Open leads")}">${b.open}</td></tr>`) })}
  <p class="muted ui-small">${L(lang, "الترتيب: الصفقات، بعدين العمولة، بعدين التحريك للأمام. بنحسب الوقت من وصول الليد لأول تواصل. المتوسط يعني نص الأوقات أقصر منه ونصها أطول.", "Ranked by deals, then commission, then moves forward. Response time = median from a lead arriving to its first contact.")}</p>`
    : html`<p class="muted">${L(lang, "مفيش نشاط في الفترة دي.", "No activity in this period.")}</p>`}` })}`],
  [L(lang, "العمولات", "Money"), html`<div class="agency-dashboard-overview">
${moneyCards}
${team}
</div>`]
], { open, cls: "ui-owner-tabs ui-radio-tabs" })}
<p class="row dash-foot-links">${Kit.button({ href: "/app/settings", label: L(lang, "الإعدادات والصلاحيات", "Settings & permissions"), icon: "settings", variant: "quiet", size: "sm" })}${Kit.button({ href: "/app/usage", label: L(lang, "استخدام الذكاء والباقة", "AI usage & limits"), icon: "gauge", variant: "quiet", size: "sm" })}</p>
</div>`;
}

/** Data security for managers: who sees private unit details, and the Excel export of every unit. */
function privacySection(scope, lang, csrf, notice, canSwitch = false, ret = null) {
  return html`<section class="ui-card stack" id="data-security">
  <h2>${L(lang, "أمان البيانات", "Data security")}</h2>
  ${notice === "saved" ? Kit.notice({ tone: "ok", text: L(lang, "اتحفظ.", "Saved.") }) : ""}
  <form method="post" action="/app/dashboard/secret-details" class="stack"><input type="hidden" name="_csrf" value="${csrf}">${ret ? html`<input type="hidden" name="return" value="${ret}">` : ""}
    ${choiceField({ name: "scope", value: scope, disabled: !canSwitch, legend: L(lang, "مين يشوف المالك والعمولة ورقم الوحدة والعنوان واللوكيشن؟", "Who sees the owner, commission, unit number, address and pin?"), options: [{ value: "restricted", label: L(lang, "صاحب الوحدة والمديرين", "The unit's broker and managers") }, { value: "all", label: L(lang, "كل البروكرز في الشركة", "Every broker in the agency") }] })}
    <p class="muted ui-note">${L(lang, "لو فتحتها لكل البروكرز، كل الفريق هيقدر يشوف بيانات التواصل الخاصة بالمالك والعمولة والعنوان. لو مقفولة، أي بروكر تاني يقدر يطلب يشوفها، وصاحب الوحدة أو مدير يوافق. كل طلب ورد بيتسجل.", "If open to every broker, the whole team can see the owner's contact details, commission and address. When closed, another broker can ask; the unit's broker or a manager answers. Every ask and answer is logged.")}</p>
    ${canSwitch ? Kit.button({ type: "submit", size: "sm", label: L(lang, "حفظ", "Save") }) : html`<p class="muted ui-small">${L(lang, "مالك الشركة بس يغيّر ده.", "Only the agency owner changes this.")}</p>`}
  </form>
  <p>${Kit.button({ href: "/app/units-export.xlsx", variant: "quiet", size: "sm", icon: "import", label: L(lang, "نزّل كل الوحدات (إكسيل)", "Download all units (Excel)"), attrs: { download: "" } })} <span class="muted ui-small">${L(lang, "للمديرين بس، وكل تنزيل بيتسجل.", "Managers only; every download is logged.")}</span></p>
</section>`;
}

/** The agency owner's switch for brokers adding and editing units (on by default; managers and data entry are never limited). */
function brokerEditSection(allowed, lang, csrf, canSwitch, ret = null) {
  return html`<section class="ui-card stack" id="broker-edit">
  <h2>${L(lang, "إضافة وتعديل الوحدات للبروكرز", "Brokers adding and editing units")}</h2>
  <form method="post" action="/app/dashboard/brokers-edit-units" class="stack" data-instant data-instant-fail="${L(lang, "ما اتحفظش؛ جرّب تاني.", "Not saved; try again.")}"><input type="hidden" name="_csrf" value="${csrf}">${ret ? html`<input type="hidden" name="return" value="${ret}">` : ""}
    ${switchField({ name: "allowed", on: allowed, disabled: !canSwitch, lang, label: L(lang, "البروكرز يقدروا يضيفوا ويعدّلوا وحدات", "Brokers may add and edit units"), sentence: L(lang, "البروكرز والتيم ليدز يقدروا يضيفوا ويعدّلوا الوحدات. اقفلها عشان تبقى للقراءة بس عندهم. المديرين ومدخل البيانات مش متأثرين.", "Brokers and team leads can add and edit units. Turn off to make units read-only for them. Managers and data entry are not affected.") })}
    ${canSwitch ? Kit.button({ type: "submit", size: "sm", label: L(lang, "حفظ", "Save") }) : html`<p class="muted ui-small">${L(lang, "مالك الشركة بس يغيّر ده.", "Only the agency owner changes this.")}</p>`}
  </form>
</section>`;
}

/** The agency owner's switch for data_entry uploading & managing their own Cold Call sheets (off by default). */
function dataEntryColdCallSection(grants, lang, csrf, canSwitch, ret = null) {
  return html`<section class="ui-card stack" id="data-entry-cold-call">
  <h2>${L(lang, "قوائم المكالمات لمدخل البيانات", "Cold Call sheets for data entry")}</h2>
  <form method="post" action="/app/dashboard/data-entry-cold-call" class="stack"><input type="hidden" name="_csrf" value="${csrf}">${ret ? html`<input type="hidden" name="return" value="${ret}">` : ""}
    ${switchField({ name: "upload", on: grants.upload, disabled: !canSwitch, lang, label: L(lang, "مدخل البيانات يقدر يرفع شيتات", "Allow data entry to upload sheets"), sentence: L(lang, "يقدر يستورد شيت من غير توزيع.", "They can import a sheet unassigned.") })}
    ${switchField({ name: "assign", on: grants.assign, disabled: !canSwitch, lang, label: L(lang, "مدخل البيانات يقدر يوزع الأرقام", "Allow data entry to assign rows to others"), sentence: L(lang, "التوزيع للشيتات اللي رفعها بس.", "Assignment is limited to sheets they uploaded.") })}
    ${canSwitch ? Kit.button({ type: "submit", size: "sm", label: L(lang, "حفظ", "Save") }) : html`<p class="muted ui-small">${L(lang, "مالك الشركة بس يغيّر ده.", "Only the agency owner changes this.")}</p>`}
  </form>
</section>`;
}

/** The agency owner's switch for what brokers see of the agency's leads (on by default: all leads, read only). */
function leadScopeSection(seeAll, lang, csrf, canSwitch, ret = null) {
  return html`<section class="ui-card stack" id="lead-scope">
  <h2>${L(lang, "الليدز قدّام البروكرز", "Leads brokers can see")}</h2>
  <form method="post" action="/app/dashboard/brokers-see-all-leads" class="stack" data-instant data-instant-fail="${L(lang, "ما اتحفظش؛ جرّب تاني.", "Not saved; try again.")}"><input type="hidden" name="_csrf" value="${csrf}">${ret ? html`<input type="hidden" name="return" value="${ret}">` : ""}
    ${switchField({ name: "allowed", on: seeAll, disabled: !canSwitch, lang, label: L(lang, "البروكرز يشوفوا كل ليدز الشركة", "Brokers see all of the agency's leads"), sentence: L(lang, "شغّالة: البروكر يشوف كل الليدز (قراءة بس) ويشتغل على الليدز بتوعه بس. اقفلها عشان كل بروكر يشوف الليدز بتوعه بس. المديرين دايماً بيشوفوا الكل.", "On: a broker sees every lead (read only) and works only their own. Turn off so each broker sees only their own leads. Managers always see all.") })}
    ${canSwitch ? Kit.button({ type: "submit", size: "sm", label: L(lang, "حفظ", "Save") }) : html`<p class="muted ui-small">${L(lang, "مالك الشركة بس يغيّر ده.", "Only the agency owner changes this.")}</p>`}
  </form>
</section>`;
}

/** Owner controls (phase 2 step 4): the sign-up switch and waiting sign-ups, where agencies pay, payments to confirm. */
/** CRM owner only: add an agency by hand (name, logo URL, owner's mobile, plan). The owner's start link is shown once. */
function newAgencySection(lang, csrf) {
  return html`<section class="ui-card" id="new-agency">
  <h2>${L(lang, "شركة جديدة", "New agency")}</h2>
  <p class="muted">${L(lang, "اكتب بيانات الشركة ورقم مالكها. هتطلع لينك تيليجرام واحد للمالك (صالح ٧ أيام)، ابعته له بنفسك.", "Enter the agency and its owner's mobile. You get one Telegram link for the owner (valid 7 days); send it yourself.")}</p>
  <form method="post" action="/app/owner/agencies" class="stack" data-new-agency>
    <input type="hidden" name="_csrf" value="${csrf}">
    <label>${L(lang, "اسم الشركة", "Agency name")} <input name="agency" required maxlength="120"></label>
    <label>${L(lang, "لينك اللوجو (https، اختياري)", "Logo link (https, optional)")} <input name="logo" type="url" dir="ltr" maxlength="500" placeholder="https://"></label>
    <label>${L(lang, "اسم المالك", "Owner's name")} <input name="ownerName" required maxlength="80"></label>
    ${phoneField(lang, { name: "ownerPhone", label: L(lang, "موبايل المالك", "Owner's mobile"), required: true })}
    <fieldset class="row"><legend>${L(lang, "الباقة", "Plan")}</legend>
      <label><input type="radio" name="plan" value="pilot" checked> ${L(lang, "تجريبي مجاني (Office لحد ما الـPOC يخلص)", "Pilot (free Office until the POC ends)")}</label>
      <label><input type="radio" name="plan" value="pilot14"> ${L(lang, `تجريبي موجّه ${AgencyCreate.PILOT_DAYS} يوم (Office متعدد المستخدمين)`, `Guided ${AgencyCreate.PILOT_DAYS}-day pilot (Office, multi-seat)`)}</label>
      <label><input type="radio" name="plan" value="trial"> ${L(lang, `تجربة ${Plans.TRIAL.days} يوم`, `${Plans.TRIAL.days}-day trial`)}</label>
    </fieldset>
    ${Kit.button({ type: "submit", label: L(lang, "اعمل الشركة وطلّع اللينك", "Create agency and get the link") })}
  </form>
</section>
`;
}

const day10 = (x) => new Date(x).toISOString().slice(0, 10);

// A three-way switch card (services/pilotSwitch.js): off, the phones typed below, or everyone. Works at once, no restart.
function pilotSwitchCard({ id, state, title, sub, legend, off, list, all, warnings = [] }, lang) {
  const body = html`<form method="post" action="/app/owner/${id}" class="stack">
    ${choiceField({ name: "mode", value: state.mode, legend, options: [
      { value: "off", label: L(lang, "مقفول", "Off"), hint: off },
      { value: "list", label: L(lang, "الأرقام دي بس", "Only these phones"), hint: list },
      { value: "all", label: all }
    ] })}
    ${Kit.textarea({ name: "phones", label: L(lang, "أرقام التجربة (رقم في كل سطر)", "Pilot phones (one per line)"), value: state.phones.map((p) => `+${p}`).join("\n"), attrs: { dir: "ltr" } })}
    ${Kit.button({ label: L(lang, "احفظ", "Save") })}
  </form>
  ${warnings.map((text) => Kit.notice({ tone: "warn", text }))}`;
  return UI.card({ title, sub, id, body });
}

// The forwarding number (services/waIntake.js).
const forwardingSection = (f, lang) => pilotSwitchCard({
  id: "whatsapp-forwarding", state: f,
  title: L(lang, "رقم استقبال الوحدات والليدز", "Forwarding number"),
  sub: L(lang, "اللي بيتبعت بيستنى في «رسايل واتساب» عند صاحبه", "What a broker forwards waits in their WhatsApp messages"),
  legend: L(lang, "مين يقدر يبعت للرقم؟", "Who can forward to the number?"),
  off: L(lang, "الرسايل اللي بتتبعت للرقم بتتساب.", "Messages forwarded to the number are ignored."),
  list: L(lang, "تجربة مع البروكرز المكتوبة أرقامهم تحت.", "A pilot with the brokers listed below."),
  all: L(lang, "كل البروكرز النشطين", "All active brokers"),
  warnings: [
    f.enabled ? null : L(lang, "واتساب مقفول من إعدادات السيرفر، فالرقم مش هيستقبل حاجة.", "WhatsApp is off in the server settings, so the number receives nothing."),
    f.number ? null : L(lang, "رقم الشركة على واتساب مش متسجل في إعدادات السيرفر، فالبروكر مش هيشوف يبعت فين.", "The business number is missing from the server settings, so brokers won't see where to forward.")
  ].filter(Boolean)
}, lang);

// Quick app fixes (services/appFixes.js).
const appFixesSection = (state, lang) => pilotSwitchCard({
  id: "app-fixes", state,
  title: L(lang, "إصلاحات التطبيق السريعة", "Quick app fixes"),
  sub: L(lang, "تصليح أخطاء التطبيق من غير تحديث من المتجر", "Bug fixes reach the app without a store update"),
  legend: L(lang, "مين ياخد الإصلاحات؟", "Who gets the fixes?"),
  off: L(lang, "التطبيق مش بيدوّر على إصلاحات ولا بينزّل حاجة.", "The app never looks for a fix or downloads one."),
  list: L(lang, "تجربة على الموبايلات المكتوبة أرقامها تحت.", "A trial on the phones listed below."),
  all: L(lang, "كل مستخدمي التطبيق", "Everyone who uses the app")
}, lang);

// The owner's WhatsApp sign-in/sign-up switch and this month's message count against Meta's free 1,000.
function whatsappAuthSection(w, lang) {
  const [y, m] = w.month.split("-").map(Number);
  const reset = new Date(Date.UTC(y, m, 1)).toISOString().slice(0, 10);
  const stopped = w.total >= WaUsage.AUTH_CAP;
  const body = html`<form method="post" action="/app/owner/signup/whatsapp" class="stack">
    ${switchField({ name: "enabled", value: "1", on: w.enabled, lang, id: "whatsapp-auth-switch", label: L(lang, "الدخول والتسجيل بواتساب", "WhatsApp sign-in and sign-up") })}
    ${Kit.button({ variant: "quiet", label: L(lang, "احفظ", "Save") })}
  </form>
  <p data-wa-used="${w.total}">${L(lang, `استخدمت ${w.total} من ${WaUsage.FREE} رسالة الشهر ده`, `${w.total} of ${WaUsage.FREE} messages used this month`)}</p>
  <p class="muted">${L(lang, `أكواد الدخول: ${w.auth} · رسائل تانية: ${w.total - w.auth}`, `Sign-in codes: ${w.auth} · Other messages: ${w.total - w.auth}`)}</p>
  <p class="muted">${L(lang, `الأكواد بتقف عند ${WaUsage.AUTH_CAP}، وكل الرسائل عند ${WaUsage.TOTAL_CAP}. العداد بيرجع صفر يوم`, `Codes stop at ${WaUsage.AUTH_CAP}, all messages at ${WaUsage.TOTAL_CAP}. The count resets on`)} <span dir="ltr">${reset}</span></p>
  ${w.total >= WaUsage.WARN_AT
    ? html`<p><span class="ui-dot ${stopped ? "bad" : "warn"}">${stopped
      ? L(lang, "متوقف: وصلنا للحد، الدخول والتسجيل بواتساب مقفولين لحد أول الشهر.", "Stopped: the limit is reached. WhatsApp sign-in and sign-up are off until the month resets.")
      : L(lang, "قربنا من الحد الشهري.", "Close to the monthly limit.")}</span></p>`
    : ""}`;
  return Kit.card({ id: "whatsapp-auth", title: L(lang, "الدخول بواتساب", "WhatsApp sign-in"), body });
}

function signupSections(b, lang) {
  const day = day10;
  return html`${b.csrf !== undefined ? newAgencySection(lang, b.csrf) : ""}${b.forwarding ? forwardingSection(b.forwarding, lang) : ""}${b.appFixes ? appFixesSection(b.appFixes, lang) : ""}${b.whatsapp ? whatsappAuthSection(b.whatsapp, lang) : ""}<section class="ui-card" id="signups">
  <h2>${L(lang, "التسجيل", "Sign-up")}</h2>
  <p><a href="/app/owner/board?tab=health&days=30#trial-funnel">${L(lang, "متابعة التجارب واستخدام المميزات", "Trial funnel and feature use")}</a></p>
  <form method="post" action="/app/owner/signup" class="stack" data-signup-form>
    ${switchField({ name: "open", value: "1", on: b.signup.enabled, lang, id: "signup-switch", label: L(lang, "التسجيل في التجارب", "Trial sign-up"), sentence: L(lang, "قفل المفتاح ده بيوقف التسجيل الجديد في التجربتين.", "Turn this off to pause new Solo and Team sign-ups.") })}
    <input type="hidden" name="trial_settings" value="1">
    ${Object.entries(b.signup.tiers).map(([tier, options]) => html`<fieldset class="stack">
      <legend>${tier === "solo" ? L(lang, "تجربة سولو", "Solo trial") : L(lang, "تجربة فريق", "Team trial")}</legend>
      ${switchField({ name: tier + "_enabled", value: "1", on: options.enabled, lang, id: tier + "-trial-switch", label: L(lang, "التسجيل متاح", "Sign-up enabled") })}
      <label>${L(lang, "مدة التجربة بالأيام", "Trial length in days")} <input name="${tier}_days" type="number" min="1" max="365" required value="${options.days}"></label>
      <label>${L(lang, "رصيد الذكاء الاصطناعي للشركة", "Shared AI credits")} <input name="${tier}_credits" type="number" min="0" max="2147483647" required value="${options.credits}"></label>
    </fieldset>`)}
    <p class="muted">${L(lang, "الإعدادات دي بتتطبق على التجارب الجديدة عند تأكيد الرقم على تيليجرام.", "These settings apply to new trials when the phone number is verified on Telegram.")}</p>
    ${Kit.button({ type: "submit", variant: "quiet", label: L(lang, "حفظ", "Save"), data: { "signup-toggle": "save" } })}
  </form>
  ${b.signups.length
    ? html`<div class="ui-table-wrap"><table class="ui-table"><tbody>${b.signups.map(
        (s) => html`<tr data-signup="${s.id}"><td class="primary">${s.name}</td><td data-label="${L(lang, "البروكر", "Broker")}">${s.broker_name || "—"}</td><td dir="ltr" data-label="${L(lang, "التليفون", "Phone")}">${s.phone_number ? `+${s.phone_number}` : "—"}</td><td dir="ltr" data-label="${L(lang, "التاريخ", "Date")}">${day(s.signed_up_at)}</td>
  <td class="row acts"><form method="post" action="/app/owner/signups/${s.id}/approve">${Kit.button({ type: "submit", icon: "check", label: L(lang, "وافق", "Approve") })}</form>
  <form method="post" action="/app/owner/signups/${s.id}/reject" data-confirm="${L(lang, "ترفض الطلب ده؟", "Reject this request?")}">${Kit.button({ type: "submit", variant: "quiet", label: L(lang, "ارفض", "Reject") })}</form></td></tr>`
      )}</tbody></table></div>`
    : html`<p class="muted">${L(lang, "مفيش طلبات مستنية.", "No requests waiting.")}</p>`}
</section>
<section class="ui-card" id="trial-agencies">
  <h2>${L(lang, "شركات في التجربة", "Agencies on a trial")}</h2>
  ${b.trials.length
    ? html`<div class="ui-table-wrap"><table class="ui-table"><tbody>${b.trials.map(
        (t) => html`<tr data-trial-agency="${t.id}"><td class="primary">${t.name}</td><td data-label="${L(lang, "التجربة", "Trial")}">${new Date(t.trial_ends_at) > new Date() ? L(lang, "تنتهي", "Ends") : L(lang, "انتهت", "Ended")} <span dir="ltr">${day(t.trial_ends_at)}</span></td>
  <td class="row acts">${Billing.EXTEND_DAYS.map((n) => html`<form method="post" action="/app/owner/trials/${t.id}/extend"><input type="hidden" name="days" value="${n}">${Kit.button({ type: "submit", variant: "quiet", label: `+${n} ${L(lang, "يوم", "days")}` })}</form>`)}</td></tr>`
      )}</tbody></table></div>`
    : html`<p class="muted">${L(lang, "مفيش.", "None.")}</p>`}
</section>
<section class="ui-card" id="grace-agencies">
  <h2>${L(lang, "شركات انتهت باقتها (سماح / قراءة فقط / متوقفة)", "Agencies whose paid plan ended (grace / read-only / stopped)")}</h2>
  ${(b.lapsed || []).length
    ? html`<div class="ui-table-wrap"><table class="ui-table"><tbody>${b.lapsed.map(
        (t) => html`<tr data-grace-agency="${t.id}" data-phase="${t.phase}"><td class="primary">${t.name}</td><td data-label="${L(lang, "الحالة", "Status")}"><span class="ui-dot ${t.phase === "grace" ? "warn" : "bad"}">${{ grace: L(lang, "سماح", "Grace"), readonly: L(lang, "قراءة فقط", "Read-only"), blocked: L(lang, "متوقفة", "Stopped") }[t.phase]}</span> <span dir="ltr" class="muted">${day(t.end)} → ${day(t.graceEnd)} → ${day(t.readonlyEnd)}</span></td>
  <td class="row acts">${Billing.GRACE_EXTEND_DAYS.map((n) => html`<form method="post" action="/app/owner/grace/${t.id}/extend"><input type="hidden" name="days" value="${n}">${Kit.button({ type: "submit", variant: "quiet", label: `+${n} ${L(lang, "يوم سماح", "grace days")}` })}</form>`)}</td></tr>`
      )}</tbody></table></div>`
    : html`<p class="muted">${L(lang, "مفيش.", "None.")}</p>`}
</section>`;
}

function paymentsSection(b, lang) {
  const day = day10;
  return html`<section class="ui-card" id="payments">
  <form method="post" action="/app/owner/payment-channels" class="stack">
    <label class="ui-check"><input type="checkbox" name="sms" value="1"${b.channels?.sms ? html` checked` : ""}> ${L(lang, "تفعيل التحقق برسائل البنك", "Enable bank SMS verification")}</label>
    <label class="ui-check"><input type="checkbox" name="telegram" value="1"${b.channels?.telegram ? html` checked` : ""}> ${L(lang, "تفعيل الموافقة اليدوية في تيليجرام", "Enable manual Telegram approval")}</label>
    ${Kit.button({ type: "submit", label: L(lang, "حفظ", "Save") })}
  </form>
  <h2>${L(lang, "مدفوعات مستنية التأكيد", "Payments to confirm")}</h2>
  ${b.payments.length
    ? html`<div class="ui-table-wrap"><table class="ui-table"><tbody>${b.payments.map(
        (p) => html`<tr data-payment="${p.reference}"><td dir="ltr" class="primary">${p.reference}</td><td data-label="${L(lang, "الشركة", "Agency")}">${p.agency_name}</td><td data-label="${L(lang, "الدفعة", "Payment")}">${p.kind === "credit_bundle" ? L(lang, `رصيد زيادة ${Plans.bundleById(p.bundle_id)?.credits ?? ""}`, `Extra credits ${Plans.bundleById(p.bundle_id)?.credits ?? ""}`) : p.kind === "voice_pack" ? L(lang, "باقة فويس", "Voice pack") : p.kind === "upgrade" ? L(lang, `ترقية لـ ${Plans.planName(Plans.planById(p.plan), lang)}`, `Upgrade to ${Plans.planName(Plans.planById(p.plan), lang)}`) : `${Plans.planName(Plans.planById(p.plan), lang)} × ${p.months}`}</td><td class="num" data-label="${L(lang, "المبلغ", "Amount")}">${p.amount_egp} ${L(lang, "ج.م", "EGP")}</td><td dir="ltr" data-label="${L(lang, "التاريخ", "Date")}">${day(p.created_at)}</td>
  <td class="row acts"><form method="post" action="/app/owner/payments/${p.id}/confirm" data-confirm="${L(lang, `وصلك ${p.amount_egp} ج.م بالرقم المرجعي ${p.reference}؟`, `Did ${p.amount_egp} EGP with reference ${p.reference} arrive?`)}">${Kit.button({ type: "submit", icon: "check", label: L(lang, "وصل", "Received") })}</form>
  <form method="post" action="/app/owner/payments/${p.id}/cancel" data-confirm="${L(lang, `تلغي الدفعة ${p.reference}؟ مش هينفع ترجع.`, `Cancel payment ${p.reference}? This can't be undone.`)}">${Kit.button({ type: "submit", variant: "quiet", label: L(lang, "الغِ", "Cancel") })}</form></td></tr>`
      )}</tbody></table></div>`
    : html`<p class="muted">${L(lang, "مفيش.", "None.")}</p>`}
  <form method="post" action="/app/owner/pay-to" class="stack">
    <h3>${L(lang, "الشركات تدفع فين", "Where agencies pay")}</h3>
    <label>InstaPay <input name="instapay" maxlength="120" dir="ltr" placeholder="name@instapay" value="${b.payTo.instapay}"></label>
    <label>${L(lang, "تحويل بنكي (اختياري)", "Bank transfer (optional)")} <textarea name="bank" maxlength="300" rows="2">${b.payTo.bank}</textarea></label>
    ${Kit.button({ type: "submit", variant: "quiet", label: L(lang, "احفظ", "Save") })}
  </form>
</section>`;
}

/** C5: PDF and photo price-list reading, off per agency until switched on here, with its monthly pages. */
function readingSection(rows, lang) {
  return html`<section class="ui-card" id="price-reading">
  <h2>${L(lang, "قراية قوايم الأسعار PDF والصور", "Reading PDF and photo price lists")}</h2>
  <p class="muted">${L(lang, "مقفولة لكل شركة لحد ما تفتحها هنا. الصفحة اللي اتقرت قبل كده (من أي شركة) بتتعاد من غير ما نقراها تاني، والشركة بتدفع رصيدها عادي. الشركات مش شايفة ده.", "Off for every agency until you switch it on here. A page read before (by any agency) is reused without a new AI call, and the agency is charged as usual. Agencies don't see this.")}</p>
  <div class="ui-table-wrap"><table class="ui-table">
  <thead><tr><th scope="col">${L(lang, "الشركة", "Agency")}</th><th scope="col">${L(lang, "الشهر الحالي", "This month")}</th><th scope="col"></th></tr></thead>
  <tbody>${rows.map(
    (a) => html`<tr data-reading="${a.id}"><td class="primary">${a.name}</td><td data-label="${L(lang, "الشهر الحالي", "This month")}">${a.used} ${L(lang, "صفحة", "pages")}${a.reused ? html` <span class="muted">(+${a.reused} ${L(lang, "متعادة", "reused")})</span>` : ""}</td>
    <td class="acts"><form method="post" action="/app/owner/price-reading/${a.id}" class="row">
      ${switchField({ name: "enabled", on: a.enabled, lang, label: L(lang, "مفعّلة", "On") })}
      ${Kit.button({ type: "submit", variant: "quiet", label: L(lang, "احفظ", "Save") })}
    </form></td></tr>`
  )}</tbody></table></div>
</section>`;
}

/** Red banner while a Facebook intake is disconnected (owner dashboard and the agency's sources page use the same idea). */
function intakeBanner(rows, lang) {
  const down = rows.filter((r) => r.status === "disconnected" && !r.revoked_at);
  if (!down.length) return "";
  return Kit.notice({ tone: "bad", text: L(lang, `${down.length} ربط فيسبوك واقف: الليدز الجديدة مش بيوصلوا. افتح تاب «ليدز فيسبوك» وحدّث التوكن.`, `${down.length} Facebook connection(s) stopped: new leads are not arriving. Open the "Facebook leads" tab and update the token.`), data: { "intake-banner": "" } });
}

/** L1/L2: the owner's Facebook leads tab: totals, one row per connected Page (health, counts, Test and Update token), the newest log rows and the connect form. */
function intakeSection(t, lang, { baseUrl = "" } = {}) {
  const day = (d) => (d ? new Date(d).toISOString().slice(0, 10) : "—");
  const time = (d) => (d ? new Date(d).toISOString().slice(0, 16).replace("T", " ") : "—");
  const { rows, summary, agencies, log } = t;
  const why = (r) => (Intake.REASONS[r] || Intake.REASONS.token_invalid)[lang === "en" ? 1 : 0];
  const OUT = { created: ["ليد جديد", "New lead"], merged: ["اتضاف لليد", "Merged"], colleague: ["مع زميل", "Colleague"], repeat: ["مكرر", "Repeat"], erased_before: ["اتمسح قبل كده", "Erased before"], invalid: ["رقم غلط", "Invalid"], test: ["تجربة", "Test"], error: ["خطأ", "Error"] };
  return html`<section class="ui-card" id="lead-intake">
  <h2>${L(lang, "ليدز فيسبوك (أوتوماتيك)", "Facebook leads (automatic)")}</h2>
  <p class="muted">${L(lang, "كل شركة بتربط صفحتها هنا بالـ Page ID وتوكن الصفحة. أي ليد يملا فورم الإعلان بيوصل لوحده، ياخد المصدر، وبيروح للبروكر اللي عليه الدور. التوكن بيتحفظ مشفّر ومش بيظهر تاني.", "Connect an agency's Facebook Page here with its Page ID and Page access token. Every lead-ad form fill arrives by itself, gets the source and goes to the next broker in turn. The token is kept encrypted and never shown again.")}</p>
  <div class="grid" data-intake-summary>
    <div class="ui-card" data-figure><span class="muted">${L(lang, "شغالة", "Active")}</span><strong>${summary.active}</strong></div>
    <div class="ui-card" data-figure><span class="muted">${L(lang, "واقفة", "Disconnected")}</span><strong${summary.disconnected ? html` class="bad"` : ""}>${summary.disconnected}</strong></div>
    <div class="ui-card" data-figure><span class="muted">${L(lang, "ليدز (30 يوم)", "Leads (30 days)")}</span><strong>${summary.leads30}</strong></div>
    <div class="ui-card" data-figure><span class="muted">${L(lang, "فشل (30 يوم)", "Failed (30 days)")}</span><strong>${summary.failed30}</strong></div>
    <div class="ui-card" data-figure><span class="muted">${L(lang, "طلبات لفيسبوك (30 يوم، تقريبي)", "Facebook calls (30 days, estimate)")}</span><strong>${summary.graphCalls30}</strong></div>
  </div>
  ${rows.length
    ? html`<div class="ui-table-wrap"><table class="ui-table">
  <thead><tr><th scope="col">${L(lang, "الشركة", "Agency")}</th><th scope="col">${L(lang, "الصفحة", "Page")}</th><th scope="col">${L(lang, "الحالة", "Status")}</th><th scope="col">${L(lang, "آخر ليد", "Last lead")}</th><th scope="col">${L(lang, "24س / 7 أيام / 30 يوم", "24h / 7d / 30d")}</th><th scope="col">${L(lang, "فشل 30 يوم", "Failed 30d")}</th><th scope="col">${L(lang, "مكرر", "Repeats")}</th><th scope="col">${L(lang, "آخر خطأ", "Last error")}</th><th scope="col">${L(lang, "التوكن", "Token")}</th><th scope="col"></th></tr></thead>
  <tbody>${rows.map(
    (i) => html`<tr data-intake="${i.id}"${i.status === "disconnected" ? html` class="bad"` : ""}><td class="primary">${i.agency_name}</td><td data-label="${L(lang, "الصفحة", "Page")}">${i.page_name || i.name} <span class="muted" dir="ltr">${i.page_id || ""}</span><br><span class="muted">${i.source}</span></td>
      <td data-label="${L(lang, "الحالة", "Status")}">${i.status === "disconnected"
        ? html`<span class="bad ui-dot bad" data-status="disconnected">${icon("stop", 16)} ${L(lang, "واقفة", "Disconnected")}</span><br><span class="ui-small">${why(i.disconnect_reason)}</span><br><span class="muted ui-small" dir="ltr">${time(i.disconnected_at)}</span>`
        : html`<span class="ui-dot ok" data-status="active">${icon("check", 16)} ${L(lang, "شغالة", "Active")}</span>`}<br><span class="muted ui-small">${i.subscribed_at ? `${L(lang, "مشتركة", "Subscribed")} ${day(i.subscribed_at)}` : L(lang, "مش مشتركة", "Not subscribed")}</span></td>
      <td dir="ltr" data-label="${L(lang, "آخر ليد", "Last lead")}">${time(i.last_lead_at)}</td><td dir="ltr" data-label="${L(lang, "24س / 7 أيام / 30 يوم", "24h / 7d / 30d")}">${i.leads_24h} / ${i.leads_7d} / ${i.leads_30d}</td>
      <td class="num" data-label="${L(lang, "فشل 30 يوم", "Failed 30d")}">${i.failed_30d ? html`<span class="bad">${i.failed_30d}</span>` : "0"}</td><td class="num" data-label="${L(lang, "مكرر", "Repeats")}">${i.repeats_30d}</td>
      <td dir="ltr" data-label="${L(lang, "آخر خطأ", "Last error")}">${i.last_error_code ? html`${i.last_error_code}<br><span class="muted ui-small">${time(i.last_error_at)}</span>` : "—"}</td><td dir="ltr" data-label="${L(lang, "التوكن", "Token")}">${i.token_hint ? html`…${i.token_hint}` : "—"}</td>
      <td class="acts"><div class="stack">
        <form method="post" action="/app/owner/intake/${i.id}/test">${Kit.button({ type: "submit", variant: "quiet", label: L(lang, "تجربة", "Test") })}</form>
        <form method="post" action="/app/owner/intake/${i.id}/token" class="row" autocomplete="off"><input name="page_token" type="password" required autocomplete="off" dir="ltr" placeholder="${L(lang, "توكن جديد", "New token")}" aria-label="${L(lang, "توكن جديد", "New token")}">${Kit.button({ type: "submit", variant: "quiet", icon: "key", label: L(lang, "حدّث التوكن", "Update token") })}</form>
        <form method="post" action="/app/owner/intake/${i.id}/revoke" data-confirm="${L(lang, "الربط هيقف والتوكن هيتمسح. متأكد؟", "The connection will stop and the token will be deleted. Sure?")}">${Kit.button({ type: "submit", variant: "quiet", icon: "stop", label: L(lang, "وقّف", "Revoke") })}</form>
      </div></td></tr>`
  )}</tbody></table></div>`
    : html`<p class="muted">${L(lang, "مفيش صفحات مربوطة لسه.", "No Pages connected yet.")}</p>`}
  ${log.length
    ? html`<h3>${L(lang, "آخر 20 طلب", "Latest 20 requests")}</h3><div class="ui-table-wrap"><table class="ui-table">
  <thead><tr><th scope="col">${L(lang, "الوقت", "Time")}</th><th scope="col">${L(lang, "الشركة", "Agency")}</th><th scope="col">${L(lang, "المصدر", "Source")}</th><th scope="col">${L(lang, "النتيجة", "Result")}</th><th scope="col">${L(lang, "تفاصيل", "Detail")}</th></tr></thead>
  <tbody>${log.map((g) => html`<tr data-intake-log="${g.id}"><td dir="ltr" class="primary">${time(g.received_at)}</td><td data-label="${L(lang, "الشركة", "Agency")}">${g.agency_name}</td><td data-label="${L(lang, "المصدر", "Source")}">${g.intake_name}</td><td data-label="${L(lang, "النتيجة", "Result")}">${(OUT[g.outcome] || [g.outcome, g.outcome])[lang === "en" ? 1 : 0]}</td><td dir="ltr" data-label="${L(lang, "تفاصيل", "Detail")}">${g.phone_tail ? `…${g.phone_tail} ` : ""}${g.detail || ""}</td></tr>`)}</tbody></table></div>`
    : ""}
  <details><summary>${L(lang, "خطوات الربط", "Setup steps")}</summary><ol>
    <li>${L(lang, "الشركة تدّيك صلاحية الليدز (Leads) على صفحتها في فيسبوك.", "The agency gives you Leads access on its Facebook Page.")}</li>
    <li>${L(lang, "اعمل توكن صفحة طويل المدة بالصلاحيات: pages_show_list, pages_manage_metadata, leads_retrieval, pages_read_engagement.", "Create a long-lived Page access token with: pages_show_list, pages_manage_metadata, leads_retrieval, pages_read_engagement.")}</li>
    <li>${L(lang, "مرة واحدة بس في تطبيق Meta: Webhooks ← Page ← Callback URL:", "Once in the Meta app: Webhooks → Page → Callback URL:")} <code dir="ltr">${baseUrl}/webhook/leadgen</code>, ${L(lang, "و Verify token = قيمة WHATSAPP_VERIFY_TOKEN، واشترك في الحقل", "Verify token = the WHATSAPP_VERIFY_TOKEN value, and subscribe to the field")} <code dir="ltr">leadgen</code>.</li>
    <li>${L(lang, "املا الفورم تحت (Page ID + التوكن) ودوس ربط. التطبيق بيتأكد من التوكن ويشترك في الصفحة لوحده.", "Fill the form below (Page ID + token) and press Connect. The app checks the token and subscribes the Page by itself.")}</li>
    <li>${L(lang, "دوس «تجربة»، وبعدها ابعت ليد تجربة من Meta Lead Ads Testing Tool واتأكد إنه وصل لبروكر. (صفحات برّه شركتك محتاجة Advanced access / App Review.)", "Press Test, then send a test lead from Meta's Lead Ads Testing Tool and check it reaches a broker. (Pages outside your own business need Advanced access / App Review.)")}</li>
    <li>${L(lang, "لو الربط وقف (باسورد اتغير، حد اتشال من الصفحة): هات توكن جديد من الشركة ودوس «حدّث التوكن».", "If a connection stops (password changed, someone removed from the Page): get a new token from the agency and press Update token.")}</li>
  </ol></details>
  <form method="post" action="/app/owner/intake" class="row" autocomplete="off">
    <label>${L(lang, "الشركة", "Agency")} <select name="agency" required>${agencies.map((a) => html`<option value="${a.id}">${a.name}</option>`)}</select></label>
    <label>${L(lang, "الاسم", "Name")} <input name="name" required maxlength="60" value="Facebook ads"></label>
    <label>${L(lang, "المصدر", "Source")} <input name="source" required maxlength="60" value="Facebook"></label>
    <label>Page ID <input name="page_id" required inputmode="numeric" pattern="[0-9]{5,30}" dir="ltr"></label>
    <label>${L(lang, "توكن الصفحة (Page access token)", "Page access token")} <input name="page_token" type="password" required autocomplete="off" dir="ltr"></label>
    <label>${L(lang, "تنبيه لو مفيش ليدز (أيام)", "Alert after quiet days")} <input name="quiet_days" type="number" min="1" max="60" value="3" size="3"></label>
    ${Kit.button({ type: "submit", icon: "plus", label: L(lang, "ربط الصفحة", "Connect Page") })}
  </form>
</section>`;
}

/** Owner: agency referrals (Release B N9) — who invited whom and whether the free months were given; link an agency. */
function referralsSection(r, lang) {
  const day = (x) => new Date(x).toISOString().slice(0, 10);
  return html`<section class="ui-card" id="referrals">
  <h2>${L(lang, "الدعوات بين الشركات", "Agency referrals")}</h2>
  ${r.referrals.length
    ? html`<div class="ui-table-wrap"><table class="ui-table"><tbody>${r.referrals.map(
        (x) => html`<tr data-referral-row="${x.id}"><td class="primary">${x.name}</td><td data-label="${L(lang, "دعتها", "Invited by")}">${L(lang, "←", "→")} ${x.referrer_name}${x.referrer_year > 1 ? html` <span class="ui-chip" data-referral-repeat>${L(lang, `${x.referrer_year} في سنة`, `${x.referrer_year} in a year`)}</span>` : ""}</td><td data-label="${L(lang, "الحالة", "Status")}">${x.referral_rewarded_at ? html`${L(lang, "الشهرين اتحسبوا", "Both months given")} <span dir="ltr">${day(x.referral_rewarded_at)}</span>` : L(lang, "مستنية أول دفعة", "Waiting for its first payment")}</td></tr>`
      )}</tbody></table></div>`
    : html`<p class="muted">${L(lang, "مفيش دعوات لسه.", "No referrals yet.")}</p>`}
  ${r.linkable.length
    ? html`<form method="post" action="/app/owner/referrals" class="row">
    <label>${L(lang, "الشركة", "Agency")} <select name="agency">${r.linkable.map((a) => html`<option value="${a.id}">${a.name}</option>`)}</select></label>
    <label>${L(lang, "كود الشركة اللي دعتها", "Inviting agency's code")} <input name="code" required maxlength="12" dir="ltr"></label>
    ${Kit.button({ type: "submit", variant: "quiet", label: L(lang, "اربط", "Link") })}
  </form>`
    : ""}
  <p class="muted">${L(lang, "الشركة اللي اتدعت وتدفع أول باقة تاخد شهر زيادة، واللي دعتها تاخد شهر (على باقتها لو بتدفع، أو رصيد لأول دفعة جاية).", "An invited agency gets an extra month on its first plan payment, and its inviter gets one (on its paid plan, or as a credit for its next payment).")}</p>
</section>`;
}

const STUCK = {
  nothing_added: ["مضافش وحدة ولا ليد", "no unit or lead yet"],
  no_telegram: ["مربطش تيليجرام", "Telegram not linked"],
  quiet: ["مختفي من 7 أيام+", "quiet 7+ days"]
};

/** Onboarding: brokers who joined 2+ days ago and are stuck, with a WhatsApp link to reach them. */
function stuckSection(stuck, lang, pg) {
  const day = (t) => (t ? new Date(t).toISOString().slice(0, 10) : "—");
  return html`<section class="ui-card" id="stuck">
  <h2>${L(lang, `بروكرز محتاجين مساعدة (${pg.total})`, `Brokers who need a hand (${pg.total})`)}</h2>
  ${stuck.length
    ? html`<div class="ui-table-wrap"><table class="ui-table">
  <thead><tr><th scope="col">${L(lang, "البروكر", "Broker")}</th><th scope="col">${L(lang, "الشركة", "Agency")}</th><th scope="col">${L(lang, "انضم", "Joined")}</th><th scope="col">${L(lang, "آخر نشاط", "Last active")}</th><th scope="col">${L(lang, "واقف عند", "Stuck at")}</th><th scope="col"></th></tr></thead>
  <tbody>${stuck.map(
    (b) => html`<tr data-stuck="${b.id}"><td class="primary">${b.name} <span class="muted">(${b.role})</span></td><td data-label="${L(lang, "الشركة", "Agency")}">${b.agency_name}</td><td dir="ltr" data-label="${L(lang, "انضم", "Joined")}">${day(b.created_at)}</td><td dir="ltr" data-label="${L(lang, "آخر نشاط", "Last active")}">${day(b.last_active_at)}</td>
    <td data-label="${L(lang, "واقف عند", "Stuck at")}"><span class="ui-dot warn">${b.reasons.map((r) => (STUCK[r] || [r, r])[lang === "en" ? 1 : 0]).join(" · ")}</span></td>
    <td class="acts">${Kit.button({ href: `https://wa.me/${String(b.phone_number).replace(/[^0-9]/g, "")}`, variant: "quiet", icon: "chat", label: L(lang, "كلّمه", "Message"), attrs: { target: "_blank", rel: "noopener" } })}</td></tr>`
  )}</tbody></table></div>${pg.foot}`
    : html`<p class="muted">${L(lang, "مفيش حد واقف دلوقتي.", "Nobody is stuck right now.")}</p>`}
</section>`;
}

/** Owner: plans, bundles, credits per action, rates, margins, credit requests and per-agency grants (all stored in the database). */
function creditsSection(o, lang) {
  const pct = (m) => (m === null || m === undefined ? "—" : `${Math.round(m * 100)}%`);
  const num = (name, v, extra = "") => html`<input name="${name}" type="number" min="0" value="${v}" size="6"${extra ? html` ${extra}` : ""}>`;
  const day = (d) => new Date(d).toISOString().slice(0, 10);
  return html`<section class="ui-card stack" id="credit-requests" data-credit-requests>
  <h2>${L(lang, "طلبات زيادة الرصيد", "Credit requests")}</h2>
  ${o.requests.length
    ? html`<div class="ui-table-wrap"><table class="ui-table"><thead><tr><th scope="col">${L(lang, "الشركة", "Agency")}</th><th scope="col">${L(lang, "المدير", "Manager")}</th><th scope="col">${L(lang, "الطلب", "Asked")}</th><th scope="col"></th></tr></thead>
  <tbody>${o.requests.map(
    (r) => html`<tr data-credit-request="${r.id}"><td class="primary">${r.agency_name}</td><td data-label="${L(lang, "المدير", "Manager")}">${r.broker_name || "—"}</td><td data-label="${L(lang, "الطلب", "Asked")}">${r.credits}${r.note ? html` <span class="muted">${r.note}</span>` : ""} <span class="muted" dir="ltr">${day(r.created_at)}</span></td>
    <td class="acts"><form method="post" action="/app/owner/credit-requests/${r.id}" class="row"><input name="credits" type="number" min="1" value="${r.credits}" size="6" aria-label="${L(lang, "الرصيد", "Credits")}">
      ${Kit.button({ type: "submit", name: "decision", value: "approve", label: L(lang, "وافق", "Approve") })}
      ${Kit.button({ type: "submit", variant: "quiet", name: "decision", value: "decline", label: L(lang, "ارفض", "Decline") })}</form></td></tr>`
  )}</tbody></table></div>`
    : html`<p class="muted">${L(lang, "مفيش طلبات.", "No requests.")}</p>`}
  <form method="post" action="/app/owner/credit-grant" class="row" data-credit-grant>
    <label>${L(lang, "الشركة", "Agency")} <select name="agency" required>${o.agencies.map((a) => html`<option value="${a.id}">${a.name}</option>`)}</select></label>
    <label>${L(lang, "رصيد إضافي (للشهر الحالي)", "Extra credits (this month)")} <input name="credits" type="number" min="1" required size="6"></label>
    <label>${L(lang, "ملاحظة", "Note")} <input name="note" maxlength="100"></label>
    ${Kit.button({ type: "submit", label: L(lang, "ادّي رصيد", "Give credits") })}
  </form>
</section>
<form method="post" action="/app/owner/credit-plans" class="ui-card stack" id="credit-plans" data-credit-plans>
  <h2>${L(lang, "الباقات والرصيد", "Plans and credits")}</h2>
  <p class="muted">${L(lang, "كل الأرقام هنا من قاعدة البيانات وبتتطبق على الموقع والبوت فورًا. الهامش = السعر مقابل تكلفة الرصيد كله لو اتستخدم بالكامل.", "Every number here is stored in the database and applies to the site and the bot at once. Margin = price against the cost of the whole pool if fully used.")}</p>
  <div class="ui-table-wrap ui-edit"><table class="ui-table">
  <thead><tr><th scope="col">ID</th><th scope="col">${L(lang, "الاسم (ع)", "Name (ar)")}</th><th scope="col">${L(lang, "الاسم (إنجليزي)", "Name (en)")}</th><th scope="col">${L(lang, "السعر (ج.م/شهر)", "Price (EGP/month)")}</th><th scope="col">${L(lang, "مقاعد", "Seats")}</th><th scope="col">${L(lang, "وحدات", "Units")}</th><th scope="col">${L(lang, "رصيد/شهر", "Credits/month")}</th><th scope="col">${L(lang, "الأسعار حسب المدة (شهور:سعر)", "Prices by period (months:EGP)")}</th><th scope="col">${L(lang, "التكلفة", "Cost")}</th><th scope="col">${L(lang, "الهامش", "Margin")}</th><th scope="col">${L(lang, "مفعّلة", "On")}</th></tr></thead>
  <tbody>${o.plans.map(
    (p) => html`<tr data-credit-plan="${p.id}"><td dir="ltr" class="primary">${p.id}</td>
    <td data-label="${L(lang, "الاسم (ع)", "Name (ar)")}"><input name="p_${p.id}_name_ar" value="${p.name_ar}" maxlength="40" required></td><td data-label="${L(lang, "الاسم (إنجليزي)", "Name (en)")}"><input name="p_${p.id}_name_en" value="${p.name_en}" maxlength="40" required></td>
    <td data-label="${L(lang, "السعر (ج.م/شهر)", "Price (EGP/month)")}">${num(`p_${p.id}_price`, p.price_egp)}</td><td data-label="${L(lang, "مقاعد", "Seats")}">${num(`p_${p.id}_seats`, p.seats)}</td><td data-label="${L(lang, "وحدات", "Units")}">${num(`p_${p.id}_units`, p.units)}</td><td data-label="${L(lang, "رصيد/شهر", "Credits/month")}">${num(`p_${p.id}_credits`, p.credits)}</td>
    <td class="wide" data-label="${L(lang, "الأسعار حسب المدة (شهور:سعر)", "Prices by period (months:EGP)")}">${p.id === "free" || Plans.isTrialPlan(p.id) ? "—" : html`<input name="p_${p.id}_prices" value="${Credits.pricesText(p.prices)}" size="22" dir="ltr" placeholder="1:199, 6:1075, 12:1990" data-plan-prices="${p.id}">`}</td>
    <td data-label="${L(lang, "التكلفة", "Cost")}">${p.cost_egp}</td><td data-label="${L(lang, "الهامش", "Margin")}">${p.price_egp ? pct(p.margin) : "—"}</td>
    <td data-label="${L(lang, "مفعّلة", "On")}">${p.id === "free" ? icon("check", 14) : Plans.isTrialPlan(p.id) ? "—" : html`<input type="checkbox" name="p_${p.id}_active" value="on"${p.active ? html` checked` : ""}>`}</td></tr>`
  )}</tbody></table></div>
  <details><summary>${icon("plus", 16)} ${L(lang, "باقة جديدة", "Add a plan")}</summary><div class="row">
    <label>ID <input name="new_id" maxlength="20" pattern="[a-z0-9_]+" placeholder="team"></label>
    <label>${L(lang, "الاسم (ع)", "Name (ar)")} <input name="new_name_ar" maxlength="40"></label>
    <label>${L(lang, "الاسم (إنجليزي)", "Name (en)")} <input name="new_name_en" maxlength="40"></label>
    <label>${L(lang, "السعر", "Price")} <input name="new_price" type="number" min="0" size="6"></label>
    <label>${L(lang, "مقاعد", "Seats")} <input name="new_seats" type="number" min="1" size="4"></label>
    <label>${L(lang, "وحدات", "Units")} <input name="new_units" type="number" min="1" size="6"></label>
    <label>${L(lang, "رصيد/شهر", "Credits/month")} <input name="new_credits" type="number" min="0" size="6"></label>
    <label>${L(lang, "الأسعار حسب المدة", "Prices by period")} <input name="new_prices" size="22" dir="ltr" placeholder="1:199, 6:1075, 12:1990"></label>
  </div></details>
  <p class="muted">${L(lang, "الأسعار حسب المدة: شهور:سعر بفاصلة (مثال 1:199, 6:1075, 12:1990). المدة اللي مش مكتوبة مش متاحة للشراء. الباقة من غير أسعار مش بتتباع.", "Prices by period: months:price, comma separated (e.g. 1:199, 6:1075, 12:1990). A period left out is not sold; a plan with no prices cannot be bought.")}</p>
  ${Kit.button({ type: "submit", label: L(lang, "احفظ الباقات", "Save plans") })}
</form>
<form method="post" action="/app/owner/grace-ai" class="ui-card stack" id="grace-ai" data-grace-ai>
  <h2>${L(lang, "رصيد الذكاء الاصطناعي في فترة السماح (باقات 6 و12 شهر)", "AI credits in the grace period (6 and 12 month plans)")}</h2>
  <p class="muted">${L(lang, "من غير تجديد شهري. الرصيد = الأكبر بين المتبقي من آخر شهر مدفوع ونسبة من رصيد شهر واحد (مش الاتنين مع بعض). الباقات الشهرية: المتبقي بس.", "No monthly refill. Credits = the greater of what is left of the last paid month and this share of one month's pool (not both). Monthly plans get only what is left.")}</p>
  <label>${L(lang, "النسبة %", "Share %")} <input name="grace_ai_pct" type="number" min="0" max="100" value="${o.graceAiPct}" size="4" required></label>
  ${Kit.button({ type: "submit", label: L(lang, "احفظ", "Save") })}
</form>
<form method="post" action="/app/owner/credit-bundles" class="ui-card stack" id="credit-bundles" data-credit-bundles>
  <h2>${L(lang, "حزم الرصيد الإضافي", "Extra credit bundles")}</h2>
  <p class="muted">${L(lang, "الحزمة صالحة ٣٠ يوم من تاريخ التأكيد، وبتتحول للشهر اللي بعده.", "A bundle is valid for 30 days from confirmation and carries into the next month.")}</p>
  <div class="ui-table-wrap ui-edit"><table class="ui-table">
  <thead><tr><th scope="col">ID</th><th scope="col">${L(lang, "الاسم (ع)", "Name (ar)")}</th><th scope="col">${L(lang, "الاسم (إنجليزي)", "Name (en)")}</th><th scope="col">${L(lang, "السعر", "Price")}</th><th scope="col">${L(lang, "رصيد", "Credits")}</th><th scope="col">${L(lang, "التكلفة", "Cost")}</th><th scope="col">${L(lang, "الهامش", "Margin")}</th><th scope="col">${L(lang, "مفعّلة", "On")}</th></tr></thead>
  <tbody>${o.bundles.map(
    (b) => html`<tr data-credit-bundle="${b.id}"><td dir="ltr" class="primary">${b.id}</td>
    <td data-label="${L(lang, "الاسم (ع)", "Name (ar)")}"><input name="b_${b.id}_name_ar" value="${b.name_ar}" maxlength="40" required></td><td data-label="${L(lang, "الاسم (إنجليزي)", "Name (en)")}"><input name="b_${b.id}_name_en" value="${b.name_en}" maxlength="40" required></td>
    <td data-label="${L(lang, "السعر", "Price")}">${num(`b_${b.id}_price`, b.price_egp)}</td><td data-label="${L(lang, "رصيد", "Credits")}">${num(`b_${b.id}_credits`, b.credits)}</td><td data-label="${L(lang, "التكلفة", "Cost")}">${b.cost_egp}</td><td data-label="${L(lang, "الهامش", "Margin")}">${pct(b.margin)}</td>
    <td data-label="${L(lang, "مفعّلة", "On")}"><input type="checkbox" name="b_${b.id}_active" value="on"${b.active ? html` checked` : ""}></td></tr>`
  )}</tbody></table></div>
  <details><summary>${icon("plus", 16)} ${L(lang, "حزمة جديدة", "Add a bundle")}</summary><div class="row">
    <label>ID <input name="new_bundle_id" maxlength="20" pattern="[a-z0-9_]+" placeholder="b2000"></label>
    <label>${L(lang, "الاسم (ع)", "Name (ar)")} <input name="new_bundle_name_ar" maxlength="40"></label>
    <label>${L(lang, "الاسم (إنجليزي)", "Name (en)")} <input name="new_bundle_name_en" maxlength="40"></label>
    <label>${L(lang, "السعر", "Price")} <input name="new_bundle_price" type="number" min="1" size="6"></label>
    <label>${L(lang, "رصيد", "Credits")} <input name="new_bundle_credits" type="number" min="1" size="6"></label>
  </div></details>
  ${Kit.button({ type: "submit", label: L(lang, "احفظ الحزم", "Save bundles") })}
</form>
<form method="post" action="/app/owner/credit-actions" class="ui-card stack" id="credit-actions" data-credit-actions>
  <h2>${L(lang, "الرصيد لكل إجراء", "Credits per action")}</h2>
  <div class="row">${o.actions.map((a) => html`<label>${a[lang === "en" ? "label_en" : "label_ar"] || a.action} ${num(`a_${a.action}`, a.credits, `data-action="${a.action}"`)}</label>`)}</div>
  <div class="row">
    <label>${L(lang, "سعر الدولار للتخطيط (ج.م)", "Planning rate (EGP per USD)")} <input name="fx" type="number" min="1" step="0.5" value="${o.fx}" size="6"></label>
    <label>${L(lang, "تكلفة الرصيد الواحد ($)", "Cost per credit ($)")} <input name="cost_usd" type="number" min="0.0001" max="1" step="0.0001" value="${o.costUsd}" size="8"></label>
  </div>
  ${Kit.button({ type: "submit", label: L(lang, "احفظ", "Save") })}
</form>`;
}

/** Owner: every agency at a glance (plan in force, size, last seen), each linking to its own page. */
const PAGE = 25;
const PAGE_TAB = { ag: "agencies", stuck: "agencies", ai: "money", err: "health", log: "admin" };
/** One slice of a long owner list plus its "Showing x-y of N" footer (plain links, so it works without JS). Pages are in memory: the lists are capped upstream. */
function pageOwner(q, key, rows, lang, hash) {
  const total = rows.length, pages = Math.max(1, Math.ceil(total / PAGE));
  const page = Math.min(Period.pageOf(q[`${key}_page`], PAGE).page, pages), from = (page - 1) * PAGE;
  const params = {};
  for (const [k, v] of Object.entries(q || {})) if (typeof v === "string" && k !== `${key}_page`) params[k] = v;
  params.tab = PAGE_TAB[key];
  const href = (p) => `/app/owner${Period.qs(params, { [`${key}_page`]: p > 1 ? p : "" })}#${hash}`;
  const to = Math.min(total, from + PAGE);
  const foot = pages <= 1 ? "" : html`<div class="ui-table-foot" data-pager="${key}"><span data-pager-range dir="auto">${L(lang, `عرض ${from + 1}–${to} من ${total}`, `Showing ${from + 1}–${to} of ${total}`)}</span><span class="row">${page > 1 ? html`<a data-pager-prev href="${href(page - 1)}">${L(lang, "‹ السابق", "‹ Previous")}</a>` : ""}${page < pages ? html`<a data-pager-next href="${href(page + 1)}">${L(lang, "التالي ›", "Next ›")}</a>` : ""}</span></div>`;
  return { rows: rows.slice(from, from + PAGE), total, foot };
}

function agenciesSection(agencies, lang, pg) {
  const src = { pilot: L(lang, "تجريبي مجاني", "Pilot"), paid: L(lang, "مدفوع", "Paid"), trial: L(lang, "تجربة", "Trial"), free: L(lang, "مجاني", "Free"), grace: L(lang, "سماح", "Grace"), readonly: L(lang, "قراءة فقط", "Read-only"), blocked: L(lang, "متوقفة", "Stopped") };
  const day = (d) => (d ? new Date(d).toISOString().slice(0, 10) : "—");
  const founding = agencies.filter((a) => a.founding_partner).length;
  return html`<section class="ui-card list" id="agencies"><h2>${L(lang, `الشركات (${pg.total})`, `Agencies (${pg.total})`)}</h2>
  <p class="muted ui-small" data-founding-count="${founding}">${L(lang, `شركاء مؤسسين: ${founding} من ${OwnerAgencies.FOUNDING_MAX}. بيتحدد من صفحة الشركة. المميزات التشغيلية (صفر رسوم تأسيس ومساعدة في نقل البيانات) بتتم يدوي، والكود بيثبّت سعر أول تجديد بس.`, `Founding Partners: ${founding} of ${OwnerAgencies.FOUNDING_MAX}. Set on the agency's page. The extras (no setup fee, migration help) are handled by hand; the code only locks the first renewal's price.`)}</p>
  <div class="ui-table-wrap"><table class="ui-table"><thead><tr><th scope="col">${L(lang, "الشركة", "Agency")}</th><th scope="col">${L(lang, "الباقة", "Plan")}</th><th scope="col">${L(lang, "الأرقام", "Numbers")}</th><th scope="col">${L(lang, "آخر نشاط", "Last active")}</th></tr></thead><tbody>${agencies.map(
    (a) => html`<tr data-agency-row="${a.id}"><td class="primary"><a href="/app/owner/agencies/${a.id}"><strong>${a.name}</strong></a></td><td data-label="${L(lang, "الباقة", "Plan")}">${Plans.planName(a.effective.plan, lang)} · ${src[a.effective.source]}${a.effective.until ? ` ${L(lang, "لحد", "until")} ${day(a.effective.until)}` : ""}</td><td data-label="${L(lang, "الأرقام", "Numbers")}">${L(lang, `${a.brokers} بروكر · ${a.units} وحدة · ${a.leads30} ليد/30 يوم`, `${a.brokers} brokers · ${a.units} units · ${a.leads30} leads/30d`)}</td><td data-label="${L(lang, "آخر نشاط", "Last active")}">${a.suspended_at ? Kit.tag({ text: L(lang, "موقوفة", "Suspended"), tone: "bad" }) : a.approval === "pending" ? Kit.tag({ text: L(lang, "مستنية", "Pending"), tone: "info" }) : html`<b class="muted ui-small">${day(a.last_seen)}</b>`}</td></tr>`
  )}</tbody></table></div>${pg.foot}</section>`;
}

/** Owner: one agency's page with its controls. */
function agencyControlPage(a, lang, csrf, notice, founding = { used: 0, max: OwnerAgencies.FOUNDING_MAX }) {
  const hidden = html`<input type="hidden" name="_csrf" value="${csrf}">`;
  const day = (d) => (d ? new Date(d).toISOString().slice(0, 10) : "");
  return html`${Kit.pageHeading({ title: a.name })}
${notice || ""}
<div class="ui-kpis">
  <div class="ui-kpi"><span class="muted ui-small">${L(lang, "الباقة الحالية", "Plan in force")}</span><strong>${Plans.planName(a.effective.plan, lang)}</strong></div>
  <div class="ui-kpi"><span class="muted ui-small">${L(lang, "لحد", "Until")}</span><strong dir="ltr">${a.effective.until ? day(a.effective.until) : "—"}</strong></div>
  <div class="ui-kpi"><span class="muted ui-small">${L(lang, "بروكرز نشطين", "Active brokers")}</span><strong>${a.brokers}</strong></div>
  <div class="ui-kpi"><span class="muted ui-small">${L(lang, "وحدات متاحة", "Active units")}</span><strong>${a.units}</strong></div>
</div>
<section class="ui-card stack" id="plan"><h2>${L(lang, "تغيير الباقة", "Change the plan")}</h2>
  <form method="post" action="/app/owner/agencies/${a.id}/plan" class="stack">${hidden}
    <div class="pills">${Plans.PLANS.map((p) => Kit.choice({ name: "plan", value: p.id, checked: p.id === a.plan, text: Plans.planName(p, lang) }))}</div>
    <div class="grid two">
      <label>${L(lang, "مدفوعة لحد", "Paid until")}<input type="date" name="until" value="${day(a.paid_until)}"></label>
      <label>${L(lang, "أو عدد شهور من النهارده", "Or months from today")}<input type="number" name="months" min="0" max="36" inputmode="numeric"></label>
    </div>
    ${switchField({ name: "pilot", value: "1", on: a.pilot, lang, label: L(lang, "تجريبي مجاني (Pilot)", "Free pilot"), sentence: L(lang, "الشركة على باقة Office ببلاش لحد ما الـPOC يخلص.", "The agency is on the Office plan for free until the POC ends.") })}
    ${Kit.button({ type: "submit", label: L(lang, "حفظ الباقة", "Save the plan") })}
  </form>
  <p class="muted ui-small">${L(lang, "الأسعار في ملف الباقات؛ هنا بتغير باقة الشركة ومدتها بس.", "Prices live in the plans file; this only changes this agency's plan and dates.")}</p>
</section>
<section class="ui-card stack" id="founding" data-founding-partner="${a.founding_partner ? "1" : "0"}"><h2>${L(lang, "شريك مؤسس", "Founding Partner")}</h2>
  <p class="muted">${L(lang, `أول ${founding.max} شركة بس. المستخدمين: ${founding.used} من ${founding.max}. الشريك المؤسس بيتثبّت له سعر أول تجديد؛ الباقي (صفر رسوم تأسيس، مساعدة نقل البيانات) تشغيلي بإيدك.`, `First ${founding.max} agencies only. Used: ${founding.used} of ${founding.max}. A Founding Partner keeps the price for the first renewal cycle; the rest (no setup fee, migration help) is done by hand.`)}</p>
  <form method="post" action="/app/owner/agencies/${a.id}/founding" class="stack">${hidden}
    ${switchField({ name: "founding", value: "1", on: a.founding_partner, lang, label: L(lang, "شريك مؤسس", "Founding Partner"), sentence: L(lang, "تثبيت سعر التجديد الأول.", "Locks the price for the first renewal cycle.") })}
    ${Kit.button({ type: "submit", variant: "quiet", label: L(lang, "حفظ", "Save") })}
  </form>
</section>
<section class="ui-card stack" id="analytics" data-analytics-enabled="${a.analytics_enabled ? "1" : "0"}"><h2>${L(lang, "تحليلات السوق", "Market analytics")}</h2>
  <p class="muted">${L(lang, "لو فتحتها، مديرين الشركة (مش البروكرز) بيشوفوا صفحة «السوق»: مسار الليدز بتوعهم جنب متوسط السوق وتقارير المناطق اللي عندهم فيها وحدات. الأرقام مجمّعة ومجهولة.", "When on, the agency's managers (not brokers) see the Market page: their own lead funnel next to the market median and reports for the places where they have units. The numbers are anonymous aggregates.")}</p>
  <form method="post" action="/app/owner/agencies/${a.id}/analytics" class="stack">${hidden}
    ${switchField({ name: "on", value: "1", on: a.analytics_enabled, lang, label: L(lang, "تحليلات السوق", "Market analytics"), sentence: L(lang, "الشركة تشوف صفحة السوق.", "The agency sees the Market page.") })}
    ${Kit.button({ type: "submit", variant: "quiet", label: L(lang, "حفظ", "Save") })}
  </form>
</section>
<section class="ui-card stack" id="extra-seats" data-extra-seats="${a.extra_seats || 0}"><h2>${L(lang, "مستخدمين إضافيين (إداري)", "Extra seats (admin)")}</h2>
  <p class="muted">${L(lang, `حاليا: ${a.extra_seats || 0} من ${Plans.EXTRA_SEAT.max}. ${Plans.EXTRA_SEAT.priceEgp} ج.م للمستخدم في الشهر، بتتحاسب مقدماً على الشهور اللي فاضلة، وكل مستخدم بيزود ${Plans.EXTRA_SEAT.credits} رصيد في الشهر. مش ظاهرة للشركة غير في الإجماليات. بتتصفر لما تبدأ فترة مدفوعة جديدة بعد الانتهاء.`, `Now: ${a.extra_seats || 0} of ${Plans.EXTRA_SEAT.max}. ${Plans.EXTRA_SEAT.priceEgp} EGP a seat a month, billed up front for the months left; each seat adds ${Plans.EXTRA_SEAT.credits} credits a month. Agencies only see it in their seat and credit totals. Reset when a new paid period starts after expiry.`)}</p>
  <form method="post" action="/app/owner/agencies/${a.id}/extra-seats" class="row" data-confirm="${L(lang, "تسجّل دفعة مؤكدة وتزود المستخدمين؟", "Record a confirmed payment and add the seats?")}">${hidden}
    <label>${L(lang, "عدد المستخدمين", "Seats")} <input name="seats" type="number" min="1" max="${Plans.EXTRA_SEAT.max}" required size="3"></label>
    ${Kit.button({ type: "submit", label: L(lang, "ضيف", "Add") })}
  </form>
</section>
<section class="ui-card list" id="team"><h2>${L(lang, "الفريق", "Team")}</h2><ul class="rows">${a.team.map((b) => html`<li class="listrow">${b.name} <span class="muted ui-small">${b.role}</span>${b.is_active ? html`<b class="muted ui-small">${L(lang, "نشط", "Active")}</b>` : Kit.tag({ text: L(lang, "مقفول", "Off"), tone: "bad" })}</li>`)}</ul></section>
${a.payments.length ? html`<section class="ui-card list"><h2>${L(lang, "المدفوعات", "Payments")}</h2><ul class="rows">${a.payments.map((p) => html`<li class="listrow"><span dir="ltr">${p.reference}</span> ${money(p.amount_egp, lang)}<b class="muted ui-small">${p.status}</b></li>`)}</ul></section>` : ""}
<section class="ui-card stack" id="suspend"><h2>${a.suspended_at ? L(lang, "الشركة موقوفة", "Suspended") : L(lang, "إيقاف الشركة", "Suspend the agency")}</h2>
  <p class="muted">${a.suspended_at ? L(lang, `اتوقفت ${day(a.suspended_at)}. الرجوع بيرجّع نفس البروكرز اللي كانوا شغالين.`, `Suspended ${day(a.suspended_at)}. Resuming brings back the same brokers.`) : L(lang, "كل البروكرز بيقفوا عن الشغل (البيانات بتفضل كما هي) لحد ما ترجعها.", "Every broker stops working (all data stays) until you resume it.")}</p>
  <form method="post" action="/app/owner/agencies/${a.id}/${a.suspended_at ? "resume" : "suspend"}" data-confirm="${a.suspended_at ? L(lang, "ترجع الشركة؟", "Resume this agency?") : L(lang, `توقف ${a.name}؟`, `Suspend ${a.name}?`)}">${hidden}${Kit.button({ type: "submit", danger: !a.suspended_at, label: a.suspended_at ? L(lang, "رجّع الشركة", "Resume") : L(lang, "أوقف الشركة", "Suspend") })}</form>
</section>
<p>${Kit.button({ href: `/app/owner/agencies/${a.id}/ai-log`, label: L(lang, "سجل الذكاء الاصطناعي", "AI log"), variant: "quiet", size: "sm" })}</p>`;
}

/** Owner: an announcement to every manager, and the owner's own action log. */
function announceSection(log, lang, csrf, pg) {
  const label = { owner_plan: L(lang, "تغيير باقة", "Plan change"), owner_suspend: L(lang, "إيقاف", "Suspend"), owner_resume: L(lang, "رجوع", "Resume"), owner_announcement: L(lang, "إعلان", "Announcement"), owner_founding: L(lang, "شريك مؤسس", "Founding Partner"), owner_extra_seats: L(lang, "مستخدمين إضافيين", "Extra seats"), owner_analytics: L(lang, "تحليلات السوق", "Market analytics") };
  return html`<section class="ui-card stack" id="announce"><h2>${L(lang, "إعلان لكل المديرين", "Announcement to every manager")}</h2>
  <form method="post" action="/app/owner/announce" class="stack" data-confirm="${L(lang, "تبعت الإعلان لكل المديرين؟", "Send this to every manager?")}"><input type="hidden" name="_csrf" value="${csrf}">
    <label>${L(lang, "العنوان", "Title")}<input name="title" required maxlength="120"></label>
    <label>${L(lang, "التفاصيل (اختياري)", "Details (optional)")}<textarea name="body" rows="3" maxlength="600"></textarea></label>
    ${Kit.button({ type: "submit", label: L(lang, "ابعت", "Send") })}
  </form></section>
<section class="ui-card list" id="owner-log"><h2>${L(lang, "سجل تصرفاتك", "Your actions log")}</h2>
  ${log.length ? html`<ul class="rows">${log.map((r) => html`<li class="listrow"><span>${label[r.operation_type] || r.operation_type}${r.agency ? ` · ${r.agency}` : ""}${r.metadata?.plan ? ` · ${r.metadata.plan}` : ""}${r.metadata?.title ? ` · ${r.metadata.title}` : ""}</span><b class="muted ui-small" dir="ltr">${new Date(r.created_at).toISOString().slice(0, 16).replace("T", " ")}</b></li>`)}</ul>${pg.foot}` : html`<p class="muted">${L(lang, "مفيش لسه.", "Nothing yet.")}</p>`}
</section>`;
}

/** Demo requests from the landing page (offices of 15+ seats): the owner can start a guided 14-day pilot from each. */
function demosSection(demos, lang, csrf) {
  return html`<section class="ui-card" id="demos">
  <h2>${L(lang, "طلبات العرض المباشر (مكاتب ١٥+)", "Demo requests (offices 15+)")}</h2>
  ${(demos || []).length
    ? html`<div class="ui-table-wrap"><table class="ui-table"><tbody>${demos.map(
        (t) => html`<tr data-demo="${t.id}"><td dir="ltr" class="primary">#D${t.id} ${t.name}</td><td data-label="${L(lang, "الشركة", "Agency")}">${t.agency_name || "—"}</td><td dir="ltr" data-label="${L(lang, "التليفون", "Phone")}"><a href="tel:${t.phone_e164}">${t.phone_e164}</a></td><td data-label="${L(lang, "الفريق", "Team")}">${t.team_size ?? "—"}</td><td dir="ltr" data-label="${L(lang, "التاريخ", "Date")}">${new Date(t.created_at).toISOString().slice(0, 10)}</td>
  <td class="acts">${t.pilot_agency_id
          ? html`<a href="/app/owner/agencies/${t.pilot_agency_id}">${L(lang, "تجريبي اتعمل", "Pilot created")}</a>`
          : html`<form method="post" action="/app/owner/demos/${t.id}/pilot" data-confirm="${L(lang, `تعمل تجريبي ${AgencyCreate.PILOT_DAYS} يوم لـ ${t.agency_name || t.name}؟`, `Create a ${AgencyCreate.PILOT_DAYS}-day pilot for ${t.agency_name || t.name}?`)}"><input type="hidden" name="_csrf" value="${csrf}">${Kit.button({ type: "submit", variant: "quiet", label: L(lang, `تجريبي ${AgencyCreate.PILOT_DAYS} يوم`, `${AgencyCreate.PILOT_DAYS}-day pilot`) })}</form>`}</td></tr>`
      )}</tbody></table></div>`
    : html`<p class="muted">${L(lang, "مفيش لسه.", "None yet.")}</p>`}
</section>`;
}

const OWNER_TABS = { overview: 0, agencies: 1, money: 2, market: 3, health: 4, admin: 6 }; // 5 = Search review, a plain link tab

function ownerPage(d, lang, { overview = "", billing = null, notice = null, reading = [], credits = null, referrals = null, intakes = { rows: [], summary: { active: 0, disconnected: 0, leads30: 0, failed30: 0, graphCalls30: 0 }, agencies: [], log: [] }, openTab = 0, boards = {}, boardDays = 7, needs = null, stuck = [], agencies = [], log = [], csrf = "", places = { groups: [], topAreas: [], subzones: [] }, analytics = null, pg = {}, ov = null, charts = {} } = {}) {
  const usd = (n) => `$${Number(n).toFixed(n < 1 ? 4 : 2)}`;
  return html`${Kit.pageHeading({ title: L(lang, "متابعة التطبيق", "App tracking") })}
${notice || ""}
${intakeBanner(intakes.rows, lang)}
${tabs("owner_tab", [
  [L(lang, "نظرة عامة", "Overview"), html`${needs ? OwnerNeedsView.trialTiles(needs.trial, lang) : ""}${needs ? OwnerNeedsView.needsCard(needs.rows, lang) : ""}${overview}${weeklySection(d, lang, charts.plan)}${boards.overview || ""}${boards.operations || ""}${ov ? OwnerOverviewView.rows(lang, ov, "overview") : ""}`],
  [L(lang, "الشركات", "Agencies"), html`${needs ? OwnerNeedsView.trialTiles(needs.trial, lang) : ""}${agenciesSection(agencies, lang, pg.ag)}${billing ? signupSections(billing, lang) : ""}${demosSection(d.demos, lang, csrf)}${legacyTrialsSection(d, lang)}${stuckSection(stuck, lang, pg.stuck)}${referrals ? referralsSection(referrals, lang) : ""}${boards.agencies || ""}`],
  [L(lang, "الفلوس", "Money"), html`${OwnerBar.subRow(lang, "money", "payments", boardDays)}${billing ? paymentsSection(billing, lang) : ""}${credits ? creditsSection(credits, lang) : ""}${aiAgenciesSection(d, lang, usd, pg.ai, charts.ai)}${readingSection(reading, lang)}`],
  [L(lang, "الليدز والسوق", "Leads & market"), html`${ov ? OwnerOverviewView.rows(lang, ov, "market") : ""}${intakeSection(intakes, lang, { baseUrl: require("../../lib/links").siteOrigin() })}${analytics ? AnalyticsView.ownerTab(analytics.data, analytics.status, lang, csrf) : ""}`],
  [L(lang, "الصحة", "Health"), html`${OwnerBar.subRow(lang, "health", "now", boardDays)}${deliverySection(d.delivery, lang)}${errorsSections(d, lang, pg.err)}${jobsSection(d, lang)}`],
  [L(lang, "مراجعة البحث", "Search review"), "", "/app/owner/searches"],
  [L(lang, "الإدارة", "Admin"), html`${announceSection(log, lang, csrf, pg.log)}${require("../views/placeReview").placesSection(places, lang, csrf)}${boards.content || ""}`]
], { open: openTab, cls: "ui-owner-tabs ui-radio-tabs" })}`;
}

function weeklySection(d, lang, planMix = "") {
  return html`<section class="ui-card">
  <h2>${L(lang, "كل أسبوع", "Weekly")}</h2>
  ${OwnerCharts.weekly(d.weeks, lang)}${planMix}
  <details><summary>${L(lang, "الجدول", "Table")}</summary>
  <div class="ui-table-wrap"><table class="ui-table">
  <thead><tr><th scope="col">${L(lang, "الأسبوع", "Week")}</th><th scope="col">${L(lang, "شركات نشطة", "Active agencies")}</th><th scope="col">${L(lang, "بروكرز نشطين", "Active brokers")}</th><th scope="col">${L(lang, "وحدات", "Units")}</th><th scope="col">${L(lang, "ليدز", "Leads")}</th><th scope="col">${L(lang, "صفقات", "Deals")}</th><th scope="col">${L(lang, "أخطاء", "Errors")}</th><th scope="col">${L(lang, "بلاغات", "Bug reports")}</th></tr></thead>
  <tbody>${d.weeks.map(
    (w) => html`<tr data-week="${w.week}"><td dir="ltr" class="primary">${w.week}</td><td class="num" data-label="${L(lang, "شركات نشطة", "Active agencies")}">${w.agencies}</td><td class="num" data-label="${L(lang, "بروكرز نشطين", "Active brokers")}">${w.brokers}</td><td class="num" data-label="${L(lang, "وحدات", "Units")}">${w.units}</td><td class="num" data-label="${L(lang, "ليدز", "Leads")}">${w.leads}</td><td class="num" data-label="${L(lang, "صفقات", "Deals")}">${w.deals}</td><td class="num" data-label="${L(lang, "أخطاء", "Errors")}">${w.errors}</td><td class="num" data-label="${L(lang, "بلاغات", "Bug reports")}">${w.reports}</td></tr>`
  )}</tbody></table></div></details>
  <p class="muted">${L(lang, "نشط = استخدم البوت أو الموقع في الأسبوع الحالي (الأسبوع بيبدأ السبت).", "Active = used the bot or the website that week (weeks start on Saturday).")}</p>
</section>`;
}

function aiAgenciesSection(d, lang, usd, pg, chart = "") {
  return html`<section class="ui-card" id="ai-agencies">
  <h2>${L(lang, "الذكاء الاصطناعي لكل شركة (آخر 30 يوم)", "AI per agency (last 30 days)")}</h2>
  ${chart}
  <details><summary>${L(lang, "الجدول", "Table")}</summary>
  <div class="ui-table-wrap"><table class="ui-table">
  <thead><tr><th scope="col">${L(lang, "الشركة", "Agency")}</th><th scope="col">${L(lang, "بروكرز", "Brokers")}</th><th scope="col">Telegram</th><th scope="col">${L(lang, "طلبات AI", "AI calls")}</th><th scope="col">${L(lang, "فشلت", "Failed")}</th><th scope="col">${L(lang, "التكلفة", "Cost")}</th></tr></thead>
  <tbody>${d.agencies.map(
    (a) => html`<tr data-agency="${a.system ? "none" : a.id}"><td class="primary">${a.system ? L(lang, "من غير شركة (النظام / المالك)", "No agency (system / owner)") : html`<a href="/app/owner/agencies/${a.id}/ai-log" title="${L(lang, "سجل الذكاء الاصطناعي", "AI log")}">${a.name}</a>`}</td><td class="num" data-label="${L(lang, "بروكرز", "Brokers")}">${a.brokers ?? 0}</td><td class="num" data-label="Telegram">${a.telegram ?? 0}</td><td class="num" data-label="${L(lang, "طلبات AI", "AI calls")}">${a.calls}</td><td class="num" data-label="${L(lang, "فشلت", "Failed")}">${a.failed}</td><td class="num" dir="ltr" data-label="${L(lang, "التكلفة", "Cost")}">${usd(a.usd)}</td></tr>`
  )}</tbody>
  <tfoot><tr><td colspan="5">${L(lang, "الإجمالي", "Total")}</td><td dir="ltr" data-total-usd="${d.totalUsd.toFixed(4)}">${usd(d.totalUsd)}</td></tr></tfoot></table></div></details>${pg.foot}
</section>`;
}

function errorsSections(d, lang, pg) {
  return html`<section class="ui-card">
  <h2>${L(lang, "أخطاء وبلاغات مفتوحة (آخر 7 أيام)", "Open errors and reports (last 7 days)")}</h2>
  ${d.topErrors.length
    ? html`<div class="ui-table-wrap"><table class="ui-table"><thead><tr><th scope="col">#</th><th scope="col">${L(lang, "النوع", "Kind")}</th><th scope="col">${L(lang, "المصدر", "Source")}</th><th scope="col">${L(lang, "الرسالة", "Message")}</th><th scope="col">${L(lang, "مرات", "Times")}</th></tr></thead>
  <tbody>${d.topErrors.map((e) => html`<tr><td dir="ltr" class="primary">${e.kind === "report" ? "#R" : "#E"}${e.last_id}</td><td data-label="${L(lang, "النوع", "Kind")}">${e.kind}</td><td data-label="${L(lang, "المصدر", "Source")}">${e.source}</td><td dir="ltr" data-label="${L(lang, "الرسالة", "Message")}">${String(e.message || "").slice(0, 140)}</td><td class="num" data-label="${L(lang, "مرات", "Times")}">${e.n}</td></tr>`)}</tbody></table></div>`
    : html`<p class="muted">${L(lang, "مفيش.", "None.")}</p>`}
</section>
<section class="ui-card" id="error-log">
  <h2>${L(lang, "سجل الأخطاء (آخر 7 أيام)", "Error log (last 7 days)")}</h2>
  ${(d.recentErrors || []).length
    ? html`<div class="ui-table-wrap"><table class="ui-table"><thead><tr><th scope="col">#</th><th scope="col">${L(lang, "الوقت", "Time")}</th><th scope="col">${L(lang, "النوع", "Kind")}</th><th scope="col">${L(lang, "المصدر", "Source")}</th><th scope="col">${L(lang, "الرسالة", "Message")}</th><th scope="col">${L(lang, "مرات", "Times")}</th></tr></thead>
  <tbody>${d.recentErrors.map((e) => html`<tr data-error="${e.id}">
    <td dir="ltr" class="primary">${e.kind === "report" ? "#R" : "#E"}${e.id}</td>
    <td dir="ltr" class="nowrap" data-label="${L(lang, "الوقت", "Time")}">${new Date(e.created_at).toISOString().slice(0, 16).replace("T", " ")}</td>
    <td data-label="${L(lang, "النوع", "Kind")}">${e.kind}</td><td dir="ltr" data-label="${L(lang, "المصدر", "Source")}">${e.source}</td>
    <td dir="ltr" class="wide" data-label="${L(lang, "الرسالة", "Message")}"><div>${String(e.message || "").slice(0, 300)}</div>${e.path ? html`<div class="muted">${e.path}</div>` : ""}
      <details><summary>${L(lang, "التفاصيل", "Details")}</summary>
      <pre dir="ltr">${e.stack || L(lang, "مفيش stack.", "No stack.")}</pre>
      <p class="muted" dir="ltr">agency ${e.agency_id || "—"} · broker ${e.broker_id || "—"}${e.resolved_at ? " · resolved" : ""}</p></details></td>
    <td class="num" data-label="${L(lang, "مرات", "Times")}">${e.n}</td></tr>`)}</tbody></table></div>${pg.foot}`
    : html`<p class="muted">${L(lang, "مفيش أخطاء في آخر 7 أيام.", "No errors in the last 7 days.")}</p>`}
</section>`;
}

function legacyTrialsSection(d, lang) {
  return html`<section class="ui-card" id="trials">
  <h2>${L(lang, "طلبات التجربة (القديمة)", "Trial requests (legacy form)")}</h2>
  ${d.trials.length
    ? html`<div class="ui-table-wrap"><table class="ui-table"><tbody>${d.trials.map(
        (t) => html`<tr data-trial="${t.id}"><td dir="ltr" class="primary">#T${t.id} ${t.name}</td><td data-label="${L(lang, "الشركة", "Agency")}">${t.agency_name || "—"}</td><td dir="ltr" data-label="${L(lang, "التليفون", "Phone")}"><a href="tel:${t.phone_e164}">${t.phone_e164}</a></td><td data-label="${L(lang, "الفريق", "Team")}">${t.team_size ?? "—"}</td><td dir="ltr" data-label="${L(lang, "التاريخ", "Date")}">${new Date(t.created_at).toISOString().slice(0, 10)}</td></tr>`
      )}</tbody></table></div>`
    : html`<p class="muted">${L(lang, "مفيش لسه.", "None yet.")}</p>`}
</section>`;
}

function jobsSection(d, lang) {
  return html`<section class="ui-card">
  <h2>${L(lang, "المهام الخلفية", "Background jobs")}</h2>
  <div class="ui-table-wrap"><table class="ui-table"><tbody>${d.jobs.map(
    (j) => html`<tr data-job="${j.name}"><td dir="ltr" class="primary">${j.name}</td><td data-label="${L(lang, "الحالة", "Status")}"><span class="ui-dot ${j.last_status === "failed" ? "bad" : j.last_status === "running" ? "warn" : "ok"}">${j.last_status || "—"}</span></td><td dir="ltr" data-label="${L(lang, "آخر مرة", "Last run")}">${j.last_finished_at ? new Date(j.last_finished_at).toISOString().slice(0, 16).replace("T", " ") : "—"}</td></tr>`
  )}</tbody></table></div>
</section>`;
}

/** Owner board: how notifications are going out (Telegram, website push, app push). Counts and error codes only. */
function deliverySection(dv, lang) {
  if (!dv) return "";
  const channelName = { telegram: "Telegram", webpush: L(lang, "push الموقع", "Website push"), apppush: L(lang, "push التطبيق", "App push"), inbox: L(lang, "الصندوق فقط", "Inbox only") };
  const kindName = { daily_brief: L(lang, "ملخص الصبح", "Morning brief"), daily_digest: L(lang, "ملخص المسا", "Evening digest") };
  const bad = dv.stuck > 0 || dv.days.some((x, i) => i === 0 && x.failed > 0);
  return html`<section class="ui-card" id="delivery">
  <h2>${L(lang, "وصول الإشعارات", "Notification delivery")}${bad ? html` ${Kit.tag({ text: L(lang, "فيه مشكلة", "Problem"), tone: "bad", data: { "delivery-bad": true } })}` : ""}</h2>
  <p class="muted">${L(lang, "بتحاول تاني لوحدها", "Retrying now")}: <b data-delivery-retrying>${dv.retrying}</b> · ${L(lang, "عالقة", "Stuck")}: <b data-delivery-stuck>${dv.stuck}</b></p>
  ${OwnerCharts.deliveryFailures(dv.days, lang)}
  ${dv.daily.length
    ? html`<div class="ui-table-wrap"><table class="ui-table"><thead><tr><th scope="col">${L(lang, "النهارده", "Today")}</th><th scope="col">${L(lang, "اتبعتت", "Sent")}</th><th scope="col">${L(lang, "فشلت", "Failed")}</th><th scope="col">${L(lang, "اتخطت", "Skipped")}</th><th scope="col">${L(lang, "مستنية", "Waiting")}</th></tr></thead>
  <tbody>${dv.daily.map((r) => html`<tr data-delivery-kind="${r.kind}"><td class="primary">${kindName[r.kind] || r.kind}</td><td class="num" data-label="${L(lang, "اتبعتت", "Sent")}">${r.sent}</td><td class="num" data-label="${L(lang, "فشلت", "Failed")}">${r.failed}</td><td class="num" data-label="${L(lang, "اتخطت", "Skipped")}">${r.skipped}</td><td class="num" data-label="${L(lang, "مستنية", "Waiting")}">${r.waiting}</td></tr>`)}</tbody></table></div>`
    : html`<p class="muted">${L(lang, "لسه ملخص النهارده ما اتبعتش.", "Today's brief and digest have not gone out yet.")}</p>`}
  ${dv.days.length
    ? html`<details><summary>${L(lang, "الجدول", "Table")}</summary><div class="ui-table-wrap"><table class="ui-table"><thead><tr><th scope="col">${L(lang, "اليوم", "Day")}</th><th scope="col">${L(lang, "اتبعتت", "Sent")}</th><th scope="col">${L(lang, "نجحت بعد إعادة", "Sent after retry")}</th><th scope="col">${L(lang, "فشلت", "Failed")}</th><th scope="col">${L(lang, "اتخطت", "Skipped")}</th></tr></thead>
  <tbody>${dv.days.map((r) => html`<tr data-delivery-day="${r.day}"><td dir="ltr" class="primary">${r.day}</td><td class="num" data-label="${L(lang, "اتبعتت", "Sent")}">${r.sent}</td><td class="num" data-label="${L(lang, "نجحت بعد إعادة", "Sent after retry")}">${r.retried_ok}</td><td class="num" data-label="${L(lang, "فشلت", "Failed")}">${r.failed ? html`<b>${r.failed}</b>` : 0}</td><td class="num" data-label="${L(lang, "اتخطت", "Skipped")}">${r.skipped}</td></tr>`)}</tbody></table></div></details>`
    : html`<p class="muted">${L(lang, "مفيش إشعارات في آخر 7 أيام.","No notifications in the last 7 days.")}</p>`}
  ${dv.channels.length ? html`<p class="muted">${L(lang, "آخر 24 ساعة حسب القناة", "Last 24 hours by channel")}: ${dv.channels.map((c) => `${channelName[c.channel] || c.channel} ${c.n}`).join(" · ")}</p>` : ""}
  ${dv.failures.length
    ? html`<details><summary>${L(lang, "آخر الإشعارات اللي فشلت", "Latest failed sends")}</summary>
  <div class="ui-table-wrap"><table class="ui-table"><tbody>${dv.failures.map((f) => html`<tr><td dir="ltr" class="primary">${new Date(f.created_at).toISOString().slice(0, 16).replace("T", " ")}</td><td dir="ltr" data-label="${L(lang, "النوع", "Kind")}">${f.kind}</td><td dir="ltr" data-label="${L(lang, "الخطأ", "Error")}">${f.error}</td><td class="num" data-label="${L(lang, "محاولات", "Attempts")}">×${f.attempts}</td></tr>`)}</tbody></table></div></details>`
    : ""}
</section>`;
}

function register(web, { pool, page }) {
  web.get("/dashboard", async (req, res) => {
    const lang = langOf(req);
    const from = String(req.query.from || "");
    const to = String(req.query.to || "");
    const range = (from || to) ? resolveInterval({ from, to, maxDays: MAX_FILTER_DAYS }) : null;
    if (range?.error && Dash.isManager(req.session.broker)) {
      const title = L(lang, "فترة التقرير", "Report period");
      return page(req, res, { title, nav: "dashboard", body: html`${Kit.pageHeading({ title })}${Kit.notice({ tone: "bad", text: L(lang, "اختار فترة صحيحة ٥ سنين أو أقل.", "Choose a valid date range of 5 years or less.") })}<a href="/app/dashboard">${L(lang, "ارجع للوحة", "Back to dashboard")}</a>` }, 422);
    }
    const d = await Dash.agencyDashboard(pool, req.session.broker, { webTrends: true, days: req.query.days, from, to, brokerId: String(req.query.broker || "") || null, teamLeadId: String(req.query.team || "") || null });
    if (!d) return res.status(403).type("text/plain").send(L(lang, "للمديرين بس", "Managers only"));
    const SmartAttention = require("../../services/smartAttention");
    const recoveryRange = Dash.periodInterval({ days: req.query.days, from, to });
    const [leases, targets, allowance, smartAttention, recovery] = await Promise.all([
      Leases.upcoming(pool, req.session.broker, { brokerId: d.brokerId, teamLeadId: d.teamLeadId }),
      Targets.progress(pool, req.session.broker.agency_id),
      Billing.allowance(pool, req.session.broker.agency_id),
      SmartAttention.build(pool, req.session.broker, { brokerId: d.brokerId, teamLeadId: d.teamLeadId, dashboard: d, lang }),
      Dash.recoverySummary(pool, req.session.broker, { since: recoveryRange.since, until: recoveryRange.until, brokerId: d.brokerId, teamLeadId: d.teamLeadId })
    ]);
    return page(req, res, { title: dashboardTitle(d, lang), nav: "dashboard", body: html`${agencyPage(d, lang, {
      from, to, smartAttention, recovery, owner: isAgencyOwner(req.session.broker),
      team: html`${targetsSection([...targets.values()], lang)}`,
      leasesCard: leaseEnds(leases || [], lang),
      open: 0,
      planWarning: preEndBanner(allowance, lang),
      unitWarning: require("./plan").unitBanner(await Billing.unitStatus(pool, req.session.broker.agency_id), lang)
    })}` });
  });

  // Who sees a unit's private details (services/unitPrivacy.js); the agency owner only.
  web.post("/dashboard/secret-details", async (req, res) => {
    const out = await Privacy.setScope(pool, req.session.broker, String(req.body.scope || ""));
    if (!out.ok) return res.status(403).type("text/plain").send(L(langOf(req), "لمالك الشركة بس", "Agency owner only"));
    if (req.body.return === "settings") return res.redirect(303, "/app/settings?saved=1#data-security");
    return res.redirect(303, "/app/settings?saved=1#data-security");
  });

  // Brokers adding and editing units (services/unitRights.js); the agency owner only.
  web.post("/dashboard/brokers-edit-units", async (req, res) => {
    const out = await Rights.setBrokersMayWrite(pool, req.session.broker, req.body.allowed === "on");
    if (!out.ok) return res.status(403).type("text/plain").send(L(langOf(req), "لمالك الشركة بس", "Agency owner only"));
    if (req.get("X-Requested-With") === "fetch") return res.sendStatus(204);
    if (req.body.return === "settings") return res.redirect(303, "/app/settings?saved=1#broker-edit");
    return res.redirect(303, "/app/settings?saved=1#broker-edit");
  });

  // What brokers see of the agency's leads (services/leadScope.js); the agency owner only.
  web.post("/dashboard/brokers-see-all-leads", async (req, res) => {
    const out = await require("../../services/leadScope").setBrokersSeeAll(pool, req.session.broker, req.body.allowed === "on");
    if (!out.ok) return res.status(403).type("text/plain").send(L(langOf(req), "لمالك الشركة بس", "Agency owner only"));
    if (req.get("X-Requested-With") === "fetch") return res.sendStatus(204);
    if (req.body.return === "settings") return res.redirect(303, "/app/settings?saved=1#lead-scope");
    return res.redirect(303, "/app/settings?saved=1#lead-scope");
  });

  // Managers configure upload and row assignment for data entry independently.
  web.post("/dashboard/data-entry-cold-call", async (req, res) => {
    const out = await require("../../services/coldCallScope").setPermissions(pool, req.session.broker, { upload: req.body.upload === "on", assign: req.body.assign === "on" });
    if (!out.ok) return res.status(403).type("text/plain").send(L(langOf(req), "لمالك الشركة بس", "Agency owner only"));
    if (req.body.return === "settings") return res.redirect(303, "/app/settings?saved=1#data-entry-cold-call");
    return res.redirect(303, "/app/settings?saved=1#data-entry-cold-call");
  });

  // The whole inventory as Excel: managers only, and every download is logged.
  web.get("/units-export.xlsx", async (req, res) => {
    const { broker } = req.session;
    if (!isManager(broker)) return res.status(403).type("text/plain").send(L(langOf(req), "للمديرين بس", "Managers only"));
    const t0 = Date.now();
    try {
      await Audit.recordStrict(pool, { agencyId: broker.agency_id, brokerId: broker.id, action: "command_inventory_export", payload: { channel: "web" } });
    } catch {
      return res.status(503).type("text/plain").send(L(langOf(req), "مقدرناش نسجّل التنزيل عشان كده ماتنفذش. جرّب تاني بعد شوية.", "Could not record this download, so it was not done. Try again shortly."));
    }
    const { rows: listings } = await pool.query("SELECT * FROM listings WHERE " + Vis.units("listings") + " AND agency_id = $1 AND status = 'active' ORDER BY created_at DESC", [broker.agency_id]);
    const { rows: agencies } = await pool.query("SELECT * FROM agencies WHERE id = $1", [broker.agency_id]);
    let buf;
    try {
      buf = await require("../../lib/excel").buildInventoryOffThread({ listings, agency: agencies[0], broker, lang: langOf(req) });
    } catch (err) {
      if (err.code !== "QUEUE_FULL") throw err;
      return res.status(503).set("Retry-After", "30").type("text/plain").send(L(langOf(req), "في ملفات تانية بتتجهز دلوقتي. جرّب تاني بعد شوية.", "Other exports are being prepared right now. Try again shortly."));
    }
    logOperation(pool, { agency_id: broker.agency_id, broker_id: broker.id, operation_type: "command_inventory_export", status: "success", total_duration_ms: Date.now() - t0, metadata: { channel: "web", rowsCount: listings.length } });
    return res
      .set({ "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "Content-Disposition": `attachment; filename="Inventory_${new Date().toISOString().slice(0, 10)}.xlsx"` })
      .send(buf);
  });

  // A form's answer opens the tab its form lives in (an explicit { tab } wins).
  const tabOfPath = (p) => (/\/(places|areas|announce)\b/.test(p) ? OWNER_TABS.admin : /\/(payment|pay-to|credit|grace-ai|price-reading)/.test(p) ? OWNER_TABS.money : /\/(signup|agencies|demos|trials|grace|referrals)/.test(p) ? OWNER_TABS.agencies : OWNER_TABS.overview);
  const ownerView = async (req, res, notice = null, status = 200, { tab: tab0 = tabOfPath(req.path || "") } = {}) => {
    let tab = tab0;
    const d = await Dash.ownerDashboard(pool, req.session.broker);
    if (!d) return notFound(req, res, page);
    const per = Period.parse(req.query.period);
    const pf = await Dash.ownerPeriod(pool, req.session.broker, per);
    const tone = (k) => { const up = pf.now[k] > pf.before[k], down = pf.now[k] < pf.before[k]; return k === "errors" || k === "reports" ? (up ? "bad" : down ? "good" : "") : up ? "good" : ""; };
    const cell = (ar, en, k) => UI.kpi({ label: L(langOf(req), ar, en), value: pf.now[k], delta: Period.change(pf.now[k], pf.before[k], langOf(req)), tone: tone(k) });
    const strip = html`<section data-owner-period>${Period.tabs("/app/owner", { period: per.key }, per.key, langOf(req))}<div class="ui-kpis" id="owner-kpis">${cell("شركات نشطة", "Active agencies", "agencies")}${cell("بروكرز نشطين", "Active brokers", "brokers")}${cell("وحدات جديدة", "New units", "units")}${cell("ليدز جديدة", "New leads", "leads")}${cell("صفقات", "Deals", "deals")}${cell("أخطاء", "Errors", "errors")}${cell("بلاغات", "Reports", "reports")}</div></section>`;
    const [signup, signups, payments, payTo, trials, reading, referrals, intakes, stuck, credits, lapsed] = await Promise.all([Signup.trialSettings(pool), Signup.pending(pool), Billing.pendingPayments(pool), Billing.payTo(pool), Billing.trialAgencies(pool), PriceReading.overview(pool), Referrals.overview(pool), Intake.tracking(pool), Onboarding.stuckList(pool), Credits.ownerOverview(pool), Billing.lapsedAgencies(pool)]);
    const appFixes = await AppFixes.switchState(pool);
    const forwarding = { ...(await WaIntake.switchState(pool)), enabled: getConfig().whatsapp.enabled, number: process.env.WHATSAPP_BUSINESS_PHONE || "" };
    const whatsapp = { ...(await WaUsage.usage(pool)), enabled: await WaUsage.switchOn(pool) };
    const [agencies, log, places, channels] = await Promise.all([OwnerAgencies.list(pool), OwnerAgencies.auditLog(pool), PlaceReview.queue(pool), Billing.paymentChannels(pool)]);
    const ov = await OwnerOverview.load(pool, { agencies, jobs: d.jobs, lastActive: new Map(d.agencies.filter((a) => a.id).map((a) => [a.id, a.lastActive])) });
    const anPick = /^[0-9a-f-]{36}$/i.test(String(req.query.an_agency || "")) ? String(req.query.an_agency) : null;
    if (anPick) tab = OWNER_TABS.market;
    if (req.method === "GET" && OWNER_TABS[req.query.tab] !== undefined) tab = OWNER_TABS[req.query.tab];
    const lg = langOf(req), q = req.query || {};
    const pg = { ag: pageOwner(q, "ag", agencies, lg, "agencies"), stuck: pageOwner(q, "stuck", stuck, lg, "stuck"), ai: pageOwner(q, "ai", d.agencies, lg, "ai-agencies"), err: pageOwner(q, "err", d.recentErrors || [], lg, "error-log"), log: pageOwner(q, "log", log, lg, "owner-log") };
    const analytics = { data: await Analytics.forOwner(pool, req.session.broker, { agencyId: anPick }), status: await Analytics.status(pool) };
    const needs = await OwnerNeeds.collect(pool, { period: per, agencies, ai: d.agencies, trials, lapsed, signups, payments, credits, intakes, delivery: d.delivery, jobs: d.jobs });
    const overview = html`${strip}`;
    const boardDays = AdminBoardView.daysOf(req.query.days);
    const board = (tab, ownerTab) => AdminBoardView.embed(pool, lg, { tab, ownerTab, days: boardDays, csrf: req.session.csrf });
    const boards = { overview: await board("overview", "overview"), operations: await board("operations", "overview"), agencies: await board("agencies", "agencies"), content: await board("content", "admin") };
    return page(req, res, { title: L(langOf(req), "متابعة التطبيق", "App tracking"), nav: "owner", body: html`${ownerPage({ ...d, agencies: pg.ai.rows, recentErrors: pg.err.rows }, langOf(req), { overview, needs, billing: { whatsapp, forwarding, appFixes, signup, signups, payments, payTo, trials, lapsed, channels, csrf: req.session.csrf }, notice, reading, credits, referrals, intakes, openTab: tab, boards, boardDays, stuck: pg.stuck.rows, agencies: pg.ag.rows, log: pg.log.rows, pg, places, analytics, ov, charts: { plan: OwnerCharts.planMix(agencies, lg), ai: OwnerCharts.aiCost(d.agencies, lg) }, csrf: req.session.csrf })}` }, status);
  };
  const ok = (text) => Kit.notice({ tone: "ok", text: text });
  const bad = (text) => Kit.notice({ tone: "bad", text: text });
  const ownerOnly = (handler) => async (req, res) => {
    if (!Dash.isOwner(req.session.broker)) return notFound(req, res, page);
    return handler(req, res, langOf(req));
  };
  const idParam = (req) => (/^\d{1,12}$/.test(req.params.id) ? Number(req.params.id) : null);
  const uuidParam = (req) => (/^[0-9a-f-]{36}$/i.test(req.params.id) ? req.params.id : null);

  web.get("/owner", (req, res) => ownerView(req, res));

  web.post("/owner/signup/whatsapp", ownerOnly(async (req, res, lang) => {
    const { id, agency_id } = req.session.broker;
    const enabled = req.body.enabled === "1";
    await Audit.recordStrict(pool, { agencyId: agency_id, brokerId: id, action: "whatsapp_auth_switch", payload: { enabled } });
    await WaUsage.setSwitch(pool, enabled, id);
    return ownerView(req, res, ok(enabled ? L(lang, "الدخول والتسجيل بواتساب اتفتحوا.", "WhatsApp sign-in and sign-up are on.") : L(lang, "الدخول والتسجيل بواتساب اتقفلوا.", "WhatsApp sign-in and sign-up are off.")));
  }));

  // Saves a three-way switch and says what it means now.
  const pilotRoute = (path, save, action, said) => web.post(path, ownerOnly(async (req, res, lang) => {
    const { id, agency_id } = req.session.broker;
    const r = await save(pool, { mode: req.body.mode, phones: req.body.phones }, id);
    const tab = { tab: OWNER_TABS.agencies };
    if (r.error) return ownerView(req, res, bad(r.error === "phones_missing" ? L(lang, "اكتب رقم واحد على الأقل، أو اختار «مقفول».", "Type at least one phone, or choose Off.") : L(lang, "في رقم مش مظبوط. اكتب رقم في كل سطر.", "One of the phones is not valid. Type one per line.")), 422, tab);
    await Audit.record(pool, { agencyId: agency_id, brokerId: id, action, payload: { mode: r.mode, phones: r.phones.length } });
    const missing = r.mode === "list" && r.unknown.length ? ` ${L(lang, `مش بروكر نشط عندنا: ${r.unknown.map((p) => `+${p}`).join("، ")}`, `Not an active broker here: ${r.unknown.map((p) => `+${p}`).join(", ")}`)}` : "";
    return ownerView(req, res, ok(`${said(r, lang)[r.mode]}${missing}`), 200, tab);
  }));
  pilotRoute("/owner/whatsapp-forwarding", WaIntake.setSwitch, "whatsapp_intake_switch", (r, lang) => ({
    off: L(lang, "رقم الاستقبال اتقفل.", "The forwarding number is off."),
    list: L(lang, `الرقم مفتوح لـ ${r.phones.length} رقم بس.`, `The number is open for ${r.phones.length} phone(s) only.`),
    all: L(lang, "الرقم مفتوح لكل البروكرز النشطين.", "The number is open for all active brokers.")
  }));
  pilotRoute("/owner/app-fixes", AppFixes.setSwitch, "app_fixes_switch", (r, lang) => ({
    off: L(lang, "الإصلاحات السريعة اتقفلت.", "Quick app fixes are off."),
    list: L(lang, `الإصلاحات السريعة مفتوحة لـ ${r.phones.length} رقم بس.`, `Quick app fixes are open for ${r.phones.length} phone(s) only.`),
    all: L(lang, "الإصلاحات السريعة مفتوحة لكل مستخدمي التطبيق.", "Quick app fixes are open for everyone who uses the app.")
  }));

  // One agency's page and its controls (plan, suspend), and an announcement to every manager.
  const agencyView = async (req, res, lang, notice = null, status = 200) => {
    const a = uuidParam(req) ? await OwnerAgencies.get(pool, req.params.id) : null;
    if (!a) return notFound(req, res, page);
    return page(req, res, { title: a.name, nav: "owner", body: agencyControlPage(a, lang, req.session.csrf, notice, await OwnerAgencies.foundingCount(pool)) }, status);
  };
  web.get("/owner/agencies/:id", ownerOnly((req, res, lang) => agencyView(req, res, lang)));
  web.post("/owner/agencies/:id/plan", ownerOnly(async (req, res, lang) => {
    if (!uuidParam(req)) return notFound(req, res, page);
    const r = await OwnerAgencies.setPlan(pool, req.session.broker, req.params.id, { plan: req.body.plan, until: req.body.until || null, months: req.body.until ? null : req.body.months ?? null, pilot: req.body.pilot === "1" });
    if (r.error === "not_found") return notFound(req, res, page);
    if (r.error) return agencyView(req, res, lang, bad(L(lang, "راجع الباقة والتاريخ.", "Check the plan and the date.")), 422);
    return agencyView(req, res, lang, ok(L(lang, "الباقة اتحفظت.", "Plan saved.")));
  }));
  web.post("/owner/agencies/:id/founding", ownerOnly(async (req, res, lang) => {
    if (!uuidParam(req)) return notFound(req, res, page);
    const r = await OwnerAgencies.setFounding(pool, req.session.broker, req.params.id, req.body.founding === "1");
    if (r.error === "not_found") return notFound(req, res, page);
    if (r.error === "full") return agencyView(req, res, lang, bad(L(lang, `وصلت لـ ${r.max} شريك مؤسس. مفيش أماكن تانية.`, `All ${r.max} Founding Partner places are taken.`)), 409);
    return agencyView(req, res, lang, ok(r.founding ? L(lang, "الشركة بقت شريك مؤسس.", "The agency is now a Founding Partner.") : L(lang, "اتشالت من الشركاء المؤسسين.", "Removed from the Founding Partners.")));
  }));
  web.post("/owner/agencies/:id/analytics", ownerOnly(async (req, res, lang) => {
    if (!uuidParam(req)) return notFound(req, res, page);
    const r = await Analytics.setEnabled(pool, req.session.broker, req.params.id, req.body.on === "1");
    if (r.error) return notFound(req, res, page);
    const note = ok(r.enabled ? L(lang, "تحليلات السوق اتفتحت للشركة.", "Market analytics is on for the agency.") : L(lang, "تحليلات السوق اتقفلت للشركة.", "Market analytics is off for the agency."));
    return req.body.from === "tab" ? ownerView(req, res, note, 200, { tab: OWNER_TABS.market }) : agencyView(req, res, lang, note);
  }));
  web.get("/owner/analytics/:table", ownerOnly(async (req, res) => {
    const name = String(req.params.table).replace(/.csv$/, "");
    const r = await Analytics.exportCsv(pool, req.session.broker, name);
    if (r.error) return notFound(req, res, page);
    return res.set({ "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename="analytics_${name}_${new Date().toISOString().slice(0, 10)}.csv"` }).send("﻿" + r.csv);
  }));
  web.post("/owner/agencies/:id/extra-seats", ownerOnly(async (req, res, lang) => {
    if (!uuidParam(req)) return notFound(req, res, page);
    const r = await OwnerAgencies.addExtraSeats(pool, req.session.broker, req.params.id, req.body.seats);
    if (r.error === "not_found") return notFound(req, res, page);
    if (r.error) {
      const msg = { invalid: L(lang, `اكتب من 1 لـ ${Plans.EXTRA_SEAT.max} مستخدم.`, `Enter 1 to ${Plans.EXTRA_SEAT.max} seats.`), pilot: L(lang, "الشركة تجريبية (Pilot): مفيش مستخدمين إضافيين.", "A pilot agency can't have extra seats."), lapsed: L(lang, "الباقة خلصت (سماح / قراءة فقط / متوقفة): لازم تتجدد الأول.", "The plan has ended (grace / read-only / stopped): it must be renewed first."), not_paid: L(lang, "الشركة مش على باقة مدفوعة شغالة.", "The agency is not on a running paid plan."), limit: L(lang, `الحد الأقصى ${Plans.EXTRA_SEAT.max} مستخدمين إضافيين.`, `At most ${Plans.EXTRA_SEAT.max} extra seats in all.`), forbidden: L(lang, "مش مسموح.", "Not allowed.") }[r.error] || r.error;
      return agencyView(req, res, lang, bad(msg), r.error === "forbidden" ? 403 : 422);
    }
    return agencyView(req, res, lang, ok(L(lang, `اتضاف ${r.payment.seats} مستخدم. الدفعة ${r.payment.reference}: ${r.payment.amount_egp} ج.م.`, `Added ${r.payment.seats} seat(s). Payment ${r.payment.reference}: ${r.payment.amount_egp} EGP.`)));
  }));
  web.post("/owner/agencies/:id/suspend", ownerOnly(async (req, res, lang) => {
    if (!uuidParam(req)) return notFound(req, res, page);
    const r = await OwnerAgencies.suspend(pool, req.session.broker, req.params.id);
    if (r.error === "not_found") return notFound(req, res, page);
    return agencyView(req, res, lang, r.ok ? ok(L(lang, `اتوقفت (${r.brokers} بروكر).`, `Suspended (${r.brokers} brokers).`)) : bad(L(lang, "موقوفة بالفعل.", "Already suspended.")));
  }));
  web.post("/owner/agencies/:id/resume", ownerOnly(async (req, res, lang) => {
    if (!uuidParam(req)) return notFound(req, res, page);
    const r = await OwnerAgencies.resume(pool, req.session.broker, req.params.id);
    if (r.error === "not_found") return notFound(req, res, page);
    return agencyView(req, res, lang, r.ok ? ok(L(lang, `رجعت (${r.brokers} بروكر).`, `Resumed (${r.brokers} brokers).`)) : bad(L(lang, "مش موقوفة.", "Not suspended.")));
  }));
  web.post("/owner/announce", ownerOnly(async (req, res, lang) => {
    const r = await OwnerAgencies.announce(pool, req.session.broker, { title: req.body.title, body: req.body.body });
    return ownerView(req, res, r.ok ? ok(L(lang, `الإعلان اتبعت لـ ${r.sent} مدير.`, `Sent to ${r.sent} managers.`)) : bad(L(lang, "اكتب عنوان.", "Type a title.")), r.ok ? 200 : 422);
  }));

  web.post("/owner/signup", ownerOnly(async (req, res, lang) => {
    if (req.body.trial_settings === "1") {
      const saved = await Signup.saveTrialSettings(pool, req.body);
      return ownerView(req, res, saved
        ? ok(L(lang, "إعدادات التجارب اتحفظت.", "Trial settings saved."))
        : bad(L(lang, "راجع عدد الأيام والرصيد.", "Enter valid whole numbers for trial days and credits.")), saved ? 200 : 422);
    }
    await Signup.setOpen(pool, req.body.open === "1");
    return ownerView(req, res, ok(req.body.open === "1" ? L(lang, "التجربة المجانية اتفتحت.", "Free trial sign-up is open.") : L(lang, "التسجيل اتقفل.", "Free trial sign-up is closed.")));
  }));

  // CRM owner only: create an agency and its owner; the owner's Telegram start link is shown once.
  web.post("/owner/agencies", ownerOnly(async (req, res, lang) => {
    const r = await AgencyCreate.createAgency(pool, req.session.broker, { agency: req.body.agency, logo: req.body.logo, ownerName: req.body.ownerName, ownerPhone: req.body.ownerPhone, plan: req.body.plan });
    if (r.error) {
      const msg = { agency: L(lang, "اكتب اسم الشركة.", "Enter the agency name."), logo: L(lang, "اللوجو لازم يكون لينك https.", "The logo must be an https link."), name: L(lang, "اكتب اسم المالك.", "Enter the owner's name."), phone: L(lang, "رقم موبايل مصري صحيح (01xxxxxxxxx).", "A valid Egyptian mobile (01xxxxxxxxx)."), plan: L(lang, "اختار باقة.", "Pick a plan."), phone_taken: L(lang, "الرقم ده مسجل بالفعل في شركة تانية.", "That number is already registered to another agency."), slug: L(lang, "مش قادر أعمل رابط للشركة دي؛ غيّر الاسم.", "Couldn't make a link for this agency name; change the name."), forbidden: L(lang, "مش مسموح.", "Not allowed.") }[r.error] || r.error;
      return ownerView(req, res, bad(msg), r.error === "forbidden" ? 403 : 400);
    }
    const link = r.url
      ? html`<p class="row" dir="ltr"><input readonly value="${r.url}" id="owner-start-link" aria-label="${L(lang, "لينك المالك", "Owner's link")}"> ${Kit.button({ type: "button", variant: "quiet", icon: "clipboard", label: L(lang, "نسخ", "Copy"), data: { copy: "#owner-start-link" } })}</p>`
      : html`<p class="muted">${L(lang, "اللينك مش متعمل: TELEGRAM_BOT_USERNAME مش متظبط.", "No link made: TELEGRAM_BOT_USERNAME isn't set.")}</p>`;
    return ownerView(req, res, html`<section class="ui-notice ok" role="status" data-new-agency-done="${r.agency.id}"><h2>${L(lang, `${r.agency.name} اتعملت (${r.agency.pilot ? "تجريبي" : "تجربة"}).`, `${r.agency.name} is created (${r.agency.pilot ? "pilot" : "trial"}).`)}</h2>
      <p>${L(lang, "ابعت اللينك ده للمالك بنفسك. يتفتح مرة واحدة، وبيفتح البوت؛ من البوت يفتح الموقع.", "Send this link to the owner yourself. It works once and opens the bot; from the bot the website opens.")}</p>${link}</section>`);
  }));

  // CRM owner only: a guided 14-day multi-seat pilot from a demo request (Office, paid_until = now + 14 days); the owner's start link is shown once.
  web.post("/owner/demos/:id/pilot", ownerOnly(async (req, res, lang) => {
    const id = idParam(req);
    const { rows } = id ? await pool.query("SELECT id, name, agency_name, phone_e164 FROM demo_requests WHERE id = $1 AND kind = 'demo'", [id]) : { rows: [] };
    if (!rows[0]) return ownerView(req, res, bad(L(lang, "الطلب مش موجود.", "Request not found.")), 404);
    const dr = rows[0];
    const r = await AgencyCreate.createAgency(pool, req.session.broker, { agency: dr.agency_name || dr.name, ownerName: dr.name, ownerPhone: dr.phone_e164, plan: "pilot14", demoId: dr.id });
    if (r.error) {
      const msg = { phone: L(lang, "رقم الطلب مش موبايل مصري.", "The request's number is not an Egyptian mobile."), phone_taken: L(lang, "الرقم ده مسجل بالفعل في شركة.", "That number is already registered to an agency."), demo: L(lang, "اتعمل تجريبي للطلب ده قبل كده.", "A pilot was already created for this request."), forbidden: L(lang, "مش مسموح.", "Not allowed.") }[r.error] || r.error;
      return ownerView(req, res, bad(msg), r.error === "forbidden" ? 403 : 409);
    }
    const link = r.url
      ? html`<p class="row" dir="ltr"><input readonly value="${r.url}" id="owner-start-link" aria-label="${L(lang, "لينك المالك", "Owner's link")}"> ${Kit.button({ type: "button", variant: "quiet", icon: "clipboard", label: L(lang, "نسخ", "Copy"), data: { copy: "#owner-start-link" } })}</p>`
      : html`<p class="muted">${L(lang, "اللينك مش متعمل: TELEGRAM_BOT_USERNAME مش متظبط.", "No link made: TELEGRAM_BOT_USERNAME isn't set.")}</p>`;
    return ownerView(req, res, html`<section class="ui-notice ok" role="status" data-new-agency-done="${r.agency.id}"><h2>${L(lang, `${r.agency.name}: تجريبي ${AgencyCreate.PILOT_DAYS} يوم اتعمل.`, `${r.agency.name}: ${AgencyCreate.PILOT_DAYS}-day pilot created.`)}</h2>
      <p>${L(lang, "ابعت اللينك ده للمالك بنفسك. يتفتح مرة واحدة.", "Send this link to the owner yourself. It works once.")}</p>${link}</section>`);
  }));

  // The owner decides on new places: approve as a new place, link to an existing one, or reject with a reason.
  const placeDone = (req, res, lang, r) => {
    const why = { name: ["لازم اسم.", "A name is needed."], area: ["لازم منطقة.", "An area is needed."], needs_area: ["لازم منطقة.", "An area is needed."], bad_subzone: ["المنطقة الفرعية مش تابعة للمنطقة دي.", "The sub-zone is not under that area."], coords: ["الإحداثيات مش صح.", "The coordinates are not valid."], reason: ["اكتب سبب الرفض.", "Write the reason."], duplicate: ["المكان ده موجود بالفعل.", "That place already exists."], no_place: ["اختار مكان موجود.", "Pick an existing place."], no_area: ["اختار منطقة موجودة.", "Pick an existing area."], has_children: ["المنطقة دي ليها مناطق فرعية.", "That area has sub-zones."], bad_parent: ["المنطقة التابعة لها مش مناسبة.", "That parent is not allowed."], not_pending: ["الطلب ده اتعمله قبل كده.", "This was already handled."] };
    if (r.error) return ownerView(req, res, bad(L(lang, ...(why[r.error] || why.not_pending))), r.error === "not_pending" ? 409 : 400);
    return ownerView(req, res, Kit.notice({ tone: "ok", text: `${L(lang, "اتحفظ", "Saved")}: ${r.name}`, data: { "place-done": "" } }));
  };
  web.post("/owner/places/:id/approve", ownerOnly(async (req, res, lang) => {
    const id = uuidParam(req);
    return placeDone(req, res, lang, id ? await PlaceReview.approveCompound(pool, id, req.body) : { error: "not_pending" });
  }));
  web.post("/owner/places/:id/merge", ownerOnly(async (req, res, lang) => {
    const id = uuidParam(req);
    return placeDone(req, res, lang, id ? await PlaceReview.mergeCompound(pool, id, req.body.into, { also: req.body.also }) : { error: "not_pending" });
  }));
  web.post("/owner/places/:id/reject", ownerOnly(async (req, res, lang) => {
    const id = uuidParam(req);
    return placeDone(req, res, lang, id ? await PlaceReview.rejectName(pool, id, req.body.reason, { also: req.body.also }) : { error: "not_pending" });
  }));
  web.post("/owner/areas/:id/approve", ownerOnly(async (req, res, lang) => {
    const id = uuidParam(req);
    return placeDone(req, res, lang, id ? await PlaceReview.approveArea(pool, id, req.body) : { error: "not_pending" });
  }));
  web.post("/owner/areas/:id/merge", ownerOnly(async (req, res, lang) => {
    const id = uuidParam(req);
    return placeDone(req, res, lang, id ? await PlaceReview.mergeArea(pool, id, req.body.into) : { error: "not_pending" });
  }));
  web.post("/owner/areas/:id/reject", ownerOnly(async (req, res, lang) => {
    const id = uuidParam(req);
    return placeDone(req, res, lang, id ? await PlaceReview.rejectArea(pool, id, req.body.reason) : { error: "not_pending" });
  }));

  web.post("/owner/signups/:id/approve", ownerOnly(async (req, res, lang) => {
    const id = uuidParam(req);
    const r = id ? await Signup.approve(pool, id) : { error: "not_pending" };
    if (r.error) return ownerView(req, res, bad(L(lang, "الطلب مش مستني.", "That request isn't waiting.")), 400);
    const b = r.broker;
    const text = b.preferred_lang === "en"
      ? `Hi ${b.name}! ${r.agency.name} is on WehdatHub: a ${Plans.TRIAL.days}-day free trial (1 user, ${Plans.TRIAL.units} units, ${Plans.TRIAL.credits} AI credits). Tap this link to start on Telegram (works once, for 7 days): ${r.url || ""}`
      : `أهلاً ${b.name}! ${r.agency.name} اتفعّلت على WehdatHub: ${Plans.TRIAL.days} يوم تجربة مجانية (مستخدم واحد، ${Plans.TRIAL.units} وحدة، ${Plans.TRIAL.credits} رصيد ذكاء اصطناعي). دوس على اللينك ده عشان تبدأ على تيليجرام (يشتغل مرة واحدة، لمدة ٧ أيام): ${r.url || ""}`;
    const wa = r.url ? Phone.waMeUrl(b.phone_number, text) : null;
    return ownerView(req, res, html`<section class="ui-notice ok" role="status" data-approved="${r.agency.id}"><h2>${L(lang, `${r.agency.name} اتوافق عليها؛ التجربة شغالة.`, `${r.agency.name} approved; the trial has started.`)}</h2>
${r.url ? html`<p class="row" dir="ltr"><input readonly value="${r.url}" id="start-link" aria-label="${L(lang, "لينك البداية", "Start link")}"> ${Kit.button({ type: "button", variant: "quiet", icon: "clipboard", label: L(lang, "نسخ", "Copy"), data: { copy: "#start-link" } })}</p>` : html`<p class="muted">${L(lang, "بوت تيليجرام مش متظبط (TELEGRAM_BOT_USERNAME).", "The Telegram bot isn't set up (TELEGRAM_BOT_USERNAME).")}</p>`}
${wa ? html`<p>${Kit.button({ href: wa, icon: "send", label: L(lang, "ابعته على واتساب", "Send on WhatsApp"), attrs: { target: "_blank", rel: "noopener noreferrer" } })}</p>` : ""}</section>`);
  }));

  web.post("/owner/signups/:id/reject", ownerOnly(async (req, res, lang) => {
    const id = uuidParam(req);
    const r = id ? await Signup.reject(pool, id) : { error: "not_pending" };
    return r.error ? ownerView(req, res, bad(L(lang, "الطلب مش مستني.", "That request isn't waiting.")), 400) : ownerView(req, res, ok(L(lang, `${r.agency.name} اترفضت.`, `${r.agency.name} rejected.`)));
  }));

  web.post("/owner/payments/:id/confirm", ownerOnly(async (req, res, lang) => {
    const id = idParam(req);
    const r = id ? await Billing.confirmPayment(pool, id) : { error: "not_found" };
    if (r.error === "upgrade_stale" || r.error === "not_allowed") return ownerView(req, res, bad(L(lang, "الدفع ده مبقاش ينفع يتأكد (الباقة أو الفترة أو السعر اتغيروا). الغيه أو كلّم الشركة.", "This payment can no longer be confirmed (the plan, period or price changed). Cancel it or contact the agency.")), 409);
    if (r.error) return ownerView(req, res, bad(L(lang, "الدفع ده مش مستني.", "That payment isn't waiting.")), 400);
    await BillingNotices.paymentConfirmed(pool, r).catch((e) => console.warn("Payment notice failed:", e.message));
    return ownerView(req, res, ok(L(lang, `${r.payment.reference} اتأكد.`, `${r.payment.reference} confirmed.`)));
  }));

  web.post("/owner/payment-channels", ownerOnly(async (req, res) => {
    await Billing.setSetting(pool, "payment_channels", { sms: req.body.sms === "1", telegram: req.body.telegram === "1" });
    return res.redirect(303, "/app/owner#payments");
  }));

  web.post("/owner/payments/:id/cancel", ownerOnly(async (req, res, lang) => {
    const id = idParam(req);
    const r = id ? await Billing.cancelPayment(pool, id) : { error: "not_pending" };
    return r.error ? ownerView(req, res, bad(L(lang, "الدفع ده مش مستني.", "That payment isn't waiting.")), 400) : ownerView(req, res, ok(L(lang, `${r.payment.reference} اتلغى.`, `${r.payment.reference} cancelled.`)));
  }));

  web.post("/owner/trials/:id/extend", ownerOnly(async (req, res, lang) => {
    const id = uuidParam(req);
    const r = id ? await Billing.extendTrial(pool, id, req.body.days) : { error: "not_found" };
    if (r.error) return ownerView(req, res, bad(L(lang, "مينفعش تمدّد دي.", "That trial can't be extended.")), 400);
    const until = new Date(r.agency.trial_ends_at).toISOString().slice(0, 10);
    return ownerView(req, res, ok(L(lang, `تجربة ${r.agency.name} اتمدّت لحد ${until}.`, `${r.agency.name}'s trial now ends ${until}.`)));
  }));

  web.post("/owner/grace/:id/extend", ownerOnly(async (req, res, lang) => {
    const id = uuidParam(req);
    const r = id ? await Billing.extendGrace(pool, id, req.body.days) : { error: "not_found" };
    if (r.error) return ownerView(req, res, bad(L(lang, "مينفعش تمدّد السماح دي (لازم باقة مدفوعة انتهت).", "That grace can't be extended (it needs a paid plan that ended).")), 400);
    const until = new Date(r.agency.grace_extra_until).toISOString().slice(0, 10);
    return ownerView(req, res, ok(L(lang, `سماح ${r.agency.name} اتمدّد لحد ${until}.`, `${r.agency.name}'s grace now runs to ${until}.`)));
  }));

  web.post("/owner/referrals", ownerOnly(async (req, res, lang) => {
    const id = /^[0-9a-f-]{36}$/i.test(String(req.body.agency || "")) ? req.body.agency : null;
    const r = id ? await Referrals.link(pool, id, req.body.code) : { error: "referral" };
    const why = {
      referral: L(lang, "الكود ده مش موجود.", "That code doesn't exist."),
      self: L(lang, "الشركة مينفعش تدعي نفسها.", "An agency can't invite itself."),
      paid: L(lang, "الشركة دي دفعت قبل كده.", "That agency has already paid."),
      already: L(lang, "الشركة دي مربوطة بدعوة بالفعل.", "That agency is already linked to an invite.")
    };
    if (r.error) return ownerView(req, res, bad(why[r.error]), 400);
    return ownerView(req, res, ok(L(lang, `اتربطت بدعوة ${r.referrer.name}.`, `Linked to ${r.referrer.name}'s invite.`)));
  }));

  web.post("/owner/price-reading/:id", ownerOnly(async (req, res, lang) => {
    const id = uuidParam(req);
    const r = id ? await PriceReading.setForAgency(pool, id, req.body) : { error: "not_found" };
    if (r.error) return ownerView(req, res, bad(L(lang, `الصفحات رقم من 0 لـ ${Reading.MAX_PAGES_MONTH}.`, `Pages must be 0 to ${Reading.MAX_PAGES_MONTH}.`)), 400);
    return ownerView(req, res, ok(r.setting.enabled ? L(lang, `${r.agency.name}: القراية مفعّلة، من الرصيد.`, `${r.agency.name}: reading on (uses credits).`) : L(lang, `${r.agency.name}: القراية مقفولة.`, `${r.agency.name}: reading off.`)));
  }));

  const creditsDone = async (req, res, lang, r, done, fail) => {
    if (r.error) return ownerView(req, res, bad(fail), 400);
    return ownerView(req, res, ok(done));
  };

  web.post("/owner/credit-plans", ownerOnly(async (req, res, lang) =>
    creditsDone(req, res, lang, await Credits.savePlans(pool, req.body), L(lang, "الباقات اتحفظت.", "Plans saved."), L(lang, "راجع أرقام الباقات: الاسم والسعر والمقاعد والوحدات والرصيد (ID الجديد حروف إنجليزي صغيرة وأرقام ومش مكرر).", "Check the plan numbers: names, price, seats, units, credits (a new ID is lowercase letters and digits and not already used)."))
  ));

  web.post("/owner/grace-ai", ownerOnly(async (req, res, lang) => {
    const n = /^\d{1,3}$/.test(String(req.body.grace_ai_pct || "").trim()) ? Number(req.body.grace_ai_pct) : null;
    if (n === null || n > 100) return creditsDone(req, res, lang, { error: true }, "", L(lang, "النسبة من 0 لـ 100.", "The share is 0 to 100."));
    await Billing.setSetting(pool, "grace_ai_pct", n);
    return creditsDone(req, res, lang, {}, L(lang, "النسبة اتحفظت.", "Share saved."), "");
  }));

  web.post("/owner/credit-bundles", ownerOnly(async (req, res, lang) =>
    creditsDone(req, res, lang, await Credits.saveBundles(pool, req.body), L(lang, "الحزم اتحفظت.", "Bundles saved."), L(lang, "راجع أرقام الحزم: الاسم والسعر والرصيد.", "Check the bundle numbers: name, price, credits."))
  ));

  web.post("/owner/credit-actions", ownerOnly(async (req, res, lang) => {
    const r = await Credits.saveActionsAndRates(pool, req.body);
    if (!r.error) await Credits.refresh(pool);
    return creditsDone(req, res, lang, r, L(lang, "الرصيد لكل إجراء اتحفظ.", "Credits per action saved."), L(lang, "الأرقام غلط: الرصيد من 0 لـ 1000، وسعر الدولار والتكلفة أرقام موجبة.", "Invalid numbers: credits 0 to 1000; the rate and cost must be positive."));
  }));

  web.post("/owner/credit-requests/:id", ownerOnly(async (req, res, lang) => {
    const id = parseInt(req.params.id, 10);
    const approve = req.body.decision === "approve";
    const r = Number.isInteger(id) ? await Credits.decideRequest(pool, id, { approve, credits: parseInt(req.body.credits, 10) || null }) : { error: "not_pending" };
    return creditsDone(req, res, lang, r, approve ? L(lang, "اتوافق، والرصيد اتضاف.", "Approved, credits added.") : L(lang, "اترفض.", "Declined."), L(lang, "الطلب مش موجود أو اتقرر فيه قبل كده.", "That request is gone or already decided."));
  }));

  web.post("/owner/credit-grant", ownerOnly(async (req, res, lang) => {
    const id = /^[0-9a-f-]{36}$/i.test(String(req.body.agency || "")) ? req.body.agency : null;
    const r = id ? await Credits.grant(pool, id, req.body.credits, { note: String(req.body.note || "").slice(0, 100) || null }) : { error: "credits" };
    return creditsDone(req, res, lang, r, L(lang, "الرصيد اتضاف للشركة.", "Credits added to the agency."), L(lang, "اختار شركة ورصيد من 1 لـ 1,000,000.", "Pick an agency and credits from 1 to 1,000,000."));
  }));

  // The intake actions return to the Leads & market tab.
  const FB_TAB = { tab: OWNER_TABS.market };
  web.post("/owner/intake", ownerOnly(async (req, res, lang) => {
    const id = /^[0-9a-f-]{36}$/i.test(String(req.body.agency || "")) ? req.body.agency : null;
    const r = id ? await Intake.create(pool, id, { name: req.body.name, source: req.body.source, quietDays: req.body.quiet_days, pageId: req.body.page_id, pageToken: req.body.page_token }) : { error: "not_found" };
    if (r.error) {
      const msg = {
        fields: L(lang, "اكتب الاسم والمصدر والـ Page ID (أرقام) والتوكن.", "Fill in the name, source, Page ID (digits) and the token."),
        quiet_days: L(lang, "الأيام من 1 لـ 60.", "Quiet days must be 1 to 60."),
        page_token: L(lang, "فيسبوك رفض التوكن أو الـ Page ID. اتأكد إن التوكن بتاع نفس الصفحة وصلاحياته كاملة.", "Facebook rejected the token or Page ID. Check the token belongs to that Page and has all permissions."),
        subscribe: L(lang, "التوكن سليم بس الاشتراك في الصفحة فشل. اتأكد من صلاحية pages_manage_metadata.", "The token works but subscribing the Page failed. Check the pages_manage_metadata permission."),
        encryption_key: L(lang, "مفتاح تشفير التوكن (TOKEN_ENCRYPTION_KEY) مش متظبط على السيرفر.", "The token encryption key (TOKEN_ENCRYPTION_KEY) is not set on the server."),
        duplicate: L(lang, "الصفحة دي مربوطة بالفعل.", "That Page is already connected."),
        not_found: L(lang, "الشركة مش موجودة.", "Agency not found.")
      }[r.error];
      return ownerView(req, res, bad(msg), 400, FB_TAB);
    }
    return ownerView(req, res, ok(L(lang, `صفحة «${r.intake.page_name || r.intake.page_id}» اتربطت بـ ${r.agency.name}. دوس تجربة وبعدها جرّب Lead Ads Testing Tool.`, `Page "${r.intake.page_name || r.intake.page_id}" is connected to ${r.agency.name}. Press Test, then try Meta's Lead Ads Testing Tool.`)), 200, FB_TAB);
  }));

  web.post("/owner/intake/:id/test", ownerOnly(async (req, res, lang) => {
    const id = uuidParam(req);
    const r = id ? await Intake.testIntake(pool, id) : { ok: false, error: "not_found" };
    if (r.ok) return ownerView(req, res, ok(L(lang, `التجربة نجحت: التوكن شغال والصفحة «${r.name || ""}» مشتركة في الليدز. مفيش ليد اتسجل.`, `Test passed: the token works and Page "${r.name || ""}" is subscribed to leads. No lead was saved.`)), 200, FB_TAB);
    const msg = r.error === "not_subscribed"
      ? L(lang, "التوكن شغال بس الصفحة مش مشتركة في leadgen. دوس حدّث التوكن.", "The token works but the Page is not subscribed to leadgen. Press Update token.")
      : r.error === "page_token"
        ? L(lang, "فيسبوك رفض التوكن (يمكن انتهى). هات توكن جديد ودوس حدّث التوكن.", "Facebook rejected the token (it may have expired). Get a new token and press Update token.")
        : L(lang, "التجربة فشلت: الربط متوقف أو مش موجود.", "Test failed: the connection is stopped or missing.");
    return ownerView(req, res, bad(msg), 400, FB_TAB);
  }));

  web.post("/owner/intake/:id/token", ownerOnly(async (req, res, lang) => {
    const id = uuidParam(req);
    const r = id ? await Intake.updateToken(pool, id, req.body.page_token) : { error: "not_found" };
    if (r.error) {
      const msg = {
        fields: L(lang, "الصق التوكن الجديد (من غير مسافات).", "Paste the new token (no spaces)."),
        page_token: L(lang, "فيسبوك رفض التوكن الجديد. اتأكد إنه بتاع نفس الصفحة وصلاحياته كاملة.", "Facebook rejected the new token. Check it belongs to that Page and has all permissions."),
        subscribe: L(lang, "التوكن سليم بس الاشتراك في الصفحة فشل. اتأكد من صلاحية pages_manage_metadata.", "The token works but subscribing the Page failed. Check the pages_manage_metadata permission."),
        encryption_key: L(lang, "مفتاح تشفير التوكن (TOKEN_ENCRYPTION_KEY) مش متظبط على السيرفر.", "The token encryption key (TOKEN_ENCRYPTION_KEY) is not set on the server."),
        not_found: L(lang, "الربط متوقف أو مش موجود.", "The connection is stopped or missing.")
      }[r.error];
      return ownerView(req, res, bad(msg), 400, FB_TAB);
    }
    return ownerView(req, res, ok(L(lang, `التوكن اتغيّر والربط رجع شغال لـ «${r.intake.name}».`, `Token updated and "${r.intake.name}" is connected again.`)), 200, FB_TAB);
  }));

  web.post("/owner/intake/:id/revoke", ownerOnly(async (req, res, lang) => {
    const id = uuidParam(req);
    const r = id ? await Intake.revoke(pool, id) : { error: "not_found" };
    return r.error ? ownerView(req, res, bad(L(lang, "الربط متوقف بالفعل.", "That connection is already stopped.")), 400, FB_TAB) : ownerView(req, res, ok(L(lang, `«${r.intake.name}» اتوقف والتوكن اتمسح.`, `"${r.intake.name}" stopped and its token deleted.`)), 200, FB_TAB);
  }));

  web.post("/owner/pay-to", ownerOnly(async (req, res, lang) => {
    await Billing.savePayTo(pool, { instapay: req.body.instapay, bank: req.body.bank });
    return ownerView(req, res, ok(L(lang, "اتحفظ.", "Saved.")));
  }));
}

module.exports = { register, privacySection, brokerEditSection, leadScopeSection, dataEntryColdCallSection };
