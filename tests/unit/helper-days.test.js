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
});

test("a past date is asked, and an impossible date is asked", () => {
  expect(when("remind me to call Client Two 4 dec 3 pm")).toEqual({ ask: "past" });
  expect(when("remind me to call Client Two 1 dec 3 pm")).toEqual({ ask: "past" });
  expect(when("remind me to call Client Two 30 feb 3 pm")).toEqual({ ask: "day" });
});

test("a weekday or date with no time asks for the time", () => {
  expect(when("remind me to call Client Two on friday")).toEqual({ ask: "time" });
});
