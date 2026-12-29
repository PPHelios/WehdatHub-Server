// api/more.js — Projects catalogue, project library, compare, plan, usage and the platform pages for the app. Same services and
// role rules as the website (the services decide who may do what).
"use strict";

const Catalogue = require("../services/catalogue");
const Lib = require("../services/globalProjects");
const Compare = require("../lib/compareLinks");
const Billing = require("../services/billing");
const Credits = require("../services/credits");
const Referrals = require("../services/referrals");
const OwnerAgencies = require("../services/ownerAgencies");
const AccountDeletion = require("../services/accountDeletion");
const AgencyCreate = require("../services/agencyCreate");
const Signup = require("../services/signup");
const Dash = require("../services/dashboards");
const Period = require("../lib/period");
const { isManager, isAgencyOwner } = require("../lib/authz");
const Gallery = require("../services/projectGallery");
const G = require("../domain/gallery");
const PhotoSort = require("../services/photoSort");
const Storage = require("../lib/supabase");
const RateLimit = require("../lib/rateLimit");
const { uploads } = require("../web/uploads");

// A project's photos: up to ${G.MAX_FILES} at a time. New-project photos are images only; the gallery upload also takes a PDF (sorted by AI).
const PHOTOS = { name: "doc", maxCount: G.MAX_FILES, accept: /^image\/(jpeg|png|webp)$/ };
const GALLERY_DOC = { name: "doc", maxCount: G.MAX_FILES, accept: /^(application\/pdf|image\/(jpeg|png|webp))$/ };
const uploadPhotos = uploads([PHOTOS], { maxMb: 25 });
const uploadGallery = uploads([GALLERY_DOC], { maxMb: 25 });

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const CODE = { forbidden: 403, not_found: 404, duplicate: 409 };
const fail = (res, r, status) => res.status(CODE[r.error] || status || 422).json({ error: r.error || "failed", ...(r.field ? { field: r.field } : {}), ...(r.remove ? { used: r.used, limit: r.limit, remove: r.remove } : {}) });

