// web/views/ownerPages.js — The platform owner's tabs: Today, Agencies, Money, Problems, Growth, Quality and More. Each builder
// draws what its services returned (web/routes/ownerDashboard.js loads them). Agency names only: no client name or phone.
"use strict";

const { html } = require("../html");
const Kit = require("./kit");
const UI = require("./ui");
const OwnerBar = require("./ownerBar");
const OwnerCharts = require("./ownerCharts");
const Sections = require("./ownerSections");
const OwnerToday = require("../../services/ownerToday");
const { switchField } = require("./switches");
const { L } = require("../../lib/copy");
const { T, word, num, egp, counted, dayText, shortDay, monthText, planName, reasonText, kpiText, TONES, PCT_TARGETS } = require("./ownerText");

const agencyHref = (id) => `/app/owner/agencies/${id}`;
const agencyLink = (a) => html`<a href="${agencyHref(a.id)}">${a.name}</a>`;
const muted = (text) => html`<p class="muted">${text}</p>`;
const dots = (parts) => parts.filter(Boolean).join(" · ");

/** The page of a tile's or a need's target (services/ownerToday.js Target). */
function hrefOf(target) {
  if (target.screen === "web") return target.path;
  if (target.screen === "agency") return agencyHref(target.id);
  const key = { agencies: "filter", problems: "kind" }[target.screen];
  return `/app/owner?tab=${target.screen}${key && target.filter ? `&${key}=${target.filter}` : ""}`;
}

const HEALTH = { risk: ["bad", "warn"], watch: ["warn", "bell"], new: ["info", "spark"], good: ["ok", "check"] };
/** Health in words with a sign, never by colour alone; nothing for an agency that is not judged. */
const healthTag = (health, lang) => (HEALTH[health] ? Kit.tag({ text: word(lang, "health", health), tone: HEALTH[health][0], icon: HEALTH[health][1], data: { health } }) : "");
const agencyTags = (a, lang) => html`${healthTag(a.health, lang)}${a.suspended ? Kit.tag({ text: T(lang, "suspended"), tone: "bad", icon: "stop" }) : ""}${a.isTest ? Kit.tag({ text: T(lang, "test"), icon: "tag", data: { "test-agency": "" } }) : ""}`;

// Today

function kpiTile(k, lang) {
  const text = kpiText(k, lang);
  const look = TONES[k.tone];
  return UI.metricTile({
    href: hrefOf(k.open), label: text.label, value: text.value, tone: look.tone, glyph: look.icon,
    change: text.change || text.state || "", note: dots([text.extra, text.target, text.change ? text.state : null]), data: { kpi: k.id, tone: k.tone },
    // A bar only where more is better: against a ceiling a full bar would read as success.
    progress: k.target > 0 && k.value !== null && !OwnerToday.KPIS[k.id].less ? Math.min(100, Math.round((100 * k.value) / k.target)) : null
  });
}

const waited = (lang, at) => {
  const days = at ? Math.floor((Date.now() - new Date(at).getTime()) / 86400000) : 0;
  return days > 0 ? html` <small class="muted" data-oldest>(${T(lang, "oldestWait", { d: counted(lang, days, "day") })})</small>` : "";
};

const needsCard = (needs, lang) => UI.card({
  title: T(lang, "needsYou"), id: "owner-inbox", body: needs.length
    ? html`<ul class="ui-inbox">${needs.map((n) => html`<li data-need="${n.id}"><a href="${hrefOf(n.target)}"><span>${word(lang, "need", n.id)}${waited(lang, n.oldestAt)}</span><b dir="ltr">${num(n.count)}</b></a></li>`)}</ul>`
    : html`<p class="ui-empty" data-owner-inbox-empty>${T(lang, "needsNone")}</p>`
});

const kpiTiles = (kpis, lang) => html`<div class="ui-kpis ui-kpis-wrap ui-metrics cols-4" id="owner-kpis">${kpis.map((k) => kpiTile(k, lang))}</div>`;

/** Agencies projected to run out of AI credits before their renewal date. */
const burnForecastCard = (list, lang) => list.length
  ? UI.card({ title: L(lang, "شركات هتخلص رصيدها قبل التجديد", "Projected credit run-outs"), id: "burn-forecast", body: html`<ul class="ui-inbox">${list.map((a) => html`<li data-burn="${a.id}"><a href="${agencyHref(a.id)}"><span>${a.name} <small class="muted">(${num(a.used)} / ${num(a.total)})</small></span><b dir="ltr">${num(a.projectedPct)}%</b></a></li>`)}</ul>` })
  : "";

const trendCard = (trend, lang) => UI.card({ title: T(lang, "trend"), id: "owner-trend", body: OwnerCharts.pair(trend.map((m) => ({ ...m, month: monthText(lang, m.month, "short") })), [
  ["monthly", T(lang, "trendMonthly")], ["collected", T(lang, "trendCollected")]
], { xKey: "month", head: L(lang, "الشهر", "Month"), lang }) });

// Agencies

const FILTERS = ["all", "risk", "paying", "trial", "ending", "low_credits", "quiet", "new", "lapsed", "lost", "active", "people_errors", "suspended", "test"];

