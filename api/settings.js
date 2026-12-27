// api/settings.js — The person's own app settings (quiet line) and, for the agency owner, the two switches
// (brokers may edit units; data entry sees owners). Same services as the website's Settings and Owners pages.
"use strict";

const Authz = require("../lib/authz");
const Rights = require("../services/unitRights");
const UnitOwners = require("../services/unitOwners");
const LeadScope = require("../services/leadScope");
const ColdCallScope = require("../services/coldCallScope");
const Team = require("../services/team");
const Privacy = require("../services/unitPrivacy");
const OwnerAlerts = require("../lib/ownerAlerts");
const Entitlements = require("../lib/entitlements");
const readOnly = (req) => req.planState?.source === "readonly";
const AgencyLogo = require("../services/agencyLogo");
const Storage = require("../lib/supabase");
const Segments = require("../domain/segments");
const UnitCode = require("../domain/unitCode");
const { uploads } = require("../web/uploads");

const canWs = (ws, feature) => !ws || Segments.allows(ws, feature);
const isSoloWs = (ws) => ws?.mode === "solo";

function register(api, { pool }) {
  api.get("/settings", async (req, res) => {
    const b = req.session.broker;
    const { rows } = await pool.query("SELECT quiet_line FROM brokers WHERE id = $1 AND agency_id = $2", [b.id, b.agency_id]);
    const owner = Authz.isAgencyOwner(b);
    const manager = Authz.isManager(b);
    const ws = b.workspace;
    const solo = isSoloWs(ws);
    const showColdCall = manager && canWs(ws, "dataEntry");
    const showPrivacy = owner && !solo && canWs(ws, "privateUnits");
    const showBrokerEdit = owner && canWs(ws, "brokersEdit");
    const showLeadScope = owner && canWs(ws, "seeAll");
    const showDeOwners = owner && canWs(ws, "dataEntry");
    const coldCall = showColdCall ? await ColdCallScope.permissions(pool, b.agency_id) : null;
    const agRow = manager ? (await pool.query("SELECT name, code_prefix, logo_url FROM agencies WHERE id = $1", [b.agency_id])).rows[0] || {} : null;
    const codePrefix = manager ? (agRow?.code_prefix || UnitCode.prefixFrom(agRow?.name || "")) : undefined;
    const hasTeamSwitch = showColdCall || showBrokerEdit || showLeadScope || showDeOwners;
    res.json({
      quietLine: rows[0]?.quiet_line !== false,
      ...(owner ? { logoUrl: agRow?.logo_url ? Storage.photoUrl(agRow.logo_url) : null } : {}),
      ...(manager ? { codePrefix } : {}),
      // Who sees a unit's secret details: "restricted" (its broker and managers) or "all". Only the agency owner changes it.
      ...(showPrivacy ? { secretDetails: await Privacy.scopeOf(pool, b.agency_id) } : {}),
      switches: hasTeamSwitch ? {
        ...(showColdCall ? {
          dataEntryColdCallUpload: coldCall.upload,
          dataEntryColdCallAssign: coldCall.assign
        } : {}),
        ...(owner ? {
          ...(showBrokerEdit ? { brokersMayWrite: await Rights.brokersMayWrite(pool, b.agency_id) } : {}),
          ...(showDeOwners ? { dataEntryOwners: await UnitOwners.dataEntryOwnersOn(pool, b.agency_id) } : {}),
          ...(showLeadScope ? { brokersSeeAllLeads: await LeadScope.brokersSeeAll(pool, b.agency_id) } : {}),
          ...(showColdCall ? { dataEntryColdCallManage: coldCall.upload && coldCall.assign } : {}),
          ...(ws?.tier === "team" && ws.members > 1 ? {
            brokersWorkSharedLeads: Boolean(ws.brokersWorkSharedLeads),
            brokersEditColleagueUnits: Boolean(ws.brokersEditColleagueUnits)
          } : {})
        } : {})
      } : null
    });
  });
  api.post("/settings", async (req, res) => {
    const b = req.session.broker;
    const body = req.body || {};
    // Read-only plan: the person's own quiet line still saves, the agency's switches don't.
    if ((body.secretDetails !== undefined || body.switches) && readOnly(req)) return res.status(402).json({ error: "plan_readonly" });
    const sw = body.switches || {};
    for (const [key, feature] of [["brokersSeeAllLeads", "seeAll"], ["brokersMayWrite", "brokersEdit"]]) {
      if (typeof sw[key] === "boolean" && (await Entitlements.assertAllowed(pool, b, feature))) return res.status(403).json({ error: "plan_feature" });
    }
    if (typeof body.quietLine === "boolean") await require("../lib/mySettings").setQuietLine(pool, b, body.quietLine);
    if (body.secretDetails !== undefined) {
      if (!Authz.isAgencyOwner(b)) return res.status(403).json({ error: "forbidden" });
      const r = await Privacy.setScope(pool, b, String(body.secretDetails));
      if (!r.ok) return res.status(422).json({ error: "invalid_setting" });
    }
    if (body.switches) {
      const s = body.switches;
      const hasOwnerSwitch = ["brokersSeeAllLeads", "brokersWorkSharedLeads", "brokersEditColleagueUnits", "brokersMayWrite", "dataEntryOwners", "dataEntryColdCallManage"].some((k) => typeof s[k] === "boolean");
      if (!Authz.isManager(b) || (hasOwnerSwitch && !Authz.isAgencyOwner(b))) return res.status(403).json({ error: "forbidden" });
      const { brokersSeeAllLeads, brokersWorkSharedLeads, brokersEditColleagueUnits } = s;
      if (typeof brokersWorkSharedLeads === "boolean" || typeof brokersEditColleagueUnits === "boolean") {
        const result = await Team.setCollaboration(pool, b, { brokersWorkSharedLeads, brokersEditColleagueUnits });
        if (result.error) return res.status(403).json({ error: result.error });
      }
      if (typeof brokersSeeAllLeads === "boolean") await LeadScope.setBrokersSeeAll(pool, b, brokersSeeAllLeads);
      if (typeof s.brokersMayWrite === "boolean") await Rights.setBrokersMayWrite(pool, b, s.brokersMayWrite);
      if (typeof s.dataEntryOwners === "boolean") await UnitOwners.setDataEntryOwners(pool, b, s.dataEntryOwners);
      if (typeof s.dataEntryColdCallUpload === "boolean" || typeof s.dataEntryColdCallAssign === "boolean") {
        await ColdCallScope.setPermissions(pool, b, { upload: s.dataEntryColdCallUpload, assign: s.dataEntryColdCallAssign });
      } else if (typeof s.dataEntryColdCallManage === "boolean") {
        await ColdCallScope.setDataEntryManage(pool, b, s.dataEntryColdCallManage);
      }
    }
    res.json({ ok: true });
  });
  api.post("/settings/code-prefix", async (req, res) => {
    const b = req.session.broker;
    if (readOnly(req)) return res.status(402).json({ error: "plan_readonly" });
    if (!Authz.isManager(b)) return res.status(403).json({ error: "forbidden" });
    const prefix = UnitCode.cleanPrefix(req.body?.codePrefix);
    if (!prefix) return res.status(422).json({ error: "invalid_code_prefix" });
    await pool.query("UPDATE agencies SET code_prefix = $2 WHERE id = $1", [b.agency_id, prefix]);
    return res.json({ ok: true, codePrefix: prefix });
  });
}

