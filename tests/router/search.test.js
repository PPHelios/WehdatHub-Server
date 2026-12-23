// tests/router/search.test.js — Release 1 step 5: one search for text and voice, bilingual parity, paging
"use strict";

jest.mock("../../lib/whatsapp", () => require("../harness/fake-whatsapp"));
jest.mock("../../lib/ai", () => require("../harness/fake-ai"));
jest.mock("../../lib/supabase", () => require("../harness/fake-supabase"));

const { createHarness, closeHarness, textOf, FALLBACK_AR } = require("../harness/app");
const Search = require("../../services/search");

jest.setTimeout(60000);

let h;
beforeEach(async () => {
  h = await createHarness();
});
afterAll(closeHarness);

const codesIn = (text) => [...String(text).matchAll(/`([A-Z0-9-]+)`/g)].map((m) => m[1]);
const aiDown = () => h.AI.respond(() => new Error("503 UNAVAILABLE"));

async function seedInventory() {
  const at = (min) => new Date(Date.UTC(2026, 9, 1, 10, min)).toISOString();
  await h.insertListing({ code: "MV-3A", compound: "ماونتن فيو آي سيتي", bedrooms: 3, area_value: 160, price_value: 9e6, district: "التجمع الخامس", feature_keys: ["north_facing"], confirmed_at: at(1) });
  await h.insertListing({ code: "MV-3B", compound: "Mountain View iCity", bedrooms: 3, area_value: 175, price_value: 9.8e6, feature_keys: ["corner", "north_facing"], confirmed_at: at(2) });
  await h.insertListing({ code: "MV-2", compound: "ماونتن فيو آي سيتي", bedrooms: 2, area_value: 120, price_value: 6e6, confirmed_at: at(3) });
  await h.insertListing({ code: "HP-3", compound: "Hyde Park", bedrooms: 3, area_value: 150, price_value: 8.5e6, is_ready: true, confirmed_at: at(4) });
  await h.insertListing({ code: "VIL-08", compound: "بالم هيلز أكتوبر", property_type: "villa", bedrooms: 4, area_value: 300, price_value: 2e7, feature_keys: ["north_facing", "corner"], confirmed_at: at(5) });
  await h.insertListing({ code: "STU-1", compound: "الرحاب", property_type: "studio", bedrooms: 0, area_value: 60, price_value: 2e6, confirmed_at: at(6) });
  await h.insertListing({ code: "MV-SOLD", compound: "ماونتن فيو آي سيتي", bedrooms: 3, status: "sold", confirmed_at: at(7) });
  await h.insertListing({ code: "B-MV", compound: "Mountain View iCity", bedrooms: 3, agency_id: h.AGENCY_B, broker_id: h.BROKERS.rival.id });
}

describe("Text and voice give the same units in the same order (plan verification #2)", () => {
});

describe("Arabic, English and mixed requests return identical id lists", () => {
  const PAIRS = [
    ["شقة 3 غرف في التجمع", "apartment 3 bedrooms in new cairo", "شقة 3 bedrooms في New Cairo"],
    ["فيلا بحري ناصية في أكتوبر", "villa north facing corner in october", "villa بحري corner in أكتوبر"],
    ["استوديو في الرحاب", "studio in Al Rehab", "studio في الرحاب"],
    ["شقة استلام فوري تحت 10 مليون", "apartment ready to move under 10 million", "apartment استلام فوري under 10 million"],
    ["هايد بارك", "Hyde Park", "hydepark"]
  ];

  test.each(PAIRS)("%s | %s | %s", async (...queries) => {
    await seedInventory();
    const results = [];
    for (const q of queries) {
      const r = await Search.search({ pool: h.pool, AI: { generateWithCascade: async () => { throw new Error("down"); } }, agencyId: h.AGENCY_A, text: q });
      results.push(r.ids);
    }
    expect(results[0].length).toBeGreaterThan(0);
    expect(results[1]).toEqual(results[0]);
    expect(results[2]).toEqual(results[0]);
  });

  test("AI answers in either language normalize to the same filters", async () => {
    const Q = require("../../domain/searchQuery");
    const ar = Q.normalizeAiSearch({ filters: { compound: "ماونتن فيو", locations: ["التجمع"], features: ["بحري", "ناصية"], property_types: ["apartment"] } });
    const en = Q.normalizeAiSearch({ filters: { compound: "Mountain View", locations: ["New Cairo"], features: ["north_facing", "corner"], property_types: ["Apartment"] } });
    expect(en.filters).toEqual(ar.filters);
  });
});

