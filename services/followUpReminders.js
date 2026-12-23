// services/followUpReminders.js — Follow-up and viewing reminders, and the 24-hour "not contacted" nudge (Release 3
// step 8). A scheduler job claims the due follow-ups (FOR UPDATE SKIP LOCKED, stamping follow_up_reminded_at), so two
// instances never remind twice, and tells each lead's current broker once per run, grouped (5 lines and "and N
// more"). A single reminder carries [✅ Done] [📅 Postpone]; a viewing carries the unit's compact line and its place.
// Quiet hours hold the message until they end (lib/notifications.js). A new lead nobody has contacted 24 hours after
// it arrived gets one nudge to its broker. A lead marked Interested with no follow-up planned and nothing happening for
// 24 hours gets one nudge too (6.5), again only after new activity and another quiet day.
"use strict";

const crypto = require("crypto");
const Notifications = require("../lib/notifications");
const Card = require("../domain/leadCard");
const Phone = require("../domain/phone");
const Describe = require("../domain/describe");
const Rules = require("../domain/leadRules");
const Vis = require("../lib/visibility");
const Stages = require("../domain/leadStages");

const BATCH = 200;
const LINES = 5;
const NUDGE_AFTER_MS = 24 * 3600 * 1000;
const NUDGE_WINDOW_MS = 72 * 3600 * 1000; // older untouched leads (first deploy, old imports) are never nudged
const BROKER_COLS = "id, agency_id, name, role, is_active, preferred_lang, phone_number, phone_normalized, notify_prefs, away_until";

const en = (b) => b?.preferred_lang === "en";
const L = (b, ar, eng) => (en(b) ? eng : ar);
const latin = (s) => (s && !/[؀-ۿ]/.test(s) ? s : null);
const time = (d, b) => new Date(d).toLocaleTimeString(en(b) ? "en-GB" : "ar-EG-u-nu-latn", { timeZone: "Africa/Cairo", hour: "2-digit", minute: "2-digit" });
const dateTime = (d, b) => new Intl.DateTimeFormat(en(b) ? "en-GB" : "ar-EG-u-nu-latn", { timeZone: "Africa/Cairo", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }).format(new Date(d));
// A reminder's key: the lead and the moment it is for (the follow-up time and the lead times sent with it), so each lead time
// of one follow-up is its own message, and the same one is never sent twice.
const reminderKeyOf = (r) => (r.reminder_key ? r.reminder_key : new Date(r.next_follow_up_at).toISOString());
const dedupe = (prefix, rows, field) => `${prefix}:${crypto.createHash("sha1").update(rows.map((r) => `${r.id}@${field === "reminder_key" ? reminderKeyOf(r) : new Date(r[field]).toISOString()}`).sort().join(",")).digest("hex").slice(0, 20)}`;

/** "📍 Mivida، New Cairo": where a viewing is. */
function placeLine(listing, broker) {
  const parts = en(broker)
    ? [listing.compound_en || latin(listing.compound), latin(listing.district), latin(listing.city)]
    : [listing.compound || listing.compound_en, listing.district, listing.city];
  const uniq = [...new Set(parts.filter(Boolean))];
  return uniq.length ? `📍 ${uniq.join("، ")}` : listing.location ? `📍 ${listing.location}` : null;
}

/** One lead's line in a grouped reminder. */
function reminderLine(lead, broker) {
  const lang = en(broker) ? "en" : "ar";
  const unit = lead.listing ? ` · 🏠 ${lead.listing.code}` : lead.follow_up_kind === "viewing" ? L(broker, " · 🏠 معاينة", " · 🏠 viewing") : "";
  return `• ${time(lead.next_follow_up_at, broker)} · ${Card.refLabel(lead.ref)} ${Card.displayName(lead, lang)}${unit}`;
}

