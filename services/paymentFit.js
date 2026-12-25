// services/paymentFit.js — "By client's budget": the EGP sale units the person may see and share whose down payment and
// monthly installment fit what the client can pay, then those within 15% of it.
"use strict";

const Vis = require("../lib/visibility");
const Authz = require("../lib/authz");
const F = require("../lib/financials");
const PaymentMath = require("../domain/paymentMath");
const ClientPlans = require("../domain/clientPlans");
const Source = require("./paymentOffersSource");
const Catalogue = require("./catalogue");

const PAGE = 20;
const NEAR = 1.15;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Every way to pay one unit: its developer plans, or its resale numbers when they are all known. */
function optionsOf(listing, price, now) {
  const plans = (Source.ownResale(listing) ? [] : listing.payment_terms?.plans || []).filter(ClientPlans.usable).slice(0, ClientPlans.MAX_PLANS);
  const delivery = F.planDeliveryMonths(listing, now);
  if (plans.length) {
    return plans.map((p) => {
      const plan = F.planInput(p, listing);
      const result = F.computePlan(price, ClientPlans.withTerms(p, listing, now), { start: now, delivery });
      return { title: String(p.name || "").slice(0, 80) || null, plan, years: plan.years, result, down: result.ok ? result.down : null };
    });
  }
  if (listing.inventory_type !== "resale_unit") return [];
  const r = Source.resaleOf(listing);
  if (r.to_owner === null || (r.remaining > 0 && (!r.installment || !r.frequency))) return [];
  const resale = { ...r, installment: r.installment || 0, frequency: r.frequency || undefined, end: r.end || undefined, maintenance: r.maintenance ?? undefined };
  const result = PaymentMath.compute({ price, start: Source.today(now), deliveryMonths: delivery, plan: {}, resale });
  if (!result.ok) return [];
  // Cash needed now: the owner's share, the transfer and club fees and any maintenance still due.
  const down = result.down + result.fees_total + (result.maintenance || 0);
  const years = Math.ceil((result.installments * PaymentMath.STEP_MONTHS[result.frequency]) / 12);
  return [{ title: null, resale, years, result, down }];
}

/**
 * q: { down, installment, frequency (monthly), years?, project?, type?, lead?, page? }.
 * @returns {{ fits, near, total, page } | { error, field? }} total counts both lists; a page runs through fits, then near.
 */
async function fit(db, actor, q = {}, { now = new Date() } = {}) {
  if (Authz.isDataEntry(actor)) return { error: "forbidden" };
  const bad = (field) => ({ error: "invalid", field });
  const down = Source.number(q.down);
  const installment = Source.number(q.installment);
  if (down === null || Number.isNaN(down)) return bad("down");
  if (installment === null || Number.isNaN(installment)) return bad("installment");
  const frequency = q.frequency || "monthly";
  if (!PaymentMath.STEP_MONTHS[frequency]) return bad("frequency");
  const years = Source.number(q.years, PaymentMath.MAX_YEARS);
  if (Number.isNaN(years)) return bad("years");
  if (q.project && !UUID.test(String(q.project))) return bad("project");
  if (q.lead && !(await Source.leadFor(db, actor, q.lead))) return { error: "lead_not_found" };
  const budget = Math.floor(installment / PaymentMath.STEP_MONTHS[frequency]);
  const { rows } = await db.query(
    `SELECT * FROM listings WHERE ${Vis.units("listings")} AND agency_id = $1 AND status = 'active' AND is_private IS NOT TRUE
       AND compound_state IS DISTINCT FROM 'needs_fix' AND listing_type IS DISTINCT FROM 'rent' AND price_value > 0
       AND coalesce(details->>'currency', 'EGP') = 'EGP' AND ($2::uuid IS NULL OR project_id = $2) AND ($3::text IS NULL OR property_type = $3)
     ORDER BY updated_at DESC LIMIT 5000`,
    [actor.agency_id, q.project || null, q.type ? String(q.type) : null]
  );
  const found = [];
  // Delivery dates inherited from a phase or project, read once per pair.
  const inherited = new Map();
  for (let listing of rows) {
    if (listing.project_id && !listing.delivery_year) {
      const key = `${listing.project_id}|${listing.phase_id || ""}`;
      if (!inherited.has(key)) inherited.set(key, (await Catalogue.withDelivery(db, listing)).delivery_fallback);
      listing = { ...listing, delivery_fallback: inherited.get(key) };
    }
    const price = Source.priceOf(listing);
    let best = null;
    for (const o of optionsOf(listing, price, now)) {
      if (!o.result.ok || (years !== null && o.years > years)) continue;
      if (o.down > down * NEAR || o.result.monthly > budget * NEAR) continue;
      const over = { down: Math.max(0, o.down - down), monthly: Math.max(0, o.result.monthly - budget) };
      const share = (x, of) => (x ? (of ? x / of : Infinity) : 0);
      const rank = share(over.down, down) + share(over.monthly, budget);
      if (!best || rank < best.rank) best = { ...o, over, rank };
    }
    if (!best) continue;
    const r = best.result;
    found.push({
      rank: best.rank,
      card: {
        code: listing.code,
        title: Source.headlineOf(listing, actor.preferred_lang === "en" ? "en" : "ar"),
        price,
        currency: "EGP",
        option: { title: best.title, ...(best.resale ? { resale: best.resale } : { plan: best.plan }) },
        result: { down: best.down, installment: r.installment, monthly: r.monthly, installments: r.installments, first12: r.first12 },
        over: best.over
      }
    });
  }
  // Fits first, the dearest (closest to the budget) on top; then the near ones by the smallest overrun.
  found.sort((a, b) => a.rank - b.rank || b.card.price - a.card.price);
  const page = Math.max(1, Math.min(parseInt(q.page, 10) || 1, 10000));
  const shown = found.slice((page - 1) * PAGE, page * PAGE);
  return {
    fits: shown.filter((x) => x.rank === 0).map((x) => x.card),
    near: shown.filter((x) => x.rank !== 0).map((x) => x.card),
    total: found.length,
    page
  };
}

module.exports = { fit };
