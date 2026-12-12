// web/routes/commissions.js — The commissions tab on the web. Two lists: Resale (the commission on each deal, from the
// deals' own money) and Developers (the developer commission tracker, Release A, C8). Both can be narrowed to a period
// (month, week or all, Cairo calendar), and managers can narrow them to one broker or to a team. Paged 20 at a time.
// Managers: every commission by state (overdue first), one commission's moves (claimable, claim with invoice number and
// link, payments, client registration, expected amount, cancel), a statement per developer (also as Excel), and each
// project's commission terms (termsSection on the project page). Brokers: their own share and the state, read only.
"use strict";

const Stages = require("../../domain/leadStages");
const Commissions = require("../../services/commissions");
const Deals = require("../../services/deals");
const C = require("../../domain/commissionTracker");
const Commission = require("../../domain/commission");
const P = require("../../domain/commissionPeriod");
const { isManager, isTeamLead } = require("../../lib/authz");
const { isId, teamIds } = require("../../lib/dealScope");
const { html, isBlankFigure } = require("../html");
const Ui = require("../views/ui");

const PAGE = 20;
const { L } = require("../../lib/copy");
const langOf = (req) => (req.session.broker.preferred_lang === "en" ? "en" : "ar");
const money = (n, lang) => (n === null || n === undefined ? "—" : Commission.money(Number(n), lang));
const day = (d) => (d ? C.isoDay(d) : "—");
const dealLabel = (ref) => `D-${String(ref).padStart(4, "0")}`;

/** A query string from the filters that have a value; the first page is left out. */
const qs = (o) => {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(o)) if (v !== null && v !== undefined && v !== "" && !(k === "page" && Number(v) === 0)) p.set(k, String(v));
  const s = p.toString();
  return s ? `?${s}` : "";
};

/**
 * What the filters can pick: a manager gets every broker and every team; a team lead gets their own team's brokers;
 * anyone else gets no filters.
 */
async function commissionPeople(db, actor) {
  if (isManager(actor)) {
    const brokers = (await db.query("SELECT id, name FROM brokers WHERE agency_id = $1 AND is_active ORDER BY name", [actor.agency_id])).rows;
    const teams = (
      await db.query(
        `SELECT id, name FROM brokers WHERE agency_id = $1 AND is_active
           AND (role = 'team_lead' OR id IN (SELECT team_lead_id FROM brokers WHERE agency_id = $1 AND team_lead_id IS NOT NULL))
         ORDER BY name`,
        [actor.agency_id]
      )
    ).rows;
    return { brokers, teams };
  }
  if (isTeamLead(actor)) {
    const team = await teamIds(db, actor.agency_id, actor.id);
    const brokers = (await db.query("SELECT id, name FROM brokers WHERE id = ANY($1::uuid[]) ORDER BY name", [team])).rows;
    return { brokers, teams: [] };
  }
  return { brokers: [], teams: [] };
}

const ERRORS = {
  invoice_no: ["اكتب رقم الفاتورة.", "Enter the invoice number."],
  invoice_url: ["رابط الفاتورة لازم يبدأ بـ https://", "The invoice link must start with https://"],
  amount: ["المبلغ غلط.", "The amount is wrong."],
  registered_on: ["اكتب تاريخ التسجيل.", "Enter the registration date."],
  pct: ["النسبة من 0 لـ 20%.", "The rate is 0 to 20%."],
  tiers: ["الشرايح: عدد وحدات (1 أو أكتر) ونسبة لكل شريحة، لحد 5 شرايح، ومع النسبة بس.", "Tiers: a unit count (1 or more) and a rate each, up to 5, with a rate only."],
  claim_paid_pct: ["اكتب نسبة المدفوع اللي بعدها تتطالب.", "Enter the % paid that makes it claimable."],
  payment_days: ["أيام الدفع من 0 لـ 365.", "Payment days are 0 to 365."],
  registration_days: ["مدة التسجيل من 1 لـ 365 يوم.", "Registration lasts 1 to 365 days."],
  over_expected: ["المبلغ أكبر من العمولة المتوقعة. لو صح علّم «أأكد المبلغ الأكبر» وسجل تاني.", "That is more than the expected commission. If it is right, tick \"I confirm the bigger amount\" and save again."],
  reason: ["اكتب السبب.", "Enter the reason."],
  state: ["الخطوة دي مش متاحة في الحالة دي.", "That step isn't available in this state."],
  conflict: ["حد عدّل العمولة دي قبلك؛ افتحها تاني.", "Someone changed this commission first; open it again."]
};
const errText = (out, lang) => (ERRORS[out.field] || ERRORS[out.error] || ["مش مسموح.", "Not allowed."])[lang === "en" ? 1 : 0];

