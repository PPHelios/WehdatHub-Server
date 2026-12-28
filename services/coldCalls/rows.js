// services/coldCalls/rows.js — part of services/coldCalls.js (moved unchanged; use services/coldCalls.js from outside).
"use strict";

const Phone = require("../../domain/phone");
const Authz = require("../../lib/authz");
const Notifications = require("../../lib/notifications");
const { withTransaction, logOperation } = require("../../lib/db");
const Vis = require("../../lib/visibility");
const ColdCallScope = require("../coldCallScope");
const Card = require("../../domain/leadCard");
const { UUID_RE, callSlotSql, TERMINAL_STATUSES, publishEvent, L, clean } = require("./shared");

const MAX_NO_ANSWER = 3;

function sanitizeRowForViewer(actor, row, sheet, crossMap, ownerMap = null) {
  const de = Authz.isDataEntry(actor);
  const cross = crossMap.get(row.phone_e164) || crossMap.get(row.phone2_e164) || null;
  const crossSheet = cross
    ? Authz.isManager(actor)
      ? { count: cross.count, lastStatus: cross.lastStatus, sheets: cross.sheets }
      : { count: cross.count, lastStatus: cross.lastStatus }
    : null;
  const ownerMatch = ownerMap
    ? ownerMap.get(Phone.normalizePhone(row.phone_e164)) || ownerMap.get(Phone.normalizePhone(row.phone2_e164)) || null
    : null;

  const base = {
    id: row.id,
    agency_id: row.agency_id,
    sheet_id: row.sheet_id,
    sheet_kind: sheet.sheet_kind || "leads",
    row_num: row.row_num,
    name: row.name,
    phone_e164: row.phone_e164,
    phone2_e164: row.phone2_e164,
    area_or_compound: row.area_or_compound,
    unit_fields: row.unit_fields || null,
    notes: Authz.canViewColdCallNotes(actor, row, sheet) ? row.notes : null,
    assigned_broker_id: row.assigned_broker_id,
    assignee_name: row.assignee_name || null,
    assignee_avatar_hidden: require("../../domain/avatars").hidesAvatar(row.assignee_role),
    assignee_avatar_url: row.assignee_avatar_path && !require("../../domain/avatars").hidesAvatar(row.assignee_role)
      ? require("../../lib/supabase").photoUrl(row.assignee_avatar_path) : null,
    status: row.status,
    callback_at: row.callback_at,
    last_called_at: row.last_called_at,
    converted_at: row.converted_at,
    converted_owner_id: row.converted_owner_id && !(row.converted_owner_private && !Authz.isAgencyOwner(actor)) ? row.converted_owner_id : null,
    collected_listing_id: row.collected_listing_id || null,
    call_slot: row.call_slot ?? null,
    call_phone: row.call_slot === 2 ? row.phone2_e164 : row.call_slot === 1 ? row.phone_e164 : null,
    phone1_wrong: Boolean(row.phone1_wrong),
    phone2_wrong: Boolean(row.phone2_wrong),
    no_answer_count: row.no_answer_count || 0,
    version: row.version,
    crossSheet,
    ownerMatch,
    canWork: Authz.canWorkColdCallRow(actor, row),
    canAssign: Authz.canAssignColdCallRow(actor, row, sheet, sheet?._manageEnabled)
  };
  if (!de) {
    base.converted_lead_id = row.converted_lead_id || null;
    base.converted_lead_ref = row.converted_lead_ref ? Card.refLabel(row.converted_lead_ref) : null;
  }
  return base;
}

async function ownerMatchContext(db, agencyId, actor, phones) {
  const norm = [...new Set((phones || []).map(Phone.normalizePhone).filter(Boolean))];
  if (!norm.length) return new Map();
  const { rows } = await db.query(
    "SELECT id, name, code, phones, is_private FROM unit_owners WHERE agency_id = $1 AND phones && $2::text[]",
    [agencyId, norm]
  );
  const out = new Map();
  const isOwnerRole = Authz.isAgencyOwner(actor);
  for (const o of rows) {
    const match = o.is_private && !isOwnerRole
      ? { exists: true, isVip: true }
      : { exists: true, isVip: Boolean(o.is_private), ownerId: o.id, code: o.code, name: o.name };
    for (const ph of o.phones || []) {
      if (!out.has(ph)) out.set(ph, match);
    }
  }
  return out;
}

