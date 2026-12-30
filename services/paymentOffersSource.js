// services/paymentOffersSource.js — What the payment calculator starts from (a unit's or a project's approved plans, the
// developer's rules and fees) and the quote: the numbers of up to 3 options, worked here from checked input
// (domain/paymentMath.js), and which of them step outside the rules. Used by the website and api/paymentOffers.js.
"use strict";

const Vis = require("../lib/visibility");
const Authz = require("../lib/authz");
const F = require("../lib/financials");
const PaymentMath = require("../domain/paymentMath");
const ClientPlans = require("../domain/clientPlans");
const Text = require("../domain/paymentOfferText");
const PublicUnit = require("../domain/publicUnit");
const { unitTypes } = require("../domain/unitTypes");
const { CURRENCIES } = require("../domain/fx");
const { parseResale } = require("../domain/resaleText");
const Catalogue = require("./catalogue");
const Store = require("../lib/listingStore");
const PlanRules = require("./planRules");
const Leads = require("./leads");
const Card = require("../domain/leadCard");
const Stages = require("../domain/leadStages");

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_MONEY = 1e10;
const MAX_MILESTONES = 24;
const MAX_FEES = 20;
const bad = (field) => ({ error: "invalid", field });
const today = (now = new Date()) => Stages.toCairoLocal(now).slice(0, 10);
const dateOf = (d) => (d ? Stages.toCairoLocal(new Date(d)).slice(0, 10) : null);
const currencyOf = (l) => (CURRENCIES.includes(l?.details?.currency) ? l.details.currency : "EGP");
const priceOf = (l) => (Math.round(Number(l?.price_value)) > 0 ? Math.round(Number(l.price_value)) : null);
const amount = (v) => (Number(v) > 0 ? Math.round(Number(v)) : 0);

/** A form or JSON number: null when blank, NaN when it is not a plain number from 0 to max. */
function number(v, max = MAX_MONEY) {
  const n = typeof v === "number" ? v : typeof v === "string" || v === null || v === undefined ? Catalogue.num(v) : NaN;
  if (n === null) return null;
  return Number.isFinite(n) && n >= 0 && n <= max ? n : NaN;
}

/** The unit by its code, as the actor may see it (any status), or null. */
async function unitByCode(db, actor, code) {
  const { rows } = await db.query(`SELECT * FROM listings WHERE ${Vis.units("listings")} AND agency_id = $1 AND code_norm = upper($2) AND status <> 'deleted'`, [actor.agency_id, String(code || "").trim()]);
  return rows[0] || null;
}

async function projectById(db, actor, id) {
  if (!UUID.test(String(id || ""))) return null;
  const { rows } = await db.query("SELECT p.*, d.name AS developer_label FROM projects p LEFT JOIN developers d ON d.id = p.developer_id WHERE p.id = $1 AND p.agency_id = $2", [id, actor.agency_id]);
  return rows[0] || null;
}

const rulesOf = (project) => {
  const r = project?.plan_rules || {};
  return {
    min_down_payment_pct: r.min_down_payment_pct ?? null,
    max_years: r.max_years ?? null,
    max_discount_pct: r.max_discount_pct ?? null,
    frequencies: Array.isArray(r.frequencies) ? r.frequencies : [],
    maintenance_pct: r.maintenance_pct ?? null,
    maintenance_due: r.maintenance_due ?? null
  };
};

/** The developer's optional fees (those a unit feature allows) and the plans' own fees, each with a key to pick it by. */
function feeList(project, plans, featureKeys) {
  const out = PlanRules.visibleFees(project?.plan_rules?.optional_fees || [], featureKeys).map((f, i) => ({ key: `r${i}`, label: String(f.label).slice(0, 60), amount: Math.round(Number(f.amount) || 0), due: f.due || "delivery", currency: "EGP" }));
  for (const p of plans) {
    p.fees = [];
    for (const f of p.raw.extra_fees || []) {
      if (!f?.label || !(Number(f.amount) > 0)) continue;
      const fee = { label: String(f.label).slice(0, 60), amount: Math.round(Number(f.amount)), due: PlanRules.DUE.includes(f.due) ? f.due : null, currency: CURRENCIES.includes(f.currency) ? f.currency : "EGP" };
      let same = out.find((x) => x.label === fee.label && x.amount === fee.amount && x.currency === fee.currency);
      if (!same) out.push((same = { key: `p${out.length}`, ...fee }));
      p.fees.push(same.key);
    }
  }
  return out;
}

