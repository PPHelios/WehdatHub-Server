// web/views/ownerSections.js — The platform owner's controls: sign-ups and trials, payments and credits, Facebook leads, referrals,
// announcements, jobs and notification delivery. Drawn by web/routes/ownerDashboard.js; layout() adds the CSRF field to each form.
"use strict";

const Kit = require("./kit");
const UI = require("./ui");
const OwnerCharts = require("./ownerCharts");
const { html } = require("../html");
const { icon } = require("../icons");
const { phoneField } = require("./phoneHelp");
const { switchField, choiceField } = require("./switches");
const AgencyCreate = require("../../services/agencyCreate");
const Billing = require("../../services/billing");
const Credits = require("../../services/credits");
const Intake = require("../../services/leadIntake");
const StorePricing = require("../../services/storePricing");
const WaUsage = require("../../services/waUsage");
const Plans = require("../../domain/plans");
const { L } = require("../../lib/copy");

const day10 = (x) => (x ? new Date(x).toLocaleDateString("en-CA", { timeZone: "Africa/Cairo" }) : "—");

/** CRM owner only: add an agency by hand (name, logo URL, owner's mobile, plan). The owner's start link is shown once. */
function newAgencySection(lang) {
  return html`<section class="ui-card" id="new-agency">
  <h2>${L(lang, "شركة جديدة", "New agency")}</h2>
  <p class="muted">${L(lang, "اكتب بيانات الشركة ورقم مالكها. هتطلع لينك تيليجرام واحد للمالك (صالح ٧ أيام)، ابعته له بنفسك.", "Enter the agency and its owner's mobile. You get one Telegram link for the owner (valid 7 days); send it yourself.")}</p>
  <form method="post" action="/app/owner/agencies" class="stack" data-new-agency>
    <label>${L(lang, "اسم الشركة", "Agency name")} <input name="agency" required maxlength="120"></label>
    <label>${L(lang, "لينك اللوجو (https، اختياري)", "Logo link (https, optional)")} <input name="logo" type="url" dir="ltr" maxlength="500" placeholder="https://"></label>
    <label>${L(lang, "اسم المالك", "Owner's name")} <input name="ownerName" required maxlength="80"></label>
    ${phoneField(lang, { name: "ownerPhone", label: L(lang, "موبايل المالك", "Owner's mobile"), required: true })}
    <fieldset class="row"><legend>${L(lang, "الباقة", "Plan")}</legend>
      <label><input type="radio" name="plan" value="pilot" checked> ${L(lang, "تجريبي مجاني (Office لحد ما الـPOC يخلص)", "Pilot (free Office until the POC ends)")}</label>
      <label><input type="radio" name="plan" value="pilot14"> ${L(lang, `تجريبي موجّه ${AgencyCreate.PILOT_DAYS} يوم (Office متعدد المستخدمين)`, `Guided ${AgencyCreate.PILOT_DAYS}-day pilot (Office, multi-seat)`)}</label>
      <label><input type="radio" name="plan" value="trial"> ${L(lang, `تجربة ${Plans.TRIAL.days} يوم`, `${Plans.TRIAL.days}-day trial`)}</label>
    </fieldset>
    ${Kit.button({ type: "submit", label: L(lang, "اعمل الشركة وطلّع اللينك", "Create agency and get the link") })}
  </form>
</section>
`;
}

// A three-way switch card (services/pilotSwitch.js): off, the phones typed below, or everyone. Works at once, no restart.
function pilotSwitchCard({ id, state, title, sub, legend, off, list, all, warnings = [] }, lang) {
  const body = html`<form method="post" action="/app/owner/${id}" class="stack">
    ${choiceField({ name: "mode", value: state.mode, legend, options: [
      { value: "off", label: L(lang, "مقفول", "Off"), hint: off },
      { value: "list", label: L(lang, "الأرقام دي بس", "Only these phones"), hint: list },
      { value: "all", label: all }
    ] })}
    ${Kit.textarea({ name: "phones", label: L(lang, "أرقام التجربة (رقم في كل سطر)", "Pilot phones (one per line)"), value: state.phones.map((p) => `+${p}`).join("\n"), attrs: { dir: "ltr" } })}
    ${Kit.button({ label: L(lang, "احفظ", "Save") })}
  </form>
  ${warnings.map((text) => Kit.notice({ tone: "warn", text }))}`;
  return UI.card({ title, sub, id, body });
}

// The forwarding number (services/waIntake.js).
const forwardingSection = (f, lang) => pilotSwitchCard({
  id: "whatsapp-forwarding", state: f,
  title: L(lang, "رقم استقبال الوحدات والليدز", "Forwarding number"),
  sub: L(lang, "اللي بيتبعت بيستنى في «رسايل واتساب» عند صاحبه", "What a broker forwards waits in their WhatsApp messages"),
  legend: L(lang, "مين يقدر يبعت للرقم؟", "Who can forward to the number?"),
  off: L(lang, "الرسايل اللي بتتبعت للرقم بتتساب.", "Messages forwarded to the number are ignored."),
  list: L(lang, "تجربة مع البروكرز المكتوبة أرقامهم تحت.", "A pilot with the brokers listed below."),
  all: L(lang, "كل البروكرز النشطين", "All active brokers"),
  warnings: [
    f.enabled ? null : L(lang, "واتساب مقفول من إعدادات السيرفر، فالرقم مش هيستقبل حاجة.", "WhatsApp is off in the server settings, so the number receives nothing."),
    f.number ? null : L(lang, "رقم الشركة على واتساب مش متسجل في إعدادات السيرفر، فالبروكر مش هيشوف يبعت فين.", "The business number is missing from the server settings, so brokers won't see where to forward.")
  ].filter(Boolean)
}, lang);

// Quick app fixes (services/appFixes.js).
const appFixesSection = (state, lang) => pilotSwitchCard({
  id: "app-fixes", state,
  title: L(lang, "إصلاحات التطبيق السريعة", "Quick app fixes"),
  sub: L(lang, "تصليح أخطاء التطبيق من غير تحديث من المتجر", "Bug fixes reach the app without a store update"),
  legend: L(lang, "مين ياخد الإصلاحات؟", "Who gets the fixes?"),
  off: L(lang, "التطبيق مش بيدوّر على إصلاحات ولا بينزّل حاجة.", "The app never looks for a fix or downloads one."),
  list: L(lang, "تجربة على الموبايلات المكتوبة أرقامها تحت.", "A trial on the phones listed below."),
  all: L(lang, "كل مستخدمي التطبيق", "Everyone who uses the app")
}, lang);

// The owner's WhatsApp sign-in/sign-up switch and this month's message count against Meta's free 1,000.
function whatsappAuthSection(w, lang) {
  const [y, m] = w.month.split("-").map(Number);
  const reset = new Date(Date.UTC(y, m, 1)).toISOString().slice(0, 10);
  const overCap = Boolean(w.allowOverCap);
  const stopped = !overCap && w.total >= WaUsage.AUTH_CAP;
  const loginCodes = Number(w.loginCodes || 0);
  const signupCodes = Number(w.signupCodes || 0);
  const welcomeMsgs = Number(w.welcomeMsgs || 0);
  const otherMsgs = Math.max(0, w.total - loginCodes - signupCodes - welcomeMsgs);
  const body = html`<form method="post" action="/app/owner/signup/whatsapp" class="stack">
    ${switchField({ name: "enabled", value: "1", on: w.enabled, lang, id: "whatsapp-auth-switch", label: L(lang, "الدخول والتسجيل بواتساب", "WhatsApp sign-in and sign-up") })}
    ${switchField({ name: "allow_over_cap", value: "1", on: overCap, lang, id: "whatsapp-over-cap-switch", label: L(lang, `السماح برسائل بعد ${WaUsage.AUTH_CAP} رسالة/شهر (مدفوعة)`, `Allow messages past ${WaUsage.AUTH_CAP}/month (paid)`), sentence: L(lang, "لو قفلته، أكواد الدخول والتسجيل والترحيب هتقف تلقائي عند الحد عشان تفضل في الباقة المجانية.", "When off, sign-in/sign-up codes and welcome messages stop automatically at the cap to stay inside Meta's free tier.") })}
    ${Kit.button({ variant: "quiet", label: L(lang, "احفظ", "Save") })}
  </form>
  <p data-wa-used="${w.total}">${L(lang, `استخدمت ${w.total} من ${WaUsage.FREE} رسالة الشهر ده`, `${w.total} of ${WaUsage.FREE} messages used this month`)}</p>
  <p class="muted" data-wa-breakdown>${L(lang, `أكواد دخول: ${loginCodes} · أكواد تسجيل: ${signupCodes} · رسائل ترحيب: ${welcomeMsgs} · تانية: ${otherMsgs}`, `Sign-in codes: ${loginCodes} · Sign-up codes: ${signupCodes} · Welcome messages: ${welcomeMsgs} · Other: ${otherMsgs}`)}</p>
  <p class="muted">${overCap
    ? L(lang, "التجاوز مفعّل: الرسائل هتكمّل بعد الحد الشهري (ممكن تتحاسب من ميتا). العداد بيرجع صفر يوم", "Over-cap override is on: messages continue past the monthly cap (Meta may bill above the free tier). The count resets on")
    : L(lang, `الأكواد بتقف عند ${WaUsage.AUTH_CAP}، وكل الرسائل عند ${WaUsage.TOTAL_CAP}. العداد بيرجع صفر يوم`, `Codes stop at ${WaUsage.AUTH_CAP}, all messages at ${WaUsage.TOTAL_CAP}. The count resets on`)} <span dir="ltr">${reset}</span></p>
  ${w.total >= WaUsage.WARN_AT
    ? html`<p><span class="ui-dot ${stopped ? "bad" : "warn"}">${stopped
      ? L(lang, "متوقف: وصلنا للحد، الدخول والتسجيل بواتساب مقفولين لحد أول الشهر.", "Stopped: the limit is reached. WhatsApp sign-in and sign-up are off until the month resets.")
      : overCap && w.total >= WaUsage.AUTH_CAP
        ? L(lang, "عدّينا الحد المجاني — الرسائل شغالة لأن التجاوز مفعّل.", "Past the free limit — messages continue because the override is on.")
        : L(lang, "قربنا من الحد الشهري.", "Close to the monthly limit.")}</span></p>`
    : ""}`;
  return Kit.card({ id: "whatsapp-auth", title: L(lang, "الدخول بواتساب", "WhatsApp sign-in"), body });
}

