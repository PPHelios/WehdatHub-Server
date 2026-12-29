// web/views/payment.js — The words and the pieces of the payment calculator, payment offers and the budget search, shared
// by the signed-in pages (web/routes/payment.js) and the client's offer page (web/routes/publicOffer.js). The words are the
// app's (WehdatHub-App apps/mobile/src/paymentText.ts). Money is in Latin digits.
"use strict";

const Kit = require("./kit");
const Charts = require("./charts");
const { html } = require("../html");
const { rowLabel } = require("../../domain/paymentRows");
const { disclaimer, reasonText } = require("../../domain/paymentOfferText");

const TEXT = {
  ar: {
    calculator: "حاسبة السداد", offer: "عرض سداد", offers: "خطط السداد للعميل", budgetFit: "حسب ميزانية الليد",
    plans: "أنظمة السداد", customPlan: "نظام تاني", option: "اختيار {n}", addOption: "قارن باختيار تاني", removeOption: "شيل الاختيار ده",
    price: "السعر", downPct: "المقدم %", downAmount: "أو المقدم بالمبلغ", years: "سنين التقسيط", frequency: "دورية القسط",
    advanced: "تفاصيل أكتر", deliveryPct: "دفعة الاستلام %", discount: "الخصم %", fees: "مصاريف إضافية", maintenance: "وديعة الصيانة %",
    maintenanceDue: "ميعاد الصيانة", dueDelivery: "عند الاستلام", dueInstallments: "مع الأقساط", dueContract: "عند التعاقد",
    toOwner: "المطلوب للمالك", transferFee: "رسوم التنازل", clubFee: "اشتراك النادي", remaining: "الباقي للمطوّر", installmentValue: "قيمة القسط",
    monthly: "شهري", quarterly: "ربع سنوي", semi_annual: "نص سنوي", annual: "سنوي",
    down: "المقدم", cash: "دفع كاش", installment: "القسط", first12: "أول 12 شهر", atLeast: "على الأقل {v}", total: "الإجمالي", netPrice: "السعر بعد الخصم",
    atDelivery: "دفعة الاستلام", milestones: "دفعات مرحلية", maintenanceRow: "الصيانة", feesTotal: "المصاريف", monthlyEq: "يعادل في الشهر",
    byYear: "الدفع سنة بسنة", year: "سنة {n}", schedule: "كل المواعيد", atDeliveryUndated: "عند الاستلام", noDate: "الميعاد مش محدد",
    date: "الميعاد", item: "البند", amount: "المبلغ",
    notCounted: "مش محسوب: {s}", down_payment: "المقدم", installments: "الأقساط", m_maintenance: "الصيانة", m_fees: "المصاريف", delivery: "دفعة الاستلام",
    err_price: "اكتب السعر عشان نحسب.", err_over_100: "المقدم والدفعات أكبر من السعر. قلل منهم.", err_balance_undated: "ميعاد الاستلام مش معروف، فلازم سنين تقسيط للباقي.",
    err_years: "راجع سنين التقسيط.", err_resale: "راجع أرقام الريسيل.", err_input: "راجع الأرقام المكتوبة.",
    outside: "النظام ده بره حدود المطور: {s}",
    send: "ابعت عرض سداد", commission: "العمولة (اختياري)", commissionCurrency: "عملة المبلغ", commissionHint: "اكتب 2.5% للنسبة، أو المبلغ من غير % (مثلاً 50000). بتظهر للعميل في الرسالة والملف.", updateOffer: "حدّث العمولة والرسالة", currentPlan: "خطة السداد الحالية", sendPlan: "ابعت خطة السداد", paid: "المدفوع", lastDate: "آخر قسط", editUnit: "عدّل أرقام الوحدة",
    foundTitle: "أرقام مكتوبة في وصف الوحدة", foundSave: "احفظها في الوحدة", sendApproval: "ابعت للموافقة",
    calculate: "احسب", excel: "حمّل الجدول (إكسيل)", edited: "معدّل",
    pickUnit: "الوحدة", anyUnit: "سعر تاني", unitTypes: "أنواع الوحدات", from: "من",
    forWhom: "العرض لمين؟", leadRef: "رقم الليد (اختياري)", clientName: "اسم العميل (اختياري)", clientPhone: "رقم العميل (اختياري)", messageLang: "لغة العرض",
    create: "اعمل العرض",
    created: "العرض اتعمل.", waitingApproval: "العرض مستني موافقة المدير.", approved: "العرض اتوافق عليه.", declinedDone: "العرض اترفض.", withdrawn: "العرض اتسحب.",
    st_needs_approval: "مستني موافقة", st_ready: "جاهز", st_declined: "اترفض", st_revoked: "اتسحب", sent: "اتبعت",
    all: "الكل", waiting: "مستنية موافقة", waitingCount: "عروض سداد مستنية الموافقة ({n})", noOffers: "لسه مفيش عروض سداد.", allOffers: "كل العروض",
    priceAt: "السعر بتاريخ {d}", priceChanged: "السعر اتغير وبقى {v}. اعمل عرض جديد بالسعر الحالي.",
    by: "من {n}", opens: "مرات الفتح", pdfs: "فتح PDF", showings: "طلبات المعاينة", lastOpened: "آخر فتح", notOpened: "لسه ماتفتحش",
    whatsapp: "ابعت واتساب", pdf: "ملف PDF", approve: "موافقة", decline: "رفض", declineNote: "سبب الرفض", declinedBecause: "سبب الرفض: {s}",
    withdraw: "سحب العرض", withdrawAsk: "تسحب العرض؟ اللينك هيقف عند العميل.",
    fitDown: "المقدم المتاح", fitInstallment: "أقصى قسط", fitYears: "سنين التقسيط (اختياري)", fitType: "نوع الوحدة", anyType: "أي نوع",
    fitAsk: "اكتب المقدم والقسط عشان تظهر الوحدات المناسبة.", fits: "في الميزانية", near: "قريبة من الميزانية", noFit: "مفيش وحدات في الميزانية دي.", fitShow: "اعرض الوحدات",
    overDown: "المقدم أعلى بـ {v}", overMonthly: "الشهري أعلى بـ {v}", pick: "اختيار", compare: "اعمل لينك المقارنة", max5: "من وحدتين لحد 5 وحدات."
  },
  en: {
    calculator: "Payment calculator", offer: "Payment offer", offers: "Payment plans", budgetFit: "By client's budget",
    plans: "Payment plans", customPlan: "Custom", option: "Option {n}", addOption: "Compare another option", removeOption: "Remove this option",
    price: "Price", downPct: "Down payment %", downAmount: "Or down payment amount", years: "Installment years", frequency: "Installment frequency",
    advanced: "More details", deliveryPct: "Payment at delivery %", discount: "Discount %", fees: "Extra fees", maintenance: "Maintenance deposit %",
    maintenanceDue: "Maintenance due", dueDelivery: "At delivery", dueInstallments: "With installments", dueContract: "At contract",
    toOwner: "Paid to the owner", transferFee: "Transfer fee", clubFee: "Club fee", remaining: "Left to the developer", installmentValue: "Installment amount",
    monthly: "Monthly", quarterly: "Quarterly", semi_annual: "Semi-annual", annual: "Annual",
    down: "Down payment", cash: "Cash payment", installment: "Installment", first12: "First 12 months", atLeast: "At least {v}", total: "Full total", netPrice: "Price after discount",
    atDelivery: "Payment at delivery", milestones: "Milestone payments", maintenanceRow: "Maintenance", feesTotal: "Fees", monthlyEq: "Monthly equivalent",
    byYear: "Cost by year", year: "Year {n}", schedule: "All dates", atDeliveryUndated: "At delivery", noDate: "Date not set",
    date: "Due", item: "Item", amount: "Amount",
    notCounted: "Not counted: {s}", down_payment: "down payment", installments: "installments", m_maintenance: "maintenance", m_fees: "fees", delivery: "payment at delivery",
    err_price: "Enter the price to calculate.", err_over_100: "The down payment and payments are more than the price. Lower them.", err_balance_undated: "The delivery date is unknown, so the balance needs installment years.",
    err_years: "Check the installment years.", err_resale: "Check the resale numbers.", err_input: "Check the numbers you typed.",
    outside: "This plan is outside the developer's limits: {s}",
    send: "Send payment offer", commission: "Commission (optional)", commissionCurrency: "Amount currency", commissionHint: "Write 2.5% for a percentage, or the amount without % (like 50000). The client sees it in the message and the file.", updateOffer: "Update commission and message", currentPlan: "Current payment plan", sendPlan: "Send payment plan", paid: "Already paid", lastDate: "Last installment", editUnit: "Edit the unit's numbers",
    foundTitle: "Numbers written in the unit's description", foundSave: "Save them on the unit", sendApproval: "Send for approval",
    calculate: "Calculate", excel: "Download schedule (Excel)", edited: "edited",
    pickUnit: "Unit", anyUnit: "Another price", unitTypes: "Unit types", from: "from",
    forWhom: "Who is the offer for?", leadRef: "Lead reference (optional)", clientName: "Client name (optional)", clientPhone: "Client number (optional)", messageLang: "Offer language",
    create: "Create offer",
    created: "Offer created.", waitingApproval: "The offer is waiting for a manager's approval.", approved: "Offer approved.", declinedDone: "Offer declined.", withdrawn: "Offer withdrawn.",
    st_needs_approval: "Waiting for approval", st_ready: "Ready", st_declined: "Declined", st_revoked: "Withdrawn", sent: "Sent",
    all: "All", waiting: "Waiting for approval", waitingCount: "Payment offers waiting for approval ({n})", noOffers: "No payment offers yet.", allOffers: "All offers",
    priceAt: "Price as of {d}", priceChanged: "The price changed to {v}. Make a new offer with the current price.",
    by: "By {n}", opens: "Opens", pdfs: "PDF opens", showings: "Showing requests", lastOpened: "Last opened", notOpened: "Not opened yet",
    whatsapp: "Send on WhatsApp", pdf: "PDF", approve: "Approve", decline: "Decline", declineNote: "Reason for declining", declinedBecause: "Declined: {s}",
    withdraw: "Withdraw offer", withdrawAsk: "Withdraw this offer? The client's link stops working.",
    fitDown: "Down payment they have", fitInstallment: "Highest installment", fitYears: "Installment years (optional)", fitType: "Unit type", anyType: "Any type",
    fitAsk: "Enter the down payment and installment to see what fits.", fits: "Within budget", near: "Close to budget", noFit: "No units within this budget.", fitShow: "Show units",
    overDown: "Down payment over by {v}", overMonthly: "Monthly over by {v}", pick: "Pick", compare: "Make comparison link", max5: "From 2 to 5 units."
  }
};

