// web/routes/insights.js — "Prices per m²" (phase 2 step 8, every broker: /app/insights): per compound or district,
// sale and rent apart, from the agency's own active units, shown only with at least 5 units (services/priceInsights.js).
"use strict";

const Kit = require("../views/kit");

const Insights = require("../../services/priceInsights");
const { html } = require("../html");
const { icon } = require("../icons");
const Ui = require("../views/ui");

const { L } = require("../../lib/copy");
const langOf = (req) => (req.session.broker.preferred_lang === "en" ? "en" : "ar");
const num = (n) => Number(n).toLocaleString("en-US");

function table(rows, lang, kind) {
  const list = rows.filter((r) => r.listing_type === kind);
  const title = kind === "sale" ? L(lang, "بيع (ج.م للمتر)", "Sale (EGP per m²)") : L(lang, "إيجار (ج.م للمتر في الشهر)", "Rent (EGP per m² a month)");
  const T = (ar, en) => L(lang, ar, en);
  return html`<section class="ui-card ui-usage" data-kind="${kind}"><div class="ui-card-head"><h2>${icon(kind === "sale" ? "tag" : "key", 18)} ${title}</h2></div>
  ${list.length
    ? html`${Ui.hbars(list.slice(0, 8).map((r) => ({ label: r.place, value: Number(r.median), text: num(r.median) })), { title, name: `median-${kind}`, heads: [T("المكان", "Place"), T("المتوسط", "Median")], lang })}
    ${Ui.table({
      head: [T("المكان", "Place"), T("وحدات", "Units"), T("متوسط السعر", "Median"), T("من", "From"), T("لحد", "To")],
      body: html`${list.map((r) => html`<tr data-place="${r.place}"><td class="primary">${r.place}</td><td class="num" data-label="${T("وحدات", "Units")}">${r.units}</td><td class="num" data-label="${T("متوسط السعر", "Median")}"><strong>${num(r.median)}</strong></td><td class="num" data-label="${T("من", "From")}">${num(r.low)}</td><td class="num" data-label="${T("لحد", "To")}">${num(r.high)}</td></tr>`)}`
    })}`
    : html`<div class="ui-empty" data-empty><p>${T(`مفيش مكان فيه ${Insights.MIN_UNITS} وحدات أو أكتر لسه.`, `No place has ${Insights.MIN_UNITS} or more units yet.`)}</p><p class="ui-muted">${T("سعر المتر بيظهر لما يبقى في نفس الكمبوند أو المنطقة وحدات كفاية للمقارنة. ضيف وحدات وهتظهر هنا لوحدها.", "The price per metre shows once a compound or area has enough units to compare. Add units and it appears on its own.")}</p>${Kit.button({ href: "/app/units/new", label: T("ضيف وحدة", "Add a unit") })}</div>`}
</section>`;
}

function register(web, { pool, page }) {
  web.get("/insights", async (req, res) => {
    const lang = langOf(req);
    const rows = await Insights.byPlace(pool, req.session.broker.agency_id);
    return page(req, res, {
      title: L(lang, "أسعار المتر", "Prices per m²"),
      nav: "units",
      body: html`<div class="price-workspace"><header class="workspace-list-header row between"><h1>${icon("chart", 22)} ${L(lang, "أسعار المتر", "Prices per m²")}</h1>
<a class="ui-btn quiet" href="/app/units">${icon("units", 16)} ${L(lang, "الوحدات", "Units")}</a></header>
<div class="ui-kpis ui-kpis-wrap">${Ui.kpi({ label: L(lang, "أماكن للبيع", "Places for sale"), value: rows.filter((r) => r.listing_type === "sale").length })}${Ui.kpi({ label: L(lang, "أماكن للإيجار", "Places for rent"), value: rows.filter((r) => r.listing_type === "rent").length })}</div>
<p class="ui-muted">${L(lang, `من الوحدات المتاحة عندك بس، لكل كمبوند أو منطقة فيها ${Insights.MIN_UNITS} وحدات أو أكتر. المتوسط = نص الوحدات أغلى ونصها أرخص، فوحدة سعرها غريب مبتبوظش الرقم.`, `From your own available units only, for each compound or area with ${Insights.MIN_UNITS} or more units. Median = half the units cost more and half less, so one odd price doesn't skew it.`)}</p>
${table(rows, lang, "sale")}
${table(rows, lang, "rent")}</div>`
    });
  });
}

module.exports = { register };