/** A resale unit's own numbers; null where nothing is stored (never guessed). */
function resaleOf(l) {
  const d = l.details || {};
  const price = priceOf(l);
  const remaining = amount(l.remaining_amount);
  const installment = amount(l.installment_value);
  const paid = amount(l.down_payment_value);
  const owes = remaining > 0 || installment > 0;
  const transfer = amount(d.transfer_fee);
  const club = amount(d.club_fee);
  const upfront = amount(d.total_upfront_cash);
  const toOwner = upfront ? Math.max(0, upfront - transfer - club) : !owes ? price : paid ? paid + amount(d.over_price) : null;
  return {
    to_owner: toOwner,
    transfer_fee: transfer,
    club_fee: club,
    remaining,
    installment: installment || null,
    frequency: PaymentMath.STEP_MONTHS[l.payment_frequency] ? l.payment_frequency : null,
    end: l.installments_end
      ? (l.installments_end instanceof Date
        ? `${l.installments_end.getFullYear()}-${String(l.installments_end.getMonth() + 1).padStart(2, "0")}-${String(l.installments_end.getDate()).padStart(2, "0")}`
        : String(l.installments_end).slice(0, 10))
      : null,
    paid: paid || null,
    maintenance: d.maintenance_paid === true ? 0 : amount(d.maintenance_fee) || null
  };
}

/** Numbers written in the description that the unit's own fields lack; null when there is nothing to add. */
function foundResale(l) {
  const read = parseResale([l.raw_text, l.details?.clean_summary].filter(Boolean).join("\n"));
  const out = {};
  for (const [key, column] of Object.entries(FOUND_COLUMNS)) if (read[key] && !amount(l[column])) out[key] = read[key];
  if (out.installment && read.frequency) out.frequency = read.frequency;
  return Object.keys(out).length ? out : null;
}
const FOUND_COLUMNS = { paid: "down_payment_value", remaining: "remaining_amount", installment: "installment_value" };

/** A resale with its own numbers stays one, also when it is linked to a developer project whose plans follow its units. */
const ownResale = (l) => l.inventory_type === "resale_unit" && Object.values(FOUND_COLUMNS).some((column) => amount(l[column]));

/** Saves what the description states into the unit's empty fields (never over a number, never from the request). */
async function fillResale(db, actor, code) {
  const listing = await unitByCode(db, actor, code);
  if (!listing) return { error: "not_found" };
  const found = listing.inventory_type === "resale_unit" ? foundResale(listing) : null;
  if (!found) return { error: "not_found" };
  const patch = Object.fromEntries(Object.entries(FOUND_COLUMNS).filter(([key]) => found[key]).map(([key, column]) => [column, found[key]]));
  if (found.frequency) patch.payment_frequency = found.frequency;
  const out = await Store.applyListingPatch(db, actor, { listing, patch });
  if (out.forbidden) return { error: "forbidden" };
  if (out.conflict) return { error: "invalid", field: "input" };
  return { ok: true };
}

