// api/platformOwner.js — The platform owner's dashboard for the app: Today, Agencies, Money, Growth, Quality, Problems and targets.
// Platform owner only (OWNER_BROKER_IDS); everyone else gets the ordinary 404. The older platform calls are in api/more.js.
"use strict";

const Today = require("../services/ownerToday");
const Insight = require("../services/ownerInsight");
const Money = require("../services/ownerMoney");
const Growth = require("../services/ownerGrowth");
const Quality = require("../services/ownerQuality");
const Problems = require("../services/ownerProblems");
const OwnerAgencies = require("../services/ownerAgencies");
const Dash = require("../services/dashboards");

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const answer = (res, r) => (r.error ? res.status(r.error === "not_found" ? 404 : 422).json({ error: r.error, ...(r.field ? { field: r.field } : {}) }) : res.json(r));
const NOT_FOUND = { error: "not_found" };

function register(api, { pool }) {
  const platform = (req, res, next) => (Dash.isOwner(req.session.broker) ? next() : res.status(404).json(NOT_FOUND));

  api.get("/platform/today", platform, async (req, res) => res.json(await Today.load(pool)));
  api.get("/platform/agencies", platform, async (req, res) => res.json(await Insight.list(pool, { filter: String(req.query.filter || "all"), q: String(req.query.q || "").slice(0, 80) })));
  api.get("/platform/money", platform, async (req, res) => res.json(await Money.load(pool)));
  api.get("/platform/growth", platform, async (req, res) => res.json(await Growth.load(pool)));
  api.get("/platform/quality", platform, async (req, res) => res.json(await Quality.load(pool)));
  api.get("/platform/settings", platform, async (req, res) => res.json(await Today.settings(pool)));
  api.post("/platform/targets", platform, async (req, res) => answer(res, await Today.saveTargets(pool, req.session.broker, req.body)));

  api.get("/platform/problems", platform, async (req, res) => {
    const kind = ["error", "report", "slow"].includes(req.query.kind) ? req.query.kind : null;
    res.json(await Problems.list(pool, { state: req.query.state === "closed" ? "closed" : "open", kind }));
  });
  api.post("/platform/problems/state", platform, async (req, res) => answer(res, await Problems.setState(pool, req.session.broker, { key: req.body?.key, state: req.body?.state })));

  api.post("/platform/agencies/:id/test", platform, async (req, res) => {
    if (!UUID.test(req.params.id)) return answer(res, NOT_FOUND);
    if (typeof req.body?.on !== "boolean") return answer(res, { error: "invalid", field: "on" });
    return answer(res, await OwnerAgencies.setTest(pool, req.session.broker, req.params.id, req.body.on));
  });
  api.post("/platform/agencies/:id/source", platform, async (req, res) => {
    if (!UUID.test(req.params.id)) return answer(res, NOT_FOUND);
    if (req.body?.source === undefined) return answer(res, { error: "invalid", field: "source" });
    return answer(res, await OwnerAgencies.setSource(pool, req.session.broker, req.params.id, req.body.source));
  });
}

module.exports = { register };
