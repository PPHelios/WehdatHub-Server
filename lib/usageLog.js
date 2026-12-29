// lib/usageLog.js — Feature-adoption and timing events. The phone sends batches (POST /usage-events); the server also times
// its own calls for the app (middleware below), so numbers exist for every app version. Never stores names, phones or text.
"use strict";

const Stages = require("../domain/leadStages");
const { cairoDay } = require("./opsDaily");
const { notTest } = require("./testAgencies");

const APP_EVENTS = new Set(["ask", "search", "voice_search", "open_unit", "flyer_make", "flyer_save", "flyer_share", "client_link", "call_tap", "whatsapp_tap", "lead_assign", "lead_paste", "unit_save", "unit_share", "photo_upload", "screen_slow", "share_in", "wa_import_share", "wa_import_read", "wa_import_codes", "wa_import_reader", "wa_import_add", "wa_import_edit", "wa_import_bulk", "wa_import_discard", "home_priority_tapped", "home_tip_tapped", "home_tip_dismissed", "assistant_query_run", "assistant_action_tapped", "lead_nudge_sent", "voice_transcript_outcome", "search_corrected", "route_override", "voice_edited", "ad_open", "ad_copy", "ad_share", "ad_save_photos", "ad_settings_save", "compound_ad_save", "copy", "screen_load", "iap_offer_loaded", "iap_purchase", "iap_restore", "iap_sync", "iap_manage_tap", "signup_page_view", "signup_install_click", "signup_started", "signup_submitted", "signup_verified", "guide_view", "checklist_step_tapped", "checklist_step_done", "checklist_closed", "checklist_reopened", "daily_tip_shown", "daily_tip_try", "daily_tip_got_it", "daily_tip_dismiss", "daily_tip_paused", "lead_flag_sent", "lead_flag_done"]);
const SIGNUP_EVENTS = ["signup_page_view", "signup_install_click", "signup_started", "signup_submitted", "signup_verified"];
const GUIDE_EVENT = "guide_view";
const META_KEYS = ["screen", "count", "wait_ms", "kind", "bytes", "retry", "app_version", "platform", "pictures", "result", "stage", "posts", "photos", "ai", "outcome", "reason", "mb", "videos", "incomplete", "missing", "since_kind", "intent", "mode", "from_mode", "to_mode", "edited", "role", "tip", "action", "ai_used", "part"];
const MAX_BATCH = 20;

function cleanMeta(m) {
  if (!m || typeof m !== "object") return null;
  const out = {};
  for (const k of META_KEYS) {
    const v = m[k];
    if (typeof v === "number" && Number.isFinite(v)) out[k] = v;
    else if (typeof v === "boolean") out[k] = v;
    else if (typeof v === "string") out[k] = v.slice(0, 40);
  }
  return Object.keys(out).length ? out : null;
}

/** Valid events from a request body: allowlisted names only, at most 20, ms as a whole number 0..600000. */
function cleanBatch(body) {
  const list = Array.isArray(body && body.events) ? body.events.slice(0, MAX_BATCH) : [];
  const out = [];
  for (const e of list) {
    if (!e || typeof e.event !== "string" || !APP_EVENTS.has(e.event)) continue;
    const ms = Number.isFinite(e.ms) ? Math.min(600000, Math.max(0, Math.round(e.ms))) : null;
    out.push({ event: e.event, ok: e.ok !== false, ms, meta: cleanMeta(e.meta) });
  }
  return out;
}

async function record(pool, { agencyId, brokerId, channel, events }) {
  if (!events.length) return 0;
  const vals = [];
  const args = [];
  events.forEach((e, i) => {
    const b = i * 7;
    vals.push(`($${b + 1}, $${b + 2}, $${b + 3}, $${b + 4}, $${b + 5}, $${b + 6}, $${b + 7}::jsonb)`);
    args.push(agencyId || null, brokerId || null, channel, e.event, e.ok, e.ms, e.meta ? JSON.stringify(e.meta) : null);
  });
  await pool.query(`INSERT INTO usage_events (agency_id, broker_id, channel, event, ok, ms, meta) VALUES ${vals.join(",")}`, args);
  return events.length;
}

