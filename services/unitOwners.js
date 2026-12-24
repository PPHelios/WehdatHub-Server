// services/unitOwners.js — Unit owner profiles (people with a unit to sell or rent), a separate thing from clients.
// A profile belongs to the agency and is merged by phone. A unit points to its owner (listings.owner_id) and the profile
// is made or found whenever a unit is saved with an owner phone. Who sees a profile:
//   - the agency owner: all;
//   - a manager: every profile except those whose units are all private (a private unit's owner is hidden from managers too);
//   - a broker: the owners of units they may see the secret details of (their own, the agency opened them to all, or a
//     manager approved a request in the last 30 days).
// Managers edit notes and the flag, delete a profile, and move a unit to another owner (a profile, a lead or a new person).
// A broker edits an owner while one of their active units belongs to that owner.
"use strict";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const Phone = require("../domain/phone");
const { isManager, isAgencyOwner, isDataEntry, canWorkColdCallRow } = require("../lib/authz");

/** Managers and data entry see every owner (VIP owners stay hidden: Vis.owners); brokers see their own units' owners. */
const seesAllOwners = (viewer) => isManager(viewer) || isDataEntry(viewer);
const { logOperation, withTransaction } = require("../lib/db");
const Vis = require("../lib/visibility");
const { wordPatterns, foldName, foldNameSql } = require("../domain/searchText");

const NOTE_MAX = 2000;
const clean = (v, n) => String(v ?? "").trim().slice(0, n) || null;

async function addEvent(db, agencyId, ownerId, brokerId, kind, data = {}) {
  await db.query("INSERT INTO unit_owner_events (agency_id, owner_id, broker_id, kind, data) VALUES ($1, $2, $3, $4, $5::jsonb)", [agencyId, ownerId, brokerId, kind, JSON.stringify(data)]);
}

/** The profile with this phone in the agency, made (with a creation event) when none exists. Returns the row, or null for no usable phone. */
/** The agency's owner with this phone, or null. Read only: nothing is created. */
async function findByPhone(db, agencyId, phone) {
  const digits = Phone.normalizePhone(phone);
  if (!digits) return null;
  const { rows } = await db.query("SELECT id, name, phones, is_private FROM unit_owners WHERE agency_id = $1 AND phones @> ARRAY[$2]::text[] ORDER BY created_at LIMIT 1", [agencyId, digits]);
  return rows[0] || null;
}

/** findByPhone, only when this person may open that profile: a typed number must not reveal someone else's saved owner. */
async function findVisibleByPhone(db, viewer, phone) {
  const found = await findByPhone(db, viewer.agency_id, phone);
  return found && (isAgencyOwner(viewer) || (await getFor(db, viewer, found.id))) ? found : null;
}

/** The agency's next owner code (O-0042): a counter on the agency row, so two saves at once never get the same number. */
async function nextCode(db, agencyId) {
  // The counter never hands out a number at or below the highest existing owner code, so imports or resets cannot clash.
  const { rows } = await db.query(
    `UPDATE agencies SET owner_code_next = GREATEST(owner_code_next, COALESCE((SELECT max(substring(code from 3)::int) FROM unit_owners WHERE agency_id = $1 AND code ~ '^O-[0-9]{1,9}$'), 0) + 1) + 1
      WHERE id = $1 RETURNING owner_code_next - 1 AS n`,
    [agencyId]
  );
  return `O-${String(rows[0]?.n || 1).padStart(4, "0")}`;
}

async function findOrCreate(db, agencyId, { phone, name = null, brokerId = null }) {
  const digits = Phone.normalizePhone(phone);
  if (!digits) return null;
  // One lock per agency + phone, so two units saved at once with a new owner phone make one profile (phones has no unique index).
  if (typeof db.release !== "function") return withTransaction(db, (client) => findOrCreate(client, agencyId, { phone, name, brokerId }));
  await db.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [`owner:${agencyId}:${digits}`]);
  const found = await db.query("SELECT * FROM unit_owners WHERE agency_id = $1 AND phones @> ARRAY[$2]::text[] ORDER BY created_at LIMIT 1", [agencyId, digits]);
  if (found.rows[0]) {
    if (!found.rows[0].name && name) await db.query("UPDATE unit_owners SET name = $2, updated_at = now() WHERE id = $1", [found.rows[0].id, clean(name, 120)]);
    return found.rows[0];
  }
  const code = await nextCode(db, agencyId);
  const { rows } = await db.query("INSERT INTO unit_owners (agency_id, name, phones, created_by, code) VALUES ($1, $2, ARRAY[$3]::text[], $4, $5) RETURNING *", [agencyId, clean(name, 120), digits, brokerId, code]);
  await addEvent(db, agencyId, rows[0].id, brokerId, "created", { phone: digits, code });
  return rows[0];
}

/** May this person rename an owner right away? Managers, data entry and the agency owner can; a broker asks (see requestRename). */
const canRenameDirectly = (viewer) => isManager(viewer) || isDataEntry(viewer);

/**
 * The broker chose the typed name on a unit draft. Managers and data entry rename the owner (found by phone) at once, history kept.
 * A broker cannot: the typed name becomes a rename request and the unit keeps the saved name until it is approved.
 * → the owner, or { owner, requested: true }
 */
