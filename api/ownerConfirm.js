// api/ownerConfirm.js — "Ask the owner" for the app. Same rules as the website (services/ownerConfirm.js).
"use strict";

const Store = require("../lib/listingStore");
const Authz = require("../lib/authz");
const OwnerConfirm = require("../services/ownerConfirm");
const UnitFixes = require("../services/unitFixes");

function register(api, { pool }) {
  const unitOf = async (req, res) => {
    const listing = await Store.findByCode(pool, req.session.broker.agency_id, req.params.code);
    if (listing && Authz.canView(req.session.broker, listing)) return listing;
    res.status(404).json({ error: "not_found" });
    return null;
  };

  // Before /units/:code, so "confirm" is not read as a unit code.
  // `fixes` (units with no photos or missing details) came later; an older app ignores it.
  api.get("/units/confirm", async (req, res) => {
    const brokerId = UnitFixes.pickBroker(req.session.broker, req.query.broker);
    const lists = await OwnerConfirm.listFor(pool, req.session.broker, { brokerId });
    return res.json({ ...lists, fixes: await UnitFixes.listFor(pool, req.session.broker, { brokerId }) });
  });

  api.get("/units/:code/owner-confirm", async (req, res) => {
    const listing = await unitOf(req, res);
    if (!listing) return;
    const can = await OwnerConfirm.mayAsk(pool, req.session.broker, listing);
    const pending = can ? await OwnerConfirm.pendingFor(pool, listing) : null;
    return res.json({ can: can && listing.status === "active", pending: pending && { id: Number(pending.id), answer: pending.answer, newPrice: pending.new_price === null ? null : Number(pending.new_price) } });
  });

  api.post("/units/:code/owner-link", async (req, res) => {
    const listing = await unitOf(req, res);
    if (!listing) return;
    const out = await OwnerConfirm.create(pool, req.session.broker, listing, { showPrice: req.body?.showPrice === true });
    if (!out.ok) return res.status(403).json({ error: out.error });
    return res.json({ url: out.url, whatsapp: out.whatsapp });
  });

  api.post("/units/:code/owner-phone-confirm", async (req, res) => {
    const listing = await unitOf(req, res);
    if (!listing) return;
    const out = await OwnerConfirm.confirmByPhone(pool, req.session.broker, listing);
    return out.ok ? res.json({ ok: true }) : res.status(403).json({ error: out.error });
  });

  api.post("/units/:code/owner-answer/:id", async (req, res) => {
    const listing = await unitOf(req, res);
    if (!listing) return;
    const out = await OwnerConfirm.decide(pool, req.session.broker, listing, req.params.id, req.body?.approve === true);
    if (out.ok) return res.json({ ok: true });
    return res.status(out.error === "stale" ? 409 : out.error === "not_found" ? 404 : 403).json({ error: out.error });
  });
}

module.exports = { register };
