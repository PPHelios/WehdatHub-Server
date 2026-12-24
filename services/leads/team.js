// services/leads/team.js — part of services/leads.js (moved unchanged; use services/leads.js from outside).
"use strict";

const Stages = require("../../domain/leadStages");
const Card = require("../../domain/leadCard");
const Authz = require("../../lib/authz");
const Notifications = require("../../lib/notifications");
const { withTransaction, logOperation } = require("../../lib/db");
const { brokerById } = require("./base");
const { L, BROKER_COLS, UUID, leadUrl } = require("./shared");
const { getLead, listLeads } = require("./reads");
const { assignLead } = require("./changes");

/* ---------------------------------------------------------------------- */
/* A broker leaves (P6)                                                    */
/* ---------------------------------------------------------------------- */

/** Their leads go to the unassigned pool; the managers get one notification with the count. */
async function releaseBrokerLeads(db, agencyId, brokerId, { actorId = null, now = new Date(), inTransaction = false } = {}) {
  const run = async (client) => {
    // Only open leads go back to the pool: closed ones (won, lost) stay with the person who closed them.
    const { rows } = await client.query(
      `UPDATE leads SET assigned_broker_id = NULL, assigned_at = NULL, response_due_at = NULL, follow_up_reminded_steps = '{}', updated_at = $3, version = version + 1
        WHERE agency_id = $1 AND assigned_broker_id = $2 AND stage NOT IN ${Stages.CLOSED_SQL} RETURNING id`,
      [agencyId, brokerId, now.toISOString()]
    );
    if (rows.length) {
      const ids = rows.map((r) => r.id);
      // Whoever picks them up (or the managers meanwhile) is reminded again about the booked showings.
      await client.query("UPDATE viewings SET reminded_steps = '{}' WHERE agency_id = $1 AND lead_id = ANY($2::uuid[]) AND status IN ('proposed', 'confirmed', 'reschedule')", [agencyId, ids]);
      await client.query(
        `INSERT INTO lead_events (agency_id, lead_id, broker_id, kind, data, created_at)
         SELECT $1, id, $2, 'assigned', jsonb_build_object('from', $3::text, 'to', NULL, 'reason', 'deactivated'), $4 FROM unnest($5::uuid[]) AS id`,
        [agencyId, actorId, brokerId, now.toISOString(), ids]
      );
    }
    return rows.length;
  };
  const released = inTransaction ? await run(db) : await withTransaction(db, run);
  if (released && !inTransaction) await alertReleased(db, agencyId, await brokerById(db, agencyId, brokerId), released, now);
  return { count: released };
}

/** The managers hear once that a member's leads need someone (sent after the release is committed). */
async function alertReleased(pool, agencyId, gone, released, now = new Date()) {
  for (const m of await Notifications.managersOf(pool, agencyId)) {
    await Notifications.notifyBroker(pool, m, {
      kind: "manager_alert",
      dedupeKey: `leads_released:${gone?.id}:${now.toISOString()}`,
      title: L(m, `🧑‍💼 ${released} ليد محتاجين يتسلموا`, `🧑‍💼 ${released} lead(s) to reassign`),
      body: L(m, `كانوا مع ${gone?.name || "—"} (اتوقف حسابه).`, `They were with ${gone?.name || "—"} (deactivated).`),
      url: "/app/leads?broker=none",
      now
    });
  }
}

/**
 * Undo of releaseBrokerLeads: gives back the leads that the broker's latest deactivation released. Only a lead whose newest 'assigned'
 * event is that release (reason 'deactivated', from this broker, not undone) and that is still unassigned comes back; one a manager
 * has handed to someone since stays where it is. Marks each release event undone_at and logs a new 'assigned' event.
 * @returns {Promise<{ count: number }>}
 */
