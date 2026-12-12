// tests/fixtures/aqar-prime/coldcalls.js — A messy cold-call upload with a known answer for every row. Used by the import test and by
// scripts/write-aqar-uploads.js (writes the .csv and .xlsx to try in the app). `expect` is what the import must say about the row.
// ready = imported; invalid = a phone is there but unreadable; no_phone = skipped, no phone at all; repeated = same person twice in
// the file; do_not_contact / existing_lead = the agency already knows the number (the test seeds those two).
"use strict";

const ROWS = [
  { name: "أحمد محمد السيد", phone: "+20 100 123 4567", area: "هايد بارك", expect: "ready" },
  { name: "Mona Farid", phone: "0100-123-4568", area: "Mivida", expect: "ready" },
  { name: "سارة محمود", phone: "٠١٠٠١٢٣٤٥٦٩", area: "مدينتي", expect: "ready" },
  { name: "Karim Salah", phone: "0020 100 123 4570", area: "Allegria", expect: "ready" },
  { name: "يوسف عبد العزيز", phone: "201001234571", area: "الشيخ زايد", expect: "ready" },
  { name: "Hala Wael", phone: 1001234572, area: "New Cairo", expect: "ready" }, // Excel stores the number and drops the leading 0
  { name: "Mahmoud Hamed", phone: "+971 50 123 4567", area: "Dubai", expect: "ready" }, // foreign numbers are accepted
  { name: "Omar Said", phone: "+44 7700 900123", area: "London", expect: "ready" },
  { name: "نادية الشافعي", phone: "02 2345 6789", area: "مصر الجديدة", expect: "ready" }, // a landline is accepted
  { name: "Ziad & Dina Amer", phone: "01001234580 / 01111234581", area: "Palm Hills", expect: "ready" }, // two numbers in one cell
  { name: "Tarek Nabil", phone: "p:+201001234582", area: "Marassi", expect: "ready" },
  { name: "هبة يوسف", phone: "۰۱۰۰۱۲۳۴۵۸۳", area: "Katameya", expect: "ready" }, // Persian digits
  { name: "Sherif Anwar", phone: "01234", area: "", expect: "invalid" },
  { name: "Walaa Reda", phone: "abc", area: "", expect: "invalid" },
  { name: "Amr Lotfy", phone: "010 0123 45678", area: "", expect: "invalid" },
  { name: "رنا حسين", phone: "01301234567", area: "", expect: "invalid" },
  { name: "Basma Gamal", phone: "0100123456x", area: "", expect: "invalid" },
  { name: "Khaled Nabil", phone: "", area: "Hyde Park", expect: "no_phone" },
  { name: "مروة هلال", phone: "-", area: "", expect: "no_phone" },
  { name: "Ahmed M. El Sayed", phone: "01001234567", area: "Hyde Park", expect: "repeated" }, // row 1 again, written differently
  { name: "Lamia Fathy", phone: "01001234599", area: "Mivida", expect: "do_not_contact" },
  { name: "Hesham Anwar", phone: "01001234598", area: "Mivida", expect: "existing_lead" }
];
const DNC_PHONE = "+201001234599";
const LEAD_PHONE = "+201001234598";

// Header sets: the real names, then names the matcher does not know (the columns are read by what they hold), then no header at all.
const LAYOUTS = {
  known: ["Name", "Phone", "Area", "Notes"],
  unknown: ["Customer", "Contact", "Where", "Remarks"],
  arabic: ["الاسم بالكامل", "رقم الهاتف", "المنطقة", "ملاحظات"],
  none: null
};

/** The rows as a grid (header first when the layout has one): name, phone, area, note. */
function grid(layout = "known") {
  const head = LAYOUTS[layout];
  const body = ROWS.map((r) => [r.name, r.phone, r.area, "messy upload"]);
  return head ? [head, ...body] : body;
}

const csvCell = (v) => (/[",\n]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : String(v));
const toCsv = (rows) => "﻿" + rows.map((r) => r.map(csvCell).join(",")).join("\r\n") + "\r\n";

module.exports = { ROWS, DNC_PHONE, LEAD_PHONE, LAYOUTS, grid, toCsv };
