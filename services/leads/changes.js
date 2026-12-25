// services/leads/changes.js — part of services/leads.js (moved unchanged; use services/leads.js from outside).
"use strict";

const Stages = require("../../domain/leadStages");
const Authz = require("../../lib/authz");
const LeadRules = require("../leadRules");
const Rules = require("../../domain/leadRules");
const { withTransaction, logOperation } = require("../../lib/db");
const Vis = require("../../lib/visibility");
const LeadScope = require("../leadScope");
const { tellTeamLead, sendCard, alertManagersReturned } = require("./alerts");
const { loadLead, addEvent, brokerById } = require("./base");
const { cleanText, NOTE_MAX, OPEN_VIEWING } = require("./shared");
const { openShowingAt, getLead } = require("./reads");

const UNDO_MS = 10 * 60 * 1000;

// The fields each reversible event changes; undo puts them back.
const FOLLOW_UP_FIELDS = ["next_follow_up_at", "follow_up_kind", "follow_up_listing_id", "follow_up_note", "follow_up_status", "follow_up_reminded_at", "follow_up_reminded_steps"];

const CLEAR_FOLLOW_UP = { next_follow_up_at: null, follow_up_kind: null, follow_up_listing_id: null, follow_up_note: null, follow_up_status: null, follow_up_reminded_at: null, follow_up_reminded_steps: [] };

const REVERSIBLE = {
  stage: ["stage", "lost_reason", ...FOLLOW_UP_FIELDS],
  contacted: ["stage", "last_contact_at", "response_due_at", "last_call_outcome"],
  follow_up_set: FOLLOW_UP_FIELDS,
  follow_up_done: FOLLOW_UP_FIELDS,
  follow_up_cancelled: FOLLOW_UP_FIELDS,
  note: [],
  flag: ["flagged_at", "flag_note", "flagged_by"],
  flag_handled: ["flagged_at", "flag_note", "flagged_by"],
  assigned: ["assigned_broker_id", "assigned_at", "response_due_at", "response_jumps"]
};

// client: an outer transaction the write joins (the team lead is told after it commits, like every other write).
async function mutate(pool, actor, key, { kind, version = null, manage = false, now = new Date(), requestId = null, client = null, takeUnassigned = false, skipTeamLead = false }, change) {
  const out = await mutateInTransaction(pool, actor, key, { kind, version, manage, now, requestId, client, takeUnassigned }, change);
  if (out.ok && !out.replay && !out.lead.is_private && !skipTeamLead) {
    const tell = () => tellTeamLead(pool, actor, out.lead, kind, out.eventId, now);
    if (client) client._afterCommit.push(tell);
    else await tell();
  }
  return out;
}

const COLLABORATIVE_EVENTS = new Set(["contacted", "stage", "note", "follow_up_set", "follow_up_done", "follow_up_cancelled"]);

async function mutateInTransaction(pool, actor, key, { kind, version = null, manage = false, now = new Date(), requestId = null, client: txClient = null, takeUnassigned = false }, change) {
  const sharedWork = !manage && COLLABORATIVE_EVENTS.has(kind);
  if (sharedWork && !Authz.isManager(actor)) {
    actor = { ...actor, workspace: await require("../../lib/workspace").stateOf(txClient || pool, actor.agency_id, { role: actor.role }) };
  }
  const run = async (client) => {
    const lead = await loadLead(client, actor.agency_id, key, { forUpdate: true });
    if (!lead) return { error: "not_found" };
    const allowed = manage ? Authz.canManageLeads(actor) : Authz.canEditLead(actor, lead) || (sharedWork && Authz.canCollaborateLead(actor, lead)) || Authz.canTakeQueuedLead(actor, lead, takeUnassigned); // assignLead checked canReassignLead; the lead is re-read here under lock
    if (!allowed) return { error: "forbidden" };
    // A retry with the same requestId returns the first write's result and writes nothing (whatever the version is now).
    if (requestId) {
      const done = await client.query("SELECT id FROM lead_events WHERE agency_id = $1 AND lead_id = $2 AND data->>'request_id' = $3 ORDER BY id LIMIT 1", [actor.agency_id, lead.id, requestId]);
      if (done.rows.length) return { ok: true, replay: true, lead, eventId: done.rows[0].id };
    }
    if (version !== null && version !== undefined && Number(version) !== lead.version) return { conflict: true, lead };
    const c = change(lead);
    if (c.error || c.unchanged) return { ...c, lead };
    const tagged = requestId ? { ...c, data: { ...c.data, request_id: requestId } } : c;
    return { ok: true, ...(await applyChange(client, actor, lead, kind, tagged, now)) };
  };
  return txClient ? run(txClient) : withTransaction(pool, run);
}

/** Inside a transaction, on a locked lead: applies the fields and logs one event with what undo restores. */
/**
 * Keeps the booked showings (viewings) in step with the lead: a postponed follow-up moves the open showing, a replaced
 * follow-up or a closed lead cancels it. (services/viewings.js schedule books the new one after the follow-up is set.)
 */
async function syncOpenViewings(client, agencyId, leadId, kind, data, now) {
  const open = "agency_id = $1 AND lead_id = $2 AND status IN ('proposed', 'confirmed', 'reschedule')";
  if (kind === "follow_up_set" && data?.kind === "viewing" && data?.postponed && data.at) {
    await client.query(`UPDATE viewings SET starts_at = $3, updated_at = $4 WHERE ${open}`, [agencyId, leadId, data.at, now.toISOString()]);
  } else if ((kind === "follow_up_set" && data?.kind === "viewing" && !data?.postponed) || kind === "deal" || (kind === "stage" && Stages.isClosed(data?.to))) {
    // The cancelled showings and their status are returned, so undo of this change can bring them back.
    const { rows } = await client.query(
      `UPDATE viewings v SET status = 'cancelled', updated_at = $3 FROM (SELECT id, status FROM viewings WHERE ${open} FOR UPDATE) o
        WHERE v.id = o.id RETURNING v.id, o.status`,
      [agencyId, leadId, now.toISOString()]
    );
    return rows.map((r) => ({ id: r.id, status: r.status }));
  }
  return [];
}

