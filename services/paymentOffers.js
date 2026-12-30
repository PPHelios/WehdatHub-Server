// services/paymentOffers.js — Payment offers ("عرض سداد"): made from checked numbers only (services/paymentOffersSource),
// frozen as client-safe facts, approved by a manager when they step outside the developer's rules, and sent to the client
// as a link. The website and api/paymentOffers.js call this one service. Never lead_offers (the client's price offers).
"use strict";

const crypto = require("crypto");
const Vis = require("../lib/visibility");
const Authz = require("../lib/authz");
const Links = require("../lib/links");
const Notifications = require("../lib/notifications");
const PlanGuard = require("../lib/planGuard");
const Share = require("../lib/shareLinks");
const { getConfig } = require("../config");
const { L } = require("../lib/copy");
const Phone = require("../domain/phone");
const Card = require("../domain/leadCard");
const Text = require("../domain/paymentOfferText");
const PublicUnit = require("../domain/publicUnit");
const { highlightsFor } = require("../domain/brochure");
const { unitTypes } = require("../domain/unitTypes");
const Source = require("./paymentOffersSource");
const { parseCommission, commissionLines } = require("../domain/offerCommission");
const Client = require("./paymentOffersClient");

const PAGE = 20;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const STATUSES = ["needs_approval", "ready", "declined", "revoked"];
const sha256 = (s) => crypto.createHash("sha256").update(String(s)).digest("hex");
const iso = (d) => (d ? new Date(d).toISOString() : null);
const day = (d) => (d instanceof Date ? d.toISOString().slice(0, 10) : String(d).slice(0, 10));

/** The link's token, worked from the offer id with the server's key: the same link can be shown again; only its hash is kept. */
function tokenOf(id) {
  const key = getConfig().leads.hashKey;
  if (!key) throw new Error("LEAD_HASH_KEY is not set");
  return crypto.createHmac("sha256", key).update(`payment-offer:${id}`).digest("base64url").slice(0, 32);
}

/** The photos' storage keys: the unit's own, then its layouts and the project's shared ones. */
async function photoKeys(db, agencyId, { listing, projectId }) {
  const own = listing
    ? (await db.query("SELECT url FROM listing_images WHERE listing_id = $1 AND agency_id = $2 AND (role IS NULL OR role NOT IN ('document', 'unrelated')) ORDER BY position LIMIT 15", [listing.id, agencyId])).rows
    : [];
  const shared = projectId
    ? (await db.query(
        `SELECT url FROM project_images WHERE project_id = $1 AND agency_id = $2 AND mime LIKE 'image/%'
           AND (role = 'shared' OR (role = 'layout' AND $3::uuid = ANY(listing_ids))) ORDER BY role, position LIMIT 15`,
        [projectId, agencyId, listing?.id || null]
      )).rows
    : [];
  return [...new Set([...own, ...shared].map((r) => r.url))].slice(0, 15);
}

/** The frozen, client-safe facts of an offer (the allowlist of domain/publicUnit; no notes, owner, ids or sources). */
async function snapshotOf(db, actor, s, q, lang) {
  const p = s.project;
  const project = p
    ? {
        name: (lang === "en" ? p.name_en || p.name : p.name) || null,
        developer: p.developer_label || p.developer_name || null,
        highlights: highlightsFor(p.highlights, lang).slice(0, 5)
      }
    : null;
  const l = s.listing;
  const unit = l ? PublicUnit.toPublicUnit(l, { lang }) : null;
  const dated = [l, ...(l?.delivery_fallback || []), p].find((x) => x?.delivery_year);
  const delivery = l?.is_ready ? L(lang, "استلام فوري", "Ready to move") : dated ? `${dated.delivery_quarter ? `Q${dated.delivery_quarter} ` : ""}${dated.delivery_year}` : null;
  const place = (l ? [l.compound, l.district, l.city] : [p.district, p.city]).filter((v, i, a) => v && a.indexOf(v) === i);
  return {
    title: unit ? unit.headline : project.name,
    code: l ? l.code : null,
    specs: unit ? unit.facts : [],
    features: unit ? unit.features : [],
    summary: unit ? unit.summary : null,
    area: l && Number(l.area_value) > 0 ? Number(l.area_value) : null,
    delivery,
    place: place.join(lang === "en" ? ", " : "، ") || null,
    photo_keys: await photoKeys(db, actor.agency_id, { listing: l, projectId: p?.id || null }),
    project,
    price: q.price,
    listed_price: l ? s.price : null,
    price_date: s.price_date,
    currency: s.currency,
    options: q.options,
    types: s.kind === "project" ? unitTypes(s.priced) : null
  };
}

