// domain/assistantRouter.js — Pure, zero-DB deterministic query router & Cairo window parser for POST /api/v1/assistant/query.
// Evaluates CRM/owner metrics, team/broker activity, response times, viewings & unit signals before invoking AI.
"use strict";

const Stages = require("./leadStages");
const { cairoMidnight } = Stages;
const Phone = require("./phone");
const Franco = require("./franco");

const MODES = Object.freeze(["auto", "resale", "primary", "reports"]);
const DAY_MS = 24 * 3600 * 1000;
const MAX_RANGE_DAYS = 730;
// The longest date range a report filter takes (from/to on dashboards, win and loss, deals, cold calls): five years.
const MAX_FILTER_DAYS = 1830;

const MONTHS = new Map([
  ["jan", 1], ["january", 1], ["يناير", 1],
  ["feb", 2], ["february", 2], ["فبراير", 2],
  ["mar", 3], ["march", 3], ["مارس", 3],
  ["apr", 4], ["april", 4], ["ابريل", 4],
  ["may", 5], ["مايو", 5],
  ["jun", 6], ["june", 6], ["يونيو", 6], ["يونيه", 6],
  ["jul", 7], ["july", 7], ["يوليو", 7], ["يوليه", 7],
  ["aug", 8], ["august", 8], ["اغسطس", 8],
  ["sep", 9], ["sept", 9], ["september", 9], ["سبتمبر", 9],
  ["oct", 10], ["october", 10], ["اكتوبر", 10],
  ["nov", 11], ["november", 11], ["نوفمبر", 11],
  ["dec", 12], ["december", 12], ["ديسمبر", 12]
]);
const MONTH_PATTERN = [...MONTHS.keys()].sort((a, b) => b.length - a.length).join("|");
const pad2 = (n) => String(n).padStart(2, "0");

function addCairoDaysYmd(ymd, deltaDays) {
  const [y, m, d] = ymd.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d + deltaDays)).toISOString().slice(0, 10);
}

function makeWindow({ key, from, to, kind = "calendar", inclusiveEndCairoDate = null, labelEn, labelAr }) {
  return { key, from, to, since: from, until: to, kind, inclusiveEndCairoDate, labelEn, labelAr };
}

function resolveRangeFromYmds(key, startYmd, endInclusiveYmd, labelEn, labelAr, kind = "range") {
  const from = cairoMidnight(startYmd);
  const to = cairoMidnight(addCairoDaysYmd(endInclusiveYmd, 1));
  if (!from || !to || from >= to || (to.getTime() - from.getTime()) / DAY_MS > MAX_RANGE_DAYS) return null;
  return makeWindow({ key, from, to, kind, inclusiveEndCairoDate: endInclusiveYmd, labelEn, labelAr });
}

function normalize(raw) {
  return String(raw || "")
    .trim()
    .toLowerCase()
    .normalize("NFKC")
    .replace(/[٠-٩۰-۹]/g, (d) => String(d.charCodeAt(0) & 15))
    .replace(/[أإآٱ]/g, "ا")
    .replace(/ى/g, "ي")
    .replace(/ة/g, "ه")
    .replace(/[\u0640\u064b-\u065f]/g, "")
    .replace(/\s+/g, " ");
}

const NUMBER_WORDS = {
  one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
  "تلات": 3, "تلاته": 3, "ثلاث": 3, "ثلاثه": 3, "اربع": 4, "اربعه": 4, "خمس": 5, "خمسه": 5, "ست": 6, "سته": 6,
  "سبع": 7, "سبعه": 7, "تمن": 8, "تمان": 8, "ثمان": 8, "تسع": 9, "تسعه": 9, "عشر": 10, "عشره": 10
};
const NUMBER_WORD_RE = new RegExp(`(\\b(?:last|past)\\s+|(?:اخر|خلال)\\s+)(${Object.keys(NUMBER_WORDS).join("|")})(?=\\s+(?:hours?|days?|weeks?|months?|ساعه|ساعات|يوم|ايام|اسبوع|اسابيع|شهر|شهور|اشهر)(?![a-zء-ي]))`, "gi");
// Only before a time unit, so a name such as "سبع" stays a name.
const digitWords = (text) => text.replace(NUMBER_WORD_RE, (_, lead, word) => lead + NUMBER_WORDS[word.toLowerCase()]);

// "same month last year" is a comparison period of its own, not "last year".
const LAST_YEAR = "(?<!same month )\\blast year\\b|(?<!نفس الشهر )(?:السنه|العام) (?:اللي فاتت|اللي فات|الماضيه|الماضي)";
const THIS_YEAR = "\\bthis year\\b|السنه دي|هذا العام|العام ده";
// A month needs "in/during/في/خلال/شهر" before it, so a person called May or June stays a person.
const NAMED_MONTH = `(?:\\b(?:in|during)|(?<![ء-ي])(?:في|خلال|شهر))\\s+(?:شهر\\s+)?(${MONTH_PATTERN})(?:\\s+(\\d{4}))?(?=\\s|$|[؟?!.,])`;

/**
 * Extracts a strict Cairo [from, to) calendar interval from natural EN/AR text, or null when unstated.
 */
function extractTimeWindow(raw, now = new Date()) {
  const q = digitWords(normalize(raw));
  const todayYmd = Stages.cairoDay(now);
  const todayStart = cairoMidnight(todayYmd);
  const tomorrowYmd = addCairoDaysYmd(todayYmd, 1);
  const tomorrowStart = cairoMidnight(tomorrowYmd);
  const [curY, curM] = todayYmd.split("-").map(Number);
  const currentMonthRange = q.match(/من\s+(\d{1,2})\s*(?:لـ|ل|الي|حتي)\s*(\d{1,2})\s+(?:من\s+)?الشهر ده/);
  if (currentMonthRange) {
    const start = `${todayYmd.slice(0, 8)}${pad2(currentMonthRange[1])}`;
    const end = `${todayYmd.slice(0, 8)}${pad2(currentMonthRange[2])}`;
    return resolveRangeFromYmds("custom_range", start, end, `${start} – ${end}`, `${start} – ${end}`);
  }

  // 1. Explicit ISO range: 2026-11-01 to 2026-11-15 / من 2026-11-01 لـ 2026-11-15
  const isoRange = q.match(/\b(\d{4}-\d{2}-\d{2})\s*(?:-|–|—|to|through|لـ|ل|الي|حتي)\s*(\d{4}-\d{2}-\d{2})\b/);
  if (isoRange) {
    return resolveRangeFromYmds("custom_range", isoRange[1], isoRange[2], `${isoRange[1]} – ${isoRange[2]}`, `${isoRange[1]} – ${isoRange[2]}`);
  }

  // 2. Inclusive named-month day range: "1-15 Nov [2026]" / "من ١ لـ ١٥ نوفمبر" / "Nov 1-15"
  const dayFirst = q.match(new RegExp(`(?:^|\\s)(?:من\\s+)?(\\d{1,2})\\s*(?:-|–|—|to|through|لـ|ل|الي|حتي)\\s*(\\d{1,2})\\s+(${MONTH_PATTERN})(?:\\s+(\\d{4}))?(?=\\s|$|[؟?!.,])`));
  if (dayFirst) {
    const d1 = Number(dayFirst[1]);
    const d2 = Number(dayFirst[2]);
    const mNum = MONTHS.get(dayFirst[3]);
    let year = dayFirst[4] ? Number(dayFirst[4]) : curY;
    if (!dayFirst[4] && mNum > curM) year = curY - 1;
    const sYmd = `${year}-${pad2(mNum)}-${pad2(d1)}`;
    const eYmd = `${year}-${pad2(mNum)}-${pad2(d2)}`;
    return resolveRangeFromYmds("custom_range", sYmd, eYmd, `${sYmd} – ${eYmd}`, `${sYmd} – ${eYmd}`);
  }

  const monFirst = q.match(new RegExp(`\\b(${MONTH_PATTERN})\\s+(\\d{1,2})\\s*(?:-|–|—|to|through)\\s*(?:(${MONTH_PATTERN})\\s+)?(\\d{1,2})(?:\\s*,?\\s*(\\d{4}))?\\b`));
  if (monFirst) {
    const m1 = MONTHS.get(monFirst[1]);
    const d1 = Number(monFirst[2]);
    const m2 = monFirst[3] ? MONTHS.get(monFirst[3]) : m1;
    const d2 = Number(monFirst[4]);
    let endYear = monFirst[5] ? Number(monFirst[5]) : curY;
    if (!monFirst[5] && m2 > curM) endYear = curY - 1;
    const startYear = m1 > m2 ? endYear - 1 : endYear;
    const sYmd = `${startYear}-${pad2(m1)}-${pad2(d1)}`;
    const eYmd = `${endYear}-${pad2(m2)}-${pad2(d2)}`;
    return resolveRangeFromYmds("custom_range", sYmd, eYmd, `${sYmd} – ${eYmd}`, `${sYmd} – ${eYmd}`);
  }

  // 3. Open-anchor windows: "since yesterday", "من امبارح", "since today", "since 2026-11-10"
  if (/\b(?:since|from)\s+yesterday\b|(?<![ء-ي])من\s+(?:امبارح|امس)/.test(q)) {
    const yestYmd = addCairoDaysYmd(todayYmd, -1);
    return makeWindow({ key: "since_yesterday", from: cairoMidnight(yestYmd), to: now, kind: "open_end", inclusiveEndCairoDate: todayYmd, labelEn: "Since yesterday", labelAr: "من امبارح" });
  }
  if (/\b(?:since|from)\s+today\b|(?<![ء-ي])من\s+(?:النهارده|اليوم)/.test(q)) {
    return makeWindow({ key: "since_today", from: todayStart, to: now, kind: "open_end", inclusiveEndCairoDate: todayYmd, labelEn: "Since today", labelAr: "من النهارده" });
  }
  const sinceIso = q.match(/(?:\b(?:since|from)\s+|من\s+)(\d{4}-\d{2}-\d{2})\b/);
  if (sinceIso) {
    const start = cairoMidnight(sinceIso[1]);
    if (start && start < now && (now.getTime() - start.getTime()) / DAY_MS <= MAX_RANGE_DAYS) {
      return makeWindow({ key: "since_date", from: start, to: now, kind: "open_end", inclusiveEndCairoDate: todayYmd, labelEn: `Since ${sinceIso[1]}`, labelAr: `من ${sinceIso[1]}` });
    }
  }

  // 4. Rolling N hours / weeks / days
  const hrsMatch = q.match(/(?:\b(?:last|past)\s+(\d+)\s*h(?:ours?|rs?)?\b|(?:اخر|خلال)\s+(\d+)\s*(?:ساعه|ساعات))/);
  if (hrsMatch) {
    const n = Math.min(24 * MAX_RANGE_DAYS, Math.max(1, Number(hrsMatch[1] || hrsMatch[2])));
    return makeWindow({ key: `last_${n}h`, from: new Date(now.getTime() - n * 3600 * 1000), to: now, kind: "rolling", labelEn: `Last ${n} hours`, labelAr: `آخر ${n} ساعة` });
  }

  if (/\b(?:last|past)\s+2\s+weeks?\b|(?:اخر\s+اسبوعين|اسبوعين)/.test(q)) {
    const startYmd = addCairoDaysYmd(todayYmd, -13);
    return resolveRangeFromYmds("last_14d", startYmd, todayYmd, "Last 14 days", "آخر 14 يوم", "rolling");
  }
  const weeksMatch = q.match(/(?:\b(?:last|past)\s+(\d+)\s+weeks?\b|(?:اخر)\s+(\d+)\s*(?:اسبوع|اسابيع))/);
  if (weeksMatch) {
    const w = Math.min(104, Math.max(1, Number(weeksMatch[1] || weeksMatch[2])));
    const startYmd = addCairoDaysYmd(todayYmd, -(w * 7 - 1));
    return resolveRangeFromYmds(`last_${w * 7}d`, startYmd, todayYmd, `Last ${w} weeks`, `آخر ${w} أسابيع`, "rolling");
  }

  const daysMatch = q.match(/(?:\b(?:last|past)\s+(\d+)\s+days?\b|(?:اخر)\s+(\d+)\s*(?:يوم|ايام))/);
  if (daysMatch) {
    const d = Math.min(MAX_RANGE_DAYS, Math.max(1, Number(daysMatch[1] || daysMatch[2])));
    const startYmd = addCairoDaysYmd(todayYmd, -(d - 1));
    return resolveRangeFromYmds(`last_${d}d`, startYmd, todayYmd, d === 7 ? "Last 7 days" : `Last ${d} days`, `آخر ${d} أيام`, "rolling");
  }

  const monthsMatch = q.match(PERFORMANCE_MONTHS_RE);
  if (monthsMatch) {
    const n = performanceMonthCount(monthsMatch);
    const start = performanceMonthDates(todayYmd, 1 - n).from;
    return resolveRangeFromYmds(`last_${n}mo`, Stages.cairoDay(start), todayYmd, `Last ${n} calendar months`, `آخر ${n} شهور`);
  }

  // 5. Calendar named presets (check multi-word week/month phrases before single-day words; keep Arabic امس word-bounded so it never matches الخامس).
  if (/\b(next week)\b|(?:ال)?اسبوع (?:ال)?(?:جاي|قادم)/.test(q)) {
    return resolveRangeFromYmds("next_week", todayYmd, addCairoDaysYmd(todayYmd, 7), "Next 7 days", "الأسبوع الجاي", "calendar");
  }
  if (/\b(this week|weekly)\b|الاسبوع ده|هذا الاسبوع|اسبوعيا/.test(q)) {
    const weekStartYmd = addCairoDaysYmd(todayYmd, -Stages.cairoWeekBackDays(now));
    return resolveRangeFromYmds("this_week", weekStartYmd, todayYmd, "This week", "الأسبوع ده", "calendar");
  }
  if (/\b(last week)\b|الاسبوع اللي فات|الاسبوع الماضي/.test(q)) {
    const weekStartYmd = addCairoDaysYmd(todayYmd, -Stages.cairoWeekBackDays(now));
    const prevStartYmd = addCairoDaysYmd(weekStartYmd, -7);
    const prevEndYmd = addCairoDaysYmd(weekStartYmd, -1);
    return resolveRangeFromYmds("last_week", prevStartYmd, prevEndYmd, "Last week", "الأسبوع اللي فات", "calendar");
  }
  if (/\b(last month)\b|الشهر اللي فات|الشهر الماضي/.test(q)) {
    const py = curM === 1 ? curY - 1 : curY;
    const pm = curM === 1 ? 12 : curM - 1;
    const thisMonth01 = `${curY}-${pad2(curM)}-01`;
    const prevMonth01 = `${py}-${pad2(pm)}-01`;
    return resolveRangeFromYmds("last_month", prevMonth01, addCairoDaysYmd(thisMonth01, -1), "Last month", "الشهر اللي فات", "calendar");
  }
  // «ملخص الشهر» means this month; «... اللي فات» already matched above.
  if (/\b(this month|month summary)\b|الشهر ده|هذا الشهر|ملخص الشهر/.test(q)) {
    const ny = curM === 12 ? curY + 1 : curY;
    const nm = curM === 12 ? 1 : curM + 1;
    const thisMonth01 = `${curY}-${pad2(curM)}-01`;
    const nextMonth01 = `${ny}-${pad2(nm)}-01`;
    return resolveRangeFromYmds("this_month", thisMonth01, addCairoDaysYmd(nextMonth01, -1), "This month", "الشهر ده", "calendar");
  }
  if (new RegExp(LAST_YEAR).test(q)) {
    return resolveRangeFromYmds("last_year", `${curY - 1}-01-01`, `${curY - 1}-12-31`, "Last year", "السنة اللي فاتت", "calendar");
  }
  if (new RegExp(THIS_YEAR).test(q)) {
    return resolveRangeFromYmds("this_year", `${curY}-01-01`, todayYmd, "This year", "السنة دي", "calendar");
  }
  const named = q.match(new RegExp(NAMED_MONTH));
  if (named) {
    const month = MONTHS.get(named[1]);
    const year = named[2] ? Number(named[2]) : month > curM ? curY - 1 : curY;
    const start = `${year}-${pad2(month)}-01`;
    const end = new Date(Date.UTC(year, month, 0)).toISOString().slice(0, 10);
    return resolveRangeFromYmds("named_month", start, end, start.slice(0, 7), start.slice(0, 7), "calendar");
  }
  if (/\b(tomorrow)\b|(?:^|\s)(?:بكره|غدا)(?=\s|[؟?!.,]|$)/.test(q)) {
    return makeWindow({ key: "tomorrow", from: tomorrowStart, to: cairoMidnight(addCairoDaysYmd(todayYmd, 2)), inclusiveEndCairoDate: tomorrowYmd, labelEn: "Tomorrow", labelAr: "بكرة" });
  }
  if (/\b(today|this morning|so far)\b|(?:^|\s)(?:النهارده|اليوم)(?=\s|[؟?!.,]|$)/.test(q)) {
    return makeWindow({ key: "today", from: todayStart, to: tomorrowStart, inclusiveEndCairoDate: todayYmd, labelEn: "Today", labelAr: "النهارده" });
  }
  if (/\b(yesterday)\b|(?:^|\s)(?:امبارح|امس)(?=\s|[؟?!.,]|$)/.test(q)) {
    const yestYmd = addCairoDaysYmd(todayYmd, -1);
    return makeWindow({ key: "yesterday", from: cairoMidnight(yestYmd), to: todayStart, inclusiveEndCairoDate: yestYmd, labelEn: "Yesterday", labelAr: "امبارح" });
  }
  return null;
}

