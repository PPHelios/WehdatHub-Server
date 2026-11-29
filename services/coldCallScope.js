// services/coldCallScope.js — Owner-only agency switch for data_entry Cold Call sheet upload & management.
"use strict";

const Authz = require("../lib/authz");
const Audit = require("./audit");
const { logOperation } = require("../lib/db");

/** True when data_entry may upload and manage their own Cold Call sheets in this agency. */
async function dataEntryManageOn(db, agencyId) {
  const { rows } = await db.query("SELECT data_entry_cold_call_manage FROM agencies WHERE id = $1", [agencyId]);
  return Boolean(rows[0]?.data_entry_cold_call_manage);
}

/** Only the agency owner toggles data_entry_cold_call_manage. Audited + logged (zero PII). */
async function setDataEntryManage(pool, owner, on) {
  if (!Authz.isAgencyOwner(owner)) return { ok: false, reason: "not_allowed" };
  const allowed = on === true || on === "true" || on === "on" || on === "1";
  await Audit.recordStrict(pool, {
    agencyId: owner.agency_id,
    brokerId: owner.id,
    action: "data_entry_cold_call_manage",
    targetType: "agency",
    targetId: owner.agency_id,
    payload: { allowed }
  });
  await pool.query("UPDATE agencies SET data_entry_cold_call_manage = $2 WHERE id = $1", [owner.agency_id, allowed]);
  logOperation(pool, {
    agency_id: owner.agency_id,
    broker_id: owner.id,
    operation_type: "data_entry_cold_call_manage",
    status: "success",
    metadata: { allowed }
  });
  return { ok: true, allowed };
}

module.exports = { dataEntryManageOn, setDataEntryManage };
