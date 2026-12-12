// web/routes/winLoss.js — "Win and loss" (Release B, N7, managers: /app/winloss): leads won and lost in the last 30,
// 90 or 365 days, why they were lost, and win rate and top loss reason per broker and per source
// (services/winLoss.js).
"use strict";

const WinLoss = require("../../services/winLoss");
const W = require("../../domain/winLoss");
const Stages = require("../../domain/leadStages");
const { thisYear } = require("../../domain/assistantRouter");
const { html, isBlankFigure } = require("../html");
const UI = require("../views/ui");

const { L } = require("../../lib/copy");
const langOf = (req) => (req.session.broker.preferred_lang === "en" ? "en" : "ar");
const rate = (r) => (r === null ? "—" : `${r}%`);

function table(rows, head, name, lang) {
  if (!rows.length) return html`<p class="muted">${L(lang, "مفيش.", "None.")}</p>`;
  return html`<div class="scroll"><table><thead><tr><th>${head}</th><th>${L(lang, "اتقفلت", "Won")}</th><th>${L(lang, "ما تمّتش", "Lost")}</th><th>${L(lang, "نسبة النجاح", "Win rate")}</th><th>${L(lang, "أكتر سبب لعدم إتمام الصفقة", "Top loss reason")}</th></tr></thead>
  <tbody>${rows.map((g) => html`<tr data-group="${g.key}"><td>${name(g)}</td><td>${g.won}</td><td>${g.lost}</td><td>${rate(g.rate)}</td><td>${g.top ? W.label(g.top, lang) : "—"}</td></tr>`)}</tbody></table></div>`;
}

function winLossPage(r, lang, { from, to }) {
  return html`<h1>📉 ${L(lang, "المكسب والخسارة", "Win and loss")}</h1>
${UI.periods(L(lang, "الفترة", "Period"), [...WinLoss.PERIODS.map((p) => [`/app/winloss?days=${p}`, L(lang, `${p} يوم`, `${p} days`), p === r.days && !from && !to]), [`/app/winloss?from=${thisYear().from}&to=${thisYear().to}`, L(lang, "السنة دي", "This year"), from === thisYear().from && to === thisYear().to]])}
${UI.filterBar({ action: "/app/winloss", submit: L(lang, "اعرض الفترة", "Apply date range"), fields: [
  UI.field(L(lang, "من تاريخ", "From date"), html`<input type="date" name="from" value="${from}" required>`),
  UI.field(L(lang, "لحد تاريخ", "To date"), html`<input type="date" name="to" value="${to}" required>`)
] })}
${r.error ? html`<p class="card notice bad" role="alert">${r.error === "range_too_large"
    ? L(lang, "اختار فترة ٥ سنين أو أقل.", "Choose a date range of 5 years or less.")
    : L(lang, "اختار تاريخ بداية ونهاية بالترتيب.", "Choose a valid start and end date in order.")}</p>` : html`<div class="grid">
  ${isBlankFigure(r.won) ? "" : html`<div class="card tile" data-kpi="won"><div class="muted">${L(lang, "اتقفلت", "Won")}</div><strong>${r.won}</strong></div>`}
  ${isBlankFigure(r.lost) ? "" : html`<div class="card tile" data-kpi="lost"><div class="muted">${L(lang, "ما تمّتش", "Lost")}</div><strong>${r.lost}</strong></div>`}
  ${isBlankFigure(rate(r.rate)) ? "" : html`<div class="card tile" data-kpi="rate"><div class="muted">${L(lang, "نسبة النجاح", "Win rate")}</div><strong>${rate(r.rate)}</strong></div>`}
</div>
<section class="card" id="reasons"><h2>${L(lang, "ليه الليدز ضاعوا", "Why leads were lost")}</h2>
  ${r.reasons.length
    ? html`<table><tbody>${r.reasons.map((x) => html`<tr data-reason="${x.key}"><td>${W.label(x.key, lang)}</td><td>${x.n}</td><td><progress max="100" value="${x.pct}"></progress> ${x.pct}%</td><td class="muted">${x.examples.join(" · ")}</td></tr>`)}</tbody></table>`
    : html`<p class="muted">${L(lang, "مفيش ليدز ضاعوا في الفترة دي. لما تعلّم ليد «ما تمّتش» وتكتب السبب بيظهر هنا.", "No lost leads in this period. When you mark a lead lost and give the reason, it shows here.")} <a href="/app/leads">${L(lang, "الليدز", "Leads")}</a></p>`}
  <p class="muted">${L(lang, "الأسباب بتتجمع من اختيار البوت ومن الكلام المكتوب (مثلاً «غالي» = السعر).", "Reasons are grouped from the bot's choices and from typed words (e.g. \"too expensive\" = Price).")}</p>
</section>
<section class="card" id="by-broker"><h2>${L(lang, "لكل بروكر", "Per broker")}</h2>
  ${table(r.brokers, L(lang, "البروكر", "Broker"), (g) => g.name || L(lang, "من غير بروكر", "Unassigned"), lang)}
</section>
<section class="card" id="by-source"><h2>${L(lang, "لكل مصدر", "Per source")}</h2>
  ${table(r.sources, L(lang, "المصدر", "Source"), (g) => (g.key === WinLoss.NONE ? L(lang, "من غير مصدر", "No source") : Stages.sourceLabel(g.key, lang)), lang)}
</section>`}`;
}

function register(web, { pool, page }) {
  web.get("/winloss", async (req, res) => {
    const lang = langOf(req);
    const from = String(req.query.from || "");
    const to = String(req.query.to || "");
    const r = await WinLoss.report(pool, req.session.broker, { days: req.query.days, from, to, strictDates: true });
    if (!r) return res.status(403).type("text/plain").send(L(lang, "للمديرين بس", "Managers only"));
    return page(req, res, { title: L(lang, "المكسب والخسارة", "Win and loss"), body: winLossPage(r, lang, { from, to }) }, r.error ? 422 : 200);
  });
}

module.exports = { register };
