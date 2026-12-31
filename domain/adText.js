// domain/adText.js — The text of a unit ad for a platform (docs/plans/ad-studio.md §3). Pure: the caller passes the unit, the
// compound's ad text, the agency, the broker and the price signals. Unit facts come from domain/describe.js (the client-safe
// lines of clientCopy: never the owner, the address, the unit number or notes). A block with no data is dropped; nothing is
// invented or translated.
//
// Two shapes, from what brokers post (samples 2026-11-28):
//   post    — Facebook, Instagram, WhatsApp: short emoji lines; on Facebook the hooks and the compound are hashtags in the first line.
//   listing — Dubizzle and property portals: a title and a plain description (no emoji) in sections, one box per language
//             (the portals keep Arabic and English apart), no phone number (the portal shows its own button).
"use strict";

const Describe = require("./describe");
const Rules = require("./fieldRules");
const Phone = require("./phone");

/** Per platform: defaults the broker can change, and what the platform needs (compound text length, hashtags, photo shape). */
const PLATFORMS = Object.freeze({
  facebook: { format: "post", lang: "ar", logo: true, contact: "me", compound: "line", tags: 3, fit: "original", photos: 10, facts: "short", summary: false, agency: false, inlineTags: true },
  instagram: { format: "post", lang: "both", logo: true, contact: "me", compound: "short", tags: 15, fit: "portrait", photos: 10, facts: "short", summary: false, agency: true },
  whatsapp: { format: "post", lang: "ar", logo: true, contact: "me", compound: "line", tags: 0, fit: "original", photos: 4, facts: "short", summary: false, agency: false },
  // Dubizzle accepts watermarked photos (owner, 2026-11-28); portals usually don't.
  dubizzle: { format: "listing", lang: "ar", logo: true, contact: "none", compound: "long", tags: 0, fit: "landscape", photos: 10, facts: "full", summary: true, agency: true },
  portal: { format: "listing", lang: "both", logo: false, contact: "none", compound: "long", tags: 0, fit: "landscape", photos: 10, facts: "full", summary: true, agency: true }
});
const PLATFORM_KEYS = Object.keys(PLATFORMS);
const LANGS = ["ar", "en", "both"];
const PRICE_MODES = ["show", "request", "down"];
const CONTACTS = ["me", "whatsapp", "agency", "none"];
/** Block order when the agency has not set its own (Ads page). */
const DEFAULT_BLOCKS = ["hook", "intro", "unit", "price", "compound", "summary", "agency", "code", "contact", "outro"];
const TITLE_MAX = 70;

// Lines of Describe.factLines by their first emoji: price and payment go to the price block, the rest is the unit.
const PRICE_MARKS = ["💰", "💵", "🏦", "📆", "💳", "🛠️", "➕"];
const isPriceLine = (s) => PRICE_MARKS.some((m) => s.startsWith(m));
const plain = (s) => String(s).replace(/\p{Extended_Pictographic}️?/gu, "").replace(/\s{2,}/g, " ").trim();

/**
 * Hooks the data supports (never a claim the data does not back): [{ key, ar, en }].
 * signals (from the caller): belowMarket = price per m² under the median of the agency's units in the compound (services/priceInsights),
 * priceDrop = the price was lowered lately (listing_prices).
 */
function hooksFor(l = {}, signals = {}) {
  const out = [];
  const add = (key, ar, en) => out.push({ key, ar, en });
  const sale = l.listing_type !== "rent";
  if (l.is_ready === true && sale) add("ready", "استلام فوري", "Ready to move");
  if (["fully_finished", "super_lux", "ultra_super_lux"].includes(l.finishing)) add("finished", "متشطب", "Finished");
  if (l.furnishing === "furnished") add("furnished", "مفروش", "Furnished");
  if (hasPlan(l)) add("installments", "تقسيط", "Installments");
  if (sale && Rules.paymentCase(l) === "resale_cash" && Number(l.price_value) > 0) add("cash", "كاش", "Cash");
  if (signals.belowMarket) add("below_market", "أقل من متوسط سعر الكمبوند", "Below the compound's average price");
  if (signals.priceDrop) add("price_drop", "نزل سعرها", "Price reduced");
  if (l.market === "resale" && sale) add("resale", "ريسيل", "Resale");
  if (l.market === "primary") add("primary", "من المطور", "From the developer");
  return out;
}

