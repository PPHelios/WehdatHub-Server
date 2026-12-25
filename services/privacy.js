// services/privacy.js — The PDPL duties for leads (Law 151/2020; Release 3 step 11, Q8 and Q9). Agency owners export a
// client's data (a zip with a .json and a readable .txt, nothing about other people) and erase a client (typing the
// last 4 digits; a hard delete that keeps only a keyed hash of each phone, so a later re-capture says "this client
// asked to be deleted"; deals stay without the client's name and phone). A daily job erases leads with no activity for
// 18 months (managers are warned 30 days before) and clears stored WhatsApp payloads after 7 days.
"use strict";

const JSZip = require("jszip");
const Leads = require("./leads");
const Authz = require("../lib/authz");
const Notifications = require("../lib/notifications");
const Card = require("../domain/leadCard");
const Stages = require("../domain/leadStages");
const SearchLink = require("../domain/searchLink");
const { withTransaction } = require("../lib/db");
const ErrorReports = require("../lib/errorReports");
const Vis = require("../lib/visibility");

const RETENTION_MONTHS = 18;
const WARN_DAYS = 30;
const PAYLOAD_DAYS = 7;
const BATCH = 500;
const DAY_MS = 24 * 3600 * 1000;

const monthsAgo = (now, n) => {
  const d = new Date(now);
  d.setUTCMonth(d.getUTCMonth() - n);
  return d;
};
const iso = (d) => (d ? new Date(d).toISOString() : null);

// Event fields that describe the client's own history (an allow-list: no broker names or ids, no undo snapshots).
const EVENT_FIELDS = ["text", "lost_reason", "at", "kind", "code", "unit_code", "price", "source"];

function eventData(ev) {
  const d = ev.data || {};
  const out = Object.fromEntries(EVENT_FIELDS.filter((k) => d[k] !== undefined && d[k] !== null).map((k) => [k, d[k]]));
  if (ev.kind === "stage" && d.to) out.stage = d.to;
  if (ev.kind === "deal" && d.ref) out.deal = `D-${String(d.ref).padStart(4, "0")}`;
  return out;
}

/**
 * Everything the agency holds about one client. Agency owners only.
 * @returns {Promise<{ filename, zip: Buffer, data } | { error: "forbidden"|"not_found" }>}
 */