/**
 * A closed lead that opens again while its holder is suspended goes back to the pool (a closed lead stays with whoever closed
 * it; an open one is never held by someone who has left). Adds the fields to the change and notes it in the event.
 */
async function reopenedFields(client, lead, fields) {
  if (!("stage" in fields) || !lead.assigned_broker_id || !Stages.isClosed(lead.stage) || Stages.isClosed(fields.stage)) return null;
  const { rows } = await client.query("SELECT is_active FROM brokers WHERE id = $1 AND agency_id = $2", [lead.assigned_broker_id, lead.agency_id]);
  if (rows[0]?.is_active) return null;
  return { assigned_broker_id: null, assigned_at: null, response_due_at: null };
}

async function applyChange(client, actor, lead, kind, c, now) {
  const freed = await reopenedFields(client, lead, c.fields || {});
  if (freed) c = { ...c, fields: { ...c.fields, ...freed }, data: { ...c.data, released_from: lead.assigned_broker_id } };
  const fields = c.fields || {};
  const cols = Object.keys(fields);
  const { rows } = await client.query(
    `UPDATE leads SET ${cols.map((col, i) => `${col} = $${i + 3}, `).join("")}last_activity_at = $${cols.length + 3}, updated_at = $${cols.length + 3}, version = version + 1
      WHERE id = $1 AND agency_id = $2 RETURNING *`,
    [lead.id, actor.agency_id, ...cols.map((col) => fields[col]), now.toISOString()]
  );
  const prev = Object.fromEntries((REVERSIBLE[kind] || cols).map((col) => [col, lead[col] instanceof Date ? lead[col].toISOString() : (lead[col] ?? null)]));
  const cancelled = await syncOpenViewings(client, actor.agency_id, lead.id, kind, c.data, now);
  const eventId = await addEvent(client, lead, actor.id, kind, { ...c.data, prev, version: rows[0].version, ...(cancelled.length ? { cancelled_viewings: cancelled } : {}) }, now);
  return { lead: rows[0], eventId };
}

/**
 * The voice CRM update (step 9), on Confirm: contacted, stage, follow-up and note as one transaction, one event each
 * (so each shows on the timeline and the set undoes together with undoMany).
 * @param {Object} u - { contacted, stage, lostReason, followUp: { at, kind, listingId } | null, note, via }
 * @returns {Promise<{ ok, lead, eventIds } | { unchanged, lead } | { error }>}
 */
