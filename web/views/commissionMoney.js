// web/views/commissionMoney.js — The five commission numbers and the deals behind each one (services/commissionView.js), shared by
// the Commissions page and the dashboard. Every number opens the list that adds up to it, and says in one line what it counts.
"use strict";

const crypto = require("node:crypto");
const { html } = require("../html");
const { icon } = require("../icons");
const { L } = require("../../lib/copy");
const { amountsText, moneyWords } = require("../../domain/dealMoney");
const { telUrl, waMeUrl } = require("../../domain/phone");
const Ui = require("./ui");
const Kit = require("./kit");
const { guidedEmpty } = require("./empty");

const VIEWS = ["collected", "owed", "late", "payout", "office"];
const has = (totals) => Object.keys(totals || {}).length > 0;
const amount = (totals, lang = "ar") => html`<bdi dir="${lang === "en" ? "ltr" : "auto"}">${moneyWords(amountsText(totals), lang === "en")}</bdi>`;
const refLabel = (ref) => `D-${String(ref).padStart(4, "0")}`;

function labelOf(view, lang, solo) {
  return {
    collected: L(lang, "اتحصّل", "Collected"),
    owed: L(lang, "لسه متحصّلش", "Still owed"),
    late: L(lang, "متأخر", "Late"),
    payout: solo ? L(lang, "لمكاتب تانية", "To other offices") : L(lang, "مستحق للصرف", "To pay out"),
    office: solo ? L(lang, "صافي ليك", "Yours to keep") : L(lang, "صافي الشركة", "Office keeps")
  }[view];
}

function helpOf(view, lang, solo) {
  return {
    collected: L(lang, "اللي وصل فعلاً في الفترة دي، حتى لو دفعة من صفقة. ومعاه نصيب المكاتب التانية.", "Money that came in during this period, part payments included. It includes other offices' share."),
    owed: L(lang, "كل اللي باقي على الصفقات المتفق عليها لحد النهارده، مهما كانت الصفقة قديمة. ومعاه نصيب المكاتب التانية.", "Everything left on signed deals up to today, however old the deal is. It includes other offices' share."),
    late: L(lang, "الجزء اللي ميعاد تحصيله عدّى. الصفقات من غير ميعاد مش محسوبة هنا.", "The part whose due date has passed. Deals with no due date are not in it."),
    payout: solo
      ? L(lang, "نصيب المكاتب التانية من اللي اتحصّل ولسه ما اتدفعش.", "Other offices' share of the money that came in, not paid to them yet.")
      : L(lang, "نصيب البروكرز والمكاتب التانية من اللي اتحصّل ولسه ما اتدفعش.", "Brokers' and other offices' share of the money that came in, not paid to them yet."),
    office: solo
      ? L(lang, "اللي اتحصّل في الفترة بعد نصيب المكاتب التانية.", "What came in during this period, after other offices' share.")
      : L(lang, "اللي اتحصّل في الفترة بعد نصيب البروكرز والمكاتب التانية.", "What came in during this period, after brokers' and other offices' share.")
  }[view];
}

/** The tiles a person gets: what the office keeps is the owner's, and a lone broker sees a payout only when another office is owed. */
const tilesFor = (summary, solo) => VIEWS.filter((v) => summary[v] && !(solo && v === "payout" && !has(summary.payout)));

/** link(view) is where a tile goes; current marks the open one. */
function tiles({ summary, counts }, { lang, solo, link, current = null }) {
  const note = { owed: counts.owed && L(lang, `${counts.owed} صفقة`, `${counts.owed} ${counts.owed === 1 ? "deal" : "deals"}`), late: counts.late && L(lang, `${counts.late} صفقة`, `${counts.late} ${counts.late === 1 ? "deal" : "deals"}`) };
  return html`<section class="ui-kpis ui-kpis-wrap ui-metrics" data-money-totals>${tilesFor(summary, solo).map((v) => html`<a class="ui-metric-link" href="${link(v)}" data-money-view="${v}"${v === current ? html` aria-current="page"` : ""}>${Ui.kpi({ label: labelOf(v, lang, solo), value: amount(summary[v], lang), delta: note[v] || "", tone: v === "late" && counts.late ? "bad" : "" })}</a>`)}</section>`;
}

/** Brokers with no rate count as earning the whole commission, which hides the office's share. */
function noRateNotice(noRate, lang, canSet, solo = false) {
  if (solo || !noRate?.length) return "";
  const names = noRate.slice(0, 5).map((b) => b.name).join(L(lang, "، ", ", "));
  return Kit.notice({ tone: "warn", live: false, data: { "no-rate": noRate.length }, title: L(lang, `من غير نسبة عمولة: ${names}`, `No commission rate: ${names}`),
    text: L(lang, "بنحسبلهم العمولة كلها، فنصيب الشركة بيظهر أقل من الحقيقي. حدد النسبة للصفقات الجاية، والقديمة بتتعدل من صفحة الصفقة.", "They are counted as earning the full commission, so the office's part shows too low. Set the rate for new deals; change older ones on the deal's page."),
    action: canSet ? Kit.button({ href: "/app/team", label: L(lang, "حدد النسبة", "Set the rate"), variant: "quiet", size: "sm" }) : "" });
}

