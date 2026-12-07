"use strict";

// One definition of "a call made" for every window (same rule as services/dashboards.js brokerActivity):
// a 'contacted' event, or a done follow-up that is not a viewing. Undone events never count.
const callEventSql = (e = "e") => `${e}.undone_at IS NULL AND (${e}.kind = 'contacted' OR (${e}.kind = 'follow_up_done' AND ${e}.data->>'kind' IS DISTINCT FROM 'viewing'))`;

module.exports = { callEventSql };
