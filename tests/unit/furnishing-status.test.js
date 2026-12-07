// tests/unit/furnishing-status.test.js — "kitchen and AC" is a furnishing status: its units first, then units whose status is blank.
"use strict";

process.env.SEARCH_AI_FIRST = "false";
const Q = require("../../domain/searchQuery");
const Search = require("../../services/search");

describe("kitchen and AC is a furnishing status", () => {
  test.each(["kitchen and ac", "kitchen and AC", "ac and kitchen", "شقة مطبخ وتكييف", "مطبخ و تكييف"])("%s → status ac_kitchen, no feature filters", (t) => {
    const f = Q.fallbackParse(t).filters;
    expect(f.furnishing).toBe("ac_kitchen");
    expect(f.features).toEqual([]);
  });
  test("with furnished said, the two features stay as features", () => {
    const f = Q.fallbackParse("fully furnished with kitchen and ac").filters;
    expect(f.furnishing).toBe("furnished");
    expect(f.features).not.toContain("ac_installed");
  });
  test("the AI cannot add a status outside the list", () => {
    const f = Q.normalizeAiSearch({ intent: "search", filters: { furnishing: "garden view" } }).filters;
    expect(f.furnishing).toBeNull();
  });
  test("the search puts the exact status first, then blank status", () => {
    const { sql } = Search.buildSearchQuery("a", Q.fallbackParse("kitchen and ac"));
    expect(sql).toMatch(/CASE WHEN l\.furnishing = ANY\(\$\d+::text\[\]\) THEN 0 WHEN l\.furnishing = ANY/);
    expect(sql).toMatch(/l\.furnishing IS NULL OR l\.furnishing = ANY/);
  });
});

const { mapFurnishing, mapFinishing } = require("../../domain/furnishingStatus");

describe("free-text furnishing maps to one fixed status", () => {
  test.each([
    ["مفروشه", "furnished"], ["مفروش", "furnished"], ["فرش كامل", "furnished"], ["fully furnished", "furnished"], ["furnished", "furnished"],
    ["نص مفروشه", "semi_furnished"], ["نصف مفروش", "semi_furnished"], ["نص مفروش", "semi_furnished"], ["semi furnished", "semi_furnished"],
    ["فاضيه", "unfurnished"], ["فاضي", "unfurnished"], ["بدون فرش", "unfurnished"], ["غير مفروشه", "unfurnished"], ["unfurnished", "unfurnished"],
    ["مطبخ وتكييف", "ac_kitchen"], ["مطبخ و تكييفات", "ac_kitchen"], ["kitchen and ac", "ac_kitchen"],
    ["تكييفات", "ac"], ["تكييف", "ac"], ["تكيفات بس", "ac"],
    ["مطبخ", "kitchen"], ["مطبخ بس", "kitchen"]
  ])("%s → %s", (text, expected) => {
    expect(mapFurnishing(text)).toBe(expected);
  });
  test("a furnished unit with kitchen and AC is furnished", () => {
    expect(mapFurnishing("مفروشة مع مطبخ وتكييف")).toBe("furnished");
  });
  test("text that says nothing about furnishing maps to null", () => {
    expect(mapFurnishing("كوشه")).toBeNull();
    expect(mapFurnishing("")).toBeNull();
  });
});

describe("free-text finishing maps to one fixed status", () => {
  test.each([
    ["محارة", "core_and_shell"], ["على الطوب", "core_and_shell"], ["بدون تشطيب", "core_and_shell"], ["core and shell", "core_and_shell"],
    ["نص تشطيب", "semi_finished"], ["نصف تشطيب", "semi_finished"], ["semi finished", "semi_finished"],
    ["تشطيب كامل", "fully_finished"], ["متشطب", "fully_finished"], ["fully finished", "fully_finished"],
    ["سوبر لوكس", "super_lux"], ["super lux", "super_lux"],
    ["الترا سوبر لوكس", "ultra_super_lux"], ["ultra super lux", "ultra_super_lux"]
  ])("%s → %s", (text, expected) => {
    expect(mapFinishing(text)).toBe(expected);
  });
});

