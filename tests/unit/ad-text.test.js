// tests/unit/ad-text.test.js — domain/adText.js: blocks with no data vanish, Arabic/English/both, price modes, hooks only from data
// (including below-average price and a price cut), the Facebook first line with hashtags, the listing shape for Dubizzle and portals
// (title, plain sections, one box per language, no number), hashtag caps, the compound text never translated, and no private detail.
"use strict";

const A = require("../../domain/adText");

const unit = (over = {}) => ({
  code: "A-1", property_type: "apartment", listing_type: "sale", market: "resale", compound: "ميفيدا", compound_en: "Mivida",
  price_value: 8500000, area_value: 165, bedrooms: 3, bathrooms: 2, finishing: "fully_finished", is_ready: true,
  down_payment_value: 3000000, remaining_amount: 5500000, installment_years: 5,
  details: { owner_phone: "01112223334", owner_name: "Hassan Owner", address: "Villa 12 Street 9", unit_no: "B12-3", notes: "owner travels in May", commission: "2.5%", garden_area: 40 },
  ...over
});
const compound = {
  name_en: "Mivida", name_ar: "ميفيدا", developer_en: "Emaar Misr", developer_ar: "إعمار مصر", district_en: "South 90th, New Cairo", district_ar: "التسعين الجنوبي",
  text: { short_ar: "كمبوند على التسعين.", short_en: "On South 90th.", long_ar: "وصف طويل.", long_en: null, hashtags: ["#Mivida", "#ميفيدا"] }
};
const ctx = { compound, agency: { name: "Nile Homes", phone: "0225556666", settings: {} }, broker: { name: "Sara", contact_phone: "201001234567" } };

test("no private detail on any platform, language or contact choice", () => {
  for (const platform of A.PLATFORM_KEYS) for (const lang of A.LANGS) for (const contact of A.CONTACTS) {
    const { text, parts } = A.buildAd(unit(), ctx, { platform, lang, contact, hooks: ["ready"] });
    const all = [text, ...parts.map((p) => `${p.title} ${p.text}`)].join(" ");
    for (const secret of ["01112223334", "Hassan", "Villa 12", "B12-3", "travels", "2.5%"]) expect([platform, lang, contact, all.includes(secret)]).toEqual([platform, lang, contact, false]);
  }
});

test("hooks: only those the data backs, only those picked; below-average price and a price cut only with the signal", () => {
  expect(A.hooksFor(unit()).map((h) => h.key)).toEqual(["ready", "finished", "installments", "resale"]);
  const cashOnly = unit({ is_ready: false, finishing: "semi_finished", down_payment_value: null, remaining_amount: null, installment_years: null });
  expect(A.hooksFor(cashOnly).map((h) => h.key)).toEqual(["cash", "resale"]);
  expect(A.hooksFor(unit(), { belowMarket: true, priceDrop: true }).map((h) => h.key)).toEqual(["ready", "finished", "installments", "below_market", "price_drop", "resale"]);
  expect(A.hooksFor(unit({ listing_type: "rent", furnishing: "furnished" })).map((h) => h.key)).not.toContain("cash");
  // A hook the data doesn't back is ignored even when asked for.
  const { text } = A.buildAd(unit(), ctx, { platform: "facebook", hooks: ["finished", "below_market", "invented"] });
  expect(text.split("\n")[0]).toBe("📌 للبيع شقة #متشطب في #ميفيدا");
});

test("Facebook: the first line carries the hooks and the compound as hashtags, the location under it; short; code and contact together", () => {
  const { text, hashtags } = A.buildAd(unit(), { ...ctx, signals: { belowMarket: true } }, { platform: "facebook", hooks: ["ready", "below_market"] });
  const lines = text.split("\n");
  expect(lines[0]).toBe("📌 للبيع شقة #استلام_فوري #أقل_من_متوسط_سعر_الكمبوند في #ميفيدا");
  expect(lines[1]).toBe("📍 ميفيدا من إعمار مصر · التسعين الجنوبي");
  expect(text).toContain("🔖 كود: A-1\n📞 للمعاينة والتفاصيل وجدول الأقساط:");
  expect(text).not.toContain("🏦"); // short: price and down payment only
  expect(hashtags).not.toContain("#ميفيدا"); // already in the first line
  const en = A.buildAd(unit(), ctx, { platform: "facebook", lang: "en", hooks: ["ready"] });
  expect(en.text.split("\n")[0]).toBe("📌 Apartment for sale #ReadyToMove in #Mivida");
  expect(en.hashtags.join(" ")).not.toMatch(/[؀-ۿ]/); // no Arabic hashtags in an English ad
});

