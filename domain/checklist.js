// domain/checklist.js — The first steps of each kind of account (no I/O): which steps, in which order, what each one says,
// and where it opens. The website's Home and the app draw the same list from here, so a step is written once.
"use strict";

const pick = (pair, lang) => pair[lang === "en" ? 1 : 0];

/** target → the website's page. The app maps the same targets to its own screens and leaves out one it doesn't know. */
const HREFS = {
  unit_new: "/app/units/new",
  unit_share: "/app/units",
  units: "/app/units",
  import: "/app/import",
  units_no_photos: "/app/units?missingPhotos=1",
  units_missing: "/app/units/confirm?tab=details",
  lead_new: "/app/leads/new",
  leads: "/app/leads",
  leads_unassigned: "/app/leads?queue=unassigned",
  leads_late: "/app/leads?tab=overdue_calls",
  team: "/app/team",
  team_invite: "/app/team#invite-member",
  team_style: "/app/team#team-style",
  team_rules: "/app/team#rules",
  agency_logo: "/app/settings#brand",
  profile_photo: "/app/settings#profile-photo",
  agency_permissions: "/app/settings#who-can",
  plan_permissions: "/app/settings#billing-permissions",
  ai_credits: "/app/usage#ai-limits",
  notifications_setup: "/app/settings#push",
  fx_rates: "/app/settings#fx",
  owners: "/app/owners",
  reports: "/app/dashboard",
  search: "/app/search",
  telegram: "/app/onboarding/telegram"
};

