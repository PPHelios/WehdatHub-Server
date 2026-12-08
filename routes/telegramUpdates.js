"use strict";

const STATUS = "telegram_processing";

function createTelegramUpdates(pool, handle, state) {
  async function accept(update) {
    if (!Number.isSafeInteger(update?.update_id) || update.update_id < 0) return null;
    const { rows } = await pool.query(
      `INSERT INTO inbound_messages (msg_id, phone_key, payload, status, attempts)
       VALUES ($1, 'telegram_update', $2::jsonb, $3, 1)
       ON CONFLICT (msg_id) DO NOTHING RETURNING msg_id, payload, attempts`,
      [`telegram:update:${update.update_id}`, JSON.stringify(update), STATUS]
    );
    return rows[0] || null;
  }

  async function process(row) {
    state.inFlight++;
    try {
      await handle(row.payload);
      await pool.query(
        `UPDATE inbound_messages SET status = 'completed', payload = '{"purged":true}', updated_at = NOW()
         WHERE msg_id = $1 AND attempts = $2 AND status = $3`, [row.msg_id, row.attempts, STATUS]
      );
    } finally {
      state.inFlight--;
    }
  }

  async function recover({ now }) {
    const stale = new Date(now.getTime() - 10 * 60 * 1000);
    const expiry = new Date(now.getTime() - 24 * 60 * 60 * 1000);
    const { rowCount: expired } = await pool.query(
      `UPDATE inbound_messages SET status = 'failed', payload = '{"purged":true}', updated_at = NOW()
       WHERE status = $1 AND updated_at < $2 AND (attempts >= 3 OR received_at < $3)`, [STATUS, stale, expiry]
    );
    const { rows } = await pool.query(
      `WITH pending AS (
         SELECT msg_id FROM inbound_messages WHERE status = $1 AND updated_at < $2 AND attempts < 3 AND received_at >= $3
         ORDER BY received_at, msg_id LIMIT 20 FOR UPDATE SKIP LOCKED
       ) UPDATE inbound_messages m SET attempts = m.attempts + 1, updated_at = NOW()
         FROM pending WHERE m.msg_id = pending.msg_id RETURNING m.msg_id, m.payload, m.attempts`, [STATUS, stale, expiry]
    );
    let recovered = 0;
    for (const row of rows) {
      try {
        await process(row);
        recovered++;
      } catch {
        // Keep the durable claim for retry without logging the update contents.
      }
    }
    return { counts: { recovered, expired, failed: rows.length - recovered } };
  }

  return { accept, process, job: { name: "telegram_updates", everyMs: 60_000, run: recover } };
}

module.exports = { createTelegramUpdates };
