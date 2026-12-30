// services/coldCalls/calling.js — part of services/coldCalls.js (moved unchanged; use services/coldCalls.js from outside).
"use strict";

const Phone = require("../../domain/phone");
const Authz = require("../../lib/authz");
const Notifications = require("../../lib/notifications");
const { withTransaction, logOperation } = require("../../lib/db");
const ColdCallRuns = require("../coldCallRuns");
const Audit = require("../audit");
const { UUID_RE, clean, publishEvent, TERMINAL_STATUSES, callSlotSql, slotOk, L } = require("./shared");
const { getRow } = require("./rows");

const WORKABLE_STATUSES = ["unworked", "no_answer", "call_back", "not_interested", "wrong_number", "do_not_contact"];

async function updateRowStatus(pool, actor, rowId, { status, notes = undefined, callbackAt = undefined, phoneSlot = undefined, version }, { now = new Date() } = {}) {
  const t0 = Date.now();
  if (!UUID_RE.test(String(rowId || ""))) return { error: "not_found" };
  if (version == null || version === "" || !Number.isFinite(Number(version))) return { error: "version_required" };
  if (!WORKABLE_STATUSES.includes(status)) return { error: "status" };

  let cbIso = null;
  if (status === "call_back") {
    const rawCb = String(callbackAt || "").trim();
    const dt = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(rawCb) ? require("../../domain/leadStages").fromCairoLocal(rawCb) : (rawCb ? new Date(rawCb) : null);
    if (!dt || Number.isNaN(dt.getTime()) || dt.getTime() <= now.getTime() - 60000) {
      return { error: "cold_call_invalid_callback" };
    }
    cbIso = dt.toISOString();
  }
  const cleanNotes = notes !== undefined ? clean(notes, 1000) : undefined;

  const tDb = Date.now();
  const res = await withTransaction(pool, async (client) => {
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
    if (TERMINAL_STATUSES.includes(found.status)) return { conflict: true, reason: found.status === "converted" ? "cold_call_already_converted" : "cold_call_existing_lead" };
    if (Number(version) !== found.version) return { conflict: true };

    const { rows: [slots] } = await client.query(
      `SELECT ${callSlotSql("r")} AS current,
              (${slotOk("r", 2, "phone2_e164", "phone2_wrong")}) AS phone2_ok
         FROM cold_call_rows r WHERE r.id = $1 AND r.agency_id = $2`,
      [rowId, actor.agency_id]
    );
    if (!slots.current) return { error: "cold_call_not_callable" };
    const requestedSlot = Number(phoneSlot);
    const slot = requestedSlot === 2 && slots.phone2_ok ? 2 : slots.current;
    // A block can change the callable slot without changing this row's version.
    if (status === "wrong_number" && (requestedSlot === 1 || requestedSlot === 2) && requestedSlot !== slot) {
      return { conflict: true, reason: "cold_call_not_callable" };
    }
    const dialed = slot === 2 ? found.phone2_e164 : found.phone_e164;
    const hadCallback = found.status === "call_back" && Boolean(found.callback_at);

    let nextStatus = status;
    let wrong1 = found.phone1_wrong;
    let wrong2 = found.phone2_wrong;
    let misses = found.no_answer_count;
    let undo = null;
    let callbackRunId = null;
    if (status === "no_answer") misses += 1;
    if (status === "call_back") {
      const { rows: [run] } = await client.query(
        "SELECT id FROM cold_call_runs WHERE agency_id = $1 AND sheet_id = $2 AND closed_at IS NULL", [actor.agency_id, found.sheet_id]
      );
      callbackRunId = run?.id || null;
    }
    const prior = { status: found.status, callback_at: found.callback_at, callback_reminded_at: found.callback_reminded_at, callback_run_id: found.callback_run_id, no_answer_count: found.no_answer_count };
    let spread = [];
    if (status === "no_answer") {
      undo = { kind: "no_answer", ...prior };
    }
    if (status === "wrong_number") {
      if (slot === 1) wrong1 = true; else wrong2 = true;
      // Another good number keeps the row callable as a fresh contact.
      if (slot === 1 && slots.phone2_ok) { nextStatus = "unworked"; misses = 0; }
      spread = await spreadWrongNumber(client, actor, found.id, dialed, now);
      undo = { kind: "wrong", slot, ...prior, spread };
    }
    if (status === "do_not_contact") {
      const { rows: added } = await client.query(
        `INSERT INTO cold_call_do_not_contact (agency_id, phone_e164, created_by)
         SELECT $1, p, $3 FROM unnest($2::text[]) p WHERE p IS NOT NULL ON CONFLICT DO NOTHING RETURNING phone_e164`,
        [actor.agency_id, [found.phone_e164, found.phone2_e164], actor.id]
      );
      // Undo only lifts the blocks this mark added, never an older one.
      undo = { kind: "dnc", ...prior, phones: added.map((r) => r.phone_e164) };
    }

    const nextNotes = cleanNotes !== undefined ? cleanNotes : found.notes;
    const upd = await client.query(
      `UPDATE cold_call_rows
          SET status = $3,
              notes = $4,
              callback_at = $5,
              callback_reminded_at = NULL,
              last_called_at = $6,
              last_called_by = $7,
              no_answer_count = $8,
              phone1_wrong = $9,
              phone2_wrong = $10,
              callback_run_id = $11,
              wrong_undo = $12,
              version = version + 1,
              updated_at = $6
        WHERE id = $1 AND agency_id = $2 RETURNING *`,
      [rowId, actor.agency_id, nextStatus, nextNotes, cbIso, now.toISOString(), actor.id, misses, wrong1, wrong2, callbackRunId, undo]
    );
    // A callback outcome belongs to the run that scheduled it, even after that run closed.
    const orphanCallback = found.status === "call_back" && !found.callback_run_id;
    if (status !== "unworked" && !orphanCallback) {
      await ColdCallRuns.recordEvent(client, actor, found, status, now, slot, found.status === "call_back" ? found.callback_run_id : null);
    }
    const otherSheets = new Set(spread.map((s) => s.sheet_id)).size;
    const extra = status === "wrong_number"
      ? { undoable: true, callbackCancelled: hadCallback, otherSheets }
      : status === "do_not_contact" ? { undoable: true, undoKind: "dnc", callbackCancelled: hadCallback }
      : status === "no_answer" ? { undoable: true, undoKind: "no_answer", callbackCancelled: hadCallback } : {};
    if (spread.length) {
      await Audit.recordStrict(client, {
        agencyId: actor.agency_id, brokerId: actor.id, action: "cold_call_wrong_number_spread",
        targetType: "cold_call_row", targetId: found.id, payload: { rows: spread.length, sheets: otherSheets }
      });
    }
    return { ok: true, row: upd.rows[0], extra, spread };
  });
  const dbMs = Date.now() - tDb;

  if (res.conflict) {
    logOperation(pool, { agency_id: actor.agency_id, broker_id: actor.id, operation_type: "cold_call_status_update", status: "failed", error_code: res.reason || "conflict", total_duration_ms: Date.now() - t0, db_ms: dbMs });
    return { conflict: true, error: res.reason || "conflict", row: await getRow(pool, actor, rowId) };
  }
  if (res.error) {
    logOperation(pool, { agency_id: actor.agency_id, broker_id: actor.id, operation_type: "cold_call_status_update", status: "failed", error_code: res.error, total_duration_ms: Date.now() - t0, db_ms: dbMs });
    return res;
  }

  logOperation(pool, {
    agency_id: actor.agency_id,
    broker_id: actor.id,
    operation_type: "cold_call_status_update",
    total_duration_ms: Date.now() - t0,
    db_ms: dbMs,
    metadata: { status, has_callback: Boolean(cbIso) }
  });
  publishEvent(pool, { agencyId: actor.agency_id, topic: "cold_call", id: rowId, sheetId: res.row.sheet_id });
  if (res.spread.length) {
    for (const sheetId of new Set(res.spread.map((s) => s.sheet_id))) publishEvent(pool, { agencyId: actor.agency_id, topic: "cold_call", id: sheetId, sheetId });
    await notifyWrongSpread(pool, actor, res.row, res.spread, now).catch(() => {});
  }
  return { ok: true, row: await getRow(pool, actor, rowId), ...res.extra };
}

