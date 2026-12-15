// The search helper's phrase bank: every wording here must keep meaning the same thing. Add real broker wording as it comes.
"use strict";

const H = require("../../domain/helperQuestions");
const { normalize } = require("../../domain/assistantRouter");

const BANK = {
  funnel: ["الفانل", "الفانل عامل ايه", "فانل الليدز", "مراحل العملاء", "الليدز حسب المرحلة", "العملاء وصلوا لفين", "الليدز في أني مرحلة", "leads funnel", "pipeline", "وريني الفانل"],
  overall: ["حالة الليدز", "وضع الليدز ايه", "موقف العملاء", "lead status", "إيه وضع الليدز؟"],
  day: ["عندي ايه النهارده", "عندى إيه النهاردة؟", "ورايا ايه", "ورايا ايه النهارده", "ايه المطلوب مني", "ايه اللي ورايا النهارده", "المطلوب مني ايه النهارده", "شغلي النهارده", "مهامي", "what do i have today", "my day"],
  followups_today: ["متابعاتي", "متابعاتي النهارده", "متابعات النهارده", "المتابعات", "فولو اب النهارده", "follow ups today", "my follow ups"],
  followups_late: ["متابعاتي المتأخرة", "المتابعات المتأخرة", "متابعات فاتت", "المتأخر عندي ايه", "ايه اللي متأخر عندي", "اللي متأخر عليا", "overdue follow ups", "missed follow-ups"],
  calls_today: ["مكالمات النهارده", "مكالماتي النهاردة", "مين المفروض اكلمه", "مين لازم أكلمه النهارده", "هكلم مين النهارده", "who should i call today", "calls today"],
  calls_late: ["المكالمات المتأخرة", "مكالمات فاتت", "مكالماتي المتأخرة", "overdue calls", "missed calls"],
  new_leads: ["ليدز جديدة", "الليدز الجديدة", "فيه ليدز جديدة؟", "عملاء جداد", "فيه عملاء جدد", "عندي ليدز جديدة", "ليدز النهارده", "جالنا كام ليد النهارده", "جالي كام عميل امبارح", "الليدز الجديدة النهارده", "ليدز جديدة الأسبوع ده", "كام ليد جديد الشهر ده", "new leads", "new leads this week", "how many new leads today"]
};
const STAGES = {
  interested: ["مين مهتم", "العملاء المهتمين", "الليدز المهتمة", "مهتمين", "interested leads"],
  negotiation: ["مين في التفاوض", "ليدز في التفاوض", "العملاء اللي في التفاوض", "leads in negotiation"],
  contacted: ["العملاء اللي اتكلمنا معاهم", "contacted leads"],
  reservation: ["مين حاجز", "reserved leads"],
  won: ["العملاء اللي اتقفلوا", "won leads"],
  lost: ["العملاء اللي ضاعوا", "مين ضاع", "lost leads"]
};
// These belong to unit search or to other answers and must be left alone.
const NOT_OURS = ["شقة 3 غرف في التجمع", "شقق جديدة", "وحدات جديدة النهارده", "فيلا للبيع", "new cairo apartments", "عملاء مهتمين بشقة في التجمع", "صفقات الشهر ده", "L-0042", "ليدز فيسبوك النهارده", "ضيف ملاحظة لـ منى: كلمها الأحد", "ليدز من غير بروكر"];

const read = (t) => H.read(normalize(t));

test.each(Object.entries(BANK))("%s", (key, phrases) => {
  expect(phrases.filter((p) => read(p)?.key !== key)).toEqual([]);
});
test.each(Object.entries(STAGES))("stage %s", (stage, phrases) => {
  expect(phrases.filter((p) => read(p)?.stage !== stage)).toEqual([]);
});
test("showing wording", () => {
  const of = (p) => p.map((t) => read(t));
  expect(of(["المعاينة الجاية امتى", "امتى المعاينة الجاية", "معاينتي الجاية", "next showing", "when is my next viewing"]).every((r) => r?.next)).toBe(true);
  expect(of(["معاينات متأخرة", "المعاينات اللي فاتت", "معاينات متسجلتش نتيجتها", "past viewings"]).map((r) => r?.key)).toEqual(Array(4).fill("viewings_late"));
  expect(of(["معايناتي", "عندي معاينات النهارده", "my showings today"]).every((r) => r?.key === "showings" && r.mine)).toBe(true);
  expect(of(["علي عنده معاينة النهارده؟", "علي وراه معاينات بكرة", "معاينات علي الأسبوع ده", "does Ali have a showing today", "Ali's viewings this week"]).map((r) => r?.person)).toEqual(["علي", "علي", "علي", "ali", "ali"]);
  expect(["معاينات النهارده", "كام معاينة النهارده", "مين عنده معاينة بكرة", "how many showings today", "معاينات بكرة", "today's viewings", "today's showings", "tomorrow's showings"].filter((t) => read(t))).toEqual([]);
});
test("anything else is left to the other readers", () => {
  expect(NOT_OURS.filter((p) => read(p))).toEqual([]);
});
test("whose and when", () => {
  expect(read("عندنا كام ليد في الفانل؟")).toMatchObject({ key: "funnel", mine: false });
  expect(read("عندي كام ليد في الفانل؟")).toMatchObject({ key: "funnel", mine: true });
  expect(read("عندي ليدز جديدة")).toMatchObject({ mine: true });
  expect(read("ليدز جديدة")).toMatchObject({ mine: false, window: null });
  expect(read("جالي كام عميل امبارح")).toMatchObject({ window: "yesterday" });
});

test("known spelling mistakes resolve only to fixed questions", () => {
  const readCorrected = (text) => H.readWithSpelling(normalize(text));
  expect(readCorrected("متبعات متأخرة عندى؟")).toMatchObject({ key: "followups_late", mine: true });
  expect(readCorrected("overdoue folow ups")).toMatchObject({ key: "followups_late" });
  expect(readCorrected("شقة في متبعات بسعر 3 مليون")).toBeNull();
});
