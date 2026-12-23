// services/leads.js — The CRM's leads: capture with the Q2 duplicate rules, assignment, stage, notes,
// contact, follow-ups, a 10-minute undo, role-scoped lists and lookups, and releasing a leaving broker's leads (P6).
// Every query is scoped by agency; who sees what comes from lib/authz.js (Q1). Lead names and phones never
// go to operation_logs or log lines (PDPL): only the outcome and the L- reference.
"use strict";

const crypto = require("crypto");
const Phone = require("../domain/phone");
const Stages = require("../domain/leadStages");
const { callEventSql } = require("../lib/callEvents");
const Card = require("../domain/leadCard");
const Authz = require("../lib/authz");
const Notifications = require("../lib/notifications");
const LeadRules = require("./leadRules");
const Rules = require("../domain/leadRules");
const { withTransaction, logOperation } = require("../lib/db");
const { getConfig } = require("../config");
const Vis = require("../lib/visibility");
const LeadScope = require("./leadScope");

const MAX_PHONES = 3;
const UNDO_MS = 10 * 60 * 1000;
const NOTE_MAX = 1000;
const NAME_MAX = 60;
const PAGE = 20;
const DAY_MS = 24 * 3600 * 1000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const BROKER_COLS = "id, agency_id, name, role, is_active, preferred_lang, phone_number, phone_normalized, notify_prefs, away_until, team_lead_id";
const LEAD_COLS = "l.*, a.name AS assignee_name, a.role AS assignee_role, a.avatar_path AS assignee_avatar_path, a.team_lead_id AS assignee_team_lead_id, tl.name AS assignee_team_lead_name, c.name AS creator_name";
const FROM_LEADS = "FROM leads l LEFT JOIN brokers a ON a.id = l.assigned_broker_id AND a.agency_id = l.agency_id LEFT JOIN brokers tl ON tl.id = a.team_lead_id AND tl.agency_id = l.agency_id LEFT JOIN brokers c ON c.id = l.created_by_broker_id AND c.agency_id = l.agency_id"; // vis:exempt: every use adds Vis.leads("l") to its WHERE

// The fields each reversible event changes; undo puts them back.
const FOLLOW_UP_FIELDS = ["next_follow_up_at", "follow_up_kind", "follow_up_listing_id", "follow_up_note", "follow_up_status", "follow_up_reminded_at", "follow_up_reminded_steps"];
const CLEAR_FOLLOW_UP = { next_follow_up_at: null, follow_up_kind: null, follow_up_listing_id: null, follow_up_note: null, follow_up_status: null, follow_up_reminded_at: null, follow_up_reminded_steps: [] };
/** A booked showing that still waits for the day (services/viewings.js OPEN). */
const OPEN_VIEWING = ["proposed", "confirmed", "reschedule"];

const REVERSIBLE = {
  stage: ["stage", "lost_reason", ...FOLLOW_UP_FIELDS],
  contacted: ["stage", "last_contact_at", "response_due_at", "last_call_outcome"],
  follow_up_set: FOLLOW_UP_FIELDS,
  follow_up_done: FOLLOW_UP_FIELDS,
  note: [],
  flag: ["flagged_at", "flag_note", "flagged_by"],
  flag_handled: ["flagged_at", "flag_note", "flagged_by"],
  assigned: ["assigned_broker_id", "assigned_at", "response_due_at", "response_jumps"]
};

const en = (b) => b?.preferred_lang === "en";
const L = (b, ar, eng) => (en(b) ? eng : ar);
const leadUrl = (lead) => `/app/leads/${Card.refLabel(lead.ref)}`;

/** Keyed hash of a phone (lead_erasures): the phone itself is never kept after an erase. */
function phoneHash(e164) {
  const key = getConfig().leads.hashKey;
  if (!key) throw new Error("LEAD_HASH_KEY is not set");
  return crypto.createHmac("sha256", key).update(String(e164)).digest("hex");
}

/** True when a client with this number asked to be erased from the actor's agency (the save form warns). */
async function wasErased(pool, actor, e164) {
  const { rows } = await pool.query("SELECT 1 FROM lead_erasures WHERE agency_id = $1 AND phone_hash = $2", [actor.agency_id, phoneHash(e164)]);
  return rows.length > 0;
}

/** Raw numbers (any spelling) → distinct E.164 numbers, or an error code. */
function normalizePhones(raw) {
  const list = (Array.isArray(raw) ? raw : [raw]).map((p) => String(p ?? "").trim()).filter(Boolean);
  if (!list.length) return { error: "phone_required" };
  const out = [];
  for (const p of list) {
    const e164 = Phone.toE164(p);
    if (!e164) return { error: "phone_invalid" };
    if (!out.includes(e164)) out.push(e164);
  }
  if (out.length > MAX_PHONES) return { error: "too_many_phones" };
  return { phones: out };
}

const cleanText = (v, max) => {
  const s = String(v ?? "").replace(/\s+/g, " ").trim();
  return s ? s.slice(0, max) : null;
};

async function brokerById(db, agencyId, id) {
  const { rows } = await db.query(`SELECT ${BROKER_COLS} FROM brokers WHERE id = $1 AND agency_id = $2`, [id, agencyId]);
  return rows[0] || null;
}

/** A lead key: its uuid, its number (42) or its reference ("L-0042"). */
function keyClause(key) {
  if (UUID.test(String(key))) return { sql: "l.id = $2", value: String(key) };
  const ref = Number.isInteger(key) ? key : Card.parseRef(key) || (/^\d+$/.test(String(key)) ? Number(key) : null);
  return ref ? { sql: "l.ref = $2", value: ref } : null;
}

async function loadLead(db, agencyId, key, { forUpdate = false } = {}) {
  const k = keyClause(key);
  if (!k) return null;
  const { rows } = await db.query(
    forUpdate ? `SELECT l.*, (SELECT a.team_lead_id FROM brokers a WHERE a.id = l.assigned_broker_id AND a.agency_id = l.agency_id) AS assignee_team_lead_id FROM leads l WHERE ${Vis.leads("l")} AND l.agency_id = $1 AND ${k.sql} FOR UPDATE` : `SELECT ${LEAD_COLS} ${FROM_LEADS} WHERE ${Vis.leads("l")} AND l.agency_id = $1 AND ${k.sql}`,
    [agencyId, k.value]
  );
  return rows[0] || null;
}

async function addEvent(db, lead, brokerId, kind, data = {}, now = new Date()) {
  const { rows } = await db.query(
    "INSERT INTO lead_events (agency_id, lead_id, broker_id, kind, data, created_at) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id",
    [lead.agency_id, lead.id, brokerId, kind, JSON.stringify(data), now.toISOString()]
  );
  return rows[0].id;
}

/* ---------------------------------------------------------------------- */
/* Notifications (Q2)                                                      */
/* ---------------------------------------------------------------------- */

/** Every active manager except the one who acted (they know already). */
async function alertManagers(pool, actor, { dedupeKey, title, body, url, leadId, now }) {
  const out = [];
  for (const m of await Notifications.managersOf(pool, actor.agency_id)) {
    if (m.id === actor.id) continue;
    await Notifications.notifyBroker(pool, m, { kind: "manager_alert", dedupeKey, title: title(m), body: body(m), url, leadId, now });
    out.push({ broker_id: m.id, kind: "manager_alert" });
  }
  return out;
}

/** The assignee gets the lead card (that's the point of assigning); nobody else hears about it. */
async function sendCard(pool, actor, lead, assigneeId, now) {
  if (!assigneeId || assigneeId === actor.id) return [];
  const b = await brokerById(pool, lead.agency_id, assigneeId);
  if (!b) return [];
  await Notifications.notifyBroker(pool, b, {
    kind: "assignment",
    dedupeKey: `lead_assigned:${lead.id}:${b.id}:${lead.version}`,
    title: L(b, `🧑‍💼 ليد جديد ليك: ${Card.displayName(lead, "ar")} · ${Card.refLabel(lead.ref)}`, `🧑‍💼 New lead for you: ${Card.displayName(lead, "en")} · ${Card.refLabel(lead.ref)}`),
    body: Card.card(lead, { lang: en(b) ? "en" : "ar" }),
    url: leadUrl(lead),
    leadId: lead.id,
    push: { buttons: Notifications.leadButtons(b, lead) },
    now
  });
  return [{ broker_id: b.id, kind: "assignment" }];
}

/** A team lead (or broker) sent a lead back to the pool: every manager (owner included) hears it, the actor does not. */
async function alertManagersReturned(pool, actor, lead, now) {
  const out = [];
  const ref = Card.refLabel(lead.ref);
  for (const m of await Notifications.managersOf(pool, actor.agency_id)) {
    await Notifications.notifyBroker(pool, m, {
      kind: "assignment",
      dedupeKey: `lead_returned:${lead.id}:${m.id}:${lead.version}`,
      title: L(m, `↩️ ليد رجع من ${actor.name}: ${Card.displayName(lead, "ar")} · ${ref}`, `↩️ Lead sent back by ${actor.name}: ${Card.displayName(lead, "en")} · ${ref}`),
      body: Card.card(lead, { lang: en(m) ? "en" : "ar" }),
      url: leadUrl(lead),
      leadId: lead.id,
      now
    });
    out.push({ broker_id: m.id, kind: "assignment" });
  }
  return out;
}

