// services/brokers.js — A broker leaves the agency: deactivated, their web sessions stop at once
// (lib/webAuth.js checks is_active), and their leads go to the unassigned pool for the managers (P6).
"use strict";

const Leads = require("./leads");
const Phone = require("../domain/phone");

/**
 * @param {Object} who - { agencyId, brokerId } or { agencyId, phone }
 * @returns {Promise<{ ok: true, broker, released } | { error: "not_found" }>}
 */
async function deactivateBroker(pool, { agencyId, brokerId = null, phone = null, actorId = null, now = new Date() }) {
  const digits = phone ? Phone.normalizePhone(phone) : null;
  const { rows } = await pool.query(
    `UPDATE brokers SET is_active = false, away_until = NULL, deactivated_at = CASE WHEN is_active THEN $4::timestamptz ELSE deactivated_at END
      WHERE agency_id = $1 AND (id = $2 OR ($2::uuid IS NULL AND phone_normalized = $3))
      RETURNING id, agency_id, name, role, is_active`,
    [agencyId, brokerId, digits, now.toISOString()]
  );
  const broker = rows[0];
  if (!broker) return { error: "not_found" };
  await pool.query("UPDATE telegram_link_tokens SET used_at = NOW() WHERE broker_id = $1 AND used_at IS NULL", [broker.id]);
  // Sign-in state ends with the deactivation: reactivating someone means they sign in again.
  await pool.query("UPDATE web_sessions SET revoked_at = NOW() WHERE broker_id = $1 AND revoked_at IS NULL", [broker.id]);
  await pool.query("DELETE FROM web_login_tokens WHERE broker_id = $1", [broker.id]);
  await pool.query("DELETE FROM device_tokens WHERE broker_id = $1", [broker.id]);
  await pool.query("DELETE FROM push_subscriptions WHERE broker_id = $1", [broker.id]);
  const { count } = await Leads.releaseBrokerLeads(pool, agencyId, broker.id, { actorId, now });
  return { ok: true, broker, released: count };
}

module.exports = { deactivateBroker };
