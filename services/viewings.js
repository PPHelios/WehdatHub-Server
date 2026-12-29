// services/viewings.js — Viewing scheduler (phase 2 step 6). The broker sets a viewing on a lead (date, time, unit,
// place): it becomes the lead's open viewing follow-up (reminders as usual) and a viewing with a private link. The
// broker sends that link to the client in one tap (wa.me from their own WhatsApp: nothing goes out from our number);
// on the page the client confirms or asks for another time, the broker is alerted, and both can add it to a calendar
// (.ics or Google Calendar). The page shows the agency, the broker, the time, the place and the unit, never the
// client's own data.
"use strict";
const Stages = require("../domain/leadStages");

const crypto = require("crypto");
const Leads = require("./leads");
const Authz = require("../lib/authz");
const Links = require("../lib/links");
const Phone = require("../domain/phone");
const Describe = require("../domain/describe");
const { notifyBroker, REMINDER_MINUTES } = require("../lib/notifications");
const Vis = require("../lib/visibility");
const { withTransaction } = require("../lib/db");

const HOUR = 3600 * 1000;
const DURATION_MS = HOUR;
const OPEN = ["proposed", "confirmed", "reschedule"];
const { L } = require("../lib/copy");
const tokenHash = (token) => crypto.createHash("sha256").update(String(token)).digest("hex");
const clean = (s, n) => String(s || "").replace(/\s+/g, " ").trim().slice(0, n) || null;

/** "الأحد 2 نوفمبر، 3:00 م" / "Sun, 2 Nov, 3:00 PM" in Cairo time. */
function whenLabel(at, lang = "ar") {
  return new Intl.DateTimeFormat(lang === "en" ? "en-GB" : "ar-EG-u-nu-latn", { timeZone: "Africa/Cairo", weekday: "long", day: "numeric", month: "long", hour: "numeric", minute: "2-digit", hour12: true }).format(new Date(at));
}

/** The unit as a client may see it: type · compound · area (and its display code). */
function unitLabel(listing, lang = "ar") {
  if (!listing) return null;
  const type = Describe.TYPE_LABELS[listing.property_type]?.[lang === "en" ? 1 : 0];
  return [type, listing.compound || listing.district, Describe.areaLabel(listing, lang), listing.code].filter(Boolean).join(" · ");
}

/** The latest viewing of a lead (any status), or null. */
async function latestFor(db, agencyId, leadId) {
  const { rows } = await db.query(
    `SELECT v.*, l.code, l.property_type, l.compound, l.district, l.area_value FROM viewings v LEFT JOIN listings l ON l.id = v.listing_id
      WHERE ${Vis.units("l")} AND v.agency_id = $1 AND v.lead_id = $2 ORDER BY v.created_at DESC LIMIT 1`,
    [agencyId, leadId]
  );
  return rows[0] || null;
}

function clientMessage({ lead, actor, listing, at, place, url, lang }) {
  const first = String(lead.name || "").trim().split(/\s+/)[0];
  const hello = lang === "en" ? `Hello${first ? ` ${first}` : ""},` : first ? `أهلاً ${first}،` : "أهلاً بحضرتك،";
  return [
    hello,
    L(lang, `ميعاد المعاينة: ${whenLabel(at, lang)}`, `Your showing: ${whenLabel(at, lang)}`),
    listing ? `🏠 ${unitLabel(listing, lang)}` : null,
    place ? `📍 ${place}` : null,
    L(lang, `أكّد أو اختار ميعاد تاني من هنا: ${url}`, `Confirm or pick another time here: ${url}`),
    actor.name ? `— ${actor.name}` : null
  ]
    .filter(Boolean)
    .join("\n");
}

/** What to send the client after a showing moved: { text, wa (null for a landline) }. */
function movedNotice(lead, actor, fallback = "ar") {
  const lang = lead.lang || fallback;
  const when = whenLabel(lead.next_follow_up_at, lang);
  const text = [L(lang, `ميعاد المعاينة اتغيّر: ${when}`, `Your showing moved to: ${when}`), L(lang, "الميعاد ده مناسب لحضرتك؟", "Does this time work for you?"), actor.name ? `— ${actor.name}` : null].filter(Boolean).join("\n");
  return { text, wa: Phone.waMeUrl(lead.phone_e164, text) };
}

