// domain/sheetMixed.js — Reads the facts that sit together in one spreadsheet cell: "2 Bedrooms (1 master) / 3 Bathrooms",
// "land 600 m / built up 244 m", "60k negotiable", "$3000" (pure). Nothing is guessed: a value is returned only when the
// text states it, and a price in another currency is reported, never converted.
"use strict";

const { readRooms } = require("./read/rooms");
const { readArea } = require("./read/area");

const AR = "٠١٢٣٤٥٦٧٨٩";
const digits = (s) => String(s).replace(/[٠-٩]/g, (d) => String(AR.indexOf(d)));
const clean = (v) => digits(v).replace(/[\\|;،]+/g, " / ").replace(/\s+/g, " ").trim();

const NUM = "(\\d{2,5}(?:[.,]\\d+)?)";
const SQM = "(?:m2|m²|sqm|sq\\.?\\s*m|meters?|metres?|m\\b|م2|م\\b|متر)";
const num = (x) => Number(String(x).replace(/,/g, ""));

/** "160m", "land 600 m / built up 244 m", "500m land / 290m bua" → { area_value (built-up or plain), land_area }. */
function areas(raw) {
  const s = clean(raw).toLowerCase();
  const out = {};
  const bua = new RegExp(`(?:bua|bue|built[\\s-]*up(?:\\s*area)?|built|مباني|بناء)\\s*[:=]?\\s*${NUM}`).exec(s) || new RegExp(`${NUM}\\s*${SQM}?\\s*(?:bua|built[\\s-]*up|built|بناء)`).exec(s);
  const land = new RegExp(`(?:land(?:\\s*area)?|plot|ارض|أرض)\\s*[:=]?\\s*${NUM}`).exec(s) || new RegExp(`${NUM}\\s*${SQM}?\\s*(?:land|plot|ارض|أرض)`).exec(s);
  if (bua) out.area_value = num(bua[1]);
  if (land) out.land_area = num(land[1]);
  if (!bua && !land) {
    const plain = new RegExp(`${NUM}\\s*${SQM}`).exec(s);
    if (plain) out.area_value = num(plain[1]);
  }
  // Wider phrasing ("مساحة 150"): the shared reader fills only what the old rules left empty, and only when sure.
  if (out.area_value === undefined && out.land_area === undefined) {
    const r = readArea(raw);
    if (r.sure) {
      const built = r.built ?? r.plain;
      if (built !== null) out.area_value = built;
      if (r.land !== null) out.land_area = r.land;
    }
  }
  return out;
}

const WORD_NUM = { غرفة: 1, غرفه: 1, غرفتين: 2, غرفتان: 2 };

/** Bedrooms and bathrooms from "2 Bedrooms (1 master) / 3 Bathrooms", "3 غرف و 2 حمام", "3br 2bath". */
function rooms(raw) {
  const s = clean(raw).toLowerCase();
  const out = {};
  const BED = "(?:master\\s+)?(?:be\\w{2,6}|beds?|br\\b|bdr?s?\\b|غرف\\w*|اوض\\w*|أوض\\w*|نوم)";
  const BATH = "(?:bath\\w*|bth\\w*|ba\\b|wc\\b|toilets?|حمام\\w*|دورات? مياه|دورة مياه)";
  const bed = new RegExp(`(?:bedrooms?|beds?|br|غرف(?:ة|ه)?|اوض(?:ة|ه)?)\\s*[:=]\\s*(\\d{1,2})`).exec(s) || new RegExp(`(\\d{1,2})\\s*${BED}`).exec(s);
  if (bed) out.bedrooms = Number(bed[1]);
  else {
    const w = /(غرفتين|غرفتان|اوضتين|أوضتين)/.exec(s);
    if (w) out.bedrooms = 2;
  }
  const bath = new RegExp(`(?:bathrooms?|baths?|ba|حمام(?:ات)?)\\s*[:=]\\s*(\\d{1,2})`).exec(s) || new RegExp(`(\\d{1,2})\\s*${BATH}`).exec(s);
  if (bath) out.bathrooms = Number(bath[1]);
  else if (/(حمامين)/.test(s)) out.bathrooms = 2;
  if (out.bedrooms === undefined || out.bathrooms === undefined) {
    const r = readRooms(raw);
    if (r.sure && r.bedroomsMax === null) {
      if (out.bedrooms === undefined && r.bedrooms !== null) out.bedrooms = r.bedrooms;
      if (out.bathrooms === undefined && r.bathrooms !== null) out.bathrooms = r.bathrooms;
    }
  }
  if (out.bedrooms > 20) delete out.bedrooms;
  if (out.bathrooms > 20) delete out.bathrooms;
  return out;
}

