// web/routes/settings.js — A broker's settings: language, channel per notification kind, quiet hours, web push
"use strict";

const Kit = require("../views/kit");

const Notifications = require("../../lib/notifications");
const WebPush = require("../../lib/channels/webpush");
const { getConfig } = require("../../config");
const MySettings = require("../../lib/mySettings");
const { html } = require("../html");
const { icon } = require("../icons");
const { sectionTabBar, shortcutList } = require("../views/ui");
const { switchField } = require("../views/switches");
const { fxForm, capsForm } = require("../views/agencySettings");
const Passkeys = require("../../services/passkeys");
const { passkeySection } = require("./passkeys");
const { isManager, isDataEntry, isCrmOwner, isAgencyOwner } = require("../../lib/authz");
const { supportUrl } = require("../../services/onboarding");
const AgencyLogo = require("../../services/agencyLogo");
const Storage = require("../../lib/supabase");
const Avatar = require("../../services/avatar");
const Session = require("../session");
const OwnerAlerts = require("../../lib/ownerAlerts");
const { uploads } = require("../uploads");

// C7: the agency logo on client pages and PDFs (managers upload it here).
const uploadLogo = uploads([{ name: "logo", maxCount: 1, accept: /^image\/(png|jpeg|webp)$/ }], { maxMb: 2 });
Session.allowMultipart(/^\/settings\/logo$/);
const uploadAvatar = uploads([{ name: "photo", maxCount: 1, accept: /^image\/(png|jpeg|webp)$/ }], { maxMb: 2 });
Session.allowMultipart(/^\/settings\/avatar$/);

const { L } = require("../../lib/copy");
const Segments = require("../../domain/segments");
const langOf = (req) => (req.session.broker.preferred_lang === "en" ? "en" : "ar");
const canWs = (ws, feature) => !ws || Segments.allows(ws, feature);
const isSoloWs = (ws) => ws?.mode === "solo";
const SOURCE_LABEL = {
  pilot: ["تجريبي للشركاء", "Pilot"],
  paid: ["شغّال", "Active"],
  trial: ["فترة تجربة", "Trial"],
  free: ["مجانية", "Free"],
  grace: ["فترة سماح", "Grace period"],
  readonly: ["للقراءة بس", "Read-only"],
  blocked: ["متوقفة", "Stopped"]
};
const cairoDay = (d) => (d ? new Date(d).toLocaleDateString("en-CA", { timeZone: "Africa/Cairo" }) : null);
function daysUntilCairo(d) {
  if (!d) return null;
  const nowDay = new Date(`${cairoDay(new Date())}T00:00:00Z`);
  const endDay = new Date(`${cairoDay(d)}T00:00:00Z`);
  return Math.max(0, Math.round((endDay - nowDay) / 86400000));
}
function planMeter(label, used, limit, lang, { remainingText = null } = {}) {
  const unlimited = limit >= 1000000;
  const pct = !unlimited && limit > 0 ? Math.min(100, Math.round((used / limit) * 100)) : 0;
  const right = unlimited ? `${used.toLocaleString("en-US")} / ${L(lang, "بلا حد", "Unlimited")}` : `${used.toLocaleString("en-US")} / ${limit.toLocaleString("en-US")}`;
  return html`<div class="stack">
    <div class="ui-row ui-row-between"><strong>${label}</strong><span class="muted ui-note" dir="ltr">${right}</span></div>
    ${unlimited ? "" : html`<progress aria-label="${label}" max="100" value="${pct}">${pct}%</progress>`}
    ${remainingText ? html`<p class="muted ui-note">${remainingText}</p>` : ""}
  </div>`;
}
const HOURS = Array.from({ length: 24 }, (_, h) => h);
const hh = (h) => `${String(h).padStart(2, "0")}:00`;

/** My profile photo: upload (re-encoded and stored in Supabase Storage, never on disk) or remove. */
function avatarCard(lang, url, notice) {
  const msg = { saved: ["الصورة اتحفظت.", "Photo saved."], removed: ["الصورة اتشالت.", "Photo removed."], bad: ["الصورة مش مفهومة. حمّل PNG أو JPG أو WebP أقل من 2 ميجا.", "Unreadable image. Upload a PNG, JPG or WebP under 2 MB."], failed: ["الصورة ماتحفظتش؛ جرّب تاني.", "The photo was not saved; try again."] }[notice];
  return html`<section class="ui-card stack" id="profile-photo" data-profile-photo>
  <h2>${L(lang, "صورتي", "My photo")}</h2>
  <p class="muted">${L(lang, "بتظهر جنب اسمك في الفريق وعلى لينكات الوحدات وعروض الدفع اللي بتبعتها لليدز.", "Shown next to your name in the team and on the unit links and payment offers you send to leads.")}</p>
  ${msg ? Kit.notice({ tone: "auto", text: L(lang, ...msg), data: { "avatar-notice": notice } }) : ""}
  <div class="avatar-form">${url ? html`<img src="${url}" alt="" data-avatar-img>` : html`<span class="avatar-empty" data-avatar-none role="img" aria-label="${L(lang, "لسه مفيش صورة.", "No photo yet.")}">${require("../icons").icon("photos", 24)}</span>`}
  <form method="post" action="/app/settings/avatar" enctype="multipart/form-data" class="ui-row avatar-upload">
    <input type="file" name="photo" accept="image/png,image/jpeg,image/webp" aria-label="${L(lang, "صورتي", "My photo")}" required>
    ${Kit.button({ type: "submit", variant: "quiet", label: L(lang, "ارفع الصورة", "Upload photo") })}
  </form></div>
  ${url ? html`<form method="post" action="/app/settings/avatar/remove">${Kit.button({ type: "submit", variant: "quiet", danger: true, size: "sm", label: L(lang, "شيل الصورة", "Remove photo") })}</form>` : ""}
</section>`;
}

async function loadBroker(pool, broker) {
  const { rows } = await pool.query("SELECT notify_prefs, telegram_chat_id, quiet_line, email FROM brokers WHERE id = $1 AND agency_id = $2", [broker.id, broker.agency_id]);
  return { ...broker, notify_prefs: rows[0]?.notify_prefs || {}, telegram_chat_id: rows[0]?.telegram_chat_id || null, quiet_line: rows[0]?.quiet_line !== false, email: rows[0]?.email || "" };
}