async function restoreBrokerLeads(pool, agencyId, brokerId, { actorId = null, now = new Date(), since = null } = {}) {
  const count = await withTransaction(pool, async (client) => {
    const { rows: ev } = await client.query(
      `SELECT e.id, e.lead_id FROM lead_events e
         JOIN leads l ON l.id = e.lead_id AND l.agency_id = e.agency_id /* vis:exempt */
        WHERE e.agency_id = $1 AND e.kind = 'assigned' AND e.undone_at IS NULL
          AND e.data->>'reason' = 'deactivated' AND e.data->>'from' = $2::text AND e.data->'to' = 'null'::jsonb
          AND l.assigned_broker_id IS NULL
          AND ($3::timestamptz IS NULL OR e.created_at >= $3::timestamptz)
          AND e.created_at = (SELECT max(x.created_at) FROM lead_events x
                               WHERE x.agency_id = $1 AND x.kind = 'assigned' AND x.undone_at IS NULL AND x.data->>'reason' = 'deactivated' AND x.data->>'from' = $2::text)
          AND e.id = (SELECT max(y.id) FROM lead_events y WHERE y.agency_id = e.agency_id AND y.lead_id = e.lead_id AND y.kind = 'assigned')
        FOR UPDATE OF l`,
      [agencyId, brokerId, since ? new Date(since).toISOString() : null]
    );
    if (!ev.length) return 0;
    const ids = ev.map((r) => r.lead_id);
    await client.query(
      `UPDATE leads SET assigned_broker_id = $2, assigned_at = $3, updated_at = $3, version = version + 1 WHERE agency_id = $1 AND id = ANY($4::uuid[])`,
      [agencyId, brokerId, now.toISOString(), ids]
    );
    await client.query("UPDATE lead_events SET undone_at = $3 WHERE agency_id = $1 AND id = ANY($2::bigint[])", [agencyId, ev.map((r) => r.id), now.toISOString()]);
    await client.query(
      `INSERT INTO lead_events (agency_id, lead_id, broker_id, kind, data, created_at)
       SELECT $1, id, $2, 'assigned', jsonb_build_object('from', NULL, 'to', $3::text, 'reason', 'deactivation_undone'), $4 FROM unnest($5::uuid[]) AS id`,
      [agencyId, actorId, brokerId, now.toISOString(), ids]
    );
    return ids.length;
  });
  return { count };
}

/** Sends a manual manager/team-lead coaching nudge to a lead's current active holder (1 per lead per 2h). */
async function nudgeLead(pool, actor, refOrId, { now = new Date(), requestId = null } = {}) {
  if (!Authz.isManager(actor) && !Authz.isTeamLead(actor)) return { error: "forbidden" };
  const lead = await getLead(pool, actor, refOrId);
  if (!lead) return { error: "not_found" };
  // A retry of a nudge that already went out: no second notification, and the 2-hour limit is not spent again.
  if (requestId && (await pool.query("SELECT 1 FROM operation_logs WHERE agency_id = $1 AND operation_type = 'lead_nudge' AND metadata->>'request_id' = $2 LIMIT 1", [actor.agency_id, requestId])).rows.length) {
    return { ok: true, replay: true };
  }
  if (!Authz.isManager(actor) && lead.assigned_broker_id !== actor.id && lead.assignee_team_lead_id !== actor.id) {
    return { error: "not_found" };
  }
  // Nobody to ask, a closed lead, or your own (it would notify yourself).
  if (!lead.assigned_broker_id || lead.assigned_broker_id === actor.id || Stages.CLOSED.includes(lead.stage)) return { error: "invalid_update" };
  const { rows: holderRows } = await pool.query(
    `SELECT ${BROKER_COLS} FROM brokers WHERE id = $1 AND agency_id = $2 AND is_active`,
    [lead.assigned_broker_id, actor.agency_id]
  );
  const holder = holderRows[0];
  if (!holder) return { error: "not_found" };
  const RateLimit = require("../../lib/rateLimit");
  const gate = await RateLimit.hit(pool, `lead_nudge:${lead.id}`, { limit: 1, windowSec: 7200 });
  if (!gate.allowed) return { error: "too_many", retryAfterSec: gate.retryAfterSec };
  const ref = Card.refLabel(lead.ref);
  const en = holder.preferred_lang === "en";
  const who = `${Card.displayName(lead, en ? "en" : "ar")} (${ref})`;
  const actorName = actor.name || (en ? "Your manager" : "مديرك");
  const outcome = await Notifications.notifyBroker(pool, holder, {
    kind: "follow_up",
    dedupeKey: `lead_nudge:${lead.id}:${Math.floor(now.getTime() / 60000)}`,
    title: en ? `🔔 Update requested on ${who}` : `🔔 مطلوب تحديث بخصوص ${who}`,
    body: en ? `${actorName} asked for a quick status update.` : `${actorName} بيسألك على آخر تحديث لليد.`,
    url: `/app/leads/${ref}`,
    leadId: lead.id,
    now,
    urgent: true
  });
  logOperation(pool, {
    agency_id: actor.agency_id,
    broker_id: actor.id,
    operation_type: "lead_nudge",
    status: "success",
    metadata: { lead_ref: ref, target_broker_id: holder.id, ...(requestId ? { request_id: requestId } : {}) }
  });
  return { ok: true, delivered: Boolean(outcome) };
}