async function renameFromDraft(db, broker, phone, name, { listing = null } = {}) {
  const digits = Phone.normalizePhone(phone);
  const next = clean(name, 120);
  if (!digits || !next) return null;
  const { rows } = await db.query("SELECT * FROM unit_owners WHERE agency_id = $1 AND phones @> ARRAY[$2]::text[] ORDER BY created_at LIMIT 1", [broker.agency_id, digits]);
  const owner = rows[0];
  if (!owner || owner.name === next) return owner || null;
  // A VIP owner's name is never changed or written to a unit from a draft.
  if (owner.is_private && !isAgencyOwner(broker)) return null;
  if (!canRenameDirectly(broker)) {
    await requestRename(db, broker, owner, next, { listing });
    return { owner, requested: true };
  }
  await db.query("UPDATE unit_owners SET name = $2, updated_at = now() WHERE id = $1", [owner.id, next]);
  await addEvent(db, broker.agency_id, owner.id, broker.id, "edited", { name: next });
  return owner;
}

const APPROVER_COLS = "id, agency_id, name, role, is_active, preferred_lang, phone_number, phone_normalized, notify_prefs, telegram_chat_id";

/**
 * Who decides a rename of this owner: the agency owner for a VIP owner; otherwise data entry (when owners are on for them),
 * else the managers, else the agency owner.
 */
async function approversFor(db, owner) {
  const q = (roles) => db.query(`SELECT ${APPROVER_COLS} FROM brokers WHERE agency_id = $1 AND is_active AND lower(role) = ANY($2::text[])`, [owner.agency_id, roles]).then((r) => r.rows);
  if (owner.is_private) return q(["owner"]);
  if (await dataEntryOwnersOn(db, owner.agency_id)) {
    const de = await q(["data_entry"]);
    if (de.length) return de;
  }
  const mgr = await q(["manager", "admin"]); // team leads cannot decide (canDecide), so they are not asked
  if (mgr.length) return mgr;
  return q(["owner"]);
}

/** Asks for a new name or phone. One pending request per owner and value; the approvers are told. → the request id (or null when one is already waiting) */
async function requestChange(db, broker, owner, kind, value, { listing = null } = {}) {
  const phone = kind === "phone";
  const next = phone ? value : clean(value, 120);
  if (!next) return null;
  const old = phone ? (owner.phones || [])[0] || null : owner.name;
  const ins = await db.query(
    `INSERT INTO owner_change_requests (agency_id, owner_id, kind, old_value, new_value, requested_by, listing_id) VALUES ($1, $2, $3, $4, $5, $6, $7)
     ON CONFLICT (owner_id, lower(new_value)) WHERE status = 'pending' DO NOTHING RETURNING id`,
    [broker.agency_id, owner.id, kind, old, next, broker.id, listing?.id || null]
  );
  if (!ins.rows[0]) return null;
  await addEvent(db, broker.agency_id, owner.id, broker.id, phone ? "phone_requested" : "rename_requested", phone ? { phone_from: old, phone_to: next } : { name: next });
  // A unit saved with the typed name goes back to the saved name until the request is approved.
  if (!phone && listing?.id && !owner.is_private) await db.query("UPDATE listings SET details = details || jsonb_build_object('owner_name', $3::text) WHERE id = $1 AND agency_id = $2 AND $3::text IS NOT NULL", [listing.id, broker.agency_id, owner.name]);
  try {
    const Notifications = require("../lib/notifications");
    // The alert carries no phone numbers.
    const what = phone ? `change the phone of ${owner.code || "an owner"}` : `rename ${owner.code || "an owner"}: ${owner.name || "—"} → ${next}`;
    for (const a of await approversFor(db, owner)) {
      await Notifications.notifyBroker(db, a, { kind: "manager_alert", dedupeKey: `owner_${kind}:${ins.rows[0].id}:${a.id}`, title: `✏️ ${broker.name || "A broker"} asks to ${what}`, body: "Approve or reject it under Owners → Name requests.", url: "/app/owners/requests" }).catch(() => {});
    }
  } catch { /* the request is saved; a missed alert is not an error */ }
  return ins.rows[0].id;
}

const requestRename = (db, broker, owner, newName, opts) => requestChange(db, broker, owner, "rename", newName, opts);

/** May this person decide requests for this owner? The agency owner always; data entry for non-VIP owners (switch on); a manager only when the agency has no data entry. */
async function canDecide(pool, viewer, owner) {
  if (!viewer || viewer.agency_id !== owner.agency_id) return false;
  if (isAgencyOwner(viewer)) return true;
  if (owner.is_private) return false;
  if (isDataEntry(viewer)) return dataEntryOwnersOn(pool, viewer.agency_id);
  if (isManager(viewer)) {
    if (!(await dataEntryOwnersOn(pool, viewer.agency_id))) return true;
    const { rows } = await pool.query("SELECT 1 FROM brokers WHERE agency_id = $1 AND is_active AND lower(role) = 'data_entry' LIMIT 1", [viewer.agency_id]);
    return rows.length === 0;
  }
  return false;
}

/** The pending requests this person may decide. */
async function pendingFor(pool, viewer) {
  const { rows } = await pool.query(
    `SELECT r.id, r.kind, r.owner_id, r.old_value, r.new_value, r.created_at, o.code, o.is_private, o.agency_id, b.name AS requested_by_name
       FROM owner_change_requests r JOIN unit_owners o ON o.id = r.owner_id LEFT JOIN brokers b ON b.id = r.requested_by
      WHERE r.agency_id = $1 AND r.status = 'pending' ORDER BY r.created_at LIMIT 200`,
    [viewer.agency_id]
  );
  const may = new Map(); // the answer depends only on whether the owner is VIP, so ask once per kind
  for (const priv of new Set(rows.map((r) => Boolean(r.is_private)))) may.set(priv, await canDecide(pool, viewer, { agency_id: viewer.agency_id, is_private: priv }));
  return rows.filter((r) => may.get(Boolean(r.is_private)));
}

