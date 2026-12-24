// web/views/commissionGrowth.js — The dashboard's commission cards: the monthly trend, team against team, and commission
// against ad spend. Data: services/commissionView.js (months) and services/dashboardGrowth.js (teams, ads).
"use strict";

const { html } = require("../html");
const { L } = require("../../lib/copy");
const Commission = require("../../domain/commission");
const Ui = require("./ui");
const Kit = require("./kit");
const Charts = require("./charts");
const { tabs } = require("./tabs");

const money = (n, lang) => Commission.money(Number(n) || 0, lang);
const dash = html`<span class="ui-muted">—</span>`;

const lastDay = (month) => new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0)).toISOString().slice(0, 10);
const dealsHref = (month, q) => `/app/deals?${new URLSearchParams({ counted: "1", from: `${month}-01`, to: lastDay(month) })}${q}`;

/** Deals, collected and still owed for the last 6 or 12 months; a month opens its deals. */
function monthsCard(months, lang, q = "") {
  if (!months?.some((m) => m.deals || m.collected || m.owed)) return "";
  const name = (m) => new Intl.DateTimeFormat(lang === "en" ? "en-GB" : "ar-EG-u-nu-latn", { month: "short", year: "2-digit", timeZone: "UTC" }).format(new Date(`${m}-01T12:00:00Z`));
  const panel = (n) => {
    const rows = months.slice(-n).map((m) => ({ ...m, label: name(m.month), href: dealsHref(m.month, q) }));
    return html`${Charts.columns(rows, "collected", { xKey: "label", title: L(lang, "اتحصّل كل شهر", "Collected each month"), name: `commission-months-${n}`, heads: [L(lang, "الشهر", "Month"), L(lang, "اتحصّل", "Collected")], lang })}
    ${Ui.table({ head: [L(lang, "الشهر", "Month"), L(lang, "صفقات", "Deals"), L(lang, "اتحصّل", "Collected"), L(lang, "لسه متحصّلش", "Still owed")],
      body: [...rows].reverse().filter((r) => r.deals || r.collected || r.owed).map((r) => html`<tr data-month="${r.month}"><td class="primary"><a href="${r.href}">${r.label}</a></td><td class="num" data-label="${L(lang, "صفقات", "Deals")}">${r.deals}</td><td class="num" data-label="${L(lang, "اتحصّل", "Collected")}">${r.collected ? r.collected.toLocaleString("en-US") : dash}</td><td class="num" data-label="${L(lang, "لسه متحصّلش", "Still owed")}">${r.owed ? r.owed.toLocaleString("en-US") : dash}</td></tr>`) })}`;
  };
  return Ui.card({ title: L(lang, "شهر بشهر", "Month by month"), id: "commission-months",
    sub: L(lang, "بالجنيه. «لسه متحصّلش» على الصفقات اللي اتوقّعت في الشهر", "In EGP. Still owed is on deals signed that month"),
    body: tabs("months_tab", [[L(lang, "آخر 6 شهور", "Last 6 months"), panel(6)], [L(lang, "آخر 12 شهر", "Last 12 months"), panel(12)]], { open: 0, cls: "ui-radio-tabs" }) });
}

/** Team against team; shown only when there are two teams or more. */
function teamsCard(teams, lang, { minutes, period }) {
  if (!teams?.length) return "";
  const peak = Math.max(0, ...teams.map((t) => t.commission));
  const cols = [L(lang, "ليدز جديدة", "New leads"), L(lang, "وقت الرد", "Response time"), L(lang, "معاينات", "Showings"), L(lang, "صفقات", "Deals"), L(lang, "العمولة", "Commission"), L(lang, "تحصيل متأخر", "Late collections")];
  return Ui.card({ title: L(lang, "الفرق جنب بعض", "Team against team"), id: "team-compare", sub: L(lang, "في الفترة المختارة. المتأخر لحد النهارده.", "In the selected period. Late collections are as of today."), body: Ui.table({ head: [L(lang, "الفريق", "Team"), ...cols],
    body: teams.map((t) => html`<tr data-team="${t.id}"><td class="primary"><a href="/app/dashboard?team=${t.id}${period}">${L(lang, `فريق ${t.name}`, `${t.name}'s team`)}</a></td><td class="num" data-label="${cols[0]}">${t.leads}</td><td class="num" data-label="${cols[1]}">${minutes(t.responseMin, lang)}</td><td class="num" data-label="${cols[2]}">${t.viewings}</td><td class="num" data-label="${cols[3]}">${t.deals}</td><td class="num" data-label="${cols[4]}">${Ui.amountBar(money(t.commission, lang), t.commission, peak)}</td><td class="num" data-label="${cols[5]}">${t.late ? html`<a href="/app/commissions?kind=money&view=late&period=all&team=${t.id}">${money(t.late, lang)}</a>` : dash}</td></tr>`) }) });
}

/** What the ads cost and the commission they brought. Counts only campaigns with a cost and leads tied to one. */
function adsCard(ads, lang) {
  if (!ads) return "";
  const missing = ads.noCampaign.leads ? html`<p class="muted" data-no-campaign="${ads.noCampaign.leads}">${L(lang, `${ads.noCampaign.leads} ليد جديد من غير حملة، فمش محسوبين هنا.`, `${ads.noCampaign.leads} new ${ads.noCampaign.leads === 1 ? "lead has" : "leads have"} no campaign, so they are not counted here.`)}</p>` : "";
  const cols = [L(lang, "الصرف", "Spend"), L(lang, "ليدز", "Leads"), L(lang, "صفقات", "Deals"), L(lang, "العمولة", "Commission")];
  const line = ads.spend
    ? L(lang, `صرفت ${money(ads.spend, lang)} على الإعلانات وجابت عمولة ${money(ads.commission, lang)} من ${ads.deals} صفقة.`, `You spent ${money(ads.spend, lang)} on ads and they brought ${money(ads.commission, lang)} in commission from ${ads.deals} ${ads.deals === 1 ? "deal" : "deals"}.`)
    : L(lang, "مفيش مصاريف حملات في الفترة دي. سجّل الحملة وتكلفتها عشان تشوف جابت كام.", "No campaign spend in this period. Add a campaign and its cost to see what it brought in.");
  return Ui.card({ title: L(lang, "العمولة مقابل الإعلانات", "Commission against ad spend"), id: "ads-return", body: html`<p>${line}</p>
  ${ads.campaigns.length ? Ui.table({ head: [L(lang, "الحملة", "Campaign"), ...cols], body: ads.campaigns.map((c) => html`<tr data-campaign="${c.id}"><td class="primary"><a href="/app/campaigns/${c.id}">${c.name}</a></td><td class="num" data-label="${cols[0]}">${money(c.spend, lang)}</td><td class="num" data-label="${cols[1]}">${c.leads}</td><td class="num" data-label="${cols[2]}">${c.deals}</td><td class="num" data-label="${cols[3]}">${c.commission ? money(c.commission, lang) : dash}</td></tr>`) }) : ""}
  ${missing}<p>${Kit.button({ href: `/app/campaigns?${new URLSearchParams(ads.range)}`, label: ads.campaigns.length ? L(lang, "كل الحملات", "All campaigns") : L(lang, "ضيف حملة", "Add a campaign"), variant: "quiet", size: "sm" })}</p>` });
}

module.exports = { monthsCard, teamsCard, adsCard };