const FOREIGN = /(\$|usd|us\s*dollars?|dollars?|دولار|€|eur\b|euros?|يورو|£|gbp\b)/i;
const UNIT = "(k|m|mn|million|millions|thousand|الف|ألف|مليون)";

const scale = (n, u) => {
  const x = (u || "").toLowerCase();
  return /^(m|mn|million|millions|مليون)$/.test(x) ? Math.round(n * 1e6) : /^(k|thousand|الف|ألف)$/.test(x) ? Math.round(n * 1e3) : n;
};

/**
 * A price cell with words around the amount: "65K", "60k negotiable", "25k/2month insurance", "130k negotiable".
 * → { price_value, rest } or { foreign: true } for a price in dollars or euros, or { ambiguous: true } for two amounts.
 */
function priceText(raw) {
  const s = clean(raw);
  if (!s) return null;
  if (FOREIGN.test(s)) return { foreign: true };
  const amounts = [...s.matchAll(new RegExp(`(\\d[\\d,]*(?:\\.\\d+)?)\\s*${UNIT}?(?![\\w])`, "gi"))].map((m) => ({ n: num(m[1]), u: m[2], at: m.index, len: m[0].length }));
  if (!amounts.length) return null;
  const first = amounts[0];
  const value = scale(first.n, first.u);
  // "25k/2month insurance": a bare small number after the amount is a duration, not a second price.
  const prices = amounts.filter((a) => scale(a.n, a.u) >= 1000);
  if (prices.length > 1) return { ambiguous: true };
  if (!(value >= 100)) return null;
  const head = s.slice(0, first.at).trim();
  if (head && !/^(price|السعر|سعر|rent|ايجار|الايجار)\s*[:=]?$/i.test(head)) return null; // the amount is not the cell's lead
  return { price_value: value, rest: s.slice(first.at + first.len).replace(/^[\s/\-–:,.]+/, "").trim() || null };
}

/** Price stated inside a longer text: "price 40k", "السعر 40 ألف". */
function priceIn(raw) {
  const m = new RegExp(`(?:price|السعر|سعر|rent|ايجار)\\s*[:=]?\\s*(\\d[\\d,]*(?:\\.\\d+)?)\\s*${UNIT}?`, "i").exec(clean(raw));
  if (!m) return null;
  const v = scale(num(m[1]), m[2]);
  return v >= 100 ? v : null;
}

/** Every fact a free text states: rooms, areas, a price. */
function readText(raw) {
  if (raw === null || raw === undefined || String(raw).trim() === "") return {};
  const out = { ...rooms(raw), ...areas(raw) };
  const p = priceIn(raw);
  if (p) out.price_value = p;
  return out;
}

const DAILY = /(\bday\b|daily|يومي|يوم)/i;
const SHORT = /(short|قصير)/i;
const LONG = /(\blong|\byear|annual|سنوي|طويل)/i;
const MONTH = /(month|monthly|شهري)/i;

/** The first amount in a text ("long 90k", "6000k short", "105,000 long"); null when none. */
function amountOf(part) {
  for (const m of clean(part).matchAll(new RegExp(`(\\d[\\d,]*(?:\\.\\d+)?)\\s*${UNIT}?(?![\\w])`, "gi"))) {
    const v = scale(num(m[1]), m[2]);
    if (v >= 100) return v;
  }
  return null;
}

/**
 * Chooses one price from a cell that lists several ("long 90k / short 100k / day 6k"). A daily price is never chosen.
 * rule "long": the price marked long-term or yearly, else the monthly one; rule "first": the first non-daily price.
 */
function pickPrice(raw, rule) {
  const parts = clean(raw).split(/\s*(?:\/|;|\+|\s-\s|\band\b)\s*/i).map((x) => x.trim()).filter(Boolean);
  const cands = parts.map((part) => ({ part, v: amountOf(part) })).filter((c) => c.v && !DAILY.test(c.part));
  if (rule === "first") return cands[0]?.v ?? null;
  // The monthly price first, else the long-term one. The other prices stay in the description (see services/imports.js).
  // "long_or_next" (the batch button) also takes the next non-daily price when no price is labelled long-term or monthly.
  if (rule === "long" || rule === "long_or_next") {
    const labelled = cands.find((c) => MONTH.test(c.part)) || cands.find((c) => LONG.test(c.part) && !SHORT.test(c.part));
    return (labelled || (rule === "long_or_next" ? cands[0] : undefined))?.v ?? null;
  }
  return null;
}

