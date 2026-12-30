// web/views/campaigns.js — The campaigns pages: analytics (filters, KPIs, spend-vs-leads chart, per-platform charts, ranked
// table), the new-campaign form and one campaign. Numbers only (no client names or phones). Same data as /api/v1/campaigns.
"use strict";

const Kit = require("./kit");

const { html, raw } = require("../html");
const Ui = require("./ui");
const { icon } = require("../icons");
const Charts = require("./charts");
const C = require("../../domain/campaigns");
const Stages = require("../../domain/leadStages");
const Commission = require("../../domain/commission");
const { L } = require("../../lib/copy");

const money = (n, lang) => (n === null || n === undefined ? "—" : Commission.money(n, lang));
const num = (n) => Number(n || 0).toLocaleString("en-US");
const plat = (p, lang) => Stages.sourceLabel(p, lang);
const chk = (on) => (on ? raw(" checked") : "");
const sel = (on) => (on ? raw(" selected") : "");

const VERDICT = {
  scale: ["كبّر", "Scale"], keep: ["كمّل", "Keep"], watch: ["راقب", "Watch"], stop: ["وقّف", "Stop"], new: ["لسه بدري", "Too early"]
};
const verdictChip = (v, lang) => html`<span class="ui-verdict ${v}" data-verdict="${v}">${L(lang, ...VERDICT[v])}</span>`;

/** "+12%" against the previous period, "" when there is nothing to compare. `goodWhen` is "up" or "down" (neutral when empty). */
function delta(cur, prev, goodWhen) {
  if (!prev || cur === null || cur === undefined || prev === null || prev === undefined) return { text: "", tone: "" };
  const pct = Math.round(((cur - prev) / prev) * 100);
  if (!pct) return { text: "0%", tone: "" };
  const up = pct > 0;
  return { text: `${up ? "+" : ""}${pct}%`, tone: !goodWhen ? "" : (goodWhen === "up") === up ? "good" : "bad" };
}

/** One plain sentence per insight code (no AI). */
function insightText(i, lang) {
  if (i.kind === "no_leads") return L(lang, `«${i.name}» صرفت ${money(i.spend, lang)} ومجابتش ولا ليد.`, `"${i.name}" spent ${money(i.spend, lang)} and brought no leads.`);
  if (i.kind === "platform_gap") return L(lang, `الليد من ${plat(i.dear, lang)} بيكلّف ${i.ratio} ضعف الليد من ${plat(i.cheap, lang)}.`, `A lead from ${plat(i.dear, lang)} costs ${i.ratio}× a lead from ${plat(i.cheap, lang)}.`);
  if (i.kind === "spend_vs_leads") return L(lang, `${i.spendShare}% من الميزانية راحت على ${plat(i.platform, lang)} وجابت ${i.leadShare}% من الليدز بس.`, `${i.spendShare}% of the budget went to ${plat(i.platform, lang)}, which brought only ${i.leadShare}% of the leads.`);
  return L(lang, `${i.share}% من الليدز مش مربوطة بحملة، فالأرقام ناقصة.`, `${i.share}% of the leads are not linked to a campaign, so the numbers are incomplete.`);
}

/** The query string that keeps the filters (period and picks). */
function qs(f, extra = {}) {
  const p = new URLSearchParams();
  const v = { from: f.range.from, to: f.range.to, ...extra };
  p.set("from", v.from); p.set("to", v.to);
  for (const x of f.filters.platforms) p.append("platform", x);
  for (const x of f.filters.campaignIds) p.append("campaign", x);
  return p.toString();
}