/** The notification for one broker's due follow-ups. */
function reminderMessage(broker, leads) {
  const lang = en(broker) ? "en" : "ar";
  if (leads.length === 1) {
    const lead = leads[0];
    const ref = Card.refLabel(lead.ref);
    const who = `${Card.displayName(lead, lang)} (${ref})`;
    const viewing = lead.follow_up_kind === "viewing";
    const body = [];
    if (viewing && lead.listing) body.push(Describe.compactLine(lead.listing, lang), placeLine(lead.listing, broker));
    if (lead.follow_up_note) body.push(`📝 ${lead.follow_up_note}`);
    if (lead.phone_e164) body.push(`📞 ${Phone.displayPhone(lead.phone_e164)}`);
    return {
      title: viewing
        ? L(broker, `🏠 معاينة ${time(lead.next_follow_up_at, broker)}: ${who}`, `🏠 Showing at ${time(lead.next_follow_up_at, broker)}: ${who}`)
        : L(broker, `📞 متابعة ${dateTime(lead.next_follow_up_at, broker)}: ${who}`, `📞 Call ${dateTime(lead.next_follow_up_at, broker)}: ${who}`),
      body: body.filter(Boolean).join("\n"),
      url: viewing ? `/app/leads/${ref}#viewing` : `/app/leads/${ref}`,
      leadId: lead.id,
      listingId: lead.listing?.id || null,
      targetKind: viewing ? "viewing" : "call",
      targetAt: lead.next_follow_up_at,
      targetViewingId: viewing ? lead.viewing_id || null : null
    };
  }
  const lines = leads.slice(0, LINES).map((l) => reminderLine(l, broker));
  if (leads.length > LINES) lines.push(L(broker, `…و${leads.length - LINES} كمان`, `…and ${leads.length - LINES} more`));
  return {
    title: L(broker, `📅 ${leads.length} متابعات دلوقتي`, `📅 ${leads.length} follow-ups due`),
    body: lines.join("\n"),
    url: "/app/leads?overdue=1",
    leadId: null,
    listingId: null
  };
}

const groupByBroker = (rows) => {
  const out = new Map();
  for (const r of rows) {
    if (!out.has(r.assigned_broker_id)) out.set(r.assigned_broker_id, { agencyId: r.agency_id, leads: [] });
    out.get(r.assigned_broker_id).leads.push(r);
  }
  return out;
};

/**
 * One sweep: select(client) locks the due rows; then, broker by broker, stamp(client, rows) marks them reminded and
 * messages(client, broker, rows) → [[recipient, notification]] says what to save, all in one transaction. One broker's
 * failure undoes only their own stamp and rows. Sending happens after the commit (Notifications.withOutbox).
 * → { count, brokers }
 */
async function sweep(pool, now, { select, stamp, messages }) {
  return Notifications.withOutbox(pool, now, async (client, tell) => {
    let count = 0;
    let brokers = 0;
    for (const [brokerId, { agencyId, leads }] of groupByBroker(await select(client))) {
      let stamped = 0;
      let told = 0;
      const kept = await Notifications.isolated(client, async () => {
        const claimed = await stamp(client, leads);
        stamped = claimed.length;
        const { rows } = await client.query(`SELECT ${BROKER_COLS} FROM brokers WHERE id = $1 AND agency_id = $2`, [brokerId, agencyId]);
        const broker = rows[0];
        if (!broker || !broker.is_active) return;
        for (const [to, msg] of await messages(client, broker, claimed)) await tell(to, msg);
        told = 1;
      });
      if (kept) [count, brokers] = [count + stamped, brokers + told];
    }
    return { count, brokers };
  });
}

/**
 * One grouped notification per broker. A broker away (R3) is not disturbed: the managers get it instead, titled
 * with whose leads they are.
 */
const leadMessages = (build, prefix, field, now) => async (client, broker, leads) => {
  if (Rules.awayNow(broker, now)) {
    return (await Notifications.managersOf(client, broker.agency_id))
      .filter((m) => m.id !== broker.id)
      .map((m) => {
        const msg = build(m, leads);
        const title = `${msg.title} · ${L(m, `بدل ${broker.name} (إجازة)`, `for ${broker.name} (away)`)}`;
        // The body names the broker too: the manager reads whose lead this is.
        msg.body = `${L(m, "البروكر", "Broker")}: ${broker.name}\n${msg.body}`;
        return [m, { kind: "follow_up", dedupeKey: `${dedupe(prefix, leads, field)}:${broker.id}`, ...msg, title }];
      });
  }
  // Calls and viewings are not held by quiet hours: a reminder for 08:00 must not wait for the morning message.
  const msg = build(broker, leads);
  // A lead nobody holds reaches the managers: the message says so, so someone takes it.
  if (leads.some((l) => l.unheld)) msg.body = `${L(broker, "⚠️ محدش ماسك الليد ده؛ حد يستلمه.", "⚠️ Nobody holds this lead; someone needs to take it.")}\n${msg.body}`;
  // Bind a single call reminder to its exact follow_up_set event ID so same-time replacements get a distinct key and safe actions.
  const singleCallEv = prefix === "fu" && leads.length === 1 && (leads[0].follow_up_kind || "call") === "call" && leads[0].follow_up_event_id;
  const dedupeKey = singleCallEv ? `fu:ev:${leads[0].follow_up_event_id}:${reminderKeyOf(leads[0])}` : dedupe(prefix, leads, field);
  return [[broker, { kind: "follow_up", dedupeKey, ...msg, urgent: true }]];
};

/** Stamps the locked rows and returns them whole, in the sweep's order. */
const stampLeads = (sql, now, order) => async (client, leads) =>
  (await client.query(sql, [leads.map((r) => r.id), now.toISOString()])).rows.sort(order);

