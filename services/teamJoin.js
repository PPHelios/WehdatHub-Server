// services/teamJoin.js — Moving between workspaces by consent: an invite to a number with its own account, accepting it
// (keeping the old data apart, or moving units, owners and leads over) and leaving a team.
"use strict";

const crypto = require("crypto");
const Billing = require("./billing");
const Brokers = require("./brokers");
const Leads = require("./leads");
const Credits = require("./credits");
const UnitOwners = require("./unitOwners");
const Links = require("../lib/links");
const { nextUnitCode } = require("../lib/listingStore");
const { withTransaction } = require("../lib/db");

const TTL_MS = 7 * 86400000;
const sha256 = (s) => crypto.createHash("sha256").update(String(s)).digest("hex");
const forget = (agencyId) => {
  require("../lib/planGuard").forget(agencyId);
  require("../lib/workspace").forget(agencyId);
};

/** Stores a waiting invite (replacing an earlier open one) and returns the page the person accepts it on. */
async function createInvite(client, manager, invitee, { name, role }, now = new Date()) {
  const token = crypto.randomBytes(24).toString("base64url");
  await client.query("UPDATE team_invites SET decided_at = $3, outcome = 'replaced' WHERE agency_id = $1 AND broker_id = $2 AND decided_at IS NULL", [manager.agency_id, invitee.id, now.toISOString()]);
  await client.query(
    "INSERT INTO team_invites (agency_id, invited_by, broker_id, name, role, token_hash, expires_at) VALUES ($1, $2, $3, $4, $5, $6, $7)",
    [manager.agency_id, manager.id, invitee.id, name, role, sha256(token), new Date(now.getTime() + TTL_MS).toISOString()]
  );
  return Links.appUrl("join", { t: token });
}

/** Safe public preview info for a live, non-suspended invite (for link preview crawlers only; never phone/ids/counts). */
async function preview(db, token, { now = new Date() } = {}) {
  if (!token || String(token).length < 16 || String(token).length > 80) return null;
  const { rows } = await db.query(
    `SELECT a.name AS team_name, a.logo_url AS team_logo_url, i.role
       FROM team_invites i JOIN agencies a ON a.id = i.agency_id
      WHERE i.token_hash = $1 AND i.decided_at IS NULL AND i.expires_at > $2
        AND a.crm_settings->>'suspended_at' IS NULL`,
    [sha256(token), now.toISOString()]
  );
  const r = rows[0];
  if (!r) return null;
  return {
    teamName: r.team_name || null,
    logoUrl: r.team_logo_url ? require("../lib/supabase").photoUrl(r.team_logo_url) : null,
    role: r.role || null
  };
}

/**
 * What accepting would do for this signed-in person. { ok, invite, teamName, paid, members, units, leads } or
 * { error: invalid | wrong_account | leave_first | contact_support | has_members }.
 */
async function situation(db, token, broker, { now = new Date(), lock = false } = {}) {
  const { rows } = await db.query(
    `SELECT i.*, a.name AS team_name FROM team_invites i JOIN agencies a ON a.id = i.agency_id
      WHERE i.token_hash = $1 AND i.decided_at IS NULL AND i.expires_at > $2${lock ? " FOR UPDATE OF i" : ""}`,
    [sha256(token), now.toISOString()]
  );
  const invite = rows[0];
  if (!invite) return { error: "invalid" };
  // A suspended team takes nobody in.
  if ((await db.query("SELECT 1 FROM agencies WHERE id = $1 AND crm_settings->>'suspended_at' IS NOT NULL", [invite.agency_id])).rows[0]) return { error: "invalid" };
  if (invite.broker_id !== broker.id) return { error: "wrong_account" };
  const { rows: me } = await db.query(`SELECT * FROM brokers WHERE id = $1 AND is_active${lock ? " FOR UPDATE" : ""}`, [broker.id]);
  if (!me[0]) return { error: "invalid" };
  if (String(me[0].role).toLowerCase() !== "owner") return { error: "leave_first" };
  const agency = await Billing.agencyRow(db, me[0].agency_id);
  if (agency.pilot) return { error: "contact_support" };
  const paid = Billing.effectivePlan(agency, now).source === "paid";
  const { rows: members } = await db.query("SELECT id, name, telegram_chat_id, preferred_lang FROM brokers WHERE agency_id = $1 AND is_active AND id <> $2 ORDER BY created_at", [me[0].agency_id, broker.id]);
  // A paying agency with staff is never closed by one tap.
  if (paid && members.length) return { error: "has_members" };
  const { rows: n } = await db.query(
    `SELECT (SELECT count(*)::int FROM listings WHERE agency_id = $1 AND deleted_at IS NULL /* vis:exempt */) AS units,
            (SELECT count(*)::int FROM leads WHERE agency_id = $1 /* vis:exempt */) AS leads`,
    [me[0].agency_id]
  );
  const storeSubscription = Billing.isStoreManaged(agency, now)
    ? { provider: agency.store_provider, status: agency.store_status, expiresAt: agency.store_expires_at }
    : null;
  return { ok: true, invite, me: me[0], agency, teamName: invite.team_name, paid, storeSubscription, members, units: n[0].units, leads: n[0].leads };
}

