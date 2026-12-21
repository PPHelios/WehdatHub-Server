// tests/unit/arabic-count.test.js — The one Egyptian Arabic count (domain/arabicCount.js): 1 ساعة, 2 ساعتين, 3-10 ساعات, 11+ ساعة.
"use strict";

const { arCount, waited } = require("../../domain/arabicCount");

test.each([
  [0, "0 ساعة"],
  [1, "ساعة"],
  [2, "ساعتين"],
  [3, "3 ساعات"],
  [10, "10 ساعات"],
  [11, "11 ساعة"],
  [100, "100 ساعة"]
])("%i → %s", (n, out) => {
  expect(arCount(n, "ساعة", "ساعتين", "ساعات")).toBe(out);
});

test("a separate form for 11+ when given", () => {
  expect(arCount(11, "ليد", "ليدين", "ليدز", "ليد")).toBe("11 ليد");
  expect(arCount(5, "ليد", "ليدين", "ليدز", "ليد")).toBe("5 ليدز");
});

test("waited: minutes, hours, then days, in both languages", () => {
  expect(waited(5, false)).toBe("5 دقايق");
  expect(waited(120, false)).toBe("ساعتين");
  expect(waited(60 * 11, false)).toBe("11 ساعة");
  expect(waited(1440 * 3, false)).toBe("3 أيام");
  expect(waited(45, true)).toBe("45 min");
  expect(waited(180, true)).toBe("3 h");
  expect(waited(2880, true)).toBe("2 days");
});