/** The notification for one broker's independent due viewings (bound to the viewing occurrence when single). */
function viewingReminderMessage(broker, viewings) {
  const msg = reminderMessage(broker, viewings);
  if (viewings.length > 1) return { ...msg, leadId: null, targetKind: null, targetAt: null, targetViewingId: null, url: "/app/calendar" };
  return { ...msg, targetKind: "viewing", targetViewingId: viewings[0].viewing_id || null, targetAt: viewings[0].viewing_starts_at || viewings[0].next_follow_up_at };
}

/** How far ahead of a follow-up the job looks: the longest lead time anyone can pick. */
const LOOK_AHEAD_MIN = 120;

/**
 * Who hears a reminder: the holder; for a private (VIP) lead the owner. A lead nobody holds (its broker left, or nobody took it
 * yet) reminds every active manager and the owner, a private one the owner only, until someone holds it.
 */
async function reminderRecipients(client, owners, managers, row) {
  if (row.assigned_broker_id || row.is_private) {
    const one = await resolveReminderRecipient(client, owners, row);
    return one ? [one] : [];
  }
  if (!managers.has(row.agency_id)) managers.set(row.agency_id, (await Notifications.managersOf(client, row.agency_id)).map((m) => m.id));
  return managers.get(row.agency_id);
}

/** A lead nobody holds is due from at most a day ago: the first sweep after a release must not flood the managers with old items. */
const UNHELD_SINCE = 24 * 60 * 60000;

async function resolveReminderRecipient(client, owners, row) {
  // A private (VIP) lead is seen by the agency owner only (lib/visibility.js): its reminder goes to the owner, never to another broker.
  if (!row.is_private) return row.assigned_broker_id;
  if (!owners.has(row.agency_id)) {
    owners.set(
      row.agency_id,
      (await client.query("SELECT id FROM brokers WHERE agency_id = $1 AND is_active AND lower(role) = 'owner' ORDER BY created_at LIMIT 1", [row.agency_id])).rows[0]?.id || null
    );
  }
  return owners.get(row.agency_id);
}

function dueReminderSteps(sentSteps, brokerPrefs, atDate, now) {
  const sent = sentSteps || [];
  const minutes = Notifications.prefsOf({ notify_prefs: brokerPrefs }).reminderMinutes;
  const at = new Date(atDate).getTime();
  // The lead times whose moment has come and that were not sent yet. A follow-up booked late gets all of them in one message.
  const passed = minutes.filter((m) => !sent.includes(m) && at - m * 60000 <= now.getTime());
  if (!passed.length) return null;
  return { passed, steps: [...new Set([...sent, ...passed])].sort((a, b) => a - b) };
}

async function attachListings(client, rows) {
  const unitIds = [...new Set(rows.map((l) => l.follow_up_listing_id).filter(Boolean))];
  const units = unitIds.length
    ? (await client.query("SELECT * FROM listings WHERE " + Vis.units("listings") + " AND id = ANY($1::uuid[])", [unitIds])).rows
    : [];
  const byKey = new Map(units.map((u) => [`${u.agency_id}:${u.id}`, u]));
  for (const l of rows) l.listing = byKey.get(`${l.agency_id}:${l.follow_up_listing_id}`) || null;
}