/** Owner: Solo Monthly App Store / Google Play price formula + optional manual override used in welcome messages. */
function storePricingSection(sp, lang) {
  const { cfg, web, formula, store, isOverride } = sp;
  const fmt = (n) => (n !== null && n !== undefined ? Number(n).toLocaleString("en-US") : "—");
  const body = html`<p class="muted">${L(lang, "المتاجر (App Store / Google Play) بتبيع باقة فريلانسر الشهرية بس. السعر ده بيتبعت تلقائي في رسالة الترحيب (واتساب، تيليجرام، إيميل). لو سيبت خانة السعر اليدوي فاضية، السيستم هيحسبها بالمعادلة تلقائي.", "App Store / Google Play sell Freelancer Monthly only. Used automatically in the welcome message (WhatsApp, Telegram, email). Leave the manual override blank to use the formula.")}</p>
  <form method="post" action="/app/owner/store-pricing" class="stack" data-store-pricing-form>
    <div class="row">
      <label>${L(lang, "عمولة المتجر (%)", "Store fee (%)")} <input name="commission_pct" type="number" step="0.01" min="0" max="89" required dir="ltr" value="${cfg.commissionPct}"></label>
      <label>${L(lang, "الضريبة / VAT (%)", "Tax / VAT (%)")} <input name="tax_pct" type="number" step="0.01" min="0" max="100" required dir="ltr" value="${cfg.taxPct}"></label>
      <label>${L(lang, "تكاليف إضافية (%)", "Extra buffer (%)")} <input name="extra_pct" type="number" step="0.01" min="0" max="100" required dir="ltr" value="${cfg.extraPct}"></label>
      <label>${L(lang, "التقريب لأقرب", "Round to nearest")} <select name="round_to">${StorePricing.ROUND_OPTIONS.map((r) => html`<option value="${r}" ${cfg.roundTo === r ? "selected" : ""}>${r} ${L(lang, "ج", "EGP")}</option>`)}</select></label>
    </div>
    <div class="ui-table-wrap"><table class="ui-table">
      <thead><tr><th scope="col">${L(lang, "المدة", "Period")}</th><th scope="col">${L(lang, "سعر الموقع", "Web price")}</th><th scope="col">${L(lang, "بالحساب التلقائي", "Formula")}</th><th scope="col">${L(lang, "سعر يدوي (اختياري)", "Manual override (optional)")}</th><th scope="col">${L(lang, "المستخدم في الرسالة", "Sent in message")}</th></tr></thead>
      <tbody><tr data-store-period="1">
        <td class="primary">${L(lang, "فريلانسر شهري", "Freelancer Monthly")}</td>
        <td dir="ltr">${fmt(web[1])} ${L(lang, "ج", "EGP")}</td>
        <td dir="ltr">${fmt(formula[1])} ${L(lang, "ج", "EGP")}</td>
        <td><input name="override_1" type="number" step="1" min="1" dir="ltr" value="${cfg.overrides[1] ?? ""}" placeholder="${formula[1] ?? ""}"></td>
        <td dir="ltr"><strong>${fmt(store[1])} ${L(lang, "ج", "EGP")}</strong> <span class="muted ui-small">(${isOverride[1] ? L(lang, "يدوي", "manual") : L(lang, "معادلة", "formula")})</span></td>
      </tr></tbody>
    </table></div>
    ${Kit.button({ type: "submit", variant: "quiet", label: L(lang, "احفظ أسعار المتجر", "Save store pricing") })}
  </form>`;
  return Kit.card({ id: "store-pricing", title: L(lang, "تسعير المتاجر (فريلانسر شهري)", "Store pricing (Freelancer Monthly)"), body });
}

/** The platform-wide switch for the AI sort of photos (services/photoSort.js): off until the owner turns it on. */
function photoSortSection(on, lang) {
  const body = html`<form method="post" action="/app/owner/photo-sort" class="stack">
    ${switchField({ name: "enabled", value: "1", on, lang, id: "photo-sort-switch", label: L(lang, "ترتيب الصور بالذكاء الاصطناعي", "Sort photos with AI"), sentence: L(lang, "لكل الشركات. وهو مقفول مفيش شركة تقدر ترتب صور المشاريع بالذكاء الاصطناعي، والصور وملفات PDF بتتضاف من غير ترتيب.", "For every agency. While it is off, no agency can sort project photos with AI; photos and PDFs are added unsorted.") })}
    ${Kit.button({ variant: "quiet", label: L(lang, "احفظ", "Save") })}
  </form>`;
  return Kit.card({ id: "photo-sort", title: L(lang, "ترتيب الصور بالذكاء الاصطناعي", "AI photo sorting"), body });
}

/** The maintenance pause, the oldest app version served and the last database backup. */
function serviceSection(s, backup, lang) {
  const when = backup.at ? new Date(backup.at).toLocaleString("en-GB", { timeZone: "Africa/Cairo", dateStyle: "medium", timeStyle: "short" }) : "";
  const last = !backup.setUp ? L(lang, "لسه مش متظبط على السيرفر.", "Not set up on the server yet.")
    : !backup.ok ? L(lang, "مقدرناش نقرا مخزن النسخ.", "The backup bucket could not be read.")
      : !backup.at ? L(lang, "مفيش ولا نسخة.", "No backup found.")
        : `${when}${backup.stale ? L(lang, " (قديمة)", " (old)") : ""}`;
  const body = html`<form method="post" action="/app/owner/service" class="stack" data-confirm="${L(lang, "تحفظ إعدادات الخدمة؟", "Save the service settings?")}">
    ${switchField({ name: "maintenance", value: "1", on: s.maintenance, lang, id: "maintenance-switch", label: L(lang, "وقف للصيانة", "Maintenance pause"), sentence: L(lang, "كل المستخدمين يشوفوا الرسالة، وانت تفضل شغال.", "Everyone else sees the message; you keep working.") })}
    <label>${L(lang, "رسالة الصيانة (اختياري)", "Maintenance message (optional)")}<input name="message" maxlength="300" value="${s.message}"></label>
    <label>${L(lang, "أقدم نسخة تطبيق مسموحة", "Oldest app version allowed")}<input name="minAppVersion" dir="ltr" placeholder="1.0.0" value="${s.minAppVersion === "0.0.0" ? "" : s.minAppVersion}"></label>
    ${Kit.button({ type: "submit", variant: "quiet", label: L(lang, "احفظ", "Save") })}
  </form><p data-last-backup><b>${L(lang, "آخر نسخة احتياطية", "Last database backup")}:</b> ${last}</p>`;
  return Kit.card({ id: "service", title: L(lang, "الخدمة", "Service"), body });
}

/** The sign-up switch and the two trials' length and credits. */
function signupSettingsSection(signup, lang) {
  return html`<section class="ui-card" id="signup-settings">
  <h2>${L(lang, "التسجيل والتجارب", "Sign-up and trials")}</h2>
  <form method="post" action="/app/owner/signup" class="stack" data-signup-form>
    ${switchField({ name: "open", value: "1", on: signup.enabled, lang, id: "signup-switch", label: L(lang, "التسجيل في التجارب", "Trial sign-up"), sentence: L(lang, "قفل المفتاح ده بيوقف التسجيل الجديد في التجربتين.", "Turn this off to pause new Freelancer and Team sign-ups.") })}
    <input type="hidden" name="trial_settings" value="1">
    ${Object.entries(signup.tiers).map(([tier, options]) => html`<fieldset class="stack">
      <legend>${tier === "solo" ? L(lang, "تجربة فريلانسر", "Freelancer trial") : L(lang, "تجربة فريق", "Team trial")}</legend>
      ${switchField({ name: tier + "_enabled", value: "1", on: options.enabled, lang, id: tier + "-trial-switch", label: L(lang, "التسجيل متاح", "Sign-up enabled") })}
      <label>${L(lang, "مدة التجربة بالأيام", "Trial length in days")} <input name="${tier}_days" type="number" min="1" max="365" required value="${options.days}"></label>
      <label>${L(lang, "رصيد الذكاء الاصطناعي للشركة", "Shared AI credits")} <input name="${tier}_credits" type="number" min="0" max="2147483647" required value="${options.credits}"></label>
    </fieldset>`)}
    <p class="muted">${L(lang, "الإعدادات دي بتتطبق على التجارب الجديدة عند تأكيد الرقم على تيليجرام.", "These settings apply to new trials when the phone number is verified on Telegram.")}</p>
    ${Kit.button({ type: "submit", variant: "quiet", label: L(lang, "حفظ", "Save"), data: { "signup-toggle": "save" } })}
  </form>
</section>`;
}

