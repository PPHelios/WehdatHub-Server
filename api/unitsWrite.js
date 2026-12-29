// api/unitsWrite.js — Add a unit from the app: fill the fields from a description or a voice note (extract), check them
// (review: the same field table as the website and WhatsApp, domain/fieldRules.js), then save (insert-only, duplicate check,
// plan limit). The fields use the website form's names (web/forms/unitForm.js), so both screens share one set of rules.
"use strict";

const { createHash, randomUUID } = require("node:crypto");
const L = require("../lib/listing");
const AI = require("../lib/ai");
const AiBlock = require("../lib/aiBlock");
const Store = require("../lib/listingStore");
const { editPhaseFields } = require("../lib/unitPhase");
const Edits = require("../lib/edits");
const Authz = require("../lib/authz");
const Rights = require("../services/unitRights");
const Supabase = require("../lib/supabase");
const RateLimit = require("../lib/rateLimit");
const { normalizeImageBuffer, MAX_PHOTOS } = require("../lib/images");
const { logOperation } = require("../lib/db");
const ParserLog = require("../services/parserLog");
const Rules = require("../domain/fieldRules");
const Plans = require("../domain/plans");
const FormChecks = require("../lib/formChecks");
const Form = require("../web/forms/unitForm");
const QuickFill = require("../services/quickFill");
const { uploads, PHOTO, VOICE } = require("../web/uploads");
const SaveKeys = require("../lib/saveKeys");
const Uploads = require("../lib/unitUploads");
const UnitDelete = require("../services/unitDelete");
const Leases = require("../services/leases");
const Privacy = require("../services/unitPrivacy");
const Catalogue = require("../services/catalogue");
const ChatFp = require("../domain/chatFingerprint");
const ChatDecisions = require("../services/chatDecisions");
const ReviewList = require("../services/reviewList");

const MAX_DESCRIBE = 4000;
const { L: L10n } = require("../lib/copy");
const sameCode = (a, b) => String(a || "").trim().toUpperCase() === String(b || "").trim().toUpperCase();
const langOf = (req) => (req.session.broker.preferred_lang === "en" ? "en" : "ar");
const filesOf = (req, name) => (req.files && req.files[name]) || [];