/** Claims and reminds the due follow-ups and independent open viewings, one reminder per lead time the broker asked for. → { reminded, brokers } */
async function remindDue(pool, { now = new Date(), limit = BATCH } = {}) {
  const lookAhead = new Date(now.getTime() + LOOK_AHEAD_MIN * 60000).toISOString();
  const nowIso = now.toISOString();
  const unheldSince = new Date(now.getTime() - UNHELD_SINCE).toISOString();
  const select = async (client) => {
    const { rows } = await client.query(
      `SELECT leads.*, b.notify_prefs AS broker_prefs, mv.id AS viewing_id, ev.id AS follow_up_event_id
         FROM leads
         LEFT JOIN brokers b ON b.id = leads.assigned_broker_id AND b.agency_id = leads.agency_id
         LEFT JOIN LATERAL (
           SELECT v.id FROM viewings v
            WHERE v.agency_id = leads.agency_id AND v.lead_id = leads.id
              AND leads.follow_up_kind = 'viewing' AND v.status IN ('proposed', 'confirmed', 'reschedule')
              AND v.starts_at = leads.next_follow_up_at
            ORDER BY v.created_at DESC LIMIT 1
         ) mv ON TRUE
         LEFT JOIN LATERAL (
           SELECT e.id FROM lead_events e
            WHERE e.agency_id = leads.agency_id AND e.lead_id = leads.id
              AND e.kind = 'follow_up_set' AND e.undone_at IS NULL
              AND COALESCE(e.data->>'independent', 'false') <> 'true'
            ORDER BY e.id DESC LIMIT 1
         ) ev ON TRUE
        WHERE ${Vis.allLeads()} AND leads.follow_up_status = 'open' AND leads.next_follow_up_at <= $1
          AND (leads.assigned_broker_id IS NOT NULL OR leads.next_follow_up_at >= $5::timestamptz)
          AND leads.stage NOT IN ${Stages.CLOSED_SQL}
          AND EXISTS (
            SELECT 1 FROM unnest(coalesce(
              (SELECT array_agg(m) FROM unnest($3::int[]) AS allowed(m)
                WHERE b.notify_prefs->'reminder_minutes' @> jsonb_build_array(m)), ARRAY[60])) AS chosen(m)
             WHERE NOT (m = ANY(leads.follow_up_reminded_steps))
               AND leads.next_follow_up_at <= $4::timestamptz + m * interval '1 minute'
          )
        ORDER BY leads.next_follow_up_at, leads.id LIMIT $2 FOR UPDATE OF leads SKIP LOCKED`,
      [lookAhead, limit, Notifications.REMINDER_MINUTES, nowIso, unheldSince]
    );
    const out = [];
    const owners = new Map();
    const managers = new Map();
    for (const r of rows) {
      const unheld = !r.assigned_broker_id;
      const due = dueReminderSteps(r.follow_up_reminded_steps, r.broker_prefs, r.next_follow_up_at, now);
      if (!due) continue;
      delete r.broker_prefs;
      for (const recipientId of await reminderRecipients(client, owners, managers, r)) {
        out.push({ ...r, unheld, assigned_broker_id: recipientId, steps: due.steps, reminder_key: `${new Date(r.next_follow_up_at).toISOString()}#${due.passed.join("-")}` });
      }
    }
    await attachListings(client, out);
    return out;
  };
  const stamp = async (client, leads) => {
    for (const l of leads) {
      await client.query("UPDATE leads SET follow_up_reminded_steps = $2::int[], follow_up_reminded_at = $3 WHERE id = $1 AND agency_id = $4", [l.id, l.steps, nowIso, l.agency_id]);
      if (l.follow_up_kind === "viewing" && l.next_follow_up_at && l.viewing_id) {
        await client.query(
          `UPDATE viewings
              SET reminded_steps = (
                    SELECT coalesce(array_agg(DISTINCT s ORDER BY s), '{}')
                      FROM unnest(reminded_steps || $3::int[]) AS s
                  ),
                  reminded_at = GREATEST(reminded_at, $4::timestamptz)
            WHERE agency_id = $1 AND id = $2
              AND status IN ('proposed', 'confirmed')
              AND starts_at = $5`,
          [l.agency_id, l.viewing_id, l.steps, nowIso, l.next_follow_up_at]
        );
      }
    }
    return leads;
  };
  const selectViewings = async (client) => {
    const { rows } = await client.query(
      `SELECT leads.*,
              v.id AS viewing_id,
              v.listing_id AS viewing_listing_id,
              v.starts_at AS viewing_starts_at,
              v.reminded_steps,
              b.notify_prefs AS broker_prefs
         FROM viewings v
         JOIN leads ON leads.id = v.lead_id AND leads.agency_id = v.agency_id
         LEFT JOIN brokers b ON b.id = leads.assigned_broker_id AND b.agency_id = leads.agency_id
        WHERE ${Vis.allLeads()}
          AND v.status IN ('proposed', 'confirmed')
          AND v.starts_at > $4::timestamptz
          AND v.starts_at <= $1
          AND (leads.assigned_broker_id IS NOT NULL OR v.starts_at >= $5::timestamptz)
          AND leads.stage NOT IN ${Stages.CLOSED_SQL}
          AND (leads.follow_up_status = 'open' AND leads.follow_up_kind = 'viewing' AND leads.next_follow_up_at = v.starts_at) IS NOT TRUE
          -- A showing marked done keeps its booking row (services/leads.js HOME_SHOWING_AT).
          AND NOT EXISTS (SELECT 1 FROM lead_events e WHERE e.agency_id = leads.agency_id AND e.lead_id = leads.id AND e.kind = 'follow_up_done'
            AND e.undone_at IS NULL AND e.data->>'kind' = 'viewing' AND e.created_at >= v.created_at)
          AND EXISTS (
            SELECT 1 FROM unnest(coalesce(
              (SELECT array_agg(m) FROM unnest($3::int[]) AS allowed(m)
                WHERE b.notify_prefs->'reminder_minutes' @> jsonb_build_array(m)), ARRAY[60])) AS chosen(m)
             WHERE NOT (m = ANY(v.reminded_steps))
               AND v.starts_at <= $4::timestamptz + m * interval '1 minute'
          )
        ORDER BY v.starts_at, v.id LIMIT $2 FOR UPDATE OF v SKIP LOCKED`,
      [lookAhead, limit, Notifications.REMINDER_MINUTES, nowIso, unheldSince]
    );
    const out = [];
    const owners = new Map();
    const managers = new Map();
    for (const r of rows) {
      const unheld = !r.assigned_broker_id;
      const due = dueReminderSteps(r.reminded_steps, r.broker_prefs, r.viewing_starts_at, now);
      if (!due) continue;
      delete r.broker_prefs;
      for (const recipientId of await reminderRecipients(client, owners, managers, r)) out.push({
        ...r,
        unheld,
        assigned_broker_id: recipientId,
        follow_up_listing_id: r.viewing_listing_id,
        next_follow_up_at: r.viewing_starts_at,
        follow_up_kind: "viewing",
        follow_up_note: null,
        steps: due.steps,
        reminder_key: `${new Date(r.viewing_starts_at).toISOString()}#${due.passed.join("-")}`
      });
    }
    await attachListings(client, out);
    return out;
  };
  const stampViewings = async (client, viewings) => {
    for (const v of viewings) {
      await client.query("UPDATE viewings SET reminded_steps = $2::int[], reminded_at = $3 WHERE id = $1 AND agency_id = $4", [v.viewing_id, v.steps, nowIso, v.agency_id]);
    }
    return viewings;
  };
  const r = await sweep(pool, now, { select, stamp, messages: leadMessages(reminderMessage, "fu", "reminder_key", now) });
  const v = await sweep(pool, now, { select: selectViewings, stamp: stampViewings, messages: leadMessages(viewingReminderMessage, "vw", "reminder_key", now) });
  return { reminded: r.count + v.count, brokers: r.brokers + v.brokers };
}

