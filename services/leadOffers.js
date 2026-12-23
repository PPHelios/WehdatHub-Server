// services/leadOffers.js — Offers on a lead: what the client or the owner offered, the deposit and how long it stands. Only the
// amount is needed. A new offer on the same unit leaves the open one as "countered", so the list reads as the negotiation. The
// lead's stage is never moved here: suggestStage names the next one and a person presses it. The holder is reminded the day
// before an open offer ends.
"use strict";

const Leads = require("./leads");
const Notifications = require("../lib/notifications");
const Store = require("../lib/listingStore");
const Vis = require("../lib/visibility");
const Card = require("../domain/leadCard");
const Describe = require("../domain/describe");
const Stages = require("../domain/leadStages");
const { parseMoney } = require("../lib/text");
const { withTransaction } = require("../lib/db");
const { L } = require("../lib/copy");

const BY = ["client", "owner"];
const MAX_AMOUNT = 1e12;
const SHOWN = 20;
const BATCH = 200;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const blank = (v) => v === undefined || v === null || String(v).trim() === "";
const rowDay = (d) => (d ? (d instanceof Date ? d.toISOString().slice(0, 10) : String(d).slice(0, 10)) : null);
const COLS = "o.id, o.unit_code, o.offered_by, o.amount, o.deposit, o.currency, to_char(o.valid_until, 'YYYY-MM-DD') AS valid_until, o.status, o.created_at, b.name AS broker_name";

/** One row as both clients read it. An open offer past its last day reads "expired". */
function view(r, lang, today) {
  const until = rowDay(r.valid_until);
  return {
    id: r.id, unit: r.unit_code || null, by: r.offered_by, amount: Number(r.amount), amountText: Describe.money(r.amount, lang, r.currency),
    depositText: r.deposit ? Describe.money(r.deposit, lang, r.currency) : null, validUntil: until,
    status: r.status === "open" && until && until < today ? "expired" : r.status, at: new Date(r.created_at).toISOString(), addedBy: r.broker_name || null
  };
}

/** The stage worth moving to, or null: a reservation after an accepted offer, a negotiation while one is open. */
function suggestStage(stage, offers) {
  if (Stages.isClosed(stage) || stage === "reservation") return null;
  if (offers.some((o) => o.status === "accepted")) return "reservation";
  return stage !== "negotiation" && offers.some((o) => o.status === "open") ? "negotiation" : null;
}

/** The newest offers of a lead the caller already loaded for this person. → { items, suggestStage } */
async function list(db, broker, lead, { now = new Date() } = {}) {
  const { rows } = await db.query(
    `SELECT ${COLS} FROM lead_offers o LEFT JOIN brokers b ON b.id = o.broker_id WHERE o.agency_id = $1 AND o.lead_id = $2 ORDER BY o.created_at DESC, o.id LIMIT ${SHOWN}`,
    [broker.agency_id, lead.id]
  );
  const items = rows.map((r) => view(r, broker.preferred_lang === "en" ? "en" : "ar", Stages.cairoDay(now)));
  return { items, suggestStage: suggestStage(lead.stage, items) };
}

/** What a person typed → the row's fields, or { error }. */
function read(input, { rent, now }) {
  const money = (v) => (blank(v) ? null : parseMoney(v, { listingType: rent ? "rent" : "sale" })?.value || NaN);
  const amount = money(input.amount);
  const deposit = money(input.deposit);
  if (!(amount > 0 && amount <= MAX_AMOUNT)) return { error: "offer_amount" };
  if (deposit !== null && !(deposit > 0 && deposit <= amount)) return { error: "offer_deposit" };
  const until = blank(input.validUntil) ? null : String(input.validUntil).trim();
  if (until && !Stages.cairoMidnight(until)) return { error: "offer_date" };
  if (until && until < Stages.cairoDay(now)) return { error: "offer_date_past" };
  return { amount, deposit, until, by: BY.includes(input.by) ? input.by : "client" };
}

/** @param {Object} input - { amount, by, unit, validUntil, deposit } as typed. → { ok, lead, eventId } | { error } */
async function add(pool, broker, key, input, { now = new Date(), requestId = null, version = null } = {}) {
  let unit = null;
  if (!blank(input.unit)) {
    unit = await Store.findByCode(pool, broker.agency_id, String(input.unit));
    if (!unit) return { error: "unit_not_found" };
  }
  const lead = await Leads.getLead(pool, broker, key);
  if (!lead) return { error: "not_found" };
  const o = read(input, { rent: unit ? unit.listing_type === "rent" : lead.kind === "tenant", now });
  if (o.error) return o;
  const currency = unit ? Describe.currencyOf(unit) : "EGP";
  return withTransaction(pool, async (client) => {
    const r = await Leads.noteOffer(pool, broker, lead.id, { action: "added", by: o.by, amount: o.amount, currency, code: unit?.code || null }, { client, now, requestId, version });
    if (!r.ok || r.replay) return r;
    await client.query(
      "UPDATE lead_offers SET status = 'countered', updated_at = $4 WHERE agency_id = $1 AND lead_id = $2 AND listing_id IS NOT DISTINCT FROM $3 AND status = 'open'",
      [broker.agency_id, lead.id, unit?.id || null, now.toISOString()]
    );
    await client.query(
      `INSERT INTO lead_offers (agency_id, lead_id, listing_id, unit_code, broker_id, offered_by, amount, deposit, currency, valid_until, created_at, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $11)`,
      [broker.agency_id, lead.id, unit?.id || null, unit?.code || null, broker.id, o.by, o.amount, o.deposit, currency, o.until, now.toISOString()]
    );
    return r;
  });
}