/** Optional billing/recovery email card (solo accounts, managers, and agency owners). */
function emailCard(lang, email, notice) {
  return html`<section class="ui-card stack" id="profile-email" data-profile-email>
  <h2>${L(lang, "الإيميل", "Email")}</h2>
  <p class="muted">${L(lang, "اختياري — لتنبيهات الباقة واسترجاع الحساب.", "Optional — for billing notices and account recovery.")}</p>
  ${notice === "saved" ? Kit.notice({ tone: "ok", text: L(lang, "الإيميل اتحفظ.", "Email saved.") }) : ""}
  ${notice === "bad" ? Kit.notice({ tone: "bad", text: L(lang, "اكتب إيميل صحيح أو سيبه فاضي.", "Enter a valid email or leave it empty.") }) : ""}
  <form method="post" action="/app/settings/email" class="ui-row">
    <input type="email" name="email" maxlength="120" dir="ltr" placeholder="name@example.com" value="${email || ""}" aria-label="${L(lang, "الإيميل", "Email")}">
    ${Kit.button({ type: "submit", variant: "quiet", label: L(lang, "احفظ", "Save") })}
  </form>
</section>`;
}

/** Managers: the agency's logo (shown on client pages and payment-schedule PDFs). */
function brandSection(lang, agency, notice) {
  return html`<section class="ui-card stack" id="brand">
  <h2>${L(lang, "لوجو الشركة", "Agency logo")}</h2>
  ${notice || ""}
  <p class="muted">${L(lang, "بيظهر لليدز على صفحات الوحدات وجداول الدفع PDF مع اسم الشركة ورقم البروكر.", "Clients see it on unit pages and payment-schedule PDFs, with the agency's name and the broker's number.")}</p>
  ${agency.logo_url ? html`<img class="logo" src="${Storage.photoUrl(agency.logo_url)}" alt="" data-agency-logo>` : html`<p class="muted" data-agency-logo="none">${L(lang, "لسه مفيش لوجو.", "No logo yet.")}</p>`}
  <form method="post" action="/app/settings/logo" enctype="multipart/form-data" class="row">
    <input type="file" name="logo" accept="image/png,image/jpeg,image/webp" aria-label="${L(lang, "لوجو الشركة", "Agency logo")}" required>
    ${Kit.button({ type: "submit", variant: "quiet", label: L(lang, "رفع اللوجو", "Upload logo") })}
  </form>
  ${agency.logo_url ? html`<form method="post" action="/app/settings/logo/remove" data-confirm="${L(lang, `تشيل لوجو الشركة؟ مش هينفع ترجع.`, `Remove the agency logo? This can't be undone.`)}">${Kit.button({ type: "submit", variant: "quiet", danger: true, size: "sm", label: L(lang, "شيل اللوجو", "Remove the logo") })}</form>` : ""}
</section>`;
}

/** Where a notification can go: the website and the app, both by default (Telegram is not a notification channel). */
const CHANNEL_OPTIONS = (lang) => [
  ["both", L(lang, "التطبيق والموقع", "App and website")],
  ["app", L(lang, "التطبيق بس", "App only")],
  ["web", L(lang, "الموقع بس", "Website only")]
];

/** One notification's row: on/off, channel and frequency. A setting the owner or a manager locked is shown and not editable. */
function notifyRow(k, policy, broker, lang) {
  const Policy = require("../../lib/notificationPolicy");
  const eff = Policy.resolve(policy, Notifications.ownChoiceOf(broker, k), k);
  const urgent = Policy.isUrgent(k);
  const by = eff.locked === "owner" ? L(lang, "المالك", "the owner") : L(lang, "المدير", "your manager");
  const shownChannel = eff.channel || Notifications.prefsOf(broker).channels[k];
  const lockNote = eff.locked ? html` <span class="muted ui-small" data-locked-by="${eff.locked}">${icon("lock", 16)} ${L(lang, `اتقفلت من ${by}`, `set by ${by}`)}</span>` : "";
  const fixed = (f) => eff.lockedFields.includes(f);
  const chOpts = CHANNEL_OPTIONS(lang);
  const chFixed = fixed("channel");
  const name = Notifications.KIND_LABELS[k][lang === "en" ? 1 : 0];
  return html`<div class="notify-row" data-notify="${k}">
  ${urgent
    ? html`<div class="notify-head"><b>${name}</b>${lockNote}<span class="muted ui-small">${L(lang, "دايماً شغّال وفوري", "Always on and immediate")}</span></div>`
    : html`<div data-settings-autosave>${switchField({ name: `on_${k}`, value: "1", send0: true, on: eff.enabled, lang, disabled: fixed("on"), label: html`${name}${lockNote}` })}</div>`}
  <div class="notify-opts">
  <label>${L(lang, "القناة", "Channel")} <select name="ch_${k}" data-kind="${k}"${chFixed ? html` data-fixed` : ""}${chFixed || !eff.enabled ? html` disabled` : ""}${!chFixed ? html` data-settings-preference` : ""}>${chOpts.map(([v, text]) => html`<option value="${v}"${shownChannel === v ? html` selected` : ""}>${text}</option>`)}</select></label>
  ${urgent ? "" : html`<label>${L(lang, "التكرار", "How often")} <select name="fq_${k}" data-kind="${k}"${fixed("frequency") ? html` data-fixed` : ""}${fixed("frequency") || !eff.enabled ? html` disabled` : ""}${!fixed("frequency") ? html` data-settings-preference` : ""}>${[["immediate", L(lang, "فوري", "Immediately")], ["hourly", L(lang, "كل ساعة (ملخص)", "Hourly (summary)")], ["daily", L(lang, "يومياً ٩ الصبح (ملخص)", "Daily at 9 (summary)")]].map(([v, text]) => html`<option value="${v}"${eff.frequency === v ? html` selected` : ""}>${text}</option>`)}</select></label>`}
  </div>
</div>`;
}

/** The CRM owner: which of the app's own alerts reach them (lib/ownerAlerts.js). One switch per category with its severity. */
function ownerAlertsCard(lang, settings, { signupOpen = false } = {}) {
  const en = lang === "en" ? 1 : 0;
  const allOff = OwnerAlerts.CATEGORIES.every((c) => settings.off.includes(c.id));
  const minOpts = [
    ["low", L(lang, "كل التنبيهات", "Everything")],
    ["medium", L(lang, "المتوسطة والعالية", "Medium and up")],
    ["high", L(lang, "العالية بس", "High only")]
  ];
  return html`<form method="post" action="/app/settings/owner-alerts" class="ui-card stack" id="owner-alerts" data-owner-alerts>
  <h2>${L(lang, "تنبيهات ليا", "Alerts to me")}</h2>
  <p class="muted">${L(lang, "اختار التنبيهات اللي توصلك عن التطبيق نفسه (إشعارات الموقع والتطبيق).", "Choose which alerts about the app itself reach you (website and app notifications).")}</p>
  ${allOff ? Kit.notice({ tone: "bad", text: L(lang, "كل التنبيهات مقفولة. مش هيوصلك أي حاجة، حتى لو التطبيق وقع.", "Every alert is off. You will hear nothing, even if the app breaks."), data: { "owner-alerts-warning": "" } }) : ""}
  <label>${L(lang, "ابعتلي", "Send me")} <select name="minSeverity">${minOpts.map(([v, text]) => html`<option value="${v}"${settings.minSeverity === v ? html` selected` : ""}>${text}</option>`)}</select></label>
  ${OwnerAlerts.CATEGORIES.map((c) => switchField({ name: `on_${c.id}`, value: "1", send0: true, on: !settings.off.includes(c.id), lang, id: `oa-${c.id}`, label: html`${c[lang === "en" ? "en" : "ar"]} <span class="sev sev-${c.severity}">${OwnerAlerts.SEVERITY_LABELS[c.severity][en]}</span>` }))}
  <h3>${L(lang, "التسجيل", "Sign-ups")}</h3>
  <p class="muted">${signupOpen ? L(lang, "التجربة المجانية مفتوحة.", "Free trial sign-up is open.") : L(lang, "التجربة المجانية مقفولة.", "Free trial sign-up is closed.")} </p>
  <div class="ui-row">${Kit.button({ href: "/app/owner#signups", variant: "quiet", size: "sm", label: L(lang, "غيّر التسجيل", "Change sign-ups") })}</div>
  ${Kit.button({ type: "submit", label: L(lang, "حفظ", "Save") })}
</form>`;
}

