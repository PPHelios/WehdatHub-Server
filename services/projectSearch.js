// services/projectSearch.js — The one grouped project search, used by Ask (web and app) and the catalogue: every project once, with the offers (units)
// that fit, or its free text when it has no unit details. It reads the project rows (migrations 117-119: place_ids, feature_keys, bedroom_options,
// price_from, down_pct_min, project_offers) and keeps the offer rules of domain/projectNotes.js. Pure reading: nothing is saved or guessed.
// search(pool, agencyId, filters, { sort, page, perPage, q }) → { total_projects, total_options, page, pages, per_page, sort, projects: [...] }
"use strict";
const { roomsOf } = require("../domain/fieldRules");

const ProjectNotes = require("../domain/projectNotes");
const A = require("../domain/areas");
const Features = require("../domain/features");
const Describe = require("../domain/describe");
const { normalizeSearch } = require("../domain/searchText");
const { normalizeDigits } = require("../lib/text");
const Offers = require("./projectOffers");
const Suggest = require("./placeSuggest");

const SORTS = ["best", "cheap", "pricey", "small", "big", "down"];
const MAX_OFFERS_SHOWN = 5;
const MAX_PER_PAGE = 25;
const OFFER_KEYS = ["area_min", "area_max", "price_min", "price_max", "max_installment", "max_down_payment", "bedrooms_min", "bedrooms_max", "payment_years", "payment_down_pct"];
// The explicit filter row of the page (short names) → the filters of domain/searchQuery.
const EXPLICIT = { pmin: "price_min", pmax: "price_max", amin: "area_min", amax: "area_max", dmax: "max_down_payment", imax: "max_installment" };
const n = (v) => (v == null || v === "" ? null : Number.isFinite(Number(v)) ? Number(v) : null);
const num = (v) => {
  const x = n(normalizeDigits(String(v ?? "")).replace(/[,،٬\s]/g, ""));
  return x != null && x >= 0 ? x : null;
};

/** The question's filters with the page's explicit ones over them: pmin pmax amin amax dmax imax bed. */
function mergeExplicit(f = {}, explicit = {}) {
  const out = { ...f };
  for (const [short, key] of Object.entries(EXPLICIT)) {
    const v = num(explicit[short]);
    if (v != null) out[key] = v;
  }
  const bed = Number(explicit.bed);
  if (Number.isInteger(bed) && bed >= 1 && bed <= 9) Object.assign(out, { bedrooms_min: bed, bedrooms_max: bed });
  return out;
}

/**
 * A typed place as a person writes it: "el obour", "al obour", "the obour" also mean "obour"; and when the reader glued a stray word on ("obour price"), the
 * words of the term are tried one by one. The term itself stays first.
 */
function placeVariants(terms) {
  const out = new Set();
  for (const t of terms) {
    out.add(t);
    const bare = t.replace(/^(el|al|the) /, "").replace(/^ال/, "");
    if (bare && bare !== t) out.add(bare);
    const words = bare.split(" ").filter((w) => w.length >= 4);
    if (words.length > 1) for (const w of words) out.add(w);
  }
  return [...out];
}

/** The area ids the place words name (an area, a sub-area, or both), by the same names and aliases the boxes use; [] when none is known. */
function placeIdsOf(terms, areas) {
  const ids = new Set();
  for (const t of terms) {
    const hit = A.suggest(t, { places: [], areas }, 3, "en").find((s) => s.via !== "alike");
    if (hit) ids.add(hit.id);
  }
  // A whole area ("New Cairo") takes in every district and sub-zone under it.
  for (const id of ids) for (const a of areas) if (a.parent_id === id) ids.add(a.id);
  return ids;
}

const typeLabel = (t, lang) => (Describe.TYPE_LABELS[t] ? Describe.TYPE_LABELS[t][lang === "en" ? 1 : 0] : t || null);

/** The lines of a project's notes that fit the request (its numbers), else the first lines: the free text of a project with no unit details. */
function freeText(notes, numbers) {
  const lines = String(notes || "").split(/\n|__|🔥/).map((s) => s.replace(/\s+/g, " ").trim()).filter((s) => s.length > 3);
  if (!lines.length) return null;
  const hit = numbers.length ? lines.filter((s) => numbers.some((x) => new RegExp(`(^|[^\\d.])${x.replace(".", "\\.")}([^\\d]|$)`).test(normalizeDigits(s)))) : [];
  return (hit.length ? hit : lines).slice(0, 3).join("\n");
}