/** Sign-ups waiting for an answer, agencies on a trial, and agencies whose paid plan ended. */
function signupSections(b, lang) {
  const day = day10;
  return html`<section class="ui-card" id="signups">
  <h2>${L(lang, "تسجيلات مستنية", "Sign-ups waiting")}</h2>
  ${b.signups.length
    ? html`<div class="ui-table-wrap"><table class="ui-table"><tbody>${b.signups.map(
        (s) => html`<tr data-signup="${s.id}"><td class="primary">${s.name}</td><td data-label="${L(lang, "البروكر", "Broker")}">${s.broker_name || "—"}</td><td dir="ltr" data-label="${L(lang, "التليفون", "Phone")}">${s.phone_number ? `+${s.phone_number}` : "—"}</td><td dir="ltr" data-label="${L(lang, "التاريخ", "Date")}">${day(s.signed_up_at)}</td>
  <td class="row acts"><form method="post" action="/app/owner/signups/${s.id}/approve" data-confirm="${L(lang, "توافق على الشركة دي؟", "Approve this agency?")}">${Kit.button({ type: "submit", icon: "check", label: L(lang, "وافق", "Approve") })}</form>
  <form method="post" action="/app/owner/signups/${s.id}/reject" data-confirm="${L(lang, "ترفض الطلب ده؟", "Reject this request?")}">${Kit.button({ type: "submit", variant: "quiet", label: L(lang, "ارفض", "Reject") })}</form></td></tr>`
      )}</tbody></table></div>`
    : html`<p class="muted">${L(lang, "مفيش طلبات مستنية.", "No requests waiting.")}</p>`}
</section>
<section class="ui-card" id="trial-agencies">
  <h2>${L(lang, "شركات في التجربة", "Agencies on a trial")}</h2>
  ${b.trials.length
    ? html`<div class="ui-table-wrap"><table class="ui-table"><tbody>${b.trials.map(
        (t) => html`<tr data-trial-agency="${t.id}"><td class="primary">${t.name}</td><td data-label="${L(lang, "التجربة", "Trial")}">${new Date(t.trial_ends_at) > new Date() ? L(lang, "تنتهي", "Ends") : L(lang, "انتهت", "Ended")} <span dir="ltr">${day(t.trial_ends_at)}</span></td>
  <td class="row acts">${Billing.EXTEND_DAYS.map((n) => html`<form method="post" action="/app/owner/trials/${t.id}/extend" data-confirm="${L(lang, "تمدّد التجربة؟", "Extend this trial?")}"><input type="hidden" name="days" value="${n}">${Kit.button({ type: "submit", variant: "quiet", label: `+${n} ${L(lang, "يوم", "days")}` })}</form>`)}</td></tr>`
      )}</tbody></table></div>`
    : html`<p class="muted">${L(lang, "مفيش.", "None.")}</p>`}
</section>
<section class="ui-card" id="grace-agencies">
  <h2>${L(lang, "شركات انتهت باقتها (سماح / قراءة فقط / متوقفة)", "Agencies whose paid plan ended (grace / read-only / stopped)")}</h2>
  ${(b.lapsed || []).length
    ? html`<div class="ui-table-wrap"><table class="ui-table"><tbody>${b.lapsed.map(
        (t) => html`<tr data-grace-agency="${t.id}" data-phase="${t.phase}"><td class="primary">${t.name}</td><td data-label="${L(lang, "الحالة", "Status")}"><span class="ui-dot ${t.phase === "grace" ? "warn" : "bad"}">${{ grace: L(lang, "سماح", "Grace"), readonly: L(lang, "قراءة فقط", "Read-only"), blocked: L(lang, "متوقفة", "Stopped") }[t.phase]}</span> <span dir="ltr" class="muted">${day(t.end)} → ${day(t.graceEnd)} → ${day(t.readonlyEnd)}</span></td>
  <td class="row acts">${Billing.GRACE_EXTEND_DAYS.map((n) => html`<form method="post" action="/app/owner/grace/${t.id}/extend" data-confirm="${L(lang, "تمدّد فترة السماح؟", "Extend the grace days?")}"><input type="hidden" name="days" value="${n}">${Kit.button({ type: "submit", variant: "quiet", label: `+${n} ${L(lang, "يوم سماح", "grace days")}` })}</form>`)}</td></tr>`
      )}</tbody></table></div>`
    : html`<p class="muted">${L(lang, "مفيش.", "None.")}</p>`}
</section>`;
}

/** How payments are checked, and where agencies send the money. */
function paymentSettingsSection({ channels, notifyChannels = { app: true, email: false, telegram: false }, payTo }, lang) {
  return html`<section class="ui-card stack" id="payment-settings">
  <h2>${L(lang, "الدفع", "Payments")}</h2>
  <form method="post" action="/app/owner/payment-channels" class="stack">
    ${switchField({ name: "sms", value: "1", on: channels.sms, lang, label: L(lang, "تأكيد الدفع برسايل البنك", "Confirm payments by bank SMS") })}
    ${switchField({ name: "telegram", value: "1", on: channels.telegram, lang, label: L(lang, "الموافقة بإيدك في تيليجرام", "Approve by hand on Telegram") })}
    ${Kit.button({ type: "submit", variant: "quiet", label: L(lang, "احفظ", "Save") })}
  </form>
  <form method="post" action="/app/owner/billing-notify-channels" class="stack">
    <h3>${L(lang, "قنوات تنبيهات الاشتراك والدفع والتجديد", "Billing, top-up & reminder channels")}</h3>
    <p class="muted ui-note">${L(lang, "بتحدد إشعارات الدفع والرصيد وانتهاء الباقة توصل لمديري الشركات منين.", "Choose where agency managers receive payment, credit top-up, and expiry notices.")}</p>
    ${switchField({ name: "app", value: "1", on: notifyChannels.app !== false, lang, label: L(lang, "التطبيق والموقع (إشعارات + صندوق الرسائل)", "App & website (push + inbox)") })}
    ${switchField({ name: "email", value: "1", on: notifyChannels.email === true, lang, label: L(lang, "الإيميل (لو متسجّل ومفعّل)", "Email (when provided & configured)") })}
    ${switchField({ name: "telegram", value: "1", on: notifyChannels.telegram === true, lang, label: L(lang, "تيليجرام (لو الحساب مربوط)", "Telegram (when linked)") })}
    ${Kit.button({ type: "submit", variant: "quiet", label: L(lang, "احفظ", "Save") })}
  </form>
  <form method="post" action="/app/owner/pay-to" class="stack">
    <h3>${L(lang, "الشركات تدفع فين", "Where agencies pay")}</h3>
    <label>InstaPay <input name="instapay" maxlength="120" dir="ltr" placeholder="name@instapay" value="${payTo.instapay}"></label>
    <label>${L(lang, "تحويل بنكي (اختياري)", "Bank transfer (optional)")} <textarea name="bank" maxlength="300" rows="2">${payTo.bank}</textarea></label>
    ${Kit.button({ type: "submit", variant: "quiet", label: L(lang, "احفظ", "Save") })}
  </form>
</section>`;
}

/** C5: PDF and photo price-list reading, off per agency until switched on here, with its monthly pages. */
function readingSection(rows, lang) {
  return html`<section class="ui-card" id="price-reading">
  <h2>${L(lang, "قراية قوايم الأسعار PDF والصور", "Reading PDF and photo price lists")}</h2>
  <p class="muted">${L(lang, "مقفولة لكل شركة لحد ما تفتحها هنا. الصفحة اللي اتقرت قبل كده (من أي شركة) بتتعاد من غير ما نقراها تاني، والشركة بتدفع رصيدها عادي. الشركات مش شايفة ده.", "Off for every agency until you switch it on here. A page read before (by any agency) is reused without a new AI call, and the agency is charged as usual. Agencies don't see this.")}</p>
  <div class="ui-table-wrap"><table class="ui-table">
  <thead><tr><th scope="col">${L(lang, "الشركة", "Agency")}</th><th scope="col">${L(lang, "الشهر الحالي", "This month")}</th><th scope="col"></th></tr></thead>
  <tbody>${rows.map(
    (a) => html`<tr data-reading="${a.id}"><td class="primary">${a.name}</td><td data-label="${L(lang, "الشهر الحالي", "This month")}">${a.used} ${L(lang, "صفحة", "pages")}${a.reused ? html` <span class="muted">(+${a.reused} ${L(lang, "متعادة", "reused")})</span>` : ""}</td>
    <td class="acts"><form method="post" action="/app/owner/price-reading/${a.id}" class="row">
      ${switchField({ name: "enabled", on: a.enabled, lang, label: L(lang, "مفعّلة", "On") })}
      ${Kit.button({ type: "submit", variant: "quiet", label: L(lang, "احفظ", "Save") })}
    </form></td></tr>`
  )}</tbody></table></div>
</section>`;
}

/** Red banner while a Facebook intake is disconnected. */
function intakeBanner(rows, lang) {
  const down = rows.filter((r) => r.status === "disconnected" && !r.revoked_at);
  if (!down.length) return "";
  return Kit.notice({ tone: "bad", text: L(lang, `${down.length} ربط فيسبوك واقف: الليدز الجديدة مش بيوصلوا. حدّث التوكن من هنا.`, `${down.length} Facebook connection(s) stopped: new leads are not arriving. Update the token below.`), data: { "intake-banner": "" } });
}