/** The `fields` the app sends: a JSON object (or a JSON string inside a multipart body) of website-form names. */
function fieldsOf(body) {
  const raw = body?.fields;
  if (raw && typeof raw === "object") return raw;
  try {
    const parsed = JSON.parse(String(raw || "{}"));
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function evaluate(fields, lang, photoCount) {
  const form = Form.unitFromForm(fields);
  const ev = Rules.evaluate(Form.composeFromForm({ existing: null, form, lang }), { lang, photoCount });
  return { form, ev };
}
const blockersOf = (ev, fields = null, lang = "ar") => FormChecks.explainInvalid(ev.blockers, fields, lang).map((b) => ({ field: b.field, label: b.label }));
const warningsOf = (ev, lang) => ev.warnings.map((w) => ({ field: w.field, text: Rules.warningLine(w, lang) }));

async function storePhotos(broker, files) {
  const urls = [];
  let failed = 0;
  const timings = { imageMs: 0, uploadMs: 0 };
  for (let i = 0; i < files.length; i++) {
    try {
      const start = Date.now();
      const jpeg = await normalizeImageBuffer(files[i].buffer).finally(() => { timings.imageMs += Date.now() - start; });
      const url = await Supabase.uploadListingImage(broker.agency_id, `listings/${broker.agency_id}/app/${broker.id}/${randomUUID()}.jpg`, jpeg, timings);
      if (url) urls.push(url);
      else failed++;
    } catch {
      failed++;
    }
  }
  return { urls, failed, ...timings };
}

/** The body of a repeated create: the unit the first try saved, with its photo count. */
async function repeatBody(pool, broker, code) {
  const { rows } = await pool.query("SELECT count(li.*)::int AS n FROM listings l LEFT JOIN listing_images li ON li.listing_id = l.id WHERE l.agency_id = $1 AND l.code = $2", [broker.agency_id, code]);
  return { code, photos: rows[0] ? rows[0].n : 0, photosFailed: 0, repeat: true };
}

function register(api, { pool }) {
  const upload = uploads([PHOTO, VOICE]);
  const extractUpload = uploads([PHOTO, { ...VOICE, maxCount: 2 }]);

  // Fill the fields from a typed description (a shared WhatsApp message) and/or a voice note. Nothing is saved.
  // Lifecycle from the unit page: active / sold / archived, delete (kept 10 days) and restore. Same rules as the website.
  const unitFor = async (req, res) => {
    const b = req.session.broker;
    const listing = await Store.findByCode(pool, b.agency_id, req.params.code);
    if (!listing || !Authz.canView(b, listing)) {
      res.status(404).json({ error: "not_found" });
      return null;
    }
    return listing;
  };
  api.patch("/units/:code/colleague", async (req, res) => {
    const listing = await unitFor(req, res);
    if (!listing) return;
    const out = await Store.editColleagueUnit(pool, req.session.broker, listing, req.body || {});
    if (out.forbidden) return res.status(403).json({ error: "forbidden" });
    if (out.conflict) return res.status(409).json({ error: "conflict" });
    if (out.error) return res.status(422).json({ error: out.error });
    return res.json({ ok: true });
  });
  api.post("/units/:code/status", async (req, res) => {
    const b = req.session.broker;
    const listing = await unitFor(req, res);
    if (!listing) return;
    const status = String((req.body || {}).status || "");
    if (!["active", "sold", "archived"].includes(status)) return res.status(422).json({ error: "unknown_status" });
    if (listing.status === "deleted") return res.status(422).json({ error: "deleted" });
    if (!Authz.canEdit(b, listing) || !(await Rights.mayWrite(pool, b))) return res.status(403).json({ error: "forbidden" });
    // "Still available" on an active unit: an empty patch still sets confirmed_at (the unit is vouched for again).
    if (listing.status !== status || status === "active") {
      const changed = listing.status !== status;
      const out = await Store.applyListingPatch(pool, b, { listing, patch: changed ? { status } : {} });
      if (out.conflict) return res.status(409).json({ error: "conflict" });
      logOperation(pool, { agency_id: b.agency_id, broker_id: b.id, listing_code: listing.code, operation_type: changed ? `listing_status_${status}` : "listing_confirmed", metadata: { from: listing.status } });
    }
    return res.json({ ok: true, status });
  });
  api.post("/units/:code/report", async (req, res) => {
    const b = req.session.broker;
    const listing = await unitFor(req, res);
    if (!listing) return;
    const Reports = require("../services/unitReports");
    const body = req.body || {};
    const out = await Reports.report(pool, b, listing, {
      kind: body.kind,
      suggestedPrice: body.suggestedPrice,
      suggestedCurrency: body.suggestedCurrency,
      note: body.note
    });
    if (out.error) return res.status(out.error === "not_found" ? 404 : 422).json({ error: out.error });
    logOperation(pool, { agency_id: b.agency_id, broker_id: b.id, listing_code: listing.code, operation_type: `unit_report_${body.kind}`, metadata: { grouped: out.grouped } });
    return res.status(out.grouped ? 200 : 201).json(out);
  });
  api.get("/unit-reports", async (req, res) => {
    const out = await require("../services/unitReports").listOpen(pool, req.session.broker, { offset: req.query.offset });
    if (out.error) return res.status(403).json({ error: out.error });
    return res.json(out);
  });
  api.post("/unit-reports/:id/resolve", async (req, res) => {
    const out = await require("../services/unitReports").resolve(pool, req.session.broker, req.params.id, { status: (req.body || {}).status || "resolved" });
    if (out.error) return res.status(out.error === "forbidden" ? 403 : out.error === "not_found" ? 404 : 422).json({ error: out.error });
    return res.json(out);
  });
  api.post("/units/:code/delete", async (req, res) => {
    const b = req.session.broker;
    const listing = await unitFor(req, res);
    if (!listing) return;
    const out = await UnitDelete.softDelete(pool, b, listing.id);
    if (out.error) return res.status(out.error === "forbidden" ? 403 : 422).json({ error: out.error });
    logOperation(pool, { agency_id: b.agency_id, broker_id: b.id, listing_code: listing.code, operation_type: "unit_soft_delete", metadata: {} });
    return res.json({ ok: true });
  });
  api.post("/units/:code/restore", async (req, res) => {
    const b = req.session.broker;
    const listing = await Store.findByCode(pool, b.agency_id, req.params.code);
    if (!listing) return res.status(404).json({ error: "not_found" });
    const out = await UnitDelete.restore(pool, b, listing.id);
    if (out.error) return res.status(out.error === "forbidden" ? 403 : 422).json({ error: out.error });
    logOperation(pool, { agency_id: b.agency_id, broker_id: b.id, listing_code: listing.code, operation_type: "unit_restore", metadata: {} });
    return res.json({ ok: true, code: out.code });
  });

  // Lease of a rented unit and the agency-only details (pin, unit number, address). Same services as the website.
  api.get("/units/:code/lease", async (req, res) => {
    const listing = await unitFor(req, res);
    if (!listing) return;
    const l = await Leases.forListing(pool, listing);
    if (!(await Leases.canRead(pool, req.session.broker, listing, l))) return res.status(403).json({ error: "forbidden" });
    const canWrite = await Rights.mayWrite(pool, req.session.broker);
    return res.json({ rent: listing.listing_type === "rent", canWrite, lease: l ? { ...await Leases.extras(pool, l), canManage: canWrite && await Leases.mayManage(pool, req.session.broker, listing, l), startDate: require("../domain/leases").ymd(l.start_date), months: l.months, rent: l.rent, increasePct: l.increase_pct, tenantName: l.tenant_name, tenantPhone: l.tenant_phone, remind: !!l.remind, done: !!l.done_at } : null });
  });
  api.post("/units/:code/lease", async (req, res) => {
    const b = req.session.broker;
    const listing = await unitFor(req, res);
    if (!listing) return;
    if (!(await Rights.mayWrite(pool, b))) return res.status(403).json({ error: "writes_off" });
    const body = req.body || {};
    const out = body.remove ? await Leases.remove(pool, b, listing) : await Leases.save(pool, b, listing, { start_date: body.startDate, months: body.months, rent: body.rent, increase_pct: body.increasePct, tenant_name: body.tenantName, tenant_phone: body.tenantPhone, dealId: body.dealId, remind: body.remind ? "1" : "" });
    if (out.error) return res.status(out.error === "forbidden" ? 403 : 422).json({ error: out.error });
    return res.json({ ok: true });
  });
  // The saved pin, unit number and address, so the form starts filled (only for who may see secret details).
  api.get("/units/:code/private", async (req, res) => {
    const listing = await unitFor(req, res);
    if (!listing) return;
    res.set("Cache-Control", "no-store");
    if (!(await Privacy.canSee(pool, req.session.broker, listing))) return res.json({ pin: "", unitNo: "", address: "" });
    const d = listing.details || {};
    return res.json({ pin: listing.lat != null && listing.lng != null ? `${Number(listing.lat)}, ${Number(listing.lng)}` : "", unitNo: d.unit_no || "", address: d.address || "" });
  });
  api.post("/units/:code/private", async (req, res) => {
    const b = req.session.broker;
    const listing = await unitFor(req, res);
    if (!listing) return;
    if (!Authz.canEdit(b, listing)) return res.status(403).json({ error: "forbidden" });
    if (!(await Rights.mayWrite(pool, b))) return res.status(403).json({ error: "writes_off" });
    const body = req.body || {};
    // A field that is not sent stays as it is; an empty one clears it.
    const sent = (k) => body[k] !== undefined && body[k] !== null;
    const raw = String(body.pin || "").trim();
    const pin = raw ? Privacy.parsePin(raw) : null;
    if (raw && !pin) return res.status(422).json({ error: "bad_pin" });
    if (sent("pin")) await Privacy.setPin(pool, b, listing, pin, { source: "app" });
    const clean = (v, n) => String(v || "").trim().slice(0, n) || null;
    const d = listing.details || {};
    const unitNo = sent("unitNo") ? clean(body.unitNo, 40) : d.unit_no || null;
    const address = sent("address") ? clean(body.address, 200) : d.address || null;
    await pool.query(
      `UPDATE listings SET details = (details - 'unit_no' - 'address') || jsonb_strip_nulls(jsonb_build_object('unit_no', $3::text, 'address', $4::text)), updated_at = now() WHERE id = $1 AND agency_id = $2`,
      [listing.id, b.agency_id, unitNo, address]
    );
    return res.json({ ok: true });
  });

  api.post("/units/extract", extractUpload, async (req, res) => {
    if (!(await Rights.mayWrite(pool, req.session.broker))) return res.status(403).json({ error: "writes_off" });
    const lang = langOf(req);
    const { broker } = req.session;
    const text = String(req.body?.describe || "").trim().slice(0, MAX_DESCRIBE);
    const voice = filesOf(req, "voice").map((f) => ({ buffer: f.buffer, mimeType: f.mimetype.split(";")[0] }));
    if (!text && !voice.length) return res.status(400).json({ error: "nothing_to_read" });
    if (!(await RateLimit.apiGate(pool, res, `extract:broker:${broker.id}`, RateLimit.LIMITS.extractBroker))) return;
    try {
      const base = Form.composeFromForm({ existing: null, form: Form.unitFromForm(fieldsOf(req.body)), lang });
      const extracted = await L.extractPropertyDetails(AI, { texts: text ? [text] : [], voice, lang, ctx: { pool, broker, agency: req.session.agency, lang } });
      const merged = L.composeFields({ existing: base, draft: extracted.fields, lang });
      logOperation(pool, { agency_id: broker.agency_id, broker_id: broker.id, operation_type: "app_unit_extract", metadata: { voice: voice.length, text: Boolean(text) } });
      if (text) ParserLog.logParserRead(pool, { agency_id: broker.agency_id, broker_id: broker.id, parser: "add_unit_text", kind: "app", text, result: ParserLog.readAlongside(text, extracted.fields) });
      return res.json({ fields: { ...Form.formFromUnit(merged), code: extracted.fields.code || "" } });
    } catch (err) {
      const why = AiBlock.kindOf(err);
      // The free quick reader fills what it can from the typed text, so the person keeps going without credits.
      const quick = await QuickFill.draftFromText(pool, text, lang);
      const base = Form.composeFromForm({ existing: null, form: Form.unitFromForm(fieldsOf(req.body)), lang });
      const fields = quick ? { ...Form.formFromUnit(L.composeFields({ existing: base, draft: quick.draft, lang })), code: quick.code } : undefined;
      if (quick) logOperation(pool, { agency_id: broker.agency_id, broker_id: broker.id, operation_type: "app_unit_quick_fill", metadata: { why } });
      const filled = quick ? (lang === "en" ? " The quick reader filled what it could: check every field." : " القراءة السريعة ملت اللي قدرت عليه: راجع كل الخانات.") : "";
      if (why !== "ai") return res.status(402).json({ error: "ai_blocked", message: `${AiBlock.text(why, lang, { owner: Authz.isAgencyOwner(broker), surface: "api" })}${filled}`, fallback: true, fields });
      return res.status(503).json({ error: "ai_unavailable", fallback: true, fields, ...(quick ? { message: (lang === "en" ? "The AI is not answering." : "الذكاء الاصطناعي مش بيرد.") + filled } : {}) });
    }
  });

  // A WhatsApp chat's posts read by the rules (no AI, no credits): the same reader and the same mandatory rules as the website's
  // import, so the app's list can show a summary and what is missing before anything is added. fields: the add-unit form's fields.
  api.post("/units/chat-read", async (req, res) => {
    const lang = langOf(req);
    const sent = (Array.isArray(req.body?.posts) ? req.body.posts : []).slice(0, 40).map((t) => String((t && typeof t === "object" ? t.text : t) || "").slice(0, 4000));
    const places = await require("../services/chatPlan").loadPlaces(pool).catch(() => null);
    const ChatListing = require("../domain/chatListing");
    const Imports = require("../services/imports");
    const posts = sent.map((text) => {
      try {
        const cells = ChatListing.parsePost(text, places, {}).cells;
        return { fields: { ...Form.formFromUnit(Imports.fieldsOfCells(cells, lang)), code: cells.code || "" }, missing: Imports.missingCells(cells, lang) };
      } catch {
        return { fields: {}, missing: [] };
      }
    });
    res.set("Cache-Control", "no-store");
    return res.json({ posts });
  });

  // What each chat post would do against the broker's own inventory (nothing is written): new, update (the safe form-field patch and the
  // changes in both languages), unchanged, other_unit, older, invalid, forbidden. The website's chat planner decides; the app only shows.
  api.post("/units/chat-plan", async (req, res) => {
    const { broker } = req.session;
    if (!(await Rights.mayWrite(pool, broker))) return res.status(403).json({ error: "writes_off" });
    if (!(await RateLimit.apiGate(pool, res, `crm_write:broker:${broker.id}`, RateLimit.LIMITS.crmWriteBroker))) return;
    const ChatPlan = require("../services/chatPlan");
    const sent = Array.isArray(req.body?.posts) ? req.body.posts.slice(0, ChatPlan.MAX_APP_POSTS) : [];
    const plan = await ChatPlan.planPosts(pool, broker, sent, { lang: langOf(req) });
    res.set("Cache-Control", "no-store");
    return res.json(plan);
  });

  // The owner's phone is already one of this broker's clients: the app fills the owner's name and the lead code (nothing is saved).
  api.get("/units/owner-lookup", async (req, res) => {
    res.set("Cache-Control", "no-store");
    const found = await require("../services/leads").findByPhone(pool, req.session.broker, String(req.query.phone || "").slice(0, 30));
    const lead = found && found.lead;
    return res.json(lead ? { found: true, ref: require("../domain/leadCard").refLabel(lead.ref), name: lead.name || "" } : { found: false });
  });

  // What is still missing, warnings, and a duplicate, without saving.
  api.post("/units/review", async (req, res) => {
    if (!(await Rights.mayWrite(pool, req.session.broker))) return res.status(403).json({ error: "writes_off" });
    const lang = langOf(req);
    const { broker } = req.session;
    const photoCount = Math.max(0, Math.min(parseInt(req.body?.photoCount, 10) || 0, MAX_PHOTOS));
    const fields = fieldsOf(req.body);
    // An edit (code given): the unit as it is now, so the review lists what would change.
    const existing = req.body?.code ? await Store.findByCode(pool, broker.agency_id, String(req.body.code)) : null;
    const { ev } = evaluate(fields, lang, photoCount);
    // What the save also refuses (owner phone and name; a compound that is not on the list) is listed here too.
    const blockers = [...blockersOf(ev, fields, lang), ...FormChecks.ownerBlockers(ev.listing, fields, lang, { isNew: !existing }).map((b) => ({ field: b.field, label: b.label }))];
    if (String(ev.listing.compound || "").trim() && !(fields.compound_new === true || fields.compound_new === "1") && (!existing || existing.compound !== ev.listing.compound)) {
      const r = await require("../services/compoundResolve").resolve(pool, ev.listing);
      if (r.compound_state === "needs_fix") blockers.push({ field: "compound", label: L10n(lang, "الكمبوند مش في القائمة. اختاره من القائمة أو علّم \"مش في القائمة\".", "This compound is not on the list. Pick it, or mark it as new.") });
    }
    // A new unit (the app sends new_unit: true) whose typed code is already taken is refused at the first check, as on the website.
    // An edit that renames the unit is checked the same way.
    const typedCode = String(fields.code || "").trim();
    const renamed = Boolean(existing && typedCode && !sameCode(typedCode, existing.code));
    if (renamed && !L.generateListingCode(typedCode, existing.property_type).explicit) blockers.push({ field: "code", label: L10n(lang, "الكود لازم يكون حرفين أو أكتر (حروف أو أرقام).", "The code needs at least 2 letters or digits.") });
    if (typedCode && (req.body?.new_unit === true || req.body?.new_unit === "1" || renamed)) {
      const taken = await Store.findByCode(pool, broker.agency_id, typedCode);
      if (taken && taken.id !== existing?.id) blockers.push({ field: "code", label: L10n(lang, `الكود ${taken.code} مستخدم لوحدة تانية. افتحها أو اكتب كود تاني.`, `The code ${taken.code} is used by another unit. Open it or type another code.`) });
    }
    // The place rules, as on the website: a compound brings its area; a compound or area the list does not know needs the area picked (it goes to approval).
    let placed = null;
    if (String(ev.listing.compound || "").trim()) {
      placed = await require("../services/compoundResolve").resolve(pool, { ...ev.listing, area_id: ev.listing.area_id || fields.area_id || null, subzone_id: ev.listing.subzone_id || fields.subzone_id || null }).catch(() => null);
      if (placed && !placed.area_id) blockers.push({ field: "area_id", label: L10n(lang, "المنطقة مطلوبة للكمبوند ده (اختارها من القايمة، وهتتبعت للموافقة)", "Pick the area for this compound (it goes to approval)") });
    }
    const ok = blockers.length === 0;
    const duplicate = ok ? await Store.findDuplicate(pool, broker.agency_id, ev.listing, { excludeId: existing?.id }) : null;
    // A rename is listed first, so the broker sees the new code before saving.
    const newCode = renamed ? L.generateListingCode(typedCode, existing.property_type).code : null;
    const codeChange = renamed ? [{ field: "code", ar: "الكود", en: "Code", from: existing.code, to: newCode, from_ar: existing.code, from_en: existing.code, to_ar: newCode, to_en: newCode }] : [];
    return res.json({ ok, blockers, warnings: warningsOf(ev, lang), duplicate: duplicate || null, changes: [...codeChange, ...FormChecks.changesOf(existing, ev.listing, lang)], place: placed ? { area_id: placed.area_id || null, subzone_id: placed.subzone_id || null, compound: placed.compound || null, compound_state: placed.compound_state || null } : null });
  });

  // The unit's fields as the form names them, for the edit screen. Whoever may edit the unit may open this.
  api.get("/units/:code/edit", async (req, res) => {
    const { broker } = req.session;
    if (!(await Rights.mayWrite(pool, broker))) return res.status(403).json({ error: "writes_off" });
    const listing = await Store.findByCode(pool, broker.agency_id, req.params.code);
    if (!listing) return res.status(404).json({ error: "not_found" });
    if (!Authz.canEdit(broker, listing)) return res.status(403).json({ error: "forbidden" });
    return res.json({ code: listing.code, version: listing.version, updated_at: listing.updated_at || null, compound: listing.compound || null, compound_en: listing.compound_en || null, area_id: listing.area_id || null, subzone_id: listing.subzone_id || null, fields: { ...Form.formFromUnit(listing), ...(await editPhaseFields(pool, listing, req.query.lang === "en" ? "en" : "ar")) } });
  });

  // Save changes to one unit: the version the screen was opened at must still be current (409 otherwise). Photos are not
  // changed here.
  api.post("/units/:code/edit", async (req, res) => {
    const lang = langOf(req);
    const { broker } = req.session;
    if (!(await Rights.mayWrite(pool, broker))) return res.status(403).json({ error: "writes_off" });
    if (!(await RateLimit.apiGate(pool, res, `crm_write:broker:${broker.id}`, RateLimit.LIMITS.crmWriteBroker))) return;
    const expectedVersion = Number(req.body && req.body.version);
    if (!Number.isInteger(expectedVersion)) return res.status(400).json({ error: "version_required" });
    const fields = fieldsOf(req.body);
    const form = Form.unitFromForm(fields);
    const saveKey = SaveKeys.keyOf(req.body);
    const t0 = Date.now();
    const out = await Edits.withCodeLock(pool, broker.agency_id, req.params.code, async (client) => {
      const listing = await Store.findByCode(client, broker.agency_id, req.params.code, { forUpdate: true });
      if (!listing) return { missing: true };
      if (!Authz.canEdit(broker, listing)) return { forbidden: true };
      // The same save sent again (a lost answer, the 60-second check's Retry): the first result, never a second change.
      const key = await SaveKeys.claim(client, broker.agency_id, saveKey, "edit");
      if (!key.first) return { rollback: true, repeat: listing };
      const photoCount = (await client.query("SELECT count(*)::int AS n FROM listing_images WHERE listing_id = $1", [listing.id])).rows[0].n;
      const ev = Rules.evaluate(Form.composeFromForm({ existing: listing, form, lang }), { lang, photoCount });
      const tooLong = FormChecks.lengthBlockers(fieldsOf(req.body), lang); if (tooLong.length) { ev.blockers.push(...tooLong); ev.ok = false; }
      if (!ev.ok) return { rollback: true, listing, ev };
      const patch = Edits.diffPatch(listing, ev.listing);
      // A typed code that differs from the unit's own is a rename: it must be free in the agency (the unique index is the last check).
      // A typed code that differs is a rename: it must be a real code (2+ characters) and free in the agency.
      const typed = String(fieldsOf(req.body).code || "").trim();
      if (typed && !sameCode(typed, listing.code)) {
        const named = L.generateListingCode(typed, listing.property_type);
        if (!named.explicit) return { rollback: true, code_invalid: true };
        const taken = await Store.findByCode(client, broker.agency_id, named.code);
        if (taken && taken.id !== listing.id) return { rollback: true, code_used: taken.code };
        patch.code = named.code;
      }
      let res2;
      try {
        res2 = await Store.applyListingPatch(client, broker, { listing, patch, expectedVersion });
      } catch (e) {
        // Two renames to the same free code at once: the unique index refuses the second one.
        if (e.code === "23505" && patch.code) return { rollback: true, code_used: patch.code };
        throw e;
      }
      if (res2.conflict) return { rollback: true, conflict: true };
      if (res2.forbidden) return { rollback: true, forbidden: true };
      await SaveKeys.attach(client, broker.agency_id, saveKey, res2.listing.code);
      return { saved: res2.listing, columns: Object.keys(patch) };
    });
    if (out.repeat) return res.json({ code: out.repeat.code, version: out.repeat.version, repeat: true });
    if (out.missing) return res.status(404).json({ error: "not_found" });
    if (out.forbidden) return res.status(403).json({ error: "forbidden" });
    if (out.conflict) return res.status(409).json({ error: "conflict" });
    if (out.code_invalid) return res.status(422).json({ error: "code_invalid" });
    if (out.code_used) return res.status(409).json({ error: "code_used", code: out.code_used });
    if (!out.saved) return res.status(422).json({ error: "incomplete", blockers: blockersOf(out.ev, fields, lang) });
    require("../lib/db").logOperation(pool, { agency_id: broker.agency_id, broker_id: broker.id, listing_code: out.saved.code, operation_type: "app_unit_edit", total_duration_ms: Date.now() - t0, metadata: { columns: out.columns, save_key: Boolean(saveKey) } });
    return res.json({ code: out.saved.code, version: out.saved.version });
  });

  // Photos of an existing unit: add new ones (multipart "photos"), remove some (JSON array "remove" of image ids) and set the
  // order (JSON array "order" of image ids, first is the cover; new photos follow). Same limit as the website.
  api.post("/units/:code/photos", upload, async (req, res) => {
    const { broker } = req.session;
    if (!(await Rights.mayWrite(pool, broker))) return res.status(403).json({ error: "writes_off" });
    if (!(await RateLimit.apiGate(pool, res, `crm_write:broker:${broker.id}`, RateLimit.LIMITS.crmWriteBroker))) return;
    const ids = (raw) => {
      try {
        const v = typeof raw === "string" ? JSON.parse(raw) : raw;
        return (Array.isArray(v) ? v : []).filter((id) => /^[0-9a-f-]{36}$/.test(String(id))).map(String);
      } catch {
        return [];
      }
    };
    const removeIds = ids(req.body && req.body.remove);
    const order = ids(req.body && req.body.order).filter((id) => !removeIds.includes(id));
    const files = filesOf(req, "photos").slice(0, MAX_PHOTOS);
    const keys = Uploads.keysOf(req.body).slice(0, Math.max(0, MAX_PHOTOS - files.length));
    const staged = await Uploads.take(pool, broker, keys);
    const requestKey = SaveKeys.keyOf(req.body);
    const photos = await storePhotos(broker, staged.missing.length ? [] : files);
    const out = await Edits.withCodeLock(pool, broker.agency_id, req.params.code, async (client) => {
      const listing = await Store.findByCode(client, broker.agency_id, req.params.code, { forUpdate: true });
      if (!listing) return { rollback: true, missing: true };
      if (!Authz.canEdit(broker, listing)) return { rollback: true, forbidden: true };
      const saveKey = requestKey && createHash("sha256").update(`photos:${broker.id}:${listing.id}:${requestKey}`).digest("hex");
      const key = await SaveKeys.claim(client, broker.agency_id, saveKey, "edit");
      const readImages = async () => (await client.query("SELECT id, url, position FROM listing_images WHERE listing_id = $1 ORDER BY position", [listing.id])).rows;
      if (!key.first) return { rollback: true, repeat: true, images: await readImages() };
      if (staged.missing.length) return { rollback: true, photoMissing: true };
      if (photos.failed) return { rollback: true, uploadFailed: true };
      if (!(await Uploads.attach(client, broker, keys))) return { rollback: true, photosUsed: true };
      const left = (await client.query(`SELECT count(*)::int AS n FROM listing_images WHERE listing_id = $1 AND NOT (id = ANY($2::uuid[])) AND ${Store.SHOWABLE}`, [listing.id, removeIds])).rows[0].n;
      if (left + photos.urls.length + keys.length > MAX_PHOTOS) return { rollback: true, tooMany: true };
      const removed = await Store.removePhotos(client, listing, removeIds);
      await Store.addPhotos(client, listing, [...staged.paths, ...photos.urls]);
      if (order.length > 1) await Store.reorderPhotos(client, listing, order);
      await client.query("UPDATE listings SET flyer_cache = '{}'::jsonb, updated_at = now() WHERE id = $1", [listing.id]);
      await SaveKeys.attach(client, broker.agency_id, saveKey, listing.code);
      return { removed, images: await readImages(), listing };
    });
    if (!out.images || out.repeat) Supabase.deleteStorageFiles(photos.urls).catch(() => {});
    if (out.missing) return res.status(404).json({ error: "not_found" });
    if (out.forbidden) return res.status(403).json({ error: "forbidden" });
    if (out.photoMissing) return res.status(422).json({ error: "photo_missing", keys: staged.missing });
    if (out.uploadFailed) return res.status(502).json({ error: "upload_failed" });
    if (out.photosUsed) return res.status(409).json({ error: "photos_used" });
    if (out.tooMany) return res.status(422).json({ error: "too_many_photos", max: MAX_PHOTOS });
    if (!out.repeat) {
      if (out.removed.length) Supabase.deleteStorageFiles(out.removed).catch(() => {});
      logOperation(pool, { agency_id: broker.agency_id, broker_id: broker.id, listing_code: out.listing.code, operation_type: "app_unit_photos", image_process_ms: photos.imageMs, storage_upload_ms: photos.uploadMs, metadata: { added: photos.urls.length, removed: out.removed.length } });
    }
    return res.json({ images: out.images.map((i) => ({ id: i.id, url: Supabase.photoUrl(i.url), position: i.position })), failed: 0 });
  });

  // One-time upload links so the app sends each photo straight to storage (never through this server). Then create or add photos
  // with the returned `key`s as `photo_keys`.
  api.post("/units/photo-upload", async (req, res) => {
    const { broker } = req.session;
    if (!(await Rights.mayWrite(pool, broker))) return res.status(403).json({ error: "writes_off" });
    const out = await Uploads.sign(pool, broker, (req.body || {}).count, "app");
    res.set("Cache-Control", "no-store");
    if (out.limited) return res.status(429).json({ error: "rate_limited" });
    if (out.failed) return res.status(503).json({ error: "storage_unavailable" });
    return res.json({ ...out, expires_in: 7200 });
  });

  // Save: the field table must pass; insert-only (a used code is refused, never overwritten).
  api.post("/units", upload, async (req, res) => {
    if (!(await Rights.mayWrite(pool, req.session.broker))) return res.status(403).json({ error: "writes_off" });
    const lang = langOf(req);
    const { broker } = req.session;
    if (!(await RateLimit.apiGate(pool, res, `crm_write:broker:${broker.id}`, RateLimit.LIMITS.crmWriteBroker))) return;
    const fields = fieldsOf(req.body);
    const { chat_fp: chatFp, post_fp: postFp } = req.body || {};
    if ((chatFp !== undefined || postFp !== undefined) && !(ChatFp.isChatFp(chatFp) && ChatFp.isPostFp(postFp))) {
      return res.status(400).json({ error: "bad_chat_fp" });
    }
    const t0 = Date.now();
    const saveKey = SaveKeys.keyOf(req.body);
    const prior = await SaveKeys.lookup(pool, broker.agency_id, saveKey);
    if (prior) return res.status(201).json(await repeatBody(pool, broker, prior));
    const files = filesOf(req, "photos").slice(0, MAX_PHOTOS);
    const keys = Uploads.keysOf(req.body).slice(0, Math.max(0, MAX_PHOTOS - files.length));
    const { form, ev } = evaluate(fields, lang, files.length + keys.length);
    const tooLong = FormChecks.lengthBlockers(fields, lang); if (tooLong.length) { ev.blockers.push(...tooLong); ev.ok = false; }
    if (!ev.ok) return res.status(422).json({ error: "incomplete", blockers: blockersOf(ev, fields, lang) });
    // An owner phone with no name is refused unless the broker says to use the phone as the name.
    const d = ev.listing.details || {};
    if (String(d.owner_phone || "").trim() && !String(d.owner_name || "").trim()) {
      if (fields.owner_name_from_phone === true || fields.owner_name_from_phone === "1") d.owner_name = require("../domain/phone").displayPhone(d.owner_phone);
      else return res.status(422).json({ error: "owner_name_required" });
    }
    // The compound must be on the approved list unless the broker says it is new (kept as pending for review).
    if (String(ev.listing.compound || "").trim() && !(fields.compound_new === true || fields.compound_new === "1")) {
      const r = await require("../services/compoundResolve").resolve(pool, ev.listing);
      // The names it looks like are offered ("did you mean"); the broker picks one or marks the compound as new.
      if (r.compound_state === "needs_fix") return res.status(422).json({ error: "compound_unknown", suggestions: await require("../services/compoundResolve").suggest(pool, ev.listing.compound, 3) });
    }
    if (!(fields.force === true || fields.force === "1")) {
      const duplicate = await Store.findDuplicate(pool, broker.agency_id, ev.listing);
      if (duplicate) return res.status(409).json({ error: "duplicate", duplicate });
    }
    const staged = await Uploads.take(pool, broker, keys);
    if (staged.missing.length) return res.status(422).json({ error: "photo_missing", keys: staged.missing });
    const photos = await storePhotos(broker, files);
    const tDb = Date.now();
    const client = await pool.connect();
    let result;
    let repeat = null;
    let photosUsed = false;
    try {
      await client.query("BEGIN");
      const key = await SaveKeys.claim(client, broker.agency_id, saveKey, "create");
      if (!key.first) {
        repeat = key;
        await client.query("ROLLBACK");
      } else result = await Store.createListing(client, broker, { fields: ev.listing, code: form.code, lang, ccRowId: req.body?.cc_row });
      if (result && result.listing) {
        await SaveKeys.attach(client, broker.agency_id, saveKey, result.listing.code);
        if (!(await Uploads.attach(client, broker, keys))) photosUsed = true;
        const added = await Store.addPhotos(client, result.listing, photosUsed ? [] : [...staged.paths, ...photos.urls]);
        // The broker ordered the photos by hand (drag and drop in the app): AI ordering is skipped for this unit (saves AI credits).
        if (!(fields.photo_ai === true || fields.photo_ai === "1") && added.length) await Store.reorderPhotos(client, result.listing, added.map((r) => r.id), { force: true });
        if (!photosUsed) await ReviewList.markSaved(client, broker, req.body?.review_item, "unit", result.listing.code);
        if (!photosUsed && chatFp) await ChatDecisions.record(client, broker.agency_id, broker.id, chatFp, [{ post_fp: postFp, outcome: "saved" }]);
      }
      if (!repeat) await client.query(result.listing && !photosUsed ? "COMMIT" : "ROLLBACK");
    } catch (err) {
      await client.query("ROLLBACK").catch(() => {});
      Supabase.deleteStorageFiles(photos.urls).catch(() => {});
      throw err;
    } finally {
      client.release();
    }
    if (photosUsed) {
      Supabase.deleteStorageFiles(photos.urls).catch(() => {});
      return res.status(409).json({ error: "photos_used" });
    }
    if (repeat) {
      Supabase.deleteStorageFiles(photos.urls).catch(() => {});
      return res.status(201).json(await repeatBody(pool, broker, repeat.code));
    }
    if (result.rowCollected) {
      Supabase.deleteStorageFiles(photos.urls).catch(() => {});
      return res.status(201).json(await repeatBody(pool, broker, result.rowCollected));
    }
    if (!result.listing) {
      Supabase.deleteStorageFiles(photos.urls).catch(() => {});
      if (result.limit) return res.status(403).json({ error: "plan_limit", message: Plans.unitLimitText(result.limit, lang) });
      if (result.owner_required) return res.status(422).json({ error: "owner_required" });
      if (result.conflict) return res.status(409).json({ error: "code_used", code: result.code });
      return res.status(422).json({ error: "not_saved" });
    }
    logOperation(pool, { agency_id: broker.agency_id, broker_id: broker.id, listing_code: result.listing.code, operation_type: "app_unit_create", total_duration_ms: Date.now() - t0, image_process_ms: photos.imageMs, storage_upload_ms: photos.uploadMs, db_ms: Date.now() - tDb, metadata: { photos: photos.urls.length + staged.paths.length, direct: staged.paths.length, photo_failures: photos.failed, save_key: Boolean(saveKey) } });
    return res.status(201).json({ code: result.listing.code, photos: photos.urls.length + staged.paths.length, photosFailed: photos.failed });
  });
}

module.exports = { register };
