// web/views/ownerText.js — The words of the app owner's pages, the same as in the phone app (apps/mobile/src/ownerDashText.ts), and
// how their numbers read. The tiles' names are services/ownerToday.js LABELS, so the weekly message says them the same way.
"use strict";

const Plans = require("../../domain/plans");
const { arCount } = require("../../domain/arabicCount");
const { LABELS } = require("../../services/ownerToday");
const { L } = require("../../lib/copy");

const WORDS = {
  agencies: ["الشركات", "Agencies"],
  problems: ["المشاكل", "Problems"],
  agency: ["الشركة", "Agency"],
  noData: ["لسه مفيش بيانات كفاية", "Not enough data yet"],
  of: ["{a} من {b}", "{a} of {b}"],
  noTarget: ["من غير هدف", "No target"],
  target: ["الهدف {n}", "Target {n}"],
  same: ["زي ما هو", "No change"],
  points: ["{n} نقطة", "{n} pts"],
  x_collected: ["اتحصّل {n}", "Collected {n}"],
  x_paying: ["{a} جديدة · {b} مشيت", "{a} new · {b} lost"],
  x_people: ["{a} النهارده · {b} الشهر ده", "{a} today · {b} this month"],
  x_active: ["من {n} نشطين", "of {n} active"],
  x_down: ["{n} دقيقة واقفة", "{n} min down"],
  x_watch: ["{n} محتاجين متابعة", "{n} more to watch"],
  vsMonth: ["عن الشهر اللي فات", "from last month"],
  vsWeek: ["عن الأسبوع اللي فات", "from last week"],
  vsBefore: ["عن الفترة اللي فاتت", "from the period before"],
  tone_good: ["كويس", "Good"],
  tone_warn: ["قرّب من الهدف", "Close to target"],
  tone_bad: ["محتاج تدخّل", "Needs attention"],
  needsYou: ["محتاجينك", "Needs you"],
  needsNone: ["مفيش حاجة مستنياك دلوقتي.", "Nothing is waiting for you."],
  trend: ["آخر 12 شهر", "Last 12 months"],
  trendCollected: ["المتحصّل", "Collected"],
  trendMonthly: ["القيمة الشهرية", "Monthly value"],
  need_maintenance: ["وضع الصيانة لسه شغال", "Maintenance is still on"],
  need_quota: ["شركات رصيدها قرب يخلص", "Agencies running out of credits"],
  need_backup: ["النسخة الاحتياطية متأخرة أو مش مقروءة", "Backup is old or unreadable"],
  oldestWait: ["أقدم واحد مستني من {d}", "oldest waiting {d}"],
  need_payments: ["مدفوعات مستنية التأكيد", "Payments to confirm"],
  need_creditRequests: ["طلبات رصيد", "Credit requests"],
  need_endingSoon: ["تجارب قربت تخلص", "Trials ending soon"],
  need_lapsed: ["اشتراكات خلصت", "Plans that ended"],
  need_aiHigh: ["تكلفة الذكاء الاصطناعي عالية", "High AI cost"],
  need_signups: ["تسجيلات جديدة", "New sign-ups"],
  need_deletions: ["حسابات مطلوب حذفها", "Accounts to erase"],
  need_dormant: ["شركات هديت", "Agencies gone quiet"],
  need_newErrors: ["أعطال جديدة", "New errors"],
  need_failedJobs: ["مهام متأخرة", "Late jobs"],
  need_stuck: ["إشعارات واقفة", "Stuck notifications"],
  need_fbDown: ["صفحات فيسبوك مفصولة", "Facebook pages disconnected"],
  need_places: ["أماكن محتاجة مراجعة", "Places to review"],
  need_searches: ["عمليات بحث محتاجة مراجعة", "Searches to review"],
  need_reports: ["بلاغات من الناس", "User reports"],
  need_demos: ["طلبات عرض", "Demo requests"],
  searchAgency: ["ابحث باسم الشركة", "Search by agency name"],
  noAgencies: ["مفيش شركات هنا.", "No agencies here."],
  clearFilters: ["اعرض كل الشركات", "Show all agencies"],
  f_all: ["الكل", "All"],
  f_risk: ["في خطر", "At risk"],
  f_paying: ["بتدفع", "Paying"],
  f_trial: ["تجربة", "Trial"],
  f_low_credits: ["رصيدها قرب يخلص", "Low credits"],
  f_ending: ["تجربة بتخلص", "Trial ending"],
  f_quiet: ["هادية", "Quiet"],
  f_new: ["جديدة", "New"],
  f_lapsed: ["مدتهم خلصت", "Lapsed"],
  f_lost: ["مشيت", "Lost"],
  f_active: ["نشطة", "Active"],
  f_people_errors: ["قابلها أعطال", "Hit errors"],
  f_suspended: ["موقوفة", "Suspended"],
  f_test: ["تجريبية", "Test"],
  health_risk: ["في خطر", "At risk"],
  health_watch: ["تابعها", "Watch"],
  health_new: ["جديدة", "New"],
  health_good: ["كويسة", "Good"],
  test: ["تجريبية", "Test"],
  suspended: ["موقوفة", "Suspended"],
  src_paid: ["مدفوعة", "Paid"],
  src_trial: ["تجربة", "Trial"],
  src_pilot: ["شريك (ببلاش)", "Pilot (free)"],
  src_free: ["مجانية", "Free"],
  until: ["لحد {d}", "until {d}"],
  people: ["{a} نشط من {b}", "{a} of {b} active"],
  leads30: ["{n} في 30 يوم", "{n} in 30 days"],
  lastSeen: ["آخر ظهور {d}", "Last seen {d}"],
  neverSeen: ["محدش دخل لسه", "Nobody has opened it yet"],
  neverActive: ["ما دخلش لسه", "Not opened yet"],
  perMonth: ["{n} في الشهر", "{n} a month"],
  r_quiet: ["محدش استخدم التطبيق بقاله {d}", "Nobody used the app for {d}"],
  r_trial_ending: ["التجربة تخلص {d} ومفيش دفعة", "Trial ends {d}, no payment yet"],
  r_plan_ending: ["الاشتراك يخلص {d} ومفيش تجديد", "Plan ends {d}, no renewal yet"],
  r_lapsed: ["الاشتراك خلص {d}", "Plan ended {d}"],
  r_usage_drop: ["الاستخدام نزل من {a} لـ {b} في أسبوع", "Use fell from {a} to {b} in a week"],
  r_errors: ["قابلهم {n} في 7 أيام", "They hit {n} in 7 days"],
  r_never: ["محدش استخدم التطبيق لسه", "Nobody has used the app yet"],
  r_trial_lapsed: ["التجربة خلصت {d}", "Trial ended {d}"],
  inDays: ["بعد {d}", "in {d}"],
  todayWord: ["النهارده", "today"],
  agoDays: ["من {d}", "{d} ago"],
  whyRisk: ["ليه محتاجة متابعة", "Why it needs attention"],
  whatsappOwner: ["واتساب المالك", "WhatsApp the owner"],
  planMoney: ["الباقة والفلوس", "Plan and money"],
  plan: ["الباقة", "Plan"],
  monthlyValue: ["القيمة الشهرية", "Monthly value"],
  paid30: ["دفعت في 30 يوم", "Paid in 30 days"],
  paidAll: ["دفعت من الأول", "Paid so far"],
  ai30: ["تكلفة الذكاء الاصطناعي (30 يوم)", "AI cost (30 days)"],
  payments: ["آخر المدفوعات", "Last payments"],
  pending: ["مدفوعات مستنية التأكيد", "Payments to confirm"],
  noPending: ["مفيش مدفوعات مستنية.", "No payments are waiting."],
  usage: ["الاستخدام", "Use"],
  days14: ["آخر 14 يوم", "Last 14 days"],
  act_add_unit: ["وحدات اتضافت", "Units added"],
  act_search: ["عمليات بحث", "Searches"],
  act_open_unit: ["وحدات اتفتحت", "Units opened"],
  act_share_unit: ["وحدات اتبعتت", "Units shared"],
  act_add_lead: ["ليدز اتضافت", "Leads added"],
  act_log_call: ["مكالمات اتسجلت", "Calls logged"],
  act_book_showing: ["معاينات اتحجزت", "Showings booked"],
  act_showing_result: ["نتايج معاينات", "Showing results"],
  act_send_shortlist: ["ترشيحات اتبعتت", "Shortlists sent"],
  act_record_deal: ["صفقات اتسجلت", "Deals recorded"],
  act_save_review: ["مراجعات اتحفظت", "Reviews saved"],
  errorsHit: ["أعطال قابلتهم", "Errors they hit"],
  noErrors: ["مفيش أعطال مفتوحة.", "No open errors."],
  team: ["الناس", "People"],
  noPeople: ["مفيش حد لسه.", "Nobody yet."],
  role_owner: ["مالك", "Owner"],
  role_manager: ["مدير", "Manager"],
  role_team_lead: ["تيم ليد", "Team lead"],
  role_broker: ["بروكر", "Broker"],
  role_data_entry: ["مدخل بيانات", "Data entry"],
  control: ["التحكم", "Control"],
  testSwitch: ["شركة تجريبية", "Test agency"],
  testHint: ["مش بتتحسب في أي رقم.", "Not counted in any number."],
  source: ["عرفونا منين", "Heard about us from"],
  changePlan: ["غيّر الباقة", "Change plan"],
  pilot: ["شريك (ببلاش)", "Pilot (free)"],
  planAsk: ["تغيّر باقة «{a}»؟", "Change the plan of \"{a}\"?"],
  confirmPay: ["أكّد الدفع", "Confirm"],
  cancelPay: ["الغي الطلب", "Cancel request"],
  confirmPayAsk: ["تأكد {n} من «{a}»؟", "Confirm {n} from \"{a}\"?"],
  confirmPayBody: ["الاشتراك أو الرصيد هيتفعّل على طول. اتأكد إن الفلوس وصلت.", "The plan or credits start right away. Check that the money arrived."],
  cancelPayAsk: ["تلغي طلب {n} من «{a}»؟", "Cancel the {n} request from \"{a}\"?"],
  cancelPayBody: ["مش هيتفعّل حاجة، وهيقدروا يبعتوا طلب جديد.", "Nothing starts, and they can send a new request."],
  kind_plan: ["اشتراك", "Plan"],
  kind_credits: ["رصيد", "Credits"],
  kind_credit_bundle: ["رصيد", "Credits"],
  kind_upgrade: ["ترقية", "Upgrade"],
  kind_extra_seats: ["مقاعد إضافية", "Extra seats"],
  st_pending: ["مستني", "Waiting"],
  st_confirmed: ["مؤكد", "Confirmed"],
  st_cancelled: ["ملغي", "Cancelled"],
  st_rejected: ["مرفوض", "Rejected"],
  profit: ["الباقي بعد التكلفة", "Left after costs"],
  aiCost: ["تكلفة الذكاء الاصطناعي", "AI cost"],
  fixedCost: ["تكاليف ثابتة", "Fixed costs"],
  estimate: ["تقديري", "Estimate"],
  movement: ["حركة القيمة الشهرية", "Monthly value, this month"],
  mv_start: ["أول الشهر", "Start of month"],
  mv_new: ["جديد", "New"],
  mv_upgraded: ["ترقية", "Upgraded"],
  mv_downgraded: ["نزول باقة", "Downgraded"],
  mv_lost: ["مشيوا", "Lost"],
  mv_end: ["دلوقتي", "Now"],
  byPlan: ["حسب الباقة", "By plan"],
  costs: ["تكلفة كل شركة (30 يوم)", "Cost per agency (30 days)"],
  errors: ["أعطال", "Errors"],
  reports: ["بلاغات", "Reports"],
  slowPages: ["صفحات بطيئة", "Slow pages"],
  openTab: ["مفتوحة", "Open"],
  closedTab: ["مقفولة", "Closed"],
  noProblems: ["مفيش مشاكل مفتوحة. كله تمام.", "No open problems. All good."],
  noClosed: ["مفيش حاجة مقفولة لسه.", "Nothing closed yet."],
  refresh: ["حدّث", "Refresh"],
  fixed: ["اتصلحت", "Fixed"],
  ignore: ["تجاهل", "Ignore"],
  reopen: ["افتحها تاني", "Reopen"],
  close: ["اقفل البلاغ", "Close report"],
  fixedDone: ["اتقفلت. لو رجعت هتوصلك.", "Closed. You hear about it if it comes back."],
  ignoredDone: ["اتجاهلت، ومش هتوصلك تاني.", "Ignored. You will not hear about it again."],
  reopenedDone: ["اتفتحت تاني.", "Open again."],
  state_open: ["مفتوحة", "Open"],
  state_fixed: ["اتصلحت", "Fixed"],
  state_ignored: ["متجاهلة", "Ignored"],
  cameBack: ["رجعت تاني", "Came back"],
  since: ["من {d}", "Since {d}"],
  last: ["آخر مرة {d}", "Last {d}"],
  versions: ["النسخ", "Versions"],
  whereAt: ["المكان", "Where"],
  technical: ["تفاصيل تقنية", "Technical details"],
  byReporter: ["{a} من {b}", "{a} from {b}"],
  funnel: ["من التسجيل للدفع (90 يوم)", "From sign-up to payment (90 days)"],
  fn_started: ["بدأوا التسجيل", "Started sign-up"],
  fn_verified: ["أكدوا الرقم", "Verified the number"],
  fn_activated: ["ضافوا أول شغل", "Added their first work"],
  fn_week: ["رجعوا بعد أسبوع", "Back after a week"],
  fn_paid: ["دفعوا", "Paid"],
  staying: ["كام شركة لسه معانا", "How many agencies stay"],
  stayingHint: ["من اللي سجّلوا في كل شهر", "Of those who signed up in each month"],
  afterMonths: ["بعد {n}", "After {n}"],
  month1: ["شهر", "1 month"],
  month2: ["شهرين", "2 months"],
  month3: ["3 شهور", "3 months"],
  sources: ["بيعرفونا منين (90 يوم)", "Where they come from (90 days)"],
  lost: ["اللي مشيوا (6 شهور)", "Who left (6 months)"],
  noLost: ["محدش مشي. كويس.", "Nobody left. Good."],
  so_facebook: ["فيسبوك", "Facebook"],
  so_instagram: ["انستجرام", "Instagram"],
  so_google: ["جوجل", "Google"],
  so_friend: ["صاحب", "A friend"],
  so_referral: ["كود دعوة", "Referral code"],
  so_team: ["فريقنا كلّمه", "Our team called"],
  so_other: ["حاجة تانية", "Other"],
  so_unknown: ["مش معروف", "Not known"],
  peopleTrend: ["ناس نشطة كل أسبوع", "Active people each week"],
  slow: ["أبطأ الصفحات", "Slowest screens"],
  delivery: ["الإشعارات (7 أيام)", "Notifications (7 days)"],
  sent: ["وصلت", "Sent"],
  failed: ["فشلت", "Failed"],
  stuck: ["واقفة", "Stuck"],
  searchZero: ["من غير نتايج", "No results"],
  appVersions: ["نسخ التطبيق (7 أيام)", "App versions (7 days)"],
  features: ["استخدام المميزات", "Use of features"],
  openReports: ["بلاغات مفتوحة", "Open reports"],
  oldest: ["الأقدم {d}", "Oldest {d}"],
  crashes: ["افتح تقرير توقف التطبيق", "Open the crash report"],
  targets: ["الأهداف", "Targets"],
  targetsHint: ["لون كل رقم في «النهارده» بيتحدد من هدفه. سيبه فاضي لو مش عايز هدف.", "The colour of each number on Today comes from its target. Leave one empty for no target."],
  targetMax: ["{l} (الأقصى)", "{l} (at most)"],
  targetBad: ["اكتب رقم صحيح في: {l}", "Type a valid number in: {l}"],
  saveTargets: ["احفظ الأهداف", "Save targets"],
  all: ["الكل", "All"],
  thisMonth: ["الشهر ده", "This month"],
  collectedMonth: ["اتحصّل الشهر ده", "Collected this month"],
  amount: ["المبلغ", "Amount"],
  payment: ["الدفعة", "Payment"],
  report: ["بلاغ", "Report"],
  lastSeenHead: ["آخر ظهور", "Last seen"],
  sec: ["{n} ث", "{n} s"],
  noUse: ["مفيش استخدام في آخر 14 يوم.", "No use in the last 14 days."],
  byAction: ["بالتفصيل", "By action"],
  saved: ["اتحفظ.", "Saved."],
  undoPay: ["الغي الدفعة دي (غلط)", "Undo this payment (mistake)"],
  undoAsk: ["تلغي الدفعة دي؟ باقة الشركة ومدتها هيرجعوا زي ما كانوا قبلها.", "Undo this payment? The agency's plan and dates go back to what they were before it."],
  undoDone: ["الدفعة اتلغت.", "Payment undone."],
  undoFail: ["مينفعش تتلغي: لازم تكون آخر دفعة والباقة ما اتغيرتش بعدها.", "It can't be undone: it must be the last payment, with the plan unchanged since."],
  monthlyProfit: ["ربح الشهر التقديري", "Estimated monthly profit"],
  worth: ["قيمة الشهر", "Monthly value"],
  leaveWhy: ["مشيت ليه؟", "Why did they leave?"],
  why_price: ["السعر", "Price"],
  why_missing_feature: ["ناقص حاجة محتاجينها", "A missing feature"],
  why_hard_to_use: ["صعب في الاستخدام", "Hard to use"],
  why_not_using: ["مش بيستخدموه", "Not using it"],
  why_other_tool: ["راحوا لبرنامج تاني", "Moved to another tool"],
  why_closed_business: ["الشركة قفلت", "Business closed"],
  why_other: ["سبب تاني", "Other"],
  leaveHead: ["السبب", "Reason"],
  refUsed: ["رقم التحويل ده مستخدم قبل كده", "This bank reference was used before"],
  replyField: ["رد يوصل لصاحب البلاغ (اختياري)", "Reply to the reporter (optional)"],
  allPayments: ["كل المدفوعات (ملف)", "All payments (sheet)"],
  refundPay: ["اترد المبلغ", "Refunded"],
  refundAsk: ["تسجّل إن المبلغ اترد؟ مش هيتحسب في الدخل، والباقة مش هتتغير.", "Record that the money was given back? It stops counting; the plan stays as it is."],
  receipt: ["إيصال", "Receipt"],
  signOutBtn: ["خرّجه من كل الأجهزة", "Sign out everywhere"],
  phoneBtn: ["غيّر الرقم", "Change number"],
  phoneNew: ["الرقم الجديد", "New number"],
  phoneFail: ["الرقم مش مظبوط أو مستخدم.", "That number is not valid or already in use."]
};