/** L1/L2: the owner's Facebook leads tab: totals, one row per connected Page (health, counts, Test and Update token), the newest log rows and the connect form. */
function intakeSection(t, lang, { baseUrl = "" } = {}) {
  const day = (d) => (d ? new Date(d).toLocaleDateString("en-CA", { timeZone: "Africa/Cairo" }) : "—");
  const time = (d) => (d ? new Date(d).toISOString().slice(0, 16).replace("T", " ") : "—");
  const { rows, summary, agencies, log } = t;
  const why = (r) => (Intake.REASONS[r] || Intake.REASONS.token_invalid)[lang === "en" ? 1 : 0];
  const OUT = { created: ["ليد جديد", "New lead"], merged: ["اتضاف لليد", "Merged"], colleague: ["مع زميل", "Colleague"], repeat: ["مكرر", "Repeat"], erased_before: ["اتمسح قبل كده", "Erased before"], invalid: ["رقم غلط", "Invalid"], test: ["تجربة", "Test"], error: ["خطأ", "Error"] };
  return html`<section class="ui-card" id="lead-intake">
  <h2>${L(lang, "ليدز فيسبوك (أوتوماتيك)", "Facebook leads (automatic)")}</h2>
  <p class="muted">${L(lang, "كل شركة بتربط صفحتها هنا بالـ Page ID وتوكن الصفحة. أي ليد يملا فورم الإعلان بيوصل لوحده، ياخد المصدر، وبيروح للبروكر اللي عليه الدور. التوكن بيتحفظ مشفّر ومش بيظهر تاني.", "Connect an agency's Facebook Page here with its Page ID and Page access token. Every lead-ad form fill arrives by itself, gets the source and goes to the next broker in turn. The token is kept encrypted and never shown again.")}</p>
  <div class="grid" data-intake-summary>
    <div class="ui-card" data-figure><span class="muted">${L(lang, "شغالة", "Active")}</span><strong>${summary.active}</strong></div>
    <div class="ui-card" data-figure><span class="muted">${L(lang, "واقفة", "Disconnected")}</span><strong${summary.disconnected ? html` class="bad"` : ""}>${summary.disconnected}</strong></div>
    <div class="ui-card" data-figure><span class="muted">${L(lang, "ليدز (30 يوم)", "Leads (30 days)")}</span><strong>${summary.leads30}</strong></div>
    <div class="ui-card" data-figure><span class="muted">${L(lang, "فشل (30 يوم)", "Failed (30 days)")}</span><strong>${summary.failed30}</strong></div>
    <div class="ui-card" data-figure><span class="muted">${L(lang, "طلبات لفيسبوك (30 يوم، تقريبي)", "Facebook calls (30 days, estimate)")}</span><strong>${summary.graphCalls30}</strong></div>
  </div>
  ${rows.length
    ? html`<div class="ui-table-wrap"><table class="ui-table">
  <thead><tr><th scope="col">${L(lang, "الشركة", "Agency")}</th><th scope="col">${L(lang, "الصفحة", "Page")}</th><th scope="col">${L(lang, "الحالة", "Status")}</th><th scope="col">${L(lang, "آخر ليد", "Last lead")}</th><th scope="col">${L(lang, "24س / 7 أيام / 30 يوم", "24h / 7d / 30d")}</th><th scope="col">${L(lang, "فشل 30 يوم", "Failed 30d")}</th><th scope="col">${L(lang, "مكرر", "Repeats")}</th><th scope="col">${L(lang, "آخر خطأ", "Last error")}</th><th scope="col">${L(lang, "التوكن", "Token")}</th><th scope="col"></th></tr></thead>
  <tbody>${rows.map(
    (i) => html`<tr data-intake="${i.id}"${i.status === "disconnected" ? html` class="bad"` : ""}><td class="primary">${i.agency_name}</td><td data-label="${L(lang, "الصفحة", "Page")}">${i.page_name || i.name} <span class="muted" dir="ltr">${i.page_id || ""}</span><br><span class="muted">${i.source}</span></td>
      <td data-label="${L(lang, "الحالة", "Status")}">${i.status === "disconnected"
        ? html`<span class="bad ui-dot bad" data-status="disconnected">${icon("stop", 16)} ${L(lang, "واقفة", "Disconnected")}</span><br><span class="ui-small">${why(i.disconnect_reason)}</span><br><span class="muted ui-small" dir="ltr">${time(i.disconnected_at)}</span>`
        : html`<span class="ui-dot ok" data-status="active">${icon("check", 16)} ${L(lang, "شغالة", "Active")}</span>`}<br><span class="muted ui-small">${i.subscribed_at ? `${L(lang, "مشتركة", "Subscribed")} ${day(i.subscribed_at)}` : L(lang, "مش مشتركة", "Not subscribed")}</span></td>
      <td dir="ltr" data-label="${L(lang, "آخر ليد", "Last lead")}">${time(i.last_lead_at)}</td><td dir="ltr" data-label="${L(lang, "24س / 7 أيام / 30 يوم", "24h / 7d / 30d")}">${i.leads_24h} / ${i.leads_7d} / ${i.leads_30d}</td>
      <td class="num" data-label="${L(lang, "فشل 30 يوم", "Failed 30d")}">${i.failed_30d ? html`<span class="bad">${i.failed_30d}</span>` : "0"}</td><td class="num" data-label="${L(lang, "مكرر", "Repeats")}">${i.repeats_30d}</td>
      <td dir="ltr" data-label="${L(lang, "آخر خطأ", "Last error")}">${i.last_error_code ? html`${i.last_error_code}<br><span class="muted ui-small">${time(i.last_error_at)}</span>` : "—"}</td><td dir="ltr" data-label="${L(lang, "التوكن", "Token")}">${i.token_hint ? html`…${i.token_hint}` : "—"}</td>
      <td class="acts"><div class="stack">
        <form method="post" action="/app/owner/intake/${i.id}/test">${Kit.button({ type: "submit", variant: "quiet", label: L(lang, "تجربة", "Test") })}</form>
        <form method="post" action="/app/owner/intake/${i.id}/token" class="row" autocomplete="off"><input name="page_token" type="password" required autocomplete="off" dir="ltr" placeholder="${L(lang, "توكن جديد", "New token")}" aria-label="${L(lang, "توكن جديد", "New token")}">${Kit.button({ type: "submit", variant: "quiet", icon: "key", label: L(lang, "حدّث التوكن", "Update token") })}</form>
        <form method="post" action="/app/owner/intake/${i.id}/revoke" data-confirm="${L(lang, "الربط هيقف والتوكن هيتمسح. متأكد؟", "The connection will stop and the token will be deleted. Sure?")}">${Kit.button({ type: "submit", variant: "quiet", icon: "stop", label: L(lang, "وقّف", "Revoke") })}</form>
      </div></td></tr>`
  )}</tbody></table></div>`
    : html`<p class="muted">${L(lang, "مفيش صفحات مربوطة لسه.", "No Pages connected yet.")}</p>`}
  ${log.length
    ? html`<h3>${L(lang, "آخر 20 طلب", "Latest 20 requests")}</h3><div class="ui-table-wrap"><table class="ui-table">
  <thead><tr><th scope="col">${L(lang, "الوقت", "Time")}</th><th scope="col">${L(lang, "الشركة", "Agency")}</th><th scope="col">${L(lang, "المصدر", "Source")}</th><th scope="col">${L(lang, "النتيجة", "Result")}</th><th scope="col">${L(lang, "تفاصيل", "Detail")}</th></tr></thead>
  <tbody>${log.map((g) => html`<tr data-intake-log="${g.id}"><td dir="ltr" class="primary">${time(g.received_at)}</td><td data-label="${L(lang, "الشركة", "Agency")}">${g.agency_name}</td><td data-label="${L(lang, "المصدر", "Source")}">${g.intake_name}</td><td data-label="${L(lang, "النتيجة", "Result")}">${(OUT[g.outcome] || [g.outcome, g.outcome])[lang === "en" ? 1 : 0]}</td><td dir="ltr" data-label="${L(lang, "تفاصيل", "Detail")}">${g.phone_tail ? `…${g.phone_tail} ` : ""}${g.detail || ""}</td></tr>`)}</tbody></table></div>`
    : ""}
  <details><summary>${L(lang, "خطوات الربط", "Setup steps")}</summary><ol>
    <li>${L(lang, "الشركة تدّيك صلاحية الليدز (Leads) على صفحتها في فيسبوك.", "The agency gives you Leads access on its Facebook Page.")}</li>
    <li>${L(lang, "اعمل توكن صفحة طويل المدة بالصلاحيات: pages_show_list, pages_manage_metadata, leads_retrieval, pages_read_engagement.", "Create a long-lived Page access token with: pages_show_list, pages_manage_metadata, leads_retrieval, pages_read_engagement.")}</li>
    <li>${L(lang, "مرة واحدة بس في تطبيق Meta: Webhooks ← Page ← Callback URL:", "Once in the Meta app: Webhooks → Page → Callback URL:")} <code dir="ltr">${baseUrl}/webhook/leadgen</code>, ${L(lang, "و Verify token = قيمة WHATSAPP_VERIFY_TOKEN، واشترك في الحقل", "Verify token = the WHATSAPP_VERIFY_TOKEN value, and subscribe to the field")} <code dir="ltr">leadgen</code>.</li>
    <li>${L(lang, "املا الفورم تحت (Page ID + التوكن) ودوس ربط. التطبيق بيتأكد من التوكن ويشترك في الصفحة لوحده.", "Fill the form below (Page ID + token) and press Connect. The app checks the token and subscribes the Page by itself.")}</li>
    <li>${L(lang, "دوس «تجربة»، وبعدها ابعت ليد تجربة من Meta Lead Ads Testing Tool واتأكد إنه وصل لبروكر. (صفحات برّه شركتك محتاجة Advanced access / App Review.)", "Press Test, then send a test lead from Meta's Lead Ads Testing Tool and check it reaches a broker. (Pages outside your own business need Advanced access / App Review.)")}</li>
    <li>${L(lang, "لو الربط وقف (باسورد اتغير، حد اتشال من الصفحة): هات توكن جديد من الشركة ودوس «حدّث التوكن».", "If a connection stops (password changed, someone removed from the Page): get a new token from the agency and press Update token.")}</li>
  </ol></details>
  <form method="post" action="/app/owner/intake" class="row" autocomplete="off">
    <label>${L(lang, "الشركة", "Agency")} <select name="agency" required>${agencies.map((a) => html`<option value="${a.id}">${a.name}</option>`)}</select></label>
    <label>${L(lang, "الاسم", "Name")} <input name="name" required maxlength="60" value="Facebook ads"></label>
    <label>${L(lang, "المصدر", "Source")} <input name="source" required maxlength="60" value="Facebook"></label>
    <label>Page ID <input name="page_id" required inputmode="numeric" pattern="[0-9]{5,30}" dir="ltr"></label>
    <label>${L(lang, "توكن الصفحة (Page access token)", "Page access token")} <input name="page_token" type="password" required autocomplete="off" dir="ltr"></label>
    <label>${L(lang, "تنبيه لو مفيش ليدز (أيام)", "Alert after quiet days")} <input name="quiet_days" type="number" min="1" max="60" value="3" size="3"></label>
    ${Kit.button({ type: "submit", icon: "plus", label: L(lang, "ربط الصفحة", "Connect Page") })}
  </form>
</section>`;
}