async function crossSheetContext(db, agencyId, sheetId, phones) {
  const uniq = [...new Set(phones.filter(Boolean))];
  if (!uniq.length) return new Map();
  const { rows } = await db.query(
    `SELECT r.phone_e164, r.phone2_e164, s.title, r.status, r.updated_at
       FROM cold_call_rows r
       JOIN cold_call_sheets s ON s.id = r.sheet_id AND s.agency_id = r.agency_id
      WHERE r.agency_id = $1 AND r.sheet_id <> $2 AND s.status = 'active'
        AND (r.phone_e164 = ANY($3::text[]) OR r.phone2_e164 = ANY($3::text[]))
      ORDER BY r.updated_at DESC`,
    [agencyId, sheetId, uniq]
  );
  const out = new Map();
  for (const r of rows) {
    for (const ph of new Set([r.phone_e164, r.phone2_e164])) {
      if (!ph || !uniq.includes(ph)) continue;
      if (!out.has(ph)) out.set(ph, { count: 0, lastStatus: r.status, sheets: [] });
      const e = out.get(ph);
      e.count += 1;
      if (!e.sheets.includes(r.title)) e.sheets.push(r.title);
    }
  }
  return out;
}

/** A broker's due queue also includes callbacks carried over from earlier runs. */
async function nextRow(pool, actor, sheetId, { now = new Date(), countOnly = false } = {}) {
  const empty = { row: null, assigned: 0, worked: 0, due: 0, scheduled: 0, dropped: 0 };
  if (sheetId !== null && !UUID_RE.test(String(sheetId || ""))) return empty;
  const solo = actor.workspace?.mode === "solo";
  const { rows: [queue] } = await pool.query(
    `WITH assigned AS (
       SELECT r.id, r.sheet_id, r.status, r.callback_at, r.last_called_at, r.row_num, r.no_answer_count,
              r.phone_e164, r.phone2_e164, ${callSlotSql("r")} AS slot
         FROM cold_call_rows r
         JOIN cold_call_sheets s ON s.agency_id = r.agency_id AND s.id = r.sheet_id AND s.status = 'active'
        WHERE r.agency_id = $1 AND ($2::uuid IS NULL OR r.sheet_id = $2)
          AND (r.assigned_broker_id = $3 OR ($6::boolean AND r.assigned_broker_id IS NULL))
     ), eligible AS (
       SELECT a.* FROM assigned a
        WHERE a.slot IS NOT NULL AND (
          (a.status = 'call_back' AND a.callback_at <= $4::timestamptz)
          OR ((a.status = 'unworked'
               OR (a.status = 'no_answer' AND a.no_answer_count < $5
                   AND a.last_called_at IS NOT NULL))
              -- An open callback on another row for the same person is the follow-up; skip duplicates.
              AND NOT EXISTS (
                SELECT 1 FROM cold_call_rows o
                  JOIN cold_call_sheets os ON os.agency_id = o.agency_id AND os.id = o.sheet_id AND os.status = 'active'
                 WHERE o.agency_id = $1 AND o.id <> a.id AND o.status = 'call_back'
                   AND (o.assigned_broker_id IS NOT NULL OR $6::boolean)
                   AND (o.phone_e164 IN (a.phone_e164, a.phone2_e164) OR o.phone2_e164 IN (a.phone_e164, a.phone2_e164))))
        )
     )
     , due AS (
       SELECT * FROM eligible WHERE status <> 'no_answer' OR
         (last_called_at AT TIME ZONE 'Africa/Cairo')::date < ($4::timestamptz AT TIME ZONE 'Africa/Cairo')::date
     ), next AS (
       SELECT id, sheet_id FROM due ORDER BY CASE status WHEN 'call_back' THEN 0 WHEN 'no_answer' THEN 1 ELSE 2 END,
           callback_at NULLS LAST, row_num, id LIMIT 1
     )
     SELECT (SELECT count(*)::int FROM assigned) AS assigned,
            (SELECT count(*)::int FROM assigned WHERE last_called_at IS NOT NULL) AS worked,
            (SELECT count(*)::int FROM due) AS due,
            (SELECT count(*)::int FROM eligible WHERE status = 'no_answer' AND
              (last_called_at AT TIME ZONE 'Africa/Cairo')::date = ($4::timestamptz AT TIME ZONE 'Africa/Cairo')::date) AS "retryTomorrow",
            (SELECT count(*)::int FROM assigned WHERE slot IS NOT NULL AND status = 'unworked') AS remaining,
            (SELECT count(*)::int FROM assigned WHERE slot IS NOT NULL AND status = 'call_back' AND callback_at > $4::timestamptz) AS scheduled,
            (SELECT count(*)::int FROM assigned
              WHERE status IN ('wrong_number', 'do_not_contact', 'removed')
                 OR (status IN ('unworked', 'no_answer', 'call_back') AND slot IS NULL)
                 OR (status = 'no_answer' AND no_answer_count >= $5)) AS dropped,
            (SELECT id FROM next) AS id, (SELECT sheet_id FROM next) AS sheet_id`,
    [actor.agency_id, sheetId, actor.id, now.toISOString(), MAX_NO_ANSWER, solo]
  );
  const { id, sheet_id: nextSheetId, ...counts } = queue;
  if (countOnly) return { ...counts, row: null, nextSheetId };
  const row = id ? await getRow(pool, actor, id) : null;
  return { ...counts, row: row && (row.assigned_broker_id === actor.id || (solo && row.assigned_broker_id == null)) ? row : null };
}

