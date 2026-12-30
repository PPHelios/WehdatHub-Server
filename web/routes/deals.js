// web/routes/deals.js — Deals on the web (Release 3 step 10): the list with the month's totals (managers: the agency's;
// a broker: their own share), recording a deal (from the lead page's "Record deal"), and a deal's page where the
// closing broker moves its status and a manager corrects the money. Writes go through services/deals.js with the
// version the page was opened at; a form saves once (its idem token).
"use strict";

const Kit = require("../views/kit");

const crypto = require("crypto");
const Deals = require("../../services/deals");
const { parseCommission } = require("../../lib/deals");
const DealMoney = require("../../services/dealMoney");
const { decimalAmount, moneyWords } = require("../../domain/dealMoney");
const Leases = require("../../services/leases");
const { inputFromForm: inputOf, correctionFrom } = require("../../lib/dealForm");
const Leads = require("../../services/leads");
const Stages = require("../../domain/leadStages");
const Card = require("../../domain/leadCard");
const Commission = require("../../domain/commission");
const { isAgencyOwner, isManager, canEditDeal } = require("../../lib/authz");
const { html } = require("../html");
const { icon } = require("../icons");
const Dash = require("../../services/dashboards");
const { emptyState, guidedEmpty } = require("../views/empty");
const Vis = require("../../lib/visibility");
const Ui = require("../views/ui");

const { L } = require("../../lib/copy");
const langOf = (req) => (req.session.broker.preferred_lang === "en" ? "en" : "ar");
const money = (n, lang) => Commission.money(n, lang);
const dash = html`<span class="ui-muted">—</span>`;
const cell = (n, lang) => (n === null || n === undefined ? dash : money(n, lang));
const TONE = { pending: "warn", signed: "info", paid: "ok", cancelled: "bad" };
const plainStatus = (status, lang) => Deals.statusLabel(status, lang).replace(/^\S+\s/u, "");
const dealBadge = (status, lang, partly = false) => partly
  ? html`<span class="ui-dot info">${L(lang, "اتحصل جزء", "Partly collected")}</span>`
  : html`<span class="ui-dot ${TONE[status] || ""}">${plainStatus(status, lang)}</span>`;

const columns = (rows, { title, lang }) => Ui.columns(rows, { title, lang, name: "deals-columns", heads: [L(lang, "الفترة", "Period"), title] });

const when = (d) => new Date(d).toISOString().slice(0, 10);

/** The optional buyer and seller commission boxes (the same on the new deal form and the manager's correction). */
const sideFields = (lang, v = {}) => html`<fieldset><legend>${L(lang, "مين بيدفع العمولة (اختياري)", "Who pays the commission (optional)")}</legend>
    <p class="muted">${L(lang, "لو الطرفين بيدفعوا، اكتب نصيب كل واحد بدل العمولة فوق.", "If both sides pay, enter each side here instead of the commission above.")}</p>
    <label>${L(lang, "المشتري: نسبة أو مبلغ", "Buyer: a % or an amount")}<input name="buyer_commission" value="${v.buyer_commission ?? ""}" placeholder="1% / 85000"></label>
    <label>${L(lang, "البائع: نسبة أو مبلغ", "Seller: a % or an amount")}<input name="seller_commission" value="${v.seller_commission ?? ""}" placeholder="1% / 85000"></label>
  </fieldset>`;

