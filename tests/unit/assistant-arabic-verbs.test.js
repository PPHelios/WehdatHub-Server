"use strict";
// Arabic activity questions: one verb table (domain/assistantRouter.js AR_VERB) must serve every verb form, word order and window.
const { classifyAssistantQuery } = require("../../domain/assistantRouter");

const NOW = new Date("2026-12-05T10:00:00Z");
const WINDOWS = [["النهارده", "today"], ["اخر تلات ايام", "last_3d"], ["آخر ثلاث أيام", "last_3d"], ["اخر ٣ ايام", "last_3d"], ["الاسبوع ده", "this_week"], ["امبارح", "yesterday"], ["الشهر ده", "this_month"]];
const route = (text) => classifyAssistantQuery({ text, mode: "auto", now: NOW });

describe("Arabic verb forms x word orders x windows", () => {
  const SELF = [["عملت", "معاينة"], ["عملت", "مكالمة"], ["سجلت", "مكالمة"], ["كلمت", "مكالمه"], ["اتصلت", "مكالمة"], ["اتكلمت", "مكالمة"], ["حجزت", "معاينة"], ["شفت", "معاينة"], ["ضفت", "ليد"], ["عملتي", "مكالمة"]];
  test.each(SELF.flatMap(([v, m]) => ["", "انا "].flatMap((p) => WINDOWS.map(([w, key]) => [`${p}${v} كام ${m} ${w}`, key]))))("self: %s", (q, key) => {
    const r = route(q);
    expect([r.route, r.self, r.windowInfo?.key]).toEqual(["crm_broker", true, key]);
  });
  test.each(WINDOWS.flatMap(([w, key]) => [["كام معاينة عملت", key, w], ["كام مكالمة كلمت", key, w], ["كام معاينة سجلت انا", key, w]]))("self, count first: %s %s", (head, key, w) => {
    const r = route(`${head} ${w}`);
    expect([r.route, r.self, r.windowInfo?.key]).toEqual(["crm_broker", true, key]);
  });

  const NAMED = [["عمل", "معاينة"], ["عملت", "معاينة"], ["عمل", "مكالمة"], ["عملت", "مكالمة"], ["سجل", "مكالمة"], ["سجلت", "مكالمه"], ["كلم", "مكالمة"], ["كلمت", "مكالمة"], ["اتصل", "مكالمة"], ["اتصلت", "مكالمة"], ["قفل", "معاينة"], ["شاف", "معاينة"]];
  const NAMES = [["منى", "مني"], ["عبد الرحمن", "عبد الرحمن"], ["نور الهدى", "نور الهدي"]];
  test.each(NAMED.flatMap(([v, m]) => NAMES.flatMap(([n, nn]) => WINDOWS.flatMap(([w, key]) => [
    [`كام ${m} ${v} ${n} ${w}`, nn, key], [`كام ${m} ${n} ${v} ${w}`, nn, key], [`${n} ${v} كام ${m} ${w}`, nn, key]
  ]))))("named, verb gender/order free: %s", (q, name, key) => {
    const r = route(q);
    expect([r.route, r.brokerQuery, r.windowInfo?.key]).toEqual(["crm_broker", name, key]);
  });

  const PLURAL = [["عملوا", "معاينة"], ["عملنا", "معاينة"], ["سجلوا", "مكالمة"], ["اتصلوا", "مكالمة"], ["كلموا", "مكالمة"]];
  test.each(PLURAL.flatMap(([v, m]) => WINDOWS.flatMap(([w, key]) => [[`${v} كام ${m} ${w}`, key], [`كام ${m} ${v} ${w}`, key]])))("plural = team: %s", (q, key) => {
    const r = route(q);
    expect([r.route, r.windowInfo?.key]).toEqual(["crm_team", key]);
  });
});
