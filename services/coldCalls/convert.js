// services/coldCalls/convert.js — part of services/coldCalls.js (moved unchanged; use services/coldCalls.js from outside).
"use strict";

const ColdCallImport = require("../../domain/coldCallImport");
const Phone = require("../../domain/phone");
const Authz = require("../../lib/authz");
const Segments = require("../../domain/segments");
const Notifications = require("../../lib/notifications");
const { withTransaction, logOperation } = require("../../lib/db");
const Vis = require("../../lib/visibility");
const Leads = require("../leads");
const LeadRules = require("../leadRules");
const ColdCallScope = require("../coldCallScope");
const ColdCallRuns = require("../coldCallRuns");
const UnitOwners = require("../unitOwners");
const Card = require("../../domain/leadCard");
const { UUID_RE, publishEvent, clean, L } = require("./shared");
const { getRow } = require("./rows");
const { usablePhones } = require("./calling");

/**
 * Atomic conversion from cold_call_rows to CRM leads (Add as lead).
 * Enforces version lock, FOR UPDATE serialization, PDPL erasure check, colleague collision guard,
 * unassigned-lead claim/routing, and Round-Robin / Keep-for-me rules.
 */
async function convertRowToLead(pool, actor, rowId, { name = undefined, notes = undefined, kind = "buyer", requestCriteria, route = undefined, version } = {}, { now = new Date() } = {}) {
  const t0 = Date.now();
  if (!UUID_RE.test(String(rowId || ""))) return { error: "not_found" };
  if (version == null || version === "" || !Number.isFinite(Number(version))) return { error: "version_required" };

  if (!["buyer", "tenant"].includes(kind)) return { error: "kind" };

  const de = Authz.isDataEntry(actor);
  const ws = await require("../../lib/workspace").stateOf(pool, actor.agency_id, { role: actor.role }).catch(() => null);
  const canRoundRobin = de || (route === "round_robin" && (!ws || Segments.allows(ws, "assignLeads")));
  const routeMode = de ? "round_robin" : (canRoundRobin ? "round_robin" : "self");

  const tDb = Date.now();
  const tx = await withTransaction(pool, async (client) => {
    const found = (
      await client.query(
        `SELECT r.*, a.team_lead_id AS assignee_team_lead_id
           FROM cold_call_rows r LEFT JOIN brokers a ON a.id = r.assigned_broker_id AND a.agency_id = r.agency_id
          WHERE r.id = $1 AND r.agency_id = $2 FOR UPDATE OF r`,
        [rowId, actor.agency_id]
      )
    ).rows[0];
    if (!found) return { error: "not_found" };
    if (!Authz.canWorkColdCallRow(actor, found)) return { error: "cold_call_row_forbidden" };
    if (found.converted_lead_id || found.status === "converted") return { conflict: true, reason: "cold_call_already_converted" };
    if (found.status === "existing_lead") return { conflict: true, reason: "cold_call_existing_lead" };
    if (Number(version) !== found.version) return { conflict: true };

    const sheet = (await client.query("SELECT * FROM cold_call_sheets WHERE id = $1 AND agency_id = $2", [found.sheet_id, actor.agency_id])).rows[0];
    if (!sheet) return { error: "not_found" };

    let routedBroker = null;
    let assignTo = actor.id;
    if (routeMode === "round_robin") {
      routedBroker = await LeadRules.nextBroker(client, actor.agency_id, { advance: false, now });
      assignTo = routedBroker ? routedBroker.id : null;
    }

    if (found.status === "do_not_contact") return { error: "cold_call_do_not_contact" };
    const phones = await usablePhones(client, found);
    if (!phones.length) return { error: "cold_call_no_phones" };
    const mergedNotes = clean([found.area_or_compound, clean(notes, 1000) ?? found.notes].filter(Boolean).join(" · "), 1000);

    const cap = await Leads.captureLead(
      pool,
      actor,
      {
        phones,
        name: clean(name, 60) || found.name,
        source: sheet.source_label || "Cold Call",
        notes: mergedNotes,
        kind,
        requestCriteria,
        lawfulBasis: "client_request",
        assignTo
      },
      {
        now,
        quiet: true,
        routedBroker,
        client,
        allowAssign: routeMode === "round_robin" || Authz.isManager(actor),
        treatAssignedColleagueAsColleague: true
      }
    );

    if (cap.outcome === "erased_before") {
      return { error: "erased_before" };
    }
    if (cap.outcome === "invalid") {
      return { error: cap.error || "invalid" };
    }
    if (cap.outcome === "colleague") {
      const colleagueStatus = found.status === "need_unit" || found.status === "unit_collected" ? found.status : "existing_lead";
      await client.query(
        "UPDATE cold_call_rows SET status = $4, version = version + 1, updated_at = $3 WHERE id = $1 AND agency_id = $2",
        [rowId, actor.agency_id, now.toISOString(), colleagueStatus]
      );
      return { outcome: "existing_lead", sheetId: found.sheet_id, colleagueLead: cap.lead };
    }
    if (routedBroker && (cap.outcome === "created" || cap.claimed)) {
      await LeadRules.advanceRotation(client, actor.agency_id, routedBroker.id);
    }

    const nextStatus = found.status === "need_unit" || found.status === "unit_collected" ? found.status : "converted";
    await client.query(
      `UPDATE cold_call_rows
          SET status = $6,
              converted_lead_id = $3,
              converted_at = COALESCE(converted_at, $4),
              converted_by = COALESCE(converted_by, $5),
              last_called_at = COALESCE(last_called_at, $4),
              last_called_by = COALESCE(last_called_by, $5),
              version = version + 1,
              updated_at = $4
        WHERE id = $1 AND agency_id = $2`,
      [rowId, actor.agency_id, cap.lead.id, now.toISOString(), actor.id, nextStatus]
    );
    await ColdCallRuns.recordEvent(client, actor, found, cap.outcome === "created" ? "lead_created" : "lead_linked", now);
    return { outcome: "converted", lead: cap.lead, sheetId: found.sheet_id, assignTo, routedBroker, requestError: cap.requestError };
  });
  const dbMs = Date.now() - tDb;

  if (tx.conflict) {
    logOperation(pool, { agency_id: actor.agency_id, broker_id: actor.id, operation_type: "cold_call_convert", status: "failed", error_code: tx.reason || "conflict", total_duration_ms: Date.now() - t0, db_ms: dbMs });
    return { conflict: true, error: tx.reason || "conflict", row: await getRow(pool, actor, rowId) };
  }
  if (tx.error) {
    logOperation(pool, { agency_id: actor.agency_id, broker_id: actor.id, operation_type: "cold_call_convert", status: "failed", error_code: tx.error, total_duration_ms: Date.now() - t0, db_ms: dbMs });
    return tx;
  }

  if (tx.outcome === "existing_lead") {
    logOperation(pool, { agency_id: actor.agency_id, broker_id: actor.id, operation_type: "cold_call_convert", total_duration_ms: Date.now() - t0, db_ms: dbMs, metadata: { route: routeMode, outcome: "existing_lead" } });
    publishEvent(pool, { agencyId: actor.agency_id, topic: "cold_call", id: rowId, sheetId: tx.sheetId });
    return { outcome: "existing_lead", row: await getRow(pool, actor, rowId) };
  }

  // Notify routed closer / managers after transaction commits
  const lead = tx.lead;
  const ref = Card.refLabel(lead.ref);
  if (lead.assigned_broker_id && lead.assigned_broker_id !== actor.id) {
    const closer = (await pool.query("SELECT id, agency_id, name, role, is_active, preferred_lang, phone_number, phone_normalized, notify_prefs FROM brokers WHERE id = $1 AND agency_id = $2", [lead.assigned_broker_id, actor.agency_id])).rows[0];
    if (closer) {
      await Notifications.notifyBroker(pool, closer, {
        kind: "assignment",
        dedupeKey: `cc_lead_assign:${lead.id}`,
        title: L(closer, `🆕 ليد جديد من قوائم المكالمات: ${Card.displayName(lead, "ar")} · ${ref}`, `🆕 New Cold Call lead: ${Card.displayName(lead, "en")} · ${ref}`),
        body: L(closer, `بعته: ${actor.name || "—"}`, `Sent by: ${actor.name || "—"}`),
        url: `/app/leads/${ref}`,
        leadId: lead.id,
        now
      }).catch(() => {});
    }
  } else if (!lead.assigned_broker_id) {
    for (const m of await Notifications.managersOf(pool, actor.agency_id)) {
      await Notifications.notifyBroker(pool, m, {
        kind: "manager_alert",
        dedupeKey: `cc_unassigned:${lead.id}`,
        title: L(m, `🆕 ليد جديد (قوائم المكالمات) محتاج توزيع: ${ref}`, `🆕 Unassigned Cold Call lead: ${ref}`),
        body: L(m, `بعته: ${actor.name || "—"}`, `Sent by: ${actor.name || "—"}`),
        url: `/app/leads/${ref}`,
        leadId: lead.id,
        now
      }).catch(() => {});
    }
  }

  logOperation(pool, {
    agency_id: actor.agency_id,
    broker_id: actor.id,
    operation_type: "cold_call_convert",
    total_duration_ms: Date.now() - t0,
    db_ms: dbMs,
    metadata: { route: routeMode, outcome: "converted", assigned: Boolean(lead.assigned_broker_id) }
  });
  publishEvent(pool, { agencyId: actor.agency_id, topic: "cold_call", id: rowId, sheetId: tx.sheetId });
  publishEvent(pool, { agencyId: actor.agency_id, topic: "lead", id: lead.id });

  const rowView = await getRow(pool, actor, rowId);
  return {
    outcome: "converted", row: rowView,
    ...(de ? {} : { lead: { id: lead.id, ref } }),
    ...(tx.requestError ? { requestError: tx.requestError } : {})
  };
}