/**
 * Marks `phone` wrong on every other non-converted row that has it, inside the caller's transaction.
 * Rows left with no callable number drop to wrong_number. Returns each changed row's prior state for undo.
 */
async function spreadWrongNumber(client, actor, rowId, phone, now) {
  const { rows: targets } = await client.query(
    `SELECT id, sheet_id, status, callback_at, callback_reminded_at, callback_run_id, phone1_wrong, phone2_wrong
       FROM cold_call_rows
      WHERE agency_id = $1 AND id <> $2 AND status <> ALL($4::text[])
        AND ((phone_e164 = $3 AND NOT phone1_wrong) OR (phone2_e164 = $3 AND NOT phone2_wrong))
      ORDER BY id FOR UPDATE SKIP LOCKED`,
    [actor.agency_id, rowId, phone, TERMINAL_STATUSES]
  );
  if (!targets.length) return [];
  const { rows: changed } = await client.query(
    `UPDATE cold_call_rows r
        SET phone1_wrong = r.phone1_wrong OR r.phone_e164 = $3,
            phone2_wrong = r.phone2_wrong OR COALESCE(r.phone2_e164 = $3, false),
            version = r.version + 1, updated_at = $4
      WHERE r.agency_id = $1 AND r.id = ANY($2::uuid[])
      RETURNING r.id, r.version`,
    [actor.agency_id, targets.map((t) => t.id), phone, now.toISOString()]
  );
  // A second pass sees the new flags: rows that lost every number leave the queue.
  const ids = changed.map((c) => c.id);
  const { rows: dropped } = await client.query(
    `UPDATE cold_call_rows r SET status = 'wrong_number', callback_at = NULL, callback_run_id = NULL, version = r.version + 1
      WHERE r.agency_id = $1 AND r.id = ANY($2::uuid[]) AND r.status IN ('unworked', 'no_answer', 'call_back') AND ${callSlotSql("r")} IS NULL
      RETURNING r.id, r.version`,
    [actor.agency_id, ids]
  );
  const versionOf = new Map([...changed, ...dropped].map((c) => [c.id, c.version]));
  return targets.map((t) => ({
    id: t.id, sheet_id: t.sheet_id, version: versionOf.get(t.id),
    status: t.status, callback_at: t.callback_at, callback_reminded_at: t.callback_reminded_at, callback_run_id: t.callback_run_id,
    phone1_wrong: t.phone1_wrong, phone2_wrong: t.phone2_wrong
  }));
}