function dealMoneySection({ lang, endpoint, hidden, data, writable, manager, solo = false }) {
  const t = (ar, en) => L(lang, ar, en);
  const labels = { client: t("ليد", "Client"), buyer: t("مشتري", "Buyer"), seller: t("بائع", "Seller"), developer: t("مطور", "Developer"), other: t("جهة أخرى", "Other") };
  const form = (action, fields, button) => html`<form action="${endpoint}" method="post" class="row">${hidden}
    <input type="hidden" name="moneyAction" value="${action}">
    <input type="hidden" name="idem" value="${crypto.randomUUID()}">
    ${fields}${Kit.button({ type: "submit", label: button })}</form>`;
  const amountField = (value = "", required = true) => html`<label>${t("المبلغ", "Amount")} <input name="amount" inputmode="decimal" value="${value}" ${required ? "required" : ""}></label>`;
  const amount = (value) => html`<bdi dir="ltr">${value}</bdi>`;
  const due = (date) => html`<time dir="ltr" datetime="${date}">${date}</time>`;
  const owed = data.balances.some((row) => !row.commission_id && BigInt(row.outstanding_minor) > 0n);
  return html`<section class="ui-card deal-money" id="deal-money"><div class="ui-card-head"><h2>${solo ? t("التحصيل", "Collections") : t("التحصيل والصرف", "Collections and payouts")}</h2>
    ${writable && owed ? form("receive_all", "", t("اتحصل كله", "All received")) : ""}</div>
    ${writable ? html`<p class="muted">${solo ? t("الصفقة بتبقى «اتحصّلت» لوحدها لما كل المبلغ المتفق عليه يتحصّل.", "The deal turns Collected by itself once every agreed amount is collected.") : t("الصفقة بتبقى «اتحصّلت» لوحدها لما كل المبلغ المتفق عليه يوصل الشركة.", "The deal turns Collected by itself once every agreed amount reaches the office.")}</p>` : ""}
    ${(data.personal || []).map((row) => {
      const value = (minor) => moneyWords(`${decimalAmount(minor, row.currency)} ${row.currency}`, lang === "en");
      return html`<div class="stack deal-balance"><h3>${labels[row.payer]} · ${row.currency}</h3>
        ${Ui.recordFacts([
          [t("نصيبك المتفق عليه", "Your agreed earnings"), amount(value(row.earn_minor))],
          [t("جاهز للصرف", "Eligible for payout"), amount(value(row.eligible_minor))],
          [t("اتدفع لك", "Paid to you"), amount(value(row.paid_minor))],
          [t("معاك من التحصيل", "With you"), amount(value(row.with_broker_minor))],
          ...(row.scheduled_on ? [[t("ميعاد الصرف", "Scheduled payout"), due(row.scheduled_on)]] : [])
        ])}
        ${row.can_collect ? form("collect", html`<input type="hidden" name="balanceId" value="${row.id}">${amountField()}`, t("سجّل تحصيل", "Submit collection")) : ""}
      </div>`;
    })}
    ${data.balances.map((row) => {
      const moneyField = (minor) => moneyWords(`${decimalAmount(minor, row.currency)} ${row.currency}`, lang === "en");
      const balance = html`<input type="hidden" name="balanceId" value="${row.id}">`;
      const pending = (data.pending || []).filter((entry) => entry.balance_id === row.id);
      const allocations = (data.allocations || []).filter((entry) => entry.balance_id === row.id);
      const entries = (data.entries || []).filter((entry) => entry.balance_id === row.id);
      return html`<div class="stack deal-balance">
        <h3>${labels[row.payer]} · ${row.currency}</h3>
        ${Ui.recordFacts([
          [t("متفق عليه", "Agreed"), amount(moneyField(row.agreed_minor))],
          [solo ? t("اتحصّل", "Collected") : t("اتحصل في الشركة", "Received by office"), amount(moneyField(row.collected_minor))],
          ...(!solo || BigInt(row.with_brokers_minor || "0") > 0n ? [[t("مع البروكرز", "With brokers"), amount(moneyField(row.with_brokers_minor))]] : []),
          [t("المتبقي", "Outstanding"), amount(moneyField(row.outstanding_minor))],
          ...(row.due_on ? [[t("ميعاد التحصيل", "Collection due"), due(row.due_on)]] : []),
          ...(row.remind_on ? [[t("المتابعة", "Follow-up"), due(row.remind_on)]] : [])
        ])}
        ${writable ? html`${row.commission_id ? html`${Kit.button({ href: `/app/commissions/${row.commission_id}`, label: t("تحصيل عمولة المطور", "Open developer collection"), variant: "quiet" })}` : html`<details><summary>${t("التحصيل والمتابعة", "Collect or postpone")}</summary>
          ${form("collect", html`${balance}${amountField()}`, t("سجل التحصيل", "Record collection"))}
          ${form("postpone", html`${balance}<label>${t("تاريخ المتابعة", "Follow-up date")} <input type="date" name="remindOn" required></label>`, t("أجل المتابعة", "Postpone follow-up"))}
          ${form("set_due_date", html`${balance}<label>${t("ميعاد التحصيل المتفق عليه", "Agreed due date")} <input type="date" name="dueOn" value="${row.due_on || ""}" required></label>`, t("حدد ميعاد التحصيل", "Set collection due date"))}
        </details>`}
        ${solo ? "" : pending.map((entry) => html`<details><summary>${t("استلام من", "Confirm handover from")} ${entry.collector_name} · <b dir="ltr">${moneyField(entry.remaining_minor)}</b></summary>
          ${form("confirm", html`<input type="hidden" name="entryId" value="${entry.id}">${amountField(decimalAmount(entry.remaining_minor, row.currency))}
            <label>${t("تاريخ الاستلام", "Receipt date")} <input type="date" name="receivedOn"></label>`, t("أكد الاستلام", "Confirm handover"))}</details>`)}
        ${(!solo || BigInt(row.external_minor) > 0n) ? html`<details><summary>${solo ? t("سجل دفعة لمكتب خارجي", "Record external co-broker payout") : t("سجل دفعة", "Record payout")}</summary>
          ${form("pay", html`${balance}<label>${t("المستلم", "Payee")} <select name="brokerId">
            ${solo ? "" : allocations.map((allocation) => html`<option value="${allocation.broker_id}">${allocation.name} · ${moneyField(allocation.eligible_minor)}</option>`)}
            ${BigInt(row.external_minor) > 0n ? html`<option value="">${t("بروكر خارجي", "External broker")}</option>` : ""}
          </select></label>${amountField()}`, t("سجل الدفع", "Mark paid"))}
          ${solo ? "" : allocations.map((allocation) => form("schedule_payout", html`${balance}<input type="hidden" name="brokerId" value="${allocation.broker_id}">
            <label>${allocation.name} · ${t("ميعاد الصرف", "Payout date")} <input type="date" name="scheduledOn" value="${allocation.scheduled_on || ""}" required></label>`, t("حدد ميعاد الصرف", "Schedule payout")))}
          ${solo ? "" : allocations.filter((allocation) => manager && allocation.paid_minor === "0").map((allocation) => html`<details>
            <summary>${allocation.name} · ${t("تعديل النسبة للصفقة", "Override earnings rate")}${allocation.exception_reason ? ` · ${t("نسبة خاصة", "Exception")}` : ""}</summary>
            ${form("override_rate", html`${balance}<input type="hidden" name="brokerId" value="${allocation.broker_id}">
              <label>${t("النسبة (%)", "Rate (%)")} <input name="rate" inputmode="decimal" value="${allocation.rate_pct}" required></label>
              <label>${t("السبب", "Reason")} <input name="reason" value="${allocation.exception_reason || ""}" maxlength="300" required></label>`, t("احفظ النسبة الخاصة", "Save exception"))}
          </details>`)}
        </details>` : ""}
        ${manager && !row.commission_id && !row.entry_count ? html`<details><summary>${t("المبلغ المتفق عليه غلط؟", "Agreed amount wrong?")}</summary>
          ${form("void_balance", html`${balance}<label>${t("سبب الحذف", "Reason for removing")} <input name="reason" maxlength="300" required></label>`, t("امسح المبلغ المتفق عليه", "Remove this agreed amount"))}</details>` : ""}
        ${entries.length ? html`<details><summary>${solo && entries.every((entry) => entry.kind === "collection") ? t("تصحيح التحصيل", "Correct a receipt") : t("تصحيح التحصيل أو الدفع", "Correct a receipt or payout")}</summary>
          ${entries.map((entry) => html`<details><summary>${entry.kind === "collection" ? t("تحصيل", "Receipt") : t("صرف", "Payout")} · <b dir="ltr">${moneyField(entry.amount_minor)}</b> · ${entry.on_date}</summary>
            ${form("void_entry", html`<input type="hidden" name="entryId" value="${entry.id}">
              <label>${t("سبب الإلغاء", "Reason for voiding")} <input name="reason" maxlength="300" required></label>`, t("ألغي التسجيل", "Void entry"))}</details>`)}
        </details>` : ""}` : ""}
      </div>`;
    })}
    ${!solo && writable && manager && data.developerCommissionId && !data.balances.some((row) => row.commission_id) ?
      form("link_developer", "", t("اربط عمولة المطور بالصرف", "Enable developer commission payouts")) : ""}
    ${writable && manager ? html`<details><summary>${t("ضيف عمولة متفق عليها", "Add agreed commission")}</summary>
      ${form("add_balance", html`<label>${t("جهة الدفع", "Payer")} <select name="payer">${Object.entries(labels).map(([key, label]) => html`<option value="${key}">${label}</option>`)}</select></label>
        <label>${t("العملة", "Currency")} <select name="currency">${["EGP", "USD", "EUR"].map((currency) => html`<option value="${currency}">${currency}</option>`)}</select></label>
        ${amountField()}`, t("ضيف العمولة", "Add commission"))}</details>` : ""}
  </section>`;
}

const ERRORS = {
  lead_not_found: ["الليد مش موجود أو مش معاك.", "Lead not found or not yours."],
  forbidden: ["مش مسموح.", "Not allowed."],
  unit_not_found: ["كود الوحدة مش موجود.", "Unit code not found."],
  unit_currency_price_needed: ["سعر الوحدة بالدولار أو اليورو ومفيش سعر صرف. اكتب سعر الصفقة بالجنيه.", "The unit is priced in USD/EUR and no rate is set. Enter the deal price in EGP."],
  unit_not_active: ["الوحدة مش متاحة.", "The unit isn't active."],
  unit_not_yours: ["الوحدة مش بتاعتك؛ شيل علامة «اتباعت».", "The unit isn't yours; untick \"mark sold\"."],
  status_backwards: ["الصفقة مينفعش ترجع لورا. المدير بس يقدر يفتحها من جديد.", "A deal cannot go back. Only a manager can reopen it."],
  confirm_reopen: ["ده هيرجّع الصفقة لورا (وبيتسجل في سجل النشاط). علّم «أأكد» واحفظ تاني.", "This moves the deal back (and is written to the activity log). Tick \"I confirm\" and save again."],
  unit_conflict: ["الوحدة اتعدلت من مكان تاني؛ الصفقة متسجلتش. راجع وابعت تاني.", "The unit changed elsewhere; the deal wasn't saved. Check and send again."],
  price: ["اكتب السعر.", "Enter the price."],
  commission_missing: ["اكتب العمولة: نسبة (2%) أو مبلغ.", "Enter the commission: a % (2%) or an amount."],
  commission_pct: ["نسبة العمولة لازم تبقى بين 0 و 100.", "The commission % must be between 0 and 100."],
  commission_amount: ["مبلغ العمولة غلط.", "The commission amount is wrong."],
  commission_over_price: ["العمولة أكبر من السعر.", "The commission is more than the price."],
  external_over_total: ["نصيب البروكر الخارجي أكبر من العمولة.", "The external share is more than the commission."],
  external_pct: ["نسبة البروكر الخارجي غلط.", "The external % is wrong."],
  split_pct: ["نسبة الزميل لازم تبقى بين 0 و 100.", "The colleague's % must be between 0 and 100."],
  split_total: ["التقسيم لازم يسيب نصيب للي قفل الصفقة.", "The split must leave a share for the closing broker."],
  split_duplicate: ["الزميل متكرر.", "The colleague is listed twice."],
  broker_not_found: ["البروكر مش موجود.", "Broker not found."],
  status: ["حالة غير معروفة.", "Unknown status."],
  money_balance_locked: ["في عمولات مسجلة للصفقة. راجع التحصيل والصرف قبل التعديل.", "This deal has recorded commission. Review collections and payouts before changing it."],
  status_from_money: ["«اتحصّلت» بتتحدد من التحصيل: سجل التحصيل أو دوس «اتحصل كله».", "Collected follows the money: record the collection or press All received."],
  commission_side: ["عمولة المشتري أو البائع غلط: اكتب نسبة (2%) أو مبلغ.", "The buyer or seller commission is wrong: enter a % (2%) or an amount."],
  not_found: ["مش موجود.", "Not found."]
};
const errorText = (code, lang) => (ERRORS[code] ? ERRORS[code][lang === "en" ? 1 : 0] : require("../../lib/errorText").ofOrGeneric(code, lang));