/** The nudge for one broker's untouched new leads. */
function nudgeMessage(broker, leads) {
  const lang = en(broker) ? "en" : "ar";
  if (leads.length === 1) {
    const lead = leads[0];
    const ref = Card.refLabel(lead.ref);
    return {
      title: L(broker, `⏰ ${Card.displayName(lead, lang)} (${ref}) لسه محدش كلمه من 24 ساعة`, `⏰ Nobody has contacted ${Card.displayName(lead, lang)} (${ref}) in 24 hours`),
      body: lead.phone_e164 ? `📞 ${Phone.displayPhone(lead.phone_e164)}` : "",
      url: `/app/leads/${ref}`,
      leadId: lead.id
    };
  }
  const lines = leads.slice(0, LINES).map((l) => `• ${Card.refLabel(l.ref)} ${Card.displayName(l, lang)}`);
  if (leads.length > LINES) lines.push(L(broker, `…و${leads.length - LINES} كمان`, `…and ${leads.length - LINES} more`));
  return {
    title: L(broker, `⏰ ${leads.length} ليد جديد من غير تواصل`, `⏰ ${leads.length} new clients not contacted yet`),
    body: lines.join("\n"),
    url: "/app/leads?tab=new"
  };
}

/** One nudge per new lead still uncontacted 24 hours after it arrived (replaced when agency round-robin SLA is active or broker updated). */
async function nudgeUntouched(pool, { now = new Date(), limit = BATCH } = {}) {
  const { UPDATE_EVENT_KINDS } = require("../domain/discipline");
  const select = async (client) => {
    const { rows } = await client.query(
      `SELECT l.id, l.agency_id, l.assigned_broker_id FROM leads l
        WHERE ${Vis.leads("l")} AND ${Stages.neverTriedSql("l.")} AND l.nudged_at IS NULL AND l.assigned_broker_id IS NOT NULL
          AND l.follow_up_status IS DISTINCT FROM 'open'
          AND l.response_due_at IS NULL
          AND coalesce(l.response_jumps, 0) = 0
          AND NOT EXISTS (
            SELECT 1 FROM lead_events e
             WHERE e.lead_id = l.id AND e.agency_id = l.agency_id AND e.broker_id IS NOT NULL
               AND e.undone_at IS NULL AND e.kind = ANY($4::text[])
          )
          AND l.created_at <= $1 AND l.created_at > $2
        ORDER BY l.created_at, l.id LIMIT $3 FOR UPDATE OF l SKIP LOCKED`,
      [new Date(now.getTime() - NUDGE_AFTER_MS).toISOString(), new Date(now.getTime() - NUDGE_WINDOW_MS).toISOString(), limit, UPDATE_EVENT_KINDS]
    );
    return rows;
  };
  const stamp = stampLeads("UPDATE leads SET nudged_at = $2 WHERE id = ANY($1::uuid[]) RETURNING *", now, (a, b) => new Date(a.created_at) - new Date(b.created_at));
  const r = await sweep(pool, now, { select, stamp, messages: leadMessages(nudgeMessage, "nudge", "created_at", now) });
  return { nudged: r.count, brokers: r.brokers };
}

