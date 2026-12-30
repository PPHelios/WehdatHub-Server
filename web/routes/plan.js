// web/routes/plan.js — "Plan" (phase 2 step 4): the agency's plan in force, this month's AI credits (used / pool), seats; managers
// announce a payment (a plan for 1, 6 or 12 months, only the periods its price table offers, or an extra credit bundle) and can ask the owner for more credits and get the amount, a
// reference and where to pay (InstaPay or bank, as the owner set it); the owner confirms on /app/owner. Managers also
// get the agency's invite code and link (Release B N9: both agencies get a free month when the invited one pays).
"use strict";

const Kit = require("../views/kit");

const Billing = require("../../services/billing");
const Referrals = require("../../services/referrals");
const BillingNotices = require("../../services/billingNotices");
const { uploads } = require("../uploads");
const Session = require("../session");
const Plans = require("../../domain/plans");
const { MANAGER_ROLES, isAgencyOwner } = require("../../lib/authz");
const { html } = require("../html");
const { logStdout } = require("../../lib/db");
const { icon } = require("../icons");

const { L } = require("../../lib/copy");
const langOf = (req) => (req.session.broker.preferred_lang === "en" ? "en" : "ar");
const isManager = (b) => MANAGER_ROLES.includes(String(b.role || "").toLowerCase());
const day = (d) => (d ? new Date(d).toLocaleDateString("en-CA", { timeZone: "Africa/Cairo" }) : "—");
const num = (n) => Number(n).toLocaleString("en-US");

const SOURCE = {
  pilot: ["تجربة الإطلاق: باقة الشركة مجاناً لحد نهاية التجربة", "Pilot: Office plan free until the pilot ends"],
  paid: ["مدفوعة", "Paid"],
  trial: ["تجربة مجانية", "Free trial"],
  free: ["الباقة المجانية", "Free plan"],
  grace: ["فترة سماح: الباقة خلصت", "Grace period: the plan ended"],
  readonly: ["للقراءة بس: الباقة خلصت", "Read-only: the plan ended"],
  blocked: ["متوقفة: الباقة خلصت", "Stopped: the plan ended"]
};
const STATUS = { pending: ["مستني التأكيد", "Waiting for confirmation"], confirmed: ["اتأكد", "Confirmed"], cancelled: ["اتلغى", "Cancelled"] };
const ERRORS = {
  plan: ["اختار باقة ومدة.", "Pick a plan and a period."],
  seats_over: ["الباقة دي أصغر من فريقك.", "This plan is smaller than your team."],
  account_closed: ["الحساب ده مقفول أو طلب حذفه اتأكد، فمينفعش يتدفع عليه.", "This account is closed or its deletion was confirmed, so it can't be paid for."],
  too_many: ["عندك ٣ مدفوعات مستنية؛ استنى تأكيدها أو كلّمنا.", "You have 3 payments waiting; wait for them to be confirmed or contact us."],
  plan_pending: ["عندك طلب اشتراك أو تجديد مستني التأكيد بالفعل. كمّل تحويله أو الغيه الأول.", "You already have a plan or renewal request waiting. Finish its transfer or cancel it first."],
  renewal_too_early: ["مش متاح تجدد بدري كده: الباقات الشهرية بتتجدد شهر واحد بس قدّام، والـ 6 و12 شهر في آخر 30 يوم.", "It's too early to renew: monthly plans stack 1 month ahead, and 6/12-month plans open in the last 30 days."],
  forbidden: ["للمديرين بس.", "Managers only."],
  owner_only: ["لصاحب الشركة فقط.", "Agency owner only."],
  lapsed: ["الرصيد الزيادة محتاج باقة شغالة. جدّد الباقة الأول.", "Extra credits need an active plan. Renew the plan first."],
  // While a paid period runs only the same plan (renewal within its window) or a higher plan (a pro-rated upgrade) is allowed.
  downgrade: ["مينفعش تنزل لباقة أقل وانت لسه في فترة مدفوعة. جدّد باقتك الحالية، أو اختار أعلى منها، ولو عايز أقل اختارها بعد ما الفترة تخلص.", "You can't move to a lower plan while a paid period is running. Renew your current plan or upgrade; a lower plan can be chosen after the period ends."],
  period_switch: ["مينفعش تغيّر مدة باقة 6 أو 12 شهر وهي لسه شغالة. جدّد بنفس المدة في آخر 30 يوم، أو اختار مدة تانية بعد ما الفترة تخلص.", "You can't change the length of a 6 or 12-month plan while it runs. Renew for the same length in the last 30 days, or pick another length after it ends."],
  upgrade_required: ["الباقة الأعلى بتتشترى كترقية بسعر متناسب مع المدة اللي فاضلة. استخدم زرار الترقية.", "A higher plan is bought as an upgrade, priced for the time left. Use the upgrade button."],
  same_plan: ["دي باقتك الحالية بالفعل. للتجديد اختار نفس الباقة والمدة.", "That is already your plan. To renew pick the same plan and length."],
  not_paid: ["الترقية لباقة مدفوعة شغالة بس. اختار باقة واشتريها عادي.", "An upgrade needs a running paid plan. Pick a plan and buy it as usual."],
  lock_pending: ["عندك طلب دفع بالسعر المثبّت مستني التأكيد. استنى تأكيده أو الغيه الأول.", "A payment at your locked price is already waiting. Wait for it to be confirmed, or cancel it first."],
  proof_missing: ["اكتب رقم العملية أو ارفع صورة التحويل.", "Enter the reference number or add a screenshot."],
  proof_type: ["نوع الملف ده مش مدعوم. ارفع صورة PNG أو JPG أو WebP.", "Unsupported file type. Upload a PNG, JPG, or WebP screenshot."],
  proof_size: ["حجم الصورة أكبر من 3 ميجا. صغّرها وجرب تاني.", "The screenshot is larger than 3 MB. Make it smaller and try again."],
  proof_count: ["ارفع صورة واحدة بس للتحويل.", "Upload only one transfer screenshot."],
  proof_failed: ["الصورة مترفعتش. جرب تاني.", "The screenshot didn't upload. Try again."],
  proof_sent: ["مينفعش تلغي الطلب بعد ما بلّغت بالتحويل. استنى مراجعتنا أو كلّمنا لو في غلطة.", "You can't cancel after reporting a transfer. Wait for our review or contact us if there's a mistake."],
  not_pending: ["الطلب ده مبقاش مستني.", "That request isn't waiting any more."],
  downgrade_queued: ["عندك باقة أقل مدفوعة وهتبدأ بعد الفترة الحالية، فالترقية مش متاحة دلوقتي.", "A smaller plan is paid and starts after this period, so an upgrade isn't available now."],
  upgrade_pending: ["عندك ترقية مستنية التأكيد. استنى تأكيدها أو كلّمنا.", "You already have an upgrade waiting for confirmation. Wait for it or contact us."],
  store_managed: ["اشتراكك فريلانسر بيتجدد تلقائيًا من App Store أو Google Play. الغيه من إعدادات المتجر قبل ما تحول لباقة تانية.", "Your Freelancer subscription auto-renews through the App Store or Google Play. Cancel it in your store settings before switching billing."],
  amount: ["مفيش فرق سعر يتحسب للترقية دي.", "There is no price difference to charge for this upgrade."]
};
const FLASH_OK = {
  proof: ["وصلنا. هنراجع التحويل ونبلغك.", "Got it. We'll check the transfer and tell you."],
  cancelled: ["الطلب اتلغى.", "The request is cancelled."]
};
/** The plan is too small for the team: who has to go first, with the counts. */
const seatsOverText = (r, lang) => L(lang,
  `فريقك فيه ${r.used} مستخدمين شغالين والباقة دي بتاخد ${r.limit}. أوقف ${r.remove} من صفحة الفريق الأول، وبعدين اطلب الباقة تاني.`,
  `Your team has ${r.used} active people and this plan holds ${r.limit}. Remove ${r.remove} on the Team page first, then ask for the plan again.`);