async function exportLead(pool, actor, key, { now = new Date() } = {}) {
  if (!Authz.isAgencyOwner(actor)) return { error: "forbidden" };
  const lead = await Leads.getLead(pool, actor, key);
  if (!lead) return { error: "not_found" };
  const events = await pool.query("SELECT kind, data, created_at, undone_at FROM lead_events WHERE lead_id = $1 AND agency_id = $2 ORDER BY id", [lead.id, actor.agency_id]);
  const requests = await pool.query("SELECT filters, created_at FROM saved_searches WHERE lead_id = $1 AND agency_id = $2 ORDER BY created_at", [lead.id, actor.agency_id]);
  const sent = await pool.query(
    `SELECT l.code, s.created_at, s.open_count FROM share_links s JOIN listings l ON l.id = s.listing_id
      WHERE ${Vis.allUnits()} AND s.lead_id = $1 AND s.agency_id = $2 ORDER BY s.created_at`,
    [lead.id, actor.agency_id]
  );
  const deals = await pool.query("SELECT ref, unit_code, deal_type, price, status, closed_at FROM deals WHERE lead_id = $1 AND agency_id = $2 ORDER BY ref", [lead.id, actor.agency_id]);
  const offers = await pool.query("SELECT unit_code, offered_by, amount, currency, status, created_at FROM lead_offers WHERE lead_id = $1 AND agency_id = $2 ORDER BY created_at", [lead.id, actor.agency_id]);
  const plans = await pool.query("SELECT snapshot->>'title' AS title, status, client_name, recipient_phone, sent_at, open_count, created_at FROM payment_offers WHERE lead_id = $1 AND agency_id = $2 ORDER BY created_at", [lead.id, actor.agency_id]);
  const agency = (await pool.query("SELECT name FROM agencies WHERE id = $1", [actor.agency_id])).rows[0];
  const data = {
    exported_at: iso(now),
    controller: agency?.name || null,
    client: {
      reference: Card.refLabel(lead.ref),
      name: lead.name,
      phones: lead.phones,
      kind: lead.kind,
      source: lead.source,
      lawful_basis: lead.lawful_basis,
      consent_at: iso(lead.consent_at),
      consent_note: lead.consent_note,
      stage: lead.stage,
      lost_reason: lead.lost_reason,
      notes: lead.notes,
      next_follow_up_at: lead.follow_up_status === "open" ? iso(lead.next_follow_up_at) : null,
      last_contact_at: iso(lead.last_contact_at),
      created_at: iso(lead.created_at)
    },
    requests: requests.rows.map((r) => ({ what: Card.requestSummary(SearchLink.sanitizeFilters(r.filters) || {}, "en"), created_at: iso(r.created_at) })),
    units_sent: sent.rows.map((r) => ({ unit: r.code, sent_at: iso(r.created_at), opens: Number(r.open_count || 0) })),
    deals: deals.rows.map((d) => ({ reference: `D-${String(d.ref).padStart(4, "0")}`, unit: d.unit_code, type: d.deal_type, price: Number(d.price), status: d.status, closed_at: iso(d.closed_at) })),
    offers: offers.rows.map((o) => ({ unit: o.unit_code, by: o.offered_by, amount: Number(o.amount), currency: o.currency, status: o.status, at: iso(o.created_at) })),
    payment_offers: plans.rows.map((o) => ({ title: o.title, client_name: o.client_name, phone: o.recipient_phone, status: o.status, at: iso(o.created_at), sent_at: iso(o.sent_at), opens: Number(o.open_count || 0) })),
    history: events.rows.filter((e) => !e.undone_at && e.kind !== "undo").map((e) => ({ at: iso(e.created_at), what: e.kind, ...eventData(e) }))
  };
  const txt = [
    `Data held about ${data.client.name || "(no name)"} (${data.client.reference}) by ${data.controller || "the agency"}`,
    `Exported ${data.exported_at}`,
    "",
    `Phones: ${data.client.phones.join(", ")}`,
    `Type: ${Stages.kindLabel(data.client.kind, "en")} · Source: ${data.client.source || "-"} · Stage: ${Stages.stageLabel(data.client.stage, "en")}`,
    `Lawful basis: ${Stages.basisLabel(data.client.lawful_basis, "en")}${data.client.consent_at ? ` (consent ${data.client.consent_at})` : ""}`,
    data.client.notes ? `Notes: ${data.client.notes}` : null,
    "",
    "Requests:",
    ...(data.requests.length ? data.requests.map((r) => `- ${r.what} (${r.created_at})`) : ["- none"]),
    "",
    "Units sent:",
    ...(data.units_sent.length ? data.units_sent.map((u) => `- ${u.unit} on ${u.sent_at}, opened ${u.opens} time(s)`) : ["- none"]),
    "",
    "Offers:",
    ...(data.offers.length ? data.offers.map((o) => `- ${o.unit || ""} ${o.amount} ${o.currency} by the ${o.by}, ${o.status}, ${o.at}`) : ["- none"]),
    "",
    "Payment offers:",
    ...(data.payment_offers.length ? data.payment_offers.map((o) => `- ${o.title || ""} ${o.status}, made ${o.at}${o.sent_at ? `, sent ${o.sent_at}` : ""}, opened ${o.opens} time(s)`) : ["- none"]),
    "",
    "Deals:",
    ...(data.deals.length ? data.deals.map((d) => `- ${d.reference} ${d.unit || ""} ${d.type} ${d.price} EGP, ${d.status}, ${d.closed_at}`) : ["- none"]),
    "",
    "History:",
    ...data.history.map((h) => `- ${h.at} ${h.what}${h.text ? `: ${h.text}` : ""}`)
  ]
    .filter((x) => x !== null)
    .join("\n");
  const zip = new JSZip();
  const base = `client-${Card.refLabel(lead.ref)}`;
  zip.file(`${base}.json`, JSON.stringify(data, null, 2));
  zip.file(`${base}.txt`, txt);
  const buffer = await zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE" });
  await pool.query("INSERT INTO lead_events (agency_id, lead_id, broker_id, kind, data, created_at) VALUES ($1, $2, $3, 'exported', '{}', $4)", [
    actor.agency_id,
    lead.id,
    actor.id,
    now.toISOString()
  ]);
  return { filename: `${base}.zip`, zip: buffer, data };
}

