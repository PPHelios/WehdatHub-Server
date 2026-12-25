// services/liveLeads.js — The home's live lead card (web Today and the app's home send the same data).
// Brokers and team leads: new leads given to them (a team lead also their team's) still waiting for first contact, with
// the working seconds left before the lead moves on (domain/leadRules.js), or the minutes waited when the agency's
// auto-move is off. Owners and managers: leads with no broker, the newest then the longest waiting, with the broker to suggest (fewest open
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

const SHOWN = 3;

// Every waiting lead counts, however old. `first` puts its leads on top; the longest waiting follow.
const BY_DEADLINE = "l.response_due_at ASC NULLS LAST, "; // soonest to move on, when the timer runs
const NEWEST_ONE = "(row_number() OVER (ORDER BY coalesce(l.assigned_at, l.created_at) DESC) = 1) DESC, "; // a fresh lead is never buried
async function pick(pool, viewer, filters, now, first = "") {
  const found = await Promise.all(filters.map((f) => Leads.listLeads(pool, viewer, { ...f, idsOnly: true }, { now })));
  const ids = [...new Set(found.flatMap((r) => r.ids))];
  if (!ids.length) return { total: 0, rows: [] };
  const { rows } = await pool.query(
    `SELECT l.ref, l.version, l.name, l.phone_e164, l.source, l.assigned_broker_id, l.response_due_at, b.name AS broker_name,
            coalesce(l.assigned_at, l.created_at) AS since,
            (SELECT s.filters FROM saved_searches s WHERE s.lead_id = l.id AND s.agency_id = l.agency_id ORDER BY s.created_at DESC LIMIT 1) AS request
       FROM leads l LEFT JOIN brokers b ON b.id = l.assigned_broker_id AND b.agency_id = l.agency_id
      WHERE l.id = ANY($1::uuid[]) AND ${Vis.leads("l")}
      ORDER BY ${first}coalesce(l.assigned_at, l.created_at), l.ref LIMIT $2`,
    [ids, SHOWN]
  );
  return { total: ids.length, rows };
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

/** Brokers who can take a lead now; `teamLeadId` keeps only that team. */
async function available(pool, agencyId, now, teamLeadId = null) {
  const { brokers } = await LeadRules.routingList(pool, agencyId);
  return brokers.filter((b) => !Rules.awayNow(b, now) && (!teamLeadId || b.team_lead_id === teamLeadId)).map((b) => ({ id: b.id, name: b.name, openLeads: b.open_leads }));
}

/** The broker to suggest for an unassigned lead: fewest open leads, not away; ties keep the routing order. */
async function suggestions(pool, agencyId, now) {
  const free = await available(pool, agencyId, now);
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
    const { total, rows } = await pick(pool, viewer, [{ queue: "unassigned" }], now, NEWEST_ONE);
    if (!total) return null;
    return { kind: "assign", items: rows.map((r) => item(viewer, r, rules, now, lang)), total, more: Math.max(0, total - rows.length), ...(await suggestions(pool, viewer.agency_id, now)) };
  }
  const filters = [{ queue: "uncontacted", brokerId: viewer.id }];
  if (Authz.isTeamLead(viewer) && !own) filters.push({ queue: "uncontacted", teamLeadId: "members" });
  const { total, rows } = await pick(pool, viewer, filters, now, rules.enabled ? BY_DEADLINE : "");
  if (!total) return null;
  // A team lead can hand a lead to a teammate straight from the card.
  const choices = Authz.isTeamLead(viewer) && !solo ? await available(pool, viewer.agency_id, now, viewer.id) : [];
  return { kind: "countdown", mineOnly: filters.length === 1, items: rows.map((r) => item(viewer, r, rules, now, lang)), total, more: Math.max(0, total - rows.length), ...(choices.length ? { choices } : {}) };
}

module.exports = { forHome };
