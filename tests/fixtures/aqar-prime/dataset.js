// tests/fixtures/aqar-prime/dataset.js — Test agency "Aqar Prime": people and units, written by hand. Used by
// scripts/seed-aqar-prime.js (OCI test agency) and tests/api/aqarPrimeSearch.test.js (harness). Expected results live in
// search-expected.js and are counted from THIS table, never from the search code under test.
// Units: t = property type, sale/rent = price EGP (rent = monthly unless yearly), cur = currency of the price, st = status.
"use strict";

// Brokers. name = the name the app shows (Arabic for ar brokers, English for en brokers).
const PEOPLE = [
  { key: "owner", name: "عبد الرحمن مصطفى الغمري", name_en: "Abd El Rahman Mostafa El Ghamry", phone: "01012340001", role: "owner", lang: "ar" },
  { key: "manager", name: "محمد سامي الجندي", name_en: "Mohamed Sami El Gendy", phone: "01012340002", role: "manager", lang: "ar" },
  { key: "tl1", name: "أحمد فؤاد عبد الله", name_en: "Ahmed Fouad Abdallah", phone: "01012340003", role: "team_lead", lang: "ar" },
  { key: "tl2", name: "هبة عبد الرحمن يوسف", name_en: "Heba Abd El Rahman Youssef", phone: "01012340004", role: "team_lead", lang: "en" },
  { key: "b1", name: "محمد أحمد السيد", name_en: "Mohamed Ahmed El Sayed", phone: "01012340005", role: "broker", lang: "ar", team: "tl1" },
  { key: "b2", name: "Mohamed Ahmed Zaki", name_en: "Mohamed Ahmed Zaki", phone: "01012340006", role: "broker", lang: "en", team: "tl1" },
  { key: "b3", name: "سارة محمود فريد", name_en: "Sara Mahmoud Farid", phone: "01012340007", role: "broker", lang: "ar", team: "tl2" },
  { key: "b4", name: "Sara Mohamed Nagy", name_en: "Sara Mohamed Nagy", phone: "01012340008", role: "broker", lang: "en", team: "tl2" },
  { key: "b5", name: "يوسف عبد العزيز", name_en: "Youssef Abd El Aziz", phone: "01012340009", role: "broker", lang: "ar", team: "tl1" },
  { key: "b6", name: "Nour El Hoda Ibrahim", name_en: "Nour El Hoda Ibrahim", phone: "01012340010", role: "broker", lang: "en" },
  { key: "de", name: "منى عبد المنعم", name_en: "Mona Abd El Moneim", phone: "01012340011", role: "data_entry", lang: "ar" }
];

// Owners of the units (real-looking names, two share a first name).
const OWNERS = {
  hossam: ["حسام عزت الشريف", "01055510001"],
  mona: ["منى فاروق البدري", "01055510002"],
  karim: ["Karim Salah Eldin", "01055510003"],
  amr: ["عمرو سعيد الحلواني", "01055510004"],
  mohamed: ["Mohamed Gamal Hamed", "01055510005"],
  nadia: ["نادية عبد الحميد", "01055510006"]
};

