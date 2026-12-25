// api/viewings.js — Viewings and sent links for the app: set a viewing on a lead (nothing is sent to the client; the app gets
// the message text and the client's link so the broker can send it or not), the broker's calendar, and the links the broker
// has shared. Same rules as the website: services/viewings.js, lib/visibility, canEditLead.
"use strict";

const Leads = require("../services/leads");
const Stages = require("../domain/leadStages");
const Viewings = require("../services/viewings");
const Store = require("../lib/listingStore");
const RateLimit = require("../lib/rateLimit");
const Card = require("../domain/leadCard");
const Vis = require("../lib/visibility");
const { leadView } = require("./leads");

const PAGE = 30;
const ERRORS = { follow_up_time: 422, past: 422, unit_not_found: 422, forbidden: 403, not_found: 404 };
const iso = (d) => (d ? new Date(d).toISOString() : null);

function register(api, { pool }) {
  // Set a viewing: date and time (ISO), a unit code (optional), a place (optional). The answer carries the client's message
  // and link; the app shows the message under an info button and only sends it when the broker chooses to.
  api.post("/leads/:ref/viewing", async (req, res) => {
    const { broker } = req.session;
    if (!(await RateLimit.apiGate(pool, res, `crm_write:broker:${broker.id}`, RateLimit.LIMITS.crmWriteBroker))) return;
    const lead = await Leads.getLead(pool, broker, req.params.ref);
    if (!lead) return res.status(404).json({ error: "not_found" });
    const b = req.body || {};
    const at = new Date(b.at);
    let listing = null;
    if (b.unitCode) {
      listing = await Store.findByCode(pool, broker.agency_id, String(b.unitCode));
      if (!listing) return res.status(422).json({ error: "unit_not_found" });
    }
    const lang = b.lang === "en" ? "en" : "ar";
    const clientLang = lead.lang || lang;
    const version = b.version === undefined || b.version === null || b.version === "" ? null : Number(b.version);
    const requestId = typeof b.requestId === "string" && /^[A-Za-z0-9-]{8,64}$/.test(b.requestId) ? b.requestId : null;
    let r = await Viewings.schedule(pool, broker, lead.id, { at, listing, place: b.place, version, lang: clientLang, requestId });
    // A retry whose first answer was lost: the showing is already saved but its link was never shown, so book it again for a fresh link.
    if (r.replay) r = await Viewings.schedule(pool, broker, lead.id, { at, listing, place: b.place, lang: clientLang });
    if (r.conflict) return res.status(409).json({ error: "conflict", lead: leadView((await Leads.getLead(pool, broker, lead.id)) || lead) });
    if (r.error) return res.status(ERRORS[r.error] || 422).json({ error: r.error });
    const message = Viewings.clientMessage({ lead, actor: broker, listing, at, place: r.viewing.place, url: r.url, lang: clientLang });
    return res.status(201).json({ lead: leadView(r.lead || lead), viewing: { id: r.viewing.id, startsAt: iso(r.viewing.starts_at), place: r.viewing.place, status: r.viewing.status }, url: r.url, message, wa: r.wa || null });
  });

  // The signed-in person's own booked times (showings and call follow-ups), for the day-and-slot picker.
  api.get("/slots", async (req, res) => {
    const from = new Date(req.query.from);
    const to = new Date(req.query.to);
    if (Number.isNaN(from.getTime()) || Number.isNaN(to.getTime())) return res.status(400).json({ error: "bad_dates" });
    const rows = await Viewings.slots(pool, req.session.broker, { from, to });
    return res.json({ items: rows.map((r) => ({ at: iso(r.at), kind: r.kind, leadRef: Card.refLabel(r.ref), leadName: r.name })) });
  });

  // The broker's viewings between two dates (default: today and the next 60 days), for the calendar.
  api.get("/viewings", async (req, res) => {
    const { broker } = req.session;
    const tomorrow = req.query.tomorrow === "1";
    const now = new Date();
    if (req.query.homeQueue === "today" || req.query.homeQueue === "overdue") {
      // One broker's bar in an answer narrows the list; the lead list keeps it to what the viewer may see.
      const one = /^[0-9a-f]{8}-[0-9a-f-]{27}$/i.test(String(req.query.broker || "")) ? String(req.query.broker) : null;
      const { rows } = await require("../services/today").homeShowings(pool, broker, req.query.scope, req.query.homeQueue, now, one, req.query.limit);
      return res.json({ items: rows.map((r) => ({
        id: r.viewing_id || Card.refLabel(r.ref), startsAt: iso(r.at), leadRef: Card.refLabel(r.ref), leadName: r.name,
        brokerName: r.broker_name, status: r.viewing_status || (req.query.homeQueue === "overdue" ? "proposed" : ""), place: r.viewing_place || null, unitCode: r.viewing_unit_code || null, proposedAt: null, clientNote: null
      })) });
    }
    const from = tomorrow ? Stages.cairoDayAt(now, 1, 0) : new Date(req.query.from || Stages.cairoDayAt(now, 0, 0));
    const to = tomorrow ? Stages.cairoDayAt(now, 2, 0) : new Date(req.query.to || now.getTime() + 60 * 86400 * 1000);
    if (Number.isNaN(from.getTime()) || Number.isNaN(to.getTime())) return res.status(400).json({ error: "bad_dates" });
    // all=1: the rows a "viewings" answer counted (company or team, per lead), not only the caller's own bookings.
    if (req.query.all === "1") {
      const UUID = /^[0-9a-f]{8}-[0-9a-f-]{27}$/i;
      const brokerId = UUID.test(String(req.query.broker || "")) ? String(req.query.broker) : null;
      const found = await Viewings.scheduled(pool, broker, { since: from, until: to }, { brokerId });
      return res.json({
        items: found.map((r) => ({ id: Card.refLabel(r.ref), startsAt: iso(r.at), place: r.place || null, status: r.viewing_state === "booked" ? "proposed" : r.viewing_state, proposedAt: null, clientNote: null, leadRef: Card.refLabel(r.ref), leadName: r.name, unitCode: r.unit_code, brokerName: r.broker_name }))
      });
    }
    const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 200, 1), 200);
    const offset = Math.max(parseInt(req.query.offset, 10) || 0, 0);
    // calls=1: follow-up calls too, each row saying what it is (apps that don't ask keep getting showings only).
    const withCalls = req.query.calls === "1";
    const rows = await Viewings[withCalls ? "calendarFor" : "listForBroker"](pool, broker, { from, to, limit, offset });
    return res.json({
      items: rows.map((r) => ({ id: r.id, ...(withCalls ? { kind: r.kind } : {}), startsAt: iso(r.starts_at), place: r.place, status: r.status, proposedAt: iso(r.client_proposed_at), clientNote: r.client_note, leadRef: Card.refLabel(r.ref), leadName: r.name, unitCode: r.code })),
      offset,
      hasMore: Boolean(rows.hasMore)
    });
  });

  // Records a past viewing outcome directly on the viewing row (attended / no_show).
  api.post("/viewings/:id/outcome", async (req, res) => {
    const { broker } = req.session;
    if (!(await RateLimit.apiGate(pool, res, `crm_write:broker:${broker.id}`, RateLimit.LIMITS.crmWriteBroker))) return;
    const b = req.body || {};
    const version = b.version === undefined || b.version === null || b.version === "" ? null : Number(b.version);
    const requestId = typeof b.requestId === "string" && /^[A-Za-z0-9-]{8,64}$/.test(b.requestId) ? b.requestId : null;
    const r = await Viewings.recordOutcome(pool, broker, req.params.id, { outcome: b.outcome, note: b.note, version, requestId });
    if (r.conflict) return res.status(409).json({ error: "conflict", lead: leadView(r.lead) });
    if (r.error) return res.status(ERRORS[r.error] || 422).json({ error: r.error });
    return res.json({ ok: true, replay: Boolean(r.replay), viewing: r.viewing ? { id: r.viewing.id, startsAt: iso(r.viewing.starts_at), place: r.viewing.place, status: r.viewing.status } : null, lead: leadView(r.lead) });
  });

  // The client links this broker has shared, newest first, with how many times each was opened.
  api.get("/links", async (req, res) => {
    const { broker } = req.session;
    const offset = Math.max(0, Math.min(parseInt(req.query.offset, 10) || 0, 5000));
    const { rows } = await pool.query(
      `SELECT s.created_at, s.channel, s.open_count, s.last_opened_at, s.recipient_phone, s.note, l.code, l.compound, ld.ref, ld.name
         FROM share_links s JOIN listings l ON l.id = s.listing_id
         LEFT JOIN leads ld ON ld.id = s.lead_id
        WHERE ${Vis.units("l")} AND s.agency_id = $1 AND s.broker_id = $2 AND s.revoked_at IS NULL
        ORDER BY s.created_at DESC LIMIT ${PAGE + 1} OFFSET ${offset}`,
      [broker.agency_id, broker.id]
    );
    return res.json({
      offset,
      hasMore: rows.length > PAGE,
      items: rows.slice(0, PAGE).map((r) => ({ createdAt: iso(r.created_at), unitCode: r.code, compound: r.compound, opens: r.open_count, lastOpenedAt: iso(r.last_opened_at), recipientPhone: r.recipient_phone, leadRef: r.ref ? Card.refLabel(r.ref) : null, leadName: r.name || null, note: r.note }))
    });
  });
}

module.exports = { register };
