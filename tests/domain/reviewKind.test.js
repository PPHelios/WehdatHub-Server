// tests/domain/reviewKind.test.js — The suggested type of an item in "To review".
"use strict";

const { kindOf } = require("../../domain/reviewKind");

test.each([
  ["شقة للبيع في التجمع الخامس 150 متر 3 غرف السعر 5 مليون جنيه", "unit"],
  ["شقة 150م 3 غرف في مدينتي مطلوب 5 مليون كاش 01012345678", "unit"],
  ["Apartment for sale in Mivida 180 sqm 3 bedrooms price 12 million EGP", "unit"],
  ["مطلوب شقة 3 غرف في مدينتي بحد أقصى 5 مليون", "lead"],
  ["عميل اسمه أحمد 01012345678", "lead"],
  ["عايز استوديو إيجار في الرحاب", "lead"],
  ["تمام يا فندم", "unsure"],
  ["", "unsure"]
])("%s → %s", (text, kind) => expect(kindOf(text)).toBe(kind));
