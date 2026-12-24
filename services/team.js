// services/team.js — Managers run their team from the website (5.5): invite a broker (name, mobile, role) and hand them
// a one-time Telegram start link (lib/tgLink.js, 7 days), issue a fresh link to someone not linked yet, deactivate or
// bring back a broker. Every action is the manager's own agency only; a mobile registered with another agency is
// refused, never moved. Admin and owner roles stay with onboarding (npm run onboard).
"use strict";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const Phone = require("../domain/phone");
const { withTransaction } = require("../lib/db");
const TgLink = require("../lib/tgLink");
const Brokers = require("./brokers");
const Leads = require("./leads");
const Billing = require("./billing");
const { MANAGER_ROLES, isAgencyOwner } = require("../lib/authz");
const { getConfig } = require("../config");
const Entitlements = () => require("../lib/entitlements");
const forgetWorkspace = (agencyId) => require("../lib/workspace").forget(agencyId);

const INVITE_ROLES = ["broker", "manager", "data_entry"];
/** Roles a manager can add a member as (a team lead too; changeRole keeps INVITE_ROLES: a team lead is made through setTeamLeadRole). */
const ADD_ROLES = [...INVITE_ROLES, "team_lead"];
const isManager = (b) => MANAGER_ROLES.includes(String(b?.role || "").toLowerCase());
const TOP_ROLES = ["admin", "owner"];
const mayActOn = (actor, target) => require("../lib/authz").mayActOnMember(actor, target);

/** The agency's brokers with what the team page shows (no client data): active by name, then former brokers, longest gone last. Never deleted. */
async function listTeam(pool, manager) {
  if (!isManager(manager)) return null;
  const { rows } = await pool.query(
    `SELECT b.id, b.name, b.role, b.is_active, b.phone_number, b.former_phone, b.preferred_lang, b.last_active_at, b.telegram_linked_at,
            b.away_until, b.deactivated_at, b.notify_prefs, b.target_deals, b.target_commission, b.commission_rate_pct, b.can_record_money, b.team_lead_id, b.avatar_path, (b.telegram_chat_id IS NOT NULL) AS telegram,
            (SELECT max(t.expires_at) FROM telegram_link_tokens t WHERE t.broker_id = b.id AND t.used_at IS NULL AND t.expires_at > NOW()) AS link_until
       FROM brokers b WHERE b.agency_id = $1
      ORDER BY b.is_active DESC, CASE WHEN b.is_active THEN b.name END, b.deactivated_at DESC NULLS LAST, b.name`,
    [manager.agency_id]
  );
  // canManage: the clients hide the actions the server would refuse (services: mayActOn).
  return rows.map((r) => ({ ...r, canManage: r.id !== manager.id && mayActOn(manager, r) }));
}

/**
 * The team board: each active member with open, overdue and due-today leads (counts only cover leads this person may see). A manager
 * sees everyone, a team lead themselves and their own team; anyone else gets null. Used by the app (GET /team) and the website's Team page.
 */
