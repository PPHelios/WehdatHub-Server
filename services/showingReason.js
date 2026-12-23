// services/showingReason.js — One tap after a showing: what the client made of it. Kept on the showing's own lead
// event, so it reads on the timeline and an undone showing takes its reason with it.
"use strict";

const Authz = require("../lib/authz");
const Vis = require("../lib/visibility");
const Leads = require("./leads");

const ASK_DAYS = 7;
const REASONS = {
  liked: ["عجبته", "Liked it"],
  price: ["السعر", "Price"],
  location: ["المكان", "Location"],
  size: ["المساحة", "Size"],
  payment: ["نظام السداد", "Payment plan"],
  offer: ["عايز يقدّم عرض", "Wants to make an offer"]
};
const SHOWING = "kind = 'follow_up_done' AND data->>'kind' = 'viewing' AND data->>'came' IS DISTINCT FROM 'false' AND undone_at IS NULL";

async function mayRecord(pool, actor, lead) {
  if (Authz.isDataEntry(actor)) return false;
  const who = Authz.isManager(actor) ? actor : { ...actor, workspace: await require("../lib/workspace").stateOf(pool, actor.agency_id, { role: actor.role }) };
  return Authz.canEditLead(who, lead) || Authz.canCollaborateLead(who, lead);
}

/** The last week's latest showing still without a reason: { eventId } or null. */
async function pending(pool, actor, lead, { now = new Date() } = {}) {
  if (!(await mayRecord(pool, actor, lead))) return null;
  const { rows: [event] } = await pool.query(
    `SELECT id, data->>'reaction' AS reaction FROM lead_events WHERE agency_id = $1 AND lead_id = $2 AND ${SHOWING} AND created_at > $3 ORDER BY id DESC LIMIT 1`,
    [actor.agency_id, lead.id, new Date(now.getTime() - ASK_DAYS * 86400000).toISOString()]
  );
  return event && !event.reaction ? { eventId: Number(event.id) } : null;
}

/** Saves the reason on that showing. "offer" only suggests the negotiation stage; it never moves the lead. */
async function save(pool, actor, leadKey, eventId, reaction) {
  if (!REASONS[reaction] || !/^\d{1,15}$/.test(String(eventId))) return { error: "invalid" };
  const lead = await Leads.getLead(pool, actor, leadKey);
  if (!lead) return { error: "not_found" };
  if (!(await mayRecord(pool, actor, lead))) return { error: "forbidden" };
  const saved = await pool.query(`UPDATE lead_events SET data = data || jsonb_build_object('reaction', $4::text) WHERE id = $1 AND agency_id = $2 AND lead_id = $3 AND ${SHOWING}`, [eventId, actor.agency_id, lead.id, reaction]);
  if (!saved.rowCount) return { error: "not_found" };
  return { ok: true, lead, suggestStage: reaction === "offer" && !["negotiation", "reservation", "won", "lost"].includes(lead.stage) ? "negotiation" : null };
}

/** How showings went in a period, for the win and loss report: [{ key, n }] most first. */
async function counts(db, agencyId, since, until) {
  const { rows } = await db.query(
    `SELECT e.data->>'reaction' AS key, count(*)::int AS n FROM lead_events e JOIN leads l ON l.id = e.lead_id AND l.agency_id = e.agency_id
      WHERE ${Vis.leads("l")} AND e.agency_id = $1 AND e.kind = 'follow_up_done' AND e.data->>'reaction' IS NOT NULL AND e.undone_at IS NULL AND e.created_at >= $2 AND e.created_at < $3
      GROUP BY 1 ORDER BY 2 DESC`,
    [agencyId, since, until]
  );
  return rows.filter((r) => REASONS[r.key]);
}

module.exports = { REASONS, pending, save, counts };
