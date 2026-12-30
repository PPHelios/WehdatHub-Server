// services/onboarding.js — A new broker's first week: the first steps list (open until done or closed, and again from Settings), the bot's one-time hints after
// the first unit, search and lead, the day 1/3/7 nudges (the first step still missing, Telegram or the website only,
// never WhatsApp), a "talk to a person" link to the owner, and the owner's list of brokers who are stuck.
"use strict";

const O = require("../domain/onboarding");
const Checklist = require("../domain/checklist");
const Tips = require("../domain/tips");
const TgLink = require("../lib/tgLink");
const Notifications = require("../lib/notifications");
const UsageLog = require("../lib/usageLog");
const { cairoDay } = require("../lib/opsDaily");
const { isDataEntry, isCrmOwner } = require("../lib/authz");
const { getConfig } = require("../config");
const Vis = require("../lib/visibility");

const DAY = 86400000;
const langOf = (b) => (b?.preferred_lang === "en" ? "en" : "ar");
const shouldLog = (b) => Boolean(b && !b.test_real && !b.view_of && !b.sample_of);

/** What each step's tick is read from ($1 agency, $2 broker). A solo or team owner's unit, lead, link and showing count for the whole account. */
const DONE_SQL = {
  unit: (own) => `EXISTS (SELECT 1 FROM listings l WHERE ${Vis.allUnits()} AND l.agency_id = $1${own ? " AND l.broker_id = $2" : ""})`,
  import: () => "EXISTS (SELECT 1 FROM usage_events u WHERE u.agency_id = $1 AND u.broker_id = $2 AND u.event IN ('wa_import_add', 'wa_import_bulk'))",
  lead: (own) => `EXISTS (SELECT 1 FROM leads d WHERE ${Vis.allLeads()} AND d.agency_id = $1${own ? " AND (d.assigned_broker_id = $2 OR d.created_by_broker_id = $2)" : ""})`,
  share: (own) => `EXISTS (SELECT 1 FROM share_links s WHERE s.agency_id = $1${own ? " AND s.broker_id = $2" : ""})`,
  showing: (own) => `EXISTS (SELECT 1 FROM viewings v WHERE v.agency_id = $1${own ? " AND v.broker_id = $2" : ""})`,
  invite: () => "(EXISTS (SELECT 1 FROM brokers x WHERE x.agency_id = $1 AND x.id <> $2) OR EXISTS (SELECT 1 FROM team_invites i WHERE i.agency_id = $1))",
  assign: () => "EXISTS (SELECT 1 FROM lead_events e WHERE e.agency_id = $1 AND e.broker_id = $2 AND e.kind = 'assigned')",
  call: () => "EXISTS (SELECT 1 FROM lead_events e WHERE e.agency_id = $1 AND e.broker_id = $2 AND e.kind = 'contacted' AND e.undone_at IS NULL)",
  search: () => `(EXISTS (SELECT 1 FROM search_log q WHERE q.agency_id = $1 AND q.broker_id = $2)
    OR EXISTS (SELECT 1 FROM usage_events u WHERE u.agency_id = $1 AND u.broker_id = $2 AND u.event IN ('ask', 'search', 'voice_search', 'assistant_query_run')))`,
  photos: (own) => `EXISTS (SELECT 1 FROM listing_images i JOIN listings l ON l.id = i.listing_id WHERE ${Vis.allUnits()} AND i.agency_id = $1${own ? " AND l.broker_id = $2" : ""})`,
  fx_rates: () => "EXISTS (SELECT 1 FROM agencies a WHERE a.id = $1 AND jsonb_typeof(a.crm_settings->'fx') = 'object' AND EXISTS (SELECT 1 FROM jsonb_each_text(a.crm_settings->'fx') kv WHERE kv.value IS NOT NULL AND kv.value <> ''))",
  notifications: () => `(EXISTS (SELECT 1 FROM push_subscriptions ps WHERE ps.broker_id = $2) OR EXISTS (SELECT 1 FROM device_tokens dt WHERE dt.broker_id = $2))`
};