/* ---------------------------------------------------------------------- */
/* Capture                                                               */
/* ---------------------------------------------------------------------- */

/**
 * Adds a lead, or finds the one that already has any of its numbers (Q2).
 * @param {Object} input - { phones, name, kind, lang, source, lawfulBasis, consentNote, notes, assignTo, allowErased, stage, lostReason }
 *   stage: a new lead's starting stage (imports); a merge never changes the stage.
 * @param {Object} opts - { now, quiet }: quiet sends no notification and writes no per-lead log (an import reports once)
 * @returns {Promise<{ outcome: "created"|"merged"|"colleague"|"erased_before"|"invalid", lead?, claimed?, error?, notified: Array }>}
 *   claimed: a broker re-captured an unassigned lead, which is now theirs.
 *   colleague: the number is a colleague's lead; it is not returned, its broker is not messaged, the managers are.
 */
async function captureLead(pool, actor, input = {}, { now = new Date(), quiet = false, routedBroker = null, client: txClient = null, allowAssign = false, treatAssignedColleagueAsColleague = false, keepLeadOnRequestError = false } = {}) {
  const db = txClient || pool;
  const parsed = normalizePhones(input.phones ?? input.phone);
  if (parsed.error) return { outcome: "invalid", error: parsed.error, notified: [] };
  const kind = input.kind || "buyer";
  if (!Stages.KINDS.includes(kind)) return { outcome: "invalid", error: "kind", notified: [] };
  // Too long is refused, never cut silently (QA 2026-11-17).
  if (String(input.name ?? "").trim().length > NAME_MAX) return { outcome: "invalid", error: "name_too_long", notified: [] };
  if (String(input.notes ?? "").trim().length > NOTE_MAX) return { outcome: "invalid", error: "notes_too_long", notified: [] };
  const basis = input.lawfulBasis || "client_request";
  if (!Stages.LAWFUL_BASES.includes(basis)) return { outcome: "invalid", error: "lawful_basis", notified: [] };
  const stage = input.stage || "new";
  const lostReason = stage === "lost" ? cleanText(input.lostReason, 200) || "—" : null;
  if (Stages.stageError(stage, lostReason)) return { outcome: "invalid", error: "stage", notified: [] };
  const Requests = require("./leadRequests");
  const request = Requests.captureFilters(input.requestCriteria, kind, input.requestToken);
  if (request.error && !keepLeadOnRequestError) return { outcome: "invalid", error: request.error, notified: [] };
  const attachRequest = async (client, result) => {
    if (request.error) return { ...result, requestError: request.error };
    if (!request.filters) return result;
    const { lead } = result;
    if (lead.kind !== kind || (result.outcome === "merged" && !Authz.canEditLead(actor, lead) && !result.claimed)) {
      return { ...result, requestError: "request_forbidden" };
    }
    if (keepLeadOnRequestError) await client.query("SAVEPOINT capture_request");
    try {
      const saved = await Requests.saveCapturedRequest(client, actor, lead, request.filters, now);
      if (!saved.error && !saved.duplicate) await addEvent(client, lead, actor.id, "request_set", { filters: request.filters, request_id: saved.request.id }, now);
      if (keepLeadOnRequestError) await client.query("RELEASE SAVEPOINT capture_request");
      return saved.error ? { ...result, requestError: saved.error } : result;
    } catch (err) {
      if (!keepLeadOnRequestError) throw err;
      await client.query("ROLLBACK TO SAVEPOINT capture_request");
      await client.query("RELEASE SAVEPOINT capture_request");
      return { ...result, requestError: "request_failed" };
    }
  };
  const manager = Authz.isManager(actor);
  const workspace = await require("../lib/workspace").stateOf(db, actor.agency_id, { role: actor.role });
  const personal = Authz.isAgencyOwner(actor) && workspace.mode === "solo";
  const canPickAssignee = manager || allowAssign;
  const assignee = canPickAssignee
    ? (input.assignTo !== undefined ? input.assignTo : (personal ? actor.id : null))
    : actor.id;
  if (assignee && assignee !== actor.id) {
    const b = await brokerById(db, actor.agency_id, assignee);
    if (!b || !b.is_active) return { outcome: "invalid", error: "assignee", notified: [] };
    if (Rules.awayNow(b, now)) return { outcome: "invalid", error: "assignee_away", notified: [] };
  }
  // R3: a lead someone else gives a broker must be contacted in time (when the agency's rule is on).
  const due = assignee && assignee !== actor.id && stage === "new" ? await LeadRules.deadlineFor(db, actor.agency_id, now) : null;

  // The campaign the broker picked, else the one running now on the lead's platform (none when nothing matches).
  const Campaigns = require("./campaigns");
  const pickedPlatform = input.campaignId ? await Campaigns.platformOf(db, actor.agency_id, input.campaignId) : null;
  if (input.campaignId && !pickedPlatform) return { outcome: "invalid", error: "campaign", notified: [] };
  // The forms fill "App" or "Web" when no source is chosen: a picked campaign then names the real source (its platform).
  if (pickedPlatform && (!input.source || ["App", "Web"].includes(input.source))) input = { ...input, source: pickedPlatform };
  else if (pickedPlatform && pickedPlatform !== "Other" && pickedPlatform !== input.source) return { outcome: "invalid", error: "campaign", notified: [] };
  const campaignId = input.campaignId || (await Campaigns.resolveFor(db, actor.agency_id, input.source, now));

  const hashes = parsed.phones.map(phoneHash);
  if (!input.allowErased) {
    const erased = await db.query("SELECT 1 FROM lead_erasures WHERE agency_id = $1 AND phone_hash = ANY($2::text[]) LIMIT 1", [actor.agency_id, hashes]);
    if (erased.rows.length) return { outcome: "erased_before", notified: [] };
  }

  const runInTx = async (client) => {
    // One capture at a time per agency, so two brokers adding the same number can't both create it.
    await client.query("SELECT pg_advisory_xact_lock(hashtext('leads'), hashtext($1))", [actor.agency_id]);
    if (input.allowErased) await client.query("DELETE FROM lead_erasures WHERE agency_id = $1 AND phone_hash = ANY($2::text[])", [actor.agency_id, hashes]);
    const found = await client.query("SELECT leads.*, (SELECT a.team_lead_id FROM brokers a WHERE a.id = leads.assigned_broker_id AND a.agency_id = leads.agency_id) AS assignee_team_lead_id FROM leads WHERE " + Vis.leads("leads") + " AND agency_id = $1 AND phones && $2::text[] ORDER BY created_at LIMIT 1 FOR UPDATE", [
      actor.agency_id,
      parsed.phones
    ]);
    const existing = found.rows[0];

    if (existing) {
      if (treatAssignedColleagueAsColleague && existing.assigned_broker_id && existing.assigned_broker_id !== actor.id) {
        await addEvent(client, existing, actor.id, "inquiry", { colleague: true }, now);
        return { outcome: "colleague", lead: existing };
      }
      const routeUnassigned = !existing.assigned_broker_id && allowAssign;
      const claim = !existing.assigned_broker_id && !manager && (!workspace.teamWorkflowConfigured || workspace.teamStyle === "shared");
      if (!routeUnassigned && !claim && !Authz.canViewLead(actor, existing)) {
        await addEvent(client, existing, actor.id, "inquiry", { colleague: true }, now);
        return { outcome: "colleague", lead: existing };
      }
      const nextAssignee = routeUnassigned
        ? (assignee || null)
        : claim
          ? actor.id
          : existing.assigned_broker_id;
      const becameAssigned = Boolean(!existing.assigned_broker_id && nextAssignee);
      const claimDue = becameAssigned && nextAssignee !== actor.id && existing.stage === "new"
        ? await LeadRules.deadlineFor(client, actor.agency_id, now)
        : existing.response_due_at;
      // Numbers not on this lead (and not on another lead) are added, up to three.
      const fresh = parsed.phones.filter((p) => !existing.phones.includes(p));
      const taken = fresh.length
        ? (await client.query("SELECT unnest(phones) AS p FROM leads WHERE " + Vis.leads("leads") + " AND agency_id = $1 AND id <> $2 AND phones && $3::text[]", [actor.agency_id, existing.id, fresh])).rows.map((r) => r.p)
        : [];
      const added = fresh.filter((p) => !taken.includes(p)).slice(0, MAX_PHONES - existing.phones.length);
      const { rows } = await client.query(
        `UPDATE leads SET phones = phones || $3::text[], name = COALESCE(name, $4), assigned_broker_id = $5,
                source = COALESCE(source, $7), notes = COALESCE(notes, $8),
                assigned_at = CASE WHEN $9 THEN $6 ELSE assigned_at END,
                response_due_at = COALESCE(response_due_at, $10),
                last_activity_at = $6, updated_at = $6, version = version + 1
          WHERE id = $1 AND agency_id = $2 RETURNING *`,
        [existing.id, actor.agency_id, added, cleanText(input.name, NAME_MAX), nextAssignee, now.toISOString(), cleanText(input.source, 60), cleanText(input.notes, NOTE_MAX), becameAssigned, claimDue ? new Date(claimDue).toISOString() : null]
      );
      await addEvent(client, existing, actor.id, "inquiry", { source: cleanText(input.source, 60) }, now);
      if (added.length) await addEvent(client, existing, actor.id, "merged", { added: added.length }, now);
      // The lead keeps its own notes; what the broker just typed is not lost: it goes on the lead as a note.
      const newNote = cleanText(input.notes, NOTE_MAX);
      if (newNote && existing.notes && newNote !== existing.notes) await addEvent(client, existing, actor.id, "note", { text: newNote }, now);
      if (becameAssigned) {
        const toName = routedBroker && routedBroker.id === nextAssignee ? routedBroker.name : (nextAssignee === actor.id ? actor.name || null : null);
        await addEvent(client, existing, actor.id, "assigned", {
          from: null,
          to: nextAssignee,
          to_name: toName,
          ...(routedBroker && routedBroker.id === nextAssignee ? { routing_reason: routedBroker.routing_reason, open_leads: routedBroker.open_leads } : {})
        }, now);
      }
      return attachRequest(client, { outcome: "merged", lead: rows[0], claimed: becameAssigned, wasClosed: Stages.isClosed(existing.stage), previousStage: existing.stage });
    }

    // The number still belongs to this agency when the matching lead is private.
    const privateMatch = await client.query(
      "SELECT id, agency_id FROM leads WHERE agency_id = $1 AND is_private AND phones && $2::text[] ORDER BY created_at, id LIMIT 1 /* vis:exempt */",
      [actor.agency_id, parsed.phones]
    );
    if (privateMatch.rows.length) {
      await addEvent(client, privateMatch.rows[0], actor.id, "inquiry", { colleague: true }, now);
      return { outcome: "colleague" };
    }

    const seq = await client.query("UPDATE agencies SET lead_ref_seq = GREATEST(lead_ref_seq, COALESCE((SELECT max(ref) FROM leads WHERE agency_id = $1 /* vis:exempt */), 0)) + 1 WHERE id = $1 RETURNING lead_ref_seq", [actor.agency_id]);
    const { rows } = await client.query(
      `INSERT INTO leads (agency_id, ref, kind, assigned_broker_id, created_by_broker_id, name, phone_e164, phones, lang, source,
                          lawful_basis, consent_at, consent_note, notes, stage, lost_reason, last_activity_at, created_at, updated_at,
                          assigned_at, response_due_at, campaign_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $16, $17, $15, $15, $15, $18, $19, $20) RETURNING *`,
      [
        actor.agency_id,
        seq.rows[0].lead_ref_seq,
        kind,
        assignee,
        actor.id,
        cleanText(input.name, 120),
        parsed.phones[0],
        parsed.phones,
        ["ar", "en"].includes(input.lang) ? input.lang : null,
        cleanText(input.source, 60),
        basis,
        basis === "consent" ? now.toISOString() : null,
        cleanText(input.consentNote, 300),
        cleanText(input.notes, 4000),
        now.toISOString(),
        stage,
        lostReason,
        assignee ? now.toISOString() : null,
        due ? due.toISOString() : null,
        campaignId
      ]
    );
    if (assignee && assignee !== actor.id) await client.query("UPDATE brokers SET last_lead_at = $2 WHERE id = $1", [assignee, now.toISOString()]);
    await addEvent(client, rows[0], actor.id, "created", { source: cleanText(input.source, 60), assigned_to: assignee }, now);
    if (routedBroker && routedBroker.id === assignee) {
      await addEvent(client, rows[0], actor.id, "assigned", {
        from: null, to: assignee, to_name: routedBroker.name, routing_reason: routedBroker.routing_reason, open_leads: routedBroker.open_leads
      }, now);
    }
    return attachRequest(client, { outcome: "created", lead: rows[0] });
  };
  const res = txClient ? await runInTx(txClient) : await withTransaction(pool, runInTx);

  const { lead } = res;
  if (!lead) return { outcome: "colleague", notified: [], colleagueLead: null };
  const ref = Card.refLabel(lead.ref);
  let notified = [];
  const mergeMeta = res.outcome === "merged" ? { wasClosed: Boolean(res.wasClosed), previousStage: res.previousStage || lead.stage } : {};
  if (quiet || txClient) return res.outcome === "colleague" ? { outcome: "colleague", lead: { id: lead.id, ref: lead.ref, assigned_broker_id: lead.assigned_broker_id }, notified } : { outcome: res.outcome, lead, claimed: Boolean(res.claimed), ...mergeMeta, notified, ...(res.requestError ? { requestError: res.requestError } : {}) };
  if (res.outcome === "created" || res.claimed) {
    const assigneeName = assignee && assignee !== actor.id ? (await brokerById(pool, actor.agency_id, assignee))?.name : null;
    notified = await alertManagers(pool, actor, {
      dedupeKey: `lead_new:${lead.id}`,
      title: (m) => L(m, `🆕 ليد جديد: ${Card.displayName(lead, "ar")} · ${ref}`, `🆕 New lead: ${Card.displayName(lead, "en")} · ${ref}`),
      body: (m) =>
        [L(m, `سجّله: ${actor.name || "—"}`, `Added by: ${actor.name || "—"}`), assigneeName ? L(m, `اتسلم لـ: ${assigneeName}`, `Assigned to: ${assigneeName}`) : lead.assigned_broker_id ? "" : L(m, "مش متسلم لحد لسه", "Not assigned yet")]
          .filter(Boolean)
          .join("\n"),
      url: leadUrl(lead),
      leadId: lead.id,
      now
    });
    if (res.outcome === "created") notified = notified.concat(await sendCard(pool, actor, lead, assignee, now));
  } else if (res.outcome === "colleague") {
    const owner = await brokerById(pool, actor.agency_id, lead.assigned_broker_id);
    notified = await alertManagers(pool, actor, {
      dedupeKey: `lead_dup:${lead.id}:${actor.id}:${now.toISOString().slice(0, 10)}`,
      title: (m) => L(m, `👥 ليد متسجل مع زميل: ${ref}`, `👥 Lead already with a colleague: ${ref}`),
      body: (m) =>
        L(
          m,
          `${actor.name || "—"} حاول يسجل ${Card.displayName(lead, "ar")}، وهو متسجل مع ${owner?.name || "—"}. تحوله ولا تسيبه؟`,
          `${actor.name || "—"} tried to add ${Card.displayName(lead, "en")}, who is already with ${owner?.name || "—"}. Reassign or leave it?`
        ),
      url: leadUrl(lead),
      leadId: lead.id,
      now
    });
  }
  await logOperation(pool, { agency_id: actor.agency_id, broker_id: actor.id, operation_type: "lead_capture", metadata: { outcome: res.outcome, ref } });
  try {
    if (res.outcome === "created" || res.outcome === "merged") {
      require("../lib/liveEvents").publish(pool, { agencyId: actor.agency_id, topic: "lead", id: lead.id }).catch(() => {});
    }
  } catch {}
  return res.outcome === "colleague" ? { outcome: "colleague", notified, colleagueLead: lead } : { outcome: res.outcome, lead, claimed: Boolean(res.claimed), ...mergeMeta, notified, ...(res.requestError ? { requestError: res.requestError } : {}) };
}