async function teamBoard(pool, broker) {
  const manager = isManager(broker);
  if (!manager && String(broker?.role || "").toLowerCase() !== "team_lead") return null;
  const Vis = require("../lib/visibility");
  const Stages = require("../domain/leadStages");
  const { hidesAvatar } = require("../domain/avatars");
  const members = (
    await pool.query(
      // A switched-off team lead leads nobody: their brokers read as "no team". The row is kept, so undo brings the team back.
      `SELECT id, name, role, away_until, avatar_path,
              (SELECT t.id FROM brokers t WHERE t.id = brokers.team_lead_id AND t.is_active) AS team_lead_id
         FROM brokers
        WHERE agency_id = $1 AND is_active AND ($2::boolean OR id = $3 OR team_lead_id = $3)
        ORDER BY (id = $3) DESC, name`,
      [broker.agency_id, manager, broker.id]
    )
  ).rows;
  const ids = members.map((m) => m.id);
  const counts = new Map(
    (
      await pool.query(
        `SELECT l.assigned_broker_id AS id,
                count(*) FILTER (WHERE l.stage NOT IN ${Stages.CLOSED_SQL})::int AS open,
                count(*) FILTER (WHERE l.stage NOT IN ${Stages.CLOSED_SQL} AND COALESCE(l.follow_up_kind, 'call') = 'call' AND l.follow_up_status = 'open' AND l.next_follow_up_at < now())::int AS overdue,
                count(*) FILTER (WHERE l.follow_up_status = 'open' AND l.next_follow_up_at >= now() AND l.next_follow_up_at < now() + interval '1 day')::int AS soon
           FROM leads l WHERE ${Vis.leads("l")} AND l.agency_id = $1 AND l.assigned_broker_id = ANY($2::uuid[]) GROUP BY l.assigned_broker_id`,
        [broker.agency_id, ids]
      )
    ).rows.map((r) => [r.id, r])
  );
  return members.map((m) => {
    const c = counts.get(m.id) || {};
    const away = m.away_until && new Date(m.away_until) > new Date();
    return { id: m.id, name: m.name, role: m.role, canManage: manager && m.id !== broker.id && mayActOn(broker, m), teamLeadId: m.team_lead_id || null, avatarUrl: hidesAvatar(m.role) ? null : require("../lib/supabase").photoUrl(m.avatar_path), me: m.id === broker.id, away: Boolean(away), open: c.open || 0, overdue: c.overdue || 0, soon: c.soon || 0 };
  });
}

/**
 * A start link for one of the manager's brokers: { url, broker } or { error }. Never for someone already on Telegram
 * (tapping a link moves the account to whoever taps it) and never for a role above the manager's.
 */
async function startLinkFor(pool, manager, brokerId, { username = getConfig().telegram.botUsername } = {}) {
  if (!isManager(manager)) return { error: "forbidden" };
  const { rows } = await pool.query("SELECT id, agency_id, name, role, phone_number, is_active, telegram_chat_id FROM brokers WHERE id = $1 AND agency_id = $2", [brokerId, manager.agency_id]);
  const broker = rows[0];
  if (!broker) return { error: "not_found" };
  // Rank first, so a manager learns nothing more about a member they may not act on.
  if (!mayActOn(manager, broker)) return { error: "rank" };
  if (!TgLink.startLink(username, "x")) return { error: "no_bot" };
  if (!broker.is_active) return { error: "inactive" };
  if (broker.telegram_chat_id) return { error: "linked" };
  return { url: TgLink.startLink(username, await TgLink.issueLinkToken(pool, broker)), broker };
}

// Keep the seat check and the write in the same transaction as other seat changes.
function withSeatLock(pool, agencyId, work) {
  return withTransaction(pool, async (client) => {
    await client.query("SELECT 1 FROM agencies WHERE id = $1 FOR UPDATE", [agencyId]);
    return work(client);
  });
}

/**
 * Gives a suspended member's number back: it moves to former_phone, Telegram is unlinked, name and history stay. That record can
 * never be restored or undone afterwards (number_moved).
 */
async function releaseNumber(client, brokerId) {
  await client.query(
    `UPDATE brokers SET former_phone = phone_number, phone_number = NULL, telegram_user_id = NULL, telegram_chat_id = NULL, telegram_linked_at = NULL
      WHERE id = $1 AND NOT is_active AND phone_number IS NOT NULL`,
    [brokerId]
  );
  await client.query("UPDATE telegram_link_tokens SET used_at = NOW() WHERE broker_id = $1 AND used_at IS NULL", [brokerId]);
}

/**
 * Adds a member to the manager's agency and returns their start link. A number that belonged to one of ours who left returns
 * { error: "former_member", name } until input.samePerson says: true brings that person back with no old access, false starts a
 * new member and releases the number from the old record. A number freed by someone who left another agency joins as new here.
 * @param {Object} input - { name, phone, role, lang, samePerson }
 * @returns {Promise<{ ok: true, broker, url, created } | { error, name? }>}
 */