/** Readiness flags and most recent shareable unit code, shared between checklist gating and daily tips. */
async function readinessOf(db, broker, now = new Date()) {
  const { rows } = await db.query(
    `SELECT
       (SELECT count(*)::int FROM listings l WHERE ${Vis.allUnits()} AND l.agency_id = $1 AND l.status = 'active') AS unit_count,
       EXISTS (SELECT 1 FROM listings l WHERE ${Vis.allUnits()} AND l.agency_id = $1 AND l.status = 'active' AND l.listing_type = 'sale') AS has_unit_for_sale,
       EXISTS (SELECT 1 FROM listings l WHERE ${Vis.allUnits()} AND l.agency_id = $1 AND l.status = 'active' AND NOT EXISTS (SELECT 1 FROM listing_images i WHERE i.listing_id = l.id)) AS has_missing_photos,
       EXISTS (SELECT 1 FROM listings l WHERE ${Vis.allUnits()} AND l.agency_id = $1 AND l.status = 'active' AND (l.price_value IS NULL OR l.area_value IS NULL OR (COALESCE(NULLIF(l.location_name, ''), NULLIF(l.location, ''), NULLIF(l.district, ''), '') = ''))) AS has_missing_details,
       (SELECT l.code FROM listings l WHERE ${Vis.allUnits()} AND l.agency_id = $1 AND l.status = 'active' ORDER BY l.created_at DESC LIMIT 1) AS first_unit_code,
       EXISTS (SELECT 1 FROM leads d WHERE ${Vis.allLeads()} AND d.agency_id = $1) AS has_lead,
       EXISTS (SELECT 1 FROM leads d WHERE ${Vis.allLeads()} AND d.agency_id = $1 AND d.assigned_broker_id IS NULL) AS has_unassigned,
       EXISTS (SELECT 1 FROM leads d WHERE ${Vis.allLeads()} AND d.agency_id = $1 AND d.next_follow_up_at IS NOT NULL AND d.next_follow_up_at < $3 AND COALESCE(d.stage, '') NOT IN ('won', 'lost', 'closed', 'archived')) AS has_overdue,
       EXISTS (SELECT 1 FROM unit_owners o WHERE o.agency_id = $1) AS has_owner,
       (SELECT count(*)::int FROM brokers x WHERE x.agency_id = $1 AND x.is_active) AS broker_count,
       EXISTS (SELECT 1 FROM agencies a WHERE a.id = $1 AND NULLIF(a.logo_url, '') IS NOT NULL) AS has_logo,
       EXISTS (SELECT 1 FROM agencies a WHERE a.id = $1 AND jsonb_typeof(a.crm_settings->'fx') = 'object' AND EXISTS (SELECT 1 FROM jsonb_each_text(a.crm_settings->'fx') kv WHERE kv.value IS NOT NULL AND kv.value <> '')) AS has_fx_rates,
       EXISTS (SELECT 1 FROM brokers b WHERE b.id = $2 AND NULLIF(b.avatar_path, '') IS NOT NULL) AS has_avatar,
       (EXISTS (SELECT 1 FROM push_subscriptions ps WHERE ps.broker_id = $2) OR EXISTS (SELECT 1 FROM device_tokens dt WHERE dt.broker_id = $2)) AS has_notifications
     WHERE $1::uuid IS NOT NULL AND $2::uuid IS NOT NULL`,
    [broker.agency_id, broker.id, now.toISOString()]
  );
  const r = rows[0] || {};
  return {
    firstUnitCode: r.first_unit_code || null,
    ready: {
      has_unit: Number(r.unit_count || 0) >= 1,
      has_units_2: Number(r.unit_count || 0) >= 2,
      has_unit_for_sale: Boolean(r.has_unit_for_sale),
      has_missing_photos: Boolean(r.has_missing_photos),
      missing_details: Boolean(r.has_missing_details),
      has_missing_details: Boolean(r.has_missing_details),
      has_lead: Boolean(r.has_lead),
      unassigned: Boolean(r.has_unassigned),
      overdue: Boolean(r.has_overdue),
      has_owner: Boolean(r.has_owner),
      has_brokers_2: Number(r.broker_count || 0) >= 2,
      no_logo: !r.has_logo,
      no_fx_rates: !r.has_fx_rates,
      no_avatar: !r.has_avatar,
      no_notifications: !r.has_notifications
    }
  };
}