const UPGRADE_LAPSED = ["الباقة خلصت: جدّد الباقة بدل الترقية، وتقدر تختار أي باقة ومدة.", "Your plan has ended: renew instead of upgrading; any plan and length can be chosen."];

/**
 * The soft warning at 85% of the unit cap (and at 100%): a banner for the Plan and dashboard pages. units = { used, limit, level }
 * (Billing.unitStatus); nothing for a plan with no unit cap or below 85%.
 */
function unitBanner(units, lang) {
  const level = units.level ?? Billing.unitLevel(units);
  if (!level) return "";
  const pct = Math.min(100, Math.round((units.used * 100) / units.limit));
  return Kit.notice({ tone: level >= 100 ? "bad" : "warn", text: level >= 100
    ? L(lang, `وصلت للحد الأقصى للوحدات: ${num(units.used)} من ${num(units.limit)}. رقّي الباقة عشان تضيف وحدات جديدة.`, `You have reached your unit limit: ${num(units.used)} of ${num(units.limit)}. Upgrade to add more units.`)
    : L(lang, `الوحدات قربت تخلص: ${num(units.used)} من ${num(units.limit)} (${pct}%). بتتحسب المتاحة والمؤرشفة والمباعة. رقّي الباقة قبل ما توصل للحد.`, `Your units are almost full: ${num(units.used)} of ${num(units.limit)} (${pct}%). Available, archived and sold units all count. Upgrade before you reach the limit.`), data: { "unit-warning": level } });
}

function meter(lang, key, label, used, limit) {
  const unlimited = Number(limit) >= Plans.UNLIMITED;
  const pct = limit > 0 ? Math.min(100, Math.round((used * 100) / limit)) : 100;
  return html`<div class="ui-card tile plan-meter" data-meter="${key}"><div class="muted">${label}</div><strong>${num(used)}${unlimited ? "" : ` / ${num(limit)}`}</strong>
    <div class="plan-meter-status">${unlimited
      ? html`<small class="muted">${L(lang, "من غير حد أقصى", "No limit")}</small>`
      : html`<progress aria-label="${label}" max="100" value="${pct}">${pct}%</progress>`}</div>
  </div>`;
}

