// services/helperActions.js — Durable reserve/capture credit ledger, short-lived response replay, and separate command confirmation state.
"use strict";

const crypto = require("crypto");
const { withTransaction } = require("../lib/db");
const Billing = require("./billing");

const DEFAULT_RESERVE_TTL_MS = 2 * 60 * 1000; // 2 minutes for in-flight interpretation/AI
const DEFAULT_REPLAY_TTL_MS = 30 * 60 * 1000; // 30 minutes for short-lived replay/preview payloads

function errWithCode(code, message) {
  return Object.assign(new Error(message), { code });
}

function hashRequest({ q = "", mode = "auto", channel = "text", previousContext = null, homeContext = null } = {}) {
  const norm = String(q || "").trim();
  return crypto.createHash("sha256").update(JSON.stringify([channel, mode, norm, previousContext, homeContext])).digest("base64url");
}

async function assertActorActive(db, actor) {
  const { rows } = await db.query(
    "SELECT id, agency_id, role, team_lead_id, is_active FROM brokers WHERE id = $1 AND agency_id = $2",
    [actor.id, actor.agency_id]
  );
  const b = rows[0];
  if (!b || !b.is_active) throw errWithCode("REPLAY_FORBIDDEN", "Actor no longer authorized for replay");
  return b;
}

function assertReplayScope(actor, scope) {
  if (scope && (actor.role !== scope.role || actor.team_lead_id !== scope.teamLeadId)) {
    throw errWithCode("REPLAY_FORBIDDEN", "Actor scope has changed");
  }
}

async function assertReplayLeads(db, actor, row) {
  const result = row.response_json;
  const refs = new Set();
  const walk = (value) => {
    if (!value || typeof value !== "object") return;
    if (typeof value.ref === "string" && /^L-\d+$/.test(value.ref)) refs.add(value.ref);
    for (const child of Object.values(value)) walk(child);
  };
  walk(result?.cards);
  walk(result?.links);
  if (row.confirm_payload?.leadId) refs.add(row.confirm_payload.leadId);
  if (result?.intent === "lead_command" || result?.intent === "lead_lookup") {
    for (const choice of result.choices || []) refs.add(choice.id);
  }
  if (!refs.size) return;
  const { getLead } = require("./leads");
  for (const ref of refs) {
    if (!await getLead(db, actor, ref)) throw errWithCode("REPLAY_FORBIDDEN", "Record is no longer visible");
  }
}

/**
 * Reserves credits for a new actionId (serialized at the agency pool) or replays a captured actionId after
 * verifying request_hash and current actor authorization.
 */