/** The offers the actor may see: their own, those on leads they hold (a team lead also their team's); managers all. */
function scope(actor, args) {
  if (Authz.isManager(actor)) return "TRUE";
  args.push(actor.id);
  const me = `$${args.length}`;
  const team = Authz.isTeamLead(actor) ? ` OR a.team_lead_id = ${me}` : "";
  return `(o.broker_id = ${me} OR EXISTS (SELECT 1 FROM leads l LEFT JOIN brokers a ON a.id = l.assigned_broker_id AND a.agency_id = l.agency_id
    WHERE ${Vis.leads("l")} AND l.id = o.lead_id AND l.agency_id = o.agency_id AND (l.assigned_broker_id = ${me}${team})))`;
}

const from = () => `FROM payment_offers o
  LEFT JOIN brokers b ON b.id = o.broker_id AND b.agency_id = o.agency_id
  LEFT JOIN leads ld ON ld.id = o.lead_id AND ld.agency_id = o.agency_id AND ${Vis.leads("ld")}
  LEFT JOIN brokers la ON la.id = ld.assigned_broker_id AND la.agency_id = o.agency_id
  LEFT JOIN listings u ON u.id = o.listing_id AND u.agency_id = o.agency_id AND ${Vis.units("u")}`;
const COLS = "o.*, b.name AS by_name, ld.ref AS lead_ref, ld.name AS lead_name, ld.assigned_broker_id, la.team_lead_id AS assignee_team_lead_id, u.price_value AS unit_price, u.status AS unit_status, u.is_private AS unit_private, u.compound_state AS unit_compound_state";

// As resolveByToken: an older link is dead, so it is not sent again.
const LINK_DAYS = 180;

/** An offer as the website and the app read it. */
function view(r, actor, { now = new Date() } = {}) {
  const s = r.snapshot;
  const manager = Authz.isManager(actor);
  const mine = r.broker_id === actor.id;
  const holds = r.assigned_broker_id === actor.id || (Authz.isTeamLead(actor) && r.assignee_team_lead_id === actor.id);
  const linkDead = now - new Date(r.created_at) >= LINK_DAYS * 86400000;
  const current = Math.round(Number(r.unit_price)) || null;
  return {
    id: r.id,
    kind: r.kind,
    status: r.status,
    reasons: r.reasons || [],
    title: s.title,
    code: s.code,
    project_id: r.project_id,
    lead: r.lead_ref ? { ref: Card.refLabel(r.lead_ref), name: r.lead_name || null } : null,
    client_name: r.lead_id && !r.lead_ref ? null : r.client_name,
    lang: r.lang,
    price: s.price,
    currency: s.currency,
    price_date: s.price_date,
    options: s.options,
    commission: s.commission || null,
    commission_lines: commissionLines(s, r.lang),
    opens: r.open_count,
    pdfs: r.pdf_count,
    showings: r.showing_count,
    first_opened_at: iso(r.first_opened_at),
    last_opened_at: iso(r.last_opened_at),
    sent_at: iso(r.sent_at),
    created_at: iso(r.created_at),
    by: r.by_name || null,
    mine,
    can_decide: manager && r.status === "needs_approval",
    can_send: r.status === "ready" && !linkDead && (mine || manager || holds),
    price_changed: s.listed_price && current && current !== s.listed_price ? { now: current } : null,
    decline_note: r.decline_note || null,
    disclaimer: Text.disclaimer(actor.preferred_lang === "en" ? "en" : "ar")
  };
}

/** The row with its joins, only if the actor may see it. */
async function row(db, actor, id) {
  if (!UUID.test(String(id || "")) || Authz.isDataEntry(actor)) return null;
  const args = [actor.agency_id, id];
  const seen = scope(actor, args);
  const { rows } = await db.query(`SELECT ${COLS} ${from()} WHERE o.agency_id = $1 AND o.id = $2 AND ${seen}`, args);
  return rows[0] || null;
}

async function get(db, actor, id, { now = new Date() } = {}) {
  const r = await row(db, actor, id);
  return r ? { offer: view(r, actor, { now }) } : { error: "not_found" };
}