/**
 * Schedules a viewing: the lead's follow-up becomes this viewing, earlier open viewings of the lead are replaced, and
 * the client's wa.me link comes back ({ ok, viewing, url (the page), wa (wa.me, null for a landline) } or { error }).
 * @param {Object} input - { at: Date, listing (agency's unit row or null), place, version, lang }
 */
async function schedule(pool, actor, leadKey, { at, listing = null, place = null, version = null, lang = "ar", now = new Date(), requestId = null } = {}) {
  const lead = await Leads.getLead(pool, actor, leadKey);
  if (!lead) return { error: "not_found" };
  if (!Authz.canEditLead(actor, lead)) return { error: "forbidden" };
  if (!(at instanceof Date) || Number.isNaN(at.getTime())) return { error: "follow_up_time" };
  if (at.getTime() < now.getTime() - HOUR) return { error: "past" };
  if (listing && listing.agency_id !== actor.agency_id) return { error: "unit_not_found" };
  const where = clean(place, 200);
  const clientLang = lead.lang || lang;
  const token = crypto.randomBytes(16).toString("base64url");
  // One transaction: the follow-up, the earlier open viewings and the new viewing commit together or not at all.
  return withTransaction(pool, async (client) => {
    const f = lead.follow_up_status === "open" && (lead.follow_up_kind || "call") === "call"
      ? await (async () => {
        // Preserve an open call follow-up: record the viewing independently without overwriting the call.
        const locked = await Leads.loadLead(client, actor.agency_id, lead.id, { forUpdate: true });
        if (!locked) return { error: "not_found" };
        if (!Authz.canEditLead(actor, locked)) return { error: "forbidden" };
        if (requestId) {
          const done = await client.query("SELECT id FROM lead_events WHERE agency_id = $1 AND lead_id = $2 AND data->>'request_id' = $3 LIMIT 1", [actor.agency_id, locked.id, requestId]);
          if (done.rows.length) return { ok: true, replay: true, lead: locked };
        }
        if (version !== null && version !== undefined && Number(version) !== locked.version) return { conflict: true, lead: locked };
        if (Stages.isClosed(locked.stage)) return { error: "lead_closed" };
        const r = await Leads.applyChange(client, actor, locked, "follow_up_set", { fields: {}, data: { at: at.toISOString(), kind: "viewing", listing_id: listing?.id || null, independent: true, ...(requestId ? { request_id: requestId } : {}) } }, now);
        return { ok: true, lead: r.lead };
      })()
      : await Leads.setFollowUp(pool, actor, lead.id, { at, kind: "viewing", listingId: listing?.id || null, note: where, version, now, requestId, client });
    if (f.error || f.conflict) return f;
    if (f.replay) return { ok: true, replay: true, lead: f.lead };
    await client.query("UPDATE viewings SET status = 'cancelled', updated_at = $3 WHERE agency_id = $1 AND lead_id = $2 AND status = ANY($4)", [actor.agency_id, lead.id, now.toISOString(), OPEN]);
    const { rows } = await client.query(
      `INSERT INTO viewings (agency_id, lead_id, broker_id, listing_id, starts_at, place, lang, token_hash, created_at, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $9) RETURNING *`,
      [actor.agency_id, lead.id, actor.id, listing?.id || null, at.toISOString(), where, clientLang, tokenHash(token), now.toISOString()]
    );
    const url = Links.viewingUrl(token);
    const message = clientMessage({ lead, actor, listing, at, place: where, url, lang: clientLang });
    const wa = Phone.waMeUrl(lead.phone_e164, message);
    return { ok: true, viewing: rows[0], url, wa, message, lead: f.lead };
  });
}

/**
 * Cancels one open viewing in one transaction: the row stays (status cancelled), the lead's viewing follow-up is cleared,
 * and one audit note (lead_events, data.request_id) records it. Not recorded as a completed follow-up. A stale preview
 * (version moved) → { conflict }; a retry with the same requestId → { ok, replay } with nothing written.
 * @returns {Promise<{ ok, viewing, lead, replay? } | { conflict, lead } | { error: "not_found"|"forbidden"|"not_open" }>}
 */