async function applyUpdate(pool, actor, key, u, { now = new Date() } = {}) {
  if (u.stage) {
    const err = Stages.stageError(u.stage, u.stage === "lost" ? u.lostReason || "—" : null);
    if (err) return { error: err };
  }
  if (u.followUp) {
    if (!(u.followUp.at instanceof Date) || Number.isNaN(u.followUp.at.getTime())) return { error: "follow_up_time" };
    if (u.followUp.listingId) {
      const x = await pool.query("SELECT 1 FROM listings WHERE " + Vis.units("listings") + " AND id = $1 AND agency_id = $2", [u.followUp.listingId, actor.agency_id]);
      if (!x.rows.length) return { error: "unit_not_found" };
    }
  }
  if (!Authz.isManager(actor)) {
    actor = { ...actor, workspace: await require("../../lib/workspace").stateOf(pool, actor.agency_id, { role: actor.role }) };
  }
  const out = await withTransaction(pool, async (client) => {
    let lead = await loadLead(client, actor.agency_id, key, { forUpdate: true });
    if (!lead) return { error: "not_found" };
    if (!Authz.canEditLead(actor, lead) && !Authz.canCollaborateLead(actor, lead)) return { error: "forbidden" };
    // A retry of a command that already saved (the answer was lost) succeeds without writing again, whatever the version is now.
    if (u.requestId) {
      const done = await client.query("SELECT id FROM lead_events WHERE agency_id = $1 AND lead_id = $2 AND data->>'request_id' = $3 ORDER BY id", [actor.agency_id, lead.id, u.requestId]);
      if (done.rows.length) return { ok: true, replay: true, lead, eventIds: done.rows.map((r) => r.id), kinds: [] };
    }
    if (u.version != null && u.version !== lead.version) return { conflict: true, lead };
    if (u.followUp && u.futureOnly && u.followUp.at <= now) return { error: "follow_up_past" };
    const eventIds = [];
    const kinds = [];
    const step = async (kind, c) => {
      const r = await applyChange(client, actor, lead, kind, u.requestId ? { ...c, data: { ...c.data, request_id: u.requestId } } : c, now);
      lead = r.lead;
      eventIds.push(r.eventId);
      kinds.push({ kind, eventId: r.eventId });
    };
    const via = u.via || null;
    if (u.done) {
      const open = lead.follow_up_status === "open";
      if (!u.showing) {
        if (!open) return { error: "no_open_follow_up" };
        await step("follow_up_done", followUpDone(lead));
      } else {
        const at = await openShowingAt(client, actor.agency_id, lead.id);
        if (!at || new Date(at) > now) return { error: "showing_recorded" };
        const isFollowUp = open && lead.follow_up_kind === "viewing" && new Date(lead.next_follow_up_at) <= now;
        const done = isFollowUp ? followUpDone(lead) : { fields: {}, data: { at: new Date(at).toISOString(), kind: "viewing" } };
        // The showing counts for the lead's broker, whoever tapped; the history still names who tapped.
        const credit = lead.assigned_broker_id && lead.assigned_broker_id !== actor.id ? { credit: lead.assigned_broker_id } : {};
        const noShow = u.came === false ? { came: false } : {}; // closes it without counting as a showing done
        const { rows: [updatedViewing] } = await client.query(
          `WITH target AS (
             SELECT id, status FROM viewings
              WHERE agency_id = $1 AND lead_id = $2 AND status = ANY($5) AND starts_at = $6
              ORDER BY created_at DESC LIMIT 1 FOR UPDATE
           )
           UPDATE viewings v SET status = $3, updated_at = $4
             FROM target t WHERE v.id = t.id
           RETURNING t.id AS viewing_id, t.status AS prev_viewing_status`,
          [actor.agency_id, lead.id, u.came === false ? "no_show" : "attended", now.toISOString(), OPEN_VIEWING, at]
        );
        const viewingMeta = updatedViewing ? { viewing_id: updatedViewing.viewing_id, prev_viewing_status: updatedViewing.prev_viewing_status } : {};
        await step("follow_up_done", { ...done, data: { ...done.data, ...viewingMeta, ...credit, ...noShow } });
      }
    }
    if (u.contacted) {
      const c = contactChange(lead, actor, now);
      await step("contacted", { fields: c.fields, data: { ...c.data, via } });
    }
    if (u.stage) {
      if (u.stage === "lost" && !u.confirmLiveDeal && lead.stage !== "lost") {
        const live = await liveDealsForLead(client, actor.agency_id, lead.id);
        if (live.length) return { warning: "lead_has_live_deal", deals: live, lead };
      }
      const reason = u.stage === "lost" ? cleanText(u.lostReason || "—", 200) : null;
      const closeFu = Stages.isClosed(u.stage) && lead.follow_up_status === "open" ? CLEAR_FOLLOW_UP : {};
      if (lead.stage !== u.stage || (lead.lost_reason || null) !== reason) await step("stage", { fields: { stage: u.stage, lost_reason: reason, ...closeFu }, data: { from: lead.stage, to: u.stage, lost_reason: reason, via } });
    }
    if (u.followUp && !Stages.isClosed(lead.stage)) {
      const f = u.followUp;
      await step("follow_up_set", {
        fields: { next_follow_up_at: f.at.toISOString(), follow_up_kind: f.kind, follow_up_listing_id: f.listingId || null, follow_up_note: null, follow_up_status: "open", follow_up_reminded_at: null, follow_up_reminded_steps: [] },
        data: { at: f.at.toISOString(), kind: f.kind, listing_id: f.listingId || null, via }
      });
    }
    if (u.note) await step("note", { fields: {}, data: { text: cleanText(u.note, NOTE_MAX), via } });
    if (!eventIds.length) return { unchanged: true, lead };
    return { ok: true, lead, eventIds, kinds };
  });
  // The team lead hears each step after the commit (one notice per step, as with the single actions).
  if (out.ok && !out.lead.is_private) for (const k of out.kinds) await tellTeamLead(pool, actor, out.lead, k.kind, k.eventId, now);
  return out;
}

/** Inside the deal's transaction (services/deals.js): the lead is won, with a "deal" event (not undoable). */
async function recordDeal(client, actor, leadId, { dealId, ref, price, unitCode, closedListingId = null, closedListingVersion = null }, now = new Date()) {
  const lead = await loadLead(client, actor.agency_id, leadId, { forUpdate: true });
  if (!lead) return null;
  let originalStage = lead.stage;
  let originalLostReason = lead.lost_reason || null;
  if (lead.stage === "won") {
    const { rows: [prev] } = await client.query(
      "SELECT data FROM lead_events WHERE agency_id = $1 AND lead_id = $2 AND kind = 'deal' AND undone_at IS NULL ORDER BY id DESC LIMIT 1",
      [actor.agency_id, lead.id]
    );
    if (prev?.data?.original_stage && prev.data.original_stage !== "won") {
      originalStage = prev.data.original_stage;
      originalLostReason = prev.data.original_lost_reason ?? null;
    } else if (prev?.data?.from && prev.data.from !== "won") {
      originalStage = prev.data.from;
      originalLostReason = prev.data.prev?.lost_reason ?? null;
    }
  }
  const closeFu = lead.follow_up_status === "open" ? CLEAR_FOLLOW_UP : {};
  const meta = {
    deal_id: dealId, ref, price, unit_code: unitCode,
    from: lead.stage, original_stage: originalStage, original_lost_reason: originalLostReason,
    ...(closedListingId ? { closed_listing_id: closedListingId, closed_listing_version: closedListingVersion } : {})
  };
  return applyChange(client, actor, lead, "deal", { fields: { stage: "won", lost_reason: null, ...closeFu }, data: meta }, now);
}

/** Active (signed/paid) deals on a lead, used to warn before manual Lost or before restoring stage on cancel. */
async function liveDealsForLead(client, agencyId, leadId, excludeDealId = null) {
  const params = [agencyId, leadId];
  let sql = "SELECT id, ref, status, unit_code, deal_type FROM deals WHERE agency_id = $1 AND lead_id = $2 AND status IN ('signed', 'paid')";
  if (excludeDealId) { params.push(excludeDealId); sql += " AND id <> $3"; }
  return (await client.query(`${sql} ORDER BY created_at DESC LIMIT 5`, params)).rows;
}

