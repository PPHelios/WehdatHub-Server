// web/todayCards.js — The cards under the task list on Today (and the old units strip on a data entry person's Units page).
// They render the same result the app gets from /api/v1/today (services/today.js).
"use strict";

const { html } = require("./html");
const { icon } = require("./icons");
const { monthPeriods, seg } = require("./views/ui");
const { statusForm } = require("./views/units");

const Today = require("../services/today");
const Swallow = require("../lib/swallow");
const Leads = require("../services/leads");
const Authz = require("../lib/authz");

async function priorities(pool, broker, now, asked, en, search = false) {
  if (Authz.isDataEntry(broker) || Authz.isCrmOwner(broker)) return "";
  const scope = Today.homeScope(broker, asked);
  const scopeName = scope === "agency" ? (en ? "Agency" : "الشركة") : scope === "team" ? (en ? "Team" : "الفريق") : (en ? "Me" : "أنا");
  const suffix = scope === "team" ? "&team=members" : scope === "me" ? "&mine=1" : "";
  const keys = ["overdue_calls", "overdue_viewings", "calls_today", "viewings_today"];
  const tabs = Object.fromEntries(keys.map(k => [k, Leads.HOME_CALL_TABS[k]]));
  tabs.waiting = { queue: "waiting-over-1h" };
  if (scope === "agency") tabs.unassigned = { queue: "unassigned" };
  if (!search) {
    tabs.uncontacted = { queue: "uncontacted" };
    tabs.no_next_step = { noNextStep: true };
  }
  const counts = await Leads.countTabs(pool, broker, Today.homeLeadScope(broker, scope), tabs, { now })
    .catch(Swallow.logged(pool, "home.priorities", null));
  const items = [
    ["overdue_calls", en ? "Overdue calls" : "مكالمات متأخرة", `/app/leads?tab=overdue_calls${suffix}`, "phone"],
    ["overdue_viewings", en ? "Overdue showings" : "معاينات متأخرة", `/app/calendar?homeQueue=overdue&scope=${scope}`, "calendar"],
    ["waiting", en ? "Waiting over an hour for first contact" : "ليدز مستنية رد أكتر من ساعة", `/app/leads?queue=waiting-over-1h${suffix}`, "leads"],
    ["unassigned", en ? "Assign new leads" : "وزّع الليدز من غير بروكر", "/app/leads?queue=unassigned", "team"],
    ["calls_today", en ? "Calls left today" : "مكالمات باقي اليوم", `/app/leads?tab=calls_today${suffix}`, "phone"],
    ["viewings_today", en ? "Showings left today" : "معاينات باقي اليوم", `/app/calendar?homeQueue=today&scope=${scope}`, "calendar"]
  ];
  if (!search) items.push(
    ["uncontacted", en ? "Awaiting first contact" : "في انتظار أول تواصل", "/app/leads?queue=uncontacted" + suffix, "leads"],
    ["no_next_step", en ? "No next step" : "من غير خطوة جاية", "/app/leads?tab=no_next_step" + suffix, "check"]
  );
  const path = search ? "/app/search" : "/app/";
  const canSwitch = search && Today.homeScope(broker, "me") !== Today.homeScope(broker);
  return html`<section class="ui-card home-priorities" data-home-priorities hx-get="/app/?priorities=1&search=${search ? 1 : 0}&scope=${scope}" hx-select="[data-home-priorities]" hx-trigger="refreshPriorities" hx-swap="outerHTML" hx-sync="this:drop">
    <div class="ui-card-head"><h2>${en ? "What needs attention" : "محتاج متابعة"} · ${scopeName}</h2>
    ${canSwitch ? html`<a href="${path}?scope=${scope === "me" ? Today.homeScope(broker) : "me"}">${scope === "me" ? (en ? "Show team" : "عرض الفريق") : (en ? "Show mine" : "عرض بتوعي")}</a>` : ""}</div>
    ${!counts ? html`<p role="alert">${en ? "Could not load priorities." : "معرفناش نحمّل الأولويات."} <button type="button" class="ui-btn quiet" data-retry>${en ? "Retry" : "جرّب تاني"}</button></p>` :
      items.some(([key]) => counts[key]) ? html`<div class="home-actions">${items.filter(([key]) => counts[key] || (!search && counts[key] === 0)).map(([key, label, href, symbol]) => html`<a href="${href}"${counts[key] ? html` data-priority="${key}"` : html` class="is-clear"`}>${icon(symbol, 18)}<span>${label}</span><b>${counts[key]}</b></a>`)}</div>` :
      html`<p class="ui-muted">${en ? "No pending calls, showings or first-contact alerts." : "مفيش مكالمات أو معاينات مطلوبة النهارده أو تنبيهات تواصل."} <a href="/app/leads">${en ? "Plan a follow-up" : "حدد متابعة"}</a></p>`}
  </section>`;
}