// The platform owner (OWNER_BROKER_IDS) picks which of the app's own alerts reach them (lib/ownerAlerts.js), like the website Settings.
function registerOwnerAlerts(api, { pool }) {
  const view = async () => {
    const now = await OwnerAlerts.get(pool);
    return { minSeverity: now.minSeverity, categories: OwnerAlerts.CATEGORIES.map((c) => ({ id: c.id, severity: c.severity, label: { ar: c.ar, en: c.en }, on: !now.off.includes(c.id) })) };
  };
  api.get("/settings/owner-alerts", async (req, res) => {
    if (!Authz.isCrmOwner(req.session.broker)) return res.status(403).json({ error: "forbidden" });
    return res.json(await view());
  });
  api.put("/settings/owner-alerts", async (req, res) => {
    if (!Authz.isCrmOwner(req.session.broker)) return res.status(403).json({ error: "forbidden" });
    const now = await OwnerAlerts.get(pool);
    const on = req.body?.categories && typeof req.body.categories === "object" ? req.body.categories : {};
    // A category missing from the body keeps its current state.
    const off = OwnerAlerts.CATEGORIES.filter((c) => (typeof on[c.id] === "boolean" ? !on[c.id] : now.off.includes(c.id))).map((c) => c.id);
    await OwnerAlerts.save(pool, { off, minSeverity: OwnerAlerts.SEVERITIES.includes(req.body?.minSeverity) ? req.body.minSeverity : now.minSeverity });
    return res.json(await view());
  });
}

// Logo (managers, the agency owner, admins): a picture up to 2 MB, or remove it. Same service as the website's Settings.
function registerLogo(api, { pool }) {
  api.post("/settings/logo", uploads([{ name: "logo", maxCount: 1, accept: /^image\/(png|jpeg|webp)$/ }], { maxMb: 2 }), async (req, res) => {
    if (readOnly(req)) return res.status(402).json({ error: "plan_readonly" });
    const out = await AgencyLogo.setLogo(pool, req.session.broker, (req.files?.logo || [])[0]);
    if (out.error) return res.status(out.error === "forbidden" ? 403 : 422).json({ error: out.error });
    return res.json({ ok: true, url: out.url });
  });
  api.post("/settings/logo/remove", async (req, res) => {
    const out = await AgencyLogo.removeLogo(pool, req.session.broker);
    return out.error ? res.status(403).json({ error: out.error }) : res.json({ ok: true });
  });
}

// The agency owner's own portal enquiry alerts switch: the same service as the website's Settings (managers always hear).
function registerPortalAlerts(api, { pool }) {
  const Enquiries = require("../services/portalEnquiries");
  api.get("/settings/portal-alerts", async (req, res) => {
    const me = req.session.broker;
    if (!Authz.isAgencyOwner(me)) return res.status(403).json({ error: "forbidden" });
    const { rows } = await pool.query("SELECT notify_prefs FROM brokers WHERE id = $1 AND agency_id = $2", [me.id, me.agency_id]);
    return res.json({ on: !Enquiries.isMuted({ ...me, notify_prefs: rows[0]?.notify_prefs || {} }) });
  });
  api.put("/settings/portal-alerts", async (req, res) => {
    if (typeof req.body?.on !== "boolean") return res.status(422).json({ error: "invalid_update" });
    const r = await Enquiries.setAlerts(pool, req.session.broker, req.body.on);
    return r.error ? res.status(403).json({ error: r.error }) : res.json({ on: r.on });
  });
}

module.exports = { register: (api, deps) => { register(api, deps); registerLogo(api, deps); registerOwnerAlerts(api, deps); registerPortalAlerts(api, deps); } };
