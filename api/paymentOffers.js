// api/paymentOffers.js — The payment calculator, payment offers and "by client's budget" for the app. All through
// services/paymentOffers.js, the same service the website calls.
"use strict";

const Offers = require("../services/paymentOffers");
const RateLimit = require("../lib/rateLimit");

const PDF_BROKER = { limit: 25, windowSec: 3600 };
const PDF_IP = { limit: 30, windowSec: 3600 };
const STATUS = { not_found: 404, lead_not_found: 404, forbidden: 403, needs_approval: 403, declined: 403, revoked: 403, plan_readonly: 402, not_waiting: 409 };

function register(api, { pool }) {
  const route = (method, path, run, okStatus = 200) =>
    api[method](path, async (req, res, next) => {
      try {
        const out = await run(req.session.broker, req, res);
        if (res.headersSent) return undefined;
        if (out.error) return res.status(STATUS[out.error] || 422).json({ error: out.error, ...(out.field ? { field: out.field } : {}) });
        return res.status(okStatus).json(out);
      } catch (err) {
        return next(err);
      }
    });

  route("get", "/payment/source", (me, req) => Offers.source(pool, me, req.query));
  route("post", "/payment/resale-fill", (me, req) => Offers.fillResale(pool, me, req.body?.unit));
  route("post", "/payment/quote", (me, req) => Offers.quote(pool, me, req.body || {}));
  route("get", "/payment/fit", (me, req) => Offers.fit(pool, me, req.query));
  route("post", "/payment/offers", (me, req) => Offers.create(pool, me, req.body || {}), 201);
  route("get", "/payment/offers", (me, req) => Offers.list(pool, me, req.query));
  route("get", "/payment/offers/:id", (me, req) => Offers.get(pool, me, req.params.id));
  route("post", "/payment/offers/:id/approve", (me, req) => Offers.approve(pool, me, req.params.id));
  route("post", "/payment/offers/:id/decline", (me, req) => Offers.decline(pool, me, req.params.id, { note: req.body?.note || "" }));
  route("post", "/payment/offers/:id/revoke", (me, req) => Offers.revoke(pool, me, req.params.id));
  route("post", "/payment/offers/:id/send", (me, req) => Offers.send(pool, me, req.params.id, { commission: req.body?.commission, commission_currency: req.body?.commission_currency }));
  route("get", "/payment/offers/:id/pdf", async (me, req, res) => {
    if (!(await RateLimit.apiGate(pool, res, `pdf:broker:${me.id}`, PDF_BROKER))) return {};
    if (!(await RateLimit.apiGate(pool, res, `pdf:ip:${req.ip}`, PDF_IP))) return {};
    let out;
    try {
      out = await Offers.pdf(pool, me, req.params.id);
    } catch (err) {
      if (err?.code === "QUEUE_FULL") {
        res.status(503).set("Retry-After", "5").json({ error: "busy" });
        return {};
      }
      if (err?.code === "PDF_TOO_LARGE") return { error: "pdf_too_large" };
      throw err;
    }
    if (!out.error) res.set({ "Content-Type": "application/pdf", "Content-Disposition": `attachment; filename="${out.filename}"` }).send(out.pdf);
    return out;
  });
}

module.exports = { register };
