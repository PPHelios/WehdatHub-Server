// domain/checklist.js — The first steps of each kind of account (no I/O): which steps, in which order, what each one says,
// and where it opens. The website's Home and the app draw the same list from here, so a step is written once.
"use strict";

const pick = (pair, lang) => pair[lang === "en" ? 1 : 0];

/** target → the website's page. The app maps the same targets to its own screens and leaves out one it doesn't know. */
const HREFS = {
  unit_new: "/app/units/new",
  units: "/app/units",
  units_no_photos: "/app/units?missingPhotos=1",
  units_missing: "/app/units/confirm?tab=details",
  lead_new: "/app/leads/new",
  leads: "/app/leads",
  leads_unassigned: "/app/leads?queue=unassigned",
  leads_late: "/app/leads?tab=overdue_calls",
  team: "/app/team",
  team_invite: "/app/team#invite-member",
  search: "/app/search",
  telegram: "/app/onboarding/telegram"
};

/** Each step: its label, one line on why, its target, and (needs) the step that has to come first. */
const STEPS = {
  unit: { label: ["ضيف أول وحدة", "Add your first unit"], why: ["بالكتابة أو بفويس، ومعاها الصور. دقيقة واحدة.", "Type it or record a voice note, and add photos. One minute."], target: "unit_new" },
  lead: { label: ["ضيف أول ليد", "Add your first lead"], why: ["اكتب طلبه، والبرنامج يطلعلك الوحدات اللي تناسبه ويفكرك تتابعه.", "Enter what they want: you get the units that fit and follow-up reminders."], target: "lead_new" },
  share: { label: ["ابعت وحدة لليد", "Send a unit to a lead"], why: ["لينك فيه الصور والتفاصيل، وتعرف امتى اتفتح.", "One link with the photos and details, and you see when it's opened."], target: "units", needs: "unit" },
  showing: { label: ["احجز معاينة", "Book a showing"], why: ["من صفحة الليد، وتوصلك تذكرة قبل الميعاد.", "From the lead's page; you get a reminder before it."], target: "leads", needs: "lead" },
  invite: { label: ["ادعي فريقك", "Invite your team"], why: ["اختار دور كل واحد، ويوصله لينك يدخل بيه.", "Pick each person's role and send them a link to join."], target: "team_invite" },
  assign: { label: ["وزّع ليد على بروكر", "Assign a lead to a broker"], why: ["البروكر يوصله تنبيه، وإنت تتابع رده.", "The broker is alerted, and you see how fast they reply."], target: "leads", needs: "lead" },
  team: { label: ["شوف فريقك", "See your team"], why: ["مين معاك وكل واحد شغال على إيه.", "Who is with you and what each one is working on."], target: "team", seen: true },
  late: { label: ["راجع المتابعات المتأخرة", "Check late follow-ups"], why: ["الليدز اللي محتاجة مكالمة النهارده.", "The leads that need a call today."], target: "leads_late", seen: true },
  lead_open: { label: ["افتح أول ليد ليك", "Open your first lead"], why: ["هتلاقي طلبه، ومرحلته، وزرار الاتصال.", "You'll find the request, the stage and the call button."], target: "leads", seen: true },
  call: { label: ["سجّل مكالمة", "Log a call"], why: ["بعد ما تكلم الليد، اختار النتيجة والمتابعة الجاية.", "After you talk to a lead, pick the result and the next follow-up."], target: "leads" },
  search: { label: ["دوّر على وحدة", "Search for a unit"], why: ["اكتب زي ما بتتكلم: «شقة 3 نوم في زايد تحت 5 مليون».", "Type the way you talk: \"3-bed apartment in Zayed under 5M\"."], target: "search" },
  photos: { label: ["ضيف صور لوحدة", "Add photos to a unit"], why: ["الوحدة اللي ليها صور بتتبعت لليد على طول.", "A unit with photos is ready to send."], target: "units_no_photos", needs: "unit" },
  details: { label: ["كمّل البيانات الناقصة", "Complete missing details"], why: ["الوحدات اللي ناقصها سعر أو مساحة أو مكان.", "Units without a price, an area or a place."], target: "units_missing", seen: true },
  telegram: { label: ["اربط تيليجرام", "Connect Telegram"], why: ["طريقة تانية تستلم بيها كود الدخول.", "A second way to get your sign-in code."], target: "telegram", optional: true }
};

const LISTS = {
  solo: ["unit", "lead", "share", "showing"],
  owner: ["invite", "unit", "lead", "assign"],
  manager: ["team", "assign", "late"],
  broker: ["lead_open", "call", "search", "share"],
  data_entry: ["unit", "photos", "details"]
};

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
 * build({ kind, done: { [step]: bool }, telegram }) → { steps, done, total, next, finished }. telegram: offer the optional
 * step (Telegram works here and this person hasn't linked it). A step whose first step is missing opens that one instead. seen: opening its page is what ticks it.
 */
function build({ kind, done = {}, telegram = false } = {}, lang = "ar") {
  const ids = [...(LISTS[kind] || LISTS.broker), ...(telegram ? ["telegram"] : [])];
  const steps = ids.map((id) => {
    const s = STEPS[id];
    const target = s.needs && !done[s.needs] ? STEPS[s.needs].target : s.target;
    return { id, label: pick(s.label, lang), why: pick(s.why, lang), target, href: HREFS[target], done: Boolean(done[id]), optional: Boolean(s.optional), seen: Boolean(s.seen) };
  });
  const main = steps.filter((s) => !s.optional);
  const count = main.filter((s) => s.done).length;
  const next = steps.find((s) => !s.done) || null;
  return { steps, done: count, total: main.length, next: next ? next.id : null, finished: count === main.length };
}

module.exports = { build, kindOf, isSeenStep, HREFS, STEPS, LISTS };
