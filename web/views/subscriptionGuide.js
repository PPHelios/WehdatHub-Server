// web/views/subscriptionGuide.js — The guide's "Subscription & credits" page. Prices, limits, credits and trials are read
// live from the plans the server sells (domain/plans.js, filled from the database), never written into the text.
"use strict";

const { html } = require("../html");
const { pageHeading } = require("./kit");
const { L } = require("../../lib/copy");
const Plans = require("../../domain/plans");
const Billing = require("../../services/billing");
const Signup = require("../../services/signup");

const num = (n) => Number(n).toLocaleString("en-US");

/** The trial tiers open for sign-up now (none when sign-up is off). */
async function openTrials(db) {
  const { enabled, tiers } = await Signup.trialSettings(db);
  return enabled ? Object.entries(tiers).filter(([, t]) => t.enabled).map(([id, t]) => ({ id, ...t })) : [];
}

function subscriptionGuide(lang, trials) {
  const egp = (n) => `${num(n)} ${L(lang, "ج.م", "EGP")}`;
  const users = (n) => `${n} ${L(lang, "مستخدم", n === 1 ? "user" : "users")}`;
  const units = (n) => (n >= Plans.UNLIMITED ? L(lang, "وحدات بلا حد", "Unlimited units") : `${num(n)} ${L(lang, "وحدة", "units")}`);
  const months = (m) => (m === 1 ? L(lang, "شهر", "1 month") : L(lang, `${m} شهور`, `${m} months`));
  const section = (id, title, body) => html`<section class="ui-card stack" id="${id}"><h2>${title}</h2>${body}</section>`;
  const steps = (list) => html`<ol>${list.map((s) => html`<li>${s}</li>`)}</ol>`;
  const points = (list) => html`<ul>${list.map((s) => html`<li>${s}</li>`)}</ul>`;
  return html`<article class="manual-article">
${pageHeading({ title: L(lang, "الاشتراك والرصيد", "Subscription & credits") })}
${section("sub-plans", L(lang, "الباقات والأسعار", "Plans and prices"), html`
  ${Plans.PLANS.map((p) => html`<div data-guide-plan="${p.id}">
    <h3>${Plans.planName(p, lang)}</h3>
    <p>${users(p.seats)} · ${units(p.units)} · ${num(p.credits)} ${L(lang, "رصيد ذكاء اصطناعي في الشهر", "AI credits a month")}</p>
    <p>${Plans.periodsOf(p).map((m) => `${months(m)}: ${egp(Plans.priceFor(p, m))}`).join(" · ")}</p>
  </div>`)}
  ${trials.map((t) => html`<p data-guide-trial="${t.id}">${L(lang,
    `تجربة مجانية ${t.days} يوم (${t.id === "team" ? "فريق" : "فردي"}): ${t.seats} مستخدم، ${num(t.units)} وحدة، ${num(t.credits)} رصيد.`,
    `Free ${t.days}-day trial (${t.id === "team" ? "team" : "solo"}): ${users(t.seats)}, ${num(t.units)} units, ${num(t.credits)} credits.`)}</p>`)}`)}
${section("sub-pay", L(lang, "إزاي تدفع", "How to pay"), html`
  ${steps([
    L(lang, "افتح «الاشتراك والرصيد» واختار الباقة والمدة، أو باقة رصيد.", "Open \"Billing & credits\" and pick a plan and length, or a credit bundle."),
    L(lang, "هيظهرلك المبلغ ورقم مرجع وبيانات InstaPay أو البنك.", "You get the amount, a reference number and the InstaPay or bank details."),
    L(lang, "حوّل المبلغ بالظبط واكتب رقم المرجع في ملاحظات التحويل.", "Transfer the exact amount and put the reference in the transfer note."),
    L(lang, "دوس «حوّلت المبلغ» واكتب رقم العملية أو ارفع صورة التحويل (PNG أو JPG أو WebP لحد 3 ميجا).", "Tap \"I've transferred\" and enter the transfer reference or upload a screenshot (PNG, JPG or WebP up to 3 MB)."),
    L(lang, "بنأكد استلام الفلوس وتتبلغ.", "We confirm the money arrived and tell you.")
  ])}
  ${points([
    L(lang, `تقدر يبقى عندك لحد ${Billing.MAX_PENDING} مدفوعات مستنية.`, `You can have up to ${Billing.MAX_PENDING} payments waiting.`),
    L(lang, "الطلب اللي ما بلّغتش بتحويله بيتقفل بعد 7 أيام. لو حوّلت، كلّمنا.", "A request with no transfer reported closes after 7 days. If you did transfer, contact us."),
    L(lang, "تقدر تلغي طلب مستني من نفس الصفحة.", "You can cancel a waiting request on the same page.")
  ])}
  <p><a href="/app/billing">${L(lang, "افتح الاشتراك والرصيد", "Open Billing & credits")}</a></p>`)}
${section("sub-renew", L(lang, "التجديد والترقية", "Renewal and upgrade"), points([
    L(lang, "الباقة الشهرية بتتجدد شهر واحد بس قدّام، وتقدر تحوّل لـ 6 أو 12 شهر.", "A monthly plan renews one month ahead, and can switch to 6 or 12 months."),
    L(lang, "باقات 6 و12 شهر بتتجدد في آخر 30 يوم.", "6 and 12 month plans renew in the last 30 days."),
    L(lang, "الترقية لباقة أعلى متاحة في أي وقت: بتدفع الفرق عن الأيام الفاضلة وتاريخ النهاية ما بيتغيرش.", "Upgrade any time: you pay the difference for the days left and the end date stays."),
    L(lang, "الباقة الأقل بتبدأ بعد ما الفترة الحالية تخلص.", "A smaller plan starts after the current period ends."),
    L(lang, "الدفع لمدة 12 شهر بيثبّت سعرك للتجديد.", "A 12-month payment locks your price for the renewal.")
  ]))}
${section("sub-credits", L(lang, "رصيد الذكاء الاصطناعي الإضافي", "Extra AI credits"), html`
  ${points(Plans.BUNDLES.map((b) => html`<span data-guide-bundle="${b.id}">${num(b.credits)} ${L(lang, "رصيد", "credits")}: ${egp(b.priceEgp)}</span>`))}
  <p>${L(lang, "صالح 30 يوم ومحتاج باقة شغالة. لا بيجدد الاشتراك ولا بيزود المستخدمين أو الوحدات.", "Valid for 30 days and needs a running plan. It does not renew the subscription or add users or units.")}</p>`)}
${section("sub-end", L(lang, "لو الباقة خلصت", "When a plan ends"), points([
    ["monthly", L(lang, "الباقة الشهرية", "Monthly plan")], ["long", L(lang, "باقة 6 أو 12 شهر", "6 or 12 month plan")], ["trial", L(lang, "التجربة", "Trial")]
  ].map(([key, name]) => {
    const { grace, readonly } = Billing.LADDER[key];
    return `${name}: ${grace ? L(lang, `${grace} أيام سماح، وبعدها `, `${grace} days of grace, then `) : ""}${L(lang, `${readonly} أيام للقراءة بس، وبعدها الحساب بيقف لحد ما تجدد. بياناتك مش بتتمسح.`, `${readonly} days read-only, then the account stops until you renew. Your data is not deleted.`)}`;
  })))}
</article>`;
}

module.exports = { subscriptionGuide, openTrials };