/** Managers hear when one wrong-number mark changed rows on other sheets (counts only, no client details). */
async function notifyWrongSpread(pool, actor, row, spread, now) {
  const sheets = new Set(spread.map((s) => s.sheet_id)).size;
  for (const m of await Notifications.managersOf(pool, actor.agency_id)) {
    if (m.id === actor.id) continue;
    await Notifications.notifyBroker(pool, m, {
      kind: "manager_alert",
      dedupeKey: `cc_wrong_spread:${row.id}:${row.version}`,
      title: L(m, `📵 رقم غلط اتعلّم في ${sheets} شيت`, `📵 Wrong number marked on ${sheets} sheet(s)`),
      body: L(m, `${actor.name || ""} علّم رقم غلط، واتحدّث كمان في ${spread.length} صف تاني.`, `${actor.name || ""} marked a wrong number; ${spread.length} other row(s) were updated too.`),
      url: `/app/cold-calls/${row.sheet_id}`,
      now
    });
  }
}

/** The row's numbers that are neither marked wrong nor do-not-contact: the only ones copied into the CRM. */
async function usablePhones(db, row) {
  const own = [!row.phone1_wrong && row.phone_e164, !row.phone2_wrong && row.phone2_e164].filter(Boolean);
  if (!own.length) return [];
  const { rows } = await db.query("SELECT phone_e164 FROM cold_call_do_not_contact WHERE agency_id = $1 AND phone_e164 = ANY($2::text[])", [row.agency_id, own]);
  const blocked = new Set(rows.map((r) => r.phone_e164));
  // A number waiting for a removal review is paused: it must not be copied into the CRM either.
  const { rows: paused } = await db.query("SELECT slot FROM cold_call_removal_requests WHERE agency_id = $1 AND row_id = $2 AND status = 'pending'", [row.agency_id, row.id]);
  if (paused.some((p) => p.slot === 1) && row.phone_e164) blocked.add(row.phone_e164);
  if (paused.some((p) => p.slot === 2) && row.phone2_e164) blocked.add(row.phone2_e164);
  return own.filter((ph) => !blocked.has(ph));
}

