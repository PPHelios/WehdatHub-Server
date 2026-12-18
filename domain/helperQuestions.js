// domain/helperQuestions.js — The search helper's fixed lead questions (pure): new leads, one stage, the funnel, my day,
// follow-ups and calls. Whole-sentence matches only, so a unit search is never taken over. Text arrives already folded
// (assistantRouter.normalize: أ→ا, ة→ه, ى→ي, Western digits). The phrase bank is tests/unit/helper-questions.test.js.
"use strict";

const LEADS = "(?:ال|لل)?(?:ليدز?|عملاء|عميل|كلاينتس?)|leads?|clients?";
const L = `(?:${LEADS})`;
const NEW = "(?:ال)?(?:جديده|جديد|جداد|جدد)";
const TODAY = "(?:ال)?نهارده|اليوم|انهارده|today";
const ROLLING = "(?:(?:in )?(?:the )?(?:last|past) \\d+ (?:days?|weeks?)|(?:in )?(?:the )?last (?:2|two) weeks|(?:في )?(?:اخر|خلال) \\d+ (?:يوم|ايام|اسبوع|اسابيع)|(?:في )?اخر اسبوعين)";
const WHEN = `(?:${ROLLING}|${TODAY}|امبارح|مبارح|yesterday|(?:ال)?اسبوع(?: ده| اللي فات)?|this week|last week|(?:ال)?شهر(?: ده)?|this month)`;
const LATE = "(?:ال)?(?:متاخره|متاخر|متاخرين|فايته|فاتت|اللي فاتت|اللي اتاخرت)";

// Words that add nothing to the question.
const FILLER = /^(?:(?:طب|طيب|لو سمحت|ممكن|عايز(?:ه)? (?:اعرف|اشوف)|عاوز(?:ه)? (?:اعرف|اشوف)|وريني|ورينا|هاتلي|هات|اعرض|قولي|show(?: me)?|what are|what is|whats|the)\s+)+/;
const TAIL = /(?:\s+(?:كده|دلوقتي|يا باشا|يا ريس|لو سمحت|please|now|right now))+$/;
const MINE = /(?:^|\s)(?:عندي|ورايا|بتوعي|بتاعتي|بتاعي|my|do i have|عليا)(?=\s|$)/;
const QUESTION_TYPOS = new Map([
  ["متبعات", "متابعات"],
  ["overdoue", "overdue"],
  ["folow", "follow"],
  ["التفاود", "التفاوض"]
]);

const STAGE_WORDS = {
  new: "(?:في )?مرحله (?:ال)?جديد|in (?:the )?new stage",
  contacted: "(?:ال)?(?:متكلمين|اتكلمنا معاهم|اتكلموا)|contacted",
  interested: "(?:ال)?(?:مهتمين|مهتمه|مهتم)|interested|hot",
  viewing: "في (?:مرحله )?(?:ال)?معاينه|(?:in )?(?:viewing|showing) stage",
  negotiation: "(?:في )?(?:مرحله )?(?:ال)?(?:تفاوض|بيتفاوضوا)|(?:in )?negotiation|negotiating",
  reservation: "(?:في )?(?:ال)?(?:حجز|حاجزين|حاجز)|reserved|reservation|eoi",
  won: "(?:ال)?(?:مقفولين|اتقفلت|اتقفلوا|كسبانين)|won",
  lost: "(?:ال)?(?:ضايعين|ضاعوا|ضاعت|ضاع|خسرانين)|lost"
};

