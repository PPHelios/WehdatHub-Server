// services/leadMerge.js — Duplicate lead merge (Release B, N8, managers). Two records for one client (saved under two
// different numbers) become one: the kept lead gains the other's numbers (up to 3; any extra is written into a note
// so nothing is lost), its name, source and notes where its own are empty, the further stage (a won lead stays won),
// the open follow-up when it has none, and the latest contact. Everything that pointed at the other lead moves over
// (history events, requests and their matches, share links, viewings, deals, notifications), a "merged" event is added
// and the other record is deleted. It can't be undone, so the page asks for the other lead's reference to confirm.
"use strict";

const Card = require("../domain/leadCard");
const Stages = require("../domain/leadStages");
const { withTransaction } = require("../lib/db");
const { isManager } = require("../lib/authz");
const Vis = require("../lib/visibility");

const MAX_PHONES = 3;
const MOVE = ["lead_events", "saved_searches", "lead_matches", "share_links", "compare_links", "viewings", "deals", "lead_offers", "payment_offers", "notifications"];
// Optional links that would only SET NULL when the dropped lead goes: point them at the kept lead instead.
const RELINK = [["portal_enquiries", "lead_id"], ["leases", "tenant_lead_id"], ["lead_intake_log", "lead_id"], ["cold_call_rows", "converted_lead_id"]];

const STAGE_RANK = { won: 100, reservation: 50, negotiation: 40, viewing: 30, interested: 20, contacted: 10, new: 0, future_opportunity: -1, lost: -2, junk: -3 };
const rank = (s) => (s in STAGE_RANK ? STAGE_RANK[s] : -10);

/** Format an open follow-up as a plain note line so replacing or clearing it never loses history. */
function followUpHistoryNote(lead) {
  const when = lead.next_follow_up_at ? new Date(lead.next_follow_up_at).toISOString() : null;
  const parts = [lead.follow_up_kind || "follow-up", when, lead.follow_up_note || null].filter(Boolean);
  return `${Card.refLabel(lead.ref)} follow-up replaced: ${parts.join(" · ")}`.slice(0, 1000);
}

/** The kept lead's fields after the merge (pure). */
function mergedFields(keep, drop, { assigneeChoice = null, followUpChoice = null } = {}) {
  const phones = [...new Set([...(keep.phones || []), ...(drop.phones || [])])];
  const extra = phones.slice(MAX_PHONES);
  const stage = rank(drop.stage) > rank(keep.stage) ? drop.stage : keep.stage;
  const closed = Stages.isClosed(stage);
  const later = (a, b) => (!a ? b || null : !b ? a : new Date(a) > new Date(b) ? a : b);
  const keepOpen = keep.follow_up_status === "open";
  const dropOpen = drop.follow_up_status === "open";
  const takeFollowUp = !closed && ((!keepOpen && dropOpen) || (keepOpen && dropOpen && followUpChoice === "drop"));
  const clearFollowUp = closed && keepOpen;
  const hasAssigneeConflict = Boolean(keep.assigned_broker_id && drop.assigned_broker_id && keep.assigned_broker_id !== drop.assigned_broker_id);
  const assigned_broker_id = hasAssigneeConflict && assigneeChoice === "drop"
    ? drop.assigned_broker_id
    : keep.assigned_broker_id || drop.assigned_broker_id || null;
  const notes = [keep.notes, drop.notes].filter(Boolean).join("\n—\n").slice(0, 4000) || null;
  return {
    phones: phones.slice(0, MAX_PHONES),
    extra,
    name: keep.name || drop.name || null,
    source: keep.source || drop.source || null,
    lang: keep.lang || drop.lang || null,
    notes,
    stage,
    lost_reason: stage === "lost" ? keep.lost_reason || drop.lost_reason : null,
    assigned_broker_id,
    last_contact_at: later(keep.last_contact_at, drop.last_contact_at),
    hot_at: later(keep.hot_at, drop.hot_at),
    clearFollowUp,
    follow_up: takeFollowUp ? { next_follow_up_at: drop.next_follow_up_at, follow_up_kind: drop.follow_up_kind, follow_up_listing_id: drop.follow_up_listing_id, follow_up_note: drop.follow_up_note, follow_up_status: "open" } : null
  };
}