async function invite(pool, manager, input = {}, opts = {}) {
  if (!isManager(manager)) return { error: "forbidden" };
  const name = String(input.name || "").trim().slice(0, 80);
  const digits = Phone.normalizePhone(input.phone);
  const role = ADD_ROLES.includes(String(input.role || "broker")) ? String(input.role || "broker") : null;
  if (!name) return { error: "name" };
  if (!digits || !Phone.isEgyptMobile(digits)) return { error: "phone" };
  if (!role) return { error: "role" };
  // Below the agency tier only some roles exist (domain/segments.js inviteRolesFor): a role the plan has no use for is an upgrade line.
  if (!(await Entitlements().inviteRoles(pool, manager, ADD_ROLES)).includes(role)) return { error: "plan_feature" };
  // Only the agency owner adds managers; managers add brokers.
  if (role === "manager" && !isAgencyOwner(manager)) return { error: "forbidden" };
  const lang = input.lang === "en" ? "en" : "ar";
  const same = input.samePerson === true || input.samePerson === "1" || input.samePerson === "true" ? true
    : input.samePerson === false || input.samePerson === "0" || input.samePerson === "false" ? false : null;
  const result = await withSeatLock(pool, manager.agency_id, async (client) => {
    const { rows: found } = await client.query("SELECT id, agency_id, name, role, is_active FROM brokers WHERE phone_normalized = $1 FOR UPDATE", [digits]);
    let old = found[0] || null;
    if (old && old.agency_id !== manager.agency_id) {
      // Someone who left another agency: the number moves to a new member here; an active one elsewhere stays theirs.
      if (old.is_active) {
        // Their own account is live: nothing moves until they accept (services/teamJoin.js).
        if (!(await Billing.seatAvailable(client, manager.agency_id))) return { error: "seats" };
        return { pending: await require("./teamJoin").createInvite(client, manager, old, { name, role }) };
      }
      await releaseNumber(client, old.id);
      old = null;
    }
    if (old && !mayActOn(manager, old)) return { error: "rank" };
    // Someone already active on the team is never renamed or re-roled by an invite (it only brings back a former member).
    if (old && old.is_active) return { error: "already_member" };
    // A former member of ours: the manager says whether this is the same person before anything changes.
    if (old && same === null) return { error: "former_member", name: old.name };
    if (old && same === false) {
      await releaseNumber(client, old.id);
      old = null;
    }
    // A new or returning member takes a seat; the plan's seats are the ceiling (existing ones are never removed).
    if (!(await Billing.seatAvailable(client, manager.agency_id))) return { error: "seats" };
    if (old) {
      // The same person comes back with the invited role and none of their old access: no money permission, no Telegram, no team.
      await client.query(
        `UPDATE brokers SET name = $2, role = $3, is_active = true, deactivated_at = NULL, can_record_money = false,
                telegram_user_id = NULL, telegram_chat_id = NULL, telegram_linked_at = NULL, team_lead_id = NULL WHERE id = $1`,
        [old.id, name, role]
      );
      await client.query("UPDATE telegram_link_tokens SET used_at = NOW() WHERE broker_id = $1 AND used_at IS NULL", [old.id]);
      await client.query("UPDATE broker_team_history SET to_at = now() WHERE (broker_id = $1 OR team_lead_id = $1) AND to_at IS NULL", [old.id]);
      await client.query("UPDATE brokers SET team_lead_id = NULL WHERE team_lead_id = $1 AND agency_id = $2", [old.id, manager.agency_id]);
      return { brokerId: old.id, created: false };
    }
    const { rows } = await client.query(
      `INSERT INTO brokers (agency_id, phone_number, name, role, preferred_lang, is_active) VALUES ($1, $2, $3, $4, $5, true) RETURNING id`,
      [manager.agency_id, digits, name, role, lang]
    );
    return { brokerId: rows[0].id, created: true };
  });
  if (result.error) return result;
  if (result.pending) return { ok: true, pending: true, broker: { id: null, name, role, phone_number: digits, preferred_lang: lang }, url: result.pending, created: false, noBot: false };
  const { brokerId, created } = result;
  forgetWorkspace(manager.agency_id);
  const link = await startLinkFor(pool, manager, brokerId, opts);
  const { rows: b } = await pool.query("SELECT id, name, role, phone_number, preferred_lang FROM brokers WHERE id = $1", [brokerId]);
  return { ok: true, broker: b[0], url: link.url || null, created, noBot: link.error === "no_bot" };
}

