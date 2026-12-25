// services/assistantQuery/clients.js — part of services/assistantQuery.js (moved unchanged; use services/assistantQuery.js from outside).
"use strict";

const { cairoDay, cairoMidnight, stageLabel, toCairoLocal } = require("../../domain/leadStages");
const Stages = require("../../domain/leadStages");
const Authz = require("../../lib/authz");
const Vis = require("../../lib/visibility");
const Search = require("../search");
const SearchLink = require("../../domain/searchLink");
const Q = require("../../domain/searchQuery");
const { brokerBars } = require("./common");

async function runClientMatches(pool, actor, routeInfo, text, en) {
  const lang = en ? "en" : "ar";
  const Card = require("../../domain/leadCard");
  const LeadRequests = require("../leadRequests");
  const open = await require("../leadScope").open(pool, actor);
  const { rows } = await pool.query(
    `SELECT s.filters, l.id, l.ref, l.name, l.agency_id, l.assigned_broker_id, b.name AS broker_name, b.team_lead_id AS assignee_team_lead_id
       FROM saved_searches s JOIN leads l ON l.id = s.lead_id AND l.agency_id = s.agency_id
       LEFT JOIN brokers b ON b.id = l.assigned_broker_id AND b.agency_id = l.agency_id
      WHERE ${Vis.leads("l")} AND s.agency_id = $1 AND s.fulfilled_at IS NULL AND l.stage NOT IN ${Stages.CLOSED_SQL}
      ORDER BY l.last_activity_at DESC, s.id LIMIT 300`,
    [actor.agency_id]
  );
  const mine = rows.filter((r) => Authz.canViewLead(actor, r, open)).map((r) => ({ ...r, filters: SearchLink.sanitizeFilters(r.filters) }));
  let fits = () => true;
  let label = "";
  let unit = null;
  if (routeInfo.unitCode) {
    const code = String(routeInfo.unitCode).replace(/-/g, "").toUpperCase();
    unit = (await pool.query(`SELECT l.id, l.code FROM listings l WHERE ${Vis.units("l")} AND l.agency_id = $1 AND upper(replace(l.code, '-', '')) = $2 LIMIT 1`, [actor.agency_id, code])).rows[0] || null;
    label = unit?.code || routeInfo.unitCode;
    const Fx = require("../fx");
    const fx = await Fx.loadRates(pool, actor.agency_id);
    const ok = new Set();
    if (unit) {
      for (const r of mine) {
        const { sql, params } = Search.buildSearchQuery(actor.agency_id, { filters: r.filters }, { onlyIds: [unit.id], limit: 1, fx });
        if ((await pool.query(sql, params)).rows.length) ok.add(r);
      }
    }
    fits = (r) => ok.has(r);
  } else {
    // "مين من الليدز" is the question, not a place to look for.
    const asked = require("../../domain/franco").toArabic(text).replace(/مين\s+(?:(?:من\s+)?(?:ال)?(?:ليدز|عملاء)|بيدور(?:\s+(?:على|علي))?|طالب)\s*/, "");
    const want = Q.fallbackParse(asked)?.filters || {};
    const keys = (f) => (f.places || []).map((p) => `${p.kind}:${p.key}`);
    // A range the request leaves empty is no constraint; the asked range and the request's range must overlap.
    const overlap = (rMin, rMax, wMin, wMax) => (rMax ?? Infinity) >= (wMin ?? 0) && (rMin ?? 0) <= (wMax ?? Infinity);
    const all = (need, have) => !need.length || need.some((k) => have.includes(k));
    // Budgets are compared in EGP, as in search: a dollar or euro amount is converted at the agency's rate, and one with no rate fits no price.
    const fx = await require("../fx").loadRates(pool, actor.agency_id);
    const { toEgp } = require("../../domain/fx");
    const inEgp = (f) => {
      if (!f.currency || f.currency === "EGP" || (!f.price_min && !f.price_max)) return f;
      const min = f.price_min ? toEgp(f.price_min, f.currency, fx) : null;
      const max = f.price_max ? toEgp(f.price_max, f.currency, fx) : null;
      return (f.price_min && min === null) || (f.price_max && max === null) ? { ...f, price_min: NaN, price_max: NaN } : { ...f, price_min: min, price_max: max };
    };
    fits = (r) =>
      all(want.property_types || [], r.filters.property_types || []) && all(keys(want), keys(r.filters)) && (!want.listing_type || r.filters.listing_type === want.listing_type)
      && (!(want.property_types || []).length || (r.filters.property_types || []).length) && (!keys(want).length || keys(r.filters).length)
      && overlap(r.filters.bedrooms_min, r.filters.bedrooms_max, want.bedrooms_min, want.bedrooms_max) && overlap(inEgp(r.filters).price_min, inEgp(r.filters).price_max, inEgp(want).price_min, inEgp(want).price_max);
    label = Card.requestSummary(SearchLink.sanitizeFilters(want), lang);
  }
  const byLead = new Map();
  for (const r of mine) if (fits(r) && !byLead.has(r.id)) byLead.set(r.id, r);
  const hits = [...byLead.values()];
  const items = [];
  for (const r of hits.slice(0, 5)) {
    items.push({
      ref: Card.refLabel(r.ref),
      name: r.name || null,
      brokerName: r.broker_name || null,
      brokerId: r.assigned_broker_id || null,
      wants: Card.requestSummary(r.filters, lang),
      matchCount: (await LeadRequests.currentMatches(pool, actor.agency_id, r.filters, { limit: 1 })).total
    });
  }
  const total = hits.length;
  const subject = unit || !routeInfo.unitCode ? label : routeInfo.unitCode;
  return {
    intent: "crm_client_matches",
    headline: routeInfo.unitCode && !unit
      ? (en ? `No unit with code ${routeInfo.unitCode}.` : `مفيش وحدة بالكود ${routeInfo.unitCode}.`)
      : total
        ? (routeInfo.unitCode ? (en ? `${total} client(s) whose request fits ${subject}` : `${total} ليد طلبه يناسب ${subject}`) : (en ? `${total} client(s) want ${subject || "this"}` : `${total} ليد طالب ${subject || "ده"}`))
        : (en ? "No client has a saved request like that." : "مفيش ليد عنده طلب زي كده."),
    windowLabel: en ? "Open client requests" : "طلبات الليدز المفتوحة",
    understood: { job: "client_matches", market: null, appliedFilters: label ? [label] : [], exclusions: [], unsupportedFilters: [] },
    cards: [{ kind: "client_matches", title: en ? "Clients who want this" : "الليدز اللي طالبين ده", total, queue: null, items }, ...brokerBars(items, en)],
    actions: [],
    links: [{ label: en ? "Client requests" : "طلبات الليدز", screen: "ClientRequests", params: {} }],
    aiUsed: false
  };
}

