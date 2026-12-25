// services/leads/flags.js — part of services/leads.js (moved unchanged; use services/leads.js from outside).
"use strict";

const Card = require("../../domain/leadCard");
const Authz = require("../../lib/authz");
const Notifications = require("../../lib/notifications");
const Vis = require("../../lib/visibility");
const { NOTE_MAX, L, leadUrl, LEAD_COLS } = require("./shared");
const { loadLead } = require("./base");
const { mutate } = require("./changes");

/** Who may receive a request: every manager, the agency owner only, or the asking broker's own team lead (null). */
const REQUEST_ROLES = { manager: ["admin", "owner", "manager"], owner: ["owner"], team_lead: null };

/**
 * A team-lead request no team lead can handle: the asker has no active team lead now (removed, demoted, promoted), or
 * that team lead can no longer open the lead. It falls to the managers and the owner, so it never gets stuck.
 * SQL over lead_requests r, leads l, the lead's assignee a and the asker f.
 */
const STRANDED_SQL = `(r.to_role = 'team_lead' AND NOT EXISTS (SELECT 1 FROM brokers t WHERE t.id = f.team_lead_id AND t.agency_id = r.agency_id
  AND t.is_active AND t.role = 'team_lead' AND t.id <> f.id AND (a.team_lead_id = t.id OR l.assigned_broker_id = t.id)))`;

/** The active team lead of this broker, or null. */
async function teamLeadOf(pool, actor) {
  const { rows } = await pool.query(
    `SELECT t.id, t.agency_id, t.name, t.role, t.is_active, t.preferred_lang, t.notify_prefs FROM brokers b
       JOIN brokers t ON t.id = b.team_lead_id AND t.agency_id = b.agency_id
      WHERE b.id = $1 AND b.agency_id = $2 AND t.is_active AND t.role = 'team_lead' AND t.id <> b.id`,
    [actor.id, actor.agency_id]
  );
  return rows[0] || null;
}

/**
 * Which open requests this actor may handle, as SQL over lead_requests r, leads l, the lead's assignee a and the asker f.
 * A team lead handles what their own team asked them, on leads they can still open. Null: none.
 */
function handleScope(actor, params) {
  if (Authz.canManageLeads(actor)) {
    params.push(Authz.isAgencyOwner(actor) ? ["manager", "owner"] : ["manager"]);
    return `(r.to_role = ANY($${params.length}::text[]) OR ${STRANDED_SQL})`;
  }
  if (!actor?.agency_id || !Authz.isTeamLead(actor)) return null;
  params.push(actor.id);
  const me = `$${params.length}`;
  return `r.to_role = 'team_lead' AND f.team_lead_id = ${me} AND (a.team_lead_id = ${me} OR l.assigned_broker_id = ${me})`;
}

/**
 * A broker asks managers (or the owner) for help on a lead. One open request per broker per lead. Returns { ok, lead,
 * requestId } | { error }. The request does not change the lead's stage.
 */
async function flagForManager(pool, actor, key, text, { to = "manager", version = null, now = new Date() } = {}) {
  const note = String(text ?? "").trim();
  if (!note) return { error: "flag_empty" };
  if (note.length > NOTE_MAX) return { error: "note_too_long" };
  if (!Object.hasOwn(REQUEST_ROLES, to)) return { error: "request_recipient" };
  const found = await loadLead(pool, actor.agency_id, key);
  if (!found) return { error: "not_found" };
  if (!Authz.canEditLead(actor, found)) return { error: "forbidden" };
  const open = await pool.query("SELECT 1 FROM lead_requests WHERE lead_id = $1 AND broker_id = $2 AND handled_at IS NULL", [found.id, actor.id]);
  if (open.rows.length) return { error: "already_flagged" };
  const teamLead = to === "team_lead" ? await teamLeadOf(pool, actor) : null;
  if (to === "team_lead" && !teamLead) return { error: "request_recipient" };
  const r = await mutate(pool, actor, key, { kind: "flag", version, now, skipTeamLead: Boolean(teamLead) }, () => ({ fields: {}, data: { text: note, to } }));
  if (!r.ok) return r;
  const { rows } = await pool.query(
    "INSERT INTO lead_requests (agency_id, lead_id, broker_id, to_role, note, created_at) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id",
    [actor.agency_id, r.lead.id, actor.id, to, note, now.toISOString()]
  );
  r.requestId = rows[0].id;
  if (!r.lead.is_private) {
    const [ar, en] = { owner: ["المالك", "the owner"], manager: ["مدير", "a manager"], team_lead: ["التيم ليدر", "their team lead"] }[to];
    for (const m of teamLead ? [teamLead] : await Notifications.brokersWithRoles(pool, actor.agency_id, REQUEST_ROLES[to])) {
      if (m.id === actor.id) continue;
      await Notifications.notifyBroker(pool, m, {
        // For a team lead too: not one of their switchable kinds, so a request for help always reaches them.
        kind: "manager_alert",
        dedupeKey: `flag:${rows[0].id}:${m.id}`,
        title: L(m, `🙋 ${actor.name} محتاج ${ar}: ${Card.displayName(r.lead, m.preferred_lang)}`, `🙋 ${actor.name} needs ${en}: ${Card.displayName(r.lead, m.preferred_lang)}`),
        body: `${Card.refLabel(r.lead.ref)} · ${note.slice(0, 140)}`,
        url: leadUrl(r.lead),
        leadId: r.lead.id,
        now
      });
    }
  }
  return r;
}

/**
 * Whoever may handle a request marks the lead's open requests done, with an optional reply (one reply for all of them).
 * Only requests addressed to the actor's role are closed; each broker who asked is told. Returns { ok, lead, closed } | { error }.
 */
