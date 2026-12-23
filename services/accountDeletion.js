// services/accountDeletion.js — A person asks to delete their own account from the app or the website (Google Play and
// App Store rules: deletion must start and finish there, with no call or email needed):
//  - a member (broker, team lead, manager, data entry, admin) is deactivated at once (services/brokers.js: signed out
//    everywhere, devices dropped, their leads go to the managers);
//  - a one-person account closes at once the same way, with everything in it;
//  - the owner of an agency with a team confirms with a sign-in code sent to them; nothing changes in the agency on the spot,
//    because other people still work in it.
// Each confirmed request (confirmed_at) is kept for the CRM owner, who erases the data within 30 days (the Privacy Policy's process).
// A member's units, leads and deals stay with the agency.
"use strict";

const Brokers = require("./brokers");
const ErrorReports = require("../lib/errorReports");
const WebAuth = require("../lib/webAuth");
const LoginCodes = require("../lib/loginCodes");
const RateLimit = require("../lib/rateLimit");
const { withTransaction } = require("../lib/db");
const { isAgencyOwner } = require("../lib/authz");
const { t } = require("../lib/copy");

/** The word the person types (or the app sends) to confirm; Arabic or English. */
const CONFIRM_WORDS = ["DELETE", "حذف"];
const confirmed = (word) => CONFIRM_WORDS.includes(String(word || "").trim().toUpperCase());

/** "solo" for a one-person account, "agency" for the owner of an agency with a team, "account" for everyone else. */
async function scopeOf(pool, broker) {
  if (!isAgencyOwner(broker)) return "account";
  const { rows } = await pool.query("SELECT count(*)::int AS n FROM brokers WHERE agency_id = $1 AND is_active AND id <> $2", [broker.agency_id, broker.id]);
  return rows[0].n ? "agency" : "solo";
}

/** Sends the owner of an agency the code that confirms its deletion: { ok, requestId, codeMinutes } | { error: "acting" | "not_needed" | "too_many" | "code_not_sent" }. */
async function sendCode(pool, broker, { ip = null } = {}) {
  if (broker.test_real || broker.view_of) return { error: "acting" };
  if ((await scopeOf(pool, broker)) !== "agency") return { error: "not_needed" };
  const gate = await RateLimit.hit(pool, `delete_code:broker:${broker.id}`, RateLimit.LIMITS.loginRequestPhone);
  if (!gate.allowed) return { error: "too_many", retryAfterSec: gate.retryAfterSec };
  const requestId = LoginCodes.newRequestId();
  const code = await WebAuth.issueLoginCode(pool, broker, { requestId, ip });
  const sent = await require("../lib/dispatcher").notifyPreferred(broker, t("delete_agency_code", broker.preferred_lang || "ar", { code, minutes: WebAuth.LOGIN_CODE_TTL_MINUTES }), { pool, kind: "web_login_link", action: "sign_in" });
  return sent ? { ok: true, requestId, codeMinutes: WebAuth.LOGIN_CODE_TTL_MINUTES } : { error: "code_not_sent" };
}

/** A one-person account closes: signed out everywhere and switched off, unless somebody joined meanwhile. */
const closeSolo = (pool, broker, now) =>
  withTransaction(pool, async (client) => {
    await client.query("SELECT 1 FROM agencies WHERE id = $1 FOR UPDATE", [broker.agency_id]);
    if ((await scopeOf(client, broker)) !== "solo") return { error: "changed" };
    await Brokers.signOut(client, broker.id, now);
    return { ok: true };
  });

/**
 * Records the request and closes a member's or a one-person account. The owner of an agency with a team also gives the code
 * from sendCode (code, requestId); without one the request is only noted as waiting for it (what older apps send).
 * Refused while the test number acts as someone else or views another agency.
 * Returns { ok, scope, confirmed, already } | { error: "confirm" | "acting" | "not_found" | "changed" | "invalid_code" | "too_many" }.
 */
async function requestDeletion(pool, broker, { source, confirm, code = null, requestId = null, now = new Date() } = {}) {
  if (!broker?.id || !broker.agency_id) return { error: "not_found" };
  if (broker.test_real || broker.view_of) return { error: "acting" };
  if (!confirmed(confirm)) return { error: "confirm" };
  const scope = await scopeOf(pool, broker);
  const src = source === "app" ? "app" : "web";
  const withCode = scope === "agency" && Boolean(code);
  if (withCode) {
    const v = await LoginCodes.verifyRequested(pool, { broker, code, requestId });
    if (v.limited) return { error: "too_many", retryAfterSec: v.limited.retryAfterSec };
    if (!v.ok) return { error: "invalid_code" };
  }
  const done = scope !== "agency" || withCode;
  if (scope === "solo") {
    const out = await closeSolo(pool, broker, now);
    if (out.error) return out;
  } else if (scope === "account") {
    const out = await Brokers.deactivateBroker(pool, { agencyId: broker.agency_id, brokerId: broker.id, actorId: broker.id, now });
    if (out.error) return out;
  }
  if (scope !== "agency") require("../lib/workspace").forget(broker.agency_id);
  const { rows: open } = await pool.query(
    "SELECT id, confirmed_at FROM account_deletion_requests WHERE broker_id = $1 AND handled_at IS NULL ORDER BY created_at DESC LIMIT 1",
    [broker.id]
  );
  const already = Boolean(open[0]) && (Boolean(open[0].confirmed_at) || !done);
  if (!open[0]) {
    await pool.query(
      "INSERT INTO account_deletion_requests (agency_id, broker_id, scope, source, created_at, confirmed_at) VALUES ($1, $2, $3, $4, $5, $6)",
      [broker.agency_id, broker.id, scope === "account" ? "account" : "agency", src, now.toISOString(), done ? now.toISOString() : null]
    );
  } else if (done && !open[0].confirmed_at) {
    await pool.query("UPDATE account_deletion_requests SET confirmed_at = $2 WHERE id = $1", [open[0].id, now.toISOString()]);
  }
  if (!already) {
    const { rows } = await pool.query("SELECT name FROM agencies WHERE id = $1", [broker.agency_id]);
    ErrorReports.alertOwner(
      [
        { solo: "🗑️ Account deletion (one-person account, closed)", account: "🗑️ Account deletion request (account deactivated)", agency: done ? "🗑️ Agency deletion confirmed by its owner with a code" : "🗑️ Agency deletion asked for, not confirmed with a code yet" }[scope],
        [broker.name, broker.role, rows[0]?.name].filter(Boolean).join(" · "),
        broker.phone_number ? `📞 ${broker.phone_number}` : null,
        `From: ${src}. ${done ? `Erase ${scope === "account" ? "their account data" : "the whole account and its data"} by ${new Date(now.getTime() + 30 * 86400000).toISOString().slice(0, 10)}.` : "Erase nothing until it is confirmed."}`
      ].filter(Boolean).join("\n"),
      { category: "security", pool }
    ).catch(() => {});
  }
  return { ok: true, scope, confirmed: done, already };
}

module.exports = { requestDeletion, sendCode, scopeOf, CONFIRM_WORDS };