/** Inside a transaction: the hard delete of one lead (hashes kept, deals stripped, its notifications and sessions gone). */
async function eraseInTx(client, agencyId, lead, { byBrokerId = null, now = new Date() } = {}) {
  for (const p of lead.phones || [lead.phone_e164]) {
    await client.query(
      "INSERT INTO lead_erasures (agency_id, phone_hash, erased_at, erased_by_broker_id) VALUES ($1, $2, $3, $4) ON CONFLICT (agency_id, phone_hash) DO UPDATE SET erased_at = EXCLUDED.erased_at",
      [agencyId, Leads.phoneHash(p), now.toISOString(), byBrokerId]
    );
  }
  await client.query("UPDATE deals SET client_name = NULL, client_phone = NULL, lead_id = NULL, updated_at = $3 WHERE agency_id = $1 AND lead_id = $2", [agencyId, lead.id, now.toISOString()]);
  // Unit links sent to this client: the unit link stays (it holds no client data), but who it went to and every open of it go.
  await client.query("DELETE FROM share_link_opens WHERE token_hash IN (SELECT token_hash FROM share_links WHERE agency_id = $1 AND lead_id = $2)", [agencyId, lead.id]);
  await client.query("UPDATE share_links SET lead_id = NULL, recipient_phone = NULL WHERE agency_id = $1 AND lead_id = $2", [agencyId, lead.id]);
  // A shortlist sent to this client: the link stays, the client's answers and the tie to them go.
  await client.query("DELETE FROM shortlist_answers WHERE token_hash IN (SELECT token_hash FROM compare_links WHERE agency_id = $1 AND lead_id = $2)", [agencyId, lead.id]);
  await client.query("UPDATE compare_links SET lead_id = NULL WHERE agency_id = $1 AND lead_id = $2", [agencyId, lead.id]);
  // Payment offers made for this client: the offer and its link stay, the client's name, number and tie go.
  await client.query("UPDATE payment_offers SET lead_id = NULL, client_name = NULL, recipient_phone = NULL, last_visitor = NULL WHERE agency_id = $1 AND lead_id = $2", [agencyId, lead.id]);
  // Notifications about the client: their own rows go; grouped ones that carry the client's reference lose their text.
  await client.query("DELETE FROM notifications WHERE agency_id = $1 AND lead_id = $2", [agencyId, lead.id]);
  const label = Card.refLabel(lead.ref);
  // Matched by the client's reference as a whole token (L-12 must not hit L-123), never by name: a common first name would blank other clients' rows.
  await client.query("UPDATE notifications SET title = '🔒', body = '' WHERE agency_id = $1 AND (title ~ $2 OR body ~ $2)", [agencyId, `(^|[^0-9A-Za-z-])${label}([^0-9]|$)`]);
  await client.query("DELETE FROM broker_sessions WHERE strpos(session_data::text, $1) > 0", [lead.id]);
  const phones = (lead.phones && lead.phones.length ? lead.phones : [lead.phone_e164]).filter(Boolean);
  // Portal enquiries and lease tenants keep a copy of the client's name/phone; the FK only unlinks them, so blank them here (this agency only).
  await client.query("UPDATE portal_enquiries SET client_name = NULL, phone_e164 = NULL, updated_at = $3 WHERE agency_id = $1 AND (lead_id = $2 OR phone_e164 = ANY($4::text[]))", [agencyId, lead.id, now.toISOString(), phones]);
  // Lease notes are free text about the client, and earlier terms keep a copy of the name and number: both go.
  const erased = "data->>'tenant_lead_id' = $2 OR data->>'tenant_phone' = ANY($3::text[])";
  // A term runs from the replacement before it to its own replacement: only that tenant's notes go.
  await client.query(`DELETE FROM lease_notes n WHERE n.agency_id = $1 AND EXISTS (SELECT 1 FROM (
      SELECT listing_id, data, created_at AS until, lag(created_at) OVER (PARTITION BY listing_id ORDER BY id) AS since FROM lease_history WHERE agency_id = $1
      UNION ALL
      SELECT z.listing_id, jsonb_build_object('tenant_lead_id', z.tenant_lead_id, 'tenant_phone', z.tenant_phone), NULL::timestamptz,
             (SELECT max(h.created_at) FROM lease_history h WHERE h.agency_id = z.agency_id AND h.listing_id = z.listing_id) FROM leases z WHERE z.agency_id = $1
    ) t WHERE t.listing_id = n.listing_id AND (${erased}) AND (t.since IS NULL OR n.created_at > t.since) AND (t.until IS NULL OR n.created_at <= t.until))`, [agencyId, lead.id, phones]);
  await client.query(`DELETE FROM lease_history WHERE agency_id = $1 AND (${erased})`, [agencyId, lead.id, phones]);
  await client.query("UPDATE leases SET tenant_name = NULL, tenant_phone = NULL, updated_at = $4 WHERE agency_id = $1 AND (tenant_lead_id::text = $2 OR tenant_phone = ANY($3::text[]))", [agencyId, lead.id, phones, now.toISOString()]);
  await client.query("DELETE FROM cold_call_rows WHERE agency_id = $1 AND converted_lead_id = $2", [agencyId, lead.id]);
  if (phones.length) {
    await client.query(
      "DELETE FROM cold_call_rows WHERE agency_id = $1 AND (phone_e164 = ANY($2::text[]) OR phone2_e164 = ANY($2::text[]))",
      [agencyId, phones]
    );
    // Erased numbers stay blocked from imports by lead_erasures, so the plain-text entry can go.
    await client.query("DELETE FROM cold_call_do_not_contact WHERE agency_id = $1 AND phone_e164 = ANY($2::text[])", [agencyId, phones]);
  }
  await client.query("DELETE FROM leads WHERE " + Vis.allLeads() + " AND id = $1 AND agency_id = $2", [lead.id, agencyId]);
}

