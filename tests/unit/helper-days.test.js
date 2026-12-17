// tests/unit/helper-days.test.js — The helper's follow-up and viewing days: today and tomorrow, after tomorrow, weekday names,
// day and month dates (English and Egyptian Arabic), all Cairo days. An unclear, past or same-weekday day is asked, never guessed.
"use strict";

const H = require("../../services/helperCommands");

// Saturday 5 Dec 2026, 12:00 in Cairo. 3 pm Cairo is 13:00 UTC in December.
const NOW = new Date("2026-12-05T10:00:00Z");
const when = (text) => H.readHelper(text, NOW)?.when;
const at3pm = (day) => new Date(`2026-12-${day}T13:00:00Z`).toISOString();

test("after tomorrow and weekday names are Cairo days at the stated time", () => {
  expect(when("remind me to call Client Two after tomorrow at 3 pm").at.toISOString()).toBe(at3pm("07"));
  expect(when("فكرني أكلم Client Two بعد بكرة الساعة 3 العصر").at.toISOString()).toBe(at3pm("07"));
  expect(when("remind me to call Client Two on friday at 3 pm").at.toISOString()).toBe(at3pm("11"));
  expect(when("فكرني أكلم Client Two الجمعة الجاية الساعة 3 العصر").at.toISOString()).toBe(at3pm("11"));
  expect(when("schedule a viewing for Client Two on sunday at 3 pm").at.toISOString()).toBe(at3pm("06"));
  expect(when("حدد معاينة لـ Client Two يوم الأحد الساعة 3 العصر").at.toISOString()).toBe(at3pm("06"));
});

test("day and month dates, English and Egyptian Arabic", () => {
  expect(when("remind me to call Client Two 12 Dec at 3 pm").at.toISOString()).toBe(at3pm("12"));
  expect(when("فكرني أكلم Client Two 12 ديسمبر الساعة 3 العصر").at.toISOString()).toBe(at3pm("12"));
  expect(when("schedule a viewing for Client Two December 12 at 3 pm").at.toISOString()).toBe(at3pm("12"));
});

test("the same weekday as today is asked (today or next week), never guessed", () => {
  expect(when("remind me to call Client Two on saturday at 3 pm")).toEqual({ ask: "weekday" });
  // 9 am has gone by (it is noon), so only next week is possible.
  expect(when("remind me to call Client Two on saturday at 9 am").at.toISOString()).toBe("2026-12-12T07:00:00.000Z");
});

test("a past date is asked, and an impossible date is asked", () => {
  expect(when("remind me to call Client Two 4 dec 3 pm")).toEqual({ ask: "past" });
  expect(when("remind me to call Client Two 1 dec 3 pm")).toEqual({ ask: "past" });
  expect(when("remind me to call Client Two 30 feb 3 pm")).toEqual({ ask: "day" });
});

test("a weekday or date with no time asks for the time", () => {
  expect(when("remind me to call Client Two on friday")).toEqual({ ask: "time" });
});

test("Arabic-Indic digits, noon / afternoon / morning words and the 'م' and 'ص' marks", () => {
  expect(when("فكرني أكلم Client Two بكرة ٣ العصر").at.toISOString()).toBe(at3pm("06"));
  expect(when("فكرني أكلم Client Two ١٢ ديسمبر الساعة ٣ العصر").at.toISOString()).toBe(at3pm("12"));
  expect(when("remind me to call Client Two tomorrow at 1 ظهرا").at.toISOString()).toBe("2026-12-06T11:00:00.000Z");
  expect(when("remind me to call Client Two tomorrow at 12 الضهر").at.toISOString()).toBe("2026-12-06T10:00:00.000Z");
  expect(when("remind me to call Client Two tomorrow at 3 م").at.toISOString()).toBe(at3pm("06"));
  expect(when("remind me to call Client Two tomorrow at 9 ص").at.toISOString()).toBe("2026-12-06T07:00:00.000Z");
});

test("text after the time is the note, not lost", () => {
  expect(when("فكرني أكلم Client Two بكرة 3 العصر ملاحظة: عايز خصم")).toMatchObject({ at: expect.any(Date), note: "عايز خصم" });
  expect(when("remind me to call Client Two tomorrow at 3 pm they want a discount")).toMatchObject({ note: "they want a discount" });
  expect(when("remind me to call Client Two tomorrow at 3 pm").note).toBeNull();
});

test("12 بالليل is midnight at the start of the next day; a date months behind means next year", () => {
  expect(when("remind me to call Client Two tomorrow at 12 بالليل").at.toISOString()).toBe("2026-12-06T22:00:00.000Z");
  expect(when("remind me to call Client Two 3 Jan at 3 pm").at.toISOString()).toBe("2027-01-03T13:00:00.000Z");
});

test("an hour with no am/pm word: 1-7 is afternoon, 8-11 morning, 12 noon; a stated word always wins", () => {
  const at = (text, day, utc) => expect(when(text).at.toISOString()).toBe(`2026-12-${day}T${utc}:00:00.000Z`);
  at("فكرني اكلم Client Two بكره الساعة 3", "06", "13"); // 15:00 Cairo
  at("فكرني اكلم Client Two بكره الساعة ٣", "06", "13");
  at("احجز معاينة لـ Client Two بكره الساعة 5", "06", "15"); // 17:00 Cairo
  at("remind me to call Client Two tomorrow at 7", "06", "17"); // 19:00 Cairo
  at("فكرني اكلم Client Two بكره الساعة 8", "06", "06"); // 08:00 Cairo
  at("فكرني اكلم Client Two بكره الساعة 11", "06", "09");
  at("فكرني اكلم Client Two بكره الساعة 12", "06", "10"); // noon
  at("فكرني اكلم Client Two بكره الساعة 3 الصبح", "06", "01"); // explicit word wins
  at("فكرني اكلم Client Two بكره الساعة 9 بالليل", "06", "19");
  at("فكرني اكلم Client Two بكره الساعة 5 العصر", "06", "15");
});
