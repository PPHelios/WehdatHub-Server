// web/routes/dashboard.js — The agency dashboard and leaderboard (7.2, managers: /app/dashboard). Numbers only: no client's
// name or phone appears on it. Queries live in services/dashboards.js. The app owner's pages are in ownerDashboard.js.
"use strict";

const Kit = require("../views/kit");

const { guidedEmpty } = require("../views/empty");

const Leases = require("../../services/leases");
const Targets = require("../../services/targets");
const { resolveInterval, MAX_FILTER_DAYS, thisYear } = require("../../domain/assistantRouter");
const Dash = require("../../services/dashboards");
const W = require("../../domain/winLoss");
const Stages = require("../../domain/leadStages");
const Commission = require("../../domain/commission");
const Billing = require("../../services/billing");
const { switchField, choiceField } = require("../views/switches");
const UI = require("../views/ui");
const MoneyView = require("../views/commissionMoney");
const Growth = require("../views/commissionGrowth");
const { html } = require("../html");
const { tabs } = require("../views/tabs");
const { icon } = require("../icons");
const Privacy = require("../../services/unitPrivacy");
const Rights = require("../../services/unitRights");
const { isManager, isAgencyOwner } = require("../../lib/authz");
const { logOperation } = require("../../lib/db");
const Audit = require("../../services/audit");
const Vis = require("../../lib/visibility");

const { arCount } = require("../../domain/arabicCount");
const { L } = require("../../lib/copy");
const langOf = (req) => (req.session.broker.preferred_lang === "en" ? "en" : "ar");
const money = (n, lang) => Commission.money(n, lang);
const minutes = (m, lang) => {
  if (m === null || m === undefined) return "—";
  if (m < 60) return L(lang, `${m} د`, `${m} min`);
  if (m < 48 * 60) return L(lang, `${Math.round(m / 60)} س`, `${Math.round(m / 60)} h`);
  return L(lang, arCount(Math.round(m / 1440), "يوم", "يومين", "أيام"), `${Math.round(m / 1440)} d`);
};
const notFound = (req, res, page) =>
  page(req, res, { title: L(langOf(req), "غير موجود", "Not found"), body: Kit.errorPage({ code: 404, title: L(langOf(req), "الصفحة غير موجودة", "Page not found"), text: "", action: Kit.button({ href: "/app/", label: L(langOf(req), "الرئيسية", "Home"), variant: "quiet", size: "sm" }) }) }, 404);

/** N6: this month's progress against each broker's target. */
function targetsSection(rows, lang, { solo = false } = {}) {
  const bar = (n, of) => (of ? html`<progress max="100" value="${Math.min(100, Targets.pct(n, of))}" aria-label="${Targets.pct(n, of)}%"></progress><span class="ui-small">${Targets.pct(n, of)}%</span>` : "—");
  if (solo) {
    const r = rows.find((x) => x.target_deals || x.target_commission);
    if (!r) return "";
    return UI.card({ title: L(lang, "هدفي للشهر", "My monthly goal"), id: "targets", body: html`<div class="ui-progs">
      ${r.target_deals ? html`<div class="ui-prog"><span>${L(lang, "صفقات", "Deals")}</span><b dir="ltr">${r.deals} / ${r.target_deals}</b>${bar(r.deals, r.target_deals)}</div>` : ""}
      ${r.target_commission ? html`<div class="ui-prog"><span>${L(lang, "العمولة", "Commission")}</span><b dir="ltr">${money(r.commission, lang)} / ${money(r.target_commission, lang)}</b>${bar(r.commission, r.target_commission)}</div>` : ""}
    </div>` });
  }
  return UI.card({ title: `${L(lang, "أهداف الشهر", "This month's targets")}`, id: "targets", body: rows.length
    ? UI.table({ head: [L(lang, "البروكر", "Broker"), L(lang, "صفقات", "Deals"), "", L(lang, "العمولة", "Commission"), ""], body: rows.map((r) => html`<tr data-target="${r.id}"><td class="primary">${r.name}</td><td class="num" data-label="${L(lang, "صفقات", "Deals")}">${r.deals}${r.target_deals ? ` / ${r.target_deals}` : ""}</td><td data-label="${L(lang, "تقدم الصفقات", "Deals progress")}">${bar(r.deals, r.target_deals)}</td><td class="num" data-label="${L(lang, "العمولة", "Commission")}">${money(r.commission, lang)}${r.target_commission ? html` / ${money(r.target_commission, lang)}` : ""}</td><td data-label="${L(lang, "تقدم العمولة", "Commission progress")}">${bar(r.commission, r.target_commission)}</td></tr>`) })
    : html`<p class="ui-empty">${L(lang, "مفيش أهداف. حط هدف لكل بروكر من صفحة الفريق.", "No targets yet. Set one per broker on the Team page.")} <a href="/app/team">${L(lang, "الفريق", "Team")}</a></p>` });
}