/** Each step: its label, one line on why, its target, and (needs) the step that has to come first. */
const STEPS = {
  unit: { label: ["ضيف أول وحدة", "Add your first unit"], why: ["بالكتابة أو بفويس، ومعاها الصور. في دقايق.", "Type it or record a voice note, and add photos. Done in minutes."], target: "unit_new" },
  import: { label: ["حمّل وحداتك من إكسيل أو واتساب", "Import units from Excel or WhatsApp"], why: ["عندك وحدات كتير؟ ارفع شيت إكسيل أو شات واتساب وراجعها قبل الحفظ.", "Have lots of units? Upload an Excel sheet or WhatsApp chat and review before saving."], target: "import" },
  lead: { label: ["ضيف أول ليد", "Add your first lead"], why: ["اكتب طلبه، والبرنامج يطلعلك الوحدات اللي تناسبه ويفكرك تتابعه.", "Enter what they want: you get the units that fit and follow-up reminders."], target: "lead_new" },
  share: { label: ["ابعت وحدة لليد", "Send a unit to a lead"], why: ["لينك فيه الصور والتفاصيل، وتعرف امتى اتفتح.", "One link with the photos and details, and you see when it's opened."], target: "unit_share", needs: "unit" },
  showing: { label: ["احجز معاينة", "Book a showing"], why: ["من صفحة الليد، وتوصلك تذكرة قبل الميعاد.", "From the lead's page; you get a reminder before it."], target: "leads", needs: "lead" },
  invite: { label: ["ادعي فريقك", "Invite your team"], why: ["اختار دور كل واحد، ويوصله لينك يدخل بيه.", "Pick each person's role and send them a link to join."], target: "team_invite" },
  team_style: { label: ["اختار طريقة شغل الفريق", "Choose how your team works"], why: ["حدد هل الكل شغال كفريق مشترك ولا إنت اللي بتدير الصلاحيات.", "Decide if everyone works as a shared team or if you manage access."], target: "team_style", seen: true },
  permissions: { label: ["راجع صلاحيات الفريق", "Review team permissions"], why: ["حدد مين يشوف بيانات المُلّاك والليدز ومين يضيف ويعدّل الوحدات.", "Choose who sees owner details and leads, and who can add or edit units."], target: "agency_permissions" },
  plan_permissions: { label: ["صلاحيات المديرين في الباقة", "Set manager plan permissions"], why: ["حدد إذا المديرين يقدروا يجددوا الباقة أو يشتروا رصيد ذكاء اصطناعي.", "Decide whether managers can renew the plan or buy AI credit bundles."], target: "plan_permissions" },
  logo: { label: ["ارفع لوجو الشركة", "Upload agency logo"], why: ["بيظهر على صفحات الوحدات والفلايرز وجداول الدفع اللي بتبعتها لليدز.", "Shown on shared unit pages, flyers and payment-schedule PDFs."], target: "agency_logo", optional: true },
  profile_photo: { label: ["ضيف صورتك الشخصية", "Add your profile photo"], why: ["بتظهر جنب اسمك في الفريق وعلى لينكات الوحدات وعروض الدفع اللي بتبعتها لليدز.", "Shown next to your name in the team and on the unit links and payment offers you send to leads."], target: "profile_photo", optional: true },
  notifications: { label: ["فعّل الإشعارات على الجهاز ده", "Turn on notifications on this device"], why: ["عشان يوصلك تنبيه أول ما ينزل ليد جديد أو ييجي ميعاد متابعة.", "So you get alerted right away for new leads and due follow-ups."], target: "notifications_setup", optional: true },
  fx_rates: { label: ["ظبّط أسعار العملات", "Set exchange rates"], why: ["سعر الدولار واليورو لو بتتعامل بعملات غير الجنيه.", "Your USD and EUR rates if you price or close deals outside EGP."], target: "fx_rates", seen: true, optional: true },
  lead_routing: { label: ["ظبّط توزيع الليدز وقاعدة الرد", "Set lead routing & response rule"], why: ["حدد هل الليدز تتوزع بالدور وإيه اللي يحصل لو بروكر اتأخر في الرد.", "Choose whether leads rotate automatically and what happens on late replies."], target: "team_rules", seen: true, optional: true },
  vip_owners: { label: ["اعرف المُلّاك الـ VIP (السريين)", "Protect VIP (private) owners"], why: ["علّم أي مالك كـ VIP من صفحة المُلّاك عشان رقمه وبياناته تفضل مخفية وتبان ليك إنت بس.", "Mark an owner as VIP on the Owners page so their phone and details stay hidden from the team and visible only to you."], target: "owners", seen: true, optional: true },
  ai_credits: { label: ["ظبّط رصيد الذكاء الاصطناعي", "Set up AI credits"], why: ["اختار الرصيد يكون مشترك للفريق ولا محدد لكل بروكر، وهل المديرين يقدروا يعدّلوا الحدود.", "Choose whether AI credits are shared or capped per broker, and if managers can adjust limits."], target: "ai_credits", seen: true, optional: true },
  dashboard: { label: ["شوف لوحة المتابعة", "Review the dashboard"], why: ["تابع سرعة رد الفريق، المكالمات المتأخرة، والأهداف في مكان واحد.", "Track team response speed, late calls and targets in one place."], target: "reports", seen: true, optional: true },
  assign: { label: ["وزّع ليد على بروكر", "Assign a lead to a broker"], why: ["البروكر يوصله تنبيه، وإنت تتابع رده.", "The broker is alerted, and you see how fast they reply."], target: "leads_unassigned", needs: "lead" },
  team: { label: ["شوف فريقك", "See your team"], why: ["مين معاك وكل واحد شغال على إيه.", "Who is with you and what each one is working on."], target: "team", seen: true },
  late: { label: ["راجع المتابعات المتأخرة", "Check late follow-ups"], why: ["الليدز اللي محتاجة مكالمة النهارده.", "The leads that need a call today."], target: "leads_late", seen: true, when: "overdue" },
  lead_open: { label: ["افتح أول ليد ليك", "Open your first lead"], why: ["هتلاقي طلبه، ومرحلته، وزرار الاتصال.", "You'll find the request, the stage and the call button."], target: "leads", needs: "lead", seen: true },
  call: { label: ["سجّل مكالمة", "Log a call"], why: ["بعد ما تكلم الليد، اختار النتيجة والمتابعة الجاية.", "After you talk to a lead, pick the result and the next follow-up."], target: "leads", needs: "lead" },
  search: { label: ["دوّر على وحدة", "Search for a unit"], why: ["اكتب زي ما بتتكلم: «شقة 3 نوم في زايد تحت 5 مليون».", "Type the way you talk: \"3-bed apartment in Zayed under 5M\"."], target: "search" },
  photos: { label: ["ضيف صور لوحدة", "Add photos to a unit"], why: ["الوحدة اللي ليها صور بتتبعت لليد على طول.", "A unit with photos is ready to send."], target: "units_no_photos", needs: "unit" },
  details: { label: ["كمّل البيانات الناقصة", "Complete missing details"], why: ["الوحدات اللي ناقصها سعر أو مساحة أو مكان.", "Units without a price, an area or a place."], target: "units_missing", seen: true, when: "missing_details" },
  telegram: { label: ["اربط تيليجرام", "Connect Telegram"], why: ["طريقة تانية تستلم بيها كود الدخول.", "A second way to get your sign-in code."], target: "telegram", optional: true }
};