async function getRow(pool, actor, rowId) {
  if (!UUID_RE.test(String(rowId || ""))) return null;
  const leadJoin = Authz.isDataEntry(actor) ? "" : `LEFT JOIN leads l ON l.id = r.converted_lead_id AND l.agency_id = r.agency_id AND ${Vis.leads("l")}`;
  const leadSel = Authz.isDataEntry(actor) ? "" : ", l.ref AS converted_lead_ref";
  const { rows } = await pool.query(
    `SELECT r.*, ${callSlotSql("r")} AS call_slot, a.name AS assignee_name, a.avatar_path AS assignee_avatar_path, a.role AS assignee_role, a.team_lead_id AS assignee_team_lead_id, uo.is_private AS converted_owner_private${leadSel}
       FROM cold_call_rows r
       LEFT JOIN brokers a ON a.id = r.assigned_broker_id AND a.agency_id = r.agency_id
       LEFT JOIN unit_owners uo ON uo.id = r.converted_owner_id AND uo.agency_id = r.agency_id
       ${leadJoin}
      WHERE r.id = $1 AND r.agency_id = $2`,
    [rowId, actor.agency_id]
  );
  const row = rows[0];
  if (!row) return null;
  const sheet = (await pool.query("SELECT * FROM cold_call_sheets WHERE id = $1 AND agency_id = $2", [row.sheet_id, actor.agency_id])).rows[0];
  if (!sheet) return null;
  const manageEnabled = Authz.isDataEntry(actor) ? await ColdCallScope.dataEntryManageOn(pool, actor.agency_id) : false;
  sheet._manageEnabled = manageEnabled;
  if (!Authz.canWorkColdCallRow(actor, row) && !Authz.canManageColdCallSheet(actor, sheet, manageEnabled)) return null;
  const [crossMap, ownerMap] = await Promise.all([
    crossSheetContext(pool, actor.agency_id, sheet.id, [row.phone_e164, row.phone2_e164]),
    ownerMatchContext(pool, actor.agency_id, actor, [row.phone_e164, row.phone2_e164])
  ]);
  return sanitizeRowForViewer(actor, row, sheet, crossMap, ownerMap);
}