/* ---------------------------------------------------------------------- */
/* Changes (version-checked, logged, undoable)                             */
/* ---------------------------------------------------------------------- */

/**
 * Loads and locks the lead, checks rights and version, applies the fields and logs one event.
 * @param {Function} change - lead → { fields, data } | { error } | { unchanged: true }
 * @returns {Promise<{ ok, lead, eventId } | { error } | { conflict, lead } | { unchanged, lead }>}
 */
// Changes a team lead hears about (on the lead's assignee's team).

/** Tells the team lead of the lead's assignee about an update or a status change (not to the one who made it). */
async function tellTeamLead(pool, actor, lead, kind, eventId, now) {
  if (!lead.assigned_broker_id || Authz.isManager(actor)) return; // a manager's action is not sent to the team lead
  const { rows } = await pool.query(
    "SELECT t.id, t.agency_id, t.name, t.role, t.is_active, t.preferred_lang, t.notify_prefs FROM brokers b JOIN brokers t ON t.id = b.team_lead_id WHERE b.id = $1 AND t.is_active",
    [lead.assigned_broker_id]
  );
  const tl = rows[0];
  if (!tl || tl.id === actor.id) return;
  const what = { note: L(tl, "تحديث", "update"), stage: L(tl, "تغيير مرحلة", "stage change"), contacted: L(tl, "اتكلّم", "contacted"), follow_up_set: L(tl, "متابعة", "follow-up"), follow_up_done: L(tl, "متابعة خلصت", "follow-up done"), offer: L(tl, "عرض سعر", "offer"), flag: L(tl, "طلب مساعدة", "request"), flag_handled: L(tl, "طلب اتعالج", "request done") }[kind] || kind;
  await Notifications.notifyBroker(pool, tl, {
    kind: "team_activity",
    dedupeKey: `team:${eventId}:${tl.id}`,
    title: L(tl, `🧑‍💼 ${actor.name}: ${what} · ${Card.displayName(lead, tl.preferred_lang)}`, `🧑‍💼 ${actor.name}: ${what} · ${Card.displayName(lead, tl.preferred_lang)}`),
    body: Card.refLabel(lead.ref),
    url: leadUrl(lead),
    leadId: lead.id,
    now
  });
}