/** Fire-and-forget wrapper: cleans meta to allowlisted keys and never blocks or breaks the caller's action. */
function recordQuiet(pool, payload) {
  try {
    const events = (payload.events || []).map((e) => ({ ...e, meta: cleanMeta(e.meta) }));
    Promise.resolve(record(pool, { ...payload, events })).catch(() => 0);
  } catch (_e) {
    /* never block */
  }
}

/** Per-IP hourly cap for public unauthenticated beacons. shortcut: in-memory per process, move to RateLimit if running multiple replicas. */
function allowBeacon(cap, ip, limit = 60) {
  const hour = Math.floor(Date.now() / 3600000);
  if (cap.size > 5000) {
    for (const [k, v] of cap) if (v.hour !== hour) cap.delete(k);
  }
  const key = String(ip || "");
  const s = cap.get(key)?.hour === hour ? cap.get(key) : { hour, n: 0 };
  if (s.n >= limit) return false;
  s.n += 1;
  cap.set(key, s);
  return true;
}

// Server-side timing of the calls the app depends on: [method, path pattern, event name]. Only the voice call is kept
// per request (the owner board reads it); every route's time is already counted in ops_daily (lib/opsDaily.js).
const TIMED = [
  ["POST", /^\/search\/voice$/, "server_voice_request"]
];

function track(pool) {
  return (req, res, next) => {
    const hit = TIMED.find(([m, re]) => m === req.method && re.test(req.path));
    if (!hit) return next();
    const t0 = Date.now();
    res.on("finish", () => {
      const b = req.session && req.session.broker;
      if (!b) return;
      record(pool, { agencyId: b.agency_id, brokerId: b.id, channel: "server", events: [{ event: hit[2], ok: res.statusCode < 400, ms: Date.now() - t0, meta: null }] }).catch(() => {});
    });
    next();
  };
}

// The main things people do, counted the same way on the website and the app from the request that did it (so every app version
// counts): [key, method, website path (after /app), app path (after /api/v1), extra check]. A unit's path holds its code, which has a digit.
const typed = (req) => Boolean(req.query?.q || req.query?.f);
const KEY_ACTIONS = [
  ["add_unit", "POST", /^\/units\/new$/, /^\/units$/],
  ["search", "GET", /^\/search$/, /^\/search$/, typed],
  ["open_unit", "GET", /^\/units\/[^/]*\d[^/]*$/, /^\/units\/[^/]*\d[^/]*$/],
  ["share_unit", "POST", /^\/(units\/[^/]+\/share|leads\/[^/]+\/send)$/, /^\/(units\/[^/]+\/share-link|leads\/[^/]+\/send)$/],
  ["add_lead", "POST", /^\/leads\/new$/, /^\/leads$/],
  ["log_call", "POST", /^\/leads\/[^/]+\/contacted$/, /^\/leads\/[^/]+\/contacted$/],
  ["book_showing", "POST", /^\/leads\/[^/]+\/viewing$/, /^\/leads\/[^/]+\/viewing$/],
  ["showing_result", "POST", /^\/leads\/[^/]+\/showing$/, /^\/(viewings\/[^/]+\/outcome|leads\/[^/]+\/follow-up\/complete)$/, (req) => !/complete$/.test(req.path) || Boolean(req.body?.showing)],
  ["send_shortlist", "POST", /^\/compare$/, /^\/compare$/],
  ["record_deal", "POST", /^\/deals\/new$/, /^\/deals$/],
  ["save_review", "POST", /^\/(units|leads)\/new$/, /^\/(units|leads)$/, (req) => Boolean(req.body?.review_item)]
];
const DID = "did_"; // the event name's prefix in usage_events

