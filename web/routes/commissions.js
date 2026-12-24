// web/routes/commissions.js — The commissions tab on the web. Two lists: Resale (the commission on each deal, from the
// deals' own money) and Developers (the developer commission tracker, Release A, C8). Both can be narrowed to a period
// (month, week or all, Cairo calendar), and managers can narrow them to one broker or to a team. Paged 20 at a time.
// Managers: every commission by state (overdue first), one commission's moves (claimable, claim with invoice number and
// link, payments, client registration, expected amount, cancel), a statement per developer (also as Excel), and each
// project's commission terms (termsSection on the project page). Brokers: their own share and the state, read only.
"use strict";

const ErrorText = require("../../lib/errorText");
const Stages = require("../../domain/leadStages");
const Commissions = require("../../services/commissions");
const Deals = require("../../services/deals");
const DealMoney = require("../../services/dealMoney");
const Sides = require("../../services/dealSides");
const { decimalAmount } = require("../../domain/dealMoney");
const C = require("../../domain/commissionTracker");
const Commission = require("../../domain/commission");
const P = require("../../domain/commissionPeriod");
const { isManager, isTeamLead } = require("../../lib/authz");
const { isId, teamIds } = require("../../lib/dealScope");
const { html, isBlankFigure } = require("../html");
const Ui = require("../views/ui");
const Kit = require("../views/kit");
const { icon } = require("../icons");
const { guidedEmpty } = require("../views/empty");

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
  invoice_url: ["لينك الفاتورة لازم يبدأ بـ https://", "The invoice link must start with https://"],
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
const errText = (out, lang) => (ERRORS[out.field] || ERRORS[out.error])?.[lang === "en" ? 1 : 0] || ErrorText.ofOrGeneric(out.error, lang);

const TONE = { expected: "info", claimable: "warn", claimed: "info", partly_paid: "warn", paid: "ok", cancelled: "" };
function badge(c, lang) {
  const late = c.overdue_days > 0 ? html` <span class="ui-pill bad" data-overdue="${c.overdue_days}">${icon("calendar", 14)} ${L(lang, `متأخرة ${c.overdue_days} يوم`, `${c.overdue_days} days late`)}</span>` : "";
  return html`<span class="ui-dot ${TONE[c.status] ?? ""}" data-commission-status="${c.status}">${Commissions.statusWord(c.status, lang)}</span>${late}`;
}
const dash = html`<span class="ui-muted">—</span>`;
const tdMoney = (n, lang) => (n === null || n === undefined ? dash : money(n, lang));