/**
 * Erases a client. Managers only, after typing the last 4 digits of the client's phone.
 * @returns {Promise<{ ok, ref } | { error: "forbidden"|"not_found"|"confirm" }>}
 */
async function eraseLead(pool, actor, key, { confirm = "", now = new Date() } = {}) {
  if (!Authz.canManageLeads(actor)) return { error: "forbidden" };
  return withTransaction(pool, async (client) => {
    const lead = await Leads.getLead(client, actor, key);
    if (!lead) return { error: "not_found" };
    const digits = String(confirm || "").replace(/[٠-٩]/g, (d) => "٠١٢٣٤٥٦٧٨٩".indexOf(d)).replace(/\D/g, "");
    if (digits.length !== 4 || !String(lead.phone_e164).endsWith(digits)) return { error: "confirm" };
    await client.query("SELECT 1 FROM leads WHERE " + Vis.allLeads() + " AND id = $1 FOR UPDATE", [lead.id]);
    await eraseInTx(client, actor.agency_id, lead, { byBrokerId: actor.id, now });
    return { ok: true, ref: lead.ref };
  });
}

/**
 * Q8: leads with no activity for 18 months are erased (in batches); managers get one warning a day listing how many
 * go within 30 days. A tenant is kept until their lease ends (or is dismissed).
 */
async function retentionSweep(pool, { now = new Date(), batch = BATCH } = {}) {
  const cutoff = monthsAgo(now, RETENTION_MONTHS);
  const today = Stages.cairoDay(now);
  const noLease = (p) => `NOT EXISTS (SELECT 1 FROM leases z WHERE z.agency_id = leads.agency_id AND z.done_kind IS DISTINCT FROM 'dismissed'
      AND (z.start_date + z.months * interval '1 month')::date >= $${p}::date
      AND (z.tenant_lead_id = leads.id OR z.tenant_phone = leads.phone_e164 OR z.tenant_phone = ANY(leads.phones)))`;
  const { rows } = await pool.query("SELECT * FROM leads WHERE " + Vis.allLeads() + ` AND last_activity_at < $1 AND ${noLease(3)} ORDER BY last_activity_at LIMIT $2`, [cutoff.toISOString(), batch, today]);
  let erased = 0;
  for (const lead of rows) {
    await withTransaction(pool, async (client) => {
      const locked = await client.query("SELECT 1 FROM leads WHERE " + Vis.allLeads() + ` AND id = $1 AND last_activity_at < $2 AND ${noLease(3)} FOR UPDATE SKIP LOCKED`, [lead.id, cutoff.toISOString(), today]);
      if (!locked.rows.length) return;
      await eraseInTx(client, lead.agency_id, lead, { now });
      erased++;
    });
  }
  const soon = await pool.query(
    "SELECT agency_id, count(*)::int AS n FROM leads WHERE " + Vis.allLeads() + ` AND last_activity_at < $1 AND last_activity_at >= $2 AND ${noLease(3)} GROUP BY agency_id`,
    [new Date(cutoff.getTime() + WARN_DAYS * DAY_MS).toISOString(), cutoff.toISOString(), today]
  );
  const day = Stages.toCairoLocal(now).slice(0, 10);
  let warned = 0;
  for (const { agency_id: agencyId, n } of soon.rows) {
    for (const m of await Notifications.managersOf(pool, agencyId)) {
      const en = m.preferred_lang === "en";
      const r = await Notifications.notifyBroker(pool, m, {
        kind: "manager_alert",
        dedupeKey: `retention:${day}`,
        title: en ? `🔒 ${n} clients will be erased within 30 days (no activity for 18 months)` : `🔒 ${n} ليد هيتمسحوا خلال 30 يوم (مفيش نشاط من 18 شهر)`,
        body: en ? "Any activity (a call, a note, a follow-up) keeps a client." : "أي نشاط (مكالمة، ملاحظة، متابعة) بيحافظ على الليد.",
        url: "/app/leads?tab=all",
        now
      });
      if (!r.duplicate) warned++;
    }
  }
  return { erased, warned, more: rows.length === batch };
}

