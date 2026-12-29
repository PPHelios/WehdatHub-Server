// api/leads.js — The broker's leads for the app: list, one lead, add, and the quick actions (called, stage, follow-up, note).
// All reads and writes go through services/leads.js, so lib/visibility and the permission checks (canViewLead / canEditLead)
// apply exactly as on the website. Writes carry the version the app last saw (409 + the latest lead on a change made meanwhile).
"use strict";

const Leads = require("../services/leads");
const ShowingReason = require("../services/showingReason");
const Card = require("../domain/leadCard");
const NextAction = require("../domain/leadNextAction");
const { hidesAvatar } = require("../domain/avatars");
const Stages = require("../domain/leadStages");
const RateLimit = require("../lib/rateLimit");
const ReadCaps = require("../lib/readCaps");
const AI = require("../lib/ai");
const Phone = require("../domain/phone");
const Intake = require("../domain/leadIntake");
const PortalParse = require("../domain/portalEnquiry");
const LeadIntake = require("../lib/leadIntake");
const { logOperation } = require("../lib/db");
const Authz = require("../lib/authz");
const LeadMerge = require("../services/leadMerge");
const LeadOffers = require("../services/leadOffers");
const { reasonsFor } = require("../domain/matchReasons");
const { refusalReasons } = require("../domain/refusals");
const Refusals = require("../services/refusals");
const LeadRequests = require("../services/leadRequests");
const LeadCommand = require("../services/leadCommand");
const Charge = require("../services/aiCharge");
const AiBlock = require("../lib/aiBlock");
const FollowUpDrafts = require("../services/followUpDrafts");
const Privacy = require("../services/privacy");
const Store = require("../lib/listingStore");
const Viewings = require("../services/viewings");

const PAGE = 20;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TABS = ["all", ...Stages.STAGES, "due_today", "overdue", "no_next_step", "upcoming", "rotation", "after_viewing", "no_answer", ...Object.keys(Leads.HOME_CALL_TABS)];

function leadView(l, lastAttemptAt) {
  return {
    ref: Card.refLabel(l.ref),
    name: l.name || null,
    phones: l.phones || [],
    kind: l.kind,
    stage: l.stage,
    lang: l.lang === "en" || l.lang === "ar" ? l.lang : null,
    lostReason: l.lost_reason || null,
    source: l.source || null,
    notes: l.notes || null,
    nextFollowUpAt: !Stages.isClosed(l.stage) && l.follow_up_status === "open" && l.next_follow_up_at ? new Date(l.next_follow_up_at).toISOString() : null,
    followUpKind: !Stages.isClosed(l.stage) && l.follow_up_status === "open" ? l.follow_up_kind : null,
    followUpNote: !Stages.isClosed(l.stage) && l.follow_up_status === "open" ? l.follow_up_note || null : null,
    lastContactAt: l.last_contact_at ? new Date(l.last_contact_at).toISOString() : null,
    lastAttemptAt: lastAttemptAt !== undefined ? lastAttemptAt : (l.last_attempt_at ? new Date(l.last_attempt_at).toISOString() : null),
    lastCallOutcome: l.last_call_outcome || null,
    assignee: l.assignee_name || null,
    assigneeId: l.assigned_broker_id || null,
    assigneeRole: l.assignee_role || null,
    assigneeAvatarUrl: l.assignee_avatar_path && !hidesAvatar(l.assignee_role) ? require("../lib/supabase").photoUrl(l.assignee_avatar_path) : null,
    assigneeTeamLeadName: l.assignee_role === "team_lead" ? l.assignee_name || null : l.assignee_team_lead_name || null,
    createdById: l.created_by_broker_id || null,
    createdByName: l.creator_name || null,
    version: l.version
  };
}

/** Latest non-undone contacted event timestamp per lead, scoped to agency and lead ids (no N+1). */
async function loadLastAttempts(pool, agencyId, leads) {
  const ids = [...new Set(leads.map((l) => l && l.id).filter(Boolean))];
  if (!ids.length) return new Map();
  const { rows } = await pool.query(
    `SELECT lead_id, MAX(created_at) AS last_attempt_at
       FROM lead_events
      WHERE agency_id = $1
        AND lead_id = ANY($2::uuid[])
        AND kind = 'contacted'
        AND undone_at IS NULL
      GROUP BY lead_id`,
    [agencyId, ids]
  );
  return new Map(rows.map((r) => [r.lead_id, r.last_attempt_at ? new Date(r.last_attempt_at).toISOString() : null]));
}

const ERRORS = {
  phone_required: 422, phone_invalid: 422, name_too_long: 422, notes_too_long: 422, too_many_phones: 422, lawful_basis: 422, kind: 422, assignee: 422, assignee_away: 422, previous_broker_suspended: 409,
  stale_occurrence: 409,
  lost_reason_required: 422, follow_up_time: 422, past: 422, note_empty: 422, note_too_long: 422, unknown_stage: 422, follow_up_past: 422, time_missing: 422, unit_not_found: 422,
  invalid_update: 422, offer_amount: 422, offer_deposit: 422, offer_date: 422, offer_date_past: 422, offer_closed: 409, forbidden: 403, not_found: 404, too_many: 429
};