/** f: { lead (reference), unit (code), project (id), status, page (from 1) } → { items, waiting, total, page } */
/** The offers page; `brief` is one lead's latest offers in a single query (the lead page), with no waiting count. */
async function list(db, actor, f = {}, { now = new Date() } = {}) {
  if (Authz.isDataEntry(actor)) return { error: "forbidden" };
  const args = [actor.agency_id];
  const where = ["o.agency_id = $1", scope(actor, args)];
  const base = where.join(" AND ");
  const baseArgs = [...args];
  const add = (sql, v) => {
    args.push(v);
    where.push(sql.replace("?", `$${args.length}`));
  };
  if (f.lead) add("ld.ref = ?", Card.parseRef(String(f.lead)) || Number(f.lead) || 0);
  if (f.unit) add("upper(o.snapshot->>'code') = upper(?)", String(f.unit));
  if (f.project) {
    if (!UUID.test(String(f.project))) return { items: [], waiting: 0, total: 0, page: 1 };
    add("o.project_id = ?", f.project);
  }
  if (STATUSES.includes(f.status)) add("o.status = ?", f.status);
  const cond = where.join(" AND ");
  const page = Math.max(1, Math.min(parseInt(f.page, 10) || 1, 10000));
  if (f.brief) {
    const { rows } = await db.query(`SELECT ${COLS}, count(*) OVER()::int AS total_rows ${from()} WHERE ${cond} ORDER BY o.created_at DESC, o.id LIMIT 3`, args);
    return { items: rows.map((r) => view(r, actor, { now })), total: rows[0]?.total_rows || 0 };
  }
  const { rows: count } = await db.query(`SELECT count(*)::int AS n ${from()} WHERE ${cond}`, args);
  const { rows } = await db.query(`SELECT ${COLS} ${from()} WHERE ${cond} ORDER BY o.created_at DESC, o.id LIMIT ${PAGE} OFFSET ${(page - 1) * PAGE}`, args);
  const { rows: waiting } = await db.query(`SELECT count(*)::int AS n FROM payment_offers o WHERE ${base} AND o.status = 'needs_approval'`, baseArgs);
  return { items: rows.map((r) => view(r, actor, { now })), waiting: waiting[0].n, total: count[0].n, page };
}

async function alertManagers(pool, actor, id, what, leadId) {
  for (const m of await Notifications.managersOf(pool, actor.agency_id)) {
    if (m.id === actor.id) continue;
    const en = m.preferred_lang === "en";
    const who = actor.name || (en ? "A broker" : "بروكر");
    await Notifications.notifyBroker(pool, m, {
      kind: "manager_alert",
      dedupeKey: `payment_offer_ask:${id}:${m.id}`,
      title: en ? `📄 ${who}: a payment offer is waiting for approval (${what})` : `📄 ${who}: عرض سداد مستني الموافقة (${what})`,
      url: `/app/payment/offers/${id}`,
      leadId,
      push: { title: en ? "📄 Payment offer to approve" : "📄 عرض سداد مستني موافقتك", body: "" }
    }).catch((e) => console.warn("Payment offer alert failed:", e.message));
  }
}

/** Throws nothing for a read-only plan: { error: "plan_readonly" }, as share links refuse. */
async function planRefusal(pool, actor, opts) {
  try {
    await PlanGuard.assertCanCreate(pool, actor, opts);
    return null;
  } catch (e) {
    if (e.code === "PLAN_READONLY") return { error: "plan_readonly" };
    throw e;
  }
}

/**
 * Makes an offer. input: { unit|project, price?, options[1..3], lead?, to?, client_name?, lang }.
 * The numbers are worked again here. → { offer } or { error, field? }.
 */
