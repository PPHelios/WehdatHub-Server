// api/insights.js — Dashboard, prices per m², win and loss and "Report a problem" for the app. Same services as the website pages.
"use strict";

const Dash = require("../services/dashboards");
const SmartAttention = require("../services/smartAttention");
const Insights = require("../services/priceInsights");
const WinLoss = require("../services/winLoss");
const ErrorReports = require("../lib/errorReports");

function register(api, { pool }) {
  api.get("/dashboard", async (req, res) => {
    const brokerId = String(req.query.broker || "") || null;
    const teamLeadId = String(req.query.team || "") || null;
    const from = String(req.query.from || "") || null;
    const to = String(req.query.to || "") || null;
    const now = new Date();
    const d = await Dash.agencyDashboard(pool, req.session.broker, { webTrends: true, days: req.query.days, from, to, brokerId, teamLeadId, now });
    if (!d) return res.status(403).json({ error: "forbidden" });
    if (d.error) return res.status(422).json({ error: d.error });
    if (req.query.strictScope === "1" &&
        ((brokerId && d.brokerId !== brokerId) || (teamLeadId && d.teamLeadId !== teamLeadId))) {
      return res.status(422).json({ error: "invalid_scope" });
    }
    const smartAttention = await SmartAttention.build(pool, req.session.broker, {
      brokerId: d.brokerId,
      teamLeadId: d.teamLeadId,
      now,
      dashboard: d
    });
    if (brokerId || teamLeadId) return res.json({ ...d, smartAttention });
    const range = Dash.periodInterval({ days: req.query.days, from, to, now });
    if (range.error) return res.status(422).json({ error: range.error });
    const perfScope = d.mode === "solo" ? "me" : "agency";
    const { leadStages, advisoryTarget, closingSeries, developerPerformance, cashActivity, bookedCommission, personalCommission, coldOutputs } = require("../services/homePerformance");
    const [pipeline, cohort, targetProgress, closings, developer, cash, booked, personalComm, coldOutput] = await Promise.all([
      leadStages(pool, req.session.broker, { now }),
      leadStages(pool, req.session.broker, { created: range, now }),
      advisoryTarget(pool, req.session.broker, perfScope, now),
      closingSeries(pool, req.session.broker, perfScope, { from: range.since.toISOString(), to: range.until.toISOString() }),
      developerPerformance(pool, req.session.broker, { from: range.since.toISOString(), to: range.until.toISOString() }, now),
      cashActivity(pool, req.session.broker, { from: range.since.toISOString(), to: range.until.toISOString() }),
      bookedCommission(pool, req.session.broker, { from: range.since.toISOString(), to: range.until.toISOString() }),
      d.mode === "solo" ? personalCommission(pool, req.session.broker, { from: range.since.toISOString(), to: range.until.toISOString() }) : Promise.resolve(null),
      coldOutputs(pool, req.session.broker, perfScope, { from: range.since.toISOString(), to: range.until.toISOString() })
    ]);
    return res.json({
      ...d,
      smartAttention,
      targetProgress,
      closings,
      developer,
      cash,
      booked,
      ...(personalComm ? { personalCommission: personalComm } : {}),
      coldOutputs: coldOutput,
      leadStages: { pipeline, cohort, from: range.since.toISOString(), to: range.until.toISOString() }
    });
  });

  api.get("/attention", async (req, res) => {
    const scope = ["agency", "team", "me"].includes(req.query.scope) ? req.query.scope : null;
    const brokerId = String(req.query.broker || "") || null;
    const teamLeadId = String(req.query.team || "") || null;
    const data = await SmartAttention.build(pool, req.session.broker, { scope, brokerId, teamLeadId, now: new Date() });
    return res.json(data);
  });

  api.get("/insights/prices", async (req, res) => res.json({ minUnits: Insights.MIN_UNITS, items: await Insights.byPlace(pool, req.session.broker.agency_id) }));

  api.get("/insights/winloss", async (req, res) => {
    const r = await WinLoss.report(pool, req.session.broker, {
      days: req.query.days,
      from: String(req.query.from || "") || null,
      to: String(req.query.to || "") || null,
      strictDates: true
    });
    if (r?.error) return res.status(422).json({ error: r.error });
    return r ? res.json(r) : res.status(403).json({ error: "forbidden" });
  });

  api.post("/report", async (req, res) => {
    const text = String(req.body?.text || "").trim();
    if (text.length < 3) return res.status(422).json({ error: "text" });
    const r = await ErrorReports.submitReport(pool, req.session.broker, { text, channel: "app", path: null, userAgent: req.get("user-agent"), device: req.body?.device && typeof req.body.device === "object" ? req.body.device : null, type: String(req.body?.type || "bug") });
    return r.limited ? res.status(429).json({ error: "rate_limited" }) : res.json({ ok: true, id: r.id });
  });
}

module.exports = { register };