/** Deactivates one of the manager's brokers (never themselves, never a role above theirs); their leads go to the unassigned pool. */
async function deactivate(pool, manager, brokerId, { now = new Date() } = {}) {
  if (!isManager(manager)) return { error: "forbidden" };
  if (!UUID_RE.test(String(brokerId || ""))) return { error: "not_found" };
  if (brokerId === manager.id) return { error: "self" };
  const { rows } = await pool.query("SELECT id, role FROM brokers WHERE id = $1 AND agency_id = $2", [brokerId, manager.agency_id]);
  if (!rows[0]) return { error: "not_found" };
  if (!mayActOn(manager, rows[0])) return { error: "rank" };
  const out = await Brokers.deactivateBroker(pool, { agencyId: manager.agency_id, brokerId, actorId: manager.id, now });
  forgetWorkspace(manager.agency_id);
  return out;
}

/**
 * Undo of a deactivation: the broker is active again (a seat must be free) and gets back the leads that deactivation released
 * (services/leads.js restoreBrokerLeads: not the ones a manager reassigned since). Returns { ok, broker, restored } | { error }.
 */
async function undoDeactivate(pool, manager, brokerId, { now = new Date() } = {}) {
  if (!UUID_RE.test(String(brokerId || ""))) return { error: "not_found" };
  // Read before reactivating: only this suspension's releases come back, never an older one.
  const since = (await pool.query("SELECT deactivated_at FROM brokers WHERE id = $1 AND agency_id = $2", [brokerId, manager.agency_id])).rows[0]?.deactivated_at || null;
  const result = await reactivate(pool, manager, brokerId);
  if (result.error) return result;
  if (!since) return { ...result, restored: 0 };
  const { count } = await Leads.restoreBrokerLeads(pool, manager.agency_id, brokerId, { actorId: manager.id, now, since });
  return { ...result, restored: count };
}

/** Brings a deactivated broker back with the same role (a seat must be free). Their old leads stay with the managers. */
async function reactivate(pool, manager, brokerId) {
  if (!isManager(manager)) return { error: "forbidden" };
  if (!UUID_RE.test(String(brokerId || ""))) return { error: "not_found" };
  const result = await withSeatLock(pool, manager.agency_id, async (client) => {
    const { rows } = await client.query("SELECT id, name, role, is_active, phone_number FROM brokers WHERE id = $1 AND agency_id = $2 FOR UPDATE", [brokerId, manager.agency_id]);
    const b = rows[0];
    if (!b) return { error: "not_found" };
    if (!mayActOn(manager, b)) return { error: "rank" };
    if (b.is_active) return { ok: true, broker: b };
    if (!b.phone_number) return { error: "number_moved" };
    if (!(await Billing.seatAvailable(client, manager.agency_id))) return { error: "seats" };
    await client.query("UPDATE brokers SET is_active = true, deactivated_at = NULL WHERE id = $1", [brokerId]);
    return { ok: true, broker: b };
  });
  if (result.ok) forgetWorkspace(manager.agency_id);
  return result;
}

/**
 * Deletes a suspended member for good, only when the invitation was never used (never themselves, never a role above the
 * actor's). Anyone who used the account, or who still owns deals or listings (the database refuses), stays suspended: { error: "has_records" }.
 */