/** Everything about the unit or project the calculator needs, kept on the server (the rows stay out of the answer). */
async function load(db, actor, { unit = null, project = null } = {}, { now = new Date() } = {}) {
  if (Authz.isDataEntry(actor)) return { error: "forbidden" };
  if (unit) {
    let listing = await unitByCode(db, actor, unit);
    if (!listing) return { error: "not_found" };
    if (listing.listing_type === "rent") return { error: "rent" };
    if (listing.status !== "active") return { error: "not_active" };
    listing = await Catalogue.withDelivery(db, listing);
    const proj = listing.project_id ? await projectById(db, actor, listing.project_id) : null;
    const delivery = F.planDeliveryMonths(listing, now);
    const plans = (listing.payment_terms?.plans || []).filter(ClientPlans.usable).slice(0, ClientPlans.MAX_PLANS).map((p, i) => ({ key: `u${i}`, raw: p, name: String(p.name || (Number(p.years) ? `${p.down_payment_pct ?? 0}% / ${p.years}y` : "Cash")).slice(0, 80), phase: null, delivery_months: delivery, plan: F.planInput(p, listing) }));
    const text = listing.inventory_type === "resale_unit" ? foundResale(listing) : null;
    const own = ownResale(listing);
    if (own) plans.length = 0;
    const developer = !own && (listing.inventory_type !== "resale_unit" || plans.some((p) => p.raw.source === "project"));
    const resale = !plans.length && !developer ? resaleOf(listing) : null;
    // Installments with no balance would leave the balance out of the client's total: nothing can be sent until it is saved.
    if (resale && !resale.remaining && (resale.installment || text?.remaining || text?.installment)) resale.to_owner = null;
    // A resale's plan is fixed: the developer's optional fees are not added to it.
    const fees = resale ? [] : feeList(proj, plans, new Set(listing.feature_keys || []));
    return {
      kind: "unit", listing, project: proj, developer, resale, plans, fees,
      found: resale && Authz.canEdit(actor, listing) ? text : null,
      price: priceOf(listing), currency: currencyOf(listing), delivery,
      price_date: dateOf(listing.confirmed_at || proj?.prices_updated_at || listing.updated_at)
    };
  }
  const proj = await projectById(db, actor, project);
  if (!proj) return { error: "not_found" };
  const units = await Catalogue.availableUnits(db, actor, proj.id, { anyCurrency: true });
  const { rows } = await db.query(
    `SELECT pp.*, h.name AS phase_name, h.delivery_year AS phase_year, h.delivery_quarter AS phase_quarter
     FROM project_plans pp LEFT JOIN project_phases h ON h.id = pp.phase_id
     WHERE pp.project_id = $1 AND pp.agency_id = $2 AND pp.exception_status <> 'needs_approval' ORDER BY pp.position, pp.created_at LIMIT $3`,
    [proj.id, actor.agency_id, ClientPlans.MAX_PLANS]
  );
  const delivery = F.planDeliveryMonths(proj, now);
  const plans = rows.map((r) => {
    const stored = Catalogue.unitPlan(r, proj);
    return {
      key: `u${r.id}`, raw: stored, name: r.name, phase: r.phase_name || null,
      delivery_months: F.planDeliveryMonths({ delivery_fallback: [{ delivery_year: r.phase_year, delivery_quarter: r.phase_quarter }, proj] }, now),
      plan: F.planInput(stored)
    };
  });
  const fees = feeList(proj, plans, new Set(units.flatMap((u) => u.feature_keys || [])));
  // One price page, one currency: the units' own (EGP when they are mixed).
  const currencies = [...new Set(units.map(currencyOf))];
  const currency = currencies.length === 1 ? currencies[0] : "EGP";
  const priced = units.filter((u) => currencyOf(u) === currency);
  const prices = priced.map(priceOf).filter(Boolean);
  return {
    kind: "project", listing: null, project: proj, developer: true, resale: null, plans, fees, units, priced,
    price: null, min_price: prices.length ? Math.min(...prices) : null, currency, delivery, price_date: dateOf(proj.prices_updated_at || proj.updated_at)
  };
}

/** The lead by reference, only if the actor may see it. */
const leadFor = (db, actor, ref) => Leads.getLead(db, actor, String(ref).trim());

const headlineOf = (listing, lang) => PublicUnit.toPublicUnit(listing, { lang }).headline;

/**
 * GET /payment/source. input: { unit? (code), project? (id), lead? (reference), lang? }.
 * @returns the calculator's starting facts, or { error: "not_found"|"rent"|"not_active"|"forbidden"|"lead_not_found" }.
 */
async function source(db, actor, input = {}, { now = new Date() } = {}) {
  const s = await load(db, actor, input, { now });
  if (s.error) return s;
  let lead = null;
  if (input.lead) {
    const l = await leadFor(db, actor, input.lead);
    if (!l) return { error: "lead_not_found" };
    lead = { ref: Card.refLabel(l.ref), name: l.name || null };
  }
  const lang = (input.lang || actor.preferred_lang) === "en" ? "en" : "ar";
  const nameOf = (p) => (lang === "en" ? p.name_en || p.name : p.name);
  return {
    kind: s.kind,
    ...(s.kind === "unit"
      ? { unit: { code: s.listing.code, title: headlineOf(s.listing, lang), price: s.price, currency: s.currency, property_type: s.listing.property_type, resale: s.resale, ...(s.found ? { found: s.found } : {}) } }
      : {}),
    ...(s.project ? { project: { id: s.project.id, name: nameOf(s.project) } } : {}),
    ...(lead ? { lead } : {}),
    currency: s.currency,
    delivery_months: s.delivery,
    start: today(now),
    price_date: s.price_date,
    plans: s.plans.map((p) => ({ key: p.key, name: p.name, phase: p.phase, approved: true, delivery_months: p.delivery_months, fees: p.fees, plan: p.plan })),
    rules: rulesOf(s.kind === "unit" && s.resale ? null : s.project),
    fees: s.fees,
    ...(s.kind === "project"
      ? {
          units: s.units.map((u) => ({ code: u.code, title: headlineOf({ ...u, project_id: s.project.id }, lang), price: priceOf(u), currency: currencyOf(u) })),
          types: unitTypes(s.priced)
        }
      : {}),
    can_approve: Authz.isManager(actor),
    disclaimer: Text.disclaimer(lang),
    disclaimer_short: Text.disclaimerShort(lang)
  };
}