async function begin(pool, actor, { actionId, channel = "text", requestHash, correlationId = null, selection = null, prepaid = false, ttlMs = DEFAULT_RESERVE_TTL_MS, now = new Date() }) {
  if (!actionId || typeof actionId !== "string") throw errWithCode("INVALID_ACTION_ID", "actionId is required");
  const existing = await pool.query("SELECT * FROM helper_actions WHERE agency_id = $1 AND action_id = $2", [actor.agency_id, actionId]);
  if (existing.rows.length) {
    let row = existing.rows[0];
    if (row.broker_id !== actor.id || row.channel !== channel) {
      throw errWithCode("ACTION_ID_MISMATCH", "actionId already bound to a different actor");
    }
    if (row.billing_status === "reserved" && row.request_hash === "voice_pending" && requestHash !== "voice_pending") {
      const bound = await pool.query(
        "UPDATE helper_actions SET request_hash = $2 WHERE id = $1 AND request_hash = 'voice_pending' RETURNING *",
        [row.id, requestHash]
      );
      if (bound.rows.length) row = bound.rows[0];
    }
    if (row.request_hash !== requestHash) {
      throw errWithCode("ACTION_ID_MISMATCH", "actionId already bound to a different request");
    }
    if (row.billing_status === "captured") {
      assertReplayScope(await assertActorActive(pool, actor), row.preview_json?.scope);
      if (row.replay_expires_at && new Date(row.replay_expires_at) <= now) {
        throw errWithCode("ACTION_EXPIRED", "Saved action replay has expired");
      }
      await assertReplayLeads(pool, actor, row);
      if (selection != null && row.response_json?.awaitingSelection) {
        if (row.confirm_status === "cancelled") throw errWithCode("ACTION_EXPIRED", "Selection was cancelled");
        if (!row.response_json.choices?.some((choice) => choice.id === selection)) throw errWithCode("INVALID_SELECTION", "Selection is outside the saved choices");
        return { status: "awaiting_selection", row };
      }
      return { status: "replay", row, response: row.response_json };
    }
    if (row.billing_status === "reserved" && new Date(row.expires_at) > now) {
      return { status: "reserved", row };
    }
    if (row.billing_status === "released" && channel === "text" && selection == null) {
      throw errWithCode("ACTION_RELEASED", "Action reservation was released without a charge");
    }
    throw errWithCode("ACTION_EXPIRED", "Action reservation expired or released");
  }

  // prepaid: the voice note was already charged when it was written down (voiceToken).
  const credits = prepaid ? 0 : channel === "voice" ? 3 : 1;
  const expiresAt = new Date(now.getTime() + ttlMs);

  const reserve = () => Billing.reserveAgencyCredits(pool, {
    agencyId: actor.agency_id,
    brokerId: actor.id,
    credits,
    now,
    runner: async (client) => {
      const { rows } = await client.query(
        `INSERT INTO helper_actions (agency_id, broker_id, action_id, kind, request_hash, channel, credits_amount, billing_status, correlation_id, expires_at, created_at)
         VALUES ($1, $2, $3, 'helper', $4, $5, $6, 'reserved', $7, $8, $9)
         RETURNING *`,
        [actor.agency_id, actor.id, actionId, requestHash, channel, credits, correlationId, expiresAt.toISOString(), now.toISOString()]
      );
      return rows[0];
    }
  });
  let row;
  try {
    row = await reserve();
  } catch (err) {
    // A simultaneous send of the same actionId won the insert (or took the last credit): answer from its row.
    const taken = await pool.query("SELECT 1 FROM helper_actions WHERE agency_id = $1 AND action_id = $2", [actor.agency_id, actionId]);
    if (!taken.rows.length) throw err;
    return begin(pool, actor, { actionId, channel, requestHash, correlationId, selection, prepaid, ttlMs, now });
  }
  return { status: "reserved", row };
}

/**
 * Atomically saves the first usable response (and optional write preview) and captures the reserved charge.
 * Rejects capture if the reservation has already expired (e.g., late AI provider reply).
 */
async function capture(pool, actor, { actionId, responseJson, previewJson = null, confirmPayload = null, selection = null, free = false, replayTtlMs = DEFAULT_REPLAY_TTL_MS, now = new Date() }) {
  return withTransaction(pool, async (client) => {
    const { rows } = await client.query(
      "SELECT * FROM helper_actions WHERE agency_id = $1 AND action_id = $2 FOR UPDATE",
      [actor.agency_id, actionId]
    );
    const row = rows[0];
    if (!row || row.broker_id !== actor.id) return { ok: false, notFound: true };
    const continuing = row.billing_status === "captured" && row.confirm_status !== "cancelled" && row.response_json?.awaitingSelection &&
      row.response_json.choices?.some((choice) => choice.id === selection);
    if (row.billing_status === "captured" && !continuing) return { ok: true, alreadyCaptured: true, row };
    if (continuing ? new Date(row.replay_expires_at) <= now : row.billing_status !== "reserved" || new Date(row.expires_at) <= now) {
      if (row.billing_status === "reserved") {
        await client.query("UPDATE helper_actions SET billing_status = 'released' WHERE id = $1", [row.id]);
      }
      return { ok: false, expired: true, row };
    }
    const confirmStatus = confirmPayload ? "awaiting_confirm" : "none";
    const replayExpiresAt = continuing ? new Date(row.replay_expires_at) : new Date(now.getTime() + replayTtlMs);
    const currentActor = await assertActorActive(client, actor);
    assertReplayScope(currentActor, row.preview_json?.scope);
    const replayScope = { role: currentActor.role, teamLeadId: currentActor.team_lead_id };
    const updated = await client.query(
      `UPDATE helper_actions
          SET billing_status = 'captured',
              captured_at = COALESCE(captured_at, $2),
              response_json = $3::jsonb,
              preview_json = $4::jsonb,
              confirm_payload = $5::jsonb,
              confirm_status = $6,
              replay_expires_at = $7,
              -- Free: no answer and no AI. A chooser that was free costs its 1 credit once the pick gives a real answer.
              credits_amount = CASE WHEN $8 THEN 0 WHEN $9 AND channel = 'text' THEN 1 ELSE credits_amount END
        WHERE id = $1
        RETURNING *`,
      [
        row.id,
        now.toISOString(),
        JSON.stringify(responseJson || null),
        JSON.stringify({ ...previewJson, scope: replayScope }),
        confirmPayload ? JSON.stringify(confirmPayload) : null,
        confirmStatus,
        replayExpiresAt.toISOString(),
        Boolean(free),
        Boolean(continuing)
      ]
    );
    return { ok: true, row: updated.rows[0] };
  });
}