function filterBar(r, lang, all) {
  const f = r.filters;
  const day = (n) => C.ymdOf(C.dayNum(r.range.to) - n + 1);
  const t = r.range.to;
  const presets = [[7, L(lang, "7 أيام", "7 days")], [30, L(lang, "30 يوم", "30 days")], [90, L(lang, "90 يوم", "90 days")]].map(([n, text]) => {
    const from = day(n);
    return [`/app/campaigns?${qs(r, { from, to: t })}`, text, r.range.from === from];
  });
  const month = `${t.slice(0, 7)}-01`;
  presets.push([`/app/campaigns?${qs(r, { from: month, to: t })}`, L(lang, "الشهر ده", "This month"), r.range.from === month]);
  const picked = f.platforms.length + f.campaignIds.length;
  return Ui.dateFilter({ action: "/app/campaigns", en: lang === "en", from: r.range.from, to: r.range.to, periods: presets, data: { "campaign-filter": "" },
    more: html`<details class="ui-range"${picked ? raw(" open") : ""}><summary>${icon("funnel", 16)} ${L(lang, "المنصة والحملات", "Platform and campaigns")}${picked ? ` (${picked})` : ""}</summary>
  <div class="ui-filter">
  <fieldset class="ui-checks"><legend>${L(lang, "المنصة", "Platform")}</legend>${r.platforms.map((p) => html`<label class="ui-check"><input type="checkbox" name="platform" value="${p}"${chk(f.platforms.includes(p))}><span>${plat(p, lang)}</span></label>`)}</fieldset>
  ${all.length ? html`<details class="ui-field"${f.campaignIds.length ? raw(" open") : ""}><summary>${L(lang, "حملات معيّنة", "Specific campaigns")}${f.campaignIds.length ? ` (${f.campaignIds.length})` : ""}</summary><fieldset class="ui-checks">${all.map((c) => html`<label class="ui-check"><input type="checkbox" name="campaign" value="${c.id}"${chk(f.campaignIds.includes(c.id))}><span>${c.name}</span></label>`)}</fieldset></details>` : ""}
  ${Kit.button({ type: "submit", label: L(lang, "اعرض", "Apply") })}
  </div></details>` });
}

function kpis(r, lang) {
  const t = r.totals, p = r.previous.totals;
  const d = (cur, prev, good) => delta(cur, prev, good);
  const one = (label, value, dl) => Ui.kpi({ label, value, delta: dl.text, tone: dl.tone });
  return html`<div class="ui-kpis ui-kpis-wrap" data-kpis>
  ${one(L(lang, "المصروف", "Spend"), money(t.spend, lang), d(t.spend, p.spend))}
  ${one(L(lang, "ليدز", "Leads"), num(t.leads), d(t.leads, p.leads, "up"))}
  ${one(L(lang, "تكلفة الليد", "Cost per lead"), money(t.perLead, lang), d(t.perLead, p.perLead, "down"))}
  ${one(L(lang, "معاينات", "Showings"), num(t.showings), d(t.showings, p.showings, "up"))}
  ${one(L(lang, "تكلفة المعاينة", "Cost per showing"), money(t.perShowing, lang), d(t.perShowing, p.perShowing, "down"))}
  ${one(L(lang, "صفقات", "Deals"), num(t.deals), d(t.deals, p.deals, "up"))}
  ${one(L(lang, "تكلفة الصفقة", "Cost per deal"), money(t.perDeal, lang), d(t.perDeal, p.perDeal, "down"))}
</div>`;
}