async function colleagues(pool, broker) {
  const { rows } = await pool.query("SELECT id, name FROM brokers WHERE agency_id = $1 AND is_active ORDER BY name", [broker.agency_id]);
  return rows;
}

function moneyOverview(lang, summary, goal, ownTarget, defaults, { drill = false, solo = false } = {}) {
  const l = (ar, en) => L(lang, ar, en);
  const n = (v) => (Number.isFinite(Number(v)) ? Number(v).toLocaleString("en-US") : v);
  const prog = (label, value, of, unit = "") => html`<div class="ui-prog"><span>${label}</span><b dir="ltr">${n(value)}${unit}${of ? html` / ${n(of)}${unit}` : ""}</b>${of ? html`<progress aria-label="${label}" max="${Number(of)}" value="${Math.min(Number(value) || 0, Number(of))}"></progress>` : ""}</div>`;
  return html`<section class="ui-deals ui-card stack" id="money-overview">
    <div class="ui-card-head"><h2>${l("فلوس الشهر ده", "Money this month")}</h2></div>
    ${goal.deals || goal.target_deals || Number(goal.commission) || goal.target_commission ? html`<div class="ui-progs">
      ${prog(l("الصفقات المحسوبة", "Deals counted"), goal.deals, goal.target_deals)}
      ${prog(l("العمولة اللي اتجابت", "Commission brought"), goal.commission, goal.target_commission, " EGP")}</div>` : ""}
    ${ownTarget ? html`<details><summary>${l("هدفي الشخصي", "My personal target")}</summary>
      <form method="post" action="/app/deals/money-target" class="row">
        <label>${l("عدد الصفقات", "Deals a month")} <input name="deals" value="${ownTarget.target_deals ?? ""}" inputmode="numeric"></label>
        <label>${l("العمولة (جنيه)", "Commission brought (EGP)")} <input name="commission" value="${ownTarget.target_commission ?? ""}" inputmode="numeric" dir="ltr" data-money></label>
        ${Kit.button({ type: "submit", label: l("احفظ الهدف", "Save target") })}
      </form></details>` : ""}
    ${defaults ? html`<details><summary>${l("إعدادات العمولة", "Commission defaults")}</summary>
      <form method="post" action="/app/deals/finance-defaults" class="row">
        ${[["resale", l("بيع ريسيل", "Resale")], ["rental", l("إيجار", "Rental")], ["developer", l("بيع مطور", "Developer sale")]]
          .map(([key, label]) => html`<label>${label} <input name="${key}" value="${defaults.presets[key] || ""}" placeholder="2%"></label>`)}
        ${solo ? "" : html`<label>${l("نسبة نصيب البروكر (%)", "Default broker earnings rate (%)")} <input name="defaultRate" inputmode="decimal" value="${defaults.defaultRate ?? ""}"></label>`}
        ${Kit.button({ type: "submit", label: l("احفظ الإعدادات", "Save defaults") })}
      </form></details>` : ""}
    ${[[summary.received, solo ? l("تحصيلك", "Your collections") : l("تحصيل الشركة", "Agency collections"), "received"],
       [summary.paid, solo ? l("مدفوعات لمكاتب خارجية", "External payouts") : summary.scope === "agency" ? l("مدفوعات الشركة", "Agency payouts") : l("اتدفع لك", "Paid to you"), "paid"],
       ...(solo ? [] : [[summary.with_brokers, summary.scope === "agency" ? l("تحصيل الشهر لسه مع البروكرز", "This month's collections still with brokers") : l("تحصيل الشهر لسه معاك", "This month's collections still with you")]])]
      .filter(([figure]) => figure?.original.length).map(([figure, label, metric]) => html`<div class="stack ui-money-fig">
        <div class="ui-mini-head"><span>${label}</span>${drill && metric ? Kit.button({ href: `/app/deals/cash?metric=${metric}&from=${summary.from}&to=${summary.to}`, variant: "quiet", size: "sm", label: `${l("افتح القايمة بالتواريخ", "Open the dated list")} ›`, data: { "money-drill": metric } }) : ""}</div>
        <p dir="${lang === "en" ? "ltr" : "auto"}" class="ui-money-total">${moneyWords(figure.original.join(" + ") || "0 EGP", lang === "en")}
          ${figure.egp.missing.length ? l("· تقدير الجنيه ناقص", "· EGP estimate incomplete")
            : figure.original.length && figure.original.join(" + ") !== figure.egp.display ? `≈ ${moneyWords(figure.egp.display, lang === "en")}` : ""}</p>
        ${Object.keys(figure.amounts).map((currency) => {
          const weeks = figure.weekly.filter((row) => row.currency === currency);
          return weeks.length > 1 ? html`<div><span class="ui-muted ui-small" dir="ltr">${currency} · ${l("أسبوع", "Week")}</span>${columns(weeks.map((row) => ({ label: String(row.week + 1), value: Number(row.amount), text: `${row.amount} ${currency}` })), { title: `${label} · ${currency}`, lang })}</div>` : "";
        })}
      </div>`)}
  </section>`;
}

