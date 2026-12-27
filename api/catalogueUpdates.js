// api/catalogueUpdates.js — Smart catalogue updates ("7% increase on Badya from next month") and the review of a price sheet
// for the app. Managers and the agency owner only. Same services as the website (services/catalogueUpdates.js, services/priceSheets.js):
// the update is read into a card first, then applied (undo for 24 hours) or discarded; a sheet preview is applied or discarded.
"use strict";

const Updates = require("../services/catalogueUpdates");
const PriceSheets = require("../services/priceSheets");
const Catalogue = require("../services/catalogue");
const Plans = require("../domain/plans");
const RateLimit = require("../lib/rateLimit");
const { isManager } = require("../lib/authz");

const STATUS = { forbidden: 403, not_found: 404, too_late: 409, cannot_undo: 409, rate: 429, quota: 402, daily: 402, user: 402, off: 403 };

function register(api, { pool }) {
  const managers = (req, res, next) => (isManager(req.session.broker) ? next() : res.status(403).json({ error: "forbidden" }));
  const langOf = (req) => (req.session.broker.preferred_lang === "en" ? "en" : "ar");
  const fail = (res, out, lang) => res.status(STATUS[out.error] || 422).json({ error: out.error, message: Updates.errorText(out, lang, { surface: "api" }), input: out.input || null });
  const view = (u, lang, now = new Date()) => {
    const c = Updates.card(u, lang);
    return { id: u.id, status: u.status, action: u.action, input: u.input, title: c.title, lines: c.lines, units: u.units, canUndo: Updates.canUndo(u, now), createdAt: u.created_at, appliedAt: u.applied_at || null, createdByName: u.created_by_name || null };
  };

  api.get("/catalogue/updates", managers, async (req, res) => {
    const lang = langOf(req);
    return res.json({ items: (await Updates.listUpdates(pool, req.session.broker)).map((u) => view(u, lang)) });
  });

  // Reads what the manager typed into a card; nothing changes until it is applied.
  api.post("/catalogue/updates", managers, async (req, res) => {
    const actor = req.session.broker;
    const lang = langOf(req);
    const gate = await RateLimit.hit(pool, `extract:broker:${actor.id}`, RateLimit.LIMITS.extractBroker);
    if (!gate.allowed) return fail(res, { error: "rate" }, lang);
    const out = await Updates.interpret(pool, actor, { text: String(req.body?.text || ""), channel: "web", lang });
    return out.error ? fail(res, out, lang) : res.status(201).json({ update: view(out.update, lang) });
  });

  api.get("/catalogue/updates/:id", managers, async (req, res) => {
    const u = await Updates.getUpdate(pool, req.session.broker, req.params.id);
    return u ? res.json({ update: view(u, langOf(req)) }) : res.status(404).json({ error: "not_found" });
  });

  api.post("/catalogue/updates/:id/apply", managers, async (req, res) => {
    const lang = langOf(req);
    const out = await Updates.apply(pool, req.session.broker, req.params.id);
    return out.error ? fail(res, out, lang) : res.json({ update: view(out.update, lang), changed: out.changed });
  });
  api.post("/catalogue/updates/:id/discard", managers, async (req, res) => {
    const out = await Updates.discard(pool, req.session.broker, req.params.id);
    return out.error ? fail(res, out, langOf(req)) : res.json({ ok: true });
  });
  api.post("/catalogue/updates/:id/undo", managers, async (req, res) => {
    const out = await Updates.undo(pool, req.session.broker, req.params.id);
    return out.error ? fail(res, out, langOf(req)) : res.json({ ok: true, restored: out.restored, skipped: out.skipped });
  });

  // Price sheets of one project: the list with the project's price freshness, one preview, and apply / discard.
  const projectOf = async (req) => (await Catalogue.getProject(pool, req.session.broker, req.params.id))?.project || null;
  api.get("/catalogue/projects/:id/sheets", managers, async (req, res) => {
    const project = await projectOf(req);
    if (!project) return res.status(404).json({ error: "not_found" });
    const sheets = await PriceSheets.listSheets(pool, req.session.broker, project.id);
    return res.json({
      pricesUpdatedAt: project.prices_updated_at || null,
      freshness: project.prices_updated_at ? PriceSheets.freshness(project) : "none",
      sheets: sheets.map((s) => ({ id: s.id, fileName: s.file_name || null, status: s.status, summary: s.summary || {}, createdAt: s.created_at, appliedAt: s.applied_at || null, uploadedByName: s.uploaded_by_name || null }))
    });
  });

  api.get("/catalogue/projects/:id/sheets/:sid", managers, async (req, res) => {
    const project = await projectOf(req);
    const sheet = project && (await PriceSheets.getSheet(pool, req.session.broker, project.id, req.params.sid));
    if (!sheet) return res.status(404).json({ error: "not_found" });
    return res.json({
      sheet: {
        id: sheet.id, fileName: sheet.file_name || null, status: sheet.status, source: sheet.source, summary: sheet.summary || {}, createdAt: sheet.created_at,
        entries: (sheet.entries || []).map((e) => ({
          action: e.action, row: e.rowNumber ?? null, code: e.code || null, devCode: e.dev_code || null, type: e.property_type || null, bedrooms: e.bedrooms ?? null,
          area: e.area ?? null, areaTo: e.area_to ?? null, price: e.price ?? null, priceFrom: Boolean(e.price_from), perM2: e.per_m2 ?? null, oldPrice: e.old_price ?? null,
          sold: Boolean(e.sold), oldStatus: e.old_status || null, listingId: e.listing_id || null, error: e.error || null
        }))
      }
    });
  });

  api.post("/catalogue/projects/:id/sheets/:sid/apply", managers, async (req, res) => {
    const sold = Array.isArray(req.body?.sold) ? req.body.sold.map(String) : [];
    const r = await PriceSheets.apply(pool, req.session.broker, req.params.id, req.params.sid, { markSold: sold });
    if (r.error === "forbidden") return res.status(403).json({ error: "forbidden" });
    if (r.error === "not_found") return res.status(404).json({ error: "not_found" });
    if (r.error === "unit_limit") return res.status(403).json({ error: "unit_limit", message: Plans.unitLimitText(r.limit, langOf(req)) });
    if (r.error === "stale") return res.status(409).json({ error: "already_done" });
    if (r.error) return res.status(422).json({ error: r.error });
    return res.json({ ok: true, created: r.created, updated: r.updated, sold: r.sold });
  });
  api.post("/catalogue/projects/:id/sheets/:sid/discard", managers, async (req, res) => {
    const r = await PriceSheets.discard(pool, req.session.broker, req.params.id, req.params.sid);
    return r.error ? res.status(r.error === "forbidden" ? 403 : 404).json({ error: r.error }) : res.json({ ok: true });
  });
}

module.exports = { register };