/** Language and theme in one card: the site's language, the language for shared unit pages, and light/dark (web/static/app.js remembers the theme). */
function languageCard(lang, { shareLang, shareSaved }) {
  const opts = (v) => html`<option value="ar"${v !== "en" ? html` selected` : ""}>العربية</option><option value="en"${v === "en" ? html` selected` : ""}>English</option>`;
  return html`<section class="ui-card stack" id="appearance">
  <h2>${L(lang, "اللغة والشكل", "Language and theme")}</h2>
  <div class="ui-fields">
    <form class="ui-form stack" method="post" action="/app/settings/site-language" data-settings-language>
      <label>${L(lang, "لغة الموقع والتنبيهات", "Website and alerts language")} <select name="lang">${opts(lang)}</select></label>
      ${Kit.button({ type: "submit", size: "sm", label: L(lang, "حفظ", "Save") })}
    </form>
    ${shareLang === null ? "" : html`<form class="ui-form stack" id="client-language" method="post" action="/app/settings/client-language" data-settings-language>
      <label>${L(lang, "لغة الوحدات اللي بتشاركها", "Language for units you share")} <select name="lang">${opts(shareLang)}</select></label>
      <p class="ui-form-hint">${L(lang, "الليد بيشوف صفحة الوحدة باللغة دي.", "Clients see shared unit pages in this language.")}</p>
      ${Kit.button({ type: "submit", size: "sm", label: L(lang, "حفظ", "Save") })}${shareSaved ? html`<span role="status">${L(lang, "اتحفظت.", "Saved.")}</span>` : ""}
    </form>`}
  </div>
  <div class="stack" role="group" aria-labelledby="theme-label">
    <p class="ui-form-hint" id="theme-label">${L(lang, "الشكل", "Theme")}</p>
    <div class="ui-row" data-theme-row>
      ${Kit.chip({ text: L(lang, "النظام", "Same as device"), attrs: { "data-theme-set": "system" } })}
      ${Kit.chip({ text: L(lang, "فاتح", "Light"), attrs: { "data-theme-set": "light" } })}
      ${Kit.chip({ text: L(lang, "داكن", "Dark"), attrs: { "data-theme-set": "dark" } })}
    </div>
  </div>
</section>`;
}

/**
 * The Agency section (the owner, and managers where the owner allows): logo, unit code letters, currency rates, who sees
 * private details, brokers editing units, the credits caps, and the places for team notifications and AI use per person.
 * A manager sees only what they may change: what is the owner's (logo, quota, data security, broker rights) is not shown.
 */
async function agencySection({ pool, req, broker, lang, brandHtml }) {
  const Privacy = require("../../services/unitPrivacy");
  const Rights = require("../../services/unitRights");
  const UnitCode = require("../../domain/unitCode");
  const FxDomain = require("../../domain/fx");
  const { privacySection, brokerEditSection, leadScopeSection, dataEntryColdCallSection } = require("./dashboard");
  const owner = isAgencyOwner(broker);
  const ws = broker.workspace;
  const solo = isSoloWs(ws);
  const showPrivacy = owner && !solo && canWs(ws, "privateUnits");
  const showBrokerEdit = owner && canWs(ws, "brokersEdit");
  const showLeadScope = owner && canWs(ws, "seeAll");
  const showDeOwners = owner && canWs(ws, "dataEntry");
  const showDeColdCall = canWs(ws, "dataEntry");
  const showTeamNotify = canWs(ws, "teamPage");
  const [ag, scope, brokersWrite, seeAllLeads, deColdCall, deOwners] = await Promise.all([
    pool.query("SELECT name, code_prefix, crm_settings FROM agencies WHERE id = $1", [broker.agency_id]).then((r) => r.rows[0] || {}),
    showPrivacy ? Privacy.scopeOf(pool, broker.agency_id) : "restricted",
    showBrokerEdit ? Rights.brokersMayWrite(pool, broker.agency_id) : true,
    showLeadScope ? require("../../services/leadScope").brokersSeeAll(pool, broker.agency_id) : true,
    showDeColdCall ? require("../../services/coldCallScope").permissions(pool, broker.agency_id) : null,
    showDeOwners ? require("../../services/unitOwners").dataEntryOwnersOn(pool, broker.agency_id) : false
  ]);
  const rates = FxDomain.ratesFrom(ag.crm_settings?.fx);
  const codeBad = req.query.codebad === "1";
  const codePrefix = codeBad ? String(req.query.typed ?? "").slice(0, 20) : ag.code_prefix || UnitCode.prefixFrom(ag.name || "");
  const csrf = req.session.csrf;
  const hasPerms = showPrivacy || showBrokerEdit || showLeadScope || showDeOwners || showDeColdCall;
  const perms = hasPerms ? html`${showPrivacy ? privacySection(scope, lang, csrf, req.query.saved === "1" ? "saved" : null, owner, "settings") : ""}
        ${showBrokerEdit ? brokerEditSection(brokersWrite, lang, csrf, owner, "settings") : ""}
        ${showLeadScope ? leadScopeSection(seeAllLeads, lang, csrf, owner, "settings") : ""}
        ${showDeOwners ? require("./owners").dataEntryOwnersSection(deOwners, lang, csrf) : ""}
      ${showDeColdCall ? dataEntryColdCallSection(deColdCall, lang, csrf, true, "settings") : ""}` : "";
  return html`<section id="agency" class="sect stack" data-settings-section="agency">
  ${req.query.saved === "1" ? Kit.notice({ tone: "ok", text: L(lang, "اتحفظت.", "Saved.") }) : ""}
  <h2 class="sect-title">${solo ? L(lang, "بيانات شغلي", "My business") : L(lang, "بيانات الشركة", "Agency details")}</h2>
  <div class="agency-panel">${owner ? brandHtml : ""}${capsForm({ lang, codePrefix, ret: "settings", id: "agency-caps", bad: codeBad })}${fxForm({ lang, rates, bad: req.query.fx === "bad", ret: "settings", id: "fx" })}</div>
  ${hasPerms ? html`<h2 class="sect-title" id="who-can">${L(lang, "مين يشوف ويعمل إيه", "Who can see and do what")}</h2>
  <div class="agency-panel">${perms}</div>` : ""}
  <h2 class="sect-title">${solo ? L(lang, "الذكاء الاصطناعي", "AI usage and features") : L(lang, "إشعارات الفريق والذكاء الاصطناعي", "Team alerts and AI")}</h2>
  <section class="ui-card stack" id="agency-links">
    ${shortcutList([
      showTeamNotify && { href: "/app/team#notify-policy", glyph: "bell", title: L(lang, "إشعارات الفريق", "Team notifications"), description: L(lang, "حدد الإشعارات توصل فين وكل قد إيه.", "Choose how and when team alerts arrive.") },
      { href: "/app/usage#ai-limits", glyph: "chart", title: L(lang, "استهلاك الذكاء الاصطناعي", "AI usage"), description: solo ? L(lang, "راجع استهلاكك الشهري.", "Review your monthly usage.") : L(lang, "راجع الاستهلاك والحدود لكل شخص.", "Review usage and limits for each person."), data: { "ai-usage-link": "" } },
      owner && { href: "/app/usage/ai", glyph: "spark", title: L(lang, "ميزات الذكاء الاصطناعي", "AI features"), description: solo ? L(lang, "حدد الميزات المتاحة ليك.", "Manage which AI features are on.") : L(lang, "حدد الميزات المتاحة لشركتك.", "Manage which AI features your agency can use.") },
      !solo && isManager(broker) && { href: "/app/units-export.xlsx", glyph: "download", title: L(lang, "تنزيل كل الوحدات (إكسيل)", "Download all units (Excel)"), description: L(lang, "نسخة كاملة للمديرين، وكل تنزيل بيتسجل.", "Full export for managers; every download is logged.") }
    ])}
  </section>
</section>`;
}