/**
 * Validates explicit API [from, to) bounds or resolves fallback N Cairo calendar days.
 * Explicit `from` / `to` always take precedence over legacy `days` / `period`. Date-only `to` is inclusive.
 */
/** "This year": from 1 January to today, both Cairo days (YYYY-MM-DD), for the filter chips. */
function thisYear(now = new Date()) {
  const to = Stages.cairoDay(now);
  return { from: `${to.slice(0, 4)}-01-01`, to };
}

function resolveInterval({ from = null, to = null, days = 30, now = new Date(), maxDays = MAX_RANGE_DAYS } = {}) {
  const todayYmd = Stages.cairoDay(now);
  if (from || to) {
    const parseBound = (v, isEnd) => {
      const s = String(v || "").trim();
      if (/^\d{4}-\d{2}-\d{2}$/.test(s)) {
        return cairoMidnight(isEnd ? addCairoDaysYmd(s, 1) : s);
      }
      const d = new Date(s);
      return Number.isNaN(d.getTime()) ? null : d;
    };
    const fromDt = from ? parseBound(from, false) : cairoMidnight(addCairoDaysYmd(todayYmd, -Math.max(1, Number(days) || 30) + 1));
    const toDt = to ? parseBound(to, true) : cairoMidnight(addCairoDaysYmd(todayYmd, 1));
    if (!fromDt || !toDt || fromDt >= toDt) return { error: "invalid_range" };
    if ((toDt.getTime() - fromDt.getTime()) / DAY_MS > maxDays) return { error: "range_too_large" };
    return { from: fromDt, to: toDt, since: fromDt, until: toDt, kind: "explicit" };
  }
  const n = Math.min(maxDays, Math.max(1, Number(days) || 30));
  const fromDt = cairoMidnight(addCairoDaysYmd(todayYmd, -(n - 1)));
  const toDt = cairoMidnight(addCairoDaysYmd(todayYmd, 1));
  return { from: fromDt, to: toDt, since: fromDt, until: toDt, kind: "days" };
}

const SOURCE_ALIASES = [
  ["Facebook", /\b(facebook|fb|meta)\b|فيسبوك|فيس بوك|ميتا/],
  ["Instagram", /\b(instagram|ig|insta)\b|انستجرام|انستا/],
  ["WhatsApp", /\b(whatsapp|wa)\b|واتساب/],
  ["TikTok", /\btiktok\b|تيك توك/],
  ["Google", /\bgoogle\b|جوجل/],
  ["OLX-Dubizzle", /\b(olx|dubizzle)\b|اوليكس|دوبيزل/],
  ["Property Finder", /\bproperty finder\b|بروبرتي فايندر/],
  ["Bayut", /\bbayut\b|بيوت/],
  ["Nawy", /\bnawy\b|نوي/],
  ["Referral", /\breferral\b|ترشيح/],
  ["Walk-in", /\bwalk[- ]?in\b|زياره (?:المكتب|الشركه)/],
  ["Unit link", /\bunit link\b|لينك وحده/]
];

function extractSourceFilter(q) {
  for (const [canonical, re] of SOURCE_ALIASES) {
    if (re.test(q)) return canonical;
  }
  return null;
}

