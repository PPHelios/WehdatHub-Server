// api/market.js — Market analytics for the app (the website's Market page): the agency's own lead funnel beside the market median and
// the market reports for the places where it has units. Managers and the agency owner, only while the product owner has switched
// analytics on for the agency; otherwise the same 404 as the website. services/analytics.js checks the role and the switch again.
"use strict";

const Analytics = require("../services/analytics");

function register(api, { pool }) {
  api.get("/market", async (req, res) => {
    const data = await Analytics.forAgency(pool, req.session.broker);
    if (data.error) return res.status(404).json({ error: "not_found" });
    return res.json({ reports: data.reports, marketFunnel: data.marketFunnel, agencyFunnel: data.agencyFunnel, placesN: data.placesN });
  });
}

module.exports = { register };
