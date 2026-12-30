// web/views/ownerAgency.js — One agency for the app owner (/app/owner/agencies/:id): is it well and why not, its money, its use, its
// errors and people, then the controls (test mark, source, plan, founding partner, analytics, seats, suspend).
"use strict";

const { html } = require("../html");
const Kit = require("./kit");
const UI = require("./ui");
const Charts = require("./charts");
const Pages = require("./ownerPages");
const { switchField } = require("./switches");
const Phone = require("../../domain/phone");
const Plans = require("../../domain/plans");
const { SOURCES } = require("../../services/trialSignup");
const { LEAVE_REASONS } = require("../../services/ownerAgencies");
const { L } = require("../../lib/copy");
const { T, word, num, egp, counted, dayText, shortDay, planName, reasonText } = require("./ownerText");

const day = (d) => (d ? new Date(d).toLocaleDateString("en-CA", { timeZone: "Africa/Cairo" }) : "");

/** `a` = services/ownerInsight.js insight(). */
function insightSections(a, lang) {
  const wa = a.contact ? Phone.waMeUrl(a.contact.phone) : null;
  const useHeads = [L(lang, "الخطوة", "Action"), L(lang, "الأسبوع ده", "This week"), L(lang, "اللي قبله", "Week before")];
  const payHeads = [T(lang, "payment"), T(lang, "amount"), L(lang, "الحالة", "Status"), L(lang, "التاريخ", "Date")];
  return html`<section class="ui-card" id="agency-head">
  <div class="row">${Pages.agencyTags(a, lang)}<span class="muted">${a.lastSeen ? T(lang, "lastSeen", { d: dayText(lang, a.lastSeen) }) : T(lang, "neverSeen")}</span></div>
  ${a.reasons.length ? html`<h3>${T(lang, "whyRisk")}</h3><ul data-reasons>${a.reasons.map((r) => html`<li data-reason="${r.id}">${reasonText(lang, r)}</li>`)}</ul>` : ""}
  ${wa ? html`<p>${Kit.button({ href: wa, icon: "chat", label: `${T(lang, "whatsappOwner")}: ${a.contact.name}`, attrs: { target: "_blank", rel: "noopener noreferrer" }, data: { "agency-whatsapp": "" } })}</p>` : ""}
</section>
${a.pending.length ? Pages.pendingCard(a.pending, lang, { name: a.name }) : ""}
<div class="ui-card-grid">
${UI.card({ title: T(lang, "planMoney"), id: "plan-money", body: html`${UI.kv([
    [T(lang, "plan"), html`${planName(lang, a.plan)} · ${word(lang, "src", a.source)}${a.nextPlan ? html`<div class="ui-small muted" data-next-plan>${L(lang, `${planName(lang, a.nextPlan)} هتبدأ يوم ${day(a.nextPlanFrom)}`, `${planName(lang, a.nextPlan)} starts on ${day(a.nextPlanFrom)}`)}</div>` : ""}`],
    ...(a.until ? [[L(lang, "لحد", "Until"), dayText(lang, a.until)]] : []),
    [T(lang, "monthlyValue"), egp(lang, a.monthlyEgp)], [T(lang, "paid30"), egp(lang, a.paidEgp30)], [T(lang, "paidAll"), egp(lang, a.paidEgpAll)], [T(lang, "ai30"), egp(lang, a.aiEgp30)]
  ])}${a.payments.length ? html`<details><summary>${T(lang, "payments")}</summary>${UI.table({ head: [payHeads[0], { text: payHeads[1], num: true }, payHeads[2], payHeads[3]], body: a.payments.map((p) => html`<tr><td class="primary">${Pages.paymentWhat(p, lang)}${p.gift ? html` ${Kit.tag({ text: L(lang, "هدية", "Gift") })}` : ""}</td><td class="num" data-label="${payHeads[1]}">${egp(lang, p.amountEgp)}</td><td data-label="${payHeads[2]}">${word(lang, "st", p.status)}</td><td data-label="${payHeads[3]}">${dayText(lang, p.at)}${p.status === "confirmed" ? html` <a href="/app/owner/payments/${p.id}/receipt" target="_blank" rel="noopener">${T(lang, "receipt")}</a>${p.gift ? "" : html`<form method="post" action="/app/owner/payments/${p.id}/refund" data-confirm="${T(lang, "refundAsk")}">${Kit.button({ type: "submit", variant: "quiet", size: "sm", label: T(lang, "refundPay") })}</form>`}` : ""}</td></tr>`) })}</details>` : ""}${a.undoId ? html`<form method="post" action="/app/owner/payments/${a.undoId}/undo" data-confirm="${T(lang, "undoAsk")}">${Kit.button({ type: "submit", variant: "quiet", size: "sm", label: T(lang, "undoPay") })}</form>` : ""}` })}
${UI.card({ title: T(lang, "usage"), id: "usage", body: html`<p>${[T(lang, "people", { a: num(a.activeWeek), b: num(a.brokers) }), counted(lang, a.units, "unit"), T(lang, "leads30", { n: counted(lang, a.leads30, "lead") })].join(" · ")}</p>
  <p class="ui-chart-title">${T(lang, "days14")}</p>${a.days.some((d) => d.n) ? Charts.columns(a.days.map((d) => ({ day: shortDay(lang, d.day), n: d.n })), "n", { title: T(lang, "days14"), name: "agency-days", heads: [L(lang, "اليوم", "Day"), L(lang, "خطوات", "Actions")], lang }) : a.lastSeen ? html`<p class="muted">${T(lang, "lastSeen", { d: dayText(lang, a.lastSeen) })}</p>` : html`<p class="muted">${T(lang, "noUse")}</p>`}
  <details><summary>${T(lang, "byAction")}</summary>${UI.table({ head: useHeads, body: a.actions.map((x) => html`<tr data-action-count="${x.id}"><td class="primary">${word(lang, "act", x.id)}</td><td class="num" data-label="${useHeads[1]}">${num(x.week)}</td><td class="num" data-label="${useHeads[2]}">${num(x.prevWeek)}</td></tr>`) })}</details>` })}
</div>
${a.errors.length ? html`<h2 id="errors">${T(lang, "errorsHit")}</h2><div class="stack">${a.errors.map((p) => Pages.problemCard(p, lang, `/app/owner/agencies/${a.id}`))}</div>` : UI.card({ title: T(lang, "errorsHit"), id: "errors", body: html`<p class="muted">${T(lang, "noErrors")}</p>` })}`;
}

