// web/routes/winLoss.js — "Win and loss" (Release B, N7, managers: /app/winloss): leads won and lost in the last 30,
// 90 or 365 days, why they were lost, and win rate and top loss reason per broker and per source
// (services/winLoss.js).
"use strict";

const WinLoss = require("../../services/winLoss");
const ShowingReason = require("../../services/showingReason");
const W = require("../../domain/winLoss");
const Stages = require("../../domain/leadStages");
const { thisYear } = require("../../domain/assistantRouter");
const { html, isBlankFigure } = require("../html");
const Kit = require("../views/kit");
const UI = require("../views/ui");

const { L } = require("../../lib/copy");
const langOf = (req) => (req.session.broker.preferred_lang === "en" ? "en" : "ar");
const rate = (r) => (r === null ? "—" : `${r}%`);

function table(rows, head, name, lang) {
  if (!rows.length) return "";
  return UI.table({ head: [head, L(lang, "اتقفلت", "Won"), L(lang, "ما تمّتش", "Lost"), L(lang, "نسبة النجاح", "Win rate"), L(lang, "أكتر سبب لعدم إتمام الصفقة", "Top loss reason")], body: rows.map((g) => html`<tr data-group="${g.key}"><th scope="row">${name(g)}</th><td data-label="${L(lang, "اتقفلت", "Won")}">${g.won}</td><td data-label="${L(lang, "ما تمّتش", "Lost")}">${g.lost}</td><td data-label="${L(lang, "نسبة النجاح", "Win rate")}">${rate(g.rate)}</td><td data-label="${L(lang, "أكتر سبب لعدم إتمام الصفقة", "Top loss reason")}">${g.top ? W.label(g.top, lang) : "—"}</td></tr>`) });
}

function winLossPage(r, lang, { from, to, solo = false }) {
  return html`<div class="report-workspace">${Kit.pageHeading({ title: L(lang, "المكسب والخسارة", "Win and loss"), glyph: "trend" })}
${UI.dateFilter({ action: "/app/winloss", en: lang === "en", from, to, periods: [...WinLoss.PERIODS.map((p) => [`/app/winloss?days=${p}`, L(lang, `${p} يوم`, `${p} days`), p === r.days && !from && !to]), [`/app/winloss?from=${thisYear().from}&to=${thisYear().to}`, L(lang, "السنة دي", "This year"), from === thisYear().from && to === thisYear().to]] })}
${r.error ? Kit.notice({ tone: "bad", text: r.error === "range_too_large"
    ? L(lang, "اختار فترة ٥ سنين أو أقل.", "Choose a date range of 5 years or less.")
    : L(lang, "اختار تاريخ بداية ونهاية بالترتيب.", "Choose a valid start and end date in order.") }) : html`<div class="ui-kpis" aria-label="${L(lang, "ملخص النتائج", "Results summary")}">
  ${isBlankFigure(r.won) ? "" : html`<div data-kpi="won">${UI.kpi({ label: L(lang, "اتقفلت", "Won"), value: r.won })}</div>`}
  ${isBlankFigure(r.lost) ? "" : html`<div data-kpi="lost">${UI.kpi({ label: L(lang, "ما تمّتش", "Lost"), value: r.lost })}</div>`}
  ${isBlankFigure(rate(r.rate)) ? "" : html`<div data-kpi="rate">${UI.kpi({ label: L(lang, "نسبة النجاح", "Win rate"), value: rate(r.rate) })}</div>`}
</div>
${r.showings?.length ? UI.card({ title: L(lang, "رأي الليدز بعد المعاينة", "After showings"), id: "showings", body: UI.table({ head: [L(lang, "رأي الليد", "Client's view"), L(lang, "العدد", "Count")], body: r.showings.map((x) => html`<tr data-showing="${x.key}"><th scope="row">${L(lang, ...ShowingReason.REASONS[x.key])}</th><td data-label="${L(lang, "العدد", "Count")}">${x.n}</td></tr>`) }) }) : ""}
${UI.card({ title: L(lang, "ليه الليدز ضاعوا", "Why leads were lost"), id: "reasons", body: html`${r.reasons.length
    ? html`${UI.hbars(r.reasons.map((x) => ({ label: W.label(x.key, lang), value: x.pct, text: `${x.n} · ${x.pct}%` })), { title: L(lang, "أسباب عدم إتمام الصفقة", "Loss reasons"), name: "loss-reasons", heads: [L(lang, "السبب", "Reason"), L(lang, "العدد والنسبة", "Count and share")], max: 7, lang })}
      ${UI.table({ head: [L(lang, "السبب", "Reason"), L(lang, "العدد", "Count"), L(lang, "أمثلة", "Examples")], body: r.reasons.map((x) => html`<tr data-reason="${x.key}"><th scope="row">${W.label(x.key, lang)}</th><td data-label="${L(lang, "العدد", "Count")}">${x.n} (${x.pct}%)</td><td data-label="${L(lang, "أمثلة", "Examples")}" class="muted">${x.examples.map((ex) => (W.REASONS[ex] ? W.label(ex, lang) : ex === "budget" ? L(lang, "الميزانية", "Budget") : ex === "bought_elsewhere" ? L(lang, "اشترى من مكان تاني", "Bought elsewhere") : ex)).join(" · ") || "—"}</td></tr>`) })}`
    : html`<p class="muted">${r.won + r.lost === 0
      ? L(lang, "مفيش صفقات اتقفلت في الفترة دي. راجع الليدز وسجّل نتيجة المتابعة عشان التقرير يتحدّث.", "No leads were closed in this period. Review your leads and record follow-up outcomes to build this report.")
      : L(lang, "مفيش ليدز ضاعوا في الفترة دي. لما تعلّم ليد «ما تمّتش» وتكتب السبب بيظهر هنا.", "No lost leads in this period. When you mark a lead lost and give the reason, it shows here.")}
      <a href="/app/leads">${L(lang, "افتح الليدز", "Open leads")}</a></p>`}
      <p class="muted">${L(lang, "الأسباب بتتجمع من اختيار البوت ومن الكلام المكتوب (مثلاً «غالي» = السعر).", "Reasons are grouped from the bot's choices and from typed words (e.g. \"too expensive\" = Price).")}</p>` })}
${!solo && r.brokers.length ? UI.card({ title: L(lang, "لكل بروكر", "Per broker"), id: "by-broker", body: html`
  ${table(r.brokers, L(lang, "البروكر", "Broker"), (g) => g.name || L(lang, "من غير بروكر", "Unassigned"), lang)}
` }) : ""}
${r.sources.length ? UI.card({ title: L(lang, "لكل مصدر", "Per source"), id: "by-source", body: html`
  ${table(r.sources, L(lang, "المصدر", "Source"), (g) => (g.key === WinLoss.NONE ? L(lang, "من غير مصدر", "No source") : Stages.sourceLabel(g.key, lang)), lang)}
` }) : ""}</div>`}</div>`;
}

function register(web, { pool, page }) {
  web.get("/winloss", async (req, res) => {
    const lang = langOf(req);
    const from = String(req.query.from || "");
    const to = String(req.query.to || "");
    const r = await WinLoss.report(pool, req.session.broker, { days: req.query.days, from, to, strictDates: true });
    if (!r) return res.status(403).type("text/plain").send(L(lang, "للمديرين بس", "Managers only"));
    const solo = req.session.broker.workspace?.mode === "solo";
    return page(req, res, { title: L(lang, "المكسب والخسارة", "Win and loss"), body: winLossPage(r, lang, { from, to, solo }) }, r.error ? 422 : 200);
  });
}

module.exports = { register };
