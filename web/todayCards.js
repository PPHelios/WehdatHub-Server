// web/todayCards.js — The cards under the task list on Today (and the old units strip on a data entry person's Units page).
// They render the same result the app gets from /api/v1/today (services/today.js).
"use strict";

const { html } = require("./html");
const { icon } = require("./icons");
const { statusForm } = require("./views/units");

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
    const bits = [];
    if (o.unassigned) bits.push(en ? `${o.unassigned} with no broker` : `${o.unassigned} من غير بروكر`);
    if (o.uncontactedOld) bits.push(en ? `${o.uncontactedOld} not contacted in 24h` : `${o.uncontactedOld} محدش كلمهم 24 ساعة`);
    if (o.overdue) bits.push(en ? `${o.overdue} overdue` : `${o.overdue} متأخرة`);
    rows.push(html`<li><a class="listrow" href="/app/leads?tab=overdue"><span class="today-card-label">${icon("team", 18)} ${scope}: ${bits.join(" · ")}</span></a></li>`);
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

module.exports = { render, oldUnitsCard };