/** An open offer's answer: accepted or declined. */
async function answer(pool, broker, key, id, status, { now = new Date() } = {}) {
  if (!["accepted", "declined"].includes(status)) return { error: "invalid_update" };
  if (!UUID.test(String(id))) return { error: "not_found" };
  const lead = await Leads.getLead(pool, broker, key);
  if (!lead) return { error: "not_found" };
  return withTransaction(pool, async (client) => {
    const { rows } = await client.query("SELECT * FROM lead_offers WHERE id = $1 AND agency_id = $2 AND lead_id = $3", [id, broker.agency_id, lead.id]);
    const o = rows[0];
    if (!o) return { error: "not_found" };
    if (o.status === status) return { unchanged: true, lead };
    if (o.status !== "open") return { error: "offer_closed" };
    const r = await Leads.noteOffer(pool, broker, lead.id, { action: status, by: o.offered_by, amount: Number(o.amount), currency: o.currency, code: o.unit_code }, { client, now });
    if (!r.ok) return r;
    // The lead is locked now: an answer given meanwhile stands.
    const done = await client.query("UPDATE lead_offers SET status = $2, updated_at = $3 WHERE id = $1 AND status = 'open'", [id, status, now.toISOString()]);
    if (!done.rowCount) throw Object.assign(new Error("offer_closed"), { offerClosed: true });
    return r;
  }).catch((err) => {
    if (err.offerClosed) return { error: "offer_closed" };
    throw err;
  });
}

/** Tells the lead's holder (the owner for a private lead, the managers when nobody holds it), once, that an open offer ends today or tomorrow. */
async function remindEnding(pool, { now = new Date() } = {}) {
  const today = Stages.cairoDay(now);
  const { reminderRecipients } = require("./followUpReminders");
  return Notifications.withOutbox(pool, now, async (client, tell) => {
    const { rows } = await client.query(
      `SELECT o.id, o.amount, o.currency, o.unit_code, to_char(o.valid_until, 'YYYY-MM-DD') AS valid_until, l.id AS lead_id, l.ref, l.name, l.phones, l.stage, l.agency_id, l.assigned_broker_id, l.is_private
         FROM lead_offers o JOIN leads l ON l.id = o.lead_id AND l.agency_id = o.agency_id
        WHERE ${Vis.allLeads()} AND o.status = 'open' AND o.reminded_at IS NULL AND o.valid_until BETWEEN $1::date AND $1::date + 1
        ORDER BY o.valid_until, o.id LIMIT ${BATCH} FOR UPDATE OF o SKIP LOCKED`,
      [today]
    );
    const [owners, managers] = [new Map(), new Map()];
    let reminded = 0;
    for (const r of rows) {
      const kept = await Notifications.isolated(client, async () => {
        await client.query("UPDATE lead_offers SET reminded_at = $2 WHERE id = $1", [r.id, now.toISOString()]);
        if (Stages.isClosed(r.stage)) return;
        const ids = await reminderRecipients(client, owners, managers, r);
        const people = await client.query("SELECT * FROM brokers WHERE id = ANY($1::uuid[]) AND agency_id = $2 AND is_active", [ids, r.agency_id]);
        for (const b of people.rows) {
          const lang = b.preferred_lang === "en" ? "en" : "ar";
          const ends = r.valid_until === today ? L(lang, "النهارده", "today") : L(lang, "بكرة", "tomorrow");
          await tell(b, {
            kind: "follow_up", dedupeKey: `offer:${r.id}`, leadId: r.lead_id, url: `/app/leads/${Card.refLabel(r.ref)}#offers`,
            title: L(lang, `🤝 العرض بيخلص ${ends}: ${Card.displayName(r, lang)}`, `🤝 Offer ends ${ends}: ${Card.displayName(r, lang)}`),
            body: [Describe.money(r.amount, lang, r.currency), r.unit_code, Card.refLabel(r.ref)].filter(Boolean).join(" · ")
          });
        }
      });
      if (kept) reminded += 1;
    }
    return { reminded };
  });
}

const reminderJob = () => ({ name: "offer_reminders", everyMs: 15 * 60 * 1000, run: async ({ pool, now }) => ({ counts: await remindEnding(pool, { now }) }) });

module.exports = { list, add, answer, suggestStage, remindEnding, reminderJob, BY };
