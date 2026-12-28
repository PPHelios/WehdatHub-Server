// api/support.js — JSON API for support ticket threads (/api/v1/support/*).
// Public login-page help submission (rate-limited, phone-first, no uploads, privacy-safe confirmation)
// plus authenticated broker endpoints for creating, listing, replying, and downloading private screenshots.
"use strict";

const Support = require("../services/support");
const Dash = require("../services/dashboards");
const RateLimit = require("../lib/rateLimit");
const Phone = require("../domain/phone");

const MAX_BASE64_LEN = Math.ceil(Support.MAX_ATTACHMENT_BYTES * 1.4);

function decodeAttachment(body) {
  const raw = body?.attachmentBase64;
  if (!raw || typeof raw !== "string") return null;
  if (raw.length > MAX_BASE64_LEN) return { error: "attachment_too_large" };
  const stripped = raw.replace(/^data:image\/[a-z0-9+.-]+;base64,/i, "");
  try {
    const bytes = Buffer.from(stripped, "base64");
    if (!bytes.length) return null;
    return { bytes, mime: body?.attachmentMime || null };
  } catch {
    return { error: "attachment_type" };
  }
}

const clientIp = (req) => String(req.ip || req.socket?.remoteAddress || "unknown").slice(0, 64);
const respondErr = (res, r) => {
  const code = r.error === "not_found" ? 404 : r.error === "unauthorized" ? 401 : r.error === "attachment_too_large" ? 413 : 422;
  return res.status(code).json({ error: r.error, ...(r.field ? { field: r.field } : {}) });
};

/** Public endpoint mounted BEFORE requireAuth: login-page help form. */
function registerPublic(api, { pool }) {
  api.post("/support/public", async (req, res) => {
    const ip = clientIp(req);
    if (!(await RateLimit.apiGate(pool, res, `public_support:ip:${ip}`, RateLimit.LIMITS.publicSupportIp))) return;
    const digits = Phone.normalizePhone(String(req.body?.phone || ""));
    if (digits && /^20\d{10}$/.test(digits)) {
      if (!(await RateLimit.apiGate(pool, res, `public_support:phone:${digits}`, RateLimit.LIMITS.publicSupportPhone))) return;
    }
    const r = await Support.createPublicTicket(pool, {
      phone: req.body?.phone,
      email: req.body?.email,
      subject: req.body?.subject,
      body: req.body?.body,
      platform: ["android", "ios", "web", "login"].includes(req.body?.platform) ? req.body.platform : "login"
    });
    if (r.error) return respondErr(res, r);
    return res.status(201).json({ ok: true });
  });
}

/** Authenticated broker endpoints mounted inside priv. */
function register(api, { pool }) {
  api.get("/support", async (req, res) => {
    const status = typeof req.query.status === "string" ? req.query.status : null;
    const out = await Support.listForBroker(pool, req.session.broker.id, {
      status,
      limit: req.query.limit,
      offset: req.query.offset
    });
    return res.json(out);
  });

  api.post("/support", async (req, res) => {
    if (!(await RateLimit.apiGate(pool, res, `support_write:${req.session.broker.id}`, RateLimit.LIMITS.supportWriteBroker))) return;
    const att = decodeAttachment(req.body);
    if (att?.error) return respondErr(res, att);
    const plat = ["android", "ios", "web"].includes(req.body?.platform) ? req.body.platform : "android";
    const r = await Support.createTicket(pool, {
      broker: req.session.broker,
      subject: req.body?.subject,
      category: req.body?.category,
      body: req.body?.body,
      platform: plat,
      appVersion: req.body?.appVersion || req.get("x-app-version") || null,
      source: plat === "web" ? "web" : "in_app",
      attachment: att
    });
    if (r.error) return respondErr(res, r);
    return res.status(201).json(r);
  });

  api.get("/support/:id", async (req, res) => {
    const out = await Support.getForBroker(pool, req.session.broker.id, req.params.id);
    if (!out) return res.status(404).json({ error: "not_found" });
    return res.json(out);
  });

  api.post("/support/:id/reply", async (req, res) => {
    if (!(await RateLimit.apiGate(pool, res, `support_write:${req.session.broker.id}`, RateLimit.LIMITS.supportWriteBroker))) return;
    const att = decodeAttachment(req.body);
    if (att?.error) return respondErr(res, att);
    const r = await Support.addBrokerReply(pool, req.session.broker, req.params.id, {
      body: req.body?.body,
      attachment: att
    });
    if (r.error) return respondErr(res, r);
    return res.status(201).json(r);
  });

  api.get("/support/:id/attachments/:msgId", async (req, res) => {
    const att = await Support.getAttachment(pool, {
      ticketId: req.params.id,
      messageId: req.params.msgId,
      brokerId: req.session.broker.id,
      isOwner: Dash.isOwner(req.session.broker)
    });
    if (!att) return res.status(404).json({ error: "not_found" });
    return res.set({ "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" }).type(att.mime).send(att.bytes);
  });
}

module.exports = { registerPublic, register };