/** Approves (the owner takes the new name; units of a non-VIP owner follow) or rejects a request. History and the operation log record it. */
async function decideRequest(pool, viewer, requestId, approve) {
  if (!/^[0-9a-f-]{36}$/i.test(String(requestId))) return { error: "not_found" };
  const { rows } = await pool.query("SELECT r.*, o.is_private, o.name AS current_name, o.code FROM owner_change_requests r JOIN unit_owners o ON o.id = r.owner_id WHERE r.id = $1 AND r.agency_id = $2", [requestId, viewer.agency_id]);
  const r = rows[0];
  if (!r) return { error: "not_found" };
  if (r.status !== "pending") return { error: "decided" };
  if (!(await canDecide(pool, viewer, { agency_id: r.agency_id, is_private: r.is_private }))) return { error: "forbidden" };
  // The status and the new value change together or not at all.
  const phone = r.kind === "phone";
  if (approve && phone) {
    const { rows: clash } = await pool.query("SELECT 1 FROM unit_owners WHERE agency_id = $1 AND phones @> ARRAY[$2]::text[] AND id <> $3 LIMIT 1", [r.agency_id, r.new_value, r.owner_id]);
    if (clash.length) return { error: "duplicate" };
  }
  const lost = await withTransaction(pool, async (db) => {
    const upd = await db.query("UPDATE owner_change_requests SET status = $2, decided_by = $3, decided_at = now() WHERE id = $1 AND status = 'pending'", [r.id, approve ? "approved" : "rejected", viewer.id]);
    if (!upd.rowCount) return true;
    if (approve && phone) {
      const { rows: cur } = await db.query("SELECT phones FROM unit_owners WHERE id = $1 AND agency_id = $2", [r.owner_id, r.agency_id]);
      const phones = [r.new_value, ...(cur[0]?.phones || []).slice(1).filter((p) => p !== r.new_value)];
      await db.query("UPDATE unit_owners SET phones = $3::text[], updated_at = now() WHERE id = $1 AND agency_id = $2", [r.owner_id, r.agency_id, phones]);
      await addEvent(db, r.agency_id, r.owner_id, viewer.id, "edited", { phone_from: r.old_value, phone_to: r.new_value, approved_request: r.id });
      if (!r.is_private) await db.query("UPDATE listings SET details = details || jsonb_build_object('owner_phone', $3::text), version = version + 1, updated_at = now() WHERE owner_id = $1 AND agency_id = $2", [r.owner_id, r.agency_id, `+${r.new_value}`]);
    } else if (approve) {
      await db.query("UPDATE unit_owners SET name = $3, updated_at = now() WHERE id = $1 AND agency_id = $2", [r.owner_id, r.agency_id, r.new_value]);
      await addEvent(db, r.agency_id, r.owner_id, viewer.id, "edited", { name: r.new_value, approved_request: r.id });
      if (!r.is_private) await db.query("UPDATE listings SET details = details || jsonb_build_object('owner_name', $3::text) WHERE owner_id = $1 AND agency_id = $2 AND details ? 'owner_name'", [r.owner_id, r.agency_id, r.new_value]);
    } else {
      await addEvent(db, r.agency_id, r.owner_id, viewer.id, phone ? "phone_rejected" : "rename_rejected", phone ? {} : { name: r.new_value });
    }
    return false;
  });
  if (lost) return { error: "decided" };
  logOperation(pool, { agency_id: r.agency_id, broker_id: viewer.id, operation_type: `owner_${r.kind}_${approve ? "approved" : "rejected"}`, status: "success", metadata: { request_id: r.id, owner_id: r.owner_id } });
  return { ok: true, approved: Boolean(approve) };
}

/** A broker linked a unit to a VIP owner: the agency owner is told (information only; nothing is blocked). */
async function warnVipLink(db, broker, owner, listing) {
  if (!owner?.is_private || !broker || isAgencyOwner(broker)) return;
  try {
    const Notifications = require("../lib/notifications");
    const { rows } = await db.query(`SELECT ${APPROVER_COLS} FROM brokers WHERE agency_id = $1 AND is_active AND lower(role) = 'owner'`, [owner.agency_id]);
    for (const a of rows) {
      await Notifications.notifyBroker(db, a, { kind: "manager_alert", dedupeKey: `vip_link:${owner.id}:${listing.id}`, title: `⭐ ${broker.name || "A broker"} linked unit ${listing.code} to the VIP owner ${owner.code || ""}`, body: "Information only. The broker sees just their own unit.", url: `/app/owners/${owner.id}` }).catch(() => {});
    }
  } catch { /* information only */ }
}

/** Points a unit at an owner (no-op when it already does) and records it on the owner's history. */
async function link(db, agencyId, listing, ownerId, brokerId, kind = "unit_linked") {
  if (listing.owner_id === ownerId) return;
  await db.query("UPDATE listings SET owner_id = $3 WHERE id = $1 AND agency_id = $2", [listing.id, agencyId, ownerId]);
  await addEvent(db, agencyId, ownerId, brokerId, kind, { code: listing.code, listing_id: listing.id });
}