/** The whitelisted plan input of one option, or { error, field }. */
function cleanPlan(raw = {}) {
  if (!raw || typeof raw !== "object") return bad("plan");
  const out = {};
  const limits = { down_payment_pct: 100, down_payment_amount: MAX_MONEY, discount_pct: 100, years: PaymentMath.MAX_YEARS, delivery_pct: 100, maintenance_pct: 100, maintenance_splits: 360 };
  for (const [key, max] of Object.entries(limits)) {
    const n = number(raw[key], max);
    if (Number.isNaN(n)) return bad(key);
    if (n !== null) out[key] = n;
  }
  if (out.maintenance_pct === undefined) out.maintenance_pct = null;
  if (raw.frequency) {
    if (!PlanRules.FREQUENCIES.includes(raw.frequency)) return bad("frequency");
    out.frequency = raw.frequency;
  } else out.frequency = "quarterly";
  if (raw.maintenance_due) {
    if (!PlanRules.DUE.includes(raw.maintenance_due)) return bad("maintenance_due");
    out.maintenance_due = raw.maintenance_due;
  }
  const milestones = raw.milestones ?? [];
  if (!Array.isArray(milestones) || milestones.length > MAX_MILESTONES) return bad("milestones");
  out.milestones = [];
  for (const m of milestones) {
    const pct = number(m?.pct, 100);
    const after = number(m?.due_after_months, 360);
    if (pct === null || Number.isNaN(pct) || Number.isNaN(after)) return bad("milestones");
    out.milestones.push({ pct, due_after_months: Math.round(after || 0), ...(m.label ? { label: String(m.label).slice(0, 60) } : {}) });
  }
  return { plan: out };
}

function cleanResale(raw = {}) {
  const out = {};
  for (const key of ["to_owner", "transfer_fee", "club_fee", "remaining", "installment", "maintenance"]) {
    const n = number(raw?.[key]);
    if (Number.isNaN(n)) return bad(key);
    if (n !== null) out[key] = n;
  }
  if (out.to_owner === undefined) return bad("to_owner");
  out.remaining = out.remaining || 0;
  out.installment = out.installment || 0;
  if (raw.frequency) {
    if (!PlanRules.FREQUENCIES.includes(raw.frequency)) return bad("frequency");
    out.frequency = raw.frequency;
  }
  if (raw.end) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(raw.end))) return bad("end");
    out.end = String(raw.end);
  }
  return { resale: out };
}

/**
 * What was taken out of, or lowered against, the chosen plan (or, for a custom one, the developer's rules). These change
 * money without changing the terms, so they are checked even when the terms match an approved plan.
 */
function cutReasons(input, approved, rules) {
  const out = [];
  const floor = approved ? approved.plan.maintenance_pct : rules.maintenance_pct;
  if (floor !== null && floor !== undefined && Number(input.maintenance_pct || 0) < Number(floor)) out.push("maintenance");
  if (approved) {
    const before = approved.plan.milestones || [];
    const total = (list) => list.reduce((sum, m) => sum + Number(m.pct || 0), 0);
    if (Number(input.delivery_pct || 0) < Number(approved.plan.delivery_pct || 0)
      || (input.milestones || []).length < before.length || total(input.milestones || []) < total(before) - 1e-9) out.push("terms");
  }
  return out;
}

const sameTerms = (a, b) => ["down_payment_pct", "years", "frequency", "discount_pct"].every((k) => (a[k] || 0) === (b[k] || 0)) && a.down_payment_amount === undefined;

