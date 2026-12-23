// api/reviewList.js — The app's review list (services/reviewList.js): keep a share, list, move, remove, put back. Own items only.
"use strict";

const ReviewList = require("../services/reviewList");
const WaIntake = require("../services/waIntake");
const Uploads = require("../lib/unitUploads");
const RateLimit = require("../lib/rateLimit");

const STATUS = { not_found: 404, review_full: 409 };

function register(api, { pool }) {
  const gate = (req, res) => RateLimit.apiGate(pool, res, `crm_write:broker:${req.session.broker.id}`, RateLimit.LIMITS.crmWriteBroker);
  const answer = (res, out, ok = 200) => (out.error ? res.status(STATUS[out.error] || 422).json(out) : res.status(ok).json(out));

  api.get("/review-list", async (req, res) => res.json({ items: await ReviewList.list(pool, req.session.broker), forwardTo: await WaIntake.numberFor(pool, req.session.broker), forwardMax: WaIntake.UNITS_PER_FORWARD }));

  api.post("/review-list", async (req, res) => {
    if (!(await gate(req, res))) return undefined;
    const b = req.body || {};
    return answer(res, await ReviewList.add(pool, req.session.broker, { text: b.text, keys: Uploads.keysOf(b), shareKey: b.share_key }), 201);
  });

  api.post("/review-list/:id/move", async (req, res) => {
    if (!(await gate(req, res))) return undefined;
    const b = req.body || {};
    return answer(res, await ReviewList.move(pool, req.session.broker, req.params.id, { keys: Uploads.keysOf(b), text: b.text === true, all: b.all === true, to: b.to || null }));
  });

  // A portal enquiry is saved on its own screen: the app says when the item it came from is done.
  api.post("/review-list/:id/done", async (req, res) => {
    if (!(await gate(req, res))) return undefined;
    return res.json({ ok: await ReviewList.markSaved(pool, req.session.broker, req.params.id, "lead", null) });
  });

  api.post("/review-list/:id/remove", async (req, res) => {
    if (!(await gate(req, res))) return undefined;
    return answer(res, await ReviewList.remove(pool, req.session.broker, req.params.id));
  });

  api.post("/review-list/:id/restore", async (req, res) => {
    if (!(await gate(req, res))) return undefined;
    return answer(res, await ReviewList.restore(pool, req.session.broker, req.params.id));
  });
}

module.exports = { register };
