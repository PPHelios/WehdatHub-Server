// services/assistantQuery/prices.js — part of services/assistantQuery.js (moved unchanged; use services/assistantQuery.js from outside).
"use strict";

const Router = require("../../domain/assistantRouter");
const Vis = require("../../lib/visibility");
const Charts = require("../../domain/assistantCharts");

const PRICE_TYPE_RES = [
  ["apartment", /\bapartments?\b|شقه|شقة|شقق/i],
  ["i_villa", /\bi[\s-]?villas?\b|(?:اي|آي)\s*فيلا/i],
  ["twin_villa", /\btwin\s*(?:houses?|villas?)\b|توين\s*(?:هاوس|فيلا)/i],
  ["villa", /\bvillas?\b|فيلا|فيلات/i],
  ["duplex", /\bduplex(?:es)?\b|دوبلكس/i],
  ["penthouse", /\bpenthouses?\b|بنتهاوس/i],
  ["townhouse", /\btownhouses?\b|تاون\s*هاوس/i],
  ["chalet", /\bchalets?\b|شاليه|شاليهات/i],
  ["studio", /\bstudios?\b|استوديو|ستوديو/i],
  ["office", /\boffices?\b|مكتب|مكاتب/i],
  ["shop", /\bshops?\b|محل|محلات/i],
  ["clinic", /\bclinics?\b|عياده|عيادة|عيادات/i],
  ["commercial", /\bcommercial\b|تجاري|وحدة تجارية/i],
  ["land", /\bland\b|ارض|أرض|اراضي/i],
  ["triplex", /\btriplex(?:es)?\b|تريبلكس/i],
  ["sky_loft", /\bsky\s*lofts?\b|سكاي\s*لوفت/i],
  ["basement", /\bbasements?\b|بدروم/i],
  ["maisonette", /\bmaisonettes?\b|مازونيت/i],
  ["roof", /\broofs?\b|روف/i],
];

