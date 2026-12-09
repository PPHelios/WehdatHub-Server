// services/coldCallRemovals.js — Request removal of a number from one cold-call sheet, and the owner/manager Review.
// A pending request pauses that number in the queue; approval detaches it from the sheet (history and CRM links stay).
"use strict";

const Authz = require("../lib/authz");
const { withTransaction, logOperation } = require("../lib/db");
const Audit = require("./audit");
const Leads = require("./leads");

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const clean = (v, max) => {
  const s = String(v ?? "").replace(/\s+/g, " ").trim();
  return s ? s.slice(0, max) : null;
};
const slotPhone = (row, slot) => (slot === 2 ? row.phone2_e164 : row.phone_e164);
const publish = (pool, agencyId, sheetId) => require("./coldCalls").publishSheet(pool, agencyId, sheetId);

/** Managers hear a number is waiting for review (counts only: no name or phone). */
async function notifyManagers(pool, actor, res) {
  const Notifications = require("../lib/notifications");
  for (const m of await Notifications.managersOf(pool, actor.agency_id)) {
    if (m.id === actor.id) continue;
    await Notifications.notifyBroker(pool, m, {
      kind: "manager_alert",
      dedupeKey: `cc_removal:${res.requestId}:${m.id}`,
      title: m.preferred_lang === "en" ? "📵 A number is waiting for your review" : "📵 فيه رقم مستني مراجعتك",
      body: m.preferred_lang === "en" ? `${actor.name || "A caller"} asked to remove a number from a sheet.` : `${actor.name || "حد"} طلب يشيل رقم من شيت.`,
      url: `/app/cold-calls/${res.sheetId}/review`
    }).catch(() => {});
  }
}

/** A caller working the row, or an owner/manager, flags one of its numbers for review. */
async function requestRemoval(pool, actor, rowId, { phoneSlot, reason, version } = {}) {
  if (!UUID_RE.test(String(rowId || ""))) return { error: "not_found" };
  const slot = Number(phoneSlot) === 2 ? 2 : 1;
  const res = await withTransaction(pool, async (client) => {
    const { rows: [row] } = await client.query(
      `SELECT r.*, a.team_lead_id AS assignee_team_lead_id
         FROM cold_call_rows r LEFT JOIN brokers a ON a.id = r.assigned_broker_id AND a.agency_id = r.agency_id
        WHERE r.id = $1 AND r.agency_id = $2 FOR UPDATE OF r`,
      [rowId, actor.agency_id]
    );
    if (!row) return { error: "not_found" };
    if (!Authz.canWorkColdCallRow(actor, row) && !Authz.isManager(actor)) return { error: "cold_call_row_forbidden" };
    if (version != null && Number(version) !== row.version) return { error: "conflict" };
    const phone = slotPhone(row, slot);
    if (!phone) return { error: "cold_call_no_phones" };
    const { rows: [run] } = await client.query(
      "SELECT id FROM cold_call_runs WHERE agency_id = $1 AND sheet_id = $2 AND closed_at IS NULL", [actor.agency_id, row.sheet_id]
    );
    // The partial unique index keeps one open request per sheet and number; a repeat returns the open one.
    const { rows: [created] } = await client.query(
      `INSERT INTO cold_call_removal_requests (agency_id, sheet_id, row_id, run_id, slot, phone_hash, reason, requested_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
       ON CONFLICT (agency_id, sheet_id, phone_hash) WHERE status = 'pending' DO NOTHING RETURNING id`,
      [actor.agency_id, row.sheet_id, row.id, run?.id || null, slot, Leads.phoneHash(phone), clean(reason, 200), actor.id]
    );
    if (created) {
      await Audit.recordStrict(client, {
        agencyId: actor.agency_id, brokerId: actor.id, action: "cold_call_removal_requested",
        targetType: "cold_call_row", targetId: row.id, payload: { requestId: created.id, slot }
      });
    }
    return { ok: true, sheetId: row.sheet_id, duplicate: !created, requestId: created?.id || null };
  });
  logOperation(pool, {
    agency_id: actor.agency_id, broker_id: actor.id, operation_type: "cold_call_removal_request",
    status: res.ok ? "success" : "failed", ...(res.ok ? { metadata: { duplicate: res.duplicate } } : { error_code: res.error })
  });
  if (res.error === "conflict") return { ...res, row: await require("./coldCalls").getRow(pool, actor, rowId) };
  if (res.error) return res;
  publish(pool, actor.agency_id, res.sheetId);
  if (res.requestId) await notifyManagers(pool, actor, res);
  return { ok: true, duplicate: res.duplicate, row: await require("./coldCalls").getRow(pool, actor, rowId) };
}