/** Called after a unit is saved: its owner phone (and name) make or find the profile and link it. Returns the owner or null. */
async function syncFromListing(db, broker, listing, { ccRowId = null } = {}) {
  const d = listing?.details || {};
  if (!d.owner_phone) return null;
  const owner = await findOrCreate(db, listing.agency_id, { phone: d.owner_phone, name: d.owner_name, brokerId: broker?.id || null });
  if (owner) {
    const wasLinked = listing.owner_id === owner.id;
    await link(db, listing.agency_id, listing, owner.id, broker?.id || null);
    if (!wasLinked) await warnVipLink(db, broker, owner, listing);
    let validCcRow = ccRowId && UUID_RE.test(String(ccRowId)) ? String(ccRowId) : null;
    if (validCcRow) {
      // Only a row this broker may work is marked collected (the id comes from the form).
      const { rows: cc } = await db.query(
        `SELECT r.agency_id, r.assigned_broker_id, r.converted_owner_id, a.team_lead_id AS assignee_team_lead_id
           FROM cold_call_rows r LEFT JOIN brokers a ON a.id = r.assigned_broker_id AND a.agency_id = r.agency_id
          WHERE r.id = $1 AND r.agency_id = $2`,
        [validCcRow, listing.agency_id]
      );
      // A corrected owner phone still links an unconverted row; a converted row only links its own owner.
      const row = cc[0];
      if (!row || !broker || !canWorkColdCallRow(broker, row)
          || (row.converted_owner_id && row.converted_owner_id !== owner.id)) validCcRow = null;
    }
    if (validCcRow) {
      await db.query(
        `UPDATE unit_owners
            SET source = COALESCE(source, 'cold_call'),
                cold_call_row_id = COALESCE(cold_call_row_id, $2),
                updated_at = now()
          WHERE id = $1 AND agency_id = $3`,
        [owner.id, validCcRow, listing.agency_id]
      );
    }
    const { rows: ccRows } = await db.query(
      `UPDATE cold_call_rows
          SET status = 'unit_collected',
              collected_listing_id = $3,
              converted_owner_id = COALESCE(converted_owner_id, $2),
              converted_at = COALESCE(converted_at, now()),
              converted_by = COALESCE(converted_by, $4),
              version = version + 1,
              updated_at = now()
        WHERE agency_id = $1
          AND (($6::boolean AND status = 'need_unit' AND converted_owner_id = $2
                AND (SELECT count(*) FROM cold_call_rows x WHERE x.agency_id = $1 AND x.converted_owner_id = $2 AND x.status = 'need_unit') = 1)
               OR ($5::uuid IS NOT NULL AND id = $5::uuid AND status <> 'unit_collected'))
        RETURNING id, sheet_id`,
      [listing.agency_id, owner.id, listing.id, broker?.id || null, validCcRow, !ccRowId]
    );
    if (ccRows.length) {
      await db.query(
        `INSERT INTO cold_call_run_events (agency_id, run_id, row_id, broker_id, kind, occurred_at)
         SELECT $1, run.id, x.id, $3, 'unit_created', now()
           FROM unnest($2::uuid[]) AS x(id)
           JOIN cold_call_rows r ON r.agency_id = $1 AND r.id = x.id
           JOIN LATERAL (
             SELECT id FROM (
               SELECT e.run_id AS id, 0 AS pick, e.occurred_at FROM cold_call_run_events e
                WHERE e.agency_id = $1 AND e.row_id = x.id AND e.kind IN ('owner_created', 'owner_linked')
               UNION ALL
               SELECT o.id, 1, o.started_at FROM cold_call_runs o WHERE o.agency_id = $1 AND o.sheet_id = r.sheet_id AND o.closed_at IS NULL
             ) c ORDER BY pick, occurred_at DESC LIMIT 1
           ) run ON true`,
        [listing.agency_id, ccRows.map((r) => r.id), broker?.id || null]
      );
      const emitAll = () => {
        try {
          const LiveEvents = require("../lib/liveEvents");
          const { getPool } = require("../lib/db");
          const pubDb = typeof getPool === "function" ? getPool() || db : db;
          if (typeof LiveEvents.publish === "function") {
            for (const r of ccRows) LiveEvents.publish(pubDb, { agencyId: listing.agency_id, topic: "cold_call", id: r.id, sheetId: r.sheet_id }).catch(() => {});
          }
        } catch { /* non-blocking */ }
      };
      if (Array.isArray(db._afterCommit)) db._afterCommit.push(emitAll);
      else emitAll();
    }
  }
  // A VIP owner's name and phone are not kept on the unit: the link stays, the details do not.
  if (owner?.is_private) await db.query("UPDATE listings SET details = details - 'owner_name' - 'owner_phone' WHERE id = $1 AND agency_id = $2", [listing.id, listing.agency_id]);
  return owner;
}

/** Removes the owner's name and phone from every unit linked to a VIP owner (the link stays). */
async function hideOwnerDetails(db, agencyId, ownerId) {
  await db.query("UPDATE listings SET details = details - 'owner_name' - 'owner_phone' WHERE owner_id = $1 AND agency_id = $2", [ownerId, agencyId]);
}

/** Puts the owner's name and phone back on every unit linked to the owner (used when VIP is removed). */
async function restoreOwnerDetails(db, agencyId, ownerId) {
  const { rows } = await db.query("SELECT name, phones FROM unit_owners WHERE id = $1 AND agency_id = $2", [ownerId, agencyId]);
  if (!rows[0]) return;
  const phone = rows[0].phones?.[0] ? `+${rows[0].phones[0]}` : null;
  await db.query(
    `UPDATE listings SET details = (details - 'owner_name' - 'owner_phone') || jsonb_strip_nulls(jsonb_build_object('owner_name', $3::text, 'owner_phone', $4::text)) WHERE owner_id = $1 AND agency_id = $2`,
    [ownerId, agencyId, rows[0].name, phone]
  );
}

/** Whether the agency lets every broker see secret details (the same switch unitPrivacy reads). */
async function scopeIsAll(pool, agencyId) {
  const { rows } = await pool.query("SELECT crm_settings->>'secret_details' AS s FROM agencies WHERE id = $1", [agencyId]);
  return rows[0]?.s === "all";
}