test("the closing line mentions the payment plan only when there is one", () => {
  expect(A.buildAd(unit(), ctx, { platform: "whatsapp" }).text).toContain("للمعاينة والتفاصيل وجدول الأقساط");
  const cash = A.buildAd(unit({ down_payment_value: null, remaining_amount: null, installment_years: null }), ctx, { platform: "whatsapp" }).text;
  expect(cash).toContain("📞 للمعاينة والتفاصيل:");
  expect(cash).not.toContain("الأقساط");
});

test("contact: my number, my WhatsApp link (with the unit code), the agency's (named once), or none", () => {
  expect(A.buildAd(unit(), ctx, { platform: "facebook", contact: "me" }).text).toContain("+201001234567");
  expect(A.buildAd(unit(), ctx, { platform: "facebook", contact: "whatsapp" }).text).toMatch(/📲 .*واتساب: https:\/\/wa\.me\/201001234567\?text=.*A-1/);
  const agency = A.buildAd(unit(), ctx, { platform: "instagram", lang: "ar", contact: "agency" }).text;
  expect(agency).toContain("+20225556666");
  expect(agency.match(/Nile Homes/g)).toHaveLength(1);
  expect(A.buildAd(unit(), ctx, { platform: "facebook", contact: "none" }).text).not.toMatch(/\+20|wa\.me/);
});