async function handleFlag(pool, actor, key, reply, { version = null, now = new Date() } = {}) {
  const text = String(reply ?? "").trim().slice(0, NOTE_MAX);
  const params = [];
  const scope = handleScope(actor, params);
  if (!scope) return { error: "forbidden" };
  const found = await loadLead(pool, actor.agency_id, key);
  if (!found) return { error: "not_found" };
  params.push(found.id);
  const pending = (await pool.query(
    `SELECT r.id, r.broker_id FROM lead_requests r JOIN leads l ON l.id = r.lead_id
       LEFT JOIN brokers a ON a.id = l.assigned_broker_id AND a.agency_id = l.agency_id
       LEFT JOIN brokers f ON f.id = r.broker_id
      WHERE ${Vis.leads("l")} AND r.lead_id = $${params.length} AND r.handled_at IS NULL AND ${scope}`, params)).rows;
  if (!pending.length) return { unchanged: true };
  const r = await mutate(pool, actor, key, { kind: "flag_handled", version, manage: Authz.canManageLeads(actor), now }, () => ({ fields: {}, data: { reply: text || null, requests: pending.map((p) => p.id) } }));
  if (!r.ok) return r;
  await pool.query("UPDATE lead_requests SET handled_at = $2, handled_by = $3, reply = $4 WHERE id = ANY($1::uuid[]) AND handled_at IS NULL", [pending.map((p) => p.id), now.toISOString(), actor.id, text || null]);
  r.closed = pending.length;
  if (!r.lead.is_private) {
    for (const askedBy of new Set(pending.map((p) => p.broker_id).filter(Boolean))) {
      if (askedBy === actor.id) continue;
      const b = (await pool.query("SELECT id, agency_id, preferred_lang FROM brokers WHERE id = $1", [askedBy])).rows[0];
      if (!b) continue;
      await Notifications.notifyBroker(pool, b, {
        kind: "manager_alert",
        dedupeKey: `flag_done:${r.eventId}:${askedBy}`,
        title: L(b, `✅ ${actor.name} خلّص طلبك: ${Card.displayName(r.lead, b.preferred_lang)}`, `✅ ${actor.name} handled your request: ${Card.displayName(r.lead, b.preferred_lang)}`),
        body: text,
        url: leadUrl(r.lead),
        leadId: r.lead.id,
        now
      });
    }
  }
  return r;
}

/** Open requests this actor may handle, oldest first (name, ref, note, who asked, to whom). Null for a broker. */
async function openFlags(pool, actor) {
  const params = [actor.agency_id];
  const scope = handleScope(actor, params);
  if (!scope) return null;
  const { rows } = await pool.query(
    `SELECT ${LEAD_COLS}, r.id AS request_id, r.note AS request_note, r.to_role, r.created_at AS requested_at, f.name AS flagged_by_name
       FROM lead_requests r JOIN leads l ON l.id = r.lead_id LEFT JOIN brokers a ON a.id = l.assigned_broker_id AND a.agency_id = l.agency_id
       LEFT JOIN brokers tl ON tl.id = a.team_lead_id AND tl.agency_id = l.agency_id
       LEFT JOIN brokers c ON c.id = l.created_by_broker_id AND c.agency_id = l.agency_id
       LEFT JOIN brokers f ON f.id = r.broker_id
      WHERE ${Vis.leads("l")} AND l.agency_id = $1 AND r.handled_at IS NULL AND ${scope}
      ORDER BY r.created_at, l.ref`,
    params
  );
  return rows;
}

/**
 * The open requests on one lead that the actor may see (a broker sees only their own; managers see all). Each row:
 * { id, note, to_role, broker_id, broker_name, created_at, mine }. Empty for a lead the actor may not see.
 */
async function openRequestsOn(pool, actor, leadId) {
  const { rows } = await pool.query(
    `SELECT r.id, r.note, r.to_role, r.broker_id, f.name AS broker_name, f.team_lead_id AS asker_team_lead_id, r.created_at, ${STRANDED_SQL} AS stranded
       FROM lead_requests r JOIN leads l ON l.id = r.lead_id LEFT JOIN brokers a ON a.id = l.assigned_broker_id AND a.agency_id = l.agency_id
       LEFT JOIN brokers f ON f.id = r.broker_id
      WHERE ${Vis.leads("l")} AND r.lead_id = $1 AND r.agency_id = $2 AND r.handled_at IS NULL ORDER BY r.created_at`,
    [leadId, actor.agency_id]
  );
  return rows
    .map((r) => ({ ...r, mine: r.broker_id === actor.id }))
    .filter((r) => r.mine || ((r.to_role === "manager" || r.stranded) && Authz.canManageLeads(actor)) || (r.to_role === "owner" && Authz.isAgencyOwner(actor)) || (r.to_role === "team_lead" && Authz.isTeamLead(actor) && r.asker_team_lead_id === actor.id));
}

/** How many open requests wait on this actor (null for a broker: they have no such list). */
async function flagCount(pool, actor) {
  const params = [actor.agency_id];
  const scope = handleScope(actor, params);
  if (!scope) return null;
  const { rows } = await pool.query(
    "SELECT count(*)::int AS n FROM lead_requests r JOIN leads l ON l.id = r.lead_id LEFT JOIN brokers a ON a.id = l.assigned_broker_id AND a.agency_id = l.agency_id LEFT JOIN brokers f ON f.id = r.broker_id WHERE " + Vis.leads("l") + " AND l.agency_id = $1 AND r.handled_at IS NULL AND " + scope,
    params
  );
  return rows[0].n;
}

module.exports = { STRANDED_SQL, teamLeadOf, flagForManager, handleFlag, openFlags, openRequestsOn, flagCount };