async function create(pool, actor, input = {}, { now = new Date(), planState = null } = {}) {
  const s = await Source.load(pool, actor, input, { now });
  if (s.error) return s;
  const blocked = s.listing ? Share.unshareable(s.listing) : null;
  if (blocked) return { error: blocked };
  const q = Source.quoteFrom(s, input, { now });
  if (q.error) return q;
  const failed = q.results.find((r) => !r.ok);
  if (failed) return { error: "invalid", field: failed.error };
  let lead = null;
  if (input.lead) {
    lead = await Source.leadFor(pool, actor, input.lead);
    // Seeing a colleague's lead is not working it: an offer goes on its timeline.
    if (!lead || !(Authz.canEditLead(actor, lead) || Authz.canCollaborateLead(actor, lead))) return { error: "lead_not_found" };
  }
  let phone = lead?.phone_e164 || null;
  if (input.to) {
    phone = Phone.toE164(input.to);
    if (!phone) return { error: "invalid", field: "to" };
  }
  const refused = await planRefusal(pool, actor, { now, planState });
  if (refused) return refused;
  const lang = input.lang === "en" || input.lang === "ar" ? input.lang : lead?.lang === "en" ? "en" : "ar";
  const reasons = [...new Set(q.exceptions.flat())];
  const status = reasons.length && !Authz.isManager(actor) ? "needs_approval" : "ready";
  const snapshot = await snapshotOf(pool, actor, s, q, lang);
  const id = crypto.randomUUID();
  await pool.query(
    `INSERT INTO payment_offers (id, agency_id, broker_id, lead_id, kind, listing_id, project_id, lang, client_name, recipient_phone, snapshot, status, reasons, token_hash, created_at, updated_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11::jsonb, $12, $13, $14, $15, $15)`,
    [id, actor.agency_id, actor.id, lead?.id || null, s.kind, s.listing?.id || null, s.project?.id || null, lang,
      String(input.client_name || lead?.name || "").trim().slice(0, 80) || null, phone, JSON.stringify(snapshot), status, reasons, sha256(tokenOf(id)), now.toISOString()]
  );
  if (status === "needs_approval") await alertManagers(pool, actor, id, snapshot.code || snapshot.title, lead?.id || null);
  return get(pool, actor, id, { now });
}

async function tellMaker(pool, actor, r, approved) {
  if (!r.broker_id || r.broker_id === actor.id) return;
  const { rows } = await pool.query("SELECT id, agency_id, name, role, is_active, preferred_lang, phone_number, phone_normalized, notify_prefs FROM brokers WHERE id = $1 AND agency_id = $2", [r.broker_id, actor.agency_id]);
  const b = rows[0];
  if (!b?.is_active) return;
  const en = b.preferred_lang === "en";
  const what = r.snapshot.code || r.snapshot.title;
  await Notifications.notifyBroker(pool, b, {
    kind: "manager_alert",
    dedupeKey: `payment_offer_decision:${r.id}`,
    title: approved
      ? (en ? `✅ Payment offer approved (${what}). You can send it now.` : `✅ عرض السداد اتوافق عليه (${what}). تقدر تبعته دلوقتي.`)
      : (en ? `✖️ Payment offer declined (${what})` : `✖️ عرض السداد اترفض (${what})`),
    url: `/app/payment/offers/${r.id}`,
    leadId: r.lead_id,
    push: { title: approved ? (en ? "✅ Payment offer approved" : "✅ عرض السداد اتوافق عليه") : (en ? "✖️ Payment offer declined" : "✖️ عرض السداد اترفض"), body: "" }
  }).catch((e) => console.warn("Payment offer decision alert failed:", e.message));
}

async function decide(pool, actor, id, status, note, { now = new Date() } = {}) {
  if (!Authz.isManager(actor)) return { error: "forbidden" };
  const r = await row(pool, actor, id);
  if (!r) return { error: "not_found" };
  const { rowCount } = await pool.query(
    "UPDATE payment_offers SET status = $3, decided_by = $4, decided_at = $5, decline_note = $6, updated_at = $5 WHERE id = $1 AND agency_id = $2 AND status = 'needs_approval'",
    [r.id, actor.agency_id, status, actor.id, now.toISOString(), note]
  );
  if (!rowCount) return { error: "not_waiting" };
  await tellMaker(pool, actor, r, status === "ready");
  return get(pool, actor, r.id, { now });
}

const approve = (pool, actor, id, opts) => decide(pool, actor, id, "ready", null, opts);
const decline = (pool, actor, id, { note = "" } = {}, opts) => decide(pool, actor, id, "declined", String(note).trim().slice(0, 300) || null, opts);

/** Withdraws the offer: its link then says so. The maker or a manager. */
async function revoke(pool, actor, id, { now = new Date() } = {}) {
  const r = await row(pool, actor, id);
  if (!r) return { error: "not_found" };
  if (r.broker_id !== actor.id && !Authz.isManager(actor)) return { error: "forbidden" };
  await pool.query("UPDATE payment_offers SET status = 'revoked', updated_at = $3 WHERE id = $1 AND agency_id = $2", [r.id, actor.agency_id, now.toISOString()]);
  return get(pool, actor, r.id, { now });
}

