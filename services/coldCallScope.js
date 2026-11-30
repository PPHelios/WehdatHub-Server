// services/coldCallScope.js — Owner-only agency switch for data_entry Cold Call sheet upload & management.
"use strict";

const Authz = require("../lib/authz");
const Audit = require("./audit");
const { logOperation, withTransaction } = require("../lib/db");

/** True when data_entry may upload and manage their own Cold Call sheets in this agency. */
async function dataEntryManageOn(db, agencyId) {
  const { rows } = await db.query("SELECT data_entry_cold_call_manage FROM agencies WHERE id = $1", [agencyId]);
  return Boolean(rows[0]?.data_entry_cold_call_manage);
}

async function permissions(db, agencyId, { lock = false } = {}) {
  const { rows: [row] } = await db.query(
    `SELECT data_entry_cold_call_upload, data_entry_cold_call_manage
       FROM agencies WHERE id = $1${lock ? " FOR SHARE" : ""}`,
    [agencyId]
  );
  return { upload: Boolean(row?.data_entry_cold_call_upload), assign: Boolean(row?.data_entry_cold_call_manage) };
}

async function setPermissions(pool, actor, { upload, assign }) {
  if (!Authz.isManager(actor)) return { ok: false, reason: "not_allowed" };
  const values = [typeof upload === "boolean" ? upload : null, typeof assign === "boolean" ? assign : null];
  if (values.every((value) => value === null)) return { ok: true };
  await withTransaction(pool, async (db) => {
    const { rows: [row] } = await db.query(
      `UPDATE agencies
          SET data_entry_cold_call_upload = COALESCE($2, data_entry_cold_call_upload),
              data_entry_cold_call_manage = COALESCE($3, data_entry_cold_call_manage)
        WHERE id = $1 RETURNING data_entry_cold_call_upload, data_entry_cold_call_manage`,
      [actor.agency_id, ...values]
    );
    await Audit.recordStrict(db, {
      agencyId: actor.agency_id, brokerId: actor.id, action: "data_entry_cold_call_permissions",
      targetType: "agency", targetId: actor.agency_id,
      payload: { upload: row.data_entry_cold_call_upload, assign: row.data_entry_cold_call_manage }
    });
  });
  logOperation(pool, {
    agency_id: actor.agency_id, broker_id: actor.id,
    operation_type: "data_entry_cold_call_permissions", metadata: { upload: values[0], assign: values[1] }
  });
  return { ok: true };
}

/** Keep the combined setting working for installed clients. */
async function setDataEntryManage(pool, owner, on) {
  if (!Authz.isAgencyOwner(owner)) return { ok: false, reason: "not_allowed" };
  const allowed = on === true || on === "true" || on === "on" || on === "1";
  const out = await setPermissions(pool, owner, { upload: allowed, assign: allowed });
  return { ...out, allowed };
}

module.exports = { dataEntryManageOn, permissions, setPermissions, setDataEntryManage };