// The viewer id goes into SQL text, so only a real uuid may pass (anything else throws, never reaches a query).
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
function viewerId(viewer) {
  const id = String(viewer.id);
  if (!UUID.test(id)) throw new Error("viewer id is not a uuid");
  return id;
}

/**
 * On top of Vis.units: a broker sees an owner's unit only when they may see that unit's secret details: their own active unit,
 * every unit when the agency opened secret details to all brokers, or a unit a manager approved for them in the last 30 days.
 * Managers see every unit.
 */
function brokerSees(viewer, scopeAll, alias = "u") {
  if (seesAllOwners(viewer)) return "";
  if (scopeAll) return "";
  const me = viewerId(viewer);
  return ` AND ((${alias}.broker_id = '${me}'::uuid AND ${alias}.status = 'active') OR EXISTS (SELECT 1 FROM unit_access_requests r WHERE r.listing_id = ${alias}.id AND r.broker_id = '${me}'::uuid AND r.status = 'approved' AND r.decided_at > now() - make_interval(days => 30)))`;
}

/** The agency owner\'s switch: may data entry see and edit owners (never VIP ones)? On by default. */
async function dataEntryOwnersOn(pool, agencyId) {
  const { rows } = await pool.query("SELECT crm_settings->>'data_entry_owners' AS s FROM agencies WHERE id = $1", [agencyId]);
  return rows[0]?.s !== "off";
}

/** Only the agency owner switches it. Logged. */
async function setDataEntryOwners(pool, actor, on) {
  if (!isAgencyOwner(actor)) return { ok: false, reason: "not_allowed" };
  await pool.query("UPDATE agencies SET crm_settings = crm_settings || jsonb_build_object('data_entry_owners', $2::text) WHERE id = $1", [actor.agency_id, on ? "on" : "off"]);
  logOperation(pool, { agency_id: actor.agency_id, broker_id: actor.id, operation_type: "data_entry_owners_switch", status: "success", metadata: { on: Boolean(on) } });
  return { ok: true, on: Boolean(on) };
}

/** Managers and data entry edit any non-VIP owner; a broker edits an owner while one of their active units belongs to that owner. */
async function canEditOwner(pool, viewer, ownerId) {
  if (isManager(viewer)) return true;
  if (isDataEntry(viewer)) {
    if (!(await dataEntryOwnersOn(pool, viewer.agency_id))) return false;
    const { rows: open } = await pool.query("SELECT 1 FROM unit_owners WHERE id = $1 AND agency_id = $2 AND is_private IS NOT TRUE", [ownerId, viewer.agency_id]);
    return open.length > 0;
  }
  const { rows } = await pool.query(
    `SELECT 1 FROM listings WHERE owner_id = $1 AND agency_id = $2 AND broker_id = $3 AND status = 'active' AND ${Vis.units("listings")} LIMIT 1`,
    [ownerId, viewer.agency_id, viewer.id]
  );
  return rows.length > 0;
}

/** May this person see this profile? Returns the profile with its visible units, or null. */
async function getFor(pool, viewer, ownerId) {
  if (!/^[0-9a-f-]{36}$/i.test(String(ownerId))) return null;
  const { rows } = await pool.query(`SELECT * FROM unit_owners WHERE id = $1 AND agency_id = $2 AND ${Vis.owners("unit_owners")}`, [ownerId, viewer.agency_id]);
  if (!rows[0]) return null;
  const scopeAll = await scopeIsAll(pool, viewer.agency_id);
  const { rows: units } = await pool.query(
    `SELECT u.id, u.code, u.status, u.listing_type, u.property_type, u.compound, u.price_value, u.broker_id, u.is_private
       FROM listings u WHERE u.owner_id = $1 AND u.agency_id = $2 AND ${Vis.units("u")}${brokerSees(viewer, scopeAll)} ORDER BY u.created_at DESC`,
    [ownerId, viewer.agency_id]
  );
  const total = (await pool.query("SELECT count(*)::int AS n FROM listings WHERE " + Vis.allUnits() + " AND owner_id = $1 AND agency_id = $2", [ownerId, viewer.agency_id])).rows[0].n;
  // Hidden when none of its units is visible to this viewer; managers, data_entry (when enabled), and the broker creator (non-VIP) still see a unitless profile.
  const canSeeUnitless =
    total === 0 &&
    (isManager(viewer) ||
      (isDataEntry(viewer) && !rows[0].is_private && (await dataEntryOwnersOn(pool, viewer.agency_id))) ||
      (rows[0].created_by === viewer.id && !rows[0].is_private));
  if (!units.length && !canSeeUnitless) return null;
  const { rows: [last] } = await pool.query("SELECT max(created_at) AS at FROM unit_owner_events WHERE owner_id = $1 AND agency_id = $2 AND kind = 'contact' AND data->>'type' = ANY($3::text[])", [ownerId, viewer.agency_id, REACHED]);
  return { ...rows[0], units, last_contacted_at: last?.at || null, canEdit: await canEditOwner(pool, viewer, ownerId) };
}

/** Pages of profiles this person may see, newest first. */
/** SQL (alias r, owner alias o): a call row of this owner still waiting for its unit, that the viewer may act on. */
function pendingRowSql(viewer, me) {
  const scope = seesAllOwners(viewer) ? "" : ` AND (r.assigned_broker_id = '${me}'::uuid OR r.converted_by = '${me}'::uuid)`;
  return `r.agency_id = o.agency_id AND r.converted_owner_id = o.id AND r.status = 'need_unit'${scope}`;
}