/** A manager lifts do-not-contact from a row's numbers; rows blocked for them go back to the queue as new. */
async function unblockNumbers(pool, actor, rowId, { phone = null } = {}) {
  // Either a row (its numbers) or one number from the do-not-contact list.
  const one = phone ? Phone.normalizePhone(phone) : null;
  if (phone ? !one : !UUID_RE.test(String(rowId || ""))) return { error: "not_found" };
  if (!Authz.isManager(actor)) return { error: "forbidden" };
  const res = await withTransaction(pool, async (client) => {
    let phones = [`+${one}`];
    let found = null;
    if (!phone) {
      found = (await client.query("SELECT * FROM cold_call_rows WHERE id = $1 AND agency_id = $2 FOR UPDATE", [rowId, actor.agency_id])).rows[0];
      if (!found) return { error: "not_found" };
      phones = [found.phone_e164, found.phone2_e164].filter(Boolean);
    }
    const { rowCount: numbers } = await client.query("DELETE FROM cold_call_do_not_contact WHERE agency_id = $1 AND phone_e164 = ANY($2::text[])", [actor.agency_id, phones]);
    if (!found && !numbers) return { error: "not_found" };
    const { rows: reopened } = await client.query(
      `UPDATE cold_call_rows SET status = 'unworked', no_answer_count = 0, wrong_undo = NULL, version = version + 1, updated_at = now()
        WHERE agency_id = $1 AND status = 'do_not_contact' AND (phone_e164 = ANY($2::text[]) OR phone2_e164 = ANY($2::text[]))
        RETURNING sheet_id`,
      [actor.agency_id, phones]
    );
    await Audit.recordStrict(client, {
      agencyId: actor.agency_id, brokerId: actor.id, action: "cold_call_do_not_contact_removed",
      targetType: found ? "cold_call_row" : "cold_call_do_not_contact", targetId: found ? rowId : null, payload: { numbers, rows: reopened.length }
    });
    return { ok: true, sheets: [...new Set(reopened.map((r) => r.sheet_id).concat(found ? [found.sheet_id] : []))] };
  });
  if (res.error) return res;
  logOperation(pool, { agency_id: actor.agency_id, broker_id: actor.id, operation_type: "cold_call_do_not_contact_removed" });
  for (const sheetId of res.sheets) publishEvent(pool, { agencyId: actor.agency_id, topic: "cold_call", id: sheetId, sheetId });
  return { ok: true, row: rowId && !phone ? await getRow(pool, actor, rowId) : null };
}

/** The agency's do-not-contact list for owners and managers, newest first. */
async function listDoNotContact(pool, actor, { q = "", limit = 100, offset = 0 } = {}) {
  if (!Authz.isManager(actor)) return { error: "forbidden" };
  const typed = String(q || "").trim();
  const digits = typed.replace(/[٠-٩]/g, (d) => "٠١٢٣٤٥٦٧٨٩".indexOf(d)).replace(/\D/g, "");
  if (typed && !digits) return { numbers: [], more: false }; // letters only: nothing can match, never the whole list
  const lim = Math.min(Math.max(1, Number(limit) || 100), 200);
  const { rows } = await pool.query(
    `SELECT d.phone_e164, d.created_at, b.name AS created_by_name
       FROM cold_call_do_not_contact d LEFT JOIN brokers b ON b.id = d.created_by
      WHERE d.agency_id = $1 AND ($2 = '' OR d.phone_e164 LIKE '%' || $2 || '%')
      ORDER BY d.created_at DESC LIMIT $3 OFFSET $4`,
    [actor.agency_id, digits.replace(/^0/, ""), lim + 1, Math.max(0, Number(offset) || 0)]
  );
  return { numbers: rows.slice(0, lim), more: rows.length > lim };
}