const re = (body) => new RegExp(`^(?:${body})$`);
const RULES = [
  { key: "overall", test: re(`(?:ايه )?(?:ال)?(?:حاله|وضع|موقف) ${L}(?: ايه)?|${L} status|(?:overall )?status of ${L}`) },
  { key: "funnel", test: re(`(?:(?:عندنا|عندي) )?(?:كام|كم) ${L} في (?:ال)?فانل`) },
  { key: "funnel", test: re(`${L} واقفين فين|كل مرحله فيها كام(?: ${L})?`) },
  { key: "funnel", test: re(`(?:(?:عندنا|عندي) )?(?:كام|كم) ${L} (?:مفتوح|مفتوحه|مفتوحين)(?: (?:عندنا|عندي))?`) },
  { key: "funnel", test: re(`(?:ال)?(?:فانل|funnel|pipeline|بايبلاين)(?: ${L})?(?: عامل ايه)?|${L} (?:funnel|pipeline|status|by stage)|(?:ال)?(?:فانل|حاله|وضع|موقف|مراحل) ${L}(?: ايه| عامل(?:ين)? ايه)?|${L} (?:حسب المرحله|وصلوا لفين|في اني مرحله|status ايه)|(?:status|overview) of ${L}`) },
  { key: "day", test: re(`(?:(?:انا )?(?:عندي|ورايا|مطلوب مني|المطلوب مني) (?:ايه|اي)(?: (?:ال)?(?:مطلوب|شغل))?|(?:ايه|اي) (?:اللي )?(?:عندي|ورايا|المطلوب|مطلوب مني|المطلوب مني|شغلي))(?: (?:${TODAY}))?|(?:شغل|مهام|جدول|يوم)(?:ي)? (?:${TODAY})|(?:شغلي|مهامي|يومي)(?: (?:${TODAY}))?|what do i have(?: to do)?(?: today)?|my (?:day|tasks)(?: today)?|today'?s tasks`) },
  { key: "calls_late", test: re(`(?:ال)?(?:مكالمات|مكالماتي) ${LATE}(?: عندي)?|(?:late|overdue|missed) calls|calls overdue`) },
  { key: "calls_today", test: re(`(?:(?:ال)?(?:مكالمات|مكالماتي)(?: (?:${TODAY}))|مين (?:المفروض|لازم) (?:اكلمه|اتصل بيه|نكلمه)(?: (?:${TODAY}))?|(?:هكلم|اكلم) مين(?: (?:${TODAY}))?|who (?:should|do) i (?:have to )?call(?: today)?|calls (?:for )?today|today'?s calls)`) },
  { key: "followups_late", test: re(`(?:(?:ال)?(?:متابعات|متابعاتي|فولو اب) ${LATE}|(?:ال)?(?:متاخر|المتاخر) (?:عندي|عليا)(?: ايه)?|(?:ايه )?(?:اللي )?(?:متاخر|اتاخر) (?:عندي|عليا)|(?:late|overdue|missed) follow[ -]?ups?|follow[ -]?ups? overdue)(?: (?:عندي|عليا))?`) },
  { key: "followups_today", test: re(`(?:(?:ال)?(?:متابعات|فولو اب)(?: (?:${TODAY}))?|متابعاتي(?: (?:${TODAY}))?|follow[ -]?ups?(?: (?:for )?today)?|my follow[ -]?ups(?: today)?|today'?s follow[ -]?ups)`) }
];

