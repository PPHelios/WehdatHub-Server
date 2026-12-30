// web/routes/team.js — "Team and rules" for managers (5.5, R3): the agency's brokers, inviting one with a Telegram
// start link, a fresh link for someone not linked yet, and deactivating a broker (never deleting: former brokers sort
// last). R3 adds the lead response rule (waiting minutes, working hours), "away until" per broker, the per-broker
// notification switches and speed-to-lead. The start link is shown once on the page that
// created it (no-store) with a "Send on WhatsApp" button that opens the manager's own WhatsApp; it is never stored in
// clear. Logic lives in services/team.js.
"use strict";

const ErrorText = require("../../lib/errorText");
const Kit = require("../views/kit");

const Team = require("../../services/team");
const SigninChannels = require("../../services/signinChannels");
const LeadRules = require("../../services/leadRules");
const Targets = require("../../services/targets");
const DealMoney = require("../../services/dealMoney");
const Rules = require("../../domain/leadRules");
const Policy = require("../../lib/notificationPolicy");
const Notifications = require("../../lib/notifications");
const Phone = require("../../domain/phone");
const RateLimit = require("../../lib/rateLimit");
const { MANAGER_ROLES, isAgencyOwner } = require("../../lib/authz");
const { logOperation } = require("../../lib/db");
const Audit = require("../../services/audit");
const { html, raw } = require("../html");
const { tabs } = require("../views/tabs");
const Ui = require("../views/ui");
const { icon } = require("../icons");
const { hidesAvatar } = require("../../domain/avatars");
const Supabase = require("../../lib/supabase");

const { L } = require("../../lib/copy");
const Segments = require("../../domain/segments");
const Plans = require("../../domain/plans");
const { phoneField } = require("../views/phoneHelp");
/** Does the viewer's workspace get this feature? Unknown workspace (or agency tier) → yes, so nothing changes there. */
const can = (viewer, feature) => !viewer?.workspace || Segments.allows(viewer.workspace, feature);

/** The upgrade card (owner only: brokers never see prices): the next plan up with more seats than now, its shortest available billing period, and the pay link. */
function upgradeCard(lang, seats) {
  const next = Plans.PLANS.filter((p) => p.seats > seats && (p.priceEgp || Object.keys(p.prices || {}).length)).sort((a, b) => a.seats - b.seats)[0];
  if (!next) return Kit.notice({ tone: "bad", text: errorText("seats", lang) });
  const months = [1, 6, 12].find((m) => next.prices?.[m] != null);
  const price = months ? next.prices[months] : next.priceEgp;
  const periodAr = months === 6 ? "لـ 6 شهور" : months === 12 ? "في السنة" : "في الشهر";
  const periodEn = months === 6 ? "for 6 months" : months === 12 ? "a year" : "a month";
  const fmtPrice = Number(price).toLocaleString("en-US");
  return html`<section class="ui-card stack" data-upgrade-card>
  <div class="ui-card-head"><h2>${icon("team", 20)} ${L(lang, "باقة فيها أماكن للفريق", "A plan with team seats")}</h2></div>
  <p>${L(lang, `عشان تضيف زميل محتاج باقة «${Plans.planName(next, "ar")}»: ${fmtPrice} جنيه ${periodAr} لحد ${next.seats} عضو.`, `To add a teammate you need the ${Plans.planName(next, "en")} plan: ${fmtPrice} EGP ${periodEn} for up to ${next.seats} people.`)}</p>
  <p>${Kit.button({ href: "/app/billing", label: L(lang, "رقّي الباقة", "Upgrade your plan") })}</p>
</section>`;
}
const ROLE_LABEL = { broker: ["بروكر", "Broker"], manager: ["مدير", "Manager"], owner: ["مالك الشركة", "Agency owner"], admin: ["مدير", "Manager"], data_entry: ["مدخل بيانات", "Data entry"], team_lead: ["تيم ليد", "Team lead"] };
const langOf = (req) => (req.session.broker.preferred_lang === "en" ? "en" : "ar");
const INVITES = { limit: 30, windowSec: 24 * 3600 };
const LINKS = { limit: 30, windowSec: 24 * 3600 };

const ERRORS = {
  name: ["اكتب الاسم.", "Enter the name."],
  phone: ["رقم موبايل مصري صحيح (01xxxxxxxxx).", "A valid Egyptian mobile (01xxxxxxxxx)."],
  role: ["الدور مش مظبوط. اختار من القايمة: بروكر أو مدير أو مدخل بيانات.", "That role isn't valid. Pick one from the list: broker, manager or data entry."],
  same: ["ده نفس الدور الحالي؛ مفيش حاجة اتغيّرت.", "That is already their role; nothing changed."],
  phone_taken: ["الرقم ده مسجل مع شركة تانية.", "This number is registered with another agency."],
  already_member: ["الرقم ده موجود بالفعل في الفريق. افتح البروكر من القايمة لو عايز تغيّر حاجة.", "This number is already on your team. Open them in the list to change anything."],
  not_found: ["البروكر مش موجود.", "Broker not found."],
  inactive: ["البروكر موقوف؛ رجّعه الأول.", "The broker is deactivated; bring them back first."],
  self: ["مينفعش توقف نفسك.", "You can't deactivate yourself."],
  no_bot: ["بوت تيليجرام لسه مش متظبط. كلّم الدعم.", "The Telegram bot isn't set up yet. Please contact support."],
  rate: ["دعوات كتير النهارده؛ جرب بكرة.", "Too many invites today; try tomorrow."],
  plan_feature: ["الميزة دي مش في باقتك الحالية. رقّي الباقة من صفحة الباقة.", "This is not in your current plan. Upgrade your plan on the Plan page."],
  style: ["الاختيار مش مظبوط.", "That choice isn't valid."],
  seats: ["مقاعد الباقة كلها مستخدمة؛ رقّي الباقة من صفحة الباقة.", "Every seat on your plan is taken; upgrade from the Plan page."],
  active: ["البروكر لسه شغال؛ أوقفه الأول.", "The broker is still active; deactivate them first."],
  has_records: ["الحساب ده اتستخدم قبل كده؛ مينفعش يتمسح، سيبه موقوف.", "This account has been used, so it can't be deleted; leave it suspended."],
  linked: ["البروكر مربوط بتيليجرام بالفعل.", "This broker is already on Telegram."],
  rank: ["المالك بس هو اللي يقدر يتحكم في المديرين.", "Only the owner can manage managers."],
  number_moved: ["الرقم ده بقى مع حد تاني. ابعت دعوة جديدة.", "This number is now used elsewhere. Send a new invite."],
  forbidden: ["للمديرين بس.", "Managers only."],
  audit: ["مقدرناش نسجّل العملية فمنفذتش. جرّب تاني بعد شوية.", "Could not record this action, so it was not done. Try again shortly."],
  wait_minutes: [`دقايق الانتظار من ${Rules.MIN_WAIT} لـ ${Rules.MAX_WAIT}.`, `Waiting minutes from ${Rules.MIN_WAIT} to ${Rules.MAX_WAIT}.`],
  hours: ["ساعات الشغل مش مظبوطة.", "The working hours aren't valid."],
  days: ["اختار يوم شغل واحد على الأقل.", "Choose at least one working day."],
  max_jumps: [`عدد مرات التحويل من 1 لـ ${Rules.MAX_JUMPS}.`, `Moves per lead from 1 to ${Rules.MAX_JUMPS}.`],
  target_deals: ["الصفقات رقم من 1 لـ 1000 (أو فاضي).", "Deals: a number from 1 to 1000 (or empty)."],
  target_commission: ["العمولة رقم صحيح بالجنيه (أو فاضي).", "Commission: a whole number in EGP (or empty)."],
  invalid_rate: ["نسبة العمولة بين صفر و100، أو سيبها فاضية.", "Use a commission rate from 0 to 100, or leave it blank."],
  away_date: ["اختار تاريخ رجوع جاي (خلال سنة).", "Choose a future return date (within a year)."]
};
const errorText = (code, lang) => ERRORS[code]?.[lang === "en" ? 1 : 0] || ErrorText.ofOrGeneric(code, lang);
const when = (d) => (d ? new Date(d).toLocaleDateString("en-CA", { timeZone: "Africa/Cairo" }) : "—");

