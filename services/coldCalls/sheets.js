// services/coldCalls/sheets.js — part of services/coldCalls.js (moved unchanged; use services/coldCalls.js from outside).
"use strict";

const ColdCallImport = require("../../domain/coldCallImport");
const LeadImport = require("../../domain/leadImport");
const Phone = require("../../domain/phone");
const Authz = require("../../lib/authz");
const Notifications = require("../../lib/notifications");
const { withTransaction, logOperation } = require("../../lib/db");
const Vis = require("../../lib/visibility");
const Leads = require("../leads");
const ColdCallScope = require("../coldCallScope");
const { publishEvent, clean, UUID_RE, L, callSlotSql } = require("./shared");
const { crossSheetContext, ownerMatchContext, sanitizeRowForViewer } = require("./rows");

const SHEET_KINDS = ["leads", "owners", "mixed"];
const STATUSES = ["unworked", "no_answer", "call_back", "not_interested", "wrong_number", "existing_lead", "converted", "need_unit", "unit_collected", "do_not_contact", "removed"];

/** Tells open pages and apps that a sheet changed. */
const publishSheet = (pool, agencyId, sheetId) => publishEvent(pool, { agencyId, topic: "cold_call", id: sheetId, sheetId });

async function canManageImport(pool, actor) {
  if (Authz.isManager(actor)) return true;
  if (Authz.isDataEntry(actor)) return (await ColdCallScope.permissions(pool, actor.agency_id)).upload;
  return false;
}

async function activeBrokers(db, agencyId) {
  const { rows } = await db.query(
    "SELECT id, name, role, phone_number, phone_normalized, away_until, team_lead_id FROM brokers WHERE agency_id = $1 AND is_active ORDER BY name, id",
    [agencyId]
  );
  return rows;
}

/**
 * Plans a Cold Call sheet import without writing rows.
 * Checks PDPL erasures, in-file duplicates, existing CRM leads (skipped by default), and cross-sheet active duplicates (imported & highlighted by default).
 */