function register(web, { pool, page, assets }) {
  /* The list and the month's totals */
  web.get("/deals", async (req, res) => {
    const lang = langOf(req);
    const { broker } = req.session;
    const manager = isManager(broker);
    const solo = broker.workspace?.mode === "solo";
    const n = Math.max(0, parseInt(req.query.page, 10) || 0);
    const counted = req.query.counted === "1";
    const home = counted && ["primary", "resale", "leases"].includes(req.query.home) ? req.query.home : null;
    const closingScope = home ? require("../../services/today").homeScope(broker, req.query.scope) : null;
    if (home && closingScope !== req.query.scope) return res.sendStatus(403);
    const scope = home ? {
      params: { home, scope: closingScope },
      name: closingScope === "me" ? L(lang, "أنا", "Me") : closingScope === "team" ? L(lang, "الفريق", "Team") : ""
    } : counted ? await Dash.drillScope(pool, broker, req.query) : null;
    if (counted && !scope) return res.sendStatus(403);
    const interval = counted ? Dash.periodInterval({ from: String(req.query.from || ""), to: String(req.query.to || "") }) : null;
    if (counted && (interval.error || !req.query.from || !req.query.to)) return res.status(422).send(L(lang, "الفترة غير صحيحة", "Invalid date range"));
    const status = Deals.STATUSES.includes(req.query.status) ? req.query.status : null;
    const q = !counted ? String(req.query.q || "").trim().slice(0, 60) : "";
    const brokerFilter = !counted && manager && !solo && /^[0-9a-f-]{36}$/i.test(String(req.query.broker || "")) ? String(req.query.broker) : null;
    const source = counted && req.query.source ? String(req.query.source).slice(0, 60) : null;
    const params = counted ? { counted: "1", from: interval.since.toISOString(), to: interval.until.toISOString(), ...scope.params, ...(source ? { source } : {}) } : {};
    if (status) params.status = status;
    if (q) params.q = q;
    if (brokerFilter) params.broker = brokerFilter;
    const pageLink = page => `/app/deals?${new URLSearchParams({ ...params, page })}`;
    const { rows, more } = await Deals.listDeals(pool, broker, { status, q, brokerId: brokerFilter, offset: n * 20,
      closedOnly: counted, closerIds: scope?.ids, closingScope,
      dealType: home ? (home === "leases" ? "rent" : "sale") : null,
      market: home && home !== "leases" ? home : null, from: params.from, to: params.to, source });
    const teamList = !counted && manager && !solo ? await colleagues(pool, broker) : [];
    const dealFilters = !counted ? Ui.filterBar({
      action: "/app/deals",
      cls: "deal-filter",
      data: { "deal-filters": "" },
      fields: [
        Ui.field(L(lang, "بحث", "Search"), html`<input name="q" value="${q}" placeholder="${L(lang, "D-0001 / كود وحدة / اسم عميل", "D-0001 / unit code / client")}">`),
        Ui.field(L(lang, "الحالة", "Status"), html`<select name="status"><option value="">${L(lang, "الكل", "All")}</option>${Deals.STATUSES.map((s) => html`<option value="${s}"${status === s ? html` selected` : ""}>${plainStatus(s, lang)}</option>`)}</select>`),
        ...(!solo && manager && teamList.length ? [Ui.field(L(lang, "البروكر", "Broker"), html`<select name="broker"><option value="">${L(lang, "الكل", "All")}</option>${teamList.map((b) => html`<option value="${b.id}"${brokerFilter === b.id ? html` selected` : ""}>${b.name}</option>`)}</select>`)] : [])
      ],
      submit: L(lang, "تصفية", "Filter")
    }) : "";
    const homeLabel = home && { primary: L(lang, "مبيعات برايمري", "Primary sales"), resale: L(lang, "مبيعات ريسيل", "Resale sales"), leases: L(lang, "عقود إيجار", "Leases signed") }[home];
    const dateLabel = counted ? L(lang, "تاريخ الاحتساب", "Counted on") : L(lang, "التاريخ", "Closed");
    const totals = counted ? [] : await Deals.monthlyTotals(pool, broker);
    const month = new Intl.DateTimeFormat(lang === "en" ? "en" : "ar-EG-u-nu-latn", { month: "short", year: "numeric", timeZone: "UTC" });
    const monthLabel = (key) => month.format(new Date(`${key}-01T00:00:00Z`));
    const overview = req.query.money === "1" ? await Promise.all([
      DealMoney.monthlySummary(pool, broker), require("../../services/targets").summary(pool, broker, { group: true }),
      isAgencyOwner(broker) ? require("../../services/targets").summary(pool, broker) : null,
      isAgencyOwner(broker) ? DealMoney.financeDefaults(pool, broker) : null
    ]) : null;
    return page(req, res, {
      title: L(lang, "الصفقات", "Deals"),
      nav: "deals",
      body: html`${Ui.pageHeading({ title: L(lang, "الصفقات", "Deals"), glyph: "deal", actions: html`${Kit.button({ href: "/app/deals?money=1#money-overview", variant: "quiet", icon: "chart", label: L(lang, "فلوس الشهر ده", "Money this month") })}${Kit.button({ href: "/app/deals/new", icon: "plus", label: L(lang, "سجّل صفقة", "Record deal") })}` })}
${overview ? moneyOverview(lang, ...overview, { drill: isAgencyOwner(broker), solo: broker.workspace?.mode === "solo" }) : ""}
${counted ? html`<section class="ui-card" data-counted-deals><h2>${homeLabel || L(lang, "الصفقات المحتسبة", "Counted deals")} · ${scope.name || (solo ? L(lang, "كل صفقاتك", "All your deals") : L(lang, "كل الشركة", "Whole agency"))}${source ? html` · ${source === "—" ? L(lang, "من غير مصدر", "No source") : Stages.sourceLabel(source, lang)}` : ""}</h2>
<p><bdi dir="ltr">${Stages.cairoDay(interval.since)} – ${Stages.cairoDay(new Date(interval.until.getTime() - 1))}</bdi> · ${L(lang, "حسب تاريخ احتساب الصفقة", "By date counted")}</p>
${Kit.button({ href: "/app/deals", variant: "quiet", label: L(lang, "كل الصفقات", "All deals") })}</section>` : html`<section class="ui-deals ui-card" id="totals"><div class="ui-card-head"><h2>${icon("chart", 18)} ${manager ? L(lang, "إجمالي الشهور", "Monthly totals") : L(lang, "نصيبك كل شهر", "Your share per month")}</h2></div>
${totals.length
  ? html`<div class="ui-kpis ui-kpis-wrap ui-metrics">${Ui.kpi({ label: L(lang, `صفقات ${monthLabel(totals[0].month)}`, `Deals in ${monthLabel(totals[0].month)}`), value: totals[0].deals })}${manager
      ? html`${Ui.kpi({ label: L(lang, "العمولة", "Commission"), value: money(totals[0].commission, lang) })}${Ui.kpi({ label: solo ? L(lang, "الصافي", "Net") : L(lang, "للشركة", "Agency"), value: money(totals[0].agency, lang) })}`
      : Ui.kpi({ label: L(lang, "نصيبك", "Your share"), value: money(totals[0].mine, lang) })}</div>
${totals.length > 1 ? columns([...totals].reverse().map((t) => ({ label: monthLabel(t.month), value: manager ? t.commission : t.mine, text: money(manager ? t.commission : t.mine, lang) })), { title: manager ? L(lang, "العمولة كل شهر", "Commission per month") : L(lang, "نصيبك كل شهر", "Your share per month"), lang }) : ""}
<details class="finance-monthly-table"><summary>${L(lang, "تفاصيل الإجمالي بالشهر", "Monthly breakdown")}</summary>
${Ui.table({ head: [L(lang, "الشهر", "Month"), L(lang, "صفقات", "Deals"), ...(manager ? [L(lang, "إجمالي البيع", "Volume"), L(lang, "العمولة", "Commission"), L(lang, "خارجي", "External"), solo ? L(lang, "الصافي", "Net") : L(lang, "للشركة", "Agency")] : [L(lang, "نصيبك", "Your share")])],
    body: totals.map((t) => html`<tr><td class="primary">${t.month}</td><td class="num" data-label="${L(lang, "صفقات", "Deals")}">${t.deals}</td>${manager
      ? html`<td class="num" data-label="${L(lang, "إجمالي البيع", "Volume")}">${cell(t.volume, lang)}</td><td class="num" data-label="${L(lang, "العمولة", "Commission")}">${cell(t.commission, lang)}</td><td class="num" data-label="${L(lang, "خارجي", "External")}">${cell(t.external, lang)}</td><td class="num" data-label="${solo ? L(lang, "الصافي", "Net") : L(lang, "للشركة", "Agency")}">${cell(t.agency, lang)}</td>`
      : html`<td class="num" data-label="${L(lang, "نصيبك", "Your share")}">${cell(t.mine, lang)}</td>`}</tr>`) })}</details>`
  : guidedEmpty({ symbol: "deal", title: L(lang, "مفيش صفقات لسه.", "No deals yet."), text: L(lang, "ابدأ بتحديد الليد والوحدة.", "Start by choosing the client and unit."), href: "/app/deals/new", label: L(lang, "سجّل صفقة", "Record deal") })}
</section>`}
${dealFilters}
${rows.length
  ? html`<section aria-labelledby="deals-list-title">
    <div class="ui-card-head"><h2 id="deals-list-title">${L(lang, "سجل الصفقات", "Deal records")}</h2></div>
    <div class="finance-grid">${rows.map((d) => {
      const ref = Deals.refLabel(d.ref);
      // Team Home has the same limited fields as the mobile team drill-down.
      if (closingScope === "team") return html`<article class="ui-card finance-record" data-team-closing>
        <header class="row between"><bdi>${ref}</bdi>${dealBadge(d.status, lang, d.partly_collected)}</header>
        <p>${d.closing_broker_name || dash} · <bdi>${d.unit_code || dash}</bdi></p>
        <bdi>${Stages.cairoDay(new Date(d.counted_at))}</bdi></article>`;
      const client = d.client_name || (d.lead_ref ? Card.refLabel(d.lead_ref) : ref);
      return html`<article class="ui-card finance-record">
        <header class="row between finance-record-head"><div><span class="ui-card-sub" dir="ltr">${ref}</span><h3 dir="auto">${client}</h3></div>${dealBadge(d.status, lang, d.partly_collected)}</header>
        ${Ui.kpi({ label: manager ? L(lang, "العمولة", "Commission") : L(lang, "نصيبك", "Your share"), value: cell(manager ? d.commission_total : d.my_share, lang) })}
        ${Ui.recordFacts([
          [L(lang, "الوحدة", "Unit"), html`<bdi dir="ltr">${d.unit_code || dash}</bdi>`],
          [dateLabel, html`<bdi dir="ltr">${counted ? Stages.cairoDay(new Date(d.counted_at)) : when(d.closed_at)}</bdi>`],
          [L(lang, "السعر", "Price"), cell(d.price, lang)],
          ...(manager && !solo ? [[L(lang, "اللي قفل", "Closed by"), d.closing_broker_name || dash], ...(d.my_share === null || d.my_share === undefined ? [] : [[L(lang, "نصيبك", "Your share"), cell(d.my_share, lang)]])] : [])
        ])}
        <footer>${Kit.button({ href: `/app/deals/${ref}`, variant: "quiet", icon: "deal", label: L(lang, "تفاصيل الصفقة", "Deal details"), attrs: { "aria-label": `${L(lang, "تفاصيل الصفقة", "Deal details")} ${ref}` } })}</footer>
      </article>`;
    })}</div>
    ${n || more ? html`<nav class="row finance-pagination" aria-label="${L(lang, "صفحات الصفقات", "Deal pages")}">${n > 0 ? Kit.button({ href: pageLink(n - 1), variant: "quiet", label: L(lang, "الأحدث", "Newer") }) : ""}<span>${L(lang, "صفحة", "Page")} ${n + 1}</span>${more ? Kit.button({ href: pageLink(n + 1), variant: "quiet", label: L(lang, "الأقدم", "Older") }) : ""}</nav>` : ""}
  </section>`
  : counted || status || n ? guidedEmpty({ symbol: "funnel", title: L(lang, "مفيش صفقات هنا", "No deals here"), text: L(lang, "راجع الفترة أو اعرض كل الصفقات.", "Review the date range or show all deals."), href: n ? pageLink(0) : "/app/deals", label: n ? L(lang, "أول صفحة", "First page") : L(lang, "كل الصفقات", "All deals") }) : ""}
<p class="muted ui-small">${L(lang, "تقدر كمان تسجل الصفقة من صفحة الليد.", "You can also record the deal from the client's page.")}</p>`
    });
  });

  // The dated list behind a money total (the app's CashActivity screen: GET /api/v1/deals/cash-activity). Agency owner only, like the app.
  web.get("/deals/cash", async (req, res) => {
    const lang = langOf(req);
    const { broker } = req.session;
    const solo = broker.workspace?.mode === "solo";
    if (!isAgencyOwner(broker)) return res.sendStatus(403);
    const metric = ["received", "paid"].includes(req.query.metric) ? req.query.metric : !req.query.metric ? "received" : "";
    const nowDay = Stages.cairoDay(new Date());
    const [yy, mm] = nowDay.split("-").map(Number);
    const defaultFrom = `${nowDay.slice(0, 8)}01`;
    const defaultTo = `${mm === 12 ? yy + 1 : yy}-${String(mm === 12 ? 1 : mm + 1).padStart(2, "0")}-01`;
    const fromQ = req.query.from || defaultFrom;
    const toQ = req.query.to || defaultTo;
    const range = require("../../domain/assistantRouter").resolveInterval({ from: fromQ, to: toQ, maxDays: require("../../domain/assistantRouter").MAX_FILTER_DAYS });
    if (!metric || range.error) return res.sendStatus(422);
    const offset = Math.min(10000, Math.max(0, parseInt(req.query.offset, 10) || 0));
    const out = await require("../../services/homePerformance").cashActivity(pool, broker, { from: range.from.toISOString(), to: range.to.toISOString() }, { metric, offset });
    const here = (o) => `/app/deals/cash?metric=${metric}&from=${encodeURIComponent(fromQ)}&to=${encodeURIComponent(toQ)}&offset=${o}`;
    const totalByCur = new Map();
    for (const row of out.items) totalByCur.set(row.currency, (totalByCur.get(row.currency) || 0) + (Number(row.amount) || 0));
    const totalText = [...totalByCur.entries()].map(([c, v]) => require("../../domain/describe").money(Math.round(v), lang, c)).join(" · ");
    return page(req, res, {
      title: metric === "received" ? L(lang, "التحصيل", "Collections") : L(lang, "المدفوعات", "Payouts"),
      nav: "deals",
      body: html`${Ui.pageHeading({ title: metric === "received" ? (solo ? L(lang, "تحصيلك", "Your collections") : L(lang, "تحصيل الشركة", "Agency collections")) : (solo ? L(lang, "مدفوعاتك", "Your payouts") : L(lang, "مدفوعات الشركة", "Agency payouts")), glyph: "chart", back: { href: "/app/deals", label: L(lang, "الصفقات", "Deals") } })}
<p class="muted"><bdi dir="ltr">${String(fromQ).slice(0, 10)} → ${String(toQ).slice(0, 10)}</bdi>${totalText ? html` · <strong>${totalText}</strong>` : ""}</p>
${out.items.length
  ? html`<ul class="list finance-grid" data-cash-list>${out.items.map((row) => html`<li class="ui-card finance-record">${Ui.kpi({ label: row.day, value: html`<bdi>${require("../../domain/describe").money(Math.round(Number(row.amount) || 0), lang, row.currency)}</bdi>` })}${Kit.button({ href: `/app/deals/${Deals.refLabel(row.ref)}`, variant: "quiet", icon: "deal", label: Deals.refLabel(row.ref) })}</li>`)}</ul>`
  : emptyState({ lang, text: L(lang, "مفيش حركات في الفترة دي.", "No entries in this period."), retry: false })}
<p class="row finance-pagination">${offset > 0 ? Kit.button({ href: here(Math.max(0, offset - 30)), variant: "quiet", label: L(lang, "→ الأحدث", "← Newer") }) : ""} ${out.more ? Kit.button({ href: here(offset + 30), variant: "quiet", label: L(lang, "الأقدم ←", "Older →") }) : ""}</p>
`
    });
  });

  web.post("/deals/money-target", async (req, res) => {
    const actor = req.session.broker;
    if (!isAgencyOwner(actor)) return res.sendStatus(403);
    const result = await require("../../services/targets").setTarget(pool, actor, actor.id, req.body || {});
    if (!result.ok) return res.status(422).send(L(langOf(req), "راجع أرقام الهدف.", "Check the target amounts."));
    return res.redirect(303, "/app/deals?money=1#money-overview");
  });
  web.post("/deals/finance-defaults", async (req, res) => {
    const result = await DealMoney.financeDefaults(pool, req.session.broker, req.body || {});
    if (!result.ok) return res.sendStatus(result.error === "forbidden" ? 403 : 422);
    return res.redirect(303, "/app/deals?money=1#money-overview");
  });

  /* Recording a deal */
  /** Suggestions for the client and unit boxes: the broker's open leads and active units (a manager's: the agency's). */
  async function pickers(db, broker) {
    const { rows } = await Leads.listLeads(db, broker, { limit: 100 });
    const leads = rows.filter((x) => !Stages.isClosed(x.stage));
    const units = (
      await db.query(
        `SELECT code, title, compound, location, price_display FROM listings
          WHERE ${Vis.units("listings")} AND agency_id = $1 AND status = 'active' AND ($2::uuid IS NULL OR broker_id = $2) ORDER BY updated_at DESC LIMIT 200`,
        [broker.agency_id, isManager(broker) ? null : broker.id]
      )
    ).rows;
    return { leads, units };
  }

  /** The tick a "confirm if you want to continue" warning asks for; ticks already given are carried along. */
  const CONFIRM_FIELD = { duplicate_live_unit: "confirm_duplicate", lead_other_unit_live: "confirm_lead_second_unit" };
  const confirmBoxes = (body, warning, lang) => Object.entries(CONFIRM_FIELD).map(([code, field]) => code === warning
    ? html`<label class="check"><input type="checkbox" name="${field}" value="1" required> ${L(lang, "أيوه، كمّل", "Yes, continue")}</label>`
    : body?.[field] === "1" ? html`<input type="hidden" name="${field}" value="1">` : "");

  async function form(req, res, { values = {}, notice = null, status = 200, warning = null } = {}) {
    const lang = langOf(req);
    const { broker } = req.session;
    const manager = isManager(broker);
    const solo = broker.workspace?.mode === "solo";
    const team = await colleagues(pool, broker);
    const v = { lead: req.query.lead || "", unit: req.query.unit || "", mark_sold: "0", status: "signed", ...values };
    const lead = v.lead ? await Leads.getLead(pool, broker, v.lead) : null;
    const picks = await pickers(pool, broker);
    const { presets } = await DealMoney.financeDefaults(pool, broker);
    return page(req, res, {
      title: L(lang, "صفقة جديدة", "New deal"),
      nav: "deals",
      body: html`<div class="ui-form-col wide">${Ui.pageHeading({ title: L(lang, "صفقة جديدة", "New deal"), glyph: "deal" })}
${notice ? Kit.notice({ tone: "bad", text: notice }) : ""}
<form method="post" action="/app/deals/new" class="ui-card stack deal-form">
  <input type="hidden" name="_csrf" value="${req.session.csrf}"><input type="hidden" name="idem" value="${v.idem || crypto.randomBytes(8).toString("hex")}">
  <label>${L(lang, "الليد", "Lead")}<input name="lead" required dir="ltr" value="${v.lead}" list="deal-leads" autocomplete="off" placeholder="${L(lang, "اكتب الاسم أو L-…", "Type a name or L-…")}"></label>
  <datalist id="deal-leads">${picks.leads.map((x) => html`<option value="${Card.refLabel(x.ref)}">${Card.displayName(x, lang)}</option>`)}</datalist>
  ${lead ? html`<p class="muted">${Card.displayName(lead, lang)}</p>` : ""}
  <label>${L(lang, "كود الوحدة", "Unit code")}<input name="unit" dir="ltr" value="${v.unit}" list="deal-units" autocomplete="off"></label>
  <datalist id="deal-units">${picks.units.map((u) => html`<option value="${u.code}">${[u.title || u.compound || u.location, u.price_display].filter(Boolean).join(" · ")}</option>`)}</datalist>
  <label>${L(lang, "النوع", "Type")}<select name="deal_type"><option value="">${L(lang, "زي الوحدة", "As the unit")}</option><option value="sale"${v.deal_type === "sale" ? html` selected` : ""}>${L(lang, "بيع", "Sale")}</option><option value="rent"${v.deal_type === "rent" ? html` selected` : ""}>${L(lang, "إيجار", "Rent")}</option></select></label>
  <label>${L(lang, "السعر (سيبه فاضي لسعر الوحدة)", "Price (leave empty to use the unit's price)")}<input name="price" inputmode="decimal" data-money value="${v.price || ""}" placeholder="${L(lang, "8.5 مليون", "8.5M")}"></label>
  <label>${L(lang, "العمولة: نسبة أو مبلغ", "Commission: a % or an amount")}<input name="commission" list="deal-fee-presets" value="${v.commission || ""}" placeholder="2% / 170000"></label>
  <datalist id="deal-fee-presets">${[["resale", L(lang, "بيع ريسيل", "Resale")], ["rental", L(lang, "إيجار", "Rental")], ["developer", L(lang, "بيع مطور", "Developer sale")]]
    .filter(([key]) => presets[key]).map(([key, label]) => html`<option value="${presets[key]}">${label}</option>`)}</datalist>
  ${sideFields(lang, v)}
  <fieldset><legend>${L(lang, "بروكر خارجي (اختياري)", "External co-broker (optional)")}</legend>
    <label>${L(lang, "نصيبه: نسبة من العمولة أو مبلغ", "Their share: a % of the commission or an amount")}<input name="external" value="${v.external || ""}" placeholder="10% / 20000"></label>
    <label>${L(lang, "اسمه", "Name")}<input name="external_name" maxlength="120" value="${v.external_name || ""}"></label>
  </fieldset>
  ${solo ? "" : html`<fieldset><legend>${L(lang, "تقسيم مع زميل (اختياري)", "Split with a colleague (optional)")}</legend>
    <label>${L(lang, "الزميل", "Colleague")}<select name="split_with"><option value="">—</option>${team
      .filter((b) => b.id !== broker.id)
      .map((b) => html`<option value="${b.id}"${v.split_with === b.id ? html` selected` : ""}>${b.name}</option>`)}</select></label>
    <label>${L(lang, "نصيبه % (الباقي ليك)", "Their % (the rest is yours)")}<input name="split_pct" inputmode="decimal" value="${v.split_pct || ""}" placeholder="40"></label>
  </fieldset>`}
  ${manager && !solo
    ? html`<label>${L(lang, "اللي قفل الصفقة", "Closing broker")}<select name="closing_broker">${team.map((b) => html`<option value="${b.id}"${(v.closing_broker || broker.id) === b.id ? html` selected` : ""}>${b.name}</option>`)}</select></label>`
    : ""}
  <input type="hidden" name="finance_draft" value="1">
  <label>${L(lang, "الحالة", "Status")}<select name="status">${["pending", "signed"].map((s) => html`<option value="${s}"${v.status === s ? html` selected` : ""}>${s === "pending" ? L(lang, "مسودة", "Draft") : plainStatus(s, lang)}</option>`)}</select></label>
  <label class="check"><input type="checkbox" name="mark_sold" value="1"${v.mark_sold === "1" ? html` checked` : ""}> ${solo ? L(lang, "علّم الوحدة اتباعت", "Mark the unit sold") : L(lang, "علّم الوحدة اتباعت (لو بتاعتك)", "Mark the unit sold (if it's yours)")}</label>
  <label>${L(lang, "ملاحظات", "Notes")}<textarea name="notes" maxlength="1000">${v.notes || ""}</textarea></label>
  <p class="muted">${L(lang, "المسودة بتسيب الليد والوحدة زي ما هما. بعد تأكيد التوقيع الديل بيتقفل والليد بيتسجّل إنه اشترى.", "A draft leaves the client and unit as they are. Confirming the signing marks the client Won.")}</p>
  ${confirmBoxes(values, warning, lang)}
  <div class="ui-notice info stack" data-split-preview role="status" hidden></div>
  ${Kit.button({ type: "submit", label: L(lang, "سجل الصفقة", "Save the deal"), data: { "tg-main": "" } })}
</form>
${assets ? html`<script src="${assets.url("dealSplit.js")}" defer></script>` : ""}
</div>`
    }, status);
  }

  web.get("/deals/new", (req, res) => form(req, res));

  web.post("/deals/new", async (req, res) => {
    const lang = langOf(req);
    const { broker } = req.session;
    const input = inputOf(req.body, broker);
    if (!input.mode && !input.sides && input.status !== "pending") return form(req, res, { values: req.body, notice: errorText("commission_missing", lang), status: 422 });
    const idem = /^[0-9a-f]{16}$/.test(String(req.body.idem || "")) ? `web:${broker.id}:${req.body.idem}` : null;
    const r = await Deals.createDeal(pool, broker, input, { idemKey: idem });
    if (r.ok) return res.redirect(303, `/app/deals/${Deals.refLabel(r.deal.ref)}?saved=1`);
    if (r.warning) {
      const refs = (r.deals || []).map((d) => d.ref).filter(Boolean).join(", ");
      const msg = `${errorText(r.warning, lang)}${refs ? ` (${refs})` : ""}`;
      return form(req, res, { values: req.body, notice: msg, status: 409, warning: r.warning });
    }
    return form(req, res, { values: req.body, notice: errorText(r.error, lang), status: r.error === "forbidden" ? 403 : r.error === "unit_conflict" ? 409 : 422 });
  });

  /* A deal's page */
  async function dealPage(req, res, deal, { notice = null, status = 200, warning = null } = {}) {
    const lang = langOf(req);
    const { broker } = req.session;
    const manager = isManager(broker);
    const solo = broker.workspace?.mode === "solo";
    const editable = canEditDeal(broker, deal);
    const leasePrompt = editable ? await Leases.promptFor(pool, broker, deal) : null;
    const hidden = html`<input type="hidden" name="_csrf" value="${req.session.csrf}"><input type="hidden" name="version" value="${deal.version}">`;
    const endpoint = `/app/deals/${Deals.refLabel(deal.ref)}`;
    const operator = await DealMoney.canRecordMoney(pool, broker);
    const balances = await (operator ? DealMoney.listBalances : DealMoney.listPersonalBalances)(pool, broker, deal.id);
    const dealMoney = balances.ok && (operator || balances.personal?.length) ? dealMoneySection({
      lang, endpoint, hidden, data: balances, manager, solo: broker.workspace?.mode === "solo", writable: ["signed", "paid"].includes(deal.status)
    }) : "";
    return page(req, res, {
      title: `${Deals.refLabel(deal.ref)} · ${L(lang, "صفقة", "Deal")}`,
      nav: "deals",
      body: html`${notice ? Kit.notice({ tone: status >= 400 ? "bad" : req.query.saved ? "ok" : "info", text: notice }) : ""}
${Ui.pageHeading({ title: html`<bdi>${Deals.refLabel(deal.ref)}</bdi>`, glyph: "deal", actions: dealBadge(deal.status, lang) })}
${leasePrompt
  ? html`<section class="ui-card" id="lease-prompt" data-lease-prompt><h2>${icon("key", 18)} ${L(lang, "الوحدة إيجار: ضيف بيانات العقد", "A rented unit: add the lease")}</h2>
  <p class="muted">${solo ? L(lang, "مدة العقد بتحدد تذكيرات التجديد (قبل النهاية بـ 3 شهور وشهرين).", "The lease length sets the renewal reminders (3 and 2 months before the end).") : L(lang, "مدة العقد بتحدد تذكيرات التجديد (قبل النهاية بـ 3 شهور وشهرين) ليك وللمدير.", "The lease length sets the renewal reminders (3 and 2 months before the end) for you and the managers.")}</p>
  ${Kit.button({ href: `/app/units/${encodeURIComponent(leasePrompt.code)}?lease_tenant=${encodeURIComponent(leasePrompt.tenant || "")}&lease_start=${leasePrompt.startDate}&lease_rent=${leasePrompt.rent || ""}#lease`, label: L(lang, "ضيف العقد", "Add the lease") })}</section>`
  : ""}
<section class="ui-card deal-summary">
  <div class="ui-card-head"><h2>${L(lang, "بيانات الصفقة", "Deal overview")}</h2></div>
  <div class="ui-kpis ui-kpis-wrap ui-metrics">
    ${Ui.kpi({ label: L(lang, "السعر", "Property price"), value: money(deal.price, lang) })}
    ${manager ? Ui.kpi({ label: L(lang, "العمولة", "Commission"), value: html`${money(deal.commission_total, lang)}${deal.commission_mode === "pct" ? html` <bdi>(${Number(deal.commission_pct)}%)</bdi>` : ""}` }) : ""}
    ${manager && Number(deal.buyer_commission) ? Ui.kpi({ label: L(lang, "من المشتري", "From the buyer"), value: money(deal.buyer_commission, lang) }) : ""}
    ${manager && Number(deal.seller_commission) ? Ui.kpi({ label: L(lang, "من البائع", "From the seller"), value: money(deal.seller_commission, lang) }) : ""}
    ${manager && Number(deal.external_share) ? Ui.kpi({ label: deal.external_name || L(lang, "بروكر خارجي", "External broker"), value: money(deal.external_share, lang) }) : ""}
  </div>
  ${Ui.recordFacts([
    [L(lang, "الليد", "Client"), html`${deal.client_name || dash}${deal.lead_ref ? html` <a href="/app/leads/${Card.refLabel(deal.lead_ref)}">${Card.refLabel(deal.lead_ref)}</a>` : ""}`],
    [L(lang, "الوحدة", "Unit"), html`<bdi dir="ltr">${deal.unit_code || dash}</bdi>`],
    [L(lang, "نوع الصفقة", "Deal type"), deal.deal_type === "rent" ? L(lang, "إيجار", "Rent") : L(lang, "بيع", "Sale")],
    [L(lang, "التاريخ", "Closed"), html`<bdi dir="ltr">${when(deal.closed_at)}</bdi>`],
    ...(solo ? [] : [[L(lang, "اللي قفل الصفقة", "Closing broker"), deal.closing_broker_name || dash]])
  ])}
  ${deal.shares.length && (!solo || deal.shares.length > 1) ? html`<div class="finance-shares"><h3>${L(lang, "تقسيم العمولة", "Commission split")}</h3>${Ui.recordFacts(deal.shares.map((r) => [r.name, html`${money(r.amount, lang)} <bdi>(${Number(r.pct)}%)</bdi>`]))}</div>` : ""}
  ${deal.notes ? html`<div class="finance-shares"><h3>${L(lang, "ملاحظات", "Notes")}</h3><p dir="auto">${deal.notes}</p></div>` : ""}
</section>
${dealMoney}
${editable
  ? html`<section class="ui-card" id="status"><div class="ui-card-head"><h2>${L(lang, "الحالة", "Status")}</h2></div>
  <form method="post" action="/app/deals/${Deals.refLabel(deal.ref)}" class="ui-filter deal-status-form">${hidden}
    <select name="status" aria-label="${L(lang, "حالة الصفقة", "Deal status")}">${Deals.allowedStatuses(broker, deal.status).filter((s) => !deal.finance_draft || s !== "paid").map((s) => html`<option value="${s}"${s === (warning ? req.body.status : deal.status) ? html` selected` : ""}>${plainStatus(s, lang)}</option>`)}</select>
    ${deal.status === "pending" ? html`
      ${Number(deal.commission_total) === 0 ? html`<label>${L(lang, "العمولة", "Commission")}<input name="draft_commission" inputmode="decimal" value="${(warning && req.body.draft_commission) || ""}"></label>` : ""}
      ${deal.listing_id ? html`<label class="check"><input type="checkbox" name="draft_mark_sold" value="1"${warning && req.body.draft_mark_sold === "1" ? html` checked` : ""}> ${deal.deal_type === "rent" ? L(lang, "علّم الوحدة اتأجرت", "Mark the unit rented") : L(lang, "علّم الوحدة اتباعت", "Mark the unit sold")}</label>` : ""}` : ""}
    ${["signed", "paid"].includes(deal.status) && deal.listing_id ? html`<label class="check"><input type="checkbox" name="relist_unit" value="1"> ${L(lang, "رجّع الوحدة متاحة في السوق (لو بتتلغي)", "Put unit back on market (when cancelling)")}</label>` : ""}
    ${manager ? html`<label class="check"><input type="checkbox" name="confirm_reopen" value="1"> ${L(lang, "أأكد (لو الصفقة هترجع لورا)", "I confirm (if the deal goes back)")}</label>` : ""}
    ${confirmBoxes(req.body, warning, lang)}
    ${Kit.button({ type: "submit", label: L(lang, "حفظ", "Save") })}
  </form></section>`
  : ""}
${manager
  ? html`<section class="ui-card" id="correct"><div class="ui-card-head"><h2>${solo ? L(lang, "تعديل بيانات الصفقة", "Edit deal") : L(lang, "تصحيح (للمدير)", "Correct (managers)")}</h2></div>
  <form method="post" action="/app/deals/${Deals.refLabel(deal.ref)}" class="ui-filter">${hidden}
    ${Ui.field(L(lang, "السعر", "Price"), html`<input name="price" inputmode="decimal" value="${Number(deal.price)}">`)}
    ${Ui.field(L(lang, "العمولة: نسبة أو مبلغ", "Commission: a % or an amount"), html`<input name="commission" value="${deal.commission_mode === "pct" ? `${Number(deal.commission_pct)}%` : Number(deal.commission_total)}">`)}
    ${Ui.field(L(lang, "بروكر خارجي: نسبة أو مبلغ", "External broker: a % or an amount"), html`<input name="external" value="${Number(deal.external_share) || ""}">`)}
    ${Ui.field(L(lang, "من المشتري (اختياري)", "From the buyer (optional)"), html`<input name="buyer_commission" value="${Number(deal.buyer_commission) || ""}">`)}
    ${Ui.field(L(lang, "من البائع (اختياري)", "From the seller (optional)"), html`<input name="seller_commission" value="${Number(deal.seller_commission) || ""}">`)}
    ${Kit.button({ type: "submit", label: L(lang, "صحح", "Correct") })}
  </form></section>`
  : ""}`
    }, status);
  }

  async function moneyPage(req, res, deal, notice = null, status = 200) {
    const lang = langOf(req);
    const ref = Deals.refLabel(deal.ref);
    const balances = await DealMoney.listBalances(pool, req.session.broker, deal.id);
    if (!balances.ok) return res.sendStatus(403);
    const section = dealMoneySection({ lang, endpoint: `/app/deals/${ref}`,
      hidden: html`<input type="hidden" name="_csrf" value="${req.session.csrf}">`,
      data: balances, manager: false, solo: req.session.broker.workspace?.mode === "solo", writable: ["signed", "paid"].includes(deal.status) });
    return page(req, res, { title: ref, nav: "deals", body: html`${Kit.pageHeading({ title: ref })}${notice ? Kit.notice({ tone: "info", text: notice }) : ""}${section}` }, status);
  }

  web.get("/deals/:ref", async (req, res, next) => {
    const deal = await Deals.getDeal(pool, req.session.broker, req.params.ref);
    if (!deal) {
      const finance = await DealMoney.moneyDeal(pool, req.session.broker, req.params.ref);
      if (finance) return moneyPage(req, res, finance);
      const teamDeal = await Deals.getTeamDealSummary(pool, req.session.broker, req.params.ref);
      if (teamDeal) {
        const lang = langOf(req);
        const ref = Deals.refLabel(teamDeal.ref);
        return page(req, res, {
          title: `${ref} · ${L(lang, "صفقة فريق", "Team deal")}`,
          nav: "deals",
          body: html`${Ui.pageHeading({ title: html`<bdi>${ref}</bdi>`, glyph: "deal", actions: dealBadge(teamDeal.status, lang) })}
<section class="ui-card deal-summary" data-team-deal-summary>
  <div class="ui-card-head"><h2>${L(lang, "ملخص صفقة الفريق (للقراءة فقط)", "Team deal summary (read-only)")}</h2></div>
  <div class="ui-kpis ui-kpis-wrap ui-metrics">
    ${Ui.kpi({ label: L(lang, "نصيب الفريق", "Team share"), value: money(teamDeal.team_share, lang) })}
  </div>
  ${Ui.recordFacts([
    [L(lang, "الوحدة", "Unit"), html`<bdi dir="ltr">${teamDeal.unit_code || dash}</bdi>`],
    [L(lang, "نوع الصفقة", "Deal type"), teamDeal.deal_type === "rent" ? L(lang, "إيجار", "Rent") : L(lang, "بيع", "Sale")],
    [L(lang, "التاريخ", "Closed"), html`<bdi dir="ltr">${when(teamDeal.closed_at)}</bdi>`],
    [L(lang, "اللي قفل الصفقة", "Closing broker"), teamDeal.closing_broker_name || dash]
  ])}
</section>`
        });
      }
      return next();
    }
    // The message names the status the deal has now (QA round 4 #32).
    const lang = langOf(req);
    const now = Deals.statusLabel(deal.status, lang);
    return dealPage(req, res, deal, { notice: req.query.saved ? L(lang, `الصفقة اتسجلت. حالتها دلوقتي: ${now}.`, `Deal saved. Its status is now: ${now}.`) : req.query.done ? L(lang, `اتحفظ. حالة الصفقة: ${now}.`, `Saved. The deal status is: ${now}.`) : null });
  });

  web.post("/deals/:ref", async (req, res, next) => {
    const lang = langOf(req);
    const { broker } = req.session;
    const deal = await Deals.getDeal(pool, broker, req.params.ref);
    const finance = !deal && req.body.moneyAction ? await DealMoney.moneyDeal(pool, broker, req.params.ref) : null;
    if (!deal && !finance) return next();
    if (req.body.moneyAction) {
      const target = deal || finance;
      const result = await DealMoney.command(pool, broker, target.id, {
        ...req.body, action: req.body.moneyAction, receivedOn: req.body.receivedOn || undefined
      });
      if (result.ok) return res.redirect(303, `/app/deals/${Deals.refLabel(target.ref)}?done=1#deal-money`);
      if (result.error === "forbidden") return res.status(403).send(errorText("forbidden", lang));
      const notice = result.error === "payout_already_recorded"
        ? L(lang, "التحصيل ده اتحسب عليه صرف. صحّح الصرف الأول لو كان غلط.", "A payout depends on this receipt. Correct the payout first if it was recorded in error.")
        : result.error === "over_balance"
        ? L(lang, "المبلغ أكبر من الرصيد المتاح.", "The amount exceeds the available balance.")
        : result.error === "state"
        ? L(lang, "الصفقة أو الرصيد مش في الحالة اللي تسمح بالإجراء ده.", "The deal or balance is not in a state that allows this.")
        : result.error === "use_developer_tracker"
        ? L(lang, "عمولة المطور بتتسجل من تبويب المطورين، مش من هنا.", "Developer commission is recorded in the Developers tab, not here.")
        : result.error === "conflict"
        ? L(lang, "العملية دي اتسجلت قبل كده بقيم مختلفة. افتح الصفحة من جديد.", "This was already recorded with different values. Reload the page.")
        : result.error === "not_found"
        ? L(lang, "مش موجود.", "Not found.")
        : L(lang, "راجع المبلغ والتاريخ وحاول تاني.", "Check the amount and date, then try again.");
      const status = result.error === "conflict" ? 409 : 422;
      return deal ? dealPage(req, res, deal, { notice, status }) : moneyPage(req, res, finance, notice, status);
    }
    const change = {};
    if (req.body.status !== undefined) change.status = req.body.status;
    if ((deal.finance_draft || deal.status === "pending") && change.status === "signed") {
      if (req.body.draft_commission) {
        const commission = parseCommission(String(req.body.draft_commission));
        if (!commission) return dealPage(req, res, deal, { notice: errorText("commission_missing", lang), status: 422 });
        Object.assign(change, commission);
      }
      change.markSold = req.body.draft_mark_sold === "1";
    }
    if (req.body.relist_unit === "1") change.relistUnit = true;
    if (req.body.confirm_duplicate === "1") change.confirmDuplicate = true;
    if (req.body.confirm_lead_second_unit === "1") change.confirmLeadSecondUnit = true;
    if (req.body.confirm_restore_commission === "1") change.confirmRestoreCommission = true;
    if (req.body.confirm_reopen === "1") change.confirmReopen = true;
    if (req.body.commission !== undefined) {
      const c = correctionFrom(req.body);
      if (!c) return dealPage(req, res, deal, { notice: `${errorText("commission_missing", lang)}`, status: 422 });
      Object.assign(change, c);
    }
    const r = await Deals.updateDeal(pool, broker, deal.id, change, { version: req.body.version });
    if (r.ok || r.unchanged) return res.redirect(303, `/app/deals/${Deals.refLabel(deal.ref)}?done=1`);
    const fresh = (await Deals.getDeal(pool, broker, deal.id)) || deal;
    if (r.warning) {
      const refs = (r.deals || []).map((d) => d.ref).filter(Boolean).join(", ");
      return dealPage(req, res, fresh, { notice: `${errorText(r.warning, lang)}${refs ? ` (${refs})` : ""}`, status: 409, warning: r.warning });
    }
    if (r.conflict) return dealPage(req, res, fresh, { notice: L(lang, "الصفقة اتعدلت من مكان تاني. دي آخر نسخة؛ عيد التعديل.", "The deal changed elsewhere. This is the latest version; make your change again."), status: 409 });
    if (r.error === "forbidden") return res.status(403).send(L(lang, "مش مسموح.", "Not allowed."));
    return dealPage(req, res, fresh, { notice: `${errorText(r.error, lang)}`, status: 422 });
  });
}

module.exports = { register };