async function cancel(pool, actor, viewingId, { version = null, requestId = null, now = new Date() } = {}) {
  const { rows } = await pool.query("SELECT lead_id FROM viewings WHERE id = $1 AND agency_id = $2", [viewingId, actor.agency_id]);
  if (!rows.length) return { error: "not_found" };
  const visible = await Leads.getLead(pool, actor, rows[0].lead_id);
  if (!visible) return { error: "not_found" };
  if (!Authz.canEditLead(actor, visible)) return { error: "forbidden" };
  return withTransaction(pool, async (client) => {
    const lead = await Leads.loadLead(client, actor.agency_id, visible.id, { forUpdate: true });
    if (!lead) return { error: "not_found" };
    if (requestId) {
      const done = await client.query("SELECT id FROM lead_events WHERE agency_id = $1 AND lead_id = $2 AND data->>'request_id' = $3 LIMIT 1", [actor.agency_id, lead.id, requestId]);
      if (done.rows.length) return { ok: true, replay: true, lead };
    }
    if (version !== null && version !== undefined && Number(version) !== lead.version) return { conflict: true, lead };
    const { rows: [current] } = await client.query("SELECT status, starts_at FROM viewings WHERE id = $1 AND agency_id = $2 FOR UPDATE", [viewingId, actor.agency_id]);
    if (!current || !OPEN.includes(current.status)) return { error: "not_open" };
    const { rows: [viewing] } = await client.query(
      "UPDATE viewings SET status = 'cancelled', updated_at = $3 WHERE id = $1 AND agency_id = $2 RETURNING *",
      [viewingId, actor.agency_id, now.toISOString()]
    );
    // Only the matching viewing follow-up goes; a call follow-up, another viewing, or a completed one is left as it is.
    const sameTime = lead.next_follow_up_at && current.starts_at && new Date(lead.next_follow_up_at).getTime() === new Date(current.starts_at).getTime();
    const clearFollowUp = lead.follow_up_kind === "viewing" && lead.follow_up_status === "open" && sameTime;
    const fields = clearFollowUp ? { next_follow_up_at: null, follow_up_kind: null, follow_up_status: null, follow_up_note: null, follow_up_listing_id: null, follow_up_reminded_at: null, follow_up_reminded_steps: [] } : {};
    const data = { kind: "viewing_cancelled", viewing_id: viewingId, text: "showing cancelled", ...(requestId ? { request_id: requestId } : {}) };
    const r = await Leads.applyChange(client, actor, lead, "note", { fields, data }, now);
    return { ok: true, viewing, lead: r.lead, eventId: r.eventId };
  });
}

