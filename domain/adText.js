// domain/adText.js — The text of a unit ad for a platform (docs/plans/ad-studio.md §3). Pure: the caller passes the unit, the
// compound's ad text, the agency and the broker. Unit facts come from domain/describe.js (the client-safe lines of clientCopy:
// never the owner, the address, the unit number or notes). A block with no data is dropped; nothing is invented or translated.
"use strict";

const Describe = require("./describe");
const Rules = require("./fieldRules");
const Phone = require("./phone");

/** Per platform: defaults the broker can change, and what the platform needs (compound text length, hashtags, photo shape). */
const PLATFORMS = Object.freeze({
  facebook: { lang: "ar", logo: true, contact: "me", compound: "short", tags: 3, fit: "original", photos: 10, facts: "full", summary: true, agency: true },
  instagram: { lang: "both", logo: true, contact: "me", compound: "line", tags: 15, fit: "portrait", photos: 10, facts: "short", summary: false, agency: true },
  whatsapp: { lang: "ar", logo: true, contact: "me", compound: "line", tags: 0, fit: "original", photos: 4, facts: "short", summary: false, agency: false },
  dubizzle: { lang: "ar", logo: false, contact: "none", compound: "long", tags: 0, fit: "landscape", photos: 10, facts: "full", summary: true, agency: false },
  portal: { lang: "both", logo: false, contact: "none", compound: "long", tags: 0, fit: "landscape", photos: 10, facts: "full", summary: true, agency: false }
});
const PLATFORM_KEYS = Object.keys(PLATFORMS);
const LANGS = ["ar", "en", "both"];
const PRICE_MODES = ["show", "request", "down"];
const CONTACTS = ["me", "agency", "none"];
/** Block order when the agency has not set its own (Ads page, phase 3). */
const DEFAULT_BLOCKS = ["hook", "intro", "unit", "price", "compound", "summary", "agency", "contact", "outro"];

// Lines of Describe.factLines by their first emoji: price and payment go to the price block, the rest is the unit.
const PRICE_MARKS = ["💰", "💵", "🏦", "📆", "💳", "🛠️", "➕"];
const isPriceLine = (s) => PRICE_MARKS.some((m) => s.startsWith(m));

/** Hooks the unit's data supports (never a claim the data does not back): [{ key, ar, en }]. */
function hooksFor(l = {}) {
  const out = [];
  const add = (key, ar, en) => out.push({ key, ar, en });
  if (l.is_ready === true && l.listing_type !== "rent") add("ready", "استلام فوري", "Ready to move");
  if (["fully_finished", "super_lux", "ultra_super_lux"].includes(l.finishing)) add("finished", "متشطب", "Finished");
  if (l.furnishing === "furnished") add("furnished", "مفروش", "Furnished");
  const pcase = Rules.paymentCase(l);
  if (pcase === "resale_installments" || (pcase === "primary" && (l.payment_terms?.plans || []).some((p) => Number(p.years) > 0))) add("installments", "تقسيط", "Installments");
  if (l.market === "resale" && l.listing_type !== "rent") add("resale", "ريسيل", "Resale");
  if (l.market === "primary") add("primary", "من المطور", "From the developer");
  return out;
}

const hashtag = (s) => {
  const t = String(s || "").replace(/[^\p{L}\p{N}\s_]/gu, " ").trim();
  return t ? `#${t.replace(/\s+/g, "_")}` : null;
};
const typeTag = (l, lang) => {
  const type = Describe.typeLabel(l, lang);
  if (lang === "en") return `#${type.replace(/[^A-Za-z0-9]/g, "")}${l.listing_type === "rent" ? "ForRent" : "ForSale"}`;
  return hashtag(`${type} ${l.listing_type === "rent" ? "للإيجار" : "للبيع"}`);
};

/** Price lines for a mode: show = as stored; request = "on request"; down = the paid / down-payment lines only. */
function priceBlock(lines, mode, lang) {
  const onRequest = lang === "en" ? "💰 Price on request" : "💰 السعر عند التواصل";
  if (mode === "request") return [onRequest];
  if (mode === "down") {
    const kept = lines.filter((s) => s.startsWith("💵") || s.startsWith("💳"));
    return kept.length ? kept : [onRequest];
  }
  return lines;
}

/** The compound part in one language: one-liner, short or long text; null when there is nothing in that language. */
function compoundBlock(compound, size, lang) {
  if (!compound) return null;
  const en = lang === "en";
  const name = en ? compound.name_en : compound.name_ar || compound.name_en;
  const dev = en ? compound.developer_en : compound.developer_ar || null;
  const district = en ? compound.district_en : compound.district_ar;
  const line = name ? `📍 ${[en ? [name, dev && `by ${dev}`].filter(Boolean).join(" ") : [name, dev && `من ${dev}`].filter(Boolean).join(" "), district].filter(Boolean).join(" · ")}` : null;
  if (size === "line") return line;
  const t = compound.text || {};
  // Free text is never translated: a missing language falls back to the short text, then to the one-liner.
  const body = size === "long" ? t[`long_${lang}`] || t[`short_${lang}`] : t[`short_${lang}`];
  return body || line;
}