/** The Plan and billing section (the agency owner): this month's plan, capacity and credits, with the places to pay and ask for more. */
async function planSection({ pool, broker, lang }) {
  const Billing = require("../../services/billing");
  const Plans = require("../../domain/plans");
  const a = await Billing.allowance(pool, broker.agency_id);
  const ag = (await pool.query("SELECT manager_can_renew_plan, manager_can_buy_credits FROM agencies WHERE id = $1", [broker.agency_id])).rows[0] || {};
  const solo = isSoloWs(broker.workspace);
  const en = lang === "en" ? 1 : 0;
  const srcLabel = SOURCE_LABEL[a.source]?.[en];
  const until = cairoDay(a.until);
  const daysLeft = daysUntilCairo(a.until);
  const creditRem = Math.max(0, a.credits.limit - a.credits.used);
  const unitRem = a.units.limit >= 1000000 ? null : Math.max(0, a.units.limit - a.units.used);
  const extraCredits = (Number(a.credits.bundles) || 0) + (Number(a.credits.grants) || 0);
  return html`<section id="plan" class="sect stack" data-settings-section="plan">
  <div class="ui-card stack" data-plan-summary>
    <div class="ui-row ui-row-between"><h2>${L(lang, "باقتك", "Your plan")}</h2>${srcLabel ? html`<span class="ui-chip">${srcLabel}</span>` : ""}</div>
    <p><strong>${Plans.planName(a.plan, lang)}</strong>${until ? html` <span class="muted ui-note">· ${L(lang, `لحد ${until}`, `Until ${until}`)}${daysLeft !== null ? ` (${L(lang, `فاضل ${daysLeft} يوم`, `${daysLeft} days left`)})` : ""}</span>` : ""}</p>
    <p class="muted">${L(lang, `رصيد الذكاء الاصطناعي الشهر ده: ${a.credits.used} من ${a.credits.limit}`, `AI credits this month: ${a.credits.used} of ${a.credits.limit}`)}</p>
    ${planMeter(L(lang, "الوحدات", "Units"), a.units.used, a.units.limit, lang, { remainingText: unitRem !== null ? L(lang, `فاضل ${unitRem.toLocaleString("en-US")} وحدة`, `${unitRem.toLocaleString("en-US")} units remaining`) : null })}
    ${planMeter(L(lang, "رصيد الذكاء الاصطناعي", "AI credits"), a.credits.used, a.credits.limit, lang, { remainingText: `${L(lang, `الرصيد المتبقي: ${creditRem.toLocaleString("en-US")}`, `${creditRem.toLocaleString("en-US")} credits remaining`)}${extraCredits > 0 ? ` · ${L(lang, `(${extraCredits.toLocaleString("en-US")} رصيد إضافي مضاف)`, `(${extraCredits.toLocaleString("en-US")} extra added to pool)`)}` : ""}` })}
    <p class="muted ui-note">${L(lang, `الأعضاء: ${a.seats.used} من ${a.seats.limit}`, `Team members: ${a.seats.used} of ${a.seats.limit}`)}</p>
    ${shortcutList([{ href: "/app/billing", glyph: "chart", title: L(lang, "الباقة والدفع وطلب رصيد زيادة", "Plan, payments and more credits") }])}
  </div>
  ${solo ? "" : html`<form method="post" action="/app/settings/billing-permissions" class="ui-card stack" id="billing-permissions">
    <h2>${L(lang, "المديرين والباقة", "Managers and the plan")}</h2>
    <p class="muted">${L(lang, "حدد المديرين يقدروا يعملوا إيه في الباقة والرصيد.", "Choose what managers can do with the plan and credits.")}</p>
    <p class="muted ui-small">${L(lang, "المديرين دايماً بيشوفوا استهلاك الباقة والرصيد؛ الاختيارين دول للدفع والتجديد بس.", "Managers always see plan usage and credits; these two switches control payments and renewals only.")}</p>
    <label class="check"><input type="checkbox" name="renew_plan" value="1"${ag.manager_can_renew_plan ? html` checked` : ""}> ${L(lang, "يجددوا الباقة أو يرقّوها", "Renew or upgrade the plan")}</label>
    <label class="check"><input type="checkbox" name="buy_credits" value="1"${ag.manager_can_buy_credits ? html` checked` : ""}> ${L(lang, "يشتروا رصيد ذكاء اصطناعي", "Buy AI credit bundles")}</label>
    <div>${Kit.button({ type: "submit", label: L(lang, "حفظ", "Save") })}</div>
  </form>`}
</section>`;
}