function agencies({ items, counts, mix, pager, total, founding }, { filter, q }, lang) {
  const link = (f) => `/app/owner?${new URLSearchParams({ tab: "agencies", ...(f === "all" ? {} : { filter: f }), ...(q ? { q } : {}) })}`;
  const heads = [T(lang, "agency"), T(lang, "plan"), T(lang, "usage"), T(lang, "lastSeenHead")];
  const row = (a) => html`<tr data-agency-row="${a.id}"><td class="primary">${agencyLink(a)}<div class="row">${agencyTags(a, lang)}</div>${a.reasons.map((r) => html`<div class="ui-small" data-reason="${r.id}">${reasonText(lang, r)}</div>`)}</td>
    <td data-label="${heads[1]}">${dots([planName(lang, a.plan), word(lang, "src", a.source), a.until ? T(lang, "until", { d: dayText(lang, a.until) }) : null, a.monthlyEgp > 0 ? T(lang, "perMonth", { n: egp(lang, a.monthlyEgp) }) : null])}</td>
    <td data-label="${heads[2]}">${dots([T(lang, "people", { a: num(a.activeWeek), b: num(a.brokers) }), counted(lang, a.units, "unit"), T(lang, "leads30", { n: counted(lang, a.leads30, "lead") })])}</td>
    <td data-label="${heads[3]}">${a.lastSeen ? dayText(lang, a.lastSeen) : T(lang, "neverSeen")}</td></tr>`;
  return html`<form method="get" action="/app/owner" class="ui-filter" role="search"><input type="hidden" name="tab" value="agencies">${filter === "all" ? "" : html`<input type="hidden" name="filter" value="${filter}">`}
  ${UI.field(T(lang, "searchAgency"), html`<input type="search" name="q" value="${q}" maxlength="80">`)}${Kit.button({ label: L(lang, "ابحث", "Search"), variant: "quiet", icon: "search" })}</form>
<nav class="chipbar" aria-label="${L(lang, "الفلاتر", "Filters")}">${FILTERS.filter((f) => f !== "low_credits" || f === filter).map((f) => Kit.chip({ text: word(lang, "f", f), href: link(f), current: f === filter, count: num(counts[f]), data: { filter: f } }))}</nav>
<section class="ui-card" id="agencies"><h2>${word(lang, "f", filter)} (${num(total)})</h2>
<p class="muted ui-small" data-founding-count="${founding.used}">${L(lang, `شركاء مؤسسين: ${founding.used} من ${founding.max}. بيتحدد من صفحة الشركة. المميزات التشغيلية (صفر رسوم تأسيس ومساعدة في نقل البيانات) بتتم يدوي، والكود بيثبّت سعر أول تجديد بس.`, `Founding Partners: ${founding.used} of ${founding.max}. Set on the agency's page. The extras (no setup fee, migration help) are handled by hand; the code only locks the first renewal's price.`)}</p>
${items.length ? html`${UI.table({ head: heads, body: items.map(row) })}${pager}` : Kit.emptyState({ lang, icon: "building", text: T(lang, "noAgencies"), retry: false, action: filter === "all" && !q ? "" : Kit.button({ href: "/app/owner?tab=agencies", label: T(lang, "clearFilters"), variant: "quiet" }) })}
</section>
${mix ? UI.card({ title: T(lang, "byPlan"), id: "plan-mix", sub: L(lang, "كل الشركات غير التجريبية", "Every agency that is not a test"), body: mix }) : ""}`;
}

// Money

/** "Plan · Team · 3 months" */
const paymentWhat = (p, lang) => dots([word(lang, "kind", p.kind), p.plan ? planName(lang, p.plan) : null, p.months ? counted(lang, p.months, "month") : null]);

/** Payments waiting for the owner. Both answers ask first: confirming starts the plan or the credits at once. */
function pendingCard(items, lang, { name = "", receivedById = {} } = {}) {
  const heads = [T(lang, "agency"), T(lang, "payment"), T(lang, "amount"), L(lang, "التاريخ", "Date")];
  const ask = (p, key, body) => { const slots = { n: egp(lang, p.amountEgp), a: p.agencyName || name }; return `${T(lang, key, slots)}\n${T(lang, body)}`; };
  const val = (p) => (Object.hasOwn(receivedById, p.id) ? String(receivedById[p.id] ?? "") : p.amountEgp);
  return UI.card({ title: T(lang, "pending"), id: "payments", body: items.length ? UI.table({ head: [...(name ? heads.slice(1) : heads), ""], body: items.map((p) => html`<tr data-payment="${p.reference || p.id}">
    ${name ? "" : html`<td class="primary"><a href="${agencyHref(p.agencyId)}">${p.agencyName}</a></td>`}<td${name ? html` class="primary"` : html` data-label="${heads[1]}"`}>${paymentWhat(p, lang)}${p.reference ? html` <span class="muted ui-small" dir="ltr">${p.reference}</span>` : ""}</td>
    <td class="num" data-label="${heads[2]}">${egp(lang, p.amountEgp)}</td><td data-label="${heads[3]}">${dayText(lang, p.at)}</td>
    <td class="pay-acts">${p.reported ? html`<div class="pay-proof">${p.hasImage ? html`<a href="/app/owner/payments/${p.id}/proof" target="_blank" rel="noopener" data-proof-link>${L(lang, "صورة التحويل", "Screenshot")}</a>` : L(lang, "اتبلّغ التحويل", "Transfer reported")}${p.proofRef ? html` <span class="muted" dir="ltr">${p.proofRef}</span>` : ""}${p.refUsed || p.ref_used ? Kit.tag({ text: T(lang, "refUsed"), tone: "bad", icon: "warn" }) : ""}</div>` : ""}
    <form method="post" action="/app/owner/payments/${p.id}/confirm" data-confirm="${ask(p, "confirmPayAsk", "confirmPayBody")}" data-confirm-amount="${num(p.amountEgp)}" class="pay-act"><input name="received" type="number" min="1" value="${val(p)}" aria-label="${L(lang, "المبلغ اللي وصل", "Amount received")}" dir="ltr"><label class="ui-small pay-short"><input type="checkbox" name="short" value="1"> ${L(lang, "اقبل أقل", "Accept less")}</label>${Kit.button({ icon: "check", size: "sm", label: T(lang, "confirmPay") })}</form>
    <div class="pay-act-row">
      <form method="post" action="/app/owner/payments/${p.id}/reject" class="pay-act"><input name="reason" maxlength="200" required aria-label="${L(lang, "سبب الرفض", "Reason")}" placeholder="${L(lang, "سبب الرفض", "Reason")}">${Kit.button({ variant: "quiet", size: "sm", label: L(lang, "ارفض", "Reject") })}</form>
      <form method="post" action="/app/owner/payments/${p.id}/cancel" data-confirm="${ask(p, "cancelPayAsk", "cancelPayBody")}" class="pay-act">${Kit.button({ variant: "quiet", size: "sm", label: T(lang, "cancelPay") })}</form>
    </div></td></tr>`) }) : muted(T(lang, "noPending")) });
}