const payerLabel = (payer, lang) => ({ client: L(lang, "الليد", "Client"), buyer: L(lang, "المشتري", "Buyer"), seller: L(lang, "البائع", "Seller"), developer: L(lang, "المطور", "Developer"), other: L(lang, "جهة أخرى", "Other") }[payer] || payer);

/** One deal: who pays and how much is left, then call, record a payment (all, or one side) and the due date. */
function dealCard(deal, { lang, view, solo, csrf, back, manager }) {
  const href = `/app/deals/${refLabel(deal.ref)}`;
  const open = deal.parties.filter((p) => BigInt(p.outstanding_minor) > 0n);
  const sides = open.filter((p) => p.balanceId && !p.commissionId);
  const developer = open.find((p) => p.commissionId);
  // Money a broker already took is not the client's debt: only what is left beyond it is asked for.
  const held = (p) => BigInt(p.with_brokers_minor || "0");
  const free = (p) => BigInt(p.outstanding_minor) - held(p);
  const clientOwes = open.some((p) => !["developer", "seller"].includes(p.payer) && free(p) > 0n);
  const tel = clientOwes ? telUrl(deal.phone) : null;
  const wa = clientOwes ? waMeUrl(deal.phone) : null;
  const act = (action, fields, button) => html`<form method="post" action="/app/commissions/money/${refLabel(deal.ref)}" class="row"><input type="hidden" name="_csrf" value="${csrf}"><input type="hidden" name="back" value="${back}"><input type="hidden" name="idem" value="${crypto.randomUUID()}"><input type="hidden" name="moneyAction" value="${action}">${fields}${button}</form>`;
  const left = (p) => amount({ [p.currency]: p.outstanding_minor }, lang);
  const facts = view === "payout"
    ? deal.payees.map((p) => [p.type === "external" ? p.name || L(lang, "مكتب تاني", "Other office") : p.name, amount({ [p.currency]: p.minor }, lang)])
    : deal.parties.map((p) => [`${payerLabel(p.payer, lang)}${p.name ? ` · ${p.name}` : ""}`, BigInt(p.outstanding_minor) > 0n
      ? html`${p.outstanding_minor === p.agreed_minor ? left(p) : html`${left(p)} ${L(lang, "باقي من", "left of")} ${amount({ [p.currency]: p.agreed_minor }, lang)}`}${held(p) > 0n ? html` · <span data-with-broker="${p.payer}">${L(lang, "مع البروكر", "with the broker")} ${amount({ [p.currency]: p.with_brokers_minor }, lang)}</span>` : ""}`
      : html`${L(lang, "اتحصّل كله", "All in")} · ${amount({ [p.currency]: p.agreed_minor }, lang)}`]);
  return html`<article class="finance-record ui-card" data-money-row="${deal.dealId}">
    <header class="row between finance-record-head"><div><a class="ui-card-sub finance-record-link" dir="ltr" href="${href}">${refLabel(deal.ref)}${deal.unit ? ` · ${deal.unit}` : ""}</a><h3 dir="auto">${deal.client || "—"}</h3></div>
      ${deal.daysLate ? html`<span class="ui-pill bad" data-late="${deal.daysLate}">${icon("calendar", 14)} ${L(lang, `متأخرة ${deal.daysLate} يوم`, `${deal.daysLate} ${deal.daysLate === 1 ? "day" : "days"} late`)}</span>` : ""}</header>
    ${Ui.kpi({ label: labelOf(view, lang, solo), value: amount(deal.total, lang) })}
    ${Ui.recordFacts([...facts, ...(open.length ? [[L(lang, "ميعاد التحصيل", "Due"), html`<bdi dir="ltr">${deal.dueOn || L(lang, "مش متحدد", "Not set")}</bdi>`]] : []), ...(!solo && deal.closer ? [[L(lang, "اللي قفل", "Closed by"), deal.closer]] : [])])}
    <div class="row">
      ${tel ? Kit.button({ href: tel, icon: "phone", variant: "quiet", size: "sm", label: L(lang, "اتصل", "Call") }) : ""}
      ${wa ? Kit.button({ href: wa, icon: "chat", variant: "quiet", size: "sm", label: L(lang, "واتساب", "WhatsApp"), attrs: { target: "_blank", rel: "noopener" } }) : ""}
      ${open.some((p) => p.payer === "seller" && free(p) > 0n) && deal.unit ? Kit.button({ href: `/app/units/${encodeURIComponent(deal.unit)}`, icon: "key-people", variant: "quiet", size: "sm", label: L(lang, "بيانات البائع", "Seller's contact") }) : ""}
      ${developer ? Kit.button({ href: manager ? `/app/commissions/${developer.commissionId}` : `${href}#deal-money`, icon: "money", size: "sm", label: L(lang, "سجّل دفعة المطور", "Record developer payment") }) : ""}
      ${view === "payout" ? Kit.button({ href: `${href}#deal-money`, icon: "money", size: "sm", label: L(lang, "سجّل الصرف", "Record payout") }) : ""}
    </div>
    ${deal.canReceive && view !== "payout" ? html`<details data-record-payment><summary>${L(lang, "سجّل تحصيل", "Record a payment")}</summary><div class="row">
      ${act("receive_all", "", Kit.button({ icon: "check", size: "sm", label: sides.length > 1 ? L(lang, "الطرفين دفعوا", "Both sides paid") : L(lang, "اتحصّل كله", "All received"), confirm: L(lang, "تسجّل كل الباقي إنه اتحصّل النهارده؟", "Record everything left as received today?") }))}
      ${sides.length > 1 ? sides.filter((p) => free(p) > 0n).map((p) => act("collect", html`<input type="hidden" name="balanceId" value="${p.balanceId}"><input type="hidden" name="amount" value="${require("../../domain/dealMoney").decimalAmount(free(p), p.currency)}">`,
        Kit.button({ variant: "quiet", size: "sm", label: L(lang, `${payerLabel(p.payer, lang)} بس دفع`, `Only the ${payerLabel(p.payer, lang).toLowerCase()} paid`), confirm: L(lang, `تسجّل إن ${payerLabel(p.payer, lang)} دفع الباقي عليه النهارده؟`, `Record the ${payerLabel(p.payer, lang).toLowerCase()}'s part as received today?`) }))) : ""}
      ${sides.filter((p) => free(p) <= 0n).map((p) => Kit.button({ href: `${href}#deal-money`, variant: "quiet", size: "sm", label: L(lang, `أكد الاستلام · ${payerLabel(p.payer, lang)}`, `Confirm handover · ${payerLabel(p.payer, lang)}`) }))}
      ${Kit.button({ href: `${href}#deal-money`, variant: "quiet", size: "sm", label: L(lang, "جزء من المبلغ", "A part payment") })}</div></details>
    <details data-set-due><summary>${deal.dueOn ? L(lang, "غيّر ميعاد التحصيل", "Change the due date") : L(lang, "حدد ميعاد التحصيل", "Set the due date")}</summary>
      ${act("set_due_date", html`<label>${L(lang, "ميعاد التحصيل", "Due date")} <input type="date" name="dueOn" value="${deal.dueOn || ""}" required></label>`, Kit.button({ size: "sm", label: L(lang, "احفظ", "Save") }))}
      ${sides.length > 1 ? html`<p class="muted ui-small">${L(lang, "التاريخ ده للمشتري والبائع مع بعض.", "This date covers the buyer and the seller together.")} <a href="${href}#deal-money">${L(lang, "تاريخ مختلف لطرف واحد", "A different date for one side")}</a></p>` : ""}</details>` : ""}
  </article>`;
}

/** The money view: tiles, what the open number counts, the rate warning and its deals. */
function body(data, { lang, solo, link, csrf, back, manager, owner, pager = "" }) {
  const { view, deals, counts } = data;
  const empty = view === "late" ? [L(lang, "مفيش عمولة متأخرة.", "No late commission."), counts.noDate ? L(lang, `فيه ${counts.noDate} صفقة من غير ميعاد تحصيل. حدد ميعاد عشان نعرف المتأخر.`, `${counts.noDate} ${counts.noDate === 1 ? "deal has" : "deals have"} no due date. Set one so late money shows here.`) : L(lang, "كل المبالغ لسه في ميعادها.", "Every amount is still on time.")]
    : view === "owed" ? [L(lang, "مفيش عمولة باقية.", "Nothing is owed."), L(lang, "الصفقات الموقعة بتظهر هنا لحد ما عمولتها تتحصّل.", "Signed deals show here until their commission is collected.")]
    : view === "payout" ? [L(lang, "مفيش حاجة مستحقة للصرف.", "Nothing to pay out."), helpOf(view, lang, solo)]
    : [L(lang, "مفيش تحصيل في الفترة دي.", "Nothing came in during this period."), L(lang, "جرّب شهر تاني أو اعرض الكل.", "Try another month or show all time.")];
  const toDate = view === "late" && !deals.length && counts.noDate;
  return html`${tiles(data, { lang, solo, link, current: view })}
<p class="muted" data-money-help>${helpOf(view, lang, solo)}</p>
${noRateNotice(data.noRate, lang, owner, solo)}
<section class="commission-list">${deals.length
    ? html`<div class="finance-grid">${deals.map((deal) => dealCard(deal, { lang, view, solo, csrf, back, manager }))}</div>${pager}`
    : guidedEmpty({ symbol: "money", title: empty[0], text: empty[1], href: toDate ? link("owed") : "/app/deals", label: toDate ? L(lang, "حدد المواعيد", "Set due dates") : L(lang, "روح للصفقات", "Go to deals") })}</section>`;
}

module.exports = { tiles, body, noRateNotice, labelOf, amount };