const requestNumbers = (text) => [...new Set((normalizeDigits(String(text || "")).match(/\d+(?:\.\d+)?/g) || []).map((x) => String(Number(x))))];

/** A project's lowest down payment in EGP from its own numbers (price from × lowest down payment %), or null when it does not say both. */
function projectDown(p) {
  return p.price_from != null && p.down_pct_min != null ? Math.round((Number(p.price_from) * Number(p.down_pct_min)) / 100) : null;
}

/**
 * Can this be paid the way it was asked: at least this many installment years, at most this down payment (% or EGP)? One way of paying
 * must satisfy all of them together: the offer's own numbers, or one saved payment plan applied to its price.
 */
function payFits(price, own, plans, f) {
  const ways = [own, ...plans.map((pl) => ({ years: pl.years, pct: pl.pct, down: price != null ? Math.round((price * pl.pct) / 100) : null }))];
  return ways.some((w) =>
    (f.payment_years == null || (w.years != null && w.years >= f.payment_years)) &&
    (f.payment_down_pct == null || (w.pct != null && w.pct <= f.payment_down_pct + 0.05)) &&
    (f.max_down_payment == null || (w.down != null && w.down <= f.max_down_payment))
  );
}

function sortKeys(g) {
  const prices = g.offers.map((o) => o.price).filter((x) => x != null);
  const areas = g.offers.map((o) => o.area).filter((x) => x != null);
  const downs = g.offers.map((o) => o.down).filter((x) => x != null);
  return {
    price: prices.length ? Math.min(...prices) : g.project.price_from != null ? Number(g.project.price_from) : Infinity,
    priceMax: prices.length ? Math.max(...prices) : g.project.price_from != null ? Number(g.project.price_from) : -Infinity,
    area: areas.length ? Math.min(...areas) : Infinity,
    areaMax: areas.length ? Math.max(...areas) : -Infinity,
    down: downs.length ? Math.min(...downs) : projectDown(g.project) ?? Infinity
  };
}

/**
 * @param {object} filters domain/searchQuery filters (place_terms, locations, places, features, area_*, price_*, max_down_payment, max_installment, payment_years, payment_down_pct, bedrooms_*)
 * @param {{ sort?: string, page?: number, perPage?: number, q?: string, explicit?: object, lang?: string, developer?: string }} opts
 */