function register(api, { pool }) {
  const managers = (req, res, next) => (isManager(req.session.broker) ? next() : res.status(403).json({ error: "forbidden" }));
  const agencyOwner = (req, res, next) => (isAgencyOwner(req.session.broker) ? next() : res.status(403).json({ error: "forbidden" }));
  const platform = (req, res, next) => (Dash.isOwner(req.session.broker) ? next() : res.status(404).json({ error: "not_found" }));

  // Projects
  api.get("/catalogue", async (req, res) => {
    const actor = req.session.broker;
    const archived = req.query.archived === "1";
    // The same filters as the website's catalogue search: place (an area or sub-area id), features, developer, bedrooms, price up to.
    const features = [].concat(req.query.f || []);
    const [projects, developers] = await Promise.all([
      Catalogue.listProjectsPage(pool, actor, { q: req.query.q, page: req.query.page, archived, place: req.query.pl, features, developer: req.query.dev, bedrooms: req.query.bed, maxPrice: req.query.max }),
      Catalogue.listDevelopersPage(pool, actor, { q: req.query.dq, page: req.query.dp })
    ]);
    res.json({ projects, developers, canEdit: isManager(actor) });
  });

  // The search box (places, features, developers, projects), the developer list of the project form, and the message reader: the website's twins.
  const ProjectPaste = require("../services/projectPaste");
  const langOf = (req) => (req.session.broker.preferred_lang === "en" ? "en" : "ar");
  api.get("/catalogue/search-box", async (req, res) => res.json({ items: await ProjectPaste.searchBox(pool, req.session.broker, req.query.q, langOf(req)) }));
  api.get("/catalogue/developers/suggest", managers, async (req, res) => res.json({ items: await ProjectPaste.developerBox(pool, req.session.broker, req.query.q) }));
  api.post("/catalogue/projects/read", managers, async (req, res) => res.json(await ProjectPaste.read(pool, req.session.broker, String((req.body || {}).text || ""), langOf(req))));

  api.get("/catalogue/projects/:id", async (req, res) => {
    const actor = req.session.broker;
    const data = UUID.test(req.params.id) ? await Catalogue.getProject(pool, actor, req.params.id) : null;
    if (!data) return res.status(404).json({ error: "not_found" });
    // The project's photos: shared first, then layouts (hidden ones only for managers); the first shared photo is the cover.
    const gal = await Gallery.list(pool, actor, req.params.id);
    const order = { shared: 0, layout: 1, hidden: 2 };
    const images = (gal ? gal.images : [])
      .filter((i) => isManager(actor) || i.role !== "hidden")
      .sort((a, b) => order[a.role] - order[b.role] || a.position - b.position)
      .map((i) => ({ id: i.id, url: Storage.photoUrl(i.url), role: i.role, kind: i.kind, mime: i.mime, match_status: i.match_status || null, listing_ids: i.listing_ids || [] }));
    const cover = images.find((i) => i.role === "shared" && String(i.mime).startsWith("image/"));
    const materials = data.materials.map((m) => ({ ...m, url: Storage.photoUrl(m.url) }));
    return res.json({ ...data, materials, images, cover_url: cover ? cover.url : null, canEdit: isManager(actor), photo_sort: isManager(actor) && (await PhotoSort.available(pool, actor.agency_id)) });
  });

  // Photos of a new or existing project (the website's upload twin): images only, up to 10, no AI: every photo is shared with all units.
  // The AI sort is the separate, explicit gallery call below.
  const uploadGate = (req, res) => RateLimit.apiGate(pool, res, `upload:broker:${req.session.broker.id}`, RateLimit.LIMITS.uploadBroker);
  const galleryAnswer = (res, r) => {
    if (r.error === "forbidden") return res.status(403).json({ error: "forbidden" });
    if (r.error === "not_found") return res.status(404).json({ error: "not_found" });
    if (r.error) return res.status(r.error === "ALLOWANCE" ? 402 : 422).json({ error: r.error, left: r.left, needed: r.needed });
    return res.json(r);
  };
  api.post("/catalogue/projects/:id/photos", managers, uploadPhotos, async (req, res) => {
    if (!(await uploadGate(req, res))) return;
    return galleryAnswer(res, await Gallery.upload(pool, req.session.broker, req.params.id, { files: (req.files && req.files.doc) || [], sort: false }));
  });
  // "Sort with AI" (explicit, uses pages from the month's allowance; sort=1 is required for a PDF while photo sorting is on). Answers carry { error: ALLOWANCE, left, needed } like the website.
  api.post("/catalogue/projects/:id/gallery", managers, uploadGallery, async (req, res) => {
    if (!(await uploadGate(req, res))) return;
    const body = req.body || {};
    return galleryAnswer(res, await Gallery.upload(pool, req.session.broker, req.params.id, { files: (req.files && req.files.doc) || [], pages: body.pages, sort: body.sort === "1" || body.sort === "true" }));
  });
  api.post("/catalogue/projects/:id/gallery/:imageId", managers, async (req, res) => {
    const b = req.body || {};
    return galleryAnswer(res, await Gallery.update(pool, req.session.broker, req.params.id, req.params.imageId, { role: b.role, listingIds: Array.isArray(b.units) ? b.units : b.units_sent ? [].concat(b.unit || []) : undefined }));
  });
  api.post("/catalogue/projects/:id/gallery/:imageId/delete", managers, async (req, res) => galleryAnswer(res, await Gallery.remove(pool, req.session.broker, req.params.id, req.params.imageId)));

  api.post("/catalogue/projects/:id/archive", managers, async (req, res) => {
    const r = await Catalogue.archiveProject(pool, req.session.broker, req.params.id, req.body?.archived === true || req.body?.archived === "1");
    return r?.error ? fail(res, r) : res.json({ ok: true });
  });

  api.post("/catalogue/projects/:id/clarify", managers, async (req, res) => {
    const r = await Catalogue.addClarification(pool, req.session.broker, req.params.id, req.body || {});
    return r?.error ? fail(res, r) : res.json({ ok: true });
  });

  // Catalogue editing (managers): the same services as the website's forms. Files (project image, price list) stay on the website.
  const ok = (res, r) => (r?.error ? fail(res, r) : res.json({ ok: true, id: r?.id || r?.project?.id || r?.developer?.id || null }));
  api.post("/catalogue/developers", managers, async (req, res) => ok(res, await Catalogue.saveDeveloper(pool, req.session.broker, req.body || {})));
  api.post("/catalogue/developers/:id", managers, async (req, res) => ok(res, await Catalogue.saveDeveloper(pool, req.session.broker, { ...(req.body || {}), id: req.params.id })));
  api.post("/catalogue/projects", managers, async (req, res) => ok(res, await Catalogue.saveProject(pool, req.session.broker, req.body || {})));
  api.post("/catalogue/projects/:id", managers, async (req, res) => ok(res, await Catalogue.saveProject(pool, req.session.broker, { ...(req.body || {}), id: req.params.id })));
  api.post("/catalogue/projects/:id/phases", managers, async (req, res) => ok(res, await Catalogue.savePhase(pool, req.session.broker, req.params.id, req.body || {})));
  api.post("/catalogue/projects/:id/phases/:phaseId/delete", managers, async (req, res) => ok(res, await Catalogue.deletePhase(pool, req.session.broker, req.params.id, req.params.phaseId)));
  api.post("/catalogue/projects/:id/plans", managers, async (req, res) => ok(res, await Catalogue.savePlan(pool, req.session.broker, req.params.id, req.body || {})));
  api.post("/catalogue/projects/:id/plans/:planId/approve", managers, async (req, res) => ok(res, await Catalogue.approvePlan(pool, req.session.broker, req.params.id, req.params.planId)));
  api.post("/catalogue/projects/:id/plans/:planId/delete", managers, async (req, res) => ok(res, await Catalogue.deletePlan(pool, req.session.broker, req.params.id, req.params.planId)));

  // Library (sync the prebuilt file once per process, matching web/routes/globalProjects.js)
  let librarySynced = null;
  const syncLibraryOnce = () => (librarySynced ||= Lib.syncFile(pool).catch((e) => { librarySynced = null; console.warn("Library sync failed:", e.message); }));
  api.get("/library", managers, async (req, res) => {
    await syncLibraryOnce();
    const out = await Lib.listPage(pool, { agencyId: req.session.broker.agency_id, q: String(req.query.q || "").slice(0, 60), page: req.query.page });
    res.json(out);
  });

  api.post("/library/:id/use", managers, async (req, res) => {
    const r = await Lib.use(pool, req.session.broker, req.params.id);
    return r.ok ? res.json({ ok: true, projectId: r.project.id }) : fail(res, r);
  });

  // Compare units for a client (a link to share)
  api.get("/compare", async (req, res) => res.json({ items: await Compare.linksOf(pool, req.session.broker) }));
  api.post("/compare/:id/answer", async (req, res) => {
    const out = await Compare.recordByBroker(pool, req.session.broker, req.params.id, String(req.body?.code || ""), String(req.body?.answer || ""), String(req.body?.reason || ""));
    return out.ok ? res.json({ ok: true }) : res.status(out.error === "not_found" ? 404 : 422).json({ error: out.error });
  });
  api.post("/compare", async (req, res) => {
    const codes = Compare.parseCodes(req.body?.codes || []);
    const out = await Compare.createCompareLink(pool, req.session.broker, codes, { lang: req.body?.lang === "en" ? "en" : "ar", planState: req.planState, lead: req.body?.lead || null });
    return out.error ? res.status(out.error === "count" ? 400 : 422).json({ error: out.error, missing: out.missing || [] }) : res.json(out);
  });

  // Plan and usage
  api.get("/plan", async (req, res) => {
    const b = req.session.broker;
    if (!isManager(b)) return res.status(403).json({ error: "forbidden" }); // the plan and its payments are for managers and the agency owner
    const [allowance, payTo, limits, agency] = await Promise.all([Billing.allowance(pool, b.agency_id), Billing.payTo(pool), Billing.planLimits(pool), Billing.agencyRow(pool, b.agency_id)]);
    const manager = isManager(b);
    const [payments, requests, referral] = manager ? await Promise.all([Billing.paymentsOf(pool, b.agency_id), Credits.requestsOf(pool, b.agency_id), Referrals.summary(pool, b.agency_id)]) : [[], [], null];
    const isOwner = isAgencyOwner(b);
    const Plans = require("../domain/plans");
    const canPay = isOwner || Boolean(agency?.manager_can_renew_plan);
    const canBuyCredits = isOwner || Boolean(agency?.manager_can_buy_credits);
    const running = allowance.source === "paid" && !allowance.agency?.guided_pilot;
    const { id: activePlanId } = allowance.plan || {};
    const currentTier = Plans.tierOf(activePlanId);
    const upgrades = Billing.upgradeQuotes(agency);
    const paymentChoices = [];
    if (canPay) for (const p of Billing.plansFor(agency)) {
      const pid = p.id;
      const tier = Plans.tierOf(pid);
      if (running && currentTier >= 0 && tier > currentTier) {
        if (upgrades[pid]) paymentChoices.push({ kind: "upgrade", plan: pid, name: p.name, amount: upgrades[pid].amount });
        continue;
      }
      for (const months of Plans.periodsOf(p)) {
        if (running && Billing.planChangeError(agency, allowance, pid, months)) continue;
        paymentChoices.push({ kind: "plan", plan: pid, months, name: p.name, amount: Billing.renewalPrice(agency, pid, months)?.amount ?? Plans.priceFor(p, months) });
      }
    }
    if (canBuyCredits && !allowance.ladder) for (const bundle of Plans.BUNDLES) {
      paymentChoices.push({ kind: "credit_bundle", bundle: bundle.id, name: bundle.name, amount: bundle.priceEgp });
    }
    res.json({
      allowance: Billing.publicAllowance(allowance),
      payTo,
      limits,
      payments: payments.map(Billing.publicPayment),
      requests,
      referral,
      canPay,
      canBuyCredits,
      paymentChoices,
      managerCanRenewPlan: Boolean(agency?.manager_can_renew_plan),
      managerCanBuyCredits: Boolean(agency?.manager_can_buy_credits)
    });
  });

  api.post("/plan/credit-request", agencyOwner, async (req, res) => {
    const r = await Credits.requestMore(pool, req.session.broker, { credits: req.body?.credits, note: req.body?.note });
    return r.error ? fail(res, r) : res.json({ ok: true });
  });

  api.post("/plan/pay", async (req, res) => {
    const b = req.session.broker;
    if (!isManager(b)) return res.status(403).json({ error: "forbidden" });
    const r = await Billing.requestPayment(pool, b, { kind: req.body?.kind, plan: req.body?.plan, months: req.body?.months, bundle: req.body?.bundle });
    if (r.error) {
      const status = r.error === "forbidden" || r.error === "owner_only" ? 403 : 400;
      return fail(res, r, status);
    }
    const BillingNotices = require("../services/billingNotices");
    BillingNotices.paymentRequested(r.payment, r.agency, b, pool);
    return res.json({ ok: true, payment: Billing.publicPayment(r.payment) });
  });

  // Authoritative RevenueCat sync after an in-app purchase or restore (whitelisted in readonly/blocked states).
  api.post("/plan/iap-sync", async (req, res) => {
    const b = req.session.broker;
    if (b.test_real || b.view_of || b.sample_of) {
      return res.status(403).json({ error: b.sample_of ? "sample_view" : "acting" });
    }
    if (!isAgencyOwner(b)) return res.status(403).json({ error: "forbidden" });
    if (!(await RateLimit.apiGate(pool, res, `iap_sync:${b.agency_id}`, { max: 10, windowSec: 60 }))) return;
    const StoreBilling = require("../services/storeBilling");
    const out = await StoreBilling.syncAgencyFromRevenueCat(pool, b.agency_id, { reason: "client_sync" });
    if (!out.ok) return res.status(out.status || 503).json({ error: out.error });
    return res.json(out);
  });

  const proofUpload = uploads([{ name: "proof", maxCount: 1, accept: /^image\/(png|jpeg|webp)$/ }], { maxMb: 3 });
  api.post("/plan/payments/:id/proof", proofUpload, async (req, res) => {
    const r = await Billing.submitProof(pool, req.session.broker, req.params.id, { reference: req.body?.reference, file: req.files?.proof?.[0] });
    if (r.error) return fail(res, r, r.error === "forbidden" || r.error === "owner_only" ? 403 : 400);
    require("../services/billingNotices").paymentReported(r.payment, r.agency, pool);
    return res.json({ ok: true, payment: Billing.publicPayment(r.payment) });
  });

  api.post("/plan/payments/:id/cancel", async (req, res) => {
    const r = await Billing.cancelOwn(pool, req.session.broker, req.params.id);
    if (r.error) return fail(res, r, r.error === "forbidden" || r.error === "owner_only" ? 403 : 400);
    if (r.hadProof) require("../services/billingNotices").paymentCancelled(r.payment, r.agency, pool);
    return res.json({ ok: true });
  });

  api.post("/platform/payments/:id/reject", platform, async (req, res) => {
    const r = await Billing.rejectPayment(pool, req.params.id, req.body?.reason);
    if (r.error) return fail(res, r, 400);
    await require("../services/billingNotices").paymentRejected(pool, r.payment).catch(() => {});
    return res.json({ ok: true });
  });

  api.post("/agency/billing-permissions", agencyOwner, async (req, res) => {
    const r = await Billing.updateBillingPermissions(pool, req.session.broker, req.session.broker.agency_id, {
      managerCanRenewPlan: req.body?.managerCanRenewPlan,
      managerCanBuyCredits: req.body?.managerCanBuyCredits
    });
    return r.error ? fail(res, r) : res.json(r);
  });

  api.get("/search/credits", async (req, res) => {
    const broker = req.session.broker;
    const canSeeAgency = isManager(broker);
    const [standing, allowance] = await Promise.all([
      require("../services/aiUserLimits").standing(pool, broker.agency_id, broker.id),
      canSeeAgency ? Billing.allowance(pool, broker.agency_id) : null
    ]);
    const credits = allowance?.credits;
    return res.json({
      personal: { used: standing.used, limit: standing.allowance, remaining: standing.remaining },
      ...(credits ? { agency: { used: credits.used, limit: credits.limit, remaining: Math.max(0, credits.limit - credits.used) } } : {})
    });
  });

  api.get("/usage", async (req, res) => {
    const b = req.session.broker;
    const [allowance, ai, creditActions] = await Promise.all([
      Billing.allowance(pool, b.agency_id),
      require("../services/aiUserLimits").overview(pool, b),
      Credits.actions(pool)
    ]);
    res.json({ allowance: Billing.publicAllowance(allowance), ai, creditActions });
  });

  // AI limits (rights live in the service: the agency owner, or a manager the owner allowed) and FX rates (managers). Agency comes from the session only.
  const AiLimits = require("../services/aiUserLimits");
  const Fx = require("../services/fx");
  const overviewOf = async (req) => ({ ai: await AiLimits.overview(pool, req.session.broker) });
  api.post("/usage/ai-limits", async (req, res) => {
    const b = req.session.broker;
    const body = req.body || {};
    const overrides = {};
    for (const [id, v] of Object.entries(body.overrides && typeof body.overrides === "object" ? body.overrides : {})) if (UUID.test(id)) overrides[id] = v;
    const r = await AiLimits.save(pool, b, { mode: body.mode, defaultCredits: body.defaultCredits, overrides });
    if (!r.ok) return fail(res, r);
    res.json(await overviewOf(req));
  });
  api.post("/usage/ai-limits/managers", async (req, res) => {
    const r = await AiLimits.setManagerCanEdit(pool, req.session.broker, (req.body || {}).allowed === true);
    if (!r.ok) return fail(res, r, 403);
    res.json(await overviewOf(req));
  });
  api.get("/fx", managers, async (req, res) => {
    const { rates, saved, usingDefault } = await Fx.loadRateStatus(pool, req.session.broker.agency_id);
    const activeDefault = await Fx.missingRates(pool, req.session.broker.agency_id, saved);
    res.json({ rates, saved, usingDefault, activeUsingDefault: activeDefault, missing: activeDefault });
  });
  api.post("/fx", managers, async (req, res) => {
    const { USD, EUR, referenceCurrency, referenceRate } = req.body || {};
    const out = await Fx.saveRates(pool, req.session.broker, { USD, EUR, referenceCurrency, referenceRate });
    if (out.error) return fail(res, out);
    res.json({ rates: out.rates });
  });

  // Platform (the app owner's pages)
  api.get("/platform", platform, async (req, res) => {
    const b = req.session.broker;
    const per = Period.parse(req.query.period);
    const [dashboard, period, agencies, signupOpen, pendingPayments] = await Promise.all([
      Dash.ownerDashboard(pool, b),
      Dash.ownerPeriod(pool, b, per),
      OwnerAgencies.list(pool),
      Signup.isOpen(pool),
      Billing.pendingPayments(pool)
    ]);
    res.json({ dashboard, period, agencies, signupOpen, pendingPayments, paymentChannels: await Billing.paymentChannels(pool) });
  });

  api.post("/platform/payment-channels", platform, async (req, res) => {
    const { sms, telegram } = req.body || {};
    if (typeof sms !== "boolean" || typeof telegram !== "boolean") return res.status(422).json({ error: "invalid_channels" });
    await Billing.setSetting(pool, "payment_channels", { sms, telegram });
    return res.json({ ok: true });
  });

  api.post("/platform/payments/:id/confirm", platform, async (req, res) => {
    const r = await Billing.confirmPayment(pool, req.params.id, { received: req.body?.received, allowShort: req.body?.allowShort === true });
    if (r.error) return fail(res, r, ["upgrade_stale", "not_allowed", "seats_over", "account_closed"].includes(r.error) ? 409 : 400);
    const BillingNotices = require("../services/billingNotices");
    await BillingNotices.paymentConfirmed(pool, r).catch((e) => console.warn("Payment notice failed:", e.message));
    return res.json({ ok: true, payment: Billing.publicPayment(r.payment) });
  });

  api.post("/platform/payments/:id/cancel", platform, async (req, res) => {
    const r = await Billing.cancelPayment(pool, req.params.id);
    if (r.error) return fail(res, r, 400);
    return res.json({ ok: true, payment: Billing.publicPayment(r.payment) });
  });

  api.get("/platform/agencies/:id", platform, async (req, res) => {
    if (!UUID.test(req.params.id)) return fail(res, { error: "not_found" });
    const [a, insight] = await Promise.all([OwnerAgencies.get(pool, req.params.id), require("../services/ownerInsight").insight(pool, req.params.id)]);
    return a ? res.json({ agency: a, insight }) : fail(res, { error: "not_found" });
  });

  api.post("/platform/agencies/:id/plan", platform, async (req, res) => {
    if (!UUID.test(req.params.id)) return fail(res, { error: "not_found" });
    const r = await OwnerAgencies.setPlan(pool, req.session.broker, req.params.id, { plan: req.body?.plan, until: req.body?.until || null, months: req.body?.months ?? null, pilot: req.body?.pilot === true || req.body?.pilot === "1", shorten: req.body?.shorten === true });
    return r.error ? fail(res, r) : res.json({ ok: true });
  });

  // Adds months to the paid time: { months, amount } for money received, or { months, gift: true }.
  api.post("/platform/agencies/:id/extend", platform, async (req, res) => {
    if (!UUID.test(req.params.id)) return fail(res, { error: "not_found" });
    const r = await OwnerAgencies.extend(pool, req.session.broker, req.params.id, { months: req.body?.months, amount: req.body?.amount, gift: req.body?.gift === true });
    return r.error ? fail(res, r) : res.json({ ok: true, paidUntil: r.agency.paid_until, payment: Billing.publicPayment(r.payment) });
  });

  // Confirmed account deletions waiting to be erased, with their due date.
  api.get("/platform/deletions", platform, async (req, res) => res.json({ items: await AccountDeletion.openRequests(pool) }));
  api.post("/platform/deletions/:id/done", platform, async (req, res) => {
    if (!UUID.test(req.params.id)) return fail(res, { error: "not_found" });
    const r = await AccountDeletion.markHandled(pool, req.session.broker, req.params.id);
    return r.error ? fail(res, r) : res.json({ ok: true });
  });

  api.post("/platform/agencies/:id/suspend", platform, async (req, res) => {
    if (!UUID.test(req.params.id)) return fail(res, { error: "not_found" });
    const r = await OwnerAgencies.suspend(pool, req.session.broker, req.params.id);
    return r.error ? fail(res, r) : res.json({ ok: Boolean(r.ok), brokers: r.brokers });
  });

  api.post("/platform/agencies/:id/resume", platform, async (req, res) => {
    if (!UUID.test(req.params.id)) return fail(res, { error: "not_found" });
    const r = await OwnerAgencies.resume(pool, req.session.broker, req.params.id);
    return r.error ? fail(res, r) : res.json({ ok: Boolean(r.ok), brokers: r.brokers });
  });

  api.post("/platform/announce", platform, async (req, res) => {
    const r = await OwnerAgencies.announce(pool, req.session.broker, { title: req.body?.title, body: req.body?.body });
    return r.ok ? res.json({ ok: true, sent: r.sent }) : fail(res, r);
  });

  api.post("/platform/signup", platform, async (req, res) => {
    await Signup.setOpen(pool, req.body?.open === true || req.body?.open === "1");
    res.json({ ok: true });
  });

  api.post("/platform/agencies", platform, async (req, res) => {
    const r = await AgencyCreate.createAgency(pool, req.session.broker, { agency: req.body?.agency, logo: req.body?.logo, ownerName: req.body?.ownerName, ownerPhone: req.body?.ownerPhone, plan: req.body?.plan });
    return r.error ? fail(res, r) : res.json({ ok: true, agency: { id: r.agency.id, name: r.agency.name }, url: r.url || null });
  });
}

module.exports = { register };