/** Records a past viewing's outcome directly on the viewing row (attended / no_show), preserving unrelated call follow-ups. */
async function recordOutcome(pool, actor, viewingId, { outcome, note = null, version = null, requestId = null, now = new Date() } = {}) {
  if (outcome !== "attended" && outcome !== "no_show") return { error: "bad_outcome" };
  const { rows } = await pool.query("SELECT lead_id FROM viewings WHERE id = $1 AND agency_id = $2", [viewingId, actor.agency_id]);
  if (!rows.length) return { error: "not_found" };
  const visible = await Leads.getLead(pool, actor, rows[0].lead_id);
  if (!visible) return { error: "not_found" };
  // Same people as the "Came" button (applyUpdate): the holder, managers, and colleagues in a shared team.
  if (!Authz.isManager(actor)) actor = { ...actor, workspace: await require("../lib/workspace").stateOf(pool, actor.agency_id, { role: actor.role }) };
  const mayRecord = (l) => Authz.canEditLead(actor, l) || Authz.canCollaborateLead(actor, l);
  if (!mayRecord(visible)) return { error: "forbidden" };
  return withTransaction(pool, async (client) => {
    const lead = await Leads.loadLead(client, actor.agency_id, visible.id, { forUpdate: true });
    if (!lead) return { error: "not_found" };
    if (!mayRecord(lead)) return { error: "forbidden" };
    if (requestId) {
      const done = await client.query("SELECT data FROM lead_events WHERE agency_id = $1 AND lead_id = $2 AND data->>'request_id' = $3 LIMIT 1", [actor.agency_id, lead.id, requestId]);
      if (done.rows.length) {
        const d = done.rows[0].data || {};
        const sameOutcome = outcome === "no_show" ? d.came === false : d.came !== false;
        if (d.viewing_id !== viewingId || d.kind !== "viewing" || !sameOutcome) return { error: "request_id_reused" };
        const { rows: [existing] } = await client.query("SELECT * FROM viewings WHERE id = $1 AND agency_id = $2", [viewingId, actor.agency_id]);
        return { ok: true, replay: true, viewing: existing || null, lead };
      }
    }
    if (version !== null && version !== undefined && Number(version) !== lead.version) return { conflict: true, lead };
    const { rows: [current] } = await client.query("SELECT * FROM viewings WHERE id = $1 AND agency_id = $2 FOR UPDATE", [viewingId, actor.agency_id]);
    if (!current || !OPEN.includes(current.status)) return { error: "not_open" };
    if (new Date(current.starts_at).getTime() > now.getTime()) return { error: "future" };
    const { rows: [viewing] } = await client.query(
      "UPDATE viewings SET status = $3, updated_at = $4 WHERE id = $1 AND agency_id = $2 RETURNING *",
      [viewingId, actor.agency_id, outcome, now.toISOString()]
    );
    const sameTime = lead.next_follow_up_at && current.starts_at && new Date(lead.next_follow_up_at).getTime() === new Date(current.starts_at).getTime();
    const fields = lead.follow_up_kind === "viewing" && lead.follow_up_status === "open" && sameTime ? { follow_up_status: "done" } : {};
    const credit = lead.assigned_broker_id && lead.assigned_broker_id !== actor.id ? { credit: lead.assigned_broker_id } : {};
    const data = { at: new Date(current.starts_at).toISOString(), kind: "viewing", viewing_id: viewingId, prev_viewing_status: current.status, ...(outcome === "no_show" ? { came: false } : {}), ...(clean(note, 500) ? { note: clean(note, 500) } : {}), ...credit, ...(requestId ? { request_id: requestId } : {}) };
    const r = await Leads.applyChange(client, actor, lead, "follow_up_done", { fields, data }, now);
    return { ok: true, viewing, lead: r.lead, eventId: r.eventId };
  });
}

/** The viewing behind a client's link with what its page shows (agency, broker, unit), or null. */
async function byToken(db, token) {
  if (!/^[A-Za-z0-9_-]{20,40}$/.test(String(token || ""))) return null;
  const { rows } = await db.query(
    // The client page names an active holder or booker only; when both have left it shows the agency and the agency's phone.
    `SELECT v.*, a.name AS agency_name, a.logo_url AS agency_logo_url,
            COALESCE(ba.name, bb.name) AS broker_name,
            COALESCE(ba.contact_phone, ba.phone_number, bb.contact_phone, bb.phone_number, a.phone) AS broker_phone,
            l.code, l.property_type, l.compound, l.district, l.area_value, l.is_private AS unit_private, l.compound_state
       FROM viewings v JOIN agencies a ON a.id = v.agency_id
       LEFT JOIN leads ld ON ld.id = v.lead_id AND ld.agency_id = v.agency_id
       LEFT JOIN brokers ba ON ba.id = ld.assigned_broker_id AND ba.agency_id = v.agency_id AND ba.is_active
       LEFT JOIN brokers bb ON bb.id = v.broker_id AND bb.agency_id = v.agency_id AND bb.is_active
       LEFT JOIN listings l ON l.id = v.listing_id
      WHERE ${Vis.allUnits()} AND v.token_hash = $1`,
    [tokenHash(token)]
  );
  if (!rows[0]) return null;
  const { unit_private: hidden, compound_state: state, ...v } = rows[0];
  // Checked on every open, like share links: a private or held-back unit's details are not shown.
  return hidden || state === "needs_fix" ? { ...v, code: null, property_type: null, compound: null, district: null, area_value: null } : v;
}

/** A link is usable while the viewing is open and not more than a day past. */
const isLive = (v, now = new Date()) => OPEN.includes(v.status) && new Date(v.starts_at).getTime() > now.getTime() - 24 * HOUR;

/**
 * The client answers: confirm, or ask for another time (with an optional time and note). The broker who set it is
 * alerted. → { ok, viewing } or { error: gone|time }
 */