async function search(pool, agencyId, filters = {}, { sort = "best", page = 1, perPage = 10, incompletePage = 1, q = "", explicit = {}, lang = "ar", developer = null, unitsOnly = false } = {}) {
  let f = mergeExplicit(filters, explicit);
  // Projects are priced in EGP: a budget asked in dollars or euros is converted with the agency's rate (no rate set: nothing fits).
  const toEgp = f.currency && f.currency !== "EGP" ? (await require("./fx").loadRates(pool, agencyId))[f.currency] ?? null : 1;
  if (toEgp !== 1) {
    const money = ["price_min", "price_max", "max_down_payment", "max_installment"].filter((k) => f[k] != null);
    if (money.length && toEgp === null) return { total_projects: 0, total_options: 0, page: 1, pages: 1, per_page: 10, sort: "best", projects: [] };
    f = { ...f, ...Object.fromEntries(money.map((k) => [k, Math.round(f[k] * toEgp)])), currency: "EGP" };
  }
  const order = SORTS.includes(sort) ? sort : "best";
  const per = Math.min(MAX_PER_PAGE, Math.max(1, Number(perPage) || 10));
  const places = placeVariants([...(f.locations || []), ...(f.places || []).map((p) => p.key), ...(f.place_terms || [])].map((p) => normalizeSearch(p)).filter(Boolean));
  const featureKeys = Features.sortKeys(f.features || []);
  const hasTypes = Array.isArray(f.property_types) && f.property_types.length > 0;
  const offerLevel = OFFER_KEYS.some((k) => f[k] != null) || hasTypes;
  const asked = places.length || featureKeys.length || offerLevel || developer;
  const empty = { total_projects: 0, total_options: 0, page: 1, pages: 1, per_page: per, sort: order, projects: [], total_incomplete: 0, incomplete_page: 1, incomplete_pages: 1, incomplete_projects: [] };
  if (!asked || f.listing_type === "rent") return empty;

  await (require("../lib/viewGuard").active() ? Promise.resolve() : Offers.sync(pool, agencyId));
  const [{ rows: projects }, { rows: offerRows }, lists, { rows: planRows }] = await Promise.all([
    pool.query(
      `SELECT p.id, p.name, p.name_en, p.status, p.district, p.city, p.governorate, p.delivery_year, p.delivery_quarter, p.delivery_raw, p.notes, p.updated_at,
              p.price_from, p.area_acres, p.down_pct_min, p.years_max, p.discount_pct, p.bedroom_options, p.property_types, p.feature_keys, p.place_ids, p.developer_id,
              COALESCE(d.name, p.developer_name) AS developer_name,
              (SELECT url FROM project_images i WHERE i.project_id = p.id AND i.role = 'shared' AND i.mime LIKE 'image/%' ORDER BY i.position, i.created_at LIMIT 1) AS cover_url
         FROM projects p LEFT JOIN developers d ON d.id = p.developer_id WHERE p.agency_id = $1 AND p.archived_at IS NULL`,
      [agencyId]
    ),
    pool.query("SELECT * FROM project_offers WHERE agency_id = $1 ORDER BY price, id", [agencyId]),
    Suggest.lists(pool),
    pool.query("SELECT project_id, years, down_payment_pct FROM project_plans WHERE agency_id = $1 AND exception_status IS DISTINCT FROM 'needs_approval'", [agencyId])
  ]);
  const plansOf = new Map();
  for (const pl of planRows) {
    if (!plansOf.has(pl.project_id)) plansOf.set(pl.project_id, []);
    plansOf.get(pl.project_id).push({ years: n(pl.years), pct: n(pl.down_payment_pct) });
  }
  const byProject = new Map();
  for (const o of offerRows) {
    if (!byProject.has(o.project_id)) byProject.set(o.project_id, []);
    byProject.get(o.project_id).push({
      type: o.property_type || null, area: n(o.area), floor: o.floor, bedrooms: n(o.bedrooms), price: n(o.price), down: n(o.down),
      monthly: n(o.monthly), monthly_est: n(o.monthly_est), years: n(o.years), discount_pct: n(o.discount_pct)
    });
  }
  const placeIds = placeIdsOf(places, lists.areas);
  const numbers = requestNumbers(q);
  const groups = [];
  const incomplete = [];
  for (const p of projects) {
    if (developer && p.developer_id !== developer) continue;
    if (places.length && !((p.place_ids || []).some((id) => placeIds.has(id)) || ProjectNotes.matchesPlace(p, places))) continue;
    if (featureKeys.length && !featureKeys.every((k) => (p.feature_keys || []).includes(k))) continue;
    const isReady = (p.delivery_year != null && Number(p.delivery_year) <= new Date().getFullYear()) || /ready|فوري/i.test(p.delivery_raw || "");
    if (f.delivery_ready && !isReady) continue;
    if (f.delivery_by_year != null && !(p.delivery_year != null && Number(p.delivery_year) <= Number(f.delivery_by_year))) continue;
    const all = byProject.get(p.id) || [];
    const plans = plansOf.get(p.id) || [];
    const fitting = all.filter((u) =>
      ProjectNotes.unitFits(u, { ...f, max_down_payment: null }) &&
      payFits(u.price, { years: u.years, down: u.down, pct: u.down != null && u.price ? (u.down / u.price) * 100 : null }, plans, f)
    );
    if (all.length) {
      // A project with unit details shows only if a unit fits what was asked about units; with none asked it shows its units.
      if (offerLevel && !fitting.length) {
        if (!unitsOnly) {
          const miss = missingForProject(p, all, plans, f, hasTypes);
          if (miss) incomplete.push({ project: p, offers: [], offers_total: 0, matched: places.length ? ["place"] : [], missing: miss });
        }
        continue;
      }
    } else if (offerLevel) {
      // No unit details: the project's own numbers answer what they can (price from, bedrooms); it is shown with its free text.
      const strictOk =
        (!hasTypes || (p.property_types || []).some((t) => f.property_types.includes(t))) &&
        (f.price_max == null || (p.price_from != null && Number(p.price_from) <= f.price_max)) &&
        (f.price_min == null || p.price_from == null || Number(p.price_from) >= f.price_min) &&
        (f.bedrooms_min == null || (p.bedroom_options || []).map(Number).some((b) => b >= f.bedrooms_min && (f.bedrooms_max == null || b <= f.bedrooms_max))) &&
        f.area_min == null && f.area_max == null && f.max_installment == null &&
        payFits(n(p.price_from), plans.length ? {} : { years: n(p.years_max), pct: n(p.down_pct_min), down: projectDown(p) }, plans, f);
      if (!strictOk) {
        if (!unitsOnly) {
          const miss = missingForProject(p, all, plans, f, hasTypes);
          if (miss) incomplete.push({ project: p, offers: [], offers_total: 0, matched: places.length ? ["place"] : [], missing: miss });
        }
        continue;
      }
    }
    if (unitsOnly && !fitting.length) continue;
    // Why it is listed: everything that was asked and that it satisfied (a project that fails any asked check is not here at all).
    const matched = [
      places.length && "place", featureKeys.length && "features", developer && "developer", hasTypes && "type",
      (f.price_min != null || f.price_max != null) && "price", (f.area_min != null || f.area_max != null) && "area",
      (f.bedrooms_min != null || f.bedrooms_max != null) && "bedrooms", (f.max_down_payment != null || f.payment_down_pct != null) && "down", f.max_installment != null && "installment", f.payment_years != null && "years"
    ].filter(Boolean);
    groups.push({ project: p, offers: fitting.sort((a, b) => a.price - b.price), offers_total: fitting.length, matched });
  }

  const keyOf = new Map(groups.map((g) => [g, sortKeys(g)]));
  const cmp = {
    cheap: (a, b) => keyOf.get(a).price - keyOf.get(b).price,
    pricey: (a, b) => keyOf.get(b).priceMax - keyOf.get(a).priceMax,
    small: (a, b) => keyOf.get(a).area - keyOf.get(b).area,
    big: (a, b) => keyOf.get(b).areaMax - keyOf.get(a).areaMax,
    down: (a, b) => keyOf.get(a).down - keyOf.get(b).down,
    best: (a, b) => b.offers_total - a.offers_total || keyOf.get(a).price - keyOf.get(b).price
  }[order];
  groups.sort((a, b) => cmp(a, b) || String(a.project.name).localeCompare(String(b.project.name)));

  const pages = Math.max(1, Math.ceil(groups.length / per));
  const at = Math.min(Math.max(1, Number(page) || 1), pages);
  const shown = groups.slice((at - 1) * per, at * per).map((g) => card(g, { lang, numbers }));
  incomplete.sort((a, b) => a.missing.length - b.missing.length || String(a.project.name).localeCompare(String(b.project.name)));
  const incPages = Math.max(1, Math.ceil(incomplete.length / per));
  const incAt = Math.min(Math.max(1, Number(incompletePage) || 1), incPages);
  const shownIncomplete = incomplete.slice((incAt - 1) * per, incAt * per).map((g) => ({ ...card(g, { lang, numbers }), missing: g.missing }));
  return { total_projects: groups.length, total_options: groups.reduce((s, g) => s + g.offers_total, 0), page: at, pages, per_page: per, sort: order, projects: shown, total_incomplete: incomplete.length, incomplete_page: incAt, incomplete_pages: incPages, incomplete_projects: shownIncomplete };
}