function clientLookupAnswer(rows, selection, safeMode, lang) {
  const en = lang === "en";
  const lead = selection ? rows.find((r) => r.id === selection) : rows.length === 1 ? rows[0] : null;
  const ref = lead && `L-${String(lead.ref).padStart(4, "0")}`;
  return {
    intent: "lead_lookup", modeUsed: safeMode, aiUsed: false, cards: [],
    headline: lead ? [lead.name || ref, stageLabel(lead.stage, lang), lead.assignee_name].filter(Boolean).join(" · ")
      : rows.length && !selection ? (en ? "Which client do you mean?" : "تقصد أنهي عميل؟")
        : (en ? "No matching client is available." : "ملقيناش عميل مطابق."),
    ...(lead ? { links: [{ screen: "Lead", label: en ? "Open client" : "افتح الليد", params: { ref } }] } : {}),
    ...(!lead && rows.length && !selection ? {
      awaitingSelection: true,
      choices: rows.slice(0, 10).map((r) => ({
        id: r.id,
        label: [r.name, stageLabel(r.stage, lang), r.assignee_name, `L-${String(r.ref).padStart(4, "0")}`].filter(Boolean).join(" · ")
      }))
    } : {})
  };
}

module.exports = { runClientMatches, clientLookupAnswer };