async function planSheet(
  pool,
  actor,
  table,
  { title = "Cold Call Sheet", sourceLabel = "Cold Call", sheetKind = "leads", defaultAssigneeId = null, skipExistingLeads = true, skipCrossSheetDupes = false } = {}
) {
  const t0 = Date.now();
  if (!(await canManageImport(pool, actor))) return { error: "forbidden" };

  const cleanTitle = clean(title, 120) || "Cold Call Sheet";
  const cleanSource = clean(sourceLabel, 60) || "Cold Call";
  const cleanKind = SHEET_KINDS.includes(sheetKind) ? sheetKind : "leads";
  const canAssign = Authz.isManager(actor) || (await ColdCallScope.permissions(pool, actor.agency_id)).assign;
  const brokers = canAssign ? await activeBrokers(pool, actor.agency_id) : [];
  const validAssignee = (id) => (id && UUID_RE.test(id) && brokers.some((b) => b.id === id) ? id : null);
  const sheetDefaultAssigneeId = validAssignee(defaultAssigneeId);

  const parsed = (table?.rows || []).map((r) => ({ row: r.rowNumber, ...ColdCallImport.rowToColdCall(r.cells) }));
  const allPhones = [...new Set(parsed.flatMap((p) => p.phones))];
  const normPhones = [...new Set(allPhones.map(Phone.normalizePhone).filter(Boolean))];

  const [dncRes, erasedRes, crmRes, sheetDupRes, ownerRes] = await Promise.all([
    allPhones.length
      ? pool.query("SELECT phone_e164 FROM cold_call_do_not_contact WHERE agency_id = $1 AND phone_e164 = ANY($2::text[])", [actor.agency_id, allPhones])
      : { rows: [] },
    allPhones.length
      ? pool.query("SELECT phone_hash FROM lead_erasures WHERE agency_id = $1 AND phone_hash = ANY($2::text[])", [
          actor.agency_id,
          allPhones.map((p) => Leads.phoneHash(p))
        ])
      : { rows: [] },
    allPhones.length
      ? pool.query("SELECT phones FROM leads WHERE " + Vis.leads("leads") + " AND agency_id = $1 AND phones && $2::text[]", [
          actor.agency_id,
          allPhones
        ])
      : { rows: [] },
    allPhones.length
      ? pool.query(
          `SELECT r.phone_e164, s.title, r.status, r.updated_at
             FROM cold_call_rows r
             JOIN cold_call_sheets s ON s.id = r.sheet_id AND s.agency_id = r.agency_id
            WHERE r.agency_id = $1 AND s.status = 'active' AND r.phone_e164 = ANY($2::text[])
            ORDER BY r.updated_at DESC`,
          [actor.agency_id, allPhones]
        )
      : { rows: [] },
    normPhones.length
      ? pool.query(
          "SELECT id, name, code, phones, is_private FROM unit_owners WHERE agency_id = $1 AND phones && $2::text[]",
          [actor.agency_id, normPhones]
        )
      : { rows: [] }
  ]);

  const erasedHashes = new Set(erasedRes.rows.map((r) => r.phone_hash));
  const dncPhones = new Set(dncRes.rows.map((r) => r.phone_e164));
  const crmPhones = new Set(crmRes.rows.flatMap((r) => r.phones || []));
  const crossByPhone = new Map();
  for (const r of sheetDupRes.rows) {
    if (!crossByPhone.has(r.phone_e164)) crossByPhone.set(r.phone_e164, { count: 0, lastStatus: r.status, sheets: [] });
    const entry = crossByPhone.get(r.phone_e164);
    entry.count += 1;
    if (!entry.sheets.includes(r.title)) entry.sheets.push(r.title);
  }
  const ownerByNormPhone = new Map();
  for (const o of ownerRes.rows) {
    const match = o.is_private && !Authz.isAgencyOwner(actor)
      ? { exists: true, isVip: true }
      : { exists: true, isVip: Boolean(o.is_private), ownerId: o.id, code: o.code, name: o.name };
    for (const ph of o.phones || []) {
      if (!ownerByNormPhone.has(ph)) ownerByNormPhone.set(ph, match);
    }
  }

  const seen = new Map();
  const items = [];
  const counts = { ready: 0, existing_lead: 0, existing_lead_flagged: 0, existing_owners: 0, cross_sheet_dupes: 0, cross_sheet_skipped: 0, erased_before: 0, do_not_contact: 0, repeated: 0, invalid: 0, no_phone: 0, with_unit_details: 0 };

  for (const p of parsed) {
    // A row with no phone cell at all is skipped (counted), not an error: only a phone that is there and unreadable is invalid.
    if (p.errors.length === 1 && p.errors[0] === "phone_required") {
      counts.no_phone++;
      continue;
    }
    if (p.errors.length) {
      counts.invalid++;
      items.push({ row: p.row, kind: "invalid", name: p.name, phones: p.phones, reasons: p.errors });
      continue;
    }
    const first = p.phones.map((ph) => seen.get(ph)).find(Boolean);
    if (first) {
      counts.repeated++;
      items.push({ row: p.row, kind: "repeated", name: p.name, phones: p.phones, first });
      continue;
    }
    p.phones.forEach((ph) => seen.set(ph, p.row));

    if (p.phones.some((ph) => dncPhones.has(ph))) {
      counts.do_not_contact++;
      items.push({ row: p.row, kind: "do_not_contact", name: p.name, phones: p.phones });
      continue;
    }

    if (p.phones.some((ph) => erasedHashes.has(Leads.phoneHash(ph)))) {
      counts.erased_before++;
      items.push({ row: p.row, kind: "erased_before", name: p.name, phones: p.phones });
      continue;
    }

    const inCrm = p.phones.some((ph) => crmPhones.has(ph));
    if (inCrm) {
      if (skipExistingLeads) {
        counts.existing_lead++;
        items.push({ row: p.row, kind: "existing_lead", skipped: true, name: p.name, phones: p.phones });
        continue;
      }
    }

    const cross = crossByPhone.get(p.phone_e164) || null;
    if (cross && skipCrossSheetDupes) {
      counts.cross_sheet_skipped++;
      items.push({ row: p.row, kind: "cross_sheet_skipped", name: p.name, phones: p.phones, crossSheetCount: cross.count });
      continue;
    }

    let assigneeId = sheetDefaultAssigneeId;
    if (p.assigned) {
      const matched = LeadImport.matchBroker(p.assigned, brokers);
      if (matched) assigneeId = matched.id;
    }

    const ownerMatch = p.phones.map((ph) => ownerByNormPhone.get(Phone.normalizePhone(ph))).find(Boolean) || null;
    if (ownerMatch) counts.existing_owners++;

    const status = inCrm ? "existing_lead" : "unworked";
    if (inCrm) counts.existing_lead_flagged++;
    else counts.ready++;
    if (p.unitFields) counts.with_unit_details++;
    if (cross) counts.cross_sheet_dupes++;

    items.push({
      row: p.row,
      kind: inCrm ? "existing_lead_flagged" : "ready",
      status,
      name: p.name,
      phone_e164: p.phone_e164,
      phone2_e164: p.phone2_e164,
      phones: p.phones,
      areaOrCompound: p.areaOrCompound,
      notes: p.notes,
      unitFields: p.unitFields,
      assigned_broker_id: assigneeId,
      crossSheetCount: cross ? cross.count : 0,
      crossSheetLastStatus: cross ? cross.lastStatus : null,
      ownerMatch
    });
  }

  logOperation(pool, {
    agency_id: actor.agency_id,
    broker_id: actor.id,
    operation_type: "cold_call_import_preview",
    total_duration_ms: Date.now() - t0,
    metadata: { total_rows: parsed.length, counts }
  });

  return {
    title: cleanTitle,
    sourceLabel: cleanSource,
    sheetKind: cleanKind,
    defaultAssigneeId: sheetDefaultAssigneeId,
    skipExistingLeads: Boolean(skipExistingLeads),
    skipCrossSheetDupes: Boolean(skipCrossSheetDupes),
    items,
    counts,
    ...(Array.isArray(table?.tabs) ? { tabs: table.tabs } : {})
  };
}