// "Active" = did anything that day, browsing included: one row per person, day and channel. The map only saves a query.
const ACTIVE = "active";
const USED_EVENTS = [ACTIVE, ...KEY_ACTIONS.map(([key]) => DID + key)]; // any of them means the person used the app
const seenToday = new Map();
const SEEN_MAX = 10000;

async function markActive(pool, broker, channel, now = new Date()) {
  const day = cairoDay(now);
  const key = `${broker.id}|${channel}`;
  if (seenToday.get(key) === day) return;
  if (seenToday.size >= SEEN_MAX) {
    for (const [k, v] of seenToday) { if (v !== day) seenToday.delete(k); }
    if (seenToday.size >= SEEN_MAX) seenToday.clear();
  }
  seenToday.set(key, day);
  try {
    await pool.query(
      `INSERT INTO usage_events (agency_id, broker_id, channel, event, ok)
       SELECT $1, $2, $3, $4, TRUE WHERE NOT EXISTS (SELECT 1 FROM usage_events WHERE broker_id = $2 AND event = $4 AND channel = $3 AND created_at >= $5)`,
      [broker.agency_id || null, broker.id, channel, ACTIVE, Stages.cairoDayAt(now, 0, 0).toISOString()]
    );
  } catch (e) {
    seenToday.delete(key);
    throw e;
  }
}

/** Counts the main actions that worked, after the answer went out. channel: "web" or "app". Only who, what and when is kept. */
function countActions(pool, channel) {
  return (req, res, next) => {
    const path = req.path; // a mounted router changes it later
    const hits = KEY_ACTIONS.filter(([, method, web, app]) => method === req.method && (channel === "web" ? web : app).test(path));
    res.on("finish", () => {
      const b = req.session?.broker;
      if (!b || res.statusCode >= 400) return;
      // Looking at another agency or acting as another person (the test switch) is not use.
      if (b.view_of || b.test_real) return;
      markActive(pool, b, channel).catch(() => {});
      if (!hits.length) return;
      const events = hits.filter((h) => !h[4] || h[4](req)).map(([key]) => ({ event: DID + key, ok: true, ms: null, meta: null }));
      record(pool, { agencyId: b.agency_id, brokerId: b.id, channel, events }).catch(() => {});
    });
    next();
  };
}

/** The last `days` days: uses on each side, how many people, and how many did it for the first time. → [{ key, web, app, people, first }] */
async function actionCounts(pool, { days = 30, now = new Date() } = {}) {
  const { rows } = await pool.query(
    `SELECT event, sum(web)::int AS web, sum(app)::int AS app, count(*) FILTER (WHERE web + app > 0)::int AS people, count(*) FILTER (WHERE first_at >= $1)::int AS first
       FROM (SELECT event, broker_id, min(created_at) AS first_at, count(*) FILTER (WHERE channel = 'web' AND created_at >= $1) AS web, count(*) FILTER (WHERE channel = 'app' AND created_at >= $1) AS app
               FROM usage_events WHERE event = ANY($2::text[]) AND broker_id IS NOT NULL AND ${notTest("usage_events.agency_id")} GROUP BY event, broker_id) p GROUP BY event`,
    [new Date(now.getTime() - days * 24 * 3600 * 1000).toISOString(), KEY_ACTIONS.map(([key]) => DID + key)]
  );
  const by = new Map(rows.map((r) => [r.event, r]));
  return KEY_ACTIONS.map(([key]) => ({ key, web: 0, app: 0, people: 0, first: 0, ...by.get(DID + key), event: undefined }));
}

module.exports = { APP_EVENTS, SIGNUP_EVENTS, GUIDE_EVENT, KEY_ACTIONS, ACTIVE, DID, USED_EVENTS, cleanBatch, record, recordQuiet, allowBeacon, track, markActive, countActions, actionCounts };