async function remove(pool, manager, brokerId) {
  if (!isManager(manager)) return { error: "forbidden" };
  if (!UUID_RE.test(String(brokerId || ""))) return { error: "not_found" };
  if (brokerId === manager.id) return { error: "self" };
  const { rows } = await pool.query("SELECT id, name, role, is_active FROM brokers WHERE id = $1 AND agency_id = $2", [brokerId, manager.agency_id]);
  const b = rows[0];
  if (!b) return { error: "not_found" };
  if (!mayActOn(manager, b)) return { error: "rank" };
  if (b.is_active) return { error: "active" };
  // Only an invitation nobody used is erased: once someone linked Telegram, signed in, or has any lead history, saved request or
  // team history, the record stays (suspended), so a saved client request or past work is never lost.
  const { rows: used } = await pool.query(
    `SELECT (b.telegram_linked_at IS NOT NULL OR b.telegram_chat_id IS NOT NULL
             OR EXISTS (SELECT 1 FROM web_sessions s WHERE s.broker_id = b.id)
             OR EXISTS (SELECT 1 FROM lead_events e WHERE e.agency_id = b.agency_id AND e.broker_id = b.id)
             OR EXISTS (SELECT 1 FROM saved_searches q WHERE q.agency_id = b.agency_id AND q.broker_id = b.id)
             OR EXISTS (SELECT 1 FROM broker_team_history h WHERE h.broker_id = b.id OR h.team_lead_id = b.id)) AS used
       FROM brokers b WHERE b.id = $1`,
    [brokerId]
  );
  if (used[0]?.used) return { error: "has_records" };
  forgetWorkspace(manager.agency_id);
  try {
    await pool.query("DELETE FROM brokers WHERE id = $1 AND agency_id = $2 AND NOT is_active", [brokerId, manager.agency_id]);
  } catch (e) {
    if (e && e.code === "23503") return { error: "has_records" };
    throw e;
  }
  return { ok: true, broker: b };
}

/** A member promoted to manager or team lead is no longer under a team lead: the link goes and its history row closes. */
async function leaveTeam(db, agencyId, brokerId) {
  await db.query("UPDATE broker_team_history SET to_at = now() WHERE broker_id = $1 AND agency_id = $2 AND to_at IS NULL", [brokerId, agencyId]);
  await db.query("UPDATE brokers SET team_lead_id = NULL WHERE id = $1 AND agency_id = $2", [brokerId, agencyId]);
}

/** The message a manager sends a new broker from their own WhatsApp: what WehdatHub is and the start link. */
function inviteText(broker, url, agencyName, channels = { whatsapp: false, telegram: true }) {
  const en = broker.preferred_lang === "en";
  const also = appLinks(en);
  const noTelegram = channels.whatsapp ? (en ? "\nNo Telegram? Sign in with WhatsApp instead." : "\nمعندكش تيليجرام؟ ادخل بواتساب.") : "";
  return en
    ? `Hi ${broker.name}! ${agencyName} added you to WehdatHub, the app for your units and clients.\n1. Get the app or open the website:\n${also}\n2. Tap this link to get your sign-in codes on Telegram (works once, for 7 days): ${url}${noTelegram}\n3. Sign in with your mobile number.`
    : `أهلاً ${broker.name}! ${agencyName} ضافك على WehdatHub، تطبيق الوحدات والعملاء.\n1. نزّل التطبيق أو افتح الموقع:\n${also}\n2. دوس على اللينك ده عشان كود الدخول يوصلك على تيليجرام (يشتغل مرة واحدة، لمدة 7 أيام): ${url}${noTelegram}\n3. ادخل برقم موبايلك.`;
}

/** The store links (once both apps are published) and the website, one per line. */
function appLinks(en) {
  const { android, ios } = require("../config").getConfig().appInstall;
  return [...(android ? [`Android: ${android}`, `iPhone: ${ios}`] : []), `${en ? "Website" : "الموقع"}: ${require("../lib/links").appUrl("login")}`].join("\n");
}

