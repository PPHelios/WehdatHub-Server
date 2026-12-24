// services/imports/undo.js — part of services/imports.js (moved unchanged; use services/imports.js from outside).
"use strict";

const { normalizeCode } = require("../../domain/searchQuery");
const Vis = require("../../lib/visibility");
const { logOperation } = require("../../lib/db");
const { applyJobs, APPLY_STALE_MS } = require("./shared");
const { loadImport, patchOne } = require("./store");

/* Undo: only the agency's last applied Excel import. Units it added are deleted like any unit (10 days in Recently deleted, then gone; they stop counting against the plan at once); units it changed get the
   values they had before. A unit edited since the import is skipped and listed, never overwritten. */

const UNDO_LAST = 10; // the agency's last applied Excel imports, within UNDO_DAYS, stay undoable

const UNDO_DAYS = 30;
const SKIP_CHANGED = "changed"; // the unit was edited by hand or changed by a later import (the page says it in words)

/** Ids of the agency's last applied Excel imports that can still be undone (an Apply cut short counts when it wrote something). */
async function undoableIds(pool, agencyId) {
  const { rows } = await pool.query(
    `SELECT id FROM web_imports WHERE agency_id = $1 AND kind = 'excel' AND result IS NOT NULL
       AND applied_at > now() - interval '${UNDO_DAYS} days'
       AND (status = 'applied' OR (status IN ('ready', 'applying')
            AND jsonb_array_length(coalesce(result#>'{undo,made}', '[]'::jsonb)) + jsonb_array_length(coalesce(result#>'{undo,changed}', '[]'::jsonb)) > 0))
     ORDER BY applied_at DESC LIMIT ${UNDO_LAST}`,
    [agencyId]
  );
  return rows.map((r) => r.id);
}

/** What undoing this import would do, without changing anything. A changed unit is put back only when its version is the one the import left and every column it wrote still holds the value it wrote. */
async function undoPreview(pool, agencyId, imp) {
  const log = imp.result?.undo || { made: [], changed: [] };
  const archive = [];
  const restore = [];
  const skipped = [];
  for (const m of log.made) {
    const { rows } = await pool.query("SELECT version, status FROM listings WHERE " + Vis.units("listings") + " AND id = $1 AND agency_id = $2", [m.id, agencyId]);
    if (rows[0] && Number(rows[0].version) === Number(m.version) && rows[0].status !== "deleted") archive.push(m);
    else skipped.push({ code: m.code, reason: SKIP_CHANGED });
  }
  for (const c of log.changed) {
    const { rows } = await pool.query("SELECT * FROM listings WHERE " + Vis.units("listings") + " AND code_norm = $1 AND agency_id = $2", [normalizeCode(c.code), agencyId]);
    // Imports written before "after" was kept have no after: the version alone decides for them.
    const intact = !c.after || Object.entries(c.after).every(([k, v]) => JSON.stringify(rows[0]?.[k] ?? null) === JSON.stringify(v ?? null));
    if (rows[0] && Number(rows[0].version) === Number(c.version) && intact) restore.push(c);
    else skipped.push({ code: c.code, reason: SKIP_CHANGED });
  }
  const passed = new Set([...archive, ...restore].map((x) => x.code));
  return { archive, restore, skipped, passed };
}

/** Whether this broker may undo this import now: one of the agency's last applied Excel imports, not yet undone. A plan still open for more rows, or one whose Apply was cut short, can be undone for what it wrote. */
async function canUndo(pool, broker, imp) {
  if (!imp || imp.kind !== "excel" || !["applied", "ready", "applying"].includes(imp.status)) return false;
  if (imp.status === "applying" && (applyJobs.has(imp.id) || Date.now() - Date.parse(imp.result?.heartbeat || 0) < APPLY_STALE_MS)) return false;
  if (!imp.result?.undo || imp.result.undone) return false;
  return (await undoableIds(pool, broker.agency_id)).includes(imp.id);
}

/** Undoes the last applied Excel import. Claims it first, so a double press does nothing the second time. */
async function undoExcel(pool, broker, id) {
  const imp = await loadImport(pool, broker, id);
  if (!(await canUndo(pool, broker, imp))) return null;
  const { rows: claimed } = await pool.query(
    "UPDATE web_imports SET status = 'applied', result = jsonb_set(result, '{undone}', $3::jsonb) WHERE id = $1 AND agency_id = $2 AND status IN ('applied', 'ready', 'applying') AND NOT (result ? 'undone') RETURNING id",
    [id, broker.agency_id, JSON.stringify({ at: new Date().toISOString(), by: broker.id })]
  );
  if (!claimed[0]) return null;
  const plan = await undoPreview(pool, broker.agency_id, imp);
  const out = { archived: [], restored: [], skipped: [...plan.skipped] };
  for (const m of plan.archive) {
    const { rowCount } = await pool.query(
      "UPDATE listings SET status_before_delete = status, status = 'deleted', deleted_at = now(), deleted_by = $4, version = version + 1, updated_at = now() WHERE id = $1 AND agency_id = $2 AND version = $3",
      [m.id, broker.agency_id, m.version, broker.id]
    );
    if (rowCount) out.archived.push(m.code);
    else out.skipped.push({ code: m.code, reason: SKIP_CHANGED });
  }
  for (const c of plan.restore) {
    const res = await patchOne(pool, broker, c.code, c.before, c.version);
    if (res.outcome === "updated") out.restored.push(c.code);
    else out.skipped.push({ code: c.code, reason: SKIP_CHANGED });
  }
  // Photos the import added are taken off again; photos it removed from a merged unit are put back. Only for units that passed the check above.
  for (const ph of imp.result?.undo?.photos || []) {
    if (!plan.passed.has(ph.code)) continue;
    try {
      if (ph.added?.length) await pool.query("DELETE FROM listing_images WHERE listing_id = $1 AND agency_id = $2 AND url = ANY($3::text[])", [ph.id, broker.agency_id, ph.added]);
      for (const d of ph.dropped || []) {
        await pool.query("INSERT INTO listing_images (listing_id, agency_id, position, url, role, phash) VALUES ($1, $2, $3, $4, $5, $6::bit(64))", [ph.id, broker.agency_id, d.position, d.url, d.role || null, d.phash || null]);
      }
    } catch (err) {
      out.skipped.push({ code: ph.code, reason: "photos" });
    }
  }
  await pool.query("UPDATE web_imports SET result = jsonb_set(result, '{undone}', $2::jsonb) WHERE id = $1", [id, JSON.stringify({ at: new Date().toISOString(), by: broker.id, archived: out.archived, restored: out.restored, skipped: out.skipped })]);
  await logOperation(pool, { agency_id: broker.agency_id, broker_id: broker.id, operation_type: "excel_import_undo", metadata: { import_id: id, archived: out.archived.length, restored: out.restored.length, skipped: out.skipped.length } }).catch(() => {});
  return out;
}

module.exports = { undoPreview, canUndo, undoExcel };