async function listFor(pool, viewer, { q = "", limit = 50, offset = 0, onlyPrivate = false, coldCallUnitless = false } = {}) {
  if (isDataEntry(viewer) && !(await dataEntryOwnersOn(pool, viewer.agency_id))) return { rows: [], more: false };
  const term = String(q || "").trim();
  const digits = Phone.normalizePhone(term);
  const ascii = Phone.toAsciiDigits(term);
  // Part of a phone: only the last 4 digits (the ones lists show). Longer partials would let a number be guessed digit by digit.
  const last4 = /^\d{4}$/.test(ascii) ? ascii : null;
  // Part of an owner number: "O-12" or "12" finds O-0012.
  const codeDigits = ascii.match(/^(?:o\s*-?\s*)?(\d{1,9})$/i)?.[1] || null;
  const words = wordPatterns(foldName(term));
  const privateOnly = onlyPrivate && isAgencyOwner(viewer) ? " AND o.is_private" : "";
  const scopeAll = await scopeIsAll(pool, viewer.agency_id);
  const me = viewerId(viewer);

  let visibilityClause;
  if (coldCallUnitless) {
    const nonVipGuard = isAgencyOwner(viewer) ? "" : " AND o.is_private IS NOT TRUE";
    // Owners with a call row still waiting for its unit: new or existing owners, with or without other listings.
    visibilityClause = `EXISTS (SELECT 1 FROM cold_call_rows r WHERE ${pendingRowSql(viewer, me)})${nonVipGuard}`;
  } else {
    const unitlessClause = seesAllOwners(viewer)
      ? `OR NOT EXISTS (SELECT 1 FROM listings u WHERE ${Vis.allUnits()} AND u.owner_id = o.id AND u.agency_id = o.agency_id)`
      : `OR (o.source = 'cold_call' AND o.created_by = '${me}'::uuid AND o.is_private IS NOT TRUE AND NOT EXISTS (SELECT 1 FROM listings u WHERE ${Vis.allUnits()} AND u.owner_id = o.id AND u.agency_id = o.agency_id))`;
    visibilityClause = `((SELECT count(*) FROM listings u WHERE u.owner_id = o.id AND u.agency_id = o.agency_id AND ${Vis.units("u")}${brokerSees(viewer, scopeAll)}) > 0 ${unitlessClause})`;
  }

  // Each pending row gets its own Create unit (one listing per row).
  const pendingSel = coldCallUnitless
    ? `, (SELECT json_agg(json_build_object('rowId', r.id, 'sheetId', r.sheet_id, 'sheetTitle', s.title, 'compound', r.area_or_compound, 'unitFields', r.unit_fields) ORDER BY r.converted_at)
          FROM cold_call_rows r JOIN cold_call_sheets s ON s.agency_id = r.agency_id AND s.id = r.sheet_id
         WHERE ${pendingRowSql(viewer, me)}) AS pending_rows`
    : "";
  const { rows } = await pool.query(
    `SELECT o.*, (SELECT count(*)::int FROM listings u WHERE u.owner_id = o.id AND u.agency_id = o.agency_id AND ${Vis.units("u")}${brokerSees(viewer, scopeAll)}) AS unit_count${pendingSel}
       FROM unit_owners o
      WHERE o.agency_id = $1 AND ${Vis.owners("o")}${privateOnly}
        AND (CASE WHEN $2::text = '' THEN true ELSE (${foldNameSql("o.name")} LIKE ALL($6::text[]) OR upper(o.code) = upper($2) OR ($3::text IS NOT NULL AND o.phones @> ARRAY[$3]::text[])
              OR ($7::text IS NOT NULL AND (substring(o.code from 3) LIKE '%' || $7 || '%' OR ltrim(substring(o.code from 3), '0') = ltrim($7, '0')))
              OR ($8::text IS NOT NULL AND EXISTS (SELECT 1 FROM unnest(o.phones) p WHERE right(p, 4) = $8))) END)
        AND (${visibilityClause})
      ORDER BY o.created_at DESC LIMIT $4 OFFSET $5`,
    [viewer.agency_id, term, digits, limit + 1, offset, words, codeDigits, last4]
  );
  return { rows: rows.slice(0, limit), more: rows.length > limit };
}

/** The owner's history, newest first. */
async function history(pool, viewer, ownerId, { limit = 50 } = {}) {
  const { rows } = await pool.query(
    `SELECT e.kind, e.data, e.created_at, b.name AS broker_name FROM unit_owner_events e LEFT JOIN brokers b ON b.id = e.broker_id
      WHERE e.owner_id = $1 AND e.agency_id = $2 ORDER BY e.created_at DESC, e.id DESC LIMIT $3`,
    [ownerId, viewer.agency_id, limit]
  );
  if (isAgencyOwner(viewer)) return rows;
  // Events about a unit are shown only when the viewer may see that unit.
  const codes = [...new Set(rows.map((e) => e.data?.code).filter(Boolean))];
  const scopeAll = codes.length ? await scopeIsAll(pool, viewer.agency_id) : false;
  const seen = codes.length
    ? new Set((await pool.query(`SELECT u.code FROM listings u WHERE u.agency_id = $1 AND u.code = ANY($2::text[]) AND ${Vis.units("u")}${brokerSees(viewer, scopeAll)}`, [viewer.agency_id, codes])).rows.map((u) => u.code))
    : new Set();
  const wide = seesAllOwners(viewer);
  return rows
    .filter((e) => !String(e.kind).startsWith("unit_") || seen.has(e.data?.code))
    .map((e) => {
      const { to, listing_id: listingId, phone, phone_from: from, phone_to: next, ...data } = e.data || {};
      // Old and new numbers are for those who see every owner; flag events keep their own from/to text.
      if (e.kind === "flag") return e;
      return { ...e, data: wide ? { ...data, ...(phone ? { phone } : {}), ...(from ? { phone_from: from } : {}), ...(next ? { phone_to: next } : {}) } : data };
    });
}