function joinCard(broker, url, agencyName, lang) {
  const wa = Phone.waMeUrl(broker.phone_number, Team.joinText(broker, url, agencyName));
  return html`<section class="ui-card stack" data-join-link>
  <div class="ui-card-head"><h2>${icon("link", 20)} ${L(lang, `دعوة لـ ${broker.name}`, `Invite for ${broker.name}`)}</h2></div>
  <p>${L(lang, "الرقم ده عنده حساب خاص بيه. ابعتله اللينك؛ هينضم لفريقك بعد ما يوافق.", "This number has its own account. Send them the link; they join your team once they accept.")}</p>
  <div class="row team-form-row">${Ui.field(L(lang, "لينك الدعوة", "Invite link"), html`<input readonly value="${url}" id="join-link" dir="ltr">`)} ${Kit.button({ type: "button", variant: "quiet", label: L(lang, "نسخ اللينك", "Copy link"), data: { copy: "#join-link" } })}</div>
  ${wa ? html`<p>${Kit.button({ href: wa, icon: "send", label: L(lang, "ابعته على واتساب", "Send on WhatsApp"), attrs: { target: "_blank", rel: "noopener noreferrer" } })}</p>` : ""}
</section>`;
}

function linkCard(broker, url, agencyName, lang, channels) {
  const wa = Phone.waMeUrl(broker.phone_number, Team.inviteText(broker, url, agencyName, channels));
  return html`<section class="ui-card stack" data-start-link>
  <div class="ui-card-head"><h2>${icon("link", 20)} ${L(lang, `لينك تيليجرام لـ ${broker.name}`, `Telegram link for ${broker.name}`)}</h2></div>
  <div class="row team-form-row">${Ui.field(L(lang, "لينك الدعوة", "Invite link"), html`<input readonly value="${url}" id="start-link" dir="ltr">`)} ${Kit.button({ type: "button", variant: "quiet", label: L(lang, "نسخ اللينك", "Copy link"), data: { copy: "#start-link" } })}</div>
  <p class="muted">${L(lang, "يشتغل مرة واحدة لمدة ٧ أيام. ابعته للبروكر؛ أول ما يدوس عليه حسابه على تيليجرام يتربط.", "Works once, for 7 days. Send it to the broker; tapping it links their Telegram account.")}</p>
  ${wa ? html`<p>${Kit.button({ href: wa, icon: "send", label: L(lang, "ابعته على واتساب", "Send on WhatsApp"), attrs: { target: "_blank", rel: "noopener noreferrer" } })}</p>` : ""}
</section>`;
}

const DAYS = [
  ["الحد", "Sun"],
  ["الاتنين", "Mon"],
  ["التلات", "Tue"],
  ["الأربع", "Wed"],
  ["الخميس", "Thu"],
  ["الجمعة", "Fri"],
  ["السبت", "Sat"]
];
const hourOptions = (from, to, selected) => Array.from({ length: to - from + 1 }, (_, i) => from + i).map((h) => html`<option value="${h}"${h === selected ? html` selected` : ""}>${String(h).padStart(2, "0")}:00</option>`);

function rulesCard(rules, lang) {
  return html`<form method="post" action="/app/team/rules" class="ui-card stack ui-compact-form" id="rules" data-lead-rules>
  <div class="ui-card-head"><h2>${icon("calendar", 19)} ${L(lang, "قاعدة الرد على الليدز", "Lead response rule")}</h2></div>
  <p class="muted">${L(lang, "لو البروكر مكلّمش ليد جديد اتسلمله في خلال الدقايق دي (بتتحسب في ساعات الشغل بس)، الليد بيتحول للبروكر اللي بعده والمديرين بيعرفوا.", "If a broker doesn't contact a new lead given to them within these minutes (counted in working hours only), the lead moves to the next broker and the managers are told.")}</p>
  <label class="ui-setting-option"><input type="checkbox" name="enabled" value="on"${rules.enabled ? html` checked` : ""}><span>${L(lang, "حوّل الليد لو الرد اتأخر", "Reassign leads when a reply is overdue")}</span></label>
  <div class="row team-form-row">
    ${Ui.field(L(lang, "دقايق الانتظار", "Waiting minutes"), html`<input name="wait_minutes" type="number" min="${Rules.MIN_WAIT}" max="${Rules.MAX_WAIT}" value="${rules.wait_minutes}" required>`)}
    ${Ui.field(L(lang, "الشغل من", "Work from"), html`<select name="start">${hourOptions(0, 23, rules.start)}</select>`)}
    ${Ui.field(L(lang, "الشغل لحد", "Work until"), html`<select name="end">${hourOptions(1, 24, rules.end)}</select>`)}
    ${Ui.field(L(lang, "أقصى عدد تحويلات لليد", "Most moves per lead"), html`<input name="max_jumps" type="number" min="1" max="${Rules.MAX_JUMPS}" value="${rules.max_jumps}">`)}
  </div>
  <fieldset><legend>${L(lang, "أيام الشغل", "Working days")}</legend>
    <div class="row">${[6, 0, 1, 2, 3, 4, 5].map((i) => [DAYS[i], i]).map(([d, i]) => html`<label><input type="checkbox" name="days" value="${i}"${rules.days.includes(i) ? html` checked` : ""}> ${d[lang === "en" ? 1 : 0]}</label>`)}</div>
  </fieldset>
  <p class="muted">${L(lang, "الليد اللي بتسجله لنفسك مش بيتحول. البروكر اللي في إجازة مش بياخد ليدز جديدة.", "A lead you add for yourself never moves. A broker who is away gets no new leads.")}</p>
  ${Kit.button({ type: "submit", label: L(lang, "احفظ", "Save") })}
</form>`;
}

function collaborationCard(lang, ws) {
  return ws && ws.tier === "team" && ws.members > 1 ? html`<form method="post" action="/app/team/collaboration" class="ui-card stack ui-compact-form">
  <h2>${L(lang, "صلاحيات التعاون", "Collaboration permissions")}</h2>
  <label class="ui-setting-option"><input type="checkbox" name="brokersWorkSharedLeads" value="1"${ws.brokersWorkSharedLeads ? html` checked` : ""}><span>${L(lang, "البروكرز يقدروا يتابعوا الليدز المشتركين", "Brokers can work shared leads")}<small>${L(lang, "لما تكون شغالة، أي بروكر يقدر يتابع ويحدّث ليدز زمايله مش قراءة بس.", "When on, brokers can follow up and update colleagues' leads, not just view them.")}</small></span></label>
  <label class="ui-setting-option"><input type="checkbox" name="brokersEditColleagueUnits" value="1"${ws.brokersEditColleagueUnits ? html` checked` : ""}><span>${L(lang, "البروكرز يقدروا يعدّلوا وحدات زملائهم", "Brokers can edit colleagues’ units")}<small>${L(lang, "لما تكون شغالة، البروكر يعدّل أي وحدة في الفريق. لو مقفولة، يعدّل وحداته بس.", "When on, brokers can edit any unit on the team. When off, only their own.")}</small></span></label>
  <input type="hidden" name="complete" value="1">
  ${Kit.button({ type: "submit", label: L(lang, "احفظ", "Save") })}
</form>` : "";
}