/** The people of the agency with their last visit (null when the numbers did not load). */
function teamCard(team, people, lang, agencyId) {
  const seen = new Map((people || []).map((p) => [p.id, p.lastActive]));
  const role = (r) => word(lang, "role", r === "admin" ? "manager" : r);
  return UI.card({ title: T(lang, "team"), id: "team", cls: "list", body: team.length ? html`<ul class="rows">${team.map((b) => html`<li class="listrow">${b.name} <span class="muted ui-small">${role(b.role)}</span>${!b.is_active ? Kit.tag({ text: L(lang, "مقفول", "Off"), tone: "bad" }) : people ? html`<b class="muted ui-small">${seen.get(b.id) ? T(lang, "lastSeen", { d: dayText(lang, seen.get(b.id)) }) : T(lang, "neverActive")}</b>` : ""}${b.is_active ? html`<details><summary>${L(lang, "دعم", "Support")}</summary>
    <form method="post" action="/app/owner/agencies/${agencyId}/people/${b.id}/sign-out" data-confirm="${L(lang, `تخرّج ${b.name} من كل الأجهزة؟`, `Sign ${b.name} out everywhere?`)}">${Kit.button({ type: "submit", variant: "quiet", size: "sm", label: T(lang, "signOutBtn") })}</form>
    <form method="post" action="/app/owner/agencies/${agencyId}/people/${b.id}/phone" class="row" data-confirm="${T(lang, "phoneBtn")}؟"><input name="phone" inputmode="tel" required aria-label="${T(lang, "phoneNew")}" placeholder="01xxxxxxxxx">${Kit.button({ type: "submit", variant: "quiet", size: "sm", label: T(lang, "phoneBtn") })}</form></details>` : ""}</li>`)}</ul>` : html`<p class="muted">${T(lang, "noPeople")}</p>` });
}