/** Persists a Cold Call sheet and its rows inside a transaction, then notifies assigned callers. */
async function createSheet(pool, actor, plan, { now = new Date(), importId = null, unassigned = false, acceptChanges = false } = {}) {
  const t0 = Date.now();
  if (!(await canManageImport(pool, actor))) return { error: "forbidden" };
  if (importId && !UUID_RE.test(importId)) return { error: "not_found" };

  const tDb = Date.now();
  const saved = await withTransaction(pool, async (client) => {
    if (importId) {
      const { rows: [preview] } = await client.query(
        `SELECT status, payload FROM web_imports
          WHERE id = $1 AND agency_id = $2 AND broker_id = $3 AND kind = 'cold_calls' AND expires_at > NOW()
          FOR UPDATE`,
        [importId, actor.agency_id, actor.id]
      );
      if (!preview) return { error: "not_found" };
      if (preview.status === "applied" && preview.payload?.sheetId) {
        const { rows: [sheet] } = await client.query(
          "SELECT * FROM cold_call_sheets WHERE agency_id = $1 AND id = $2", [actor.agency_id, preview.payload.sheetId]
        );
        return sheet ? { sheet, repeated: true } : { error: "not_found" };
      }
      if (preview.status !== "ready") return { error: "conflict" };
      plan = preview.payload;
      if (unassigned) plan = { ...plan, defaultAssigneeId: null, items: (plan.items || []).map((item) => ({ ...item, assigned_broker_id: null })) };
    }
    let toInsert = (plan?.items || []).filter((item) => item.kind === "ready" || item.kind === "existing_lead_flagged");
    const itemPhones = (item) => [item.phone_e164, item.phone2_e164].filter(Boolean);
    const { rows: blocked } = await client.query(
      "SELECT phone_e164 FROM cold_call_do_not_contact WHERE agency_id = $1 AND phone_e164 = ANY($2::text[])",
      [actor.agency_id, toInsert.flatMap(itemPhones)]
    );
    if (blocked.length) {
      const blockedSet = new Set(blocked.map((r) => r.phone_e164));
      const kept = toInsert.filter((item) => !itemPhones(item).some((ph) => blockedSet.has(ph)));
      // The reviewed totals changed since the preview: the caller confirms the smaller import first.
      if (!acceptChanges) return { error: "cold_call_import_changed", excluded: toInsert.length - kept.length };
      toInsert = kept;
    }
    if (!toInsert.length) return { error: "cold_call_no_phones" };
    if (importId) {
      const hashes = [...new Set(toInsert.flatMap((item) => [item.phone_e164, item.phone2_e164]).filter(Boolean).map((phone) => Leads.phoneHash(phone)))];
      const { rows: erased } = await client.query(
        "SELECT 1 FROM lead_erasures WHERE agency_id = $1 AND phone_hash = ANY($2::text[]) LIMIT 1",
        [actor.agency_id, hashes]
      );
      if (erased.length) return { error: "erased_before" };
    }
    const cleanKind = SHEET_KINDS.includes(plan?.sheetKind) ? plan.sheetKind : "leads";
    if (Authz.isDataEntry(actor)) {
      const grants = await ColdCallScope.permissions(client, actor.agency_id, { lock: true });
      if (!grants.upload || (!grants.assign && (plan.defaultAssigneeId || toInsert.some((item) => item.assigned_broker_id)))) {
        return { error: "forbidden" };
      }
    }
    const assignees = [...new Set([plan.defaultAssigneeId, ...toInsert.map((item) => item.assigned_broker_id)].filter(Boolean))];
    if (assignees.length) {
      const { rows: active } = await client.query(
        "SELECT id FROM brokers WHERE agency_id = $1 AND is_active AND id = ANY($2::uuid[]) FOR SHARE",
        [actor.agency_id, assignees]
      );
      if (active.length !== assignees.length) return { error: "assignee" };
    }
    const sRes = await client.query(
      `INSERT INTO cold_call_sheets (agency_id, title, source_label, sheet_kind, created_by_broker_id, default_assignee_id, total_rows, created_at, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $8) RETURNING *`,
      [actor.agency_id, plan.title, plan.sourceLabel || "Cold Call", cleanKind, actor.id, plan.defaultAssigneeId || null, toInsert.length, now.toISOString()]
    );
    const createdSheet = sRes.rows[0];
    const byAssignee = new Map();

    // One statement for the whole sheet (up to 5,000 rows) instead of one per row.
    const col = (f) => toInsert.map(f);
    await client.query(
      `INSERT INTO cold_call_rows
        (agency_id, sheet_id, row_num, name, phone_e164, phone2_e164, area_or_compound, notes, unit_fields, assigned_broker_id, status, created_at, updated_at)
       SELECT $1, $2, t.ord, t.name, t.phone, t.phone2, t.area, t.notes, t.unit::jsonb, t.assignee, t.status, $3, $3
         FROM unnest($4::text[], $5::text[], $6::text[], $7::text[], $8::text[], $9::text[], $10::uuid[], $11::text[]) WITH ORDINALITY
              AS t(name, phone, phone2, area, notes, unit, assignee, status, ord)`,
      [
        actor.agency_id, createdSheet.id, now.toISOString(),
        col((it) => it.name || null), col((it) => it.phone_e164), col((it) => it.phone2_e164 || null),
        col((it) => it.areaOrCompound || null), col((it) => it.notes || null),
        col((it) => (it.unitFields ? JSON.stringify(it.unitFields) : null)),
        col((it) => it.assigned_broker_id || null), col((it) => it.status || "unworked")
      ]
    );
    for (const it of toInsert) {
      if (it.assigned_broker_id) byAssignee.set(it.assigned_broker_id, (byAssignee.get(it.assigned_broker_id) || 0) + 1);
    }
    if (importId) await client.query(
      `UPDATE web_imports SET status = 'applied', applied_at = NOW(),
              payload = jsonb_build_object('title', $2::text, 'sheetId', $3::uuid, 'counts', payload->'counts')
        WHERE id = $1`,
      [importId, createdSheet.title, createdSheet.id]
    );
    return { sheet: createdSheet, countsByAssignee: byAssignee, inserted: toInsert.length };
  });
  const dbMs = Date.now() - tDb;

  if (saved.error || saved.repeated) return saved;
  const { sheet, countsByAssignee } = saved;
  for (const [assigneeId, n] of countsByAssignee) {
    if (assigneeId === actor.id) continue;
    const b = (await pool.query("SELECT id, agency_id, name, role, is_active, preferred_lang, phone_number, phone_normalized, notify_prefs FROM brokers WHERE id = $1 AND agency_id = $2", [assigneeId, actor.agency_id])).rows[0];
    if (b && b.is_active) {
      await Notifications.notifyBroker(pool, b, {
        kind: "cold_call_assignment",
        dedupeKey: `cc_assign:${sheet.id}:${b.id}`,
        title: L(b, `📞 شيت جديد من قوائم المكالمات: ${sheet.title}`, `📞 Cold call sheet assigned: ${sheet.title}`),
        body: L(b, `اتسلملك ${n} رقم للاتصال.`, `${n} numbers assigned to you to call.`),
        url: `/app/cold-calls/${sheet.id}`,
        now
      }).catch(() => {});
    }
  }

  logOperation(pool, {
    agency_id: actor.agency_id,
    broker_id: actor.id,
    operation_type: "cold_call_import_apply",
    total_duration_ms: Date.now() - t0,
    db_ms: dbMs,
    metadata: { inserted: saved.inserted, skipped_existing_lead: plan.counts?.existing_lead || 0, cross_sheet_dupes: plan.counts?.cross_sheet_dupes || 0 }
  });
  publishEvent(pool, { agencyId: actor.agency_id, topic: "cold_call", id: sheet.id, sheetId: sheet.id });
  return { sheet, counts: plan.counts };
}