describe("AC only and kitchen only are searchable statuses", () => {
  test("AC only sets ac_only and drops the AC feature", () => {
    const f = Q.fallbackParse("شقة تكييف بس").filters;
    expect(f.furnishing).toBe("ac");
    expect(f.features).not.toContain("ac_installed");
  });
  test("kitchen only sets kitchen_only", () => {
    const f = Q.fallbackParse("kitchen only apartment").filters;
    expect(f.furnishing).toBe("kitchen");
    expect(f.features).not.toContain("kitchen_installed");
  });
  test("plain AC or plain kitchen ('with AC') reads as the AC-only / kitchen-only status, which lists kitchen and AC next (Haytham 2026-11-12)", () => {
    expect(Q.fallbackParse("apartment with ac").filters).toMatchObject({ furnishing: "ac", features: [] });
    expect(Q.fallbackParse("apartment with kitchen").filters).toMatchObject({ furnishing: "kitchen", features: [] });
      });
  test("the AI's finishing and furnishing values are mapped to the fixed set", () => {
    const f = Q.normalizeAiSearch({ intent: "search", filters: { furnishing: "semi furnished", finishing: ["نص تشطيب"] } }).filters;
    expect(f.furnishing).toBe("semi_furnished");
    expect(f.finishing).toEqual(["semi_finished"]);
  });
});

describe("shared furnishing and finishing readers (Parser consolidation, Phase 1)", () => {
  const { readFurnishing } = require("../../domain/read/furnishing");
  const { readFinishing } = require("../../domain/read/finishing");
  test.each([
    ["مش مفروشة", "unfurnished"],
    ["شقة غير مفروشة", "unfurnished"],
    ["not furnished", "unfurnished"],
    ["بدون فرش", "unfurnished"],
    ["فاضية", "unfurnished"],
    ["سيمي فرنشد", "semi_furnished"],
    ["نص مفروشة", "semi_furnished"],
    ["semi furnished", "semi_furnished"],
    ["مفروشة", "furnished"],
    ["fully furnished", "furnished"],
    ["مفروشة مع مطبخ وتكييف", "furnished"],
    ["مطبخ وتكييف", "ac_kitchen"],
  ])("furnishing %s", (t, v) => expect(readFurnishing(t).value).toBe(v));
  test("conflicting furnishing words are not sure", () => expect(readFurnishing("مفروش او فاضي")).toEqual({ value: null, sure: false }));
  test.each([
    ["سيمي فينشد", "semi_finished"],
    ["نص تشطيب", "semi_finished"],
    ["كور اند شيل", "core_and_shell"],
    ["كور آند شل", "core_and_shell"],
    ["على المحارة", "core_and_shell"],
    ["بدون تشطيب", "core_and_shell"],
    ["مش متشطبة", "core_and_shell"],
    ["تشطيب كامل", "fully_finished"],
    ["فول فينش", "fully_finished"],
    ["تشطيب سوبر لوكس", "super_lux"],
    ["الترا سوبر لوكس", "ultra_super_lux"],
    ["semi furnished", null],
    ["لوكس", null],
    ["تشطيب", null],
  ])("finishing %s", (t, v) => expect(readFinishing(t).value).toBe(v));
});

describe("AC and kitchen are furnishing values, not feature keys", () => {
  const F = require("../../domain/features");
  const { mapFurnishing } = require("../../domain/furnishingStatus");
  test("the dictionary has no AC or kitchen feature", () => {
    expect(F.FEATURES.some((x) => /ac_installed|kitchen_installed/.test(x.key))).toBe(false);
  });
  test.each([["مطبخ", "kitchen"], ["تكييفات", "ac"], ["مطبخ وتكييفات", "ac_kitchen"], ["kitchen", "kitchen"], ["ac", "ac"], ["air conditioning", "ac"]])("%s maps to furnishing %s", (t, v) => {
    expect(mapFurnishing(t)).toBe(v);
    expect(Q.fallbackParse(`شقة ${t}`).filters.furnishing).toBe(v);
  });
});