function paymentCard(p, payTo, lang) {
  return html`<section class="ui-notice stack" data-payment="${p.reference}">
  <h2>${L(lang, "خطوات إتمام الدفع", "Complete your payment")}</h2>
  <p>${L(lang, "طلب الدفع اتسجّل بنجاح. حوّل المبلغ واكتب رقم المرجع في ملاحظات التحويل. أول ما نأكد استلام المبلغ، اشتراكك أو رصيدك هيتفعّل.", "Your payment request is recorded. Transfer the exact amount and include the reference in the transfer note. Once we confirm receipt, your plan or credits activate.")}</p>
  <p class="row" data-copy-scope><span>${L(lang, "المبلغ", "Amount")}:</span> <strong data-copy-src dir="ltr">${num(p.amount_egp)}</strong> <span>${L(lang, "ج.م", "EGP")}</span> ${Kit.button({ label: L(lang, "نسخ", "Copy"), icon: "clipboard", variant: "quiet", size: "sm", attrs: { "data-copy": "self" } })}</p>
  <p class="row" data-copy-scope><span>${L(lang, "رقم المرجع (في ملاحظات التحويل)", "Reference (in transfer note)")}:</span> <strong data-copy-src dir="ltr">${p.reference}</strong> ${Kit.button({ label: L(lang, "نسخ", "Copy"), icon: "clipboard", variant: "quiet", size: "sm", attrs: { "data-copy": "self" } })}</p>
  ${payTo.instapay ? html`<p class="row" data-copy-scope><span>InstaPay:</span> <strong data-copy-src dir="ltr">${payTo.instapay}</strong> ${Kit.button({ label: L(lang, "نسخ", "Copy"), icon: "clipboard", variant: "quiet", size: "sm", attrs: { "data-copy": "self" } })}</p>` : ""}
  ${payTo.bank ? html`<p>${L(lang, "تحويل بنكي", "Bank transfer")}: <span dir="auto">${payTo.bank}</span></p>` : ""}
  ${!payTo.instapay && !payTo.bank ? html`<p class="muted">${L(lang, "تفاصيل الدفع هتوصلك مننا قريب.", "We'll send you the payment details shortly.")}</p>` : ""}
  <p class="muted">${L(lang, "الحالة: مستني التأكيد — أول ما الفلوس توصل بنأكد الدفع وتتبلغ.", "Status: Waiting for confirmation — as soon as the money arrives we confirm it and notify you.")}</p>
  ${p.proof_at ? html`${Kit.notice({ tone: "info", text: html`${L(lang, "بلّغتنا بالتحويل وبنراجعه دلوقتي. لو في غلطة تقدر تلغي الطلب وهنبلّغ فريقنا فوراً.", "You reported this transfer and we're checking it. If there's a mistake, you can cancel and we'll notify our team right away.")}${p.proof_ref ? html` <strong dir="ltr">${p.proof_ref}</strong>` : ""}`, data: { "proof-sent": "" } })}
  <details><summary>${L(lang, "تعديل رقم العملية أو صورة التحويل", "Update transfer reference or screenshot")}</summary>
    <form method="post" action="/app/plan/payments/${p.id}/proof" enctype="multipart/form-data" class="stack" data-proof-form>
      <label>${L(lang, "رقم العملية من البنك أو InstaPay", "Bank or InstaPay reference number")} <input name="reference" maxlength="60" dir="ltr"></label>
      <label>${L(lang, "أو صورة التحويل", "Or a screenshot of the transfer")} <input type="file" name="proof" accept="image/png,image/jpeg,image/webp"></label>
      ${Kit.button({ type: "submit", variant: "quiet", size: "sm", label: L(lang, "تحديث بيانات التحويل", "Update transfer details") })}
    </form>
  </details>
  <form method="post" action="/app/plan/payments/${p.id}/cancel" data-confirm="${L(lang, "تلغي طلب الدفع ده؟ هنبلّغ فريقنا إنك لغيته بعد الإبلاغ.", "Cancel this payment request? We'll notify our team that you cancelled after reporting.")}">${Kit.button({ type: "submit", variant: "quiet", size: "sm", label: L(lang, "إلغاء الطلب", "Cancel request") })}</form>` : html`<form method="post" action="/app/plan/payments/${p.id}/proof" enctype="multipart/form-data" class="stack" data-proof-form>
    <label>${L(lang, "رقم العملية من البنك أو InstaPay", "Bank or InstaPay reference number")} <input name="reference" maxlength="60" dir="ltr"></label>
    <label>${L(lang, "أو صورة التحويل", "Or a screenshot of the transfer")} <input type="file" name="proof" accept="image/png,image/jpeg,image/webp"></label>
    ${Kit.button({ type: "submit", label: L(lang, "حوّلت المبلغ", "I've transferred") })}
  </form>
  <form method="post" action="/app/plan/payments/${p.id}/cancel" data-confirm="${L(lang, "تلغي طلب الدفع ده؟", "Cancel this payment request?")}">${Kit.button({ type: "submit", variant: "quiet", size: "sm", label: L(lang, "إلغاء الطلب", "Cancel request") })}</form>`}
  <p class="ui-small muted">${L(lang, "بإتمام الدفع فأنت توافق على", "By paying you agree to our")} <a href="/terms?lang=${lang}">${L(lang, "شروط الخدمة (بما فيها سياسة الاسترداد والإلغاء)", "Terms of Service (including Refund & Cancellation Policy)")}</a>.</p>
</section>`;
}

/** Always on top of the plan section for whoever may pay: where to send the money and the three steps, so paying is never hidden. */
function payMethodsCard(payTo, lang) {
  return html`<section class="ui-notice stack" id="pay" data-pay-methods>
  <h2>${L(lang, "الدفع في ٣ خطوات", "Pay in 3 steps")}</h2>
  <ol>
    <li>${L(lang, "اختار الباقة أو باقة الرصيد تحت وراجع السعر والمدة.", "Choose a plan or credit bundle below and review the amount and duration.")}</li>
    <li>${L(lang, "اعمل التحويل بالمبلغ بالظبط واكتب رقم المرجع اللي هيظهرلك في ملاحظات التحويل.", "Transfer the exact amount and put the reference you receive in the transfer note.")}</li>
    <li>${L(lang, "تابع حالة الدفع لحد ما نأكد استلام المبلغ ويتفعّل اشتراكك أو رصيدك.", "Track the status below until we confirm receipt and activate your plan or credits.")}</li>
  </ol>
  ${payTo.instapay ? html`<p class="row" data-copy-scope><span>InstaPay:</span> <strong data-copy-src dir="ltr">${payTo.instapay}</strong> ${Kit.button({ label: L(lang, "نسخ", "Copy"), icon: "clipboard", variant: "quiet", size: "sm", attrs: { "data-copy": "self" } })}</p>` : ""}
  ${payTo.bank ? html`<p>${L(lang, "تحويل بنكي", "Bank transfer")}: <span dir="auto">${payTo.bank}</span></p>` : ""}
  <p class="ui-small muted">${L(lang, "بإتمام الدفع فأنت توافق على", "By paying you agree to our")} <a href="/terms?lang=${lang}">${L(lang, "شروط الخدمة (بما فيها سياسة الاسترداد والإلغاء)", "Terms of Service (including Refund & Cancellation Policy)")}</a>.</p>
</section>`;
}

const INVITED = {
  pending: ["مستنية موافقتنا", "Waiting for our approval"],
  approved: ["مستنية أول دفعة", "Waiting for its first payment"],
  rejected: ["اترفضت", "Rejected"],
  rewarded: ["دفعت أول اشتراك", "Paid first subscription"]
};