const FREQUENCIES = ["monthly", "quarterly", "semi_annual", "annual"];
const t = (lang) => TEXT[lang === "en" ? "en" : "ar"];
const fill = (s, values) => Object.entries(values).reduce((out, [k, v]) => out.replace(`{${k}}`, String(v)), s);
const number = (n) => Math.round(Number(n) || 0).toLocaleString("en-US");
const currencyName = (currency = "EGP", lang = "ar") => (currency === "EGP" ? (lang === "en" ? "EGP" : "ج.م") : currency);
const money = (n, lang, currency = "EGP") => `${number(n)} ${currencyName(currency, lang)}`;
/** "32 × 281,250 ج.م"; the digits keep their order in Arabic. */
const installments = (r, lang, currency) => html`<bdi dir="ltr">${r.installments} × ${number(r.installment)}</bdi> ${currencyName(currency, lang)}`;
/** "2027-03-25" → "25/03/2027". */
const day = (iso) => (iso ? String(iso).slice(0, 10).split("-").reverse().join("/") : "");
const date = (iso) => html`<bdi dir="ltr">${day(iso)}</bdi>`;
const list = (lang, items) => items.join(lang === "en" ? ", " : "، ");
const reasonsText = (reasons, lang) => list(lang, reasons.map((r) => reasonText(r, lang)));
const missingText = (missing, lang) => list(lang, missing.map((m) => t(lang)[m === "maintenance" ? "m_maintenance" : m === "fees" ? "m_fees" : m] || m));
const first12 = (r, lang) => (r.first12.missing.length ? fill(t(lang).atLeast, { v: money(r.first12.total, lang, r.currency) }) : money(r.first12.total, lang, r.currency));
const errorText = (error, lang) => t(lang)[`err_${error}`] || t(lang).err_input;
const isCash = (r) => (r.rows || []).some((x) => x.kind === "cash");