/**
 * For a project that failed strict offer-level matching: returns the asked field names that are missing (so it may still fit),
 * or null if its recorded data clearly violates at least one asked criterion.
 */
function missingForProject(p, all, plans, f, hasTypes) {
  if (!all.length) {
    const types = p.property_types || [];
    const beds = (p.bedroom_options || []).map(Number);
    if (hasTypes && types.length && !types.some((t) => f.property_types.includes(t))) return null;
    if (f.price_max != null && p.price_from != null && Number(p.price_from) > f.price_max) return null;
    if (f.price_min != null && p.price_from != null && Number(p.price_from) < f.price_min) return null;
    if (f.bedrooms_min != null && beds.length && !beds.some((b) => b >= f.bedrooms_min && (f.bedrooms_max == null || b <= f.bedrooms_max))) return null;
    const summary = plans.length ? [] : [{ years: n(p.years_max), pct: n(p.down_pct_min), down: projectDown(p) }];
    const ways = [...summary, ...plans.map((pl) => ({ years: pl.years, pct: pl.pct, down: p.price_from != null ? Math.round((Number(p.price_from) * pl.pct) / 100) : null }))];
    const payAsked = f.payment_years != null || f.payment_down_pct != null || f.max_down_payment != null;
    if (payAsked && ways.length) {
      const possible = ways.some((w) =>
        (f.payment_years == null || w.years == null || w.years >= f.payment_years) &&
        (f.payment_down_pct == null || w.pct == null || w.pct <= f.payment_down_pct + 0.05) &&
        (f.max_down_payment == null || w.down == null || w.down <= f.max_down_payment)
      );
      if (!possible) return null;
    }
    const missing = [
      hasTypes && !types.length && "type",
      (f.price_min != null || f.price_max != null) && p.price_from == null && "price",
      (f.area_min != null || f.area_max != null) && "area",
      (f.bedrooms_min != null || f.bedrooms_max != null) && !beds.length && "bedrooms",
      f.max_installment != null && "installment",
      (f.max_down_payment != null || f.payment_down_pct != null) && !plans.length && p.down_pct_min == null && "down",
      f.payment_years != null && !plans.length && p.years_max == null && "years"
    ].filter(Boolean);
    return missing.length ? missing : null;
  }
  let best = null;
  for (const u of all) {
    if (hasTypes && u.type && !f.property_types.includes(u.type)) continue;
    if (f.area_min != null && u.area != null && u.area < f.area_min) continue;
    if (f.area_max != null && u.area != null && u.area > f.area_max) continue;
    if (f.bedrooms_min != null && roomsOf(u) != null && roomsOf(u) < f.bedrooms_min) continue;
    if (f.bedrooms_max != null && f.bedrooms_min != null && f.bedrooms_max !== f.bedrooms_min && roomsOf(u) != null && roomsOf(u) > f.bedrooms_max) continue;
    if (f.price_max != null && u.price != null && u.price > f.price_max) continue;
    if (f.price_min != null && u.price != null && u.price < f.price_min) continue;
    const mo = u.monthly ?? u.monthly_est;
    if (f.max_installment != null && mo != null && mo > f.max_installment) continue;
    const own = { years: u.years, down: u.down, pct: u.down != null && u.price ? (u.down / u.price) * 100 : null };
    const ways = [own, ...plans.map((pl) => ({ years: pl.years, pct: pl.pct, down: u.price != null ? Math.round((u.price * pl.pct) / 100) : null }))];
    const payAsked = f.payment_years != null || f.payment_down_pct != null || f.max_down_payment != null;
    const payWays = ways.filter((w) =>
      (f.payment_years == null || w.years == null || w.years >= f.payment_years) &&
      (f.payment_down_pct == null || w.pct == null || w.pct <= f.payment_down_pct + 0.05) &&
      (f.max_down_payment == null || w.down == null || w.down <= f.max_down_payment)
    );
    if (payAsked && !payWays.length) continue;
    const baseMiss = [
      hasTypes && !u.type && "type",
      (f.area_min != null || f.area_max != null) && u.area == null && "area",
      (f.bedrooms_min != null || f.bedrooms_max != null) && roomsOf(u) == null && "bedrooms",
      (f.price_min != null || f.price_max != null) && u.price == null && "price",
      f.max_installment != null && mo == null && "installment"
    ].filter(Boolean);
    const payCandidates = payAsked ? payWays : [{}];
    for (const w of payCandidates) {
      const miss = [
        ...baseMiss,
        f.payment_years != null && w.years == null && "years",
        (f.payment_down_pct != null && w.pct == null || f.max_down_payment != null && w.down == null) && "down"
      ].filter(Boolean);
      if (miss.length && (!best || miss.length < best.length)) best = miss;
    }
  }
  return best;
}

