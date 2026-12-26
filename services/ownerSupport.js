// services/ownerSupport.js — What the platform owner does for one person or one payment: sign a person out, change their
// number, record a refund, and the sheet and receipt of the money. The routes check that the caller is the owner.
"use strict";

const Phone = require("../domain/phone");
const { withTransaction, logOperation } = require("../lib/db");

const note = (db, owner, agencyId, type, metadata) => logOperation(db, { agency_id: agencyId, broker_id: owner.id, operation_type: type, status: "success", metadata });

/** Ends every sign-in of a person: website, app and passkeys stay usable only by signing in again. */
async function signOut(pool, owner, agencyId, brokerId) {
  const { rows } = await pool.query("SELECT 1 FROM brokers WHERE id = $1 AND agency_id = $2", [brokerId, agencyId]);
  if (!rows[0]) return { error: "not_found" };
  await pool.query("UPDATE web_sessions SET revoked_at = NOW() WHERE broker_id = $1 AND revoked_at IS NULL", [brokerId]);
  await pool.query("DELETE FROM web_login_tokens WHERE broker_id = $1", [brokerId]);
  await pool.query("DELETE FROM device_tokens WHERE broker_id = $1", [brokerId]);
  note(pool, owner, agencyId, "owner_sign_out", { broker: brokerId });
  return { ok: true };
}

/** A person's new mobile number: refused when another active person has it. They are signed out and the old link is dropped. */
async function setPhone(pool, owner, agencyId, brokerId, phone) {
  const digits = Phone.normalizePhone(String(phone || ""));
  if (!digits || !/^20\d{10}$/.test(digits)) return { error: "phone" };
  const out = await withTransaction(pool, async (client) => {
    const taken = await client.query("SELECT 1 FROM brokers WHERE phone_normalized = $1 AND id <> $2", [digits, brokerId]);
    if (taken.rows[0]) return { error: "phone_taken" };
    const { rows } = await client.query("UPDATE brokers SET phone_number = $3, telegram_user_id = NULL, telegram_chat_id = NULL, telegram_linked_at = NULL WHERE id = $1 AND agency_id = $2 RETURNING id", [brokerId, agencyId, digits]);
    return rows[0] ? { ok: true } : { error: "not_found" };
  });
  if (out.ok) {
    await signOut(pool, owner, agencyId, brokerId);
    note(pool, owner, agencyId, "owner_phone", { broker: brokerId });
  }
  return out;
}

/** The money of a confirmed non-gift payment was given back: it stops counting. The agency's plan is not changed. */
async function refund(pool, owner, id) {
  const { rows: [cur] } = await pool.query("SELECT status, gift FROM payments WHERE id = $1", [id]);
  if (!cur || cur.status !== "confirmed") return { error: "not_found" };
  if (cur.gift) return { error: "gift" };
  const { rows } = await pool.query("UPDATE payments SET status = 'cancelled', cancel_reason = 'refunded' WHERE id = $1 AND status = 'confirmed' AND NOT gift RETURNING *", [id]);
  if (!rows[0]) return { error: "not_found" };
  require("../lib/planGuard").forget(rows[0].agency_id);
  note(pool, owner, rows[0].agency_id, "owner_refund", { reference: rows[0].reference, amount_egp: rows[0].amount_egp });
  return { ok: true, payment: rows[0] };
}

/** Every payment for the accountant, newest first. A cell starting with =, +, - or @ would be read as a formula. */
async function paymentsCsv(pool) {
  const { rows } = await pool.query(
    `SELECT p.reference, a.name AS agency, p.kind, p.plan, p.months, p.amount_egp, p.received_egp, p.status, p.cancel_reason, p.gift, p.created_at, p.confirmed_at
       FROM payments p JOIN agencies a ON a.id = p.agency_id WHERE NOT a.is_test ORDER BY p.created_at DESC LIMIT 5000`
  );
  const cell = (v) => `"${String(v instanceof Date ? v.toISOString() : v ?? "").replace(/^[=+\-@]/, "'$&").replace(/"/g, '""')}"`;
  const heads = ["reference", "agency", "kind", "plan", "months", "amount_egp", "received_egp", "status", "cancel_reason", "gift", "created_at", "confirmed_at"];
  return `\ufeff${heads.join(",")}\n${rows.map((r) => heads.map((h) => cell(r[h])).join(",")).join("\n")}\n`;
}

/** One confirmed payment with its agency, for a receipt. */
async function receipt(pool, id) {
  const { rows } = await pool.query("SELECT p.*, a.name AS agency_name FROM payments p JOIN agencies a ON a.id = p.agency_id WHERE p.id = $1 AND p.status = 'confirmed'", [id]);
  return rows[0] || null;
}

module.exports = { signOut, setPhone, refund, paymentsCsv, receipt };
