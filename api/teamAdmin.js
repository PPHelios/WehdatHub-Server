// api/teamAdmin.js — Team changes for the app: invite, change a role (agency owner), deactivate. Same services and rules as the
// website (services/team.js). Only the agency owner adds managers or changes roles.
"use strict";

const Team = require("../services/team");
const Audit = require("../services/audit");
const { logOperation } = require("../lib/db");
const Authz = require("../lib/authz");
const RateLimit = require("../lib/rateLimit");
const Policy = require("../lib/notificationPolicy");
const Notifications = require("../lib/notifications");

const STATUS = { plan_feature: 403, forbidden: 403, not_found: 404, rank: 403, phone_taken: 409, already_member: 409, seats: 402, self: 409, active: 409, has_records: 409, same: 409, team_lead_nested: 409, team_lead_not_found: 404, linked: 409, inactive: 409, former_member: 409, number_moved: 409, owner: 403 };
const UUID = /^[0-9a-f-]{36}$/i;
const fail = (res, error) => res.status(STATUS[error] || 422).json({ error });

function register(api, { pool }) {
  // Deactivated members (the app's "Deactivated" tab). Managers and the owner only.
  api.get("/team/former", async (req, res) => {
    const team = await Team.listTeam(pool, req.session.broker);
    if (!team) return fail(res, "forbidden");
    return res.json({ items: team.filter((b) => !b.is_active).map((b) => ({ id: b.id, name: b.name, role: b.role, deactivatedAt: b.deactivated_at, canManage: b.canManage, numberMoved: !b.phone_number })) });
  });

  // The agency's notification policy (owner and managers), same rules as the website's Team page: a manager cannot change what the owner locked.
  const readPolicy = async (actor) => {
    const policy = Policy.policyOf((await pool.query("SELECT notify_policy FROM agencies WHERE id = $1", [actor.agency_id])).rows[0]);
    return {
      kinds: Notifications.KINDS.map((k) => {
        const e = policy[k] || {};
        return { kind: k, label: { ar: Notifications.KIND_LABELS[k][0], en: Notifications.KIND_LABELS[k][1] }, urgent: Policy.isUrgent(k), on: e.on ?? null, channel: e.channel || null, frequency: e.frequency || null, lock: e.lock || null, mayChange: Policy.mayChange(actor, e) };
      })
    };
  };
  api.get("/team/notification-policy", async (req, res) => {
    if (!Authz.isManager(req.session.broker)) return fail(res, "forbidden");
    return res.json(await readPolicy(req.session.broker));
  });
  api.put("/team/notification-policy", async (req, res) => {
    const actor = req.session.broker;
    if (!Authz.isManager(actor)) return fail(res, "forbidden");
    const current = Policy.policyOf((await pool.query("SELECT notify_policy FROM agencies WHERE id = $1", [actor.agency_id])).rows[0]);
    const given = req.body?.kinds && typeof req.body.kinds === "object" ? req.body.kinds : {};
    const changes = {};
    for (const k of Notifications.KINDS) {
      const row = given[k];
      if (row === undefined || (current[k]?.lock === "owner" && !Authz.isAgencyOwner(actor))) continue;
      const lock = row?.lock ? (Authz.isAgencyOwner(actor) ? "owner" : "manager") : null;
      const any = row && (lock || typeof row.on === "boolean" || row.channel || row.frequency);
      changes[k] = any ? { on: typeof row.on === "boolean" ? row.on : undefined, channel: row.channel || undefined, frequency: row.frequency || undefined, lock } : null;
    }
    const merged = Policy.merge(current, actor, changes);
    if (merged.error) return res.status(merged.error === "owner_locked" ? 403 : 422).json({ error: merged.error });
    await pool.query("UPDATE agencies SET notify_policy = $2::jsonb WHERE id = $1", [actor.agency_id, JSON.stringify(merged.policy)]);
    logOperation(pool, { agency_id: actor.agency_id, broker_id: actor.id, operation_type: "notify_policy", metadata: { kinds: Object.keys(changes).length } });
    return res.json(await readPolicy(actor));
  });

  api.post("/team/invite", async (req, res) => {
    if (!Authz.isManager(req.session.broker)) return fail(res, "forbidden");
    const rl = await RateLimit.hit(pool, `team_invite:agency:${req.session.broker.agency_id}`, { limit: 30, windowSec: 24 * 3600 }); // same as the website
    if (!rl.allowed) return res.set("Retry-After", String(rl.retryAfterSec)).status(429).json({ error: "too_many" });
    const r = await Team.invite(pool, req.session.broker, { name: req.body?.name, phone: req.body?.phone, role: req.body?.role, lang: req.body?.lang, samePerson: req.body?.samePerson });
    // A former member's number: the app asks "same person?" and sends samePerson. An older app shows the error text, which says to restore from the suspended list.
    if (r.error === "former_member") return res.status(409).json({ error: r.error, name: r.name });
    if (r.error) return fail(res, r.error);
    const agency = req.session.agency?.name || "";
    const shareText = !r.url ? null : r.pending ? Team.joinText(r.broker, r.url, agency) : Team.inviteText(r.broker, r.url, agency, await require("../services/signinChannels").channels(pool));
    if (r.pending) return res.json({ ok: true, pending: true, created: false, broker: { id: null, name: r.broker.name, role: r.broker.role }, url: r.url, shareText, noBot: false });
    return res.json({ ok: true, shareText, created: r.created, broker: { id: r.broker.id, name: r.broker.name, role: r.broker.role }, url: r.url, noBot: Boolean(r.noBot) });
  });

  // A new one-time Telegram start link for a member who is not linked yet (the website's "new link").
  api.post("/team/:id/link", async (req, res) => {
    const m = req.session.broker;
    if (!UUID.test(req.params.id)) return fail(res, "not_found");
    if (!Authz.isManager(m)) return fail(res, "forbidden");
    const rl = await RateLimit.hit(pool, `team_link:agency:${m.agency_id}`, { limit: 30, windowSec: 24 * 3600 });
    if (!rl.allowed) return res.set("Retry-After", String(rl.retryAfterSec)).status(429).json({ error: "too_many" });
    const r = await Team.startLinkFor(pool, m, req.params.id);
    if (r.error) return fail(res, r.error);
    return res.json({ ok: true, url: r.url, broker: { id: r.broker.id, name: r.broker.name } });
  });

  // The agency owner picks how a team below the agency tier works: "shared" or "structured" (services/team.js setTeamStyle).
  api.post("/team/style", async (req, res) => {
    const r = await Team.setTeamStyle(pool, req.session.broker, String(req.body?.style || ""));
    return r.error ? fail(res, r.error) : res.json({ ok: true, style: r.style });
  });

  api.post("/team/:id/role", async (req, res) => {
    const owner = req.session.broker;
    if (!Authz.isAgencyOwner(owner)) return fail(res, "forbidden"); // refuse before anything is audited
    try {
      await Audit.recordStrict(pool, { agencyId: owner.agency_id, brokerId: owner.id, action: "team_role_change", targetType: "broker", targetId: req.params.id, payload: { role: String(req.body?.role || "") } });
    } catch {
      return res.status(503).json({ error: "audit" });
    }
    const r = await Team.changeRole(pool, owner, req.params.id, String(req.body?.role || ""));
    return r.error ? fail(res, r.error) : res.json({ ok: true, from: r.from, to: r.to });
  });

  // A manager or the owner makes a broker a team lead (on: true) or takes the role back (on: false); taking it back
  // clears the team under them. Same service as the website's "Make team lead" (web/routes/team.js).
  api.post("/team/:id/team-role", async (req, res) => {
    const m = req.session.broker;
    if (!UUID.test(req.params.id)) return fail(res, "not_found");
    const r = await Team.setTeamLeadRole(pool, m, req.params.id, req.body?.on === true || req.body?.on === "1");
    if (r.error) return fail(res, r.error);
    logOperation(pool, { agency_id: m.agency_id, broker_id: m.id, operation_type: "team_lead_role", metadata: { broker_id: r.broker.id, from: r.from, to: r.to } });
    return res.json({ ok: true, from: r.from, to: r.to });
  });

  // A manager puts a broker under a team lead (teamLeadId) or takes them out of any team (teamLeadId null).
  api.post("/team/:id/team", async (req, res) => {
    if (!UUID.test(req.params.id)) return fail(res, "not_found");
    const lead = req.body?.teamLeadId;
    const r = await Team.setTeam(pool, req.session.broker, req.params.id, lead && UUID.test(String(lead)) ? String(lead) : null);
    return r.error ? fail(res, r.error) : res.json({ ok: true });
  });

  api.post("/team/:id/deactivate", async (req, res) => {
    const r = await Team.deactivate(pool, req.session.broker, req.params.id);
    return r.error ? fail(res, r.error) : res.json({ ok: true, released: r.released || 0 });
  });

  // Undo of a deactivation: the broker is active again and gets back the leads it released (never ones reassigned since).
  api.post("/team/:id/undo-deactivate", async (req, res) => {
    const r = await Team.undoDeactivate(pool, req.session.broker, req.params.id);
    return r.error ? fail(res, r.error) : res.json({ ok: true, restored: r.restored });
  });

  api.post("/team/:id/reactivate", async (req, res) => {
    const r = await Team.reactivate(pool, req.session.broker, req.params.id);
    return r.error ? fail(res, r.error) : res.json({ ok: true });
  });

  // Permanent delete of a deactivated member. Audited first: if the audit cannot be written, nothing is deleted.
  api.post("/team/:id/delete", async (req, res) => {
    const m = req.session.broker;
    if (!Authz.isManager(m)) return fail(res, "forbidden");
    try {
      await Audit.recordStrict(pool, { agencyId: m.agency_id, brokerId: m.id, action: "team_member_delete", targetType: "broker", targetId: req.params.id, payload: {} });
    } catch {
      return res.status(503).json({ error: "audit" });
    }
    const r = await Team.remove(pool, m, req.params.id);
    return r.error ? fail(res, r.error) : res.json({ ok: true });
  });
}

module.exports = { register };