const pick = (lang, pair) => pair[lang === "en" ? 1 : 0];
/** A line of these pages with its {slots} filled. */
const T = (lang, key, slots = {}) => pick(lang, WORDS[key]).replace(/\{(\w+)\}/g, (whole, k) => (k in slots ? String(slots[k]) : whole));
/** The word for an id ("need" + "payments"); an unknown id reads as itself, not as a blank. */
function word(lang, group, id) {
  const pair = group === "kpi" ? LABELS[id] : WORDS[`${group}_${id}`];
  return pair ? pick(lang, pair) : String(id ?? "—").replace(/[_-]+/g, " ");
}

/** 12,345 (at most 2 decimals), or a dash when the number is not known. */
const num = (v) => (v === null || v === undefined || !Number.isFinite(Number(v)) ? "—" : Number(v).toLocaleString("en-US", { maximumFractionDigits: 2 }));
const egp = (lang, v) => (v === null || v === undefined ? "—" : `\u2066${num(v)}\u2069 ${L(lang, "جنيه", "EGP")}`);

const NOUNS = {
  person: [["شخص واحد", "شخصين", "أشخاص", "شخص"], ["person", "people"]],
  time: [["مرة واحدة", "مرتين", "مرات", "مرة"], ["time", "times"]],
  day: [["يوم واحد", "يومين", "أيام", "يوم"], ["day", "days"]],
  month: [["شهر واحد", "شهرين", "شهور", "شهر"], ["month", "months"]],
  error: [["عطل واحد", "عطلين", "أعطال", "عطل"], ["error", "errors"]],
  unit: [["وحدة واحدة", "وحدتين", "وحدات", "وحدة"], ["unit", "units"]],
  lead: [["ليد واحد", "ليدين", "ليدز", "ليد"], ["lead", "leads"]]
};
/** "3 people" / «3 أشخاص». */
function counted(lang, n, noun) {
  const [ar, en] = NOUNS[noun];
  return lang === "en" ? `${num(n)} ${en[n === 1 ? 0 : 1]}` : arCount(n, ...ar);
}