async function assignRow(pool, actor, rowId, assigneeId, expectedVersion, { now = new Date() } = {}) {
  const t0 = Date.now();
  if (!UUID_RE.test(String(rowId || ""))) return { error: "not_found" };
  if (expectedVersion == null || expectedVersion === "" || !Number.isFinite(Number(expectedVersion))) return { error: "version_required" };
  const targetId = assigneeId || null;
  let targetBroker = null;
  if (targetId) {
    if (!UUID_RE.test(targetId)) return { error: "assignee" };
    targetBroker = (await pool.query("SELECT id, agency_id, name, role, is_active, preferred_lang, phone_number, phone_normalized, notify_prefs, team_lead_id FROM brokers WHERE id = $1 AND agency_id = $2 AND is_active", [targetId, actor.agency_id])).rows[0];
    if (!targetBroker) return { error: "assignee" };
  }
  const manageEnabled = Authz.isDataEntry(actor) ? await ColdCallScope.dataEntryManageOn(pool, actor.agency_id) : false;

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
    const sheet = (await client.query("SELECT * FROM cold_call_sheets WHERE id = $1 AND agency_id = $2", [found.sheet_id, actor.agency_id])).rows[0];
    if (!Authz.canAssignColdCallRow(actor, found, sheet, manageEnabled)) return { error: "forbidden" };
    if (Authz.isTeamLead(actor) && !Authz.isManager(actor) && targetId) {
      if (targetId !== actor.id && targetBroker.team_lead_id !== actor.id) return { error: "forbidden" };
    }
    if (TERMINAL_STATUSES.includes(found.status)) return { error: found.status === "existing_lead" ? "cold_call_existing_lead" : "cold_call_already_converted" };
    if (Number(expectedVersion) !== found.version) return { conflict: true };
    const upd = await client.query(
      "UPDATE cold_call_rows SET assigned_broker_id = $3, version = version + 1, updated_at = $4 WHERE id = $1 AND agency_id = $2 RETURNING *",
      [rowId, actor.agency_id, targetId, now.toISOString()]
    );
    return { ok: true, row: upd.rows[0], sheet };
  });

  if (res.conflict) return { conflict: true, row: await getRow(pool, actor, rowId) };
  if (res.ok) {
    if (targetBroker && targetBroker.id !== actor.id) {
      await Notifications.notifyBroker(pool, targetBroker, {
        kind: "cold_call_assignment",
        dedupeKey: `cc_row_assign:${rowId}:${targetBroker.id}:${res.row.version}`,
        title: L(targetBroker, `📞 رقم من قوائم المكالمات اتسلملك`, `📞 Cold call row assigned to you`),
        body: L(targetBroker, `من شيت: ${res.sheet.title}`, `From sheet: ${res.sheet.title}`),
        url: `/app/cold-calls/${res.sheet.id}`,
        now
      }).catch(() => {});
    }
    logOperation(pool, { agency_id: actor.agency_id, broker_id: actor.id, operation_type: "cold_call_row_assign", total_duration_ms: Date.now() - t0, metadata: { count: 1, scope: "row" } });
    publishEvent(pool, { agencyId: actor.agency_id, topic: "cold_call", id: rowId, sheetId: res.row.sheet_id });
    return { ok: true, row: await getRow(pool, actor, rowId) };
  }
  return res;
}

/** Updates quick inline notes on any workable or converted cold call row with optimistic locking. */
async function updateRowNotes(pool, actor, rowId, { notes = null, version } = {}, { now = new Date() } = {}) {
  if (!UUID_RE.test(String(rowId || ""))) return { error: "not_found" };
  if (version == null || version === "" || !Number.isFinite(Number(version))) return { error: "version_required" };
  const cleanNotes = clean(notes, 1000);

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
    if (Number(version) !== found.version) return { conflict: true };
    const upd = await client.query(
      `UPDATE cold_call_rows
          SET notes = $3,
              version = version + 1,
              updated_at = $4
        WHERE id = $1 AND agency_id = $2 RETURNING *`,
      [rowId, actor.agency_id, cleanNotes, now.toISOString()]
    );
    return { ok: true, row: upd.rows[0] };
  });

  if (res.conflict) return { conflict: true, error: "conflict", row: await getRow(pool, actor, rowId) };
  if (res.error) return res;
  publishEvent(pool, { agencyId: actor.agency_id, topic: "cold_call", id: rowId, sheetId: res.row.sheet_id });
  return { ok: true, row: await getRow(pool, actor, rowId) };
}

module.exports = { sanitizeRowForViewer, ownerMatchContext, crossSheetContext, nextRow, getRow, assignRow, updateRowNotes };
