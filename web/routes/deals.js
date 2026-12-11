// web/routes/deals.js — Deals on the web (Release 3 step 10): the list with the month's totals (managers: the agency's;
// a broker: their own share), recording a deal (from the lead page's "🤝 Record deal"), and a deal's page where the
// closing broker moves its status and a manager corrects the money. Writes go through services/deals.js with the
// version the page was opened at; a form saves once (its idem token).
"use strict";

const crypto = require("crypto");
const Deals = require("../../services/deals");
const { parseCommission } = require("../../lib/deals");
const DealMoney = require("../../services/dealMoney");
const { decimalAmount } = require("../../domain/dealMoney");
const Leases = require("../../services/leases");
const { inputFromForm: inputOf, correctionFrom } = require("../../lib/dealForm");
const Leads = require("../../services/leads");
const Stages = require("../../domain/leadStages");
const Card = require("../../domain/leadCard");
const Commission = require("../../domain/commission");
const { isAgencyOwner, isManager, canEditDeal } = require("../../lib/authz");
const { html } = require("../html");
const { emptyState } = require("../views/empty");
const Vis = require("../../lib/visibility");
const Ui = require("../views/ui");

const { L } = require("../../lib/copy");
const langOf = (req) => (req.session.broker.preferred_lang === "en" ? "en" : "ar");
const money = (n, lang) => Commission.money(n, lang);
const dash = html`<span class="ui-muted">—</span>`;
const cell = (n, lang) => (n === null || n === undefined ? dash : money(n, lang));
const TONE = { pending: "warn", signed: "info", paid: "ok", cancelled: "bad" };
const compact = new Intl.NumberFormat("en", { notation: "compact", maximumFractionDigits: 1 });

/** Columns for a real series [{label, value}]; the last one is the accent. SVG only, animated by ui.js like Home. */
function columns(rows, { title, ltr = true }) {
  const W = 300, H = 110, top = 16, base = 90, slot = W / rows.length, bw = Math.min(28, slot * 0.6);
  const max = Math.max(1, ...rows.map((r) => r.value));
  return html`<figure class="ui-chart" data-chart="deals-columns"><svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${title}: ${rows.map((r) => `${r.label} ${r.text}`).join(", ")}"${ltr ? html` dir="ltr"` : ""}>
    <line class="grid" x1="0" x2="${W}" y1="${base}" y2="${base}"></line>
    ${rows.map((r, i) => {
      const h = r.value > 0 ? Math.max(3, Math.round((r.value / max) * (base - top))) : 0, x = Math.round(slot * i + (slot - bw) / 2), cx = Math.round(slot * i + slot / 2);
      return html`<g><rect class="bar${i === rows.length - 1 ? " last" : ""}" data-i="${i}" x="${x}" y="${base - h}" width="${Math.round(bw)}" height="${h}" rx="4"><title>${r.label}: ${r.text}</title></rect>
        <text class="axis" x="${cx}" y="${base - h - 4}" text-anchor="middle">${compact.format(r.value)}</text><text class="axis" x="${cx}" y="${H - 6}" text-anchor="middle">${r.label}</text></g>`;
    })}</svg></figure>`;
}

const when = (d) => new Date(d).toISOString().slice(0, 10);

