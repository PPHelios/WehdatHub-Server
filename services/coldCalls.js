// services/coldCalls.js — Cold Calling sheets, rows, cross-sheet duplicate highlighting,
// optimistic version locking (409), 1-tap outcomes, atomic Add-as-lead conversion, and non-PII observability.
"use strict";

const ColdCallImport = require("../domain/coldCallImport");
const LeadImport = require("../domain/leadImport");
const Phone = require("../domain/phone");
const Authz = require("../lib/authz");
const Segments = require("../domain/segments");
const Notifications = require("../lib/notifications");
const { withTransaction, logOperation } = require("../lib/db");
const Vis = require("../lib/visibility");
const Leads = require("./leads");
const LeadRules = require("./leadRules");
const ColdCallScope = require("./coldCallScope");
const ColdCallRuns = require("./coldCallRuns");
const UnitOwners = require("./unitOwners");
const Card = require("../domain/leadCard");

const SHEET_KINDS = ["leads", "owners", "mixed"];
const STATUSES = ["unworked", "no_answer", "call_back", "not_interested", "wrong_number", "existing_lead", "converted", "need_unit", "unit_collected"];
const WORKABLE_STATUSES = ["unworked", "no_answer", "call_back", "not_interested", "wrong_number"];
const TERMINAL_STATUSES = ["existing_lead", "converted", "need_unit", "unit_collected"];
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const clean = (v, max) => {
  const s = String(v ?? "").replace(/\s+/g, " ").trim();
  return s ? s.slice(0, max) : null;
};
const L = (b, ar, en) => (b?.preferred_lang === "en" ? en : ar);