/** Inside a deal cancellation/reversal transaction: restore the stage before the first continuous live deal, if no other live deal remains. */
async function restoreDealStage(client, actor, leadId, { dealId, fromStage = null, lostReason = null, now = new Date() } = {}) {
  const lead = await loadLead(client, actor.agency_id, leadId, { forUpdate: true });
  if (!lead || lead.stage !== "won") return { skipped: "not_won", lead };
  const remaining = await liveDealsForLead(client, actor.agency_id, leadId, dealId);
  if (remaining.length) return { skipped: "other_live_deals", remaining, lead };
  const { rows: [lastDeal] } = await client.query(
    "SELECT id, data FROM lead_events WHERE agency_id = $1 AND lead_id = $2 AND kind = 'deal' AND undone_at IS NULL AND data->>'deal_id' = $3 ORDER BY id DESC LIMIT 1",
    [actor.agency_id, leadId, dealId]
  );
  // Preserve any later independent stage change (e.g. someone manually moved the lead after the deal event).
  if (lastDeal) {
    const { rows: laterStage } = await client.query(
      "SELECT 1 FROM lead_events WHERE agency_id = $1 AND lead_id = $2 AND id > $3 AND kind = 'stage' AND undone_at IS NULL LIMIT 1",
      [actor.agency_id, leadId, lastDeal.id]
    );
    if (laterStage.length) return { skipped: "later_stage_change", lead };
  }
  const target = fromStage || lastDeal?.data?.original_stage || lastDeal?.data?.from || null;
  if (!target || target === "won" || !Stages.STAGES.includes(target)) return { skipped: "unknown_stage", lead };
  const reason = target === "lost" ? (lostReason ?? lastDeal?.data?.original_lost_reason ?? "—") : null;
  return applyChange(client, actor, lead, "stage", {
    fields: { stage: target, lost_reason: reason },
    data: { deal_id: dealId, from: lead.stage, to: target, lost_reason: reason, via: "deal_cancel" }
  }, now);
}

/** Undoes a set of events (newest first); stops at the first that can't be undone and reports which succeeded. */
async function undoMany(pool, actor, eventIds, { now = new Date() } = {}) {
  let last = null;
  const undone = [];
  for (const id of [...eventIds].sort((a, b) => Number(b) - Number(a))) {
    last = await undo(pool, actor, id, { now });
    if (!last.ok) return { ...last, undone };
    undone.push(id);
  }
  return last ? { ...last, undone } : { error: "not_found", undone };
}

/** Managers only: assign to a broker of the agency, or back to the unassigned pool (null). */
async function assignLead(pool, actor, key, toBrokerId, { version = null, now = new Date(), notify = true, requestId = null, note = null } = {}) {
  const denied = await require("../../lib/entitlements").assertAllowed(pool, actor, "assignLeads");
  if (denied) return denied;
  let target = null;
  if (toBrokerId) {
    target = await brokerById(pool, actor.agency_id, toBrokerId);
    if (!target || !target.is_active || Authz.isDataEntry(target)) return { error: "assignee" };
    if (Rules.awayNow(target, now)) return { error: "assignee_away" };
  }
  // Managers may reassign anything; a team lead only within their team, or back to the managers (no one).
  const found = await loadLead(pool, actor.agency_id, key);
  if (!found) return { error: "not_found" };
  const agencyOpen = await LeadScope.open(pool, actor);
  if (!Authz.canReassignLead(actor, found, target ? target.team_lead_id : null, target ? target.id : null, agencyOpen)) return { error: "forbidden" };
  const deadline = target && target.id !== actor.id ? await LeadRules.deadlineFor(pool, actor.agency_id, now) : null;
  const handoverNote = cleanText(note, NOTE_MAX);
  const change = (lead) =>
      lead.assigned_broker_id === (target?.id || null)
        ? { unchanged: true }
        : {
            fields: {
              assigned_broker_id: target?.id || null,
              follow_up_reminded_at: null,
              assigned_at: target ? now.toISOString() : null,
              response_due_at: deadline && Stages.neverTried(lead) ? deadline.toISOString() : null,
              response_jumps: 0
            },
            data: { from: lead.assigned_broker_id, to: target?.id || null, to_name: target?.name || null, ...(handoverNote ? { handover_note: handoverNote } : {}) }
          };
  const r = await withTransaction(pool, async (client) => {
    // The assignee is read again under a lock: someone suspended meanwhile is refused (their suspension waits for this, or this for it).
    if (target && !(await client.query("SELECT is_active FROM brokers WHERE id = $1 AND agency_id = $2 FOR SHARE", [target.id, actor.agency_id])).rows[0]?.is_active) return { error: "assignee" };
    return mutateInTransaction(pool, actor, key, { kind: "assigned", version, manage: false, now, requestId, client, takeUnassigned: agencyOpen }, change);
  });
  if (r.ok && !r.replay && !r.lead.is_private) await tellTeamLead(pool, actor, r.lead, "assigned", r.eventId, now);
  if (r.ok && !r.replay && target) {
    await pool.query("UPDATE saved_searches SET broker_id = $3, updated_at = $4 WHERE agency_id = $1 AND lead_id = $2 AND fulfilled_at IS NULL", [actor.agency_id, r.lead.id, target.id, now.toISOString()]);
  }
  if (r.ok && !r.replay && target && target.id !== actor.id) await pool.query("UPDATE brokers SET last_lead_at = $2 WHERE id = $1", [target.id, now.toISOString()]);
  if (r.ok && !r.replay && notify) r.notified = await sendCard(pool, actor, r.lead, target?.id, now);
  if (r.ok && !r.replay && !target && !Authz.isManager(actor)) r.notified = r.notified.concat(await alertManagersReturned(pool, actor, r.lead, now));
  return r;
}

