// api/today.js — Today for the app: the same result as the website's Today page (services/today.js), so both show the same things.
"use strict";

const Today = require("../services/today");
const DailyList = require("../services/dailyList");
const Swallow = require("../lib/swallow");
const ReadCaps = require("../lib/readCaps");
const { onboardingOf } = require("./auth");

function register(api, { pool }) {
  api.get("/today/home", async (req, res) => {
    const scope = String(req.query.scope || "") || null;
    const now = new Date();
    const [home, onboarding, start] = await Promise.all([
      Today.home(pool, req.session.broker, now, { window: ["today", "week", "month"].includes(req.query.window) ? req.query.window : "week", scope }),
      onboardingOf(pool, req.session.broker),
      DailyList.forHome(pool, req.session.broker, now, scope).catch(Swallow.logged(pool, "today.start", null))
    ]);
    return res.json({ ...home, onboarding, start: DailyList.shown(start, home.liveLeads) });
  });
  api.get("/today/overdue-units", async (req, res) => {
    const { broker } = req.session;
    const offset = Math.max(0, parseInt(req.query.offset, 10) || 0);
    if (offset > ReadCaps.maxOffset(broker, 100000)) return res.status(403).json({ error: "too_deep" });
    const page = await Today.overduePage(pool, broker, offset);
    const cap = await ReadCaps.takeListRows(pool, broker, "units", page.items.length, page.items.map((i) => i.code));
    if (!cap.allowed) return res.set("Retry-After", String(cap.retryAfterSec)).status(429).json({ error: "daily_cap" });
    return res.json(page);
  });
  api.get("/today", async (req, res) => {
    const { broker } = req.session;
    const agenda = ["all", "calls", "viewings"].includes(req.query.agenda) ? req.query.agenda : undefined;
    const taskOffset = Math.max(0, parseInt(req.query.offset, 10) || 0);
    if (taskOffset > ReadCaps.maxOffset(broker, 100000)) return res.status(403).json({ error: "too_deep" });
    const taskLimit = Math.min(20, Math.max(1, parseInt(req.query.limit, 10) || 20));
    const scope = agenda ? Today.homeScope(broker, String(req.query.scope || "") || null) : undefined;
    return res.json(await Today.build(pool, broker, new Date(), { agenda, scope, taskOffset, taskLimit }));
  });
}

module.exports = { register, tasksOf: Today.tasksOf };
