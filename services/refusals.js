// services/refusals.js — The units a client refused and why, from the shortlist, the showings and the dismissed matches.
// Nothing new is stored: domain/refusals.js turns this into the line a match shows.
"use strict";

const Vis = require("../lib/visibility");

const LIMIT = 50;
const REASON = { price: "price", installment: "payment", payment: "payment", location: "location", size: "size", delivery: "delivery" };

/** @returns {Promise<{ reason: string|null, unit: object }[]>} newest first; the client's last word on a unit wins (liked later = not refused). */
async function forLead(pool, agencyId, leadId) {
  const { rows } = await pool.query(
    `WITH said AS (
       SELECT s.listing_id, s.answer = 'no' AS refused, s.reason, s.updated_at AS at
         FROM shortlist_answers s JOIN compare_links c ON c.token_hash = s.token_hash AND c.agency_id = s.agency_id
        WHERE s.agency_id = $1 AND c.lead_id = $2
       UNION ALL
       SELECT m.listing_id, TRUE, m.dismiss_reason, m.updated_at FROM lead_matches m WHERE m.agency_id = $1 AND m.lead_id = $2 AND m.status = 'dismissed'
       UNION ALL
       SELECT v.listing_id, e.data->>'reaction' NOT IN ('liked', 'offer'), e.data->>'reaction', e.created_at
         FROM lead_events e JOIN viewings v ON v.agency_id = e.agency_id AND v.lead_id = e.lead_id AND v.id::text = e.data->>'viewing_id'
        WHERE e.agency_id = $1 AND e.lead_id = $2 AND e.kind = 'follow_up_done' AND e.data->>'kind' = 'viewing' AND e.data->>'reaction' IS NOT NULL AND e.undone_at IS NULL
     ), last AS (SELECT DISTINCT ON (listing_id) * FROM said WHERE listing_id IS NOT NULL ORDER BY listing_id, at DESC, (reason IS NULL))
     SELECT last.reason AS said_reason, l.id, l.code, l.listing_type, l.property_type, l.price_value, l.area_value, l.compound, l.district, l.is_ready, l.delivery_year, l.details
       FROM last JOIN listings l ON l.id = last.listing_id AND l.agency_id = $1 AND ${Vis.units("l")}
      WHERE last.refused AND l.status <> 'deleted' ORDER BY last.at DESC LIMIT ${LIMIT}`,
    [agencyId, leadId]
  );
  return rows.map(({ said_reason: said, ...unit }) => ({ reason: REASON[said] || null, unit }));
}

module.exports = { forLead };