const INTEREST_QUIET_MS = 24 * 3600 * 1000;

/** The nudge for one broker's interested leads with no next step. */
function interestMessage(broker, leads) {
  const lang = en(broker) ? "en" : "ar";
  if (leads.length === 1) {
    const lead = leads[0];
    const ref = Card.refLabel(lead.ref);
    return {
      title: L(broker, `👍 ${Card.displayName(lead, lang)} (${ref}) مهتم ومفيش متابعة متحددة`, `👍 ${Card.displayName(lead, lang)} (${ref}) is interested but has no follow-up`),
      body: lead.phone_e164 ? `📞 ${Phone.displayPhone(lead.phone_e164)}` : "",
      url: `/app/leads/${ref}`,
      leadId: lead.id
    };
  }
  const lines = leads.slice(0, LINES).map((l) => `• ${Card.refLabel(l.ref)} ${Card.displayName(l, lang)}`);
  if (leads.length > LINES) lines.push(L(broker, `…و${leads.length - LINES} كمان`, `…and ${leads.length - LINES} more`));
  return {
    title: L(broker, `👍 ${leads.length} ليد مهتم ومفيش متابعة متحددة`, `👍 ${leads.length} interested clients with no follow-up`),
    body: lines.join("\n"),
    url: "/app/leads?tab=interested"
  };
}

/** One nudge per interested lead with no open follow-up and no activity for 24 hours (again after new activity). */
async function nudgeInterested(pool, { now = new Date(), limit = BATCH } = {}) {
  const select = async (client) => {
    const { rows } = await client.query(
      `SELECT id, agency_id, assigned_broker_id FROM leads
        WHERE ${Vis.leads("leads")} AND stage = 'interested' AND assigned_broker_id IS NOT NULL AND follow_up_status IS DISTINCT FROM 'open'
          AND last_activity_at <= $1 AND (interest_nudged_at IS NULL OR interest_nudged_at < last_activity_at)
        ORDER BY last_activity_at, id LIMIT $2 FOR UPDATE SKIP LOCKED`,
      [new Date(now.getTime() - INTEREST_QUIET_MS).toISOString(), limit]
    );
    return rows;
  };
  // A stamp, not activity: last_activity_at and version stay.
  const stamp = stampLeads("UPDATE leads SET interest_nudged_at = $2 WHERE id = ANY($1::uuid[]) RETURNING *", now, (a, b) => a.ref - b.ref);
  const r = await sweep(pool, now, { select, stamp, messages: leadMessages(interestMessage, "interest", "interest_nudged_at", now) });
  return { nudged: r.count, brokers: r.brokers };
}

const POST_VIEWING_AFTER_MS = 2 * 3600 * 1000;
const POST_VIEWING_WINDOW_MS = 48 * 3600 * 1000;
const LINK_SILENCE_AFTER_MS = 2 * 3600 * 1000;
const LINK_SILENCE_WINDOW_MS = 24 * 3600 * 1000;

function postViewingMessage(broker, leads) {
  const lang = en(broker) ? "en" : "ar";
  if (leads.length === 1) {
    const lead = leads[0];
    const ref = Card.refLabel(lead.ref);
    const who = `${Card.displayName(lead, lang)} (${ref})`;
    return {
      title: L(broker, `🏠 إيه نتيجة معاينة ${who}؟`, `🏠 How did ${who}'s showing go?`),
      body: L(broker, "اختار المرحلة الجاية (وبعدها تقدر تضيف ملاحظة لو حابب):", "Pick the next stage (you can add a status note right after):"),
      url: `/app/leads/${ref}`,
      leadId: lead.id
    };
  }
  const lines = leads.slice(0, LINES).map((l) => `• ${Card.refLabel(l.ref)} ${Card.displayName(l, lang)}`);
  if (leads.length > LINES) lines.push(L(broker, `…و${leads.length - LINES} كمان`, `…and ${leads.length - LINES} more`));
  return {
    title: L(broker, `🏠 ${leads.length} معاينات خلصت ولسه متسجّلش نتيجتها`, `🏠 ${leads.length} showings waiting for an outcome update`),
    body: lines.join("\n"),
    url: "/app/leads?tab=overdue"
  };
}

/**
 * 2h post-viewing outcome check-in (Phase 4): replaces generic quiet-day reminders for viewings where the broker
 * has not logged any update/note/stage change after `next_follow_up_at`.
 */