/** Moves units, their owners and leads (with their history) into the new team. Clashing codes are renumbered; a lead the team already has stays behind. */
async function moveData(client, fromId, toId, brokerId) {
  const out = { units: 0, leads: 0, duplicates: 0 };
  const { rows: owners } = await client.query("SELECT id FROM unit_owners WHERE agency_id = $1 ORDER BY created_at FOR UPDATE", [fromId]);
  for (const o of owners) {
    const code = await UnitOwners.nextCode(client, toId);
    await client.query("UPDATE unit_owners SET agency_id = $2, code = $3, created_by = $4 WHERE id = $1", [o.id, toId, code, brokerId]);
    await client.query("UPDATE unit_owner_events SET agency_id = $2 WHERE owner_id = $1", [o.id, toId]);
  }
  const { rows: units } = await client.query("SELECT id, code, property_type, project_id, portal_listing_no FROM listings WHERE agency_id = $1 ORDER BY created_at FOR UPDATE /* vis:exempt */", [fromId]);
  for (const u of units) {
    const { rows: clash } = await client.query("SELECT 1 FROM listings WHERE agency_id = $1 AND code_norm = (SELECT code_norm FROM listings WHERE id = $2) /* vis:exempt */", [toId, u.id]);
    const code = clash.length ? await nextUnitCode(client, toId, u.property_type) : u.code;
    const { rows: project } = u.project_id
      ? await client.query("SELECT id FROM projects WHERE agency_id = $1 AND lower(btrim(name)) = (SELECT lower(btrim(name)) FROM projects WHERE id = $2)", [toId, u.project_id])
      : { rows: [] };
    const { rows: portal } = u.portal_listing_no
      ? await client.query("SELECT 1 FROM listings WHERE agency_id = $1 AND portal_listing_no = $2 /* vis:exempt */", [toId, u.portal_listing_no])
      : { rows: [] };
    await client.query(
      `UPDATE listings SET agency_id = $2, broker_id = $3, code = $4, project_id = $5, phase_id = NULL, portal_listing_no = $6 WHERE id = $1 /* vis:exempt */`,
      [u.id, toId, brokerId, code, project[0]?.id || null, portal.length ? null : u.portal_listing_no]
    );
    for (const table of ["listing_images", "listing_prices", "listing_status_events", "unit_reports"]) {
      await client.query(`UPDATE ${table} SET agency_id = $2 WHERE listing_id = $1`, [u.id, toId]);
    }
    out.units++;
  }
  const { rows: leads } = await client.query("SELECT id, phone_e164 FROM leads WHERE agency_id = $1 ORDER BY ref FOR UPDATE /* vis:exempt */", [fromId]);
  for (const l of leads) {
    if (l.phone_e164) {
      const { rows: same } = await client.query("SELECT 1 FROM leads WHERE agency_id = $1 AND phone_e164 = $2 /* vis:exempt */", [toId, l.phone_e164]);
      if (same.length) { out.duplicates++; continue; }
    }
    const { rows: seq } = await client.query("UPDATE agencies SET lead_ref_seq = GREATEST(lead_ref_seq, COALESCE((SELECT max(ref) FROM leads WHERE agency_id = $1 /* vis:exempt */), 0)) + 1 WHERE id = $1 RETURNING lead_ref_seq", [toId]);
    await client.query(
      `UPDATE leads SET agency_id = $2, ref = $3, assigned_broker_id = $4, created_by_broker_id = $4, campaign_id = NULL, flagged_by = NULL WHERE id = $1 /* vis:exempt */`,
      [l.id, toId, seq[0].lead_ref_seq, brokerId]
    );
    await client.query("UPDATE lead_events SET agency_id = $2, broker_id = CASE WHEN broker_id IS NULL THEN NULL ELSE $3::uuid END WHERE lead_id = $1", [l.id, toId, brokerId]);
    await client.query("UPDATE viewings SET agency_id = $2, broker_id = $3 WHERE lead_id = $1", [l.id, toId, brokerId]);
    await client.query("UPDATE lead_matches SET agency_id = $2 WHERE lead_id = $1", [l.id, toId]);
    await client.query("UPDATE saved_searches SET agency_id = $2, broker_id = $3 WHERE lead_id = $1", [l.id, toId, brokerId]);
    out.leads++;
  }
  return out;
}