// Units. A missing field stays missing (null), never invented.
const UNITS = [
  { code: "AQP-001", t: "apartment", sale: 8500000, area: 150, beds: 3, baths: 2, compound: "Hyde Park", district: "New Cairo", fin: "fully_finished", floor: 3, owner: "hossam" },
  { code: "AQP-002", t: "apartment", sale: 6200000, area: 120, beds: 2, baths: 2, compound: "Hyde Park", district: "New Cairo", fin: "semi_finished", floor: 0, owner: "mona" },
  { code: "AQP-003", t: "apartment", sale: 11000000, area: 180, beds: 4, baths: 3, compound: "Hyde Park", district: "New Cairo", fin: "super_lux", floor: 6, owner: "hossam" },
  { code: "AQP-004", t: "apartment", sale: 9800000, area: 150, beds: 3, baths: 2, compound: "Hyde Park", district: "New Cairo", fin: "fully_finished", floor: 4, st: "sold", owner: "amr" },
  { code: "AQP-005", t: "apartment", sale: 7000000, area: 130, beds: 3, baths: 2, noBeds: true, compound: "Hyde Park", district: "New Cairo", fin: null, floor: null, st: "archived", owner: "nadia" },
  { code: "AQP-006", t: "apartment", sale: 6150000, area: 110, beds: 2, baths: 2, compound: "Mivida", district: "New Cairo", fin: "semi_finished", floor: 2, owner: "karim" },
  { code: "AQP-007", t: "apartment", rent: 25000, area: 110, beds: 2, baths: 2, compound: "Mivida", district: "New Cairo", fin: "fully_finished", floor: 1, furn: "furnished", owner: "karim" },
  { code: "AQP-008", t: "villa", sale: 28000000, area: 380, beds: 4, baths: 4, compound: "Mivida", district: "New Cairo", fin: "ultra_super_lux", floor: 0, owner: "mohamed" },
  { code: "AQP-009", t: "apartment", rent: 18000, area: 150, beds: 3, baths: 2, compound: "Madinaty", district: "Nasr City", fin: "fully_finished", floor: 2, furn: "unfurnished", owner: "mona" },
  { code: "AQP-010", t: "apartment", sale: 4500000, area: 135, beds: 3, baths: 2, compound: "Madinaty", district: "Nasr City", fin: "semi_finished", floor: 5, owner: "amr" },
  { code: "AQP-011", t: "villa", sale: 16000000, area: 320, beds: 5, baths: 5, compound: "Madinaty", district: "Nasr City", fin: "fully_finished", floor: 0, owner: "nadia" },
  { code: "AQP-012", t: "penthouse", sale: 19000000, area: 250, beds: 4, baths: 4, compound: "Allegria", district: "Sheikh Zayed", fin: "super_lux", floor: 9, owner: "hossam" },
  { code: "AQP-013", t: "townhouse", sale: 13500000, area: 230, beds: 3, baths: 3, compound: "Beverly Hills", district: "Sheikh Zayed", fin: "fully_finished", floor: 0, owner: "mohamed" },
  { code: "AQP-014", t: "apartment", sale: 7200000, area: 160, beds: 3, baths: 2, compound: "Beverly Hills", district: "Sheikh Zayed", fin: "fully_finished", floor: 3, st: "sold", owner: "karim" },
  { code: "AQP-015", t: "chalet", sale: 9500000, area: 120, beds: 2, baths: 2, compound: "Marassi", district: "North Coast", fin: "fully_finished", floor: 0, owner: "amr" },
  { code: "AQP-016", t: "chalet", rent: 300000, rentPeriod: "yearly", area: 120, beds: 2, baths: 2, compound: "Marassi", district: "North Coast", fin: "fully_finished", floor: 0, owner: "nadia" },
  { code: "AQP-017", t: "twin_villa", sale: 17000000, area: 300, beds: 4, baths: 4, compound: "Palm Hills October", district: "6th of October", fin: "fully_finished", floor: 0, owner: "mona" },
  { code: "AQP-018", t: "apartment", sale: 400000, cur: "USD", area: 140, beds: 3, baths: 2, compound: "Fifth Square", district: "New Cairo", fin: null, floor: 4, owner: "mohamed" },
  { code: "AQP-019", t: "studio", rent: 6500, area: 45, beds: 1, baths: 1, compound: "Madinaty", district: "Nasr City", fin: null, floor: 1, owner: "nadia" },
  { code: "AQP-020", t: "duplex", sale: 19000000, area: 280, beds: 4, baths: 3, compound: "Katameya Heights", district: "New Cairo", fin: "fully_finished", floor: 0, owner: "hossam" },
  { code: "AQP-021", t: "apartment", sale: 7400000, area: 165, beds: 3, baths: 2, compound: "Sodic Eastown", district: "New Cairo", fin: "fully_finished", floor: 5, owner: "karim" },
  { code: "AQP-022", t: "apartment", sale: 4900000, area: 95, beds: 2, baths: 2, compound: "Palm Hills New Cairo", district: "New Cairo", fin: "core_and_shell", floor: 7, owner: "amr" },
  { code: "AQP-023", t: "apartment", sale: 5400000, area: 115, beds: 2, baths: 2, compound: "Mivida", district: "New Cairo", fin: "core_and_shell", floor: 3, market: "primary", delivery: 2027, owner: "nadia" },
  { code: "AQP-024", t: "office", sale: 3200000, area: 60, beds: null, baths: null, compound: "Fifth Square", district: "New Cairo", fin: null, floor: 2, owner: "mohamed" },
  { code: "AQP-025", t: "apartment", sale: 9000000, area: 200, beds: 4, baths: 3, compound: "Madinaty", district: "Nasr City", fin: null, floor: null, owner: "mona" }
];

module.exports = { PEOPLE, OWNERS, UNITS };
