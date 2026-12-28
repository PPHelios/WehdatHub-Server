// lib/notifications.js — The notification centre (Q15): one inbox row per event, one channel per delivery
"use strict";

const Credits = require("./credits");
const { MANAGER_ROLES, isCrmOwner } = require("./authz");
const Stages = require("../domain/leadStages");
const WebPushChannel = require("./channels/webpush");
const AppPushChannel = require("./channels/apppush");
const Vis = require("../lib/visibility");
const Policy = require("./notificationPolicy");
const { withTransaction } = require("./db");

// Kinds a broker can route (settings page).
const KINDS = ["assignment", "follow_up", "match", "share_opened", "hot_client", "cold_call_assignment", "cold_call_callback", "manager_alert", "team_activity", "system_alert", "money_activity"];
const KIND_LABELS = {
  money_activity: ["تحصيل وصرف العمولات", "Commission collections and payouts"],
  assignment: ["ليد جديد اتسلملك", "Lead assigned to you"],
  follow_up: ["المتابعات والمعاينات", "Follow-ups and showings"],
  match: ["وحدات مناسبة لليدز بتوعك", "Matches for your clients"],
  share_opened: ["الليد فتح الرابط", "Client opened a link"],
  hot_client: ["ليد مهتم جداً 🔥", "Hot client 🔥"],
  cold_call_assignment: ["شيت أو أرقام من قوائم المكالمات اتسلمتلك", "Cold call sheet or rows assigned"],
  cold_call_callback: ["ميعاد معاودة اتصال (قوائم المكالمات)", "Cold call callback reminder"],
  manager_alert: ["تنبيهات المدير", "Manager alerts"],
  team_activity: ["نشاط فريقك على الليدز", "Your team's lead activity"],
  system_alert: ["تنبيهات التطبيق (أخطاء، ضغط، رصيد، مدفوعات)", "App alerts (errors, spikes, credits, payments)"]
};
// The morning brief and evening digest (services/dailyDigest.js): Telegram first, then push or the inbox; never
// WhatsApp (no notification goes there), because a daily message to every broker is too much.
// The "still available?" questions (services/unitChecks.js) follow the same rule.
const DAILY_KINDS = ["daily_brief", "daily_digest", "unit_check", "onboarding", "place_review", "support_reply"];
const DAILY_LABELS = {
  daily_brief: ["☀️ ملخص يومك", "☀️ Your day"],
  daily_digest: ["🌙 ملخص اليوم", "🌙 Today's digest"],
  unit_check: ["🤔 وحدات محتاجة تأكيد", "🤔 Units to confirm"],
  onboarding: ["👋 خطوتك الجاية", "👋 Your next step"],
  place_review: ["📍 رد على مكان جديد اقترحته", "📍 Answer on a place you suggested"],
  support_reply: ["💬 رد جديد من الدعم الفني", "💬 New reply from Support"]
};
// Which routable kinds each role can receive, so Settings and the manager's per-broker switches list only those.
// Managers: manager alerts; team leads: their team's activity; data entry works on units only (no leads, no alerts).
const COLD_CALL_KINDS = ["cold_call_assignment", "cold_call_callback"];
const BASE_KINDS = ["assignment", "follow_up", "match", "share_opened", "hot_client", "money_activity", ...COLD_CALL_KINDS];
const KINDS_BY_ROLE = {
  broker: BASE_KINDS,
  team_lead: [...BASE_KINDS, "team_activity"],
  manager: [...BASE_KINDS, "manager_alert"],
  owner: [...BASE_KINDS, "manager_alert"],
  admin: [...BASE_KINDS, "manager_alert"],
  data_entry: [...COLD_CALL_KINDS]
};
// The CRM owner (OWNER_BROKER_IDS) is not part of an agency's work: only the app's own alerts reach them.
const CRM_OWNER_KINDS = ["system_alert"];
const SOLO_HIDDEN_KINDS = new Set(["assignment", "cold_call_assignment", "manager_alert"]);
/** The routable kinds this broker can receive (an unknown role gets the plain broker's). */
const kindsFor = (broker) => {
  if (isCrmOwner(broker)) return CRM_OWNER_KINDS;
  const list = KINDS_BY_ROLE[String(broker?.role || "").toLowerCase()] || KINDS_BY_ROLE.broker;
  const solo = broker?.workspace?.mode === "solo" || broker?.workspace?.solo === true;
  return solo ? list.filter((k) => !SOLO_HIDDEN_KINDS.has(k)) : list;
};
/** The daily messages this broker can receive: data entry only gets its onboarding steps. */
const dailyKindsFor = (broker) => (isCrmOwner(broker) ? [] : String(broker?.role || "").toLowerCase() === "data_entry" ? ["onboarding"] : DAILY_KINDS);
const DEFAULT_QUIET = { start: 22, end: 8 };
// The reminder lead times a person may pick (minutes before a call or viewing).
const REMINDER_MINUTES = [30, 60, 120];
const MERGE_WINDOW_MS = 2 * 60 * 1000;
// A failed send is tried MAX_ATTEMPTS times in all; the waits between tries (Telegram's retry_after can make one longer).
const MAX_ATTEMPTS = 3;
const RETRY_DELAYS_MS = [2 * 60 * 1000, 10 * 60 * 1000];
// A row saved but never sent (the server stopped in between) is picked up again after this long.
const STUCK_AFTER_MS = 5 * 60 * 1000;
// Push errors that mean "nothing to send to / not set up", not a failed send.
const QUIET_PUSH_ERRORS = ["not_configured", "no_subscription", "no_device"];
const GROUP_LINES = 5;

const isManager = (b) => MANAGER_ROLES.includes(String(b?.role || "").toLowerCase());

// Notifications go to the website and the phone app only (Haytham, Dec 18): "both" (the default), "web" or "app".
// Telegram is no longer a notification channel; a stored "telegram" choice reads as "both".
const CHANNELS = ["both", "web", "app"];
const channelOf = (value) => (value === "telegram" ? "both" : CHANNELS.includes(value) ? value : null);

/**
 * { channels: { kind: "both"|"web"|"app" }, quiet: { start, end, enabled } } with defaults: a kind not chosen yet goes
 * to both the website and the app. A stored "whatsapp" (an old choice) reads as not chosen yet.
 */