const LISTS = {
  solo: ["unit", "import", "lead", "share", "showing", "fx_rates", "notifications"],
  owner: ["invite", "permissions", "unit", "lead", "assign", "fx_rates", "notifications"],
  manager: ["import", "team", "assign", "late", "dashboard", "fx_rates", "notifications"],
  broker: ["lead_open", "call", "search", "share", "notifications"],
  data_entry: ["unit", "import", "photos", "details"]
};

/** The step ids for an account kind (team owners choose a team style instead of full agency permissions). */
function idsFor(kind, mode) {
  const base = LISTS[kind] || LISTS.broker;
  if (kind === "owner" && mode === "team") return base.map((id) => (id === "permissions" ? "team_style" : id));
  return base;
}

/** Which list an account gets: solo, owner (of a team), manager (and team lead), broker or data_entry. */
function kindOf(broker) {
  const role = String(broker?.role || "").toLowerCase();
  if (role === "data_entry") return "data_entry";
  if (broker?.workspace?.mode === "solo") return "solo";
  if (role === "owner") return "owner";
  return ["manager", "admin", "team_lead"].includes(role) ? "manager" : "broker";
}

/** Steps that are only opened, not done in the data: opening their page is what ticks them. */
const isSeenStep = (id) => Boolean(Object.hasOwn(STEPS, id) && STEPS[id].seen);

/**
 * build({ kind, mode, done: { [step]: bool }, telegram, ready, firstUnitCode }) → { steps, done, total, next, finished }.
 * telegram: offer the optional step. ready: optional map hiding steps whose target screen would be empty (e.g. overdue, missing_details).
 */
function build({ kind, mode = null, done = {}, telegram = false, ready = null, firstUnitCode = null } = {}, lang = "ar") {
  const ids = [...idsFor(kind, mode), ...(telegram ? ["telegram"] : [])]
    .filter((id) => !ready || !STEPS[id].when || ready[STEPS[id].when] || done[id]);
  const steps = ids.map((id) => {
    const s = STEPS[id];
    const target = s.needs && !done[s.needs] ? STEPS[s.needs].target : s.target;
    const isShareUnit = target === "unit_share" && firstUnitCode;
    const href = isShareUnit ? `/app/units/${encodeURIComponent(firstUnitCode)}?highlight=share` : HREFS[target];
    return {
      id,
      label: pick(s.label, lang),
      why: pick(s.why, lang),
      target,
      href,
      ...(isShareUnit ? { unitCode: firstUnitCode } : {}),
      done: Boolean(done[id]),
      optional: Boolean(s.optional),
      seen: Boolean(s.seen)
    };
  });
  const main = steps.filter((s) => !s.optional);
  const count = main.filter((s) => s.done).length;
  const next = steps.find((s) => !s.done) || null;
  return { steps, done: count, total: main.length, next: next ? next.id : null, finished: count === main.length };
}

module.exports = { build, kindOf, isSeenStep, idsFor, HREFS, STEPS, LISTS };