function referralSection(r, lang) {
  const text = L(lang, `جرّب وحدات هب لشركتك. سجّل بالكود ${r.code} وناخد إحنا الاتنين شهر مجاني لما تشترك: ${r.link}`, `Try Wehdat Hub for your agency. Sign up with code ${r.code} and we both get a free month when you subscribe: ${r.link}`);
  return html`<section class="ui-card stack" id="referral" data-referral="${r.code}">
  <h2>${icon("gift", 16)} ${L(lang, "ادعي شركة تانية", "Invite another agency")}</h2>
  <p>${L(lang, "لما الشركة اللي دعيتها تدفع أول باقة، إنتوا الاتنين تاخدوا شهر مجاني.", "When an agency you invite pays for its first plan, you both get a free month.")}</p>
  <p class="muted">${L(lang, `شهرك المجاني قيمته بحد أقصى المبلغ اللي اتدفع، ولحد ${Referrals.YEAR_LIMIT} دعوات في السنة.`, `Your free month is worth up to what they paid, for up to ${Referrals.YEAR_LIMIT} invites a year.`)}</p>
  <p>${L(lang, "كود الدعوة", "Invite code")}: <strong dir="ltr">${r.code}</strong></p>
  <label>${L(lang, "لينك التسجيل", "Sign-up link")} <span class="row"><input readonly dir="ltr" value="${r.link}" id="referral-link"> ${Kit.button({ label: L(lang, "نسخ", "Copy"), icon: "clipboard", variant: "quiet", attrs: { "data-copy": "#referral-link" } })}</span></label>
  <p>${Kit.button({ href: `https://wa.me/?text=${encodeURIComponent(text)}`, variant: "quiet", label: L(lang, "ابعته على واتساب", "Send on WhatsApp"), attrs: { target: "_blank", rel: "noopener" } })}</p>
  ${r.credit ? Kit.notice({ tone: "ok", text: html`${L(lang, `عندك ${r.credit} شهر مجاني هيتضاف لأول دفعة جاية.`, `You have ${r.credit} free month(s) that will be added to your next payment.`)}` }) : ""}
  ${r.referredBy ? html`<p class="muted">${L(lang, `شركتك اتدعت من ${r.referredBy}`, `Your agency was invited by ${r.referredBy}`)}${r.rewarded ? "" : L(lang, " — أول دفعة ليك فيها شهر مجاني.", " — your first payment includes a free month.")}</p>` : ""}
  ${r.invited.length
    ? html`<table><tbody>${r.invited.map((x) => html`<tr data-invited><td>${x.name}</td><td>${INVITED[x.referral_rewarded_at ? "rewarded" : x.approval][lang === "en" ? 1 : 0]}</td></tr>`)}</tbody></table>`
    : ""}
</section>`;
}

/** The plan part of the Usage page (managers and the owner): plan in force, seats and units, payment, bundles, invite code, payments. */
function planSections({ a, limits = {}, payments, payTo, lang, canRenew = false, canBuyCredits = false, referral = null, notice = null, created = null, quotes = {}, from = "", now = new Date() }) {
  const p = a.plan;
  // While a paid period runs: the same plan for the same length (renewal) or a higher plan (upgrade, pro-rated); nothing else.
  const running = a.source === "paid" && !a.agency?.guided_pilot;
  const curTier = Plans.tierOf(p.id);
  const lastMonths = Number(a.agency?.last_months) || 0;
  const priceTag = (x, m) => Billing.renewalPrice(a.agency, x.id, m, now) || { amount: Plans.priceFor(x, m), locked: false };
  const pendingOpen = !created ? payments.filter((x) => x.status === "pending") : [];
  const creditsLeft = Math.max(0, a.credits.limit - a.credits.used);
  const creditsPct = a.credits.limit > 0 ? Math.min(100, Math.round((a.credits.used * 100) / a.credits.limit)) : 100;
  const activeBundleExpiries = payments
    .filter((x) => x.kind === "credit_bundle" && x.status === "confirmed" && x.confirmed_at)
    .map((x) => new Date(new Date(x.confirmed_at).getTime() + 30 * 86400000))
    .filter((d) => d > now)
    .sort((x, y) => x - y);
  const nextBundleExpiry = activeBundleExpiries[0] || null;
  const fromField = from === "billing" ? html`<input type="hidden" name="from" value="billing">` : "";
  const creditHelp = a.source === "trial"
    ? L(lang, "رصيد التجربة متاح مرة واحدة طول فترة التجربة (مش بيتجدد شهريًا). لو خلص، تقدر تضيف وحدات يدوي وتبحث وتتابع عملاءك عادي، أو تشحن رصيد إضافي للذكاء الاصطناعي. بياناتك مش بتتمسح أبداً.", "Trial credits are one pool for the whole trial (they do not reset monthly). When they run out, manual units, search and leads keep working; you can buy extra AI credits anytime. Your data is never deleted.")
    : a.source === "paid"
    ? L(lang, "رصيدك الشهري بيتجدد كل شهر في نفس يوم اشتراكك. لو خلص، البحث والليدز والوحدات بيفضلوا شغالين يدوي واللي بيقف هو الذكاء الاصطناعي بس لحد التجديد أو ما تشحن رصيد إضافي. بياناتك مش بتتمسح أبداً.", "Your monthly credits reset each month on your subscription anniversary day. When they run out, search, clients and units keep working by hand; only AI pauses until your next cycle or a credit top-up. Your data is never deleted.")
    : L(lang, "لو الرصيد خلص، البحث والليدز والوحدات بيفضلوا شغالين يدوي؛ اللي بيقف هو استخدام الذكاء الاصطناعي لحد ما الرصيد يتجدد أو تشحن رصيد إضافي. بياناتك مش بتتمسح أبداً.", "When credits run out, search, clients and units keep working by hand; only AI actions pause until credits reset or you buy extra credits. Your data is never deleted.");
  return html`<div id="plan" class="stack plan-billing">
${notice || ""}
${unitBanner(a.units, lang)}
${created ? paymentCard(created, payTo, lang) : pendingOpen.length ? pendingOpen.map((op) => paymentCard(op, payTo, lang)) : ""}
${(canRenew || canBuyCredits) && !created && !pendingOpen.length ? payMethodsCard(payTo, lang) : ""}
<section class="ui-card stack plan-summary" data-plan="${p.id}" data-source="${a.source}">
  <header class="plan-summary-head">
    <div><p class="muted">${L(lang, "الباقة الحالية", "Current plan")}</p><h2>${Plans.planName(p, lang)}</h2></div>
    <div class="plan-summary-status"><span class="ui-pill">${SOURCE[a.source][lang === "en" ? 1 : 0]}</span>
      ${a.until ? html`<p class="muted">${L(lang, "لحد", "Until")} <time datetime="${day(a.until)}" dir="ltr">${day(a.until)}</time></p>` : ""}
    </div>
  </header>
  <div class="grid plan-meters">
    ${meter(lang, "seats", L(lang, "المستخدمين", "Users"), a.seats.used, a.seats.limit)}
    ${meter(lang, "units", L(lang, "الوحدات (المتاحة والمؤرشفة والمباعة)", "Units (available, archived and sold)"), a.units.used, a.units.limit)}
    <div class="ui-card tile plan-meter" data-meter="credits" data-credits-left="${creditsLeft}">
      <div class="muted">${L(lang, "رصيد الذكاء الاصطناعي المتبقي", "AI credits remaining")}</div>
      <strong>${L(lang, `متبقي ${num(creditsLeft)} من ${num(a.credits.limit)}`, `${num(creditsLeft)} left of ${num(a.credits.limit)}`)}</strong>
      <div class="plan-meter-status"><progress aria-label="${L(lang, "رصيد الذكاء الاصطناعي", "AI credits")}" max="100" value="${creditsPct}">${creditsPct}%</progress></div>
      <small class="muted">${a.source === "trial"
        ? L(lang, `استخدمت ${num(a.credits.used)} خلال التجربة`, `Used ${num(a.credits.used)} during the trial`)
        : L(lang, `استخدمت ${num(a.credits.used)} الشهر ده`, `Used ${num(a.credits.used)} this month`)}</small>
      ${nextBundleExpiry ? html`<small class="muted" data-bundle-expiry="${day(nextBundleExpiry)}">${activeBundleExpiries.length > 1
        ? L(lang, `أقرب موعد لانتهاء صلاحية رصيد إضافي: ${day(nextBundleExpiry)}`, `Earliest extra credit expiry: ${day(nextBundleExpiry)}`)
        : L(lang, `باقة الرصيد الإضافي صالحة لحد ${day(nextBundleExpiry)}`, `Extra credits valid until ${day(nextBundleExpiry)}`)}</small>` : ""}
    </div>
  </div>
  <p class="muted"><small>${L(lang, "عدد الوحدات بيشمل المتاحة والمؤرشفة والمباعة.", "Unit count includes available, archived and sold units.")}</small></p>
  <p class="muted" data-credit-split>${L(lang, `الرصيد: ${num(a.credits.plan)} من الباقة` + (a.credits.bundles ? ` + ${num(a.credits.bundles)} باقات زيادة` : "") + (a.credits.grants ? ` + ${num(a.credits.grants)} هدية من صاحب التطبيق` : ""), `Credits: ${num(a.credits.plan)} from the plan` + (a.credits.bundles ? ` + ${num(a.credits.bundles)} from bundles` : "") + (a.credits.grants ? ` + ${num(a.credits.grants)} granted by the app owner` : ""))}</p>
  <p class="muted">${creditHelp}</p>
  ${canRenew || canBuyCredits ? html`<div class="row">
    ${canRenew ? Kit.button({ href: "#plan-picker", label: running ? L(lang, "جدّد اشتراكك", "Renew subscription") : L(lang, "اشترك في باقة", "Subscribe to a plan") }) : ""}
    ${!a.ladder && canBuyCredits ? Kit.button({ href: "#credits", variant: "quiet", label: L(lang, "اشحن رصيد ذكاء اصطناعي", "Top up AI credits") }) : ""}
  </div>` : ""}
</section>
${canRenew
  ? (() => {
    const planList = Billing.plansFor(a.agency).filter((x) => Plans.periodsOf(x).length);
    const upgradeCards = running && curTier >= 0 ? planList.filter((x) => Plans.tierOf(x.id) > curTier && quotes[x.id]) : [];
    const choiceCards = planList.filter((x) => !(running && curTier >= 0 && Plans.tierOf(x.id) > curTier)).map((x) => {
      const tier = Plans.tierOf(x.id);
      const smaller = running && curTier >= 0 && tier < curTier;
      const facts = html`${smaller ? html`<p class="muted" data-next-period>${L(lang, "بتبدأ بعد ما الفترة الحالية تخلص.", "Starts when your current period ends.")}</p>` : ""}<ul><li>${x.seats} ${L(lang, "مستخدم", x.seats === 1 ? "user" : "users")}</li><li>${num(x.credits)} ${L(lang, "رصيد ذكاء اصطناعي في الشهر", "AI credits a month")}</li><li>${(limits[x.id] ?? x.units) >= Plans.UNLIMITED ? L(lang, "وحدات بلا حد", "Unlimited units") : `${num(limits[x.id] ?? x.units)} ${L(lang, "وحدة", "units")}`}</li></ul>`;
      const periods = Plans.periodsOf(x).filter((m) => !(running && a.agency && Billing.planChangeError(a.agency, a, x.id, m, now)));
      if (!periods.length) return "";
      const first = x.id === (a.source === "paid" ? a.agency?.next_plan || p.id : "office");
      return html`<fieldset class="plancard" data-plan-card="${x.id}"><legend><strong>${Plans.planName(x, lang)}</strong></legend>
        ${facts}
        ${periods.map((m, i) => {
          const t = priceTag(x, m);
          return html`<label class="period" data-period="${m}">
            <input type="radio" name="choice" value="${x.id}:${m}" ${first && i === 0 ? "checked" : ""}>
            <span class="plan-period-summary">
              <span>${m === 1 ? L(lang, "شهر", "1 month") : L(lang, `${m} شهور`, `${m} months`)}</span>
              <span class="price">${num(t.amount)} <small>${L(lang, "ج.م", "EGP")}</small></span>
              ${t.locked ? html`<small class="muted" data-price-locked>${L(lang, "سعر مثبّت", "Locked price")}</small>` : ""}
              ${t.extraSeats ? html`<small class="muted" data-extra-seats-price>${L(lang, `شامل ${t.extraSeats.seats} مستخدم إضافي (${num(t.extraSeats.amount)} ج.م)`, `Includes ${t.extraSeats.seats} extra user(s) (${num(t.extraSeats.amount)} EGP)`)}</small>` : ""}
              ${m > 1 ? html`<small class="muted" data-per-month>~${num(Plans.perMonth(t.amount, m))}${L(lang, "/شهر", "/mo")}</small>` : ""}
            </span>
          </label>`;
        })}</fieldset>`;
    }).filter(Boolean);
    const hasChoices = choiceCards.length > 0;
    const cycleStart = running ? Billing.creditCycleStart(a.agency, now) : null;
    const renewalClosed = running && !hasChoices && lastMonths >= 1 && a.agency && Billing.planChangeError(a.agency, a, p.id, lastMonths, now) === "renewal_too_early";
    return html`<section class="ui-card stack plan-picker" id="plan-picker">
  <h2>${running ? L(lang, "الاشتراك والتجديد", "Subscription & renewal") : L(lang, "اختار باقة", "Choose a plan")}</h2>
  ${running && Billing.isStoreManaged(a.agency, now) ? Kit.notice({ tone: "warn", text: L(lang, `عندك اشتراك فريلانسر بيتجدد تلقائيًا من ${a.agency.store_provider === "play_store" ? "Google Play" : "App Store"}. الغيه من إعدادات المتجر قبل الترقية أو التحويل للدفع من الموقع عشان متتدفعش مرتين.`, `You have an active auto-renewing Freelancer subscription on ${a.agency.store_provider === "play_store" ? "Google Play" : "the App Store"}. Cancel it in your store settings before upgrading or switching to web billing to avoid double charges.`) }) : ""}
  ${running && a.agency?.next_plan && new Date(a.agency.next_plan_from) > now ? Kit.notice({ tone: "info", text: L(lang, `باقة ${Plans.planName(Plans.planById(a.agency.next_plan), lang)} مدفوعة وهتبدأ يوم ${day(a.agency.next_plan_from)}.`, `${Plans.planName(Plans.planById(a.agency.next_plan), lang)} is paid and starts on ${day(a.agency.next_plan_from)}.`) }) : ""}
  ${running ? html`<p class="muted" data-plan-rules>${L(lang, "الباقة الشهرية بتتجدد شهر واحد بس قدّام (وتقدر تحوّل لـ 6 أو 12 شهر). باقات 6 و12 شهر بتتجدد في آخر 30 يوم بس. الترقية لباقة أعلى متاحة في أي وقت بسعر الفرق للأيام اللي فاضلة (وتاريخ النهاية مش بيتغير). لو دفعت باقة أقل بتبدأ بعد ما الحالية تخلص، ومفيش استرداد جزئي.", "Monthly plans can stack 1 month ahead (or switch to 6 or 12 months). 6 and 12-month plans open for renewal in the last 30 days. Upgrades are available anytime for the pro-rated difference (your end date stays the same). Lower plans start when the current period ends; there are no partial refunds.")}</p>` : ""}
  ${cycleStart ? html`<p class="muted" data-credit-cycle><small>${L(lang, `بداية دورة الرصيد الحالية: ${day(cycleStart)}`, `Current credit cycle started: ${day(cycleStart)}`)}</small></p>` : ""}
  ${renewalClosed ? Kit.notice({ tone: "info", text: L(lang, `التجديد مش مفتوح دلوقتي. ${lastMonths >= 6 ? "تقدر تجدد في آخر 30 يوم قبل نهاية الباقة" : "الباقة الشهرية بتتجدد شهر واحد بس قدّام"}. الترقية متاحة في أي وقت.`, `Renewal isn't open yet. ${lastMonths >= 6 ? "6/12-month plans renew in the last 30 days before expiry" : "Monthly plans stack 1 month ahead"}. Upgrades are available anytime.`) }) : ""}
  ${upgradeCards.length ? html`<div class="plancards" data-upgrade-grid>${upgradeCards.map((x) => {
    const q = quotes[x.id];
    const agencyOnlyLong = !Plans.priceFor(x, 1) && lastMonths === 1;
    const facts = html`<ul><li>${x.seats} ${L(lang, "مستخدم", x.seats === 1 ? "user" : "users")}</li><li>${num(x.credits)} ${L(lang, "رصيد ذكاء اصطناعي في الشهر", "AI credits a month")}</li><li>${(limits[x.id] ?? x.units) >= Plans.UNLIMITED ? L(lang, "وحدات بلا حد", "Unlimited units") : `${num(limits[x.id] ?? x.units)} ${L(lang, "وحدة", "units")}`}</li></ul>`;
    return html`<form method="post" action="/app/plan/pay" class="plancard" data-plan-card="${x.id}" data-upgrade-card>
      <input type="hidden" name="kind" value="upgrade">
      <input type="hidden" name="plan" value="${x.id}">
      ${fromField}
      <strong>${Plans.planName(x, lang)}</strong>
      ${facts}
      <p data-upgrade-quote="${q.amount}">${L(lang, "الترقية دلوقتي", "Upgrade now")}: <span class="price">${num(q.amount)} <small>${L(lang, "ج.م", "EGP")}</small></span> <small class="muted">${L(lang, `لـ ${q.detail.remainingDays} يوم فاضلين. تاريخ نهاية الباقة مش بيتغير، والمقاعد الإضافية بتتصفّر لو الباقة الجديدة بتكفي فريقك.`, `for the ${q.detail.remainingDays} days left. Your end date does not change, and extra seats reset if the new plan covers your team.`)}</small></p>
      ${agencyOnlyLong ? html`<p class="muted"><small>${L(lang, "ملاحظة: باقة شركة بتتجدد بعد كده على 6 أو 12 شهر بس.", "Note: Agency renews on 6 or 12 months only.")}</small></p>` : ""}
      ${Kit.button({ type: "submit", variant: "quiet", label: L(lang, `رقّي إلى ${Plans.planName(x, lang)}`, `Upgrade to ${Plans.planName(x, lang)}`), attrs: { "data-upgrade-to": x.id } })}
    </form>`;
  })}</div>` : ""}
  ${hasChoices ? html`<form method="post" action="/app/plan/pay" class="stack" data-plan-choice-form>
    <div class="plancards">${choiceCards}</div>
    <input type="hidden" name="kind" value="plan">
    ${fromField}
    ${Kit.button({ type: "submit", label: running ? L(lang, "تأكيد طلب التجديد", "Request renewal payment") : L(lang, "تأكيد طلب الاشتراك", "Request plan payment"), attrs: { "data-pay-submit": "" } })}
  </form>` : ""}
</section>`;
  })() : ""}
${a.ladder || !canBuyCredits ? "" : html`<section class="ui-card stack" id="credits" data-bundles>
  <h2>${L(lang, "شحن رصيد ذكاء اصطناعي إضافي (صالح ٣٠ يوم)", "Top up AI credits (valid 30 days)")}</h2>
  <p class="muted">${L(lang, "شحن الرصيد خاص باستخدام الذكاء الاصطناعي بس: لا يجدّد الاشتراك ولا يغيّر حد الوحدات أو المستخدمين.", "Credit top-ups are for AI actions only: they do not renew your subscription or change unit/user limits.")}</p>
  <div class="plan-bundles">${Plans.BUNDLES.map(
    (x) => html`<form method="post" action="/app/plan/pay" class="row" data-bundle="${x.id}">
    <input type="hidden" name="kind" value="credit_bundle"><input type="hidden" name="bundle" value="${x.id}">${fromField}
    <div><strong>${num(x.credits)} ${L(lang, "رصيد", "credits")}</strong><span class="muted">${num(x.priceEgp)} ${L(lang, "ج.م", "EGP")}</span></div>
    ${Kit.button({ type: "submit", variant: "quiet", label: L(lang, "اطلب شحن الرصيد", "Request top-up") })}
  </form>`
  )}</div>
</section>`}
<section class="ui-card stack" data-billing-faq>
  <h2>${L(lang, "الفرق بين الاشتراك وشحن الرصيد", "Subscription vs. credit top-up")}</h2>
  <div class="ui-table-wrap"><table class="ui-table">
    <thead><tr><th scope="col">${L(lang, "البند", "Detail")}</th><th scope="col">${L(lang, "الاشتراك", "Subscription")}</th><th scope="col">${L(lang, "شحن الرصيد", "Credit top-up")}</th></tr></thead>
    <tbody>
      <tr><td class="primary">${L(lang, "الغرض", "Purpose")}</td><td data-label="${L(lang, "الاشتراك", "Subscription")}">${L(lang, "تشغيل حسابك والاستفادة من مميزات الباقة", "Keep your account active with full plan features")}</td><td data-label="${L(lang, "شحن الرصيد", "Credit top-up")}">${L(lang, "استخدام إضافي للذكاء الاصطناعي", "Extra AI usage")}</td></tr>
      <tr><td class="primary">${L(lang, "يشمل", "Includes")}</td><td data-label="${L(lang, "الاشتراك", "Subscription")}">${L(lang, "مستخدمين ووحدات ورصيد ذكاء اصطناعي", "Users, units & monthly AI credits")}</td><td data-label="${L(lang, "شحن الرصيد", "Credit top-up")}">${L(lang, "رصيد ذكاء اصطناعي إضافي بس", "Extra AI credits only")}</td></tr>
      <tr><td class="primary">${L(lang, "الصلاحية", "Validity")}</td><td data-label="${L(lang, "الاشتراك", "Subscription")}">${L(lang, "حسب مدة الاشتراك", "For the subscription period")}</td><td data-label="${L(lang, "شحن الرصيد", "Credit top-up")}">${L(lang, "٣٠ يوم من تأكيد الدفع", "30 days from confirmation")}</td></tr>
      <tr><td class="primary">${L(lang, "بيجدّد الاشتراك؟", "Extends plan?")}</td><td data-label="${L(lang, "الاشتراك", "Subscription")}">${L(lang, "نعم", "Yes")}</td><td data-label="${L(lang, "شحن الرصيد", "Credit top-up")}">${L(lang, "لأ", "No")}</td></tr>
    </tbody>
  </table></div>
  <details><summary>${L(lang, "هل شحن الرصيد بيجدّد الاشتراك؟", "Does topping up credits renew my plan?")}</summary><p class="muted">${L(lang, "لأ، شحن الرصيد خاص بالذكاء الاصطناعي بس. تجديد الاشتراك بيتم بشكل منفصل من قسم الاشتراك والتجديد.", "No, credit top-ups are for AI only. Renew your plan separately under Subscription & renewal.")}</p></details>
  <details><summary>${L(lang, "لو الرصيد خلص، الحساب هيقف؟", "Does my account stop if credits run out?")}</summary><p class="muted">${L(lang, "لأ، طول ما اشتراكك أو تجربتك شغّالة تقدر تضيف وحدات يدوي، وتبحث وتتابع عملاءك. ولو محتاج ذكاء اصطناعي اشحن رصيد إضافي.", "No. While your plan or trial is active, manual units, search and leads keep working. Top up credits whenever you need AI.")}</p></details>
</section>
${!canRenew && !canBuyCredits ? html`<p class="muted">${L(lang, "صاحب الشركة بس يقدر يغيّر الباقة.", "Only the agency owner can change the plan.")}</p>` : ""}
${referral ? referralSection(referral, lang) : ""}
${payments.length
  ? html`<section class="ui-card stack plan-payments"><h2>${L(lang, "المدفوعات", "Payments")}</h2><div class="ui-table-wrap"><table class="ui-table"><thead><tr>
  ${[L(lang, "المرجع", "Reference"), L(lang, "النوع", "Type"), L(lang, "المبلغ", "Amount"), L(lang, "الحالة", "Status"), L(lang, "التاريخ", "Date")].map((label) => html`<th scope="col">${label}</th>`)}
</tr></thead><tbody>${payments.map(
      (x) => html`<tr data-ref="${x.reference}"><td class="primary" dir="ltr">${x.reference}</td><td data-label="${L(lang, "النوع", "Type")}">${x.kind === "credit_bundle" ? L(lang, `رصيد زيادة ${num(x.detail?.credits ?? Plans.bundleById(x.bundle_id)?.credits ?? 0)}`, `Extra credits ${num(x.detail?.credits ?? Plans.bundleById(x.bundle_id)?.credits ?? 0)}`) : x.kind === "voice_pack" ? L(lang, "باقة فويس", "Voice pack") : x.kind === "upgrade" ? L(lang, `ترقية لـ ${Plans.planName(Plans.planById(x.plan), lang)}`, `Upgrade to ${Plans.planName(Plans.planById(x.plan), lang)}`) : `${Plans.planName(Plans.planById(x.plan), lang)} × ${x.months}`}</td><td data-label="${L(lang, "المبلغ", "Amount")}">${num(x.amount_egp)} ${L(lang, "ج.م", "EGP")}</td><td data-label="${L(lang, "الحالة", "Status")}">${x.cancel_reason === "refunded" ? L(lang, "مسترد", "Refunded") : STATUS[x.status][lang === "en" ? 1 : 0]}${x.cancel_reason === "rejected" ? html`<div class="ui-small muted" data-reject-reason>${x.reject_reason}</div>` : x.cancel_reason === "expired" ? html`<div class="ui-small muted">${L(lang, "انتهت المدة. لو حوّلت، كلّمنا.", "Expired. If you transferred, contact us.")}</div>` : ""}</td><td data-label="${L(lang, "التاريخ", "Date")}" dir="ltr">${day(x.created_at)}</td></tr>`
    )}</tbody></table></div></section>`
  : ""}
</div>`;
}

/** What the Usage page needs for the plan part (managers and the owner only; anyone else gets an empty string). */
async function sectionsFor(pool, req, extra = {}) {
  const lang = langOf(req);
  const broker = req.session.broker;
  if (!isManager(broker)) return "";
  const [a, payTo, limits, payments, referral] = await Promise.all([
    Billing.allowance(pool, broker.agency_id), Billing.payTo(pool), Billing.planLimits(pool),
    Billing.paymentsOf(pool, broker.agency_id), Referrals.summary(pool, broker.agency_id)
  ]);
  const flashKey = String(req.query?.ok || "");
  const errKey = String(req.query?.err || "");
  const createdRef = String(req.query?.created || "");
  const createdFromQuery = createdRef ? payments.find((x) => x.reference === createdRef && x.status === "pending") || null : null;
  const noticeFromQuery = FLASH_OK[flashKey]
    ? Kit.notice({ tone: "ok", text: FLASH_OK[flashKey][lang === "en" ? 1 : 0] })
    : ERRORS[errKey]
      ? Kit.notice({ tone: "bad", text: ERRORS[errKey][lang === "en" ? 1 : 0], data: { "plan-error": errKey } })
      : null;
  // The platform owner's extra-seats records are not shown to agencies: only the seats and credits totals reflect them.
  return planSections({ a, limits, payments: payments.filter((x) => x.kind !== "extra_seats"), payTo, lang, canRenew: isAgencyOwner(broker) || Boolean(a.agency.manager_can_renew_plan), canBuyCredits: isAgencyOwner(broker) || Boolean(a.agency.manager_can_buy_credits), referral, quotes: Billing.upgradeQuotes(a.agency), created: createdFromQuery, notice: noticeFromQuery, ...extra });
}

function register(web, { pool, page }) {
  const targetOf = (req) => (req.body?.from === "billing" || /\/app\/billing(?:[?#]|$)/.test(String(req.get("referer") || "")) ? "/app/billing" : "/app/usage");
  const renderBilling = async (req, res, extra = {}, status = 200) => {
    const lang = langOf(req);
    const planHtml = await sectionsFor(pool, req, { ...extra, from: "billing" });
    return page(req, res, {
      title: L(lang, "الاشتراك والرصيد", "Billing & credits"),
      nav: "settings",
      body: html`${Kit.pageHeading({ title: L(lang, "الاشتراك والرصيد", "Billing & credits") })}
<p class="muted">${L(lang, "إدارة اشتراكك، التجديد، شحن رصيد الذكاء الاصطناعي ومتابعة حالة مدفوعاتك.", "Manage your subscription, renewals, AI credit top-ups and payment status.")} <a href="/app/usage">${L(lang, "شوف تفاصيل الاستهلاك", "View detailed usage")}</a></p>
${planHtml}`
    }, status);
  };
  const render = (req, res, extra = {}, status = 200) => {
    return targetOf(req) === "/app/billing" ? renderBilling(req, res, extra, status) : require("./usage").renderUsage(pool, page, req, res, extra, status);
  };

  // Dedicated authenticated billing & credits page for managers and agency owners.
  web.get("/billing", async (req, res) => {
    const lang = langOf(req);
    if (!isManager(req.session.broker)) return res.status(403).type("text/plain").send(ERRORS.forbidden[lang === "en" ? 1 : 0]);
    logStdout("info", "billing.plan_view", { agencyId: req.session.broker.agency_id, role: req.session.broker.role });
    return renderBilling(req, res);
  });

  // Old /app/plan links and bookmarks land on the dedicated billing page.
  web.get("/plan", (req, res) => res.redirect(303, "/app/billing"));

  Session.allowMultipart(/^\/plan\/payments\/\d+\/proof$/);
  const PROOF_REFUSAL = { too_large: "proof_size", too_many_files: "proof_count", wrong_type: "proof_type", upload_failed: "proof_failed" };
  const uploadProof = uploads([{ name: "proof", maxCount: 1, accept: /^image\/(png|jpeg|webp)$/ }], {
    maxMb: 3,
    onRefuse: (req, res, { key }) => res.redirect(303, `${targetOf(req)}?err=${PROOF_REFUSAL[key] || "proof_failed"}#plan`)
  });
  const answer = (req, res, r, okKey) => {
    const lang = langOf(req);
    if (r.error) return render(req, res, { notice: Kit.notice({ tone: "bad", text: (ERRORS[r.error] || ERRORS.plan)[lang === "en" ? 1 : 0], data: { "plan-error": r.error } }) }, r.error === "forbidden" || r.error === "owner_only" ? 403 : 400);
    return res.redirect(303, `${targetOf(req)}?ok=${okKey}#plan`);
  };
  web.post("/plan/payments/:id/proof", uploadProof, async (req, res) => {
    const r = await Billing.submitProof(pool, req.session.broker, req.params.id, { reference: req.body.reference, file: req.files?.proof?.[0] });
    if (r.ok) BillingNotices.paymentReported(r.payment, r.agency, pool);
    return answer(req, res, r, "proof");
  });
  web.post("/plan/payments/:id/cancel", async (req, res) => {
    const r = await Billing.cancelOwn(pool, req.session.broker, req.params.id);
    if (r.ok && r.hadProof) BillingNotices.paymentCancelled(r.payment, r.agency, pool);
    return answer(req, res, r, "cancelled");
  });

  web.post("/plan/pay", async (req, res) => {
    const lang = langOf(req);
    const broker = req.session.broker;
    if (!isManager(broker)) return res.status(403).type("text/plain").send(ERRORS.forbidden[lang === "en" ? 1 : 0]);
    // The plan cards post one choice "plan:months"; plan and months fields still work.
    // The upgrade forms post kind="upgrade" and plan="<id>" (also accepts legacy choice="upgrade:<id>").
    const rawChoice = Array.isArray(req.body.choice) ? req.body.choice.find((v) => String(v).startsWith("upgrade:")) || req.body.choice[0] : req.body.choice;
    const [cPlan, cMonths] = String(rawChoice || "").split(":");
    const upgrade = cPlan === "upgrade" || req.body.kind === "upgrade";
    const r = await Billing.requestPayment(pool, broker, upgrade ? { kind: "upgrade", plan: cPlan === "upgrade" ? cMonths : req.body.plan } : { kind: req.body.kind, plan: cPlan || req.body.plan, months: cMonths || req.body.months, bundle: req.body.bundle });
    if (r.error) {
      const msg = (r.error === "lapsed" && upgrade ? UPGRADE_LAPSED : ERRORS[r.error] || ERRORS.plan)[lang === "en" ? 1 : 0];
      const over = r.error === "seats_over";
      return render(req, res, { notice: Kit.notice({ tone: "bad", text: over ? seatsOverText(r, lang) : msg, data: { "plan-error": r.error }, ...(over ? { action: Kit.button({ href: "/app/team", label: L(lang, "افتح الفريق", "Open the team"), variant: "quiet", size: "sm" }) } : {}) }) }, r.error === "forbidden" ? 403 : 400);
    }
    BillingNotices.paymentRequested(r.payment, r.agency, broker, pool);
    return res.redirect(303, `${targetOf(req)}?created=${encodeURIComponent(r.payment.reference)}#plan`);
  });
}

module.exports = { register, sectionsFor, unitBanner };