/** N4: rented units whose lease ends in the next 90 days. */
function leaseEnds(rows, lang, { solo = false } = {}) {
  return UI.card({ title: `${L(lang, "عقود إيجار بتخلص خلال 90 يوم", "Leases ending in the next 90 days")}`, id: "lease-ends", body: rows.length
    ? UI.table({ head: [L(lang, "الوحدة", "Unit"), L(lang, "بتخلص", "Ends"), L(lang, "المستأجر", "Tenant"), ...(solo ? [] : [L(lang, "البروكر", "Broker")]), L(lang, "الإيجار", "Rent")], body: rows.map((r) => html`<tr data-lease-end="${r.code}"><td class="primary"><a href="/app/units/${encodeURIComponent(r.code)}#lease">${r.code}</a></td><td dir="ltr" data-label="${L(lang, "بتخلص", "Ends")}">${r.end.toISOString().slice(0, 10)}</td><td data-label="${L(lang, "المستأجر", "Tenant")}">${r.tenant_name || "—"}</td>${solo ? "" : html`<td data-label="${L(lang, "البروكر", "Broker")}">${r.broker_name || "—"}${r.remind ? "" : ""}</td>`}<td class="num" data-label="${L(lang, "الإيجار", "Rent")}">${r.rent ? money(r.rent, lang) : "—"}</td></tr>`) })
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

function recoveryCard(r, lang, { q = "" } = {}) {
  if (!r || (!r.neglected && !r.futureOpportunity && !r.reopened && !r.lostTotal)) return "";
  const linkCount = (n, tab) => (n ? html`<a href="/app/leads?tab=${tab}${q}">${n}</a>` : String(n));
  const reasons = (r.lostReasons || []).length
    ? html`<ul class="ui-inbox">${r.lostReasons.map((x) => html`<li><span>${x.reason === "unspecified" ? L(lang, "بدون سبب", "Unspecified") : W.REASONS[x.reason] ? W.label(x.reason, lang) : x.reason === "budget" ? L(lang, "الميزانية", "Budget") : x.reason === "bought_elsewhere" ? L(lang, "اشترى من مكان تاني", "Bought elsewhere") : x.reason}</span><b>${x.count}</b></li>`)}</ul>`
    : "";
  return UI.card({
    title: L(lang, "المتابعة والاسترداد", "Recovery & neglected leads"),
    id: "recovery-summary",
    sub: L(lang, "أسباب الخسارة والليدز المهملة (14+ يوم بدون متابعة)", "Loss reasons & quiet leads (14+ days without follow-up)"),
    body: html`${UI.recordFacts([
      [L(lang, "مهملة (14+ يوم)", "Neglected (14+ days)"), String(r.neglected)],
      [L(lang, "فرصة مستقبلية", "Future opportunity"), linkCount(r.futureOpportunity, "future_opportunity")],
      [L(lang, "اتفتحت تاني", "Reopened"), String(r.reopened)],
      [L(lang, "ما تمّتش", "Lost"), linkCount(r.lostTotal, "lost")]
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
    : Number(d.days) === 1 ? L(lang, "عن امبارح", "vs yesterday") : L(lang, `عن الـ ${arCount(Number(d.days), "يوم", "يومين", "أيام")} اللي قبلها`, `vs the previous ${d.days} days`);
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
    body: html`${MoneyView.tiles(d.commission, { lang, solo, link: commissionsLink })}${MoneyView.noRateNotice(d.commission.noRate, lang, owner, solo)}
    <p>${Kit.button({ href: dealsLink, label: L(lang, `الصفقات المحسوبة (${d.deals.n})`, `Counted deals (${d.deals.n})`), variant: "quiet", size: "sm" })}</p>` })}
${Growth.monthsCard(d.commission.months, lang, q)}
${Growth.adsCard(d.commission.ads, lang)}` : "";
  const coldCallsCard = d.coldCalls && (d.coldCalls.worked || d.coldCalls.converted || d.coldCalls.callbacks)
    ? UI.card({ title: L(lang, "قوائم المكالمات", "Cold calling"), id: "cold-calls-dash", body: html`<p class="muted">${L(lang, "اتكلمت", "Worked")}: <b>${d.coldCalls.worked}</b> · ${L(lang, "معاودة اتصال", "Callbacks")}: <b>${d.coldCalls.callbacks}</b> · ${L(lang, "تحولت لليدز", "Converted")}: <b>${d.coldCalls.converted}</b> (${d.coldCalls.conversionPct}%)</p>
    ${!solo && (d.coldCalls.byCaller || []).length ? UI.table({ head: [L(lang, "البروكر", "Broker"), L(lang, "اتكلمت", "Worked"), L(lang, "تحولت لليدز", "Converted")], body: d.coldCalls.byCaller.map((c) => html`<tr><td class="primary">${c.name}</td><td class="num" data-label="${L(lang, "اتكلمت", "Worked")}">${c.worked}</td><td class="num" data-label="${L(lang, "تحولت لليدز", "Converted")}">${c.converted}</td></tr>`) }) : ""}` })
    : "";
  const topSourcesCard = d.sources && d.sources.length
    ? UI.card({ title: L(lang, "أكتر مصادر الليدز", "Top lead sources"), id: "top-sources", sub: html`<a href="/app/campaigns">${L(lang, "تقارير الحملات", "Campaign reports")}</a>`, body: (() => { const top = Math.max(...d.sources.map((x) => Number(x.n)), 1); return html`<ul class="ui-progs ui-stage-bars ui-source-bars">${d.sources.map((x) => { const label = x.source === "-" ? L(lang, "من غير مصدر", "No source") : Stages.sourceLabel(x.source, lang); return html`<li class="ui-prog"><span>${label}</span><b>${x.n}</b><progress aria-label="${label}" max="${top}" value="${Number(x.n)}"></progress></li>`; })}</ul>`; })() })
    : "";
  const maxStage = Math.max(0, ...Object.values(d.pipeline));
  return html`<div class="agency-dashboard report-workspace">
<header class="agency-dashboard-head">
${Kit.pageHeading({ title: dashboardTitle(d, lang) })}
${UI.dateFilter({ action: "/app/dashboard", en: lang === "en", data: { "dash-filters": "" }, from, to, hidden: { days: d.days },
  periods: [...Dash.PERIODS.map((p) => [`/app/dashboard?days=${p}${q}`, L(lang, arCount(p, "يوم", "يومين", "أيام"), p === 1 ? "1 day" : `${p} days`), !from && !to && p === d.days]), [`/app/dashboard?from=${thisYear().from}&to=${thisYear().to}${q}`, L(lang, "السنة دي", "This year"), from === thisYear().from && to === thisYear().to]],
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
${recoveryCard(recovery, lang, { q })}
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
${coldCallsCard}
${topSourcesCard}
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
${coldCallsCard}
${topSourcesCard}
${leasesCard}
</div>`],
  [L(lang, "الفريق", "Team"), html`${Growth.teamsCard(d.commission?.teams, lang, { minutes, period: from && to ? `&from=${from}&to=${to}` : `&days=${d.days}` })}
${UI.card({ title: from && to ? L(lang, `ترتيب البروكرز (${from} – ${to})`, `Leaderboard (${from} – ${to})`) : L(lang, `ترتيب البروكرز (آخر ${arCount(d.days, "يوم", "يومين", "أيام")})`, `Leaderboard (last ${d.days} days)`), id: "leaderboard", body: html`${d.board.length
    ? html`${UI.table({ head: [L(lang, "البروكر", "Broker"), L(lang, "صفقات", "Deals"), L(lang, "العمولة", "Commission"), L(lang, "تحصيل متأخر", "Late collections"), L(lang, "ليدز جديدة", "New leads"), L(lang, "مكالمات", "Contacted"), L(lang, "تحريك للأمام", "Moved forward"), L(lang, "معاينات", "Showings"), L(lang, "وحدات أضافها", "Units added"), L(lang, "وقت الرد", "Response time"), L(lang, "ليدز مفتوحين", "Open leads")], body: d.board.map((b, i) => html`<tr data-broker="${b.id}"><td class="primary"><span class="ui-person"><span class="ui-avatar ui-rank">${i + 1}</span><strong>${b.name}</strong></span></td><td class="num" data-label="${L(lang, "صفقات", "Deals")}">${b.deals}</td><td class="num" data-label="${L(lang, "العمولة", "Commission")}">${UI.amountBar(money(b.commission, lang), b.commission, maxCommission)}</td><td class="num" data-label="${L(lang, "تحصيل متأخر", "Late collections")}">${b.late ? html`<a href="/app/commissions?kind=money&view=late&period=all&broker=${b.id}">${money(b.late, lang)}</a>` : "—"}</td><td class="num" data-label="${L(lang, "ليدز جديدة", "New leads")}">${b.leads}</td><td class="num" data-label="${L(lang, "مكالمات", "Contacted")}">${b.contacted}</td><td class="num" data-label="${L(lang, "تحريك للأمام", "Moved forward")}">${b.forward}</td><td class="num" data-label="${L(lang, "معاينات", "Showings")}">${b.viewings}</td><td class="num" data-label="${L(lang, "وحدات أضافها", "Units added")}">${b.units}</td><td class="num" data-label="${L(lang, "وقت الرد", "Response time")}">${minutes(b.responseMin, lang)}</td><td class="num" data-label="${L(lang, "ليدز مفتوحين", "Open leads")}">${b.open}</td></tr>`) })}
  <p class="muted ui-small">${L(lang, "الترتيب: الصفقات، بعدين العمولة، بعدين التحريك للأمام. بنحسب الوقت من وصول الليد لأول تواصل. المتوسط يعني نص الأوقات أقصر منه ونصها أطول.", "Ranked by deals, then commission, then moves forward. Response time = median from a lead arriving to its first contact.")}</p>`
    : html`<p class="muted">${L(lang, "مفيش نشاط في الفترة دي.", "No activity in this period.")}</p>`}` })}`],
  [L(lang, "العمولات", "Money"), html`<div class="agency-dashboard-overview">
${moneyCards}
${team}
</div>`]
], { open, cls: "ui-owner-tabs ui-radio-tabs" })}
<p class="row dash-foot-links">${Kit.button({ href: "/app/settings", label: solo ? L(lang, "الإعدادات", "Settings") : L(lang, "الإعدادات والصلاحيات", "Settings & permissions"), icon: "settings", variant: "quiet", size: "sm" })}${Kit.button({ href: "/app/usage", label: L(lang, "استخدام الذكاء والباقة", "AI usage & limits"), icon: "gauge", variant: "quiet", size: "sm" })}</p>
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
    ${switchField({ name: "upload", on: grants.upload, disabled: !canSwitch, lang, label: L(lang, "مدخل البيانات يقدر يرفع شيتات", "Allow data entry to upload sheets"), sentence: L(lang, "يقدر يرفع شيت مكالمات جديد من غير توزيع على حد.", "Can import a new cold call sheet without assigning rows.") })}
    ${switchField({ name: "assign", on: grants.assign, disabled: !canSwitch, lang, label: L(lang, "مدخل البيانات يقدر يوزع الأرقام", "Allow data entry to assign rows to others"), sentence: L(lang, "يقدر يوزّع أرقام الشيتات اللي رفعها بنفسه بس.", "Can assign rows only from sheets they uploaded.") })}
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
      team: html`${targetsSection([...targets.values()], lang, { solo: d.mode === "solo" })}`,
      leasesCard: leaseEnds(leases || [], lang, { solo: d.mode === "solo" }),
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
    const { rows: listings } = await pool.query("SELECT * FROM listings WHERE " + Vis.units("listings") + " AND agency_id = $1 AND status IN ('active', 'sold', 'archived') ORDER BY created_at DESC", [broker.agency_id]);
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
}

module.exports = { register, privacySection, brokerEditSection, leadScopeSection, dataEntryColdCallSection };