function routingCard({ routing, brokers }, lang) {
  return html`<form method="post" action="/app/team/routing" class="ui-card stack ui-compact-form" data-lead-routing>
  <div class="ui-card-head"><h2>${icon("team", 19)} ${L(lang, "مين ياخد الليدز الجديدة", "Who gets new leads")}</h2></div>
  <label class="ui-setting-option"><input type="checkbox" name="round_robin" value="on"${routing.round_robin ? html` checked` : ""}><span>${L(lang, "توزيع بالدور على البروكرز", "Round robin between brokers")}<small>${L(lang, "لو قفلته، المديرين هيوزّعوا ليدز الإعلانات والفورمز بنفسهم.", "When off, managers assign leads from ads and forms manually.")}</small></span></label>
  <p class="muted">${L(lang, "اللي عنده أقل عدد ليدز مفتوحة بياخد الليد الجاي. لو العدد متساوي، التوزيع بيمشي بالدور حسب ترتيب الأسماء. اللي في إجازة بيتعدّى.", "The eligible broker with the fewest open leads gets the next lead. Drag the names or use the arrows to set the rotation for ties. Anyone away is skipped.")}</p>
  <ol data-sortable>${brokers.map(
    (b) => html`<li draggable="true" data-routing-broker="${b.id}"><input type="hidden" name="order" value="${b.id}">
    <span class="grow">${b.name} <span class="muted">(${b.role})</span>${routing.last === b.id ? html` <span class="badge">${L(lang, "خد آخر ليد", "got the last lead")}</span>` : ""}</span>
    <span data-open-leads>${L(lang, `${b.open_leads} ليد مفتوح`, `${b.open_leads} open leads`)}</span>
    ${Kit.button({ type: "button", variant: "quiet", size: "sm", label: "↑", data: { move: "up" }, attrs: { "aria-label": L(lang, "لفوق", "Up") } })}${Kit.button({ type: "button", variant: "quiet", size: "sm", label: "↓", data: { move: "down" }, attrs: { "aria-label": L(lang, "لتحت", "Down") } })}</li>`
  )}</ol>
  ${Kit.button({ type: "submit", label: L(lang, "احفظ", "Save") })}
</form>`;
}

function speedCell(s, lang) {
  if (!s || (!s.responded && !s.missed)) return "—";
  const parts = [];
  if (s.responded) parts.push(L(lang, `${s.median} د (${s.on_time}/${s.responded} في الوقت)`, `${s.median} min (${s.on_time}/${s.responded} on time)`));
  if (s.missed) parts.push(L(lang, `${s.missed} اتحولوا`, `${s.missed} moved`));
  return parts.join(" · ");
}

function memberTools(b, lang, today, viewer) {
  if (!b.is_active) return "";
  const off = Array.isArray(b.notify_prefs?.off) ? b.notify_prefs.off : [];
  const label = (k) => (Notifications.KIND_LABELS[k] || Notifications.DAILY_LABELS?.[k] || [k, k])[lang === "en" ? 1 : 0];
  const awayDay = b.away_until ? cairoDay(b.away_until) : "";
  return html`<details data-member-tools="${b.id}"><summary>${L(lang, "إجازة وإشعارات وهدف", "Away, notifications, target")}</summary>
  <form method="post" action="/app/team/${b.id}/target" class="row" data-target-form>
    <label>${icon("gauge", 16)} ${L(lang, "صفقات في الشهر", "Deals a month")} <input name="deals" type="number" min="1" max="1000" value="${b.target_deals || ""}" size="4"></label>
    <label>${L(lang, "عمولته في الشهر (جنيه)", "Their commission a month (EGP)")} <input name="commission" inputmode="numeric" dir="ltr" data-money value="${b.target_commission ? Number(b.target_commission) : ""}" size="9"></label>
    ${Kit.button({ type: "submit", variant: "quiet", label: L(lang, "احفظ الهدف", "Save target") })}
  </form>
  <form method="post" action="/app/team/${b.id}/commission-rate" class="row">
    <label>${L(lang, "نسبة نصيب البروكر (%)", "Broker earnings rate (%)")} <input name="rate" inputmode="decimal" value="${b.commission_rate_pct ?? ""}" size="6"></label>
    ${Kit.button({ type: "submit", variant: "quiet", label: L(lang, "احفظ النسبة", "Save rate") })}
  </form>
  ${isAgencyOwner(viewer) && can(viewer, "financeDelegation") && ["broker", "agent", "team_lead"].includes(b.role) ? html`
  <form method="post" action="/app/team/${b.id}/money-permission" class="row">
    <label class="ui-setting-option"><input name="enabled" type="checkbox" value="1"${b.can_record_money ? html` checked` : ""}><span>${L(lang, "يقدر يسجل التحصيل والصرف", "Can record collections and payouts")}<small>${L(lang, "يقدر يسجل تحصيل وصرف العمولات؛ من غيرها المديرين والمالك بس.", "Lets them record commission collections and payouts; otherwise managers and the owner handle them.")}</small></span></label>
    ${Kit.button({ type: "submit", variant: "quiet", label: L(lang, "احفظ الصلاحية", "Save permission") })}
  </form>` : ""}
  <form method="post" action="/app/team/${b.id}/away" class="row">
    <label>${L(lang, "في إجازة، راجع يوم", "Away, back on")} <input type="date" name="until" value="${awayDay}" min="${today}"></label>
    ${Kit.button({ type: "submit", variant: "quiet", label: L(lang, "احفظ", "Save") })}
    ${b.away_until ? Kit.button({ type: "submit", variant: "quiet", name: "until", value: "", label: L(lang, "رجع", "Back now") }) : ""}
  </form>
</details>`;
}

/** The number belonged to someone who left: is the person being invited the same one? Both answers resend the same invite. */
function formerChoice(name, body, csrf, lang) {
  const keep = ["name", "phone", "role", "lang"].map((k) => html`<input type="hidden" name="${k}" value="${String(body[k] || "").slice(0, 80)}">`);
  const choice = (value, label, variant) => html`<form method="post" action="/app/team/invite" class="inline"><input type="hidden" name="_csrf" value="${csrf}">${keep}<input type="hidden" name="same_person" value="${value}">${Kit.button({ label, variant, size: "sm" })}</form>`;
  return Kit.notice({ tone: "warn", data: { "former-member": true }, text: L(lang, `الرقم ده كان مع ${name}. هو نفس الشخص؟`, `This number belonged to ${name}. Same person?`),
    action: html`<div class="ui-row">${choice("1", L(lang, "أيوه، رجّعه", "Yes, bring them back"), "main")} ${choice("0", L(lang, "لأ، شخص جديد", "No, new person"), "quiet")}</div>` });
}

/** "{n} leads need someone" with Arabic zero, one, two, 3-10 and 11+ forms. */
function needSomeone(n, lang) {
  if (lang === "en") return n ? `${n} lead${n === 1 ? "" : "s"} need${n === 1 ? "s" : ""} someone.` : "No open leads needed moving.";
  if (!n) return "مفيش ليدز مفتوحة كانت معاه.";
  if (n === 1) return "فيه ليد واحد محتاج حد يستلمه.";
  if (n === 2) return "فيه ليدين محتاجين حد يستلمهم.";
  return `فيه ${n} ${n <= 10 ? "ليدز" : "ليد"} محتاجين حد يستلمهم.`;
}

function cairoDay(d) {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Cairo", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(d));
}

/** The agency owner moves a broker to manager or a manager back to broker. */
// Team lead: a manager or the owner makes a broker a team lead, or takes the role back, and puts brokers under a team lead.
function teamLeadForm(b, lang, teamLeads) {
  if (b.role === "team_lead") return html`<form method="post" action="/app/team/${b.id}/team-role" data-confirm="${L(lang, "متأكد؟ الفريق اللي تحته هيتشال منه.", "Sure? The team under them is cleared.")}"><input type="hidden" name="on" value="0">${Kit.button({ type: "submit", variant: "quiet", label: L(lang, "شيل دور التيم ليد", "Remove team lead role") })}</form>`;
  if (b.role !== "broker") return "";
  const current = b.team_lead_id || "";
  const options = teamLeads.map((t) => html`<option value="${t.id}"${t.id === current ? html` selected` : ""}>${t.name}</option>`);
  return html`<form method="post" action="/app/team/${b.id}/team" class="row"><label>${L(lang, "الفريق", "Team")} <select name="team_lead_id"><option value="">${L(lang, "من غير فريق", "No team")}</option>${options}</select></label>${Kit.button({ type: "submit", variant: "quiet", label: L(lang, "احفظ الفريق", "Save team") })}</form><form method="post" action="/app/team/${b.id}/team-role"><input type="hidden" name="on" value="1">${Kit.button({ type: "submit", variant: "quiet", icon: "star", label: L(lang, "خليه تيم ليد", "Make team lead") })}</form>`;
}