/** Managers edit the name, phone, notes and flag. A phone already on another profile is refused (no merge yet); a change is logged with both numbers. Units follow the profile. */
async function edit(pool, actor, ownerId, { name, phone, notes, flag }) {
  if (!UUID_RE.test(String(ownerId || ""))) return { error: "not_found" };
  if (!(await canEditOwner(pool, actor, ownerId))) return { error: "forbidden" };
  const before = (await pool.query("SELECT * FROM unit_owners WHERE id = $1 AND agency_id = $2", [ownerId, actor.agency_id])).rows[0];
  if (!before) return { error: "not_found" };
  if (!(await getFor(pool, actor, ownerId))) return { error: "not_found" };
  const next = { name: clean(name, 120), notes: clean(notes, NOTE_MAX), flag: clean(flag, 200) };
  // An empty phone keeps the current one; a new one must be valid and not belong to another profile.
  const digits = String(phone ?? "").trim() ? Phone.normalizePhone(phone) : (before.phones || [])[0] || null;
  if (!digits) return { error: "bad_phone" };
  const oldPhone = (before.phones || [])[0] || null;
  let newPhone = digits;
  if (digits !== oldPhone) {
    const { rows: clash } = await pool.query("SELECT id, name FROM unit_owners WHERE agency_id = $1 AND phones @> ARRAY[$2]::text[] AND id <> $3 LIMIT 1", [actor.agency_id, digits, ownerId]);
    // Say whose number it is only to someone who may open that profile.
    if (clash[0]) return (await getFor(pool, actor, clash[0].id)) ? { error: "duplicate", existingId: clash[0].id, existingName: clash[0].name } : { error: "duplicate" };
  }
  // A broker cannot change a name or a phone: each becomes a request for the approver, and the rest of the edit goes through.
  const asks = [];
  if (!canRenameDirectly(actor)) {
    if (next.name !== before.name) {
      if (next.name) asks.push(["rename", next.name]);
      next.name = before.name;
    }
    if (digits !== oldPhone) {
      asks.push(["phone", digits]);
      newPhone = oldPhone;
    }
  }
  const phones = [newPhone, ...(before.phones || []).slice(1).filter((p) => p !== newPhone)].filter(Boolean);
  const phoneChanged = newPhone !== oldPhone;
  const nameChanged = next.name !== before.name;
  await withTransaction(pool, async (db) => {
    await db.query("UPDATE unit_owners SET name = $3, notes = $4, flag = $5, phones = $6::text[], updated_at = now() WHERE id = $1 AND agency_id = $2", [ownerId, actor.agency_id, next.name, next.notes, next.flag, phones]);
    // Units follow the profile: their details carry the new name and phone, or the next edit of a unit would re-link the old number.
    // A VIP owner's name and phone are never written to units.
    if ((phoneChanged || nameChanged) && !before.is_private) {
      await db.query(
        `UPDATE listings SET details = (details - 'owner_name' - 'owner_phone') || jsonb_strip_nulls(jsonb_build_object('owner_name', $3::text, 'owner_phone', $4::text)),
                version = version + 1, updated_at = now() WHERE owner_id = $1 AND agency_id = $2`,
        [ownerId, actor.agency_id, next.name, newPhone ? `+${newPhone}` : null]
      );
    }
    if (phoneChanged) await addEvent(db, actor.agency_id, ownerId, actor.id, "edited", { phone_from: oldPhone, phone_to: newPhone });
    if (next.flag !== before.flag) await addEvent(db, actor.agency_id, ownerId, actor.id, "flag", { from: before.flag, to: next.flag });
    if (next.notes !== before.notes) await addEvent(db, actor.agency_id, ownerId, actor.id, "note", { text: next.notes });
    if (nameChanged) await addEvent(db, actor.agency_id, ownerId, actor.id, "edited", { name: next.name });
  });
  for (const [kind, value] of asks) await requestChange(pool, actor, before, kind, value);
  return { ok: true, ...(asks.length ? { name_requested: true } : {}) };
}

const CONTACT_TYPES = ["answered", "no_answer", "whatsapp", "meeting", "follow_up"];
/** These mean the owner was reached; a missed call or a plan to follow up is not a contact. */
const REACHED = ["answered", "whatsapp", "meeting"];

/** Records a conversation the person says happened. Whoever may edit the owner may log one. */
async function logContact(pool, viewer, ownerId, { type, note } = {}) {
  if (!CONTACT_TYPES.includes(type)) return { error: "bad_type" };
  const owner = await getFor(pool, viewer, ownerId);
  if (!owner) return { error: "not_found" };
  if (!owner.canEdit) return { error: "forbidden" };
  await addEvent(pool, viewer.agency_id, ownerId, viewer.id, "contact", { type, note: clean(note, 500) });
  return { ok: true };
}

/** Managers delete a profile; its units stay and lose the link. */
async function remove(pool, actor, ownerId) {
  if (!isManager(actor)) return { error: "forbidden" };
  if (!(await getFor(pool, actor, ownerId))) return { error: "not_found" };
  await pool.query("DELETE FROM unit_owners WHERE id = $1 AND agency_id = $2", [ownerId, actor.agency_id]);
  logOperation(pool, { agency_id: actor.agency_id, broker_id: actor.id, operation_type: "unit_owner_deleted", status: "success", metadata: { owner_id: ownerId } });
  return { ok: true };
}