/** P2: clear inbound payloads past retention, including rows whose recovery window expired. */
async function purgeInboundPayloads(pool, { now = new Date(), batch = 5000 } = {}) {
  const { rowCount } = await pool.query(
    `UPDATE inbound_messages SET payload = '{"purged":true}'::jsonb
      WHERE msg_id IN (SELECT msg_id FROM inbound_messages
                        WHERE received_at < $1 AND payload IS DISTINCT FROM '{"purged":true}'::jsonb
                        LIMIT $2)`,
    [new Date(now.getTime() - PAYLOAD_DAYS * DAY_MS).toISOString(), batch]
  );
  return { purged: rowCount };
}

const NOTIFICATION_READ_DAYS = 90;
const NOTIFICATION_DAYS = 180;
const INBOUND_ROW_DAYS = 180;

/** Old notifications (read after 90 days, any after 180) and emptied inbound rows (180 days) go, in batches. A
 * notification still waiting to be sent is never removed. */
async function purgeOldRows(pool, { now = new Date(), batch = 5000 } = {}) {
  const ago = (days) => new Date(now.getTime() - days * DAY_MS).toISOString();
  const notes = await pool.query(
    `DELETE FROM notifications WHERE id IN (SELECT id FROM notifications
       WHERE status NOT IN ('pending', 'held', 'queued') AND (created_at < $1 OR (read_at IS NOT NULL AND created_at < $2)) LIMIT $3)`,
    [ago(NOTIFICATION_DAYS), ago(NOTIFICATION_READ_DAYS), batch]
  );
  const inbound = await pool.query(
    `DELETE FROM inbound_messages WHERE msg_id IN (SELECT msg_id FROM inbound_messages
       WHERE received_at < $1 AND payload = '{"purged":true}'::jsonb LIMIT $2)`,
    [ago(INBOUND_ROW_DAYS), batch]
  );
  return { notifications_purged: notes.rowCount, inbound_rows_purged: inbound.rowCount };
}

/** The scheduler job entry (lib/jobs.js): every 6 hours, so a sleeping free instance still runs it daily. */
const privacyJob = () => ({
  name: "privacy",
  everyMs: 6 * 3600 * 1000,
  run: async ({ pool, now }) => ({
    counts: {
      ...(await retentionSweep(pool, { now })),
      ...(await purgeInboundPayloads(pool, { now })),
      ...(await purgeOldRows(pool, { now })),
      ...(await ErrorReports.purgeOld(pool, { now })),
      ...(await require("../lib/saveKeys").purgeOld(pool, { now })),
      ...(await require("./reviewList").purgeOld(pool, { now })),
      ...(await require("./waIntake").purgeOld(pool, { now })),
      ...(await require("../lib/unitUploads").purgeOld(pool, { now })),
      ...(await require("../lib/logRollup").rollUp(pool, { now })),
      telegram_purged: await require("../lib/tgLink").purgeCallbacks(pool),
      trial_signups_purged: await require("./trialSignup").purge(pool)
    }
  })
});

module.exports = { RETENTION_MONTHS, exportLead, eraseLead, eraseInTx, retentionSweep, purgeInboundPayloads, purgeOldRows, privacyJob };