/**
 * The options worked out. body: { unit|project, price?, options: [{ title?, key? (an approved plan), plan, fees: [key], resale? }] }.
 * @returns {{ results, exceptions, options: [{ title, input, result }], price } | { error, field? }}
 */
function quoteFrom(s, body = {}, { now = new Date() } = {}) {
  const asked = body.options;
  if (!Array.isArray(asked) || asked.length < 1 || asked.length > 3) return bad("options");
  if (s.resale && asked.length > 1) return bad("options");
  // A resale's plan cannot be edited: the unit's own numbers and price are used, whatever was sent.
  if (s.resale) body = { price: s.price || (s.resale.to_owner || 0) + (s.resale.remaining || 0) || null, options: [{}] };
  const typed = number(body.price);
  if (Number.isNaN(typed) || typed === 0) return bad("price");
  const price = typed === null ? s.price : Math.round(typed);
  if (!price) return bad("price");
  const listed = s.kind === "unit" ? s.price : s.min_price;
  const options = [];
  const exceptions = [];
  for (const o of body.options) {
    if (!o || typeof o !== "object") return bad("options");
    const keys = o.fees ?? [];
    if (!Array.isArray(keys) || keys.length > MAX_FEES) return bad("fees");
    const fees = [];
    for (const key of new Set(keys)) {
      const f = s.fees.find((x) => x.key === key);
      if (!f) return bad("fees");
      fees.push({ label: f.label, amount: f.amount, currency: f.currency, ...(f.due ? { due: f.due } : {}) });
    }
    const approved = o.key ? s.plans.find((p) => p.key === o.key) : null;
    const delivery = approved ? approved.delivery_months : s.delivery;
    const input = { price, currency: s.currency, start: today(now), deliveryMonths: delivery, plan: {}, fees };
    if (s.resale) {
      const r = cleanResale(s.resale);
      if (r.error) return r;
      input.resale = r.resale;
    } else if (o.resale) {
      // Only a resale unit has resale numbers: sent ones would step around a developer's price and rules.
      return bad("resale");
    } else {
      const p = cleanPlan(o.plan);
      if (p.error) return p;
      input.plan = p.plan;
    }
    const computed = PaymentMath.compute(input);
    // What the buyer takes over, shown beside the figures.
    const result = s.resale && computed.ok
      ? { ...computed, current: { paid: s.resale.paid, remaining: s.resale.remaining, end: s.resale.end } }
      : computed;
    const reasons = [];
    // An approved plan is inside the rules by definition; anything else is checked against them.
    if (result.ok && !input.resale && !s.plans.some((p) => sameTerms(input.plan, p.plan))) {
      const terms = { down_payment_pct: result.down_pct, years: input.plan.years || 0, frequency: input.plan.frequency, discount_pct: input.plan.discount_pct || 0 };
      const rules = s.project?.plan_rules || {};
      reasons.push(...PlanRules.checkPlan(input.plan.years ? rules : { ...rules, frequencies: [] }, terms).reasons);
      // With no discount rule, a developer's discount stops at the chosen plan's (a custom plan: the highest approved).
      if (s.developer && (rules.max_discount_pct ?? null) === null) {
        const cap = approved ? approved.plan.discount_pct || 0 : Math.max(0, ...s.plans.map((p) => p.plan.discount_pct || 0));
        if (terms.discount_pct > cap) reasons.push("discount");
      }
    }
    if (result.ok && !input.resale && s.developer) reasons.push(...cutReasons(input.plan, approved, s.project?.plan_rules || {}));
    if (s.developer && listed && price < listed) reasons.push("price");
    const title = String(o.title || approved?.name || "").trim().slice(0, 80) || null;
    options.push({ title, input, result });
    exceptions.push(reasons);
  }
  return { results: options.map((o) => o.result), exceptions, options, price };
}

/** POST /payment/quote → { results, exceptions } or { error, field? }. */
async function quote(db, actor, body = {}, { now = new Date() } = {}) {
  const s = await load(db, actor, body, { now });
  if (s.error) return s;
  const q = quoteFrom(s, body, { now });
  return q.error ? q : { results: q.results, exceptions: q.exceptions };
}

module.exports = { source, quote, quoteFrom, fillResale, load, leadFor, headlineOf, resaleOf, ownResale, number, today, priceOf };
