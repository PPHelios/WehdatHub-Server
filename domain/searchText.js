// domain/searchText.js — The one search normalizer (JS twin of SQL normalize_search, migration 004)
// Both sides must agree byte for byte; tests/router/search.test.js ("JS and SQL normalizers agree") checks them against each other.
"use strict";

/**
 * lower → Eastern/Persian digits to 0-9 → أإآٱ→ا, ى→ي, ة→ه, ؤ→و, ئ→ي → drop tashkeel and tatweel
 * → anything but a-z, 0-9, Arabic letters or "-" becomes a space → collapse spaces.
 */
function normalizeSearch(text) {
  return String(text ?? "")
    .toLowerCase()
    .replace(/[٠-٩]/g, (d) => String("٠١٢٣٤٥٦٧٨٩".indexOf(d)))
    .replace(/[۰-۹]/g, (d) => String("۰۱۲۳۴۵۶۷۸۹".indexOf(d)))
    .replace(/[أإآٱ]/g, "ا")
    .replace(/ى/g, "ي")
    .replace(/ة/g, "ه")
    .replace(/ؤ/g, "و")
    .replace(/ئ/g, "ي")
    .replace(/[ً-ٰٟـ]/g, "")
    .replace(/[^0-9a-zء-ي٠-٩ٱ-ۓ-]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Letters typed from a Persian or Urdu keyboard (and ڤ, which brokers use for "v") folded to the Arabic letters the unit
 * text uses: ڤ→ف, پ→ب, چ→ج, گ→ج, ک→ك, ی→ي, ھ ہ ۀ→ه. Applied to what a broker types or says before it is read; the stored
 * text never holds these letters, so the SQL twin below does not need it.
 */
function foldLetters(text) {
  return String(text ?? "").replace(/[ڤپچگکیھہۀ]/g, (c) => ({ "ڤ": "ف", "پ": "ب", "چ": "ج", "گ": "ج", "ک": "ك", "ی": "ي", "ھ": "ه", "ہ": "ه", "ۀ": "ه" })[c]);
}

/** The words of a typed search as LIKE patterns ("%word%"); spaces and dashes split words. Use with `expr LIKE ALL($n::text[])`. */
function wordPatterns(text) {
  return normalizeSearch(text).split(/[\s-]+/).filter(Boolean).slice(0, 8).map((w) => `%${w}%`);
}

/** Patterns for codes and compounds: only spaces split, so "MP-CARDS-A" stays one code and never becomes the loose letter "a". */
function codeWordPatterns(text) {
  return normalizeSearch(text).split(" ").map((w) => w.replace(/-/g, "")).filter(Boolean).slice(0, 8).map((w) => `%${w}%`);
}

/** A code or compound name with spaces and dashes removed: "HP 301", "hp-301" and "HP301" are one. */
const codeKey = (text) => normalizeSearch(text).replace(/[\s-]+/g, "");
const codeKeySql = (expr) => `replace(replace(normalize_search(${expr}), ' ', ''), '-', '')`;

/** Name folding on top of normalizeSearch: "عبد الرحمن" = "عبدالرحمن", "Abd El Rahman" = "Abdelrahman". foldNameSql is its SQL twin. */
const foldName = (text) => normalizeSearch(text).replace(/عبد +ال/g, "عبدال").replace(/\babd[ -]+(el|al|ul)[ -]*/g, "abdel");
const foldNameSql = (expr) => `regexp_replace(regexp_replace(normalize_search(${expr}), 'عبد +ال', 'عبدال', 'g'), '\\mabd[ -]+(el|al|ul)[ -]*', 'abdel', 'g')`;

// SQL twin (kept here so the migration and the tests use the same text).
const NORMALIZE_SEARCH_SQL = `
CREATE OR REPLACE FUNCTION public.normalize_search(t text)
 RETURNS text
 LANGUAGE sql
 IMMUTABLE PARALLEL SAFE
AS $function$
  SELECT btrim(regexp_replace(
    regexp_replace(
      translate(lower(coalesce(t, '')),
                'أإآٱىةؤئ٠١٢٣٤٥٦٧٨٩۰۱۲۳۴۵۶۷۸۹',
                'اااايهوي01234567890123456789'),
      '[\\u064B-\\u065F\\u0670\\u0640]', '', 'g'),
    '[^0-9a-z\\u0621-\\u064A\\u0660-\\u0669\\u0671-\\u06D3-]+', ' ', 'g'))
$function$;`;

module.exports = { wordPatterns, codeWordPatterns, codeKey, codeKeySql, foldName, foldNameSql, normalizeSearch, foldLetters, NORMALIZE_SEARCH_SQL };
