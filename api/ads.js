// api/ads.js — Ad Studio for the app: the JSON twins of web/routes/ads.js (Prepare ad) and web/routes/adsPage.js (the agency's
// Ads settings). Same services, same rules: a unit's ad for whoever may see the unit (not data entry); /ads/* for the agency's
// owner and managers only, everyone else gets the ordinary 404. Warnings never block and never carry text.
"use strict";

const Authz = require("../lib/authz");
const Watermark = require("../lib/watermark");
const AdText = require("../domain/adText");
const CompoundAds = require("../services/compoundAds");
const AdSettings = require("../services/adSettings");
const AdPrepare = require("../services/adPrepare");
const { logOperation } = require("../lib/db");

const NOT_FOUND = { error: "not_found" };
const bare = (list) => list.map(({ kind, start, end }) => ({ kind, start, end }));
const bareByField = (byField) => Object.fromEntries(Object.entries(byField).map(([f, w]) => [f, bare(w)]));
const isUuid = (s) => /^[0-9a-f-]{36}$/i.test(String(s || ""));

function register(api, { pool }) {
  const unitFor = (req) => AdPrepare.unitFor(pool, req.session.broker, req.params.code);
  const managers = (req, res, next) => (Authz.isManager(req.session.broker) && req.session.broker.agency_id ? next() : res.status(404).json(NOT_FOUND));

  // GET /units/:code/ad?platform&lang&price&contact&logo=1|0&hooks=a,b → the ad text, its warnings and the photos for the platform.
  api.get("/units/:code/ad", async (req, res) => {
    const { broker } = req.session;
    const listing = await unitFor(req);
    if (!listing) return res.status(404).json(NOT_FOUND);
    const q = req.query;
    const { opts, ad, warnings, hooks, images, hasLogo, logoVersion, platform: p } = await AdPrepare.prepare(pool, listing, broker, { platform: q.platform, lang: q.lang, price: q.price, contact: q.contact, logo: q.logo, hooks: q.hooks });
    const code = encodeURIComponent(listing.code);
    const logo = opts.logo && hasLogo ? `&logo=1&v=${logoVersion}` : "";
    logOperation(pool, { agency_id: broker.agency_id, broker_id: broker.id, listing_code: listing.code, operation_type: "ad_prepared", metadata: { platform: opts.platform, lang: opts.lang, logo: opts.logo, price: opts.price, channel: "app" } });
    return res.json({
      text: ad.text,
      parts: ad.parts,
      format: ad.format,
      hashtags: ad.hashtags,
      options: opts,
      hooks: hooks.map(({ key, ar, en }) => ({ key, ar, en })),
      warnings: bare(warnings),
      photos: images.map((i) => ({ id: i.id, url: `/api/v1/units/${code}/ad/photos/${i.id}?fit=${p.fit}${logo}` })),
      hasLogo,
      maxPhotos: p.photos,
      fit: p.fit,
      canEditAgency: Authz.isManager(broker),
      compoundPlaceId: listing.place_id || null
    });
  });

  // POST /units/:code/ad/check { text } → { warnings } on the edited text.
  api.post("/units/:code/ad/check", async (req, res) => {
    const listing = await unitFor(req);
    if (!listing) return res.status(404).json(NOT_FOUND);
    const text = String(req.body?.text || "").slice(0, 6000);
    const agency = await AdPrepare.agencyOf(pool, listing.agency_id);
    return res.json({ warnings: bare(AdPrepare.warningsFor(text, listing, req.session.broker, agency)) });
  });

  // GET /units/:code/ad/photos/:id?fit&logo=1 → the photo shaped and branded (JPEG), or as stored when busy.
  api.get("/units/:code/ad/photos/:id", async (req, res) => {
    const out = await AdPrepare.photo(pool, req.session.broker, { code: req.params.code, id: req.params.id, fit: req.query.fit, logo: req.query.logo }, { channel: "app", path: "/api/v1/units/:code/ad/photos/:id" });
    if (!out) return res.status(404).json(NOT_FOUND);
    return res.set(AdPrepare.photoHeaders(out, req.query)).send(out.buffer);
  });

  // ---- The agency's Ads settings (owner and managers) ----------------------------------------------------------------------
  api.get("/ads/compounds", managers, async (req, res) =>
    res.json(await CompoundAds.agencyList(pool, req.session.broker.agency_id, { q: String(req.query.q || "").slice(0, 80), filter: String(req.query.filter || "ours"), page: req.query.page }))
  );

  api.get("/ads/compounds/:placeId", managers, async (req, res) => {
    const { broker } = req.session;
    const r = await CompoundAds.resolve(pool, broker.agency_id, req.params.placeId);
    if (!r) return res.status(404).json(NOT_FOUND);
    return res.json({ library: r.library, own: r.own, libraryUpdated: r.libraryUpdated, sampleUnit: await AdPrepare.sampleUnit(pool, broker.agency_id, r.library.place_id) });
  });

  api.put("/ads/compounds/:placeId", managers, async (req, res) => {
    const r = await CompoundAds.saveAgency(pool, req.session.broker, req.params.placeId, req.body || {});
    if (r.error === "not_found" || r.error === "forbidden") return res.status(404).json(NOT_FOUND);
    if (r.error) return res.status(422).json({ error: r.error, field: r.field || null });
    return res.json({ warnings: bareByField(r.warnings) });
  });

  api.delete("/ads/compounds/:placeId", managers, async (req, res) => {
    if (!isUuid(req.params.placeId)) return res.status(404).json(NOT_FOUND);
    const r = await CompoundAds.resetAgency(pool, req.session.broker, req.params.placeId);
    return res.json({ ok: true, removed: r.removed });
  });

  api.get("/ads/settings", managers, async (req, res) => {
    const agency = await AdPrepare.agencyOf(pool, req.session.broker.agency_id);
    const s = agency.ad_settings || {};
    return res.json({
      blocks: AdSettings.blocksOf(s),
      fixedBlocks: AdSettings.FIXED_BLOCKS,
      texts: Object.fromEntries(Object.keys(AdSettings.TEXTS).map((f) => [f, s[f] || null])),
      limits: AdSettings.TEXTS,
      hashtags: s.hashtags || [],
      logo: Watermark.logoStyle(s),
      hasLogo: Boolean(agency.logo_url),
      logoVersion: Watermark.logoVersion(agency.logo_url, s),
      canUploadLogo: Authz.isAgencyOwner(req.session.broker)
    });
  });

  // PUT /ads/settings/style { blocks: [{ key, on }] in order, intro_ar…about_en, hashtags } → { ok, warnings }.
  api.put("/ads/settings/style", managers, async (req, res) => {
    const body = req.body || {};
    const form = { ...body };
    if (Array.isArray(body.blocks)) {
      body.blocks.forEach((b, i) => {
        if (!AdText.DEFAULT_BLOCKS.includes(b?.key)) return;
        form[`on_${b.key}`] = b.on ? "1" : "";
        form[`pos_${b.key}`] = i + 1;
      });
    }
    const r = await AdSettings.saveStyle(pool, req.session.broker, form);
    if (r.error === "forbidden") return res.status(404).json(NOT_FOUND);
    if (r.error) return res.status(422).json({ error: r.error, field: r.field || null });
    const agency = await AdPrepare.agencyOf(pool, req.session.broker.agency_id);
    return res.json({ ok: true, warnings: bareByField(AdPrepare.styleWarnings(agency.ad_settings || {}, agency)) });
  });

  // PUT /ads/settings/logo { position, size, opacity (30–100) } → { ok, logo }.
  api.put("/ads/settings/logo", managers, async (req, res) => {
    const r = await AdSettings.saveLogo(pool, req.session.broker, req.body || {});
    if (r.error) return res.status(404).json(NOT_FOUND);
    return res.json({ ok: true, logo: AdSettings.readLogo(req.body || {}) });
  });

  api.get("/ads/logo-preview", managers, async (req, res) => {
    const out = await AdPrepare.logoPreview(pool, req.session.broker, req.query, { path: "/api/v1/ads/logo-preview" });
    if (!out) return res.status(404).json(NOT_FOUND);
    return res.set({ "Content-Type": "image/jpeg", "Cache-Control": "private, no-cache" }).send(out);
  });
}

module.exports = { register };