/**
 * Merges `dropKey` into `keepKey`. confirm must be the other lead's reference ("L-0042").
 * When competing active reminders or differing non-null assignees exist, explicit keep/drop choices
 * and previewed versions are required before any mutation runs.
 * @returns {Promise<{ ok, lead, moved } | { error: string }>}
 */
async function merge(pool, manager, keepKey, dropKey, { confirm = "", now = new Date(), keepVersion = null, dropVersion = null, assigneeChoice = null, followUpChoice = null, note = null } = {}) {
  if (!isManager(manager)) return { error: "forbidden" };
  return withTransaction(pool, async (client) => {
    const load = async (key) => {
      const ref = Card.parseRef(key) || (/^\d+$/.test(String(key)) ? Number(key) : null);
      const byId = /^[0-9a-f-]{36}$/i.test(String(key));
      if (!ref && !byId) return null;
      const { rows } = await client.query(`SELECT * FROM leads WHERE ${Vis.leads("leads")} AND agency_id = $1 AND ${byId ? "id = $2" : "ref = $2"} FOR UPDATE`, [manager.agency_id, byId ? key : ref]);
      return rows[0] || null;
    };
    const keep = await load(keepKey);
    const drop = await load(dropKey);
    if (!keep || !drop) return { error: "not_found" };
    if (keep.id === drop.id) return { error: "same" };
    if (Card.parseRef(confirm) !== drop.ref) return { error: "confirm" };

    const stage = rank(drop.stage) > rank(keep.stage) ? drop.stage : keep.stage;
    const closed = Stages.isClosed(stage);
    const keepOpen = keep.follow_up_status === "open";
    const dropOpen = drop.follow_up_status === "open";
    const hasAssigneeConflict = Boolean(keep.assigned_broker_id && drop.assigned_broker_id && keep.assigned_broker_id !== drop.assigned_broker_id);
    const hasFollowUpConflict = !closed && keepOpen && dropOpen;

    const normChoice = (v) => (v === "keep" || v === "drop" ? v : v === null || v === undefined || v === "" ? null : "invalid");
    const aChoice = normChoice(assigneeChoice);
    const fChoice = normChoice(followUpChoice);
    if (aChoice === "invalid" || fChoice === "invalid") return { error: "invalid_choice" };

    const parseVer = (v) => (v === null || v === undefined || v === "" ? null : /^\d+$/.test(String(v)) ? Number(v) : NaN);
    const kv = parseVer(keepVersion);
    const dv = parseVer(dropVersion);
    if (Number.isNaN(kv) || Number.isNaN(dv)) return { error: "stale" };
    if ((kv !== null && kv !== Number(keep.version)) || (dv !== null && dv !== Number(drop.version))) return { error: "stale" };
    // Installed apps send no versions and no choices: for them the old rule stands, the kept record wins.
    if (kv !== null || dv !== null || aChoice || fChoice) {
      if ((hasAssigneeConflict || hasFollowUpConflict) && (kv === null || dv === null)) return { error: "stale" };
      if (hasAssigneeConflict && !aChoice) return { error: "assignee_choice_required" };
      if (hasFollowUpConflict && !fChoice) return { error: "follow_up_choice_required" };
    }

    const handoverNote = typeof note === "string" ? note.trim() : "";
    if (handoverNote.length > 1000) return { error: "note_too_long" };

    const f = mergedFields(keep, drop, { assigneeChoice: aChoice, followUpChoice: fChoice });
    const moved = {};
    // A broker's "needs help" flag moves too; where the same broker already has an open one on the kept lead, the duplicate goes with the dropped lead.
    const flags = await client.query(
      `UPDATE lead_requests SET lead_id = $1 WHERE lead_id = $2 AND agency_id = $3
          AND (handled_at IS NOT NULL OR NOT EXISTS (SELECT 1 FROM lead_requests k WHERE k.lead_id = $1 AND k.broker_id = lead_requests.broker_id AND k.handled_at IS NULL))`,
      [keep.id, drop.id, keep.agency_id]
    );
    moved.lead_requests = flags.rowCount;
    for (const t of MOVE) {
      const r = await client.query(`UPDATE ${t} SET lead_id = $1 WHERE lead_id = $2`, [keep.id, drop.id]);
      moved[t] = r.rowCount;
    }
    for (const [t, c] of RELINK) await client.query(`UPDATE ${t} SET ${c} = $1 WHERE ${c} = $2 AND agency_id = $3`, [keep.id, drop.id, keep.agency_id]);
    // Earlier lease terms keep the lead id too, so a later erasure still finds them.
    await client.query("UPDATE lease_history SET data = jsonb_set(data, '{tenant_lead_id}', to_jsonb($1::text)) WHERE data->>'tenant_lead_id' = $2 AND agency_id = $3", [keep.id, drop.id, keep.agency_id]);
    // The other record goes before the kept one takes its numbers (one primary number per agency).
    await client.query("DELETE FROM leads WHERE " + Vis.leads("leads") + " AND id = $1", [drop.id]);
    // A closed client has no showing to go to, the dropped record's ones included.
    if (Stages.isClosed(f.stage)) {
      await client.query(
        "UPDATE viewings SET status = 'cancelled', updated_at = $3 WHERE agency_id = $1 AND lead_id = $2 AND status IN ('proposed', 'confirmed', 'reschedule')",
        [keep.agency_id, keep.id, now.toISOString()]
      );
    }
    const fu = f.follow_up || {};
    const { rows } = await client.query(
      `UPDATE leads SET phones = $2, name = $3, source = $4, lang = $5, notes = $6, stage = $7, lost_reason = $8, assigned_broker_id = $9,
              last_contact_at = $10, hot_at = $11,
              next_follow_up_at = CASE WHEN $12 THEN $13::timestamptz WHEN $18 THEN NULL ELSE next_follow_up_at END,
              follow_up_kind = CASE WHEN $12 THEN $14 WHEN $18 THEN NULL ELSE follow_up_kind END,
              follow_up_listing_id = CASE WHEN $12 THEN $15::uuid WHEN $18 THEN NULL ELSE follow_up_listing_id END,
              follow_up_note = CASE WHEN $12 THEN $16 WHEN $18 THEN NULL ELSE follow_up_note END,
              follow_up_status = CASE WHEN $12 THEN 'open' WHEN $18 THEN NULL ELSE follow_up_status END,
              follow_up_reminded_at = CASE WHEN $12 OR $18 THEN NULL ELSE follow_up_reminded_at END,
              follow_up_reminded_steps = CASE WHEN $12 OR $18 THEN '{}'::int[] ELSE follow_up_reminded_steps END,
              version = version + 1, updated_at = $17, last_activity_at = $17
        WHERE id = $1 RETURNING *`,
      [keep.id, f.phones, f.name, f.source, f.lang, f.notes, f.stage, f.lost_reason, f.assigned_broker_id, f.last_contact_at, f.hot_at, Boolean(f.follow_up), fu.next_follow_up_at || null, fu.follow_up_kind || null, fu.follow_up_listing_id || null, fu.follow_up_note || null, now.toISOString(), Boolean(f.clearFollowUp)]
    );
    // One client, one open showing: the one the kept follow-up points to (else the newest booked) stays, the other is cancelled.
    if (!Stages.isClosed(f.stage)) {
      const merged = rows[0];
      const showing = merged.follow_up_status === "open" && merged.follow_up_kind === "viewing" ? merged.next_follow_up_at : null;
      await client.query(
        `UPDATE viewings SET status = 'cancelled', updated_at = $3
          WHERE agency_id = $1 AND lead_id = $2 AND status IN ('proposed', 'confirmed', 'reschedule')
            AND id <> (SELECT id FROM viewings WHERE agency_id = $1 AND lead_id = $2 AND status IN ('proposed', 'confirmed', 'reschedule')
                        ORDER BY (starts_at = $4::timestamptz) IS TRUE DESC, created_at DESC, id DESC LIMIT 1)`,
        [keep.agency_id, keep.id, now.toISOString(), showing ? new Date(showing).toISOString() : null]
      );
    }
    const data = {
      from_ref: drop.ref,
      from_name: drop.name || null,
      phones_added: f.phones.filter((p) => !(keep.phones || []).includes(p)).length,
      moved,
      ...(hasAssigneeConflict ? { assignee_choice: aChoice || "keep", kept_assignee_id: f.assigned_broker_id, from_assignee_id: drop.assigned_broker_id } : {}),
      ...(hasFollowUpConflict ? { follow_up_choice: fChoice || "keep" } : {})
    };
    await client.query("INSERT INTO lead_events (agency_id, lead_id, broker_id, kind, data, created_at) VALUES ($1, $2, $3, 'merged', $4, $5)", [keep.agency_id, keep.id, manager.id, JSON.stringify(data), now.toISOString()]);
    const addNote = (text, via) => client.query(
      "INSERT INTO lead_events (agency_id, lead_id, broker_id, kind, data, created_at) VALUES ($1, $2, $3, 'note', $4, $5)",
      [keep.agency_id, keep.id, manager.id, JSON.stringify({ text, via }), now.toISOString()]
    );
    if (hasFollowUpConflict) {
      await addNote(followUpHistoryNote(fChoice === "drop" ? keep : drop), "merge");
    } else if (closed) {
      if (keepOpen) await addNote(followUpHistoryNote(keep), "merge");
      if (dropOpen) await addNote(followUpHistoryNote(drop), "merge");
    }
    if (f.extra.length) await addNote(`${Card.refLabel(drop.ref)}: ${f.extra.join(", ")}`, "merge");
    if (handoverNote) await addNote(handoverNote, "merge_handover");
    return { ok: true, lead: rows[0], moved, from: drop };
  });
}