const NEW_LEADS = re(`مين جالنا(?: (?:${WHEN}))?|(?:(?:فريقي|الفريق)\\s+)?(?:(?:فيه|في|هل فيه|عندنا|عندي|جالنا|جالي|جاله|دخل|دخلنا|نزل|اتضاف)\\s+)?(?:(?:كام|كم|عدد)\\s+)?(?:(?:${L})\\s+${NEW}|${NEW}\\s+(?:${L})|(?:${L})(?= (?:(?:اتضاف|اتضافت|اتضافوا) )?(?:${WHEN})$)|new (?:leads?|clients?))(?:\\s+(?:جت|دخلت|اتضاف|اتضافت|اتضافوا|عندنا|عندي))?(?:\\s+(?:${WHEN}))?|how many new (?:leads|clients)(?: (?:${WHEN}))?|(?:جالنا|جالي|دخلنا|دخل) كام (?:${L})(?: (?:${WHEN}))?`);
// Stage entries and calls made today: looked up through HOME_CALL_TABS (leads.js), one entered_<stage> tab per stage.
const ENTERED = Object.entries(STAGE_WORDS).map(([stage, words]) => [stage, re(`(?:كام |كم )?(?:${L} )?(?:اللي )?(?:دخل|دخلو|دخلوا|اتنقل|اتنقلوا) (?:في )?(?:${words}) (?:${TODAY})`)]);
const CALLS_MADE = re(`(?:كام )?(?:مكالمه|مكالمات) (?:اتعملت|اتعمل|اتعملو|اتعملوا|اتكلمت|اتكلم) (?:${TODAY})`);
const CLIENTS_CALLED = re(`(?:(?:كلمت|اتكلمت) كام (?:عميل|عملاء|ليد|ليدز)|كام (?:عميل|عملاء|ليد|ليدز) (?:كلمت|اتكلمت)) (?:${TODAY})`);
// "عملت كام مكالمة" / "انا كام مكالمة عملت": the asker's own count today, not their whole report card.
const MY_CALLS = re(`(?:انا )?(?:عملت (?:انا )?(?:كام|كم) (?:مكالمه|مكالمات)|(?:كام|كم) (?:مكالمه|مكالمات) عملت)(?: انا)? (?:${TODAY})`);
// First-person "I called" (كلمت / اتكلمت) is the asker's own, as "did I call" is in English.
const I_CALLED = /(?:^|\s)(?:كلمت|اتكلمت)(?=\s|$)/;
// English call counts: "how many calls did Mona make today" (one person: a name, resolved by the caller), "calls made today".
const CALLS_EN = [
  { test: re("how many calls (?:did|have) i (?:make|made|done|do) today|my calls made today"), metric: "calls", mine: true },
  { test: re("how many calls (?:did|have) (.+?) (?:make|made|done|do) today"), metric: "calls", person: true },
  { test: re("(?:how many )?calls (?:were )?(?:made|done) today"), metric: "calls" },
  { test: re("how many clients (?:did|have) i (?:call|called|contacted) today|clients i called today"), metric: "clients", mine: true },
  { test: re("how many clients (?:did|have) we (?:call|called|contacted) today|(?:how many )?clients called today"), metric: "clients" }
];
const COUNT_LEADS =re(`(?:(?:جالنا|جالي|دخلنا|دخل) كام (?:ليد|عميل)(?: (?:${WHEN}))?)`);
const ONE_STAGE = Object.entries(STAGE_WORDS).map(([stage, words]) => [stage, re(`(?:(?:مين|كام|عدد)\\s+)?(?:(?:${L})\\s+)?(?:(?:اللي|الي)\\s+)?(?:${words})(?:\\s+(?:${L}))?|how many (?:${L} )?(?:are )?(?:${words})|(?:${words}) (?:${L})`)]);

/** The window a phrase names: "today" | "yesterday" | "week" | "month" | null. */
function windowOf(q) {
  if (new RegExp(`(?:^|\\s)${ROLLING}(?=\\s|$)`).test(q)) return "custom"; // helperAnswers reads the words with the router's window parser
  if (new RegExp(`(?:^|\\s)(?:${TODAY})(?=\\s|$)`).test(q)) return "today";
  if (/امبارح|مبارح|yesterday/.test(q)) return "yesterday";
  if (/اسبوع اللي فات|last week/.test(q)) return "previous_week";
  if (/اسبوع|this week/.test(q)) return "week";
  if (/شهر|this month/.test(q)) return "month";
  return null;
}