/**
 * Atomic conversion from cold_call_rows to unit_owners (Add as owner).
 * Enforces version lock, FOR UPDATE serialization, duplicate-owner matching, VIP privacy,
 * non-destructive name/notes updates, and transitions row status to need_unit.
 */
async function convertRowToOwner(pool, actor, rowId, { name = undefined, notes = undefined, version } = {}, { now = new Date() } = {}) {
  const t0 = Date.now();
  if (!UUID_RE.test(String(rowId || ""))) return { error: "not_found" };
  if (version == null || version === "" || !Number.isFinite(Number(version))) return { error: "version_required" };

  const tDb = Date.now();
  const tx = await withTransaction(pool, async (client) => {
    const found = (
      await client.query(
        `SELECT r.*, a.team_lead_id AS assignee_team_lead_id
           FROM cold_call_rows r LEFT JOIN brokers a ON a.id = r.assigned_broker_id AND a.agency_id = r.agency_id
          WHERE r.id = $1 AND r.agency_id = $2 FOR UPDATE OF r`,
        [rowId, actor.agency_id]
      )
    ).rows[0];
    if (!found) return { error: "not_found" };
    if (!Authz.canWorkColdCallRow(actor, found)) return { error: "cold_call_row_forbidden" };
    if (found.converted_owner_id) return { conflict: true, reason: "cold_call_already_converted" };
    if (Number(version) !== found.version) return { conflict: true };

    if (found.status === "do_not_contact") return { error: "cold_call_do_not_contact" };
    const normPhones = (await usablePhones(client, found)).map(Phone.normalizePhone).filter(Boolean);
    if (!normPhones.length) return { error: "cold_call_no_phones" };

    const noteToAppend = clean([found.area_or_compound, clean(notes, 1000) ?? found.notes].filter(Boolean).join(" · "), 1000);
    const typedName = clean(name, 120) || found.name;
    const nextStatus = found.status === "unit_collected" ? "unit_collected" : "need_unit";

    const existing = (
      await client.query(
        "SELECT * FROM unit_owners WHERE agency_id = $1 AND phones && $2::text[] ORDER BY created_at LIMIT 1 FOR UPDATE",
        [actor.agency_id, normPhones]
      )
    ).rows[0];

    let outcome;
    let ownerSummary = null;
    let vipOwner = null;
    let ownerId;

    if (existing) {
      ownerId = existing.id;
      if (existing.is_private && !Authz.isAgencyOwner(actor)) {
        outcome = "vip_protected";
        vipOwner = existing;
      } else {
        outcome = "existing_owner";
        let finalName = existing.name;
        if (!existing.name && typedName) {
          await client.query("UPDATE unit_owners SET name = $2, updated_at = now() WHERE id = $1", [existing.id, typedName]);
          finalName = typedName;
        } else if (existing.name && typedName && existing.name.trim().toLowerCase() !== typedName.trim().toLowerCase()) {
          if (!Authz.isManager(actor) && !Authz.isDataEntry(actor)) {
            await UnitOwners.requestRename(client, actor, existing, typedName);
          }
        }
        if (noteToAppend) {
          const mergedOwnerNotes = clean([existing.notes, noteToAppend].filter(Boolean).join("\n"), 2000);
          await client.query("UPDATE unit_owners SET notes = $2, updated_at = now() WHERE id = $1", [existing.id, mergedOwnerNotes]);
        }
        const mergedExistingPhones = [...new Set([...(existing.phones || []), ...normPhones])];
        if (mergedExistingPhones.length > (existing.phones || []).length) {
          await client.query("UPDATE unit_owners SET phones = $2::text[], updated_at = now() WHERE id = $1", [existing.id, mergedExistingPhones]);
        }
        ownerSummary = { id: existing.id, code: existing.code, name: finalName || null };
      }
    } else {
      const created = await UnitOwners.findOrCreate(client, actor.agency_id, {
        phone: normPhones[0],
        name: typedName,
        brokerId: actor.id
      });
      if (!created) return { error: "cold_call_no_phones" };
      ownerId = created.id;
      const mergedPhones = [...new Set([...(created.phones || []), ...normPhones])];
      await client.query(
        `UPDATE unit_owners
            SET source = COALESCE(source, 'cold_call'),
                cold_call_row_id = COALESCE(cold_call_row_id, $2),
                notes = COALESCE($3, notes),
                phones = $4::text[],
                updated_at = now()
          WHERE id = $1`,
        [created.id, found.id, noteToAppend, mergedPhones]
      );
      outcome = "created";
      ownerSummary = { id: created.id, code: created.code, name: created.name || null };
    }

    await client.query(
      `UPDATE cold_call_rows
          SET status = $5,
              converted_owner_id = $3,
              converted_at = COALESCE(converted_at, $4),
              converted_by = COALESCE(converted_by, $6),
              last_called_at = COALESCE(last_called_at, $4),
              last_called_by = COALESCE(last_called_by, $6),
              version = version + 1,
              updated_at = $4
        WHERE id = $1 AND agency_id = $2`,
      [rowId, actor.agency_id, ownerId, now.toISOString(), nextStatus, actor.id]
    );

    await ColdCallRuns.recordEvent(client, actor, found, outcome === "created" ? "owner_created" : "owner_linked", now);
    return { outcome, sheetId: found.sheet_id, owner: ownerSummary, vipOwner };
  });
  const dbMs = Date.now() - tDb;

  if (tx.conflict) {
    logOperation(pool, { agency_id: actor.agency_id, broker_id: actor.id, operation_type: "cold_call_convert_owner", status: "failed", error_code: tx.reason || "conflict", total_duration_ms: Date.now() - t0, db_ms: dbMs });
    return { conflict: true, error: tx.reason || "conflict", row: await getRow(pool, actor, rowId) };
  }
  if (tx.error) {
    logOperation(pool, { agency_id: actor.agency_id, broker_id: actor.id, operation_type: "cold_call_convert_owner", status: "failed", error_code: tx.error, total_duration_ms: Date.now() - t0, db_ms: dbMs });
    return tx;
  }

  if (tx.outcome === "vip_protected" && tx.vipOwner) {
    try {
      const { rows: owners } = await pool.query(
        "SELECT id, agency_id, name, role, is_active, preferred_lang, phone_number, phone_normalized, notify_prefs, telegram_chat_id FROM brokers WHERE agency_id = $1 AND is_active AND lower(role) = 'owner'",
        [actor.agency_id]
      );
      for (const a of owners) {
        await Notifications.notifyBroker(pool, a, {
          kind: "manager_alert",
          dedupeKey: `cc_vip_match:${tx.vipOwner.id}:${rowId}`,
          title: L(a, `⭐ ${actor.name || "بروكر"} طابق المالك VIP ${tx.vipOwner.code || ""} في قوائم المكالمات`, `⭐ ${actor.name || "A broker"} matched VIP owner ${tx.vipOwner.code || ""} in Cold Calls`),
          body: L(a, "للعلم فقط. بيانات المالك السرية محمية.", "Information only. VIP owner details stay hidden."),
          url: `/app/owners/${tx.vipOwner.id}`,
          now
        }).catch(() => {});
      }
    } catch { /* non-blocking */ }
  }

  logOperation(pool, {
    agency_id: actor.agency_id,
    broker_id: actor.id,
    operation_type: "cold_call_convert_owner",
    total_duration_ms: Date.now() - t0,
    db_ms: dbMs,
    metadata: { outcome: tx.outcome }
  });
  publishEvent(pool, { agencyId: actor.agency_id, topic: "cold_call", id: rowId, sheetId: tx.sheetId });
  publishEvent(pool, { agencyId: actor.agency_id, topic: "owner", id: tx.owner?.id || tx.vipOwner?.id });

  const rowView = await getRow(pool, actor, rowId);
  if (tx.outcome === "vip_protected") return { outcome: "vip_protected", row: rowView };
  return { outcome: tx.outcome, row: rowView, owner: tx.owner };
}