/** Accepts an invite. choice "move" brings units, owners and leads; anything else keeps them in the old account. */
async function accept(pool, token, broker, { choice = "keep", now = new Date() } = {}) {
  const res = await withTransaction(pool, async (client) => {
    const s = await situation(client, token, broker, { now, lock: true });
    if (!s.ok) return s;
    const to = s.invite.agency_id;
    const from = s.me.agency_id;
    await client.query("SELECT 1 FROM agencies WHERE id = ANY($1::uuid[]) ORDER BY id FOR UPDATE", [[from, to]]);
    if (!(await Billing.seatAvailable(client, to, { now }))) return { error: "seats" };
    if (choice === "move" && s.units) {
      const { units } = await Billing.allowance(client, to, { now });
      if (units.used + s.units > units.limit) return { error: "units", used: units.used, limit: units.limit, moving: s.units };
    }
    let credits = 0;
    if (s.paid || s.storeSubscription) {
      if (s.paid) {
        const { plan: current } = Billing.effectivePlan(s.agency, now);
        const pool_ = await Credits.poolFor(client, from, current.id, { now });
        credits = Math.max(0, pool_.total - (await Credits.usedThisMonth(client, from, { now })));
        if (credits) await Credits.grant(client, to, credits, { note: "Moved from a solo plan", now });
      }
      await client.query(
        `UPDATE agencies
            SET paid_until = $2,
                web_paid_until = CASE WHEN web_paid_until IS NOT NULL THEN LEAST(web_paid_until, $2) ELSE NULL END
          WHERE id = $1`,
        [from, now.toISOString()]
      );
    }
    await Billing.cancelPending(client, from);
    // The team closes with its owner: members lose access and their open leads go back to the owner's list.
    for (const m of s.members) {
      await Brokers.signOut(client, m.id, now);
      await Leads.releaseBrokerLeads(client, from, m.id, { actorId: s.me.id, now, inTransaction: true });
    }
    await Brokers.signOut(client, s.me.id, now);
    await client.query(
      `UPDATE brokers SET former_phone = phone_number, phone_number = NULL, telegram_user_id = NULL, telegram_chat_id = NULL, telegram_linked_at = NULL WHERE id = $1`,
      [s.me.id]
    );
    const { rows } = await client.query(
      `INSERT INTO brokers (agency_id, phone_number, name, role, preferred_lang, is_active, telegram_user_id, telegram_chat_id, telegram_linked_at, prior_broker_id)
       VALUES ($1, $2, $3, $4, $5, true, $6, $7, $8, $9) RETURNING id`,
      [to, s.me.phone_number, s.invite.name, s.invite.role, s.me.preferred_lang, s.me.telegram_user_id, s.me.telegram_chat_id, s.me.telegram_linked_at, s.me.id]
    );
    const moved = choice === "move" ? await moveData(client, from, to, rows[0].id) : null;
    await client.query("UPDATE team_invites SET decided_at = $2, outcome = 'accepted' WHERE id = $1", [s.invite.id, now.toISOString()]);
    return { ok: true, brokerId: rows[0].id, from, to, teamName: s.teamName, members: s.members, moved, credits, orphanedStore: s.storeSubscription };
  });
  if (res.ok) {
    forget(res.from);
    forget(res.to);
    if (res.orphanedStore) {
      const { logStdout } = require("../lib/db");
      const ErrorReports = require("../lib/errorReports");
      logStdout("warn", "store.sub.orphaned_on_team_join", {
        agencyId: res.from,
        store: res.orphanedStore.provider,
        status: res.orphanedStore.status,
        expiresAt: res.orphanedStore.expiresAt
      });
      ErrorReports.alertOwner(
        `⚠️ Solo member joined a team while store subscription is still active\nClosed agency: ${res.from.slice(0, 8)}\nJoined: ${res.teamName}\nStore: ${res.orphanedStore.provider} (${res.orphanedStore.status})`,
        { category: "payments", pool }
      ).catch(() => {});
    }
    await tellClosed(res).catch((e) => console.warn("Team closed notice failed:", e.message));
  }
  return res;
}