/** The agency owner moves a member between broker, manager and data entry (Team.changeRole; team lead has its own form). */
function roleForm(b, lang, viewer = null) {
  const choices = ["broker", "manager", "data_entry"].filter((r) => r !== b.role && (r !== "data_entry" || can(viewer, "dataEntry")));
  const options = choices.map((r) => html`<option value="${r}">${L(lang, ROLE_LABEL[r][0], ROLE_LABEL[r][1])}</option>`);
  return html`<form method="post" action="/app/team/${b.id}/role" class="row" data-confirm="${L(lang, "متأكد؟ الدور هيتغير فورًا.", "Sure? The role changes right away.")}"><label>${L(lang, "غيّر الدور", "Change role")} <select name="role">${options}</select></label>${Kit.button({ type: "submit", variant: "quiet", label: L(lang, "احفظ الدور", "Save role") })}</form>`;
}

function memberCard(b, lang, speed, today, now, viewer = null, teamLeads = []) {
  const photo = Supabase.photoUrl(b.avatar_path);
  const initials = lang === "en" ? [...b.name.trim()].slice(0, 2).join("").toUpperCase() : [...b.name.trim()][0];
  const avatar = hidesAvatar(b.role) ? "" : photo ? html`<img class="ui-avatar" src="${photo}" alt="" width="32" height="32" loading="lazy">` : html`<span class="ui-avatar" aria-hidden="true">${initials}</span>`;
  const lead = b.role === "broker" ? teamLeads.find((t) => t.id === b.team_lead_id) : null;
  const status = !b.is_active ? ["bad", L(lang, "موقوف", "Suspended")] : !b.telegram && b.link_until ? ["warn", L(lang, "مدعو", "Invited")] : ["ok", L(lang, "شغال", "Active")];  // Invited = link sent, not yet used; members on web/app only have no link and are Active.
  return html`<li class="ui-card ui-entity ui-member" data-broker="${b.id}" data-active="${b.is_active ? "1" : "0"}">
  <div class="ui-entity-top">${avatar}<div><h3><b>${b.name}</b></h3><div class="ui-row"><span class="ui-pill">${ROLE_LABEL[b.role] ? L(lang, ROLE_LABEL[b.role][0], ROLE_LABEL[b.role][1]) : b.role}</span>${lead ? html`<span class="ui-team-chip">${L(lang, "فريق ", "Team ")}${lead.name}</span>` : ""}${Rules.awayNow(b, now) ? html`<span class="ui-pill warn" data-away>${icon("sun", 14)} ${L(lang, `إجازة لحد ${cairoDay(b.away_until)}`, `away until ${cairoDay(b.away_until)}`)}</span>` : ""}</div></div><span class="ui-dot ${status[0]}">${status[1]}${!b.is_active && b.deactivated_at ? ` ${when(b.deactivated_at)}` : ""}</span></div>
  <dl class="ui-facts ui-member-facts">
    <div><dt>Telegram</dt><dd>${b.telegram ? html`${icon("check", 16)}<span class="sr-only">${L(lang, "متوصل", "Connected")}</span>` : b.link_until ? html`<span class="muted">${L(lang, `لينك لحد ${when(b.link_until)}`, `link until ${when(b.link_until)}`)}</span>` : "—"}</dd></div>
    <div><dt>${L(lang, "آخر نشاط", "Last active")}</dt><dd dir="ltr">${when(b.last_active_at)}</dd></div>
    <div><dt>${L(lang, "سرعة الرد", "Speed to lead")}</dt><dd data-speed>${speedCell(speed.get(b.id), lang)}</dd></div>
  </dl>
  ${b.canManage === false ? "" : html`${b.is_active && !b.telegram || !b.is_active ? html`<div class="ui-entity-acts m-actions">
  ${b.is_active && !b.telegram ? html`<form method="post" action="/app/team/${b.id}/link">${Kit.button({ type: "submit", variant: "quiet", icon: "link", label: L(lang, "لينك جديد", "New link") })}</form>` : ""}
  ${b.is_active || !b.phone_number ? "" : html`<form method="post" action="/app/team/${b.id}/undo-deactivate">${Kit.button({ type: "submit", icon: "undo", label: L(lang, "رجّعه ومعاه الليدز اللي لسه محدش استلمها", "Restore with leads nobody has taken") })}</form>`}
  ${b.is_active || b.phone_number ? "" : html`<p class="ui-muted">${errorText("number_moved", lang)}</p>`}
  </div>` : ""}
  <details class="member-manage"><summary>${L(lang, b.is_active ? "إدارة العضو" : "خيارات العضو", b.is_active ? "Manage member" : "Member options")}</summary>
    ${isAgencyOwner(viewer) && b.is_active && b.id !== viewer.id && ["broker", "manager", "data_entry"].includes(b.role) ? roleForm(b, lang, viewer) : ""}
    ${b.is_active && b.id !== viewer?.id && MANAGER_ROLES.includes(String(viewer?.role || "").toLowerCase()) && can(viewer, "teamLead") ? teamLeadForm(b, lang, teamLeads) : ""}
    ${memberTools(b, lang, today, viewer)}
    ${b.is_active ? html`<form method="post" action="/app/team/${b.id}/deactivate" data-confirm="${L(lang, "متأكد؟ الليدز المفتوحة هتستنى حد يستلمها.", "Sure? Open leads will wait for someone to take them.")}">${Kit.button({ type: "submit", variant: "quiet", icon: "stop", label: L(lang, "إيقاف العضو", "Deactivate member") })}</form>` : html`<form method="post" action="/app/team/${b.id}/delete" data-confirm="${L(lang, "مسح نهائي ومينفعش يتراجع. متأكد؟", "Delete for good? This cannot be undone.")}">${Kit.button({ type: "submit", variant: "quiet", danger: true, icon: "trash", label: L(lang, "مسح نهائي", "Delete for good") })}</form>`}
  </details>`}
</li>`;
}