test("listings (Dubizzle, portals): a title, plain sections without emoji, one box per language, no number by default", () => {
  const settings = { about_en: "Nile Homes: ten years in New Cairo.", about_ar: "نايل هومز: عشر سنين في التجمع." };
  const ad = A.buildAd(unit(), { ...ctx, agency: { ...ctx.agency, settings } }, { platform: "portal", hooks: ["ready"] });
  expect(ad.format).toBe("listing");
  expect(ad.parts.map((p) => p.lang)).toEqual(["ar", "en"]);
  const [ar, en] = ad.parts;
  expect(ar.title).toBe("شقة 165م + جنينة 40م للبيع في ميفيدا – استلام فوري");
  expect(en.title).toBe("Apartment 165 m² + garden 40 m² for sale in Mivida – Ready to move");
  for (const p of ad.parts) {
    expect(p.title.length).toBeLessThanOrEqual(A.TITLE_MAX);
    expect(p.text).not.toMatch(/\p{Extended_Pictographic}/u);
    expect(p.text).not.toMatch(/\+20|wa\.me/);
  }
  expect(en.text).toContain("Price and payment\n- 8.5M EGP");
  expect(en.text).toContain("About us\nNile Homes: ten years in New Cairo.");
  expect(en.text).toContain("Ref: A-1");
  expect(en.text).toContain("For details and showing, call or WhatsApp us.");
  expect(ar.text).toContain("عن الكمبوند\nوصف طويل.");
  expect(en.text).toContain("About the compound\nOn South 90th."); // English long missing → the English short text, never a translation
  expect(ad.hashtags).toEqual([]);
  const long = A.buildAd(unit({ compound_en: "A Very Long Compound Name For Testing Titles", area_value: 1650 }), { ...ctx, compound: null }, { platform: "dubizzle", lang: "en", hooks: ["ready"] });
  expect(long.parts[0].title.length).toBeLessThanOrEqual(A.TITLE_MAX);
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

test("posts in both languages: Arabic then English, shared bilingual footer once at the bottom; no compound block without a compound", () => {
  const { text } = A.buildAd(unit(), ctx, { platform: "instagram", lang: "both" });
  const [ar, en] = text.split("———");
  expect(ar).toContain("كمبوند على التسعين.");
  expect(en).toContain("On South 90th.");
  expect(ar).not.toContain("+201001234567");
  expect(ar).not.toContain("A-1");
  expect(en.match(/\+201001234567/g)).toHaveLength(1);
  expect(text.match(/\+201001234567/g)).toHaveLength(1);
  expect(text.match(/A-1/g)).toHaveLength(1);
  expect(text).toContain("🔖 كود / Code: A-1\n📞 للمعاينة والتفاصيل وجدول الأقساط / For showing, details & payment plan:");
  expect(text.match(/Nile Homes/g)).toHaveLength(1);
  const bare = A.buildAd(unit(), { ...ctx, compound: null }, { platform: "facebook" }).text;
  expect(bare).not.toContain("📍");
  expect(bare).not.toContain("undefined");
  expect(bare).not.toMatch(/\n{3,}/);
});

test("solo mode: agency contact falls back to me; listings use singular closing and About me", () => {
  expect(A.normalizeOptions({ platform: "facebook", contact: "agency" }, { solo: true }).contact).toBe("me");
  const settings = { about_en: "Ten years in New Cairo.", about_ar: "عشر سنين في التجمع." };
  const ad = A.buildAd(unit(), { ...ctx, solo: true, agency: { ...ctx.agency, settings } }, { platform: "portal", contact: "none" });
  expect(ad.parts[0].text).toContain("عنّي");
  expect(ad.parts[0].text).toContain("كلمني أو ابعتلي واتساب.");
  expect(ad.parts[1].text).toContain("About me");
  expect(ad.parts[1].text).toContain("call or WhatsApp me.");
});

test("bilingual post with WhatsApp link and agency outro does not duplicate", () => {
  const s = { ...ctx, agency: { ...ctx.agency, settings: { outro_ar: "تابعونا", outro_en: "Follow us" } } };
  const { text } = A.buildAd(unit(), s, { platform: "instagram", lang: "both", contact: "whatsapp" });
  expect(text.match(/wa\.me\/201001234567/g)).toHaveLength(1);
  expect(text).toContain("واتساب / WhatsApp:");
  expect(text.match(/تابعونا/g)).toHaveLength(1);
  expect(text).not.toContain("Follow us");
});

test("hashtags: compound + type, deduped, capped per platform; none where the platform has none", () => {
  expect(A.buildAd(unit(), ctx, { platform: "instagram", lang: "both" }).hashtags).toEqual(["#Mivida", "#ميفيدا", "#شقة_للبيع", "#ApartmentForSale"]);
  expect(A.buildAd(unit(), ctx, { platform: "whatsapp" }).hashtags).toEqual([]);
  const many = { ...ctx, agency: { ...ctx.agency, settings: { hashtags: Array.from({ length: 30 }, (_, i) => `#t${i}`) } } };
  expect(A.buildAd(unit(), many, { platform: "instagram" }).hashtags).toHaveLength(15);
});

test("agency settings: intro, outro, block order, the unit code can be switched off", () => {
  const s = { ...ctx, agency: { ...ctx.agency, settings: { intro_ar: "عرض الأسبوع", outro_ar: "تابعونا", blocks: ["intro", "unit", "contact", "outro"] } } };
  const { text } = A.buildAd(unit(), s, { platform: "instagram", lang: "ar" });
  expect(text.startsWith("عرض الأسبوع\n\n🏠")).toBe(true);
  expect(text).not.toContain("💰");
  expect(text).not.toContain("كود");
  expect(text).toMatch(/تابعونا\n\n#Mivida/);
});

test("unknown options fall back to the platform defaults", () => {
  expect(A.normalizeOptions({ platform: "tiktok", lang: "fr", price: "free", contact: "x" })).toEqual({ platform: "facebook", lang: "ar", price: "show", contact: "me", logo: true, hooks: [] });
  expect(A.normalizeOptions({ platform: "dubizzle" })).toMatchObject({ logo: true, contact: "none" }); // Dubizzle takes watermarked photos
  expect(A.normalizeOptions({ platform: "portal" }).logo).toBe(false);
  expect(A.normalizeOptions({ platform: "portal", logo: "1" }).logo).toBe(true);
});