async function respond(pool, token, { action, proposedAt = null, note = null, now = new Date() } = {}) {
  const v = await byToken(pool, token);
  if (!v || !isLive(v, now)) return { error: "gone" };
  let rows;
  if (action === "confirm") {
    // Only while still open: a showing the broker cancelled or rebooked in the meantime must not come back.
    ({ rows } = await pool.query("UPDATE viewings SET status = 'confirmed', responded_at = $2, updated_at = $2 WHERE id = $1 AND status = ANY($3) RETURNING *", [v.id, now.toISOString(), OPEN]));
  } else {
    // The picker starts at "now": a time that is already past with a written note is just the note.
    if (proposedAt && (Number.isNaN(proposedAt.getTime()) || proposedAt < now)) {
      if (!clean(note, 300)) return { error: "time" };
      proposedAt = null;
    }
    if (!proposedAt && !clean(note, 300)) return { error: "time" };
    ({ rows } = await pool.query(
      "UPDATE viewings SET status = 'reschedule', client_proposed_at = $2, client_note = $3, responded_at = $4, updated_at = $4 WHERE id = $1 AND status = ANY($5) RETURNING *",
      [v.id, proposedAt ? proposedAt.toISOString() : null, clean(note, 300), now.toISOString(), OPEN]
    ));
  }
  if (!rows.length) return { error: "gone" };
  if (action !== "confirm") await askBrokerToRebook(pool, v, now);
  else if (v.status === "reschedule") await restoreAppointment(pool, v);
  await alertBroker(pool, { ...v, ...rows[0] }, now).catch((err) => console.error("Showing alert failed:", err.message));
  return { ok: true, viewing: { ...v, ...rows[0] } };
}

const REBOOK_NOTE = "العميل طلب ميعاد تاني للمعاينة / Client asked for another viewing time";

/** The client confirmed after all: the "call to rebook" goes back to being the appointment. */
async function restoreAppointment(pool, v) {
  await pool.query(
    `UPDATE leads SET follow_up_kind = 'viewing', next_follow_up_at = $3, follow_up_reminded_steps = '{}',
            follow_up_note = NULLIF(btrim(replace(follow_up_note, $4, ''), ' ·'), '')
      WHERE id = $1 AND agency_id = $2 AND follow_up_status = 'open' AND follow_up_kind = 'call' AND starts_with(follow_up_note, $4)`,
    [v.lead_id, v.agency_id, v.starts_at, REBOOK_NOTE]
  );
}

/**
 * The appointment's follow-up becomes a call due now: the old time is not reminded, and the request shows in the broker's
 * tasks. Its reminder steps are marked done because alertBroker sends the message.
 */
async function askBrokerToRebook(pool, v, now) {
  await pool.query(
    `UPDATE leads SET follow_up_kind = 'call', next_follow_up_at = $4, follow_up_reminded_steps = $5::int[],
            follow_up_note = concat_ws(' · ', $6::text, follow_up_note)
      WHERE id = $1 AND agency_id = $2 AND follow_up_status = 'open' AND follow_up_kind = 'viewing' AND next_follow_up_at = $3`,
    [v.lead_id, v.agency_id, v.starts_at, now.toISOString(), REMINDER_MINUTES, REBOOK_NOTE]
  );
}

async function alertBroker(pool, v, now) {
  const { rows } = await pool.query(
    // The broker who holds the lead hears it (the booker only while the lead has nobody).
    "SELECT b.*, l.ref, l.name AS lead_name FROM leads l JOIN brokers b ON b.agency_id = l.agency_id AND b.id = COALESCE(l.assigned_broker_id, $1) WHERE " + Vis.leads("l") + " AND l.id = $2 AND b.is_active",
    [v.broker_id, v.lead_id]
  );
  if (!rows[0]) {
    // Nobody active holds or booked it (they left): every manager and the owner hear it, a private lead the owner only.
    const { rows: [lead] } = await pool.query("SELECT ref, name AS lead_name, is_private FROM leads l WHERE " + Vis.allLeads() + " AND l.id = $1 AND l.agency_id = $2", [v.lead_id, v.agency_id]);
    if (!lead) return;
    const managers = (await require("../lib/notifications").managersOf(pool, v.agency_id)).filter((m) => !lead.is_private || String(m.role).toLowerCase() === "owner");
    for (const m of managers) await tellOne(pool, { ...m, ref: lead.ref, lead_name: lead.lead_name }, v, now);
    return;
  }
  await tellOne(pool, rows[0], v, now);
}

