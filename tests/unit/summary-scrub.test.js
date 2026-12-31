// tests/unit/summary-scrub.test.js — Leak tests for the client-facing summary (domain/describe.js cleanSummary).
// The summary is AI-written from pasted WhatsApp text; owner numbers, names and commission notes must never reach a
// client on any surface: client copy, ad text, the public share link.
"use strict";

const D = require("../../domain/describe");
const PublicUnit = require("../../domain/publicUnit");

const broker = { name: "Mona", phone_normalized: "201000000001" };
const base = { code: "APT-9", property_type: "apartment", listing_type: "sale", compound: "مدينتي", compound_en: "Madinaty", price_value: 8500000, area_value: 150, bedrooms: 3 };
const withSummary = (clean_summary, extra = {}, summary_en) => ({ ...base, details: { clean_summary, summary_en, ...extra } });

describe("cleanSummary: phone numbers", () => {
  const phones = [
    ["plain", "01012345678"],
    ["spaced", "010 1234 5678"],
    ["dashed", "010-1234-5678"],
    ["dotted", "010.1234.5678"],
    ["+20", "+20 101 234 5678"],
    ["+20 compact", "+201012345678"],
    ["0020", "00201012345678"],
    ["20 prefix", "201012345678"],
    ["no leading zero", "1012345678"],
    ["Arabic-Indic", "٠١٠١٢٣٤٥٦٧٨"],
    ["Arabic-Indic spaced", "٠١٠ ١٢٣٤ ٥٦٧٨"],
    ["Persian digits", "۰۱۰۱۲۳۴۵۶۷۸"],
    ["Cairo landline", "02 2345 6789"],
    ["Alex landline", "03-4567890"],
    ["international", "+971 50 123 4567"],
    ["hotline", "16123"]
  ];
  test.each(phones)("%s is removed", (_n, phone) => {
    const out = D.cleanSummary(`شقة جميلة في مدينتي ${phone} تشطيب كامل`);
    expect(out).not.toMatch(/\d{4,}/);
    expect(out).toContain("شقة جميلة في مدينتي");
  });

  test("prices and areas survive", () => {
    const out = D.cleanSummary("السعر 8,500,000 جنيه والمساحة 150 متر، الدور 4، استلام 2028");
    expect(out).toContain("8,500,000");
    expect(out).toContain("150");
    expect(out).toContain("2028");
    expect(D.cleanSummary("Price 12 500 000 EGP, 3 beds")).toContain("12 500 000");
  });
});

describe("cleanSummary: links, names, commission, co-broker", () => {
  test("links and emails", () => {
    const out = D.cleanSummary("شقة https://wa.me/201012345678 و www.x.com و a.b@mail.com و t.me/abc للبيع");
    expect(out).toBe("شقة و و و للبيع");
  });
  test("contact sentences are dropped whole", () => {
    expect(D.cleanSummary("شقة مميزة. كلم أحمد على الواتساب. تشطيب كامل.")).toBe("شقة مميزة. تشطيب كامل.");
    expect(D.cleanSummary("Nice flat. Call Ahmed now. Fully finished.")).toBe("Nice flat. Fully finished.");
  });
  test.each([
    ["العمولة 2% على المشتري"],
    ["عمولتنا نص في المية"],
    ["الكوميشن مفتوح"],
    ["Commission 2.5% split"],
    ["الوحدة مع زميل وسيط"],
    ["co-broker Hossam has it"],
    ["المالك مستعجل ومستعد يتنازل"],
    ["صاحب الشقة مسافر"],
    ["the owner will negotiate"],
    ["رقم المالك عندي"]
  ])("sentence about owner / commission / co-broker is dropped: %s", (sentence) => {
    expect(D.cleanSummary(`شقة نضيفة. ${sentence}. دور رابع.`)).toBe("شقة نضيفة. دور رابع.");
  });
  test("titled names are removed", () => {
    expect(D.cleanSummary("شقة تبع الأستاذ محمد علي تشطيب كامل")).not.toMatch(/محمد|علي/);
    expect(D.cleanSummary("شقة م/ سامي للبيع")).not.toContain("سامي");
    expect(D.cleanSummary("Flat of Mr. Karim Hassan, fully finished")).not.toMatch(/Karim|Hassan/);
  });
  test("words that merely contain a title are untouched", () => {
    expect(D.cleanSummary("English speaking compound near Drive 5")).toBe("English speaking compound near Drive 5");
  });
  test("a trailing WhatsApp-note block is removed whole", () => {
    const out = D.cleanSummary("شقة 150م تشطيب كامل\nللتواصل: ٠١٠١٢٣٤٥٦٧٨ أ/ سامي\nالعمولة 1.5%");
    expect(out).toBe("شقة 150م تشطيب كامل");
  });
});

