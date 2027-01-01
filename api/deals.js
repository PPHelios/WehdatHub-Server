// api/deals.js — Deals, commissions, lead sources (per source, no spend: see api/campaigns.js), portal enquiries and opened links for the app. Same services and rules as the website.
"use strict";

const Leases = require("../services/leases");
const { hidesAvatar } = require("../domain/avatars");
const { inputFromForm, correctionFrom } = require("../lib/dealForm");
const { parseCommission } = require("../lib/deals");
const Deals = require("../services/deals");
const Money = require("../services/dealMoney");
const Commissions = require("../services/commissions");
const Sides = require("../services/dealSides");
const Sources = require("../services/leadSources");
const Enquiries = require("../services/portalEnquiries");
const PortalParse = require("../domain/portalEnquiry");
const Card = require("../domain/leadCard");
const RateLimit = require("../lib/rateLimit");
const OpenedLinks = require("../services/openedLinks");
const C = require("../domain/commissionTracker");
const P = require("../domain/commissionPeriod");
const Authz = require("../lib/authz");
const Router = require("../domain/assistantRouter");
const { isId, teamIds } = require("../lib/dealScope");

const PAGE = 20;
const CODE = { forbidden: 403, not_found: 404, conflict: 409, unit_conflict: 409, status_backwards: 403, confirm_reopen: 409 };
const fail = (res, r) => res.status(CODE[r.error] || 422).json({ error: r.error, ...(r.field ? { field: r.field } : {}) });

function dealForViewer(deal, broker) {
  const commission_pending = Boolean(deal.finance_draft && Number(deal.commission_total) === 0);
  if (Authz.isManager(broker)) return { ...deal, commission_pending };
  const safe = { ...deal, commission_pending };
  for (const key of ["commission_total", "commission_mode", "commission_pct", "external_share", "external_name"]) delete safe[key];
  return safe;
}

/** The closer's photo as a link; the stored path and role stay on the server. */
function withCloserAvatar({ closing_broker_avatar_path: path, closing_broker_role: role, ...row }) {
  return { ...row, closingBrokerAvatarUrl: path && !hidesAvatar(role) ? require("../lib/supabase").photoUrl(path) : null };
}