const TONE = { expected: "info", claimable: "warn", claimed: "info", partly_paid: "warn", paid: "ok", cancelled: "" };
function badge(c, lang) {
  const late = c.overdue_days > 0 ? html` <span class="ui-pill bad" data-overdue="${c.overdue_days}">⏰ ${L(lang, `متأخرة ${c.overdue_days} يوم`, `${c.overdue_days} days late`)}</span>` : "";
  return html`<span class="ui-dot ${TONE[c.status] ?? ""}" data-commission-status="${c.status}">${Commissions.statusWord(c.status, lang)}</span>${late}`;
}
const dash = html`<span class="ui-muted">—</span>`;
const tdMoney = (n, lang) => (n === null || n === undefined ? dash : money(n, lang));

/** The project page's commission terms card (managers). */
function termsSection(lang, projectId, terms, notice = "") {
  const t = terms || {};
  const tiers = [...(t.tiers || []), {}, {}].slice(0, Math.max(2, (t.tiers || []).length + 1));
  const opt = (v, label, cur) => html`<option value="${v}"${v === cur ? " selected" : ""}>${label}</option>`;
  return html`<section class="card stack" id="commission-terms">
  <h2>💸 ${L(lang, "شروط عمولة المطور", "Developer commission terms")}</h2>
  ${notice}
  <form method="post" action="/app/catalogue/projects/${projectId}/commission-terms" class="stack">
    <div class="row">
      <label>${L(lang, "النوع", "Type")} <select name="mode">${opt("pct", L(lang, "نسبة من السعر", "% of the price"), t.mode || "pct")}${opt("amount", L(lang, "مبلغ ثابت", "Fixed amount"), t.mode)}</select></label>
      <label>${L(lang, "النسبة %", "Rate %")} <input name="pct" inputmode="decimal" dir="ltr" size="5" value="${t.pct ?? ""}"></label>
      <label>${L(lang, "المبلغ", "Amount")} <input name="amount" inputmode="numeric" dir="ltr" size="10" value="${t.amount ?? ""}"></label>
    </div>
    <fieldset class="row"><legend>${L(lang, "شرايح السنة (من عدد وحدات ← نسبة)", "Yearly tiers (from units sold → rate)")}</legend>
      ${tiers.map((x) => html`<span class="row"><input name="tier_min" inputmode="numeric" dir="ltr" size="3" aria-label="${L(lang, "وحدات", "units")}" placeholder="${L(lang, "وحدات", "units")}" value="${x.min_units ?? ""}"> ${L(lang, "←", "→")} <input name="tier_pct" inputmode="decimal" dir="ltr" size="4" placeholder="%" value="${x.pct ?? ""}"></span>`)}
    </fieldset>
    <div class="row">
      <label>${L(lang, "تتطالب بعد", "Claimable after")} <select name="claim_trigger">${opt("contract", L(lang, "العقد", "the contract"), t.claim_trigger || "contract")}${opt("down_payment", L(lang, "دفع المقدم", "the down payment"), t.claim_trigger)}${opt("paid_pct", L(lang, "دفع نسبة من السعر", "a % of the price paid"), t.claim_trigger)}</select></label>
      <label>${L(lang, "نسبة المدفوع %", "% paid")} <input name="claim_paid_pct" inputmode="decimal" dir="ltr" size="4" value="${t.claim_paid_pct ?? ""}"></label>
      <label>${L(lang, "المطور بيدفع خلال (يوم)", "Developer pays within (days)")} <input name="payment_days" inputmode="numeric" dir="ltr" size="4" value="${t.payment_days ?? 60}"></label>
      <label>${L(lang, "تسجيل العميل صالح (يوم)", "Client registration valid (days)")} <input name="registration_days" inputmode="numeric" dir="ltr" size="4" value="${t.registration_days ?? ""}"></label>
    </div>
    <label>${L(lang, "ملاحظات", "Notes")} <textarea name="notes" rows="2" maxlength="1000">${t.notes || ""}</textarea></label>
    <p class="muted">${L(lang, "من غير ضريبة: المبالغ زي ما المطور بيدفعها. لو مفيش شروط، العمولة المتوقعة هي اللي في الصفقة.", "No VAT: amounts as the developer pays them. Without terms, the expected commission is the deal's.")}</p>
    <button type="submit" class="secondary">${L(lang, "حفظ الشروط", "Save the terms")}</button>
  </form>
</section>`;
}