async function tellOne(pool, b, v, now) {
  const lang = b.preferred_lang === "en" ? "en" : "ar";
  const ref = `L-${String(b.ref).padStart(4, "0")}`;
  const who = b.lead_name ? `${ref} · ${b.lead_name}` : ref;
  const confirmed = v.status === "confirmed";
  const title = confirmed ? L(lang, "✅ الليد أكّد المعاينة", "✅ The client confirmed the showing") : L(lang, "🔁 الليد عايز ميعاد تاني للمعاينة", "🔁 The client asks for another showing time");
  const body = [
    who,
    whenLabel(v.starts_at, lang),
    !confirmed && v.client_proposed_at ? L(lang, `الميعاد اللي اقترحه: ${whenLabel(v.client_proposed_at, lang)}`, `Suggested time: ${whenLabel(v.client_proposed_at, lang)}`) : null,
    !confirmed && v.client_note ? `💬 ${v.client_note}` : null
  ]
    .filter(Boolean)
    .join("\n");
  await notifyBroker(pool, b, { kind: "follow_up", dedupeKey: `viewing:${v.id}:${v.status}:${new Date(v.responded_at).getTime()}`, title, body, url: `/app/leads/${ref}#viewing`, leadId: v.lead_id, now, urgent: true });
}

// --- calendar ---------------------------------------------------------------------------------------------------------

const icsDate = (d) => new Date(d).toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
const icsText = (s) => String(s || "").replace(/\\/g, "\\\\").replace(/;/g, "\\;").replace(/,/g, "\\,").replace(/\r?\n/g, "\\n");

/** Lines longer than 75 bytes are folded (RFC 5545), never inside a character. */
function fold(line) {
  const out = [];
  let cur = "";
  let bytes = 0;
  for (const ch of line) {
    const n = Buffer.byteLength(ch);
    if (bytes + n > (out.length ? 74 : 75)) {
      out.push(cur);
      cur = "";
      bytes = 0;
    }
    cur += ch;
    bytes += n;
  }
  out.push(cur);
  return out.join("\r\n ");
}

/** What a calendar entry says: { title, details, location, start, end }. */
function calendarEntry(v, { lang = "ar", forBroker = false, leadLabel = null } = {}) {
  const unit = unitLabel(v.code ? v : null, lang);
  const title = forBroker ? L(lang, `معاينة: ${leadLabel || ""}`, `Showing: ${leadLabel || ""}`).trim() : L(lang, `معاينة مع ${v.agency_name || ""}`, `Showing with ${v.agency_name || ""}`).trim();
  const details = [unit, forBroker ? null : v.broker_name ? `${v.broker_name}${v.broker_phone ? ` · +${Phone.normalizePhone(v.broker_phone)}` : ""}` : null].filter(Boolean).join("\n");
  return { title, details, location: v.place || v.compound || "", start: new Date(v.starts_at), end: new Date(new Date(v.starts_at).getTime() + DURATION_MS) };
}

/** An .ics file (one event) for a calendar entry. */
function ics(v, entry, { now = new Date() } = {}) {
  return [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//WehdatHub//Viewing//EN",
    "CALSCALE:GREGORIAN",
    "METHOD:PUBLISH",
    "BEGIN:VEVENT",
    `UID:viewing-${v.id}@wehdathub`,
    `DTSTAMP:${icsDate(now)}`,
    `DTSTART:${icsDate(entry.start)}`,
    `DTEND:${icsDate(entry.end)}`,
    `SUMMARY:${icsText(entry.title)}`,
    entry.location ? `LOCATION:${icsText(entry.location)}` : null,
    entry.details ? `DESCRIPTION:${icsText(entry.details)}` : null,
    "BEGIN:VALARM",
    "TRIGGER:-PT1H",
    "ACTION:DISPLAY",
    `DESCRIPTION:${icsText(entry.title)}`,
    "END:VALARM",
    "END:VEVENT",
    "END:VCALENDAR"
  ]
    .filter(Boolean)
    .map(fold)
    .join("\r\n") + "\r\n";
}