/** Pure preview of conflicts between two duplicate lead records before merging. */
function previewFields(keep, drop) {
  const result = mergedFields(keep, drop);
  const closed = Stages.isClosed(result.stage);
  const keepOpen = keep.follow_up_status === "open";
  const dropOpen = drop.follow_up_status === "open";
  const conflicts = [];
  const warnings = [];
  if (keep.stage !== drop.stage) {
    conflicts.push("stage");
    warnings.push("stage");
  }
  if (keep.assigned_broker_id && drop.assigned_broker_id && keep.assigned_broker_id !== drop.assigned_broker_id) conflicts.push("assignee");
  if (!closed && keepOpen && dropOpen) conflicts.push("follow_up");
  if (closed && (keepOpen || dropOpen)) warnings.push("follow_up_cleared");
  if (result.extra.length > 0) {
    conflicts.push("phones_overflow");
    warnings.push("phones_overflow");
  }
  const summary = (l) => ({
    ref: Card.refLabel(l.ref),
    version: Number(l.version),
    name: l.name || null,
    stage: l.stage,
    assignedBrokerId: l.assigned_broker_id || null,
    assignedBrokerName: l.assignee_name || null,
    followUpOpen: l.follow_up_status === "open",
    followUpKind: l.follow_up_status === "open" ? l.follow_up_kind || null : null,
    followUpNote: l.follow_up_status === "open" ? l.follow_up_note || null : null,
    nextFollowUpAt: l.follow_up_status === "open" && l.next_follow_up_at ? new Date(l.next_follow_up_at).toISOString() : null,
    phones: l.phones || []
  });
  return { keep: summary(keep), drop: summary(drop), result, conflicts, warnings };
}