/** Renewals coming in 30 and 60 days, with the money they would bring and a sheet to keep. */
function renewalsCard(list, lang, now = new Date()) {
  const within = (d) => list.filter((r) => new Date(r.until) - now <= d * 86400000);
  const total = (l) => egp(lang, l.reduce((n, r) => n + (r.egp || 0), 0));
  return UI.card({ title: L(lang, "تجديدات جاية", "Renewals coming"), id: "renewals", body: html`${UI.kv([30, 60].map((d) => [L(lang, `خلال ${d} يوم`, `In ${d} days`), `${num(within(d).length)} · ${total(within(d))}`]))}
    ${list.length ? html`${UI.table({ head: [T(lang, "agency"), T(lang, "plan"), L(lang, "ينتهي", "Ends"), { text: T(lang, "amount"), num: true }], body: list.map((r) => html`<tr data-renewal="${r.id}"><td class="primary"><a href="${agencyHref(r.id)}">${r.name}</a></td><td data-label="${T(lang, "plan")}">${planName(lang, r.plan)}</td><td data-label="${L(lang, "ينتهي", "Ends")}">${dayText(lang, r.until)}</td><td class="num" data-label="${T(lang, "amount")}">${r.egp === null ? "—" : egp(lang, r.egp)}</td></tr>`) })}
    ${Kit.button({ href: "/app/owner/renewals.csv", variant: "quiet", size: "sm", label: L(lang, "نزّل الملف", "Download sheet") })}` : ""}${Kit.button({ href: "/app/owner/payments.csv", variant: "quiet", size: "sm", label: T(lang, "allPayments") })}` });
}

/** Transfer requests that ran out after 7 days with no proof; the owner can open one again. */
function expiredCard(list, lang) {
  if (!list.length) return "";
  return UI.card({ title: L(lang, "طلبات دفع انتهت", "Expired payment requests"), id: "expired", body: html`<ul class="rows">${list.map((p) => html`<li class="listrow" data-expired="${p.id}"><span><a href="${agencyHref(p.agency_id)}">${p.agency_name}</a> · <span dir="ltr">${p.reference}</span> · ${egp(lang, p.amount_egp)}</span>
    <form method="post" action="/app/owner/payments/${p.id}/reopen">${Kit.button({ type: "submit", variant: "quiet", size: "sm", label: L(lang, "افتحه تاني", "Reopen") })}</form></li>`)}</ul>` });
}