describe("cleanSummary: the listing's stored private fields", () => {
  const priv = { owner_name: "حسام الدين فؤاد", owner_phone: "01099998888", co_broker: "Nader Samy", commission: "1.5% من كل طرف", address: "عمارة 12 شارع النخيل", unit_no: "B-304", notes: "المفتاح مع البواب" };

  test("owner phone in a different format than stored", () => {
    const out = D.cleanSummary("شقة للبيع 0109 999 8888 تشطيب", { details: priv });
    expect(out).not.toMatch(/9998888|99998888/);
  });
  test("owner and co-broker names, even when AI wrote only part of them", () => {
    const l = { details: priv };
    expect(D.cleanSummary("شقة حسام الدين فؤاد للبيع", l)).not.toMatch(/حسام|فؤاد/);
    expect(D.cleanSummary("بيعها عن طريق فؤاد", l)).not.toContain("فؤاد");
    expect(D.cleanSummary("unit via Nader and Samy, fully finished", l)).not.toMatch(/Nader|Samy/i);
  });
  test("address, unit number, commission and notes text", () => {
    const l = { details: priv };
    const out = D.cleanSummary("شقة في عمارة 12 شارع النخيل رقم B-304 تشطيب كامل", l);
    expect(out).not.toMatch(/النخيل|B-304/);
    expect(out).toContain("تشطيب كامل");
  });
});

describe("every client surface uses the scrub", () => {
  const dirty = "شقة 150م تشطيب كامل. كلم الأستاذ فؤاد على ٠١٠٩٩٩٩٨٨٨٨. العمولة 2%.";
  const priv = { owner_name: "حسام فؤاد", owner_phone: "01099998888", commission: "2%", co_broker: "CB-X" };
  const LEAK = /فؤاد|حسام|99998888|العمولة|CB-X|commission/i;

  test("client copy (Arabic and English)", () => {
    const l = withSummary(dirty, priv, "Nice flat. Owner Hossam Fouad 0109 999 8888. Commission 2%.");
    for (const lang of ["ar", "en"]) {
      const text = D.clientCopy(l, broker, { lang });
      expect(text).not.toMatch(LEAK);
      expect(text).toContain("+201000000001");
    }
  });
  test("public share link page data", () => {
    const l = withSummary(dirty, priv);
    const out = PublicUnit.toPublicUnit(l, { agency: {}, broker });
    expect(JSON.stringify(out)).not.toMatch(LEAK);
  });
  test("ad text, every platform and language", () => {
    const A = require("../../domain/adText");
    const l = withSummary(dirty, priv, "Nice flat. Owner Hossam Fouad 0109 999 8888. Commission 2%.");
    const ctx = { agency: { name: "Nile Homes", settings: {} }, broker: { name: "Sara", contact_phone: "201001234567" } };
    for (const platform of A.PLATFORM_KEYS) for (const lang of A.LANGS) {
      const { text, parts } = A.buildAd(l, ctx, { platform, lang, contact: A.CONTACTS[0], hooks: [] });
      expect([text, ...parts.map((p) => `${p.title} ${p.text}`)].join(" ")).not.toMatch(LEAK);
    }
  });
});