/** "prices in <area>": histogram + median by unit type and compound/area for active EGP sale/rent units. */
async function runPrices(pool, actor, routeInfo, en, budget = null, rawText = "") {
  const place = String(routeInfo.areaQuery || "")
    .replace(/^(?:(?:sale|rent|for|units?|apartments?|villas?|duplex(?:es)?|penthouses?|townhouses?|twin(?:\s*(?:house|villa)s?)?|i[\s-]?villas?|chalets?|studios?|offices?|shops?|clinics?|commercial|land|triplex(?:es)?|sky\s*lofts?|basements?|maisonettes?|roofs?|الوحدات|(?:ال)?شقق|(?:ال)?شقة|(?:ال)?فيلات|(?:ال)?فيلا|(?:ال)?دوبلكس|(?:ال)?بنتهاوس|(?:ال)?تاون\s*هاوس|(?:ال)?توين\s*(?:هاوس|فيلا)|(?:ال)?(?:اي|آي)\s*فيلا|(?:ال)?شاليهات|(?:ال)?شاليه|(?:ال)?استوديو|(?:ال)?ستوديو|(?:ال)?مكاتب|(?:ال)?مكتب|(?:ال)?محلات|(?:ال)?محل|(?:ال)?عيادات|(?:ال)?عيادة|(?:ال)?تجاري|(?:ال)?اراضي|(?:ال)?ارض|(?:ال)?تريبلكس|(?:ال)?روف|(?:ال)?بدروم|(?:ال)?مازونيت|(?:ال)?سكاي\s*لوفت|البيع|الايجار|للبيع|للايجار)\s+)+/i, "")
    .trim();
  const byArea = await require("../areaSearch").scope(pool, [place]).catch(() => null);
  const areas = byArea?.scope?.areas || [];
  const subzones = byArea?.scope?.subzones || [];
  const mp = await pool.query(
    `SELECT name_en, name_ar FROM map_places
      WHERE approved AND (lower(name_en) = lower($1)
        OR replace(replace(replace(replace(name_ar,'أ','ا'),'إ','ا'),'آ','ا'),'ة','ه') = $1
        OR $1 = ANY(aliases)) LIMIT 3`,
    [place]
  ).catch(() => ({ rows: [] }));
  const patterns = [...new Set([
    place,
    ...mp.rows.flatMap((r) => [r.name_en?.replace(/\s+Compound$/i, ""), r.name_ar]),
  ].filter(Boolean).map((p) => `%${p.replace(/[%_\\]/g, "")}%`))];
  const wantRent = /\brent\b|ايجار|إيجار/i.test(rawText);
  const wantSale = /\bsale\b|بيع/i.test(rawText);
  const types = wantRent && !wantSale ? ["rent"] : wantSale && !wantRent ? ["sale"] : ["sale", "rent"];
  const unitType = PRICE_TYPE_RES.find(([, re]) => re.test(rawText))?.[0] || null;
  const { TYPE_LABELS } = require("../../domain/describe");
  const typeWord = unitType ? (TYPE_LABELS[unitType]?.[en ? 1 : 0] || unitType) : null;
  const args = [actor.agency_id, patterns, types];
  const typeCond = unitType ? ` AND property_type = $${args.push(unitType)}` : "";
  const textMatch = "(compound ILIKE ANY($2::text[]) OR district ILIKE ANY($2::text[]) OR city ILIKE ANY($2::text[]))";
  const areaCond = areas.length || subzones.length
    ? `(area_id = ANY($${args.push(areas)}::uuid[]) OR subzone_id = ANY($${args.push(subzones)}::uuid[]) OR ${textMatch})`
    : textMatch;
  const { rows } = await pool.query(
    `SELECT code, price_value, area_value, listing_type, property_type, confirmed_at, updated_at, created_at,
            COALESCE(NULLIF(compound, ''), NULLIF(district, '')) AS subplace
       FROM listings
      WHERE ${Vis.units("listings")} AND agency_id = $1 AND market = 'resale' AND status = 'active' AND listing_type = ANY($3::text[]) AND price_value > 0
        AND coalesce(details->>'currency', 'EGP') = 'EGP'${typeCond}
        AND ${areaCond} LIMIT 2000`,
    args
  );
  const cutoff = Date.now() - 90 * 86400 * 1000;
  const medOf = (nums) => {
    const s = nums.slice().sort((a, b) => a - b);
    return s.length ? s[Math.floor((s.length - 1) / 2)] : null;
  };
  const cleanPriceRows = (list, lt) => {
    const fresh = list.filter((r) => {
      const ts = r.confirmed_at || r.updated_at || r.created_at;
      return !ts || new Date(ts).getTime() >= cutoff;
    });
    const useFresh = fresh.length >= 3;
    const working = useFresh ? fresh : list;
    const staleCount = useFresh ? list.length - fresh.length : 0;
    const includesStale = !useFresh && list.length > fresh.length;
    if (working.length < 4) return { rows: working, outliers: [], staleCount, includesStale };

    const allPrices = working.map((r) => Number(r.price_value)).filter((x) => x > 0);
    const allM2 = working.filter((r) => Number(r.area_value) >= 20).map((r) => Number(r.price_value) / Number(r.area_value));
    const overallPriceMed = medOf(allPrices);
    const overallM2Med = allM2.length >= 3 ? medOf(allM2) : null;
    const byType = new Map();
    for (const r of working) {
      const t = String(r.property_type || "");
      if (!byType.has(t)) byType.set(t, []);
      byType.get(t).push(r);
    }
    const kept = [];
    const outliers = [];
    for (const r of working) {
      const group = byType.get(String(r.property_type || "")) || [];
      let val = Number(r.price_value);
      let refMed = null;
      if (lt === "sale") {
        const typeM2 = group.filter((x) => Number(x.area_value) >= 20).map((x) => Number(x.price_value) / Number(x.area_value));
        if (Number(r.area_value) >= 20 && (typeM2.length >= 3 || overallM2Med)) {
          val = Number(r.price_value) / Number(r.area_value);
          refMed = typeM2.length >= 3 ? medOf(typeM2) : overallM2Med;
        } else {
          const typePrices = group.map((x) => Number(x.price_value)).filter((x) => x > 0);
          refMed = typePrices.length >= 3 ? medOf(typePrices) : overallPriceMed;
        }
      } else {
        const typePrices = group.map((x) => Number(x.price_value)).filter((x) => x > 0);
        refMed = typePrices.length >= 3 ? medOf(typePrices) : overallPriceMed;
      }
      if (refMed && (val < refMed / 3 || val > refMed * 3)) outliers.push(r);
      else kept.push(r);
    }
    if (kept.length >= 3) return { rows: kept, outliers, staleCount, includesStale };
    return { rows: working, outliers: [], staleCount, includesStale };
  };
  const qMoney = (val, isEn) => val >= 1e6
    ? `${+(val / 1e6).toFixed(1)} ${isEn ? "million" : "مليون"}`
    : `${Math.round(val / 1e3)} ${isEn ? "k" : "الف"}`;
  const enrichPriceCard = (card, clean, lt) => {
    if (!card) return null;
    const modeWord = lt === "sale" ? (en ? "for sale" : "للبيع") : (en ? "for rent" : "للإيجار");
    const baseQ = en ? `${typeWord ? `${typeWord} ` : ""}${modeWord} in ${place}` : `${typeWord ? `${typeWord} ` : ""}${modeWord} في ${place}`;
    const bins = card.bins.map((b, i) => {
      if (!b.count) return b;
      const q = card.bins.length === 1
        ? baseQ
        : i === 0
          ? (en ? `${baseQ} under ${qMoney(b.to, true)}` : `${baseQ} تحت ${qMoney(b.to, false)}`)
          : i === card.bins.length - 1
            ? (en ? `${baseQ} above ${qMoney(b.from, true)}` : `${baseQ} فوق ${qMoney(b.from, false)}`)
            : (en ? `${baseQ} from ${qMoney(b.from, true)} to ${qMoney(b.to, true)}` : `${baseQ} من ${qMoney(b.from, false)} ل ${qMoney(b.to, false)}`);
      return { ...b, link: { screen: "Search", params: { q } } };
    });
    const { outliers, staleCount, includesStale } = clean;
    let note;
    let noteLink;
    if (outliers.length > 0) {
      const codes = outliers.slice(0, 3).map((r) => r.code).filter(Boolean).join(en ? ", " : "، ");
      note = en
        ? `Excluded ${outliers.length} unusual-price unit(s)${codes ? ` (${codes})` : ""}${staleCount ? ` and ${staleCount} older (90d+) unit(s)` : ""}`
        : `استبعدنا ${outliers.length} وحدة بسعر غير معتاد${codes ? ` (${codes})` : ""}${staleCount ? ` و${staleCount} وحدة قديمة (+90 يوم)` : ""}`;
      if (outliers[0]?.code) noteLink = { label: en ? `Review ${outliers[0].code}` : `راجع ${outliers[0].code}`, screen: "Search", params: { q: outliers[0].code } };
    } else if (staleCount > 0) {
      note = en ? `Excluded ${staleCount} unit(s) not updated in 90+ days` : `استبعدنا ${staleCount} وحدة متحدثتش من أكتر من 90 يوم`;
      noteLink = { label: en ? "Review stale units" : "راجع الوحدات القديمة", screen: "Search", params: { q: en ? "stale units" : "الوحدات اللي متحدثتش" } };
    } else if (includesStale) {
      note = en ? "Includes older units (90d+) — confirm prices" : "شامل وحدات قديمة (+90 يوم) محتاجة تأكيد سعر";
      noteLink = { label: en ? "Review stale units" : "راجع الوحدات القديمة", screen: "Search", params: { q: en ? "stale units" : "الوحدات اللي متحدثتش" } };
    }
    return { ...card, listingType: lt, bins, ...(note ? { note } : {}), ...(noteLink ? { noteLink } : {}) };
  };

  const sale = rows.filter((r) => r.listing_type === "sale");
  const rent = rows.filter((r) => r.listing_type === "rent");
  const saleClean = cleanPriceRows(sale, "sale");
  const rentClean = cleanPriceRows(rent, "rent");
  const scopeLabel = typeWord ? `${typeWord} ` : "";
  const typed = String(rawText).replace(/[؟?!.,]+/g, " ").trim().split(/\s+/);
  const size = place.split(/\s+/).length;
  const at = typed.findIndex((_, i) => Router.normalize(typed.slice(i, i + size).join(" ")) === Router.normalize(place));
  const shownPlace = at < 0 ? place : typed.slice(at, at + size).join(" ");
  const saleRaw = Charts.priceRangeCard({ title: en ? `${scopeLabel}Sale prices in ${shownPlace}` : `أسعار بيع ${scopeLabel}في ${shownPlace}`, place, prices: saleClean.rows.map((r) => r.price_value), budget, en, link: { screen: "Prices", params: {} } });
  const rentRaw = Charts.priceRangeCard({ title: en ? `${scopeLabel}Rent prices in ${shownPlace}` : `أسعار إيجار ${scopeLabel}في ${shownPlace}`, place, prices: rentClean.rows.map((r) => r.price_value), en, link: { screen: "Prices", params: {} } });
  const saleCard = enrichPriceCard(saleRaw, saleClean, "sale");
  const rentCard = enrichPriceCard(rentRaw, rentClean, "rent");
  const shortPrice = (n) => n >= 1e6 ? `${(n / 1e6).toFixed(1).replace(/\.0$/, "")}${en ? "M" : " م"}` : n >= 1e3 ? `${Math.round(n / 1e3)}${en ? "K" : " ألف"}` : String(Math.round(n));
  const breakdown = (list, keyFn, title, queryFor, listingType) => {
    const map = new Map();
    for (const r of list) {
      const k = keyFn(r);
      if (!k) continue;
      if (!map.has(k)) map.set(k, []);
      map.get(k).push(Number(r.price_value));
    }
    if (map.size < 2) return null;
    const grouped = [...map.entries()].sort((a, b) => b[1].length - a[1].length).slice(0, 6).map(([label, vals]) => {
      vals.sort((a, b) => a - b);
      const med = vals[Math.floor((vals.length - 1) / 2)];
      return { key: label, label, count: vals.length, valueLabel: `${shortPrice(med)} (${vals.length})`, link: { screen: "Search", params: { q: queryFor(label) } } };
    });
    return { kind: "bar_breakdown", title, listingType, rows: grouped };
  };
  const cardsFor = (list, lt) => {
    const modeWord = lt === "sale" ? (en ? "for sale" : "للبيع") : (en ? "for rent" : "للإيجار");
    const out = [];
    if (!unitType) {
      const tc = breakdown(
        list,
        (r) => TYPE_LABELS[String(r.property_type || "").toLowerCase()]?.[en ? 1 : 0] || r.property_type,
        en ? "Median by unit type" : "المتوسط حسب النوع",
        (label) => en ? `${label} ${modeWord} in ${place}` : `${label} ${modeWord} في ${place}`,
        lt
      );
      if (tc) out.push(tc);
    }
    const ac = breakdown(
      list,
      (r) => r.subplace,
      en ? "Median by compound / area" : "المتوسط حسب الكمبوند / المنطقة",
      (label) => {
        const prefix = typeWord ? `${typeWord} ${modeWord}` : modeWord;
        return en ? `${prefix} in ${label}` : `${prefix} في ${label}`;
      },
      lt
    );
    if (ac) out.push(ac);
    return out;
  };
  const cards = [
    ...(saleCard ? [saleCard, ...cardsFor(saleClean.rows, "sale")] : []),
    ...(rentCard ? [rentCard, ...cardsFor(rentClean.rows, "rent")] : []),
  ];
  const totalCount = (saleCard ? saleClean.rows.length : 0) + (rentCard ? rentClean.rows.length : 0);
  const headline = saleCard && rentCard
    ? (en ? `Prices in ${shownPlace} (${totalCount} units)` : `أسعار ${scopeLabel}في ${shownPlace} (${totalCount} وحدة)`)
    : (saleCard || rentCard)?.summary || (en ? `Not enough ${typeWord ? `${typeWord} ` : ""}units in ${place} to draw a price range (need 3+).` : `مفيش ${typeWord || "وحدات"} كفاية في ${place} نرسم منها نطاق الأسعار (محتاج 3 على الأقل).`);
  return {
    intent: "crm_prices",
    headline,
    windowLabel: saleCard && rentCard ? (en ? "Sale & rent · active EGP units" : "بيع وإيجار · وحدات متاحة") : (en ? "Active EGP units" : "وحدات متاحة"),
    cards,
    actions: [],
    links: [{ label: en ? "All area prices" : "جدول الأسعار", screen: "Prices", params: {} }],
    aiUsed: false
  };
}

