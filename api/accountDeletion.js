// api/accountDeletion.js — POST /api/v1/me/delete { confirm: "DELETE" }: the app's "Delete account" (services/accountDeletion.js).
// A member is deactivated at once (the app's token stops working); the agency owner's request waits for a confirmation call.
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

  api.post("/me/delete", async (req, res) => {
    const out = await AccountDeletion.requestDeletion(pool, req.session.broker, { source: "app", confirm: req.body?.confirm });
    if (out.error === "confirm") return res.status(400).json({ error: "confirm" });
    if (out.error === "acting") return res.status(403).json({ error: "acting" });
    if (out.error) return res.status(404).json({ error: out.error });
    return res.json({ ok: true, scope: out.scope });
  });
}

module.exports = { register };
