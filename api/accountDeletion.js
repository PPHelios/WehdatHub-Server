// api/accountDeletion.js — POST /api/v1/me/delete { confirm: "DELETE" }: the app's "Delete account" (services/accountDeletion.js).
// A member or a one-person account closes at once (the app's token stops working); the owner of an agency with a team confirms
// with a code: POST /me/delete/code, then POST /me/delete { confirm, code, requestId }.
"use strict";

const AccountDeletion = require("../services/accountDeletion");

function register(api, { pool }) {
  // Leaving a team (not the agency owner): access ends and open leads go to the managers.
  api.post("/me/leave-team", async (req, res) => {
    if (req.body?.confirm !== true) return res.status(400).json({ error: "confirm" });
    const out = await require("../services/teamJoin").leave(pool, req.session.broker);
    if (out.error) return res.status(out.error === "owner" ? 403 : 404).json({ error: out.error });
    return res.json({ ok: true, restored: out.restored });
  });

  const refuse = (res, out) => {
    if (out.error === "too_many") return res.set("Retry-After", String(out.retryAfterSec)).status(429).json({ error: "too_many" });
    const status = { confirm: 400, acting: 403, not_needed: 409, changed: 409, invalid_code: 422, code_not_sent: 503 }[out.error] || 404; // never 401: it would sign the app out
    return res.status(status).json({ error: out.error });
  };

  // What deleting means for this person, so the app shows the right words and asks for a code only when one is needed.
  api.get("/me/delete", async (req, res) => {
    const scope = await AccountDeletion.scopeOf(pool, req.session.broker);
    const { rows } = await pool.query(
      "SELECT store_provider, store_status, store_auto_renew, store_expires_at FROM agencies WHERE id = $1",
      [req.session.broker.agency_id]
    );
    const ag = rows[0];
    const hasActiveStoreSubscription = Boolean(
      ag?.store_auto_renew &&
      ["active", "grace", "paused"].includes(ag.store_status) &&
      ag.store_expires_at &&
      new Date(ag.store_expires_at) > new Date()
    );
    return res.json({
      scope,
      codeRequired: scope === "agency",
      hasActiveStoreSubscription,
      storeProvider: hasActiveStoreSubscription ? ag.store_provider : null
    });
  });

  // The owner of an agency with a team: a code to their Telegram, typed back into POST /me/delete.
  api.post("/me/delete/code", async (req, res) => {
    const out = await AccountDeletion.sendCode(pool, req.session.broker, { ip: req.ip });
    return out.error ? refuse(res, out) : res.json(out);
  });

  // scope stays "account" or "agency" (what released apps know): "account" = closed now, sign out.
  api.post("/me/delete", async (req, res) => {
    const out = await AccountDeletion.requestDeletion(pool, req.session.broker, { source: "app", confirm: req.body?.confirm, code: req.body?.code, requestId: req.body?.requestId });
    if (out.error) return refuse(res, out);
    return res.json(out.scope === "agency" ? { ok: true, scope: "agency", confirmed: out.confirmed, codeRequired: !out.confirmed } : { ok: true, scope: "account" });
  });
}

module.exports = { register };