const url = (code) => `/app/units/${encodeURIComponent(code)}`;

/** Old units: a row each opens the unit, with the unit's own Sold / Archive / Still available buttons there. */
function oldUnitsCard(c, en, csrf = "", back = "/app/") {
  if (!c?.oldUnits) return "";
  const o = c.oldUnits;
  // Folds like the app's card: the arrow is the summary's own (app.css: details.card > summary).
  return html`<details class="card" data-today-card="old-units" open>
  <summary><h2>${en ? `Units to check (${o.total})` : `وحدات محتاجة مراجعة (${o.total})`}</h2></summary>
  <div class="stack">
  <p class="muted">${en ? "Nobody has confirmed these for 21 days. Mark each one: still available, sold or archived." : "محدش أكدها بقالها 21 يوم. اختار لكل وحدة: لسه متاحة، اتباعت، أو أرشيف."}</p>
  <ul class="rows">${o.items.map((u) => html`<li><a class="listrow" href="${url(u.code)}"><span><b>${u.code}</b> · ${u.line}</span><span class="muted">${u.hidden ? (en ? "hidden" : "مخفية") : en ? `${u.days} days` : `${u.days} يوم`}</span></a>${u.hidden ? "" : statusForm(u.code, en, csrf, back)}</li>`)}</ul>
  ${o.total > o.items.length ? html`<a class="btn secondary" href="/app/units?status=active&old=1">${en ? `${o.total - o.items.length} more` : `${o.total - o.items.length} كمان`}</a>` : ""}
  </div>
</details>`;
}

function infoCards(c, en) {
  const rows = [];
  if (c.target) {
    const t = c.target;
    const parts = [];
    if (t.targetDeals) parts.push(en ? `${t.deals}/${t.targetDeals} deals` : `${t.deals}/${t.targetDeals} صفقات`);
    if (t.targetCommission) parts.push(`${t.commission.toLocaleString("en-US")}/${t.targetCommission.toLocaleString("en-US")} ${en ? "EGP" : "جنيه"}`);
    rows.push(html`<li><a class="listrow" href="/app/deals"><span class="today-card-label">${icon("deal", 18)} ${en ? "This month" : "هدف الشهر"}: ${parts.join(" · ")}</span><span class="muted">${en ? `${t.daysLeft} days left` : `فاضل ${t.daysLeft} يوم`}</span></a></li>`);
  }
  if (c.ops) {
    const o = c.ops;
    const scope = o.team ? (en ? "Your team" : "فريقك") : en ? "The agency" : "الشركة";
    const members = o.membersOnly ? "&team=members" : "";
    const bits = [];
    if (o.unassigned) bits.push(html`<a href="/app/leads?queue=unassigned"><b>${o.unassigned}</b> <span>${en ? "with no broker" : "من غير بروكر"}</span></a>`);
    if (o.uncontactedOld) bits.push(html`<a href="/app/leads?queue=delayed-first-contact${members}"><b>${o.uncontactedOld}</b> <span>${en ? "not contacted in 24h" : "مفيش تواصل (٢٤ س)"}</span></a>`);
    if (o.overdue) bits.push(html`<a href="/app/leads?tab=overdue${members}"><b>${o.overdue}</b> <span>${en ? "overdue" : "متأخرة"}</span></a>`);
    rows.push(html`<li class="ops-panel"><h2>${icon("team", 18)} ${scope}</h2><div class="ops-grid">${bits}</div></li>`);
  }
  if (c.commissions) {
    const m = c.commissions;
    const bits = [];
    if (m.overdue) bits.push(en ? `${m.overdue} overdue` : `${m.overdue} متأخرة`);
    if (m.registrations) bits.push(en ? `${m.registrations} registrations about to lapse` : `${m.registrations} تسجيلات قربت تنتهي`);
    rows.push(html`<li><a class="listrow" href="/app/commissions"><span class="today-card-label">${icon("money", 18)} ${en ? "Commissions" : "العمولات"}: ${bits.join(" · ")}</span></a></li>`);
  }
  if (c.money) {
    const figure = c.money.received ?? c.money.paid;
    const title = c.money.scope === "agency" ? (en ? "Agency collections this month" : "تحصيل الشركة الشهر ده") :
      (en ? "Paid to you this month" : "اتدفع لك الشهر ده");
    const estimate = figure.egp.missing.length ? (en ? "EGP estimate incomplete" : "تقدير الجنيه ناقص") : `≈ ${figure.egp.display}`;
    rows.push(html`<li><a class="listrow" href="/app/deals?money=1#money-overview"><span class="today-card-label">${icon("money", 18)} ${title}</span>
      <span class="muted">${figure.original.length ? `${figure.original.join(" + ")} · ${estimate}` : (en ? "No collections yet" : "لسه مفيش تحصيل")}</span></a></li>`);
  }
  for (const ref of c.moneyFollowUps || []) {
    rows.push(html`<li><a class="listrow" href="/app/deals/${encodeURIComponent(ref)}#deal-money">
      <span class="today-card-label">${icon("money", 18)} ${en ? "Collection follow-up" : "متابعة التحصيل"}</span><span dir="ltr">${ref}</span></a></li>`);
  }
  for (const ref of c.moneyHandovers || []) {
    rows.push(html`<li><a class="listrow" href="/app/deals/${encodeURIComponent(ref)}#deal-money">
      <span class="today-card-label">${icon("money", 18)} ${en ? "Confirm handover" : "أكد الاستلام"}</span><span dir="ltr">${ref}</span></a></li>`);
  }
  for (const ref of c.moneyPayouts || []) {
    rows.push(html`<li><a class="listrow" href="/app/deals/${encodeURIComponent(ref)}#deal-money">
      <span class="today-card-label">${icon("money", 18)} ${en ? "Payout ready" : "عمولة جاهزة للصرف"}</span><span dir="ltr">${ref}</span></a></li>`);
  }
  if (c.approvals) {
    const a = c.approvals;
    if (a.access) rows.push(html`<li><a class="listrow" href="/app/access-requests"><span>🔒 ${en ? `${a.access} private-details requests waiting` : `${a.access} طلب بيانات مستني موافقتك`}</span></a></li>`);
    if (a.names) rows.push(html`<li><a class="listrow" href="/app/owners"><span>✏️ ${en ? `${a.names} owner name changes waiting` : `${a.names} تعديل اسم مالك مستني موافقتك`}</span></a></li>`);
  }
  return rows.length ? html`<section class="card today-info" data-today-card="info"><ul class="rows">${rows}</ul></section>` : "";
}