/** A price stated in dollars alone ("2000$", "$3000", "1500 USD") → the amount; null for anything with other numbers. */
function dollars(raw) {
  const m = /^\s*(?:\$\s*)?(\d[\d,]*(?:\.\d+)?)\s*(k)?\s*(?:\$|usd|dollars?|دولار)?\s*$/i.exec(clean(raw));
  if (!m || !/(\$|usd|us\s*dollars?|dollars?|دولار)/i.test(clean(raw))) return null;
  const v = num(m[1]) * (m[2] ? 1000 : 1);
  return v > 0 ? v : null;
}

/** A price stated in euros alone ("2000€", "€3000", "1500 EUR") → the amount; null for anything with other numbers. */
function euros(raw) {
  const m = /^\s*(?:€\s*)?(\d[\d,]*(?:\.\d+)?)\s*(k)?\s*(?:€|eur|euros?|يورو)?\s*$/i.exec(clean(raw));
  if (!m || !/(€|\beur\b|euros?|يورو)/i.test(clean(raw))) return null;
  const v = num(m[1]) * (m[2] ? 1000 : 1);
  return v > 0 ? v : null;
}

/**
 * The price a price cell means, by the owner's rules: a cell with several prices takes the long-term or monthly one
 * (else the first, never a daily one); a dollar or euro amount stays in its currency; a cell with USD/EUR and EGP takes the EGP.
 * → { value, usd, eur } where value is the raw cell when nothing is read (the caller then reports it).
 */
function cellPrice(raw) {
  const text = String(raw ?? "").trim();
  if (!text) return { value: raw, usd: false, eur: false };
  const usd = dollars(text);
  if (usd !== null) return { value: usd, usd: true, eur: false };
  const eur = euros(text);
  if (eur !== null) return { value: eur, usd: false, eur: true };
  if (!FOREIGN.test(text)) {
    if (priceText(text)?.ambiguous !== true) return { value: raw, usd: false, eur: false };
    const v = pickPrice(text, "long") ?? pickPrice(text, "first");
    return { value: v ?? raw, usd: false, eur: false };
  }
  // The EGP prices only: a part written in dollars or euros is never read as pounds ("short 130$ / long 2700$" is dollars).
  const parts = clean(text).split(/\s*(?:\/|;|\+)\s*/);
  const egpParts = parts.filter((p) => !FOREIGN.test(p));
  const egp = egpParts.length ? pickPrice(egpParts.join(" / "), "long") : null;
  if (egp) return { value: egp, usd: false, eur: false };
  const dollarParts = parts.filter((p) => /(\$|usd|us\s*dollars?|dollars?|دولار)/i.test(p));
  const pickUsd = dollarParts.length ? pickPrice(dollarParts.join(" / "), "long") ?? pickPrice(dollarParts.join(" / "), "first") : null;
  if (pickUsd) return { value: pickUsd, usd: true, eur: false };
  const euroParts = parts.filter((p) => /(€|\beur\b|euros?|يورو)/i.test(p));
  const pickEur = euroParts.length ? pickPrice(euroParts.join(" / "), "long") ?? pickPrice(euroParts.join(" / "), "first") : null;
  if (pickEur) return { value: pickEur, usd: false, eur: true };
  const seg = parts.find((p) => FOREIGN.test(p));
  const d = seg ? dollars(seg) : null;
  if (d !== null) return { value: d, usd: true, eur: false };
  const e = seg ? euros(seg) : null;
  return e !== null ? { value: e, usd: false, eur: true } : { value: raw, usd: false, eur: false };
}

/** A figure as written: "3,000,000", "1.200.000", "7.326,000", "1,338,355.2", "7,200,00" → the digits. */
function figure(raw) {
  const x = String(raw).trim().replace(/\.(?=\d{3}(?!\d))/g, "").replace(/,/g, "");
  if (!/^\d+(\.\d{1,2})?$/.test(x)) return null;
  return Number(x);
}