function hasPlan(l) {
  const pcase = Rules.paymentCase(l);
  return pcase === "resale_installments" || (pcase === "primary" && (l.payment_terms?.plans || []).some((p) => Number(p.years) > 0));
}

const hashtag = (s) => {
  const t = String(s || "").replace(/[^\p{L}\p{N}\s_]/gu, " ").trim();
  return t ? `#${t.replace(/\s+/g, "_")}` : null;
};
// English hashtags read as one word: "Ready to move" → #ReadyToMove.
const camelTag = (s) => {
  const t = String(s || "").replace(/[^A-Za-z0-9\s]/g, " ").trim().split(/\s+/).map((w) => w[0].toUpperCase() + w.slice(1)).join("");
  return t ? `#${t}` : null;
};
const tagFor = (s, lang) => (lang === "en" ? camelTag(s) : hashtag(s));
const typeTag = (l, lang) => {
  const type = Describe.typeLabel(l, lang);
  if (lang === "en") return `#${type.replace(/[^A-Za-z0-9]/g, "")}${l.listing_type === "rent" ? "ForRent" : "ForSale"}`;
  return hashtag(`${type} ${l.listing_type === "rent" ? "للإيجار" : "للبيع"}`);
};
const compoundName = (compound, l, lang) => (lang === "en" ? compound?.name_en || l.compound_en : compound?.name_ar || compound?.name_en || l.compound) || null;