/** Owner: agency referrals (Release B N9) — who invited whom and whether the free months were given; link an agency. */
function referralsSection(r, lang) {
  const day = (x) => (x ? new Date(x).toLocaleDateString("en-CA", { timeZone: "Africa/Cairo" }) : "—");
  return html`<section class="ui-card" id="referrals">
  <h2>${L(lang, "الدعوات بين الشركات", "Agency referrals")}</h2>
  ${(r.waiting || []).length ? html`<ul class="rows">${r.waiting.map((w) => html`<li class="listrow" data-reward="${w.id}"><span>${L(lang, `مكافأة لـ ${w.referrer_name} عن ${w.name || ""}`, `Reward for ${w.referrer_name} (invited ${w.name || ""})`)}</span>
    <span class="row"><form method="post" action="/app/owner/referrals/${w.id}/approve" data-confirm="${L(lang, "تضيف المكافأة؟", "Give this reward?")}">${Kit.button({ type: "submit", icon: "check", size: "sm", label: L(lang, "وافق", "Approve") })}</form>
    <form method="post" action="/app/owner/referrals/${w.id}/decline" data-confirm="${L(lang, "ترفض المكافأة؟", "Decline this reward?")}">${Kit.button({ type: "submit", variant: "quiet", size: "sm", label: L(lang, "ارفض", "Decline") })}</form></span></li>`)}</ul>` : ""}
  ${r.referrals.length
    ? html`<div class="ui-table-wrap"><table class="ui-table"><tbody>${r.referrals.map(
        (x) => html`<tr data-referral-row="${x.id}"><td class="primary">${x.name}</td><td data-label="${L(lang, "دعتها", "Invited by")}">${L(lang, "←", "→")} ${x.referrer_name}${x.referrer_year > 1 ? html` <span class="ui-chip" data-referral-repeat>${L(lang, `${x.referrer_year} في سنة`, `${x.referrer_year} in a year`)}</span>` : ""}</td><td data-label="${L(lang, "الحالة", "Status")}">${x.referral_rewarded_at ? html`${L(lang, "أول دفعة وصلت", "First payment received")} <span dir="ltr">${day(x.referral_rewarded_at)}</span>` : L(lang, "مستنية أول دفعة", "Waiting for its first payment")}</td></tr>`
      )}</tbody></table></div>`
    : html`<p class="muted">${L(lang, "مفيش دعوات لسه.", "No referrals yet.")}</p>`}
  ${r.linkable.length
    ? html`<form method="post" action="/app/owner/referrals" class="row">
    <label>${L(lang, "الشركة", "Agency")} <select name="agency">${r.linkable.map((a) => html`<option value="${a.id}">${a.name}</option>`)}</select></label>
    <label>${L(lang, "كود الشركة اللي دعتها", "Inviting agency's code")} <input name="code" required maxlength="12" dir="ltr"></label>
    ${Kit.button({ type: "submit", variant: "quiet", label: L(lang, "اربط", "Link") })}
  </form>`
    : ""}
  <p class="muted">${L(lang, "الشركة اللي اتدعت وتدفع أول باقة تاخد شهر زيادة، واللي دعتها تاخد شهر (على باقتها لو بتدفع، أو رصيد لأول دفعة جاية).", "An invited agency gets an extra month on its first plan payment, and its inviter gets one (on its paid plan, or as a credit for its next payment).")}</p>
</section>`;
}

const STUCK = {
  nothing_added: ["مضافش وحدة ولا ليد", "no unit or lead yet"],
  no_telegram: ["مربطش تيليجرام", "Telegram not linked"],
  quiet: ["مختفي من 7 أيام+", "quiet 7+ days"]
};

/** Onboarding: brokers who joined 2+ days ago and are stuck, with a WhatsApp link to reach them. */
function stuckSection(pg, lang) {
  const day = (t) => (t ? new Date(t).toLocaleDateString("en-CA", { timeZone: "Africa/Cairo" }) : "—");
  return html`<section class="ui-card" id="stuck">
  <h2>${L(lang, `بروكرز محتاجين مساعدة (${pg.total})`, `Brokers who need a hand (${pg.total})`)}</h2>
  ${pg.rows.length
    ? html`<div class="ui-table-wrap"><table class="ui-table">
  <thead><tr><th scope="col">${L(lang, "البروكر", "Broker")}</th><th scope="col">${L(lang, "الشركة", "Agency")}</th><th scope="col">${L(lang, "انضم", "Joined")}</th><th scope="col">${L(lang, "آخر نشاط", "Last active")}</th><th scope="col">${L(lang, "واقف عند", "Stuck at")}</th><th scope="col"></th></tr></thead>
  <tbody>${pg.rows.map(
    (b) => html`<tr data-stuck="${b.id}"><td class="primary">${b.name} <span class="muted">(${b.role})</span></td><td data-label="${L(lang, "الشركة", "Agency")}">${b.agency_name}</td><td dir="ltr" data-label="${L(lang, "انضم", "Joined")}">${day(b.created_at)}</td><td dir="ltr" data-label="${L(lang, "آخر نشاط", "Last active")}">${day(b.last_active_at)}</td>
    <td data-label="${L(lang, "واقف عند", "Stuck at")}"><span class="ui-dot warn">${b.reasons.map((r) => (STUCK[r] || [r, r])[lang === "en" ? 1 : 0]).join(" · ")}</span></td>
    <td class="acts">${Kit.button({ href: `https://wa.me/${String(b.phone_number).replace(/[^0-9]/g, "")}`, variant: "quiet", icon: "chat", label: L(lang, "كلّمه", "Message"), attrs: { target: "_blank", rel: "noopener" } })}</td></tr>`
  )}</tbody></table></div>${pg.foot}`
    : html`<p class="muted">${L(lang, "مفيش حد واقف دلوقتي.", "Nobody is stuck right now.")}</p>`}
</section>`;
}


/** Agencies asking for more credits: the owner gives them (or another number) or declines. */
function creditRequestsSection(requests, lang) {
  const day = (d) => (d ? new Date(d).toLocaleDateString("en-CA", { timeZone: "Africa/Cairo" }) : "—");
  return html`<section class="ui-card stack" id="credit-requests" data-credit-requests>
  <h2>${L(lang, "طلبات زيادة الرصيد", "Credit requests")}</h2>
  ${requests.length
    ? html`<div class="ui-table-wrap"><table class="ui-table"><thead><tr><th scope="col">${L(lang, "الشركة", "Agency")}</th><th scope="col">${L(lang, "المدير", "Manager")}</th><th scope="col">${L(lang, "الطلب", "Asked")}</th><th scope="col"></th></tr></thead>
  <tbody>${requests.map(
    (r) => html`<tr data-credit-request="${r.id}"><td class="primary">${r.agency_name}</td><td data-label="${L(lang, "المدير", "Manager")}">${r.broker_name || "—"}</td><td data-label="${L(lang, "الطلب", "Asked")}">${r.credits}${r.note ? html` <span class="muted">${r.note}</span>` : ""} <span class="muted" dir="ltr">${day(r.created_at)}</span></td>
    <td class="acts"><form method="post" action="/app/owner/credit-requests/${r.id}" data-confirm="${L(lang, "تنفّذ القرار على طلب الرصيد؟", "Apply this credit decision?")}" class="row"><input name="credits" type="number" min="1" value="${r.credits}" size="6" aria-label="${L(lang, "الرصيد", "Credits")}">
      ${Kit.button({ type: "submit", name: "decision", value: "approve", label: L(lang, "وافق", "Approve") })}
      ${Kit.button({ type: "submit", variant: "quiet", name: "decision", value: "decline", label: L(lang, "ارفض", "Decline") })}</form></td></tr>`
  )}</tbody></table></div>`
    : html`<p class="muted">${L(lang, "مفيش طلبات.", "No requests.")}</p>`}
</section>`;
}

