// api/campaigns.js — Ad campaigns for the app: list, add, change, delete, one campaign's detail, and the analytics report.
// Managers only; numbers only (no client names or phones). Same service as the website.
"use strict";

const Campaigns = require("../services/campaigns");
const Authz = require("../lib/authz");

const CODE = { forbidden: 403, not_found: 404 };
const fail = (res, r) => res.status(CODE[r.error] || 422).json({ error: r.error });
const many = (v) => (v === undefined || v === "" ? [] : [].concat(v).flatMap((x) => String(x).split(",")).filter(Boolean));

function register(api, { pool }) {
  const managers = (req, res, next) => (Authz.isManager(req.session.broker) ? next() : res.status(403).json({ error: "forbidden" }));

  // The running campaigns a broker can pick on a lead: id, name, platform (no cost). Any signed-in broker.
  api.get("/campaigns/pick", async (req, res) => res.json({ items: await Campaigns.pickList(pool, req.session.broker.agency_id) }));

  api.get("/campaigns", managers, async (req, res) => res.json({ items: await Campaigns.list(pool, req.session.broker), platforms: require("../domain/campaigns").PLATFORMS }));

  // The analytics: ?from=YYYY-MM-DD&to=YYYY-MM-DD&platform=Facebook,Google&campaign=<id>,<id>
  api.get("/campaigns/report", managers, async (req, res) => {
    const r = await Campaigns.report(pool, req.session.broker, { from: req.query.from, to: req.query.to, platforms: many(req.query.platform), campaignIds: many(req.query.campaign) });
    return r ? res.json(r) : res.status(403).json({ error: "forbidden" });
  });

  api.post("/campaigns", managers, async (req, res) => {
    const r = await Campaigns.create(pool, req.session.broker, req.body || {});
    return r.error ? fail(res, r) : res.status(201).json({ ok: true, campaign: r.campaign });
  });

  api.get("/campaigns/:id", managers, async (req, res) => {
    const r = await Campaigns.detail(pool, req.session.broker, req.params.id, { from: req.query.from, to: req.query.to });
    return !r || r.error ? res.status(404).json({ error: "not_found" }) : res.json(r);
  });

  api.post("/campaigns/:id", managers, async (req, res) => {
    const r = await Campaigns.update(pool, req.session.broker, req.params.id, req.body || {});
    return r.error ? fail(res, r) : res.json({ ok: true, campaign: r.campaign });
  });

  api.delete("/campaigns/:id", managers, async (req, res) => {
    const r = await Campaigns.remove(pool, req.session.broker, req.params.id);
    return r.error ? fail(res, r) : res.json({ ok: true });
  });
}

module.exports = { register };
