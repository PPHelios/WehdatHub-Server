// api/savedSearches.js — The broker's saved searches for the app. Same service as the website (services/savedSearches.js).
"use strict";

const Saved = require("../services/savedSearches");
const Storage = require("../lib/supabase");
const { unitView } = require("./units");

const PAGE = 30;

function register(api, { pool }) {
  api.get("/saved-searches", async (req, res) => {
    const items = await Saved.list(pool, req.session.broker);
    res.json({ items: items.map((x) => ({ id: x.id, name: x.name, alerts: Boolean(x.alerts), total: x.total, fresh: x.fresh })), max: Saved.MAX_SAVED, max_alerts: Saved.MAX_ALERTING });
  });
  api.post("/saved-searches", async (req, res) => {
    const out = await Saved.save(pool, req.session.broker, { token: req.body?.f, name: req.body?.name, alerts: req.body?.alerts });
    if (out.error) return res.status(out.error === "limit" || out.error === "limit_alerts" ? 409 : 422).json({ error: out.error === "limit" ? "saved_search_limit" : out.error });
    return res.json({ ok: true, id: out.id, ...(out.alertsBlocked ? { alertsBlocked: out.alertsBlocked } : {}) });
  });
  // Opens one: its units now (the first page), and marks them as seen so "new" counts from here.
  api.get("/saved-searches/:id", async (req, res) => {
    const b = req.session.broker;
    const saved = await Saved.get(pool, b, req.params.id);
    if (!saved) return res.status(404).json({ error: "not_found" });
    const out = await Saved.run(pool, b.agency_id, saved.filters, { pageSize: PAGE });
    await Saved.markSeen(pool, saved.id, out.ids);
    const photos = out.rows.length
      ? (await pool.query("SELECT DISTINCT ON (listing_id) listing_id, url FROM listing_images WHERE listing_id = ANY($1::uuid[]) AND agency_id = $2 AND (role IS NULL OR role NOT IN ('document', 'unrelated')) ORDER BY listing_id, position", [out.rows.map((r) => r.id), b.agency_id])).rows
      : [];
    const photoOf = new Map(photos.map((p) => [p.listing_id, p.url]));
    return res.json({ name: saved.name, total: out.total, items: out.rows.map((r) => ({ ...unitView(r), mine: r.broker_id === b.id, photo: photoOf.has(r.id) ? Storage.photoUrl(photoOf.get(r.id)) : null, thumb: photoOf.has(r.id) ? Storage.thumbUrl(photoOf.get(r.id)) : null })) });
  });
  api.post("/saved-searches/:id/rename", async (req, res) => {
    const out = await Saved.rename(pool, req.session.broker, req.params.id, req.body?.name);
    if (out.error) return res.status(out.error === "not_found" ? 404 : 422).json({ error: out.error });
    return res.json(out);
  });
  api.post("/saved-searches/:id/delete", async (req, res) => {
    return (await Saved.remove(pool, req.session.broker, req.params.id)) ? res.json({ ok: true }) : res.status(404).json({ error: "not_found" });
  });
}

module.exports = { register };