/**
 * Returns prefill data for Add Unit from a cold call row, scrubbing phone numbers & contact name
 * from notes and masking VIP owner details for non-agency-owners.
 */
async function unitPrefillForRow(pool, actor, rowId, { includeNotes = true } = {}) {
  if (!UUID_RE.test(String(rowId || ""))) return null;
  const { rows } = await pool.query(
    `SELECT r.*, a.team_lead_id AS assignee_team_lead_id
       FROM cold_call_rows r
       LEFT JOIN brokers a ON a.id = r.assigned_broker_id AND a.agency_id = r.agency_id
      WHERE r.id = $1 AND r.agency_id = $2`,
    [rowId, actor.agency_id]
  );
  const row = rows[0];
  if (!row) return null;
  const sheet = (await pool.query("SELECT * FROM cold_call_sheets WHERE id = $1 AND agency_id = $2", [row.sheet_id, actor.agency_id])).rows[0];
  if (!sheet) return null;
  const manageEnabled = Authz.isDataEntry(actor) ? await ColdCallScope.dataEntryManageOn(pool, actor.agency_id) : false;
  if (!Authz.canWorkColdCallRow(actor, row) && !Authz.canManageColdCallSheet(actor, sheet, manageEnabled)) return null;

  const usable = await usablePhones(pool, row);
  const normPhones = usable.map(Phone.normalizePhone).filter(Boolean);
  let owner = null;
  if (row.converted_owner_id) {
    owner = (await pool.query("SELECT id, name, code, phones, is_private FROM unit_owners WHERE id = $1 AND agency_id = $2", [row.converted_owner_id, actor.agency_id])).rows[0] || null;
  } else if (normPhones.length) {
    owner = (await pool.query("SELECT id, name, code, phones, is_private FROM unit_owners WHERE agency_id = $1 AND phones && $2::text[] ORDER BY created_at LIMIT 1", [actor.agency_id, normPhones])).rows[0] || null;
  }

  const isVipMasked = Boolean(owner?.is_private && !Authz.isAgencyOwner(actor));
  const ownerName = isVipMasked ? null : (owner?.name || row.name || null);
  const matchedNorm = owner ? (owner.phones || []).find((p) => normPhones.includes(p)) : null;
  const ownerPhone = matchedNorm ? `+${matchedNorm}` : usable[0] || null;
  const summary = ColdCallImport.propertySummary(row.unit_fields, row.area_or_compound, actor.preferred_lang === "en" ? "en" : "ar");

  return {
    rowId: row.id,
    sheetId: row.sheet_id,
    ownerId: isVipMasked ? null : (owner?.id || null),
    ownerName,
    ownerPhone,
    compound: row.area_or_compound || null,
    unitFields: row.unit_fields || null,
    summary,
    listingCode: row.collected_listing_id
      ? (await pool.query(`SELECT code FROM listings WHERE id = $1 AND agency_id = $2 AND ${Vis.allUnits()}`, [row.collected_listing_id, actor.agency_id])).rows[0]?.code || null
      : null,
    // Older apps put `notes` in the description: they now get the safe property summary, never raw call notes.
    notes: includeNotes ? summary : null,
    isVipMasked
  };
}

module.exports = { convertRowToLead, convertRowToOwner, unitPrefillForRow };