function prefsOf(broker) {
  const p = broker?.notify_prefs || {};
  const channels = {};
  for (const k of KINDS) channels[k] = channelOf(p.channels?.[k]) || "both";
  const q = p.quiet || {};
  const hour = (v, d) => (Number.isInteger(v) && v >= 0 && v <= 23 ? v : d);
  // Kinds a manager switched off for this broker (R3): kept in the inbox, never sent.
  const off = Array.isArray(p.off) ? p.off.filter((k) => typeof k === "string") : [];
  // Lead times (minutes before a call or viewing) the person asked to be reminded at; one hour when none is chosen.
  const reminderMinutes = [...new Set((Array.isArray(p.reminder_minutes) ? p.reminder_minutes : []).filter((m) => REMINDER_MINUTES.includes(m)))].sort((a, b) => a - b);
  return { channels, reminderMinutes: reminderMinutes.length ? reminderMinutes : [60], quiet: { enabled: q.enabled !== false, start: hour(q.start, DEFAULT_QUIET.start), end: hour(q.end, DEFAULT_QUIET.end) }, off };
}

/** The person's own choices, only where they made one: { on?, channel?, frequency? } for the kind. */
function ownChoiceOf(broker, kind) {
  const p = broker?.notify_prefs || {};
  const mine = {};
  if (p.on && typeof p.on[kind] === "boolean") mine.on = p.on[kind];
  if (p.channels && channelOf(p.channels[kind])) mine.channel = channelOf(p.channels[kind]);
  if (p.frequency && Policy.FREQUENCIES.includes(p.frequency[kind])) mine.frequency = p.frequency[kind];
  return mine;
}

/** The effective on/channel/frequency for this person and kind, under an agency policy already loaded. */
function effectiveFrom(policy, broker, kind) {
  const eff = Policy.resolve(policy, ownChoiceOf(broker, kind), kind);
  return { ...eff, channel: channelOf(eff.channel) };
}

/** The effective on/channel/frequency for this person and kind, under the agency's policy. */
async function effectiveFor(pool, broker, kind) {
  const { rows } = await pool.query("SELECT notify_policy FROM agencies WHERE id = $1", [broker.agency_id]);
  return effectiveFrom(Policy.policyOf(rows[0]), broker, kind);
}