/** Google Calendar's "add event" link for a calendar entry. */
function googleCalendarUrl(entry) {
  const q = new URLSearchParams({ action: "TEMPLATE", text: entry.title, dates: `${icsDate(entry.start)}/${icsDate(entry.end)}`, details: entry.details, location: entry.location, ctz: "Africa/Cairo" });
  return `https://calendar.google.com/calendar/render?${q}`;
}

/** Upcoming open viewings of the leads the broker holds (the booker only while the lead has nobody), plus their team's for a team lead. */
async function listForBroker(pool, broker, { from, to, limit = 200, offset = 0 } = {}) {
  const pageSize = Math.min(Math.max(parseInt(limit, 10) || 200, 1), 200);
  const skip = Math.max(parseInt(offset, 10) || 0, 0);
  const { rows } = await pool.query(
    `SELECT v.id, v.starts_at, v.place, v.status, v.client_proposed_at, v.client_note, ld.ref, ld.name, l.code
       FROM viewings v JOIN leads ld ON ld.id = v.lead_id AND ld.agency_id = v.agency_id
       LEFT JOIN listings l ON l.id = v.listing_id AND l.agency_id = v.agency_id
       LEFT JOIN brokers assignee ON assignee.id = ld.assigned_broker_id AND assignee.agency_id = ld.agency_id
      WHERE ${Vis.units("l")} AND ${Vis.leads("ld")}
        AND v.agency_id = $1 AND v.status = ANY($3) AND v.starts_at >= $4 AND v.starts_at < $5
        AND (ld.assigned_broker_id = $2 OR (ld.assigned_broker_id IS NULL AND v.broker_id = $2) OR ($6::boolean AND assignee.team_lead_id = $2))
      ORDER BY v.starts_at, v.id LIMIT $7 OFFSET $8`,
    [broker.agency_id, broker.id, OPEN, from.toISOString(), to.toISOString(), Authz.isTeamLead(broker), pageSize + 1, skip]
  );
  const result = rows.slice(0, pageSize);
  result.hasMore = rows.length > pageSize;
  return result;
}

/**
 * The calendar: showings (as listForBroker) together with open follow-up calls, one time order. A call shows to whoever
 * the lead is assigned to (and their team lead). A viewing follow-up is not listed again: its showing already is.
 */
async function calendarFor(pool, broker, { from, to, limit = 200, offset = 0 } = {}) {
  const pageSize = Math.min(Math.max(parseInt(limit, 10) || 200, 1), 200);
  const skip = Math.max(parseInt(offset, 10) || 0, 0);
  const { rows } = await pool.query(
    `SELECT v.id::text AS id, 'showing' AS kind, v.starts_at, v.place, v.status, v.client_proposed_at, v.client_note, ld.ref, ld.name, l.code
       FROM viewings v JOIN leads ld ON ld.id = v.lead_id AND ld.agency_id = v.agency_id
       LEFT JOIN listings l ON l.id = v.listing_id AND l.agency_id = v.agency_id
       LEFT JOIN brokers assignee ON assignee.id = ld.assigned_broker_id AND assignee.agency_id = ld.agency_id
      WHERE ${Vis.units("l")} AND ${Vis.leads("ld")}
        AND v.agency_id = $1 AND v.status = ANY($3) AND v.starts_at >= $4 AND v.starts_at < $5
        AND (ld.assigned_broker_id = $2 OR (ld.assigned_broker_id IS NULL AND v.broker_id = $2) OR ($6::boolean AND assignee.team_lead_id = $2))
     UNION ALL
     SELECT 'call:' || ld.ref, 'call', ld.next_follow_up_at, NULL, NULL, NULL, NULL, ld.ref, ld.name, NULL
       FROM leads ld LEFT JOIN brokers assignee ON assignee.id = ld.assigned_broker_id AND assignee.agency_id = ld.agency_id
      WHERE ${Vis.leads("ld")} AND ld.agency_id = $1 AND ld.follow_up_status = 'open' AND COALESCE(ld.follow_up_kind, 'call') = 'call'
        AND ld.stage NOT IN ${require("../domain/leadStages").CLOSED_SQL} AND ld.next_follow_up_at >= $4 AND ld.next_follow_up_at < $5
        AND (ld.assigned_broker_id = $2 OR ($6::boolean AND assignee.team_lead_id = $2))
      ORDER BY starts_at, id LIMIT $7 OFFSET $8`,
    [broker.agency_id, broker.id, OPEN, from.toISOString(), to.toISOString(), Authz.isTeamLead(broker), pageSize + 1, skip]
  );
  const result = rows.slice(0, pageSize);
  result.hasMore = rows.length > pageSize;
  return result;
}