function register(web, { pool, page }) {
  const forbidden = (req, res) => res.status(403).type("text/plain").send(L(langOf(req), "للمديرين بس", "Managers only"));

  web.get("/commissions", async (req, res) => {
    const lang = langOf(req);
    const actor = req.session.broker;
    const manager = isManager(actor);
    const lead = isTeamLead(actor);
    const kind = req.query.kind === "developers" ? "developers" : "resale";
    // Overdue and claimable developer commissions are old by nature: that tab starts on "all", like the app.
    const range = P.periodRange(req.query.period ?? (kind === "developers" ? "all" : undefined), req.query.at);
    const brokerId = (manager || lead) && isId(req.query.broker) ? req.query.broker : null;
    const teamLeadId = manager && !brokerId && isId(req.query.team) ? req.query.team : null;
    const status = kind === "developers" && C.STATUSES.includes(req.query.status) ? req.query.status : null;
    const overdue = kind === "developers" && req.query.overdue === "1";
    const pageNo = Math.max(0, parseInt(req.query.page, 10) || 0);
    const scope = { brokerId, teamLeadId, from: range.from, to: range.to, page: pageNo, size: PAGE };

    const { rows: shown, total, totals } =
      kind === "resale"
        ? await Deals.resaleCommissions(pool, actor, scope)
        : await Commissions.pageCommissions(pool, actor, { status, overdue, ...scope });
    const people = await commissionPeople(pool, actor);
    const f = { kind, period: range.period, at: range.at, broker: brokerId, team: teamLeadId, status, overdue: overdue ? "1" : null };
    const link = (over) => `/app/commissions${qs({ ...f, page: pageNo, ...over })}`;
    const amountLabel = manager && !brokerId && !teamLeadId
      ? L(lang, "العمولة", "Commission")
      : brokerId || teamLeadId
        ? L(lang, "نصيب المختار", "Share in view")
        : lead
          ? L(lang, "نصيب الفريق", "Team share")
          : L(lang, "نصيبك", "Your share");
    const periodName = { month: L(lang, "شهر", "Month"), week: L(lang, "أسبوع", "Week"), all: L(lang, "الكل", "All time") };
    const pager = total > PAGE
      ? html`<p class="row" data-pager>${pageNo > 0 ? html`<a class="btn secondary small" href="${link({ page: pageNo - 1 })}">${L(lang, "→ الأحدث", "← Newer")}</a>` : ""} <span class="muted">${pageNo + 1} / ${Math.ceil(total / PAGE)}</span> ${pageNo < Math.ceil(total / PAGE) - 1 ? html`<a class="btn secondary small" href="${link({ page: pageNo + 1 })}">${L(lang, "الأقدم ←", "Older →")}</a>` : ""}</p>`
      : "";

    const filters = html`<form method="get" action="/app/commissions" class="card row" data-commission-filter>
  <input type="hidden" name="kind" value="${kind}">${status ? html`<input type="hidden" name="status" value="${status}">` : ""}${overdue ? html`<input type="hidden" name="overdue" value="1">` : ""}
  <label>${L(lang, "الفترة", "Period")} <select name="period">${["month", "week", "all"].map((v) => html`<option value="${v}"${v === range.period ? " selected" : ""}>${periodName[v]}</option>`)}</select></label>
  <label>${L(lang, "في اليوم", "Day in it")} <input type="date" name="at" dir="ltr" value="${range.at}"></label>
  ${manager || lead ? html`<label>${L(lang, "الزميل", "Broker")} <select name="broker"><option value="">${L(lang, "الكل", "All")}</option>${people.brokers.map((b) => html`<option value="${b.id}"${b.id === brokerId ? " selected" : ""}>${b.name}</option>`)}</select></label>` : ""}
  ${manager ? html`<label>${L(lang, "الفريق", "Team")} <select name="team"><option value="">${L(lang, "الكل", "All")}</option>${people.teams.map((t) => html`<option value="${t.id}"${t.id === teamLeadId ? " selected" : ""}>${t.name}</option>`)}</select></label>` : ""}
  <button type="submit" class="secondary">${L(lang, "اعرض", "Show")}</button>
</form>`;

    const kindNav = html`<nav class="row" data-commission-kind>
  <a class="btn ${kind === "resale" ? "" : "secondary"}" href="${link({ kind: "resale", status: null, overdue: null, page: 0 })}">🤝 ${L(lang, "إعادة البيع", "Resale")}</a>
  <a class="btn ${kind === "developers" ? "" : "secondary"}" href="${link({ kind: "developers", page: 0 })}">🏗️ ${L(lang, "المطورين", "Developers")}</a>
</nav>`;
    const periodNav = html`<nav class="row" data-commission-period>
  ${["month", "week", "all"].map((v) => html`<a class="btn ${v === range.period ? "" : "secondary"}" href="${link({ period: v, page: 0 })}">${periodName[v]}</a>`)}
  ${range.period !== "all"
    ? html`<a class="btn secondary" href="${link({ at: range.prevAt, page: 0 })}" aria-label="${L(lang, "السابق", "Previous")}">${L(lang, "→", "←")}</a> <span dir="ltr">${range.fromDay} – ${range.toDay}</span> <a class="btn secondary" href="${link({ at: range.nextAt, page: 0 })}" aria-label="${L(lang, "التالي", "Next")}">${L(lang, "←", "→")}</a>`
    : ""}
</nav>`;

    const figure = (label, value) => isBlankFigure(value) ? "" : html`<span class="ui-kpi ui-kpi-pair">${label}: <strong>${value}</strong></span>`;
    const resaleBody = html`${totals?.deals || totals?.expected ? html`<section class="ui-kpis ui-kpis-wrap" data-deal-totals>
  ${figure(L(lang, "صفقات", "Deals"), totals.deals)}
  ${figure(L(lang, "موقّعة لسه ما اتحصلتش", "Signed, not collected yet"), money(totals.expected, lang))}
  ${figure(L(lang, "حجم المبيعات", "Volume"), money(totals.volume, lang))}
  ${figure(amountLabel, money(totals.amount, lang))}
</section>` : ""}
<section class="ui-deals ui-card">${shown.length
  ? html`${Ui.table({ head: [L(lang, "الصفقة", "Deal"), L(lang, "التاريخ", "Closed"), L(lang, "الوحدة", "Unit"), L(lang, "العميل", "Client"), ...(manager ? [L(lang, "اللي قفل", "Closed by")] : []), L(lang, "السعر", "Price"), amountLabel],
    body: shown.map((r) => html`<tr data-deal-commission="${r.id}"><td class="primary"><a href="/app/deals/${Deals.refLabel(r.ref)}">${Deals.refLabel(r.ref)}</a></td><td dir="ltr" data-label="${L(lang, "التاريخ", "Closed")}">${day(r.counted_at || r.closed_at)}</td><td dir="ltr" data-label="${L(lang, "الوحدة", "Unit")}">${r.unit_code || dash}</td><td data-label="${L(lang, "العميل", "Client")}">${r.client_name || dash}</td>${manager ? html`<td data-label="${L(lang, "اللي قفل", "Closed by")}">${r.closing_broker_name || dash}</td>` : ""}<td class="num" data-label="${L(lang, "السعر", "Price")}">${tdMoney(r.price, lang)}</td><td class="num" data-label="${amountLabel}" data-deal-amount>${tdMoney(r.amount, lang)}</td></tr>`) })}${pager}`
  : html`<div class="ui-empty" data-empty><p>${L(lang, "مفيش صفقات في الفترة دي.", "No deals in this period.")}</p><p class="ui-muted">${L(lang, "العمولة بتظهر لما تسجّل صفقة من صفحة الليد، وتتحسب لما الصفقة تتمضي أو تتحصّل.", "Commission shows once you record a deal from a lead, and counts when the deal is signed or collected.")}</p><a class="btn" href="/app/deals">${L(lang, "روح للصفقات", "Go to deals")}</a></div>`}</section>`;

    const developersBody = html`${manager && [totals.expected, totals.claimed, totals.paid, totals.outstanding, totals.overdue].some(Number) ? html`<section class="ui-kpis ui-kpis-wrap" data-commission-totals>
  ${figure(L(lang, "متوقع", "Expected"), money(totals.expected, lang))}
  ${figure(L(lang, "متطالب بيه", "Claimed"), money(totals.claimed, lang))}
  ${figure(L(lang, "اتدفع", "Paid"), money(totals.paid, lang))}
  ${figure(L(lang, "الباقي", "Outstanding"), money(totals.outstanding, lang))}
  ${Number(totals.expected) > 0 ? html`<span class="ui-kpi ui-kpi-pair ui-kpi-prog">${L(lang, "اتحصل من المتوقع", "Collected of expected")}<progress aria-label="${L(lang, "اتحصل من المتوقع", "Collected of expected")}" max="${Number(totals.expected)}" value="${Math.min(Number(totals.paid) || 0, Number(totals.expected))}"></progress></span>` : ""}
  ${totals.overdue ? html`<a class="ui-kpi ui-kpi-pair bad" href="${link({ overdue: "1", page: 0 })}">⏰ ${L(lang, `${totals.overdue} متأخرة`, `${totals.overdue} overdue`)}</a>` : ""}
</section>` : ""}
<nav class="row">${[null, ...C.STATUSES].map((s) => html`<a class="btn ${s === status ? "" : "secondary"}" href="${link({ status: s, page: 0 })}">${s ? Commissions.statusWord(s, lang) : L(lang, "الكل", "All")}</a>`)}</nav>
${manager && shown.length ? html`<p class="muted">${L(lang, "كشف حساب:", "Statements:")} ${[...new Map(shown.filter((r) => r.developer_id).map((r) => [r.developer_id, r.developer_name])).entries()].map(([id, name], i) => html`${i ? " · " : ""}<a href="/app/commissions/developers/${id}">${name}</a>`)}</p>` : ""}
<section class="ui-deals ui-card">${shown.length
  ? html`${Ui.table({ head: [L(lang, "الصفقة", "Deal"), L(lang, "الوحدة", "Unit"), L(lang, "المطور", "Developer"), manager ? L(lang, "العمولة", "Commission") : L(lang, "نصيبك", "Your share"), L(lang, "الحالة", "Status"), ...(manager ? [L(lang, "ميعاد الدفع", "Due")] : [])],
    body: shown.map((c) => html`<tr data-commission="${c.id}"><td class="primary">${manager ? html`<a href="/app/commissions/${c.id}">${dealLabel(c.deal_ref)}</a>` : dealLabel(c.deal_ref)}</td><td dir="ltr" data-label="${L(lang, "الوحدة", "Unit")}">${c.unit_code || dash}</td><td data-label="${L(lang, "المطور", "Developer")}">${c.developer_name || dash}</td><td class="num" data-label="${manager ? L(lang, "العمولة", "Commission") : L(lang, "نصيبك", "Your share")}">${manager ? html`${tdMoney(c.expected_amount, lang)}${Number(c.paid_amount) ? html`<br><span class="ui-muted">${L(lang, "اتدفع", "paid")} ${money(c.paid_amount, lang)}</span><progress aria-label="${L(lang, "اتدفع", "paid")}" max="${Number(c.expected_amount) || 1}" value="${Math.min(Number(c.paid_amount), Number(c.expected_amount) || 1)}"></progress>` : ""}` : html`<span data-my-share>${tdMoney(c.my_share, lang)}</span>`}</td><td data-label="${L(lang, "الحالة", "Status")}">${badge(c, lang)}</td>${manager ? html`<td dir="ltr" data-label="${L(lang, "ميعاد الدفع", "Due")}">${day(c.due_on) === "—" ? dash : day(c.due_on)}</td>` : ""}</tr>`) })}${pager}`
  : html`<p class="ui-muted">${L(lang, "مفيش عمولات مطورين في الفترة دي. أي صفقة على وحدة من الكتالوج بتظهر هنا.", "No developer commissions in this period. Any deal on a catalogue unit shows up here.")}</p>`}</section>`;

    return page(req, res, {
      title: L(lang, "العمولات", "Commissions"),
      nav: "deals",
      body: html`<h1>💸 ${L(lang, "العمولات", "Commissions")}</h1>
${kindNav}
${periodNav}
${filters}
${kind === "resale" ? resaleBody : developersBody}`
    });
  });

  web.get("/commissions/developers/:id", async (req, res, next) => {
    const lang = langOf(req);
    const actor = req.session.broker;
    if (!isManager(actor)) return forbidden(req, res);
    const st = await Commissions.statement(pool, actor, req.params.id);
    if (st.error) return next();
    if (req.query.format === "xlsx") {
      const buf = await Commissions.statementWorkbook(st, lang);
      return res
        .set({ "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "Content-Disposition": 'attachment; filename="commission-statement.xlsx"' })
        .send(Buffer.from(buf));
    }
    return page(req, res, {
      title: st.developer.name,
      nav: "deals",
      body: html`<h1>📄 ${L(lang, "كشف عمولات", "Commission statement")}: ${st.developer.name}</h1>
<p class="row"><a class="btn secondary" href="/app/commissions/developers/${st.developer.id}?format=xlsx" data-statement-xlsx>⬇️ Excel</a></p>
<section class="ui-kpis ui-kpis-wrap" data-statement-totals="${st.totals.outstanding}">
  ${isBlankFigure(money(st.totals.expected, lang)) ? "" : html`<span class="ui-kpi ui-kpi-pair">${L(lang, "متوقع", "Expected")}: <strong>${money(st.totals.expected, lang)}</strong></span>`}
  ${isBlankFigure(money(st.totals.paid, lang)) ? "" : html`<span class="ui-kpi ui-kpi-pair">${L(lang, "اتدفع", "Paid")}: <strong>${money(st.totals.paid, lang)}</strong></span>`}
  ${isBlankFigure(money(st.totals.outstanding, lang)) ? "" : html`<span class="ui-kpi ui-kpi-pair">${L(lang, "الباقي", "Outstanding")}: <strong>${money(st.totals.outstanding, lang)}</strong></span>`}
</section>
<section class="ui-deals ui-card">${Ui.table({ head: [L(lang, "الصفقة", "Deal"), L(lang, "الوحدة", "Unit"), L(lang, "المشروع", "Project"), L(lang, "العمولة", "Commission"), L(lang, "الحالة", "Status"), L(lang, "الفاتورة", "Invoice"), L(lang, "ميعاد الدفع", "Due"), L(lang, "المدفوع", "Paid")],
  body: st.rows.map((c) => html`<tr><td class="primary"><a href="/app/commissions/${c.id}">${dealLabel(c.deal_ref)}</a></td><td dir="ltr" data-label="${L(lang, "الوحدة", "Unit")}">${c.unit_code || dash}</td><td data-label="${L(lang, "المشروع", "Project")}">${c.project_name || dash}</td><td class="num" data-label="${L(lang, "العمولة", "Commission")}">${tdMoney(c.expected_amount, lang)}</td><td data-label="${L(lang, "الحالة", "Status")}">${badge(c, lang)}</td><td dir="ltr" data-label="${L(lang, "الفاتورة", "Invoice")}">${c.invoice_url ? html`<a href="${c.invoice_url}" target="_blank" rel="noopener noreferrer">${c.invoice_no || "🔗"}</a>` : c.invoice_no || dash}</td><td dir="ltr" data-label="${L(lang, "ميعاد الدفع", "Due")}">${day(c.due_on) === "—" ? dash : day(c.due_on)}</td><td class="num" data-label="${L(lang, "المدفوع", "Paid")}">${tdMoney(c.paid_amount, lang)}</td></tr>`) })}</section>`
    });
  });

  const showOne = async (req, res, notice = "", status = 200) => {
    const lang = langOf(req);
    const actor = req.session.broker;
    if (!isManager(actor)) return forbidden(req, res);
    const c = await Commissions.getCommission(pool, actor, req.params.id);
    if (!c) return res.status(404).type("text/plain").send(L(lang, "مش موجود", "Not found"));
    const base = `/app/commissions/${c.id}`;
    const form = (action, inner, label, cls = "secondary") =>
      html`<form method="post" action="${base}" class="row"><input type="hidden" name="action" value="${action}"><input type="hidden" name="version" value="${c.version}">${inner}<button type="submit" class="${cls}" data-commission-action="${action}">${label}</button></form>`;
    const open = C.OPEN.includes(c.status);
    return page(req, res, {
      title: dealLabel(c.deal_ref),
      nav: "deals",
      body: html`<h1>💸 ${dealLabel(c.deal_ref)} · ${c.unit_code || ""}</h1>
${notice}
<section class="card">
  <p>${c.developer_name || "—"} · ${c.project_name || "—"} · ${L(lang, "السعر", "Price")} ${money(c.price, lang)}</p>
  <p>${L(lang, "العمولة المتوقعة", "Expected commission")}: <strong>${money(c.expected_amount, lang)}</strong>${c.rate_pct ? ` (${Number(c.rate_pct)}%)` : ""} · ${badge(c, lang)}</p>
  ${c.invoice_no ? html`<p>${L(lang, "فاتورة", "Invoice")} <span dir="ltr">${c.invoice_no}</span>${c.invoice_url ? html` · <a href="${c.invoice_url}" target="_blank" rel="noopener noreferrer">🔗</a>` : ""} · ${L(lang, "ميعاد الدفع", "Due")} <span dir="ltr">${day(c.due_on)}</span></p>` : ""}
  ${(c.payments || []).length ? html`<ul>${c.payments.map((p) => html`<li dir="ltr">${p.on}: ${money(p.amount, lang)}</li>`)}</ul>` : ""}
  ${c.client_registered_on ? html`<p>📝 ${L(lang, "تسجيل العميل", "Client registered")} <span dir="ltr">${day(c.client_registered_on)}</span>${c.registration_expires_on ? html` · ${L(lang, "صالح لحد", "valid until")} <span dir="ltr">${day(c.registration_expires_on)}</span>` : ""}</p>` : ""}
</section>
<section class="card stack">
  ${c.status === "expected" ? form("claimable", "", `✅ ${L(lang, "بقت جاهزة للمطالبة", "Mark claimable")}`) : ""}
  ${["expected", "claimable"].includes(c.status) ? form("claim", html`<input name="invoice_no" required maxlength="60" aria-label="${L(lang, "رقم الفاتورة", "Invoice no.")}" placeholder="${L(lang, "رقم الفاتورة", "Invoice no.")}" dir="ltr" size="10"><input name="invoice_url" placeholder="https://" dir="ltr" size="20"><input type="date" name="claimed_on">`, `🧾 ${L(lang, "اتطالب", "Claim")}`) : ""}
  ${open ? form("payment", html`<input name="amount" required inputmode="numeric" dir="ltr" size="10" aria-label="${L(lang, "المبلغ", "Amount")}" placeholder="${L(lang, "المبلغ", "Amount")}"><input type="date" name="paid_on" value="${Stages.cairoDay()}"><label><input type="checkbox" name="confirm_over" value="1"> ${L(lang, "أأكد المبلغ الأكبر من المتوقع", "I confirm an amount above the expected")}</label>`, `💰 ${L(lang, "سجّل دفعة", "Record a payment")}`) : ""}
  ${(c.payments || []).length ? form("remove_payment", html`<input name="reason" required maxlength="300" aria-label="${L(lang, "السبب", "Reason")}" placeholder="${L(lang, "سبب الإلغاء", "Why remove it")}">`, `↩️ ${L(lang, "امسح آخر دفعة", "Remove the last payment")}`) : ""}
  ${open ? form("postpone", html`<label>${L(lang, "تاريخ المتابعة", "Follow-up date")} <input type="date" name="remind_on" value="${c.remind_on ? day(c.remind_on) : ""}" required></label>`, L(lang, "أجل المتابعة", "Postpone follow-up")) : ""}
  ${form("registration", html`<input type="date" name="registered_on" required value="${c.client_registered_on ? day(c.client_registered_on) : ""}">`, `📝 ${L(lang, "تاريخ تسجيل العميل", "Client registration date")}`)}
  ${form("expected", html`<input name="amount" required inputmode="numeric" dir="ltr" size="10" value="${c.expected_amount}">`, `✏️ ${L(lang, "عدّل المتوقع", "Correct the expected amount")}`)}
  ${c.status === "cancelled" ? form("reopen", "", L(lang, "رجّعها", "Reopen")) : c.status !== "paid" ? form("cancel", "", `❌ ${L(lang, "إلغاء", "Cancel")}`) : ""}
</section>
<p>${c.developer_id ? html` <a class="btn secondary small" href="/app/commissions/developers/${c.developer_id}">${L(lang, "كشف المطور", "Developer statement")}</a>` : ""}</p>`
    }, status);
  };

  web.get("/commissions/:id", (req, res) => showOne(req, res));

  web.post("/commissions/:id", async (req, res) => {
    const lang = langOf(req);
    const actor = req.session.broker;
    if (!isManager(actor)) return forbidden(req, res);
    const out = await Commissions.move(pool, actor, req.params.id, String(req.body.action || ""), req.body);
    if (out.error === "forbidden") return forbidden(req, res);
    if (out.error === "not_found") return res.status(404).type("text/plain").send(L(lang, "مش موجود", "Not found"));
    if (out.error) return showOne(req, res, html`<p class="notice bad card" data-commission-error="${out.field || out.error}">${errText(out, lang)}</p>`, out.error === "conflict" ? 409 : 400);
    return res.redirect(303, `/app/commissions/${req.params.id}`);
  });

  web.post("/catalogue/projects/:id/commission-terms", async (req, res) => {
    const lang = langOf(req);
    const actor = req.session.broker;
    const out = await Commissions.saveTerms(pool, actor, req.params.id, req.body);
    if (out.error === "forbidden") return forbidden(req, res);
    if (out.error === "not_found") return res.status(404).type("text/plain").send(L(lang, "مش موجود", "Not found"));
    if (out.error) {
      return page(req, res, { title: L(lang, "شروط العمولة", "Commission terms"), body: termsSection(lang, req.params.id, req.body, html`<p class="notice bad" data-terms-error="${out.field}">${errText(out, lang)}</p>`) }, 400);
    }
    return res.redirect(303, `/app/catalogue/projects/${req.params.id}?saved=1#commission-terms`);
  });
}

module.exports = { register, termsSection };