const V = "(?:ال)?(?:معاينه|معاينات|زياره|زيارات|شوينج)";
const EV = "(?:viewings?|showings?)";
const DATES = /(?:^|\s)((?:ال)?نهارده|انهارده|اليوم|بكره|امبارح|(?:ال)?اسبوع (?:ده|الجاي|اللي فات)|(?:ال)?شهر (?:ده|الجاي|اللي فات)|today|tomorrow|yesterday|(?:this|next|last) (?:week|month))(?=\s|$)/;
const LATE_SHOWINGS = re(`(?:ايه )?${V} (?:${LATE}|من غير نتيجه|متسجلتش نتيجتها|محدش سجل نتيجتها|اللي عدت(?: من غير نتيجه)?)|(?:overdue|past|missed) ${EV}|${EV} (?:overdue|without (?:a )?result)|which past ${EV} need (?:an )?(?:outcome|result)`);
const NEXT = re(`(?:(?:امتي )?(?:(?:ال)?(?:معاينه|زياره) (?:الجايه|القادمه)|معاينتي الجايه)(?: عندي)?(?: امتي)?|(?:when is )?(?:my |the )?next ${EV})`);
const MY_SHOWINGS = re(`معايناتي|زياراتي|(?:انا )?عندي ${V}|my ${EV}|what ${EV} do i have`);
const PERSON = [
  re(`(?:هو |هي )?(.+?) (?:عنده|عندها|وراه|وراها) ${V}(?: ايه)?`),
  re(`(?:معاينات|زيارات|معاينه) (?!ال)(.+?)`),
  re(`does (.+?) have (?:a |any )?${EV}`),
  re(`(.+?)(?:'s|s)? ${EV}`)
];
// Question and filler words: a "name" holding one of them is not a person.
const NOT_A_NAME = /(?:^|\s)(?:who|has|have|when|which|what|do|does|did|is|are|how|any|the|my|our|team|agency|next|all|scheduled|upcoming|list|today|today's|today’s|todays|tomorrow|tomorrow's|tomorrow’s|tomorrows|yesterday|yesterday's|yesterday’s|yesterdays|مين|حد|عمل|اللي|عندنا|عندي|انا|كام|عدد|جديده|الشركه|التيم|الفريق)(?=\s|$)/;

/** Showing questions: late, next, mine, or one person's. `when` is the date words, for the router's window reader. */
function readShowing(q) {
  if (LATE_SHOWINGS.test(q)) return { key: "viewings_late", mine: MINE.test(q) };
  const when = DATES.exec(q)?.[1] || "";
  const bare = q.replace(DATES, "").replace(/\s+/g, " ").trim();
  if (NEXT.test(bare)) return { key: "showings", next: true, mine: /عندي|معاينتي|my /.test(bare), when };
  if (MY_SHOWINGS.test(bare)) return { key: "showings", mine: true, when };
  for (const pattern of PERSON) {
    const person = pattern.exec(bare)?.[1];
    if (person && !NOT_A_NAME.test(person) && person.split(" ").length <= 3) return { key: "showings", person, mine: false, when };
  }
  return null;
}

/** → { key, mine, window?, stage? } or null. `q` is assistantRouter.normalize(text). */
function read(text) {
  const q = String(text || "").replace(/[؟?!.,،]+/g, " ").replace(/\s+/g, " ").trim().replace(FILLER, "").replace(TAIL, "");
  if (!q || q.length > 60) return null;
  const showing = readShowing(q);
  if (showing) return showing;
  const mine = MINE.test(q);
  // "my"/"عندي" say whose; the rules are written with and without them.
  const bare = q.replace(/\s+(?:عندي|بتوعي|بتاعتي)$/, "").replace(/^my\s+(?=new|leads|clients|interested|calls)/, "");
  for (const r of RULES) if (r.test.test(q) || r.test.test(bare)) return { key: r.key, mine };
  if (CALLS_MADE.test(bare)) return { key: "calls_made", mine, metric: "calls" };
  if (CLIENTS_CALLED.test(bare)) return { key: "calls_made", mine: mine || I_CALLED.test(bare), metric: "clients" };
  if (MY_CALLS.test(bare)) return { key: "calls_made", mine: true, metric: "calls" };
  for (const c of CALLS_EN) {
    const m = c.test.exec(bare);
    if (m) return { key: "calls_made", mine: Boolean(c.mine), metric: c.metric, ...(c.person ? { person: m[1] } : {}) };
  }
  for (const [stage, pattern] of ENTERED) if (pattern.test(bare)) return { key: "entered", stage, mine };
  if (NEW_LEADS.test(bare) || COUNT_LEADS.test(bare)) {
    const window = windowOf(bare);
    return { key: "new_leads", mine, window, ...(window === "custom" ? { when: bare } : {}) };
  }
  for (const [stage, pattern] of ONE_STAGE) if (pattern.test(bare)) return { key: "stage", stage, mine };
  return null;
}

function readWithSpelling(text) {
  const exact = read(text);
  if (exact) return exact;
  const corrected = text.replace(/[\p{L}]+/gu, (word) => QUESTION_TYPOS.get(word) || word);
  if (corrected === text) return null;
  const question = read(corrected);
  // A spelling correction must never change a person's name.
  return question?.person ? null : question;
}

const SAFE_WORDS = new Set("الليد ليد الليدز ليدز عملاء الفانل متابعه متابعات المتابعات متاخره النهارده اليوم حاله عندي عندنا مين كام كم في whats what my our lead leads pipeline funnel overdue late followup followups follow ups today day status count".split(" "));

function safeSignals(text) {
  return (text.match(/\p{L}+/gu) || []).filter((word) => SAFE_WORDS.has(word));
}

module.exports = { read, readWithSpelling, safeSignals };