/**
 * A manager moves a unit to another owner: an existing profile ({ ownerId }), a lead who bought it ({ leadRef }: the lead's
 * name and phone become, or join, an owner profile; the lead itself stays a lead) or a new person ({ name, phone }). The unit's
 * owner name and phone follow, and both owners' histories record the move.
 * @returns {Promise<{ ok: true, owner } | { error }>}
 */
async function reassign(pool, actor, listing, to) {
  if (!isManager(actor) || listing.agency_id !== actor.agency_id) return { error: "forbidden" };
  const done = await withTransaction(pool, async (db) => {
    let target = null;
    if (to.ownerId) {
      target = (await db.query("SELECT * FROM unit_owners WHERE id = $1 AND agency_id = $2", [to.ownerId, actor.agency_id])).rows[0] || null;
      if (!target) return { error: "not_found" };
    } else if (to.leadRef) {
      const ref = Number(String(to.leadRef).replace(/\D/g, ""));
      const lead = ref ? (await db.query("SELECT name, phones FROM leads l WHERE " + Vis.leads("l") + " AND l.agency_id = $1 AND l.ref = $2", [actor.agency_id, ref])).rows[0] : null;
      if (!lead || !lead.phones?.length) return { error: "lead" };
      target = await findOrCreate(db, actor.agency_id, { phone: lead.phones[0], name: lead.name, brokerId: actor.id });
    } else {
      target = await findOrCreate(db, actor.agency_id, { phone: to.phone, name: to.name, brokerId: actor.id });
    }
    if (!target) return { error: "phone" };
    if (listing.owner_id === target.id) return { error: "same" };
    if (listing.owner_id) await addEvent(db, actor.agency_id, listing.owner_id, actor.id, "unit_moved_out", { code: listing.code, to: target.id });
    await link(db, actor.agency_id, { ...listing, owner_id: null }, target.id, actor.id, "unit_moved_in");
    // A VIP owner's name and phone are not kept on the unit.
    const name = target.is_private ? null : target.name;
    const phone = !target.is_private && target.phones[0] ? `+${target.phones[0]}` : null;
    await db.query(
      `UPDATE listings SET details = (details - 'owner_name' - 'owner_phone' - 'owner_lead') || jsonb_strip_nulls(jsonb_build_object('owner_name', $3::text, 'owner_phone', $4::text)),
              version = version + 1, updated_at = now() WHERE id = $1 AND agency_id = $2`,
      [listing.id, actor.agency_id, name, phone]
    );
    return { target };
  });
  if (done.error) return done;
  const { target } = done;
  logOperation(pool, { agency_id: actor.agency_id, broker_id: actor.id, operation_type: "unit_owner_moved", status: "success", metadata: { code: listing.code, from: listing.owner_id, to: target.id } });
  return { ok: true, owner: target };
}

/** The lead with this profile's phone, when this viewer may see it (the two-way link shown on the lead and owner pages). */
async function leadFor(pool, viewer, owner) {
  const phones = (owner.phones || []).map((p) => `+${p}`);
  if (!phones.length) return null;
  // Access is part of the query, so another broker's older lead cannot hide the viewer's own.
  const mine = isManager(viewer) ? [] : [viewer.id];
  const { rows } = await pool.query(
    "SELECT l.ref, l.name, l.assigned_broker_id, l.agency_id FROM leads l WHERE " + Vis.leads("l") + " AND l.agency_id = $1 AND l.phones && $2::text[]" + (mine.length ? " AND l.assigned_broker_id = $3" : "") + " ORDER BY l.created_at LIMIT 1",
    [viewer.agency_id, phones, ...mine]
  );
  return rows[0] || null;
}

/** The profile for a lead's phone, when this viewer may see it (shown on the lead page). */
async function forLead(pool, viewer, lead) {
  const digits = (lead.phones || []).map((p) => String(p).replace(/\D/g, "")).filter(Boolean);
  if (!digits.length) return null;
  const { rows } = await pool.query("SELECT id FROM unit_owners WHERE agency_id = $1 AND phones && $2::text[] LIMIT 1", [viewer.agency_id, digits]);
  return rows[0] ? getFor(pool, viewer, rows[0].id) : null;
}

/**
 * Typeahead for the owners search: owners this person may see whose name starts like, or whose code or phone matches, the typed text.
 * A search by code shows the code and name only; a phone is shown only to those who see every owner. → [{ id, code, name, phone? }]
 */
async function suggest(pool, viewer, q, { limit = 8 } = {}) {
  const term = String(q || "").trim().slice(0, 60);
  if (term.length < 2) return [];
  const list = await listFor(pool, viewer, { q: term, limit, offset: 0 });
  const wide = seesAllOwners(viewer);
  // No phone for a code search or a short number (last 4 digits), so a partial never reveals a number.
  const byCode = /^o-?\d+$/i.test(term) || /^\d{1,9}$/.test(Phone.toAsciiDigits(term));
  return list.rows.map((o) => ({ id: o.id, code: o.code, name: o.name, ...(wide && !byCode && o.phones?.[0] ? { phone: `+${o.phones[0]}` } : {}) }));
}

module.exports = { CONTACT_TYPES, logContact, nextCode, requestRename, approversFor, canDecide, pendingFor, decideRequest, suggest, warnVipLink, findByPhone, findVisibleByPhone, findOrCreate, renameFromDraft, syncFromListing, hideOwnerDetails, restoreOwnerDetails, getFor, listFor, history, edit, canEditOwner, remove, reassign, leadFor, forLead, dataEntryOwnersOn, setDataEntryOwners };