const pairs = (rows, cls = "pay-kv") => html`<dl class="${cls}">${rows.filter(Boolean).map(([label, value, data]) => html`<div${data ? html` data-fig="${data}"` : ""}><dt>${label}</dt><dd>${value}</dd></div>`)}</dl>`;

/** The dated table: date, item, amount, with the total at the end. */
function datesTable(r, lang) {
  const s = t(lang);
  const when = (row) => (row.date ? date(row.date) : row.kind === "delivery" || row.kind === "maintenance" ? s.atDeliveryUndated : s.noDate);
  return html`<table class="pay-rows"><thead><tr><th scope="col">${s.date}</th><th scope="col">${s.item}</th><th scope="col">${s.amount}</th></tr></thead>
  <tbody>${r.rows.map((row) => html`<tr><td>${when(row)}</td><td>${rowLabel(row, lang)}</td><td>${money(row.amount, lang, r.currency)}</td></tr>`)}</tbody>
  <tfoot><tr><th scope="row" colspan="2">${s.total}</th><td>${money(r.grand_total, lang, r.currency)}</td></tr></tfoot></table>`;
}

/** One option's figures: the summary, cost by year (every year, in order) and all the dates, folded. */
function resultDetails(r, lang, { name = "pay", open = false } = {}) {
  const s = t(lang);
  const line = (label, value) => (value ? [label, money(value, lang, r.currency)] : null);
  const years = r.by_year.map((y) => ({ label: fill(s.year, { n: y.year }), value: y.total, text: money(y.total, lang, r.currency) }));
  const others = r.other_fees || [];
  return html`<div class="stack" data-result>
  ${pairs([
    line(s.paid, r.current?.paid),
    line(s.remaining, r.current?.remaining),
    r.current?.end ? [s.lastDate, date(r.current.end)] : null,
    r.discount ? line(s.netPrice, r.net) : null,
    [isCash(r) ? s.cash : s.down, money(r.down, lang, r.currency), "down"],
    r.installments ? [s.installment, installments(r, lang, r.currency), "installment"] : null,
    r.installments ? line(s.monthlyEq, r.monthly) : null,
    line(s.milestones, r.milestones_total),
    line(s.atDelivery, r.at_delivery),
    line(s.maintenanceRow, r.maintenance),
    line(s.feesTotal, r.fees_total),
    ...others.map((f) => [f.label, money(f.amount, lang, f.currency)]),
    [s.first12, first12(r, lang), "first12"],
    [s.total, money(r.grand_total, lang, r.currency), "total"]
  ])}
  ${r.first12.missing.length ? html`<p class="ui-small pay-missing">${fill(s.notCounted, { s: missingText(r.first12.missing, lang) })}</p>` : ""}
  ${years.length > 1 ? html`<div><h3>${s.byYear}</h3>${Charts.hbars(years, { title: s.byYear, name: `${name}-years`, heads: [s.byYear, s.amount], max: years.length, lang })}</div>` : ""}
  <details class="pay-dates"${open ? html` open` : ""}><summary>${s.schedule}</summary>${datesTable(r, lang)}</details>
</div>`;
}

