// web/routes/beacon.js — The website's taps (call, WhatsApp, share) and sampled page timings, counted on our own server
// like the app's (api/usage.js). Fixed event names and numbers only, never names, ids or text.
"use strict";

const express = require("express");
const UsageLog = require("../../lib/usageLog");

const WEB_EVENTS = new Set(["call_tap", "whatsapp_tap", "unit_share", "flyer_share", "screen_load"]);
const PER_SESSION = 300;
const sent = new WeakMap(); // session object → rows taken

function register(router, { pool }) {
  router.post("/beacon", express.json({ limit: "4kb" }), async (req, res) => {
    const b = req.session.broker;
    const used = sent.get(req.session) || 0;
    const events = UsageLog.cleanBatch(req.body).filter((e) => WEB_EVENTS.has(e.event)).slice(0, Math.max(0, PER_SESSION - used));
    if (events.length && !b.view_of && !b.test_real) {
      sent.set(req.session, used + events.length);
      await UsageLog.record(pool, { agencyId: b.agency_id, brokerId: b.id, channel: "web", events }).catch(() => 0);
    }
    res.status(204).end();
  });
}

module.exports = { register };
