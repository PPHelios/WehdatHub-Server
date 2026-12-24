// services/imports/store.js — part of services/imports.js (moved unchanged; use services/imports.js from outside).
"use strict";

const Store = require("../../lib/listingStore");
const Edits = require("../../lib/edits");
const Authz = require("../../lib/authz");

/** Saves a plan; returns its id. */
async function savePlan(pool, broker, kind, payload, { filename = null, status = "ready" } = {}) {
  const { rows } = await pool.query(
    "INSERT INTO web_imports (agency_id, broker_id, kind, status, filename, payload) VALUES ($1, $2, $3, $4, $5, $6::jsonb) RETURNING id",
    [broker.agency_id, broker.id, kind, status, filename, JSON.stringify(payload)]
  );
  return rows[0].id;
}

async function loadImport(pool, broker, id) {
  if (!/^[0-9a-f-]{36}$/.test(String(id))) return null;
  const { rows } = await pool.query("SELECT *, xmin::text AS row_version FROM web_imports WHERE id = $1 AND agency_id = $2 AND broker_id = $3", [id, broker.agency_id, broker.id]);
  return rows[0] || null;
}

/** Claims a ready plan once (a second apply, a stale tab or an expired plan gets null). */
async function claim(pool, broker, id, kind) {
  const { rows } = await pool.query(
    `UPDATE web_imports SET status = 'applied', applied_at = NOW()
     WHERE id = $1 AND agency_id = $2 AND broker_id = $3 AND kind = $4 AND status = 'ready' AND expires_at > NOW()
     RETURNING *`,
    [id, broker.agency_id, broker.id, kind]
  );
  return rows[0] || null;
}

async function insertOne(pool, broker, fields, code, lang, batch = null) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    // A file has no one to ask: a row with an owner phone and no name uses the phone as the name.
    if (fields.details?.owner_phone && !fields.details.owner_name) fields.details.owner_name = require("../../domain/phone").displayPhone(fields.details.owner_phone);
    const res = await Store.createListing(client, broker, { fields, code, lang, batch });
    if (res.listing && fields.status && fields.status !== "active") {
      await client.query("UPDATE listings SET status = $1 WHERE id = $2 AND agency_id = $3", [fields.status, res.listing.id, broker.agency_id]);
    }
    await client.query(res.listing ? "COMMIT" : "ROLLBACK");
    return res;
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

/** One patch with the version seen at planning time. */
async function patchOne(pool, broker, code, patch, expectedVersion) {
  return Edits.withCodeLock(pool, broker.agency_id, code, async (client) => {
    const listing = await Store.findByCode(client, broker.agency_id, code, { forUpdate: true });
    if (!listing) return { rollback: true, outcome: "missing" };
    if (!Authz.canEdit(broker, listing)) return { rollback: true, outcome: "forbidden" };
    const res = await Store.applyListingPatch(client, broker, { listing, patch, expectedVersion: expectedVersion ?? listing.version });
    if (res.conflict) return { rollback: true, outcome: "conflict" };
    if (!res.listing) return { rollback: true, outcome: "forbidden" };
    return { outcome: "updated", listing: res.listing };
  });
}

module.exports = { savePlan, loadImport, claim, insertOne, patchOne };