// client: an outer transaction the write joins (the team lead is told after it commits, like every other write).
async function mutate(pool, actor, key, { kind, version = null, manage = false, now = new Date(), requestId = null, client = null, takeUnassigned = false }, change) {
  const out = await mutateInTransaction(pool, actor, key, { kind, version, manage, now, requestId, client, takeUnassigned }, change);
  if (out.ok && !out.replay && !out.lead.is_private) {
    const tell = () => tellTeamLead(pool, actor, out.lead, kind, out.eventId, now);
    if (client) client._afterCommit.push(tell);
    else await tell();
  }
  return out;
}

const COLLABORATIVE_EVENTS = new Set(["contacted", "stage", "note", "follow_up_set", "follow_up_done"]);

async function mutateInTransaction(pool, actor, key, { kind, version = null, manage = false, now = new Date(), requestId = null, client: txClient = null, takeUnassigned = false }, change) {
  const sharedWork = !manage && COLLABORATIVE_EVENTS.has(kind);
  if (sharedWork && !Authz.isManager(actor)) {
    actor = { ...actor, workspace: await require("../lib/workspace").stateOf(txClient || pool, actor.agency_id, { role: actor.role }) };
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
    actor = { ...actor, workspace: await require("../lib/workspace").stateOf(pool, actor.agency_id, { role: actor.role }) };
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
  const denied = await require("../lib/entitlements").assertAllowed(pool, actor, "assignLeads");
  if (denied) return denied;
  let target = null;
  if (toBrokerId) {
    target = await brokerById(pool, actor.agency_id, toBrokerId);
    if (!target || !target.is_active) return { error: "assignee" };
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
  const workspace = await require("../lib/workspace").stateOf(pool, actor.agency_id, { role: actor.role });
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

/** Who may receive a request: every manager, or the agency owner only. */
const REQUEST_ROLES = { manager: ["admin", "owner", "manager"], owner: ["owner"] };

/**
 * A broker asks managers (or the owner) for help on a lead. One open request per broker per lead. Returns { ok, lead,
 * requestId } | { error }. The request does not change the lead's stage.
 */
async function flagForManager(pool, actor, key, text, { to = "manager", version = null, now = new Date() } = {}) {
  const note = String(text ?? "").trim();
  if (!note) return { error: "flag_empty" };
  if (note.length > NOTE_MAX) return { error: "note_too_long" };
  if (!REQUEST_ROLES[to]) return { error: "request_recipient" };
  const found = await loadLead(pool, actor.agency_id, key);
  if (!found) return { error: "not_found" };
  if (!Authz.canEditLead(actor, found)) return { error: "forbidden" };
  const open = await pool.query("SELECT 1 FROM lead_requests WHERE lead_id = $1 AND broker_id = $2 AND handled_at IS NULL", [found.id, actor.id]);
  if (open.rows.length) return { error: "already_flagged" };
  const r = await mutate(pool, actor, key, { kind: "flag", version, now }, () => ({ fields: {}, data: { text: note, to } }));
  if (!r.ok) return r;
  const { rows } = await pool.query(
    "INSERT INTO lead_requests (agency_id, lead_id, broker_id, to_role, note, created_at) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id",
    [actor.agency_id, r.lead.id, actor.id, to, note, now.toISOString()]
  );
  r.requestId = rows[0].id;
  if (!r.lead.is_private) {
    for (const m of await Notifications.brokersWithRoles(pool, actor.agency_id, REQUEST_ROLES[to])) {
      if (m.id === actor.id) continue;
      await Notifications.notifyBroker(pool, m, {
        kind: "manager_alert",
        dedupeKey: `flag:${rows[0].id}:${m.id}`,
        title: L(m, `🙋 ${actor.name} محتاج ${to === "owner" ? "المالك" : "مدير"}: ${Card.displayName(r.lead, m.preferred_lang)}`, `🙋 ${actor.name} needs ${to === "owner" ? "the owner" : "a manager"}: ${Card.displayName(r.lead, m.preferred_lang)}`),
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
  const roles = Authz.isAgencyOwner(actor) ? ["manager", "owner"] : Authz.canManageLeads(actor) ? ["manager"] : null;
  if (!roles) return { error: "forbidden" };
  const found = await loadLead(pool, actor.agency_id, key);
  if (!found) return { error: "not_found" };
  const pending = (await pool.query("SELECT id, broker_id FROM lead_requests WHERE lead_id = $1 AND handled_at IS NULL AND to_role = ANY($2::text[])", [found.id, roles])).rows;
  if (!pending.length) return { unchanged: true };
  const r = await mutate(pool, actor, key, { kind: "flag_handled", version, manage: true, now }, () => ({ fields: {}, data: { reply: text || null, requests: pending.map((p) => p.id) } }));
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
  if (!Authz.canManageLeads(actor)) return null;
  const roles = Authz.isAgencyOwner(actor) ? ["manager", "owner"] : ["manager"];
  const { rows } = await pool.query(
    `SELECT ${LEAD_COLS}, r.id AS request_id, r.note AS request_note, r.to_role, r.created_at AS requested_at, f.name AS flagged_by_name
       FROM lead_requests r JOIN leads l ON l.id = r.lead_id LEFT JOIN brokers a ON a.id = l.assigned_broker_id AND a.agency_id = l.agency_id
       LEFT JOIN brokers tl ON tl.id = a.team_lead_id AND tl.agency_id = l.agency_id
       LEFT JOIN brokers c ON c.id = l.created_by_broker_id AND c.agency_id = l.agency_id
       LEFT JOIN brokers f ON f.id = r.broker_id
      WHERE ${Vis.leads("l")} AND l.agency_id = $1 AND r.handled_at IS NULL AND r.to_role = ANY($2::text[])
      ORDER BY r.created_at, l.ref`,
    [actor.agency_id, roles]
  );
  return rows;
}

/**
 * The open requests on one lead that the actor may see (a broker sees only their own; managers see all). Each row:
 * { id, note, to_role, broker_id, broker_name, created_at, mine }. Empty for a lead the actor may not see.
 */
async function openRequestsOn(pool, actor, leadId) {
  const { rows } = await pool.query(
    `SELECT r.id, r.note, r.to_role, r.broker_id, f.name AS broker_name, r.created_at
       FROM lead_requests r LEFT JOIN brokers f ON f.id = r.broker_id
      WHERE r.lead_id = $1 AND r.agency_id = $2 AND r.handled_at IS NULL ORDER BY r.created_at`,
    [leadId, actor.agency_id]
  );
  return rows
    .map((r) => ({ ...r, mine: r.broker_id === actor.id }))
    .filter((r) => r.mine || (r.to_role === "manager" && Authz.canManageLeads(actor)) || (r.to_role === "owner" && Authz.isAgencyOwner(actor)));
}

/** How many open requests wait on this actor (null for a broker: they have no such list). */
async function flagCount(pool, actor) {
  if (!Authz.canManageLeads(actor)) return null;
  const roles = Authz.isAgencyOwner(actor) ? ["manager", "owner"] : ["manager"];
  const { rows } = await pool.query(
    "SELECT count(*)::int AS n FROM lead_requests r JOIN leads l ON l.id = r.lead_id WHERE " + Vis.leads("l") + " AND l.agency_id = $1 AND r.handled_at IS NULL AND r.to_role = ANY($2::text[])",
    [actor.agency_id, roles]
  );
  return rows[0].n;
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
    return { ok: true, lead: after };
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

async function getLead(pool, actor, key) {
  const lead = await loadLead(pool, actor.agency_id, key);
  return lead && Authz.canViewLead(actor, lead, await LeadScope.open(pool, actor)) ? lead : null;
}

/**
 * "Who is calling?": the lead with this number, if the broker may see it.
 * @returns {Promise<{ lead: Object|null, elsewhere: boolean, invalid?: true }>} elsewhere: a colleague's lead
 */
async function findByPhone(pool, actor, raw) {
  const e164 = Phone.toE164(raw);
  if (!e164) return { lead: null, elsewhere: false, invalid: true };
  const { rows } = await pool.query(`SELECT ${LEAD_COLS} ${FROM_LEADS} WHERE ${Vis.leads("l")} AND l.agency_id = $1 AND l.phones @> ARRAY[$2]::text[] LIMIT 1`, [actor.agency_id, e164]);
  const lead = rows[0];
  if (!lead) return { lead: null, elsewhere: false };
  return Authz.canViewLead(actor, lead, await LeadScope.open(pool, actor)) ? { lead, elsewhere: false } : { lead: null, elsewhere: true };
}

/** The agency and who-sees-which-leads part of a lead filter: { where, args, add(sql, value, into = where) }. */
function scopeWhere(actor, seeAll, f) {
  const where = ["l.agency_id = $1"];
  const args = [actor.agency_id];
  const add = (sql, v, into = where) => {
    args.push(v);
    into.push(sql.replace("?", `$${args.length}`));
  };
  if (f.teamLeadId === "members") {
    if (Authz.isTeamLead(actor)) add("a.team_lead_id = ? AND l.assigned_broker_id <> a.team_lead_id", actor.id);
    else where.push("FALSE");
  } else if (seeAll) {
    // The agency owner let brokers see every lead: all of them, or only their own with the "mine" filter.
    if (f.mine) add("l.assigned_broker_id = ?", actor.id);
    else if (f.brokerId === "none") where.push("l.assigned_broker_id IS NULL");
    else if (f.brokerId && UUID.test(f.brokerId)) add("l.assigned_broker_id = ?", f.brokerId);
    else if (f.teamLeadId && UUID.test(f.teamLeadId)) {
      args.push(f.teamLeadId);
      where.push(`(l.assigned_broker_id = $${args.length} OR a.team_lead_id = $${args.length})`);
    }
  } else if (Authz.isTeamLead(actor)) {
    // A team lead's list: their own leads and the leads of brokers in their team.
    args.push(actor.id);
    where.push(`(l.assigned_broker_id = $${args.length} OR a.team_lead_id = $${args.length})`);
    if (f.brokerId && UUID.test(f.brokerId)) add("l.assigned_broker_id = ?", f.brokerId);
  } else if (!Authz.isManager(actor)) add("l.assigned_broker_id = ?", actor.id);
  else if (f.brokerId === "none") where.push("l.assigned_broker_id IS NULL");
  else if (f.brokerId && UUID.test(f.brokerId)) add("l.assigned_broker_id = ?", f.brokerId);
  else if (f.teamLeadId && UUID.test(f.teamLeadId)) {
    args.push(f.teamLeadId);
    where.push(`(l.assigned_broker_id = $${args.length} OR a.team_lead_id = $${args.length})`);
  }
  return { where, args, add };
}

const HOME_CALL_TABS = {
  calls_today: { upcoming: true, dueToday: true, callsOnly: true },
  // A late call after a showing is counted once, under "After showing" (after_viewing), not here too.
  overdue_calls: { overdue: true, callsOnly: true, notAfterViewing: true },
  // Clients who opened the links sent to them 3+ times in 48 hours (lib/shareLinks.js) and were not contacted since.
  hot: { hot: true },
  viewings_today: { viewingTab: "today" },
  overdue_viewings: { viewingTab: "overdue" },
  calls_made_today: { callsMadeToday: true },
  // Leads that entered each stage today (a stage event), one tab per stage.
  ...Object.fromEntries(Stages.STAGES.map((stage) => [`entered_${stage}`, { enteredStage: stage }]))
};

// A calendar booking takes precedence over a viewing follow-up on the same lead.
const HOME_SHOWING_AT = `COALESCE(
      (SELECT min(v.starts_at) FROM viewings v WHERE v.agency_id = l.agency_id AND v.lead_id = l.id
        AND v.status IN ('proposed', 'confirmed', 'reschedule')
        AND NOT EXISTS (SELECT 1 FROM lead_events e WHERE e.agency_id = l.agency_id AND e.lead_id = l.id AND e.kind = 'follow_up_done'
          AND e.undone_at IS NULL AND e.data->>'kind' = 'viewing' AND e.created_at >= v.created_at)),
      CASE WHEN l.follow_up_status = 'open' AND l.follow_up_kind = 'viewing' AND l.stage NOT IN ${Stages.CLOSED_SQL}
        THEN l.next_follow_up_at END)`;

// The same moment worked out once per lead (OFFSET 0 keeps Postgres from copying it into every place that reads sh.at).
const SHOWING_ONCE = ` LEFT JOIN LATERAL (SELECT ${HOME_SHOWING_AT} AS at OFFSET 0) sh ON TRUE`;
/** FROM_LEADS, with sh.at when one of the filters is a showing tab (tabWhere reads it). */
const fromLeads = (...filters) => FROM_LEADS + (filters.some((f) => f?.viewingTab) ? SHOWING_ONCE : "");

async function openShowingAt(pool, agencyId, leadId) {
  const { rows: [row] } = await pool.query(
    `SELECT ${HOME_SHOWING_AT} AS at FROM leads l WHERE ${Vis.leads("l")} AND l.agency_id = $1 AND l.id = $2`,
    [agencyId, leadId]
  );
  return row?.at ?? null;
}

/** Named leads the actor can see, newest activity first. */
async function visibleNames(pool, actor) {
  const { where, args } = scopeWhere(actor, await LeadScope.open(pool, actor), {});
  const { rows } = await pool.query(
    `SELECT l.id, l.ref, l.name, l.stage, a.name AS assignee_name
      ${FROM_LEADS} WHERE ${Vis.leads("l")} AND ${where.join(" AND ")} AND l.name IS NOT NULL
      ORDER BY l.last_activity_at DESC, l.ref DESC`, args
  );
  return rows;
}

async function findByName(pool, actor, name) {
  return require("../domain/assistantRouter").findMatchingBrokers(await visibleNames(pool, actor), name);
}

/** The tab part of a lead filter (stage, no next step, overdue, due today), added to `where`. A viewingTab needs fromLeads(f). */
function tabWhere(f, now, where, add) {
  if (f.viewingTab) {
    if (f.viewingTab === "today") {
      add("sh.at >= ?", now.toISOString(), where);
      add("sh.at < ?", Stages.cairoDayAt(now, 1, 0).toISOString(), where);
    } else if (f.viewingTab === "soon") {
      // The next hour, both ends included (the Home reminder).
      add("sh.at >= ?", now.toISOString(), where);
      add("sh.at <= ?", new Date(now.getTime() + 60 * 60_000).toISOString(), where);
    } else add("sh.at < ?", now.toISOString(), where); // "overdue", and any other value
  }
  // Viewing follow-ups belong to the viewing tabs, so the call and follow-up tabs keep only call follow-ups.
  if (f.callsOnly || ((f.overdue || f.dueToday) && !f.anyKind && !f.followKind)) where.push("COALESCE(l.follow_up_kind, 'call') = 'call'");
  if (f.followKind === "viewing") where.push("l.follow_up_kind = 'viewing'");
  // Today as a Cairo-day range on created_at (indexable) and the outer query's agency ($1), so the subquery is not re-run per lead.
  const todayRange = () => {
    const r = [];
    add("e.created_at >= ?", Stages.cairoDayAt(now, 0, 0).toISOString(), r);
    add("e.created_at < ?", Stages.cairoDayAt(now, 1, 0).toISOString(), r);
    return r.join(" AND ");
  };
  if (f.callsMadeToday) {
    // performer: the leads that person called today (the event's broker), not the leads they hold.
    const base = `l.id IN (SELECT e.lead_id FROM lead_events e WHERE e.agency_id = $1 AND ${callEventSql("e")} AND ${todayRange()}`;
    if (!f.performer) where.push(`${base})`);
    else if (UUID.test(String(f.performer))) add(`${base} AND e.broker_id = ?)`, String(f.performer), where);
    else where.push("FALSE");
  }
  if (f.enteredStage) add(`l.id IN (SELECT e.lead_id FROM lead_events e WHERE e.agency_id = $1 AND e.kind = 'stage' AND e.undone_at IS NULL AND ${todayRange()} AND e.data->>'to' = ?)`, f.enteredStage, where);
  if (f.stage && Stages.STAGES.includes(f.stage)) add("l.stage = ?", f.stage, where);
  if (f.noNextStep) where.push(`l.follow_up_status IS DISTINCT FROM 'open' AND l.stage NOT IN ${Stages.CLOSED_SQL}`);
  if (f.rotation) where.push(`l.response_due_at IS NOT NULL AND ${Stages.neverTriedSql("l.")}`);
  if (f.notAfterViewing) where.push("l.stage <> 'viewing'");
  if (f.hot) add(`l.hot_at >= ? AND l.stage NOT IN ${Stages.CLOSED_SQL} AND (l.last_contact_at IS NULL OR l.last_contact_at < l.hot_at)`, new Date(now.getTime() - 48 * 3600 * 1000).toISOString(), where);
  if (f.afterViewing) add("l.stage = 'viewing' AND l.follow_up_status = 'open' AND l.next_follow_up_at IS NOT NULL AND l.next_follow_up_at < ?", now.toISOString(), where);
  if (f.noAnswer) where.push(`l.last_call_outcome IN (${Stages.UNREACHED_OUTCOMES.map((o) => `'${o}'`).join(", ")}) AND l.stage NOT IN ${Stages.CLOSED_SQL}`);
  // windowFrom (a home window) moves the lower bound of the follow-up tabs: due from that day on.
  if (f.overdue) {
    add(`l.stage NOT IN ${Stages.CLOSED_SQL} AND l.follow_up_status = 'open' AND l.next_follow_up_at < ?`, now.toISOString(), where);
    if (f.windowFrom && !f.callsOnly) add("l.next_follow_up_at >= ?", f.windowFrom, where);
  }
  // upcoming: open follow-ups still ahead of now (any day). The late tab is the past part, so the two never overlap.
  if (f.upcoming) add(`l.stage NOT IN ${Stages.CLOSED_SQL} AND l.follow_up_status = 'open' AND l.next_follow_up_at >= ?`, now.toISOString(), where);
  if (f.dueToday) {
    add(`l.stage NOT IN ${Stages.CLOSED_SQL} AND l.follow_up_status = 'open' AND l.next_follow_up_at >= ?`, (!f.callsOnly && f.windowFrom) || Stages.cairoDayAt(now, 0, 0).toISOString(), where);
    add("l.next_follow_up_at < ?", Stages.cairoDayAt(now, 1, 0).toISOString(), where);
  }
}

/**
 * The home window (today, week = last 7 Cairo days, month = current Cairo calendar month) as one list filter, windowFrom:
 * for the uncontacted queue it is when the lead was created, for the follow-up tabs when the follow-up is due. Unknown window → no window.
 */
const WINDOW_BACK_DAYS = { today: () => 0, week: Stages.cairoWeekBackDays }; // week = Saturday to today (Cairo)
function windowFilter(window, now = new Date()) {
  if (window === "month") return { windowFrom: Stages.cairoMonthStart(now).toISOString() };
  if (!Object.hasOwn(WINDOW_BACK_DAYS, window)) return {};
  return { windowFrom: new Date(Stages.cairoDayAt(now, -WINDOW_BACK_DAYS[window](now), 0)).toISOString() };
}

/** The search-text part of a lead filter (L- ref, phone digits or name), added to `where`. */
function searchWhere(f, where, add, now, slaOn = false) {
  // Dashboard period (created in [since, until)) and the home window for the uncontacted queue (created since windowFrom).
  if (f.created?.since) add("l.created_at >= ?", f.created.since.toISOString());
  if (f.created?.until) add("l.created_at < ?", f.created.until.toISOString());
  if (f.windowFrom && f.queue === "uncontacted") add("l.created_at >= ?", f.windowFrom);
  // Contacted, still open, nothing done for 14+ days (the home's stuck-leads card).
  if (f.queue === "stuck") add(`(l.stage <> 'new' OR l.last_contact_at IS NOT NULL OR l.last_call_outcome IS NOT NULL) AND l.stage NOT IN ${Stages.CLOSED_SQL} AND l.last_activity_at < ?`, new Date(now.getTime() - 14 * 86_400_000).toISOString(), where);
  if (f.queue === "unassigned") where.push(`l.assigned_broker_id IS NULL AND l.stage NOT IN ${Stages.CLOSED_SQL}`);
  if (f.queue === "uncontacted") where.push(Stages.neverTriedSql("l."));
  if (f.queue === "delayed-first-contact") {
    add(`l.assigned_broker_id IS NOT NULL AND ${Stages.neverTriedSql("l.")} AND l.created_at < ?`, new Date(now.getTime() - 86_400_000).toISOString());
  }
  if (f.queue === "waiting-over-1h") {
    add(`l.assigned_broker_id IS NOT NULL AND ${Stages.neverTriedSql("l.")} AND l.created_at < ?`, new Date(now.getTime() - 3_600_000).toISOString());
  }
  // The other side of waiting-over-1h: assigned new leads under an hour old (the home's agency "new leads" card).
  if (f.queue === "new-under-1h") {
    add(`l.assigned_broker_id IS NOT NULL AND ${Stages.neverTriedSql("l.")} AND l.created_at >= ?`, new Date(now.getTime() - 3_600_000).toISOString());
  }
  if (f.queue === "late-response") add(`${Stages.neverTriedSql("l.")} AND l.response_due_at <= ?`, now.toISOString());
  if (f.queue === "viewings-tomorrow") {
    add("l.follow_up_status = 'open' AND l.follow_up_kind = 'viewing' AND l.next_follow_up_at >= ?", Stages.cairoDayAt(now, 1, 0).toISOString());
    add("l.next_follow_up_at < ?", Stages.cairoDayAt(now, 2, 0).toISOString());
  }
  if (f.queue === "overdue") tabWhere({ overdue: true }, now, where, add);
  // The assistant's "approaching SLA" and "offer link opened, no follow-up" cards tap through to exactly these lists.
  if (f.queue === "approaching-sla") {
    if (slaOn) {
      add(`${Stages.neverTriedSql("l.")} AND l.response_due_at > ?`, now.toISOString(), where);
      add("l.response_due_at <= ?", new Date(now.getTime() + 1_800_000).toISOString(), where);
    } else {
      add(`l.assigned_broker_id IS NOT NULL AND ${Stages.neverTriedSql("l.")} AND l.created_at > ?`, new Date(now.getTime() - 3_600_000).toISOString(), where);
      add("l.created_at <= ?", new Date(now.getTime() - 2_400_000).toISOString(), where);
    }
  }
  if (f.queue === "opened-no-followup") {
    where.push(`l.stage NOT IN ${Stages.CLOSED_SQL} AND l.follow_up_status IS DISTINCT FROM 'open'`);
    add(
      `EXISTS (SELECT 1 FROM share_links s JOIN listings u ON u.id = s.listing_id AND u.agency_id = s.agency_id
                WHERE s.lead_id = l.id AND s.agency_id = l.agency_id AND ${Vis.units("u")}
                  AND s.revoked_at IS NULL AND s.expires_at > ? AND s.open_count > 0)`,
      now.toISOString(),
      where
    );
  }
  if (f.assignedLastMonth) {
    const thisMonth = "date_trunc('month', NOW() AT TIME ZONE 'Africa/Cairo')";
    where.push(`l.assigned_at >= ((${thisMonth} - interval '1 month') AT TIME ZONE 'Africa/Cairo')`,
      `l.assigned_at < (${thisMonth} AT TIME ZONE 'Africa/Cairo')`);
  }
  const q = String(f.q || "").trim();
  if (!q) return;
  const ref = Card.parseRef(q);
  const digits = Phone.toAsciiDigits(q).replace(/\D/g, "").replace(/^0+/, "");
  if (ref) add("l.ref = ?", ref, where);
  else if (digits.length >= 4 && /^[\d\s+\-().٠-٩]+$/.test(q)) add("EXISTS (SELECT 1 FROM unnest(l.phones) p WHERE p LIKE '%' || ? || '%')", digits, where);
  // Arabic spellings (أ/ا, ى/ي, ة/ه, marks) and case fold the same on both sides; normalize_search also drops % and _ so they cannot act as wildcards.
  // "عبد الرحمن" = "عبدالرحمن" and "Abd El Rahman" = "Abdelrahman": the space after عبد / abd drops on both sides.
  else {
    const fold = (x) => `regexp_replace(regexp_replace(normalize_search(${x}), 'عبد +ال', 'عبدال', 'g'), '\\mabd[ -]+(el|al|ul)[ -]*', 'abdel', 'g')`;
    add(`${fold("l.name")} LIKE '%' || ${fold("?")} || '%'`, q, where);
  }
}

/** Whether the agency's response SLA is on (only the "approaching-sla" queue needs it). */
async function slaOn(pool, actor, f) {
  return f.queue === "approaching-sla" && (await require("./leadRules").getRules(pool, actor.agency_id)).enabled;
}

/**
 * One lead queue's count and its split by broker: the same filters as listLeads (scope, tab, search), grouped by the
 * assigned broker. Unassigned leads have the filter id "none".
 * @returns {Promise<{ total: number, byBroker: Array<{ id, name, count }> }>} byBroker: count > 0, most first, then by name
 */
async function queueByBroker(pool, actor, f, { now = new Date() } = {}) {
  const { where, args, add } = scopeWhere(actor, await LeadScope.open(pool, actor), f);
  tabWhere(f, now, where, add);
  searchWhere(f, where, add, now, false);
  const { rows } = await pool.query(
    `SELECT l.assigned_broker_id AS id, a.name, count(*)::int AS count ${fromLeads(f)} WHERE ${Vis.leads("l")} AND ${where.join(" AND ")}
      GROUP BY l.assigned_broker_id, a.name`,
    args
  );
  const byBroker = rows.filter((r) => r.count > 0).sort((x, y) => Number(!x.id) - Number(!y.id) || y.count - x.count || String(x.name).localeCompare(String(y.name)))
    .map((r) => ({ id: r.id || "none", name: r.name, count: r.count }));
  return { total: rows.reduce((n, r) => n + r.count, 0), byBroker };
}

/** "—" is the source report's "no source" row. */
function sourceWhere(f, where, add) {
  if (f.source === "—") where.push("COALESCE(l.source, '') = ''");
  else if (f.source) add("l.source = ?", String(f.source));
}

/**
 * The number on every tab in one statement: the same filters as listLeads({ countOnly }) per tab.
 * @param {Object} f - { q, brokerId }
 * @param {Object} tabs - { [tab]: tab filter ({ stage, dueToday, overdue, noNextStep }) }
 * @returns {Promise<Object>} { [tab]: count }
 */
/** Columns a tab's oldest item may be measured from (code only, never from the request). */
const OLDEST_COLUMNS = new Set(["created_at", "next_follow_up_at", "hot_at", "last_activity_at"]);

/**
 * Counts per tab in one statement. With `oldest: { tab: column }` it also returns `${tab}Oldest`: the earliest value of that
 * column among the tab's own rows, from the same statement.
 */
async function countTabs(pool, actor, f, tabs, { now = new Date(), oldest = null } = {}) {
  const { where, args, add } = scopeWhere(actor, await LeadScope.open(pool, actor), f);
  if (f.kind && Stages.KINDS.includes(f.kind)) add("l.kind = ?", f.kind);
  sourceWhere(f, where, add);
  if (f.createdBy && UUID.test(String(f.createdBy))) add("l.created_by_broker_id = ?", String(f.createdBy));
  searchWhere(f, where, add, now, await slaOn(pool, actor, f));
  const names = Object.keys(tabs);
  const cols = names.map((t, i) => {
    const tw = [];
    // Bind queue predicates to the individual count, not the whole dashboard.
    if (tabs[t].queue) searchWhere({ queue: tabs[t].queue, windowFrom: tabs[t].windowFrom }, tw, (sql, value) => add(sql, value, tw), now);
    tabWhere({ ...tabs[t], windowFrom: f.windowFrom }, now, tw, add);
    const cond = tw.length ? tw.join(" AND ") : "TRUE";
    const col = oldest?.[t];
    if (col && !OLDEST_COLUMNS.has(col)) throw new Error(`countTabs: unknown oldest column ${col}`);
    return `count(*) FILTER (WHERE ${cond})::int AS t${i}${col ? `, min(l.${col}) FILTER (WHERE ${cond}) AS o${i}` : ""}`;
  });
  const { rows } = await pool.query(`SELECT ${cols.join(", ")} ${fromLeads(...Object.values(tabs))} WHERE ${Vis.leads("l")} AND ${where.join(" AND ")}`, args);
  const out = Object.fromEntries(names.map((t, i) => [t, rows[0][`t${i}`]]));
  if (oldest) names.forEach((t, i) => { if (oldest[t]) out[`${t}Oldest`] = rows[0][`o${i}`] ? new Date(rows[0][`o${i}`]).toISOString() : null; });
  return out;
}

/**
 * Pages of 20, newest activity first. Brokers see only their own leads; managers all, with a broker filter.
 * @param {Object} f - { noTotal: skip the count when only the rows are read; q (name, phone digits or L- ref), stage, kind, source, brokerId ("none" = unassigned), noNextStep, overdue, dueToday, offset, limit }
 */
async function listLeads(pool, actor, f = {}, { now = new Date() } = {}) {
  const { where, args, add } = scopeWhere(actor, await LeadScope.open(pool, actor), f);
  if (f.kind && Stages.KINDS.includes(f.kind)) add("l.kind = ?", f.kind);
  sourceWhere(f, where, add);
  if (f.createdBy && UUID.test(String(f.createdBy))) add("l.created_by_broker_id = ?", String(f.createdBy));
  if (f.private && Authz.isAgencyOwner(actor)) where.push("l.is_private");
  tabWhere(f, now, where, add);
  searchWhere(f, where, add, now, await slaOn(pool, actor, f));
  if (f.showingRows && f.viewingTab) {
    const size = Math.min(100, Math.max(1, Number.parseInt(f.limit, 10) || PAGE));
    const paging = f.limit ? ` LIMIT $${args.push(size + 1)} OFFSET $${args.push(Math.max(0, Number.parseInt(f.offset, 10) || 0))}` : "";
    const openParam = `$${args.push(OPEN_VIEWING)}`;
    const { rows } = await pool.query(
      `SELECT l.ref, l.name, l.stage, l.version, l.assigned_broker_id, a.name AS broker_name,
              ${f.showingRows === "agenda" && f.brokerId === actor.id ? "l.phone_e164," : ""}
              sh.at AS at,
              sv.id AS viewing_id, sv.status AS viewing_status, sv.place AS viewing_place, su.code AS viewing_unit_code
       ${fromLeads(f)}
       LEFT JOIN LATERAL (
         SELECT v.id, v.status, v.place, v.listing_id FROM viewings v
          WHERE v.agency_id = l.agency_id AND v.lead_id = l.id AND v.status = ANY(${openParam}::text[])
          ORDER BY v.starts_at LIMIT 1
       ) sv ON TRUE
       LEFT JOIN listings su ON su.id = sv.listing_id AND su.agency_id = l.agency_id AND ${Vis.units("su")}
       WHERE ${Vis.leads("l")} AND ${where.join(" AND ")} ORDER BY at, l.ref${paging}`,
      args
    );
    if (f.limit) return { rows: rows.slice(0, size), more: rows.length > size };
    return { rows, total: rows.length };
  }
  // Counts only (the app's tab numbers): the same filters, no rows.
  if (f.countOnly) {
    const { rows } = await pool.query(`SELECT count(*)::int AS n ${fromLeads(f)} WHERE ${Vis.leads("l")} AND ${where.join(" AND ")}`, args);
    return { total: rows[0].n };
  }
  // Every matching lead id, no page cap: for counts that join other tables (helperAnswers).
  if (f.idsOnly) {
    const { rows } = await pool.query(`SELECT l.id ${fromLeads(f)} WHERE ${Vis.leads("l")} AND ${where.join(" AND ")}`, args);
    return { ids: rows.map((r) => r.id) };
  }
  const limit = Math.min(Math.max(parseInt(f.limit, 10) || PAGE, 1), 100);
  const offset = Math.max(parseInt(f.offset, 10) || 0, 0);
  const order = f.oldestFirst
    // A late list's oldest is its oldest follow-up; the caller names that column (code only, never the request).
    ? (f.queue === "overdue" || f.oldestFirst === "next_follow_up_at" ? "l.next_follow_up_at, l.ref" : "l.created_at, l.ref")
    : "l.last_activity_at DESC, l.ref DESC";
  const { rows } = await pool.query(
    `SELECT ${LEAD_COLS} ${fromLeads(f)} WHERE ${Vis.leads("l")} AND ${where.join(" AND ")} ORDER BY ${order} LIMIT ${limit + 1} OFFSET ${offset}`,
    args
  );
  if (f.noTotal) return { rows: rows.slice(0, limit), more: rows.length > limit };
  const total = (await pool.query(`SELECT count(*)::int AS n ${fromLeads(f)} WHERE ${Vis.leads("l")} AND ${where.join(" AND ")}`, args)).rows[0].n;
  return { rows: rows.slice(0, limit), more: rows.length > limit, total };
}

/** True when the agency has a lead with this reference (visible or not): "not yours" rather than "no such lead". */
async function refExists(pool, actor, ref) {
  const { rows } = await pool.query("SELECT 1 FROM leads WHERE " + Vis.leads("leads") + " AND agency_id = $1 AND ref = $2", [actor.agency_id, ref]);
  return rows.length > 0;
}

/** «متابعات»: the broker's own open follow-ups, soonest first, and how many there are. */
async function dueFollowUps(pool, actor, { limit = 5 } = {}) {
  const { rows } = await pool.query(
    `SELECT ${LEAD_COLS}, count(*) OVER () AS total ${FROM_LEADS}
      WHERE ${Vis.leads("l")} AND l.agency_id = $1 AND l.assigned_broker_id = $2 AND l.follow_up_status = 'open'
      ORDER BY l.next_follow_up_at LIMIT $3`,
    [actor.agency_id, actor.id, limit]
  );
  return { rows, total: rows[0]?.total || 0 };
}

/** Managers' pipeline: leads per stage and overdue follow-ups per broker (null for a broker). */
async function pipeline(pool, actor, { now = new Date() } = {}) {
  if (!Authz.canManageLeads(actor)) return null;
  const stages = await pool.query("SELECT stage, count(*)::int AS n FROM leads WHERE " + Vis.leads("leads") + " AND agency_id = $1 GROUP BY stage", [actor.agency_id]);
  const overdue = await pool.query(
    `SELECT l.assigned_broker_id AS broker_id, b.name, count(*)::int AS n
       FROM leads l LEFT JOIN brokers b ON b.id = l.assigned_broker_id AND b.agency_id = l.agency_id
      WHERE ${Vis.leads("l")} AND l.agency_id = $1 AND l.stage NOT IN ${Stages.CLOSED_SQL} AND COALESCE(l.follow_up_kind, 'call') = 'call' AND l.follow_up_status = 'open' AND l.next_follow_up_at < $2
      GROUP BY l.assigned_broker_id, b.name ORDER BY n DESC`,
    [actor.agency_id, now.toISOString()]
  );
  const byStage = Object.fromEntries(Stages.STAGES.map((s) => [s, 0]));
  for (const r of stages.rows) byStage[r.stage] = r.n;
  // The VIP and Portal cards: VIP leads the viewer can see, and Portal enquiries nobody has taken yet.
  const vip = await pool.query("SELECT count(*)::int AS n FROM leads WHERE " + Vis.leads("leads") + " AND agency_id = $1 AND is_private", [actor.agency_id]);
  const portal = await pool.query("SELECT count(*)::int AS n FROM portal_enquiries WHERE agency_id = $1 AND assigned_broker_id IS NULL AND lead_id IS NULL", [actor.agency_id]);
  return { stages: byStage, overdue: overdue.rows, vip: vip.rows[0].n, portal: portal.rows[0].n };
}

/** The last 20 events (then "older" with beforeId), with the acting broker's name. Null if the lead isn't visible. */
async function timeline(pool, actor, key, { limit = PAGE, beforeId = null } = {}) {
  const lead = await getLead(pool, actor, key);
  if (!lead) return null;
  const { rows } = await pool.query(
    `SELECT e.id, e.kind, e.data, e.created_at, e.undone_at, e.broker_id, b.name AS broker_name
       FROM lead_events e LEFT JOIN brokers b ON b.id = e.broker_id AND b.agency_id = e.agency_id
      WHERE e.agency_id = $1 AND e.lead_id = $2 AND ($3::bigint IS NULL OR e.id < $3)
      ORDER BY e.id DESC LIMIT $4`,
    [actor.agency_id, lead.id, beforeId, limit + 1]
  );
  return { lead, rows: rows.slice(0, limit), more: rows.length > limit };
}

/* ---------------------------------------------------------------------- */
/* History with filters (date, person)                                     */
/* ---------------------------------------------------------------------- */

/**
 * A team lead's view of a lead's history: the actions of brokers who were in their team at the time (the broker_team_history
 * dates), so after a broker moves, the old team lead keeps the old logs and sees nothing new for that broker.
 * `p` is the parameter number that holds the team lead's id.
 */
const teamEventSql = (ph) =>
  `EXISTS (SELECT 1 FROM broker_team_history h WHERE h.team_lead_id = ${ph} AND h.broker_id = e.broker_id AND h.agency_id = e.agency_id
            AND e.created_at >= h.from_at AND (h.to_at IS NULL OR e.created_at < h.to_at))`;

/**
 * The history page: a lead's events, newest first, filtered by from/to (instants) and by the acting person (brokerId).
 * Managers see all of it. A team lead sees their team's brokers' actions (see teamEventSql); a lead with no such events
 * is not theirs to read. Brokers see what the lead page shows. Null when it isn't visible.
 */
async function historyFor(pool, actor, key, { from = null, to = null, brokerId = null, beforeId = null, limit = PAGE } = {}) {
  const k = keyClause(key);
  if (!k) return null;
  const teamLead = !Authz.isManager(actor) && Authz.isTeamLead(actor);
  let lead = await getLead(pool, actor, key);
  if (!lead && teamLead) {
    const { rows } = await pool.query(
      `SELECT l.* FROM leads l WHERE ${Vis.leads("l")} AND l.agency_id = $1 AND ${k.sql}
          AND EXISTS (SELECT 1 FROM lead_events e WHERE e.lead_id = l.id AND e.agency_id = l.agency_id AND ${teamEventSql("$3")}) LIMIT 1`,
      [actor.agency_id, k.value, actor.id]
    );
    lead = rows[0] || null;
  }
  if (!lead) return null;
  const args = [actor.agency_id, lead.id];
  const where = ["e.agency_id = $1", "e.lead_id = $2"];
  const add = (sql, v) => {
    args.push(v);
    where.push(sql.replace("?", `$${args.length}`));
  };
  if (teamLead) add(teamEventSql("?"), actor.id);
  if (from) add("e.created_at >= ?", from);
  if (to) add("e.created_at < ?", to);
  if (brokerId) add("e.broker_id = ?", brokerId);
  if (beforeId) add("e.id < ?", beforeId);
  args.push(limit + 1);
  const { rows } = await pool.query(
    `SELECT e.id, e.kind, e.data, e.created_at, e.undone_at, e.broker_id, b.name AS broker_name
       FROM lead_events e LEFT JOIN brokers b ON b.id = e.broker_id AND b.agency_id = e.agency_id
      WHERE ${where.join(" AND ")} ORDER BY e.id DESC LIMIT $${args.length}`,
    args
  );
  return { lead, rows: rows.slice(0, limit), more: rows.length > limit };
}

/** The people a history page can filter by: all of the agency's brokers for managers; a team lead's team members. */
async function historyPeople(pool, actor) {
  if (Authz.isManager(actor)) {
    const { rows } = await pool.query("SELECT id, name FROM brokers WHERE agency_id = $1 ORDER BY name, id", [actor.agency_id]);
    return rows;
  }
  if (!Authz.isTeamLead(actor)) return [];
  const { rows } = await pool.query(
    "SELECT DISTINCT b.id, b.name FROM broker_team_history h JOIN brokers b ON b.id = h.broker_id WHERE h.team_lead_id = $1 AND h.agency_id = $2 ORDER BY b.name, b.id",
    [actor.id, actor.agency_id]
  );
  return rows;
}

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
  const RateLimit = require("../lib/rateLimit");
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
  const RateLimit = require("../lib/rateLimit");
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
  const Segments = require("../domain/segments");
  if (!Authz.isManager(actor) && !Authz.isTeamLead(actor)) return { error: "forbidden" };
  if (actor.workspace && !Segments.allows(actor.workspace, "assignLeads")) return { error: "forbidden" };
  const LeadRules = require("./leadRules");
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

/** Distinct lead sources for filter dropdowns (built-in + intake + cold call sheets). */
async function distinctSources(pool, agencyId) {
  const builtIn = Stages.SOURCES.map(([enName]) => enName);
  const [intakeSources, sheetSources] = await Promise.all([
    require("./leadIntake").sourcesFor(pool, agencyId).catch(() => []),
    pool.query("SELECT DISTINCT source_label FROM cold_call_sheets WHERE agency_id = $1 AND source_label IS NOT NULL ORDER BY source_label", [agencyId]).then((r) => r.rows.map((x) => x.source_label)).catch(() => [])
  ]);
  return [...new Set([...builtIn, ...intakeSources, ...sheetSources].filter(Boolean))];
}

/** Active brokers for the assign lists: open clients (stage not won or lost) and when they are away until. */
async function brokersWithLoad(pool, agencyId) {
  const { rows } = await pool.query(
    `SELECT b.id, b.name, b.team_lead_id, b.away_until,
            (SELECT count(*)::int FROM leads l WHERE ${Vis.leads("l")} AND l.agency_id = b.agency_id AND l.assigned_broker_id = b.id AND l.stage NOT IN ${Stages.CLOSED_SQL}) AS open_leads
       FROM brokers b WHERE b.agency_id = $1 AND b.is_active ORDER BY b.name`, [agencyId]);
  return rows;
}

/** Active agency members who can be selected in the "Added by" filter. */
async function creatorsFor(pool, agencyId) {
  const { rows } = await pool.query("SELECT id, name, role FROM brokers WHERE agency_id = $1 AND is_active ORDER BY name, id", [agencyId]);
  return rows;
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

module.exports = {
  activeBrokerById,
  firstActiveManager,
  addSystemNote,
  findByName, visibleNames,
  scopeWhere,
  openShowingAt,
  HOME_CALL_TABS,
  DISTRIBUTE_BATCH,
  windowFilter,
  nudgeLead,
  nudgeBroker,
  distributeUnassigned,
  nudgeOverdueBrokers,
  restoreBrokerLeads,
  historyFor,
  historyPeople,
  MAX_PHONES,
  UNDO_MS,
  phoneHash,
  wasErased,
  normalizePhones,
  captureLead,
  assignLead,
  claimLead,
  setStage,
  addNote,
  flagForManager,
  handleFlag,
  openFlags,
  flagCount,
  openRequestsOn,
  markContacted,
  loadLead,
  applyChange,
  setFollowUp,
  completeFollowUp,
  postponeFollowUp,
  applyUpdate,
  setLang,
  undoMany,
  recordDeal,
  liveDealsForLead,
  restoreDealStage,
  undo,
  noteRequest,
  noteOffer,
  logMatchSent,
  getLead,
  refExists,
  dueFollowUps,
  pipeline,
  findByPhone,
  listLeads,
  countTabs,
  queueByBroker,
  distinctSources,
  brokersWithLoad,
  creatorsFor,
  timeline,
  releaseBrokerLeads,
  alertReleased,
  HOME_SHOWING_AT
};