/** Owner: plans, bundles, credits per action, rates, margins and per-agency grants (all stored in the database). */
function creditsSection(o, lang) {
  const pct = (m) => (m === null || m === undefined ? "—" : `${Math.round(m)}%`);
  const num = (name, v, extra = "") => html`<input name="${name}" type="number" min="0" value="${v}" size="6"${extra ? html` ${extra}` : ""}>`;
  const priceInputs = (prefix, prices = {}, planId = "") => html`<div class="plan-period-prices" dir="ltr"${planId ? html` data-plan-prices="${planId}"` : ""}>${[1, 6, 12].map((m) => html`<label><span>${m}${L(lang, "ش", "m")}</span><input name="${prefix}_price_${m}" type="number" min="1" value="${prices?.[m] ?? ""}" placeholder="—"></label>`)}</div>`;
  return html`<section class="ui-card stack" id="credit-grant">
  <h2>${L(lang, "ادّي شركة رصيد", "Give an agency credits")}</h2>
  <form method="post" action="/app/owner/credit-grant" data-confirm="${L(lang, "تضيف الرصيد للشركة؟", "Add these credits to the agency?")}" class="row" data-credit-grant>
    <label>${L(lang, "الشركة", "Agency")} <select name="agency" required>${o.agencies.map((a) => html`<option value="${a.id}">${a.name}</option>`)}</select></label>
    <label>${L(lang, "رصيد إضافي (للشهر الحالي)", "Extra credits (this month)")} <input name="credits" type="number" min="1" required size="6"></label>
    <label>${L(lang, "ملاحظة", "Note")} <input name="note" maxlength="100"></label>
    ${Kit.button({ type: "submit", label: L(lang, "ادّي رصيد", "Give credits") })}
  </form>
</section>
<form method="post" action="/app/owner/credit-plans" data-confirm="${L(lang, "تحفظ أسعار وحدود الباقات؟", "Save the plan prices and limits?")}" class="ui-card stack" id="credit-plans" data-credit-plans>
  <h2>${L(lang, "الباقات والرصيد", "Plans and credits")}</h2>
  <p class="muted">${L(lang, "كل الأرقام هنا من قاعدة البيانات وبتتطبق على الموقع والبوت فورًا. الهامش = السعر مقابل تكلفة الرصيد كله لو اتستخدم بالكامل.", "Every number here is stored in the database and applies to the site and the bot at once. Margin = price against the cost of the whole pool if fully used.")}</p>
  <div class="ui-table-wrap ui-edit"><table class="ui-table">
  <thead><tr><th scope="col">ID</th><th scope="col">${L(lang, "الاسم (ع)", "Name (ar)")}</th><th scope="col">${L(lang, "الاسم (إنجليزي)", "Name (en)")}</th><th scope="col">${L(lang, "مقاعد", "Seats")}</th><th scope="col">${L(lang, "وحدات", "Units")}</th><th scope="col">${L(lang, "رصيد/شهر", "Credits/month")}</th><th scope="col">${L(lang, "الترتيب", "Order")}</th><th scope="col">${L(lang, "الأسعار (1 / 6 / 12 شهر)", "Prices (1 / 6 / 12 mo)")}</th><th scope="col" class="num">${L(lang, "التكلفة", "Cost")}</th><th scope="col" class="num">${L(lang, "الهامش", "Margin")}</th><th scope="col">${L(lang, "مفعّلة", "On")}</th></tr></thead>
  <tbody>${o.plans.map(
    (p) => html`<tr data-credit-plan="${p.id}"><td dir="ltr" class="primary">${p.id}</td>
    <td data-label="${L(lang, "الاسم (ع)", "Name (ar)")}"><input name="p_${p.id}_name_ar" value="${p.name_ar}" maxlength="40" required></td><td data-label="${L(lang, "الاسم (إنجليزي)", "Name (en)")}"><input name="p_${p.id}_name_en" value="${p.name_en}" maxlength="40" required></td>
    <td data-label="${L(lang, "مقاعد", "Seats")}">${num(`p_${p.id}_seats`, p.seats)}</td><td data-label="${L(lang, "وحدات", "Units")}">${num(`p_${p.id}_units`, p.units)}</td><td data-label="${L(lang, "رصيد/شهر", "Credits/month")}">${num(`p_${p.id}_credits`, p.credits)}</td>
    <td data-label="${L(lang, "الترتيب", "Order")}">${p.id === "free" || Plans.isTrialPlan(p.id) ? "—" : num(`p_${p.id}_sort`, p.sort)}</td>
    <td class="wide" data-label="${L(lang, "الأسعار (1 / 6 / 12 شهر)", "Prices (1 / 6 / 12 mo)")}">${p.id === "free" || Plans.isTrialPlan(p.id) ? "—" : priceInputs(`p_${p.id}`, p.prices, p.id)}</td>
    <td class="num" data-label="${L(lang, "التكلفة", "Cost")}">${p.cost_egp}</td><td class="num" data-label="${L(lang, "الهامش", "Margin")}">${p.price_egp ? pct(p.margin) : "—"}</td>
    <td data-label="${L(lang, "مفعّلة", "On")}">${p.id === "free" ? icon("check", 14) : Plans.isTrialPlan(p.id) ? "—" : html`<input type="checkbox" name="p_${p.id}_active" value="on"${p.active ? html` checked` : ""}>`}</td></tr>`
  )}</tbody></table></div>
  <details><summary>${icon("plus", 16)} ${L(lang, "باقة جديدة", "Add a plan")}</summary><div class="row">
    <label>ID <input name="new_id" maxlength="20" pattern="[a-z0-9_]+" placeholder="team"></label>
    <label>${L(lang, "الاسم (ع)", "Name (ar)")} <input name="new_name_ar" maxlength="40"></label>
    <label>${L(lang, "الاسم (إنجليزي)", "Name (en)")} <input name="new_name_en" maxlength="40"></label>
    <label>${L(lang, "مقاعد", "Seats")} <input name="new_seats" type="number" min="1" size="4"></label>
    <label>${L(lang, "وحدات", "Units")} <input name="new_units" type="number" min="1" size="6"></label>
    <label>${L(lang, "رصيد/شهر", "Credits/month")} <input name="new_credits" type="number" min="0" size="6"></label>
    <label>${L(lang, "الترتيب (اختياري)", "Order (optional)")} <input name="new_sort" type="number" min="0" size="4"></label>
    <div><span>${L(lang, "الأسعار (ج.م)", "Prices (EGP)")}</span>${priceInputs("new", {})}</div>
  </div></details>
  <p class="muted">${L(lang, "سيب المدة فاضية لو مش متاحة للشراء. الباقة من غير أسعار مش بتتباع.", "Leave a period empty if it is not sold; a plan with no prices cannot be bought.")}</p>
  <p class="muted">${L(lang, "الترتيب: الرقم الأكبر باقة أعلى، والترقية بتبقى لباقة أعلى بس. الباقة الجديدة من غير ترتيب بتتحط حسب سعرها. الباقة المقفولة مش بتتباع، بس الشركات اللي عليها بتفضل عليها وتقدر تجددها.", "Order: a bigger number is a higher plan, and upgrades only go up. A new plan with no order is placed by its price. A plan that is off is not sold, but the agencies on it keep it and can renew it.")}</p>
  ${Kit.button({ type: "submit", label: L(lang, "احفظ الباقات", "Save plans") })}
</form>
<form method="post" action="/app/owner/grace-ai" data-confirm="${L(lang, "تغيّر رصيد فترة السماح؟", "Change the grace credits?")}" class="ui-card stack" id="grace-ai" data-grace-ai>
  <h2>${L(lang, "رصيد الذكاء الاصطناعي في فترة السماح (باقات 6 و12 شهر)", "AI credits in the grace period (6 and 12 month plans)")}</h2>
  <p class="muted">${L(lang, "من غير تجديد شهري. الرصيد = الأكبر بين المتبقي من آخر شهر مدفوع ونسبة من رصيد شهر واحد (مش الاتنين مع بعض). الباقات الشهرية: المتبقي بس.", "No monthly refill. Credits = the greater of what is left of the last paid month and this share of one month's pool (not both). Monthly plans get only what is left.")}</p>
  <label>${L(lang, "النسبة %", "Share %")} <input name="grace_ai_pct" type="number" min="0" max="100" value="${o.graceAiPct}" size="4" required></label>
  ${Kit.button({ type: "submit", label: L(lang, "احفظ", "Save") })}
</form>
<form method="post" action="/app/owner/credit-bundles" data-confirm="${L(lang, "تحفظ أسعار الحزم؟", "Save the bundle prices?")}" class="ui-card stack" id="credit-bundles" data-credit-bundles>
  <h2>${L(lang, "حزم الرصيد الإضافي", "Extra credit bundles")}</h2>
  <p class="muted">${L(lang, "الحزمة صالحة ٣٠ يوم من تاريخ التأكيد، وبتتحول للشهر اللي بعده.", "A bundle is valid for 30 days from confirmation and carries into the next month.")}</p>
  <div class="ui-table-wrap ui-edit"><table class="ui-table">
  <thead><tr><th scope="col">ID</th><th scope="col">${L(lang, "الاسم (ع)", "Name (ar)")}</th><th scope="col">${L(lang, "الاسم (إنجليزي)", "Name (en)")}</th><th scope="col">${L(lang, "السعر", "Price")}</th><th scope="col">${L(lang, "رصيد", "Credits")}</th><th scope="col">${L(lang, "التكلفة", "Cost")}</th><th scope="col">${L(lang, "الهامش", "Margin")}</th><th scope="col">${L(lang, "مفعّلة", "On")}</th></tr></thead>
  <tbody>${o.bundles.map(
    (b) => html`<tr data-credit-bundle="${b.id}"><td dir="ltr" class="primary">${b.id}</td>
    <td data-label="${L(lang, "الاسم (ع)", "Name (ar)")}"><input name="b_${b.id}_name_ar" value="${b.name_ar}" maxlength="40" required></td><td data-label="${L(lang, "الاسم (إنجليزي)", "Name (en)")}"><input name="b_${b.id}_name_en" value="${b.name_en}" maxlength="40" required></td>
    <td data-label="${L(lang, "السعر", "Price")}">${num(`b_${b.id}_price`, b.price_egp)}</td><td data-label="${L(lang, "رصيد", "Credits")}">${num(`b_${b.id}_credits`, b.credits)}</td><td data-label="${L(lang, "التكلفة", "Cost")}">${b.cost_egp}</td><td data-label="${L(lang, "الهامش", "Margin")}">${pct(b.margin)}</td>
    <td data-label="${L(lang, "مفعّلة", "On")}"><input type="checkbox" name="b_${b.id}_active" value="on"${b.active ? html` checked` : ""}></td></tr>`
  )}</tbody></table></div>
  <details><summary>${icon("plus", 16)} ${L(lang, "حزمة جديدة", "Add a bundle")}</summary><div class="row">
    <label>ID <input name="new_bundle_id" maxlength="20" pattern="[a-z0-9_]+" placeholder="b2000"></label>
    <label>${L(lang, "الاسم (ع)", "Name (ar)")} <input name="new_bundle_name_ar" maxlength="40"></label>
    <label>${L(lang, "الاسم (إنجليزي)", "Name (en)")} <input name="new_bundle_name_en" maxlength="40"></label>
    <label>${L(lang, "السعر", "Price")} <input name="new_bundle_price" type="number" min="1" size="6"></label>
    <label>${L(lang, "رصيد", "Credits")} <input name="new_bundle_credits" type="number" min="1" size="6"></label>
  </div></details>
  ${Kit.button({ type: "submit", label: L(lang, "احفظ الحزم", "Save bundles") })}
</form>
<form method="post" action="/app/owner/credit-actions" data-confirm="${L(lang, "تغيّر تكلفة الإجراءات وسعر الدولار؟", "Change credit costs and the dollar rate?")}" class="ui-card stack" id="credit-actions" data-credit-actions>
  <h2>${L(lang, "الرصيد لكل إجراء", "Credits per action")}</h2>
  <div class="row">${o.actions.map((a) => html`<label>${a[lang === "en" ? "label_en" : "label_ar"] || a.action} ${num(`a_${a.action}`, a.credits, `data-action="${a.action}"`)}</label>`)}</div>
  <div class="row">
    <label>${L(lang, "سعر الدولار للتخطيط (ج.م)", "Planning rate (EGP per USD)")} <input name="fx" type="number" min="1" step="0.5" value="${o.fx}" size="6"></label>
    <label>${L(lang, "تكلفة الرصيد الواحد ($)", "Cost per credit ($)")} <input name="cost_usd" type="number" min="0.0001" max="1" step="0.0001" value="${o.costUsd}" size="8"></label>
  </div>
  ${Kit.button({ type: "submit", label: L(lang, "احفظ", "Save") })}
</form>`;
}