/** Review list for owners and managers: pending first, then decided history. Optionally one run. */
async function listRemovals(pool, actor, sheetId, { runId = null, limit = 50 } = {}) {
  if (!Authz.isManager(actor)) return { error: "forbidden" };
  if (!UUID_RE.test(String(sheetId || "")) || (runId && !UUID_RE.test(String(runId)))) return { error: "not_found" };
  const { rows } = await pool.query(
    `SELECT q.id, q.row_id, q.run_id, q.slot, q.reason, q.status, q.created_at, q.decided_at,
            rb.name AS requested_by_name, db.name AS decided_by_name,
            r.row_num, r.name, r.status AS row_status, r.callback_at,
            CASE WHEN q.status = 'pending' THEN CASE q.slot WHEN 2 THEN r.phone2_e164 ELSE r.phone_e164 END END AS phone,
            (q.slot = 1 AND r.phone2_e164 IS NOT NULL) OR (q.slot = 2 AND r.phone_e164 IS NOT NULL) AS has_alternate
       FROM cold_call_removal_requests q
       JOIN cold_call_rows r ON r.agency_id = q.agency_id AND r.id = q.row_id
       LEFT JOIN brokers rb ON rb.id = q.requested_by
       LEFT JOIN brokers db ON db.id = q.decided_by
      WHERE q.agency_id = $1 AND q.sheet_id = $2 AND ($3::uuid IS NULL OR q.run_id = $3::uuid)
      ORDER BY (q.status = 'pending') DESC, q.created_at DESC
      LIMIT $4`,
    [actor.agency_id, sheetId, runId || null, Math.min(Math.max(1, Number(limit) || 50), 200)]
  );
  return {
    requests: rows.map((q) => ({
      ...q,
      // What approval affects, shown in the confirmation.
      cancelsCallback: q.status === "pending" && q.row_status === "call_back" && Boolean(q.callback_at),
      pendingUnit: q.status === "pending" && q.row_status === "need_unit"
    }))
  };
}

/**
 * Approve or reject. Approval removes the number from this row only: an alternate number stays callable,
 * otherwise the row leaves the callable sheet as 'removed'. Callbacks on the row are cancelled when it no longer
 * has the number it was due on. Other sheets, do-not-contact and future imports are untouched.
 */
async function decideRemoval(pool, actor, requestId, approve) {
  if (!Authz.isManager(actor)) return { error: "forbidden" };
  if (!UUID_RE.test(String(requestId || ""))) return { error: "not_found" };
  const res = await withTransaction(pool, async (client) => {
    // Use the same row-first lock order as requestRemoval when moving pending requests.
    const { rows: [row] } = await client.query(
      `SELECT r.* FROM cold_call_removal_requests q
         JOIN cold_call_rows r ON r.id = q.row_id AND r.agency_id = q.agency_id
        WHERE q.id = $1 AND q.agency_id = $2 FOR UPDATE OF r`, [requestId, actor.agency_id]
    );
    if (!row) return { error: "not_found" };
    const { rows: [q] } = await client.query(
      "SELECT * FROM cold_call_removal_requests WHERE id = $1 AND agency_id = $2 FOR UPDATE", [requestId, actor.agency_id]
    );
    if (!q) return { error: "not_found" };
    if (q.status !== "pending") return { conflict: true, status: q.status, sheetId: q.sheet_id };
    if (approve) {
      // The number may have moved slot since the request (an earlier removal shifted it); match by hash.
      const slot = [1, 2].find((s) => slotPhone(row, s) && Leads.phoneHash(slotPhone(row, s)) === q.phone_hash);
      if (slot) {
        const other = slot === 1 ? { phone: row.phone2_e164, wrong: row.phone2_wrong } : { phone: row.phone_e164, wrong: row.phone1_wrong };
        const workable = ["unworked", "no_answer", "call_back", "not_interested", "wrong_number", "do_not_contact"].includes(row.status);
        const leaves = !other.phone && workable;
        await client.query(
          `UPDATE cold_call_rows
              SET phone_e164 = $3, phone2_e164 = NULL, phone1_wrong = $4, phone2_wrong = false,
                  -- A callback kept on the alternate number would be for the removed person: start the row fresh.
                  status = CASE WHEN $5 THEN 'removed' WHEN status = 'call_back' THEN 'unworked' ELSE status END,
                  callback_at = CASE WHEN status = 'call_back' THEN NULL ELSE callback_at END,
                  callback_run_id = CASE WHEN status = 'call_back' THEN NULL ELSE callback_run_id END,
                  wrong_undo = NULL, version = version + 1, updated_at = now()
            WHERE id = $1 AND agency_id = $2`,
          [row.id, actor.agency_id, other.phone || null, other.phone ? other.wrong : false, leaves]
        );
        if (slot === 1 && other.phone) {
          await client.query(
            "UPDATE cold_call_removal_requests SET slot = 1 WHERE row_id = $1 AND agency_id = $2 AND phone_hash = $3 AND status = 'pending'",
            [row.id, actor.agency_id, Leads.phoneHash(other.phone)]
          );
        }
      }
    }
    await client.query(
      "UPDATE cold_call_removal_requests SET status = $3, decided_by = $4, decided_at = now() WHERE id = $1 AND agency_id = $2",
      [requestId, actor.agency_id, approve ? "approved" : "rejected", actor.id]
    );
    await Audit.recordStrict(client, {
      agencyId: actor.agency_id, brokerId: actor.id, action: approve ? "cold_call_removal_approved" : "cold_call_removal_rejected",
      targetType: "cold_call_row", targetId: q.row_id, payload: { requestId }
    });
    return { ok: true, sheetId: q.sheet_id, rowId: q.row_id };
  });
  logOperation(pool, {
    agency_id: actor.agency_id, broker_id: actor.id, operation_type: approve ? "cold_call_removal_approve" : "cold_call_removal_reject",
    status: res.ok ? "success" : "failed", ...(res.ok ? {} : { error_code: res.error || "conflict" })
  });
  if (res.conflict) return { conflict: true, error: "conflict" };
  if (res.error) return res;
  publish(pool, actor.agency_id, res.sheetId);
  return { ok: true, row: await require("./coldCalls").getRow(pool, actor, res.rowId) };
}

module.exports = { requestRemoval, listRemovals, decideRemoval };