/** Sends a manager/team-lead nudge to one broker with their own counts: leads waiting, overdue and without a next step (1 per broker per 2h). */
async function nudgeBroker(pool, actor, brokerId, { now = new Date() } = {}) {
  if (!Authz.isManager(actor) && !Authz.isTeamLead(actor)) return { error: "forbidden" };
  if (!UUID.test(String(brokerId || ""))) return { error: "not_found" };
  const { rows } = await pool.query(`SELECT ${BROKER_COLS} FROM brokers WHERE id = $1 AND agency_id = $2 AND is_active`, [brokerId, actor.agency_id]);
  const target = rows[0];
  // A team lead only reaches their own team; anything else looks like it doesn't exist.
  if (!target || (!Authz.isManager(actor) && target.team_lead_id !== actor.id)) return { error: "not_found" };
  if (target.id === actor.id) return { error: "invalid_update" };
  const RateLimit = require("../../lib/rateLimit");
  const gate = await RateLimit.hit(pool, `broker_nudge:${target.id}`, { limit: 1, windowSec: 7200 });
  if (!gate.allowed) return { error: "too_many", retryAfterSec: gate.retryAfterSec };
  const n = async (f) => (await listLeads(pool, actor, { brokerId: target.id, ...f, countOnly: true }, { now })).total;
  const [waiting, overdue, noNext] = await Promise.all([n({ queue: "waiting-over-1h" }), n({ overdue: true }), n({ noNextStep: true })]);
  const en = target.preferred_lang === "en";
  const actorName = actor.name || (en ? "Your manager" : "مديرك");
  const outcome = await Notifications.notifyBroker(pool, target, {
    kind: "follow_up",
    dedupeKey: `broker_nudge:${target.id}:${Math.floor(now.getTime() / 60000)}`,
    title: en ? "🔔 Your leads need attention" : "🔔 الليدز بتوعك محتاجين اهتمام",
    body: en
      ? `${actorName} asks you to catch up: ${waiting} waiting for a first reply, ${overdue} overdue follow-ups, ${noNext} with no next step.`
      : `${actorName} بيطلب منك تلحقهم: ${waiting} مستنيين أول رد، ${overdue} متابعات متأخرة، ${noNext} من غير خطوة جاية.`,
    url: "/app/leads",
    now
  });
  logOperation(pool, { agency_id: actor.agency_id, broker_id: actor.id, operation_type: "broker_nudge", status: "success", metadata: { target_broker_id: target.id, waiting, overdue, no_next_step: noNext } });
  return { ok: true, delivered: Boolean(outcome) };
}

/** Leads one press of "distribute" moves; the app reads it from GET /config (distributeBatch). */
const DISTRIBUTE_BATCH = 100;