function contactBlock(mode, { broker = {}, agency = {} }, lang) {
  if (mode === "none") return [];
  if (mode === "agency") {
    const phone = agency.phone ? Phone.toE164(agency.phone) : null;
    if (!phone) return Describe.contactLines(broker, lang).map((s) => s.replace(/\*/g, ""));
    return [lang === "en" ? "📞 For viewings and details:" : "📞 للمعاينة والاستفسار:", agency.name && `🤝 ${agency.name}`, `📱 ${phone}`].filter(Boolean);
  }
  return Describe.contactLines(broker, lang).map((s) => s.replace(/\*/g, ""));
}

/** One language of the ad: an array of paragraphs (blank lines between them). */
function oneLanguage(l, ctx, opts, lang) {
  const p = PLATFORMS[opts.platform];
  const settings = ctx.agency?.settings || {};
  const en = lang === "en";
  const facts = Describe.factLines(l, lang);
  const [headline, ...rest] = facts;
  const unitLines = rest.filter((s) => !isPriceLine(s));
  const shortUnit = p.facts === "short" ? unitLines.filter((s) => s.startsWith("📐")) : unitLines;
  const hooks = hooksFor(l).filter((h) => (opts.hooks || []).includes(h.key));
  const summary = Describe.cleanSummary(en ? l.details?.summary_en : l.details?.clean_summary);
  const blocks = {
    hook: hooks.length ? `🔥 ${hooks.map((h) => (en ? h.en : h.ar)).join(" · ")}` : null,
    intro: settings[`intro_${lang}`] || null,
    unit: [headline, ...shortUnit].join("\n"),
    price: priceBlock(rest.filter(isPriceLine), opts.price, lang).join("\n") || null,
    compound: compoundBlock(ctx.compound, p.compound, lang),
    summary: p.summary && summary && (!en || !/[؀-ۿ]/.test(summary)) ? `📝 ${summary}` : null,
    // Contact through the agency already names it.
    agency: p.agency && opts.contact !== "agency" && ctx.agency?.name ? [`🤝 ${ctx.agency.name}`, settings[`bio_${lang}`]].filter(Boolean).join(" · ") : null,
    contact: contactBlock(opts.contact, ctx, lang).join("\n") || null,
    outro: settings[`outro_${lang}`] || null
  };
  const order = Array.isArray(settings.blocks) && settings.blocks.length ? settings.blocks.filter((b) => DEFAULT_BLOCKS.includes(b)) : DEFAULT_BLOCKS;
  // The agency line and the contact stay together; hook, unit and price read as one paragraph.
  const paras = [];
  let current = [];
  for (const key of order) {
    if (!blocks[key]) continue;
    if (["hook", "unit", "price"].includes(key)) current.push(blocks[key]);
    else {
      if (current.length) paras.push(current.join("\n"));
      current = [];
      paras.push(blocks[key]);
    }
  }
  if (current.length) paras.push(current.join("\n"));
  return paras;
}

/** Hashtags for the platform and language: compound, unit type + purpose, agency extras; deduped, capped. */
function hashtagsFor(l, ctx, platform, lang) {
  const cap = PLATFORMS[platform].tags;
  if (!cap) return [];
  const langs = lang === "both" ? ["ar", "en"] : [lang];
  const list = [...(ctx.compound?.text?.hashtags || ctx.compound?.hashtags || []), ...langs.map((x) => typeTag(l, x)), ...(ctx.agency?.settings?.hashtags || [])];
  const seen = new Set();
  return list.filter((t) => t && !seen.has(t.toLowerCase()) && seen.add(t.toLowerCase())).slice(0, cap);
}

/** Options with every value checked (unknown values fall back to the platform's defaults). */
function normalizeOptions(input = {}) {
  const platform = PLATFORM_KEYS.includes(input.platform) ? input.platform : "facebook";
  const p = PLATFORMS[platform];
  const hooks = Array.isArray(input.hooks) ? input.hooks : String(input.hooks || "").split(",");
  return {
    platform,
    lang: LANGS.includes(input.lang) ? input.lang : p.lang,
    price: PRICE_MODES.includes(input.price) ? input.price : "show",
    contact: CONTACTS.includes(input.contact) ? input.contact : p.contact,
    logo: input.logo === undefined || input.logo === null || input.logo === "" ? p.logo : input.logo === true || input.logo === "1" || input.logo === "on",
    hooks: hooks.map((h) => String(h).trim()).filter(Boolean).slice(0, 6)
  };
}

/**
 * The ad: { text, hashtags, options }. ctx = { compound: { name_en, name_ar, developer_en, developer_ar, district_en, district_ar,
 * text: { short_ar, …, hashtags } | null } | null, agency: { name, phone, settings }, broker: { name, contact_phone, … } }.
 */
function buildAd(l, ctx = {}, input = {}) {
  const opts = normalizeOptions(input);
  const langs = opts.lang === "both" ? ["ar", "en"] : [opts.lang];
  const parts = langs.map((x) => oneLanguage(l, ctx, opts, x).join("\n\n"));
  const hashtags = hashtagsFor(l, ctx, opts.platform, opts.lang);
  const text = [parts.join("\n\n———\n\n"), hashtags.join(" ")].filter(Boolean).join("\n\n");
  return { text, hashtags, options: opts };
}

/** Values of the unit that must not reach an ad (warnings in ad mode). */
const privateValues = (l = {}) => {
  const d = l.details || {};
  return [d.owner_phone, d.owner_name, d.address, d.unit_no].filter(Boolean);
};

module.exports = { PLATFORMS, PLATFORM_KEYS, LANGS, PRICE_MODES, CONTACTS, DEFAULT_BLOCKS, hooksFor, buildAd, normalizeOptions, privateValues };