/** Q4: any stage to any other; lost needs a reason. */
async function claimLead(pool, actor, key, { version = null, now = new Date() } = {}) {
  const workspace = await require("../../lib/workspace").stateOf(pool, actor.agency_id, { role: actor.role });
  const broker = { ...actor, workspace };
  // "Take it" for managers and team leads: the lead is assigned to themselves (the same rules as Assign), so it works in any
  // office setup and on a team member's lead, not only on an open-pool lead.
  if (Authz.isManager(actor) || Authz.isTeamLead(actor)) {
    const found = await loadLead(pool, actor.agency_id, key);
    if (found && !Authz.canClaimLead(broker, found)) return assignLead(pool, actor, key, actor.id, { version, now, notify: false });
  }
  return withTransaction(pool, async (client) => {
    const lead = await loadLead(client, broker.agency_id, key, { forUpdate: true });
    if (!lead) return { error: "not_found" };
    if (!Authz.canClaimLead(broker, { ...lead, assigned_broker_id: null })) return { error: "forbidden" };
    if (lead.assigned_broker_id || (version !== null && Number(version) !== lead.version)) return { conflict: true, lead };
    const change = {
      fields: { assigned_broker_id: broker.id, assigned_at: now.toISOString(), response_due_at: null, response_jumps: 0 },
      data: { from: null, to: broker.id, to_name: broker.name || null }
    };
    return { ok: true, ...(await applyChange(client, broker, lead, "assigned", change, now)) };
  });
}

async function setStage(pool, actor, key, { stage, lostReason = null, version = null, now = new Date(), confirmLiveDeal = false } = {}) {
  const err = Stages.stageError(stage, lostReason);
  if (err) return { error: err };
  return withTransaction(pool, async (client) => {
    const locked = await loadLead(client, actor.agency_id, key, { forUpdate: true });
    if (!locked) return { error: "not_found" };
    // Only someone who can see the lead is told about its deals; mutate() answers everyone else.
    if (stage === "lost" && !confirmLiveDeal && locked.stage !== "lost" && await getLead(client, actor, locked.id)) {
      const live = await liveDealsForLead(client, actor.agency_id, locked.id);
      if (live.length) return { warning: "lead_has_live_deal", deals: live, lead: locked };
    }
    return mutate(pool, actor, locked.id, { kind: "stage", version, now, client }, (lead) => {
      const reason = stage === "lost" ? cleanText(lostReason, 200) : null;
      if (lead.stage === stage && (lead.lost_reason || null) === reason) return { unchanged: true };
      const closeFu = Stages.isClosed(stage) && lead.follow_up_status === "open" ? CLEAR_FOLLOW_UP : {};
      return { fields: { stage, lost_reason: reason, ...closeFu }, data: { from: lead.stage, to: stage, lost_reason: reason } };
    });
  });
}

/** An internal note on the timeline (never in a client copy). */
async function addNote(pool, actor, key, text, { version = null, now = new Date() } = {}) {
  const note = String(text ?? "").trim();
  if (!note) return { error: "note_empty" };
  if (note.length > NOTE_MAX) return { error: "note_too_long" };
  return mutate(pool, actor, key, { kind: "note", version, now }, () => ({ fields: {}, data: { text: note } }));
}

/**
 * The broker talked to the client: a new lead moves to contacted and its response deadline ends. The first contact by
 * the broker someone gave the lead to records how many minutes it took (speed-to-lead, R3).
 */
function contactChange(lead, actor, now, outcome = null) {
  const data = { from: lead.stage };
  if (!lead.last_contact_at && lead.assigned_at && lead.assigned_broker_id === actor.id && lead.created_by_broker_id !== actor.id) {
    data.response_min = Rules.minutesBetween(lead.assigned_at, now);
  }
  const unreached = outcome && Stages.UNREACHED_OUTCOMES.includes(outcome);
  const nextStage = unreached || outcome === "call_later"
    ? lead.stage
    : outcome === "interested" && ["new", "contacted"].includes(lead.stage)
      ? "interested"
      : Stages.stageAfterContact(lead.stage);
  // Keep last_contact_at unchanged when the client wasn't reached (no_answer/busy), while still ending the first-response SLA clock.
  const fields = {
    ...(unreached ? {} : { last_contact_at: now.toISOString() }),
    stage: nextStage,
    response_due_at: null
  };
  // Any reached contact clears a stale retry outcome; an explicit outcome is kept as given.
  if (outcome) {
    fields.last_call_outcome = outcome;
    data.outcome = outcome;
  } else if (["no_answer", "busy", "call_later"].includes(lead.last_call_outcome)) fields.last_call_outcome = "answered";
  return { fields, data };
}

/** The broker talked to the client: a new lead moves to contacted. */
async function markContacted(pool, actor, key, { outcome = null, version = null, now = new Date(), requestId = null } = {}) {
  const validOutcome = outcome && Stages.CALL_OUTCOMES.includes(outcome) ? outcome : null;
  return mutate(pool, actor, key, { kind: "contacted", version, now, requestId }, (lead) => {
    return contactChange(lead, actor, now, validOutcome);
  });
}

