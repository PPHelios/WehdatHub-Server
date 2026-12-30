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
  ["You have received a new enquiry on Bayut.\nName: Khaled El-Sawy\nProperty Link: https://www.bayut.eg/pm/503956661/2662e7a7", "lead"],
  ["استفسار جديد على بيوت\nالاسم: خالد الصاوي\nhttps://www.bayut.eg/pm/503956661/2662e7a7", "lead"],
  ["استفسار جديد من بروبرتي فايندر\nالاسم: سارة\nhttps://www.propertyfinder.eg/ar/plp/11223344", "lead"],
  ["New lead from Property Finder\nName: Omar Hassan\nPhone: 01122334455\nInterested in 3BR apartment in Hyde Park up to 9M", "lead"],
  ["Villa for sale in Zayed 300 sqm price 18 million EGP — interested in quick sale", "unit"],
  ["توين هاوس للايجار في بالم هيلز قطامية\n260 متر - متشطب بالكامل بالتكييفات\nالإيجار 85,000 شهري", "unit"],
  ["تمام يا فندم", "unsure"],
  ["", "unsure"]
])("%s → %s", (text, kind) => expect(kindOf(text)).toBe(kind));