function register(api, { pool }) {
  const writeGate = (req, res) => RateLimit.apiGate(pool, res, `crm_write:broker:${req.session.broker.id}`, RateLimit.LIMITS.crmWriteBroker);
  const load = async (req, res) => {
    const lead = await Leads.getLead(pool, req.session.broker, req.params.ref);
    if (!lead) res.status(404).json({ error: "not_found" });
    return lead;
  };
  /** A service result → the answer: the changed lead, a 409 with the latest lead, or the error. */
  const answer = async (req, res, lead, r) => {
    const viewWithAttempt = async (target) => {
      const attempts = await loadLastAttempts(pool, req.session.broker.agency_id, [target]);
      return leadView(target, attempts.get(target.id) || null);
    };
    if (r.conflict) return res.status(409).json({ error: "conflict", lead: await viewWithAttempt((await Leads.getLead(pool, req.session.broker, lead.id)) || lead) });
    if (r.warning) return res.status(409).json({ warning: r.warning, deals: r.deals || [], message: require("../lib/errorText").of(r.warning, req.session.broker.preferred_lang || "ar"), lead: await viewWithAttempt(r.lead || lead) });
    if (r.error) return res.status(ERRORS[r.error] || 422).json({ error: r.error });
    return res.json({ lead: await viewWithAttempt(r.lead || lead), undoEventId: r.eventId || null, ...(r.moved ? { moved: r.moved } : {}) });
  };
  const tabFilter = (tab) => ({ stage: Stages.STAGES.includes(tab) ? tab : null, dueToday: tab === "due_today", overdue: tab === "overdue", noNextStep: tab === "no_next_step", upcoming: tab === "upcoming", rotation: tab === "rotation", afterViewing: tab === "after_viewing", noAnswer: tab === "no_answer", ...Leads.HOME_CALL_TABS[tab] });
  const readFilters = (query) => ({
    q: String(query.q || "").slice(0, 80),
    source: query.source ? String(query.source).slice(0, 60) : null,
    createdBy: UUID.test(String(query.createdBy || "")) ? String(query.createdBy) : null,
    brokerId: String(query.broker || ""),
    // The calls-made tab: only the calls this person made (services/leads.js tabWhere).
    performer: query.performer ? String(query.performer) : null,
    teamLeadId: String(query.team || ""),
    assignedLastMonth: query.assigned === "last",
    queue: query.queue,
    // A home number's window (today, week, month): the same leads that number counted.
    ...(["today", "week", "month"].includes(query.window) ? Leads.windowFilter(query.window) : {}),
    // A dashboard tap carries its period (days or from/to): only leads created in that same window.
    created: query.days || query.from || query.to
      ? require("../services/dashboards").periodInterval({ days: query.days, from: String(query.from || "") || null, to: String(query.to || "") || null })
      : null
  });
  const versionOf = (b) => (b.version === undefined || b.version === null || b.version === "" ? null : Number(b.version));

  api.get("/leads", async (req, res) => {
    const { broker } = req.session;
    const tab = TABS.includes(req.query.tab) ? req.query.tab : "all";
    const offset = Math.max(0, Math.min(parseInt(req.query.offset, 10) || 0, 10000));
    if (offset > ReadCaps.maxOffset(broker, 10000)) return res.status(403).json({ error: "too_deep" });
    const filters = readFilters(req.query);
    // A bad dashboard period must say so, not silently show every lead.
    if (filters.created?.error) return res.status(422).json({ error: filters.created.error });
    const { rows, more, total } = await Leads.listLeads(pool, broker, { ...tabFilter(tab), ...filters, limit: PAGE, offset });
    const cap = await ReadCaps.takeListRows(pool, broker, "leads", rows.length, rows.map((r) => r.id));
    if (!cap.allowed) return res.set("Retry-After", String(cap.retryAfterSec)).status(429).json({ error: "daily_cap" });
    const attempts = await loadLastAttempts(pool, broker.agency_id, rows);
    res.json({ items: rows.map((row) => leadView(row, attempts.get(row.id) || null)), more, total, offset, limit: PAGE });
  });

  // The number on every tab, from the start (same filters as the list, with the search text).
  api.get("/leads/counts", async (req, res) => {
    const { broker } = req.session;
    const filters = readFilters(req.query);
    if (filters.created?.error) return res.status(422).json({ error: filters.created.error });
    const counts = await Leads.countTabs(pool, broker, filters, Object.fromEntries(TABS.map((t) => [t, tabFilter(t)])));
    res.json({ counts });
  });

  api.get("/leads/filters", async (req, res) => {
    const { broker } = req.session;
    const [sources, creators] = await Promise.all([
      Leads.distinctSources(pool, broker.agency_id),
      Leads.creatorsFor(pool, broker.agency_id)
    ]);
    res.json({ sources, creators: creators.map((c) => ({ id: c.id, name: c.name, role: c.role })) });
  });

  api.get("/leads/:ref/matches", async (req, res) => {
    const lead = await load(req, res);
    if (!lead) return;
    const broker = req.session.broker;
    const lang = broker.preferred_lang === "en" ? "en" : "ar";
    const requests = await LeadRequests.listRequests(pool, broker, lead);
    const keys = ["price_min", "price_max", "area_min", "area_max", "bedrooms_min"];
    const overrides = {};
    for (const key of keys) {
      const raw = req.query[key];
      if (raw === undefined) continue;
      if (typeof raw !== "string" || (raw !== "clear" && (!/^\d+(?:\.\d+)?$/.test(raw) || Number(raw) > 1e12))) {
        return res.status(422).json({ error: "invalid_filters" });
      }
      overrides[key] = raw === "clear" ? null : Number(raw);
    }
    const selected = req.query.requestId;
    if (selected && !requests.some((request) => request.id === selected)) return res.status(404).json({ error: "not_found" });
    if (Object.keys(overrides).length && !selected) return res.status(422).json({ error: "invalid_filters" });
    const filtersFor = (request) => request.id === selected ? { ...request.filters, ...overrides } : request.filters;
    if (selected && !require("../domain/searchQuery").hasAnyFilter({ filters: filtersFor(requests.find((request) => request.id === selected)) })) {
      return res.status(422).json({ error: "invalid_filters" });
    }
    if ([["price_min", "price_max"], ["area_min", "area_max"]].some(([min, max]) => requests.some((request) => {
      if (request.id !== selected) return false;
      const filters = filtersFor(request);
      return filters[min] != null && filters[max] != null && filters[min] > filters[max];
    }))) return res.status(422).json({ error: "invalid_filters" });
    const refused = requests.length ? await Refusals.forLead(pool, broker.agency_id, lead.id) : [];
    return res.json({ requests: await Promise.all(requests.map(async (request) => {
      const filters = filtersFor(request);
      const includeDismissed = req.query.includeDismissed === "1" || req.query.includeDismissed === "true";
      const matches = await LeadRequests.currentMatches(pool, broker.agency_id, filters, { limit: 5, searchId: request.id, includeDismissed });
      const unitIds = matches.rows.map((u) => u.id);
      const [pendingByUnit, statusRows] = await Promise.all([
        require("../services/unitReports").openForListings(pool, broker.agency_id, unitIds),
        unitIds.length
          ? pool.query("SELECT listing_id, status FROM lead_matches WHERE agency_id = $1 AND search_id = $2 AND listing_id = ANY($3::uuid[])", [broker.agency_id, request.id, unitIds]).then((r) => r.rows)
          : Promise.resolve([])
      ]);
      const statusByUnit = new Map(statusRows.map((s) => [s.listing_id, s.status]));
      const criteria = Object.fromEntries(keys.map((key) => [key, filters[key] ?? null]));
      const elig = LeadRequests.alertEligibility(filters);
      const nowMs = Date.now();
      return { id: request.id, summary: Card.requestSummary(filters, lang), criteria, edit: LeadRequests.editableCriteria(request.filters, lang), total: matches.total,
        alertsEnabled: Boolean(request.alerts_enabled), alertsBlocked: elig.missing,
        items: matches.rows.map((unit) => {
          const isPrimary = unit.inventory_type === "developer_model" || Boolean(unit.is_primary_developer);
          const updatedAt = unit.updated_at || unit.confirmed_at || unit.created_at || null;
          const updatedDaysAgo = !isPrimary && updatedAt ? Math.max(0, Math.floor((nowMs - new Date(updatedAt).getTime()) / (24 * 3600 * 1000))) : null;
          const pendingReports = (pendingByUnit.get(unit.id) || []).length;
          return {
            code: unit.code,
            title: unit.title,
            priceDisplay: unit.price_display || null,
            compound: unit.compound || null,
            area: unit.district || unit.city || null,
            updatedAt: updatedAt ? new Date(updatedAt).toISOString() : null,
            updatedDaysAgo,
            isPrimary,
            pendingReports,
            reasons: [...reasonsFor(filters, unit, lang), ...refusalReasons(refused, unit, lang)],
            matchStatus: statusByUnit.get(unit.id) || null
          };
        }) };
    })) });
  });

  // Before /leads/:ref. A GET, so an older server answers 404 instead of distributing.
  api.get("/leads/distribute-unassigned", async (req, res) => {
    const out = await Leads.distributeUnassigned(pool, req.session.broker, { preview: true });
    if (out.error) return res.status(ERRORS[out.error] || 422).json({ error: out.error });
    return res.set("Cache-Control", "private, no-store").json(out);
  });

  // One tap after a showing: what the client made of it (services/showingReason.js).
  api.get("/leads/:ref/showing-reason", async (req, res) => {
    const lead = await Leads.getLead(pool, req.session.broker, req.params.ref);
    if (!lead) return res.status(404).json({ error: "not_found" });
    return res.json({ ask: await ShowingReason.pending(pool, req.session.broker, lead) });
  });

  api.post("/leads/:ref/showing-reason", async (req, res) => {
    const r = await ShowingReason.save(pool, req.session.broker, req.params.ref, req.body?.eventId, req.body?.reaction);
    if (r.ok) return res.json({ ok: true, suggestStage: r.suggestStage });
    return res.status(r.error === "not_found" ? 404 : r.error === "forbidden" ? 403 : 422).json({ error: r.error });
  });

  api.get("/leads/:ref", async (req, res) => {
    const { broker } = req.session;
    const t = await Leads.timeline(pool, broker, req.params.ref, { limit: 20 });
    if (!t) return res.status(404).json({ error: "not_found" });
    const [showingAt, viewing, attempts] = await Promise.all([
      Leads.openShowingAt(pool, broker.agency_id, t.lead.id),
      Viewings.latestFor(pool, broker.agency_id, t.lead.id),
      loadLastAttempts(pool, broker.agency_id, [t.lead])
    ]);
    const nextAction = NextAction.forLead(t.lead, { viewing, showingAt, lang: broker.preferred_lang === "en" ? "en" : "ar" });
    res.json({
      lead: leadView(t.lead, attempts.get(t.lead.id) || null),
      showingAt: showingAt ? new Date(showingAt).toISOString() : null,
      nextAction,
      canClaim: Authz.canClaimLead(broker, t.lead),
      canCollaborate: !Authz.canEditLead(broker, t.lead) && Authz.canCollaborateLead(broker, t.lead),
      canWork: Authz.canEditLead(broker, t.lead),
      canAssign: (!broker.workspace || require("../domain/segments").allows(broker.workspace, "assignLeads")) && (Authz.isManager(broker) || (Authz.isTeamLead(broker) && Authz.canEditLead(broker, t.lead))),
      timeline: t.rows.filter((e) => !e.undone_at).map((e) => ({
        id: String(e.id), kind: e.kind, at: new Date(e.created_at).toISOString(), by: e.broker_name || null,
        text: e.data?.text || e.data?.note || e.data?.handover_note || null, stage: e.data?.stage || (e.kind === "stage" ? e.data?.to : null) || null,
        ...(e.kind === "assigned" && e.data?.routing_reason ? { explanation: Card.routingExplanation(e.data, broker.preferred_lang) } : {}),
        ...(e.kind === "offer" ? { explanation: Card.offerLine(e.data || {}, broker.preferred_lang === "en" ? "en" : "ar") } : {}),
        ...(e.kind === "contacted" && e.data?.outcome ? { explanation: Stages.callOutcomeLabel(e.data.outcome, broker.preferred_lang === "en" ? "en" : "ar") } : {}),
        ...(e.kind === "follow_up_done" && e.data?.came === false ? { explanation: broker.preferred_lang === "en" ? "Did not come to the showing" : "العميل مجاش المعاينة" } : {})
      }))
    });
  });

  // Fill a lead form from a pasted or shared message (nothing is saved): name, phones, kind, source and a note.
  api.post("/leads/extract", async (req, res) => {
    const { broker } = req.session;
    const lang = broker.preferred_lang === "en" ? "en" : "ar";
    const text = String(req.body?.message || "").trim().slice(0, 4000);
    if (!text) return res.status(400).json({ error: "nothing_to_read" });
    // A portal enquiry (Dubizzle, Nawy, Bayut, Property Finder): read without AI for everyone.
    // Owners/managers get the Portal Enquiries screen; regular brokers get free pre-fill on New Lead.
    const portal = PortalParse.parse(text);
    if (portal && Authz.isManager(broker)) {
      return res.json({ portal: true, enquiry: { portal: portal.portal, name: portal.name, link: portal.link, listingNo: portal.listingNo } });
    }
    if (portal) {
      const note = [portal.portal, portal.listingNo ? `#${portal.listingNo}` : "", portal.link].filter(Boolean).join(" · ");
      return res.json({ name: portal.name || "", phones: [], kind: "buyer", source: portal.portal, note });
    }
    if (!(await RateLimit.apiGate(pool, res, `lead_extract:broker:${broker.id}`, RateLimit.LIMITS.extractBroker))) return;
    let ex = { phones: [], name: null, kind: null, source: null, note: null };
    let aiFailed = false;
    try {
      ex = await LeadIntake.extractLead(AI, { text, voice: null, lang, ctx: { pool, broker } });
    } catch (err) {
      aiFailed = true;
      console.warn("App lead extraction failed:", err.message);
    }
    const found = (ex.phones || []).map((p) => Phone.toE164(p)).filter(Boolean);
    const phones = [...new Set([...found, ...Intake.findPhones(text)])].slice(0, 3).map((p) => Phone.displayPhone(p).replace(/\s/g, ""));
    logOperation(pool, { agency_id: broker.agency_id, broker_id: broker.id, operation_type: "app_lead_extract", metadata: { text: true } });
    const requestCriteria = LeadRequests.captureSuggestion(ex.request, ex.kind || "buyer", lang);
    const note = [ex.note, ex.request ? `🔎 ${Card.requestSummary(ex.request, lang)}` : ""].filter(Boolean).join("\n");
    res.json({ ...(aiFailed ? { aiFailed: true } : {}), name: ex.name || "", phones, kind: ex.kind || null, source: ex.source || "", note, ...(requestCriteria ? { requestCriteria } : {}) });
  });

  // A client command, read by the AI. Nothing is written to any lead; the app shows a card and applies it with /leads/:ref/update.
  api.post("/leads/command", async (req, res) => {
    const { broker } = req.session;
    const lang = broker.preferred_lang === "en" ? "en" : "ar";
    const text = String(req.body?.text || "").trim();
    if (!text || text.length > 1500) return res.status(400).json({ error: "empty" });
    if (!(await RateLimit.apiGate(pool, res, `lead_command:broker:${broker.id}`, RateLimit.LIMITS.extractBroker))) return;
    const voicePaid = Charge.voicePaid(req.body?.voiceToken, broker.id, text);
    try {
      return res.json(await LeadCommand.read(pool, AI, broker, { text, lang, voicePaid }));
    } catch (err) {
      // The message of a parse error can quote the client's words, so only its kind is logged.
      console.warn("Lead command read failed:", err.code || err.name);
      const why = AiBlock.kindOf(err);
      if (why !== "ai") return res.status(402).json({ error: "ai_blocked", message: AiBlock.text(why, lang, { owner: Authz.isAgencyOwner(broker), surface: "api" }), fallback: true });
      return res.status(503).json({ error: "ai_unavailable", fallback: true });
    }
  });

  api.post("/leads", async (req, res) => {
    if (!(await writeGate(req, res))) return;
    const b = req.body || {};
    // A manager may give the lead to a broker (the broker's id from GET /team/rules); captureLead checks the broker.
    const assignTo = b.assignTo ? String(b.assignTo) : undefined;
    if (assignTo && !UUID.test(assignTo)) return res.status(422).json({ error: "assignee" });
    const r = await Leads.captureLead(pool, req.session.broker, {
      phones: [b.phone1, b.phone2, b.phone3].map((p) => String(p || "").trim()).filter(Boolean),
      name: b.name,
      kind: b.kind || "buyer",
      source: String(b.source || "").trim() || "App",
      // Either spelling: the app sends lawfulBasis, the website form lawful_basis (QA round 3, finding 91).
      lawfulBasis: b.lawfulBasis ?? b.lawful_basis,
      notes: b.notes,
      requestCriteria: b.requestCriteria,
      // Same as the website's tick box: the client who asked to be erased contacted us again.
      allowErased: b.allowErased === true,
      assignTo,
      campaignId: /^[0-9a-f-]{36}$/i.test(String(b.campaignId || "")) ? b.campaignId : undefined
    }, { keepLeadOnRequestError: true });
    if (["created", "merged", "colleague"].includes(r.outcome)) await require("../services/reviewList").markSaved(pool, req.session.broker, b.reviewItem, "lead", r.outcome === "colleague" ? null : r.lead.ref);
    if (r.outcome === "created") return res.status(201).json({ outcome: "created", lead: leadView(r.lead), requestError: r.requestError });
    if (r.outcome === "merged") return res.json({ outcome: "merged", lead: leadView(r.lead), wasClosed: Boolean(r.wasClosed), previousStage: r.previousStage || r.lead.stage, requestError: r.requestError });
    if (r.outcome === "colleague") return res.status(409).json({ error: "colleague" });
    if (r.outcome === "erased_before") return res.status(409).json({ error: "erased_before" });
    return res.status(ERRORS[r.error] || 422).json({ error: r.error || "invalid" });
  });

  api.post("/leads/request-preview", async (req, res) => {
    const broker = req.session.broker;
    const lang = broker.preferred_lang === "en" ? "en" : "ar";
    const kind = Stages.KINDS.includes(req.body?.kind) ? req.body.kind : "buyer";
    const { filters, error } = LeadRequests.captureFilters(req.body?.requestCriteria, kind, req.body?.token);
    if (error) return res.status(422).json({ error });
    if (!filters) return res.json({ ok: true, empty: true, total: 0, summary: "", alertsEligible: false, alertsBlocked: ["location", "property_type", "budget"], usingDefaultFx: [] });
    const Fx = require("../services/fx");
    const [matches, fxStatus] = await Promise.all([
      LeadRequests.currentMatches(pool, broker.agency_id, filters, { limit: 1 }),
      Fx.loadRateStatus(pool, broker.agency_id)
    ]);
    const elig = LeadRequests.alertEligibility(filters);
    return res.json({
      ok: true,
      empty: false,
      total: matches.total,
      summary: Card.requestSummary(filters, lang),
      alertsEligible: elig.ok,
      alertsBlocked: elig.missing,
      usingDefaultFx: fxStatus.usingDefault
    });
  });

  api.post("/leads/:ref/client-requests", async (req, res) => {
    if (!(await writeGate(req, res))) return;
    const lead = await load(req, res);
    if (!lead) return;
    const actor = req.session.broker;
    const { filters, error } = LeadRequests.captureFilters(req.body?.requestCriteria, lead.kind, req.body?.token);
    if (!filters) return res.status(422).json({ error: error || "request_empty" });
    const result = await LeadRequests.saveRequest(pool, actor, lead.id, filters);
    if (result.error) {
      const status = { forbidden: 403, not_found: 404, too_many_requests: 409, too_many_requests_broker: 409 };
      return res.status(status[result.error] || 422).json({ error: result.error });
    }
    return res.status(201).json({ id: result.request.id, alertsEnabled: Boolean(result.request.alerts_enabled), ...(result.alertsBlocked ? { alertsBlocked: result.alertsBlocked } : {}) });
  });

  api.post("/leads/:ref/client-requests/:id", async (req, res) => {
    if (!(await writeGate(req, res))) return;
    const lead = await load(req, res);
    if (!lead) return;
    const lang = req.session.broker.preferred_lang === "en" ? "en" : "ar";
    const result = await LeadRequests.editRequest(pool, req.session.broker, lead.id, req.params.id, (old, found) => LeadRequests.editFromCriteria(old, { ...req.body?.requestCriteria, lang }, found.kind));
    if (result.error) return res.status({ forbidden: 403, not_found: 404 }[result.error] || 422).json({ error: result.error });
    return res.json({ id: result.request.id, alertsEnabled: Boolean(result.request.alerts_enabled) });
  });

  api.post("/leads/:ref/claim", async (req, res) => {
    if (!(await writeGate(req, res))) return;
    const lead = await load(req, res);
    if (!lead) return;
    return answer(req, res, lead, await Leads.claimLead(pool, req.session.broker, lead.id, { version: versionOf(req.body || {}) }));
  });

  // Reassign: managers anywhere, a team lead inside their team (or back to the managers with brokerId null).
  api.post("/leads/:ref/assign", async (req, res) => {
    if (!(await writeGate(req, res))) return;
    const lead = await load(req, res);
    if (!lead) return;
    const b = req.body || {};
    if (b.brokerId && !UUID.test(String(b.brokerId))) return res.status(422).json({ error: "assignee" });
    return answer(req, res, lead, await Leads.assignLead(pool, req.session.broker, lead.id, b.brokerId || null, { version: versionOf(b), note: b.note }));
  });

  // Managers preview conflicts before merging two duplicate records.
  api.get("/leads/:ref/merge/preview", async (req, res) => {
    const lead = await load(req, res);
    if (!lead) return;
    const out = await LeadMerge.preview(pool, req.session.broker, lead.id, String(req.query.other || "").trim());
    if (out.error) return res.status(out.error === "forbidden" ? 403 : out.error === "not_found" ? 404 : 422).json({ error: out.error });
    return res.json(out);
  });
  // Managers merge a duplicate record into this one; they erase a client (typing the last 4 digits). Same services as the website.
  api.post("/leads/:ref/merge", async (req, res) => {
    if (!(await writeGate(req, res))) return;
    const lead = await load(req, res);
    if (!lead) return;
    const b = req.body || {};
    const out = await LeadMerge.merge(pool, req.session.broker, lead.id, String(b.other || "").trim(), {
      confirm: String(b.confirm || "").trim(),
      keepVersion: b.keepVersion ?? b.version,
      dropVersion: b.dropVersion,
      assigneeChoice: b.assigneeChoice || null,
      followUpChoice: b.followUpChoice || null,
      note: b.note || null
    });
    if (out.error) {
      const status = out.error === "forbidden" ? 403 : out.error === "not_found" ? 404 : out.error === "stale" ? 409 : 422;
      return res.status(status).json({ error: out.error });
    }
    const attempts = await loadLastAttempts(pool, req.session.broker.agency_id, [out.lead]);
    return res.json({ lead: leadView(out.lead, attempts.get(out.lead.id) || null) });
  });
  api.post("/leads/:ref/erase", async (req, res) => {
    if (!Authz.isManager(req.session.broker)) return res.status(403).json({ error: "forbidden" });
    if (!(await writeGate(req, res))) return;
    const r = await Privacy.eraseLead(pool, req.session.broker, req.params.ref, { confirm: String((req.body || {}).confirm || "") });
    if (r.error) return res.status(r.error === "not_found" ? 404 : r.error === "confirm" ? 422 : 403).json({ error: r.error });
    return res.json({ ok: true });
  });
  // A client's data as a zip (agency owners only, 10 an hour), sent as base64 so the app can hand it to the share sheet. Same service as the website's export.
  api.get("/leads/:ref/export", async (req, res) => {
    const { broker } = req.session;
    if (!Authz.isAgencyOwner(broker)) return res.status(403).json({ error: "forbidden" });
    const gate = await RateLimit.hit(pool, "lead_export:broker:" + broker.id, RateLimit.LIMITS.leadExportBroker);
    if (!gate.allowed) return res.set("Retry-After", String(gate.retryAfterSec || 3600)).status(429).json({ error: "too_many" });
    const r = await Privacy.exportLead(pool, broker, req.params.ref);
    if (r.error) return res.status(r.error === "not_found" ? 404 : 403).json({ error: r.error });
    res.set("Cache-Control", "no-store");
    return res.json({ filename: r.filename, mime: "application/zip", base64: Buffer.from(r.zip).toString("base64") });
  });
  // The lead's open viewing as a calendar file (.ics), as text for the app's share sheet.
  api.get("/leads/:ref/viewing.ics", async (req, res) => {
    const lead = await load(req, res);
    if (!lead) return;
    const v = await Viewings.latestFor(pool, req.session.broker.agency_id, lead.id);
    if (!v || !Viewings.OPEN.includes(v.status)) return res.status(404).json({ error: "not_found" });
    const lang = req.session.broker.preferred_lang === "en" ? "en" : "ar";
    const entry = Viewings.calendarEntry(v, { lang, forBroker: true, leadLabel: Card.refLabel(lead.ref) + " · " + Card.displayName(lead, lang) });
    return res.json({ filename: "viewing.ics", mime: "text/calendar", text: Viewings.ics(v, entry) });
  });
  // The client's message language ("ar" | "en" | null = the broker's), same rights as editing the lead.
  api.post("/leads/:ref/lang", async (req, res) => {
    if (!(await writeGate(req, res))) return;
    const lead = await load(req, res);
    if (!lead) return;
    const r = await Leads.setLang(pool, req.session.broker, lead.id, req.body?.lang, { version: req.body?.version ?? null });
    if (r.error === "forbidden") return res.status(403).json({ error: "forbidden" });
    if (r.error) return res.status(404).json({ error: "not_found" });
    if (r.conflict) return res.status(409).json({ error: "conflict", lead: leadView(r.lead) });
    return res.json({ lead: leadView(r.lead) });
  });

  // The next message to the client, drafted from the lead's record; and "send to client": a share link with the unit, WhatsApp-ready.
  api.post("/leads/:ref/draft", async (req, res) => {
    if (!(await writeGate(req, res))) return;
    const lead = await load(req, res);
    if (!lead) return;
    const lang = lead.lang === "en" || lead.lang === "ar" ? lead.lang : req.body?.lang === "en" ? "en" : "ar";
    const out = await FollowUpDrafts.draft(pool, req.session.broker, lead.id, { lang });
    if (out.error) return res.status(out.error === "ai" ? 503 : out.error === "not_found" ? 404 : 429).json({ error: out.error });
    return res.json({ text: out.text, wa: out.wa || null });
  });
  api.post("/leads/:ref/send", async (req, res) => {
    if (!(await writeGate(req, res))) return;
    const lead = await load(req, res);
    if (!lead) return;
    const b = req.session.broker;
    const unit = await Store.findByCode(pool, b.agency_id, String((req.body || {}).code || ""));
    // Apps with a confirm step send `confirm: true` and then call /send/confirm; older apps are recorded here.
    const r = await LeadRequests.sendToClient(pool, b, lead.id, unit, { lang: req.body?.lang === "en" ? "en" : "ar", record: req.body?.confirm !== true });
    if (r.ok) return res.json({ url: r.url });
    return res.status(r.error === "forbidden" ? 403 : 422).json({ error: r.error || "unit" });
  });
  api.post("/leads/:ref/send/confirm", async (req, res) => {
    if (!(await writeGate(req, res))) return;
    const lead = await load(req, res);
    if (!lead) return;
    const b = req.session.broker;
    const unit = await Store.findByCode(pool, b.agency_id, String((req.body || {}).code || ""));
    const r = await LeadRequests.confirmShared(pool, b, lead.id, unit);
    if (r.ok) return res.json(r);
    return res.status(r.error === "forbidden" ? 403 : 422).json({ error: r.error || "unit" });
  });
  api.post("/leads/:ref/matches/status", async (req, res) => {
    if (!(await writeGate(req, res))) return;
    const lead = await load(req, res);
    if (!lead) return;
    const b = req.session.broker;
    const body = req.body || {};
    const unit = await Store.findByCode(pool, b.agency_id, String(body.code || ""));
    if (!unit) return res.status(404).json({ error: "unit" });
    const r = await LeadRequests.setMatchStatus(pool, b, lead.id, unit.id, { status: body.status, dismissReason: body.dismissReason, searchId: body.searchId || null });
    if (r.ok) return res.json(r);
    return res.status(r.error === "forbidden" ? 403 : r.error === "match_not_found" || r.error === "not_found" ? 404 : 422).json({ error: r.error });
  });
  api.post("/leads/:ref/client-requests/:id/alerts", async (req, res) => {
    if (!(await writeGate(req, res))) return;
    const lead = await load(req, res);
    if (!lead) return;
    const r = await LeadRequests.setAlertsEnabled(pool, req.session.broker, lead.id, req.params.id, Boolean((req.body || {}).enabled));
    if (r.ok) return res.json(r);
    return res.status(r.error === "forbidden" ? 403 : r.error === "not_found" ? 404 : 422).json(r);
  });
  api.post("/leads/:ref/client-requests/:id/fulfil", async (req, res) => {
    if (!(await writeGate(req, res))) return;
    const lead = await load(req, res);
    if (!lead) return;
    const r = await LeadRequests.fulfilRequest(pool, req.session.broker, lead.id, req.params.id);
    if (r.ok) return res.json(r);
    return res.status(r.error === "forbidden" ? 403 : 404).json({ error: r.error });
  });

  // Ask manager: a broker asks managers (or the owner) for help on a lead; a manager marks it handled with an optional reply.
  api.post("/leads/:ref/request", async (req, res) => {
    if (!(await writeGate(req, res))) return;
    const lead = await load(req, res);
    if (!lead) return;
    const b = req.body || {};
    const to = ["owner", "team_lead"].includes(b.to) ? b.to : "manager";
    const r = await Leads.flagForManager(pool, req.session.broker, lead.id, b.text, { to, version: versionOf(b) });
    if (r.ok && !req.session.broker.test_real && !req.session.broker.view_of) {
      require("../lib/usageLog").recordQuiet(pool, { agencyId: req.session.broker.agency_id, brokerId: req.session.broker.id, channel: "app", events: [{ event: "lead_flag_sent", ok: true, ms: null, meta: { kind: to, role: req.session.broker.role || "broker" } }] });
    }
    if (r.error === "already_flagged") return res.status(409).json({ error: "already_flagged" });
    return answer(req, res, lead, r);
  });
  api.post("/leads/:ref/request/handle", async (req, res) => {
    if (!(await writeGate(req, res))) return;
    const lead = await load(req, res);
    if (!lead) return;
    const b = req.body || {};
    const r = await Leads.handleFlag(pool, req.session.broker, lead.id, b.reply, { version: versionOf(b) });
    if (r.unchanged) return res.json({ lead: leadView(lead), closed: 0 });
    if (r.ok) {
      if (!req.session.broker.test_real && !req.session.broker.view_of) {
        require("../lib/usageLog").recordQuiet(pool, { agencyId: req.session.broker.agency_id, brokerId: req.session.broker.id, channel: "app", events: [{ event: "lead_flag_done", ok: true, ms: null, meta: { role: req.session.broker.role || "manager" } }] });
      }
      return res.json({ lead: leadView(r.lead), closed: r.closed });
    }
    return answer(req, res, lead, r);
  });
  api.get("/leads/:ref/requests", async (req, res) => {
    const lead = await load(req, res);
    if (!lead) return;
    const items = await Leads.openRequestsOn(pool, req.session.broker, lead.id);
    return res.json({ items: items.map((x) => ({ id: x.id, note: x.note, to: x.to_role, by: x.broker_name || null, mine: x.mine, at: new Date(x.created_at).toISOString() })) });
  });
  // The open requests waiting on this manager or owner (403 for a plain broker).
  api.get("/requests", async (req, res) => {
    const rows = await Leads.openFlags(pool, req.session.broker);
    if (!rows) return res.status(403).json({ error: "forbidden" });
    return res.json({ items: rows.map((r) => ({ id: r.request_id, ref: Card.refLabel(r.ref), name: r.name || null, note: r.request_note, to: r.to_role, by: r.flagged_by_name || null, at: new Date(r.requested_at).toISOString() })) });
  });

  api.post("/leads/:ref/contacted", async (req, res) => {
    if (!(await writeGate(req, res))) return;
    const lead = await load(req, res);
    if (!lead) return;
    const b = req.body || {};
    if (b.outcome != null && b.outcome !== "" && !Stages.CALL_OUTCOMES.includes(b.outcome)) return res.status(422).json({ error: "invalid_update" });
    return answer(req, res, lead, await Leads.markContacted(pool, req.session.broker, lead.id, { outcome: b.outcome || null, version: versionOf(b) }));
  });

  // Undo of one saved step (the event id an action answered with): the same service as the website's Undo.
  api.post("/leads/:ref/undo", async (req, res) => {
    if (!(await writeGate(req, res))) return;
    const lead = await load(req, res);
    if (!lead) return;
    const eventId = String(req.body?.eventId ?? "");
    const own = /^\d+$/.test(eventId) && (await pool.query("SELECT 1 FROM lead_events WHERE id = $1 AND agency_id = $2 AND lead_id = $3", [eventId, req.session.broker.agency_id, lead.id])).rows.length;
    if (!own) return res.status(404).json({ error: "not_found" });
    return answer(req, res, lead, await Leads.undo(pool, req.session.broker, eventId));
  });

  api.post("/leads/:ref/stage", async (req, res) => {
    if (!(await writeGate(req, res))) return;
    const lead = await load(req, res);
    if (!lead) return;
    const b = req.body || {};
    return answer(req, res, lead, await Leads.setStage(pool, req.session.broker, lead.id, { stage: b.stage, lostReason: b.lostReason, version: versionOf(b), confirmLiveDeal: b.confirmLiveDeal === true || b.confirmLiveDeal === "1" }));
  });

  api.post("/leads/:ref/update", async (req, res) => {
    if (!(await writeGate(req, res))) return;
    const lead = await load(req, res);
    if (!lead) return;
    const { stage, note, lostReason, version, requestId, contacted, followUp, text, voiceToken, readToken } = req.body || {};
    const badFollowUp = followUp !== undefined && (!followUp || typeof followUp.at !== "string" || Number.isNaN(Date.parse(followUp.at)) || !Stages.FOLLOW_UP_KINDS.includes(followUp.kind));
    if (!Number.isSafeInteger(version) || version < 0 || badFollowUp ||
        (requestId !== undefined && !/^[A-Za-z0-9-]{8,64}$/.test(String(requestId))) ||
        (contacted !== undefined && typeof contacted !== "boolean") ||
        (note !== undefined && (typeof note !== "string" || !note.trim() || note.length > 1000)) ||
        (stage !== undefined && !Stages.STAGES.includes(stage)) || (!stage && !note && !contacted && !followUp)) {
      return res.status(422).json({ error: "invalid_update" });
    }
    if (stage === "lost") {
      const error = Stages.stageError(stage, typeof lostReason === "string" ? lostReason.trim() : null);
      if (error) return res.status(422).json({ error });
    }
    const { broker } = req.session;
    let planned = null;
    if (followUp) {
      const unit = followUp.unitCode ? await Store.findByCode(pool, broker.agency_id, String(followUp.unitCode)) : null;
      if (followUp.unitCode && !unit) return res.status(422).json({ error: "unit_not_found" });
      planned = { at: new Date(followUp.at), kind: followUp.kind, listingId: unit?.id || null };
    }
    const r = await Leads.applyUpdate(pool, broker, lead.id, {
      stage, note, lostReason, version, requestId: requestId ? String(requestId) : null, contacted: contacted === true, followUp: planned, futureOnly: true, via: "app_search"
    });
    // Old app builds send no requestId and are not charged; Search Helper actions bill once via helper_actions.
    // helperActionId only skips the charge when it is this broker's own helper action (already billed): a made-up id is charged.
    const helperId = req.body?.helperActionId;
    const billed = requestId && r.ok && !r.replay && helperId && typeof helperId === "string"
      ? (await pool.query("SELECT 1 FROM helper_actions WHERE agency_id = $1 AND broker_id = $2 AND action_id = $3 AND billing_status IN ('reserved', 'captured')", [broker.agency_id, broker.id, helperId])).rowCount > 0
      : false;
    if (requestId && r.ok && !r.replay && !billed) await LeadCommand.chargeApply(pool, broker, { text, voiceToken, readToken });
    return answer(req, res, lead, r);
  });

  const expectedOf = (b) => {
    const at = b?.expectedAt || b?.expected_at || null;
    const kind = b?.expectedKind || b?.expected_kind || null;
    const eventId = b?.expectedEventId || b?.expected_event_id || null;
    if (!at && !kind && !eventId) return null;
    return { at, kind, eventId };
  };

  api.post("/leads/:ref/follow-up/complete", async (req, res) => {
    if (!(await writeGate(req, res))) return;
    const lead = await load(req, res);
    if (!lead) return;
    const version = req.body?.version;
    if (!Number.isSafeInteger(version) || version < 0) return res.status(422).json({ error: "invalid_update" });
    return answer(req, res, lead, await Leads.completeFollowUp(pool, req.session.broker, lead.id, { version, note: req.body.note, showing: req.body.showing === true, came: req.body.came !== false, expected: expectedOf(req.body) }));
  });

  api.post("/leads/:ref/follow-up/cancel", async (req, res) => {
    if (!(await writeGate(req, res))) return;
    const lead = await load(req, res);
    if (!lead) return;
    const requestId = /^[\w-]{8,64}$/.test(String(req.body?.requestId || "")) ? String(req.body.requestId) : null;
    return answer(req, res, lead, await Leads.cancelFollowUp(pool, req.session.broker, lead.id, { version: versionOf(req.body || {}), requestId }));
  });

  api.post("/leads/:ref/viewing/cancel", async (req, res) => {
    if (!(await writeGate(req, res))) return;
    const lead = await load(req, res);
    if (!lead) return;
    const v = await Viewings.latestFor(pool, req.session.broker.agency_id, lead.id);
    if (!v) return answer(req, res, lead, { error: "not_open" });
    const requestId = /^[\w-]{8,64}$/.test(String(req.body?.requestId || "")) ? String(req.body.requestId) : null;
    return answer(req, res, lead, await Viewings.cancel(pool, req.session.broker, v.id, { version: versionOf(req.body || {}), requestId }));
  });

  // "Postpone a day": the same service as the website's button (moves the open follow-up one Cairo day on).
  api.post("/leads/:ref/follow-up/postpone", async (req, res) => {
    if (!(await writeGate(req, res))) return;
    const lead = await load(req, res);
    if (!lead) return;
    const r = await Leads.postponeFollowUp(pool, req.session.broker, lead.id, { days: 1, version: versionOf(req.body || {}), expected: expectedOf(req.body) });
    // A moved showing: the message the broker can send the client with the new time.
    if (r.ok && r.lead.follow_up_kind === "viewing") r.moved = Viewings.movedNotice(r.lead, req.session.broker);
    return answer(req, res, lead, r);
  });

  api.post("/leads/:ref/follow-up", async (req, res) => {
    if (!(await writeGate(req, res))) return;
    const lead = await load(req, res);
    if (!lead) return;
    const b = req.body || {};
    return answer(req, res, lead, await Leads.setFollowUp(pool, req.session.broker, lead.id, { at: b.at, kind: "call", note: b.note, version: versionOf(b) }));
  });

  api.post("/leads/:ref/note", async (req, res) => {
    if (!(await writeGate(req, res))) return;
    const lead = await load(req, res);
    if (!lead) return;
    const b = req.body || {};
    return answer(req, res, lead, await Leads.addNote(pool, req.session.broker, lead.id, b.text, { version: versionOf(b) }));
  });

  api.get("/leads/:ref/offers", async (req, res) => {
    const lead = await load(req, res);
    if (lead) return res.json(await LeadOffers.list(pool, req.session.broker, lead));
  });

  // Only the amount is needed. The stage is never moved here: suggestStage says what a person may press next.
  api.post("/leads/:ref/offers", async (req, res) => {
    if (!(await writeGate(req, res))) return;
    const lead = await load(req, res);
    if (!lead) return;
    const b = req.body || {};
    const requestId = /^[\w-]{8,64}$/.test(String(b.requestId || "")) ? String(b.requestId) : null;
    return answer(req, res, lead, await LeadOffers.add(pool, req.session.broker, lead.id, { amount: b.amount, by: b.by, unit: b.unit, validUntil: b.validUntil, deposit: b.deposit }, { requestId }));
  });

  api.post("/leads/:ref/offers/:id", async (req, res) => {
    if (!(await writeGate(req, res))) return;
    const lead = await load(req, res);
    if (!lead) return;
    return answer(req, res, lead, await LeadOffers.answer(pool, req.session.broker, lead.id, req.params.id, req.body?.status));
  });

  api.post("/leads/:ref/nudge", async (req, res) => {
    if (!(await writeGate(req, res))) return;
    const out = await Leads.nudgeLead(pool, req.session.broker, req.params.ref);
    if (out.error) {
      if (out.retryAfterSec) res.set("Retry-After", String(out.retryAfterSec));
      return res.status(ERRORS[out.error] || 422).json({ error: out.error });
    }
    return res.json({ ok: true });
  });

  api.post("/leads/distribute-unassigned", async (req, res) => {
    if (!(await writeGate(req, res))) return;
    const out = await Leads.distributeUnassigned(pool, req.session.broker);
    if (out.error) return res.status(ERRORS[out.error] || 422).json({ error: out.error });
    return res.json(out);
  });

  api.post("/leads/nudge-overdue", async (req, res) => {
    if (!(await writeGate(req, res))) return;
    const out = await Leads.nudgeOverdueBrokers(pool, req.session.broker);
    if (out.error) return res.status(ERRORS[out.error] || 422).json({ error: out.error });
    return res.json(out);
  });
}

module.exports = { register, leadView };