/** Lists sheets visible to the actor based on role + data_entry_cold_call_manage. */
async function listSheets(pool, actor, { status = "active", limit = 30, offset = 0 } = {}) {
  const manageEnabled = Authz.isDataEntry(actor) ? await ColdCallScope.dataEntryManageOn(pool, actor.agency_id) : false;
  const statusList = status === "all" ? ["active", "archived"] : [status === "archived" ? "archived" : "active"];
  const args = [actor.agency_id, statusList];
  let scopeSql = "";
  if (Authz.isManager(actor)) {
    scopeSql = "";
  } else if (Authz.isDataEntry(actor)) {
    args.push(actor.id);
    const pIdx = `$${args.length}`;
    scopeSql = `AND (s.created_by_broker_id = ${pIdx} OR EXISTS (SELECT 1 FROM cold_call_rows r WHERE r.sheet_id = s.id AND r.agency_id = s.agency_id AND r.assigned_broker_id = ${pIdx}))`;
  } else if (Authz.isTeamLead(actor)) {
    args.push(actor.id);
    const pIdx = `$${args.length}`;
    scopeSql = `AND EXISTS (
      SELECT 1 FROM cold_call_rows r LEFT JOIN brokers b ON b.id = r.assigned_broker_id AND b.agency_id = r.agency_id
      WHERE r.sheet_id = s.id AND r.agency_id = s.agency_id AND (r.assigned_broker_id = ${pIdx} OR b.team_lead_id = ${pIdx})
    )`;
  } else {
    args.push(actor.id);
    const pIdx = `$${args.length}`;
    scopeSql = `AND EXISTS (SELECT 1 FROM cold_call_rows r WHERE r.sheet_id = s.id AND r.agency_id = s.agency_id AND r.assigned_broker_id = ${pIdx})`;
  }

  const rowScope = Authz.isManager(actor)
    ? "TRUE"
    : Authz.isDataEntry(actor)
      ? `(s.created_by_broker_id = $3 OR r.assigned_broker_id = $3)`
      : Authz.isTeamLead(actor)
        ? `(r.assigned_broker_id = $3 OR b.team_lead_id = $3)`
        : `r.assigned_broker_id = $3`;

  const lim = Math.min(Math.max(1, Number(limit) || 30), 100);
  const off = Math.max(0, Number(offset) || 0);
  args.push(lim, off);
  const { rows } = await pool.query(
    `SELECT s.*, c.name AS creator_name,
            (SELECT count(*)::int FROM cold_call_rows r LEFT JOIN brokers b ON b.id = r.assigned_broker_id AND b.agency_id = r.agency_id WHERE r.sheet_id = s.id AND r.agency_id = s.agency_id AND ${rowScope}) AS visible_rows,
            (SELECT count(*)::int FROM cold_call_rows r LEFT JOIN brokers b ON b.id = r.assigned_broker_id AND b.agency_id = r.agency_id WHERE r.sheet_id = s.id AND r.agency_id = s.agency_id AND ${rowScope} AND r.status = 'unworked') AS unworked_count,
            (SELECT count(*)::int FROM cold_call_rows r LEFT JOIN brokers b ON b.id = r.assigned_broker_id AND b.agency_id = r.agency_id WHERE r.sheet_id = s.id AND r.agency_id = s.agency_id AND ${rowScope} AND r.status = 'converted') AS converted_count,
            (SELECT count(*)::int FROM cold_call_rows r LEFT JOIN brokers b ON b.id = r.assigned_broker_id AND b.agency_id = r.agency_id WHERE r.sheet_id = s.id AND r.agency_id = s.agency_id AND ${rowScope} AND r.status = 'need_unit') AS need_unit_count,
            (SELECT count(*)::int FROM cold_call_rows r LEFT JOIN brokers b ON b.id = r.assigned_broker_id AND b.agency_id = r.agency_id WHERE r.sheet_id = s.id AND r.agency_id = s.agency_id AND ${rowScope} AND r.status = 'unit_collected') AS unit_collected_count
       FROM cold_call_sheets s
       LEFT JOIN brokers c ON c.id = s.created_by_broker_id AND c.agency_id = s.agency_id
      WHERE s.agency_id = $1 AND s.status = ANY($2::text[]) ${scopeSql}
      ORDER BY s.created_at DESC
      LIMIT $${args.length - 1} OFFSET $${args.length}`,
    args
  );
  return { sheets: rows, manageEnabled };
}