function register(api, { pool }) {
  // A broker keeps their own share only: the whole-deal commission totals belong to managers (as in dealForViewer).
  const summaryForViewer = (d, broker) => {
    if (Authz.isManager(broker)) return d;
    const { commissionTotal: _total, ...head } = d;
    const strip = ({ commissionTotal: _c, ...row }) => row;
    return { ...head, byMarket: d.byMarket.map(strip), byArea: d.byArea.map(strip) };
  };
  const managers = (req, res, next) => (Authz.isManager(req.session.broker) ? next() : res.status(403).json({ error: "forbidden" }));

  api.get("/deals/finance-defaults", async (req, res) => res.json(await Money.financeDefaults(pool, req.session.broker)));
  api.post("/deals/finance-defaults", async (req, res) => {
    const result = await Money.financeDefaults(pool, req.session.broker, req.body || {});
    return result.ok ? res.json(result) : fail(res, result);
  });
  api.get("/deals/cash-activity", async (req, res) => {
    const actor = req.session.broker;
    if (!Authz.isAgencyOwner(actor)) return fail(res, { error: "forbidden" });
    const metric = req.query.metric;
    if (!["received", "paid"].includes(metric) || !req.query.from || !req.query.to) return fail(res, { error: "invalid_range" });
    const range = Router.resolveInterval({ from: req.query.from, to: req.query.to, maxDays: require("../domain/assistantRouter").MAX_FILTER_DAYS });
    if (range.error) return fail(res, range);
    const requestedOffset = Number(req.query.offset ?? 0);
    if (!Number.isSafeInteger(requestedOffset) || requestedOffset < 0) return fail(res, { error: "invalid_offset" });
    const data = await require("../services/homePerformance").cashActivity(pool, actor,
      { from: range.from.toISOString(), to: range.to.toISOString() }, { metric, offset: requestedOffset });
    return res.json(data);
  });
  api.get("/deals/money-summary", async (req, res) => {
    const actor = req.session.broker;
    const Targets = require("../services/targets");
    const [money, target, ownTarget] = await Promise.all([
      Money.monthlySummary(pool, actor), Targets.summary(pool, actor, { group: req.query.scope === "group" }),
      Authz.isAgencyOwner(actor) ? Targets.summary(pool, actor) : null
    ]);
    return res.json({ ...money, target, ownTarget });
  });
  api.post("/deals/money-summary/target", async (req, res) => {
    const actor = req.session.broker;
    if (!Authz.isAgencyOwner(actor)) return fail(res, { error: "forbidden" });
    const result = await require("../services/targets").setTarget(pool, actor, actor.id, req.body || {});
    return result.ok ? res.json(result) : fail(res, result);
  });

  api.get("/deals", async (req, res) => {
    const n = Math.max(0, parseInt(req.query.page, 10) || 0);
    const b = req.session.broker;
    const report = ["recent", "last"].includes(req.query.report) ? req.query.report : null;
    const week = /^[0-4]$/.test(String(req.query.week ?? "")) ? Number(req.query.week) : null;
    let from = null;
    let to = null;
    if (req.query.from || req.query.to) {
      const interval = Router.resolveInterval({ from: req.query.from, to: req.query.to });
      if (interval.error) return res.status(422).json({ error: interval.error });
      from = interval.from;
      to = interval.to;
    }
    const brokerId = Authz.isManager(b) && isId(req.query.broker) ? req.query.broker : null;
    const brokerRole = req.query.brokerRole === "participant" ? "participant" : "closer";
    const market = ["resale", "primary", "unknown"].includes(req.query.market) ? req.query.market : null;
    const area = typeof req.query.area === "string" && req.query.area.trim() ? req.query.area.trim().slice(0, 80) : null;
    const closedOnly = req.query.closedOnly === "1";
    const source = typeof req.query.source === "string" && req.query.source ? req.query.source.slice(0, 60) : null;
    const dealType = ["sale", "rent"].includes(req.query.dealType) ? req.query.dealType : null;
    const closingScope = ["agency", "me", "team"].includes(req.query.closingScope) ? req.query.closingScope : null;
    if (closingScope === "team" && !Authz.isTeamLead(b)) return fail(res, { error: "forbidden" });
    const filterOpts = { status: req.query.status, closedOnly, from, to, brokerId, brokerRole, market, area, source, dealType, closingScope, bookedOnly: req.query.booked === "1", shareOnly: req.query.share === "1", closerOnly: req.query.brokerRole === "closer" };
    const wantSummary = closingScope !== "team" && (req.query.summary === "1" || Boolean(from || brokerId || market || area || source || closedOnly));
    const excludeCancelled = wantSummary && req.query.status !== "cancelled";
    const wantCommission = from && to && closedOnly && (filterOpts.shareOnly || filterOpts.bookedOnly || (closingScope === "agency" && market === "primary"));
    const [list, totals, dealSummary, commissionFigure] = await Promise.all([
      Deals.listDeals(pool, b, { ...filterOpts, excludeCancelled, offset: n * PAGE, report, week }),
      report || (from && to) || closingScope === "team" ? [] : Deals.monthlyTotals(pool, b),
      wantSummary ? Deals.dealsSummary(pool, b, filterOpts) : null,
      wantCommission ? Deals.commissionFigure(pool, b, filterOpts) : null
    ]);
    // `allowed`: the statuses this person may choose for each deal now (forward, or cancel before paid; managers may reopen with a confirmation).
    if (closingScope === "team") return res.json({
      items: list.rows.map(withCloserAvatar).map(({ id, ref, unit_code, status, market, deal_type, closed_at, closing_broker_name, closingBrokerAvatarUrl, partly_collected }) =>
        ({ id, ref, unit_code, status, market, deal_type, closed_at, closing_broker_name, closingBrokerAvatarUrl, partly_collected, allowed: [] })),
      more: list.more, totals: [], statuses: Deals.STATUSES
    });
    const figures = await Deals.pageCommissionFigures(pool, b, list.rows, filterOpts.shareOnly);
    return res.json({ items: list.rows.map((r) => ({
      ...withCloserAvatar(dealForViewer(r, b)), commissionFigure: figures.get(r.id),
      allowed: Authz.canEditDeal(b, r) ? Deals.allowedStatuses(b, r.status) : []
    })), more: list.more, totals, summary: list.summary, ...(dealSummary ? { dealSummary: summaryForViewer(dealSummary, b) } : {}), ...(commissionFigure ? { commissionFigure } : {}), statuses: Deals.STATUSES });
  });

  api.get("/deals/:ref", async (req, res) => {
    const deal = await Deals.getDeal(pool, req.session.broker, req.params.ref);
    if (!deal) {
      const teamDeal = await Deals.getTeamDealSummary(pool, req.session.broker, req.params.ref);
      return teamDeal ? res.json({ deal: teamDeal, editable: false, readOnly: true, leasePrompt: null }) : res.status(404).json({ error: "not_found" });
    }
    const editable = Authz.canEditDeal(req.session.broker, deal);
    return res.json({ deal: dealForViewer(deal, req.session.broker), editable, leasePrompt: editable ? await Leases.promptFor(pool, req.session.broker, deal) : null });
  });

  api.get("/deals/:ref/money", async (req, res) => {
    const actor = req.session.broker;
    const operatorDeal = await Money.moneyDeal(pool, actor, req.params.ref);
    const deal = operatorDeal || await Deals.getDeal(pool, actor, req.params.ref);
    if (!deal) {
      const teamDeal = await Deals.getTeamDealSummary(pool, actor, req.params.ref);
      return teamDeal ? res.json({ ok: true, balances: [], personal: [], teamSummary: teamDeal }) : fail(res, { error: "not_found" });
    }
    const result = await (operatorDeal ? Money.listBalances : Money.listPersonalBalances)(pool, actor, deal.id);
    return result.ok ? res.json(result) : fail(res, result);
  });

  api.post("/deals/:ref/money", async (req, res) => {
    const actor = req.session.broker;
    const deal = await Money.moneyDeal(pool, actor, req.params.ref) || await Deals.getDeal(pool, actor, req.params.ref);
    if (!deal) return fail(res, { error: "not_found" });
    const result = await Money.command(pool, actor, deal.id, req.body || {});
    return result.ok ? res.json(result) : fail(res, result);
  });

  // Record a deal: the same form fields and the same service as the website (lib/dealForm.js, services/deals.js createDeal).
  api.post("/deals", async (req, res) => {
    const b = req.session.broker;
    const body = req.body || {};
    const input = inputFromForm(body, b);
    if (!input.mode && !input.sides && input.status !== "pending") return res.status(422).json({ error: "commission_missing" });
    const idem = /^[0-9a-f]{16}$/.test(String(body.idem || "")) ? `app:${b.id}:${body.idem}` : null;
    const r = await Deals.createDeal(pool, b, input, { idemKey: idem });
    if (r.ok) return res.json({ ok: true, ref: Deals.refLabel(r.deal.ref), duplicate: !!r.duplicate });
    if (r.warning) return res.status(409).json({ warning: r.warning, deals: r.deals || [], message: require("../lib/errorText").of(r.warning, b.preferred_lang || "ar") });
    return res.status(r.error === "forbidden" ? 403 : r.error === "unit_conflict" ? 409 : 422).json({ error: r.error || "failed" });
  });

  // A manager's correction of price, commission and the external share (same as the website's "Correct" box).
  api.post("/deals/:ref/correct", async (req, res) => {
    const b = req.session.broker;
    if (!Authz.isManager(b)) return res.status(403).json({ error: "forbidden" });
    const deal = await Deals.getDeal(pool, b, req.params.ref);
    if (!deal) return res.status(404).json({ error: "not_found" });
    const change = correctionFrom(req.body || {});
    if (!change) return res.status(422).json({ error: "commission_missing" });
    const r = await Deals.updateDeal(pool, b, deal.id, change, { version: (req.body || {}).version ?? deal.version });
    return r.ok || r.unchanged ? res.json({ ok: true }) : r.conflict ? res.status(409).json({ error: "conflict" }) : fail(res, r);
  });

  // Status change for anyone who may edit the deal; the version guards against two people editing at once.
  api.post("/deals/:ref/status", async (req, res) => {
    const b = req.session.broker;
    const deal = await Deals.getDeal(pool, b, req.params.ref);
    if (!deal) return res.status(404).json({ error: "not_found" });
    const body = req.body || {};
    const signing = (deal.finance_draft || deal.status === "pending") && body.status === "signed";
    const commission = signing && String(body.commission || "").trim() ? parseCommission(String(body.commission)) : null;
    if (signing && body.commission && !commission) return fail(res, { error: "commission_missing" });
    const r = await Deals.updateDeal(pool, b, deal.id, {
      status: body.status,
      confirmReopen: body.confirm === true || body.confirm === "1",
      confirmDuplicate: body.confirmDuplicate === true || body.confirmDuplicate === "1" || body.confirm_duplicate === "1",
      confirmLeadSecondUnit: body.confirmLeadSecondUnit === true || body.confirmLeadSecondUnit === "1" || body.confirm_lead_second_unit === "1",
      confirmRestoreCommission: body.confirmRestoreCommission === true || body.confirmRestoreCommission === "1" || body.confirm_restore_commission === "1",
      relistUnit: body.relistUnit === true || body.relistUnit === "1" || body.relist_unit === "1",
      restoreLead: body.restoreLead === undefined ? true : !(body.restoreLead === false || body.restoreLead === "0"),
      idemKey: typeof body.idem === "string" && /^[\w-]{8,64}$/.test(body.idem) ? body.idem : undefined,
      markSold: signing && (body.markSold === true || body.markSold === "1"), ...commission
    }, { version: body.version ?? deal.version });
    if (r.warning) return res.status(409).json({ warning: r.warning, deals: r.deals || [], message: require("../lib/errorText").of(r.warning, b.preferred_lang || "ar") });
    return r.ok || r.unchanged ? res.json({ ok: true, ...(r.cancelledCommissionId ? { cancelledCommissionId: r.cancelledCommissionId } : {}) }) : r.conflict ? res.status(409).json({ error: "conflict" }) : fail(res, r);
  });

  api.get("/commissions", async (req, res) => {
    const actor = req.session.broker;
    const manager = Authz.isManager(actor);
    const lead = Authz.isTeamLead(actor);
    const kind = req.query.kind === "developers" ? "developers" : "resale";
    const trackedOnly = kind === "developers" && manager && req.query.tracked === "1";
    const range = trackedOnly && (req.query.from || req.query.to)
      ? { ...Router.resolveInterval({ from: req.query.from, to: req.query.to }), period: "custom" }
      : P.periodRange(req.query.period || (kind === "developers" ? "all" : undefined), req.query.at);
    if (range.error) return res.status(422).json({ error: range.error });
    const brokerId = (manager || lead) && isId(req.query.broker) ? req.query.broker : null;
    const teamLeadId = manager && !brokerId && isId(req.query.team) ? req.query.team : null;
    const status = kind === "developers" && C.STATUSES.includes(req.query.status) ? req.query.status : null;
    const developerId = kind === "developers" && isId(req.query.developer) ? req.query.developer : null;
    const scope = { brokerId, teamLeadId, from: range.from, to: range.to, page: Math.max(0, parseInt(req.query.page, 10) || 0), size: PAGE };
    const out = kind === "resale" ? await Deals.resaleCommissions(pool, actor, scope) : await Commissions.pageCommissions(pool, actor, { status, developerId, overdue: req.query.overdue === "1", trackedOnly, ...scope });
    res.json({ kind, period: range.period, items: out.rows.map(withCloserAvatar), total: out.total, totals: out.totals, byDeveloper: out.byDeveloper || [], statuses: C.STATUSES });
  });

  // The money view (for those who record money): owed to the office, collected in the period, owed to brokers, developer claims;
  // `current` is the five numbers and the deals behind the one picked with ?view= (owed, late, collected, payout, office).
  api.get("/commissions/money", async (req, res) => {
    const range = P.pickedRange(req.query);
    const actor = req.session.broker;
    const brokerId = Authz.isManager(actor) && isId(req.query.broker) ? req.query.broker : null;
    const teamLeadId = Authz.isManager(actor) && !brokerId && isId(req.query.team) ? req.query.team : null;
    const ids = brokerId ? [brokerId] : teamLeadId ? await teamIds(pool, actor.agency_id, teamLeadId) : null;
    const out = await Sides.moneyView(pool, actor, { from: range.from, to: range.to, view: req.query.view, ids, page: Math.max(0, parseInt(req.query.page, 10) || 0) });
    if (out.error) return fail(res, out);
    return res.json({ period: range.period, at: range.at, prevAt: range.prevAt, nextAt: range.nextAt, ...out });
  });

  api.get("/commissions/:id", managers, async (req, res) => {
    const c = await Commissions.getCommission(pool, req.session.broker, req.params.id);
    return c ? res.json({ commission: withCloserAvatar(c) }) : res.status(404).json({ error: "not_found" });
  });

  api.post("/commissions/:id", managers, async (req, res) => {
    const out = await Commissions.move(pool, req.session.broker, req.params.id, String(req.body?.action || ""), req.body || {});
    return out.error ? fail(res, out) : res.json({ ok: true });
  });

  api.get("/sources", managers, async (req, res) => {
    const { month, from, to, days } = req.query;
    const r = await Sources.report(pool, req.session.broker, { month, from, to, days });
    if (!r) return res.status(403).json({ error: "forbidden" });
    return r.error ? res.status(422).json({ error: r.error }) : res.json(r);
  });

  api.get("/portal-enquiries", managers, async (req, res) => res.json({ items: await Enquiries.list(pool, req.session.broker) }));

  // Reads a pasted portal message; nothing is saved. 422 when the text is not a portal enquiry.
  api.post("/portal-enquiries/read", managers, async (req, res) => {
    if (!(await RateLimit.apiGate(pool, res, `lead_extract:broker:${req.session.broker.id}`, RateLimit.LIMITS.extractBroker))) return undefined;
    const p = PortalParse.parse(String(req.body?.message || "").slice(0, 4000));
    if (!p) return res.status(422).json({ ok: false, error: "not_enquiry" });
    return res.json({ ok: true, portal: p.portal, name: p.name, link: p.link, listingNo: p.listingNo });
  });

  // A pasted portal enquiry with the client's phone becomes a lead: the same service and rules as the website's paste
  // (phone needed, broker optional; "round_robin" uses the rotation). A repeat within a day reuses the enquiry.
  api.post("/portal-enquiries", managers, async (req, res) => {
    const broker = req.session.broker;
    if (!(await RateLimit.apiGate(pool, res, `lead_extract:broker:${broker.id}`, RateLimit.LIMITS.extractBroker))) return undefined;
    const b = req.body || {};
    const r = await Enquiries.paste(pool, broker, { message: b.message, phone: b.phone, brokerId: b.brokerId });
    const out = { id: r.id || null, deduped: Boolean(r.deduped), assigned: !r.error, leadRef: r.leadRef ? Card.refLabel(r.leadRef) : null };
    if (r.error) return res.status(CODE[r.error] || 422).json({ ...out, error: r.error });
    return res.status(out.deduped ? 200 : 201).json({ ...out, outcome: r.outcome });
  });

  api.post("/portal-enquiries/:id/assign", managers, async (req, res) => {
    const who = String(req.body?.brokerId || "").trim();
    const r = await Enquiries.assign(pool, req.session.broker, req.params.id, { phone: req.body?.phone, ...(who === "round_robin" ? { roundRobin: true } : { brokerId: who || null }) });
    return r.error ? fail(res, r) : res.json({ ok: true, outcome: r.outcome });
  });

  api.post("/portal-enquiries/:id/link", managers, async (req, res) => {
    const r = await Enquiries.linkUnit(pool, req.session.broker, req.params.id, req.body?.unitCode);
    return r.error ? fail(res, r) : res.json({ ok: true });
  });

  api.get("/opened-links", async (req, res) => {
    const b = req.session.broker;
    const manager = Authz.isManager(b);
    const f = {
      q: String(req.query.q || "").slice(0, 60),
      status: (req.query.unified === "1" ? OpenedLinks.UNIFIED_STATUSES : OpenedLinks.STATUSES).includes(req.query.status) ? req.query.status : "all",
      channel: OpenedLinks.CHANNELS.includes(req.query.channel) ? req.query.channel : "all",
      source: OpenedLinks.SOURCES.includes(req.query.source) ? req.query.source : "all",
      broker: manager ? String(req.query.broker || "") : "",
      team: manager ? String(req.query.team || "") : "",
      days: req.query.days,
      page: req.query.page
    };
    if (req.query.unified === "1") {
      return res.json(await OpenedLinks.unified(pool, b, { ...f, kind: req.query.kind, unit: req.query.unit,
        leadRef: req.query.leadRef, focus: req.query.focus, sort: req.query.sort }));
    }
    if (req.query.leadRef !== undefined) {
      const lead = await require("../services/leads").getLead(pool, b, String(req.query.leadRef));
      if (!lead) return res.status(404).json({ error: "not_found" });
      f.leadId = lead.id;
      f.mine = true;
    }
    res.json(await OpenedLinks.list(pool, b, f));
  });

  // Stop a link sent to a client (a unit link or a comparison): the client's page stops opening at once.
  api.post("/opened-links/:hash/revoke", async (req, res) => {
    const out = await OpenedLinks.revoke(pool, req.session.broker, String(req.params.hash));
    return out.ok ? res.json({ ok: true }) : res.status(404).json({ error: "not_found" });
  });

  api.get("/opened-links/:hash/opens", async (req, res) => {
    const out = await OpenedLinks.opens(pool, req.session.broker, String(req.params.hash), { history: req.query.unified === "1" });
    return out ? res.json(out) : res.status(404).json({ error: "not_found" });
  });
}

module.exports = { register };