/** The person's own list with what they have done (domain/checklist.js build()), whether it is open or not. */
async function listOf(db, broker, { state, telegramOn, now = new Date() }) {
  const kind = Checklist.kindOf(broker);
  const mode = broker?.workspace?.mode;
  const own = !["solo", "owner"].includes(kind);
  // A step's first step is read too, so it can say which page opens.
  const ids = [...new Set(Checklist.idsFor(kind, mode).flatMap((id) => [id, Checklist.STEPS[id].needs]).filter(Boolean))];
  const asked = ids.filter((id) => DONE_SQL[id]);
  // For a manager, any lead of the agency is one they can assign.
  const sql = asked.map((id) => `${DONE_SQL[id](own && !(kind === "manager" && id === "lead"))} AS "${id}"`).join(", ");
  const [doneRow, { ready, firstUnitCode }] = await Promise.all([
    asked.length ? db.query(`SELECT ${sql} WHERE $1::uuid IS NOT NULL AND $2::uuid IS NOT NULL`, [broker.agency_id, broker.id]).then((res) => res.rows[0] || {}) : {},
    readinessOf(db, broker, now)
  ]);
  const done = { ...doneRow };
  for (const id of ids) if (Checklist.isSeenStep(id)) done[id] = Boolean(done[id] || state.steps?.[id]);
  if (done.call) done.lead_open = true;
  return Checklist.build({ kind, mode, done, telegram: Boolean(telegramOn && !state.telegram), ready, firstUnitCode }, langOf(broker));
}

async function stateOf(db, brokerId) {
  const { rows } = await db.query("SELECT onboarding, telegram_chat_id FROM brokers WHERE id = $1", [brokerId]);
  return rows[0] ? { ...(rows[0].onboarding || {}), telegram: Boolean(rows[0].telegram_chat_id) } : null;
}

/**
 * The first steps for this person: { open, reopened, steps, done, total, next, finished }. Closed ({ open: false }) once
 * they close it or finish it; opening it again from Settings shows it until they close it. The app owner has none.
 */
async function checklistFor(pool, broker, now = new Date()) {
  if (!broker?.agency_id || broker.sample_of || isCrmOwner(broker)) return { open: false };
  const state = await stateOf(pool, broker.id);
  if (!state || (state.welcome && !state.reopened)) return { open: false };
  const { telegram: telegramOn } = await require("./signinChannels").channels(pool);
  const list = await listOf(pool, broker, { state, telegramOn, now });
  if (list.finished && !state.reopened) {
    // Finished: said once, then closed, so Home stops asking the database about it. Not while looking at someone else's account.
    if (!broker.test_real && !broker.view_of) await closeWelcome(pool, broker, now);
    return { open: false, ...list };
  }
  return { open: true, reopened: Boolean(state.reopened), ...list };
}

async function closeWelcome(pool, broker, now = new Date(), { channel = "web" } = {}) {
  await pool.query("UPDATE brokers SET onboarding = (onboarding || jsonb_build_object('welcome', $2::text)) - 'reopened' WHERE id = $1", [broker.id, now.toISOString()]);
  if (shouldLog(broker)) {
    UsageLog.recordQuiet(pool, { agencyId: broker.agency_id, brokerId: broker.id, channel, events: [{ event: "checklist_closed", ok: true, ms: null, meta: { role: broker.role || "broker" } }] });
  }
}

/** "First steps" in Settings: the list is back on Home until they close it. */
async function reopen(pool, broker, now = new Date(), { channel = "web" } = {}) {
  await pool.query("UPDATE brokers SET onboarding = onboarding || jsonb_build_object('reopened', $2::text) WHERE id = $1", [broker.id, now.toISOString()]);
  if (shouldLog(broker)) {
    UsageLog.recordQuiet(pool, { agencyId: broker.agency_id, brokerId: broker.id, channel, events: [{ event: "checklist_reopened", ok: true, ms: null, meta: { role: broker.role || "broker" } }] });
  }
}

/** A step that opening its page ticks (Checklist.isSeenStep). Another id changes nothing. */
async function markSeen(pool, broker, step, now = new Date(), { channel = "web" } = {}) {
  if (!Checklist.isSeenStep(step)) return false;
  await pool.query(
    "UPDATE brokers SET onboarding = jsonb_set(onboarding, '{steps}', COALESCE(onboarding->'steps', '{}'::jsonb) || jsonb_build_object($2::text, $3::text)) WHERE id = $1",
    [broker.id, step, now.toISOString()]
  );
  if (shouldLog(broker)) {
    UsageLog.recordQuiet(pool, {
      agencyId: broker.agency_id,
      brokerId: broker.id,
      channel,
      events: [
        { event: "checklist_step_tapped", ok: true, ms: null, meta: { part: step, role: broker.role || "broker" } },
        { event: "checklist_step_done", ok: true, ms: null, meta: { part: step, role: broker.role || "broker" } }
      ]
    });
  }
  return true;
}