function charts(r, lang) {
  const bucket = (k) => (/^\d{4}-\d\d$/.test(k) ? k : k.slice(5));
  const time = Charts.combo(r.series.map((b) => ({ label: bucket(b.key), leads: b.leads, spend: b.spend })), {
    barKey: "leads", lineKey: "spend", names: { bar: L(lang, "ليدز", "Leads"), line: L(lang, "المصروف", "Spend") }, fmtLine: (n) => money(n, lang),
    title: L(lang, "المصروف والليدز", "Spend and leads"), name: "campaign-time", heads: [L(lang, "الفترة", "Period")], lang
  });
  const parts = (key) => r.byPlatform.map((p, i) => ({ label: plat(p.platform, lang), value: p[key], cls: i < 4 ? `s${i + 1}` : "so" }));
  const heads = [L(lang, "المنصة", "Platform"), L(lang, "القيمة", "Value")];
  const spendMix = Charts.segbar(parts("spend"), { title: L(lang, "فلوسك راحت فين", "Where the money went"), name: "platform-spend", heads, lang });
  const leadMix = Charts.segbar(parts("leads"), { title: L(lang, "الليدز جت منين", "Where the leads came from"), name: "platform-leads", heads, lang });
  const perLead = Ui.hbars(r.byPlatform.filter((p) => p.perLead).sort((a, b) => a.perLead - b.perLead).map((p) => ({ label: plat(p.platform, lang), value: p.perLead, text: money(p.perLead, lang) })), {
    title: L(lang, "تكلفة الليد لكل منصة", "Cost per lead by platform"), name: "platform-cpl", heads: [L(lang, "المنصة", "Platform"), L(lang, "التكلفة", "Cost")], lang
  });
  const platformSummary = !spendMix && !leadMix && !perLead && r.byPlatform.length
    ? Ui.table({
      head: [heads[0], L(lang, "المصروف", "Spend"), L(lang, "ليدز", "Leads"), L(lang, "صفقات", "Deals")],
      body: r.byPlatform.map(p => html`<tr><td class="primary">${plat(p.platform, lang)}</td><td data-label="${L(lang, "المصروف", "Spend")}">${money(p.spend, lang)}</td><td data-label="${L(lang, "ليدز", "Leads")}">${p.leads}</td><td data-label="${L(lang, "صفقات", "Deals")}">${p.deals}</td></tr>`)
    }) : "";
  return html`
${time ? Ui.card({ title: L(lang, "المصروف والليدز مع الوقت", "Spend and leads over time"), id: "chart-time", body: time }) : ""}
${spendMix || leadMix || perLead || platformSummary ? Ui.card({
    title: L(lang, "حسب المنصة", "By platform"), id: "chart-platform",
    body: platformSummary || html`<div class="ui-chart-grid">${spendMix ? html`<div class="ui-chart-cell"><p class="ui-chart-title">${L(lang, "فلوسك راحت فين", "Where the money went")}</p>${spendMix}</div>` : ""}${leadMix ? html`<div class="ui-chart-cell"><p class="ui-chart-title">${L(lang, "الليدز جت منين", "Where the leads came from")}</p>${leadMix}</div>` : ""}</div>${perLead ? html`<p class="ui-chart-title">${L(lang, "تكلفة الليد (الأرخص فوق)", "Cost per lead (cheapest first)")}</p>${perLead}` : ""}`
  }) : ""}`;
}

function campaignTable(r, lang) {
  const T = (ar, en) => L(lang, ar, en);
  const rows = r.campaigns;
  const maxSpend = rows.reduce((max, c) => Math.max(max, c.spend), 0);
  if (!rows.length) return html`<div class="ui-empty"><p>${T("لسه مفيش حملات في الفترة دي. ضيف حملة من فوق.", "No campaigns in this period yet. Add one above.")}</p></div>`;
  return Ui.table({
    head: [T("الحملة", "Campaign"), T("المنصة", "Platform"), T("المصروف", "Spend"), T("ليدز", "Leads"), T("تكلفة الليد", "Cost per lead"), T("معاينات", "Showings"), T("تكلفة المعاينة", "Cost per showing"), T("صفقات", "Deals"), T("تكلفة الصفقة", "Cost per deal"), T("عمولة الشركة", "Agency commission"), T("الحكم", "Verdict")],
    body: html`${rows.map((c) => html`<tr data-campaign="${c.id}"><td class="primary"><a href="/app/campaigns/${c.id}">${c.name}</a></td><td data-label="${T("المنصة", "Platform")}"><span class="ui-platform">${plat(c.platform, lang)}</span></td><td class="num" data-label="${T("المصروف", "Spend")}">${Ui.amountBar(money(c.spend, lang), c.spend, maxSpend)}</td><td class="num" data-label="${T("ليدز", "Leads")}">${c.leads}</td><td class="num" data-label="${T("تكلفة الليد", "Cost per lead")}">${money(c.perLead, lang)}</td><td class="num" data-label="${T("معاينات", "Showings")}">${c.showings}</td><td class="num" data-label="${T("تكلفة المعاينة", "Cost per showing")}">${money(c.perShowing, lang)}</td><td class="num" data-label="${T("صفقات", "Deals")}">${c.deals}</td><td class="num" data-label="${T("تكلفة الصفقة", "Cost per deal")}">${money(c.perDeal, lang)}</td><td class="num" data-label="${T("عمولة الشركة", "Agency commission")}">${money(c.commission, lang)}</td><td data-label="${T("الحكم", "Verdict")}">${verdictChip(c.verdict, lang)}</td></tr>`)}`,
    foot: html`<tr data-total><th class="primary" scope="row">${T("الإجمالي", "Total")}</th><td></td><td class="num" data-label="${T("المصروف", "Spend")}">${money(r.totals.spend, lang)}</td><td class="num" data-label="${T("ليدز", "Leads")}">${r.totals.leads}</td><td class="num" data-label="${T("تكلفة الليد", "Cost per lead")}">${money(r.totals.perLead, lang)}</td><td class="num" data-label="${T("معاينات", "Showings")}">${r.totals.showings}</td><td class="num" data-label="${T("تكلفة المعاينة", "Cost per showing")}">${money(r.totals.perShowing, lang)}</td><td class="num" data-label="${T("صفقات", "Deals")}">${r.totals.deals}</td><td class="num" data-label="${T("تكلفة الصفقة", "Cost per deal")}">${money(r.totals.perDeal, lang)}</td><td class="num" data-label="${T("عمولة الشركة", "Agency commission")}">${money(r.totals.commission, lang)}</td><td></td></tr>`
  });
}