/** The agency's notification policy: for each kind, on/off, channel, frequency, and whether it is forced for everyone. */
function policyCard({ policy, viewer, lang, notice = null }) {
  const Policy = require("../../lib/notificationPolicy");
  const owner = isAgencyOwner(viewer);
  const chOpts = [["", L(lang, "هو يختار", "They choose")], ["both", L(lang, "التطبيق والموقع", "App and website")], ["app", L(lang, "التطبيق بس", "App only")], ["web", L(lang, "الموقع بس", "Website only")]];
  const freqOpts = [["", L(lang, "هو يختار", "They choose")], ["immediate", L(lang, "فوري", "Immediately")], ["hourly", L(lang, "كل ساعة", "Hourly")], ["daily", L(lang, "يومياً ٩ الصبح", "Daily at 9")]];
  return html`<form id="notify-policy" method="post" action="/app/team/policy" class="ui-card stack ui-compact-form" data-notify-policy>
  <div class="ui-card-head"><h2>${icon("bell", 19)} ${L(lang, "الإشعارات للفريق كله", "Notifications for the whole team")}</h2></div>
  ${notice || ""}
  <p class="muted">${L(lang, "اختار لكل إشعار: شغّال ولا مقفول، القناة، والتكرار. لو قفلته «للفريق كله»، الكل بياخده زي ما انت مختار ومش هيقدر يغيّره. لو سايبه «هو يختار»، كل واحد يضبطه لنفسه من الإعدادات.", "For each notification: on or off, the channel, and how often. Force it for everyone and nobody can change it; leave it to the team and each person sets it in Settings. Urgent ones (assigned leads, due follow-ups and showings, hot clients, manager alerts) are always on and immediate.")}</p>
  <div class="scroll"><table class="notify-options"><thead><tr><th>${L(lang, "الإشعار", "Notification")}</th><th>${L(lang, "شغّال", "On")}</th><th>${L(lang, "القناة", "Channel")}</th><th>${L(lang, "التكرار", "How often")}</th><th>${L(lang, "للفريق كله", "Force for everyone")}</th></tr></thead><tbody>
  ${Notifications.KINDS.map((k) => {
    const e = policy[k] || {};
    const urgent = Policy.isUrgent(k);
    const lockedByOwner = e.lock === "owner" && !owner;
    const dis = lockedByOwner ? html` disabled` : "";
    return html`<tr data-policy-row="${k}"><td>${Notifications.KIND_LABELS[k][lang === "en" ? 1 : 0]}${urgent ? html` <span class="muted ui-small">(${L(lang, "دايماً فوري", "always immediate")})</span>` : ""}${lockedByOwner ? html` <span class="muted ui-small">${icon("lock", 16)} ${L(lang, "المالك قفله", "locked by the owner")}</span>` : ""}</td>
    <td>${urgent ? html`<span class="muted ui-small">${L(lang, "دايماً", "Always")}</span>` : html`<select name="on_${k}"${dis}><option value="">${L(lang, "هو يختار", "They choose")}</option><option value="1"${e.on === true ? html` selected` : ""}>${L(lang, "شغّال", "On")}</option><option value="0"${e.on === false ? html` selected` : ""}>${L(lang, "مقفول", "Off")}</option></select>`}</td>
    <td><select name="ch_${k}"${dis}${e.on === false ? html` disabled` : ""}>${chOpts.map(([v, t]) => html`<option value="${v}"${(e.channel === "app" ? "web" : e.channel || "") === v ? html` selected` : ""}>${t}</option>`)}</select></td>
    <td>${urgent ? html`<span class="muted ui-small">${L(lang, "فوري", "Immediately")}</span>` : html`<select name="fq_${k}"${dis}${e.on === false ? html` disabled` : ""}>${freqOpts.map(([v, t]) => html`<option value="${v}"${(e.frequency || "") === v ? html` selected` : ""}>${t}</option>`)}</select>`}</td>
    <td><input type="checkbox" name="lock_${k}" value="1"${e.lock && !lockedByOwner ? html` checked` : ""}${dis}${!owner && e.lock === "owner" ? html` disabled` : ""}></td></tr>`;
  })}
  </tbody></table></div>
  ${Kit.button({ type: "submit", label: L(lang, "احفظ", "Save") })}
</form>`;
}

/** The owner's choice below the agency tier: everyone acts as a broker (shared) or owner and brokers with the owner's switches (structured). */
function styleCard(viewer, lang) {
  const ws = viewer?.workspace;
  if (!ws || ws.mode === "agency" || !isAgencyOwner(viewer)) return "";
  const on = (v) => (ws.teamWorkflowConfigured && ws.teamStyle === v ? html` checked` : "");
  return html`<form method="post" action="/app/team/style" class="ui-card stack ui-compact-form" id="team-style" data-team-style>
  <div class="ui-card-head"><h2>${icon("settings", 19)} ${L(lang, "طريقة شغل الفريق", "How the team works")}</h2></div>
  ${ws.teamWorkflowConfigured ? "" : html`<p data-style-setup>${L(lang, "اختار طريقة شغل الفريق واحفظها لتفعيلها.", "Choose how your team works and save to activate it.")}</p>`}
  <label class="ui-setting-option"><input type="radio" name="style" required value="shared"${on("shared")}><span>${L(lang, "فريق مشترك", "Shared team")}<small>${L(lang, "كل البروكرز بيشوفوا كل الوحدات والليدز ويقدروا يشتغلوا عليهم زي بعض.", "Every broker sees all units and leads and can work on them equally.")}</small></span></label>
  <label class="ui-setting-option"><input type="radio" name="style" value="structured"${on("structured")}><span>${L(lang, "المالك بيدير الصلاحيات", "Owner-managed access")}<small>${L(lang, "إنت بتتحكم مين يشوف بيانات المُلّاك والليدز ومين يعدّل الوحدات من إعدادات الشركة.", "You control who sees owner details and leads and who edits units from Agency settings.")}</small></span></label>
  ${Kit.button({ type: "submit", label: L(lang, "احفظ", "Save") })}
</form>`;
}

/** tab: 0 the team (default), 1 the lead rules (opened after saving one). */
function teamPage({ team, lang, rules, speed, routing, viewer = null, notice = null, link = null, tab = 0, now = new Date(), policy = {}, invite = null }) {
  const today = cairoDay(now);
  const active = team.filter((b) => b.is_active).length;
  return html`<div class="team-page"><header class="team-heading">${Kit.pageHeading({ title: L(lang, "الفريق", "Team"), description: L(lang, `${active} عضو شغال${active === 1 ? "" : "ين"} · ظبّط توزيع الليدز وصلاحيات الفريق من هنا.`, `${active} active member${active === 1 ? "" : "s"} · Manage member access and lead routing here.`) })}</header>
${notice}
${link || ""}
${styleCard(viewer, lang)}
${tabs("team_tab", [
  [L(lang, `الفريق (${active})`, `Team (${active})`), html`<section class="ui-card invite" id="invite-member">
  <div class="team-section-head"><div><h2>${L(lang, "أعضاء الفريق", "Team members")}</h2><p class="muted">${L(lang, "حالة الحساب والدور والفريق وآخر نشاط لكل عضو.", "Account status, role, team and recent activity for each member.")}</p></div>${Kit.toggle({ label: L(lang, "إضافة عضو", "Add member"), glyph: "user-plus", main: true, small: false, open: team.length <= 1 || Boolean(invite), body: html`
  <form method="post" action="/app/team/invite" class="stack ui-compact-form">
  <label>${L(lang, "الاسم", "Name")} <input name="name" required maxlength="80" value="${invite?.name || ""}"></label>
  ${phoneField(lang, { name: "phone", label: L(lang, "الموبايل", "Mobile"), value: invite?.phone, required: true })}
  <label>${L(lang, "الدور", "Role")} <select name="role"><option value="broker"${invite?.role === "broker" ? raw(" selected") : ""}>${L(lang, "بروكر", "Broker")}</option>${isAgencyOwner(viewer) ? html`<option value="manager">${L(lang, "مدير", "Manager")}</option>` : ""}${can(viewer, "teamLead") ? html`<option value="team_lead">${L(lang, "تيم ليد", "Team lead")}</option>` : ""}${can(viewer, "dataEntry") ? html`<option value="data_entry">${L(lang, "مدخل بيانات", "Data entry")}</option>` : ""}</select></label>
  <label>${L(lang, "لغة البوت", "Bot language")} <select name="lang"><option value="ar">العربية</option><option value="en"${invite?.lang === "en" ? raw(" selected") : ""}>English</option></select></label>
  ${Kit.button({ type: "submit", label: L(lang, "ضيف واعمل لينك تيليجرام", "Add and make a Telegram link") })}
  </form>
  ` })}</div>
  <ul class="members">${team.filter((b) => b.is_active).map((b) => memberCard(b, lang, speed, today, now, viewer, team.filter((t) => t.role === "team_lead" && t.is_active)))}</ul>
  ${active === 0 ? html`<p class="ui-card guided-empty">${L(lang, "مفيش أعضاء شغالين دلوقتي. تقدر تدعو عضو جديد أو تراجع الموقوفين.", "No active members yet. Invite someone or review deactivated members.")}</p>` : ""}
<p class="muted">${L(lang, "الإيقاف بيقفل دخوله فوراً وبيرجّع الليدز بتاعه للمديرين. الموقوفين في تاب «الموقوفين»: تقدر ترجّعهم أو تمسحهم نهائي.", "Deactivating signs them out at once and returns their leads to the managers. Deactivated members are in the Deactivated tab, where you can bring them back or delete them for good.")}</p>
<p class="muted">${L(lang, "سرعة الرد: متوسط الدقايق من ما الليد يتسلم لحد أول مكالمة، للليدز اللي حد تاني سلّمهم.", "Speed to lead: median minutes from a lead being given to the first contact, for leads someone else gave them.")}</p>`],
  [L(lang, "توزيع الليدز والقواعد", "Lead rules"), html`${can(viewer, "leadRouting") ? routingCard(routing, lang) : ""}${can(viewer, "leadRules") ? rulesCard(rules, lang) : ""}${isAgencyOwner(viewer) ? collaborationCard(lang, viewer?.workspace) : ""}${policyCard({ policy, viewer, lang })}`],
  [L(lang, `الموقوفين (${team.length - active})`, `Deactivated (${team.length - active})`), html`<section class="team-section-head"><div><h2>${L(lang, "الأعضاء الموقوفين", "Deactivated members")}</h2><p class="muted">${L(lang, "تقدر ترجّع الحساب أو تمسحه نهائيًا لو ملوش صفقات أو وحدات.", "Restore an account or permanently remove it if it has no deals or listings.")}</p></div></section><ul class="members">${team.filter((b) => !b.is_active).map((b) => memberCard(b, lang, speed, today, now, viewer, []))}</ul>${team.length === active ? html`<p class="ui-card guided-empty">${L(lang, "مفيش أعضاء موقوفين.", "No deactivated members.")}</p>` : ""}`]
], { open: tab, cls: "ui-panel-tabs" })}</div>`;
}