/**
 * Holds credits for a paid AI job that has no chat action (the Ask answer, a page read) before its AI call. Held credits
 * count against the pool (checked under the agency lock) until captured or released. → the row id.
 */
async function hold(pool, actor, { credits, kind, ttlMs = DEFAULT_RESERVE_TTL_MS, now = new Date() }) {
  return Billing.reserveAgencyCredits(pool, {
    agencyId: actor.agency_id,
    brokerId: actor.id,
    credits,
    now,
    runner: async (client) => {
      const { rows } = await client.query(
        `INSERT INTO helper_actions (agency_id, broker_id, action_id, kind, request_hash, channel, credits_amount, billing_status, expires_at, created_at)
         VALUES ($1, $2, $3, $4, $4, 'text', $5, 'reserved', $6, $7) RETURNING id`,
        [actor.agency_id, actor.id, `${kind}:${crypto.randomUUID()}`, kind, credits, new Date(now.getTime() + ttlMs).toISOString(), now.toISOString()]
      );
      return rows[0].id;
    }
  });
}

/** The hold becomes a spent credit (it counts for good). False when it already expired and was released. */
async function captureHold(pool, holdId, { now = new Date() } = {}) {
  const { rowCount } = await pool.query(
    "UPDATE helper_actions SET billing_status = 'captured', captured_at = $2 WHERE id = $1 AND billing_status = 'reserved' AND expires_at > $2",
    [holdId, now.toISOString()]
  );
  return rowCount > 0;
}

/** Gives a hold back (the job failed or its usage rows are written elsewhere). Idempotent. */
async function releaseHold(pool, holdId) {
  await pool.query("UPDATE helper_actions SET billing_status = 'released' WHERE id = $1 AND billing_status = 'reserved'", [holdId]);
}

async function release(pool, { agencyId, actionId }) {
  await pool.query(
    "UPDATE helper_actions SET billing_status = 'released' WHERE agency_id = $1 AND action_id = $2 AND billing_status = 'reserved'",
    [agencyId, actionId]
  );
}

async function expireAbandoned(pool, { now = new Date() } = {}) {
  await pool.query(
    "UPDATE helper_actions SET billing_status = 'released' WHERE billing_status = 'reserved' AND expires_at <= $1",
    [now.toISOString()]
  );
  await pool.query(
    "UPDATE helper_actions SET response_json = NULL, preview_json = NULL, confirm_payload = NULL WHERE replay_expires_at IS NOT NULL AND replay_expires_at <= $1 AND (response_json IS NOT NULL OR preview_json IS NOT NULL OR confirm_payload IS NOT NULL)",
    [now.toISOString()]
  );
}