/** When the lead's showing is: the open booking, else an open showing follow-up (services/leads.js HOME_SHOWING_AT, alias l). */
async function nudgePostViewing(pool, { now = new Date(), limit = BATCH } = {}) {
  const SHOWING_AT = require("./leads").HOME_SHOWING_AT;
  const select = async (client) => {
    const { rows } = await client.query(
      // The showing's time is its booking (or the showing follow-up): a call set for later keeps the booked showing, and its reminder.
      `SELECT l.id, l.agency_id, l.assigned_broker_id FROM leads l
        WHERE ${Vis.leads("l")}
          AND l.assigned_broker_id IS NOT NULL
          AND l.stage NOT IN ${Stages.CLOSED_SQL}
          AND l.post_viewing_nudged_at IS NULL
          AND ${SHOWING_AT} <= $1
          AND ${SHOWING_AT} > $2
          AND (l.last_activity_at IS NULL OR l.last_activity_at <= ${SHOWING_AT})
        ORDER BY ${SHOWING_AT}, l.id LIMIT $3 FOR UPDATE OF l SKIP LOCKED`,
      [new Date(now.getTime() - POST_VIEWING_AFTER_MS).toISOString(), new Date(now.getTime() - POST_VIEWING_WINDOW_MS).toISOString(), limit]
    );
    return rows;
  };
  // Also stamp interest_nudged_at so nudgeInterested does not double-notify after a viewing.
  const stamp = stampLeads(
    "UPDATE leads SET post_viewing_nudged_at = $2, interest_nudged_at = GREATEST(coalesce(interest_nudged_at, $2), $2) WHERE id = ANY($1::uuid[]) RETURNING *",
    now,
    (a, b) => new Date(a.next_follow_up_at) - new Date(b.next_follow_up_at)
  );
  const r = await sweep(pool, now, { select, stamp, messages: leadMessages(postViewingMessage, "post_view", "post_viewing_nudged_at", now) });
  return { nudged: r.count, brokers: r.brokers };
}

function linkSilenceMessage(broker, leads) {
  const lang = en(broker) ? "en" : "ar";
  if (leads.length === 1) {
    const lead = leads[0];
    const ref = Card.refLabel(lead.ref);
    const who = `${Card.displayName(lead, lang)} (${ref})`;
    return {
      title: L(broker, `👀 ${who} فتح عرضك من ساعتين`, `👀 ${who} opened your unit link 2h ago`),
      body: L(broker, "لسه مفيش تحديث بعد فتح اللينك — كلمه أو حط متابعة:", "No follow-up logged since they opened — reach out or set next step:"),
      url: `/app/leads/${ref}`,
      leadId: lead.id
    };
  }
  const lines = leads.slice(0, LINES).map((l) => `• ${Card.refLabel(l.ref)} ${Card.displayName(l, lang)}`);
  if (leads.length > LINES) lines.push(L(broker, `…و${leads.length - LINES} كمان`, `…and ${leads.length - LINES} more`));
  return {
    title: L(broker, `👀 ${leads.length} ليد فتح عروضك ومفيش تحديث`, `👀 ${leads.length} clients opened links with no update`),
    body: lines.join("\n"),
    url: "/app/leads"
  };
}

/**
 * 2h opened-link silence check (Phase 4): reminds once when a client opened a unit link >= 2h ago and no activity
 * occurred since, skipping leads that already got a recent hot-client alert within 4h.
 */
async function nudgeLinkSilence(pool, { now = new Date(), limit = BATCH } = {}) {
  const after = new Date(now.getTime() - LINK_SILENCE_AFTER_MS).toISOString();
  const winStart = new Date(now.getTime() - LINK_SILENCE_WINDOW_MS).toISOString();
  const hotCooldown = new Date(now.getTime() - 4 * 3600 * 1000).toISOString();
  const select = async (client) => {
    const { rows } = await client.query(
      `SELECT l.id, l.agency_id, l.assigned_broker_id FROM leads l
         JOIN LATERAL (
           SELECT max(e.created_at) AS opened_at FROM lead_events e
            WHERE e.lead_id = l.id AND e.agency_id = l.agency_id AND e.kind = 'share_opened'
              AND e.created_at <= $1 AND e.created_at > $2
         ) so ON so.opened_at IS NOT NULL
        WHERE ${Vis.leads("l")}
          AND l.assigned_broker_id IS NOT NULL
          AND l.stage NOT IN ${Stages.CLOSED_SQL}
          AND (l.link_silence_nudged_at IS NULL OR l.link_silence_nudged_at < so.opened_at)
          AND (l.last_activity_at IS NULL OR l.last_activity_at < so.opened_at)
          AND (l.hot_at IS NULL OR l.hot_at < $3)
        ORDER BY so.opened_at, l.id LIMIT $4 FOR UPDATE OF l SKIP LOCKED`,
      [after, winStart, hotCooldown, limit]
    );
    return rows;
  };
  const stamp = stampLeads("UPDATE leads SET link_silence_nudged_at = $2 WHERE id = ANY($1::uuid[]) RETURNING *", now, (a, b) => a.ref - b.ref);
  const r = await sweep(pool, now, { select, stamp, messages: leadMessages(linkSilenceMessage, "link_silence", "link_silence_nudged_at", now) });
  return { nudged: r.count, brokers: r.brokers };
}

