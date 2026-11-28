// Cleans the v8 master seed export into the compound ad library file the Ads feature loads.
// node clean-compound-ads.js <seed.json> <out.json>
"use strict";
const fs = require("fs");
const [, , SRC, OUT] = process.argv;
const seed = JSON.parse(fs.readFileSync(SRC, "utf8"));

// Hand edits: "ready to move" is about the unit (the unit page has it); bold claims softened. Each must hit, or we fail loudly.
const EDITS = {
  "al-maqsad": [["short_desc_en", "is a ready-to-move integrated community", "is an integrated community"]],
  "gardenia-city": [
    ["short_desc_en", "is a ready-to-move integrated community", "is an integrated community"],
    ["long_desc_en", "offers ready-to-move finished apartments", "offers finished apartments"],
    ["short_desc_ar", "شققاً وفيلات جاهزة للسكن", "شققاً وفيلات"],
    ["long_desc_ar", "كاملة التشطيب وجاهزة للسكن", "كاملة التشطيب"],
  ],
  tiba: [
    ["short_desc_en", "is a ready-to-move gated", "is a gated"],
    ["long_desc_en", "is an established, ready-to-move gated", "is an established gated"],
    ["short_desc_ar", "مجتمع سكني جاهز للسكن مخصص", "مجتمع سكني مخصص"],
    ["long_desc_ar", "مجتمع سكني جاهز للسكن مخصص", "مجتمع سكني مخصص"],
  ],
  "capital-gardens": [["long_desc_ar", "شققاً ودوبلكس جاهزة للسكن", "شققاً ودوبلكس"]],
  "beta-gardens": [["long_desc_ar", "كمبوند مكتمل وجاهز للسكن", "كمبوند مكتمل"]],
  badya: [
    ["long_desc_en", "Planned as West Cairo's first sustainable smart city", "Planned as a sustainable smart city"],
    ["long_desc_ar", "أول مدينة ذكية مستدامة في غرب القاهرة", "مدينة ذكية مستدامة"],
  ],
  "hyde-park": [
    ["short_desc_en", "Egypt's largest 141-acre central park", "a 141-acre central park"],
    ["short_desc_ar", "أكبر حديقة مركزية", "حديقة مركزية"],
    ["long_desc_ar", "أكبر بارك مركزي", "بارك مركزي"],
  ],
  "il-monte-galala": [
    ["short_desc_en", "the world's first mountain-top Crystal Lagoons", "mountain-top Crystal Lagoons"],
    ["short_desc_ar", "أول كريستال لاجونز جبلية في العالم", "كريستال لاجونز جبلية"],
    ["long_desc_ar", "أول كريستال لاجونز جبلية", "كريستال لاجونز جبلية"],
  ],
  sarai: [
    ["short_desc_en", "Egypt's largest swimmable lagoons", "swimmable lagoons"],
    ["short_desc_ar", "أكبر كريستال لاجونز", "كريستال لاجونز"],
    ["long_desc_ar", "أكبر كريستال لاجونز", "كريستال لاجونز"],
  ],
  "allegria-compound": [["long_desc_en", "is a premier villa-only community", "is a villa-only community"]],
};

const UNKNOWN_DEV = /^(private( developer)?|null)$/i;
const tidy = (s) => (s == null ? null : String(s).replace(/\s*\((?:[^()]*>[^()]*)\)/g, "").replace(/\bnear (?=(Beside|Near|Next to|Behind|Opposite)\b)/gi, "").replace(/\s{2,}/g, " ").replace(/\s+([.,،])/g, "$1").trim() || null);
const latinInArabic = (s) => /[A-Za-z]{3,}/.test(String(s || "").replace(/\([^)]*\)/g, ""));
const stripParen = (s) => String(s || "").replace(/\s*\([^)]*\)/g, "").trim();
const tag = (s, ar) => {
  const t = stripParen(s).replace(/[^\p{L}\p{N}\s]/gu, " ").replace(/\b(compound|كمبوند)\b|كمبوند/gi, " ").trim();
  if (!t) return null;
  return "#" + (ar ? t.replace(/\s+/g, "_") : t.split(/\s+/).map((w) => w[0].toUpperCase() + w.slice(1)).join(""));
};

