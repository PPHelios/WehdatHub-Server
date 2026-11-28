// tests/unit/ad-text.test.js — domain/adText.js: blocks with no data vanish, Arabic/English/both, price modes, hooks only from data,
// hashtag caps, the compound text never translated, and no private unit detail on any platform.
"use strict";

const A = require("../../domain/adText");

const unit = (over = {}) => ({
  code: "A-1", property_type: "apartment", listing_type: "sale", market: "resale", compound: "ميفيدا", compound_en: "Mivida",
  price_value: 8500000, area_value: 165, bedrooms: 3, bathrooms: 2, finishing: "fully_finished", is_ready: true,
  down_payment_value: 3000000, remaining_amount: 5500000, installment_years: 5,
  details: { owner_phone: "01112223334", owner_name: "Hassan Owner", address: "Villa 12 Street 9", unit_no: "B12-3", notes: "owner travels in May", commission: "2.5%" },
  ...over
});
const compound = {
  name_en: "Mivida", name_ar: "ميفيدا", developer_en: "Emaar Misr", developer_ar: "إعمار مصر", district_en: "South 90th, New Cairo", district_ar: "التسعين الجنوبي",
  text: { short_ar: "كمبوند على التسعين.", short_en: "On South 90th.", long_ar: "وصف طويل.", long_en: null, hashtags: ["#Mivida", "#ميفيدا"] }
};
const ctx = { compound, agency: { name: "Nile Homes", phone: "0225556666", settings: {} }, broker: { name: "Sara", contact_phone: "201001234567" } };

test("no private detail on any platform, language or contact choice", () => {
  for (const platform of A.PLATFORM_KEYS) for (const lang of A.LANGS) for (const contact of A.CONTACTS) {
    const { text } = A.buildAd(unit(), ctx, { platform, lang, contact, hooks: ["ready"] });
    for (const secret of ["01112223334", "Hassan", "Villa 12", "B12-3", "travels", "2.5%"]) expect([platform, lang, contact, text.includes(secret)]).toEqual([platform, lang, contact, false]);
  }
});

test("hooks: only those the data backs, only those picked", () => {
  expect(A.hooksFor(unit()).map((h) => h.key)).toEqual(["ready", "finished", "installments", "resale"]);
  expect(A.hooksFor(unit({ is_ready: false, finishing: "semi_finished", down_payment_value: null, remaining_amount: null, installment_years: null })).map((h) => h.key)).toEqual(["resale"]);
  const { text } = A.buildAd(unit(), ctx, { platform: "facebook", hooks: ["finished", "invented"] });
  expect(text.split("\n")[0]).toBe("🔥 متشطب");
  expect(A.buildAd(unit(), ctx, { platform: "facebook" }).text).not.toContain("🔥");
});

test("price modes", () => {
  const show = A.buildAd(unit(), ctx, { platform: "facebook", price: "show" }).text;
  expect(show).toContain("8.5 مليون");
  const request = A.buildAd(unit(), ctx, { platform: "facebook", price: "request" }).text;
  expect(request).toContain("السعر عند التواصل");
  expect(request).not.toMatch(/مليون|💵|🏦/);
  const down = A.buildAd(unit(), ctx, { platform: "facebook", lang: "en", price: "down" }).text;
  expect(down).toContain("Paid / cash required: 3M EGP");
  expect(down).not.toContain("8.5M");
  expect(A.buildAd(unit({ down_payment_value: null, remaining_amount: null, installment_years: null }), ctx, { platform: "facebook", lang: "en", price: "down" }).text).toContain("Price on request");
});

test("languages: both = Arabic then English; free text is never translated (missing English long text falls back to the short one)", () => {
  const { text } = A.buildAd(unit(), ctx, { platform: "portal", lang: "both" });
  const [ar, en] = text.split("———");
  expect(ar).toContain("وصف طويل.");
  expect(en).toContain("On South 90th.");
  expect(en).not.toMatch(/[؀-ۿ]{3,}/);
});

test("compound sizes per platform, and no compound block without a compound", () => {
  expect(A.buildAd(unit(), ctx, { platform: "facebook" }).text).toContain("كمبوند على التسعين.");
  expect(A.buildAd(unit(), ctx, { platform: "whatsapp" }).text).toContain("📍 ميفيدا من إعمار مصر · التسعين الجنوبي");
  expect(A.buildAd(unit(), ctx, { platform: "instagram", lang: "en" }).text).toContain("📍 Mivida by Emaar Misr · South 90th, New Cairo");
  const bare = A.buildAd(unit(), { ...ctx, compound: null }, { platform: "facebook" }).text;
  expect(bare).not.toContain("📍");
  expect(bare).not.toContain("undefined");
  expect(bare).not.toMatch(/\n{3,}/);
});

test("contact: my number, the agency's (named once), or none", () => {
  expect(A.buildAd(unit(), ctx, { platform: "facebook", contact: "me" }).text).toContain("+201001234567");
  const agency = A.buildAd(unit(), ctx, { platform: "facebook", contact: "agency" }).text;
  expect(agency).toContain("+20225556666");
  expect(agency.match(/Nile Homes/g)).toHaveLength(1);
  expect(A.buildAd(unit(), ctx, { platform: "facebook", contact: "none" }).text).not.toMatch(/\+20/);
});

test("hashtags: compound + type, deduped, capped per platform; none where the platform has none", () => {
  expect(A.buildAd(unit(), ctx, { platform: "facebook" }).hashtags).toEqual(["#Mivida", "#ميفيدا", "#شقة_للبيع"]);
  expect(A.buildAd(unit(), ctx, { platform: "instagram", lang: "both" }).hashtags).toEqual(["#Mivida", "#ميفيدا", "#شقة_للبيع", "#ApartmentForSale"]);
  expect(A.buildAd(unit(), ctx, { platform: "dubizzle" }).hashtags).toEqual([]);
  const many = { ...ctx, agency: { ...ctx.agency, settings: { hashtags: Array.from({ length: 30 }, (_, i) => `#t${i}`) } } };
  expect(A.buildAd(unit(), many, { platform: "instagram" }).hashtags).toHaveLength(15);
});

test("agency settings: intro, outro and block order", () => {
  const s = { ...ctx, agency: { ...ctx.agency, settings: { intro_ar: "عرض الأسبوع", outro_ar: "تابعونا", blocks: ["intro", "unit", "contact", "outro"] } } };
  const { text } = A.buildAd(unit(), s, { platform: "facebook" });
  expect(text.startsWith("عرض الأسبوع\n\n🏠")).toBe(true);
  expect(text).not.toContain("💰");
  expect(text).toMatch(/تابعونا\n\n#Mivida/);
});

test("unknown options fall back to the platform defaults", () => {
  expect(A.normalizeOptions({ platform: "tiktok", lang: "fr", price: "free", contact: "x" })).toEqual({ platform: "facebook", lang: "ar", price: "show", contact: "me", logo: true, hooks: [] });
  expect(A.normalizeOptions({ platform: "dubizzle" })).toMatchObject({ logo: true, contact: "none" }); // Dubizzle takes watermarked photos
  expect(A.normalizeOptions({ platform: "portal" }).logo).toBe(false);
  expect(A.normalizeOptions({ platform: "portal", logo: "1" }).logo).toBe(true);
});