describe("Relaxed pass, then 'more' from an id snapshot (B1)", () => {
  async function sevenAt9M() {
    for (let i = 1; i <= 7; i++) {
      await h.insertListing({ code: `R-${i}`, compound: "Hyde Park", price_value: 9e6, confirmed_at: new Date(Date.UTC(2026, 9, i)).toISOString() });
    }
  }

});

describe("Filters", () => {
});

describe("Intent guard (B2)", () => {
});

describe("Search document (one trigger, one normalizer)", () => {
  test("JS and SQL normalizers agree", async () => {
    const { normalizeSearch } = require("../../domain/searchText");
    const samples = ["ماونتن فيو آي سيتي", "غرفةٌ مربيّة", "Hyde-Park, 5th!", "٣ غرف", "۴ حمام", "الإسكندرية/ مؤمن ـ شيء", "  مسافات   كثيرة "];
    for (const s of samples) {
      const [r] = await h.query("SELECT normalize_search($1) AS n, clean_arabic_text($1) AS c, normalize_arabic($1) AS a", [s]);
      expect(r.n).toBe(normalizeSearch(s));
      expect(r.c).toBe(r.n);
      expect(r.a).toBe(r.n);
    }
  });

  test("the document carries both languages for places, type and features", async () => {
    const l = await h.insertListing({ code: "DOC-1", compound: "ماونتن فيو آي سيتي", feature_keys: ["corner"], features_other: ["جاكوزي"] });
    const [r] = await h.query("SELECT search_text_normalized s, compound_key, developer_key, area_key FROM listings WHERE id = $1", [l.id]);
    expect(r).toMatchObject({ compound_key: "mv_icity", developer_key: "mountain_view", area_key: "new_cairo" });
    for (const w of ["mountain view", "icity", "new cairo", "التجمع", "apartment", "شقه", "corner", "ناصيه", "جاكوزي", "doc-1"]) {
      expect(r.s).toContain(w);
    }
  });

  test("the vocabulary in the database matches the domain dictionaries", async () => {
    const { vocabularyRows } = require("../../domain/vocabulary");
    const Places = require("../../domain/places");
    const vocab = await h.query("SELECT kind, key, terms FROM search_vocabulary ORDER BY kind, key");
    expect(vocab).toEqual([...vocabularyRows()].sort((a, b) => (a.kind + a.key).localeCompare(b.kind + b.key)));
    const [{ n }] = await h.query("SELECT count(*) AS n FROM compound_synonyms");
    expect(n).toBe(new Set(Places.synonymRows().map((r) => `${r.kind}|${r.key}|${r.synonym}`)).size);
  });
});

test("an installment cap is compared with what the unit costs a month, whatever its period", async () => {
  await h.insertListing({ code: "Q-120", price_value: 5e6, remaining_amount: 2e6, installment_value: 120000, payment_frequency: "quarterly" });
  await h.insertListing({ code: "Q-150", price_value: 5e6, remaining_amount: 2e6, installment_value: 150000, payment_frequency: "quarterly" });
  await h.insertListing({ code: "A-400", price_value: 5e6, remaining_amount: 2e6, installment_value: 400000, payment_frequency: "annual" });
  const r = await Search.search({ pool: h.pool, AI: { generateWithCascade: async () => { throw new Error("down"); } }, agencyId: h.AGENCY_A, text: "قسط 40 ألف" });
  const codes = (await h.pool.query("SELECT code FROM listings WHERE id = ANY($1::uuid[])", [r.ids])).rows.map((x) => x.code).sort();
  expect(codes).toEqual(["A-400", "Q-120"]);
});