async function getSheet(pool, actor, sheetId, { status = null, limit = 50, offset = 0 } = {}) {
  if (!UUID_RE.test(String(sheetId || ""))) return null;
  const sheetRes = await pool.query("SELECT * FROM cold_call_sheets WHERE id = $1 AND agency_id = $2", [sheetId, actor.agency_id]);
  const sheet = sheetRes.rows[0];
  if (!sheet) return null;
  const manageEnabled = Authz.isDataEntry(actor) ? await ColdCallScope.dataEntryManageOn(pool, actor.agency_id) : false;
  sheet._manageEnabled = manageEnabled;

  let whereScope = "r.agency_id = $1 AND r.sheet_id = $2";
  const args = [actor.agency_id, sheetId];
  if (Authz.isManager(actor)) {
    // all rows
  } else if (Authz.isDataEntry(actor)) {
    if (sheet.created_by_broker_id !== actor.id) {
      args.push(actor.id);
      whereScope += ` AND r.assigned_broker_id = $${args.length}`;
    }
  } else if (Authz.isTeamLead(actor)) {
    args.push(actor.id);
    whereScope += ` AND (r.assigned_broker_id = $${args.length} OR a.team_lead_id = $${args.length})`;
  } else {
    args.push(actor.id);
    whereScope += ` AND r.assigned_broker_id = $${args.length}`;
  }

  const countsRes = await pool.query(
    `SELECT r.status, count(*)::int AS n
       FROM cold_call_rows r LEFT JOIN brokers a ON a.id = r.assigned_broker_id AND a.agency_id = r.agency_id
      WHERE ${whereScope}
      GROUP BY r.status`,
    args
  );
  const counts = {};
  let totalVisible = 0;
  for (const r of countsRes.rows) {
    counts[r.status] = r.n;
    totalVisible += r.n;
  }

  if (!Authz.canViewColdCallSheet(actor, sheet, { hasAssignedRows: totalVisible > 0, manageEnabled })) return null;

  const filterArgs = [...args];
  let statusSql = "";
  if (status && STATUSES.includes(status)) {
    filterArgs.push(status);
    statusSql = ` AND r.status = $${filterArgs.length}`;
  }
  const lim = Math.min(Math.max(1, Number(limit) || 50), 200);
  const off = Math.max(0, Number(offset) || 0);
  filterArgs.push(lim, off);

  const leadJoin = Authz.isDataEntry(actor) ? "" : `LEFT JOIN leads l ON l.id = r.converted_lead_id AND l.agency_id = r.agency_id AND ${Vis.leads("l")}`;
  const leadSel = Authz.isDataEntry(actor) ? "" : ", l.ref AS converted_lead_ref";
  const { rows } = await pool.query(
    `SELECT r.*, ${callSlotSql("r")} AS call_slot, a.name AS assignee_name, a.avatar_path AS assignee_avatar_path, a.role AS assignee_role, a.team_lead_id AS assignee_team_lead_id, uo.is_private AS converted_owner_private${leadSel}
       FROM cold_call_rows r
       LEFT JOIN brokers a ON a.id = r.assigned_broker_id AND a.agency_id = r.agency_id
       LEFT JOIN unit_owners uo ON uo.id = r.converted_owner_id AND uo.agency_id = r.agency_id
       ${leadJoin}
      WHERE ${whereScope}${statusSql}
      ORDER BY r.row_num
      LIMIT $${filterArgs.length - 1} OFFSET $${filterArgs.length}`,
    filterArgs
  );

  const rowPhones = rows.flatMap((r) => [r.phone_e164, r.phone2_e164]).filter(Boolean);
  const [crossMap, ownerMap] = await Promise.all([
    crossSheetContext(pool, actor.agency_id, sheet.id, rowPhones),
    ownerMatchContext(pool, actor.agency_id, actor, rowPhones)
  ]);
  return {
    sheet: {
      id: sheet.id,
      title: sheet.title,
      source_label: sheet.source_label,
      sheet_kind: sheet.sheet_kind || "leads",
      status: sheet.status,
      total_rows: sheet.total_rows,
      version: sheet.version,
      canManage: Authz.canManageColdCallSheet(actor, sheet, manageEnabled)
    },
    rows: rows.map((r) => sanitizeRowForViewer(actor, r, sheet, crossMap, ownerMap)),
    counts,
    total: status ? counts[status] || 0 : totalVisible,
    more: off + rows.length < (status ? counts[status] || 0 : totalVisible)
  };
}

