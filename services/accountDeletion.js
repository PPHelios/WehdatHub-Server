// services/accountDeletion.js — A person asks to delete their own account from the app or the website (Google Play and
// App Store rules: deletion must start inside the app). Nothing is erased on the spot:
//  - a member (broker, team lead, manager, data entry, admin) is deactivated at once (services/brokers.js: signed out
//    everywhere, devices dropped, their leads go to the managers) and the request is kept for the CRM owner, who erases
//    the account within 30 days and confirms by email (the Privacy Policy's process);
//  - the agency owner's request is for the whole agency: nothing changes until the CRM owner confirms it with them by email,
//    because the agency's units and clients belong to the agency and its other members still work in it.
// The agency's own data (units, leads, deals) stays with the agency in both cases.
"use strict";

const Brokers = require("./brokers");
const ErrorReports = require("../lib/errorReports");
const { isAgencyOwner } = require("../lib/authz");

/** The word the person types (or the app sends) to confirm; Arabic or English. */
const CONFIRM_WORDS = ["DELETE", "حذف"];
const confirmed = (word) => CONFIRM_WORDS.includes(String(word || "").trim().toUpperCase());

/** "agency" for the agency owner, "account" for everyone else. */
const scopeOf = (broker) => (isAgencyOwner(broker) ? "agency" : "account");

/**
 * Records the request and, for a member, deactivates the account. Refused while the test number acts as someone else or
 * views another agency. Returns { ok, scope, already } | { error: "confirm" | "acting" | "not_found" }.
 */
async function requestDeletion(pool, broker, { source, confirm, now = new Date() } = {}) {
  if (!broker?.id || !broker.agency_id) return { error: "not_found" };
  if (broker.test_real || broker.view_of) return { error: "acting" };
  if (!confirmed(confirm)) return { error: "confirm" };
  const scope = scopeOf(broker);
  const src = source === "app" ? "app" : "web";
  const { rows: open } = await pool.query(
    "SELECT id FROM account_deletion_requests WHERE broker_id = $1 AND handled_at IS NULL LIMIT 1",
    [broker.id]
  );
  const already = Boolean(open[0]);
  if (!already) {
    await pool.query(
      "INSERT INTO account_deletion_requests (agency_id, broker_id, scope, source, created_at) VALUES ($1, $2, $3, $4, $5)",
      [broker.agency_id, broker.id, scope, src, now.toISOString()]
    );
  }
  if (scope === "account") {
    const out = await Brokers.deactivateBroker(pool, { agencyId: broker.agency_id, brokerId: broker.id, actorId: broker.id, now });
    if (out.error) return out;
    require("../lib/workspace").forget(broker.agency_id);
  }
  if (!already) {
    const { rows } = await pool.query("SELECT name FROM agencies WHERE id = $1", [broker.agency_id]);
    ErrorReports.alertOwner(
      [
        scope === "agency" ? "🗑️ Agency deletion request (owner)" : "🗑️ Account deletion request (account deactivated)",
        [broker.name, broker.role, rows[0]?.name].filter(Boolean).join(" · "),
        broker.phone_number ? `📞 ${broker.phone_number}` : null,
        `From: ${src}. Erase within 30 days; contact them on their mobile to confirm.`
      ].filter(Boolean).join("\n"),
      { category: "security", pool }
    ).catch(() => {});
  }
  return { ok: true, scope, already };
}

module.exports = { requestDeletion, scopeOf, CONFIRM_WORDS };