/** The team lead's read-only team page. */
function teamBoardPage(board, lang) {
  return html`<div class="team-page team-board"><header class="team-heading">${Kit.pageHeading({ title: L(lang, "الفريق", "Team"), description: L(lang, "تابع الليدز المفتوحة والمتأخرة والمطلوبة النهارده لكل عضو.", "Review open, overdue and due today leads for each member.") })}</header>
<ul class="members">${board.map((m) => html`<li class="ui-card team-board-member"><div><h3>${m.name}${m.me ? html` <span class="ui-pill info">${L(lang, "أنت", "You")}</span>` : ""}${m.away ? html` <span class="ui-pill warn">${L(lang, "غايب", "Away")}</span>` : ""}</h3></div><dl class="ui-facts"><div><dt>${L(lang, "مفتوح", "Open")}</dt><dd>${m.open}</dd></div><div><dt>${L(lang, "متأخر", "Overdue")}</dt><dd>${m.overdue}</dd></div><div><dt>${L(lang, "مطلوب النهارده", "Due today")}</dt><dd>${m.soon}</dd></div></dl></li>`)}</ul>
<p class="muted">${L(lang, "العدد بيشمل الليدز اللي تقدر تشوفهم بس.", "Counts cover only the leads you may see.")}</p></div>`;
}

