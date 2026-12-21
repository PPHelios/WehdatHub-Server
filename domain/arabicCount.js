// domain/arabicCount.js — Egyptian Arabic counting, the one copy: 1 ساعة, 2 ساعتين, 3-10 "n ساعات", 11+ "n ساعة".
// Pure. Used by Home's reasons and tiles (domain/urgency.js), the website's Today cards and Smart Attention.
"use strict";

/**
 * @param {number} n
 * @param {string} one - singular ("ساعة"), also used for 11+ unless `many` is given
 * @param {string} two - dual ("ساعتين")
 * @param {string} few - plural for 3-10 ("ساعات")
 * @param {string} [many] - form for 0 and 11+ (defaults to `one`)
 */
const arCount = (n, one, two, few, many = one) => (n === 1 ? one : n === 2 ? two : n >= 3 && n <= 10 ? `${n} ${few}` : `${n} ${many}`);

/** How long something has waited, from minutes: "5 min" / "2 h" / "3 days", or "5 دقايق" / "ساعتين" / "3 أيام". */
function waited(minutes, en) {
  const n = Math.max(0, Math.floor(minutes));
  const h = Math.floor(n / 60);
  const d = Math.floor(n / 1440);
  if (n < 60) return en ? `${n} min` : arCount(n, "دقيقة", "دقيقتين", "دقايق");
  if (n < 1440) return en ? `${h} h` : arCount(h, "ساعة", "ساعتين", "ساعات");
  return en ? `${d} days` : arCount(d, "يوم", "يومين", "أيام");
}

module.exports = { arCount, waited };