async function assignSheet(pool, actor, sheetId, assigneeId, expectedVersion = null, { now = new Date() } = {}) {
  const t0 = Date.now();
  if (!UUID_RE.test(String(sheetId || ""))) return { error: "not_found" };
  const denied = await require("../../lib/entitlements").assertAllowed(pool, actor, "assignLeads");
  if (denied && !Authz.isDataEntry(actor)) return denied;

  const manageEnabled = Authz.isDataEntry(actor) ? await ColdCallScope.dataEntryManageOn(pool, actor.agency_id) : false;
  const targetId = assigneeId || null;
  if (targetId) {
    if (!UUID_RE.test(targetId)) return { error: "assignee" };
    const b = (await pool.query("SELECT id FROM brokers WHERE id = $1 AND agency_id = $2 AND is_active", [targetId, actor.agency_id])).rows[0];
    if (!b) return { error: "assignee" };
  }

  const res = await withTransaction(pool, async (client) => {
    const s = (await client.query("SELECT * FROM cold_call_sheets WHERE id = $1 AND agency_id = $2 FOR UPDATE", [sheetId, actor.agency_id])).rows[0];
    if (!s) return { error: "not_found" };
    if (!Authz.canManageColdCallSheet(actor, s, manageEnabled)) return { error: "forbidden" };
    if (expectedVersion != null && Number(expectedVersion) !== s.version) return { conflict: true, sheet: s };
    const upd = await client.query(
      "UPDATE cold_call_sheets SET default_assignee_id = $3, version = version + 1, updated_at = $4 WHERE id = $1 AND agency_id = $2 RETURNING *",
      [sheetId, actor.agency_id, targetId, now.toISOString()]
    );
    const rUpd = await client.query(
      `UPDATE cold_call_rows SET assigned_broker_id = $3, callback_reminded_at = CASE WHEN status = 'call_back' THEN NULL ELSE callback_reminded_at END, version = version + 1, updated_at = $4
        WHERE agency_id = $1 AND sheet_id = $2 AND status NOT IN ('converted', 'existing_lead', 'need_unit', 'unit_collected')`,
      [actor.agency_id, sheetId, targetId, now.toISOString()]
    );
    return { ok: true, sheet: upd.rows[0], count: rUpd.rowCount };
  });

  if (res.ok) {
    if (targetId && targetId !== actor.id) {
      const b = (await pool.query("SELECT id, agency_id, name, role, is_active, preferred_lang, phone_number, phone_normalized, notify_prefs FROM brokers WHERE id = $1 AND agency_id = $2", [targetId, actor.agency_id])).rows[0];
      if (b) {
        await Notifications.notifyBroker(pool, b, {
          kind: "cold_call_assignment",
          dedupeKey: `cc_sheet_assign:${sheetId}:${b.id}:${res.sheet.version}`,
          title: L(b, `📞 اتسلملك شيت: ${res.sheet.title}`, `📞 Sheet assigned: ${res.sheet.title}`),
          body: L(b, `${res.count} صف جاهزين للاتصال.`, `${res.count} rows ready to call.`),
          url: `/app/cold-calls/${sheetId}`,
          now
        }).catch(() => {});
      }
    }
    logOperation(pool, { agency_id: actor.agency_id, broker_id: actor.id, operation_type: "cold_call_sheet_assign", total_duration_ms: Date.now() - t0, metadata: { count: res.count, scope: "sheet" } });
    publishEvent(pool, { agencyId: actor.agency_id, topic: "cold_call", id: sheetId, sheetId });
  }
  return res;
}