/** The info cards of a person's Today (old units are data entry's, shown on their units page). */
function render(cards, en) {
  return infoCards(cards, en);
}

function performance({ broker, scope, window, agenda, figures, en }) {
  const link = (s, w) => `/app/?scope=${s}&window=${w}&agenda=${agenda}`;
  const primary = Today.homeScope(broker);
  const labels = en ? { agency: "Agency", team: "Team", me: "Me" } : { agency: "الشركة", team: "الفريق", me: "أنا" };
  const switcher = primary !== Today.homeScope(broker, "me")
    ? seg(en ? "Scope" : "نطاق العرض", [primary, "me"].map(s => [link(s, window), labels[s]]), link(scope, window))
    : html`<b>${labels[scope]}</b>`;
  const controls = html`<div class="row between home-controls">${switcher}${monthPeriods(en, window, w => link(scope, w))}</div>`;
  if (!figures) return html`${controls}<p role="alert">${en ? "Could not load performance." : "معرفناش نحمّل الأرقام."} <button class="ui-btn quiet" data-retry>${en ? "Retry" : "جرّب تاني"}</button></p>`;
  const { from, to } = figures.leads;
  const range = new URLSearchParams({ from, to });
  const suffix = scope === "team" ? "&team=members" : scope === "me" ? "&mine=1" : "";
  const items = [
    ["leads", "leads", en ? "New leads" : "ليدز جديدة"],
    ["primary", "building", en ? "Primary sales" : "مبيعات برايمري"],
    ["resale", "deal", en ? "Resale sales" : "مبيعات ريسيل"],
    ["leases", "key", en ? "Leases signed" : "عقود إيجار"]
  ];
  return html`${controls}<div class="home-performance">${items.map(([key, glyph, label]) => {
    const href = key === "leads" ? `/app/leads?tab=all&${range}${suffix}` : `/app/deals?counted=1&home=${key}&scope=${scope}&${range}`;
    const { total, values } = figures[key];
    return html`<a href="${href}" data-performance="${key}"><span>${icon(glyph,16)} ${label}</span><strong>${total}</strong>${require("./views/charts").sparkline(values, label)}</a>`;
  })}</div>`;
}

module.exports = { priorities, render, oldUnitsCard, performance };