const disclaimerText = (lang) => html`<p class="pay-disclaimer" data-disclaimer>${disclaimer(lang)}</p>`;

const STATUS_TONE = { needs_approval: "warn", ready: "ok", declined: "bad", revoked: "" };

function statusPills(o, lang) {
  const s = t(lang);
  return html`<p class="row wrap">${Kit.tag({ text: s[`st_${o.status}`] || o.status, tone: STATUS_TONE[o.status] || "", data: { status: o.status } })}${o.sent_at ? Kit.tag({ text: s.sent }) : ""}</p>`;
}

/** One payment offer in a list: what, for whom, the price, its state and whether it was opened. */
function offerRow(o, lang) {
  const s = t(lang);
  const who = o.lead ? o.lead.name || o.lead.ref : o.client_name;
  return html`<a class="ui-card pay-offer" href="/app/payment/offers/${o.id}" data-offer="${o.id}">
  <strong dir="auto">${o.title || o.code}</strong>
  <span class="muted">${[money(o.price, lang, o.currency), who, o.mine || !o.by ? null : fill(s.by, { n: o.by }), day(o.created_at)].filter(Boolean).map((v, i) => html`${i ? " · " : ""}<bdi>${v}</bdi>`)}</span>
  ${statusPills(o, lang)}
  ${o.sent_at ? html`<span class="muted ui-small">${o.opens ? `${s.opens}: ${o.opens}` : s.notOpened}</span>` : ""}
</a>`;
}

module.exports = {
  TEXT, FREQUENCIES, t, fill, number, money, currencyName, installments, day, date, list, reasonsText, missingText, first12, errorText, isCash,
  pairs, datesTable, resultDetails, disclaimerText, statusPills, offerRow
};