/** Daily unused-feature tips shown on Home only after First Steps closes. */
async function tipsFor(pool, broker, { checklistOpen = false, channel = "web", now = new Date() } = {}) {
  if (!broker?.agency_id || broker.sample_of || isCrmOwner(broker)) return { open: false, paused: false, skips: 0, items: [], index: 0 };
  const state = await stateOf(pool, broker.id);
  if (!state) return { open: false, paused: false, skips: 0, items: [], index: 0 };
  const tipState = state.tips || {};
  const today = cairoDay(now);
  const { ready, firstUnitCode } = await readinessOf(pool, broker, now);
  // Check which tracked features this broker already used in the last 180 days so we never nag about them.
  const { rows: usedRows } = await pool.query(
    `SELECT DISTINCT event FROM usage_events WHERE agency_id = $1 AND broker_id = $2 AND created_at >= $3`,
    [broker.agency_id, broker.id, new Date(now.getTime() - 180 * DAY).toISOString()]
  );
  const ev = new Set(usedRows.map((r) => r.event));
  const used = {
    voice_search_add: ev.has("voice_search"),
    import_excel_wa: ev.has("wa_import_add") || ev.has("wa_import_bulk"),
    unit_link_flyer: ev.has("client_link") || ev.has("flyer_share"),
    ask_manager: ev.has("lead_flag_sent")
  };
  const out = Tips.buildTips({ kind: Checklist.kindOf(broker), checklistOpen, ready, used, state: tipState, today, firstUnitCode }, langOf(broker));
  const current = out.open ? out.items[out.index] : null;
  if (current && shouldLog(broker) && (tipState.shownDay !== today || tipState.shownId !== current.id)) {
    const nextTips = { ...tipState, shownDay: today, shownId: current.id };
    pool.query("UPDATE brokers SET onboarding = jsonb_set(onboarding, '{tips}', $2::jsonb) WHERE id = $1", [broker.id, JSON.stringify(nextTips)]).catch(() => {});
    UsageLog.recordQuiet(pool, {
      agencyId: broker.agency_id,
      brokerId: broker.id,
      channel,
      events: [{ event: "daily_tip_shown", ok: true, ms: null, meta: { tip: current.id, role: broker.role || "broker" } }]
    });
  }
  return out;
}

/** Update brokers.onboarding.tips for one user action (got_it | try | dismiss | reopen) and log adoption. */
async function actOnTip(pool, broker, action, tipId = "", { channel = "web", now = new Date() } = {}) {
  if (!["got_it", "try", "dismiss", "reopen"].includes(action)) return { error: "invalid" };
  const state = await stateOf(pool, broker.id);
  if (!state) return { error: "not_found" };
  const { next, event, pausedNow } = Tips.applyTipAction(state.tips || {}, action, String(tipId || ""), cairoDay(now));
  await pool.query("UPDATE brokers SET onboarding = jsonb_set(onboarding, '{tips}', $2::jsonb) WHERE id = $1", [broker.id, JSON.stringify(next)]);
  if (shouldLog(broker) && event) {
    const events = [{ event, ok: true, ms: null, meta: { tip: String(tipId || "").slice(0, 40), role: broker.role || "broker" } }];
    if (pausedNow) events.push({ event: "daily_tip_paused", ok: true, ms: null, meta: { role: broker.role || "broker" } });
    UsageLog.recordQuiet(pool, { agencyId: broker.agency_id, brokerId: broker.id, channel, events });
  }
  return { ok: true, paused: next.paused, skips: next.skips };
}

/** The hint after a broker's first unit, search or lead: its text the first time (and remembered), else null. */
async function firstHint(db, broker, kind, now = new Date()) {
  if (!O.HINTS[kind] || !broker?.id) return null;
  const { rows } = await db.query(
    `UPDATE brokers SET onboarding = jsonb_set(onboarding, '{hints}', COALESCE(onboarding->'hints', '{}'::jsonb) || jsonb_build_object($2::text, $3::text))
      WHERE id = $1 AND NOT COALESCE(onboarding->'hints', '{}'::jsonb) ? $2 RETURNING id`,
    [broker.id, kind, now.toISOString()]
  );
  return rows[0] ? O.hint(kind, langOf(broker)) : null;
}

