// services/liveLeads.js — The home's live lead card (web Today and the app's home send the same data).
// Brokers and team leads: new leads given to them (a team lead also their team's) still waiting for first contact, with
// the working seconds left before the lead moves on (domain/leadRules.js), or the minutes waited when the agency's
// auto-move is off. Owners and managers: leads with no broker, newest first, with the broker to suggest (fewest open
// leads, not away). The actions are the existing ones: POST /leads/:ref/contacted, /assign, /claim, /leads/distribute-unassigned.
"use strict";

const Leads = require("./leads");
const LeadRules = require("./leadRules");
const Rules = require("../domain/leadRules");
const Card = require("../domain/leadCard");
const Stages = require("../domain/leadStages");
const SearchLink = require("../domain/searchLink");
const Authz = require("../lib/authz");
const Vis = require("../lib/visibility");

const LIVE_HOURS = 24; // older uncontacted leads belong to the "Awaiting first contact" list, not the live card
const SHOWN = 3;

async function pick(pool, viewer, filter, now, lang) {
  const { ids } = await Leads.listLeads(pool, viewer, { ...filter, idsOnly: true }, { now });
  if (!ids.length) return { total: 0, rows: [] };
  const { rows } = await pool.query(
    `SELECT l.ref, l.version, l.name, l.phone_e164, l.source, l.assigned_broker_id, l.response_due_at, b.name AS broker_name,
            coalesce(l.assigned_at, l.created_at) AS since,
            (SELECT s.filters FROM saved_searches s WHERE s.lead_id = l.id AND s.agency_id = l.agency_id ORDER BY s.created_at DESC LIMIT 1) AS request,
            count(*) OVER ()::int AS total
       FROM leads l LEFT JOIN brokers b ON b.id = l.assigned_broker_id AND b.agency_id = l.agency_id
      WHERE l.id = ANY($1::uuid[]) AND coalesce(l.assigned_at, l.created_at) >= $2 AND ${Vis.leads("l")}
      ORDER BY coalesce(l.assigned_at, l.created_at) DESC, l.ref LIMIT $3`,
    [ids, new Date(now.getTime() - LIVE_HOURS * 3600_000).toISOString(), SHOWN]
  );
  return { total: rows[0]?.total || 0, rows };
}

function item(viewer, r, rules, now, lang) {
  const due = rules.enabled && r.response_due_at ? new Date(r.response_due_at) : null;
  const inHours = Rules.inWorkHours(rules, now);
  return {
    ref: Card.refLabel(r.ref),
    // Sent back with Take it / I reached them, so a change made meanwhile is a conflict, not silently overwritten.
    version: r.version,
    name: Card.displayName(r, lang),
    phone: r.phone_e164 || null,
    source: r.source ? Stages.sourceLabel(r.source, lang) : null,
    want: Card.requestSummary(r.request ? SearchLink.sanitizeFilters(r.request) : null, lang) || null,
    broker: r.assigned_broker_id ? { id: r.assigned_broker_id, name: r.broker_name, me: r.assigned_broker_id === viewer.id } : null,
    since: new Date(r.since).toISOString(),
    waitingMinutes: Rules.minutesBetween(r.since, now),
    // Seconds of working time left before the lead moves on; null when the agency's auto-move is off.
    timer: due ? {
      dueAt: due.toISOString(),
      secondsLeft: due > now ? Rules.workMinutesBetween(rules, now, due) * 60 : 0,
      totalSeconds: rules.wait_minutes * 60,
      running: inHours,
      startsAt: inHours ? null : `${String(rules.start).padStart(2, "0")}:00`
    } : null
  };
}

/** The broker to suggest for an unassigned lead: fewest open leads, not away; ties keep the routing order. */
async function suggestions(pool, agencyId, now) {
  const { brokers } = await LeadRules.routingList(pool, agencyId);
  const free = brokers.filter((b) => !Rules.awayNow(b, now)).map((b) => ({ id: b.id, name: b.name, openLeads: b.open_leads }));
  const best = free.reduce((a, b) => (a && a.openLeads <= b.openLeads ? a : b), null);
  return { suggested: best, choices: free };
}

/** → null (nothing live, or a role without the card) | { kind: "countdown" | "assign", items, total, more, suggested?, choices? } */
async function forHome(pool, viewer, now = new Date(), { own = false } = {}) {
  if (Authz.isDataEntry(viewer) || Authz.isCrmOwner(viewer)) return null;
  const lang = viewer.preferred_lang === "en" ? "en" : "ar";
  const solo = viewer.workspace?.mode === "solo";
  const manager = Authz.isManager(viewer) && !solo && !own;
  const rules = await LeadRules.getRules(pool, viewer.agency_id);
  if (manager) {
    const { total, rows } = await pick(pool, viewer, { queue: "unassigned" }, now, lang);
    if (!total) return null;
    return { kind: "assign", items: rows.map((r) => item(viewer, r, rules, now, lang)), total, more: Math.max(0, total - rows.length), ...(await suggestions(pool, viewer.agency_id, now)) };
  }
  const parts = await Promise.all([
    pick(pool, viewer, { queue: "uncontacted", brokerId: viewer.id }, now, lang),
    Authz.isTeamLead(viewer) && !own ? pick(pool, viewer, { queue: "uncontacted", teamLeadId: "members" }, now, lang) : { total: 0, rows: [] }
  ]);
  const total = parts[0].total + parts[1].total;
  if (!total) return null;
  const rows = [...parts[0].rows, ...parts[1].rows].sort((a, b) => new Date(b.since) - new Date(a.since)).slice(0, SHOWN);
  return { kind: "countdown", items: rows.map((r) => item(viewer, r, rules, now, lang)), total, more: Math.max(0, total - rows.length) };
}

module.exports = { forHome, LIVE_HOURS };
