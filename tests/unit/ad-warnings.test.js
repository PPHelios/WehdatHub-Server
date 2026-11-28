// tests/unit/ad-warnings.test.js — domain/adWarnings.js: what must be flagged, what must never be flagged (the cleaned seed of
// compound descriptions is the no-false-flag corpus), the ad mode, and the marked-text segments.
"use strict";

const W = require("../../domain/adWarnings");
const seed = require("../../db/data/compound-ads-2026-11-28.json");

const kinds = (text, opts) => W.scan(text, opts).map((w) => `${w.kind}:${w.match}`);

describe("must flag", () => {
  test.each([
    ["كلمني 01001234567", "phone:01001234567"],
    ["call 0100 123 4567", "phone:0100 123 4567"],
    ["+20 100 123 4567", "phone:+20 100 123 4567"],
    ["٠١٠٠١٢٣٤٥٦٧", "phone:٠١٠٠١٢٣٤٥٦٧"],
    ["office 02 2345 6789", "phone:02 2345 6789"],
    ["السعر 3,500,000", "price:السعر 3,500,000"],
    ["بـ 4.2 مليون جنيه", "price:4.2 مليون جنيه"],
    ["only 5M EGP", "price:5M EGP"],
    ["from $250,000", "price:$250,000"],
    ["starting from 7,000,000", "price:starting from 7,000,000"],
    ["مقدم 10%", "payment:مقدم 10%"],
    ["10% down payment", "payment:10% down payment"],
    ["تقسيط على 8 سنين", "payment:تقسيط على 8"],
    ["installments over 10 years", "payment:installments over 10"],
    ["استلام 2027", "date:استلام 2027"],
    ["delivery in Q2 2028", "date:delivery in Q2 2028"],
    ["ready to move apartments", "status:ready to move"],
    ["شقق جاهزة للسكن", "status:جاهزة للسكن"],
    ["استلام فوري", "status:استلام فوري"],
    ["mail sales@example.com", "contact:sales@example.com"],
    ["see www.example.com", "contact:www.example.com"]
  ])("%s", (text, want) => expect(kinds(text)).toEqual([want]));
});

describe("must not flag", () => {
  test.each([
    "Spanning 18,306 sqm (~4.36 feddans)",
    "6.5 million sqm along the bay",
    "over 1,250 feddans with 80% green areas",
    "minutes from Road 90 and the R7 district",
    "26th of July Corridor, 5 minutes from AUC",
    "part of Vision 2030",
    "a delivered, established community",
    "141 فداناً و5 جراجات تحت الأرض",
    "يبعد 15 دقيقة عن طريق السويس",
    "31 floors above 5 basement levels",
    "Phase 2 launched with 120 villas"
  ])("%s", (text) => expect(W.scan(text)).toEqual([]));

  test("no warning anywhere in the 176 ready compound descriptions of the seed", () => {
    const hits = [];
    for (const c of seed.compounds) for (const f of ["short_en", "short_ar", "long_en", "long_ar"]) for (const w of W.scan(c[f])) hits.push(`${c.slug}.${f}: ${w.kind} ${w.match}`);
    expect(hits).toEqual([]);
  });
});

describe("ad mode", () => {
  const ad = "شقة 3 غرف بسعر 4,500,000 جنيه مقدم 10% استلام فوري. للتواصل 01001234567 أو 01112223334. Villa 12, Street 9";
  test("prices, payment, dates and status belong in an ad; the broker's own number is allowed", () => {
    expect(kinds(ad, { mode: "ad", allowedPhones: ["201001234567"] })).toEqual(["phone:01112223334"]);
  });
  test("the unit's private details are flagged wherever they appear; too-short values are ignored", () => {
    const got = kinds(ad, { mode: "ad", allowedPhones: ["01001234567", "01112223334"], privateValues: ["villa 12, street 9", "3", null] });
    expect(got).toEqual(["private:Villa 12, Street 9"]);
  });
});

test("segments mark each flagged part and keep the rest of the text", () => {
  const text = "Call 01001234567 now";
  const segs = W.segments(text, W.scan(text));
  expect(segs).toEqual([{ text: "Call " }, { text: "01001234567", kind: "phone" }, { text: " now" }]);
  expect(segs.map((s) => s.text).join("")).toBe(text);
});

test("every kind has an Arabic and an English label and hint", () => {
  for (const k of W.KINDS) for (const lang of ["ar", "en"]) {
    expect(W.label(k, lang)).toBeTruthy();
    expect(W.hint(k, lang)).toBeTruthy();
  }
});