/** Price lines for a mode: show = as stored; request = "on request"; down = the paid / down-payment lines only. */
function priceLines(lines, mode, lang) {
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

/** "For viewing and details" — with the payment plan when the unit has one (brokers' own wording). */
const cta = (l, lang) => {
  const plan = hasPlan(l);
  if (lang === "both") return plan ? "للمعاينة والتفاصيل وجدول الأقساط / For showing, details & payment plan" : "للمعاينة والتفاصيل / For showing & details";
  return plan
    ? lang === "en" ? "For showing, details and the payment plan" : "للمعاينة والتفاصيل وجدول الأقساط"
    : lang === "en" ? "For showing and details" : "للمعاينة والتفاصيل";
};

function contactLines(mode, l, { broker = {}, agency = {} }, lang, format, { solo = false } = {}) {
  const en = lang === "en";
  if (mode === "none") {
    if (format !== "listing") return [];
    if (solo) return [en ? "For details and showing, call or WhatsApp me." : "للتفاصيل والمعاينة كلمني أو ابعتلي واتساب."];
    return [en ? "For details and showing, call or WhatsApp us." : "للتفاصيل والمعاينة كلمنا أو ابعتلنا واتساب."];
  }
  if (mode === "whatsapp") {
    const url = Phone.waMeUrl(broker.contact_phone || broker.phone_normalized || broker.phone_number, en ? `About unit ${l.code}` : `استفسار عن الوحدة ${l.code}`);
    if (url) {
      const label = lang === "both" ? "واتساب / WhatsApp" : en ? "on WhatsApp" : "واتساب";
      return [`📲 ${cta(l, lang)} ${label}: ${url}`];
    }
  }
  if (mode === "agency" && agency.phone && Phone.toE164(agency.phone)) {
    return [`📞 ${cta(l, lang)}:`, agency.name && `🤝 ${agency.name}`, `📱 ${Phone.toE164(agency.phone)}`].filter(Boolean);
  }
  const lines = Describe.contactLines(broker, lang === "both" ? "ar" : lang).map((s) => s.replace(/\*/g, ""));
  return lines.length ? [`📞 ${cta(l, lang)}:`, ...lines.slice(1)] : [];
}

/** The listing title: "Apartment 165 m² + garden 40 m² for sale in Mivida – Ready to move", at most 70 characters. */
function titleFor(l, ctx, hooks, lang) {
  const en = lang === "en";
  const d = l.details || {};
  const m = en ? " m²" : "م";
  const area = Number(l.area_value) > 0 ? `${Number(l.area_value)}${m}` : null;
  const extra = Number(d.garden_area) > 0 ? `+ ${en ? "garden" : "جنينة"} ${Number(d.garden_area)}${m}` : Number(d.roof_area) > 0 ? `+ ${en ? "roof" : "روف"} ${Number(d.roof_area)}${m}` : null;
  const name = compoundName(ctx.compound, l, lang);
  const purpose = l.listing_type === "rent" ? (en ? "for rent" : "للإيجار") : en ? "for sale" : "للبيع";
  const base = [Describe.typeLabel(l, lang), area, extra, purpose, name && (en ? `in ${name}` : `في ${name}`)].filter(Boolean).join(" ");
  const withHook = hooks[0] ? `${base} – ${en ? hooks[0].en : hooks[0].ar}` : base;
  if (withHook.length <= TITLE_MAX) return withHook;
  if (base.length <= TITLE_MAX) return base;
  return `${base.slice(0, TITLE_MAX - 1).replace(/\s+\S*$/, "")}…`;
}

/** The blocks of one language: { key: text | null }. */
function blocksFor(l, ctx, opts, lang) {
  const p = PLATFORMS[opts.platform];
  const listing = p.format === "listing";
  const settings = ctx.agency?.settings || {};
  const en = lang === "en";
  const facts = Describe.factLines(l, lang);
  const [headline, ...rest] = facts;
  const unitLines = rest.filter((s) => !isPriceLine(s));
  const hooks = hooksFor(l, ctx.signals).filter((h) => (opts.hooks || []).includes(h.key));
  const summary = Describe.cleanSummary(en ? l.details?.summary_en : l.details?.clean_summary, l);
  const prices = priceLines(rest.filter(isPriceLine), opts.price, lang);
  const contact = contactLines(opts.contact, l, ctx, lang, p.format, { solo: Boolean(ctx.solo) }).join("\n") || null;
  const section = (title, lines) => (lines.length ? [title, ...lines].join("\n") : null);

  if (listing) {
    const bullets = (lines) => lines.flatMap((s) => plain(s).split(" · ")).filter(Boolean).map((s) => `- ${s}`);
    const about = settings[`about_${lang}`] || settings[`bio_${lang}`] || null;
    const aboutTitle = ctx.solo ? (en ? "About me" : "عنّي") : en ? "About us" : "عن الشركة";
    return {
      // The first hook is in the title already.
      hook: hooks.length > 1 ? hooks.slice(1).map((h) => (en ? h.en : h.ar)).join(" · ") : null,
      intro: settings[`intro_${lang}`] || null,
      unit: section(plain(headline), bullets(unitLines)),
      price: section(en ? "Price and payment" : "السعر والدفع", bullets(prices)),
      compound: (() => {
        const c = compoundBlock(ctx.compound, p.compound, lang);
        return c ? section(en ? "About the compound" : "عن الكمبوند", [plain(c)]) : null;
      })(),
      summary: p.summary && summary && (!en || !/[؀-ۿ]/.test(summary)) ? summary : null,
      agency: p.agency && about ? section(aboutTitle, [about]) : null,
      code: `${en ? "Ref" : "كود"}: ${l.code}`,
      contact: contact && opts.contact === "none" ? contact : contact && plain(contact),
      outro: settings[`outro_${lang}`] || null
    };
  }

  // Facebook: hooks and the compound as hashtags in the first line ("📌 للبيع شقة #استلام_فوري في #ميفيدا").
  let first = headline;
  if (p.inlineTags) {
    const name = compoundName(ctx.compound, l, lang);
    const purpose = l.listing_type === "rent" ? (en ? "for rent" : "للإيجار") : en ? "for sale" : "للبيع";
    const tags = hooks.map((h) => tagFor(en ? h.en : h.ar, lang)).filter(Boolean);
    first = en
      ? `📌 ${Describe.typeLabel(l, lang)} ${purpose} ${tags.join(" ")}${name ? ` in ${camelTag(name)}` : ""}`
      : `📌 ${purpose} ${Describe.typeLabel(l, lang)} ${tags.join(" ")}${name ? ` في ${hashtag(name)}` : ""}`;
    first = first.replace(/\s{2,}/g, " ");
  }
  // Short posts: size and rooms, garden or roof, floor and finishing; the price line and the down payment.
  const shortUnit = p.facts === "short" ? unitLines.filter((s) => /^(📐|🌳|🏢)/u.test(s)) : unitLines;
  const shortPrice = p.facts === "short" && opts.price === "show" ? prices.filter((s) => s.startsWith("💰") || s.startsWith("💵")) : prices;
  // The one-line location sits under the first line, as brokers write it; a paragraph keeps its own block.
  const where = p.compound === "line" ? compoundBlock(ctx.compound, "line", lang) : null;
  return {
    hook: !p.inlineTags && hooks.length ? `🔥 ${hooks.map((h) => (en ? h.en : h.ar)).join(" · ")}` : null,
    intro: settings[`intro_${lang}`] || null,
    unit: [first, where, ...shortUnit].filter(Boolean).join("\n"),
    price: shortPrice.join("\n") || null,
    compound: where ? null : compoundBlock(ctx.compound, p.compound, lang),
    summary: p.summary && summary && (!en || !/[؀-ۿ]/.test(summary)) ? `📝 ${summary}` : null,
    // Contact through the agency already names it.
    agency: p.agency && opts.contact !== "agency" && ctx.agency?.name ? [`🤝 ${ctx.agency.name}`, settings[`bio_${lang}`]].filter(Boolean).join(" · ") : null,
    code: `🔖 ${en ? "Code" : "كود"}: ${l.code}`,
    contact,
    outro: settings[`outro_${lang}`] || null
  };
}

const SHARED_FOOTER = ["agency", "code", "contact", "outro"];

function orderOf(ctx) {
  const settings = ctx.agency?.settings || {};
  return Array.isArray(settings.blocks) && settings.blocks.length ? settings.blocks.filter((b) => DEFAULT_BLOCKS.includes(b)) : DEFAULT_BLOCKS;
}

function joinBlocks(blocks, order, listing) {
  // Posts: hook, unit and price read as one paragraph, the code and the contact as another (when next to each other).
  // Listings: one paragraph per section.
  const groupOf = (key) => (listing ? key : ["hook", "unit", "price"].includes(key) ? "facts" : ["code", "contact"].includes(key) ? "reach" : key);
  const paras = [];
  let last = null;
  for (const key of order) {
    if (!blocks[key]) continue;
    const g = groupOf(key);
    if (g === last && g !== key) paras[paras.length - 1] += `\n${blocks[key]}`;
    else paras.push(blocks[key]);
    last = g;
  }
  return paras.join("\n\n");
}

/** One language of the ad: the description text (blocks in the agency's order, blank lines between paragraphs). */
function oneLanguage(l, ctx, opts, lang, { skipKeys = [] } = {}) {
  const listing = PLATFORMS[opts.platform].format === "listing";
  const blocks = blocksFor(l, ctx, opts, lang);
  for (const k of skipKeys) delete blocks[k];
  return joinBlocks(blocks, orderOf(ctx), listing);
}

/** Shared footer for bilingual posts: agency line, unit code, contact details and closing line appear once at the bottom. */
function bilingualFooter(l, ctx, opts) {
  const p = PLATFORMS[opts.platform];
  const settings = ctx.agency?.settings || {};
  const blocks = {
    agency: p.agency && opts.contact !== "agency" && ctx.agency?.name ? [`🤝 ${ctx.agency.name}`, settings.bio_ar || settings.bio_en].filter(Boolean).join(" · ") : null,
    code: `🔖 كود / Code: ${l.code}`,
    contact: contactLines(opts.contact, l, ctx, "both", p.format, { solo: Boolean(ctx.solo) }).join("\n") || null,
    outro: settings.outro_ar || settings.outro_en || null
  };
  return joinBlocks(blocks, orderOf(ctx).filter((k) => SHARED_FOOTER.includes(k)), false);
}

/** Hashtags for the platform and language: compound, unit type + purpose, agency extras; deduped, capped; minus those already in the text. */
function hashtagsFor(l, ctx, platform, lang, inText = "") {
  const cap = PLATFORMS[platform].tags;
  if (!cap) return [];
  const langs = lang === "both" ? ["ar", "en"] : [lang];
  const list = [...(ctx.compound?.text?.hashtags || ctx.compound?.hashtags || []), ...langs.map((x) => typeTag(l, x)), ...(ctx.agency?.settings?.hashtags || [])];
  const seen = new Set((String(inText).match(/#[\p{L}\p{N}_]+/gu) || []).map((t) => t.toLowerCase()));
  // An English-only ad carries no Arabic hashtags.
  const fits = (t) => lang !== "en" || !/[؀-ۿ]/.test(t);
  return list.filter((t) => t && fits(t) && !seen.has(t.toLowerCase()) && seen.add(t.toLowerCase())).slice(0, cap);
}

/** Options with every value checked (unknown values fall back to the platform's defaults). */
function normalizeOptions(input = {}, { solo = false } = {}) {
  const platform = PLATFORM_KEYS.includes(input.platform) ? input.platform : "facebook";
  const p = PLATFORMS[platform];
  const hooks = Array.isArray(input.hooks) ? input.hooks : String(input.hooks || "").split(",");
  // The web form sends a hidden "0" before the checkbox's "1": the last value is the choice.
  const logo = [].concat(input.logo).pop();
  const askedContact = CONTACTS.includes(input.contact) ? input.contact : p.contact;
  const contact = solo && askedContact === "agency" ? "me" : askedContact;
  return {
    platform,
    lang: LANGS.includes(input.lang) ? input.lang : p.lang,
    price: PRICE_MODES.includes(input.price) ? input.price : "show",
    contact,
    logo: logo === undefined || logo === null || logo === "" ? p.logo : logo === true || logo === "1" || logo === "on",
    hooks: hooks.map((h) => String(h).trim()).filter(Boolean).slice(0, 6)
  };
}

/**
 * The ad: { text, parts: [{ lang, title, text }], hashtags, options, format }.
 * Posts: one part (both languages joined by ———, shared bilingual footer once at the bottom, hashtags at the end), title null.
 * Listings: one part per language, each with a title.
 * ctx = { compound: { name_en, name_ar, developer_en, developer_ar, district_en, district_ar, text: { short_ar, …, hashtags } | null } | null,
 *         agency: { name, phone, settings }, broker: { name, contact_phone, … }, signals: { belowMarket, priceDrop }, solo: boolean }.
 */
function buildAd(l, ctx = {}, input = {}) {
  const opts = normalizeOptions(input, { solo: Boolean(ctx.solo) });
  const { format } = PLATFORMS[opts.platform];
  const langs = opts.lang === "both" ? ["ar", "en"] : [opts.lang];
  if (format === "listing") {
    const hooks = hooksFor(l, ctx.signals).filter((h) => opts.hooks.includes(h.key));
    const parts = langs.map((x) => ({ lang: x, title: titleFor(l, ctx, hooks, x), text: oneLanguage(l, ctx, opts, x) }));
    return { text: parts.map((p) => `${p.title}\n\n${p.text}`).join("\n\n———\n\n"), parts, hashtags: [], options: opts, format };
  }
  const body = opts.lang === "both"
    ? [langs.map((x) => oneLanguage(l, ctx, opts, x, { skipKeys: SHARED_FOOTER })).filter(Boolean).join("\n\n———\n\n"), bilingualFooter(l, ctx, opts)].filter(Boolean).join("\n\n")
    : langs.map((x) => oneLanguage(l, ctx, opts, x)).join("\n\n———\n\n");
  const hashtags = hashtagsFor(l, ctx, opts.platform, opts.lang, body);
  const text = [body, hashtags.join(" ")].filter(Boolean).join("\n\n");
  return { text, parts: [{ lang: opts.lang, title: null, text }], hashtags, options: opts, format };
}

/** Values of the unit that must not reach an ad (warnings in ad mode). */
const privateValues = (l = {}) => {
  const d = l.details || {};
  return [d.owner_phone, d.owner_name, d.address, d.unit_no].filter(Boolean);
};

module.exports = { PLATFORMS, PLATFORM_KEYS, LANGS, PRICE_MODES, CONTACTS, DEFAULT_BLOCKS, TITLE_MAX, hooksFor, buildAd, normalizeOptions, privateValues };