const format = (options) => {
  const made = {};
  return (lang, date) => (made[lang] ??= new Intl.DateTimeFormat(lang === "en" ? "en-GB" : "ar-EG-u-nu-latn", options)).format(date);
};
const longDay = format({ day: "numeric", month: "short", year: "numeric", timeZone: "Africa/Cairo" });
const dayMonth = format({ day: "numeric", month: "short", timeZone: "UTC" });
const fullMonth = format({ month: "long", year: "numeric", timeZone: "UTC" });
const oneMonth = format({ month: "short", timeZone: "UTC" });
const dayText = (lang, at) => longDay(lang, new Date(at));
/** "21 Dec" from "2026-12-21". */
const shortDay = (lang, day) => dayMonth(lang, new Date(`${String(day).slice(0, 10)}T12:00:00Z`));
/** "December 2026" (or "Dec" when short) from "2026-12": the month as the server counted it. */
const monthText = (lang, month, size = "long") => (size === "short" ? oneMonth : fullMonth)(lang, new Date(`${String(month).slice(0, 7)}-15T12:00:00Z`));

const planName = (lang, id) => { const plan = Plans.planById(id); return plan ? Plans.planName(plan, lang) : id || "—"; };

/** Why an agency needs attention, with its numbers: "Trial ends in 2 days, no payment yet". */
function reasonText(lang, r) {
  const when = (key) => (r.days ? T(lang, key, { d: counted(lang, r.days, "day") }) : T(lang, "todayWord"));
  if (r.id === "quiet") return r.days === null ? T(lang, "r_never") : T(lang, "r_quiet", { d: counted(lang, r.days, "day") });
  if (r.id === "lapsed") return T(lang, r.was === "trial" ? "r_trial_lapsed" : "r_lapsed", { d: when("agoDays") });
  if (r.id === "usage_drop") return T(lang, "r_usage_drop", { a: num(r.prevWeek), b: num(r.week) });
  if (r.id === "errors") return T(lang, "r_errors", { n: counted(lang, r.n, "error") });
  return T(lang, `r_${r.id}`, { d: when("inDays") });
}

