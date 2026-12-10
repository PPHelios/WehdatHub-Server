// tests/fixtures/aqar-prime/search-expected.js — Expected answers for the app search (GET /api/v1/search) on the Aqar Prime units.
// Counted by hand from dataset.js (active units unless status says otherwise). Default status = active.
// codes: the set of unit codes (order ignored) unless ordered: true. counts: { active, sold, archived } for the status shown.
// Several spellings of one request are listed together: they must give the same answer (Arabic, English, digits, typos).
"use strict";

const NEW_CAIRO_APT_3BD = ["AQP-001", "AQP-003", "AQP-018", "AQP-021"];

const CASES = [
  // ---- Place + type + rooms (3 or more). A unit with no bedrooms recorded still matches.
  { group: "place-rooms", q: "شقة 3 غرف في التجمع", codes: NEW_CAIRO_APT_3BD, counts: { active: 4, sold: 1, archived: 1 } },
  { group: "place-rooms", q: "شقة ٣ غرف في التجمع", codes: NEW_CAIRO_APT_3BD },
  { group: "place-rooms", q: "شقه 3 غرف في التجمع", codes: NEW_CAIRO_APT_3BD },
  { group: "place-rooms", q: "Apartment New Cairo 3 bedrooms", codes: NEW_CAIRO_APT_3BD },
  { group: "place-rooms", q: "apartment in New Cairo with 3 bedrooms", codes: NEW_CAIRO_APT_3BD },

  // ---- Sale + budget (EGP, ceiling). The USD unit AQP-018 has no agency rate, so it never matches a budget.
  { group: "budget", q: "شقة للبيع في التجمع تحت 10 مليون", codes: ["AQP-001", "AQP-002", "AQP-006", "AQP-021", "AQP-022", "AQP-023"], counts: { active: 6, sold: 1, archived: 1 } },
  { group: "budget", q: "Apartment for sale in New Cairo under 10 million", codes: ["AQP-001", "AQP-002", "AQP-006", "AQP-021", "AQP-022", "AQP-023"] },
  { group: "budget", q: "شقة للبيع في التجمع تحت 10 مليون الأرخص", codes: ["AQP-022", "AQP-023", "AQP-006", "AQP-002", "AQP-021", "AQP-001"], ordered: true },
  { group: "budget", q: "apartment in hyde park 3 bedrooms under 10M", codes: ["AQP-001"] },

  // ---- Rent budget: monthly. A yearly rent is divided by 12 (AQP-016: 300,000 a year = 25,000 a month).
  { group: "rent", q: "شقة ايجار 25 الف", codes: ["AQP-007", "AQP-009"] },
  { group: "rent", q: "شاليه ايجار تحت 30 الف", codes: ["AQP-016"] },
  { group: "rent", q: "شاليه ايجار تحت 20 الف", codes: [] , status: "none" },
  { group: "rent", q: "شقة مفروشة للايجار", codes: ["AQP-007"] },

  // ---- Finishing: a blank finishing matches too (AQP-018 and AQP-025 have none recorded).
  { group: "finishing", q: "شقة تشطيب سوبر لوكس", codes: ["AQP-003", "AQP-018", "AQP-025"] },

  // ---- Place only, by compound and by area.
  { group: "place", q: "شقة في هايد بارك", codes: ["AQP-001", "AQP-002", "AQP-003"], counts: { active: 3, sold: 1, archived: 1 } },
  { group: "place", q: "Hyde Park apartment", codes: ["AQP-001", "AQP-002", "AQP-003"] },
  { group: "place", q: "بنتهاوس في الشيخ زايد", codes: ["AQP-012"] },
  { group: "place", q: "فيلا للبيع في مدينتي", codes: ["AQP-011"] },

  // ---- Type families and single types.
  { group: "type", q: "دوبلكس 8 مليون ونص", codes: [], status: "none" },
  { group: "type", q: "villa for sale palm hills 20m", codes: [], status: "none" },
  // An unknown place word asks first ("not understood: مارينا"); with the broker choosing to search without it, the words it ignored come back.
  { group: "type", q: "شاليه في مارينا", status: "ask" },
  { group: "type", q: "شاليه في مارينا", drop: true, codes: ["AQP-015", "AQP-016"], ignoredTerms: ["مارينا"] },
  { group: "type", q: "2 bedroom apartment for sale in Mivida under 7 million", codes: ["AQP-006", "AQP-023"] },

  // ---- Status: sold and archived are the same search on another status.
  { group: "status", q: "شقة 3 غرف في التجمع", status: "sold", codes: ["AQP-004"], counts: { active: 4, sold: 1, archived: 1 } },
  { group: "status", q: "شقة في هايد بارك", status: "archived", codes: ["AQP-005"] },
  { group: "status", q: "شقة للبيع في الشيخ زايد", codes: [], status: "none", counts: { active: 0, sold: 1, archived: 0 } },

  // ---- Budget with no unit: the app asks which unit was meant, it does not guess.
  { group: "ask", q: "budget 50", status: "ask" },

  // ---- Small talk is not a search.
  { group: "chat", q: "اهلا", codes: [] }
];

module.exports = { CASES };