/** Reverses the last wrong-number, do-not-contact, or no-answer mark on a row, if nothing changed since. */
async function undoLastMark(pool, actor, rowId, { version } = {}) {
  if (!UUID_RE.test(String(rowId || ""))) return { error: "not_found" };
  if (version == null || version === "" || !Number.isFinite(Number(version))) return { error: "version_required" };
  const res = await withTransaction(pool, async (client) => {
    const { rows: [found] } = await client.query(
      `SELECT r.*, a.team_lead_id AS assignee_team_lead_id
         FROM cold_call_rows r LEFT JOIN brokers a ON a.id = r.assigned_broker_id AND a.agency_id = r.agency_id
        WHERE r.id = $1 AND r.agency_id = $2 FOR UPDATE OF r`,
      [rowId, actor.agency_id]
    );
    if (!found) return { error: "not_found" };
    if (!Authz.canWorkColdCallRow(actor, found)) return { error: "cold_call_row_forbidden" };
    const undo = found.wrong_undo;
    if (!undo || Number(version) !== found.version) return { conflict: true };
    const dnc = undo.kind === "dnc";
    const noAnswer = undo.kind === "no_answer";
    const slot = dnc || noAnswer ? 0 : undo.slot;
    await client.query(
      `UPDATE cold_call_rows
          SET status = $3, callback_at = $4, callback_run_id = $5, no_answer_count = $6, callback_reminded_at = $8,
              phone1_wrong = CASE WHEN $7::int = 1 THEN false ELSE phone1_wrong END,
              phone2_wrong = CASE WHEN $7::int = 2 THEN false ELSE phone2_wrong END,
              wrong_undo = NULL, version = version + 1, updated_at = now()
        WHERE id = $1 AND agency_id = $2`,
      [rowId, actor.agency_id, undo.status, undo.callback_at, undo.callback_run_id, undo.no_answer_count, slot, undo.callback_reminded_at || null]
    );
    if (dnc && undo.phones?.length) {
      // Another row still marked do-not-contact for the number keeps the block.
      await client.query(
        `DELETE FROM cold_call_do_not_contact d WHERE d.agency_id = $1 AND d.phone_e164 = ANY($2::text[])
            AND NOT EXISTS (SELECT 1 FROM cold_call_rows o WHERE o.agency_id = d.agency_id AND o.id <> $3 AND o.status = 'do_not_contact'
                              AND (o.phone_e164 = d.phone_e164 OR o.phone2_e164 = d.phone_e164))`,
        [actor.agency_id, undo.phones, rowId]
      );
    }
    // Rows the mark spread to go back too, unless someone changed them since.
    for (const o of undo.spread || []) {
      await client.query(
        `UPDATE cold_call_rows SET status = $4, callback_at = $5, callback_reminded_at = $6, callback_run_id = $7,
                phone1_wrong = $8, phone2_wrong = $9, version = version + 1, updated_at = now()
          WHERE agency_id = $1 AND id = $2 AND version = $3`,
        [actor.agency_id, o.id, o.version, o.status, o.callback_at, o.callback_reminded_at, o.callback_run_id, o.phone1_wrong, o.phone2_wrong]
      );
    }
    // The corrected mark no longer counts as an outcome; the audit trail keeps the correction.
    await client.query(
      `DELETE FROM cold_call_run_events WHERE id = (
         SELECT id FROM cold_call_run_events WHERE agency_id = $1 AND row_id = $2 AND kind = $3
          ORDER BY occurred_at DESC, id DESC LIMIT 1)`,
      [actor.agency_id, rowId, dnc ? "do_not_contact" : noAnswer ? "no_answer" : "wrong_number"]
    );
    await Audit.recordStrict(client, {
      agencyId: actor.agency_id, brokerId: actor.id,
      action: dnc ? "cold_call_do_not_contact_undone" : noAnswer ? "cold_call_no_answer_undone" : "cold_call_wrong_number_undone",
      targetType: "cold_call_row", targetId: rowId,
      payload: dnc ? { numbers: undo.phones?.length || 0 } : noAnswer ? {} : { slot, rows: undo.spread?.length || 0 }
    });
    return { ok: true, sheetId: found.sheet_id, sheets: [...new Set((undo.spread || []).map((o) => o.sheet_id))] };
  });
  logOperation(pool, {
    agency_id: actor.agency_id, broker_id: actor.id, operation_type: "cold_call_mark_undo",
    status: res.ok ? "success" : "failed", ...(res.ok ? {} : { error_code: res.error || "conflict" })
  });
  if (res.conflict) return { conflict: true, error: "conflict", row: await getRow(pool, actor, rowId) };
  if (res.error) return res;
  publishEvent(pool, { agencyId: actor.agency_id, topic: "cold_call", id: rowId, sheetId: res.sheetId });
  for (const sheetId of res.sheets) publishEvent(pool, { agencyId: actor.agency_id, topic: "cold_call", id: sheetId, sheetId });
  return { ok: true, row: await getRow(pool, actor, rowId) };
}

/** A manager adds a number directly to the agency's do-not-contact list. */
async function blockNumber(pool, actor, { phone } = {}) {
  if (!Authz.isManager(actor)) return { error: "forbidden" };
  const normalized = Phone.normalizePhone(String(phone || ""));
  if (!normalized) return { error: "invalid_phone" };
  const e164 = `+${normalized}`;
  await withTransaction(pool, async (client) => {
    await client.query(
      `INSERT INTO cold_call_do_not_contact (agency_id, phone_e164, created_by)
       VALUES ($1, $2, $3) ON CONFLICT (agency_id, phone_e164) DO NOTHING`,
      [actor.agency_id, e164, actor.id]
    );
    await Audit.recordStrict(client, {
      agencyId: actor.agency_id, brokerId: actor.id, action: "cold_call_do_not_contact_added",
      targetType: "cold_call_do_not_contact", targetId: null, payload: { manual: true }
    });
  });
  logOperation(pool, { agency_id: actor.agency_id, broker_id: actor.id, operation_type: "cold_call_do_not_contact_added" });
  return { ok: true, phone_e164: e164 };
}

module.exports = { WORKABLE_STATUSES, updateRowStatus, usablePhones, blockNumber, unblockNumbers, listDoNotContact, undoLastMark };