/** The actor's own booked times for the day-and-slot picker: their showings and their call follow-ups, with the client. */
async function slots(pool, actor, { from, to }) {
  const { rows } = await pool.query(
    `SELECT v.starts_at AS at, 'showing' AS kind, ld.ref, ld.name
       FROM viewings v JOIN leads ld ON ld.id = v.lead_id AND ld.agency_id = v.agency_id
      WHERE ${Vis.leads("ld")} AND v.agency_id = $1 AND v.status = ANY($3) AND v.starts_at >= $4 AND v.starts_at < $5
        AND (ld.assigned_broker_id = $2 OR (ld.assigned_broker_id IS NULL AND v.broker_id = $2))
     UNION ALL
     SELECT l.next_follow_up_at, 'call', l.ref, l.name
       FROM leads l
      WHERE ${Vis.leads("l")} AND l.agency_id = $1 AND l.assigned_broker_id = $2 AND l.follow_up_status = 'open'
        AND l.follow_up_kind = 'call' AND l.next_follow_up_at >= $4 AND l.next_follow_up_at < $5
     ORDER BY 1 LIMIT 500`,
    [actor.agency_id, actor.id, OPEN, from.toISOString(), to.toISOString()]
  );
  return rows;
}

function viewingScope(actor, params) {
  if (Authz.isManager(actor)) return "";
  params.push(actor.id);
  return Authz.isTeamLead(actor)
    ? ` AND (l.assigned_broker_id = $${params.length} OR l.assigned_broker_id IN (SELECT id FROM brokers WHERE agency_id = $1 AND team_lead_id = $${params.length}))`
    : ` AND l.assigned_broker_id = $${params.length}`;
}

/** Leads with a booked viewing (an open calendar row) in the window, once each: the answer and the calendar it opens. A call follow-up is never a showing. */
async function scheduled(pool, actor, range, { brokerId = null } = {}) {
  const params = [actor.agency_id, range.since.toISOString(), range.until.toISOString(), OPEN];
  let scopeSql = viewingScope(actor, params);
  if (brokerId) {
    params.push(brokerId);
    scopeSql += ` AND l.assigned_broker_id = $${params.length}`;
  }
  const { rows } = await pool.query(
    `SELECT l.ref, l.name, l.stage, l.version, l.assigned_broker_id, b.name AS broker_name, u.code AS unit_code, v.place,
            l.follow_up_reminded_at, l.nudged_at, l.interest_nudged_at, l.post_viewing_nudged_at, l.link_silence_nudged_at, l.sla_warning_sent_at,
            CASE WHEN v.id IS NULL THEN 'planned' WHEN v.status = 'confirmed' THEN 'confirmed' ELSE 'booked' END AS viewing_state,
            COALESCE(v.starts_at, l.next_follow_up_at) AS at
       FROM leads l
       LEFT JOIN brokers b ON b.id = l.assigned_broker_id
       LEFT JOIN LATERAL (
         SELECT v.id, v.status, v.starts_at, v.listing_id, v.place FROM viewings v
          WHERE v.agency_id = l.agency_id AND v.lead_id = l.id AND v.status = ANY($4)
            AND v.starts_at >= $2 AND v.starts_at < $3
          ORDER BY v.starts_at LIMIT 1) v ON TRUE
       LEFT JOIN listings u ON u.id = COALESCE(v.listing_id, l.follow_up_listing_id) AND u.agency_id = l.agency_id AND ${Vis.units("u")}
      WHERE ${Vis.leads("l")} AND l.agency_id = $1 AND v.id IS NOT NULL${scopeSql}
      ORDER BY at`,
    params
  );
  return rows;
}

module.exports = { slots, scheduled, viewingScope, OPEN, listForBroker, calendarFor, whenLabel, unitLabel, clientMessage, latestFor, schedule, cancel, recordOutcome, movedNotice, byToken, isLive, respond, calendarEntry, ics, googleCalendarUrl };