/** The project page's commission terms card (managers). */
function termsSection(lang, projectId, terms, notice = "") {
  const t = terms || {};
  const tiers = [...(t.tiers || []), {}, {}].slice(0, Math.max(2, (t.tiers || []).length + 1));
  const opt = (v, label, cur) => html`<option value="${v}"${v === cur ? " selected" : ""}>${label}</option>`;
  return html`<section class="ui-card stack commission-terms" id="commission-terms">
  <h2>${icon("money", 18)} ${L(lang, "شروط عمولة المطور", "Developer commission terms")}</h2>
  ${notice}
  <form method="post" action="/app/catalogue/projects/${projectId}/commission-terms" class="stack commission-form">
    <div class="row">
      <label>${L(lang, "النوع", "Type")} <select name="mode">${opt("pct", L(lang, "نسبة من السعر", "% of the price"), t.mode || "pct")}${opt("amount", L(lang, "مبلغ ثابت", "Fixed amount"), t.mode)}</select></label>
      <label>${L(lang, "النسبة %", "Rate %")} <input name="pct" inputmode="decimal" dir="ltr" size="5" value="${t.pct ?? ""}"></label>
      <label>${L(lang, "المبلغ", "Amount")} <input name="amount" inputmode="numeric" dir="ltr" size="10" value="${t.amount ?? ""}"></label>
    </div>
    <fieldset class="row"><legend>${L(lang, "شرايح السنة (من عدد وحدات ← نسبة)", "Yearly tiers (from units sold → rate)")}</legend>
      ${tiers.map((x) => html`<span class="row"><input name="tier_min" inputmode="numeric" dir="ltr" size="3" aria-label="${L(lang, "وحدات", "units")}" placeholder="${L(lang, "وحدات", "units")}" value="${x.min_units ?? ""}"> ${L(lang, "←", "→")} <input name="tier_pct" inputmode="decimal" dir="ltr" size="4" placeholder="%" value="${x.pct ?? ""}"></span>`)}
    </fieldset>
    <div class="row">
      <label>${L(lang, "تستحق بعد", "Claimable after")} <select name="claim_trigger">${opt("contract", L(lang, "العقد", "the contract"), t.claim_trigger || "contract")}${opt("down_payment", L(lang, "دفع المقدم", "the down payment"), t.claim_trigger)}${opt("paid_pct", L(lang, "دفع نسبة من السعر", "a % of the price paid"), t.claim_trigger)}</select></label>
      <label>${L(lang, "نسبة المدفوع %", "% paid")} <input name="claim_paid_pct" inputmode="decimal" dir="ltr" size="4" value="${t.claim_paid_pct ?? ""}"></label>
      <label>${L(lang, "المطور بيدفع خلال (يوم)", "Developer pays within (days)")} <input name="payment_days" inputmode="numeric" dir="ltr" size="4" value="${t.payment_days ?? 60}"></label>
      <label>${L(lang, "تسجيل العميل صالح (يوم)", "Client registration valid (days)")} <input name="registration_days" inputmode="numeric" dir="ltr" size="4" value="${t.registration_days ?? ""}"></label>
    </div>
    <label>${L(lang, "ملاحظات", "Notes")} <textarea name="notes" rows="2" maxlength="1000">${t.notes || ""}</textarea></label>
    <p class="muted">${L(lang, "من غير ضريبة: المبالغ زي ما المطور بيدفعها. لو مفيش شروط، العمولة المتوقعة هي اللي في الصفقة.", "No VAT: amounts as the developer pays them. Without terms, the expected commission is the deal's.")}</p>
  ${Kit.button({ type: "submit", variant: "quiet", icon: "check", label: L(lang, "حفظ الشروط", "Save the terms") })}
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
    const operator = await DealMoney.canRecordMoney(pool, actor);
    const kind = req.query.kind === "developers" ? "developers" : req.query.kind === "money" && operator ? "money" : "resale";
    // Overdue and claimable developer commissions are old by nature: that tab starts on "all", like the app.
    const range = P.periodRange(req.query.period ?? (kind === "developers" ? "all" : undefined), req.query.at);
    const brokerId = (manager || lead) && isId(req.query.broker) ? req.query.broker : null;
    const teamLeadId = manager && !brokerId && isId(req.query.team) ? req.query.team : null;
    const status = kind === "developers" && C.STATUSES.includes(req.query.status) ? req.query.status : null;
    const overdue = kind === "developers" && req.query.overdue === "1";
    const pageNo = Math.max(0, parseInt(req.query.page, 10) || 0);
    const scope = { brokerId, teamLeadId, from: range.from, to: range.to, page: pageNo, size: PAGE };

    const view = kind === "money" ? await Sides.moneyView(pool, actor, { from: range.from, to: range.to }) : null;
    const { rows: shown, total, totals } =
      kind === "money"
        ? { rows: [], total: 0, totals: {} }
        : kind === "resale"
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
      ? html`<p class="row finance-pagination" data-pager>${pageNo > 0 ? Kit.button({ href: link({ page: pageNo - 1 }), variant: "quiet", size: "sm", label: L(lang, "→ الأحدث", "← Newer") }) : ""} <span class="muted">${pageNo + 1} / ${Math.ceil(total / PAGE)}</span> ${pageNo < Math.ceil(total / PAGE) - 1 ? Kit.button({ href: link({ page: pageNo + 1 }), variant: "quiet", size: "sm", label: L(lang, "الأقدم ←", "Older →") }) : ""}</p>`
      : "";

    const filterArgs = { action: "/app/commissions", cls: "commission-filter", data: { "commission-filter": "" },
      hidden: { kind, period: range.period, ...(status ? { status } : {}), ...(overdue ? { overdue: "1" } : {}) },
      fields: [
        ...(range.period !== "all" ? [Ui.field(range.period === "week" ? L(lang, "يوم في الأسبوع", "A day in the week") : L(lang, "يوم في الشهر", "A day in the month"), html`<input type="date" name="at" dir="ltr" value="${range.at}">`)] : []),
        ...(manager || lead ? [Ui.field(L(lang, "الزميل", "Broker"), html`<select name="broker"><option value="">${L(lang, "الكل", "All")}</option>${people.brokers.map((b) => html`<option value="${b.id}"${b.id === brokerId ? " selected" : ""}>${b.name}</option>`)}</select>`)] : []),
        ...(manager ? [Ui.field(L(lang, "الفريق", "Team"), html`<select name="team"><option value="">${L(lang, "الكل", "All")}</option>${people.teams.map((t) => html`<option value="${t.id}"${t.id === teamLeadId ? " selected" : ""}>${t.name}</option>`)}</select>`)] : [])
      ], submit: L(lang, "اعرض", "Show") };
    const filters = filterArgs.fields.length ? Ui.filterBar(filterArgs) : "";

    const kindNav = Ui.tabBar(L(lang, "نوع العمولة", "Commission type"), [
      ...(operator ? [[link({ kind: "money", status: null, overdue: null, broker: null, team: null, page: 0 }), html`${icon("money", 17)} ${L(lang, "التحصيل والصرف", "Collections & payouts")}`, kind === "money", { "commission-kind": "money" }]] : []),
      [link({ kind: "resale", status: null, overdue: null, page: 0 }), html`${icon("deal", 17)} ${L(lang, "ريسيل", "Resale")}`, kind === "resale", { "commission-kind": "resale" }],
      [link({ kind: "developers", page: 0 }), html`${icon("building", 17)} ${L(lang, "برايمري (المطورين)", "Developers")}`, kind === "developers", { "commission-kind": "developers" }]
    ]);
    const periodNav = html`<div class="ui-toolbar commission-period"><nav class="ui-seg" data-seg data-commission-period aria-label="${L(lang, "الفترة", "Period")}">
  ${["month", "week", "all"].map((v) => html`<a href="${link({ period: v, page: 0 })}"${v === range.period ? html` aria-current="page"` : ""}>${periodName[v]}</a>`)}
  </nav>${range.period !== "all" ? html`<div class="row commission-range">${Kit.button({ href: link({ at: range.prevAt, page: 0 }), variant: "quiet", size: "sm", label: L(lang, "→", "←"), attrs: { "aria-label": L(lang, "السابق", "Previous") } })}<bdi dir="ltr">${range.fromDay} – ${range.toDay}</bdi>${Kit.button({ href: link({ at: range.nextAt, page: 0 }), variant: "quiet", size: "sm", label: L(lang, "←", "→"), attrs: { "aria-label": L(lang, "التالي", "Next") } })}</div>` : ""}</div>`;

    const figure = (label, value) => isBlankFigure(value) ? "" : Ui.kpi({ label, value });
    const fxRates = Object.entries(totals?.appliedRates || {});
    const fxNote = fxRates.length ? html`<p class="ui-muted" data-fx-note>${L(lang, "التقدير بالجنيه", "EGP estimate")} · <bdi dir="ltr">${fxRates.map(([cur, rate]) => `1 ${cur} = ${rate} EGP`).join(" · ")}</bdi></p>` : "";
    const resaleBody = html`${totals?.deals || totals?.expected || totals?.collected || totals?.outstandingAll ? html`<section class="ui-kpis ui-kpis-wrap ui-metrics" data-deal-totals>
  ${figure(L(lang, "صفقات اتحصّلت", "Collected deals"), totals.deals)}
  ${figure(L(lang, "تحصيل مؤكد في الفترة", "Confirmed collections"), money(totals.collected ?? totals.amount, lang))}
  ${figure(L(lang, "باقي للتحصيل (الكل)", "Still to collect (all time)"), money(totals.outstandingAll ?? totals.expected, lang))}
  ${figure(L(lang, "حجم المبيعات", "Volume"), money(totals.volume, lang))}
  ${figure(amountLabel, money(totals.amount, lang))}
</section>${fxNote}${totals?.outstandingAll > 0 || totals?.expected > 0 ? html`<p>${Kit.button({ href: "/app/deals?status=signed", label: L(lang, "اعرض الصفقات الموقّعة / التحصيل الجزئي", "View signed & partially collected deals"), icon: "deal", variant: "quiet", size: "sm" })}</p>` : ""}` : ""}
<section class="commission-list">${shown.length
  ? html`<div class="finance-grid">${shown.map((r) => html`<article class="finance-record ui-card" data-deal-commission="${r.id}">
    <header class="row between finance-record-head"><h3>${icon("deal", 17)} <a class="finance-record-link" href="/app/deals/${Deals.refLabel(r.ref)}">${Deals.refLabel(r.ref)}</a></h3></header>
    ${Ui.kpi({ label: amountLabel, value: html`<span data-deal-amount>${tdMoney(r.amount, lang)}</span>` })}
    ${Ui.recordFacts([[L(lang, "التاريخ", "Closed"), html`<bdi dir="ltr">${day(r.counted_at || r.closed_at)}</bdi>`], [L(lang, "الوحدة", "Unit"), html`<bdi dir="ltr">${r.unit_code || dash}</bdi>`], [L(lang, "العميل", "Client"), r.client_name || dash], ...(manager ? [[L(lang, "اللي قفل", "Closed by"), r.closing_broker_name || dash]] : []), [L(lang, "السعر", "Price"), tdMoney(r.price, lang)]])}
  </article>`)}</div>${pager}`
  : guidedEmpty({ symbol: "money", title: totals?.expected > 0 || totals?.outstandingAll > 0 ? L(lang, "لسه مفيش صفقات اتحصّلت بالكامل في الفترة دي.", "No deals have been fully collected in this period yet.") : L(lang, "مفيش صفقات في الفترة دي.", "No deals in this period."), text: L(lang, "العمولة بتظهر لما تسجّل صفقة من صفحة الليد، وتتحسب لما الصفقة تتمضي أو تتحصّل.", "Commission shows once you record a deal from a lead, and counts when the deal is signed or collected."), href: "/app/deals", label: L(lang, "روح للصفقات", "Go to deals") })}</section>`;

    const payers = { client: L(lang, "العميل", "Client"), buyer: L(lang, "المشتري", "Buyer"), seller: L(lang, "البائع", "Seller"), developer: L(lang, "المطور", "Developer"), other: L(lang, "جهة أخرى", "Other") };
    const minor = (totalsByCurrency) => {
      const parts = Object.entries(totalsByCurrency || {}).filter(([, m]) => BigInt(m) !== 0n).map(([currency, m]) => `${decimalAmount(m, currency)} ${currency}`);
      return parts.length ? html`<bdi dir="ltr">${parts.join(" + ")}</bdi>` : html`<bdi dir="ltr">0</bdi>`;
    };
    const moneyBody = view ? html`<section class="ui-kpis ui-kpis-wrap ui-metrics" data-money-totals>
  ${Ui.kpi({ label: L(lang, "للشركة عند العملاء", "Owed to the office"), value: minor(view.totals.owed) })}
  ${Ui.kpi({ label: range.period === "all" ? L(lang, "اتحصل", "Collected") : L(lang, "اتحصل في الفترة", "Collected in period"), value: minor(view.totals.collected) })}
  ${Ui.kpi({ label: L(lang, "للبروكرز عند الشركة", "Owed to brokers"), value: minor(view.totals.brokers) })}
  ${Ui.kpi({ label: L(lang, "مطالبات المطورين", "Developer claims"), value: minor(view.totals.developers) })}
</section>
${view.brokers.length ? html`<section class="ui-card" data-money-brokers><div class="ui-card-head"><h2>${L(lang, "المستحق لكل بروكر", "Owed to each broker")}</h2></div>
  ${Ui.recordFacts(view.brokers.map((b) => [b.name, minor(b.owed)]))}</section>` : ""}
<section class="commission-list">${view.rows.length
  ? html`<div class="finance-grid">${view.rows.map((r) => html`<article class="finance-record ui-card" data-money-row="${r.dealId}">
    <header class="row between finance-record-head"><div><span class="ui-card-sub" dir="ltr">${Deals.refLabel(r.ref)}</span><h3 dir="auto">${r.client || dash}</h3></div><span class="ui-dot warn">${payers[r.payer] || r.payer}</span></header>
    ${Ui.kpi({ label: L(lang, "المتبقي", "Outstanding"), value: minor({ [r.currency]: r.outstanding_minor }) })}
    ${Ui.recordFacts([[L(lang, "متفق عليه", "Agreed"), minor({ [r.currency]: r.agreed_minor })], [L(lang, "اتحصل", "Collected"), minor({ [r.currency]: r.collected_minor })], [L(lang, "ميعاد التحصيل", "Due"), html`<bdi dir="ltr">${r.due_on || dash}</bdi>`]])}
    ${Kit.button({ href: `/app/deals/${Deals.refLabel(r.ref)}#deal-money`, variant: "quiet", cls: "finance-record-action", icon: "money", label: L(lang, "سجل التحصيل", "Record collection") })}
  </article>`)}</div>`
  : guidedEmpty({ symbol: "money", title: L(lang, "مفيش فلوس متأخرة عند حد.", "Nothing is owed to the office."), text: L(lang, "الصفقات الموقعة بتظهر هنا لحد ما عمولتها تتحصل.", "Signed deals show here until their commission is collected."), href: "/app/deals", label: L(lang, "روح للصفقات", "Go to deals") })}</section>` : "";

    const developersBody = html`${manager && [totals.expected, totals.claimed, totals.paid, totals.outstanding, totals.overdue].some(Number) ? html`<section class="ui-kpis ui-kpis-wrap ui-metrics" data-commission-totals>
  ${figure(L(lang, "متوقع", "Expected"), money(totals.expected, lang))}
  ${figure(L(lang, "متطالب بيه", "Claimed"), money(totals.claimed, lang))}
  ${figure(L(lang, "اتدفع", "Paid"), money(totals.paid, lang))}
  ${figure(L(lang, "الباقي", "Outstanding"), money(totals.outstanding, lang))}
  ${Number(totals.expected) > 0 ? html`<span class="ui-kpi ui-kpi-pair ui-kpi-prog">${L(lang, "اتحصل من المتوقع", "Collected of expected")}<progress aria-label="${L(lang, "اتحصل من المتوقع", "Collected of expected")}" max="${Number(totals.expected)}" value="${Math.min(Number(totals.paid) || 0, Number(totals.expected))}"></progress></span>` : ""}
  ${totals.overdue ? html`<a class="ui-kpi ui-kpi-pair bad" href="${link({ overdue: "1", page: 0 })}">${icon("calendar", 15)} ${L(lang, `${totals.overdue} متأخرة`, `${totals.overdue} overdue`)}</a>` : ""}
</section>` : ""}
<nav class="ui-periods commission-status" aria-label="${L(lang, "حالة العمولة", "Commission status")}">${[null, ...C.STATUSES].map((s) => html`<a href="${link({ status: s, page: 0 })}"${s === status ? html` aria-current="page"` : ""}>${s ? Commissions.statusWord(s, lang) : L(lang, "الكل", "All")}</a>`)}</nav>
${manager && shown.length ? html`<nav class="finance-statements" aria-label="${L(lang, "كشوف المطورين", "Developer statements")}">${[...new Map(shown.filter((r) => r.developer_id).map((r) => [r.developer_id, r.developer_name])).entries()].map(([id, name]) => Kit.button({ href: `/app/commissions/developers/${id}`, variant: "quiet", icon: "spreadsheet", label: `${L(lang, "كشف عمولات", "Statement")}: ${name}` }))}</nav>` : ""}
<section class="commission-list">${shown.length
  ? html`<div class="finance-grid">${shown.map((c) => html`<article class="finance-record ui-card" data-commission="${c.id}">
    <header class="row between finance-record-head"><h3>${icon("deal", 17)} ${manager ? html`<a class="finance-record-link" href="/app/commissions/${c.id}">${dealLabel(c.deal_ref)}</a>` : dealLabel(c.deal_ref)}</h3>${badge(c, lang)}</header>
    <div class="ui-kpis ui-kpis-wrap finance-record-money">${Ui.kpi({ label: manager ? L(lang, "العمولة المتوقعة", "Expected commission") : L(lang, "نصيبك", "Your share"), value: manager ? tdMoney(c.expected_amount, lang) : html`<span data-my-share>${tdMoney(c.my_share, lang)}</span>` })}</div>
    ${manager && Number(c.paid_amount) ? html`<p class="finance-record-paid">${L(lang, "اتدفع", "Paid")}: <strong>${money(c.paid_amount, lang)}</strong><progress aria-label="${L(lang, "اتدفع", "Paid")}" max="${Number(c.expected_amount) || 1}" value="${Math.min(Number(c.paid_amount), Number(c.expected_amount) || 1)}"></progress></p>` : ""}
    ${Ui.recordFacts([[L(lang, "الوحدة", "Unit"), html`<bdi dir="ltr">${c.unit_code || dash}</bdi>`], [L(lang, "المطور", "Developer"), c.developer_name || dash], ...(manager ? [[L(lang, "ميعاد الدفع", "Due"), html`<bdi dir="ltr">${day(c.due_on) === "—" ? dash : day(c.due_on)}</bdi>`]] : [])])}
    ${manager ? Kit.button({ href: `/app/commissions/${c.id}`, variant: "quiet", cls: "finance-record-action", icon: "money", label: L(lang, "إدارة العمولة", "Manage commission") }) : ""}
  </article>`)}</div>${pager}`
    : guidedEmpty({ symbol: "money", title: L(lang, "مفيش عمولات مطورين هنا", "No developer commissions here"), text: L(lang, "اعرض كل الفترات أو راجع حالة العمولة والفلاتر.", "Show all time or review the status and filters."), href: link({ period: "all", status: null, overdue: null, page: 0 }), label: L(lang, "كل الفترات", "Show all time") })}</section>`;

    const pageTitle = manager || operator ? L(lang, "العمولات", "Commissions") : lead ? L(lang, "عمولات الفريق", "Team commissions") : L(lang, "عمولاتي", "My commissions");
    return page(req, res, {
      title: pageTitle,
      nav: "deals",
      body: html`${Ui.pageHeading({ title: pageTitle, glyph: "money" })}
${kindNav}
${periodNav}
${kind === "money" ? "" : filters}
${kind === "money" ? moneyBody : kind === "resale" ? resaleBody : developersBody}`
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
    const statementPage = Math.min(Math.max(0, parseInt(req.query.page, 10) || 0), Math.max(0, Math.ceil(st.rows.length / PAGE) - 1));
    const statementPages = Math.ceil(st.rows.length / PAGE);
    const statementRows = st.rows.slice(statementPage * PAGE, (statementPage + 1) * PAGE);
    return page(req, res, {
      title: st.developer.name,
      nav: "deals",
      body: html`<header class="row between finance-page-head">${Kit.pageHeading({ title: `${L(lang, "كشف عمولات", "Commission statement")}: ${st.developer.name}`, glyph: "spreadsheet" })}${Kit.button({ href: `/app/commissions/developers/${st.developer.id}?format=xlsx`, variant: "quiet", icon: "spreadsheet", label: L(lang, "نزّل كشف Excel", "Download Excel statement"), data: { "statement-xlsx": "" } })}</header>
<section class="ui-kpis ui-kpis-wrap" data-statement-totals="${st.totals.outstanding}">
  ${isBlankFigure(money(st.totals.expected, lang)) ? "" : Ui.kpi({ label: L(lang, "متوقع", "Expected"), value: money(st.totals.expected, lang) })}
  ${isBlankFigure(money(st.totals.paid, lang)) ? "" : Ui.kpi({ label: L(lang, "اتدفع", "Paid"), value: money(st.totals.paid, lang) })}
  ${isBlankFigure(money(st.totals.outstanding, lang)) ? "" : Ui.kpi({ label: L(lang, "الباقي", "Outstanding"), value: money(st.totals.outstanding, lang) })}
</section>
${statementRows.length ? html`<section class="finance-grid commission-list">${statementRows.map((c) => html`<article class="finance-record ui-card" data-statement-commission="${c.id}">
  <header class="row between finance-record-head"><h3>${icon("deal", 17)} <a class="finance-record-link" href="/app/commissions/${c.id}">${dealLabel(c.deal_ref)}</a></h3>${badge(c, lang)}</header>
  <div class="ui-kpis ui-kpis-wrap finance-record-money">${Ui.kpi({ label: L(lang, "العمولة المتوقعة", "Expected commission"), value: tdMoney(c.expected_amount, lang) })}</div>
  ${Ui.recordFacts([[L(lang, "الوحدة", "Unit"), html`<bdi dir="ltr">${c.unit_code || dash}</bdi>`], [L(lang, "المشروع", "Project"), c.project_name || dash], [L(lang, "ميعاد الدفع", "Due"), html`<bdi dir="ltr">${day(c.due_on) === "—" ? dash : day(c.due_on)}</bdi>`], [L(lang, "المدفوع", "Paid"), tdMoney(c.paid_amount, lang)], [L(lang, "الفاتورة", "Invoice"), c.invoice_url ? html`<a href="${c.invoice_url}" target="_blank" rel="noopener noreferrer">${c.invoice_no || L(lang, "افتح الفاتورة", "Open invoice")}</a>` : c.invoice_no || dash]])}
</article>`)}</section>${statementPages > 1 ? html`<nav class="row finance-pager" data-pager aria-label="${L(lang, "صفحات الكشف", "Statement pages")}">${statementPage > 0 ? Kit.button({ href: `/app/commissions/developers/${st.developer.id}?page=${statementPage - 1}`, variant: "quiet", label: L(lang, "→ الأحدث", "← Newer") }) : ""}<span class="ui-muted">${statementPage + 1} / ${statementPages}</span>${statementPage < statementPages - 1 ? Kit.button({ href: `/app/commissions/developers/${st.developer.id}?page=${statementPage + 1}`, variant: "quiet", label: L(lang, "الأقدم ←", "Older →") }) : ""}</nav>` : ""}`
  : guidedEmpty({ symbol: "spreadsheet", title: L(lang, "مفيش عمولات للمطور ده", "No commissions for this developer"), text: L(lang, "الصفقات المسجلة على وحدات المشروع هتظهر هنا.", "Recorded deals on this project's units will appear here."), href: "/app/commissions?kind=developers&period=all", label: L(lang, "كل عمولات المطورين", "All developer commissions") })}`
    });
  });

  const showOne = async (req, res, notice = "", status = 200) => {
    const lang = langOf(req);
    const actor = req.session.broker;
    if (!isManager(actor)) return forbidden(req, res);
    const c = await Commissions.getCommission(pool, actor, req.params.id);
    if (!c) return res.status(404).type("text/plain").send(L(lang, "مش موجود", "Not found"));
    const base = `/app/commissions/${c.id}`;
    const field = (label, control) => Ui.field(label, control);
    const form = (action, inner, label, cls = "secondary") =>
      html`<form method="post" action="${base}" class="row"><input type="hidden" name="action" value="${action}"><input type="hidden" name="version" value="${c.version}">${inner}${Kit.button({ type: "submit", variant: cls === "secondary" ? "quiet" : "main", label, data: { "commission-action": action } })}</form>`;
    const open = C.OPEN.includes(c.status);
    return page(req, res, {
      title: dealLabel(c.deal_ref),
      nav: "deals",
      body: html`<header class="row between finance-page-head">${Kit.pageHeading({ title: `${dealLabel(c.deal_ref)} · ${c.unit_code || ""}`, glyph: "money" })}${badge(c, lang)}</header>
${notice}
<section class="ui-card commission-summary">
  <header class="row between finance-record-head"><h3>${icon("building", 17)} ${c.developer_name || L(lang, "عمولة مطور", "Developer commission")}</h3></header>
  <div class="ui-kpis ui-kpis-wrap finance-record-money">${Ui.kpi({ label: L(lang, "العمولة المتوقعة", "Expected commission"), value: money(c.expected_amount, lang), delta: c.rate_pct ? `${Number(c.rate_pct)}%` : "" })}</div>
  ${Ui.recordFacts([[L(lang, "المشروع", "Project"), c.project_name || dash], [L(lang, "السعر", "Price"), money(c.price, lang)], ...(c.invoice_no ? [[L(lang, "الفاتورة", "Invoice"), html`<span dir="ltr">${c.invoice_no}</span>`], [L(lang, "ميعاد الدفع", "Due"), html`<bdi dir="ltr">${day(c.due_on)}</bdi>`]] : []), ...(c.client_registered_on ? [[L(lang, "تسجيل العميل", "Client registered"), html`<bdi dir="ltr">${day(c.client_registered_on)}</bdi>`], ...(c.registration_expires_on ? [[L(lang, "صالح لحد", "Valid until"), html`<bdi dir="ltr">${day(c.registration_expires_on)}</bdi>`]] : [])] : [])])}
  ${c.invoice_url ? Kit.button({ href: c.invoice_url, variant: "quiet", cls: "finance-record-action", icon: "link", label: L(lang, "افتح الفاتورة", "Open invoice"), attrs: { target: "_blank", rel: "noopener noreferrer" } }) : ""}
  ${(c.payments || []).length ? html`<ul class="commission-payment-list" aria-label="${L(lang, "الدفعات المسجلة", "Recorded payments")}">${c.payments.map((p) => html`<li><bdi dir="ltr">${p.on}</bdi><strong>${money(p.amount, lang)}</strong></li>`)}</ul>` : ""}
</section>
<section class="ui-card stack commission-actions">
  <h2>${icon("money", 18)} ${L(lang, "إجراءات العمولة", "Commission actions")}</h2>
  ${c.status === "expected" ? form("claimable", "", html`${icon("check", 16)} ${L(lang, "بقت جاهزة للتحصيل", "Mark claimable")}`) : ""}
  ${["expected", "claimable"].includes(c.status) ? form("claim", html`${field(L(lang, "رقم الفاتورة", "Invoice number"), html`<input name="invoice_no" required maxlength="60" dir="ltr" size="10">`)}${field(L(lang, "لينك الفاتورة (اختياري)", "Invoice link (optional)"), html`<input name="invoice_url" type="url" inputmode="url" placeholder="https://" dir="ltr" size="20">`)}${field(L(lang, "تاريخ المطالبة (اختياري)", "Claim date (optional)"), html`<input type="date" name="claimed_on">`)}`, html`${icon("clipboard", 16)} ${L(lang, "سجّل المطالبة", "Record claim")}`) : ""}
  ${open ? form("payment", html`${field(L(lang, "المبلغ", "Amount"), html`<input name="amount" required inputmode="numeric" dir="ltr" size="10">`)}${field(L(lang, "تاريخ الدفع", "Payment date"), html`<input type="date" name="paid_on" value="${Stages.cairoDay()}">`)}<label class="ui-field commission-confirm"><input type="checkbox" name="confirm_over" value="1"><span>${L(lang, "أأكد المبلغ الأكبر من المتوقع", "I confirm an amount above the expected")}</span></label>`, html`${icon("money", 16)} ${L(lang, "سجّل دفعة", "Record a payment")}`) : ""}
  ${(c.payments || []).length ? form("remove_payment", html`${field(L(lang, "سبب الإلغاء", "Reason for removing it"), html`<input name="reason" required maxlength="300">`)}`, html`${icon("undo", 16)} ${L(lang, "امسح آخر دفعة", "Remove the last payment")}`) : ""}
  ${open ? form("postpone", html`<label>${L(lang, "تاريخ المتابعة", "Follow-up date")} <input type="date" name="remind_on" value="${c.remind_on ? day(c.remind_on) : ""}" required></label>`, L(lang, "أجل المتابعة", "Postpone follow-up")) : ""}
  ${form("registration", field(L(lang, "تاريخ تسجيل العميل", "Client registration date"), html`<input type="date" name="registered_on" required value="${c.client_registered_on ? day(c.client_registered_on) : ""}">`), html`${icon("calendar", 16)} ${L(lang, "احفظ تاريخ التسجيل", "Save registration date")}`)}
  ${form("expected", field(L(lang, "العمولة المتوقعة", "Expected commission"), html`<input name="amount" required inputmode="numeric" dir="ltr" size="10" value="${c.expected_amount}">`), html`${icon("edit", 16)} ${L(lang, "عدّل المتوقع", "Correct expected amount")}`)}
  ${c.status === "cancelled" ? form("reopen", "", html`${icon("undo", 16)} ${L(lang, "رجّعها", "Reopen")}`) : c.status !== "paid" ? form("cancel", "", html`${icon("stop", 16)} ${L(lang, "إلغاء", "Cancel")}`) : ""}
</section>
<p>${c.developer_id ? Kit.button({ href: `/app/commissions/developers/${c.developer_id}`, variant: "quiet", icon: "spreadsheet", label: L(lang, "كشف عمولات المطور", "Developer commission statement") }) : ""}</p>`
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
    if (out.error) return showOne(req, res, Kit.notice({ tone: "bad", text: errText(out, lang), data: { "commission-error": out.field || out.error } }), out.error === "conflict" ? 409 : 400);
    return res.redirect(303, `/app/commissions/${req.params.id}`);
  });

  web.post("/catalogue/projects/:id/commission-terms", async (req, res) => {
    const lang = langOf(req);
    const actor = req.session.broker;
    const out = await Commissions.saveTerms(pool, actor, req.params.id, req.body);
    if (out.error === "forbidden") return forbidden(req, res);
    if (out.error === "not_found") return res.status(404).type("text/plain").send(L(lang, "مش موجود", "Not found"));
    if (out.error) {
      return page(req, res, { title: L(lang, "شروط العمولة", "Commission terms"), body: termsSection(lang, req.params.id, req.body, Kit.notice({ tone: "bad", text: errText(out, lang), data: { "terms-error": out.field } })) }, 400);
    }
    return res.redirect(303, `/app/catalogue/projects/${req.params.id}?saved=1#commission-terms`);
  });
}

module.exports = { register, termsSection };