/** Loads two leads and returns a merge conflict preview without changing anything. */
async function preview(pool, manager, keepKey, dropKey) {
  if (!isManager(manager)) return { error: "forbidden" };
  const load = async (key) => {
    const ref = Card.parseRef(key) || (/^\d+$/.test(String(key)) ? Number(key) : null);
    const byId = /^[0-9a-f-]{36}$/i.test(String(key));
    if (!ref && !byId) return null;
    const { rows } = await pool.query(
      `SELECT l.*, b.name AS assignee_name
         FROM leads l
         LEFT JOIN brokers b ON b.id = l.assigned_broker_id AND b.agency_id = l.agency_id
        WHERE ${Vis.leads("l")} AND l.agency_id = $1 AND ${byId ? "l.id = $2" : "l.ref = $2"}`,
      [manager.agency_id, byId ? key : ref]
    );
    return rows[0] || null;
  };
  const keep = await load(keepKey);
  const drop = await load(dropKey);
  if (!keep || !drop) return { error: "not_found" };
  if (keep.id === drop.id) return { error: "same" };
  return { ok: true, ...previewFields(keep, drop) };
}

/** The lead a merged-away reference was folded into, when this person may see it; else null. */
async function keptFor(pool, viewer, ref) {
  const gone = require("../domain/leadCard").parseRef(ref);
  if (!gone) return null;
  const { rows: [hit] } = await pool.query("SELECT lead_id FROM lead_events WHERE agency_id = $1 AND kind = 'merged' AND data->>'from_ref' = $2 ORDER BY created_at DESC LIMIT 1", [viewer.agency_id, String(gone)]);
  return hit ? require("./leads").getLead(pool, viewer, hit.lead_id) : null;
}

module.exports = { keptFor, MAX_PHONES, mergedFields, previewFields, preview, merge };
