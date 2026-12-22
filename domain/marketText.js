// domain/marketText.js — Shared strict Resale/Primary market reader for router and search parser (pure).
// Primary requires an explicit Primary word (primary, برايمري, من المطور, off plan). Weak/soft words never pick Primary.
"use strict";

function normalizeMarketText(raw) {
  return String(raw || "")
    .trim()
    .toLowerCase()
    .normalize("NFKC")
    .replace(/[أإآٱ]/g, "ا")
    .replace(/ى/g, "ي")
    .replace(/ة/g, "ه")
    .replace(/[\u0640\u064b-\u065f]/g, "")
    .replace(/\s+/g, " ");
}

const PRIMARY_RE = /\b(?:primary|off[- ]?plan)\b|برايمري|من المطور|اوف بلان/;
const RESALE_RE = /\b(?:resale|re[- ]sale|secondary|second[- ]hand)\b|ريسيل|ري سيل|اعاده (?:ال)?بيع|سكند هاند|من (?:ال)?مالك|تكمله (?:ال)?اقساط/;
const EXCLUDE_PRIMARY_RE = /(?:^|\s)(?:no|not|exclude|without)\s+(?:primary|developers?|projects?)\b|مفيش\s+برايمري|بدون\s+برايمري|مش\s+برايمري|غير\s+برايمري/;
const EXCLUDE_RESALE_RE = /(?:^|\s)(?:no|not|exclude|without)\s+resale\b|مفيش\s+ريسيل|بدون\s+ريسيل|مش\s+ريسيل|غير\s+ريسيل/;
const MARKET_WORDS_RE = / (?:ريسيل|ري سيل|resale|re[- ]sale|secondary|second[- ]hand|اعاده (?:ال)?بيع|سكند هاند|من (?:ال)?مالك|برايمري|primary|من المطور|off[- ]?plan|اوف بلان) /g;

function parseMarketSignals(raw) {
  const q = normalizeMarketText(raw);
  const exclusions = [];
  if (EXCLUDE_PRIMARY_RE.test(q)) exclusions.push("primary");
  if (EXCLUDE_RESALE_RE.test(q)) exclusions.push("resale");
  const strippedExcl = q
    .replace(/(?:^|\s)(?:no|not|exclude|without)\s+(?:primary|developers?|projects?|resale)\b/g, " ")
    .replace(/(?:مفيش|بدون|مش|غير)\s+(?:برايمري|ريسيل)/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  const hasResale = RESALE_RE.test(strippedExcl);
  const hasPrimary = PRIMARY_RE.test(strippedExcl);
  let market = null;
  if (exclusions.includes("primary") || (hasResale && !hasPrimary)) market = "resale";
  else if (exclusions.includes("resale") || (hasPrimary && !hasResale)) market = "primary";
  return { market, exclusions, hasResale, hasPrimary, hasBothExplicit: hasResale && hasPrimary };
}

function stripMarketWords(hay) {
  return String(hay || "").replace(MARKET_WORDS_RE, " ");
}

module.exports = { PRIMARY_RE, RESALE_RE, parseMarketSignals, stripMarketWords };