function stripWindowWords(raw) {
  return digitWords(String(raw || ""))
    .replace(PERFORMANCE_MONTHS_RE, "")
    .replace(new RegExp(`(?:من\\s+)?\\d{1,2}\\s*(?:-|–|—|to|through|لـ|ل|الي|حتي)\\s*\\d{1,2}\\s+(?:${MONTH_PATTERN})(?:\\s+\\d{4})?`, "gi"), "")
    .replace(new RegExp(`\\b(?:${MONTH_PATTERN})\\s+\\d{1,2}\\s*(?:-|–|—|to|through)\\s*(?:(?:${MONTH_PATTERN})\\s+)?\\d{1,2}(?:\\s*,?\\s*\\d{4})?\\b`, "gi"), "")
    .replace(/\b\d{4}-\d{2}-\d{2}\s*(?:-|–|—|to|through|لـ|ل|الي|حتي)\s*\d{4}-\d{2}-\d{2}\b/gi, "")
    .replace(/\b(?:since|from)\s+(?:yesterday|today|\d{4}-\d{2}-\d{2})\b|(?<![ء-ي])من\s+(?:امبارح|امس|النهارده|اليوم|\d{4}-\d{2}-\d{2})/gi, "")
    .replace(/\b(?:last|past)\s+\d+\s+(?:h(?:ours?|rs?)?|days?|weeks?)\b|(?:اخر|خلال)\s+(?:\d+|تلات|ثلاث|ثلاثه|تلاته)\s*(?:ساعه|ساعات|يوم|ايام|اسبوع|اسابيع|اسبوعين)/gi, "")
    .replace(/\b(today|tomorrow|yesterday|this week|last week|last 2 weeks|this month|last month|this morning|so far|past 7 days|last 7 days|weekly)\b/gi, "")
    .replace(/الاسبوع ده|هذا الاسبوع|الاسبوع اللي فات|الاسبوع الماضي|اخر اسبوعين|اسبوعين|الشهر ده|هذا الشهر|الشهر اللي فات|الشهر الماضي|اخر 7 ايام|اسبوعيا|الاسبوع الجاي|الاسبوع القادم|الاسبوع الجايه/g, "")
    .replace(/\bnext week\b/gi, "")
    .replace(new RegExp(`${LAST_YEAR}|${THIS_YEAR}|${NAMED_MONTH}`, "gi"), "")
    .replace(/(?:^|\s)(?:النهارده|اليوم|بكره|غدا|امبارح|امس)(?=\s|[؟?!.,]|$)/g, "")
    .replace(/\b(in|on|during|for|within|في|خلال)(?:\s+the)?\s*$/i, "")
    .replace(/[؟?!.,]+$/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

const MY_COMMISSION_RE = /\bmy commissions?\b|(?:^|\s)عمولتي(?:\s|$)|(?:^|\s)عمولاتي(?:\s|$)/;
const DISCIPLINE_RE = /\b(silent|discipline|updating|not updating|update rate|no updates|ghost|inactive brokers?|quiet brokers?|who isn'?t updating|who is not updating)\b|مش بيحدث|مبيحدثش|مبيحدثوش|تحديث التطبيق|الالتزام بالتحديث|التزام الفريق|تحديثات (?:الوسطاء|البروكرز)|(?:الوسطاء|البروكرز) (?:اللي مش بيردوا|الصامتين)|اللي مش بيردوا|مش بيردوا|مبيردوش|مش بيتابعوا|مبيتابعوش|مين مش (?:شغال|بيرد|بيتابع)|مين ساحب|مين نايم|مفيش تحديث|(?:متاخر|متاخرين|بيتاخر|بيتاخروا?) (?:في )?(?:ال)?تحديث/;
const COMMISSIONS_RE = /\b(commissions?|claimable|developer commission|collected|pending commissions?)\b|عمولات|العموله|(?:^|\s)عموله(?:\s|$)|عمولاتي|عموله المطور|مستحقات المطورين|فلوس المطورين|مستحقه/;
const STALE_UNITS_RE = /\b(?:stale|outdated|old) (?:units?|listings?|inventory)\b|\b(?:units?|listings?) (?:not|never|haven'?t been) (?:updated|refreshed|confirmed)\b|\b(?:units?|listings?) (?:that )?need(?:s)? (?:an? )?(?:update|refresh)\b|(?:الوحدات|وحدات|الشقق) (?:اللي )?(?:متحدثتش|مت?حدثتش|مش متحدثه|محتاجه تحديث|قديمه)|وحدات قديمه|(?:الوحدات|وحدات) (?:القديمه )?(?:محتاجه|لازم) (?:تحديث|تتحدث)/;
const WAITING_RE = /waiting.*(?:1\s*h|hour|contact|called)|over (?:an |1 )?hour|delayed (?:first|reply)|late first contact|no first contact|haven'?t been called|waiting\s*(?:for\s*)?(?:a\s*)?reply|مستن(?:ي|يين).*(?:ساعه|تواصل|حد يكلمهم)|مستن(?:ي|يين)\s*رد|اكتر من ساعه|عدي ساعه|تاخر اول تواصل|تاخير اول تواصل|ات[اأ]خر(?:وا)? في اول تواصل|ات[اأ]خرنا عليهم|ت?اخرنا (?:في )?اول|محدش رد عليهم/;
const UNASSIGNED_RE = /\bunassigned\b|\bunallocated\b|not assigned|no broker|without (?:a )?(?:broker|agent|owner)|need(?:s)? (?:a )?broker|(?:من غير|بدون) (?:وسيط|بروكر|سيلز|حد)|مش متوزع|لسه متوزعوش|مش متسلم|لسه متسلموش|مفيش حد مسكهم|محدش استلمهم|محدش مسكهم|ملهمش (?:وسيط|بروكر|broker|حد|سيلز)|محدش (?:ماسك|مسك|متسلم)(?:هم|ها|ه)?|ماسكهم|مفيش (?:حد )?(?:ماسك|مسك)|غير (?:ال)?موزع(?:ين|ه)|مش موزع(?:ين|ه)/;
const OVERDUE_RE = /\boverdue\b|(?:missed|late|pending) follow[ -]?ups?|(?:عملاء|العملاء|ليدز|الليدز|متابعات|المتابعات)\s*(?:ال)?متاخر(?:ين|ه)|متابعات (?:متاخره|فايته|عدت)|المتابعات اللي اتاخرت|عملاء عد[ىي] ميعادهم|مين (?:ال)?متاخر في (?:ال)?متابع|مين اتاخر في (?:ال)?متابع|(?:ال)?متابعات (?:اللي )?(?:فاتت|فاتتني|اتاخرت|عدت)|follow[ -]?ups? (?:i|we) (?:missed|forgot)|(?:late|behind) on follow[ -]?ups?|(?:late|missed) follow|follow[ -]?ups?.*(?:اتاخر|فاتت|متاخر)/;
const UNCONTACTED_RE = /\buncontacted\b|not contacted|never contacted|no contact yet|not called yet|nobody called|haven'?t called|محدش كلم|لسه متكلموش|لسه محدش تواصل|محدش اتصل بيهم|لسه مفيش مكالمه/;
const OPENED_NO_FU_RE = /(?:offer\s*links?|links?).*(?:opened|clicked|viewed).*(?:without|no)\s*follow|(?:opened|clicked|viewed)\s*(?:offer\s*)?links?.*(?:without|no)\s*follow|فتح(?:وا)?\s*(?:ال)?(?:لينك|الرابط|العرض).*(?:مفيش|بدون|محدش)\s*(?:متابع|تابع|كلم)|شافوا العرض ومحدش تابع|(?:viewed|opened|saw|seen) (?:the )?offers?.*(?:without|no)\s*follow/;
const APPROACHING_SLA_RE = /مين قرب يتاخر|\bapproaching\s*sla\b|close\s*to\s*sla|near\s*sla|sla\s*soon|about\s*to\s*breach|almost\s*overdue|قربوا\s*(?:علي|يكسروا|يعدوا|يخلصوا|يتاخروا)\s*(?:sla|وقت\s*الرد|المهله)?/;
const STUCK_BROKERS_RE = /\b(?:brokers?|agents?|leads?)\b.*(?:no|missing)\s*next\s*step|ranked\s*by\s*no\s*next\s*step|no\s*follow[ -]?up\s*scheduled|بدون\s*(?:خطوه\s*جايه|متابعه\s*جايه)|من\s*غير\s*خطوه|مفيش\s*خطوه\s*جايه/;
const RESPONSE_TIME_RE = /\b(response time|first response|reply time|avg response|average response|median response|fastest|slowest|who replied|who responded|speed to lead)\b|how fast.*(?:respond|reply)|وقت الرد|متوسط الرد|اول رد|اسرع (?:رد|واحد بيرد)|ابط[اأ] (?:رد|واحد بيرد)|سرعه الرد|بنرد.*قد ايه|مين رد/;
const WIN_LOSS_RE = /\b(win\s*\/?\s*loss|win rate|conversion rate|closing rate|lost reasons?|why.*los(?:e|ing|t))\b|اسباب (?:ال)?خسار|ليه بنخسر|ليه (?:ال)?(?:عملاء|ليدز) (?:بتروح|بيروحوا|بيمشوا)|الصفقات اللي ضاعت|معدل القفل|نسبه القفل|نسبه النجاح|الخساير/;
const SOURCES_RE = /\b(sources?|facebook|fb|meta|instagram|tiktok|google|olx|dubizzle|bayut|property finder|nawy|marketing|ad spend|cpl|cpd|campaigns?|best lead source|marketing roi)\b|where are leads coming from|مصادر|مصدر|احسن مصدر|افضل مصدر|العملاء جايين منين|ليدز جايين منين|فيسبوك|فيس بوك|انستجرام|تيك توك|جوجل|اوليكس|دوبيزل|بروبرتي|بيوت|نوي|تسويق|اعلانات/;
const LEASES_RE = /\b(leases?|expiring|rent ending|renewals?)\b|عقود (?:ال)?ايجار|ايجارات (?:قربت|هت)تخلص|ايجارات|تجديد الايجار|(?:ال)?عقود (?:اللي )?(?:قربت|هت)/;
const BRIEF_RE = /\b(dashboard|executive brief|agency brief|daily brief|my stats|my summary|my performance|my activity|summary|overview|performance|stuck|activity|how are we doing|today'?s summary|what happened today)\b|ملخص(?:ي)?|احصائياتي|ادائي|شغلي|تقرير(?: اليوم)?|لوحه الشركه|اداء الشركه|حاله الشركه|وضع الشركه|اخبار الشركه|الوضع ايه/;

const RANKING_RE = /\b(?:top|best|leaderboard|ranking|rankings|rank)\b.*\b(?:brokers?|agents?|sales(?:people)?|team)\b|\b(?:brokers?|agents?|salespeople)\b.*\b(?:leaderboard|ranking|ranked|top|best)\b|\bleaderboard\b|ترتيب (?:ال)?(?:بروكرز|بروكر|وسطاء|وسيط|سيلز|فريق|تيم)|(?:احسن|افضل|اشطر|اقوي) (?:بروكر|وسيط|سيلز|واحد في الفريق)|مين (?:احسن|افضل|اشطر|اقوي) (?:واحد|حد)/;
const HOW_ARE_WE_RE = /(?:احنا|الشركه|الدنيا|الشغل|الشغل عندنا) عامل(?:ين|ه)? ايه|ماشي(?:ه)? ازاي|how (?:is|are) (?:the )?(?:business|everything|things|we)|ملخص (?:ال)?(?:شهر|اسبوع|يوم)/;
// Viewings scheduled today / tomorrow at agency/team level (not past broker activity query).
const SCHEDULED_VIEWINGS_RE = /\b(?:how many |what |list |any |upcoming |scheduled )?(?:viewings?|showings?) (?:do we have|are scheduled|we have|planned)? ?(?:today|tomorrow)?\b|\bwho has (?:a )?(?:showing|viewing)\b|عندنا (?:كام )?معاين|معاينات (?:النهارده|بكره|امتي)|مين (?:كان )?عنده معاين|جدول المعاينات/;

// Broker & team activity queries: "what did sara do today", "how many viewings did omar do this week", "calls by ali", "omar's team this week"
const TEAM_POSSESSIVE_RE = /^(?:what did |how did |how many (?:viewings?|calls?|updates?|leads?|deals?) did )?(.+?)(?:'s|’s)?\s+team(?:\s+do|\s+make|\s+close|\s+log)?(?:\s+(.+))?$/;
const TEAM_AR_RE = /^(?:شغل|اداء|تقييم|ملخص|اخبار|احصائيات|معاينات|مكالمات|تحديثات)?\s*(?:فريق|تيم)\s+(.+?)(?:\s+عمل(?:ت)? ايه)?$/;
const BROKER_ACTIVITY_RE = /^(?:what (?:did|has)|how did|how many (?:viewings?|showings?|calls?|updates?|leads?|deals?|معاينات|معاينه|مكالمات|مكالمه) (?:did|does|do)|(?:viewings?|showings?) (?:by|for|of)|calls? (?:by|for|of)|updates? (?:by|for|of)|stats for|summary for|report for|check on|how is|performance of|scorecard for|status of)\s+(.+?)(?:\s+(?:do|doing|done|have|has|make|get|log|close|completed))?$/;
const BROKER_ACTIVITY_AR_RE = /^(?:ايه اخبار|اخبار|اداء|تقييم|شغل|ملخص|احصائيات|نتايج|ارقام|معاينات|مكالمات|تحديثات)\s+(.+?)$/;
// "كام معاينة عمل <name>", "كام مكالمة <name> عملت", "كام مكالمة عملت" (no name = the asker).
// One verb table for every Arabic activity question: stem + person suffix (ت I/you/she, تي you-f, وا they, نا we, و). Plural = team.
const AR_VERB_STEM = "(?:عمل|ضاف|ضف|ضيف|سجل|اتصل|كلم|اتكلم|قفل|باع|بع|جاب|جب|دخل|حجز|شاف|شف)";
const AR_VERB = `${AR_VERB_STEM}(?:ت|تي|وا|نا|و)?`;
const AR_VERB_WORD_RE = new RegExp(String.raw`(?:^|\s)${AR_VERB}(?=\s|$)`);
const AR_VERB_PLURAL_RE = new RegExp(String.raw`^${AR_VERB_STEM}(?:وا|نا|و)$`);
const AR_VERB_SINGULAR_RE = new RegExp(String.raw`^${AR_VERB_STEM}(?:ت|تي)?$`);
const AR_METRIC = "(?:معاينه|معاينات|مكالمه|مكالمات|showings?|viewings?|calls?)";
const BROKER_COUNT_AR_RE = new RegExp(String.raw`^(?:كام|كم)\s+${AR_METRIC}\s+(?:${AR_VERB}\s+)?(.+?)(?:\s+${AR_VERB})?$`);
// "Mona calls this week": a name then the metric word, only with a window so "cold calls" / "overdue calls" stay out.
const SELF_COUNT_AR_RE = new RegExp(String.raw`^${AR_VERB}\s+(?:كام|كم)\s+(?:${AR_METRIC}|ليد|ليدز|عميل|عملاء)$`);
const BROKER_METRIC_EN_RE = /^(.+?)(?:'s|’s)?\s+(?:calls?|showings?|viewings?)$/;
const NOT_A_BROKER_RE = /^(?:my|our|the|all|cold|overdue|missed|due|late|new|total|today|team|agency|upcoming|scheduled|any|no|how|what)\b/;
// "ليدز منى" / "leads of Mona": one broker's leads (count + list).
const LEADS_OF_RE = /^(?:ليدز|عملاء|leads|clients)\s+(?:(?:of|for|بتاعت|بتوع|ل)\s+)?(.+)$/;
const SELF_SUBJECT_RE = new RegExp(String.raw`^(?:i|me|myself|انا|${AR_VERB_SINGULAR_RE.source.slice(1, -1)})$`);
const BROKER_WORK_AR_RE = new RegExp(String.raw`^(.+?)\s+(?:${AR_VERB}|حدث|حدثت|عنده|عندها|اخباره|اخبارها)(?=\s|$)\s*(?:ايه|كام)?`);
const AGENCY_DO_RE = /\b(?:what did (?:the )?(?:agency|we|everyone|team) do|how many (?:viewings?|calls?|updates?|leads?|deals?) (?:did )?(?:the )?(?:agency|we)|(?:agency|team) activity)\b|الشركه عملت ايه|عملنا ايه|كام (?:مكالمه|معاينه|تحديث|صفقه)/;

// Clear words name the market. Soft words ("مشروع", a developer) mean Primary only when no property type is asked for.
const PRIMARY_CLEAR_RE = /\b(primary|off[- ]plan|first[- ]hand|from (?:the )?developer|projects|launch(?:es)?)\b|برايمر[ي]|من المطور|من الشركه|علي الخريطه|اول سكن|فرست هاند|مشاريع/;
const PRIMARY_SOFT_RE = /\b(developers?|project)\b|مطور(?:ين)?|مشروع/;
const PRIMARY_EXPLICIT_RE = new RegExp(`${PRIMARY_CLEAR_RE.source}|${PRIMARY_SOFT_RE.source}`);
const UNIT_TYPE_RE = /\b(?:apartments?|villas?|town ?houses?|twin ?houses?|duplex(?:es)?|penthouses?|studios?|chalets?|flats?|units?)\b|شقه|شقق|فيلا|فلل|دوبلكس|ستوديو|بنتهاوس|شاليه|تاون|توين|وحده|وحدات/;
const PRIMARY_WEAK_RE = /\b(payment plan|delivery|deliver|handover)\b|انظمه (?:ال)?سداد|تسهيلات|استلام|توصيل|قسط|مقدم/;
const PRIMARY_RE = new RegExp(`${PRIMARY_EXPLICIT_RE.source}|${PRIMARY_WEAK_RE.source}`);
const AMBIGUOUS_FINANCE_RE = /\b(down ?payment|monthly)\b|مقدم|قسط/;
const RESALE_EXPLICIT_RE = /\b(?:resale|re[- ]sale|secondary|second[- ]hand)\b|ريسيل|ري سيل|اعاده (?:ال)?بيع|سكند هاند|من (?:ال)?مالك|تكمل[هة]\s+(?:ال)?اقساط/;
// Conditions both markets have, asked about a property: ask which market.
const AMBIGUOUS_TERMS_RE = /\b(?:installments?|payment plan|under construction)\b|\b(?:delivery|handover)\b.{0,12}20\d\d|تقسيط|انظمه (?:ال)?سداد|تحت (?:ال)?انشاء|استلام.{0,8}(?:20|٢٠)/;
const UNIT_CODE_LOCKLESS_RE = /\b[a-z]{1,6}-?[a-z]?\d{2,}\b|\b[a-z]{1,6}-[a-z0-9]*\d[a-z0-9]*\b/i;
const BARE_BUDGET_RE = /^(?:under|below|max|up to|اقل من|تحت|لحد|بحد اقصي)\s+[\d.,٠-٩]+\s*(?:k|m|million|الف|مليون)?$/;
const EXCLUDE_PRIMARY_RE = /(?:^|\s)(?:no|not|exclude|without)\s+(?:primary|developers?|projects?)\b|مفيش\s+برايمر[ي]|بدون\s+برايمر[ي]|مش\s+برايمر[ي]|غير\s+برايمر[ي]/;
const EXCLUDE_RESALE_RE = /(?:^|\s)(?:no|not|exclude|without)\s+resale\b|مفيش\s+ريسيل|بدون\s+ريسيل|مش\s+ريسيل|غير\s+ريسيل/;
const UNIT_RE = /\b(apartment|villa|townhouse|twin|duplex|penthouse|studio|chalet|resale|rent|sale|sqm|m2|bedroom|beds?|bath)\b|شقه|شقق|فيلا|فلل|دوبلكس|ستوديو|ريسيل|غرف|متر|مليون|تجمع|زايد|اكتوبر|مدينتي|رحاب|مراسي/;
const UNIT_CODE_RE = /\b[a-z]{1,4}-?\d{2,}\b/i;
const INVENTORY_COUNT_RE = /^(?:how many|count|total)\s+(?:available\s+)?(?:apartments?|villas?|units?|listings?|properties|studios?|duplex(?:es)?|townhouses?|penthouses?|chalets?)\b|^(?:كام|كم|عدد)\s+(?:ال)?(?:شقه|شقق|فيلا|فلل|وحده|وحدات|دوبلكس|ستوديو|تاون|توين|بنتهاوس|شاليه)/;
// Clearly not real estate. Guarded by UNIT_RE/PRIMARY_EXPLICIT_RE so "شقة قريبة من النادي" or a Zamalek flat still search.
const OFF_TOPIC_RE = /\b(?:weather|forecast|temperature outside|football|soccer|match scores?|who won the (?:match|game)|world cup|premier league|jokes?|recipes?|how to cook|prayer times?|adhan|azan|(?:latest|breaking|today'?s) news|news headlines)\b|الطقس|درجه الحراره|الجو (?:ايه|عامل|حر|برد)|هتمطر|ماتش|كوره|نتيجه (?:الماتش|المباراه)|مباراه|(?:^|\s)(?:نكته|نكت)(?:\s|$)|اضحكني|وصفه|طريقه (?:عمل|تحضير|طبخ)|مواقيت الصلاه|مواعيد الصلاه|الاذان|اخبار (?:مصر|العالم|السياسه|الكوره|الفن)|نشره الاخبار|سياسه|السياسه|انتخابات|الحكومه|الرئيس|politic|election|president|government/;
const GREETING_RE = /^(?:hi|hello|hey|hola|good (?:morning|evening)|how are you|thanks|thank you|ازيك|ازايك|اخبارك|عامل ايه|عامله ايه|صباح الخير|مساء الخير|السلام عليكم|اهلا|اهلا وسهلا|مرحبا|هاي|شكرا|تسلم)(?:\s+(?:ايه|there|bot|assistant|team|all|everyone|باشا|ورحمه الله|يا\s+\S+))*$/;
const CRM_VOCAB_RE = /\b(?:clients?|leads?|follow[ -]?ups?|brokers?|agents?|sales(?:people)?|team|reports?|summary|deals?|commissions?|sources?|kpi|pipeline|performance|viewings?)\b|عميل|عملاء|ليدز|ليد|متابع|بروكر|وسيط|وسطاء|سيلز|فريق|تيم|تقرير|ملخص|صفقه|صفقات|عموله|عمولات|مصدر|مصادر|معاين|ادا[ءي]/;
const PROPERTY_EXTRA_RE = /\b(?:house|land|shop|office|building|room|rooms|flat|property|properties|unit|units|million)\b|\d(?:\.?\d*)?\s?(?:m|k)\b|بيت|ارض|محل|مكتب|عماره|اوض|اوضه|وحده|وحدات/;
const DEALS_RE = /\bdeals?\b|صفقات|صفقه|(?:كام|كم)\s+ديل/;
// "who closed the most deals" is a broker ranking by closed deals (crm_team), not a deal total.
const DEAL_RANK_RE = /\b(?:closed|closes|close|sold) (?:the )?(?:most|more|top|best)\b|\btop closers?\b|\bbest closers?\b|\bmost deals\b|مين (?:قفل|قفلت|قفلوا) (?:اكتر|اعلي)|(?:اكتر|اعلي) (?:واحد |حد |بروكر )?(?:قفل|قفلت)|اكتر صفقات/;
// Profit / income = developer commissions plus resale and rental commission (crm_commissions, job profit).
const PROFIT_RE = /\b(?:profits?|profitable|revenues?|income|earnings?|earned|earn|make money)\b|how much (?:did )?(?:we|i) (?:make|made)\b|ربح|ارباح|كسبنا|كسبت|(?:^|\s)(?:دخل|دخلنا|ايراد|ايرادات)(?=\s|$|[؟?!.,])|عملنا كام(?!\s+(?:معاين|مكالم|ليد|عميل|عملاء))/;

function parseMarketSignals(q) {
  const exclusions = [];
  if (EXCLUDE_PRIMARY_RE.test(q)) exclusions.push("primary");
  if (EXCLUDE_RESALE_RE.test(q)) exclusions.push("resale");
  const strippedExcl = q
    .replace(/(?:^|\s)(?:no|not|exclude|without)\s+(?:primary|developers?|projects?|resale)\b/g, " ")
    .replace(/(?:مفيش|بدون|مش|غير)\s+(?:برايمر[ي]|ريسيل)/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  const hasResale = RESALE_EXPLICIT_RE.test(strippedExcl);
  const hasPrimary = PRIMARY_CLEAR_RE.test(strippedExcl) || (!hasResale && PRIMARY_SOFT_RE.test(strippedExcl) && !UNIT_TYPE_RE.test(strippedExcl) && !COMMISSIONS_RE.test(strippedExcl));
  let market = null;
  if (exclusions.includes("primary") || (hasResale && !hasPrimary)) market = "resale";
  else if (exclusions.includes("resale") || (hasPrimary && !hasResale)) market = "primary";
  return { market, exclusions, hasResale, hasPrimary, hasBothExplicit: hasResale && hasPrimary };
}

function parseDealQuery(q, raw, now) {
  const windowInfo = extractTimeWindow(q, now);
  const { market, exclusions } = parseMarketSignals(q);
  const stripped = stripWindowWords(q);
  const brokerRole = /\b(involved|split|shared|participat)\b|شارك|مشترك|سبليت/.test(q) ? "participant" : "closer";

  let brokerQuery = null;
  const brEn1 = stripped.match(/\bclosed by\s+([a-z\u0621-\u064a]+(?:\s+[a-z\u0621-\u064a]+)?)(?:\s+(?:in|on|during|for)\b|$)/i);
  const brEn2 = stripped.match(/\bdeals?\s+([a-z\u0621-\u064a]+?(?:\s+[a-z\u0621-\u064a]+?)?)\s+(?:was|were|is)\s+(?:involved|closed|made)\b/i)
    || stripped.match(/\bdeals?\s+([a-z\u0621-\u064a]+?(?:\s+[a-z\u0621-\u064a]+?)?)\s+(?:involved|closed|made)\b/i);
  const brEn3 = stripped.match(/\bdeals?\s+(?:for|by)\s+([a-z\u0621-\u064a]+(?:\s+[a-z\u0621-\u064a]+)?)(?:\s+(?:in|on|during)\b|$)/i);
  const brAr = stripped.match(/(?:^|\s)(?:قفلها|شارك فيها|لـ|ل)\s+([a-z\u0621-\u064a]+)(?:\s+(?:في|خلال)\b|$)/i);
  const namedCloser = stripped.match(/^(.+?)\s+(?:قفل|قفلت)\s+(?:كام|كم)\s+(?:صفقه|صفقات|ديل)/);
  const didClose = stripped.match(/\bdeals? did\s+(.+?)\s+(?:close|closed|make|do|sell)\b/i);
  // "صفقات منى": the word after "deals" is a person unless it names a kind of deal or the whole company.
  const ofArabic = stripped.match(/^(?:ال)?صفقات\s+(?!(?:ال)?(?:ريسيل|برايمر|ايجار|بيع|مقفول|جديد|شرك|فريق|تيم|مكتب|كلها|بتاعت|بتوع)|في\s|كام)([a-zء-ي]+(?:\s+[a-zء-ي]+){0,3})$/);
  const rawBroker = namedCloser?.[1] || didClose?.[1] || ofArabic?.[1] || brEn1?.[1] || brEn2?.[1] || brEn3?.[1] || brAr?.[1] || null;
  if (rawBroker && !isGenericAgencySubject(rawBroker) && !/^(?:كام|كم|مين|who)\b|^(?:كام|كم|مين)\s/.test(rawBroker)) brokerQuery = rawBroker.trim();

  let areaQuery = null;
  const arEn = stripped.match(/\bin\s+([a-z\u0621-\u064a]+(?:\s+[a-z\u0621-\u064a]+)?)$/i);
  const arAr = stripped.match(/(?:^|\s)في\s+([a-z\u0621-\u064a]+(?:\s+[a-z\u0621-\u064a]+){0,2})$/i); // \b never matches before Arabic
  const candArea = (arEn?.[1] || arAr?.[1] || "").trim();
  if (candArea && !/\b(resale|primary|deals?|involved)\b|ريسيل|برايمر|الشرك|المكتب|الفريق|التيم/.test(candArea)) {
    areaQuery = candArea;
  }

  return {
    route: "crm_deals",
    job: "deals_report",
    closedOnly: /\b(?:closed|close)\b|قفل|مقفول/.test(q),
    market,
    exclusions,
    brokerQuery,
    brokerRole,
    areaQuery,
    windowInfo
  };
}

function isGenericAgencySubject(s) {
  return /^(?:we|the|my|our|this|the agency|agency|our agency|us|everyone|everybody|company|all|الشركه|احنا|الفريق|فريقي|الكل|كلنا)$/i.test(stripWindowWords(s));
}

// "prices in New Cairo" / "اسعار في التجمع": letters only, so "prices in X under 5m" stays a unit search.
const PRICES_IN_RE = /^(?:(?:what(?:s| is| are)? )?(?:the )?(?:average )?(?:(?:sale|rent|apartments?|villas?|duplex(?:es)?|penthouses?|townhouses?|twin(?:\s*(?:house|villa)s?)?|i[\s-]?villas?|chalets?|studios?|offices?|shops?|clinics?|commercial|land|triplex(?:es)?|sky\s*lofts?|basements?|maisonettes?|roofs?) )*prices?(?: (?:for )?(?:sale|rent))?(?: (?:in|of|for))?|(?:ال)?(?:اسعار|سعر)(?: (?:الوحدات|(?:ال)?شقق|(?:ال)?شقة|(?:ال)?فيلات|(?:ال)?فيلا|(?:ال)?دوبلكس|(?:ال)?بنتهاوس|(?:ال)?تاون\s*هاوس|(?:ال)?توين\s*(?:هاوس|فيلا)|(?:ال)?(?:اي|آي)\s*فيلا|(?:ال)?شاليهات|(?:ال)?شاليه|(?:ال)?استوديو|(?:ال)?ستوديو|(?:ال)?مكاتب|(?:ال)?مكتب|(?:ال)?محلات|(?:ال)?محل|(?:ال)?عيادات|(?:ال)?عيادة|(?:ال)?تجاري|(?:ال)?اراضي|(?:ال)?ارض|(?:ال)?تريبلكس|(?:ال)?روف|(?:ال)?بدروم|(?:ال)?مازونيت|(?:ال)?سكاي\s*لوفت|البيع|الايجار|للبيع|للايجار))*(?: (?:في|ب))?) ([a-zء-ي]+(?: [a-zء-ي]+){0,3})$/;
const PRICE_NON_PLACE_RE = /\b(?:furnished|unfurnished|semi|super|lux|core|resale|primary|ready|installment|bedrooms?|beds?|baths?|rooms?|under|above|below)\b|متشطب|مفروش|قسط|فوري|غرف|حمام|تحت|فوق|متر/;

// "Which clients want X" (crm_client_matches) vs "my client wants X" (unit_search). Plural client words only; typos tolerated.
const CLIENTS_PL_RE = /\b(?:cl(?:ie|ei|e)nts|leads|buyers|customers)\b|عملاء|ليدز/;
const WHO_WANTS_RE = new RegExp([
  /\b(?:wh?ich|what|who(?:'s| is| are)?|show|list|any|find)\b.{0,25}\b(?:cl(?:ie|ei|e)nts?|leads?|buyers?|customers?)\b.{0,40}\b(?:wants?|needs?|looking|searching|interested|requests?|asked|waiting for|match(?:es|ing)?|fits?|suits?)\b/,
  /\b(?:clients?|leads?|buyers?) (?:looking|searching|who (?:want|need|looking)|interested)\b/,
  /\bclient requests?\b|\bmatching (?:clients?|leads?)\b|\bwho (?:wants?|needs?|is looking|looks?|is interested)\b/,
  /مين من (?:ال)?(?:عملاء|ليدز)|(?:ال)?(?:عملاء|ليدز) (?:اللي |الي |ال)?(?:عايزين|عاوزين|محتاجين|بيدورو?ا?|طالبين|مهتمين)|طلبات (?:ال)?(?:عملاء|ليدز)|مين (?:عايز|عاوز|محتاج|بيدور|مهتم|طالب)|تناسب مين|مين ينفع (?:له|ليه|لها|ليها)/
].map((r) => r.source).join("|"));
const MY_CLIENT_RE = /\bmy clients?\b|\b(?:a |one |the )?client (?:wants?|needs?|is looking|looking|budget|has a budget|asks?)\b|عندي (?:عميل|ليد)|عميلي|ليدي|(?:عميل|ليد|زبون) (?:عايز|عاوز|محتاج|بيدور|ميزانيته|معاه|طالب)/;
// «القاهرة الجديدة» is a place, not a new project.
const NEW_CITY_RE = /(?:القاهره|مصر|الاداريه|العلمين|المنصوره|دمياط|اسيوط|سوهاج|المنيا|طيبه|قنا|اسوان|السويس|الفيوم|بني سويف)\s+الجديده/g;
const READY_RE = /\bready\b|move[- ]in\b|\bimmediate (?:delivery|handover)\b|استلام فوري|جاهز/;
const FORCE_UNITS_RE = /^\s*(?:وحدات|units?)\s*[:：]\s*/i;
const FORCE_CLIENTS_RE = /^\s*(?:عملاء|ليدز|clients?|leads?)\s*[:：]\s*/i;

/** "وحدات: ..." / "units: ..." and "ليدز: ..." / "clients: ..." force a route; the prefix is cut off. → { force: "units"|"clients"|null, text } */
function splitForcePrefix(text) {
  const t = String(text || "");
  if (FORCE_UNITS_RE.test(t)) return { force: "units", text: t.replace(FORCE_UNITS_RE, "").trim() };
  if (FORCE_CLIENTS_RE.test(t)) return { force: "clients", text: t.replace(FORCE_CLIENTS_RE, "").trim() };
  return { force: null, text: t.trim() };
}

function clientMatchesRoute(q) {
  const code = q.match(UNIT_CODE_RE);
  return { route: "crm_client_matches", job: "client_matches", unitCode: code ? code[0].toUpperCase() : null, windowInfo: null };
}

function crmRoute(q, raw, now = new Date()) {
  const windowInfo = extractTimeWindow(q, now);

  const pricesIn = q.replace(/[؟?!.,،]+/g, " ").replace(/\s+/g, " ").trim().match(PRICES_IN_RE);
  if (pricesIn && !PRICE_NON_PLACE_RE.test(pricesIn[1])) return { route: "crm_prices", job: "prices", areaQuery: pricesIn[1], windowInfo: null };

  if (/مش بيردوا|مبيردوش|مين مش بيرد/.test(q)) return { route: "crm_leads", queueHint: "waiting-over-1h", groupWaiting: true, windowInfo };
  if (DISCIPLINE_RE.test(q)) return { route: "crm_discipline", windowInfo };
  if (OPENED_NO_FU_RE.test(q)) return { route: "crm_opened_no_followup", windowInfo };
  if (APPROACHING_SLA_RE.test(q)) return { route: "crm_approaching_sla", windowInfo };
  if (STUCK_BROKERS_RE.test(q)) return { route: "crm_stuck_brokers", windowInfo };
  // "my commission": a broker gets their own share (own = true); a manager still gets the developer commissions.
  if (COMMISSIONS_RE.test(q) || MY_COMMISSION_RE.test(q)) return { route: "crm_commissions", windowInfo, ...(MY_COMMISSION_RE.test(q) ? { own: true } : {}) };
  if (STALE_UNITS_RE.test(q)) return { route: "crm_stale_units", windowInfo: null };
  if (WAITING_RE.test(q)) return { route: "crm_leads", queueHint: "waiting-over-1h", windowInfo };
  if (UNASSIGNED_RE.test(q)) return { route: "crm_leads", queueHint: "unassigned", windowInfo };
  if (OVERDUE_RE.test(q)) return { route: "crm_leads", queueHint: "overdue", windowInfo };
  if (UNCONTACTED_RE.test(q) || /(?:عملاء|ليدز)\s+جد[ا]د/.test(q)) return { route: "crm_leads", queueHint: "uncontacted", windowInfo };
  if (WHO_WANTS_RE.test(q)) return clientMatchesRoute(q);
  if (CLIENTS_PL_RE.test(q) && UNIT_CODE_RE.test(q) && !MY_CLIENT_RE.test(q)) return clientMatchesRoute(q);
  if (RESPONSE_TIME_RE.test(q)) {
    const subject = stripWindowWords(q).match(/(?:وقت الرد|متوسط الرد|response time)\s+(?:ل(?:ـ)?|(?:for|of)\s+)(.+)$/);
    const target = subject?.[1]?.trim();
    const named = target && !/^(?:الشركه|المكتب|العملاء|agency|the agency|leads)$/.test(target);
    return { route: "crm_response_time", windowInfo, responseSubject: named ? target : null };
  }
  if (WIN_LOSS_RE.test(q)) return { route: "crm_win_loss", windowInfo };
  if (SOURCES_RE.test(q)) return { route: "crm_sources", sourceFilter: extractSourceFilter(q), windowInfo };
  if (RANKING_RE.test(q) || DEAL_RANK_RE.test(q) || /مين التوب سيلز/.test(q)) return { route: "crm_team", teamQuery: "", windowInfo, rankDeals: true };
  if (PROFIT_RE.test(q)) return { route: "crm_commissions", job: "profit", windowInfo };
  if (/ايه اللي محتاج تدخلي|what needs my attention|^(?:needs action|محتاج تصرف)[؟?]?$/.test(q)) return { route: "crm_owner_priorities" };
  if (HOW_ARE_WE_RE.test(q)) return { route: "crm_brief", windowInfo };
  if (DEALS_RE.test(q)) {
    if (!windowInfo && /من يوم|(?:من\s+)\d{1,2}\s*(?:لـ|ل|الي|حتي)|(?:اخر|خلال)\s+(?:\d+|تلات|سته)\b/.test(q)) {
      return { route: "clarify", clarifyKind: "owner_date" };
    }
    return parseDealQuery(q, raw, now);
  }
  if (LEASES_RE.test(q)) return { route: "crm_leases", windowInfo };

  // Strip time words before extracting broker or team subject so "what did Sara do today" -> "Sara".
  const stripped = stripWindowWords(q);

  const teamEn = TEAM_POSSESSIVE_RE.exec(stripped);
  if (teamEn) {
    const subj = stripWindowWords(teamEn[1]);
    return { route: "crm_team", teamQuery: isGenericAgencySubject(subj) ? "" : subj, windowInfo };
  }
  if (/^(?:(?:the |my |our )?team(?:'s)? (?:performance|stats)|(?:performance|stats) of (?:the |my )?team|(?:شغل|اداء|تقييم|ملخص|اخبار|احصائيات|نتايج)\s+(?:ال)?(?:فريق|تيم))$/.test(stripped)) return { route: "crm_team", teamQuery: "", windowInfo };
  const teamAr = TEAM_AR_RE.exec(stripped);
  if (teamAr) {
    const subj = stripWindowWords(teamAr[1]);
    return { route: "crm_team", teamQuery: isGenericAgencySubject(subj) ? "" : subj, windowInfo };
  }

  // Scheduled viewings today / tomorrow (only when NOT naming a specific broker and not a past-week activity summary).
  const isTodayOrTomorrow = ["today", "tomorrow", "next_week"].includes(windowInfo?.key);
  if (/\b(?:viewings?|showings?)\b|معاين|شوينج/.test(q) && !/\b(?:did|does)\b|\bdo(?! we have)\b|\bby\b|عملها/.test(q) && !AR_VERB_WORD_RE.test(q) && !(/عنده|عندها/.test(q) && !/^(?:مين|من)\s+(?:كان\s+|كانوا\s+)?(?:عنده|عندها)/.test(q)) && (isTodayOrTomorrow || (SCHEDULED_VIEWINGS_RE.test(q) && (!windowInfo || !/\bhow many\b|كام|كم/.test(q))))) {
    return { route: "crm_viewings", windowInfo: windowInfo || extractTimeWindow("today", now) };
  }

  const asBroker = (subj) => (!subj || isGenericAgencySubject(subj)
    ? { route: "crm_brief", windowInfo }
    : SELF_SUBJECT_RE.test(subj) ? { route: "crm_broker", self: true, windowInfo } : { route: "crm_broker", brokerQuery: subj, windowInfo });

  const personEn = /^(?!(?:my|our|the|agency|team|company)\b)(.+?)(?:'s|’s)? (?:performance|stats)$/.exec(stripped);
  if (personEn) return asBroker(personEn[1].trim());
  const brokerEn = BROKER_ACTIVITY_RE.exec(stripped);
  if (brokerEn) return asBroker(stripWindowWords(brokerEn[1]).replace(/\s+(?:do|doing|done|have|has|make|get|log|close|completed)$/i, "").trim());
  // "عملت كام معاينة" / "انا عملت كام مكالمة": past verb, no name = the asker.
  const me = stripped.replace(/^انا\s+/, "").replace(/\s+انا$/, "");
  if (SELF_COUNT_AR_RE.test(me)) return AR_VERB_PLURAL_RE.test(me.split(" ")[0]) ? { route: "crm_team", teamQuery: "", windowInfo } : { route: "crm_broker", self: true, windowInfo };
  const leadsOf = LEADS_OF_RE.exec(stripped);
  if (leadsOf && !isGenericAgencySubject(leadsOf[1]) && !NOT_A_BROKER_RE.test(leadsOf[1]) && !UNIT_RE.test(leadsOf[1]) && !PROPERTY_EXTRA_RE.test(leadsOf[1]) && !/\d/.test(leadsOf[1])) return { ...asBroker(leadsOf[1].trim()), leadsOf: true };
  const countAr = BROKER_COUNT_AR_RE.exec(me);
  if (countAr) return AR_VERB_PLURAL_RE.test(countAr[1]) ? { route: "crm_team", teamQuery: "", windowInfo } : asBroker(stripWindowWords(countAr[1]));
  const metricEn = windowInfo && BROKER_METRIC_EN_RE.exec(stripped);
  if (metricEn && !NOT_A_BROKER_RE.test(metricEn[1].trim())) return asBroker(metricEn[1].trim());
  const brokerArWork = BROKER_WORK_AR_RE.exec(stripped);
  if (brokerArWork) {
    const subj = stripWindowWords(brokerArWork[1]);
    if (!subj || isGenericAgencySubject(subj)) return { route: "crm_brief", windowInfo };
    return asBroker(subj);
  }
  const brokerAr = BROKER_ACTIVITY_AR_RE.exec(stripped);
  if (brokerAr) {
    const subj = stripWindowWords(brokerAr[1]);
    if (!subj || isGenericAgencySubject(subj)) return { route: "crm_brief", windowInfo };
    return { route: "crm_broker", brokerQuery: subj, windowInfo };
  }

  if (AGENCY_DO_RE.test(q)) return { route: "crm_brief", windowInfo: windowInfo || extractTimeWindow("today", now) };
  if (BRIEF_RE.test(q)) return { route: "crm_brief", windowInfo };
  return null;
}

function parseBudgetAmount(raw) {
  const ascii = Phone.toAsciiDigits(String(raw || "")).replace(/,/g, "").trim().toLowerCase();
  const m = ascii.match(/^(?:(\d+(?:\.\d+)?)\s*)?(k|m|مليون|الف)$/) || ascii.match(/^(\d+(?:\.\d+)?)$/);
  if (!m) return null;
  const num = m[1] ? Number(m[1]) : 1;
  if (!Number.isFinite(num) || num <= 0) return null;
  const unit = m[2] || "";
  if (unit === "m" || unit === "مليون") return Math.round(num * 1_000_000);
  if (unit === "k" || unit === "الف") return Math.round(num * 1_000);
  return Math.round(num);
}

// "compare these" / "قارن" / "الأولى والتانية": units come from the last search (previousContext.unitCodes).
const COMPARE_RE = /^(?:(?:please )?compare\b|قارن|مقارنه|(?:the )?(?:first|top) (?:two|2|three|3)(?: units?)?$|(?:these|those) (?:units?|two)$|الاولي و ?(?:ال)?تاني|اول (?:اتنين|وحدتين|تلاته)$)/;

function detectFollowup(q) {
  const trimmed = String(q || "").trim().replace(/[؟?!.,]+$/g, "").trim();
  if (!trimmed) return null;
  const b1 = trimmed.match(/^(?:only|just)\s+(?:by|for|closed by|with)\s+([a-z\u0621-\u064a]+(?:\s+[a-z\u0621-\u064a]+)?)$/i)
    || trimmed.match(/^(?:بس\s+(?:بتوع|لـ|ل|قفلها)|(?:بتوع|قفلها))\s+([a-z\u0621-\u064a]+)(?:\s+بس)?$/i)
    || (/^بس\s+بتوع\s+/i.test(trimmed) ? trimmed.match(/^بس\s+بتوع\s+([a-z\u0621-\u064a]+)$/i) : null);
  if (b1 && /\b(?:only|just)\b|بس|بتوع/i.test(trimmed)) {
    return { kind: "filter_broker", brokerQuery: b1[1].trim() };
  }
  const incEn = trimmed.match(/^(?:if we |what if we )?(?:increase|bump|raise|add)\s+(?:the\s+)?budget\s+(?:by\s+)?([\d.,٠-٩]+\s*(?:k|m)?)$/i);
  const incAr = trimmed.match(/^(?:لو\s+)?(?:زودنا|زود|زودي|نزود|ارفع|رفعنا|كبر|كبرنا)\s+(?:الميزانيه|البادجت)\s*(?:بـ|ب)?\s*((?:[\d.,٠-٩]+\s*)?(?:الف|مليون)|[\d.,٠-٩]+)$/i);
  if (incEn || incAr) {
    const delta = parseBudgetAmount((incEn || incAr)[1]);
    if (delta) return { kind: "raise_budget", delta };
  }
  return null;
}

/**
 * Classifies one assistant query into an execution route.
 * Explicit modes (`resale`, `primary`, `reports`) lock routing strictly without cross-contamination.
 */
const PERIOD_COMPARISON_RE = /مقارنه|مقابل|^قارن\s|\b(?:compare|compared|versus|vs\.?)(?:\s|$)/;
const PERFORMANCE_RE = /اداء|احصائيات|انتاجيه|عمل ايه|شغل|صفقات|بروكر|تيم|فريق|الشركه|المكتب|\b(?:performance|stats|deals?|brokers?|teams?|agency|how did)\b/;
const ROSTER_RE = /^(?:(?:عندنا\s+)?(?:كام|كم|عدد)\s+(?:(?:ال)?بروكر(?:ز)?|(?:ال)?وسطاء|(?:ال)?تيم(?:ات)?|(?:ال)?فرق|فريق)|how many (?:active )?(?:brokers|teams)|(?:broker|team) count)(?:\s+(?:عندنا|نشط(?:ين)?|في الشركه|in (?:our|the) agency|do we have))*$/;
const PERFORMANCE_MONTHS_RE = /(?:اخر|خلال)\s+([1-6]|تلات|ثلاث|سته)\s*(?:شهور|اشهر|شهر)|\b(?:last|past|over)\s+([1-6]|three|six)\s+months?\b/;
const performanceMonthCount = (match) =>
  Number(match[1] || match[2]) || (/سته|six/.test(match[0]) ? 6 : 3);

function performanceMonthDates(today, offset, toDate = false) {
  const [year, month, day] = today.split("-").map(Number);
  const start = new Date(Date.UTC(year, month - 1 + offset, 1)).toISOString().slice(0, 10);
  const last = new Date(Date.UTC(year, month + offset, 0)).toISOString().slice(0, 10);
  const end = toDate ? start.slice(0, 8) + pad2(Math.min(day, Number(last.slice(-2)))) : last;
  return resolveRangeFromYmds("performance_month", start, end, start.slice(0, 7), start.slice(0, 7));
}

const PERFORMANCE_PERIODS = [
  [/(?:نفس\s+الشهر\s+السنه\s+(?:اللي فاتت|الماضيه)|same month last year)/g, "year"],
  [/(?:(?:ب)?الشهر اللي فات|(?:ب)?الشهر الماضي|\blast month\b)/g, "last_month"],
  [/(?:الشهر ده|هذا الشهر|\bthis month\b)/g, "this_month"],
  [/(?:الاسبوع اللي فات|الاسبوع الماضي|\blast week\b)/g, "last_week"],
  [/(?:الاسبوع ده|هذا الاسبوع|\bthis week\b)/g, "this_week"]
];

function ownerLeadActivity(q, now) {
  const windowInfo = extractTimeWindow(q, now);
  const plain = stripWindowWords(q).replace(/[؟?!،.]+/g, " ").replace(/\s+/g, " ").trim();
  const assigned = plain.match(/^how many leads does (.+?) have$/)
    || plain.match(/^(.+?)\s+عنده\s+(?:كام|كم)\s+(?:ليد|عميل)$/)
    || plain.match(/^(?:كام|كم)\s+(?:ليد|عميل)\s+(?:عند|مع)\s+(.+)$/);
  const added = plain.match(/^how many leads did (.+?) (?:add|create|capture)$/)
    || plain.match(/^(?:كام|كم)\s+(?:ليد|عميل)\s+(?:ضاف|اضاف|سجل|دخل)(?:ت)?\s+(.+)$/)
    || plain.match(/^(?:كام|كم)\s+(?:ليد|عميل)\s+(.+?)\s+(?:ضاف|اضاف|سجل|دخل)(?:ت)?(?:هم)?$/)
    || plain.match(/^(.+?)\s+(?:ضاف|اضاف|سجل|دخل)(?:ت)?\s+(?:كام|كم)\s+(?:ليد|عميل)$/);
  const followUps = plain.match(/^how many follow[ -]?ups did (.+?) (?:do|complete|finish)(?:\s+.*)?$/)
    || plain.match(/^(?:كام|كم)\s+(?:متابعه|فولو اب)\s+(?:خلص|عمل|كمل)\s+(.+?)(?:\s+(?:وعلي|علي)\s+كام.+)?$/)
    || plain.match(/^(?:كام|كم)\s+(?:متابعه|فولو اب)\s+(.+?)\s+(?:خلص|عمل|كمل)(?:ها|هم)?$/)
    || plain.match(/^(.+?)\s+(?:خلص|عمل|كمل)\s+(?:كام|كم)\s+(?:متابعه|فولو اب)(?:\s+(?:وعلي|علي)\s+كام.+)?$/);
  const name = (assigned || added || followUps)?.[1];
  if (!name) return null;
  const subject = /^(?:we|احنا|الشركه|المكتب)$/.test(name) ? "" : name;
  return {
    route: "crm_owner_lead_activity",
    subjects: [subject],
    leadActivity: assigned ? "assigned" : added ? "created" : "followed_up",
    windows: [windowInfo || extractTimeWindow("today", now)]
  };
}
function ownerPerformance(q, now) {
  q = q.replace(/[؟?!،.]+/g, " ").trim();
  if (ROSTER_RE.test(q)) {
    return { route: "crm_roster_count", rosterKind: /تيم|فرق|فريق|\bteams?\b/.test(q) ? "teams" : "brokers" };
  }
  const compare = PERIOD_COMPARISON_RE.test(q);
  const months = q.match(PERFORMANCE_MONTHS_RE);
  const twoPeriods = compare && PERFORMANCE_PERIODS.filter(([pattern]) => q.search(pattern) >= 0).length >= 2;
  if ((!PERFORMANCE_RE.test(q) && !twoPeriods) || (!compare && !(months && /^(?:اداء|احصائيات|شغل|performance|stats|how did)|عمل ايه|\bperformance\b/.test(q)))) return null;

  const today = Stages.cairoDay(now);
  const windows = [];
  const explicitRanges = /(?:من\s+|from\s+)?\b\d{4}-\d{2}-\d{2}\s*(?:to|through|لـ|ل|الي|حتي|–|—)\s*\d{4}-\d{2}-\d{2}\b/g;
  q = q.replace(explicitRanges, (text) => {
    windows.push(extractTimeWindow(text, now));
    return " ";
  });
  if (months) {
    const n = performanceMonthCount(months);
    for (let offset = 1 - n; offset <= 0; offset++) windows.push(performanceMonthDates(today, offset, offset === 0));
    q = q.replace(months[0], " ");
  }
  for (const [pattern, key] of PERFORMANCE_PERIODS) {
    const match = q.match(pattern);
    if (!match) continue;
    windows.push(key === "year" ? performanceMonthDates(today, -12, true) : key === "this_month" ? performanceMonthDates(today, 0, true) : extractTimeWindow(match[0], now));
    q = q.replace(pattern, " ");
  }

  const subject = q
    .replace(/^(?:قارن|compare)\s+/, "")
    .replace(/^(?:how did\s+|(?:the\s+)?(?:performance|stats|deals)\s+(?:of\s+|for\s+)?|(?:اداء|احصائيات|شغل|صفقات)\s*)/, "")
    .replace(/(?:مقارنه\s*(?:ب|مع)?(?=\s|$)|مقابل|\b(?:compared(?: to| with)?|versus|vs|with|and)\b(?=\s*$)|\b(?:compared(?: to| with)?|versus|vs)\b|\b(?:do|perform|performance)\b|عمل ايه)\s*/g, " ")
    .replace(/\s+/g, " ").trim();
  const separator = windows.length === 1
    ? /\s+(?:and|with|مع|و)\s+|\s+و(?=\S)/
    : /\s+(?:and|with|مع|و)\s+|\s+و(?=تيم\s|فريق\s|بروكر\s)/;
  const names = subject.split(separator).map((s) => s.trim()).filter(Boolean);
  const subjects = names.length ? names : [""];
  const valid = subjects.length <= 2 && windows.every(Boolean) && new Set(windows.map((w) => w.from.getTime())).size === windows.length &&
    (windows.length >= 2 || (windows.length === 1 && (subjects.length === 2 || Boolean(months))));
  return { route: "crm_performance_compare", subjects, windows: valid ? windows : [] };
}

function classifyAssistantQuery({ text = "", mode = "auto", now = new Date(), previousContext = null, allowFranco = true } = {}) {
  const safeMode = MODES.includes(mode) ? mode : "auto";
  const pf = splitForcePrefix(text);
  // «مستوى منى» asks how Mona is doing, the same as «أداء منى»; only at the start, so a unit's "level" is untouched.
  const q = normalize(allowFranco ? Franco.toArabic(pf.text) : pf.text).replace(/^((?:قارن )?)مستوي /, "$1اداء ");
  if (!q) return { route: "clarify" };
  if (pf.force === "clients") return clientMatchesRoute(q);
  const switchMarket = (market) => ({ route: "clarify", clarifyKind: "switch_market", market, exclusions: [], preservedText: pf.text });
  // A mode is a lock: naming the other market offers a switch instead of answering from the wrong one.
  const otherMarket = (s) => {
    if (s.exclusions.length) return null;
    if (safeMode === "resale" && s.hasPrimary && !s.hasResale) return "primary";
    if (safeMode === "primary" && s.hasResale && !s.hasPrimary) return "resale";
    return null;
  };
  if (pf.force === "units") {
    const forced = parseMarketSignals(q);
    const other = otherMarket(forced);
    if (other) return switchMarket(other);
    const fallback = safeMode === "primary" ? "primary" : (UNIT_CODE_LOCKLESS_RE.test(pf.text) ? null : "resale");
    return { route: "unit_search", job: "find_units", market: forced.market || fallback, exclusions: forced.exclusions };
  }

  // Owner's team comparison: every team side by side, not one team's list.
  if (/^(?:compare|قارن|مقارنه)\s+(?:the )?(?:teams?|الفرق|الفرق دي|التيمات)$|^مقارنه (?:بين )?الفرق$/.test(q.replace(/[؟?!.,،]+$/, "").trim())) {
    return { route: "crm_team", teamQuery: "", windowInfo: extractTimeWindow(q, now), compareTeams: true };
  }
  if (safeMode === "auto" || safeMode === "reports") {
    const performance = ownerLeadActivity(q, now) || ownerPerformance(q, now);
    if (performance) return performance;
  }

  const periodQuestion = q.replace(/^(?:طب|طيب|and|what about)\s+/, "").replace(/[؟?!.,]+$/, "").trim();
  if ((safeMode === "auto" || safeMode === "reports") && previousContext?.job === "deals_report" &&
      !previousContext.market && !previousContext.areaQuery && !previousContext.brokerQuery &&
      /^(?:closed deals by broker|الصفقات المقفوله لكل بروكر)$/.test(periodQuestion)) {
    return { route: "crm_team", teamQuery: "", windowInfo: previousContext.window || null, rankDeals: true };
  }
  if ((safeMode === "auto" || safeMode === "reports") && previousContext?.job === "deals_report" &&
      /^(?:الشهر (?:ده|اللي فات)|الاسبوع (?:ده|اللي فات)|(?:this|last) (?:month|week)|(?:اخر|last)\s+\d+\s+(?:ايام|يوم|days?))$/.test(periodQuestion)) {
    return {
      route: "crm_deals", job: "deals_report", windowInfo: extractTimeWindow(periodQuestion, now),
      market: previousContext.market, brokerRole: previousContext.brokerRole, brokerQuery: previousContext.brokerQuery,
      areaQuery: previousContext.areaQuery, closedOnly: previousContext.closedOnly === true
    };
  }
  if (previousContext?.job === "find_units" && BARE_BUDGET_RE.test(q.replace(/[؟?!.,،]+$/g, "").trim())) {
    return { route: "clarify", clarifyKind: "missing_context", market: null, exclusions: [], preservedText: text };
  }
  const followup = detectFollowup(q);
  if (followup) {
    if (!previousContext || typeof previousContext !== "object" || !previousContext.job) {
      return { route: "clarify", clarifyKind: "missing_context", market: null, exclusions: [], preservedText: text };
    }
    if (followup.kind === "filter_broker") {
      if (previousContext.job === "deals_report") {
        return {
          route: "crm_deals",
          job: "deals_report",
          market: previousContext.market || null,
          exclusions: [],
          brokerQuery: followup.brokerQuery,
          brokerRole: previousContext.brokerRole || "closer",
          areaQuery: previousContext.areaQuery || null,
          windowInfo: previousContext.window || null
        };
      }
      if (previousContext.job === "broker_activity" || previousContext.job === "brief") {
        return { route: "crm_broker", brokerQuery: followup.brokerQuery, windowInfo: previousContext.window || null };
      }
      return { route: "clarify", clarifyKind: "missing_context", market: null, exclusions: [], preservedText: text };
    }
    if (followup.kind === "raise_budget") {
      const sameMarket = previousContext.market && (safeMode === "auto" || safeMode === previousContext.market);
      if (previousContext.job === "find_units" && sameMarket && safeMode !== "primary" && (previousContext.f || previousContext.originalQuery)) {
        return {
          route: "unit_search",
          job: "find_units",
          market: previousContext.market,
          exclusions: [],
          budgetBump: {
            baseQuery: previousContext.originalQuery || "",
            baseMaxPrice: previousContext.maxPrice || null,
            f: previousContext.f || null,
            delta: followup.delta
          }
        };
      }
      return { route: "clarify", clarifyKind: "missing_context", market: null, exclusions: [], preservedText: text };
    }
  }

  const explicitCodes = (String(text || "").match(/\b[A-Z]{1,6}-[A-Z0-9]{1,8}\b/gi) || []).map((c) => c.toUpperCase());
  if (explicitCodes.length >= 2 && /\bcompare\b|قارن|مقارنه/.test(q)) {
    return { route: "compare", job: "compare", count: explicitCodes.length, unitCodes: explicitCodes };
  }
  if (COMPARE_RE.test(q.replace(/[؟?!.,،]+/g, " ").replace(/\s+/g, " ").trim())) {
    return { route: "compare", job: "compare", count: /\b(?:two|2)\b|اتنين|تانيه|وحدتين/.test(q) ? 2 : 3 };
  }

  const plain = q.replace(/[؟?!.,،]+/g, " ").replace(/\s+/g, " ").trim();
  if (GREETING_RE.test(plain) || (OFF_TOPIC_RE.test(q) && !UNIT_RE.test(q) && !UNIT_CODE_RE.test(q) && !PRIMARY_EXPLICIT_RE.test(q))) {
    return { route: "clarify", clarifyKind: "off_topic", market: null, exclusions: [], preservedText: text };
  }

  const signals = parseMarketSignals(q);

  const other = otherMarket(signals);
  if (other) return switchMarket(other);

  if (safeMode === "resale") {
    return { route: "unit_search", job: "find_units", market: "resale", exclusions: signals.exclusions };
  }
  if (safeMode === "primary") {
    const crmInPrimary = crmRoute(q, text, now);
    if (crmInPrimary) {
      return {
        route: "clarify",
        clarifyKind: "switch_mode_reports",
        job: crmInPrimary.route,
        market: "primary",
        hintRoute: crmInPrimary.route,
        preservedText: text
      };
    }
    return { route: "primary", job: "project_info", market: "primary", exclusions: signals.exclusions };
  }
  if (safeMode === "reports") {
    return crmRoute(q, text, now) || { route: "crm_brief", job: "brief", windowInfo: extractTimeWindow(q, now) };
  }

  const crm = crmRoute(q, text, now);
  if (crm) return crm;

  // "My client wants a ready unit": a resale search (ready-to-move is resale unless primary/new/developer is said).
  if (READY_RE.test(q) && !signals.hasPrimary && !/جديد|\bnew (?:project|launch)/.test(q.replace(NEW_CITY_RE, ""))) {
    return { route: "unit_search", job: "find_units", market: "resale", exclusions: signals.exclusions };
  }
  // Client words plus property words and no clear direction: ask which one is meant.
  if (CLIENTS_PL_RE.test(q) && !MY_CLIENT_RE.test(q) && (UNIT_RE.test(q) || PROPERTY_EXTRA_RE.test(q))) {
    return { route: "clarify", clarifyKind: "units_or_clients", market: null, exclusions: [], preservedText: text };
  }

  if (INVENTORY_COUNT_RE.test(q) && !signals.hasPrimary) {
    return {
      route: "inventory_count",
      job: "inventory_count",
      market: signals.market || null,
      exclusions: signals.exclusions
    };
  }

  if (signals.hasBothExplicit && !signals.exclusions.length) {
    return {
      route: "clarify",
      clarifyKind: "market_choice",
      market: null,
      exclusions: [],
      preservedText: text
    };
  }

  if ((AMBIGUOUS_FINANCE_RE.test(q) || (AMBIGUOUS_TERMS_RE.test(q) && UNIT_TYPE_RE.test(q))) && !signals.hasResale && !signals.hasPrimary && !signals.exclusions.length) {
    return {
      route: "clarify",
      clarifyKind: "market_choice",
      market: null,
      exclusions: [],
      preservedText: text
    };
  }

  if (signals.market === "resale") {
    return { route: "unit_search", job: "find_units", market: "resale", exclusions: signals.exclusions };
  }
  if (signals.market === "primary" || (PRIMARY_RE.test(q) && !UNIT_TYPE_RE.test(q))) {
    return { route: "primary", job: "project_info", market: "primary", exclusions: signals.exclusions };
  }
  // A CRM/report question that matched no report route must not turn into a property list (looks like an answer, is wrong).
  if (CRM_VOCAB_RE.test(q) && !UNIT_RE.test(q) && !UNIT_CODE_RE.test(q) && !PROPERTY_EXTRA_RE.test(q)) {
    return { route: "clarify", clarifyKind: "unknown_question", market: null, exclusions: [], preservedText: text };
  }
  if (UNIT_RE.test(q) || UNIT_TYPE_RE.test(q) || UNIT_CODE_RE.test(q)) {
    return { route: "unit_search", job: "find_units", market: UNIT_CODE_LOCKLESS_RE.test(pf.text) ? null : "resale", exclusions: signals.exclusions };
  }
  if (/^(?:(?:who|why|when|where|what|how)\b|(?:امتى|امتي|كام|كم|ليه|ايه|مين)(?=\s|$|[؟?!.,]))/.test(q)) {
    return {
      route: "clarify",
      clarifyKind: "unknown_question",
      market: null,
      exclusions: [],
      preservedText: text
    };
  }
  return { route: "unit_search", job: "find_units", market: null, exclusions: signals.exclusions };
}

const AR_SKELETON = {
  ا: "a", أ: "a", إ: "a", آ: "a", ب: "b", ت: "t", ث: "th", ج: "g", ح: "h", خ: "kh",
  د: "d", ذ: "z", ر: "r", ز: "z", س: "s", ش: "sh", ص: "s", ض: "d", ط: "t", ظ: "z",
  ع: "a", غ: "gh", ف: "f", ق: "k", ك: "k", ل: "l", م: "m", ن: "n", ه: "", ة: "", و: "w", ي: "y", ى: "a", ئ: "y", ؤ: "w"
};

function phoneticToken(word) {
  const n = normalize(word).replace(/[^a-z0-9\u0621-\u064a]/g, "");
  if (!n) return "";
  let lat = "";
  for (const [i, ch] of [...n].entries()) lat += ch === "ه" && i === 0 ? "h" : AR_SKELETON[ch] ?? ch;
  lat = lat.replace(/ph/g, "f").replace(/c(?=[eiy])/g, "s").replace(/c|q/g, "k").replace(/(.)\1+/g, "$1");
  const head = (lat[0] || "").replace(/[aeiou]/, "a");
  const body = lat.slice(1).replace(/[aeiouyhwء]/g, "");
  return head + body;
}

function findMatchingBrokers(brokers, rawQuery) {
  const nq = normalize(rawQuery || "");
  if (!nq || !Array.isArray(brokers)) return [];
  const exact = brokers.filter((b) => normalize(b.name) === nq);
  const tokens = (name) => normalize(name)
    .replace(/\b(?:abd[ -]*(?:el|al|ul)[ -]*|abdel[ -]*)/g, "abdel")
    .replace(/عبد\s*ال\s*/g, "عبدال")
    .replace(/\b(?:el|al)[ -]+(?=[a-z])/g, "al")
    .split(/[\s-]+/).map(phoneticToken).filter((token) => token.length >= 2 || /\d/.test(token)); // a lone digit is a real name part: "QA Waiting 2" is not "QA Waiting 1"
  const qToks = tokens(nq);
  const wholeName = brokers.filter((b) => {
    const bToks = tokens(b.name);
    return qToks.length && qToks.length === bToks.length && qToks.every((part, i) => part === bToks[i]);
  });
  if (exact.length) return [...new Set([...exact, ...wholeName])];
  if (wholeName.length && qToks.length > 1) return wholeName;
  const words = nq.split(/\s+/);
  const literalParts = brokers.filter((b) => {
    const nameWords = normalize(b.name).split(/\s+/);
    return words.every((word) => nameWords.includes(word));
  });
  const sub = brokers.filter((b) => normalize(b.name).includes(nq));
  if (!qToks.length) return literalParts.length ? literalParts : sub;
  // A whole name word wins over a mere beginning of one: «مني» is Mona, not "Manager".
  const matching = (fits) => brokers.filter((b) => {
    const bToks = tokens(b.name);
    return qToks.every((qt) => bToks.some((bt) => fits(bt, qt)));
  });
  const whole = matching((bt, qt) => bt === qt);
  if (literalParts.length || whole.length) return [...new Set([...literalParts, ...whole])];
  return sub.length ? sub : matching((bt, qt) => bt.startsWith(qt));
}

// "Did you mean" only: looser than findMatchingBrokers (J=ج, P=ب, short and joined names), so it must never pick by itself.
const looseKey = (word) => phoneticToken(word).replace(/j/g, "g").replace(/p/g, "b").replace(/v/g, "f").replace(/z/g, "s");

/** Keys for the first name, alone and joined to the next word («أبو بكر» = Abubakr). */
function firstNameKeys(name) {
  const [first, second] = normalize(name || "").split(/[\s-]+/).filter(Boolean);
  return [first, second && first + second].filter(Boolean).map(looseKey).filter(Boolean);
}

function editDistance(a, b) {
  let row = [...Array(b.length + 1).keys()];
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++) next[j] = Math.min(next[j - 1] + 1, row[j] + 1, row[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    row = next;
  }
  return row[b.length];
}

/** The people whose first names sound closest to a name that matched nobody, best first. A shared family name is not enough. */
function closestNames(people, raw, limit = 3) {
  const asked = firstNameKeys(raw);
  const score = (name) => Math.max(0, ...firstNameKeys(name).flatMap((n) => asked.map((q) => 1 - editDistance(q, n) / Math.max(q.length, n.length))));
  return (people || []).map((person) => ({ person, s: score(person.name) })).filter((x) => x.s >= 0.6)
    .sort((a, b) => b.s - a.s).slice(0, limit).map((x) => x.person);
}

/** A tapped chooser button names the person by id; its words may not match the name, so the id wins. */
function pickBrokers(people, rawQuery, selectedId) {
  return selectedId ? people.filter((p) => p.id === selectedId) : findMatchingBrokers(people, rawQuery);
}

module.exports = { closestNames, pickBrokers, MODES, DAY_MS, MAX_RANGE_DAYS, MAX_FILTER_DAYS, thisYear, normalize, addCairoDaysYmd, cairoMidnight, extractTimeWindow, resolveInterval, extractSourceFilter, findMatchingBrokers, classifyAssistantQuery, splitForcePrefix };
