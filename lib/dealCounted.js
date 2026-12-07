"use strict";

// ONE rule for "a deal counts": primary = signed; resale and rent = fully collected (status 'paid').
// Pending, finance drafts and cancelled never count. A NULL market is treated as resale (the rest of the code does too).
// Dates: signed_at (primary) / collected_at (resale, rent) place the deal in a Cairo-day period.

function counted(a = "d") {
  return `(NOT ${a}.finance_draft AND CASE WHEN ${a}.market = 'primary'
    THEN ${a}.status IN ('signed', 'paid') AND ${a}.signed_at IS NOT NULL
    ELSE ${a}.status = 'paid' AND ${a}.collected_at IS NOT NULL END)`;
}

function countedAt(a = "d") {
  return `(CASE WHEN ${a}.market = 'primary' THEN ${a}.signed_at ELSE ${a}.collected_at END)`;
}

/** counted + inside [$from, $to) — pass the SQL placeholders. */
function countedIn(a, from, to) {
  return `${counted(a)} AND ${countedAt(a)} >= ${from} AND ${countedAt(a)} < ${to}`;
}

/** The two dates a status move leaves on the deal; going back or cancelling clears them. */
function statusDates(status, prev, now = new Date()) {
  const at = now.toISOString();
  const signed = status === "signed" || status === "paid";
  return { signed_at: signed ? prev?.signed_at || at : null, collected_at: status === "paid" ? prev?.collected_at || at : null };
}

module.exports = { counted, countedAt, countedIn, statusDates };