/** One project's result: its facts, the offers that fit (at most 5, the count of all), and its free text when it has no unit details. */
function card(g, { lang, numbers }) {
  const p = g.project;
  const en = lang === "en";
  const L = (ar, e) => (en ? e : ar);
  const delivery = p.delivery_year ? `${p.delivery_quarter ? `Q${p.delivery_quarter} ` : ""}${p.delivery_year}` : p.delivery_raw || null;
  const facts = [
    p.area_acres != null && [L("المساحة", "Size"), `${Number(p.area_acres)} ${L("فدان", "feddan")}`],
    (p.bedroom_options || []).length && [L("الغرف", "Bedrooms"), p.bedroom_options.join(" · ")],
    p.down_pct_min != null && [L("أقل مقدم", "Lowest down payment"), `${Number(p.down_pct_min)}%`],
    p.years_max != null && [L("أطول تقسيط", "Longest term"), `${Number(p.years_max)} ${L("سنين", "years")}`],
    p.discount_pct != null && [L("خصم", "Discount"), `${Number(p.discount_pct)}%`],
    (p.property_types || []).length && [L("النوع", "Types"), p.property_types.map((t) => typeLabel(t, lang)).join(" · ")]
  ].filter(Boolean).map(([label, value]) => ({ label, value }));
  const offers = g.offers.slice(0, MAX_OFFERS_SHOWN).map((u) => ({
    type: typeLabel(u.type, lang), area: u.area, floor: u.floor, bedrooms: u.bedrooms, price: u.price, down: u.down, monthly: u.monthly ?? u.monthly_est, years: u.years, discount_pct: u.discount_pct
  }));
  const free = g.offers_total ? null : freeText(p.notes, numbers);
  const Answer = require("./projectAnswer");
  const clientText = g.offers_total
    ? Answer.clientText(g.offers.slice(0, MAX_OFFERS_SHOWN).map((unit) => ({ project: p, unit })), lang)
    : [p.name_en || p.name, p.price_from != null ? `${L("يبدأ من", "from")} ${Number(p.price_from).toLocaleString("en-US")} ${L("جنيه", "EGP")}` : null].filter(Boolean).join(": ");
  return {
    id: p.id,
    name: p.name,
    name_en: p.name_en || null,
    developer: p.developer_name || null,
    place: [p.district, p.city].filter(Boolean).join(" · "),
    governorate: p.governorate || null,
    status: p.status,
    delivery,
    price_from: p.price_from != null ? Number(p.price_from) : null,
    cover_url: p.cover_url ? require("../lib/supabase").photoUrl(p.cover_url) : null,
    facts,
    // The raw figures for the card's key numbers (the same values as the facts above).
    stats: {
      bedrooms: (p.bedroom_options || []).map(Number),
      down_pct: p.down_pct_min != null ? Number(p.down_pct_min) : null,
      years: p.years_max != null ? Number(p.years_max) : null,
      acres: p.area_acres != null ? Number(p.area_acres) : null,
      types: (p.property_types || []).map((t) => typeLabel(t, lang))
    },
    discount_pct: p.discount_pct != null ? Number(p.discount_pct) : null,
    offers,
    offers_total: g.offers_total,
    free_text: free,
    matched: g.matched || [],
    client_text: clientText,
    updated_at: p.updated_at
  };
}