/** Scheduled pass for Cold Call callbacks due at or before `now` (FOR UPDATE SKIP LOCKED, away-broker escalation). */
async function coldCallCallbackSweep(pool, { now = new Date(), limit = BATCH } = {}) {
  const { callSlotSql } = require("./coldCalls");
  const select = async (client) => {
    const { rows } = await client.query(
      `SELECT r.id, r.agency_id, r.assigned_broker_id FROM cold_call_rows r
         JOIN cold_call_sheets s ON s.id = r.sheet_id AND s.agency_id = r.agency_id
        WHERE r.status = 'call_back' AND r.assigned_broker_id IS NOT NULL AND s.status = 'active'
          AND r.callback_at IS NOT NULL AND r.callback_at <= $1 AND r.callback_reminded_at IS NULL
          AND ${callSlotSql("r")} IS NOT NULL
        ORDER BY r.callback_at, r.id LIMIT $2 FOR UPDATE OF r SKIP LOCKED`,
      [now.toISOString(), limit]
    );
    return rows;
  };
  const stamp = stampLeads(`UPDATE cold_call_rows SET callback_reminded_at = $2 WHERE id = ANY($1::uuid[]) RETURNING *, ${callSlotSql("cold_call_rows")} AS call_slot`, now, (a, b) => new Date(a.callback_at) - new Date(b.callback_at));
  const messages = async (client, b, rows) => {
    const first = rows[0];
    const dial = (r) => (r.call_slot === 2 ? r.phone2_e164 : r.phone_e164); // the callable number, not always slot 1
    const who = first.name || Phone.displayPhone(dial(first));
    const msg = (to, title, body) => [to, { kind: "cold_call_callback", dedupeKey: `cc_cb:${first.id}:${to.id}:${now.toISOString().slice(0, 16)}`, title, body, url: `/app/cold-calls/${first.sheet_id}`, urgent: true }];
    if (Rules.awayNow(b, now)) {
      return (await Notifications.managersOf(client, b.agency_id))
        .filter((m) => m.id !== b.id)
        .map((m) => msg(m, L(m, `📞 معاودة اتصال (${rows.length}): ${who} · بدل ${b.name} (إجازة)`, `📞 Cold call callback (${rows.length}): ${who} · for ${b.name} (away)`), L(m, `قوائم المكالمات في انتظار المتابعة.`, `Cold call callback due now.`)));
    }
    return [msg(
      b,
      rows.length === 1
        ? L(b, `📞 ميعاد مكالمة من قائمة المكالمات ${time(first.callback_at, b)}: ${who}`, `📞 Cold call callback at ${time(first.callback_at, b)}: ${who}`)
        : L(b, `📞 ${rows.length} مكالمات من القوائم مستنية ردك`, `📞 ${rows.length} cold call callbacks due`),
      rows.length === 1 ? `📞 ${Phone.displayPhone(dial(first))}` : rows.slice(0, LINES).map((r) => `• ${r.name || Phone.displayPhone(dial(r))}`).join("\n")
    )];
  };
  const r = await sweep(pool, now, { select, stamp, messages });
  return { reminded: r.count, brokers: r.brokers };
}

/** The scheduler job entry (lib/jobs.js). */
const reminderJob = () => ({
  name: "follow_up_reminders",
  everyMs: 60 * 1000,
  run: async ({ pool, now }) => {
    const r = await remindDue(pool, { now });
    const n = await nudgeUntouched(pool, { now });
    const i = await nudgeInterested(pool, { now });
    const pv = await nudgePostViewing(pool, { now });
    const ls = await nudgeLinkSilence(pool, { now });
    const cc = await coldCallCallbackSweep(pool, { now });
    return { counts: { reminded: r.reminded, nudged: n.nudged, interest: i.nudged, postViewing: pv.nudged, linkSilence: ls.nudged, coldCallCallbacks: cc.reminded, brokers: r.brokers + n.brokers + i.brokers + pv.brokers + ls.brokers + cc.brokers } };
  }
});

module.exports = { reminderRecipients, remindDue, nudgeUntouched, nudgeInterested, nudgePostViewing, nudgeLinkSilence, coldCallCallbackSweep, reminderMessage, nudgeMessage, interestMessage, postViewingMessage, linkSilenceMessage, reminderJob };