/** Q5: one open follow-up per lead (a new one replaces it). A viewing may carry a unit of the agency. */
async function setFollowUp(pool, actor, key, { at, kind = "call", listingId = null, note = null, version = null, now = new Date(), requestId = null, client = null } = {}) {
  const when = at instanceof Date ? at : new Date(at);
  if (!at || Number.isNaN(when.getTime())) return { error: "follow_up_time" };
  // A call or viewing is planned ahead: a time that has already passed is refused.
  if (when.getTime() <= now.getTime()) return { error: "follow_up_past" };
  if (!Stages.FOLLOW_UP_KINDS.includes(kind)) return { error: "follow_up_kind" };
  if (listingId) {
    const u = await (client || pool).query("SELECT 1 FROM listings WHERE " + Vis.units("listings") + " AND id = $1 AND agency_id = $2", [listingId, actor.agency_id]);
    if (!u.rows.length) return { error: "unit_not_found" };
  }
  return mutate(pool, actor, key, { kind: "follow_up_set", version, now, requestId, client }, (lead) => (Stages.isClosed(lead.stage) ? { error: "lead_closed" } : {
    fields: { next_follow_up_at: when.toISOString(), follow_up_kind: kind, follow_up_listing_id: listingId, follow_up_note: cleanText(note, 300), follow_up_status: "open", follow_up_reminded_at: null, follow_up_reminded_steps: [] },
    data: { at: when.toISOString(), kind, listing_id: listingId }
  }));
}

const followUpDone = (lead) => ({ fields: { follow_up_status: "done" }, data: { at: lead.next_follow_up_at, kind: lead.follow_up_kind || "call", note: lead.follow_up_note || null } });

/** Returns "stale_occurrence" when a reminder card's target no longer matches the lead's current open follow-up. */
async function checkExpectedFollowUp(client, lead, expected) {
  if (!expected) return null;
  if (lead.follow_up_status !== "open" || !lead.next_follow_up_at) return "stale_occurrence";
  if (expected.kind && (lead.follow_up_kind || "call") !== expected.kind) return "stale_occurrence";
  if (expected.at && new Date(lead.next_follow_up_at).getTime() !== new Date(expected.at).getTime()) return "stale_occurrence";
  if (expected.eventId) {
    const { rows: [latest] } = await client.query(
      `SELECT id FROM lead_events
        WHERE agency_id = $1 AND lead_id = $2 AND kind = 'follow_up_set' AND undone_at IS NULL
          AND COALESCE(data->>'independent', 'false') <> 'true'
        ORDER BY id DESC LIMIT 1`,
      [lead.agency_id, lead.id]
    );
    if (!latest || String(latest.id) !== String(expected.eventId)) return "stale_occurrence";
  }
  return null;
}

/**
 * Cancels the open follow-up call: nothing is left open, the history says it was cancelled, and undo brings it back.
 * A showing is cancelled as a showing (services/viewings.js cancel).
 */
async function cancelFollowUp(pool, actor, key, { version = null, now = new Date(), requestId = null } = {}) {
  return mutate(pool, actor, key, { kind: "follow_up_cancelled", version, now, requestId }, (lead) =>
    lead.follow_up_status === "open" && (lead.follow_up_kind || "call") === "call"
      ? { fields: CLEAR_FOLLOW_UP, data: followUpDone(lead).data }
      : { error: "no_open_follow_up" }
  );
}

/**
 * `note` (how it went) is saved with the completion in one transaction: both or neither, so a retry never writes it twice.
 * `showing` closes the past showing instead: it may be booked while the open follow-up is a call, which stays open.
 */
async function completeFollowUp(pool, actor, key, { version = null, now = new Date(), requestId = null, note = null, showing = false, came = true, expected = null } = {}) {
  const text = String(note ?? "").trim();
  if ((text || showing) && !expected) return applyUpdate(pool, actor, key, { done: true, showing, came, note: text, version, requestId }, { now });
  return withTransaction(pool, async (client) => {
    const lead = await getLead(client, actor, key);
    if (!lead) return { error: "not_found" };
    const locked = await loadLead(client, actor.agency_id, lead.id, { forUpdate: true });
    if (!locked) return { error: "not_found" };
    const stale = await checkExpectedFollowUp(client, locked, expected);
    if (stale) return { error: stale };
    return mutate(pool, actor, locked.id, { kind: "follow_up_done", version, now, requestId, client }, (cur) =>
      cur.follow_up_status === "open" ? followUpDone(cur) : { error: "no_open_follow_up" }
    );
  });
}

/** "📅 Postpone": the open follow-up moves `days` Cairo calendar days on at the same local time (past now), kind and unit kept. */
async function postponeFollowUp(pool, actor, key, { days = 1, version = null, now = new Date(), expected = null } = {}) {
  return withTransaction(pool, async (client) => {
    const visible = await getLead(client, actor, key);
    if (!visible) return { error: "not_found" };
    const locked = await loadLead(client, actor.agency_id, visible.id, { forUpdate: true });
    if (!locked) return { error: "not_found" };
    const stale = await checkExpectedFollowUp(client, locked, expected);
    if (stale) return { error: stale };
    if (locked.follow_up_status !== "open" || !locked.next_follow_up_at) return { error: "no_open_follow_up" };
    const oldAt = locked.next_follow_up_at;
    let newAt = Stages.addCairoDays(oldAt, days);
    while (newAt <= now) newAt = Stages.addCairoDays(newAt, 1);
    let viewingId = null;
    if (locked.follow_up_kind === "viewing") {
      const { rows: [v] } = await client.query(
        `SELECT id FROM viewings
          WHERE agency_id = $1 AND lead_id = $2 AND status = ANY($3) AND starts_at = $4
          ORDER BY created_at DESC LIMIT 1 FOR UPDATE`,
        [locked.agency_id, locked.id, OPEN_VIEWING, oldAt]
      );
      viewingId = v?.id || null;
    }
    const out = await mutate(pool, actor, locked.id, { kind: "follow_up_set", version, now, client }, (cur) => ({
      fields: { next_follow_up_at: newAt.toISOString(), follow_up_reminded_at: null, follow_up_reminded_steps: [] },
      data: { at: newAt.toISOString(), kind: cur.follow_up_kind, listing_id: cur.follow_up_listing_id, postponed: true, ...(viewingId ? { viewing_id: viewingId } : {}) }
    }));
    if (out.ok && !out.replay && viewingId) {
      await client.query(
        `UPDATE viewings
            SET starts_at = $3, status = 'proposed', client_proposed_at = NULL, client_note = NULL,
                responded_at = NULL, reminded_steps = '{}', reminded_at = NULL, updated_at = $4
          WHERE id = $1 AND agency_id = $2`,
        [viewingId, locked.agency_id, newAt.toISOString(), now.toISOString()]
      );
    }
    return out;
  });
}