/** How a tone looks: its colour and the sign that says the same without colour. */
const TONES = { good: { tone: "good", icon: "check" }, warn: { tone: "warn", icon: "bell" }, bad: { tone: "bad", icon: "warn" }, neutral: { tone: "", icon: "" } };
const PERIOD = { monthly_revenue: "vsMonth", paying: "vsMonth", trial_paid: "vsMonth", active_agencies: "vsWeek", active_people: "vsWeek", people_errors: "vsWeek" };
/** Targets typed and kept as a percent, whatever unit the number itself comes in. */
const PCT_TARGETS = new Set(["trial_paid", "uptime"]);

/** Everything a tile says: { label, value, change, extra, target, state }. `state` says the colour in words. */
function kpiText(k, lang) {
  const x = k.extra || {};
  const has = (key) => typeof x[key] === "number";
  const show = (v) => (v === null ? "—" : k.unit === "pct" ? `${num(v)}%` : num(v));
  // Trials that paid come as a count until there are ten trials to take a share of.
  const total = k.id === "trial_paid" && k.unit === "count" ? "trials" : k.id === "active_agencies" ? "total" : null;
  const value = total && k.value !== null && has(total) ? T(lang, "of", { a: num(k.value), b: num(x[total]) }) : show(k.value);
  let change = "";
  if (k.value !== null && k.prev !== null) {
    const d = Math.round((k.value - k.prev) * 100) / 100;
    const share = k.unit === "egp" && k.prev > 0 ? Math.round((100 * Math.abs(d)) / k.prev) : 0;
    // A percent that moved is told in points: "5%" could also mean a twentieth of what it was.
    const size = share ? `${share}%` : k.unit === "pct" ? T(lang, "points", { n: num(Math.abs(d)) }) : num(Math.abs(d));
    change = `${d === 0 ? T(lang, "same") : `${d > 0 ? "▲" : "▼"} ${size}`} ${T(lang, PERIOD[k.id] || "vsBefore")}`;
  }
  const extra = k.id === "monthly_revenue" && has("collected") ? T(lang, "x_collected", { n: num(x.collected) })
    : k.id === "paying" && has("new") && has("lost") ? T(lang, "x_paying", { a: num(x.new), b: num(x.lost) })
    : k.id === "active_people" && has("day") && has("month") ? T(lang, "x_people", { a: num(x.day), b: num(x.month) })
    : k.id === "trial_paid" && k.unit === "pct" ? T(lang, "of", { a: num(x.paid), b: num(x.trials) })
    : k.id === "at_risk" && x.watch ? T(lang, "x_watch", { n: num(x.watch) })
    : k.id === "people_errors" && has("active") ? T(lang, "x_active", { n: num(x.active) })
    : k.id === "uptime" ? (k.value === null ? T(lang, "noData") : has("downMinutes") ? T(lang, "x_down", { n: num(x.downMinutes) }) : "") : "";
  return {
    label: word(lang, "kpi", k.id), value, change, extra, target: k.target === null ? "" : T(lang, "target", { n: PCT_TARGETS.has(k.id) ? `${num(k.target)}%` : num(k.target) }),
    state: k.tone === "neutral" ? "" : T(lang, `tone_${k.tone}`)
  };
}

module.exports = { T, word, num, egp, counted, dayText, shortDay, monthText, planName, reasonText, kpiText, TONES, PCT_TARGETS };