/** Cairo wall-clock parts of a moment. */
function cairoParts(now) {
  const f = new Intl.DateTimeFormat("en-GB", { timeZone: "Africa/Cairo", hour12: false, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" });
  const o = Object.fromEntries(f.formatToParts(now).map((x) => [x.type, x.value]));
  return { y: +o.year, m: +o.month, d: +o.day, h: +o.hour % 24, min: +o.minute };
}

function inQuietHours(prefs, now = new Date()) {
  const { enabled, start, end } = prefs.quiet;
  if (!enabled || start === end) return false;
  const h = cairoParts(now).h;
  return start > end ? h >= start || h < end : h >= start && h < end;
}

/** The next moment the quiet hours end (Cairo time). */
function quietEnd(prefs, now = new Date()) {
  const { end } = prefs.quiet;
  // Walk forward in 15-minute steps to the first instant outside quiet hours at the end hour.
  let t = new Date(Math.ceil(now.getTime() / 900000) * 900000);
  for (let i = 0; i < 4 * 26; i++) {
    const p = cairoParts(t);
    if (p.h === end && p.min === 0) return t;
    t = new Date(t.getTime() + 900000);
  }
  return new Date(now.getTime() + 8 * 3600 * 1000);
}

/** One message for a group of rows of the same kind (merged within the window, or released after quiet hours). */
function messageFor(rows, lang) {
  if (rows.length === 1) {
    const r = rows[0];
    // A push leaves our servers (browser vendors' push services): an alert about a client says only its kind (P3).
    // The daily messages name clients too: the push says only what it is.
    const label = (KIND_LABELS[r.kind] || DAILY_LABELS[r.kind] || ["تنبيه", "Notification"])[lang === "en" ? 1 : 0];
    const own = r.push?.title ? r.push : null;
    const base = own || (r.lead_id || r.kind === "cold_call_callback" || DAILY_KINDS.includes(r.kind) ? { title: DAILY_KINDS.includes(r.kind) ? label : `🔔 ${label}`, body: "" } : null);
    // A new lead for its holder carries Call and "I reached them" buttons on the phone (leadButtons below); the text stays private.
    const push = base && r.push?.buttons ? { ...base, buttons: r.push.buttons } : base;
    return { ...(r.id ? { id: String(r.id) } : {}), kind: r.kind, title: r.title, body: r.body, url: r.url, buttons: r.buttons || null, push };
  }
  const en = lang === "en";
  const lines = rows.slice(0, GROUP_LINES).map((r) => `• ${r.title}`);
  if (rows.length > GROUP_LINES) lines.push(en ? `…and ${rows.length - GROUP_LINES} more` : `…و${rows.length - GROUP_LINES} كمان`);
  return {
    kind: rows[0].kind,
    title: en ? `🔔 ${rows.length} notifications` : `🔔 ${rows.length} تنبيهات`,
    body: lines.join("\n"),
    url: "/app/notifications",
    push: { title: en ? `🔔 ${rows.length} notifications` : `🔔 ${rows.length} تنبيهات`, body: "" }
  };
}

/**
 * Delivers rows (one event, or a group) and records how: "web" sends the website push, "app" the phone app's push,
 * "both" (the default) sends both. Each choice sends only where it says; with no push, the inbox alone holds it.
 */
async function deliverRows(pool, broker, rows, { now = new Date(), channel: chosen = null, recovered = false } = {}) {
  const prefs = prefsOf(broker);
  const kind = rows[0].kind;
  const message = messageFor(rows, broker.preferred_lang);
  const wants = channelOf(chosen) || prefs.channels[kind] || "both";
  const ids = rows.map((r) => r.id);
  const attempts = Math.max(0, ...rows.map((r) => Number(r.attempts) || 0)) + 1;
  const canRetry = attempts < MAX_ATTEMPTS;

  let channel = "inbox";
  let reason = "chosen";
  let status = "skipped";
  let lastError = null; // what went wrong, even when the other push still delivered
  let failure = false; // a real send failure (not "nothing to send to") that no push made up for

  const skipped = { ok: false, error: "not_chosen" };
  const web = wants === "app" ? skipped : await WebPushChannel.send(broker, message, { pool }).catch((err) => ({ ok: false, error: `webpush_${err?.code || "error"}`, retryable: true }));
  const app = wants === "web" ? skipped : await AppPushChannel.send(broker, message, { pool }).catch((err) => ({ ok: false, error: `apppush_${err?.code || "error"}`, retryable: true }));
  if (app.ok) [channel, status] = ["apppush", "sent"];
  else if (web.ok) [channel, status] = ["webpush", "sent"];
  const bad = [web, app].filter((p) => p.error && p.error !== "not_chosen" && !QUIET_PUSH_ERRORS.includes(p.error));
  if (bad.length) lastError = bad[0].error;
  if (status !== "sent") {
    reason = "no_push";
    if (bad.length) {
      failure = true;
      if (bad.some((p) => p.retryable) && canRetry) return requeue(pool, broker, ids, { attempts, error: bad[0].error, retryAfter: null, now });
    }
  }
  if (status === "skipped" && failure) [status, reason] = ["failed", "send_failed"];
  else if (status === "sent" && recovered && reason === "chosen") reason = "recovered";

  await pool.query(
    `UPDATE notifications SET channel = $2, reason = CASE WHEN id = $3 THEN $4 ELSE 'merged' END, status = $5,
            delivered_at = $6, deliver_after = NULL, merged_into = CASE WHEN id = $3 THEN NULL ELSE $3::bigint END,
            attempts = $8, last_error = $9
      WHERE id = ANY($1::bigint[]) AND broker_id = $7`,
    [ids, channel, ids[0], reason, status, now.toISOString(), broker.id, attempts, lastError]
  );
  return { channel, reason, status, ids, ...(lastError ? { error: lastError } : {}) };
}

/** A send that failed for a reason that may pass: the rows wait (queued, reason "retry") and deliverDue tries again. */
async function requeue(pool, broker, ids, { attempts, error, retryAfter, now }) {
  const wait = Math.max(RETRY_DELAYS_MS[attempts - 1] ?? RETRY_DELAYS_MS[RETRY_DELAYS_MS.length - 1], Math.min(Number(retryAfter) || 0, 300) * 1000);
  await pool.query(
    `UPDATE notifications SET status = 'queued', reason = 'retry', attempts = $2, last_error = $3, deliver_after = $4
      WHERE id = ANY($1::bigint[]) AND broker_id = $5`,
    [ids, attempts, error, new Date(now.getTime() + wait).toISOString(), broker.id]
  );
  return { status: "queued", reason: "retry", retry: true, attempts, error, ids };
}

/**
 * Writes the inbox row, unsent ('pending'). ON CONFLICT (broker_id, dedupe_key) DO NOTHING: the same event never
 * notifies twice (retries, two servers). → { row } | { duplicate: true } | { skipped: true, reason }
 */
async function insertRow(db, broker, opts, claimedAt) {
  const { kind, dedupeKey, title, body = "", url = null, leadId = null, listingId = null, targetViewingId = null, targetAt = null, targetKind = null, buttons = null, push = null, now = new Date(), urgent = false } = opts;
  if (!broker?.id || !broker.agency_id || !kind || !dedupeKey || !title) throw new Error("notifyBroker: broker, kind, dedupeKey and title are required");
  if (url && !String(url).startsWith("/app/")) throw new Error("notifyBroker: url must be an /app/ path");
  // The CRM owner is no agency member: agency alerts never reach them, only the app's own.
  if (isCrmOwner(broker) && !CRM_OWNER_KINDS.includes(kind)) return { skipped: true, reason: "crm_owner" };
  const targetAtIso = targetAt ? new Date(targetAt).toISOString() : null;
  const ins = await db.query(
    `INSERT INTO notifications (agency_id, broker_id, kind, dedupe_key, title, body, url, lead_id, listing_id, target_viewing_id, target_at, target_kind, created_at, buttons, push, urgent, claimed_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17)
     ON CONFLICT (broker_id, dedupe_key) DO NOTHING RETURNING *`,
    [broker.agency_id, broker.id, kind, dedupeKey, title, String(body).replace(/\x60/g, ""), url, leadId, listingId, targetViewingId, targetAtIso, targetKind, now.toISOString(),
      buttons && JSON.stringify(buttons), push && JSON.stringify(push), Boolean(urgent), claimedAt && claimedAt.toISOString()]
  );
  return ins.rows[0] ? { row: ins.rows[0] } : { duplicate: true };
}

/**
 * The first send of a saved row: switched off, the agency's policy, batching, quiet hours (unless urgent) and the
 * merge window decide; otherwise it is delivered now on one channel (deliverRows).
 */
async function sendRow(pool, broker, row, { now = new Date(), defer = false, recovered = false } = {}) {
  const { kind } = row;
  if (broker.is_active === false) {
    await pool.query("UPDATE notifications SET status = 'skipped', channel = 'inbox' WHERE id = $1", [row.id]);
    return { id: row.id, status: "skipped" };
  }
  const prefs = prefsOf(broker);
  if (prefs.off.includes(kind)) {
    await pool.query("UPDATE notifications SET status = 'skipped', channel = 'inbox', reason = 'switched_off' WHERE id = $1", [row.id]);
    return { id: row.id, status: "skipped", reason: "switched_off" };
  }
  // The agency's policy and the person's own choice (lib/notificationPolicy.js).
  const eff = await effectiveFor(pool, broker, kind);
  if (!eff.enabled) {
    await pool.query("UPDATE notifications SET status = 'skipped', channel = 'inbox', reason = 'policy_off' WHERE id = $1", [row.id]);
    return { id: row.id, status: "skipped", reason: "policy_off" };
  }
  if (eff.frequency !== "immediate") {
    // Batched: waits for its time slot, then goes out with the others of its kind (deliverDue).
    const at = Policy.nextBatchAt(eff.frequency, now);
    await pool.query("UPDATE notifications SET status = 'held', reason = 'batched', deliver_after = $2 WHERE id = $1", [row.id, at.toISOString()]);
    return { id: row.id, held: true, batched: true };
  }
  if (!row.urgent && inQuietHours(prefs, now)) {
    await pool.query("UPDATE notifications SET status = 'held', reason = 'quiet_hours', deliver_after = $2 WHERE id = $1", [row.id, quietEnd(prefs, now).toISOString()]);
    return { id: row.id, held: true };
  }
  if (defer) {
    await pool.query("UPDATE notifications SET status = 'held', deliver_after = $2 WHERE id = $1", [row.id, now.toISOString()]);
    return { id: row.id, held: true };
  }
  const recent = await pool.query(
    `SELECT max(delivered_at) AS last FROM notifications
      WHERE broker_id = $1 AND kind = $2 AND id <> $3 AND status = 'sent' AND delivered_at > $4`,
    [broker.id, kind, row.id, new Date(now.getTime() - MERGE_WINDOW_MS).toISOString()]
  );
  const pending = await pool.query(
    "SELECT min(deliver_after) AS at FROM notifications WHERE broker_id = $1 AND kind = $2 AND status = 'queued' AND id <> $3",
    [broker.id, kind, row.id]
  );
  if (recent.rows[0]?.last || pending.rows[0]?.at) {
    const at = pending.rows[0]?.at ? new Date(pending.rows[0].at) : new Date(new Date(recent.rows[0].last).getTime() + MERGE_WINDOW_MS);
    await pool.query("UPDATE notifications SET status = 'queued', reason = 'merged', deliver_after = $2 WHERE id = $1", [row.id, at.toISOString()]);
    return { id: row.id, queued: true };
  }
  const out = await deliverRows(pool, broker, [row], { now, channel: eff.channel, recovered });
  return { id: row.id, ...out };
}

/** Takes a 'pending' row for sending, unless someone else took it in the last STUCK_AFTER_MS, then sends it. */
async function sendPending(pool, broker, id, { now = new Date(), recovered = false } = {}) {
  const { rows } = await pool.query(
    `UPDATE notifications SET claimed_at = GREATEST($2::timestamptz, clock_timestamp())
      WHERE id = $1 AND status = 'pending' AND (claimed_at IS NULL OR claimed_at < $3) RETURNING *`,
    [id, now.toISOString(), new Date(now.getTime() - STUCK_AFTER_MS).toISOString()]
  );
  return rows[0] ? sendRow(pool, broker, rows[0], { now, recovered }) : null;
}

/**
 * Notifies a broker about one event: saves the row, then sends it (sendRow).
 *
 * @param {Object} opts - { kind, dedupeKey, title, body, url (/app/…), leadId, listingId, buttons, push, now, urgent }
 * @returns {Promise<{ duplicate?: boolean, held?: boolean, queued?: boolean, channel?, reason?, status?, id? }>}
 */
async function notifyBroker(pool, broker, opts) {
  const { now = new Date(), defer = false } = opts;
  const saved = await insertRow(pool, broker, opts, now);
  return saved.row ? sendRow(pool, broker, saved.row, { now, defer }) : saved;
}

/**
 * For jobs that stamp "already reminded": work(client, tell) runs in one transaction, and tell(broker, opts) saves the
 * notification in it, so the stamp and the row are written together or not at all. Sending is after the commit; a row
 * not sent (crash, error) stays 'pending' and deliverDue sends it. → what work returned
 */
async function withOutbox(pool, now, work) {
  const outbox = [];
  const result = await withTransaction(pool, (client) =>
    work(client, async (broker, opts) => {
      const { row } = await insertRow(client, broker, { now, ...opts }, null);
      if (row) outbox.push([broker, row.id]);
    })
  );
  for (const [broker, id] of outbox) {
    // A row undone by a savepoint is not found, so nothing is sent for it.
    await sendPending(pool, broker, id, { now }).catch((err) => console.warn("Notification send failed:", err.message));
  }
  return result;
}

/** One item of a batch inside a transaction: its failure undoes only its own writes. → true when kept */
async function isolated(client, work) {
  await client.query("SAVEPOINT one_item");
  try {
    await work();
    await client.query("RELEASE SAVEPOINT one_item");
    return true;
  } catch (err) {
    await client.query("ROLLBACK TO SAVEPOINT one_item");
    console.warn("Reminder not written:", err.message);
    return false;
  }
}

const BROKER_COLS = "id, agency_id, name, role, is_active, preferred_lang, phone_number, phone_normalized, notify_prefs";

/** Scheduler job: releases held (quiet hours) and queued (merged) notifications that are due, one message per broker and kind. */
async function deliverDue(pool, { now = new Date(), limit = 500 } = {}) {
  const { rows } = await pool.query(
    `SELECT * FROM notifications
      WHERE dismissed_at IS NULL
        AND ((status IN ('held', 'queued') AND deliver_after <= $1) OR (status = 'pending' AND coalesce(claimed_at, created_at) < $3))
      ORDER BY broker_id, kind, created_at LIMIT $2`,
    [now.toISOString(), limit, new Date(now.getTime() - STUCK_AFTER_MS).toISOString()]
  );
  const groups = new Map();
  for (const r of rows) {
    const k = `${r.broker_id}|${r.kind}`;
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(r);
  }
  let delivered = 0;
  let recovered = 0;
  let errors = 0;
  for (const group of groups.values()) {
    try {
      const n = await releaseGroup(pool, group, now);
      delivered += n.delivered;
      recovered += n.recovered;
    } catch (err) {
      // One broker's failure must not stop the rest; the rows stay as they were and are tried again on the next run.
      errors++;
      console.warn("Notification release failed:", err.message);
    }
  }
  return { delivered, groups: groups.size, ...(recovered ? { recovered } : {}), ...(errors ? { errors } : {}) };
}

/** Drops dismissed rows and obsolete bound appointment reminders before releasing held/queued/pending alerts. */
async function filterDeliverable(pool, broker, rows) {
  if (!rows.length) return [];
  const ids = rows.map((r) => r.id);
  const { rows: fresh } = await pool.query(
    `SELECT n.id, n.dismissed_at, n.read_at, n.target_kind, n.target_at, n.target_viewing_id, n.lead_id,
            l.stage AS lead_stage, l.assigned_broker_id AS lead_broker_id, l.follow_up_status,
            l.follow_up_kind, l.next_follow_up_at, l.is_private,
            v.status AS viewing_status, v.starts_at AS viewing_starts_at, v.broker_id AS viewing_broker_id
       FROM notifications n
       LEFT JOIN leads l ON l.id = n.lead_id AND l.agency_id = n.agency_id
       LEFT JOIN viewings v ON v.id = n.target_viewing_id AND v.agency_id = n.agency_id
      WHERE ${Vis.allLeads()} AND n.id = ANY($1::bigint[]) AND n.agency_id = $2`,
    [ids, broker.agency_id]
  );
  const byId = new Map(fresh.map((r) => [String(r.id), r]));
  const dismissedIds = [];
  const obsoleteIds = [];
  const readIds = [];
  const keep = [];
  const mgr = isManager(broker);
  for (const r of rows) {
    const f = byId.get(String(r.id));
    if (!f || f.dismissed_at) {
      dismissedIds.push(r.id);
      continue;
    }
    if (f.read_at) {
      readIds.push(r.id);
      continue;
    }
    if (f.target_kind === "call" && f.target_at) {
      const sameTime = f.next_follow_up_at && new Date(f.next_follow_up_at).getTime() === new Date(f.target_at).getTime();
      const allowed = mgr || f.lead_broker_id === broker.id;
      const valid = f.lead_stage && !Stages.isClosed(f.lead_stage) && f.follow_up_status === "open" && (f.follow_up_kind || "call") === "call" && sameTime && allowed && (!f.is_private || String(broker.role).toLowerCase() === "owner");
      if (!valid) {
        obsoleteIds.push(r.id);
        continue;
      }
    } else if (f.target_kind === "viewing" && f.target_viewing_id && f.target_at) {
      const sameTime = f.viewing_starts_at && new Date(f.viewing_starts_at).getTime() === new Date(f.target_at).getTime();
      const open = ["proposed", "confirmed", "reschedule"].includes(f.viewing_status);
      const allowed = mgr || f.lead_broker_id === broker.id || (!f.lead_broker_id && f.viewing_broker_id === broker.id);
      const valid = open && sameTime && (!f.lead_stage || !Stages.isClosed(f.lead_stage)) && allowed && (!f.is_private || String(broker.role).toLowerCase() === "owner");
      if (!valid) {
        obsoleteIds.push(r.id);
        continue;
      }
    }
    keep.push(r);
  }
  if (dismissedIds.length) {
    await pool.query("UPDATE notifications SET status = 'skipped', channel = 'inbox', reason = 'dismissed', deliver_after = NULL WHERE id = ANY($1::bigint[])", [dismissedIds]);
  }
  if (obsoleteIds.length) {
    await pool.query("UPDATE notifications SET status = 'skipped', channel = 'inbox', reason = 'obsolete', deliver_after = NULL WHERE id = ANY($1::bigint[])", [obsoleteIds]);
  }
  if (readIds.length) {
    await pool.query("UPDATE notifications SET status = 'skipped', channel = 'inbox', reason = 'already_read', deliver_after = NULL WHERE id = ANY($1::bigint[])", [readIds]);
  }
  return keep;
}

/** Releases one broker's due rows of one kind (see deliverDue). → { delivered, recovered } (counts of rows) */
async function releaseGroup(pool, all, now) {
  const none = { delivered: 0, recovered: 0 };
  const b = await pool.query(`SELECT ${BROKER_COLS} FROM brokers WHERE id = $1 AND agency_id = $2`, [all[0].broker_id, all[0].agency_id]);
  const broker = b.rows[0];
  if (!broker || !broker.is_active) {
    await pool.query("UPDATE notifications SET status = 'skipped', channel = 'inbox' WHERE id = ANY($1::bigint[])", [all.map((r) => r.id)]);
    return none;
  }
  const deliverable = await filterDeliverable(pool, broker, all);
  if (!deliverable.length) return none;
  // Held and queued rows go out as plain text, as before; only a never-sent row still carries its buttons and push.
  const group = deliverable.filter((r) => r.status !== "pending").map((r) => ({ ...r, buttons: null, push: null }));
  const pending = deliverable.filter((r) => r.status === "pending");
  const ids = group.map((r) => r.id);
  const out = group.length ? await releaseHeld(pool, broker, group, ids, now) : none;
  let recovered = 0;
  for (const r of pending) {
    const sent = await sendPending(pool, broker, r.id, { now, recovered: true });
    if (sent?.channel) recovered++;
  }
  return { delivered: out.delivered + recovered, recovered };
}

async function releaseHeld(pool, broker, group, ids, now) {
  const none = { delivered: 0 };
  // Still quiet (the broker moved their hours)? Wait for the new end.
  const prefs = prefsOf(broker);
  if (!group.some((r) => r.urgent) && inQuietHours(prefs, now)) {
    await pool.query("UPDATE notifications SET status = 'held', reason = 'quiet_hours', deliver_after = $2 WHERE id = ANY($1::bigint[])", [ids, quietEnd(prefs, now).toISOString()]);
    return none;
  }
  const eff = await effectiveFor(pool, broker, group[0].kind);
  if (!eff.enabled) {
    await pool.query("UPDATE notifications SET status = 'skipped', channel = 'inbox', reason = 'policy_off' WHERE id = ANY($1::bigint[])", [ids]);
    return none;
  }
  const out = await deliverRows(pool, broker, group, { now, channel: eff.channel });
  return { delivered: out.retry ? 0 : group.length };
}

/** The scheduler job entry (lib/jobs.js). */
const deliverJob = () => ({
  name: "notifications",
  everyMs: 60 * 1000,
  run: async ({ pool, now }) => ({ counts: await deliverDue(pool, { now }) })
});

/** Every active manager of an agency: roles admin, manager and the agency owner (MANAGER_ROLES), each once. */
async function managersOf(pool, agencyId) {
  const { rows } = await pool.query(`SELECT ${BROKER_COLS}, email, telegram_chat_id FROM brokers WHERE agency_id = $1 AND is_active AND lower(role) = ANY($2::text[])`, [agencyId, MANAGER_ROLES]);
  return rows;
}

/** Active brokers of an agency with one of the given roles (lower case). */
async function brokersWithRoles(pool, agencyId, roles) {
  const { rows } = await pool.query(`SELECT ${BROKER_COLS} FROM brokers WHERE agency_id = $1 AND is_active AND lower(role) = ANY($2::text[])`, [agencyId, roles]);
  return rows;
}

/**
 * The agency's AI credits reached 80% or 100% this month: managers and the owner hear once a month per level, with
 * what still works without credits (lib/aiBlock.js says the same when a call is refused).
 */
async function aiCreditWarning(pool, agencyId, { level, used, limit, now = new Date() }) {
  const month = Credits.monthKey(now);
  for (const m of await managersOf(pool, agencyId)) {
    const en = m.preferred_lang === "en";
    const owner = String(m.role || "").toLowerCase() === "owner";
    const next = level >= 100
      ? (en ? "AI buttons are off until the 1st. Forms, imports, the quick reader and search still work." : "أزرار الذكاء الاصطناعي واقفة لحد أول الشهر. الفورم والتحميل والقراءة السريعة والبحث شغالين.")
      : (en ? "Close to the limit." : "قربنا من الحد.");
    await notifyBroker(pool, m, {
      kind: "manager_alert",
      dedupeKey: `ai_credits_warn:${month}:${level}`,
      title: en ? `🤖 AI credits: ${level}% used` : `🤖 رصيد الذكاء الاصطناعي: اتصرف ${level}%`,
      body: `${en ? `${used} of ${limit} this month.` : `${used} من ${limit} الشهر الحالي.`} ${next}`,
      url: "/app/usage",
      now
    });
  }
}

/* ---------------------------------------------------------------------- */
/* Inbox and log (website)                                                 */
/* ---------------------------------------------------------------------- */

/**
 * SQL (notifications n, leads l): false for a bound appointment reminder whose appointment was done, moved, cancelled or
 * handed on. The row stays (the log keeps it, an undo brings it back); it only leaves the inbox and the unread count.
 * The same rules as filterDeliverable. Unbound rows always pass.
 */
function stillCurrent(broker) {
  const mgr = isManager(broker);
  return `(n.target_kind IS NULL OR n.target_at IS NULL
    OR (n.target_kind = 'call' AND (l.follow_up_status = 'open' AND COALESCE(l.follow_up_kind, 'call') = 'call' AND l.next_follow_up_at = n.target_at
        AND l.stage NOT IN ${Stages.CLOSED_SQL}${mgr ? "" : " AND l.assigned_broker_id = n.broker_id"}) IS TRUE)
    OR (n.target_kind = 'viewing' AND (n.target_viewing_id IS NULL OR EXISTS (SELECT 1 FROM viewings cv WHERE cv.id = n.target_viewing_id AND cv.agency_id = n.agency_id
        AND cv.status IN ('proposed', 'confirmed', 'reschedule') AND cv.starts_at = n.target_at AND (l.stage IS NULL OR l.stage NOT IN ${Stages.CLOSED_SQL})${mgr ? "" : " AND (l.assigned_broker_id = n.broker_id OR (l.assigned_broker_id IS NULL AND cv.broker_id = n.broker_id))"}))))`;
}

async function listInbox(pool, broker, { limit = 20, offset = 0, unread = false } = {}) {
  const { rows } = await pool.query(
    `SELECT n.id, n.kind, n.title, n.body, n.url, n.created_at, n.read_at, n.channel, n.status,
            n.target_viewing_id, n.target_at, n.target_kind,
            CASE WHEN n.target_kind = 'call' THEN substring(n.dedupe_key FROM '^fu:ev:([0-9]+):') ELSE NULL END AS target_event_id,
            CASE
              WHEN n.target_kind = 'call' AND n.target_at IS NOT NULL
                   AND n.dedupe_key ~ '^fu:ev:[0-9]+:'
                   AND substring(n.dedupe_key FROM '^fu:ev:([0-9]+):') = ev.id::text
                   AND l.follow_up_status = 'open' AND COALESCE(l.follow_up_kind, 'call') = 'call'
                   AND l.next_follow_up_at = n.target_at AND l.assigned_broker_id = n.broker_id
                THEN l.ref
              WHEN n.target_kind = 'viewing' AND n.target_viewing_id IS NOT NULL AND n.target_at IS NOT NULL
                   AND v.status IN ('proposed', 'confirmed', 'reschedule') AND v.starts_at = n.target_at
                   AND (l.assigned_broker_id = n.broker_id OR (l.assigned_broker_id IS NULL AND v.broker_id = n.broker_id))
                THEN l.ref
              ELSE NULL
            END AS follow_up_ref,
            CASE
              WHEN (n.target_kind = 'call' AND n.target_at IS NOT NULL
                    AND n.dedupe_key ~ '^fu:ev:[0-9]+:'
                    AND substring(n.dedupe_key FROM '^fu:ev:([0-9]+):') = ev.id::text
                    AND l.follow_up_status = 'open' AND COALESCE(l.follow_up_kind, 'call') = 'call'
                    AND l.next_follow_up_at = n.target_at AND l.assigned_broker_id = n.broker_id)
                OR (n.target_kind = 'viewing' AND n.target_viewing_id IS NOT NULL AND n.target_at IS NOT NULL
                    AND v.status IN ('proposed', 'confirmed', 'reschedule') AND v.starts_at = n.target_at
                    AND (l.assigned_broker_id = n.broker_id OR (l.assigned_broker_id IS NULL AND v.broker_id = n.broker_id)))
                THEN l.phone_e164
              ELSE NULL
            END AS target_phone,
            (l.id IS NOT NULL) AS has_lead, l.assigned_broker_id AS lead_broker_id,
            (u.id IS NOT NULL) AS has_unit, u.broker_id AS unit_broker_id
       FROM notifications n LEFT JOIN leads l ON l.id = n.lead_id AND l.agency_id = n.agency_id
            LEFT JOIN listings u ON u.id = n.listing_id AND u.agency_id = n.agency_id
            LEFT JOIN viewings v ON v.id = n.target_viewing_id AND v.agency_id = n.agency_id
            LEFT JOIN LATERAL (
              SELECT e.id FROM lead_events e
               WHERE e.agency_id = n.agency_id AND e.lead_id = n.lead_id
                 AND e.kind = 'follow_up_set' AND e.undone_at IS NULL
                 AND COALESCE(e.data->>'independent', 'false') <> 'true'
               ORDER BY e.id DESC LIMIT 1
            ) ev ON n.target_kind = 'call' AND n.lead_id IS NOT NULL
      WHERE ${Vis.leads("l")} AND n.broker_id = $1 AND n.agency_id = $2 AND n.dismissed_at IS NULL AND ${stillCurrent(broker)}${unread ? " AND n.read_at IS NULL" : ""} ORDER BY n.created_at DESC, n.id DESC LIMIT $3 OFFSET $4`,
    [broker.id, broker.agency_id, limit + 1, offset]
  );
  return { rows: rows.slice(0, limit), more: rows.length > limit };
}

// A manager's inbox splits into "mine" (the related lead or unit is theirs, or nothing is related) and "agency"; shared by the app and the website.
const scopeOf = (r, broker) => (!r.has_lead && !r.has_unit) || r.lead_broker_id === broker.id || r.unit_broker_id === broker.id ? "mine" : "agency";

async function unreadCount(pool, broker) {
  const { rows } = await pool.query(
    `SELECT count(*)::int AS n FROM notifications n LEFT JOIN leads l ON l.id = n.lead_id AND l.agency_id = n.agency_id
      WHERE ${Vis.leads("l")} AND n.broker_id = $1 AND n.agency_id = $2 AND n.read_at IS NULL AND n.dismissed_at IS NULL AND ${stillCurrent(broker)}`,
    [broker.id, broker.agency_id]
  );
  return rows[0].n;
}

/**
 * Read on one device clears the others: after a read or a delete, the broker's phones get a quiet message with the
 * unread count (the app clears its tray at 0 and sets the icon number). The website clears its own on the next page.
 * Best effort: a failure never blocks the read.
 */
async function syncRead(pool, broker) {
  const unread = await unreadCount(pool, broker);
  return AppPushChannel.sendQuiet(broker, { unread }, { pool });
}
const syncReadQuietly = (pool, broker) => syncRead(pool, broker).catch((err) => console.warn("Read sync failed:", err.message));

/** Deletes (hides from the inbox) one notification (id) or all ("all"); only the broker's own. Deleted ones also count as read. */
async function dismiss(pool, broker, id) {
  if (id === "all") {
    await pool.query("UPDATE notifications SET dismissed_at = NOW(), read_at = COALESCE(read_at, NOW()) WHERE broker_id = $1 AND agency_id = $2 AND dismissed_at IS NULL", [broker.id, broker.agency_id]);
    await syncReadQuietly(pool, broker);
    return true;
  }
  const r = await pool.query("UPDATE notifications SET dismissed_at = NOW(), read_at = COALESCE(read_at, NOW()) WHERE id = $1 AND broker_id = $2 AND agency_id = $3 AND dismissed_at IS NULL RETURNING id", [Number(id) || 0, broker.id, broker.agency_id]);
  if (r.rowCount > 0) await syncReadQuietly(pool, broker);
  return r.rowCount > 0;
}

/** Marks one notification (id) or all ("all") as read; only the broker's own. */
async function markRead(pool, broker, id) {
  if (id === "all") {
    const all = await pool.query("UPDATE notifications SET read_at = NOW() WHERE broker_id = $1 AND agency_id = $2 AND read_at IS NULL", [broker.id, broker.agency_id]);
    if (all.rowCount > 0) await syncReadQuietly(pool, broker);
    return true;
  }
  const r = await pool.query("UPDATE notifications SET read_at = COALESCE(read_at, NOW()) WHERE id = $1 AND broker_id = $2 AND agency_id = $3 AND read_at IS NULL RETURNING url", [Number(id) || 0, broker.id, broker.agency_id]);
  if (r.rows[0]) {
    await syncReadQuietly(pool, broker);
    return r.rows[0];
  }
  // Already read: still the broker's own? Give the link back, with nothing to sync.
  const again = await pool.query("SELECT url FROM notifications WHERE id = $1 AND broker_id = $2 AND agency_id = $3", [Number(id) || 0, broker.id, broker.agency_id]);
  return again.rows[0] || null;
}

/** The agency's notification log (managers): who got what, on which channel, why, and whether it went out. */
async function agencyLog(pool, manager, { limit = 50, offset = 0, brokerId = null, from = null, to = null } = {}) {
  if (!isManager(manager)) return null;
  const { rows } = await pool.query(
    `SELECT n.id, n.kind, n.title, n.created_at, n.channel, n.reason, n.status, n.delivered_at, b.name AS broker_name
       FROM notifications n JOIN brokers b ON b.id = n.broker_id AND b.agency_id = n.agency_id
      WHERE n.agency_id = $1 AND ($2::uuid IS NULL OR n.broker_id = $2)
        AND ($5::timestamptz IS NULL OR n.created_at >= $5) AND ($6::timestamptz IS NULL OR n.created_at < $6)
      ORDER BY n.created_at DESC, n.id DESC LIMIT $3 OFFSET $4`,
    [manager.agency_id, brokerId, limit + 1, offset, from, to]
  );
  return { rows: rows.slice(0, limit), more: rows.length > limit };
}

/** The people the notification log can be filtered by: the agency's brokers (managers only). */
async function people(pool, manager) {
  if (!isManager(manager)) return [];
  const { rows } = await pool.query("SELECT id, name FROM brokers WHERE agency_id = $1 ORDER BY name, id", [manager.agency_id]);
  return rows;
}

/** Saves a broker's notification preferences (validated). */
/** The broker's latest inbox rows of one kind (the CRM owner's home lists their app alerts). */
async function recentOfKind(pool, broker, kind, limit = 8) {
  const { rows } = await pool.query(
    "SELECT id, title, created_at FROM notifications WHERE broker_id = $1 AND agency_id = $2 AND kind = $3 ORDER BY created_at DESC LIMIT $4",
    [broker.id, broker.agency_id, kind, Math.min(Math.max(Number(limit) || 8, 1), 50)]
  );
  return rows;
}

/**
 * Whether this person may set one field (on / channel / frequency) of one kind to this value: null when allowed, else
 * "locked" (the office fixed it, or an urgent kind's on/frequency). The website and the app use the
 * same check, so the app never shows a choice that sending would ignore.
 */
function refusal(policy, broker, kind, field, value) {
  const eff = Policy.resolve(policy, ownChoiceOf(broker, kind), kind);
  if (eff.lockedFields.includes(field) || (Policy.isUrgent(kind) && field !== "channel")) return "locked";
  return null;
}

/** The same choices with every refused one dropped (a refused one keeps what was stored), then saved: one save for web and app. */
async function saveChoices(pool, broker, input = {}) {
  const { rows } = await pool.query("SELECT notify_policy FROM agencies WHERE id = $1", [broker.agency_id]);
  const policy = Policy.policyOf(rows[0]);
  const keep = (field, values = {}) => Object.fromEntries(Object.entries(values).filter(([kind, v]) => !refusal(policy, broker, kind, field, v)));
  return savePrefs(pool, broker, { ...input, channels: keep("channel", input.channels), on: keep("on", input.on), frequency: keep("frequency", input.frequency) });
}

async function savePrefs(pool, broker, { channels = {}, quiet = {}, reminderMinutes = undefined, on = {}, frequency = {} }) {
  const clean = { channels: {}, quiet: {} };
  // Each person's own on/off and frequency per kind; the kinds not posted keep what they had.
  clean.on = { ...(broker?.notify_prefs?.on || {}), ...Object.fromEntries(Object.entries(on).filter(([, v]) => typeof v === "boolean")) };
  clean.frequency = { ...(broker?.notify_prefs?.frequency || {}), ...Object.fromEntries(Object.entries(frequency).filter(([, v]) => Policy.FREQUENCIES.includes(v))) };
  if (Array.isArray(reminderMinutes)) {
    const picked = [...new Set(reminderMinutes.map(Number).filter((m) => REMINDER_MINUTES.includes(m)))].sort((a, b) => a - b);
    clean.reminder_minutes = picked.length ? picked : [60];
  }
  // Only the kinds this role receives are set from the form; the others keep what they had.
  const mine = kindsFor(broker);
  const had = broker?.notify_prefs?.channels || {};
  for (const k of KINDS) {
    // A channel the manager fixed is not in the form (disabled); the person's own stored choice is kept as it was.
    // Never posted and never stored: leave it unset so the default (both) still applies.
    if (mine.includes(k) && k in channels) clean.channels[k] = channelOf(channels[k]) || channelOf(had[k]) || "both";
    else if (channelOf(had[k])) clean.channels[k] = channelOf(had[k]);
  }
  const hour = (v, d) => {
    const n = Number(v);
    return Number.isInteger(n) && n >= 0 && n <= 23 ? n : d;
  };
  clean.quiet = { enabled: quiet.enabled !== false && quiet.enabled !== "off", start: hour(quiet.start, DEFAULT_QUIET.start), end: hour(quiet.end, DEFAULT_QUIET.end) };
  // The managers' switches ("off", R3) stay as they are.
  // Merged into what is stored: the managers' switches (off) and the other keys stay as they are.
  await pool.query("UPDATE brokers SET notify_prefs = coalesce(notify_prefs, '{}'::jsonb) || $3::jsonb WHERE id = $1 AND agency_id = $2", [
    broker.id,
    broker.agency_id,
    JSON.stringify(clean)
  ]);
  return clean;
}

/** Push subscriptions (from the browser's PushManager). */
async function savePushSubscription(pool, broker, sub, userAgent = "", sid = null) {
  const endpoint = String(sub?.endpoint || "");
  const p256dh = String(sub?.keys?.p256dh || "");
  const auth = String(sub?.keys?.auth || "");
  if (!/^https:\/\/\S{10,2000}$/.test(endpoint) || !/^[A-Za-z0-9_-]{20,200}$/.test(p256dh) || !/^[A-Za-z0-9_-]{8,100}$/.test(auth)) return false;
  // An endpoint belongs to one browser: re-subscribing moves it to whoever is signed in there now.
  await pool.query(
    `INSERT INTO push_subscriptions (broker_id, agency_id, endpoint, p256dh, auth, user_agent, session_hash)
     VALUES ($1, $2, $3, $4, $5, $6, $7)
     ON CONFLICT (endpoint) DO UPDATE SET broker_id = EXCLUDED.broker_id, agency_id = EXCLUDED.agency_id,
       p256dh = EXCLUDED.p256dh, auth = EXCLUDED.auth, user_agent = EXCLUDED.user_agent, session_hash = EXCLUDED.session_hash, failed_count = 0`,
    [broker.id, broker.agency_id, endpoint, p256dh, auth, String(userAgent).slice(0, 200), require("./webAuth").sessionHash(sid)]
  );
  return true;
}

async function removePushSubscription(pool, broker, endpoint) {
  await pool.query("DELETE FROM push_subscriptions WHERE broker_id = $1 AND agency_id = $2 AND endpoint = $3", [broker.id, broker.agency_id, String(endpoint || "")]);
}

async function pushCount(pool, broker) {
  const { rows } = await pool.query(`SELECT count(*)::int AS n FROM push_subscriptions p WHERE p.broker_id = $1 AND p.agency_id = $2 AND ${require("./liveSession").liveSession("p")}`, [broker.id, broker.agency_id]);
  return rows[0].n;
}

/**
 * The phone buttons for a new lead sent to the person who holds it: Call and "I reached them". Only the lead's ref and
 * the button words go to the phone; the client's name and number never leave in a push.
 */
function leadButtons(broker, lead) {
  const ar = broker?.preferred_lang !== "en";
  return { kind: "lead", ref: String(lead.ref), call: ar ? "اتصل" : "Call", reached: ar ? "كلّمته" : "I reached them" };
}

module.exports = { leadButtons, aiCreditWarning,
  refusal,
  saveChoices,
  brokersWithRoles,
  ownChoiceOf,
  effectiveFor,
  effectiveFrom,
  KINDS,
  CHANNELS,
  KINDS_BY_ROLE,
  kindsFor,
  dailyKindsFor,
  KIND_LABELS,
  DAILY_KINDS,
  DAILY_LABELS,
  DEFAULT_QUIET,
  MERGE_WINDOW_MS,
  prefsOf,
  REMINDER_MINUTES,
  inQuietHours,
  quietEnd,
  messageFor,
  deliverRows,
  syncRead,
  notifyBroker,
  withOutbox,
  isolated,
  deliverDue,
  deliverJob,
  managersOf,
  listInbox,
  unreadCount,
  scopeOf,
  markRead,
  dismiss,
  agencyLog,
  people,
  savePrefs,
  recentOfKind,
  savePushSubscription,
  removePushSubscription,
  pushCount
};