/** Archives (or restores) a finished sheet: it leaves the active list. Managers of the sheet only. */
async function setSheetArchived(pool, actor, sheetId, archived, expectedVersion = null, { now = new Date() } = {}) {
  if (!UUID_RE.test(String(sheetId || ""))) return { error: "not_found" };
  const manageEnabled = Authz.isDataEntry(actor) ? await ColdCallScope.dataEntryManageOn(pool, actor.agency_id) : false;
  const res = await withTransaction(pool, async (client) => {
    const s = (await client.query("SELECT * FROM cold_call_sheets WHERE id = $1 AND agency_id = $2 FOR UPDATE", [sheetId, actor.agency_id])).rows[0];
    if (!s) return { error: "not_found" };
    if (!Authz.canManageColdCallSheet(actor, s, manageEnabled)) return { error: "forbidden" };
    if (expectedVersion != null && Number(expectedVersion) !== s.version) return { conflict: true, sheet: s };
    const upd = await client.query(
      "UPDATE cold_call_sheets SET status = $3, version = version + 1, updated_at = $4 WHERE id = $1 AND agency_id = $2 RETURNING *",
      [sheetId, actor.agency_id, archived ? "archived" : "active", now.toISOString()]
    );
    return { ok: true, sheet: upd.rows[0] };
  });
  if (res.ok) publishEvent(pool, { agencyId: actor.agency_id, topic: "cold_call", id: sheetId, sheetId });
  return res;
}