/** The message for someone who already has their own account: they sign in and accept. */
function joinText(broker, url, agencyName) {
  return broker.preferred_lang === "en"
    ? `Hi ${broker.name}! ${agencyName} invited you to their team on WehdatHub.\n1. Open this link and sign in with your own number (the link lasts 7 days): ${url}\n2. Read what changes, then accept or decline.`
    : `أهلاً ${broker.name}! ${agencyName} دعاك لفريقهم على WehdatHub.\n1. افتح اللينك ده وادخل برقمك (شغال 7 أيام): ${url}\n2. اقرأ إيه اللي هيتغير، وبعدين اقبل أو ارفض.`;
}

/**
 * The agency owner moves a broker to manager or back. Never their own role, never an admin or owner.
 * Pending private-data requests are not moved here: each approval re-reads the approver's role.
 * @returns {Promise<{ ok: true, broker, from, to } | { error }>}
 */
async function changeRole(pool, owner, brokerId, newRole) {
  if (!isAgencyOwner(owner)) return { error: "forbidden" };
  if (!INVITE_ROLES.includes(String(newRole || ""))) return { error: "role" };
  if (!(await Entitlements().inviteRoles(pool, owner, INVITE_ROLES)).includes(String(newRole))) return { error: "plan_feature" };
  if (brokerId === owner.id) return { error: "self" };
  const { rows } = await pool.query("SELECT id, name, role FROM brokers WHERE id = $1 AND agency_id = $2", [brokerId, owner.agency_id]);
  if (!rows[0]) return { error: "not_found" };
  const from = String(rows[0].role || "").toLowerCase();
  if (TOP_ROLES.includes(from)) return { error: "rank" };
  if (from === newRole) return { error: "same" };
  await pool.query("UPDATE brokers SET role = $2 WHERE id = $1", [brokerId, newRole]);
  if (newRole === "manager") await leaveTeam(pool, owner.agency_id, brokerId);
  return { ok: true, broker: rows[0], from, to: newRole };
}

/**
 * A manager or the owner makes a broker a team lead, or takes the role back. Taking it back clears the team under them.
 * Returns { ok, broker, to } | { error }.
 */
async function setTeamLeadRole(pool, manager, brokerId, on) {
  if (!MANAGER_ROLES.includes(String(manager.role || "").toLowerCase())) return { error: "forbidden" };
  const denied = await Entitlements().assertAllowed(pool, manager, "teamLead");
  if (denied) return denied;
  if (brokerId === manager.id) return { error: "self" };
  const { rows } = await pool.query("SELECT id, name, role FROM brokers WHERE id = $1 AND agency_id = $2", [brokerId, manager.agency_id]);
  if (!rows[0]) return { error: "not_found" };
  const from = String(rows[0].role || "").toLowerCase();
  if (TOP_ROLES.includes(from)) return { error: "rank" };
  // Only the agency owner touches a manager (changeRole is owner-only too).
  if (!isAgencyOwner(manager) && !["broker", "agent", "team_lead"].includes(from)) return { error: "rank" };
  if (on && from === "team_lead") return { error: "same" };
  if (!on && from !== "team_lead") return { error: "same" };
  const to = on ? "team_lead" : "broker";
  await pool.query("UPDATE brokers SET role = $2 WHERE id = $1", [brokerId, to]);
  if (on) await leaveTeam(pool, manager.agency_id, brokerId);
  if (!on) {
    await pool.query("UPDATE broker_team_history SET to_at = now() WHERE team_lead_id = $1 AND agency_id = $2 AND to_at IS NULL", [brokerId, manager.agency_id]);
    await pool.query("UPDATE brokers SET team_lead_id = NULL WHERE team_lead_id = $1 AND agency_id = $2", [brokerId, manager.agency_id]);
  }
  forgetWorkspace(manager.agency_id);
  return { ok: true, broker: rows[0], from, to };
}

