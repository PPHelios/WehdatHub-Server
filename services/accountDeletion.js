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
const { withTransaction, logOperation } = require("../lib/db");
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
    await require("./billing").cancelPending(client, broker.agency_id);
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
  if (withCode) await require("./billing").cancelPending(pool, broker.agency_id);
  if (!already) {
    const { rows } = await pool.query("SELECT name, store_provider, store_status, store_auto_renew, store_expires_at FROM agencies WHERE id = $1", [broker.agency_id]);
    const ag = rows[0];
    const storeWarn = ag?.store_auto_renew && ["active", "grace", "paused"].includes(ag.store_status) && ag.store_expires_at && new Date(ag.store_expires_at) > now
      ? `Note: has active ${ag.store_provider} auto-renewing subscription — user was instructed to cancel in store settings.`
      : null;
    ErrorReports.alertOwner(
      [
        { solo: "🗑️ Account deletion (one-person account, closed)", account: "🗑️ Account deletion request (account deactivated)", agency: done ? "🗑️ Agency deletion confirmed by its owner with a code" : "🗑️ Agency deletion asked for, not confirmed with a code yet" }[scope],
        [broker.name, broker.role, ag?.name].filter(Boolean).join(" · "),
        broker.phone_number ? `📞 ${broker.phone_number}` : null,
        `From: ${src}. ${done ? `Erase ${scope === "account" ? "their account data" : "the whole account and its data"} by ${new Date(now.getTime() + ERASE_DAYS * 86400000).toISOString().slice(0, 10)}.` : "Erase nothing until it is confirmed."}`,
        storeWarn
      ].filter(Boolean).join("\n"),
      { category: "security", pool }
    ).catch(() => {});
  }
  return { ok: true, scope, confirmed: done, already };
}

const ERASE_DAYS = 30;

/** The open requests for the CRM owner, the nearest due date first: { id, scope, source, agency, person, role, createdAt, confirmedAt, dueAt } (dueAt null: not confirmed with a code yet, erase nothing). */
async function openRequests(db) {
  const { rows } = await db.query(
    `SELECT r.id, r.scope, r.source, a.name AS agency, b.name AS person, b.role, r.created_at AS "createdAt", r.confirmed_at AS "confirmedAt",
            r.confirmed_at + make_interval(days => $1) AS "dueAt"
       FROM account_deletion_requests r LEFT JOIN agencies a ON a.id = r.agency_id LEFT JOIN brokers b ON b.id = r.broker_id
      WHERE r.handled_at IS NULL ORDER BY r.confirmed_at NULLS LAST, r.created_at LIMIT 200`,
    [ERASE_DAYS]
  );
  return rows;
}

/** Returns the active auto-renewing store provider ("play_store" | "app_store") for an agency, or null. */
async function activeStoreProvider(pool, agencyId, now = new Date()) {
  if (!agencyId) return null;
  const { rows } = await pool.query(
    "SELECT store_provider, store_status, store_auto_renew, store_expires_at FROM agencies WHERE id = $1",
    [agencyId]
  );
  const ag = rows[0];
  return ag?.store_auto_renew &&
    ["active", "grace", "paused"].includes(ag.store_status) &&
    ag.store_expires_at &&
    new Date(ag.store_expires_at) > now
    ? ag.store_provider
    : null;
}

// Kept when an agency is erased: the money it paid (without proofs) and the deletion request itself.
const KEEP = new Set(["agencies", "payments", "agency_months", "account_deletion_requests"]);
const PHOTOS = [["listing_images", "url"], ["project_images", "url"], ["brokers", "avatar_path"]];