/** Updates a non-revoked offer's display title and client name (maker or manager). */
async function update(pool, actor, id, { title, clientName, now = new Date() } = {}) {
  const r = await row(pool, actor, id);
  if (!r) return { error: "not_found" };
  if (r.status === "revoked") return { error: "revoked" };
  if (r.broker_id !== actor.id && !Authz.isManager(actor)) return { error: "forbidden" };
  const nextTitle = title !== undefined ? String(title || "").trim().slice(0, 120) : r.snapshot.title;
  if (!nextTitle) return { error: "invalid", field: "title" };
  const nextClient = clientName !== undefined ? (String(clientName || "").trim().slice(0, 80) || null) : r.client_name;
  const nextSnapshot = { ...r.snapshot, title: nextTitle };
  await pool.query(
    "UPDATE payment_offers SET snapshot = $3::jsonb, client_name = $4, updated_at = $5 WHERE id = $1 AND agency_id = $2",
    [r.id, actor.agency_id, JSON.stringify(nextSnapshot), nextClient, now.toISOString()]
  );
  return get(pool, actor, r.id, { now });
}

/**
 * The link and the WhatsApp message of a ready offer; the first send is recorded (sent_at, the lead's timeline).
 * commission: the broker's text ("2.5%" or money, in commission_currency); "" removes it, undefined keeps it.
 */
async function send(pool, actor, id, { commission, commission_currency: currency, now = new Date(), planState = null } = {}) {
  const r = await row(pool, actor, id);
  if (!r) return { error: "not_found" };
  const offer = view(r, actor, { now });
  if (r.status !== "ready") return { error: r.status };
  if (now - new Date(r.created_at) >= LINK_DAYS * 86400000) return { error: "link_expired" };
  if (!offer.can_send) return { error: "forbidden" };
  if (r.listing_id) {
    const blocked = Share.unshareable({ status: r.unit_status, is_private: r.unit_private, compound_state: r.unit_compound_state });
    if (blocked) return { error: blocked };
  }
  const refused = await planRefusal(pool, actor, { now, planState });
  if (refused) return refused;
  if (commission !== undefined) {
    const read = parseCommission(commission, currency || r.snapshot.currency || "EGP");
    if (read.error) return { error: "invalid", field: "commission" };
    r.snapshot = { ...r.snapshot, commission: read.commission };
    await pool.query("UPDATE payment_offers SET snapshot = $3::jsonb, updated_at = $4 WHERE id = $1 AND agency_id = $2", [r.id, actor.agency_id, JSON.stringify(r.snapshot), now.toISOString()]);
  }
  const { rows: agency } = await pool.query("SELECT slug FROM agencies WHERE id = $1", [actor.agency_id]);
  const url = Links.paymentOfferUrl(agency[0].slug, tokenOf(r.id));
  const message = [`${L(r.lang, "عرض سداد", "Payment offer")}: ${r.snapshot.title}`, ...commissionLines(r.snapshot, r.lang), url, Text.disclaimerShort(r.lang)].join("\n");
  const digits = String(r.recipient_phone || "").replace(/\D/g, "");
  const first = await pool.query("UPDATE payment_offers SET sent_at = $3, updated_at = $3 WHERE id = $1 AND agency_id = $2 AND sent_at IS NULL", [r.id, actor.agency_id, now.toISOString()]);
  if (first.rowCount && r.lead_id) {
    await pool.query("INSERT INTO lead_events (agency_id, lead_id, broker_id, kind, data, created_at) VALUES ($1, $2, $3, 'payment_offer', $4::jsonb, $5)",
      [actor.agency_id, r.lead_id, actor.id, JSON.stringify({ code: r.snapshot.code, offer_id: r.id }), now.toISOString()]);
  }
  return { url, message, wa_url: `https://wa.me/${digits}?text=${encodeURIComponent(message)}` };
}

/** The offer's PDF for the broker: { filename, pdf } or { error }. */
async function pdf(pool, actor, id) {
  const r = await row(pool, actor, id);
  if (!r) return { error: "not_found" };
  if (r.status !== "ready") return { error: r.status };
  return Client.renderPdf(pool, r);
}

module.exports = {
  source: Source.source,
  quote: Source.quote,
  fillResale: Source.fillResale,
  create,
  list,
  get,
  approve,
  decline,
  update,
  revoke,
  send,
  pdf,
  tokenOf,
  resolveByToken: Client.resolveByToken,
  recordOpen: Client.recordOpen,
  recordPdf: Client.recordPdf,
  recordShowing: Client.recordShowing,
  renderPdf: Client.renderPdf,
  leadOf: Client.leadOf,
  fit: require("./paymentFit").fit
};