/** A Telegram start link for the signed-in broker (links their own account), or null without a bot. */
async function telegramLink(pool, broker) {
  const username = getConfig().telegram.botUsername;
  if (!TgLink.startLink(username, "x")) return null;
  return TgLink.startLink(username, await TgLink.issueLinkToken(pool, broker));
}

/** "Talk to a person": the owner's Telegram username, or null when it isn't set. */
function supportUrl() {
  const { telegram } = getConfig().support || {};
  if (telegram && telegram.length >= 5) return `https://t.me/${telegram}`;
  return null;
}

/** Scheduler step: day 1, 3 and 7 after joining, one nudge about the first step still missing. */
async function nudgeDue(pool, { now = new Date() } = {}) {
  let sent = 0;
  let telegramOn = null;
  for (const day of O.NUDGE_DAYS) {
    const key = `d${day}`;
    const { rows } = await pool.query(
      `SELECT * FROM brokers WHERE is_active AND created_at <= $1 AND created_at > $2
          AND NOT COALESCE(onboarding->'nudges', '{}'::jsonb) ? $3`,
      [new Date(now.getTime() - day * DAY).toISOString(), new Date(now.getTime() - (day + 2) * DAY).toISOString(), key]
    );
    for (const b of rows) {
      if (telegramOn === null) telegramOn = (await require("./signinChannels").channels(pool)).telegram;
      const workspace = b.agency_id ? await require("../lib/workspace").stateOf(pool, b.agency_id, { role: b.role }).catch(() => null) : null;
      // The stamp and the message are written together; sending is after the commit.
      sent += await Notifications.withOutbox(pool, now, async (client, tell) => {
        await client.query(
          "UPDATE brokers SET onboarding = jsonb_set(onboarding, '{nudges}', COALESCE(onboarding->'nudges', '{}'::jsonb) || jsonb_build_object($2::text, $3::text)) WHERE id = $1",
          [b.id, key, now.toISOString()]
        );
        const state = { ...(b.onboarding || {}), telegram: Boolean(b.telegram_chat_id) };
        const n = b.agency_id && O.nudge(day, await listOf(client, { ...b, workspace }, { state, telegramOn }), langOf(b), { canAsk: !isDataEntry(b) });
        if (!n) return 0;
        await tell(b, { kind: "onboarding", dedupeKey: `onboarding:${key}`, title: n.title, body: n.body, url: n.url });
        return 1;
      });
    }
  }
  return { counts: { nudges: sent } };
}

const nudgeJob = () => ({ name: "onboarding_nudges", everyMs: 60 * 60 * 1000, run: ({ pool, now }) => nudgeDue(pool, { now }) });

/**
 * The owner's stuck list: active brokers who joined 2+ days ago and have no unit and no lead, never linked Telegram,
 * or went quiet for 7+ days. [{ id, name, phone_number, role, agency_name, created_at, last_active_at, reasons }]
 */
async function stuckList(db, { now = new Date(), limit = 100 } = {}) {
  const { rows } = await db.query(
    `SELECT b.id, b.name, b.phone_number, b.role, b.created_at, ${require("./adminBoard").lastUseSql("b.id", "$2", "broker_id")} AS last_active_at, b.telegram_chat_id IS NOT NULL AS telegram, a.name AS agency_name,
            (SELECT count(*)::int FROM listings l WHERE ${Vis.allUnits()} AND l.broker_id = b.id) AS units,
            (SELECT count(*)::int FROM leads d WHERE ${Vis.allLeads()} AND d.created_by_broker_id = b.id OR d.assigned_broker_id = b.id) AS leads
       FROM brokers b JOIN agencies a ON a.id = b.agency_id
      WHERE b.is_active AND NOT a.is_test AND b.created_at <= $1
      ORDER BY b.created_at DESC LIMIT 500`,
    [new Date(now.getTime() - 2 * DAY).toISOString(), require("./dashboards").ownerIds()]
  );
  const out = [];
  for (const r of rows) {
    const reasons = [];
    if (!r.units && !r.leads) reasons.push("nothing_added");
    if (!r.telegram) reasons.push("no_telegram");
    if (now.getTime() - new Date(r.last_active_at || r.created_at).getTime() > 7 * DAY) reasons.push("quiet");
    if (reasons.length) out.push({ ...r, reasons });
  }
  return out.slice(0, limit);
}

module.exports = { checklistFor, closeWelcome, reopen, markSeen, tipsFor, actOnTip, firstHint, telegramLink, supportUrl, nudgeDue, nudgeJob, stuckList };
