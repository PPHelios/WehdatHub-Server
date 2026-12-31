// domain/publicUnit.js — The allowlist serializer for public unit pages (pure).
// Only the fields named in PUBLIC_FIELDS leave the server; every text comes from describe.js client-safe
// pieces (factLines, never internalLines), so owner, notes, commission, co-broker, ids and raw text cannot
// appear, whatever the row holds.
"use strict";

const { highlightsFor } = require("./brochure");

const Describe = require("./describe");
const ClientPlans = require("./clientPlans");

const PUBLIC_FIELDS = ["code", "lang", "status", "headline", "price", "facts", "features", "summary", "images", "agency", "contact", "plans", "project", "og"];
const MAX_IMAGES = 15;

const strip = (s) => String(s || "").replace(/[*`_]/g, "").trim();
const httpsOnly = (u) => (typeof u === "string" && /^https:\/\/[^\s"'<>]+$/.test(u) ? u : null);
const phoneOf = (b) => {
  const p = String(b?.contact_phone || b?.phone_normalized || b?.phone_number || "").replace(/[^\d+]/g, "");
  return p ? (p.startsWith("+") ? p : `+${p}`) : null;
};

/** The broker a client may call: name and phone only. */
// A deactivated sharing broker: the agency's own number, so the client still has someone to call.
const contactOf = (broker, agency = null) => (broker ? { name: broker.name || null, phone: phoneOf(broker) } : agency?.phone ? { name: agency.name || null, phone: agency.phone } : null);

/** Clean, non-repeating spec summary for link previews (no emojis, no price/type/compound duplication). */
function ogDescription(listing, lang, delivery = null) {
  const en = lang === "en";
  const parts = [
    Describe.areaLabel(listing, lang),
    Describe.bedsLabel(listing, lang),
    Describe.bathsLabel(listing, lang),
    Describe.floorShortLabel(listing, lang),
    Describe.finishingLabel(listing, lang),
    Describe.furnishingLabel(listing, lang),
    listing.is_ready === true && listing.listing_type !== "rent" ? (en ? "Ready to move" : "استلام فوري") : delivery ? `${en ? "Delivery" : "التسليم"} ${delivery}` : null
  ].filter(Boolean);
  if (parts.length) return parts.join(" · ").slice(0, 180);
  // Fallback when only compound/type/price are known.
  return strip(Describe.compactLine({ ...listing, confirmed_at: null }, lang).replace(/^`[^`]*`\s*·\s*/, "")).slice(0, 180);
}

/**
 * @param {Object} listing - the stored row (anything may be in it)
 * @param {Object} opts - { agency, broker (who shared), images: [{ url }], lang, project ({ name, name_en, delivery_year,
 *   delivery_quarter }: the catalogue project, C7), materials (the project's client-visible links only) }
 * @returns {Object} exactly PUBLIC_FIELDS
 */
function toPublicUnit(listing, { agency = {}, broker = null, images = [], lang = "ar", project = null, materials = [] } = {}) {
  const en = lang === "en";
  const [headline, ...lines] = Describe.factLines(listing, lang).map(strip);
  const facts = lines.filter((x) => !x.startsWith("💰")); // the price has its own field
  const summaryRaw = Describe.cleanSummary(en ? listing.details?.summary_en : listing.details?.clean_summary, listing);
  const summary = summaryRaw && (!en || !/[؀-ۿ]/.test(summaryRaw)) ? summaryRaw.slice(0, 600) : null;
  const price = Describe.priceLabel(listing, lang);
  const imgs = images.map((i) => httpsOnly(i.url)).filter(Boolean).slice(0, MAX_IMAGES);
  const pubProject = project ? publicProject(project, materials, lang) : null;
  const out = {
    code: String(listing.code),
    lang: en ? "en" : "ar",
    status: listing.status === "active" ? "active" : "unavailable",
    headline: headline.replace(/^🏠\s*/, ""),
    price,
    facts,
    features: Describe.featureLabels(listing, lang),
    summary,
    images: imgs,
    agency: { name: agency.name || null, logo_url: httpsOnly(agency.logo_url), phone: agency.phone || null },
    contact: contactOf(broker, agency),
    // C7: the plans with their numbers (no source, ids or notes) and the project's name, delivery and client links.
    plans: listing.status === "active" ? ClientPlans.clientPlans(listing, lang) : [],
    project: pubProject,
    og: {
      title: [headline.replace(/^🏠\s*/, ""), price, String(agency.name || "").trim()].filter(Boolean).join(" · "),
      description: ogDescription(listing, lang, pubProject?.delivery || null),
      image: imgs[0] || null
    }
  };
  return out;
}

/** A catalogue project as a client sees it: never the developer's contacts, notes or internal links. */
function publicProject(p, materials, lang) {
  const delivery = p.delivery_year ? `${p.delivery_quarter ? `Q${p.delivery_quarter} ` : ""}${p.delivery_year}` : null;
  return {
    name: (lang === "en" ? p.name_en || p.name : p.name) || null,
    delivery,
    // C6: the manager's saved highlight lines only (never the brochure facts or AI suggestions).
    highlights: highlightsFor(p.highlights, lang).slice(0, 5),
    links: materials.map((m) => ({ label: String(m.label || "").slice(0, 80), url: httpsOnly(m.url), kind: m.kind || "other" })).filter((m) => m.url && m.label).slice(0, 8)
  };
}

/** What a page for an unavailable (sold, archived) unit may say: nothing but that. */
function unavailable(listing, { agency = {}, lang = "ar" } = {}) {
  return toPublicUnit({ code: listing.code, status: "sold", property_type: listing.property_type, listing_type: listing.listing_type }, { agency, lang });
}

module.exports = { PUBLIC_FIELDS, MAX_IMAGES, toPublicUnit, unavailable, contactOf };