function feddans(raw) {
  const s = String(raw || "").replace(/,/g, "");
  let m;
  if ((m = s.match(/([\d.]+)\s*feddans?/i))) return +(+m[1]).toFixed(1);
  if ((m = s.match(/([\d.]+)\s*million\s*sqm/i))) return Math.round((m[1] * 1e6) / 4200);
  if ((m = s.match(/([\d.]+)\s*acres?/i))) return +((m[1] * 4046.86) / 4200).toFixed(1);
  if ((m = s.match(/([\d.]+)\s*(sqm|m²|square met)/i))) return +(m[1] / 4200).toFixed(1);
  return null;
}

const devAr = new Map();
for (const d of seed.developers) {
  const m = String(d.developer_info_ar || "").match(/^(?:شركة\s+)?(.+?)\s+(?:هي|هو)\s/);
  if (m && m[1].length < 45 && /[؀-ۿ]/.test(m[1])) devAr.set(d.developer, m[1]);
}

const report = { ready: 0, held: 0, edits: 0, latinInArabic: [], noArea: 0, noDeveloperAr: [] };
const compounds = seed.compounds.map((c0) => {
  const c = { ...c0 };
  for (const [field, from, to] of EDITS[c.slug] || []) {
    if (!String(c[field] || "").includes(from)) throw new Error(`edit missed: ${c.slug}.${field}: ${from}`);
    c[field] = c[field].replace(from, to);
    report.edits++;
  }
  const ready = !/^Base/i.test(c.verification_status || "");
  const dev = c.developer_canonical && !UNKNOWN_DEV.test(c.developer_canonical) ? c.developer_canonical : null;
  const segs = (c.full_path || "").split(" > ").slice(1).map(stripParen);
  const segsAr = (c.full_path_ar || "").split(" > ").slice(1).map(stripParen);
  const out = {
    id: c.id,
    slug: c.slug,
    status: c.status,
    name_en: c.name_en,
    name_ar: c.name_ar,
    developer_en: dev,
    developer_ar: dev ? devAr.get(dev) || null : null,
    district_en: segs.slice(-2).reverse().join(", ") || null,
    district_ar: segsAr.slice(-2).reverse().join("، ") || null,
    area_feddans: feddans(c.compound_area_raw || c.compound_area),
    amenities_en: ready && c.key_amenities?.length ? c.key_amenities : [],
    ad_ready: ready,
    short_en: ready ? tidy(c.short_desc_en) : null,
    short_ar: ready ? tidy(c.short_desc_ar) : null,
    long_en: ready ? tidy(c.long_desc_en) : null,
    long_ar: ready ? tidy(c.long_desc_ar) : null,
    hashtags: [...new Set([tag(c.name_en), tag(c.name_ar, true), ...segs.slice(-2).map((s) => tag(s)), ...segsAr.slice(-2).map((s) => tag(s, true))].filter(Boolean))],
    source: { verification: c.verification_status, data_source: c.data_source },
  };
  if (ready) report.ready++;
  else report.held++;
  if (ready && (latinInArabic(out.short_ar) || latinInArabic(out.long_ar))) report.latinInArabic.push(c.slug);
  if (out.area_feddans == null) report.noArea++;
  if (dev && !out.developer_ar) report.noDeveloperAr.push(dev);
  return out;
});

// Self-check: no ad text a broker would post carries a path, a "ready to move", a price or a phone.
const BAD = /( > |ready[- ]to[- ]move|جاهز[ة]? للسكن|EGP|جنيه|\b01[0125]\d{8}\b)/i;
for (const c of compounds) for (const f of ["short_en", "short_ar", "long_en", "long_ar"]) if (c[f] && BAD.test(c[f])) throw new Error(`still bad: ${c.slug}.${f}`);

report.noDeveloperAr = [...new Set(report.noDeveloperAr)];
fs.writeFileSync(OUT, JSON.stringify({ metadata: { source: "seed_export_wehdathub_master_seed.json v8", source_exported_at: seed.metadata.exported_at, cleaned_at: "2026-11-28", counts: { compounds: compounds.length, ad_ready: report.ready, held: report.held } }, compounds }, null, 1) + "\n");
console.log(JSON.stringify(report, null, 1));