function register(web, { pool, page }) {
  const forbidden = (req, res) => res.status(403).type("text/plain").send(errorText("forbidden", langOf(req)));
  const render = async (req, res, extra = {}, status = 200) => {
    const lang = langOf(req);
    const team = await Team.listTeam(pool, req.session.broker);
    if (!team) return forbidden(req, res);
    const rules = await LeadRules.getRules(pool, req.session.broker.agency_id);
    const speed = await LeadRules.speedToLead(pool, req.session.broker.agency_id, { waitMinutes: rules.wait_minutes });
    const routing = await LeadRules.routingList(pool, req.session.broker.agency_id);
    const policy = Policy.policyOf((await pool.query("SELECT notify_policy FROM agencies WHERE id = $1", [req.session.broker.agency_id])).rows[0]);
    return page(req, res, { title: L(lang, "الفريق", "Team"), nav: "settings", body: teamPage({ team, lang, rules, speed, routing, viewer: req.session.broker, policy, ...extra }) }, status);
  };
  const bad = (code, lang) => Kit.notice({ tone: "bad", text: errorText(code, lang) });

  // A team lead sees their own team, read only: who is on it and each person's open, overdue and due-today leads.
  // From Home's "brokers without updates": say who they are.
  const quietNotice = async (req) => {
    if (req.query.quiet !== "1") return "";
    const lang = langOf(req);
    const names = await require("../../services/today").quietBrokerNames(pool, req.session.broker);
    return names.length ? Kit.notice({ tone: "warn", data: { "quiet-brokers": true }, title: L(lang, "من غير تحديث من 48 ساعة", "No updates in 48 hours"), text: names.join(L(lang, "، ", ", ")) }) : "";
  };
  web.get("/team", async (req, res) => {
    const quiet = await quietNotice(req);
    if (!require("../../lib/authz").isTeamLead(req.session.broker)) return render(req, res, quiet ? { notice: quiet } : {});
    const lang = langOf(req);
    const board = await Team.teamBoard(pool, req.session.broker);
    return page(req, res, { title: L(lang, "الفريق", "Team"), nav: "settings", body: html`${quiet}${teamBoardPage(board, lang)}` });
  });

  web.post("/team/invite", async (req, res) => {
    const lang = langOf(req);
    const manager = req.session.broker;
    if (!MANAGER_ROLES.includes(String(manager.role || "").toLowerCase())) return forbidden(req, res);
    const rl = await RateLimit.hit(pool, `team_invite:agency:${manager.agency_id}`, INVITES);
    if (!rl.allowed) return render(req, res, { notice: bad("rate", lang) }, 429);
    const r = await Team.invite(pool, manager, { name: req.body.name, phone: req.body.phone, role: req.body.role, lang: req.body.lang, samePerson: req.body.same_person });
    if (r.error === "former_member") return render(req, res, { notice: formerChoice(r.name, req.body, req.session.csrf, lang) }, 409);
    if (r.error === "seats" && isAgencyOwner(manager)) {
      const seats = (await require("../../services/billing").allowance(pool, manager.agency_id)).seats.limit;
      return render(req, res, { notice: upgradeCard(lang, seats), invite: { name: String(req.body.name || "").slice(0, 80), phone: String(req.body.phone || "").slice(0, 20), role: req.body.role, lang: req.body.lang } }, 402);
    }
    if (r.error) return render(req, res, { notice: bad(r.error, lang), invite: { name: String(req.body.name || "").slice(0, 80), phone: String(req.body.phone || "").slice(0, 20), role: req.body.role, lang: req.body.lang } }, ["forbidden", "rank"].includes(r.error) ? 403 : 400);
    if (r.pending) return render(req, res, { link: joinCard(r.broker, r.url, req.session.agency.name, lang) });
    const notice = Kit.notice({ tone: "ok", text: html`${r.created ? L(lang, `اتضاف ${r.broker.name}.`, `${r.broker.name} added.`) : L(lang, `${r.broker.name} رجع للفريق.`, `${r.broker.name} is back on the team.`)}${r.noBot ? html` ${errorText("no_bot", lang)}` : ""}` });
    return render(req, res, { notice, link: r.url ? linkCard(r.broker, r.url, req.session.agency.name, lang, await SigninChannels.channels(pool)) : null });
  });

  // Use the same seat allowance as the transactional invite check.
  web.get("/add-teammate", async (req, res, next) => {
    if (!isAgencyOwner(req.session.broker)) return next();
    const lang = langOf(req);
    const { seats } = await require("../../services/billing").allowance(pool, req.session.broker.agency_id);
    if (seats.used < seats.limit) return render(req, res, { invite: {} });
    return page(req, res, { title: L(lang, "ضيف زميل", "Add a teammate"), nav: "settings", body: html`<div class="team-page"><header class="team-heading">${Kit.pageHeading({ title: L(lang, "إضافة عضو", "Add a teammate") })}</header>${upgradeCard(lang, seats.limit)}</div>` });
  });

  // Owner only: how a team below the agency tier works (services/team.js setTeamStyle).
  web.post("/team/style", async (req, res) => {
    const lang = langOf(req);
    const r = await Team.setTeamStyle(pool, req.session.broker, String(req.body.style || ""));
    if (r.error) return render(req, res, { notice: bad(r.error, lang) }, r.error === "forbidden" ? 403 : 400);
    req.session.broker.workspace = await require("../../lib/workspace").stateOf(pool, req.session.broker.agency_id, { role: req.session.broker.role }).catch(() => req.session.broker.workspace);
    return render(req, res, { notice: Kit.notice({ tone: "ok", text: L(lang, "اتحفظ.", "Saved.") }) });
  });
  web.post("/team/collaboration", async (req, res) => {
    const { body } = req;
    const switches = {};
    for (const key of ["brokersWorkSharedLeads", "brokersEditColleagueUnits"]) {
      if (body.complete === "1" || body[key] !== undefined) switches[key] = body[key] === "1";
    }
    const result = await Team.setCollaboration(pool, req.session.broker, switches);
    if (result.error) return res.status(403).send(errorText(result.error, langOf(req)));
    return res.redirect(303, "/app/team");
  });

  // Owner only: move a broker to manager, or a manager back to broker. Logged for the agency.
  web.post("/team/:id/team-role", async (req, res) => {
    const lang = langOf(req);
    if (!/^[0-9a-f-]{36}$/i.test(req.params.id)) return render(req, res, { notice: bad("not_found", lang) }, 404);
    const r = await Team.setTeamLeadRole(pool, req.session.broker, req.params.id, req.body.on === "1");
    if (r.error) return render(req, res, { notice: bad(r.error, lang) }, r.error === "forbidden" ? 403 : 400);
    logOperation(pool, { agency_id: req.session.broker.agency_id, broker_id: req.session.broker.id, operation_type: "team_lead_role", metadata: { broker_id: r.broker.id, from: r.from, to: r.to } });
    return render(req, res, { notice: Kit.notice({ tone: "ok", text: html`${L(lang, `${r.broker.name} بقى ${r.to === "team_lead" ? "تيم ليد" : "بروكر"}.`, `${r.broker.name} is now ${r.to === "team_lead" ? "a team lead" : "a broker"}.`)}` }) });
  });

  web.post("/team/:id/team", async (req, res) => {
    const lang = langOf(req);
    if (!/^[0-9a-f-]{36}$/i.test(req.params.id)) return render(req, res, { notice: bad("not_found", lang) }, 404);
    const r = await Team.setTeam(pool, req.session.broker, req.params.id, /^[0-9a-f-]{36}$/i.test(String(req.body.team_lead_id || "")) ? req.body.team_lead_id : null);
    if (r.error) return render(req, res, { notice: bad(r.error, lang) }, r.error === "forbidden" ? 403 : 400);
    return render(req, res, { notice: Kit.notice({ tone: "ok", text: L(lang, "الفريق اتحفظ.", "Team saved.") }) });
  });

  web.post("/team/:id/role", async (req, res) => {
    const lang = langOf(req);
    const owner = req.session.broker;
    if (!isAgencyOwner(owner)) return forbidden(req, res);
    try {
      await Audit.recordStrict(pool, { agencyId: owner.agency_id, brokerId: owner.id, action: "team_role_change", targetType: "broker", targetId: req.params.id, payload: { role: String(req.body.role || "") } });
    } catch {
      return render(req, res, { notice: bad("audit", lang) }, 503);
    }
    const r = await Team.changeRole(pool, owner, req.params.id, String(req.body.role || ""));
    if (r.error) return render(req, res, { notice: bad(r.error, lang) }, r.error === "forbidden" ? 403 : 400);
    logOperation(pool, { agency_id: owner.agency_id, broker_id: owner.id, operation_type: "team_role_change", metadata: { broker_id: r.broker.id, from: r.from, to: r.to } });
    const notice = Kit.notice({ tone: "ok", text: html`${L(lang, `${r.broker.name} بقى ${ROLE_LABEL[r.to][0]}.`, `${r.broker.name} is now: ${ROLE_LABEL[r.to][1]}.`)}` });
    return render(req, res, { notice });
  });

  web.post("/team/:id/link", async (req, res) => {
    const lang = langOf(req);
    if (!/^[0-9a-f-]{36}$/i.test(req.params.id)) return render(req, res, { notice: bad("not_found", lang) }, 404);
    if (!MANAGER_ROLES.includes(String(req.session.broker.role || "").toLowerCase())) return forbidden(req, res);
    const rl = await RateLimit.hit(pool, `team_link:agency:${req.session.broker.agency_id}`, LINKS);
    if (!rl.allowed) return render(req, res, { notice: bad("rate", lang) }, 429);
    const r = await Team.startLinkFor(pool, req.session.broker, req.params.id);
    if (r.error) return render(req, res, { notice: bad(r.error, lang) }, ["forbidden", "rank"].includes(r.error) ? 403 : 400);
    const { rows } = await pool.query("SELECT id, name, phone_number, preferred_lang FROM brokers WHERE id = $1", [r.broker.id]);
    return render(req, res, { link: linkCard(rows[0], r.url, req.session.agency.name, lang, await SigninChannels.channels(pool)) });
  });

  web.post("/team/rules", async (req, res) => {
    const lang = langOf(req);
    const r = await LeadRules.saveRules(pool, req.session.broker, req.body);
    if (r.error) return render(req, res, { tab: 1, notice: bad(r.field || r.error, lang) }, r.error === "forbidden" ? 403 : 400);
    const msg = r.rules.enabled
      ? L(lang, `القاعدة شغالة: ${r.rules.wait_minutes} دقيقة في ساعات الشغل.`, `The rule is on: ${r.rules.wait_minutes} minutes in working hours.`)
      : L(lang, "اتحفظت؛ القاعدة مقفولة.", "Saved; the rule is off.");
    return render(req, res, { tab: 1, notice: Kit.notice({ tone: "ok", text: msg }) });
  });

  web.post("/team/routing", async (req, res) => {
    const lang = langOf(req);
    const r = await LeadRules.saveRouting(pool, req.session.broker, { roundRobin: req.body.round_robin === "on", order: req.body.order });
    if (r.error) return render(req, res, { tab: 1, notice: bad(r.error, lang) }, r.error === "forbidden" ? 403 : 400);
    const msg = r.routing.round_robin
      ? L(lang, "اتحفظ: الليدز الجديدة بيتوزعوا بالترتيب ده.", "Saved: new leads go round in this order.")
      : L(lang, "اتحفظ: التوزيع بالدور مقفول؛ الليدز الجديدة بيفضلوا مع المديرين.", "Saved: round robin is off; new leads stay with the managers.");
    return render(req, res, { tab: 1, notice: Kit.notice({ tone: "ok", text: msg }) });
  });

  web.post("/team/:id/away", async (req, res) => {
    const lang = langOf(req);
    if (!/^[0-9a-f-]{36}$/i.test(req.params.id)) return render(req, res, { notice: bad("not_found", lang) }, 404);
    const r = await LeadRules.setAway(pool, req.session.broker, req.params.id, String(req.body.until || "").trim() || null);
    if (r.error) return render(req, res, { notice: bad(r.error, lang) }, r.error === "forbidden" ? 403 : 400);
    const msg = r.broker.away_until
      ? L(lang, `${r.broker.name} في إجازة لحد ${cairoDay(r.broker.away_until)}: مفيش ليدز جديدة، وتذكيراته بتروح للمديرين.`, `${r.broker.name} is away until ${cairoDay(r.broker.away_until)}: no new leads, and their reminders go to the managers.`)
      : L(lang, `${r.broker.name} رجع.`, `${r.broker.name} is back.`);
    return render(req, res, { notice: Kit.notice({ tone: "ok", text: msg }) });
  });

  web.post("/team/:id/target", async (req, res) => {
    const lang = langOf(req);
    if (!/^[0-9a-f-]{36}$/i.test(req.params.id)) return render(req, res, { notice: bad("not_found", lang) }, 404);
    const r = await Targets.setTarget(pool, req.session.broker, req.params.id, { deals: req.body.deals, commission: req.body.commission });
    if (r.error) return render(req, res, { notice: bad(r.error, lang) }, r.error === "forbidden" ? 403 : 400);
    return render(req, res, { notice: Kit.notice({ tone: "ok", text: html`${L(lang, `هدف ${r.broker.name} اتحفظ.`, `${r.broker.name}'s target saved.`)}` }) });
  });

  web.post("/team/:id/commission-rate", async (req, res) => {
    const lang = langOf(req);
    const r = await DealMoney.brokerRate(pool, req.session.broker, req.params.id, req.body || {});
    if (r.error) return render(req, res, { notice: bad(r.error, lang) }, r.error === "forbidden" ? 403 : 400);
    return res.redirect(303, "/app/team");
  });
  web.post("/team/:id/money-permission", async (req, res) => {
    const result = await DealMoney.setMoneyPermission(pool, req.session.broker, req.params.id, req.body.enabled === "1");
    if (result.error) return render(req, res, { notice: bad(result.error, langOf(req)) }, 403);
    return res.redirect(303, "/app/team");
  });


  // The agency's notification policy (owner and managers). A manager cannot change what the owner locked.
  web.post("/team/policy", async (req, res) => {
    const lang = langOf(req);
    const actor = req.session.broker;
    if (!MANAGER_ROLES.includes(String(actor.role || "").toLowerCase())) return forbidden(req, res);
    const current = Policy.policyOf((await pool.query("SELECT notify_policy FROM agencies WHERE id = $1", [actor.agency_id])).rows[0]);
    const changes = {};
    for (const k of Notifications.KINDS) {
      // A manager's form leaves the owner's locked rows out: they are not theirs to change.
      if (current[k]?.lock === "owner" && !isAgencyOwner(actor)) continue;
      const lock = req.body[`lock_${k}`] === "1" ? (isAgencyOwner(actor) ? "owner" : "manager") : null;
      const on = req.body[`on_${k}`] === "1" ? true : req.body[`on_${k}`] === "0" ? false : undefined;
      const channel = req.body[`ch_${k}`] || undefined;
      const frequency = req.body[`fq_${k}`] || undefined;
      const any = lock || on !== undefined || channel || frequency;
      changes[k] = any ? { on, channel, frequency, lock } : null;
    }
    const merged = Policy.merge(current, actor, changes);
    if (merged.error) {
      const msg = merged.error === "owner_locked" ? L(lang, "المالك قفل إشعار واحد أو أكتر؛ مش هتقدر تغيّره.", "The owner has locked one or more of these; you can't change them.") : L(lang, "فيه إعداد مش صح.", "A setting is not valid.");
      return render(req, res, { notice: bad(msg, lang), tab: 1 }, 400);
    }
    await pool.query("UPDATE agencies SET notify_policy = $2::jsonb WHERE id = $1", [actor.agency_id, JSON.stringify(merged.policy)]);
    logOperation(pool, { agency_id: actor.agency_id, broker_id: actor.id, operation_type: "notify_policy", metadata: { kinds: Object.keys(changes).length } });
    return render(req, res, { tab: 1, notice: Kit.notice({ tone: "ok", text: L(lang, "الإشعارات اتحفظت للفريق كله.", "Notifications saved for the whole team.") }) });
  });

  web.post("/team/:id/reactivate", async (req, res) => {
    const lang = langOf(req);
    if (!/^[0-9a-f-]{36}$/i.test(req.params.id)) return render(req, res, { notice: bad("not_found", lang), tab: 2 }, 404);
    const r = await Team.reactivate(pool, req.session.broker, req.params.id);
    if (r.error) return render(req, res, { notice: bad(r.error, lang), tab: 2 }, ["forbidden", "rank"].includes(r.error) ? 403 : 400);
    return render(req, res, { notice: Kit.notice({ tone: "ok", text: html`${L(lang, `${r.broker.name} رجع للفريق.`, `${r.broker.name} is back on the team.`)}` }) });
  });

  // Permanent delete of a deactivated member. Audited first; refused when they still own deals or listings.
  web.post("/team/:id/delete", async (req, res) => {
    const lang = langOf(req);
    const m = req.session.broker;
    if (!/^[0-9a-f-]{36}$/i.test(req.params.id)) return render(req, res, { notice: bad("not_found", lang), tab: 2 }, 404);
    if (!MANAGER_ROLES.includes(String(m.role || "").toLowerCase())) return forbidden(req, res);
    try {
      await Audit.recordStrict(pool, { agencyId: m.agency_id, brokerId: m.id, action: "team_member_delete", targetType: "broker", targetId: req.params.id, payload: {} });
    } catch {
      return render(req, res, { notice: bad("audit", lang), tab: 2 }, 503);
    }
    const r = await Team.remove(pool, m, req.params.id);
    if (r.error) return render(req, res, { notice: bad(r.error, lang), tab: 2 }, ["forbidden", "rank"].includes(r.error) ? 403 : 400);
    return render(req, res, { tab: 2, notice: Kit.notice({ tone: "ok", text: html`${L(lang, `${r.broker.name} اتمسح نهائي.`, `${r.broker.name} was deleted.`)}` }) });
  });

  // Undo of a deactivation (the message's "Undo" button): the broker comes back and gets the leads that deactivation released.
  web.post("/team/:id/undo-deactivate", async (req, res) => {
    const lang = langOf(req);
    if (!/^[0-9a-f-]{36}$/i.test(req.params.id)) return render(req, res, { notice: bad("not_found", lang) }, 404);
    const r = await Team.undoDeactivate(pool, req.session.broker, req.params.id);
    if (r.error) return render(req, res, { notice: bad(r.error, lang) }, ["forbidden", "rank"].includes(r.error) ? 403 : 400);
    return render(req, res, {
      notice: Kit.notice({ tone: "ok", text: html`${L(lang, `${r.broker.name} رجع للفريق؛ ${r.restored} ليد اتسلموله تاني.`, `${r.broker.name} is back on the team; ${r.restored} lead(s) were given back.`)}` })
    });
  });

  web.post("/team/:id/deactivate", async (req, res) => {
    const lang = langOf(req);
    if (!/^[0-9a-f-]{36}$/i.test(req.params.id)) return render(req, res, { notice: bad("not_found", lang) }, 404);
    const r = await Team.deactivate(pool, req.session.broker, req.params.id);
    if (r.error) return render(req, res, { notice: bad(r.error, lang) }, ["forbidden", "rank"].includes(r.error) ? 403 : 400);
    return render(req, res, {
      notice: Kit.notice({ tone: "ok", text: html`${L(lang, "الحساب اتوقف.", "Account suspended.")} ${needSomeone(r.released, lang)}`,
        action: html`<div class="ui-row">${r.released ? Kit.button({ href: "/app/leads?broker=none", label: L(lang, "وزّعهم دلوقتي", "Assign them now"), size: "sm" }) : ""}<form method="post" action="/app/team/${r.broker.id}/undo-deactivate" class="inline"><input type="hidden" name="_csrf" value="${req.session.csrf}">${Kit.button({ label: L(lang, "رجّعه ومعاه الليدز اللي لسه محدش استلمها", "Restore with leads nobody has taken"), variant: "quiet", size: "sm", icon: "undo" })}</form></div>` })
    });
  });
}

module.exports = { register };
