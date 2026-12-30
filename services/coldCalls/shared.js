// services/coldCalls/shared.js — part of services/coldCalls.js (moved unchanged; use services/coldCalls.js from outside).
"use strict";



/** SQL: is slot `n` of row alias `r` callable — present, not wrong, not do-not-contact, not paused for a removal request. */
const slotOk = (r, n, phone, wrong) => `${r}.${phone} IS NOT NULL AND NOT ${r}.${wrong}
    AND NOT EXISTS (SELECT 1 FROM cold_call_do_not_contact d WHERE d.agency_id = ${r}.agency_id AND d.phone_e164 = ${r}.${phone})
    AND NOT EXISTS (SELECT 1 FROM cold_call_removal_requests q WHERE q.agency_id = ${r}.agency_id AND q.row_id = ${r}.id AND q.slot = ${n} AND q.status = 'pending')`;

/** SQL for the number to dial on row alias `r`: 1, 2, or NULL when neither is callable. */
const callSlotSql = (r) => `CASE WHEN ${slotOk(r, 1, "phone_e164", "phone1_wrong")} THEN 1 WHEN ${slotOk(r, 2, "phone2_e164", "phone2_wrong")} THEN 2 END`;

const TERMINAL_STATUSES = ["existing_lead", "converted", "need_unit", "unit_collected"];

/** The user-facing error for a file the parsers refused. */
const importErrorCode = (err) => {
  if (err?.code === "TOO_MANY_ROWS") return "cold_call_too_many_rows";
  if (err?.code === "TOO_LARGE") return "cold_call_file_too_large";
  if (err?.code === "EMPTY_FILE") return "cold_call_file_empty";
  if (err?.code === "NO_HEADER" || err?.code === "NO_PHONE_COLUMN") return "cold_call_no_phone_column";
  return "cold_call_file_unreadable";
};

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const clean = (v, max) => {
  const s = String(v ?? "").replace(/\s+/g, " ").trim();
  return s ? s.slice(0, max) : null;
};

const L = (b, ar, en) => (b?.preferred_lang === "en" ? en : ar);

function publishEvent(pool, evt) {
  try {
    const LiveEvents = require("../../lib/liveEvents");
    if (typeof LiveEvents.publish === "function") {
      LiveEvents.publish(pool, evt).catch(() => {});
    }
  } catch {
    // lib/liveEvents is wired in Task 6
  }
}

module.exports = { slotOk, callSlotSql, TERMINAL_STATUSES, importErrorCode, UUID_RE, clean, L, publishEvent };