/** A manager puts a broker in a team (under a team lead), or takes them out (teamLeadId null). Returns { ok } | { error }. */
async function setTeam(pool, manager, brokerId, teamLeadId) {
  if (!MANAGER_ROLES.includes(String(manager.role || "").toLowerCase())) return { error: "forbidden" };
  const denied = await Entitlements().assertAllowed(pool, manager, "teamLead");
  if (denied) return denied;
  const { rows } = await pool.query("SELECT id, role FROM brokers WHERE id = $1 AND agency_id = $2", [brokerId, manager.agency_id]);
  if (!rows[0]) return { error: "not_found" };
  if (String(rows[0].role || "").toLowerCase() === "team_lead" && teamLeadId) return { error: "team_lead_nested" };
  if (teamLeadId) {
    const lead = (await pool.query("SELECT id FROM brokers WHERE id = $1 AND agency_id = $2 AND is_active AND lower(role) = 'team_lead'", [teamLeadId, manager.agency_id])).rows[0];
    if (!lead) return { error: "team_lead_not_found" };
  }
  // The team history: the old team ends now and the new one starts now (only when the team really changes).
  const cur = (await pool.query("SELECT team_lead_id FROM brokers WHERE id = $1", [brokerId])).rows[0]?.team_lead_id || null;
  if (cur !== (teamLeadId || null)) {
    await pool.query("UPDATE broker_team_history SET to_at = now() WHERE broker_id = $1 AND to_at IS NULL", [brokerId]);
    if (teamLeadId) await pool.query("INSERT INTO broker_team_history (agency_id, broker_id, team_lead_id) VALUES ($1, $2, $3)", [manager.agency_id, brokerId, teamLeadId]);
  }
  await pool.query("UPDATE brokers SET team_lead_id = $2 WHERE id = $1", [brokerId, teamLeadId || null]);
  return { ok: true };
}

/**
 * The agency owner picks how a team below the agency tier works: "shared" (everyone acts as a broker) or "structured" (owner and brokers with the
 * owner's switches). Owner only. Drops the remembered workspace so every screen follows at once. → { ok, style } | { error }.
 */
async function setTeamStyle(pool, owner, style) {
  if (!isAgencyOwner(owner)) return { error: "forbidden" };
  if (!require("../domain/segments").TEAM_STYLES.includes(String(style))) return { error: "style" };
  const ws = await require("../lib/workspace").stateOf(pool, owner.agency_id);
  if (ws.tier !== "team") return { error: "plan_feature" };
  const shared = style === "shared";
  const settings = { team_workflow_configured: true, brokers_see_all_leads: shared, brokers_work_shared_leads: shared };
  await pool.query("UPDATE agencies SET team_style = $2, crm_settings = crm_settings || $3::jsonb WHERE id = $1", [owner.agency_id, String(style), JSON.stringify(settings)]);
  forgetWorkspace(owner.agency_id);
  return { ok: true, style: String(style) };
}

async function setCollaboration(pool, owner, changes) {
  if (!isAgencyOwner(owner)) return { error: "forbidden" };
  const ws = await require("../lib/workspace").stateOf(pool, owner.agency_id);
  if (ws.tier !== "team") return { error: "plan_feature" };
  const settings = {};
  if (typeof changes.brokersWorkSharedLeads === "boolean") settings.brokers_work_shared_leads = changes.brokersWorkSharedLeads;
  if (typeof changes.brokersEditColleagueUnits === "boolean") settings.brokers_edit_colleague_units = changes.brokersEditColleagueUnits;
  if (!Object.keys(settings).length) return { ok: true };
  await require("./audit").recordStrict(pool, { agencyId: owner.agency_id, brokerId: owner.id, action: "team_collaboration", targetType: "agency", targetId: owner.agency_id, payload: settings });
  await pool.query("UPDATE agencies SET crm_settings = crm_settings || $2::jsonb WHERE id = $1", [owner.agency_id, JSON.stringify(settings)]);
  forgetWorkspace(owner.agency_id);
  return { ok: true };
}

module.exports = { setTeamStyle, setCollaboration, INVITE_ROLES, ADD_ROLES, listTeam, teamBoard, startLinkFor, invite, deactivate, undoDeactivate, reactivate, remove, inviteText, joinText, changeRole, setTeamLeadRole, setTeam };
