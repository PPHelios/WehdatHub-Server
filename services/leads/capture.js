// services/leads/capture.js — part of services/leads.js (moved unchanged; use services/leads.js from outside).
"use strict";

const Stages = require("../../domain/leadStages");
const Card = require("../../domain/leadCard");
const Authz = require("../../lib/authz");
const LeadRules = require("../leadRules");
const Rules = require("../../domain/leadRules");
const { withTransaction, logOperation } = require("../../lib/db");
const Vis = require("../../lib/visibility");
const { normalizePhones, phoneHash, addEvent, brokerById } = require("./base");
const { NOTE_MAX, cleanText, MAX_PHONES, leadUrl, L } = require("./shared");
const { alertManagers, sendCard } = require("./alerts");

const NAME_MAX = 60;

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
  const Requests = require("../leadRequests");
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
  const workspace = await require("../../lib/workspace").stateOf(db, actor.agency_id, { role: actor.role });
  const personal = Authz.isAgencyOwner(actor) && workspace.mode === "solo";
  const canPickAssignee = manager || allowAssign;
  const assignee = canPickAssignee
    ? (input.assignTo !== undefined ? input.assignTo : (personal ? actor.id : null))
    : actor.id;
  if (assignee && assignee !== actor.id) {
    const b = await brokerById(db, actor.agency_id, assignee);
    if (!b || !b.is_active || Authz.isDataEntry(b)) return { outcome: "invalid", error: "assignee", notified: [] };
    if (Rules.awayNow(b, now)) return { outcome: "invalid", error: "assignee_away", notified: [] };
  }
  // R3: a lead someone else gives a broker must be contacted in time (when the agency's rule is on).
  const due = assignee && assignee !== actor.id && stage === "new" ? await LeadRules.deadlineFor(db, actor.agency_id, now) : null;

  // The campaign the broker picked, else the one running now on the lead's platform (none when nothing matches).
  const Campaigns = require("../campaigns");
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
      require("../../lib/liveEvents").publish(pool, { agencyId: actor.agency_id, topic: "lead", id: lead.id }).catch(() => {});
    }
  } catch {}
  return res.outcome === "colleague" ? { outcome: "colleague", notified, colleagueLead: lead } : { outcome: res.outcome, lead, claimed: Boolean(res.claimed), ...mergeMeta, notified, ...(res.requestError ? { requestError: res.requestError } : {}) };
}

module.exports = { captureLead };