function dealMoneySection({ lang, endpoint, hidden, data, writable, manager }) {
  const t = (ar, en) => L(lang, ar, en);
  const labels = { client: t("عميل", "Client"), buyer: t("مشتري", "Buyer"), seller: t("بائع", "Seller"), developer: t("مطور", "Developer"), other: t("جهة أخرى", "Other") };
  const currencies = Intl.supportedValuesOf("currency");
  const form = (action, fields, button) => html`<form action="${endpoint}" method="post" class="row">${hidden}
    <input type="hidden" name="moneyAction" value="${action}">
    <input type="hidden" name="idem" value="${crypto.randomUUID()}">
    ${fields}<button type="submit">${button}</button></form>`;
  const amountField = (value = "", required = true) => html`<label>${t("المبلغ", "Amount")} <input name="amount" inputmode="decimal" value="${value}" ${required ? "required" : ""}></label>`;
  return html`<section class="card" id="deal-money"><h2>${t("التحصيل والصرف", "Collections and payouts")}</h2>
    ${(data.personal || []).map((row) => {
      const value = (minor) => `${decimalAmount(minor, row.currency)} ${row.currency}`;
      return html`<div class="stack"><h3>${labels[row.payer]} · ${row.currency}</h3>
        <div class="row">
          <span>${t("نصيبك المتفق عليه", "Your agreed earnings")} <b dir="ltr">${value(row.earn_minor)}</b></span>
          <span>${t("جاهز للصرف", "Eligible for payout")} <b dir="ltr">${value(row.eligible_minor)}</b></span>
          <span>${t("اتدفع لك", "Paid to you")} <b dir="ltr">${value(row.paid_minor)}</b></span>
          <span>${t("معاك من التحصيل", "With you")} <b dir="ltr">${value(row.with_broker_minor)}</b></span>
          ${row.scheduled_on ? html`<span>${t("ميعاد الصرف", "Scheduled payout")} <time datetime="${row.scheduled_on}">${row.scheduled_on}</time></span>` : ""}
        </div>
        ${row.can_collect ? form("collect", html`<input type="hidden" name="balanceId" value="${row.id}">${amountField()}`, t("بلغ عن التحصيل", "Submit collection")) : ""}
      </div>`;
    })}
    ${data.balances.map((row) => {
      const moneyField = (minor) => `${decimalAmount(minor, row.currency)} ${row.currency}`;
      const balance = html`<input type="hidden" name="balanceId" value="${row.id}">`;
      const pending = (data.pending || []).filter((entry) => entry.balance_id === row.id);
      const allocations = (data.allocations || []).filter((entry) => entry.balance_id === row.id);
      const entries = (data.entries || []).filter((entry) => entry.balance_id === row.id);
      return html`<div class="stack">
        <h3>${labels[row.payer]} · ${row.currency}</h3>
        <div class="row">
          <span>${t("متفق عليه", "Agreed")} <b dir="ltr">${moneyField(row.agreed_minor)}</b></span>
          <span>${t("اتحصل في المكتب", "Received by office")} <b dir="ltr">${moneyField(row.collected_minor)}</b></span>
          <span>${t("مع الوسطاء", "With brokers")} <b dir="ltr">${moneyField(row.with_brokers_minor)}</b></span>
          <span>${t("المتبقي", "Outstanding")} <b dir="ltr">${moneyField(row.outstanding_minor)}</b></span>
          ${row.due_on ? html`<span>${t("ميعاد التحصيل", "Collection due")} <time datetime="${row.due_on}">${row.due_on}</time></span>` : ""}
          ${row.remind_on ? html`<span>${t("المتابعة", "Follow-up")} <time datetime="${row.remind_on}">${row.remind_on}</time></span>` : ""}
        </div>
        ${writable ? html`${row.commission_id ? html`<a class="btn secondary" href="/app/commissions/${row.commission_id}">${t("تحصيل عمولة المطور", "Open developer collection")}</a>` : html`<details><summary>${t("التحصيل والمتابعة", "Collect or postpone")}</summary>
          ${form("collect", html`${balance}${amountField()}`, t("سجل التحصيل", "Record collection"))}
          ${form("postpone", html`${balance}<label>${t("تاريخ المتابعة", "Follow-up date")} <input type="date" name="remindOn" required></label>`, t("أجل المتابعة", "Postpone follow-up"))}
          ${form("set_due_date", html`${balance}<label>${t("ميعاد التحصيل المتفق عليه", "Agreed due date")} <input type="date" name="dueOn" value="${row.due_on || ""}" required></label>`, t("حدد ميعاد التحصيل", "Set collection due date"))}
        </details>`}
        ${pending.map((entry) => html`<details><summary>${t("استلام من", "Confirm handover from")} ${entry.collector_name} · <b dir="ltr">${moneyField(entry.remaining_minor)}</b></summary>
          ${form("confirm", html`<input type="hidden" name="entryId" value="${entry.id}">${amountField(decimalAmount(entry.remaining_minor, row.currency))}
            <label>${t("تاريخ الاستلام", "Receipt date")} <input type="date" name="receivedOn"></label>`, t("أكد الاستلام", "Confirm handover"))}</details>`)}
        <details><summary>${t("سجل دفعة", "Record payout")}</summary>
          ${form("pay", html`${balance}<label>${t("المستلم", "Payee")} <select name="brokerId">
            ${allocations.map((allocation) => html`<option value="${allocation.broker_id}">${allocation.name} · ${moneyField(allocation.eligible_minor)}</option>`)}
            ${BigInt(row.external_minor) > 0n ? html`<option value="">${t("وسيط خارجي", "External broker")}</option>` : ""}
          </select></label>${amountField()}`, t("سجل الدفع", "Mark paid"))}
          ${allocations.map((allocation) => form("schedule_payout", html`${balance}<input type="hidden" name="brokerId" value="${allocation.broker_id}">
            <label>${allocation.name} · ${t("ميعاد الصرف", "Payout date")} <input type="date" name="scheduledOn" value="${allocation.scheduled_on || ""}" required></label>`, t("حدد ميعاد الصرف", "Schedule payout")))}
          ${allocations.filter((allocation) => manager && allocation.paid_minor === "0").map((allocation) => html`<details>
            <summary>${allocation.name} · ${t("تعديل النسبة للصفقة", "Override earnings rate")}${allocation.exception_reason ? ` · ${t("استثناء", "Exception")}` : ""}</summary>
            ${form("override_rate", html`${balance}<input type="hidden" name="brokerId" value="${allocation.broker_id}">
              <label>${t("النسبة (%)", "Rate (%)")} <input name="rate" inputmode="decimal" value="${allocation.rate_pct}" required></label>
              <label>${t("السبب", "Reason")} <input name="reason" value="${allocation.exception_reason || ""}" maxlength="300" required></label>`, t("احفظ الاستثناء", "Save exception"))}
          </details>`)}
        </details>
        ${manager && !row.commission_id && !row.entry_count ? html`<details><summary>${t("المبلغ المتفق عليه غلط؟", "Agreed amount wrong?")}</summary>
          ${form("void_balance", html`${balance}<label>${t("سبب الحذف", "Reason for removing")} <input name="reason" maxlength="300" required></label>`, t("امسح المبلغ المتفق عليه", "Remove this agreed amount"))}</details>` : ""}
        ${entries.length ? html`<details><summary>${t("تصحيح التحصيل أو الدفع", "Correct a receipt or payout")}</summary>
          ${entries.map((entry) => html`<details><summary>${entry.kind === "collection" ? t("تحصيل", "Receipt") : t("صرف", "Payout")} · <b dir="ltr">${moneyField(entry.amount_minor)}</b> · ${entry.on_date}</summary>
            ${form("void_entry", html`<input type="hidden" name="entryId" value="${entry.id}">
              <label>${t("سبب الإلغاء", "Reason for voiding")} <input name="reason" maxlength="300" required></label>`, t("ألغي التسجيل", "Void entry"))}</details>`)}
        </details>` : ""}` : ""}
      </div>`;
    })}
    ${writable && manager && data.developerCommissionId && !data.balances.some((row) => row.commission_id) ?
      form("link_developer", "", t("اربط عمولة المطور بالصرف", "Enable developer commission payouts")) : ""}
    ${writable && manager ? html`<details><summary>${t("أضف عمولة متفق عليها", "Add agreed commission")}</summary>
      ${form("add_balance", html`<label>${t("جهة الدفع", "Payer")} <select name="payer">${Object.entries(labels).map(([key, label]) => html`<option value="${key}">${label}</option>`)}</select></label>
        <label>${t("العملة", "Currency")} <input name="currency" value="EGP" list="deal-money-currencies" required></label>
        <datalist id="deal-money-currencies">${currencies.map((currency) => html`<option value="${currency}"></option>`)}</datalist>${amountField()}`, t("أضف العمولة", "Add commission"))}</details>` : ""}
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
  not_found: ["مش موجود.", "Not found."]
};
const errorText = (code, lang) => (ERRORS[code] ? ERRORS[code][lang === "en" ? 1 : 0] : require("../../lib/errorText").ofOrGeneric(code, lang));

async function colleagues(pool, broker) {
  const { rows } = await pool.query("SELECT id, name FROM brokers WHERE agency_id = $1 AND is_active ORDER BY name", [broker.agency_id]);
  return rows;
}

function moneyOverview(lang, summary, goal, ownTarget, defaults, { drill = false } = {}) {
  const l = (ar, en) => L(lang, ar, en);
  const prog = (label, value, of, unit = "") => html`<div class="ui-prog"><span>${label}</span><b dir="ltr">${value}${unit}${of ? html` / ${of}${unit}` : ""}</b>${of ? html`<progress aria-label="${label}" max="${Number(of)}" value="${Math.min(Number(value) || 0, Number(of))}"></progress>` : ""}</div>`;
  return html`<section class="ui-deals ui-card stack" id="money-overview">
    <div class="ui-card-head"><h2>${l("فلوس الشهر ده", "Money this month")}</h2></div>
    ${goal.deals || goal.target_deals || Number(goal.commission) || goal.target_commission ? html`<div class="ui-progs">
      ${prog(l("الصفقات المحسوبة", "Deals counted"), goal.deals, goal.target_deals)}
      ${prog(l("العمولة اللي اتجابت", "Commission brought"), goal.commission, goal.target_commission, " EGP")}</div>` : ""}
    ${ownTarget ? html`<details><summary>${l("هدفي الشخصي", "My personal target")}</summary>
      <form method="post" action="/app/deals/money-target" class="row">
        <label>${l("عدد الصفقات", "Deals a month")} <input name="deals" value="${ownTarget.target_deals ?? ""}" inputmode="numeric"></label>
        <label>${l("العمولة (جنيه)", "Commission brought (EGP)")} <input name="commission" value="${ownTarget.target_commission ?? ""}" inputmode="numeric"></label>
        <button type="submit">${l("احفظ الهدف", "Save target")}</button>
      </form></details>` : ""}
    ${defaults ? html`<details><summary>${l("إعدادات العمولة", "Commission defaults")}</summary>
      <form method="post" action="/app/deals/finance-defaults" class="row">
        ${[["resale", l("بيع ريسيل", "Resale")], ["rental", l("إيجار", "Rental")], ["developer", l("بيع مطور", "Developer sale")]]
          .map(([key, label]) => html`<label>${label} <input name="${key}" value="${defaults.presets[key] || ""}" placeholder="2%"></label>`)}
        <label>${l("نسبة نصيب البروكر (%)", "Default broker earnings rate (%)")} <input name="defaultRate" inputmode="decimal" value="${defaults.defaultRate ?? ""}"></label>
        <button type="submit">${l("احفظ الإعدادات", "Save defaults")}</button>
      </form></details>` : ""}
    ${[[summary.received, l("تحصيل الشركة", "Agency collections"), "received"],
       [summary.paid, summary.scope === "agency" ? l("مدفوعات الشركة", "Agency payouts") : l("اتدفع لك", "Paid to you"), "paid"],
       [summary.with_brokers, summary.scope === "agency" ? l("تحصيل الشهر لسه مع الوسطاء", "This month's collections still with brokers") : l("تحصيل الشهر لسه معاك", "This month's collections still with you")]]
      .filter(([figure]) => figure?.original.length).map(([figure, label, metric]) => html`<div class="stack ui-money-fig">
        <div class="ui-mini-head"><span>${label}</span>${drill && metric ? html`<a class="ui-btn quiet sm" data-money-drill="${metric}" href="/app/deals/cash?metric=${metric}&from=${summary.from}&to=${summary.to}">${l("افتح القايمة بالتواريخ", "Open the dated list")} ›</a>` : ""}</div>
        <p dir="ltr" class="ui-money-total">${figure.original.join(" + ") || "0 EGP"}
          ${figure.egp.missing.length ? l("· تقدير الجنيه ناقص", "· EGP estimate incomplete")
            : figure.original.length && figure.original.join(" + ") !== figure.egp.display ? `≈ ${figure.egp.display}` : ""}</p>
        ${Object.keys(figure.amounts).map((currency) => {
          const weeks = figure.weekly.filter((row) => row.currency === currency);
          return weeks.length > 1 ? html`<div><span class="ui-muted small" dir="ltr">${currency} · ${l("أسبوع", "Week")}</span>${columns(weeks.map((row) => ({ label: String(row.week + 1), value: Number(row.amount), text: `${row.amount} ${currency}` })), { title: `${label} · ${currency}` })}</div>` : "";
        })}
      </div>`)}
  </section>`;
}

function register(web, { pool, page }) {
  /* The list and the month's totals */
  web.get("/deals", async (req, res) => {
    const lang = langOf(req);
    const { broker } = req.session;
    const manager = isManager(broker);
    const n = Math.max(0, parseInt(req.query.page, 10) || 0);
    const { rows, more } = await Deals.listDeals(pool, broker, { status: req.query.status, offset: n * 20 });
    const totals = await Deals.monthlyTotals(pool, broker);
    const overview = req.query.money === "1" ? await Promise.all([
      DealMoney.monthlySummary(pool, broker), require("../../services/targets").summary(pool, broker, { group: true }),
      isAgencyOwner(broker) ? require("../../services/targets").summary(pool, broker) : null,
      isAgencyOwner(broker) ? DealMoney.financeDefaults(pool, broker) : null
    ]) : null;
    return page(req, res, {
      title: L(lang, "الصفقات", "Deals"),
      nav: "deals",
      body: html`<h1>🤝 ${L(lang, "الصفقات", "Deals")}</h1>
${overview ? moneyOverview(lang, ...overview, { drill: isAgencyOwner(broker) }) : html`<a class="btn secondary" href="/app/deals?money=1#money-overview">${L(lang, "فلوس الشهر ده", "Money this month")}</a>`}
<section class="ui-deals ui-card" id="totals"><div class="ui-card-head"><h2>📊 ${manager ? L(lang, "إجمالي الشهور", "Monthly totals") : L(lang, "نصيبك كل شهر", "Your share per month")}</h2></div>
${totals.length
  ? html`<div class="ui-kpis ui-kpis-wrap">${Ui.kpi({ label: `${L(lang, "صفقات", "Deals")} · ${totals[0].month}`, value: totals[0].deals })}${manager
      ? html`${Ui.kpi({ label: L(lang, "العمولة", "Commission"), value: money(totals[0].commission, lang) })}${Ui.kpi({ label: L(lang, "للشركة", "Agency"), value: money(totals[0].agency, lang) })}`
      : Ui.kpi({ label: L(lang, "نصيبك", "Your share"), value: money(totals[0].mine, lang) })}</div>
${totals.length > 1 ? columns([...totals].reverse().map((t) => ({ label: t.month.slice(2), value: manager ? t.commission : t.mine, text: money(manager ? t.commission : t.mine, lang) })), { title: manager ? L(lang, "العمولة كل شهر", "Commission per month") : L(lang, "نصيبك كل شهر", "Your share per month") }) : ""}
${Ui.table({ head: [L(lang, "الشهر", "Month"), L(lang, "صفقات", "Deals"), ...(manager ? [L(lang, "حجم المبيعات", "Volume"), L(lang, "العمولة", "Commission"), L(lang, "خارجي", "External"), L(lang, "للشركة", "Agency")] : [L(lang, "نصيبك", "Your share")])],
    body: totals.map((t) => html`<tr><td class="primary">${t.month}</td><td class="num" data-label="${L(lang, "صفقات", "Deals")}">${t.deals}</td>${manager
      ? html`<td class="num" data-label="${L(lang, "حجم المبيعات", "Volume")}">${cell(t.volume, lang)}</td><td class="num" data-label="${L(lang, "العمولة", "Commission")}">${cell(t.commission, lang)}</td><td class="num" data-label="${L(lang, "خارجي", "External")}">${cell(t.external, lang)}</td><td class="num" data-label="${L(lang, "للشركة", "Agency")}">${cell(t.agency, lang)}</td>`
      : html`<td class="num" data-label="${L(lang, "نصيبك", "Your share")}">${cell(t.mine, lang)}</td>`}</tr>`) })}`
  : emptyState({ lang, text: L(lang, "مفيش صفقات لسه.", "No deals yet.") })}
</section>
${rows.length
  ? html`<section class="ui-deals ui-card">${Ui.table({ head: [L(lang, "الصفقة", "Deal"), L(lang, "التاريخ", "Closed"), L(lang, "الوحدة", "Unit"), L(lang, "العميل", "Client"), L(lang, "السعر", "Price"), L(lang, "الحالة", "Status"), ...(manager ? [L(lang, "اللي قفل", "Closed by"), L(lang, "عمولة", "Commission")] : []), L(lang, "نصيبك", "Your share")],
    body: rows.map((d) => html`<tr><td class="primary"><a href="/app/deals/${Deals.refLabel(d.ref)}"><strong>${Deals.refLabel(d.ref)}</strong></a></td><td dir="ltr" data-label="${L(lang, "التاريخ", "Closed")}">${when(d.closed_at)}</td><td dir="ltr" data-label="${L(lang, "الوحدة", "Unit")}">${d.unit_code || dash}</td><td data-label="${L(lang, "العميل", "Client")}">${d.client_name || (d.lead_ref ? Card.refLabel(d.lead_ref) : dash)}</td><td class="num" data-label="${L(lang, "السعر", "Price")}">${cell(d.price, lang)}</td><td data-label="${L(lang, "الحالة", "Status")}"><span class="ui-dot ${TONE[d.status] || ""}">${Deals.statusLabel(d.status, lang)}</span></td>${manager ? html`<td data-label="${L(lang, "اللي قفل", "Closed by")}">${d.closing_broker_name || dash}</td><td class="num" data-label="${L(lang, "عمولة", "Commission")}">${cell(d.commission_total, lang)}</td>` : ""}<td class="num" data-label="${L(lang, "نصيبك", "Your share")}">${cell(d.my_share, lang)}</td></tr>`) })}
<p class="ui-table-foot">${n > 0 ? html`<a href="/app/deals?page=${n - 1}">${L(lang, "→ الأحدث", "← Newer")}</a>` : ""} ${more ? html`<a href="/app/deals?page=${n + 1}">${L(lang, "الأقدم ←", "Older →")}</a>` : ""}</p></section>`
  : ""}
<p class="muted">${L(lang, "تسجل الصفقة من صفحة الليد (🤝 سجل صفقة) أو للبوت: صفقة L-0042 VIL-08 8.5 مليون عمولة 2%", "Record a deal from the lead's page (🤝 Record deal) or to the bot: deal L-0042 VIL-08 8.5M commission 2%")}</p>`
    });
  });

  // The dated list behind a money total (the app's CashActivity screen: GET /api/v1/deals/cash-activity). Agency owner only, like the app.
  web.get("/deals/cash", async (req, res) => {
    const lang = langOf(req);
    const { broker } = req.session;
    const metric = req.query.metric;
    if (!isAgencyOwner(broker)) return res.sendStatus(403);
    const range = require("../../domain/assistantRouter").resolveInterval({ from: req.query.from, to: req.query.to, maxDays: 366 });
    if (!["received", "paid"].includes(metric) || range.error) return res.sendStatus(422);
    const offset = Math.min(10000, Math.max(0, parseInt(req.query.offset, 10) || 0));
    const out = await require("../../services/homePerformance").cashActivity(pool, broker, { from: range.from.toISOString(), to: range.to.toISOString() }, { metric, offset });
    const here = (o) => `/app/deals/cash?metric=${metric}&from=${encodeURIComponent(req.query.from)}&to=${encodeURIComponent(req.query.to)}&offset=${o}`;
    return page(req, res, {
      title: metric === "received" ? L(lang, "التحصيل", "Collections") : L(lang, "المدفوعات", "Payouts"),
      nav: "deals",
      body: html`<h1>${metric === "received" ? L(lang, "تحصيل الشركة", "Agency collections") : L(lang, "مدفوعات الشركة", "Agency payouts")}</h1>
<p class="muted" dir="ltr">${String(req.query.from).slice(0, 10)} → ${String(req.query.to).slice(0, 10)}</p>
${out.items.length
  ? html`<ul class="list" data-cash-list>${out.items.map((row) => html`<li class="card"><strong dir="ltr">${row.amount} ${row.currency}</strong><div class="muted">${row.day} · <a href="/app/deals/${Deals.refLabel(row.ref)}">${Deals.refLabel(row.ref)}</a></div></li>`)}</ul>`
  : emptyState({ lang, text: L(lang, "مفيش حركات في الفترة دي.", "No entries in this period.") })}
<p class="row">${offset > 0 ? html`<a class="btn secondary" href="${here(Math.max(0, offset - 30))}">${L(lang, "→ الأحدث", "← Newer")}</a>` : ""} ${out.more ? html`<a class="btn secondary" href="${here(offset + 30)}">${L(lang, "الأقدم ←", "Older →")}</a>` : ""}</p>`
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

  async function form(req, res, { values = {}, notice = null, status = 200 } = {}) {
    const lang = langOf(req);
    const { broker } = req.session;
    const manager = isManager(broker);
    const team = await colleagues(pool, broker);
    const v = { lead: req.query.lead || "", unit: req.query.unit || "", mark_sold: "0", status: "signed", ...values };
    const lead = v.lead ? await Leads.getLead(pool, broker, v.lead) : null;
    const picks = await pickers(pool, broker);
    const { presets } = await DealMoney.financeDefaults(pool, broker);
    return page(req, res, {
      title: L(lang, "صفقة جديدة", "New deal"),
      nav: "deals",
      body: html`<h1>🤝 ${L(lang, "صفقة جديدة", "New deal")}</h1>
${notice ? html`<div class="card notice bad" role="alert">⚠️ ${notice}</div>` : ""}
<form method="post" action="/app/deals/new" class="card stack">
  <input type="hidden" name="_csrf" value="${req.session.csrf}"><input type="hidden" name="idem" value="${v.idem || crypto.randomBytes(8).toString("hex")}">
  <label>${L(lang, "الليد (L-…)", "Client (L-…)")}<input name="lead" required dir="ltr" value="${v.lead}" list="deal-leads" autocomplete="off" placeholder="${L(lang, "اكتب الاسم أو L-…", "Type a name or L-…")}"></label>
  <datalist id="deal-leads">${picks.leads.map((x) => html`<option value="${Card.refLabel(x.ref)}">${Card.displayName(x, lang)}</option>`)}</datalist>
  ${lead ? html`<p class="muted">👤 ${Card.displayName(lead, lang)}</p>` : ""}
  <label>${L(lang, "كود الوحدة", "Unit code")}<input name="unit" dir="ltr" value="${v.unit}" list="deal-units" autocomplete="off"></label>
  <datalist id="deal-units">${picks.units.map((u) => html`<option value="${u.code}">${[u.title || u.compound || u.location, u.price_display].filter(Boolean).join(" · ")}</option>`)}</datalist>
  <label>${L(lang, "النوع", "Type")}<select name="deal_type"><option value="">${L(lang, "زي الوحدة", "As the unit")}</option><option value="sale"${v.deal_type === "sale" ? html` selected` : ""}>${L(lang, "بيع", "Sale")}</option><option value="rent"${v.deal_type === "rent" ? html` selected` : ""}>${L(lang, "إيجار", "Rent")}</option></select></label>
  <label>${L(lang, "السعر (فاضي = سعر الوحدة)", "Price (empty = the unit's price)")}<input name="price" inputmode="decimal" data-money value="${v.price || ""}" placeholder="${L(lang, "8.5 مليون", "8.5M")}"></label>
  <label>${L(lang, "العمولة: نسبة أو مبلغ", "Commission: a % or an amount")}<input name="commission" list="deal-fee-presets" value="${v.commission || ""}" placeholder="2% / 170000"></label>
  <datalist id="deal-fee-presets">${[["resale", L(lang, "بيع ريسيل", "Resale")], ["rental", L(lang, "إيجار", "Rental")], ["developer", L(lang, "بيع مطور", "Developer sale")]]
    .filter(([key]) => presets[key]).map(([key, label]) => html`<option value="${presets[key]}">${label}</option>`)}</datalist>
  <fieldset><legend>${L(lang, "بروكر خارجي (اختياري)", "External co-broker (optional)")}</legend>
    <label>${L(lang, "نصيبه: نسبة من العمولة أو مبلغ", "Their share: a % of the commission or an amount")}<input name="external" value="${v.external || ""}" placeholder="10% / 20000"></label>
    <label>${L(lang, "اسمه", "Name")}<input name="external_name" maxlength="120" value="${v.external_name || ""}"></label>
  </fieldset>
  <fieldset><legend>${L(lang, "تقسيم مع زميل (اختياري)", "Split with a colleague (optional)")}</legend>
    <label>${L(lang, "الزميل", "Colleague")}<select name="split_with"><option value="">—</option>${team
      .filter((b) => b.id !== broker.id)
      .map((b) => html`<option value="${b.id}"${v.split_with === b.id ? html` selected` : ""}>${b.name}</option>`)}</select></label>
    <label>${L(lang, "نصيبه % (الباقي ليك)", "Their % (the rest is yours)")}<input name="split_pct" inputmode="decimal" value="${v.split_pct || ""}" placeholder="40"></label>
  </fieldset>
  ${manager
    ? html`<label>${L(lang, "اللي قفل الصفقة", "Closing broker")}<select name="closing_broker">${team.map((b) => html`<option value="${b.id}"${(v.closing_broker || broker.id) === b.id ? html` selected` : ""}>${b.name}</option>`)}</select></label>`
    : ""}
  <input type="hidden" name="finance_draft" value="1">
  <label>${L(lang, "الحالة", "Status")}<select name="status">${["pending", "signed"].map((s) => html`<option value="${s}"${v.status === s ? html` selected` : ""}>${s === "pending" ? L(lang, "مسودة", "Draft") : Deals.statusLabel(s, lang)}</option>`)}</select></label>
  <label class="check"><input type="checkbox" name="mark_sold" value="1"${v.mark_sold === "1" ? html` checked` : ""}> ${L(lang, "علّم الوحدة اتباعت (لو بتاعتك)", "Mark the unit sold (if it's yours)")}</label>
  <label>${L(lang, "ملاحظات", "Notes")}<textarea name="notes" maxlength="1000">${v.notes || ""}</textarea></label>
  <p class="muted">${L(lang, "المسودة بتسيب العميل والوحدة زي ما هما. بعد تأكيد التوقيع العميل بيتعلم إن الصفقة اتقفلت.", "A draft leaves the client and unit as they are. Confirming the signing marks the client Won.")}</p>
  <button type="submit" data-tg-main>💾 ${L(lang, "سجل الصفقة", "Save the deal")}</button>
</form>`
    }, status);
  }

  web.get("/deals/new", (req, res) => form(req, res));

  web.post("/deals/new", async (req, res) => {
    const lang = langOf(req);
    const { broker } = req.session;
    const input = inputOf(req.body, broker);
    if (!input.mode && !input.financeDraft) return form(req, res, { values: req.body, notice: errorText("commission_missing", lang), status: 422 });
    const idem = /^[0-9a-f]{16}$/.test(String(req.body.idem || "")) ? `web:${broker.id}:${req.body.idem}` : null;
    const r = await Deals.createDeal(pool, broker, input, { idemKey: idem });
    if (r.ok) return res.redirect(303, `/app/deals/${Deals.refLabel(r.deal.ref)}?saved=1`);
    return form(req, res, { values: req.body, notice: errorText(r.error, lang), status: r.error === "forbidden" ? 403 : r.error === "unit_conflict" ? 409 : 422 });
  });

  /* A deal's page */
  async function dealPage(req, res, deal, { notice = null, status = 200 } = {}) {
    const lang = langOf(req);
    const { broker } = req.session;
    const manager = isManager(broker);
    const editable = canEditDeal(broker, deal);
    const leasePrompt = editable ? await Leases.promptFor(pool, broker, deal) : null;
    const hidden = html`<input type="hidden" name="_csrf" value="${req.session.csrf}"><input type="hidden" name="version" value="${deal.version}">`;
    const endpoint = `/app/deals/${Deals.refLabel(deal.ref)}`;
    const operator = await DealMoney.canRecordMoney(pool, broker);
    const balances = await (operator ? DealMoney.listBalances : DealMoney.listPersonalBalances)(pool, broker, deal.id);
    const dealMoney = balances.ok && (operator || balances.personal?.length) ? dealMoneySection({
      lang, endpoint, hidden, data: balances, manager, writable: ["signed", "paid"].includes(deal.status)
    }) : "";
    return page(req, res, {
      title: `${Deals.refLabel(deal.ref)} · ${L(lang, "صفقة", "Deal")}`,
      nav: "deals",
      body: html`${notice ? html`<div class="card notice${status >= 400 ? " bad" : ""}" role="status">${notice}</div>` : ""}
<h1>🤝 ${Deals.refLabel(deal.ref)} · ${Deals.statusLabel(deal.status, lang)}</h1>
${leasePrompt
  ? html`<section class="card" id="lease-prompt" data-lease-prompt><h2>🔑 ${L(lang, "الوحدة إيجار: ضيف بيانات العقد", "A rented unit: add the lease")}</h2>
  <p class="muted">${L(lang, "مدة العقد بتحدد تذكيرات التجديد (قبل النهاية بـ 3 شهور وشهرين) ليك وللمدير.", "The lease length sets the renewal reminders (3 and 2 months before the end) for you and the managers.")}</p>
  <a class="btn" href="/app/units/${encodeURIComponent(leasePrompt.code)}?lease_tenant=${encodeURIComponent(leasePrompt.tenant || "")}&lease_start=${leasePrompt.startDate}&lease_rent=${leasePrompt.rent || ""}#lease">🔑 ${L(lang, "أضف العقد", "Add the lease")}</a></section>`
  : ""}
<section class="card">
  <p>👤 ${deal.client_name || "—"}${deal.lead_ref ? html` · <a href="/app/leads/${Card.refLabel(deal.lead_ref)}">${Card.refLabel(deal.lead_ref)}</a>` : ""}</p>
  <p>🏠 ${deal.unit_code || "—"} · ${deal.deal_type === "rent" ? L(lang, "إيجار", "Rent") : L(lang, "بيع", "Sale")} · ${when(deal.closed_at)}</p>
  <p>💰 ${L(lang, "السعر", "Price")}: ${money(deal.price, lang)}</p>
  ${manager
    ? html`<p>💼 ${L(lang, "العمولة", "Commission")}: ${deal.commission_mode === "pct" ? `${Number(deal.commission_pct)}% = ` : ""}${money(deal.commission_total, lang)}${Number(deal.external_share) ? html` · 🤝 ${L(lang, "خارجي", "External")}${deal.external_name ? ` (${deal.external_name})` : ""}: ${money(deal.external_share, lang)}` : ""}</p>`
    : ""}
  <ul>${deal.shares.map((s) => html`<li>👥 ${s.name}: ${Number(s.pct)}% = ${money(s.amount, lang)}</li>`)}</ul>
  <p class="muted">🧑‍💼 ${deal.closing_broker_name}</p>
  ${deal.notes ? html`<p>📝 ${deal.notes}</p>` : ""}
</section>
${dealMoney}
${editable
  ? html`<section class="card" id="status"><h2>${L(lang, "الحالة", "Status")}</h2>
  <form method="post" action="/app/deals/${Deals.refLabel(deal.ref)}" class="row">${hidden}
    <select name="status">${Deals.allowedStatuses(broker, deal.status).filter((s) => !deal.finance_draft || s !== "paid").map((s) => html`<option value="${s}"${s === deal.status ? html` selected` : ""}>${Deals.statusLabel(s, lang)}</option>`)}</select>
    ${deal.finance_draft && deal.status === "pending" ? html`
      ${Number(deal.commission_total) === 0 ? html`<label>${L(lang, "العمولة", "Commission")}<input name="draft_commission" inputmode="decimal"></label>` : ""}
      ${deal.listing_id && deal.deal_type === "sale" ? html`<label><input type="checkbox" name="draft_mark_sold" value="1">${L(lang, "علّم الوحدة اتباعت", "Mark the unit sold")}</label>` : ""}` : ""}
    ${manager ? html`<label class="row"><input type="checkbox" name="confirm_reopen" value="1"> ${L(lang, "أأكد (لو الصفقة هترجع لورا)", "I confirm (if the deal goes back)")}</label>` : ""}
    <button type="submit">${L(lang, "حفظ", "Save")}</button>
  </form></section>`
  : ""}
${manager
  ? html`<section class="card" id="correct"><h2>✏️ ${L(lang, "تصحيح (للمدير)", "Correct (managers)")}</h2>
  <form method="post" action="/app/deals/${Deals.refLabel(deal.ref)}" class="stack">${hidden}
    <label>${L(lang, "السعر", "Price")}<input name="price" value="${Number(deal.price)}"></label>
    <label>${L(lang, "العمولة: نسبة أو مبلغ", "Commission: a % or an amount")}<input name="commission" value="${deal.commission_mode === "pct" ? `${Number(deal.commission_pct)}%` : Number(deal.commission_total)}"></label>
    <label>${L(lang, "بروكر خارجي: نسبة أو مبلغ", "External: a % or an amount")}<input name="external" value="${Number(deal.external_share) || ""}"></label>
    <button type="submit">${L(lang, "صحح", "Correct")}</button>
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
      data: balances, manager: false, writable: ["signed", "paid"].includes(deal.status) });
    return page(req, res, { title: ref, nav: "deals", body: html`<h1>${ref}</h1>${notice ? html`<p role="status">${notice}</p>` : ""}${section}` }, status);
  }

  web.get("/deals/:ref", async (req, res, next) => {
    const deal = await Deals.getDeal(pool, req.session.broker, req.params.ref);
    if (!deal) {
      const finance = await DealMoney.moneyDeal(pool, req.session.broker, req.params.ref);
      return finance ? moneyPage(req, res, finance) : next();
    }
    // The message names the status the deal has now (QA round 4 #32).
    const lang = langOf(req);
    const now = Deals.statusLabel(deal.status, lang);
    return dealPage(req, res, deal, { notice: req.query.saved ? L(lang, `✅ الصفقة اتسجلت. حالتها دلوقتي: ${now}.`, `✅ Deal saved. Its status is now: ${now}.`) : req.query.done ? L(lang, `✅ اتحفظ. حالة الصفقة: ${now}.`, `✅ Saved. The deal status is: ${now}.`) : null });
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
    if (deal.finance_draft && change.status === "signed") {
      if (req.body.draft_commission) {
        const commission = parseCommission(String(req.body.draft_commission));
        if (!commission) return dealPage(req, res, deal, { notice: errorText("commission_missing", lang), status: 422 });
        Object.assign(change, commission);
      }
      change.markSold = req.body.draft_mark_sold === "1";
    }
    if (req.body.confirm_reopen === "1") change.confirmReopen = true;
    if (req.body.commission !== undefined) {
      const c = correctionFrom(req.body);
      if (!c) return dealPage(req, res, deal, { notice: `⚠️ ${errorText("commission_missing", lang)}`, status: 422 });
      Object.assign(change, c);
    }
    const r = await Deals.updateDeal(pool, broker, deal.id, change, { version: req.body.version });
    if (r.ok || r.unchanged) return res.redirect(303, `/app/deals/${Deals.refLabel(deal.ref)}?done=1`);
    const fresh = (await Deals.getDeal(pool, broker, deal.id)) || deal;
    if (r.conflict) return dealPage(req, res, fresh, { notice: L(lang, "⚠️ الصفقة اتعدلت من مكان تاني. دي آخر نسخة؛ عيد التعديل.", "⚠️ The deal changed elsewhere. This is the latest version; make your change again."), status: 409 });
    if (r.error === "forbidden") return res.status(403).send(L(lang, "مش مسموح.", "Not allowed."));
    return dealPage(req, res, fresh, { notice: `⚠️ ${errorText(r.error, lang)}`, status: 422 });
  });
}

module.exports = { register };