/** Owner: the account deletions still to erase (services/accountDeletion.js openRequests), each with its due date and a done button. */
function deletionsSection(list, lang, now = new Date()) {
  const date = (d) => (d ? new Date(d).toLocaleDateString("en-CA", { timeZone: "Africa/Cairo" }) : "—");
  const line = (r) => [r.person, r.agency, r.scope === "agency" ? L(lang, "الشركة كلها", "The whole agency") : L(lang, "حساب شخص واحد", "One person's account")].filter(Boolean).join(" · ");
  const due = (r) => !r.dueAt ? Kit.tag({ text: L(lang, "مستني كود التأكيد: ماتمسحش حاجة", "Waiting for its code: erase nothing") })
    : Kit.tag({ text: L(lang, `آخر ميعاد ${date(r.dueAt)}`, `Due ${date(r.dueAt)}`), tone: new Date(r.dueAt) <= now ? "bad" : "warn" });
  return html`<section class="ui-card list" id="deletions"><h2>${L(lang, "طلبات حذف الحساب", "Account deletions")}</h2>
  <p class="muted">${L(lang, "امسح البيانات وابعت للشخص تأكيد خلال 30 يوم من تأكيد الطلب، وبعدين دوس «اتمسح».", "Erase the data and confirm to the person within 30 days of the confirmed request, then press Done.")}</p>
  ${list.length ? html`<ul class="rows">${list.map((r) => html`<li class="listrow" data-deletion="${r.id}"><span>${line(r)} ${due(r)}</span>
    <form method="post" action="/app/owner/deletions/${r.id}/done" data-confirm="${r.dueAt ? L(lang, "تمسح بيانات الحساب ده نهائياً؟ مفيش رجوع.", "Erase this account's data for good? This cannot be undone.") : L(lang, "تقفل الطلب ده من غير مسح؟", "Close this request without erasing?")}">${Kit.button({ type: "submit", variant: "quiet", size: "sm", label: r.dueAt ? L(lang, "اتمسح", "Done") : L(lang, "اقفل الطلب", "Close") })}</form></li>`)}</ul>` : html`<p class="muted">${L(lang, "مفيش طلبات.", "No requests.")}</p>`}
</section>`;
}

/** Owner: an announcement to every manager, and the owner's own action log. */
function announceSection(pg, lang) {
  const label = { owner_plan: L(lang, "تغيير باقة", "Plan change"), owner_extend: L(lang, "تمديد اشتراك", "Subscription extended"), owner_deletion: L(lang, "طلب حذف اتقفل", "Deletion request closed"), owner_suspend: L(lang, "إيقاف", "Suspend"), owner_resume: L(lang, "رجوع", "Resume"), owner_announcement: L(lang, "إعلان", "Announcement"), owner_founding: L(lang, "شريك مؤسس", "Founding Partner"), owner_price_lock: L(lang, "تثبيت سعر", "Price lock"), owner_prices: L(lang, "تغيير الباقات", "Plans changed"), owner_bundles: L(lang, "تغيير الحزم", "Bundles changed"), owner_extra_seats: L(lang, "مستخدمين إضافيين", "Extra seats"), owner_analytics: L(lang, "تحليلات السوق", "Market analytics"), owner_undo_payment: L(lang, "إلغاء دفعة (غلط)", "Payment undone"), owner_sign_out: L(lang, "خروج من كل الأجهزة", "Signed out everywhere"), owner_phone: L(lang, "تغيير رقم", "Phone changed"), owner_refund: L(lang, "استرداد دفعة", "Payment refunded"), owner_leave_reason: L(lang, "سبب المغادرة", "Leave reason"), owner_test_mark: L(lang, "علامة تجربة", "Test mark"), owner_signup_source: L(lang, "عرفنا منين", "Sign-up source"), owner_problem: L(lang, "حالة مشكلة", "Problem status"), owner_targets: L(lang, "الأهداف", "Targets") };
  return html`<section class="ui-card stack" id="announce"><h2>${L(lang, "إعلان لكل المديرين", "Announcement to every manager")}</h2>
  <form method="post" action="/app/owner/announce" class="stack" data-confirm="${L(lang, "تبعت الإعلان لكل المديرين؟", "Send this to every manager?")}">
    <label>${L(lang, "العنوان", "Title")}<input name="title" required maxlength="120"></label>
    <label>${L(lang, "التفاصيل (اختياري)", "Details (optional)")}<textarea name="body" rows="3" maxlength="600"></textarea></label>
    ${Kit.button({ type: "submit", label: L(lang, "ابعت", "Send") })}
  </form></section>
<section class="ui-card list" id="owner-log"><h2>${L(lang, "سجل تصرفاتك", "Your actions log")}</h2>
  ${pg.rows.length ? html`<ul class="rows">${pg.rows.map((r) => html`<li class="listrow"><span>${label[r.operation_type] || r.operation_type}${r.agency ? ` · ${r.agency}` : ""}${r.metadata?.plan ? ` · ${r.metadata.plan}` : ""}${r.metadata?.title ? ` · ${r.metadata.title}` : ""}${r.metadata?.id ? ` · ${r.metadata.id}` : ""}${r.metadata?.changes ? html` <small class="muted" dir="ltr">${r.metadata.changes.join("; ")}</small>` : ""}</span><b class="muted ui-small" dir="ltr">${new Date(r.created_at).toISOString().slice(0, 16).replace("T", " ")}</b></li>`)}</ul>${pg.foot}` : html`<p class="muted">${L(lang, "مفيش لسه.", "Nothing yet.")}</p>`}
</section>`;
}