/** Lists active brokers for sheet/row assignment dropdowns (scoped cleanly to role). */
async function assignableBrokers(pool, actor) {
  const rows = await activeBrokers(pool, actor.agency_id);
  if (Authz.isTeamLead(actor) && !Authz.isManager(actor)) {
    return rows.filter((b) => b.id === actor.id || b.team_lead_id === actor.id);
  }
  return rows;
}

/** Saves a Cold Call import preview plan in web_imports (expires automatically). */
async function savePlan(pool, actor, plan, { filename = null } = {}) {
  await pool.query("DELETE FROM web_imports WHERE agency_id = $1 AND broker_id = $2 AND kind = 'cold_calls' AND expires_at < NOW()", [actor.agency_id, actor.id]);
  return require("../imports").savePlan(pool, actor, "cold_calls", plan, { filename });
}

async function loadPlan(pool, actor, id) {
  const imp = await require("../imports").loadImport(pool, actor, id);
  return imp && imp.kind === "cold_calls" ? imp : null;
}

async function updatePlan(pool, actor, id, payload) {
  if (!UUID_RE.test(String(id || ""))) return false;
  const { rowCount } = await pool.query(
    "UPDATE web_imports SET payload = $3::jsonb WHERE id = $1 AND agency_id = $2 AND broker_id = $4 AND kind = 'cold_calls' AND status = 'ready'",
    [id, actor.agency_id, JSON.stringify(payload), actor.id]
  );
  return rowCount > 0;
}

module.exports = { SHEET_KINDS, STATUSES, publishSheet, canManageImport, planSheet, createSheet, listSheets, getSheet, assignSheet, setSheetArchived, assignableBrokers, savePlan, loadPlan, updatePlan };