function publishEvent(pool, evt) {
  try {
    const LiveEvents = require("../lib/liveEvents");
    if (typeof LiveEvents.publish === "function") {
      LiveEvents.publish(pool, evt).catch(() => {});
    }
  } catch {
    // lib/liveEvents is wired in Task 6
  }
}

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

  const [erasedRes, crmRes, sheetDupRes, ownerRes] = await Promise.all([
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
  const counts = { ready: 0, existing_lead: 0, existing_lead_flagged: 0, existing_owners: 0, cross_sheet_dupes: 0, cross_sheet_skipped: 0, erased_before: 0, repeated: 0, invalid: 0 };

  for (const p of parsed) {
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
async function createSheet(pool, actor, plan, { now = new Date(), importId = null, unassigned = false } = {}) {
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
    const toInsert = (plan?.items || []).filter((item) => item.kind === "ready" || item.kind === "existing_lead_flagged");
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

    for (let idx = 0; idx < toInsert.length; idx++) {
      const it = toInsert[idx];
      await client.query(
        `INSERT INTO cold_call_rows
          (agency_id, sheet_id, row_num, name, phone_e164, phone2_e164, area_or_compound, notes, assigned_broker_id, status, created_at, updated_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $11)`,
        [
          actor.agency_id,
          createdSheet.id,
          idx + 1,
          it.name || null,
          it.phone_e164,
          it.phone2_e164 || null,
          it.areaOrCompound || null,
          it.notes || null,
          it.assigned_broker_id || null,
          it.status || "unworked",
          now.toISOString()
        ]
      );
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
        title: L(b, `📞 شيت مكالمات باردة جديد: ${sheet.title}`, `📞 Cold call sheet assigned: ${sheet.title}`),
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

function sanitizeRowForViewer(actor, row, sheet, crossMap, ownerMap = null) {
  const de = Authz.isDataEntry(actor);
  const cross = crossMap.get(row.phone_e164) || null;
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
    row_num: row.row_num,
    name: row.name,
    phone_e164: row.phone_e164,
    phone2_e164: row.phone2_e164,
    area_or_compound: row.area_or_compound,
    notes: Authz.canViewColdCallNotes(actor, row, sheet) ? row.notes : null,
    assigned_broker_id: row.assigned_broker_id,
    assignee_name: row.assignee_name || null,
    status: row.status,
    callback_at: row.callback_at,
    last_called_at: row.last_called_at,
    converted_at: row.converted_at,
    converted_owner_id: row.converted_owner_id && !(row.converted_owner_private && !Authz.isAgencyOwner(actor)) ? row.converted_owner_id : null,
    collected_listing_id: row.collected_listing_id || null,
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
    `SELECT r.phone_e164, s.title, r.status, r.updated_at
       FROM cold_call_rows r
       JOIN cold_call_sheets s ON s.id = r.sheet_id AND s.agency_id = r.agency_id
      WHERE r.agency_id = $1 AND r.sheet_id <> $2 AND s.status = 'active' AND r.phone_e164 = ANY($3::text[])
      ORDER BY r.updated_at DESC`,
    [agencyId, sheetId, uniq]
  );
  const out = new Map();
  for (const r of rows) {
    if (!out.has(r.phone_e164)) out.set(r.phone_e164, { count: 0, lastStatus: r.status, sheets: [] });
    const e = out.get(r.phone_e164);
    e.count += 1;
    if (!e.sheets.includes(r.title)) e.sheets.push(r.title);
  }
  return out;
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
    `SELECT r.*, a.name AS assignee_name, a.team_lead_id AS assignee_team_lead_id, uo.is_private AS converted_owner_private${leadSel}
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
    crossSheetContext(pool, actor.agency_id, sheet.id, rows.map((r) => r.phone_e164)),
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

/** A broker's due queue also includes callbacks carried over from earlier runs. */
async function nextRow(pool, actor, sheetId, { now = new Date() } = {}) {
  if (!UUID_RE.test(String(sheetId || ""))) return { row: null, assigned: 0, worked: 0, due: 0 };
  const { rows: [queue] } = await pool.query(
    `WITH assigned AS (
       SELECT r.id, r.status, r.callback_at, r.last_called_at, r.row_num, run.id AS run_id,
              count(e.id) FILTER (WHERE e.kind = 'no_answer')::int AS misses
         FROM cold_call_rows r
         JOIN cold_call_sheets s ON s.agency_id = r.agency_id AND s.id = r.sheet_id AND s.status = 'active'
         LEFT JOIN cold_call_runs run ON run.agency_id = r.agency_id AND run.sheet_id = r.sheet_id AND run.closed_at IS NULL
         LEFT JOIN cold_call_run_events e ON e.agency_id = r.agency_id AND e.run_id = run.id AND e.row_id = r.id
        WHERE r.agency_id = $1 AND r.sheet_id = $2 AND r.assigned_broker_id = $3
        GROUP BY r.id, run.id
     ), due AS (
       SELECT * FROM assigned
        WHERE status = 'unworked'
           OR (status = 'call_back' AND callback_at <= $4::timestamptz)
           OR (status = 'no_answer' AND run_id IS NOT NULL AND misses < 3
             AND (last_called_at AT TIME ZONE 'Africa/Cairo')::date < ($4::timestamptz AT TIME ZONE 'Africa/Cairo')::date)
     )
     SELECT (SELECT count(*)::int FROM assigned) AS assigned,
            (SELECT count(*)::int FROM assigned WHERE last_called_at IS NOT NULL) AS worked,
            (SELECT count(*)::int FROM due) AS due,
            (SELECT id FROM due ORDER BY CASE status WHEN 'call_back' THEN 0 WHEN 'no_answer' THEN 1 ELSE 2 END,
              callback_at NULLS LAST, row_num, id LIMIT 1) AS id`,
    [actor.agency_id, sheetId, actor.id, now.toISOString()]
  );
  const { id, ...counts } = queue;
  const row = id ? await getRow(pool, actor, id) : null;
  return { row: row?.assigned_broker_id === actor.id ? row : null, ...counts };
}
async function getRow(pool, actor, rowId) {
  if (!UUID_RE.test(String(rowId || ""))) return null;
  const leadJoin = Authz.isDataEntry(actor) ? "" : `LEFT JOIN leads l ON l.id = r.converted_lead_id AND l.agency_id = r.agency_id AND ${Vis.leads("l")}`;
  const leadSel = Authz.isDataEntry(actor) ? "" : ", l.ref AS converted_lead_ref";
  const { rows } = await pool.query(
    `SELECT r.*, a.name AS assignee_name, a.team_lead_id AS assignee_team_lead_id, uo.is_private AS converted_owner_private${leadSel}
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
    crossSheetContext(pool, actor.agency_id, sheet.id, [row.phone_e164]),
    ownerMatchContext(pool, actor.agency_id, actor, [row.phone_e164, row.phone2_e164])
  ]);
  return sanitizeRowForViewer(actor, row, sheet, crossMap, ownerMap);
}

async function assignSheet(pool, actor, sheetId, assigneeId, expectedVersion = null, { now = new Date() } = {}) {
  const t0 = Date.now();
  if (!UUID_RE.test(String(sheetId || ""))) return { error: "not_found" };
  const denied = await require("../lib/entitlements").assertAllowed(pool, actor, "assignLeads");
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
      `UPDATE cold_call_rows SET assigned_broker_id = $3, version = version + 1, updated_at = $4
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
        title: L(targetBroker, `📞 رقم مكالمة باردة اتسلملك`, `📞 Cold call row assigned to you`),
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

async function updateRowStatus(pool, actor, rowId, { status, notes = undefined, callbackAt = undefined, version }, { now = new Date() } = {}) {
  const t0 = Date.now();
  if (!UUID_RE.test(String(rowId || ""))) return { error: "not_found" };
  if (version == null || version === "" || !Number.isFinite(Number(version))) return { error: "version_required" };
  if (!WORKABLE_STATUSES.includes(status)) return { error: "status" };

  let cbIso = null;
  if (status === "call_back") {
    const rawCb = String(callbackAt || "").trim();
    const dt = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(rawCb) ? require("../domain/leadStages").fromCairoLocal(rawCb) : (rawCb ? new Date(rawCb) : null);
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

    const nextNotes = cleanNotes !== undefined ? cleanNotes : found.notes;
    const upd = await client.query(
      `UPDATE cold_call_rows
          SET status = $3,
              notes = $4,
              callback_at = $5,
              callback_reminded_at = NULL,
              last_called_at = $6,
              last_called_by = $7,
              version = version + 1,
              updated_at = $6
        WHERE id = $1 AND agency_id = $2 RETURNING *`,
      [rowId, actor.agency_id, status, nextNotes, cbIso, now.toISOString(), actor.id]
    );
    if (status !== "unworked") await ColdCallRuns.recordEvent(client, actor, found, status, now, 1);
    return { ok: true, row: upd.rows[0] };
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
  return { ok: true, row: await getRow(pool, actor, rowId) };
}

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
  const ws = await require("../lib/workspace").stateOf(pool, actor.agency_id, { role: actor.role }).catch(() => null);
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

    const phones = [found.phone_e164, found.phone2_e164].filter(Boolean);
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
        title: L(closer, `🆕 ليد جديد من المكالمات الباردة: ${Card.displayName(lead, "ar")} · ${ref}`, `🆕 New Cold Call lead: ${Card.displayName(lead, "en")} · ${ref}`),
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
        title: L(m, `🆕 ليد جديد (مكالمات باردة) محتاج توزيع: ${ref}`, `🆕 Unassigned Cold Call lead: ${ref}`),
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

    const normPhones = [found.phone_e164, found.phone2_e164].map(Phone.normalizePhone).filter(Boolean);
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
        phone: found.phone_e164,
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
          title: L(a, `⭐ ${actor.name || "وسيط"} طابق المالك VIP ${tx.vipOwner.code || ""} في المكالمات الباردة`, `⭐ ${actor.name || "A broker"} matched VIP owner ${tx.vipOwner.code || ""} in Cold Calls`),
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

  const normPhones = [row.phone_e164, row.phone2_e164].map(Phone.normalizePhone).filter(Boolean);
  let owner = null;
  if (row.converted_owner_id) {
    owner = (await pool.query("SELECT id, name, code, phones, is_private FROM unit_owners WHERE id = $1 AND agency_id = $2", [row.converted_owner_id, actor.agency_id])).rows[0] || null;
  } else if (normPhones.length) {
    owner = (await pool.query("SELECT id, name, code, phones, is_private FROM unit_owners WHERE agency_id = $1 AND phones && $2::text[] ORDER BY created_at LIMIT 1", [actor.agency_id, normPhones])).rows[0] || null;
  }

  const isVipMasked = Boolean(owner?.is_private && !Authz.isAgencyOwner(actor));
  const ownerName = isVipMasked ? null : (owner?.name || row.name || null);
  const matchedNorm = owner ? (owner.phones || []).find((p) => normPhones.includes(p)) : null;
  const ownerPhone = matchedNorm ? `+${matchedNorm}` : row.phone_e164;
  const scrubbedNotes = includeNotes && Authz.canViewColdCallNotes(actor, row, sheet)
    ? ColdCallImport.scrubNotesForUnit(row.notes, { names: isVipMasked ? [row.name] : [owner?.name, row.name], phones: [row.phone_e164, row.phone2_e164] })
    : null;

  return {
    rowId: row.id,
    sheetId: row.sheet_id,
    ownerId: isVipMasked ? null : (owner?.id || null),
    ownerName,
    ownerPhone,
    compound: row.area_or_compound || null,
    notes: scrubbedNotes,
    isVipMasked
  };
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
  return require("./imports").savePlan(pool, actor, "cold_calls", plan, { filename });
}

async function loadPlan(pool, actor, id) {
  const imp = await require("./imports").loadImport(pool, actor, id);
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

module.exports = {
  SHEET_KINDS,
  STATUSES,
  WORKABLE_STATUSES,
  TERMINAL_STATUSES,
  canManageImport,
  assignableBrokers,
  planSheet,
  createSheet,
  savePlan,
  loadPlan,
  updatePlan,
  listSheets,
  getSheet,
  getRow,
  nextRow,
  assignSheet,
  assignRow,
  updateRowStatus,
  updateRowNotes,
  convertRowToLead,
  convertRowToOwner,
  unitPrefillForRow
};