/** Distributes up to DISTRIBUTE_BATCH unassigned active leads (oldest first) evenly across eligible brokers (fewest open leads first). Press again for more. `preview` writes nothing and says who would get how many. */
async function distributeUnassigned(pool, actor, { now = new Date(), preview = false } = {}) {
  const Segments = require("../../domain/segments");
  if (!Authz.isManager(actor) && !Authz.isTeamLead(actor)) return { error: "forbidden" };
  if (actor.workspace && !Segments.allows(actor.workspace, "assignLeads")) return { error: "forbidden" };
  const LeadRules = require("../leadRules");
  const { brokers } = await LeadRules.routingList(pool, actor.agency_id);
  const nowMs = now.getTime();
  const eligible = brokers.filter((b) => (!b.away_until || new Date(b.away_until).getTime() <= nowMs)
    && (Authz.isManager(actor) || b.id === actor.id || b.team_lead_id === actor.id));
  if (!eligible.length) return { error: "no_eligible_brokers" };
  const { rows } = await listLeads(pool, actor, { queue: "unassigned", limit: DISTRIBUTE_BATCH, oldestFirst: true }, { now });
  if (!preview && !rows.length) return { assigned: 0 };
  const loads = eligible.map((b) => ({ id: b.id, open: Number(b.open_leads || 0), name: b.name }));
  const byLoad = (a, b) => a.open - b.open || String(a.name || "").localeCompare(String(b.name || ""));
  if (preview) {
    const counts = new Map();
    for (let i = 0; i < rows.length; i++) {
      loads.sort(byLoad);
      loads[0].open += 1;
      counts.set(loads[0], (counts.get(loads[0]) || 0) + 1);
    }
    return { total: rows.length, recipients: [...counts].map(([b, count]) => ({ id: b.id, name: b.name, count })) };
  }
  const perBroker = new Map();
  let refused = 0;
  for (const lead of rows) {
    if (!loads.length) { refused += 1; continue; }
    loads.sort(byLoad);
    const target = loads[0];
    const r = await assignLead(pool, actor, lead.id, target.id, { version: lead.version, now, notify: false });
    if (!r.error && !r.conflict) {
      target.open += 1;
      const hit = perBroker.get(target.id) || { n: 0, first: lead };
      hit.n += 1;
      perBroker.set(target.id, hit);
    } else {
      refused += 1;
      if (r.error === "assignee" || r.error === "assignee_away") loads.shift();
    }
  }
  // One digest per broker instead of one card per lead, so a big distribute does not flood phones.
  for (const [brokerId, { n, first }] of perBroker) {
    const b = await brokerById(pool, actor.agency_id, brokerId);
    if (!b) continue;
    await Notifications.notifyBroker(pool, b, {
      kind: "assignment",
      dedupeKey: `bulk_assigned:${b.id}:${now.getTime()}`,
      title: L(b, `${n} ليد اتوزعت عليك`, `${n} new leads assigned to you`),
      body: L(b, "افتح التطبيق تشوفهم", "Open the app to see them"),
      url: leadUrl(first),
      now
    });
  }
  return { assigned: [...perBroker.values()].reduce((s, h) => s + h.n, 0), refused };
}

/** Sends one coaching nudge to every broker who currently has at least one overdue follow-up. */
async function nudgeOverdueBrokers(pool, actor, { now = new Date() } = {}) {
  if (!Authz.isManager(actor) && !Authz.isTeamLead(actor)) return { error: "forbidden" };
  const { rows } = await listLeads(pool, actor, { queue: "overdue", limit: 100 }, { now });
  const brokerIds = [...new Set(rows.map((r) => r.assigned_broker_id).filter((id) => id && id !== actor.id))];
  let nudged = 0;
  let skipped = 0;
  for (const brokerId of brokerIds) {
    const r = await nudgeBroker(pool, actor, brokerId, { now });
    if (r.ok) nudged += 1;
    else skipped += 1; // already nudged in the last 2h, or not reachable for this viewer
  }
  // 100 overdue leads is the cap: brokers beyond it are not reached this time.
  return { nudged, skipped, totalBrokers: brokerIds.length, capped: rows.length >= 100 };
}

/** Active broker of an agency by id (public interest form: who is told about a colleague's lead). */
async function activeBrokerById(pool, agencyId, id) {
  return (await pool.query("SELECT * FROM brokers WHERE id = $1 AND agency_id = $2 AND is_active", [id, agencyId])).rows[0] || null;
}

/** First active owner/manager of an agency (fallback when the sharing broker left). */
async function firstActiveManager(pool, agencyId) {
  return (await pool.query("SELECT * FROM brokers WHERE agency_id = $1 AND is_active AND role IN ('owner', 'manager', 'admin') ORDER BY (role = 'owner') DESC, created_at LIMIT 1", [agencyId])).rows[0] || null;
}

/** System note on a lead (no author): used by the public interest form. */
async function addSystemNote(pool, lead, data) {
  await pool.query("INSERT INTO lead_events (agency_id, lead_id, broker_id, kind, data) VALUES ($1, $2, NULL, 'note', $3::jsonb)", [lead.agency_id, lead.id, JSON.stringify(data)]);
}

module.exports = { releaseBrokerLeads, alertReleased, restoreBrokerLeads, nudgeLead, nudgeBroker, DISTRIBUTE_BATCH, distributeUnassigned, nudgeOverdueBrokers, activeBrokerById, firstActiveManager, addSystemNote };
