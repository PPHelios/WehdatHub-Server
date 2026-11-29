"use strict";

const { isManager } = require("../lib/authz");
const { withTransaction, logOperation } = require("../lib/db");
const Audit = require("./audit");

const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

async function listRuns(pool, actor, sheetId) {
  if (!isManager(actor)) return { error: "forbidden" };
  if (!UUID.test(sheetId)) return { error: "not_found" };
  const { rows } = await pool.query(
    `WITH sheet_runs AS (
       SELECT r.*, c.name AS campaign_name
         FROM cold_call_runs r
         JOIN cold_call_campaigns c ON c.agency_id = r.agency_id AND c.id = r.campaign_id
        WHERE r.agency_id = $1 AND r.sheet_id = $2
        ORDER BY r.started_at DESC, r.id DESC LIMIT 50
     )
     SELECT r.*, COALESCE(t.outcomes, '[]'::jsonb) AS outcomes
       FROM sheet_runs r
       LEFT JOIN LATERAL (
         SELECT jsonb_agg(to_jsonb(x) ORDER BY x.kind, x.caller_name, x.caller_id) AS outcomes
           FROM (
             SELECT e.kind, b.id AS caller_id, b.name AS caller_name, count(*)::int AS count
               FROM cold_call_run_events e
               LEFT JOIN brokers b ON b.agency_id = e.agency_id AND b.id = e.broker_id
              WHERE e.agency_id = r.agency_id AND e.run_id = r.id
              GROUP BY e.kind, b.id, b.name
           ) x
       ) t ON true
      ORDER BY r.started_at DESC, r.id DESC`,
    [actor.agency_id, sheetId]
  );
  return { runs: rows };
}

async function startRun(pool, actor, sheetId, campaignName) {
  if (!isManager(actor)) return { error: "forbidden" };
  if (!UUID.test(sheetId)) return { error: "not_found" };
  const name = typeof campaignName === "string" ? campaignName.trim().replace(/\s+/g, " ") : "";
  if (!name || [...name].length > 120) return { error: "cold_call_campaign_name" };
  const result = await withTransaction(pool, async (db) => {
    const { rows: [sheet] } = await db.query(
      "SELECT status FROM cold_call_sheets WHERE agency_id = $1 AND id = $2 FOR UPDATE",
      [actor.agency_id, sheetId]
    );
    if (!sheet) return { error: "not_found" };
    if (sheet.status !== "active") return { error: "cold_call_sheet_archived" };
    const { rows: [open] } = await db.query(
      "SELECT id FROM cold_call_runs WHERE agency_id = $1 AND sheet_id = $2 AND closed_at IS NULL",
      [actor.agency_id, sheetId]
    );
    if (open) return { error: "cold_call_run_open", runId: open.id };
    const { rows: [campaign] } = await db.query(
      `INSERT INTO cold_call_campaigns AS c (agency_id, name) VALUES ($1, $2)
       ON CONFLICT (agency_id, lower(name)) DO UPDATE SET name = c.name
       RETURNING id, name`,
      [actor.agency_id, name]
    );
    const eligible = await require("./coldCallResults").eligibleCount(db, actor.agency_id, sheetId);
    const { rows: [run] } = await db.query(
      `INSERT INTO cold_call_runs (agency_id, sheet_id, campaign_id, started_by, eligible_rows)
       VALUES ($1, $2, $3, $4, $5) RETURNING *`,
      [actor.agency_id, sheetId, campaign.id, actor.id, eligible]
    );
    // No-answer retries count per run.
    await db.query(
      "UPDATE cold_call_rows SET no_answer_count = 0 WHERE agency_id = $1 AND sheet_id = $2 AND no_answer_count > 0",
      [actor.agency_id, sheetId]
    );
    await Audit.recordStrict(db, {
      agencyId: actor.agency_id, brokerId: actor.id, action: "cold_call_run_started",
      targetType: "cold_call_run", targetId: run.id, payload: { sheetId }
    });
    return { run: { ...run, campaign_name: campaign.name } };
  });
  if (result.run) logOperation(pool, {
    agency_id: actor.agency_id, broker_id: actor.id, operation_type: "cold_call_run_started",
    metadata: { sheetId, runId: result.run.id }
  });
  return result;
}

async function closeRun(pool, actor, sheetId, runId) {
  if (!isManager(actor)) return { error: "forbidden" };
  if (!UUID.test(sheetId) || !UUID.test(runId)) return { error: "not_found" };
  const args = [actor.agency_id, sheetId, runId];
  const closed = await withTransaction(pool, async (db) => {
    const { rows: [run] } = await db.query(
      `UPDATE cold_call_runs SET closed_at = now()
        WHERE agency_id = $1 AND sheet_id = $2 AND id = $3 AND closed_at IS NULL RETURNING *`,
      args
    );
    if (!run) return run;
    // Results at close stay as they were; outcomes logged later are reported as late.
    const atClose = await require("./coldCallResults").snapshot(db, actor.agency_id, runId);
    await db.query("UPDATE cold_call_runs SET results_at_close = $2 WHERE id = $1", [runId, atClose]);
    await Audit.recordStrict(db, {
      agencyId: actor.agency_id, brokerId: actor.id, action: "cold_call_run_closed",
      targetType: "cold_call_run", targetId: runId, payload: { sheetId }
    });
    return run;
  });
  if (closed) {
    logOperation(pool, {
      agency_id: actor.agency_id, broker_id: actor.id, operation_type: "cold_call_run_closed",
      metadata: { sheetId, runId }
    });
    return { run: closed };
  }
  const { rows: [run] } = await pool.query(
    "SELECT * FROM cold_call_runs WHERE agency_id = $1 AND sheet_id = $2 AND id = $3",
    args
  );
  return run ? { run } : { error: "not_found" };
}

/** Records an outcome on the sheet's open run, or on `runId` (a callback's original run, even if closed). */
async function recordEvent(db, actor, row, kind, now, phoneSlot = null, runId = null) {
  await db.query(
    `INSERT INTO cold_call_run_events (agency_id, run_id, row_id, broker_id, kind, occurred_at, phone_slot)
     SELECT agency_id, id, $3, $4, $5, $6, $7
       FROM cold_call_runs
      WHERE agency_id = $1 AND sheet_id = $2 AND (CASE WHEN $8::uuid IS NULL THEN closed_at IS NULL ELSE id = $8::uuid END)
      FOR SHARE`,
    [actor.agency_id, row.sheet_id, row.id, actor.id, kind, now.toISOString(), phoneSlot, runId]
  );
}

module.exports = { listRuns, startRun, closeRun, recordEvent };