/** The form for a new campaign (v = values to refill) or, with `action`, an edit. */
function campaignForm({ lang, v = {}, action = "/app/campaigns", submit, error = null }) {
  const T = (ar, en) => L(lang, ar, en);
  return html`<form method="post" action="${action}" class="ui-filter" data-campaign-form>
  ${error ? Kit.notice({ tone: "bad", text: error }) : ""}
  ${Ui.field(T("اسم الحملة", "Campaign name"), html`<input name="name" value="${v.name || ""}" maxlength="80" required>`)}
  ${Ui.field(T("المنصة", "Platform"), html`<select name="platform">${C.PLATFORMS.map((p) => html`<option value="${p}"${sel(v.platform === p)}>${plat(p, lang)}</option>`)}</select>`)}
  ${Ui.field(T("من", "From"), html`<input type="date" name="start_date" value="${v.start_date || ""}" required>`)}
  ${Ui.field(T("لحد", "Until"), html`<input type="date" name="end_date" value="${v.end_date || ""}" required>`)}
  ${Ui.field(T("التكلفة الكلية (ج.م)", "Total cost (EGP)"), html`<input name="cost" inputmode="numeric" dir="ltr" value="${v.cost ?? ""}" required>`)}
  ${Ui.field(T("ملاحظة (اختياري)", "Note (optional)"), html`<input name="note" value="${v.note || ""}" maxlength="300">`)}
  ${Kit.button({ type: "submit", label: submit })}
</form>`;
}

const ERRORS = {
  name: ["اكتب اسم الحملة (لحد 80 حرف).", "Type a campaign name (up to 80 characters)."],
  platform: ["اختار المنصة.", "Pick a platform."],
  start_date: ["تاريخ البداية مش مظبوط.", "The start date is not valid."],
  end_date: ["تاريخ النهاية لازم يبقى بعد البداية.", "The end date must be on or after the start date."],
  cost: ["اكتب التكلفة أرقام بس (جنيه).", "Type the cost in digits (EGP)."],
  note: ["الملاحظة طويلة (300 حرف).", "The note is too long (300 characters)."],
  too_many: ["وصلت لأقصى عدد حملات.", "You reached the maximum number of campaigns."]
};
const errorText = (code, lang) => (ERRORS[code] ? L(lang, ...ERRORS[code]) : L(lang, "حصل خطأ.", "Something went wrong."));