function money(d, lang) {
  const board = (tab) => OwnerBar.boardLink(tab, 30);
  const tile = (href, label, value, note = "") => UI.metricTile({ href, label, value: egp(lang, value), note });
  const names = (list) => list.map((a, i) => html`${i ? L(lang, "، ", ", ") : ""}${agencyLink(a)} <span class="muted">(${egp(lang, a.egp)})</span>`);
  const move = (key) => [html`${word(lang, "mv", key)}${d.movement[key].items.length ? html`<div class="ui-small" data-move-names="${key}">${names(d.movement[key].items)}</div>` : ""}`, egp(lang, d.movement[key].egp)];
  const planHeads = [T(lang, "plan"), { text: T(lang, "agencies"), num: true }, { text: T(lang, "monthlyValue"), num: true }];
  const costHeads = [T(lang, "agency"), { text: T(lang, "aiCost"), num: true }, { text: L(lang, "دفعت", "Paid"), num: true }, { text: L(lang, "الصافي (30 يوم)", "Net (30d)"), num: true }, { text: T(lang, "worth"), num: true }];
  const ps = d.paymentStats;
  return html`<div class="ui-kpis ui-kpis-wrap ui-metrics cols-3">
  ${tile("#movement", T(lang, "monthlyValue"), d.monthly, T(lang, "estimate"))}
  ${tile(board("money"), T(lang, "collectedMonth"), d.collected)}
  ${tile(board("ai"), T(lang, "aiCost"), d.aiEgp, T(lang, "thisMonth"))}
  ${tile(`${board("money")}#fixed-costs`, T(lang, "fixedCost"), d.fixedEgp, T(lang, "thisMonth"))}
  ${tile(board("money"), T(lang, "profit"), d.profit, T(lang, "thisMonth"))}
  ${tile("#movement", T(lang, "monthlyProfit"), d.monthlyProfit, T(lang, "estimate"))}
</div>
<div class="ui-card-grid">
${UI.card({ title: T(lang, "movement"), id: "movement", body: UI.kv([[word(lang, "mv", "start"), egp(lang, d.movement.start)], ...["new", "upgraded", "downgraded", "lost"].map(move), [word(lang, "mv", "end"), egp(lang, d.movement.end)]]) })}
${UI.card({ title: T(lang, "byPlan"), id: "by-plan", body: d.byPlan.length ? UI.table({ head: planHeads, body: d.byPlan.map((p) => html`<tr data-plan="${p.id}"><td class="primary">${p.name[lang === "en" ? "en" : "ar"]}</td><td class="num" data-label="${planHeads[1].text}">${num(p.count)}</td><td class="num" data-label="${planHeads[2].text}">${egp(lang, p.egp)}</td></tr>`) }) : muted(T(lang, "noData")) })}
</div>
${ps ? UI.card({ title: L(lang, "سرعة وجودة التحصيل (90 يوم)", "Payment speed & outcomes (90d)"), id: "payment-stats", body: UI.kv([
    [L(lang, "متوسط وقت التأكيد", "Avg approval time"), ps.avgHours === null ? "—" : L(lang, `${num(ps.avgHours)} ساعة`, `${num(ps.avgHours)} hrs`)],
    [L(lang, "طلبات منتهية", "Expired requests"), `${num(ps.expired)} (${num(ps.expiredPct)}%)`],
    [L(lang, "طلبات مرفوضة", "Rejected requests"), `${num(ps.rejected)} (${num(ps.rejectedPct)}%)`]
  ]) }) : ""}
${UI.card({ title: T(lang, "costs"), id: "ai-agencies", sub: L(lang, "الصافي = اللي دفعته ناقص تكلفة الذكاء الاصطناعي (رسائل واتساب محسوبة إجمالي).", "Net = collected minus AI cost (WhatsApp cost is tracked globally)."), body: d.costs.length ? UI.table({ head: costHeads, body: d.costs.map((a) => html`<tr data-cost="${a.id}"><td class="primary">${agencyLink(a)}</td><td class="num" data-label="${costHeads[1].text}">${egp(lang, a.aiEgp)}</td><td class="num" data-label="${costHeads[2].text}">${egp(lang, a.paidEgp)}</td><td class="num" data-label="${costHeads[3].text}">${egp(lang, a.netEgp ?? (a.paidEgp - a.aiEgp))}</td><td class="num" data-label="${costHeads[4].text}">${egp(lang, a.monthlyEgp)}</td></tr>`) }) : muted(T(lang, "noData")) })}`;
}

// Problems

/** One error or one person's report: who it hit, where and when, the technical part folded, and what to do with it. `back` = where the answer returns. */
function problemCard(p, lang, back) {
  const report = p.kind === "report";
  const who = p.reporter ? (p.reporter.agency ? T(lang, "byReporter", { a: p.reporter.name, b: p.reporter.agency }) : p.reporter.name) : "";
  const when = (d) => UI.friendlyTime(d, lang);
  const act = (state, label, variant = "quiet") => Kit.button({ name: "state", value: state, label, variant, size: "sm" });
  const buttons = p.state !== "open" ? act("open", T(lang, "reopen"))
    : report ? html`<input name="reply" maxlength="500" aria-label="${T(lang, "replyField")}" placeholder="${T(lang, "replyField")}">${act("fixed", T(lang, "close"), "main")}` : html`${act("fixed", T(lang, "fixed"), "main")}${act("ignored", T(lang, "ignore"))}`;
  const lastText = (v) => { const w = when(v); return w === "Just now" || w === "دلوقتي" ? w : T(lang, "last", { d: w }); };
  return UI.card({ as: "article", data: { problem: p.key }, body: html`<div class="row">${p.cameBack ? Kit.tag({ text: T(lang, "cameBack"), tone: "bad", icon: "undo" }) : ""}${p.state === "open" ? "" : Kit.tag({ text: word(lang, "state", p.state) })}${p.isTest ? Kit.tag({ text: T(lang, "test"), icon: "tag" }) : ""}${Kit.tag({ text: report ? T(lang, "report") : p.kind === "slow" ? T(lang, "slowPages") : p.source })}<span class="muted ui-small" dir="ltr">${report ? "#R" : "#E"}${p.lastId}</span></div>
  <p dir="auto"><b>${p.title}</b></p>
  <p class="muted ui-small">${report ? dots([who, when(p.lastAt)]) : dots([counted(lang, p.people, "person"), counted(lang, p.n, "time"), T(lang, "since", { d: dayText(lang, p.firstAt) }), lastText(p.lastAt)])}</p>
  ${p.agencies.length ? html`<p class="row">${p.agencies.map((a) => Kit.chip({ text: a.name, href: agencyHref(a.id) }))}</p>` : ""}
  ${p.stack || p.where || p.versions.length ? html`<details><summary>${T(lang, "technical")}</summary>${p.where ? html`<p class="muted ui-small">${T(lang, "whereAt")}: <bdi dir="ltr">${p.where}</bdi></p>` : ""}${p.versions.length ? html`<p class="muted ui-small">${T(lang, "versions")}: <bdi dir="ltr">${p.versions.join(", ")}</bdi></p>` : ""}${p.stack ? html`<pre dir="ltr">${p.stack}</pre>` : ""}</details>` : ""}
  <form method="post" action="/app/owner/problems" class="row"><input type="hidden" name="key" value="${p.key}"><input type="hidden" name="back" value="${back}">${buttons}</form>` });
}

const problemsHref = (kind, state) => `/app/owner?tab=problems${kind ? `&kind=${kind}` : ""}${state === "closed" ? "&state=closed" : ""}`;

function problems({ items, counts }, { kind, state }, lang) {
  const kinds = [["", T(lang, "all"), counts.errors + counts.reports + counts.slow], ["error", T(lang, "errors"), counts.errors], ["report", T(lang, "reports"), counts.reports], ["slow", T(lang, "slowPages"), counts.slow]];
  return html`<nav class="chipbar" aria-label="${T(lang, "problems")}">${kinds.map(([k, text, n]) => Kit.chip({ text, href: problemsHref(k, state), current: k === kind, count: num(n), data: { kind: k || "all" } }))}</nav>
${UI.seg(L(lang, "الحالة", "Status"), [[problemsHref(kind, "open"), T(lang, "openTab"), state === "open"], [problemsHref(kind, "closed"), T(lang, "closedTab"), state === "closed"]])}
<div class="stack" id="error-log">${items.length ? items.map((p) => problemCard(p, lang, problemsHref(kind, state))) : Kit.emptyState({ lang, icon: "check", text: T(lang, state === "open" ? "noProblems" : "noClosed"), retry: T(lang, "refresh") })}</div>`;
}

// Growth

function growth(d, lang) {
  const months = [["m1", "month1"], ["m2", "month2"], ["m3", "month3"]];
  const none = muted(T(lang, "noData"));
  const stayHeads = [L(lang, "الشهر", "Month"), L(lang, "سجّلوا", "Signed up"), ...months.map(([, w]) => T(lang, "afterMonths", { n: T(lang, w) }))];
  const sourceHeads = [L(lang, "المصدر", "Source"), L(lang, "سجّلوا", "Signed up"), L(lang, "دفعوا", "Paid")];
  const lostHeads = [T(lang, "agency"), L(lang, "الشهر", "Month"), T(lang, "monthlyValue"), T(lang, "lastSeenHead"), T(lang, "leaveHead")];
  const drop = d.dropoff;
  const trialPlanHeads = [T(lang, "plan"), { text: L(lang, "تجارب", "Trials"), num: true }, { text: L(lang, "دفعوا", "Paid"), num: true }];
  const st = d.signupTrack;
  const stLabel = (id) => ({
    signup_page_view: L(lang, "فتح صفحة التحميل", "Download page views"),
    signup_install_click: L(lang, "ضغط زر التحميل", "Store button clicks"),
    signup_started: L(lang, "بدء التسجيل في التطبيق", "Started sign-up in app"),
    signup_submitted: L(lang, "إرسال بيانات التسجيل", "Sign-up submitted"),
    signup_verified: L(lang, "تأكيد الحساب", "Sign-up verified")
  }[id] || id);
  const stReason = (r) => ({
    phone_taken: L(lang, "الرقم مسجّل بالفعل", "Phone already registered"),
    trial_used: L(lang, "التجربة مستخدمة قبل كده", "Trial already used"),
    closed: L(lang, "التسجيل مقفول", "Sign-up closed"),
    telegram_off: L(lang, "تيليجرام غير متاح", "Telegram unavailable"),
    whatsapp_off: L(lang, "واتساب غير متاح", "WhatsApp unavailable"),
    invalid_code: L(lang, "كود غير صحيح", "Invalid code"),
    expired: L(lang, "الكود منتهي", "Code expired"),
    too_many: L(lang, "محاولات كتير", "Too many attempts"),
    other: L(lang, "سبب تاني", "Other")
  }[r] || r);
  return html`${UI.card({ title: T(lang, "funnel"), id: "owner-funnel", body: UI.hbars(d.funnel.map((f) => ({ label: word(lang, "fn", f.id), value: f.n, text: num(f.n) })), { title: T(lang, "funnel"), name: "funnel", heads: [L(lang, "الخطوة", "Step"), L(lang, "شركات", "Agencies")], lang }),
    actions: Kit.button({ href: `${OwnerBar.boardLink("health", 30)}#trial-funnel`, variant: "quiet", size: "sm", label: L(lang, "تفاصيل التجارب", "Trial details") }) })}
${st ? UI.card({ title: L(lang, "مسار التحميل والتسجيل (30 يوم)", "Download & sign-up funnel (30d)"), id: "signup-track", body: html`${st.steps.some((s) => s.n > 0) ? UI.hbars(st.steps.map((s) => ({ label: stLabel(s.id), value: s.n, text: num(s.n) })), { title: L(lang, "مسار التسجيل", "Sign-up funnel"), name: "signup-track", heads: [L(lang, "الخطوة", "Step"), L(lang, "مرات", "Count")], lang }) : none}${st.failures.length ? html`<p class="muted ui-small">${L(lang, "أسباب التوقف أو الفشل:", "Top stop / failure reasons:")}</p>${UI.kv(st.failures.map((f) => [stReason(f.reason), num(f.n)]))}` : ""}` }) : ""}
${d.adoption ? UI.card({
    title: L(lang, "استخدام الخطوات والنصائح والمساعدة (30 يوم)", "Onboarding & tips adoption (30d)"),
    id: "adoption-track",
    body: html`${UI.kv([
      [L(lang, "خطوات اتفتحت / تمت", "Checklist tapped / done"), `${num(d.adoption.counts.checklist_step_tapped || 0)} / ${num(d.adoption.counts.checklist_step_done || 0)}`],
      [L(lang, "خطوات اتقفلت / اتفتحت تاني", "Checklist hidden / reopened"), `${num(d.adoption.counts.checklist_closed || 0)} / ${num(d.adoption.counts.checklist_reopened || 0)}`],
      [L(lang, "نصائح ظهرت / اتجربت / تمام", "Tips shown / tried / got it"), `${num(d.adoption.counts.daily_tip_shown || 0)} / ${num(d.adoption.counts.daily_tip_try || 0)} / ${num(d.adoption.counts.daily_tip_got_it || 0)}`],
      [L(lang, "نصائح اتقفلت / اتوقفت تلقائياً", "Tips dismissed / auto-paused"), `${num(d.adoption.counts.daily_tip_dismiss || 0)} / ${num(d.adoption.counts.daily_tip_paused || 0)}`],
      [L(lang, "اطلب مساعدة (اتبعتت / تمت / مفتوحة)", "Ask for help (sent / done / open)"), `${num(d.adoption.counts.lead_flag_sent || 0)} / ${num(d.adoption.counts.lead_flag_done || 0)} / ${num(d.adoption.openFlags || 0)}`],
      [L(lang, "القناة (ويب / تطبيق)", "Channel (Web / App)"), `${num(d.adoption.channels.web || 0)} / ${num(d.adoption.channels.app || 0)}`]
    ])}${d.adoption.topTipsTried.length ? html`<p class="muted ui-small">${L(lang, "أكتر نصائح اتجربت:", "Top tried tips:")} ${d.adoption.topTipsTried.map((t) => `${t.id} (${num(t.n)})`).join(" · ")}</p>` : ""}${d.adoption.topTipsDismissed.length ? html`<p class="muted ui-small">${L(lang, "أكتر نصائح اتقفلت:", "Top dismissed tips:")} ${d.adoption.topTipsDismissed.map((t) => `${t.id} (${num(t.n)})`).join(" · ")}</p>` : ""}`
  }) : ""}
<div class="ui-card-grid">
${UI.card({ title: T(lang, "staying"), sub: T(lang, "stayingHint"), id: "staying", body: d.staying.length ? UI.table({ head: stayHeads, body: d.staying.map((s) => html`<tr data-staying="${s.month}"><td class="primary">${monthText(lang, s.month)}</td><td class="num" data-label="${stayHeads[1]}">${num(s.size)}</td>${months.map(([k], i) => html`<td class="num" data-label="${stayHeads[i + 2]}">${s[k] === null ? "—" : num(s[k])}</td>`)}</tr>`) }) : none })}
${UI.card({ title: T(lang, "sources"), id: "sources", body: d.sources.length ? UI.table({ head: sourceHeads, body: d.sources.map((s) => html`<tr data-source="${s.id}"><td class="primary">${word(lang, "so", s.id)}</td><td class="num" data-label="${sourceHeads[1]}">${num(s.signups)}</td><td class="num" data-label="${sourceHeads[2]}">${num(s.paid)}</td></tr>`) }) : none })}
</div>
<div class="ui-card-grid">
${drop ? UI.card({ title: L(lang, "شركات جديدة وقفت عند (90 يوم)", "New agency drop-off (90d)"), id: "dropoff", body: drop.total ? UI.kv([
    [L(lang, "من غير أول وحدة", "No first unit"), `${num(drop.noUnit)} (${num(drop.noUnitPct)}%)`],
    [L(lang, "من غير أول ليد", "No first lead"), `${num(drop.noLead)} (${num(drop.noLeadPct)}%)`],
    [L(lang, "من غير زميل تاني", "No 2nd teammate"), `${num(drop.singleSeat)} (${num(drop.singleSeatPct)}%)`]
  ]) : none }) : ""}
${d.trialByPlan?.length ? UI.card({ title: L(lang, "تحويل التجارب حسب الباقة (90 يوم)", "Trial conversion by plan (90d)"), id: "trial-by-plan", body: UI.table({ head: trialPlanHeads, body: d.trialByPlan.map((t) => html`<tr data-trial-plan="${t.plan}"><td class="primary">${planName(lang, t.plan)}</td><td class="num" data-label="${trialPlanHeads[1].text}">${num(t.signups)}</td><td class="num" data-label="${trialPlanHeads[2].text}">${num(t.paid)}</td></tr>`) }) }) : ""}
${d.churnReasons?.length ? UI.card({ title: L(lang, "أسباب المغادرة", "Churn reasons"), id: "churn-reasons", body: UI.hbars(d.churnReasons.map((r) => ({ label: word(lang, "why", r.reason), value: r.count, text: num(r.count) })), { title: L(lang, "أسباب المغادرة", "Churn reasons"), name: "churn", heads: [T(lang, "leaveHead"), L(lang, "شركات", "Agencies")], lang }) }) : ""}
</div>
${UI.card({ title: T(lang, "lost"), id: "lost", body: d.lost.length ? UI.table({ head: lostHeads, body: d.lost.map((a) => html`<tr data-lost="${a.id}"><td class="primary">${agencyLink(a)}</td><td data-label="${lostHeads[1]}">${monthText(lang, a.month)}</td><td class="num" data-label="${lostHeads[2]}">${egp(lang, a.egp)}</td><td data-label="${lostHeads[3]}">${a.lastSeen ? dayText(lang, a.lastSeen) : T(lang, "neverSeen")}</td><td data-label="${lostHeads[4]}">${a.reason ? word(lang, "why", a.reason) : "—"}</td></tr>`) }) : muted(T(lang, "noLost")) })}`;
}

// Quality

function quality(d, lang) {
  const none = muted(T(lang, "noData"));
  const seconds = (ms) => T(lang, "sec", { n: num(Math.round(ms / 100) / 10) });
  const slowHeads = [L(lang, "الصفحة", "Screen"), L(lang, "العادي", "Usual"), L(lang, "الأبطأ", "Slow"), L(lang, "مرات", "Times")];
  const featureHeads = [L(lang, "الخطوة", "Action"), { text: L(lang, "ناس", "People"), num: true }, { text: L(lang, "مرات", "Times"), num: true }];
  const versionHeads = [L(lang, "الجهاز", "Device"), L(lang, "النسخة", "Version"), L(lang, "ناس", "People")];
  return html`<div class="ui-kpis ui-kpis-wrap ui-metrics">
  ${UI.metricTile({ href: problemsHref("report"), label: T(lang, "openReports"), value: num(d.reports.open), note: d.reports.oldestAt ? T(lang, "oldest", { d: dayText(lang, d.reports.oldestAt) }) : "" })}
  ${UI.metricTile({ href: "/app/owner/searches", label: T(lang, "searchZero"), value: T(lang, "of", { a: num(d.searches.zero), b: num(d.searches.total) }), note: L(lang, "من كل البحث في 7 أيام", "of all searches in 7 days") })}
  ${UI.metricTile({ href: "#delivery", label: T(lang, "delivery"), value: num(d.notifications.sent), change: d.notifications.failed || d.notifications.stuck ? dots([`${T(lang, "failed")} ${num(d.notifications.failed)}`, `${T(lang, "stuck")} ${num(d.notifications.stuck)}`]) : "", tone: "bad", glyph: "warn", note: T(lang, "sent") })}
</div>
${d.crashUrl ? html`<p>${Kit.button({ href: d.crashUrl, label: T(lang, "crashes"), icon: "bug", variant: "quiet", size: "sm", attrs: { target: "_blank", rel: "noopener noreferrer" } })}</p>` : ""}
${UI.card({ title: T(lang, "peopleTrend"), id: "people-trend", body: OwnerCharts.pair(d.peopleTrend.map((w) => ({ ...w, week: shortDay(lang, w.week) })), [["people", T(lang, "team")], ["agencies", T(lang, "agencies")]], { xKey: "week", head: L(lang, "الأسبوع", "Week"), lang }) || none })}
<div class="ui-card-grid">
${UI.card({ title: T(lang, "slow"), id: "slow", body: d.slowScreens.length ? UI.table({ head: slowHeads, body: d.slowScreens.map((s) => html`<tr><td class="primary"><bdi dir="ltr">${s.screen || "—"} (${s.channel})</bdi></td><td class="num" data-label="${slowHeads[1]}">${seconds(s.p50)}</td><td class="num" data-label="${slowHeads[2]}">${seconds(s.p95)}</td><td class="num" data-label="${slowHeads[3]}">${num(s.n)}</td></tr>`) }) : none })}
${UI.card({ title: T(lang, "features"), id: "owner-actions", body: d.features.length ? UI.table({ head: featureHeads, body: d.features.map((f) => html`<tr data-action-count="${f.id}"><td class="primary">${word(lang, "act", f.id)}</td><td class="num" data-label="${featureHeads[1].text}">${num(f.people)}</td><td class="num" data-label="${featureHeads[2].text}">${num(f.uses)}</td></tr>`) }) : none })}
${UI.card({ title: T(lang, "appVersions"), id: "versions", body: d.versions.length ? UI.table({ head: versionHeads, body: d.versions.map((v) => html`<tr><td class="primary">${v.platform}</td><td data-label="${versionHeads[1]}"><bdi dir="ltr">${v.version}</bdi></td><td class="num" data-label="${versionHeads[2]}">${num(v.people)}</td></tr>`) }) : none })}
</div>
${d.guide ? UI.card({ title: L(lang, "استخدام الدليل (30 يوم)", "Guide usage (30d)"), id: "guide-usage", body: html`${UI.kv([
  [L(lang, "إجمالي الفتح", "Total views"), num(d.guide.total)],
  [L(lang, "مستخدمين مسجلين", "Signed-in views"), num(d.guide.signedInViews)],
  [L(lang, "زوار قبل الدخول", "Guest views"), num(d.guide.guests)]
])}
${d.guide.top.length ? UI.table({ head: [L(lang, "القسم", "Topic"), { text: L(lang, "مشاهدات", "Views"), num: true }, { text: L(lang, "مستخدمين", "Users"), num: true }], body: d.guide.top.map((g) => html`<tr data-guide-part="${g.part}"><td class="primary">${L(lang, g.label[0], g.label[1])}</td><td class="num" data-label="${L(lang, "مشاهدات", "Views")}">${num(g.views)}</td><td class="num" data-label="${L(lang, "مستخدمين", "Users")}">${num(g.users)}</td></tr>`) }) : none}
${d.guide.unused.length ? html`<p class="muted ui-small">${L(lang, `أقسام محدش فتحها (${num(d.guide.unused.length)}): `, `Unused topics (${num(d.guide.unused.length)}): `)}${d.guide.unused.map((u) => L(lang, u.label[0], u.label[1])).join(L(lang, "، ", ", "))}</p>` : ""}` }) : ""}`;
}

// More

const more = (key) => `/app/owner?tab=more&section=${key}`;
/** Everything the owner does that is not on a tab: [heading, items]; a `key` is a section of this page, the others are pages of their own. */
function moreGroups(lang) {
  const item = (key, glyph, ar, en, dar, den, href = more(key)) => ({ key, href, glyph, title: L(lang, ar, en), description: L(lang, dar, den) });
  return [
    [L(lang, "الشركات", "Agencies"), [
      item("signups", "user-plus", "التسجيلات والتجارب", "Sign-ups and trials", "وافق على شركة، مدّد تجربة أو سماح، طلبات العرض", "Approve an agency, extend a trial or grace, demo requests"),
      item("new", "building", "شركة جديدة", "New agency", "اعمل شركة وابعت لينك المالك", "Create one and send its owner the link"),
      item("stuck", "support", "بروكرز محتاجين مساعدة", "Brokers who need a hand", "انضموا ولسه ما بدأوش", "They joined and have not started"),
      item("deletions", "trash", "طلبات حذف الحساب", "Account deletions", "حسابات لازم بياناتها تتمسح، وميعاد كل واحد", "Accounts whose data must be erased, and by when")
    ], "agencies"],
    [L(lang, "الوارد", "Inbox"), [
      item("places", "pin", "أماكن وموافقات الخريطة", "Places & map queue", "كمبوندات ومناطق جديدة وتعديلات الخريطة", "New compounds, areas and map changes"),
      item("queue", "check", "طابور موافقة الخريطة", "Map approval queue", "تعديلات الأماكن على الخريطة", "Place changes on the map", "/app/owner/queue"),
      item("failures", "bug", "الأعطال والعمليات المرفوضة", "Failures", "العمليات اللي فشلت أو اترفضت بالسبب", "Failed and refused actions, with reasons", "/app/failures"),
      item("announce", "send", "إعلان للمديرين", "Announcement", "رسالة لكل مديري الشركات، وسجل تصرفاتك", "A message to every manager, and your actions log")
    ], "problems"],
    [L(lang, "الفلوس", "Money"), [
      item("plans", "card", "الباقات والرصيد", "Plans and credits", "الأسعار، الحزم، تكلفة كل خطوة، قراية القوايم", "Prices, bundles, credits per action, price list reading")
    ], "money"],
    [L(lang, "النمو", "Growth"), [
      item("referrals", "gift", "الدعوات", "Referrals", "مين دعا مين والشهور المجانية", "Who invited whom, and the free months"),
      item("market", "trend", "تحليلات السوق", "Market analytics", "مين يشوفها والأرقام المجمّعة", "Who sees it, and the grouped numbers"),
      item("leads", "funnel", "ليدز فيسبوك", "Facebook leads", "ربط الصفحات وحالتها", "Connected Pages and their state")
    ], "growth"],
    [L(lang, "الإعدادات", "Settings"), [
      item("settings", "settings", "إعدادات المالك", "Owner settings", "فتح التسجيل، طرق الدفع، الأهداف، واتساب", "Sign-up, payment channels, targets, WhatsApp"),
      item("alerts", "bell", "التنبيهات اللي توصلك", "Your alerts", "اختار إيه يوصلك", "Choose what reaches you", "/app/settings#owner-alerts")
    ], "more"],
    [L(lang, "المحتوى", "Content"), [
      item("searches", "search-check", "مراجعة البحث", "Search review", "كلمات وبلاغات البحث", "Search words and reports", "/app/owner/searches"),
      item("map", "globe", "أماكن الخريطة", "Map places", "الدبابيس والأسماء", "Pins and names", "/app/owner/map"),
      item("library", "folder", "مكتبة المشاريع", "Project library", "مشاريع لكل الشركات", "Projects every agency can use", "/app/owner/library"),
      item("ads", "photos", "وصف الكمبوندات للإعلانات", "Compound ad texts", "نصوص جاهزة للإعلانات", "Ready texts for ads", "/app/owner/compound-ads")
    ], "more"],
    [L(lang, "متابعة تقنية", "Technical"), [
      item("board", "gauge", "اللوحة اليومية", "Nightly board", "أرقام بتتحسب كل ليلة", "Numbers worked out every night", "/app/owner/board")
    ], "more"]
  ];
}
const moreTitle = (key, lang) => moreGroups(lang).flatMap(([, items]) => items).find((i) => i.key === key).title;
/** The tab a section page belongs to. */
const tabOf = (key) => moreGroups("en").find(([, items]) => items.some((i) => i.key === key))?.[2] || "more";
/** A tab's own pages, as chips at its top. */
const tabTools = (lang, tab) => html`<nav class="chipbar" data-tab-tools="${tab}" aria-label="${L(lang, "الصفحات", "Pages")}">${moreGroups(lang).filter((g) => g[2] === tab).flatMap(([, items]) => items).map((i) => Kit.chip({ text: i.title, href: i.href }))}</nav>`;
const moreList = (lang) => moreGroups(lang).filter((g) => g[2] === "more").map(([title, items]) => UI.card({ title, body: UI.shortcutList(items.map((i) => ({ ...i, data: { more: i.key } }))) }));

/** The targets behind the colours on Today. `typed` keeps what was sent when a number was not valid. */
function targetsCard(targets, lang, { typed = null, field = "" } = {}) {
  const inputs = Object.keys(OwnerToday.KPIS).map((id) => {
    const name = word(lang, "kpi", id), pct = PCT_TARGETS.has(id);
    return Kit.textInput({
      name: id, type: "number", label: `${OwnerToday.KPIS[id].less ? T(lang, "targetMax", { l: name }) : name}${pct ? " %" : ""}`, value: typed ? typed[id] ?? "" : targets[id] ?? "",
      placeholder: T(lang, "noTarget"), error: field === id ? T(lang, "targetBad", { l: name }) : "", attrs: { min: "0", step: "any", inputmode: "decimal", ...(pct ? { max: "100" } : {}) }
    });
  });
  return UI.card({ title: T(lang, "targets"), sub: T(lang, "targetsHint"), id: "targets", body: html`<form method="post" action="/app/owner/targets" class="stack"><div class="grid">${inputs}</div>${Kit.button({ label: T(lang, "saveTargets") })}</form>` });
}

module.exports = {
  renewalsCard, expiredCard, hrefOf, agencyTags, kpiTiles, burnForecastCard, needsCard, trendCard, FILTERS, agencies, pendingCard, paymentWhat, money, problemCard, problemsHref, problems, growth, quality,
  moreList, moreTitle, tabOf, tabTools, targetsCard
};
