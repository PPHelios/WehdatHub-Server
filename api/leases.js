// api/leases.js — Leases being tracked: the list (own / team / all), marking a lease handled, and the WhatsApp contacts. Same services as the website.
"use strict";

const Leases = require("../services/leases");
const Store = require("../lib/listingStore");
const { canView } = require("../lib/authz");
const Rights = require("../services/unitRights");

const iso = (d) => d.toISOString().slice(0, 10);
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function register(api, { pool }) {
  api.get("/leases", async (req, res) => {
    const limit = 50;
    const offset = Number(req.query.offset);
    if (req.query.offset !== undefined && (!Number.isSafeInteger(offset) || offset < 0)) return res.status(400).json({ error: "invalid_offset" });
    const page = req.query.offset === undefined ? undefined : { offset, limit: limit + 1 };
    if (req.query.scope !== undefined && !["me", "team", "agency"].includes(req.query.scope)) return res.status(400).json({ error: "invalid_scope" });
    const [brokerId, teamLeadId] = ["broker", "team"].map((k) => String(req.query[k] || "") || null);
    if ([brokerId, teamLeadId].some((id) => id && !UUID_RE.test(id))) return res.status(400).json({ error: "invalid_scope" });
    const items = await Leases.list(pool, req.session.broker, { brokerId, teamLeadId, soon: req.query.soon === "1", expired: req.query.expired === "1", page, scope: req.query.scope, unassigned: req.query.unassigned === "1" });
    const nextOffset = page && items.length > limit ? offset + limit : null;
    if (nextOffset !== null) items.pop();
    res.json({ items: items.map((r) => ({ ...r, end: iso(r.end) })), ...(page && { nextOffset }) });
  });
  api.get("/leases/assignees", async (req, res) => {
    const items = await Leases.assignees(pool, req.session.broker);
    return items ? res.json({ items }) : res.status(403).json({ error: "forbidden" });
  });
  api.post("/leases/assign", async (req, res) => {
    if (!(await Rights.mayWrite(pool, req.session.broker))) return res.status(403).json({ error: "writes_off" });
    const out = await Leases.assign(pool, req.session.broker, req.body || {});
    return out.error ? res.status(out.error === "forbidden" ? 403 : 422).json({ error: out.error }) : res.json(out);
  });
  api.post("/units/:code/lease/note", async (req, res) => {
    const b = req.session.broker;
    if (!(await Rights.mayWrite(pool, b))) return res.status(403).json({ error: "writes_off" });
    const listing = await Store.findByCode(pool, b.agency_id, req.params.code);
    if (!listing || !canView(b, listing)) return res.status(404).json({ error: "not_found" });
    const out = await Leases.addNote(pool, b, listing, req.body?.note);
    return out.error ? res.status(out.error === "forbidden" ? 403 : 422).json({ error: out.error }) : res.json(out);
  });
  api.post("/units/:code/lease/done", async (req, res) => {
    const b = req.session.broker;
    if (!(await Rights.mayWrite(pool, b))) return res.status(403).json({ error: "writes_off" });
    const listing = await Store.findByCode(pool, b.agency_id, req.params.code);
    if (!listing || !canView(b, listing)) return res.status(404).json({ error: "not_found" });
    const out = await Leases.done(pool, b, listing, req.body?.kind, req.body || {});
    if (out.error) return res.status(out.error === "forbidden" ? 403 : out.error === "stale" ? 409 : 422).json({ error: out.error });
    return res.json({ ok: true });
  });
  api.post("/units/:code/lease/extend", async (req, res) => {
    const b = req.session.broker;
    if (!(await Rights.mayWrite(pool, b))) return res.status(403).json({ error: "writes_off" });
    const listing = await Store.findByCode(pool, b.agency_id, req.params.code);
    if (!listing || !canView(b, listing)) return res.status(404).json({ error: "not_found" });
    const out = await Leases.extend(pool, b, listing, req.body || {});
    if (out.error) return res.status(out.error === "forbidden" ? 403 : out.error === "stale" ? 409 : 422).json({ error: out.error });
    return res.json({ ok: true });
  });
  api.get("/units/:code/lease/contacts", async (req, res) => {
    const b = req.session.broker;
    if (req.query.party !== undefined && !["tenant", "owner"].includes(req.query.party)) return res.status(400).json({ error: "invalid_party" });
    const listing = await Store.findByCode(pool, b.agency_id, req.params.code);
    if (!listing || !canView(b, listing)) return res.status(404).json({ error: "not_found" });
    const lease = await Leases.forListing(pool, listing);
    if (!(await Leases.canRead(pool, b, listing, lease))) return res.status(403).json({ error: "forbidden" });
    if (!lease) return res.json({ tenant: null, owner: null, notes: [] });
    return res.json({ ...await Leases.contacts(pool, b, listing, lease, req.query.party), notes: await Leases.notes(pool, listing) });
  });
}

module.exports = { register };