function analyticsPage({ r, all, lang, notice = null, form = "" }) {
  const T = (ar, en) => L(lang, ar, en);
  const empty = !r.campaigns.length && !r.totals.leads && !r.totals.showings;
  return html`${Kit.pageHeading({ title: T("الحملات", "Campaigns") })}
${notice || ""}
<section class="ui-card" id="new-campaign"><details${form.error ? raw(" open") : ""}><summary><strong>＋ ${T("حملة جديدة", "New campaign")}</strong></summary>${form.html}</details></section>
${r.insights.length ? html`<section class="ui-card" id="insights"><div class="ui-card-head"><h2>${T("اللي تلاحظه", "Worth a look")}</h2></div><ul class="ui-insights">${r.insights.map((i) => html`<li data-insight="${i.kind}">${insightText(i, lang)}</li>`)}</ul></section>` : ""}
${filterBar(r, lang, all)}
${kpis(r, lang)}
${empty ? html`<div class="ui-empty"><p>${T("ضيف أول حملة وهتظهر هنا الأرقام والرسوم.", "Add your first campaign and the numbers and charts appear here.")}</p></div>` : charts(r, lang)}
${Ui.card({ title: T("الحملات", "Campaigns"), id: "campaigns", sub: [r.noCampaign.leads ? T(`${r.noCampaign.leads} ليد من غير حملة (${r.noCampaignShare}%)`, `${r.noCampaign.leads} leads with no campaign (${r.noCampaignShare}%)`) : "", r.noCampaign.showings ? T(`${r.noCampaign.showings} معاينة من غير حملة`, `${r.noCampaign.showings} showings with no campaign`) : ""].filter(Boolean).join(" · "), body: campaignTable(r, lang) })}
<p class="ui-muted">${T("المصروف بيتقسم بالتساوي على أيام الحملة، وبيتحسب من الأيام اللي في الفترة بس. الليدز بتتحسب بتاريخ وصولها، والمعاينات لما الليد ييجي ويتسجل إنها تمت، والصفقات لما تتحسب (المشروعات لما العقد يتمضي، والريسيل والإيجار لما تتحصّل كلها).", "Spend is spread evenly over the campaign's days and only the days inside the period count. Leads count by arrival date; showings when the client came and it was recorded; deals when counted (new-project deals when signed, resale and rent when fully collected).")} <a href="/app/sources">${T("تفاصيل المصادر", "Source details")}</a></p>`;
}

function detailPage({ d, lang, notice = null, form = null }) {
  const T = (ar, en) => L(lang, ar, en);
  const c = d.campaign;
  const stage = (s) => Stages.stageLabel(s, lang);
  const ref = (n) => `L-${String(n).padStart(4, "0")}`;
  return html`${Kit.pageHeading({ title: c.name })}
<p>${Kit.button({ href: "/app/campaigns", variant: "quiet", label: `‹ ${T("كل الحملات", "All campaigns")}` })}</p>
${notice || ""}
<div class="ui-kpis ui-kpis-wrap" data-kpis>${Ui.kpi({ label: T("المصروف", "Spend"), value: money(c.spend, lang) })}${Ui.kpi({ label: T("ليدز", "Leads"), value: num(c.leads) })}${Ui.kpi({ label: T("تكلفة الليد", "Cost per lead"), value: money(c.perLead, lang) })}${Ui.kpi({ label: T("معاينات", "Showings"), value: num(c.showings) })}${Ui.kpi({ label: T("تكلفة المعاينة", "Cost per showing"), value: money(c.perShowing, lang) })}${Ui.kpi({ label: T("صفقات", "Deals"), value: num(c.deals) })}${Ui.kpi({ label: T("تكلفة الصفقة", "Cost per deal"), value: money(c.perDeal, lang) })}</div><p>${verdictChip(c.verdict, lang)}</p>
${Ui.card({ title: T("تعديل الحملة", "Edit the campaign"), body: form })}
${Ui.card({
    title: T("آخر الليدز", "Latest leads"), id: "campaign-leads",
    body: d.leads.length
      ? Ui.table({ head: [T("الليد", "Lead"), T("المرحلة", "Stage"), T("التاريخ", "Day")], body: html`${d.leads.map((l) => html`<tr data-lead="${ref(l.ref)}"><td class="primary"><a href="/app/leads/${ref(l.ref)}" dir="ltr">${ref(l.ref)}</a></td><td data-label="${T("المرحلة", "Stage")}">${stage(l.stage)}</td><td data-label="${T("التاريخ", "Day")}" dir="ltr">${l.day}</td></tr>`)}` })
      : html`<div class="ui-empty"><p>${T("لسه مفيش ليدز مربوطة بالحملة دي.", "No leads linked to this campaign yet.")}</p></div>`
  })}
<form method="post" action="/app/campaigns/${c.id}/delete" data-confirm="${T("تمسح الحملة؟ الليدز هتفضل من غير حملة.", "Delete this campaign? Its leads stay, with no campaign.")}">${Kit.button({ type: "submit", variant: "quiet", danger: true, label: T("امسح الحملة", "Delete the campaign") })}</form>`;
}

module.exports = { analyticsPage, detailPage, campaignForm, errorText, delta, insightText };