/** Deletes every row of the agency (any table with agency_id) and blanks its name and contacts. Returns the stored files to remove. */
async function eraseAgency(pool, agencyId) {
  return withTransaction(pool, async (client) => {
    const { rows: ag } = await client.query("SELECT logo_url FROM agencies WHERE id = $1 FOR UPDATE", [agencyId]);
    const files = [];
    if (ag[0]?.logo_url) files.push(ag[0].logo_url);
    for (const [table, column] of PHOTOS) {
      const { rows } = await client.query(`SELECT x.${column} AS file FROM ${table} x WHERE x.agency_id = $1`, [agencyId]);
      files.push(...rows.map((r) => r.file).filter(Boolean));
    }
    await client.query("DELETE FROM payment_proofs WHERE payment_id IN (SELECT id FROM payments WHERE agency_id = $1)", [agencyId]);
    const { rows: tables } = await client.query(
      `SELECT c.table_name AS name FROM information_schema.columns c JOIN information_schema.tables t ON t.table_schema = c.table_schema AND t.table_name = c.table_name
        WHERE c.table_schema = 'public' AND c.column_name = 'agency_id' AND t.table_type = 'BASE TABLE'`
    );
    // Some rows hold others in place: go round until every table is empty of this agency.
    let left = tables.map((t) => t.name).filter((n) => !KEEP.has(n));
    while (left.length) {
      const stuck = [];
      let why = null;
      for (const name of left) {
        await client.query("SAVEPOINT erase");
        try {
          await client.query(`DELETE FROM "${name}" WHERE agency_id = $1`, [agencyId]);
          await client.query("RELEASE SAVEPOINT erase");
        } catch (err) {
          await client.query("ROLLBACK TO SAVEPOINT erase");
          stuck.push(name);
          why = err;
        }
      }
      if (stuck.length === left.length) throw why;
      left = stuck;
    }
    await client.query(
      "UPDATE agencies SET name = 'Deleted agency', slug = 'deleted-' || substr(id::text, 1, 8), phone = NULL, logo_url = NULL, crm_settings = '{}'::jsonb, updated_at = now() WHERE id = $1",
      [agencyId]
    );
    return files;
  });
}

/** One member's own account: the name and every way to reach them go; their work stays with the agency. Returns the stored files to remove. */
async function eraseMember(db, brokerId) {
  const { rows } = await db.query("SELECT avatar_path FROM brokers WHERE id = $1", [brokerId]);
  await db.query(
    `UPDATE brokers SET name = 'Deleted user', phone_number = 'deleted-' || substr(id::text, 1, 12), contact_phone = NULL, telegram_user_id = NULL, telegram_chat_id = NULL,
            avatar_path = NULL, is_active = false WHERE id = $1`,
    [brokerId]
  );
  return rows[0]?.avatar_path ? [rows[0].avatar_path] : [];
}

/**
 * The platform owner closes a request. A confirmed one is erased first, for good; one never confirmed only leaves the list.
 * { ok, erased } | { error: "not_found" | "own_agency" }.
 */
async function markHandled(db, owner, id, { now = new Date() } = {}) {
  const { rows: open } = await db.query("SELECT agency_id, broker_id, scope, confirmed_at FROM account_deletion_requests WHERE id = $1 AND handled_at IS NULL", [id]);
  if (!open[0]) return { error: "not_found" };
  const r = open[0];
  let erased = false;
  if (r.confirmed_at && r.scope === "agency" && r.agency_id) {
    const mine = [owner.id, ...require("./dashboards").ownerIds()];
    const { rows } = await db.query("SELECT 1 FROM brokers WHERE agency_id = $1 AND id = ANY($2::uuid[])", [r.agency_id, mine]);
    if (rows[0]) return { error: "own_agency" };
    const files = await eraseAgency(db, r.agency_id);
    await require("../lib/supabase").deleteStorageFiles(files).catch((err) => console.warn("Erase files failed:", err.message));
    erased = true;
  } else if (r.confirmed_at && r.broker_id) {
    const files = await eraseMember(db, r.broker_id);
    if (files.length) await require("../lib/supabase").deleteStorageFiles(files).catch((err) => console.warn("Erase files failed:", err.message));
    erased = true;
  }
  const { rows } = await db.query("UPDATE account_deletion_requests SET handled_at = $2 WHERE id = $1 AND handled_at IS NULL RETURNING agency_id, scope", [id, now.toISOString()]);
  if (!rows[0]) return { error: "not_found" };
  logOperation(db, { agency_id: null, broker_id: owner.id, operation_type: "owner_deletion", status: "success", metadata: { request: id, scope: rows[0].scope } });
  return { ok: true, erased };
}

module.exports = { ERASE_DAYS, openRequests, markHandled, requestDeletion, sendCode, scopeOf, activeStoreProvider, CONFIRM_WORDS };