/**
 * The catalogue list in the same card shape as the results: the website's and the app's catalogue filters (place id, features, developer, bedrooms, price up to,
 * words, archived) with no "something must be asked" rule, 20 a page by name. Each card also carries units (active units) and plans (payment plans).
 * → { total_projects, page, pages, per_page, projects: [card + { units, plans, archived }] }
 */
async function browse(pool, actor, opts = {}) {
  const Catalogue = require("./catalogue");
  const r = await Catalogue.listProjectsPage(pool, actor, opts);
  const lang = actor.preferred_lang === "en" ? "en" : "ar";
  return {
    total_projects: r.total,
    page: r.page,
    pages: r.pages,
    per_page: 20,
    projects: r.items.map((row) => ({
      ...card({ project: { ...row, developer_name: lang === "en" ? row.developer_name_en || row.developer_name_ar : row.developer_name_ar || row.developer_name_en }, offers: [], offers_total: 0, matched: [] }, { lang, numbers: [] }),
      units: row.units,
      plans: row.plans,
      offers_count: row.offers,
      archived: Boolean(row.archived_at)
    }))
  };
}

// The filters a chip stands for (a chip can be dropped with ?drop=place,area,price,down,inst).
const DROPS = { place: ["locations", "places", "place_terms"], type: ["property_types"], area: ["area_min", "area_max"], price: ["price_min", "price_max"], down: ["max_down_payment", "payment_down_pct"], years: ["payment_years"], inst: ["max_installment"], beds: ["bedrooms_min", "bedrooms_max"], features: ["features"] };

/**
 * The results of a question as the website and the app both ask for them: the question's filters (minus dropped chips), the page's explicit
 * filters over them, then search(). query: { q, sort, page, per, drop, pmin, pmax, amin, amax, dmax, imax, bed }.
 * → { chips: [{ key, value }], dropped, filters, ...search result }
 */