/**
 * Reverts a reversible event within 10 minutes, if every later change was undone too (else a conflict).
 * @returns {Promise<{ ok, lead } | { error: "not_found"|"forbidden"|"not_undoable"|"undo_expired"|"already_undone" } | { conflict, lead }>}
 */
/** A team lead's own reassignment: undoable when the assignee it restores is in their team, or nobody. */
async function teamLeadMayUndoAssign(client, actor, ev) {
  if (!Authz.isTeamLead(actor) || ev.broker_id !== actor.id) return false;
  const prevId = ev.data?.prev?.assigned_broker_id || null;
  if (!prevId || prevId === actor.id) return true;
  const { rows } = await client.query("SELECT team_lead_id FROM brokers WHERE id = $1 AND agency_id = $2", [prevId, actor.agency_id]);
  return rows[0]?.team_lead_id === actor.id;
}

async function undo(pool, actor, eventId, { now = new Date() } = {}) {
  if (!/^\d+$/.test(String(eventId))) return { error: "not_found" };
  return withTransaction(pool, async (client) => {
    // Match assignLead/suspend lock order: lock the target (previous) broker FOR SHARE before locking the lead.
    const { rows: [peek] } = await client.query("SELECT kind, lead_id, data->'prev'->>'assigned_broker_id' AS prev_broker_id FROM lead_events WHERE id = $1 AND agency_id = $2", [eventId, actor.agency_id]);
    if (!peek) return { error: "not_found" };
    let lockedPrevActive = true;
    const lockedPrevId = peek.kind === "assigned" ? peek.prev_broker_id || null : null;
    if (lockedPrevId) {
      const { rows: [prevBroker] } = await client.query("SELECT is_active FROM brokers WHERE id = $1 AND agency_id = $2 FOR SHARE", [lockedPrevId, actor.agency_id]);
      lockedPrevActive = Boolean(prevBroker?.is_active);
    }
    const lead = await loadLead(client, actor.agency_id, peek.lead_id, { forUpdate: true });
    if (!lead) return { error: "not_found" };
    const { rows } = await client.query("SELECT * FROM lead_events WHERE id = $1 AND agency_id = $2 AND lead_id = $3 FOR UPDATE", [eventId, actor.agency_id, lead.id]);
    const ev = rows[0];
    if (!ev) return { error: "not_found" };
    if (ev.kind === "assigned") {
      // A team lead may cancel their own reassignment when the assignee it restores is in their team (or nobody).
      if (!Authz.canManageLeads(actor) && !(await teamLeadMayUndoAssign(client, actor, ev))) return { error: "forbidden" };
    } else if (!Authz.canEditLead(actor, lead)) return { error: "forbidden" };
    if (!(ev.kind in REVERSIBLE)) return { error: "not_undoable" };
    if (ev.undone_at) return { error: "already_undone" };
    if (ev.broker_id !== actor.id && !Authz.isManager(actor)) return { error: "forbidden" };
    if (now.getTime() - new Date(ev.created_at).getTime() > UNDO_MS) return { error: "undo_expired" };
    // Undo works like a stack: only if every later change was itself undone (each change is an event).
    const later = await client.query(
      "SELECT 1 FROM lead_events WHERE agency_id = $1 AND lead_id = $2 AND id > $3 AND undone_at IS NULL AND kind <> 'undo' LIMIT 1",
      [actor.agency_id, lead.id, ev.id]
    );
    if (later.rows.length) return { conflict: true, lead };
    // Refuse restoring an open assignment to a suspended or missing broker before changing anything.
    if (ev.kind === "assigned") {
      const prevBrokerId = ev.data?.prev?.assigned_broker_id || null;
      if (prevBrokerId && (prevBrokerId !== lockedPrevId || !lockedPrevActive)) return { error: "previous_broker_suspended", lead };
    }
    const prev = ev.data.prev || {};
    const cols = Object.keys(prev);
    const upd = await client.query(
      `UPDATE leads SET ${cols.map((col, i) => `${col} = $${i + 3}, `).join("")}updated_at = $${cols.length + 3}, version = version + 1
        WHERE id = $1 AND agency_id = $2 RETURNING *`,
      [lead.id, actor.agency_id, ...cols.map((col) => prev[col]), now.toISOString()]
    );
    await client.query("UPDATE lead_events SET undone_at = $3 WHERE id = $1 AND agency_id = $2", [ev.id, actor.agency_id, now.toISOString()]);
    if (ev.kind === "follow_up_done" && ev.data?.viewing_id && ev.data?.prev_viewing_status) {
      await client.query(
        "UPDATE viewings SET status = $3, updated_at = $4 WHERE id = $1 AND agency_id = $2 AND status IN ('attended', 'no_show')",
        [ev.data.viewing_id, actor.agency_id, ev.data.prev_viewing_status, now.toISOString()]
      );
    }
    await addEvent(client, lead, actor.id, "undo", { event_id: ev.id, kind: ev.kind }, now);
    // The showings that change cancelled come back as they were; one booked in its place since is cancelled instead.
    // A showing booking (a viewing follow-up) undone is cancelled too, the first one on a lead included: otherwise the
    // client's link keeps working and its reminders keep firing.
    const back = Array.isArray(ev.data.cancelled_viewings) ? ev.data.cancelled_viewings.filter((v) => v && v.id && OPEN_VIEWING.includes(v.status)) : [];
    const booked = ev.kind === "follow_up_set" && ev.data.kind === "viewing";
    if (back.length || booked) {
      await client.query(
        "UPDATE viewings SET status = 'cancelled', updated_at = $4 WHERE agency_id = $1 AND lead_id = $2 AND status IN ('proposed', 'confirmed', 'reschedule') AND created_at >= $3 AND NOT (id = ANY($5::uuid[]))",
        [actor.agency_id, lead.id, new Date(ev.created_at).toISOString(), now.toISOString(), back.map((v) => v.id)]
      );
      for (const v of back) {
        await client.query("UPDATE viewings SET status = $4, updated_at = $3 WHERE id = $1 AND agency_id = $2 AND lead_id = $5 AND status = 'cancelled'", [v.id, actor.agency_id, now.toISOString(), v.status, lead.id]);
      }
    }
    let after = upd.rows[0];
    // An undone reassignment: the person it was given to loses its "New lead for you" notice, and the lead's open saved
    // searches go back to the holder it returns to (assignLead moved them).
    if (ev.kind === "assigned" && ev.data.to && ev.data.to !== after.assigned_broker_id) {
      await client.query(
        "UPDATE notifications SET dismissed_at = $5, read_at = COALESCE(read_at, $5) WHERE agency_id = $1 AND broker_id = $2 AND lead_id = $3 AND kind = 'assignment' AND created_at >= $4 AND dismissed_at IS NULL",
        [actor.agency_id, ev.data.to, lead.id, new Date(ev.created_at).toISOString(), now.toISOString()]
      );
      if (after.assigned_broker_id) {
        await client.query(
          "UPDATE saved_searches SET broker_id = $4, updated_at = $5 WHERE agency_id = $1 AND lead_id = $2 AND broker_id = $3 AND fulfilled_at IS NULL",
          [actor.agency_id, lead.id, ev.data.to, after.assigned_broker_id, now.toISOString()]
        );
      }
    }
    const freed = await reopenedFields(client, lead, { stage: after.stage });
    if (freed && after.assigned_broker_id === lead.assigned_broker_id) {
      after = (await client.query("UPDATE leads SET assigned_broker_id = NULL, assigned_at = NULL, response_due_at = NULL WHERE id = $1 AND agency_id = $2 RETURNING *", [lead.id, actor.agency_id])).rows[0];
    }
    return { ok: true, lead: after, undoneKind: ev.kind };
  });
}