async function confirm(pool, actor, { actionId, executor, now = new Date() }) {
  const currentActor = await assertActorActive(pool, actor);
  let claimed = null;
  for (let attempt = 0; attempt < 20; attempt += 1) {
    const step = await withTransaction(pool, async (client) => {
      const { rows } = await client.query(
        "SELECT * FROM helper_actions WHERE agency_id = $1 AND action_id = $2 FOR UPDATE",
        [actor.agency_id, actionId]
      );
      const row = rows[0];
      if (!row || row.broker_id !== actor.id) return { done: true, out: { ok: false, status: "not_found" } };
      assertReplayScope(currentActor, row.preview_json?.scope);
      if (row.replay_expires_at && new Date(row.replay_expires_at) <= now) return { done: true, out: { ok: false, status: "stale_rejected" } };
      if (row.confirm_status === "confirmed") {
        return { done: true, out: { ok: true, replay: true, result: row.confirm_payload?.result_json || null, row } };
      }
      if (row.confirm_status === "cancelled" || row.confirm_status === "stale_rejected") {
        return { done: true, out: { ok: false, status: row.confirm_status, row } };
      }
      const recover = row.confirm_status === "confirming" && row.confirm_payload?.kind &&
        row.confirm_payload.claimedAt && now.getTime() - Date.parse(row.confirm_payload.claimedAt) >= 30000;
      if (row.confirm_status === "confirming" && !recover) {
        return { wait: true };
      }
      if ((!recover && row.confirm_status !== "awaiting_confirm") || !row.confirm_payload) {
        return { done: true, out: { ok: false, status: "not_confirmable", row } };
      }
      const payload = { ...row.confirm_payload, claimedAt: now.toISOString() };
      await client.query("UPDATE helper_actions SET confirm_status = 'confirming', confirm_payload = $2::jsonb WHERE id = $1", [row.id, JSON.stringify(payload)]);
      return { row: { ...row, confirm_payload: payload } };
    });
    if (step.done) return step.out;
    if (step.row) {
      claimed = step.row;
      break;
    }
    await new Promise((r) => setTimeout(r, 25));
  }
  if (!claimed) return { ok: false, status: "confirm_in_progress" };

  let outcome;
  try {
    outcome = await executor(claimed.confirm_payload, claimed);
  } catch (err) {
    await pool.query("UPDATE helper_actions SET confirm_status = 'awaiting_confirm' WHERE id = $1", [claimed.id]);
    throw err;
  }
  const nextStatus = outcome?.ok ? "confirmed" : outcome?.conflict || outcome?.stale ? "stale_rejected" : "failed";
  const nextPayload = { ...claimed.confirm_payload, result_json: outcome };
  const updated = await pool.query(
    "UPDATE helper_actions SET confirm_status = $2, confirm_payload = $3::jsonb WHERE id = $1 RETURNING *",
    [claimed.id, nextStatus, JSON.stringify(nextPayload)]
  );
  return { ok: Boolean(outcome?.ok), status: nextStatus, result: outcome, row: updated.rows[0] };
}

async function cancel(pool, actor, { actionId, now = new Date() }) {
  await assertActorActive(pool, actor);
  const { rows } = await pool.query(
    `UPDATE helper_actions
        SET billing_status = CASE WHEN billing_status = 'reserved' THEN 'released' ELSE billing_status END,
            confirm_status = CASE WHEN confirm_status = 'awaiting_confirm' OR response_json->>'awaitingSelection' = 'true' THEN 'cancelled' ELSE confirm_status END
      WHERE agency_id = $1 AND action_id = $2 AND broker_id = $3
      RETURNING *`,
    [actor.agency_id, actionId, actor.id]
  );
  if (!rows.length) return { ok: false, status: "not_found" };
  return { ok: true, confirmStatus: rows[0].confirm_status, row: rows[0] };
}

module.exports = {
  hashRequest,
  begin,
  capture,
  release,
  hold,
  captureHold,
  releaseHold,
  expireAbandoned,
  confirm,
  cancel,
  DEFAULT_RESERVE_TTL_MS,
  DEFAULT_REPLAY_TTL_MS
};