/** Each member of a closed team is told why they lost access. */
async function tellClosed({ members }) {
  const Tg = require("../lib/telegram");
  for (const m of members.filter((x) => x.telegram_chat_id)) {
    await Tg.sendMessage(m.telegram_chat_id, m.preferred_lang === "en"
      ? "Your team's owner joined another agency, so this team is closed and your access has ended."
      : "مالك الفريق انضم لشركة تانية، فالفريق اتقفل ودخولك انتهى.");
  }
}

async function decline(pool, token, broker, { now = new Date() } = {}) {
  const { rowCount } = await pool.query(
    "UPDATE team_invites SET decided_at = $3, outcome = 'declined' WHERE token_hash = $1 AND broker_id = $2 AND decided_at IS NULL",
    [sha256(token), broker.id, now.toISOString()]
  );
  return rowCount ? { ok: true } : { error: "invalid" };
}

/**
 * The person leaves their team: access ends, open leads go to the managers, and an account they left to join is reopened.
 * The agency owner can't leave their own agency.
 */
async function leave(pool, broker, { now = new Date() } = {}) {
  const res = await withTransaction(pool, async (client) => {
    const { rows } = await client.query("SELECT * FROM brokers WHERE id = $1 AND is_active FOR UPDATE", [broker.id]);
    const me = rows[0];
    if (!me) return { error: "not_found" };
    if (String(me.role).toLowerCase() === "owner") return { error: "owner" };
    const gone = await Brokers.signOut(client, me.id, now);
    const { count } = await Leads.releaseBrokerLeads(client, me.agency_id, me.id, { actorId: me.id, now, inTransaction: true });
    let restored = false;
    let priorAgencyId = null;
    if (me.prior_broker_id) {
      await client.query(
        `UPDATE brokers SET former_phone = phone_number, phone_number = NULL, telegram_user_id = NULL, telegram_chat_id = NULL, telegram_linked_at = NULL WHERE id = $1`,
        [me.id]
      );
      const { rows: priorRows, rowCount } = await client.query(
        `UPDATE brokers SET phone_number = $2, former_phone = NULL, is_active = true, deactivated_at = NULL,
                telegram_user_id = $3, telegram_chat_id = $4, telegram_linked_at = $5 WHERE id = $1 AND phone_number IS NULL
         RETURNING agency_id`,
        [me.prior_broker_id, me.phone_number, me.telegram_user_id, me.telegram_chat_id, me.telegram_linked_at]
      );
      restored = rowCount > 0;
      if (restored && priorRows[0]?.agency_id) {
        priorAgencyId = priorRows[0].agency_id;
        // If the reopened solo account still has an unexpired store subscription, restore its access immediately.
        await client.query(
          `UPDATE agencies
              SET paid_until = GREATEST(COALESCE(paid_until, '-infinity'::timestamptz), store_expires_at)
            WHERE id = $1
              AND store_provider IS NOT NULL
              AND store_status IN ('active', 'grace', 'cancelled', 'billing_issue')
              AND store_expires_at > $2`,
          [priorAgencyId, now.toISOString()]
        );
      }
    }
    return { ok: true, gone, agencyId: me.agency_id, priorAgencyId, released: count, restored };
  });
  if (res.ok) {
    forget(res.agencyId);
    if (res.priorAgencyId) forget(res.priorAgencyId);
    if (res.released) await Leads.alertReleased(pool, res.agencyId, res.gone, res.released, now);
  }
  return res;
}

module.exports = { createInvite, preview, situation, accept, decline, leave, moveData };