/** The timeline entry of a saved request (services/leadRequests.js holds the request itself). */
async function noteRequest(pool, actor, key, filters, { now = new Date(), requestId = null } = {}) {
  if (!filters || typeof filters !== "object") return { error: "request_empty" };
  return mutate(pool, actor, key, { kind: "request_set", now }, () => ({ fields: {}, data: { filters, ...(requestId ? { request_id: requestId } : {}) } }));
}

/** An offer added or answered (services/leadOffers.js holds the offer itself): on the timeline, not undoable. */
async function noteOffer(pool, actor, key, data, { now = new Date(), requestId = null, version = null, client = null } = {}) {
  return mutate(pool, actor, key, { kind: "offer", now, requestId, version, client }, () => ({ fields: {}, data }));
}

/** A unit sent to the client (services/leadRequests.js sendToClient): on the timeline, not undoable. */
async function logMatchSent(pool, actor, key, listing, { now = new Date() } = {}) {
  return mutate(pool, actor, key, { kind: "match_sent", now }, () => ({ fields: {}, data: { listing_id: listing.id, code: listing.code } }));
}

/* ---------------------------------------------------------------------- */
/* Reads (role-scoped in SQL)                                              */
/* ---------------------------------------------------------------------- */

/** The lead if the broker may see it, else null (a colleague's lead and another agency's look the same). */
/** The client's language (ar | en | null = the broker's). Only the client's messages use it; no timeline event, no screen change. */
async function setLang(pool, actor, key, lang, { version = null, now = new Date() } = {}) {
  const next = lang === "en" ? "en" : lang === "ar" ? "ar" : null;
  return withTransaction(pool, async (client) => {
    const lead = await loadLead(client, actor.agency_id, key, { forUpdate: true });
    if (!lead) return { error: "not_found" };
    if (!Authz.canEditLead(actor, lead)) return { error: "forbidden" };
    if (version !== null && version !== undefined && Number(version) !== lead.version) return { conflict: true, lead };
    if ((lead.lang || null) === next) return { unchanged: true, lead };
    const { rows } = await client.query(
      "UPDATE leads SET lang = $3, updated_at = $4, version = version + 1 WHERE id = $1 AND agency_id = $2 RETURNING *",
      [lead.id, actor.agency_id, next, now.toISOString()]
    );
    return { ok: true, lead: rows[0] };
  });
}

module.exports = { UNDO_MS, mutate, applyChange, applyUpdate, recordDeal, liveDealsForLead, restoreDealStage, undoMany, assignLead, claimLead, setStage, addNote, markContacted, setFollowUp, completeFollowUp, cancelFollowUp, postponeFollowUp, undo, noteRequest, noteOffer, logMatchSent, setLang };