async function fromQuery(pool, broker, query = {}, { AI = null, paidByCaller = false, voicePaid = false } = {}) {
  const Q = require("../domain/searchQuery");
  const SearchLink = require("../domain/searchLink");
  const q = String(query.q || "").trim().slice(0, 500);
  const t0 = Date.now();
  // A link back to an earlier results page (?f=) carries the reading: nothing is read or logged again. A new question is read by the AI first
  // and by the parser second (services/search.js parseRequest: the AI's reading is used when it answers, the parser's when it does not or the
  // switch or credit is off); both readings and their differences go to the search log (channel "ask") and the parser learns from the AI.
  let parse = null;
  let base = query.f ? SearchLink.decodeFilters(String(query.f)) : null;
  const ViewGuard = require("../lib/viewGuard");
  if (!base) {
    const Search = require("./search");
    const Switches = require("./aiSwitches");
    const lang = broker.preferred_lang === "en" ? "en" : "ar";
    const parseCtx = ViewGuard.active() ? { lang } : { pool, AI, broker, lang, voicePaid };
    parse = await Search.parseRequest(AI, { text: q, ctx: parseCtx, aiAllowed: Boolean(AI) && (await Switches.isOn(pool, broker.agency_id, "search_ai").catch(() => false)), neverCharge: paidByCaller }).catch(() => null);
    base = parse ? parse.parsed.filters : Q.fallbackParse(q).filters;
  }
  const token = SearchLink.encodeFilters(base);
  const f = JSON.parse(JSON.stringify(base));
  const dropped = String(query.drop || "").split(",").filter((k) => DROPS[k]);
  for (const k of dropped) for (const key of DROPS[k]) f[key] = Array.isArray(f[key]) ? [] : null;
  const explicit = {};
  for (const k of [...Object.keys(EXPLICIT), "bed"]) if (query[k] !== undefined && query[k] !== "") explicit[k] = query[k];
  const filters = mergeExplicit(f, explicit);
  // A chip reads the place's name, not its internal key.
  const named = (p) => ({ ...p, key: require("../domain/places").placeName(p.kind, p.key)?.[broker.preferred_lang === "en" ? "en" : "ar"] ?? p.key });
  const chips = Object.entries(DROPS)
    .filter(([k]) => !dropped.includes(k))
    .map(([k, keys]) => [k, Object.fromEntries(keys.map((key) => [key, filters[key]]).filter(([, v]) => (Array.isArray(v) ? v.length : v != null)))])
    .filter(([, v]) => Object.keys(v).length)
    .map(([key, value]) => ({ key, value: value.places ? { ...value, places: value.places.map(named) } : value }));
  const lang = broker.preferred_lang === "en" ? "en" : "ar";
  const r = await search(pool, broker.agency_id, filters, { sort: query.sort, page: query.page, perPage: query.per, incompletePage: query.inc_page, q, lang, developer: /^[0-9a-f-]{36}$/i.test(query.dev || "") ? query.dev : null, unitsOnly: query.units === "1" });
  let logId = null;
  if (parse && !ViewGuard.active()) {
    const SearchLog = require("./searchLog");
    logId = await SearchLog.record(pool, { broker, channel: "ask", text: q, parse: { ...parse, timings: { parseMs: parse.ms } }, startedAt: t0, used: filters, total: r.total_projects, ids: r.projects.map((p) => p.id) });
    if (logId && AI) require("./searchShadow").schedule(pool, AI, { logId, text: q, parse });
  }
  // Links back to a results page carry the first search's log id (sl), so what the broker does next belongs to that search.
  if (!logId && /^[0-9a-f-]{36}$/i.test(String(query.sl || ""))) logId = String(query.sl);
  return { token, log_id: logId, read: parse ? { source: parse.source, disagree: parse.disagree || [] } : { source: "link", disagree: [] }, chips, dropped, filters: { price_min: filters.price_min ?? null, price_max: filters.price_max ?? null, area_min: filters.area_min ?? null, area_max: filters.area_max ?? null, max_down_payment: filters.max_down_payment ?? null, max_installment: filters.max_installment ?? null, bedrooms: filters.bedrooms_min ?? null }, ...r };
}

module.exports = { search, browse, fromQuery, mergeExplicit, SORTS, EXPLICIT, DROPS };
