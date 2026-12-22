// lib/text.js — String Cleaners, Code Parsers, Normalization & Bilingual Templates
"use strict";

const Describe = require("../domain/describe");
const Amount = require("../domain/read/amount");

/* ====================================================================== */
/* 1. Universal Lenient Code Normalizer                                   */
/* ====================================================================== */

/**
 * Normalizes Arabic and Eastern-Arabic numerals to standard ASCII digits.
 */
function normalizeDigits(str) {
  return String(str ?? "")
    .replace(/[٠-٩]/g, (d) => "0123456789"["٠١٢٣٤٥٦٧٨٩".indexOf(d)])
    .replace(/[۰-۹]/g, (d) => "0123456789"[d.charCodeAt(0) - 0x06f0]);
}

/**
 * Strips formatting artifacts, invisible Unicode marks, and punctuation from codes.
 * Handles: `KKJ654`, [N4-105], #KKJ654, \u200EKKJ654\u200F, "KKJ654".
 */
function extractCleanCode(rawCode) {
  if (!rawCode) return "";
  // Same folding as listings.code_norm (Arabic digits, case).
  return normalizeDigits(String(rawCode))
    .replace(/[\u200B-\u200D\uFEFF\u200E\u200F\u202A-\u202E]/g, "") // Invisible Unicode
    .replace(/^[`'"\[\(#\s_]+|[`'"\]\)#\s_]+$/g, "") // Outer punctuation & brackets
    .trim()
    .toUpperCase();
}

/**
 * Parses user input for explicit property codes with full boundary detection.
 * Supports multi-line forwarded cards, embedded labels, and markdown wrappers.
 */
function parseExplicitUnitCode(text) {
  if (!text || typeof text !== "string" || !text.trim()) {
    return { hasCode: false, code: null };
  }

  // Normalize Eastern Arabic numerals and strip direction overrides
  const clean = normalizeDigits(
    text.replace(/[\u200E\u200F\u202A-\u202E]/g, "")
  ).trim();

  // Pattern 1: Explicit keyword prefix (supports multi-line cards and compound labels like كود الوحدة or الكود الداخلي)
  const prefixRegex =
    /(?:كود(?:\s*(?:الوحدة|الداخلي))?|code|unit(?:\s*[\/\-]\s*(?:ref|code))?|ref)\s*[:\-\s#]*([A-Za-z0-9_\-\.\/]{2,30})/i;
  let match = clean.match(prefixRegex);
  if (match && match[1]) {
    const candidate = extractCleanCode(match[1]);
    if (
      candidate.length >= 2 &&
      !/^(?:REF|UNIT|CODE|كود)$/i.test(candidate) &&
      !/[\u0600-\u06FF]/.test(candidate)
    ) {
      return { hasCode: true, code: candidate };
    }
  }

  // Pattern 2: Explicit Markdown/Wrapper tokens: `CODE`, [CODE], #CODE
  const wrapperRegex = /[`\[#]([A-Za-z0-9_\-\.\/]{2,30})[`\]]?/;
  match = clean.match(wrapperRegex);
  if (match && match[1]) {
    const candidate = extractCleanCode(match[1]);
    if (
      candidate.length >= 2 &&
      /[A-Za-z0-9]/.test(candidate) &&
      !/[\u0600-\u06FF]/.test(candidate)
    ) {
      return { hasCode: true, code: candidate };
    }
  }

  // Pattern 3: Standalone alphanumeric identifier with letters and numbers (e.g. KKJ654, N4-105, HAS-101)
  const standaloneRegex =
    /\b([A-Za-z]+[0-9_\-\.\/][A-Za-z0-9_\-\.\/]*|[0-9]+[A-Za-z_\-\.\/][A-Za-z0-9_\-\.\/]*)\b/;
  match = clean.match(standaloneRegex);
  if (match && match[1]) {
    const candidate = extractCleanCode(match[1]);
    if (candidate.length >= 2 && !/[\u0600-\u06FF]/.test(candidate)) {
      return { hasCode: true, code: candidate };
    }
  }

  return { hasCode: false, code: null };
}

/* ====================================================================== */
/* 2. Deterministic Arabic Normalization (Mirrors PostgreSQL Function)     */
/* ====================================================================== */

function cleanArabicText(inputText) {
  if (!inputText) return "";
  return String(inputText)
    .replace(/[\u064B-\u065F\u0670]/g, "") // Remove Tashkeel
    .replace(/\u0640/g, "") // Remove Tatweel (ـ)
    .replace(/[إأآٱ]/g, "ا") // Normalize Alef
    .replace(/ى/g, "ي") // Normalize Yaa
    .replace(/ة/g, "ه") // Normalize Taa Marbouta
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

function normalizeAr(input) {
  if (!input) return "";
  const withDigits = normalizeDigits(input);
  return cleanArabicText(withDigits)
    .replace(/ؤ/g, "و")
    .replace(/ئ/g, "ي")
    .replace(/[.,،;:!?؟()"/|+*_=<>@#%^&~`]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/* ====================================================================== */
/* 3. Anti-Poaching & Marketing Scrubber                                  */
/* ====================================================================== */

/* ====================================================================== */
/* 4. Amenity & Feature Canonical Mapping & Bilingual Dictionaries        */
/* ====================================================================== */


const COMPOUND_MAP = {
  "هايد بارك": "Hyde Park",
  سوديك: "SODIC",
  فيليت: "Villette",
  بادية: "Badya",
  "بالم هيلز": "Palm Hills",
  ميفيدا: "Mivida",
  "ماونتن فيو": "Mountain View",
  نول: "NOLL",
  مدينتي: "Madinaty",
  الرحاب: "Al Rehab",
  "تاج سيتي": "Taj City",
  سراي: "Sarai",
  الجونة: "El Gouna",
  مراسي: "Marassi",
  "ايست تاون": "Eastown",
  زيد: "Zed",
  "اب تاون كايرو": "Uptown Cairo",
  هايدبارك: "Hyde Park",
  "كايرو فيستيفال": "Cairo Festival City",
  البروج: "Al Burouj"
};

const FINISHING_MAP = {
  "بدون تشطيب": "Core & Shell",
  "على المحارة": "Core & Shell",
  "نصف تشطيب": "Semi-Finished",
  "تشطيب كامل": "Fully Finished",
  "سوبر لوكس": "Super Lux",
  "الترا سوبر لوكس": "Ultra Super Lux",
  "الترا لوكس": "Ultra Lux",
  ديلوكس: "Deluxe",
  مفروش: "Furnished"
};

const ORIENTATION_MAP = {
  بحري: "North Facing",
  "بحري صريح": "Prime North Facing",
  قبلي: "South Facing",
  شرقي: "East Facing",
  غربي: "West Facing",
  "بحري شرقي": "North-East Facing",
  "بحري غريي": "North-West Facing",
  "بحري غربي": "North-West Facing"
};

const PROPERTY_TYPE_MAP = {
  apartment: { ar: "شقة", en: "Apartment" },
  villa: { ar: "فيلا مستقلة", en: "Standalone Villa" },
  townhouse: { ar: "تاون هاوس", en: "Townhouse" },
  duplex: { ar: "دوبلكس", en: "Duplex" },
  penthouse: { ar: "بنتهاوس", en: "Penthouse" },
  chalet: { ar: "شاليه", en: "Chalet" },
  studio: { ar: "استوديو", en: "Studio" },
  office: { ar: "مكتب إداري", en: "Office" },
  commercial: { ar: "محل تجاري", en: "Commercial" },
  land: { ar: "أرض", en: "Land" }
};

/* ====================================================================== */
/* 5. Egyptian Colloquial Price Parsing & Abbreviation                    */
/* ====================================================================== */

function detectCurrency(text) {
  if (!text) return "EGP";
  const s = String(text).toLowerCase();
  if (/(\$|usd|dollar|دولار)/i.test(s)) return "USD";
  if (/(€|eur|euro|يورو)/i.test(s)) return "EUR";
  return "EGP";
}

function normalizePriceInput(str) {
  if (!str) return "";
  let s = normalizeDigits(String(str)).replace(/٫/g, ".").replace(/،/g, ",");

  s = s.replace(
    /(\d+(?:\.\d+)?)\s*(?:مليون|m)\s*(?:و\s*)?(?:نص|نصف)/gi,
    "$1.5 مليون"
  );
  s = s.replace(
    /(\d+(?:\.\d+)?)\s*(?:مليون|m)\s*(?:و\s*)?ربع/gi,
    "$1.25 مليون"
  );
  s = s.replace(
    /(\d+(?:\.\d+)?)\s*(?:مليون|m)\s*(?:و\s*)?(?:تلت|ثلث)/gi,
    "$1.33 مليون"
  );
  s = s.replace(
    /(\d+(?:\.\d+)?)\s*(?:و\s*)?(?:نص|نصف)\s*(?:مليون|m)/gi,
    "$1.5 مليون"
  );
  s = s.replace(/(?:^|\s)(?:نص|نصف)\s*(?:مليون|m)/gi, " 0.5 مليون");
  s = s.replace(/(?:^|\s)ربع\s*(?:مليون|m)/gi, " 0.25 مليون");
  s = s.replace(/(?<![\d.]\s*)مليونين(?=[\s,،]|$)/g, "2 مليون");
  s = s.replace(/(?<![\d.]\s*)مليون(?=[\s,،]|$)/g, "1 مليون");
  s = s.replace(/(?<![\d.]\s*)(?:ألفين|الفين)(?=[\s,،]|$)/g, "2 الف");

  return s.trim();
}

// Wrapper (Parser consolidation, Phase 1): the shared reader answers when it is sure and saw a unit;
// otherwise the old rules answer exactly as before.
function parseMoney(raw, opts = {}) {
  if (raw === null || raw === undefined || raw === "") return null;
  const r = Amount.readAmount(String(raw));
  if (r && r.hadUnit && r.sure) return { value: r.value, currency: r.currency, hadUnit: true };
  return parseMoneyLegacy(raw, opts);
}

function parseMoneyLegacy(raw, { listingType = "sale" } = {}) {
  if (raw === null || raw === undefined || raw === "") return null;
  const currency = detectCurrency(raw);
  const normalized = normalizePriceInput(String(raw));

  const isMillion =
    /(?:^|\s|\d)(?:m|million)(?![a-z])/i.test(normalized) ||
    /مليون|ملايين/.test(normalized);
  const isThousand =
    /(?:^|\s|\d)(?:k|thousand)(?![a-z])/i.test(normalized) ||
    /ألف|الف|الاف|آلاف/.test(normalized);

  const cleaned = normalized
    .replace(/,(\d{1,2})(?!\d)/g, ".$1")
    .replace(/,/g, "");
  const m = cleaned.match(/(\d+(?:\.\d+)?)/);
  if (!m) return null;

  let val = parseFloat(m[1]);
  if (!Number.isFinite(val)) return null;

  const hadUnit = isMillion || isThousand;
  if (isMillion) val = Math.round(val * 1e6);
  else if (isThousand) val = Math.round(val * 1e3);
  else if (val < 100)
    val = Math.round(val * (listingType === "rent" ? 1e3 : 1e6));
  else val = Math.round(val);

  return { value: val, currency, hadUnit };
}

function formatAbbreviatedPrice(
  val,
  currency = "EGP",
  lang = "ar",
  listingType = "sale"
) {
  const n = Number(val);
  if (!Number.isFinite(n) || n <= 0) return "-";

  const isRent = listingType === "rent";

  if (lang === "ar") {
    const curLabel =
      currency === "USD" ? "دولار" : currency === "EUR" ? "يورو" : "ج.م";
    const period = isRent ? " / شهر" : "";

    if (n >= 1_000_000) {
      const millions = parseFloat((n / 1_000_000).toFixed(2));
      return `${millions} مليون ${curLabel}${period}`;
    }
    if (n >= 1_000) {
      const thousands = parseFloat((n / 1_000).toFixed(1));
      return `${thousands} ألف ${curLabel}${period}`;
    }
    return `${n.toLocaleString("en-US")} ${curLabel}${period}`;
  }

  const period = isRent ? " / mo" : "";
  if (n >= 1_000_000) {
    const millions = parseFloat((n / 1_000_000).toFixed(2));
    return `${millions}M ${currency}${period}`;
  }
  if (n >= 1_000) {
    const thousands = parseFloat((n / 1_000).toFixed(1));
    return `${thousands}K ${currency}${period}`;
  }
  return `${n.toLocaleString("en-US")} ${currency}${period}`;
}

function parseEgyptianPrice(rawText, opts = {}) {
  if (rawText && typeof rawText === "string") {
    const r = Amount.readAmount(rawText);
    if (r && r.hadUnit && r.sure) return { priceValue: r.value, currency: r.currency };
  }
  return parseEgyptianPriceLegacy(rawText, opts);
}

function parseEgyptianPriceLegacy(rawText, opts = {}) {
  if (!rawText || typeof rawText !== "string") {
    return {
      priceValue: null,
      currency: opts.listingType === "rent" ? "EGP" : "EGP"
    };
  }

  let text = rawText.trim();

  let currency = "EGP";
  if (/[$]|usd|دولار/i.test(text)) {
    currency = "USD";
  } else if (/[€]|eur|يورو/i.test(text)) {
    currency = "EUR";
  }

  // 1. Handle fractions that appear AFTER "مليون" (e.g. "5 مليون ونص", "4 مليون وربع")
  text = text
    .replace(/(\d+)\s*مليون\s*ونص/g, "$1.5 مليون")
    .replace(/(\d+)\s*مليون\s*وربع/g, "$1.25 مليون")
    .replace(/(\d+)\s*مليون\s*وتلت/g, "$1.333 مليون")
    .replace(
      /(\d+)\s*مليون\s*إلا\s*ربع/g,
      (_, n) => `${parseFloat(n) - 0.25} مليون`
    );

  // 2. Handle fractions that appear BEFORE "مليون" (e.g. "5 ونص مليون", "4 وربع مليون")
  text = text
    .replace(/(\d+)\s*ونص/g, "$1.5")
    .replace(/(\d+)\s*وربع/g, "$1.25")
    .replace(/(\d+)\s*وتلت/g, "$1.333")
    .replace(/(\d+)\s*إلا\s*ربع/g, (_, n) => (parseFloat(n) - 0.25).toString())
    .replace(/مليونين\s*وربع/g, "2.25 مليون")
    .replace(/مليونين\s*ونص/g, "2.5 مليون")
    .replace(/مليونين/g, "2 مليون")
    .replace(/نص\s*مليون/g, "0.5 مليون");

  // 3. Match float followed by unit
  const match = text.match(/([\d\.,]+)\s*(مليون|ألف|الف|k|m)?/i);
  if (!match) {
    return { priceValue: null, currency };
  }

  let num = parseFloat(match[1].replace(/,/g, ""));
  if (isNaN(num)) return { priceValue: null, currency };

  const unit = (match[2] || "").toLowerCase();
  if (unit === "مليون" || unit === "m") {
    num = Math.round(num * 1000000);
  } else if (unit === "ألف" || unit === "الف" || unit === "k") {
    num = Math.round(num * 1000);
  }

  return { priceValue: num, currency };
}

function priceText(listing, lang = "ar") {
  const currency = listing.details?.currency || "EGP";
  if (listing.price_value) {
    let p = formatAbbreviatedPrice(
      listing.price_value,
      currency,
      lang,
      listing.listing_type
    );
    if (listing.listing_type === "rent") {
      const period =
        listing.details?.rent_period === "yearly"
          ? lang === "en"
            ? "/ yr"
            : "/ سنوياً"
          : lang === "en"
          ? "/ mo"
          : "/ شهرياً";
      p += ` ${period}`;
    }
    return p;
  }
  return (
    listing.price_display || (lang === "en" ? "Upon Request" : "عند الطلب")
  );
}

/* ====================================================================== */
/* 6. Standard Header & Deliverable Card Formatting                       */
/* ====================================================================== */

function isVillaTypology(propertyType) {
  const norm = String(propertyType || "")
    .toLowerCase()
    .replace(/[\s_-]/g, "");
  return ["villa", "townhouse", "standalone", "mansion"].includes(
    norm
  );
}

function isStudioTypology(propertyType, bedrooms) {
  const norm = String(propertyType || "")
    .toLowerCase()
    .replace(/[\s_-]/g, "");
  return (
    norm === "studio" || (bedrooms === 0 && !isVillaTypology(propertyType))
  );
}

/** Client copy — delegates to the single template (domain/describe.js). */
function formatClientListingText(listing, broker = {}, lang = "ar") {
  return Describe.clientCopy(listing, broker, { lang });
}

/* ====================================================================== */
/* 7. Search Results Presentation & Exports                               */
/* ====================================================================== */

/* ====================================================================== */
/* 8. Comprehensive Bilingual Help Presentation                          */
/* ====================================================================== */

module.exports = {
  normalizeDigits,
  extractCleanCode,
  parseExplicitUnitCode,
  cleanArabicText,
  normalizeAr,
  detectCurrency,
  normalizePriceInput,
  parseMoney,
  parseMoneyLegacy,
  parseEgyptianPriceLegacy,
  formatAbbreviatedPrice,
  parseEgyptianPrice,
  priceText,
  formatClientListingText,
  isVillaTypology,
  isStudioTypology,
  COMPOUND_MAP,
  FINISHING_MAP,
  ORIENTATION_MAP,
  PROPERTY_TYPE_MAP
};