function register(web, { pool, page }) {
  web.post("/settings/client-language", (req, res) => {
    const lang = req.body.lang;
    if (lang !== "ar" && lang !== "en") return res.sendStatus(400);
    if (isCrmOwner(req.session.broker) || isDataEntry(req.session.broker)) return res.sendStatus(403);
    res.cookie("aq_client_lang", lang, { path: "/app", maxAge: 365 * 24 * 3600 * 1000, sameSite: "lax", secure: Boolean(getConfig().isProd), httpOnly: true });
    if (req.body.autosave === "1") return res.sendStatus(204);
    return res.redirect(303, "/app/settings?clientLanguageSaved=1#client-language");
  });

  web.get("/settings", async (req, res) => {
    const lang = langOf(req);
    const broker = await loadBroker(pool, req.session.broker);
    const prefs = Notifications.prefsOf(broker);
    const opt = (k, v, label) => html`<option value="${v}"${prefs.channels[k] === v ? html` selected` : ""}>${label}</option>`;
    const pushes = await Notifications.pushCount(pool, broker);
    const key = getConfig().webPush.publicKey;
    const saved = req.query.saved === "1";
    const pushed = req.query.test;
    const crm = isCrmOwner(broker); // the CRM owner is no agency member: no logo, no client-message style
    const manager = isManager(broker) && !crm;
    const kinds = Notifications.kindsFor(broker);
    const policy = require("../../lib/notificationPolicy").policyOf((await pool.query("SELECT notify_policy FROM agencies WHERE id = $1", [broker.agency_id])).rows[0]);
    const dataEntry = isDataEntry(broker) || crm;
    const agency = manager && isAgencyOwner(broker) ? (await pool.query("SELECT logo_url FROM agencies WHERE id = $1", [broker.agency_id])).rows[0] || {} : null;
    const logoNotice = { saved: ["اللوجو اتحفظ.", "Logo saved."], bad: ["الصورة مش مفهومة. حمل PNG أو JPG أو WebP أقل من 2 ميجا.", "Unreadable image. Upload a PNG, JPG or WebP under 2 MB."], removed: ["اللوجو اتشال.", "Logo removed."], failed: ["الرفع فشل، جرب تاني.", "The upload failed; try again."] }[req.query.logo];
    const passkeyNotice = { on: ["اتفتحت. ضيف Passkey على الجهاز ده.", "On. Add a passkey on this device."], off: ["اتقفلت، والـ Passkeys اتمسحت.", "Off; your passkeys were removed."], removed: ["الـ Passkey اتمسحت.", "Passkey removed."] }[req.query.passkey];
    const avatarUrl = crm ? null : await Avatar.currentUrl(pool, broker);
    const owner = isAgencyOwner(broker) && !crm;
    const support = supportUrl();
    const brandHtml = manager && agency ? brandSection(lang, agency, logoNotice ? Kit.notice({ tone: "auto", text: L(lang, ...logoNotice), data: { "logo-notice": req.query.logo } }) : "") : "";
    const agencyHtml = manager ? await agencySection({ pool, req, broker, lang, brandHtml }) : "";
    const planHtml = owner ? await planSection({ pool, broker, lang }) : "";
    const solo = isSoloWs(broker.workspace);
    const deleteScope = crm ? null : await require("../../services/accountDeletion").scopeOf(pool, broker);
    const sectionNav = sectionTabBar(L(lang, "أقسام الإعدادات", "Settings sections"), [
      ["#me", L(lang, "حسابي", "My account")],
      ["#alerts", L(lang, "الإشعارات", "Notifications")],
      manager && ["#agency", solo ? L(lang, "بيانات شغلي", "My business") : L(lang, "إعدادات الشركة", "Agency settings")],
      owner && ["#plan", L(lang, "باقتي والاستهلاك", "Plan and usage")],
      ["#help", L(lang, "المساعدة والدعم", "Help and support")]
    ]);
    return page(req, res, {
      title: L(lang, "الإعدادات", "Settings"),
      nav: "settings",
      body: html`<div class="ui-form-col wide settings-page">
${Kit.pageHeading({ title: L(lang, "الإعدادات", "Settings") })}
${sectionNav}
${saved ? Kit.notice({ tone: "ok", text: L(lang, "اتحفظت.", "Saved.") }) : ""}
${pushed === "ok" ? Kit.notice({ tone: "ok", text: L(lang, "اتبعت إشعار تجربة.", "Test notification sent.") }) : ""}
${pushed === "none" ? Kit.notice({ tone: "bad", text: L(lang, "الإشعارات مش مفعلة على أي جهاز لسه.", "Notifications aren't on in any browser yet.") }) : ""}
${pushed === "unavailable" ? Kit.notice({ tone: "bad", text: L(lang, "إشعارات المتصفح مش متاحة دلوقتي.", "Browser notifications aren't available right now.") }) : ""}
${pushed === "failed" ? Kit.notice({ tone: "bad", text: L(lang, "الإرسال فشل. جرّب تاني بعد شوية.", "Sending failed. Try again in a little while.") }) : ""}
<section id="me" class="sect stack" data-settings-section="me">
${!crm ? avatarCard(lang, avatarUrl, req.query.avatar) : ""}
${!crm && (isManager(broker) || isSoloWs(broker.workspace)) ? emailCard(lang, broker.email, req.query.email) : ""}
${languageCard(lang, { shareLang: dataEntry ? null : req.cookies.aq_client_lang === "en" ? "en" : "ar", shareSaved: req.query.clientLanguageSaved === "1" })}
${passkeySection({ enabled: await Passkeys.isEnabled(pool, broker), keys: await Passkeys.list(pool, broker), lang, notice: passkeyNotice ? L(lang, ...passkeyNotice) : null })}
<section class="ui-card stack" id="sign-out-all">
  <h2>${L(lang, "الأجهزة", "Devices")}</h2>
  <p class="muted">${L(lang, "ضاع منك موبايل أو دخلت من جهاز مش بتاعك؟ اخرج من كل الأجهزة، والجهاز ده كمان، وإشعاراتها بتقف.", "Lost a phone or signed in on a device that isn't yours? Sign out everywhere, this device too. Their notifications stop.")}</p>
  <form method="post" action="/app/logout-all" data-confirm="${L(lang, "تخرج من كل الأجهزة؟ هتحتاج تدخل تاني.", "Sign out of all devices? You will need to sign in again.")}">${Kit.button({ type: "submit", variant: "quiet", danger: true, label: L(lang, "اخرج من كل الأجهزة", "Sign out of all devices"), data: { "logout-all": "" } })}</form>
</section>
${crm || String(broker.role).toLowerCase() === "owner" ? "" : html`<section class="ui-card stack" id="leave-team">
  <div class="ui-row">${Kit.button({ href: "/app/leave-team", variant: "quiet", danger: true, label: L(lang, "سيب الفريق", "Leave the team") })}</div>
</section>`}
${crm ? "" : html`<section class="ui-card stack" id="delete-account">
  <h2>${L(lang, "حذف الحساب", "Delete account")}</h2>
  <p class="muted">${deleteScope === "solo" ? L(lang, "حسابك بيتقفل فورًا وبنمسح كل بياناته خلال ٣٠ يوم.", "Your account closes at once and all its data is deleted within 30 days.") : owner ? L(lang, "إنت مالك الشركة: الطلب بيبقى لحذف الشركة كلها، وبتأكده بكود بنبعتهولك.", "You own the agency: the request is for the whole agency, and you confirm it with a code we send you.") : L(lang, "حسابك بيتقفل فورًا وبنمسح بياناته خلال ٣٠ يوم. بيانات الشركة بتفضل معاها.", "Your account closes at once and its data is deleted within 30 days. Agency data stays with the agency.")}</p>
  <div class="ui-row">${Kit.button({ href: "/app/settings/delete-account", variant: "quiet", danger: true, label: L(lang, "حذف الحساب", "Delete account"), data: { "delete-account-link": "" } })}</div>
</section>`}
</section>
<section id="alerts" class="sect stack" data-settings-section="alerts">
<section class="ui-card stack" id="delivery-status" data-delivery-status>
  <h2>${L(lang, "حالة وصول الإشعارات", "Notification delivery status")}</h2>
  <div class="stack">
    <div class="ui-row ui-row-between"><span>${L(lang, "تيليجرام", "Telegram")}</span><span class="ui-chip">${broker.telegram_chat_id ? L(lang, "متوصّل", "Connected") : L(lang, "مش متوصّل", "Not connected")}</span></div>
    <div class="ui-row ui-row-between"><span>${L(lang, "إشعارات المتصفح", "Browser notifications")}</span><span class="ui-chip">${pushes ? L(lang, `مفعلة (${pushes})`, `Enabled (${pushes})`) : L(lang, "مقفولة", "Disabled")}</span></div>
  </div>
  <form method="post" action="/app/push/test">${Kit.button({ label: L(lang, "ابعت إشعار تجربة", "Send test notification"), type: "submit", variant: "quiet", size: "sm" })}</form>
</section>
<form method="post" action="/app/settings"${kinds.length ? "" : html` id="alert-preferences"`} class="stack" data-savebar data-savebar-text="${L(lang, "في تغييرات لسه ما اتحفظتش", "Unsaved changes")}" data-savebar-save="${L(lang, "حفظ", "Save")}" data-savebar-discard="${L(lang, "تراجع", "Discard")}" data-savebar-leave="${L(lang, "في تغييرات ما اتحفظتش. تسيب الصفحة وتضيعها؟", "You have unsaved changes. Leave and lose them?")}">
  <input type="hidden" name="notifications_only" value="1">
  ${kinds.length ? html`  <details class="ui-card fgroup" id="alert-preferences" open><summary>${L(lang, "الإشعارات توصلك فين؟", "Where do alerts reach you?")}</summary>
  <div class="fbody">
  <p class="muted">${L(
    lang,
    "الإشعار بيوصل على الموقع أو التطبيق زي ما تختار. وكله بيتسجل في التنبيهات.",
    "Each alert comes on the website or the app, as you choose. All of them are kept in Alerts."
  )}</p>
  ${kinds.map((k) => notifyRow(k, policy, broker, lang))}
  </div></details>
` : ""}
  <section class="ui-card stack"><h2>${L(lang, "تذكير المكالمات والمعاينات", "Reminders for calls and showings")}</h2>
  <p class="muted">${L(lang, "ابعتلي تذكير قبل الميعاد بكام؟ الاختيار واحد أو أكتر. الافتراضي ساعة. التذكير بيوصل حتى لو في ساعات الهدوء.", "Remind me this long before: one or more. Default one hour. Reminders arrive even during quiet hours.")}</p>
  <div class="row">${[30, 60, 120].map((m) => html`<label class="check"><input type="checkbox" name="rm_${m}" value="1"${(prefs.reminderMinutes || [60]).includes(m) ? html` checked` : ""}> ${m === 30 ? L(lang, "نص ساعة", "30 min") : m === 60 ? L(lang, "ساعة", "1 hour") : L(lang, "ساعتين", "2 hours")}</label>`)}</div></section>
  <section class="ui-card stack"><h2>${L(lang, "ساعات الهدوء (بتوقيت القاهرة)", "Quiet hours (Cairo time)")}</h2>
  <label class="check"><input type="checkbox" name="quiet_on" value="1"${prefs.quiet.enabled ? html` checked` : ""}> ${L(lang, "متبعتليش إشعارات في الوقت ده (بتتجمع وتوصل بعده)", "Hold alerts during these hours (they arrive together after)")}</label>
  <div class="row">
    <label>${L(lang, "من", "From")} <select name="quiet_start">${HOURS.map((h) => html`<option value="${h}"${h === prefs.quiet.start ? html` selected` : ""}>${hh(h)}</option>`)}</select></label>
    <label>${L(lang, "لحد", "Until")} <select name="quiet_end">${HOURS.map((h) => html`<option value="${h}"${h === prefs.quiet.end ? html` selected` : ""}>${hh(h)}</option>`)}</select></label>
  </div></section>
  <div>${Kit.button({ type: "submit", label: L(lang, "حفظ", "Save") })}</div>
</form>
${crm ? ownerAlertsCard(lang, await OwnerAlerts.get(pool), { signupOpen: await require("../../services/signup").isOpen(pool) }) : ""}
${isAgencyOwner(broker) ? html`<form method="post" action="/app/settings/portal-alerts" class="ui-card stack" id="portal-alerts">
  <h2>${L(lang, "إشعارات استفسارات البوابات", "Portal enquiry alerts")}</h2>
  ${switchField({ name: "on", value: "1", send0: true, on: !require("../../services/portalEnquiries").isMuted(broker), lang, label: L(lang, "بلغني لما يوصل استفسار من Bayut أو Dubizzle أو Property Finder أو Nawy", "Tell me when a Bayut, Dubizzle, Property Finder or Nawy enquiry comes in"), sentence: L(lang, "ليك إنت بس. المديرين بيوصلهم دايماً.", "For you only. Managers always get them.") })}
  <div>${Kit.button({ type: "submit", size: "sm", label: L(lang, "حفظ", "Save") })}</div>
</form>` : ""}
${dataEntry ? "" : html`<form method="post" action="/app/settings/quiet-line" class="ui-card stack" id="quiet-line">
  <h2>${L(lang, "سطر «بقالك 60 يوم مكلمتوش»", "The \"60 days since you spoke\" line")}</h2>
  <label class="check"><input type="checkbox" name="on" value="1" data-settings-quick-line${broker.quiet_line !== false ? html` checked` : ""}> ${L(lang, "في تنبيه الوحدات المناسبة، قولي لو الليد بقاله 60 يوم أو أكتر من غير مكالمة", "In match alerts, tell me when I haven't spoken to the lead for 60 days or more")}</label>
  <div>${Kit.button({ type: "submit", size: "sm", label: L(lang, "حفظ", "Save") })}</div>
</form>`}
<section class="ui-card stack" id="push" data-vapid="${key}" data-push-count="${pushes}">
  <h2>${L(lang, "إشعارات الموقع على الجهاز ده", "Website notifications on this device")}</h2>
  <p>${pushes
    ? L(lang, `مفعلة على ${pushes} جهاز.`, `On in ${pushes} browser(s).`)
    : L(lang, "مش مفعلة لسه.", "Not on yet.")}</p>
  ${key
    ? html`<div class="ui-row">
    ${Kit.button({ type: "button", label: L(lang, "فعّل الإشعارات هنا", "Turn on here"), data: { push: "enable" } })}
    ${Kit.button({ type: "button", variant: "quiet", label: L(lang, "إيقاف هنا", "Turn off here"), data: { push: "disable" } })}
  </div>
  <p class="muted" data-push-status></p>`
    : html`<p class="muted">${L(lang, "الإشعارات لسه مش متجهزة على الخدمة.", "Push isn't configured on the server yet.")}</p>`}
  <form method="post" action="/app/push/test">${Kit.button({ type: "submit", variant: "quiet", size: "sm", label: L(lang, "ابعت إشعار تجربة", "Send a test notification") })}</form>
  <p class="muted">${L(
    lang,
    "آيفون: افتح الموقع من Safari ← زرار المشاركة ← «إضافة إلى الشاشة الرئيسية»، وبعدين افتحه من الأيقونة وفعّل الإشعارات.",
    "iPhone: open the site in Safari → Share → \"Add to Home Screen\", then open it from the icon and turn notifications on."
  )}</p>
</section>
  <section class="ui-card">
    ${shortcutList([{ href: "/app/notifications", glyph: "bell", title: L(lang, "افتح الإشعارات", "Open inbox"), description: L(lang, "شوف كل الإشعارات اللي وصلتك.", "See all the notifications you’ve received.") }])}
  </section>
</section>
${agencyHtml}
${planHtml}
<section id="help" class="sect stack" data-settings-section="help">
<section class="ui-card stack" id="support">
  ${shortcutList([
    { href: "/app/guide", glyph: "help", title: L(lang, "افتح الدليل", "Open guide"), description: L(lang, "إزاي تستخدم كل صفحة.", "How each page works.") },
    !crm && { href: "/app/support", glyph: "chat", title: L(lang, "الدعم والاقتراحات", "Support & Suggestions"), description: L(lang, "ابعتلنا مشكلة أو اقتراح وهيرجعلك إشعار بالرد.", "Send a problem or idea and get notified when we reply.") },
    { href: "/app/usage", glyph: "chart", title: L(lang, "الاستهلاك", "Usage"), description: L(lang, "رصيد الذكاء الاصطناعي اللي استخدمته.", "The AI credits you've used.") },
    !dataEntry && !crm && { href: "/app/report", glyph: "clipboard", title: L(lang, "بلّغ عن مشكلة", "Report a problem"), description: L(lang, "قولنا إيه اللي مش شغّال.", "Tell us what isn't working.") },
    !crm && broker.sample_ready && { href: "/app/sample", glyph: "building", title: L(lang, "مكتب تجريبي", "Sample office"), description: L(lang, "شوف شكل التطبيق وهو مليان بيانات.", "See how it looks with data in it.") },
    !crm && broker.sample_ready && { href: "/app/sample?tour=1", glyph: "star", title: L(lang, "الجولة التعريفية", "Take the tour"), description: L(lang, "لفة سريعة على أهم الصفحات في المكتب التجريبي.", "A quick walk through the main pages of the sample office.") },
    !crm && { href: "/app/onboarding/steps", glyph: "check", title: L(lang, "خطواتك الأولى", "Your first steps"), description: L(lang, "رجّع القايمة على الرئيسية.", "Put the list back on Home.") },
    !crm && { href: "/app/onboarding/tips/open", glyph: "star", title: L(lang, "نصائح اليوم", "Daily tips"), description: L(lang, "رجّع النصائح اليومية على الرئيسية.", "Show daily tips back on Home.") },
    support && { href: support, glyph: "chat", title: L(lang, "كلّم حد من فريقنا", "Talk to support"), external: true }
  ])}
</section>
</section>
</div>`
    });
  });

  web.post("/settings", async (req, res) => {
    const { broker } = req.session;
    const channels = {};
    // Accept the old checkbox payload too, for settings pages opened before the update.
    for (const k of Notifications.kindsFor(broker)) {
      const v = new Set([].concat(req.body[`ch_${k}`] ?? []).map(String));
      const both = v.has("both") || v.has("telegram") || (v.has("web") && v.has("app"));
      channels[k] = both ? "both" : v.has("app") ? "app" : v.has("web") ? "web" : undefined;
    }
    const on = {};
    const frequency = {};
    for (const k of Notifications.kindsFor(broker)) {
      const onValue = [].concat(req.body[`on_${k}`] ?? []).pop(); // a switch posts "0" then "1" when on
      if (onValue === "0" || onValue === "1") on[k] = onValue === "1";
      if (["immediate", "hourly", "daily"].includes(req.body[`fq_${k}`])) frequency[k] = req.body[`fq_${k}`];
    }
    await Notifications.saveChoices(pool, await loadBroker(pool, broker), {
      channels,
      on,
      frequency,
      quiet: { enabled: req.body.quiet_on === "1", start: req.body.quiet_start, end: req.body.quiet_end },
      reminderMinutes: [30, 60, 120].filter((m) => req.body[`rm_${m}`] === "1")
    });
    if (req.body.notifications_only === "1") return res.redirect(303, "/app/settings?saved=1#alerts");
    const lang = req.body.lang === "en" ? "en" : "ar";
    if (lang !== broker.preferred_lang) await MySettings.setLanguage(pool, broker, lang);
    return res.redirect(303, "/app/settings?saved=1");
  });

  web.post("/settings/email", async (req, res) => {
    const { broker } = req.session;
    if (!isManager(broker) && !isSoloWs(broker.workspace)) return res.sendStatus(403);
    const r = await MySettings.setEmail(pool, broker, req.body?.email);
    return res.redirect(303, `/app/settings?email=${r.error ? "bad" : "saved"}#profile-email`);
  });

  web.post("/settings/site-language", async (req, res) => {
    const { broker } = req.session;
    const lang = await MySettings.setLanguage(pool, broker, req.body.lang);
    if (!lang) return res.sendStatus(400);
    if (req.body.autosave === "1") return res.sendStatus(204);
    return res.redirect(303, `/app/settings?lang=${lang}&saved=1#me`);
  });

  // One alert preference at a time: update only its JSON key so overlapping autosaves cannot replace other choices.
  web.post("/settings/preference", async (req, res) => {
    const broker = await loadBroker(pool, req.session.broker);
    const name = String(req.body?.name || "");
    const match = /^(on|ch|fq)_([a-z0-9_]+)$/.exec(name);
    if (!match || !Notifications.kindsFor(broker).includes(match[2])) return res.sendStatus(400);
    const [, prefix, kind] = match;
    const field = prefix === "on" ? "on" : prefix === "ch" ? "channel" : "frequency";
    const policyRow = await pool.query("SELECT notify_policy FROM agencies WHERE id = $1", [broker.agency_id]);
    const Policy = require("../../lib/notificationPolicy");
    const refused = Notifications.refusal(Policy.policyOf(policyRow.rows[0]), broker, kind, field, req.body.value);
    if (refused === "locked") return res.sendStatus(403);
    if (refused) return res.sendStatus(400);
    let value;
    if (prefix === "on") {
      if (req.body.value !== "0" && req.body.value !== "1") return res.sendStatus(400);
      value = req.body.value === "1";
    } else if (prefix === "ch") {
      if (!Policy.CHANNELS.includes(req.body.value)) return res.sendStatus(400);
      value = req.body.value;
    } else {
      if (!Policy.FREQUENCIES.includes(req.body.value)) return res.sendStatus(400);
      value = req.body.value;
    }
    const root = prefix === "on" ? "on" : prefix === "ch" ? "channels" : "frequency";
    await pool.query(
      "UPDATE brokers SET notify_prefs = jsonb_set(coalesce(notify_prefs, '{}'::jsonb), ARRAY[$3::text], coalesce(notify_prefs -> $3::text, '{}'::jsonb) || jsonb_build_object($4::text, $5::jsonb), true) WHERE id = $1 AND agency_id = $2",
      [broker.id, broker.agency_id, root, kind, JSON.stringify(value)]
    );
    return res.sendStatus(204);
  });

  // CRM owner only: which app alerts reach them. A switch posts "0" then "1" when on; unknown fields are ignored.
  web.post("/settings/owner-alerts", async (req, res) => {
    if (!isCrmOwner(req.session.broker)) return res.status(404).type("text/plain").send(L(langOf(req), "مش موجود", "Not found"));
    const now = await OwnerAlerts.get(pool);
    const off = OwnerAlerts.CATEGORIES.filter((c) => {
      const v = [].concat(req.body[`on_${c.id}`] ?? []).pop();
      return v === "0" ? true : v === "1" ? false : now.off.includes(c.id);
    }).map((c) => c.id);
    await OwnerAlerts.save(pool, { off, minSeverity: req.body.minSeverity });
    return res.redirect(303, "/app/settings?saved=1#owner-alerts");
  });

  // From the browser's PushManager (web/static/app.js): endpoint and keys as form fields.
  // The agency owner's own mute for portal enquiry alerts (services/portalEnquiries.js); managers always hear.
  web.post("/settings/portal-alerts", async (req, res) => {
    const on = [].concat(req.body.on ?? []).pop() === "1";
    const r = await require("../../services/portalEnquiries").setAlerts(pool, req.session.broker, on);
    if (r.error) return res.status(403).type("text/plain").send(L(langOf(req), "للمالك بس", "Owner only"));
    if (req.body.autosave === "1") return res.sendStatus(204);
    return res.redirect(303, "/app/settings?saved=1#portal-alerts");
  });

  web.post("/settings/quiet-line", async (req, res) => {
    const { broker } = req.session;
    await MySettings.setQuietLine(pool, broker, req.body.on === "1");
    if (req.body.autosave === "1") return res.sendStatus(204);
    return res.redirect(303, "/app/settings?saved=1#quiet-line");
  });

  web.post("/settings/billing-permissions", async (req, res) => {
    const broker = req.session.broker;
    if (!isAgencyOwner(broker)) return res.status(403).send(L(langOf(req), "لمالك الشركة بس", "Agency owner only"));
    const Billing = require("../../services/billing");
    await Billing.updateBillingPermissions(pool, broker, broker.agency_id, {
      managerCanRenewPlan: req.body?.renew_plan === "1",
      managerCanBuyCredits: req.body?.buy_credits === "1"
    });
    return res.redirect(303, "/app/settings?saved=1#billing-permissions");
  });

  web.post("/settings/logo", uploadLogo, async (req, res) => {
    const out = await AgencyLogo.setLogo(pool, req.session.broker, (req.files?.logo || [])[0]);
    if (out.error === "forbidden") return res.status(403).send(L(langOf(req), "لمالك الشركة بس", "Agency owner only"));
    const result = out.ok ? "saved" : out.error === "bad" ? "bad" : "failed";
    // Uploaded from the Ads page (reached from Prepare ad): stay there.
    if (req.body?.from === "ads") {
      const back = require("./adsPage").backOf(req.body.back);
      return res.redirect(303, `/app/ads?tab=logo&logo=${result}${back ? `&back=${encodeURIComponent(back)}` : ""}`);
    }
    return res.redirect(303, `/app/settings?logo=${result}#brand`);
  });

  web.post("/settings/avatar", uploadAvatar, async (req, res) => {
    const out = await Avatar.setAvatar(pool, req.session.broker, (req.files?.photo || [])[0], "web");
    return res.redirect(303, `/app/settings?avatar=${out.ok ? "saved" : out.error === "bad_image" || out.error === "photo_missing" ? "bad" : "failed"}#profile-photo`);
  });

  web.post("/settings/avatar/remove", async (req, res) => {
    await Avatar.clearAvatar(pool, req.session.broker, "web");
    return res.redirect(303, "/app/settings?avatar=removed#profile-photo");
  });

  web.post("/settings/logo/remove", async (req, res) => {
    const out = await AgencyLogo.removeLogo(pool, req.session.broker);
    if (out.error === "forbidden") return res.status(403).send(L(langOf(req), "لمالك الشركة بس", "Agency owner only"));
    return res.redirect(303, "/app/settings?logo=removed#brand");
  });

  web.post("/push/subscribe", async (req, res) => {
    const ok = await Notifications.savePushSubscription(
      pool,
      req.session.broker,
      { endpoint: req.body.endpoint, keys: { p256dh: req.body.p256dh, auth: req.body.auth } },
      req.get("User-Agent") || "",
      req.sid
    );
    return res.status(ok ? 204 : 400).end();
  });

  web.post("/push/unsubscribe", async (req, res) => {
    await Notifications.removePushSubscription(pool, req.session.broker, req.body.endpoint);
    return res.status(204).end();
  });

  web.post("/push/test", async (req, res) => {
    const { broker } = req.session;
    const en = broker.preferred_lang === "en";
    const r = await WebPush.send(broker, { title: en ? "🔔 Wehdat Hub test" : "🔔 تجربة وحدات هب", url: "/app/notifications", push: { body: en ? "Notifications work on this device." : "الإشعارات شغالة على الجهاز ده." } }, { pool });
    const why = r.ok ? "ok" : r.error === "no_subscription" ? "none" : r.error === "not_configured" ? "unavailable" : "failed";
    return res.redirect(303, `/app/settings?test=${why}`);
  });
}

module.exports = { register };
