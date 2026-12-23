// services/unitFixes.js — "Fix these units": active units with no photos, or with no price, area or place, beside the units
// to confirm (services/ownerConfirm.js). A person sees the units they may edit; managers see everyone's, counted per broker.
"use strict";

const Authz = require("../lib/authz");
const Vis = require("../lib/visibility");
const Rights = require("./unitRights");
const Owners = require("./unitOwners");
const OwnerConfirm = require("./ownerConfirm");

const LIMIT = 100;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const NO_PHOTOS = "NOT EXISTS (SELECT 1 FROM listing_images i WHERE i.listing_id = u.id AND i.agency_id = u.agency_id AND (i.role IS NULL OR i.role NOT IN ('document', 'unrelated')))";
// A city alone is not a place to send a client to; a plot of land may have its land area only.
const LACKS = {
  price: "COALESCE(u.price_value, 0) <= 0",
  area: "(COALESCE(u.area_value, 0) <= 0 AND COALESCE(u.details->>'land_area', '') = '')",
  location: "(COALESCE(u.compound, '') = '' AND COALESCE(u.district, '') = '' AND COALESCE(u.location, '') = '' AND COALESCE(u.location_name, '') = '' AND u.place_id IS NULL)"
};
const NO_DETAILS = `(${Object.values(LACKS).join(" OR ")})`;
const EMPTY = { confirm: 0, photos: { total: 0, rows: [] }, details: { total: 0, rows: [] }, brokers: [] };

/** The one broker a manager is looking at, from the page's address; null for everyone else and for anything odd. */
const pickBroker = (broker, value) => (Authz.isManager(broker) && UUID.test(String(value || "")) ? String(value) : null);

/**
 * { confirm, photos, details, brokers }: how many units to confirm, the units with no photos and with missing details
 * (each { total, rows }), and for managers the count of each per broker.
 */
async function listFor(pool, broker, { brokerId = null } = {}) {
  const manager = Authz.isManager(broker);
  const entry = Authz.isDataEntry(broker);
  const write = await Rights.mayWrite(pool, broker);
  const ask = !entry || (await Owners.dataEntryOwnersOn(pool, broker.agency_id));
  if (!write && !ask) return EMPTY;
  // Developer units are filled from the project's own lists, not by the broker.
  const scope = `u.agency_id = $1 AND u.status = 'active' AND ${Vis.units("u")} AND u.inventory_type IS DISTINCT FROM 'developer_model' AND u.is_primary_developer IS NOT TRUE
        AND ($2::uuid IS NULL OR u.broker_id = $2)${entry ? " AND u.is_private IS NOT TRUE" : ""}`;
  const mine = manager || entry ? null : broker.id;
  const { rows: per } = await pool.query(
    `SELECT u.broker_id AS id, b.name,
            count(*) FILTER (WHERE $3 AND ${OwnerConfirm.dueSql("$5")})::int AS confirm,
            count(*) FILTER (WHERE $4 AND ${NO_PHOTOS})::int AS photos,
            count(*) FILTER (WHERE $4 AND ${NO_DETAILS})::int AS details
       FROM listings u LEFT JOIN brokers b ON b.id = u.broker_id AND b.agency_id = u.agency_id
      WHERE ${scope} GROUP BY 1, 2 ORDER BY b.name`,
    [broker.agency_id, mine, ask, write, OwnerConfirm.DUE_DAYS]
  );
  const total = (k) => per.filter((r) => !brokerId || r.id === brokerId).reduce((n, r) => n + r[k], 0);
  const list = async (k, where) => ({
    total: total(k),
    rows: total(k)
      ? (
          await pool.query(
            `SELECT u.code, u.property_type, u.compound, b.name AS broker, ${Object.entries(LACKS).map(([key, sql]) => `${sql} AS "${key}"`).join(", ")}
               FROM listings u LEFT JOIN brokers b ON b.id = u.broker_id AND b.agency_id = u.agency_id
              WHERE ${scope} AND ${where} ORDER BY u.created_at DESC LIMIT ${LIMIT}`,
            [broker.agency_id, brokerId || mine]
          )
        ).rows.map((r) => ({ code: r.code, property_type: r.property_type, compound: r.compound, broker: manager ? r.broker : null, missing: k === "details" ? Object.keys(LACKS).filter((key) => r[key]) : [] }))
      : []
  });
  const [photos, details] = await Promise.all([list("photos", NO_PHOTOS), list("details", NO_DETAILS)]);
  return { confirm: total("confirm"), photos, details, brokers: manager ? per.filter((r) => r.id && r.name && r.confirm + r.photos + r.details > 0) : [] };
}

module.exports = { pickBroker, listFor };