/** "compare": the units of the last search (previousContext.unitCodes), side by side. Same visibility as unit search. */
async function runCompare(pool, actor, previousContext, routeInfo, en) {
  const codes = (Array.isArray(routeInfo.unitCodes) && routeInfo.unitCodes.length >= 2
    ? routeInfo.unitCodes
    : Array.isArray(previousContext?.unitCodes) ? previousContext.unitCodes : []).map(String).slice(0, routeInfo.count || 3);
  const { rows } = codes.length >= 2
    ? await pool.query(`SELECT l.* FROM listings l WHERE ${Vis.units("l")} AND l.agency_id = $1 AND l.code = ANY($2::text[])`, [actor.agency_id, codes])
    : { rows: [] };
  const units = codes.map((c) => rows.find((r) => r.code === c)).filter(Boolean);
  const card = Charts.compareCard({ units, en, link: { screen: "UnitsList", params: {} } });
  if (!card) {
    return {
      intent: "clarify",
      headline: en ? "Search for units first, then ask me to compare them." : "دور على وحدات الأول وبعدين اطلب مني أقارنهم.",
      windowLabel: en ? "Need units to compare" : "محتاج وحدات للمقارنة",
      cards: [],
      actions: [],
      links: [{ label: en ? "Units list" : "قائمة الوحدات", screen: "UnitsList", params: {} }],
      nextContext: null,
      aiUsed: false
    };
  }
  return {
    intent: "compare",
    headline: card.summary,
    windowLabel: en ? "Unit comparison" : "مقارنة الوحدات",
    cards: [card],
    actions: [],
    links: [{ label: en ? "Open all units" : "كل الوحدات", screen: "UnitsList", params: {} }],
    nextContext: { job: "find_units", unitCodes: units.map((u) => u.code) },
    aiUsed: false
  };
}

module.exports = { runPrices, runCompare };