/** An amount with its unit: "6 M" is 6,000,000, "193,224 k" stays 193,224; a bare figure under 1,000 is held. */
function amountWithUnit(raw, unit) {
  const n = figure(raw);
  if (n === null || n <= 0) return null;
  const u = String(unit || "").toLowerCase();
  if (n < 1000 && u === "m") return n * 1e6;
  if (n < 1000 && u === "k") return n * 1e3;
  return n >= 1000 ? n : null;
}

/**
 * A resale price cell that states an installment plan: "total 3,000,000 / down payment 2,485,000 / installments 515,000
 * till Feb 2026". → { price_value, down_payment_value, remaining_amount } or null when the figures are not all read.
 * The whole text is kept by the caller (it goes into the description with the dates and months).
 */
function installmentOf(raw) {
  const s = clean(raw).toLowerCase();
  const num = "([\\d][\\d.,]*)\\s*(m|k)?(?![\\w])";
  const total = new RegExp(`total(?:\\s*price)?\\s*[:=]?\\s*${num}`).exec(s);
  const dp = new RegExp(`(?:down\\s*payment|downpayment|d\\.?\\s*p\\.?)\\s*[:=]?\\s*${num}`).exec(s);
  const inst = new RegExp(`(?:installments?|remain\\w*)\\s*[:=]?\\s*${num}`).exec(s) || new RegExp(`${num}\\s*installments?`).exec(s);
  if (!dp || !inst) return null;
  const down = amountWithUnit(dp[1], dp[2]);
  const remaining = amountWithUnit(inst[1], inst[2]);
  if (!down || !remaining) return null;
  const stated = total ? amountWithUnit(total[1], total[2]) : null;
  if (total && stated === null) return null; // a total that cannot be read is held, not worked out
  return { price_value: stated ?? down + remaining, down_payment_value: down, remaining_amount: remaining };
}

/**
 * An area cell that also gives the garden, in English or Arabic, in any of these forms:
 *   "135/30", "135/30 garden", "135 garden 30", "garden 30 / 135", "135 م جنينة 30 م", "جنينه 30 و 135"
 * The number before the garden word (or the first of a slash pair) is the area, the other is the garden. → { area, garden } | null
 * A single number with a garden word ("garden 80") is not split: it is left to the other area rules.
 */
const GARDEN_WORD = "garden|jardin|جاردن|جاردنز|جنينه|جنينة|جنينات|حديقه|حديقة";
const UNIT_WORD = "(?:sqm|sq\\.?\\s*m|m2|m²|م²|م2|متر(?:\\s*مربع)?|م|m)?";
const N = "(\\d+(?:\\.\\d+)?)";
const SEP = "(?:\\s*(?:/|\\+|&|,|-|و|and)\\s*)?";
const GARDEN_AFTER = new RegExp(`^\\s*${N}\\s*${UNIT_WORD}\\s*${SEP}\\s*(?:${GARDEN_WORD})\\s*[:=]?\\s*${N}\\s*${UNIT_WORD}\\s*$`, "i"); // 135 garden 30
const GARDEN_FIRST = new RegExp(`^\\s*(?:${GARDEN_WORD})\\s*[:=]?\\s*${N}\\s*${UNIT_WORD}\\s*(?:/|\\+|&|,|-|و|and)\\s*${N}\\s*${UNIT_WORD}\\s*$`, "i"); // garden 30 / 135 (a separator is needed)
const SLASH_PAIR = new RegExp(`^\\s*${N}\\s*${UNIT_WORD}\\s*[/+]\\s*${N}\\s*${UNIT_WORD}\\s*(${GARDEN_WORD})?\\s*$`, "i"); // 135/30 (garden)

function gardenSplit(raw) {
  const s = String(raw ?? "").replace(/[٠-٩]/g, (d) => String("٠١٢٣٤٥٦٧٨٩".indexOf(d))).replace(/\s+/g, " ").trim();
  if (!s) return null;
  let m = GARDEN_AFTER.exec(s);
  if (m) return { area: Number(m[1]), garden: Number(m[2]) };
  m = GARDEN_FIRST.exec(s);
  if (m) return { area: Number(m[2]), garden: Number(m[1]) };
  m = SLASH_PAIR.exec(s);
  // Without the garden word a slash pair is only a garden when the second figure is the smaller one ("120/130" is a size range).
  if (m && (m[3] || Number(m[2]) < Number(m[1]))) return { area: Number(m[1]), garden: Number(m[2]) };
  return null;
}

module.exports = { areas, rooms, priceText, priceIn, pickPrice, dollars, euros, readText, FOREIGN, cellPrice, installmentOf, gardenSplit };