/** Demo requests from the landing page (offices of 15+ seats): the owner can start a guided 14-day pilot from each. */
function demosSection(demos, lang) {
  return html`<section class="ui-card" id="demos">
  <h2>${L(lang, "طلبات العرض المباشر (مكاتب ١٥+)", "Demo requests (offices 15+)")}</h2>
  ${(demos || []).length
    ? html`<div class="ui-table-wrap"><table class="ui-table"><tbody>${demos.map(
        (t) => html`<tr data-demo="${t.id}"><td dir="ltr" class="primary">#D${t.id} ${t.name}</td><td data-label="${L(lang, "الشركة", "Agency")}">${t.agency_name || "—"}</td><td dir="ltr" data-label="${L(lang, "التليفون", "Phone")}"><a href="tel:${t.phone_e164}">${t.phone_e164}</a></td><td data-label="${L(lang, "الفريق", "Team")}">${t.team_size ?? "—"}</td><td dir="ltr" data-label="${L(lang, "التاريخ", "Date")}">${new Date(t.created_at).toISOString().slice(0, 10)}</td>
  <td class="acts">${t.pilot_agency_id
          ? html`<a href="/app/owner/agencies/${t.pilot_agency_id}">${L(lang, "تجريبي اتعمل", "Pilot created")}</a>`
          : html`<form method="post" action="/app/owner/demos/${t.id}/pilot" data-confirm="${L(lang, `تعمل تجريبي ${AgencyCreate.PILOT_DAYS} يوم لـ ${t.agency_name || t.name}؟`, `Create a ${AgencyCreate.PILOT_DAYS}-day pilot for ${t.agency_name || t.name}?`)}">${Kit.button({ type: "submit", variant: "quiet", label: L(lang, `تجريبي ${AgencyCreate.PILOT_DAYS} يوم`, `${AgencyCreate.PILOT_DAYS}-day pilot`) })}</form>`}</td></tr>`
      )}</tbody></table></div>`
    : html`<p class="muted">${L(lang, "مفيش لسه.", "None yet.")}</p>`}
</section>`;
}

function legacyTrialsSection(trials, lang) {
  return html`<section class="ui-card" id="trials">
  <h2>${L(lang, "طلبات التجربة (القديمة)", "Trial requests (legacy form)")}</h2>
  ${trials.length
    ? html`<div class="ui-table-wrap"><table class="ui-table"><tbody>${trials.map(
        (t) => html`<tr data-trial="${t.id}"><td dir="ltr" class="primary">#T${t.id} ${t.name}</td><td data-label="${L(lang, "الشركة", "Agency")}">${t.agency_name || "—"}</td><td dir="ltr" data-label="${L(lang, "التليفون", "Phone")}"><a href="tel:${t.phone_e164}">${t.phone_e164}</a></td><td data-label="${L(lang, "الفريق", "Team")}">${t.team_size ?? "—"}</td><td dir="ltr" data-label="${L(lang, "التاريخ", "Date")}">${new Date(t.created_at).toISOString().slice(0, 10)}</td></tr>`
      )}</tbody></table></div>`
    : html`<p class="muted">${L(lang, "مفيش لسه.", "None yet.")}</p>`}
</section>`;
}

/** The server's timed jobs; `late` = the ones that failed or missed their time (services/ownerOverview.js overdueJobs). */
function jobsSection(jobs, late, lang) {
  const need = new Set(late.map((j) => j.name));
  const state = (j) => (j.last_status === "failed" ? ["bad", L(lang, "فشلت", "Failed")] : need.has(j.name) ? ["warn", L(lang, "متأخرة", "Late")] : j.last_status === "running" ? ["info", L(lang, "شغالة", "Running")] : ["ok", L(lang, "في وقتها", "On time")]);
  const rows = [...jobs].sort((a, b) => Number(need.has(b.name)) - Number(need.has(a.name)));
  return html`<section class="ui-card" id="jobs">
  <h2>${L(lang, "المهام الخلفية", "Background jobs")}</h2>
  <p><span class="ui-dot ${late.length ? "bad" : "ok"}">${late.length ? L(lang, `محتاجة تبص عليها: ${late.length}`, `Need a look: ${late.length}`) : L(lang, "كل المهام في وقتها", "All jobs on time")}</span></p>
  <details${late.length ? html` open` : ""}><summary>${L(lang, "الجدول", "Table")}</summary>
  <div class="ui-table-wrap"><table class="ui-table"><tbody>${rows.map(
    (j) => html`<tr data-job="${j.name}"><td dir="ltr" class="primary">${j.name}</td><td data-label="${L(lang, "الحالة", "Status")}"><span class="ui-dot ${state(j)[0]}">${state(j)[1]}</span></td><td dir="ltr" data-label="${L(lang, "آخر مرة", "Last run")}">${j.last_finished_at ? new Date(j.last_finished_at).toISOString().slice(0, 16).replace("T", " ") : "—"}</td></tr>`
  )}</tbody></table></div></details>
</section>`;
}

/** How notifications are going out (Telegram, website push, app push). Counts and error codes only. */
function deliverySection(dv, lang) {
  if (!dv) return "";
  const channelName = { telegram: "Telegram", webpush: L(lang, "push الموقع", "Website push"), apppush: L(lang, "push التطبيق", "App push"), inbox: L(lang, "الصندوق فقط", "Inbox only") };
  const kindName = { daily_brief: L(lang, "ملخص الصبح", "Morning brief"), daily_digest: L(lang, "ملخص المسا", "Evening digest") };
  const bad = dv.stuck > 0 || dv.days.some((x, i) => i === 0 && x.failed > 0);
  return html`<section class="ui-card" id="delivery">
  <h2>${L(lang, "وصول الإشعارات (7 أيام)", "Notification delivery (7 days)")}${bad ? html` ${Kit.tag({ text: L(lang, "فيه مشكلة", "Problem"), tone: "bad", data: { "delivery-bad": true } })}` : ""}</h2>
  <p class="muted">${L(lang, "بتحاول تاني لوحدها", "Retrying now")}: <b data-delivery-retrying>${dv.retrying}</b> · ${L(lang, "عالقة", "Stuck")}: <b data-delivery-stuck>${dv.stuck}</b></p>
  ${OwnerCharts.deliveryFailures(dv.days, lang)}
  ${dv.daily.length
    ? html`<div class="ui-table-wrap"><table class="ui-table"><thead><tr><th scope="col">${L(lang, "النهارده", "Today")}</th><th scope="col">${L(lang, "اتبعتت", "Sent")}</th><th scope="col">${L(lang, "فشلت", "Failed")}</th><th scope="col">${L(lang, "اتخطت", "Skipped")}</th><th scope="col">${L(lang, "مستنية", "Waiting")}</th></tr></thead>
  <tbody>${dv.daily.map((r) => html`<tr data-delivery-kind="${r.kind}"><td class="primary">${kindName[r.kind] || r.kind}</td><td class="num" data-label="${L(lang, "اتبعتت", "Sent")}">${r.sent}</td><td class="num" data-label="${L(lang, "فشلت", "Failed")}">${r.failed}</td><td class="num" data-label="${L(lang, "اتخطت", "Skipped")}">${r.skipped}</td><td class="num" data-label="${L(lang, "مستنية", "Waiting")}">${r.waiting}</td></tr>`)}</tbody></table></div>`
    : html`<p class="muted">${L(lang, "لسه ملخص النهارده ما اتبعتش.", "Today's brief and digest have not gone out yet.")}</p>`}
  ${dv.days.length
    ? html`<details><summary>${L(lang, "الجدول", "Table")}</summary><div class="ui-table-wrap"><table class="ui-table"><thead><tr><th scope="col">${L(lang, "اليوم", "Day")}</th><th scope="col">${L(lang, "اتبعتت", "Sent")}</th><th scope="col">${L(lang, "نجحت بعد إعادة", "Sent after retry")}</th><th scope="col">${L(lang, "فشلت", "Failed")}</th><th scope="col">${L(lang, "اتخطت", "Skipped")}</th></tr></thead>
  <tbody>${dv.days.map((r) => html`<tr data-delivery-day="${r.day}"><td dir="ltr" class="primary">${r.day}</td><td class="num" data-label="${L(lang, "اتبعتت", "Sent")}">${r.sent}</td><td class="num" data-label="${L(lang, "نجحت بعد إعادة", "Sent after retry")}">${r.retried_ok}</td><td class="num" data-label="${L(lang, "فشلت", "Failed")}">${r.failed ? html`<b>${r.failed}</b>` : 0}</td><td class="num" data-label="${L(lang, "اتخطت", "Skipped")}">${r.skipped}</td></tr>`)}</tbody></table></div></details>`
    : html`<p class="muted">${L(lang, "مفيش إشعارات في آخر 7 أيام.","No notifications in the last 7 days.")}</p>`}
  ${dv.channels.length ? html`<p class="muted">${L(lang, "آخر 24 ساعة حسب القناة", "Last 24 hours by channel")}: ${dv.channels.map((c) => `${channelName[c.channel] || c.channel} ${c.n}`).join(" · ")}</p>` : ""}
  ${dv.failures.length
    ? html`<details><summary>${L(lang, "آخر الإشعارات اللي فشلت", "Latest failed sends")}</summary>
  <div class="ui-table-wrap"><table class="ui-table"><tbody>${dv.failures.map((f) => html`<tr><td dir="ltr" class="primary">${new Date(f.created_at).toISOString().slice(0, 16).replace("T", " ")}</td><td dir="ltr" data-label="${L(lang, "النوع", "Kind")}">${f.kind}</td><td dir="ltr" data-label="${L(lang, "الخطأ", "Error")}">${f.error}</td><td class="num" data-label="${L(lang, "محاولات", "Attempts")}">×${f.attempts}</td></tr>`)}</tbody></table></div></details>`
    : ""}
</section>`;
}

module.exports = {
  serviceSection, newAgencySection, forwardingSection, appFixesSection, photoSortSection, whatsappAuthSection, storePricingSection, signupSettingsSection, signupSections, paymentSettingsSection,
  readingSection, intakeBanner, intakeSection, referralsSection, stuckSection, creditRequestsSection, creditsSection, announceSection, demosSection,
  deletionsSection, legacyTrialsSection, jobsSection, deliverySection
};
