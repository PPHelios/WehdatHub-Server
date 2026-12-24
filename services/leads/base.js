// services/leads/base.js — part of services/leads.js (moved unchanged; use services/leads.js from outside).
"use strict";

const crypto = require("crypto");
const Phone = require("../../domain/phone");
const Card = require("../../domain/leadCard");
const { getConfig } = require("../../config");
const Vis = require("../../lib/visibility");
const { MAX_PHONES, BROKER_COLS, UUID, LEAD_COLS, FROM_LEADS } = require("./shared");

/** Keyed hash of a phone (lead_erasures): the phone itself is never kept after an erase. */
function phoneHash(e164) {
  const key = getConfig().leads.hashKey;
  if (!key) throw new Error("LEAD_HASH_KEY is not set");
  return crypto.createHmac("sha256", key).update(String(e164)).digest("hex");
}

/** True when a client with this number asked to be erased from the actor's agency (the save form warns). */
async function wasErased(pool, actor, e164) {
  const { rows } = await pool.query("SELECT 1 FROM lead_erasures WHERE agency_id = $1 AND phone_hash = $2", [actor.agency_id, phoneHash(e164)]);
  return rows.length > 0;
}

/** Raw numbers (any spelling) → distinct E.164 numbers, or an error code. */
function normalizePhones(raw) {
  const list = (Array.isArray(raw) ? raw : [raw]).map((p) => String(p ?? "").trim()).filter(Boolean);
  if (!list.length) return { error: "phone_required" };
  const out = [];
  for (const p of list) {
    const e164 = Phone.toE164(p);
    if (!e164) return { error: "phone_invalid" };
    if (!out.includes(e164)) out.push(e164);
  }
  if (out.length > MAX_PHONES) return { error: "too_many_phones" };
  return { phones: out };
}

async function brokerById(db, agencyId, id) {
  const { rows } = await db.query(`SELECT ${BROKER_COLS} FROM brokers WHERE id = $1 AND agency_id = $2`, [id, agencyId]);
  return rows[0] || null;
}

/** A lead key: its uuid, its number (42) or its reference ("L-0042"). */
function keyClause(key) {
  if (UUID.test(String(key))) return { sql: "l.id = $2", value: String(key) };
  const ref = Number.isInteger(key) ? key : Card.parseRef(key) || (/^\d+$/.test(String(key)) ? Number(key) : null);
  return ref ? { sql: "l.ref = $2", value: ref } : null;
}

async function loadLead(db, agencyId, key, { forUpdate = false } = {}) {
  const k = keyClause(key);
  if (!k) return null;
  const { rows } = await db.query(
    forUpdate ? `SELECT l.*, (SELECT a.team_lead_id FROM brokers a WHERE a.id = l.assigned_broker_id AND a.agency_id = l.agency_id) AS assignee_team_lead_id FROM leads l WHERE ${Vis.leads("l")} AND l.agency_id = $1 AND ${k.sql} FOR UPDATE` : `SELECT ${LEAD_COLS} ${FROM_LEADS} WHERE ${Vis.leads("l")} AND l.agency_id = $1 AND ${k.sql}`,
    [agencyId, k.value]
  );
  return rows[0] || null;
}

async function addEvent(db, lead, brokerId, kind, data = {}, now = new Date()) {
  const { rows } = await db.query(
    "INSERT INTO lead_events (agency_id, lead_id, broker_id, kind, data, created_at) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id",
    [lead.agency_id, lead.id, brokerId, kind, JSON.stringify(data), now.toISOString()]
  );
  return rows[0].id;
}

module.exports = { phoneHash, wasErased, normalizePhones, brokerById, keyClause, loadLead, addEvent };