/** What the owner can change. `a` = services/ownerAgencies.js get(). */
function controls(a, lang, founding) {
  const save = (label = L(lang, "حفظ", "Save")) => Kit.button({ type: "submit", variant: "quiet", label });
  return html`<section class="ui-card stack" id="control"><h2>${T(lang, "control")}</h2>
  <form method="post" action="/app/owner/agencies/${a.id}/test" class="stack" data-test-switch="${a.is_test ? "1" : "0"}">
    ${switchField({ name: "on", value: "1", on: a.is_test, lang, label: T(lang, "testSwitch"), sentence: T(lang, "testHint") })}${save()}
  </form>
  <form method="post" action="/app/owner/agencies/${a.id}/source" class="stack">
    ${Kit.select({ name: "source", label: T(lang, "source"), value: a.signup_source || "", options: [["", word(lang, "so", "unknown")], ...SOURCES.map((s) => [s, word(lang, "so", s)])] })}${save()}
  </form>
</section>
<section class="ui-card stack" id="message"><h2>${L(lang, "رسالة للمديرين", "Message its managers")}</h2>
  <form method="post" action="/app/owner/agencies/${a.id}/message" class="stack" data-confirm="${L(lang, `تبعت الرسالة لمديرين ${a.name}؟`, `Send this to ${a.name}'s managers?`)}">
    <label>${L(lang, "العنوان", "Title")}<input name="title" required maxlength="120"></label>
    <label>${L(lang, "التفاصيل (اختياري)", "Details (optional)")}<textarea name="body" rows="3" maxlength="600"></textarea></label>
    ${Kit.button({ type: "submit", variant: "quiet", label: L(lang, "ابعت", "Send") })}
  </form>
</section>
<section class="ui-card stack" id="plan"><h2>${T(lang, "changePlan")}</h2>
  <form method="post" action="/app/owner/agencies/${a.id}/plan" class="stack" data-confirm="${T(lang, "planAsk", { a: a.name })}">
    <div class="pills">${Plans.plansFor(a.plan).map((p) => Kit.choice({ name: "plan", value: p.id, checked: p.id === a.plan, text: Plans.planName(p, lang) }))}</div>
    <div class="grid two">
      <label>${L(lang, "مدفوعة لحد", "Paid until")}<input type="date" name="until" value="${day(a.paid_until)}"></label>
      <label>${L(lang, "أو عدد شهور من النهارده", "Or months from today")}<input type="number" name="months" min="0" max="36" inputmode="numeric"></label>
    </div>
    ${switchField({ name: "pilot", value: "1", on: a.pilot, lang, label: T(lang, "pilot"), sentence: L(lang, "الشركة على باقة Office ببلاش لحد ما الـPOC يخلص.", "The agency is on the Office plan for free until the POC ends.") })}
    ${switchField({ name: "shorten", value: "1", on: false, lang, label: L(lang, "قصّر المدة", "Shorten the time"), sentence: L(lang, "لازم لو التاريخ الجديد قبل النهاية الحالية: الوقت اللي الشركة دفعته بيضيع.", "Needed when the new end is before the current one: the agency loses time it has.") })}
    ${Kit.button({ type: "submit", label: T(lang, "changePlan") })}
  </form>
  <p class="muted ui-small">${L(lang, "هنا بتغير باقة الشركة ومدتها بس، من غير تسجيل فلوس. لو الشركة دفعت، استخدم «مدّد الاشتراك».", "This only changes the agency's plan and dates and records no money. If the agency paid, use Extend.")}</p>
</section>
${Plans.tierOf(a.plan) < 0 ? "" : html`<section class="ui-card stack" id="extend"><h2>${L(lang, "مدّد الاشتراك", "Extend the subscription")}</h2>
  <p class="muted">${L(lang, "الشهور بتتضاف على النهاية الحالية، أو من النهارده لو الباقة خلصت، والمبلغ بيتسجّل كدفعة مؤكدة.", "The months are added to the current end, or from today if the plan has ended, and the amount is recorded as a confirmed payment.")}${a.paid_until ? html` ${L(lang, "النهاية الحالية:", "Current end:")} <time dir="ltr">${day(a.paid_until)}</time>` : ""}</p>
  <form method="post" action="/app/owner/agencies/${a.id}/extend" class="stack" data-confirm="${L(lang, `تمدّد اشتراك ${a.name} وتسجّل المبلغ؟`, `Extend ${a.name} and record the amount?`)}">
    <div class="grid two">
      <label>${L(lang, "عدد الشهور", "Months")}<input type="number" name="months" min="1" max="36" required inputmode="numeric"></label>
      <label>${L(lang, "المبلغ اللي وصل (ج.م)", "Amount received (EGP)")}<input type="number" name="amount" min="0" inputmode="numeric"></label>
    </div>
    ${switchField({ name: "gift", value: "1", on: false, lang, label: L(lang, "هدية", "Gift"), sentence: L(lang, "من غير فلوس: بتتسجّل بصفر ومش بتتحسب في الدخل. سيب المبلغ فاضي.", "No money: recorded as 0 and never counted as revenue. Leave the amount empty.") })}
    ${Kit.button({ type: "submit", label: L(lang, "مدّد", "Extend") })}
  </form>
</section>`}
<details class="ui-card stack" id="more-controls"><summary>${L(lang, "إعدادات إضافية", "More controls")}</summary>
<div class="stack">
<div class="stack" id="leave-reason"><h3>${T(lang, "leaveWhy")}</h3>
  <form method="post" action="/app/owner/agencies/${a.id}/leave-reason" class="stack">
    ${Kit.select({ name: "reason", label: T(lang, "leaveWhy"), value: a.leave_reason || "", options: [["", "—"], ...LEAVE_REASONS.map((r) => [r, word(lang, "why", r)])] })}${save()}
  </form>
</div>
<div class="stack" id="founding" data-founding-partner="${a.founding_partner ? "1" : "0"}"><h3>${L(lang, "شريك مؤسس", "Founding Partner")}</h3>
  <p class="muted">${L(lang, `أول ${founding.max} شركة بس. المستخدمين: ${founding.used} من ${founding.max}. الشريك المؤسس بيتثبّت له سعر أول تجديد؛ الباقي (صفر رسوم تأسيس، مساعدة نقل البيانات) تشغيلي بإيدك.`, `First ${founding.max} agencies only. Used: ${founding.used} of ${founding.max}. A Founding Partner keeps the price for the first renewal cycle; the rest (no setup fee, migration help) is done by hand.`)}</p>
  <form method="post" action="/app/owner/agencies/${a.id}/founding" class="stack">
    ${switchField({ name: "founding", value: "1", on: a.founding_partner, lang, label: L(lang, "شريك مؤسس", "Founding Partner"), sentence: L(lang, "تثبيت سعر التجديد الأول.", "Locks the price for the first renewal cycle.") })}
    ${Kit.button({ type: "submit", variant: "quiet", label: L(lang, "حفظ", "Save") })}
  </form>
</div>
<div class="stack" id="price-lock"><h3>${L(lang, "تثبيت السعر", "Price lock")}</h3>
  <p class="muted">${a.lock_until && new Date(a.lock_until) > new Date() ? L(lang, `السعر متثبّت لحد ${day(a.lock_until)}.`, `Prices are locked until ${day(a.lock_until)}.`) : L(lang, "مفيش تثبيت دلوقتي.", "No lock now.")}</p>
  <form method="post" action="/app/owner/agencies/${a.id}/price-lock" class="stack">
    ${switchField({ name: "lock", value: "1", on: Boolean(a.price_lock_manual && new Date(a.lock_until) > new Date()), lang, label: L(lang, "ثبّت أسعار النهارده ١٢ شهر", "Keep today's prices for 12 months"), sentence: L(lang, "للدفع الشهري أو السنوي.", "For monthly or yearly payments.") })}
    ${Kit.button({ type: "submit", variant: "quiet", label: L(lang, "حفظ", "Save") })}
  </form>
</div>
<div class="stack" id="analytics" data-analytics-enabled="${a.analytics_enabled ? "1" : "0"}"><h3>${L(lang, "تحليلات السوق", "Market analytics")}</h3>
  <p class="muted">${L(lang, "لو فتحتها، مديرين الشركة (مش البروكرز) بيشوفوا صفحة «السوق»: مسار الليدز بتوعهم جنب متوسط السوق وتقارير المناطق اللي عندهم فيها وحدات. الأرقام مجمّعة ومجهولة.", "When on, the agency's managers (not brokers) see the Market page: their own lead funnel next to the market median and reports for the places where they have units. The numbers are anonymous aggregates.")}</p>
  <form method="post" action="/app/owner/agencies/${a.id}/analytics" class="stack">
    ${switchField({ name: "on", value: "1", on: a.analytics_enabled, lang, label: L(lang, "تحليلات السوق", "Market analytics"), sentence: L(lang, "الشركة تشوف صفحة السوق.", "The agency sees the Market page.") })}
    ${Kit.button({ type: "submit", variant: "quiet", label: L(lang, "حفظ", "Save") })}
  </form>
</div>
${Plans.tierOf(a.plan) < 0 ? "" : html`<div class="stack" id="extra-seats" data-extra-seats="${a.extra_seats || 0}"><h3>${L(lang, "مستخدمين إضافيين (إداري)", "Extra seats (admin)")}</h3>
  <p class="muted">${L(lang, `حاليا: ${a.extra_seats || 0} من ${Plans.EXTRA_SEAT.max}. ${Plans.EXTRA_SEAT.priceEgp} ج.م للمستخدم في الشهر، بتتحاسب مقدماً على الشهور اللي فاضلة، وكل مستخدم بيزود ${Plans.EXTRA_SEAT.credits} رصيد في الشهر. مش ظاهرة للشركة غير في الإجماليات. بتتصفر لما تبدأ فترة مدفوعة جديدة بعد الانتهاء.`, `Now: ${a.extra_seats || 0} of ${Plans.EXTRA_SEAT.max}. ${Plans.EXTRA_SEAT.priceEgp} EGP a seat a month, billed up front for the months left; each seat adds ${Plans.EXTRA_SEAT.credits} credits a month. Agencies only see it in their seat and credit totals. Reset when a new paid period starts after expiry.`)}</p>
  <form method="post" action="/app/owner/agencies/${a.id}/extra-seats" class="row" data-confirm="${L(lang, "تسجّل دفعة مؤكدة وتزود المستخدمين؟", "Record a confirmed payment and add the seats?")}">
    <label>${L(lang, "عدد المستخدمين", "Seats")} <input name="seats" type="number" min="1" max="${Plans.EXTRA_SEAT.max}" required size="3"></label>
    ${Kit.button({ type: "submit", label: L(lang, "ضيف", "Add") })}
  </form>
</div>`}
</div></details>
<section class="ui-card stack" id="suspend"><h2>${a.suspended_at ? L(lang, "الشركة موقوفة", "Suspended") : L(lang, "إيقاف الشركة", "Suspend the agency")}</h2>
  <p class="muted">${a.suspended_at ? L(lang, `اتوقفت ${day(a.suspended_at)}. الرجوع بيرجّع نفس البروكرز اللي كانوا شغالين.`, `Suspended ${day(a.suspended_at)}. Resuming brings back the same brokers.`) : L(lang, "كل البروكرز بيقفوا عن الشغل (البيانات بتفضل كما هي) لحد ما ترجعها.", "Every broker stops working (all data stays) until you resume it.")}</p>
  <form method="post" action="/app/owner/agencies/${a.id}/${a.suspended_at ? "resume" : "suspend"}" data-confirm="${a.suspended_at ? L(lang, "ترجع الشركة؟", "Resume this agency?") : L(lang, `توقف ${a.name}؟`, `Suspend ${a.name}?`)}">${Kit.button({ type: "submit", danger: !a.suspended_at, label: a.suspended_at ? L(lang, "رجّع الشركة", "Resume") : L(lang, "أوقف الشركة", "Suspend") })}</form>
</section>
<p>${Kit.button({ href: `/app/owner/agencies/${a.id}/ai-log`, label: L(lang, "سجل الذكاء الاصطناعي", "AI log"), variant: "quiet", size: "sm" })}</p>`;
}

module.exports = { insightSections, teamCard, controls };
