// services/brokers.js — A broker leaves the agency: deactivated, their web sessions stop at once
// (lib/webAuth.js checks is_active), and their leads go to the unassigned pool for the managers (P6).
"use strict";

const Leads = require("./leads");
const Phone = require("../domain/phone");
const { withTransaction } = require("../lib/db");

/** Switches an account off and ends every way back in: links, web sessions, devices. Its leads are the caller's business. */
async function signOut(client, brokerId, now = new Date()) {
  const { rows } = await client.query(
    `UPDATE brokers SET is_active = false, away_until = NULL, deactivated_at = CASE WHEN is_active THEN $2::timestamptz ELSE deactivated_at END
      WHERE id = $1 RETURNING id, agency_id, name, role, is_active, deactivated_at`,
    [brokerId, now.toISOString()]
  );
  const broker = rows[0];
  await client.query("UPDATE telegram_link_tokens SET used_at = NOW() WHERE broker_id = $1 AND used_at IS NULL", [broker.id]);
  // Sign-in state ends with the deactivation: reactivating someone means they sign in again.
  await client.query("UPDATE web_sessions SET revoked_at = NOW() WHERE broker_id = $1 AND revoked_at IS NULL", [broker.id]);
  await client.query("DELETE FROM web_login_tokens WHERE broker_id = $1", [broker.id]);
  await client.query("DELETE FROM device_tokens WHERE broker_id = $1", [broker.id]);
  await client.query("DELETE FROM push_subscriptions WHERE broker_id = $1", [broker.id]);
  await client.query("DELETE FROM broker_passkeys WHERE broker_id = $1", [broker.id]);
  await client.query("UPDATE brokers SET passkey_enabled = false WHERE id = $1", [broker.id]);
  return broker;
}

/**
 * Suspends a member in one transaction: the account, its links and sign-ins, its devices and its open leads (closed ones stay
 * with them). The managers hear about released leads after the commit. The agency owner is never suspended (the CLI included).
 * @param {Object} who - { agencyId, brokerId } or { agencyId, phone }
 * @returns {Promise<{ ok: true, broker, released } | { error: "not_found" | "owner" }>}
 */
async function deactivateBroker(pool, { agencyId, brokerId = null, phone = null, actorId = null, now = new Date() }) {
  const digits = phone ? Phone.normalizePhone(phone) : null;
  const out = await withTransaction(pool, async (client) => {
    const { rows: found } = await client.query(
      "SELECT id, role FROM brokers WHERE agency_id = $1 AND (id = $2 OR ($2::uuid IS NULL AND phone_normalized = $3)) FOR UPDATE",
      [agencyId, brokerId, digits]
    );
    if (!found[0]) return { error: "not_found" };
    if (String(found[0].role || "").toLowerCase() === "owner") return { error: "owner" };
    const broker = await signOut(client, found[0].id, now);
    const { count } = await Leads.releaseBrokerLeads(client, agencyId, broker.id, { actorId, now, inTransaction: true });
    return { ok: true, broker, released: count };
  });
  if (out.ok && out.released) await Leads.alertReleased(pool, agencyId, out.broker, out.released, now);
  return out;
}

module.exports = { deactivateBroker, signOut };
