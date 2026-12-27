// services/credits.js — The AI credit pool (053): plans, extra bundles and credits per action, read from the database
// so the owner page can change them without a deploy. Nothing here hard-codes a price or a credit count.
"use strict";

const Plans = require("../domain/plans");
const { MANAGER_ROLES, isAgencyOwner } = require("../lib/authz");
const ErrorReports = require("../lib/errorReports");
const { withTransaction, logStdout } = require("../lib/db");
const logBilling = (event, meta = {}) => logStdout("info", event, meta);

const FX_KEY = "planning_fx_egp_per_usd";
const FX_DEFAULT = 60;

/** The owner's planning rate (EGP per USD) used for margin checks; the default is the safe 60. */
async function planningRate(db) {
  const { rows } = await db.query("SELECT value FROM app_settings WHERE key = $1", [FX_KEY]);
  const n = Number(rows[0]?.value);
  return Number.isFinite(n) && n > 0 ? n : FX_DEFAULT;
}

/** Every plan row, cheapest first (inactive plans are kept for old agencies but not offered). */
async function plans(db, { onlyActive = false } = {}) {
  const { rows } = await db.query(
    `SELECT id, name_ar, name_en, price_egp, seats, units, credits, sort, active, prices FROM credit_plans
     ${onlyActive ? "WHERE active" : ""} ORDER BY sort, price_egp`
  );
  return rows;
}

async function planById(db, id) {
  const { rows } = await db.query("SELECT id, name_ar, name_en, price_egp, seats, units, credits, sort, active, prices FROM credit_plans WHERE id = $1", [id]);
  return rows[0] || null;
}

/** The extra bundles offered for buying (active only). */
async function bundles(db) {
  const { rows } = await db.query("SELECT id, name_ar, name_en, price_egp, credits, sort FROM credit_bundles WHERE active ORDER BY sort, price_egp");
  return rows;
}

/** The credits each action uses: { text: 1, voice: 3, ... } plus the labels for the "What uses credits" table. */
async function actions(db) {
  const { rows } = await db.query("SELECT action, label_ar, label_en, credits FROM credit_actions ORDER BY sort, action");
  return rows;
}

/** Credits one action uses (0 when unknown, so a new action without a row is free until it is priced on the owner page). */
async function creditsFor(db, action) {
  const { rows } = await db.query("SELECT credits FROM credit_actions WHERE action = $1", [action]);
  return rows[0] ? rows[0].credits : 0;
}

const MONTH_START = "(date_trunc('month', $2::timestamptz AT TIME ZONE 'Africa/Cairo') AT TIME ZONE 'Africa/Cairo')";
const PAGE_OPS = ["price_list_read", "brochure_read", "gallery_read", "plans_read"];

/** { text, voice, page, chat_post, assistant } → credits, from credit_actions (a missing row reads as 0). */
async function actionMap(db) {
  const map = {};
  for (const a of await actions(db)) map[a.action] = a.credits;
  return map;
}

// Flyers are free (migration 162). Photo-ordering rows logged before that keep the price they were charged.
const OLD_FLYER_CREDITS = 3;

/**
 * Credits an agency used this Cairo month, charged once per user action: a voice note costs the voice credits (not a
 * text request on top), a typed search or client command is one text request (rows marked free, such as the AI calls
 * behind it, cost nothing: services/aiCharge.js), and each document page (fresh or reused) is the page credits (the AI call behind a
 * page is not charged twice). With brokerId, only that person's use (their own allowance, services/aiUserLimits.js).
 */
async function usedThisMonth(db, agencyId, { now = new Date(), brokerId = null, since = null, until = null, includeReserved = false } = {}) {
  const c = await actionMap(db);
  // since / until bound the count by instants instead of the Cairo month of `now` (a trial's whole allowance, a grace period, the last paid month up to paid_until).
  const from = `COALESCE($9::timestamptz, ${MONTH_START})`;
  const to = "AND ($10::timestamptz IS NULL OR created_at < $10::timestamptz)";
  const { rows } = await db.query(
    `SELECT
       (SELECT COALESCE(sum(CASE
            WHEN operation_type = 'search_query' THEN 0
            WHEN operation_type = ANY($7::text[]) THEN 0
            WHEN metadata->>'free' = 'true' THEN 0
            WHEN metadata->>'media' = 'audio' THEN $3
            WHEN operation_type = 'vision_curation' THEN $5
            WHEN operation_type = 'assistant' THEN $6
            ELSE $4 END), 0)::int
          FROM operation_logs
         WHERE agency_id = $1 AND status = 'success' AND model_used IS NOT NULL AND created_at >= ${from} ${to} AND ($8::uuid IS NULL OR broker_id = $8::uuid)) AS ai,
       (SELECT count(*)::int FROM price_read_log
         WHERE agency_id = $1 AND created_at >= ${from} ${to} AND ($8::uuid IS NULL OR broker_id = $8::uuid)) AS pages,
       (SELECT COALESCE(sum(credits_amount), 0)::int
          FROM helper_actions
         WHERE agency_id = $1 AND created_at >= ${from} ${to} AND ($8::uuid IS NULL OR broker_id = $8::uuid)
           AND (billing_status = 'captured' OR ($11::boolean AND billing_status = 'reserved' AND expires_at > $2::timestamptz))) AS helper`,
    [agencyId, now.toISOString(), c.voice ?? 0, c.text ?? 0, OLD_FLYER_CREDITS, c.assistant ?? 0, PAGE_OPS, brokerId, since ? new Date(since).toISOString() : null, until ? new Date(until).toISOString() : null, Boolean(includeReserved)]
  );
  return rows[0].ai + rows[0].pages * (c.page ?? 0) + rows[0].helper;
}

function cairoYmd(d) {
  const [year, month, day] = new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Cairo", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(d)).split("-").map(Number);
  return { year, month, day };
}
function cairoMidnight(year, month, day) {
  const guess = new Date(Date.UTC(year, month - 1, day, 0, 0, 0));
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-GB", { timeZone: "Africa/Cairo", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false }).formatToParts(guess).map((p) => [p.type, p.value]));
  const asUtc = Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day), Number(parts.hour) % 24, Number(parts.minute));
  return new Date(guess.getTime() - (asUtc - guess.getTime()));
}
function cairoMonthStart(now = new Date()) {
  const { year, month } = cairoYmd(now);
  return cairoMidnight(year, month, 1);
}
function nextCycleMidnight(cycleStart) {
  const cur = cairoYmd(cycleStart);
  const total = cur.year * 12 + (cur.month - 1) + 1;
  const year = Math.floor(total / 12);
  const month = (total % 12) + 1;
  const maxDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return cairoMidnight(year, month, Math.min(cur.day, maxDay));
}

/**
 * The cycle's pool for an agency: its plan's credits, the credits left in bundles bought and confirmed within the last
 * 30 days, and owner grants. A bundle lasts 30 days from its confirmation, so one bought before the current cycle carries
 * in, less what the agency used above its plan's credits in the previous cycle (never double-deducted on trials).
 */
async function poolFor(db, agencyId, planId, { now = new Date(), baseCredits, cycleStart = null, prevCycleStart = null, isTrial = false } = {}) {
  const plan = (await planById(db, planId)) || (await planById(db, "free"));
  // Each extra seat the platform owner added (agencies.extra_seats) brings its own credits to the pool.
  const { rows: ex } = await db.query("SELECT extra_seats FROM agencies WHERE id = $1", [agencyId]);
  const base = (baseCredits ?? plan?.credits ?? 0) + Plans.EXTRA_SEAT.credits * Number(ex[0]?.extra_seats || 0);
  const since = new Date(now.getTime() - 30 * 86400000).toISOString();
  const { rows } = await db.query(
    `SELECT COALESCE((p.detail->>'credits')::int, b.credits, 0)::int AS credits, p.confirmed_at
       FROM payments p LEFT JOIN credit_bundles b ON b.id = p.bundle_id
      WHERE p.agency_id = $1 AND p.kind = 'credit_bundle' AND p.status = 'confirmed' AND p.confirmed_at >= $2 AND p.confirmed_at <= $3
      ORDER BY p.confirmed_at`,
    [agencyId, since, now.toISOString()]
  );
  const effectiveStart = cycleStart ? new Date(cycleStart) : cairoMonthStart(now);
  const nextCycleStart = cycleStart ? nextCycleMidnight(effectiveStart) : null;
  const { rows: g } = cycleStart
    ? await db.query("SELECT COALESCE(sum(credits), 0)::int AS n FROM credit_grants WHERE agency_id = $1 AND created_at >= $2 AND created_at < $3", [agencyId, effectiveStart.toISOString(), nextCycleStart.toISOString()])
    : await db.query("SELECT COALESCE(sum(credits), 0)::int AS n FROM credit_grants WHERE agency_id = $1 AND month = $2", [agencyId, monthKey(now)]);
  const grants = g[0].n;
  let priorSum = 0;
  let currentSum = 0;
  for (const r of rows) {
    if (!isTrial && new Date(r.confirmed_at) < effectiveStart) priorSum += r.credits;
    else currentSum += r.credits;
  }
  let bundles = currentSum;
  if (priorSum > 0) {
    const prevEnd = effectiveStart;
    const prevStart = prevCycleStart ? new Date(prevCycleStart) : cairoMonthStart(new Date(effectiveStart.getTime() - 1));
    const [used, past] = await Promise.all([
      usedThisMonth(db, agencyId, { now: new Date(prevEnd.getTime() - 1), since: prevStart, until: prevEnd }),
      cycleStart
        ? db.query("SELECT COALESCE(sum(credits), 0)::int AS n FROM credit_grants WHERE agency_id = $1 AND created_at >= $2 AND created_at < $3", [agencyId, prevStart.toISOString(), prevEnd.toISOString()])
        : db.query("SELECT COALESCE(sum(credits), 0)::int AS n FROM credit_grants WHERE agency_id = $1 AND month = $2", [agencyId, monthKey(prevStart)])
    ]);
    bundles += Math.max(0, priorSum - Math.max(0, used - base - past.rows[0].n));
  }
  return { plan: base, bundles, grants, total: base + bundles + grants };
}

const monthKey = (now = new Date()) => new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Cairo", year: "numeric", month: "2-digit" }).format(now).slice(0, 7);

/** A manager asks the app owner for more credits: { ok, request } | { error }. The owner is told on Telegram. */
async function requestMore(db, manager, { credits, note = "" } = {}) {
  if (!isAgencyOwner(manager)) return { error: "forbidden" };
  const n = Math.round(Number(credits));
  if (!Number.isFinite(n) || n < 1 || n > 10000) return { error: "credits" };
  // Extra credits need an active plan: not in grace, read-only or blocked.
  const Billing = require("./billing");
  if (Billing.LAPSED.includes(Billing.effectivePlan(await Billing.agencyRow(db, manager.agency_id)).source)) return { error: "lapsed" };
  const { rows: open } = await db.query("SELECT count(*)::int AS n FROM credit_requests WHERE agency_id = $1 AND status = 'pending'", [manager.agency_id]);
  if (open[0].n >= 1) return { error: "too_many" };
  const { rows } = await db.query(
    "INSERT INTO credit_requests (agency_id, broker_id, credits, note) VALUES ($1, $2, $3, $4) RETURNING *",
    [manager.agency_id, manager.id, n, String(note || "").slice(0, 300) || null]
  );
  logBilling("billing.credit_request_created", { agencyId: manager.agency_id, role: manager.role, credits: n, requestId: rows[0].id });
  const { rows: ag } = await db.query("SELECT name FROM agencies WHERE id = $1", [manager.agency_id]);
  ErrorReports.alertOwner([`🔔 Credit request: ${ag[0]?.name || ""}`, `${manager.name || ""} asks for ${n} credits`, note ? String(note).slice(0, 300) : "", "Answer on /app/owner"].filter(Boolean).join("\n"), { category: "credits", pool: db }).catch(() => {});
  return { ok: true, request: rows[0] };
}

/** The agency's own requests, newest first (the manager sees pending, approved or declined). */
async function requestsOf(db, agencyId, { limit = 10 } = {}) {
  const { rows } = await db.query("SELECT id, credits, note, status, created_at, decided_at FROM credit_requests WHERE agency_id = $1 ORDER BY created_at DESC LIMIT $2", [agencyId, limit]);
  return rows;
}

/** Open requests with agency names (the owner page). */
async function pendingRequests(db) {
  const { rows } = await db.query(
    `SELECT r.id, r.credits, r.note, r.created_at, a.id AS agency_id, a.name AS agency_name, a.is_test, b.name AS broker_name
       FROM credit_requests r JOIN agencies a ON a.id = r.agency_id LEFT JOIN brokers b ON b.id = r.broker_id
      WHERE r.status = 'pending' ORDER BY r.created_at`
  );
  return rows;
}

/** The owner gives an agency extra credits for this Cairo month. */
async function grant(db, agencyId, credits, { note = null, now = new Date() } = {}) {
  const n = Math.round(Number(credits));
  if (!Number.isFinite(n) || n < 1 || n > 1000000) return { error: "credits" };
  // The same grant twice within a minute is one press sent twice.
  const { rows } = await db.query("SELECT 1 FROM credit_grants WHERE agency_id = $1 AND credits = $2 AND coalesce(note, '') = coalesce($3, '') AND created_at >= now() - interval '60 seconds' LIMIT 1", [agencyId, n, note]);
  if (rows[0]) return { ok: true, duplicate: true };
  await db.query("INSERT INTO credit_grants (agency_id, month, credits, note) VALUES ($1, $2, $3, $4)", [agencyId, monthKey(now), n, note]);
  return { ok: true };
}

/** The owner answers a request: approve (optionally a different amount) grants the credits for this month. */
async function decideRequest(db, id, { approve, credits = null, now = new Date() } = {}) {
  return withTransaction(db, async (client) => {
    const { rows } = await client.query("SELECT * FROM credit_requests WHERE id = $1 AND status = 'pending' FOR UPDATE", [id]);
    const r = rows[0];
    if (!r) return { error: "not_pending" };
    if (approve) {
      const g = await grant(client, r.agency_id, credits || r.credits, { note: `request #${id}`, now });
      if (g.error) return g;
    }
    await client.query("UPDATE credit_requests SET status = $2, decided_at = $3 WHERE id = $1", [id, approve ? "approved" : "declined", now.toISOString()]);
    const granted = approve ? Number(credits || r.credits) : 0;
    logBilling("billing.credit_request_decided", { agencyId: r.agency_id, requestId: id, approved: Boolean(approve), credits: granted });
    return { ok: true, request: { ...r, status: approve ? "approved" : "declined", granted_credits: granted } };
  });
}


// --- the owner's page ---------------------------------------------------------------------------------------------

const COST_KEY = "credit_cost_usd";
const COST_DEFAULT = 0.0026;
const ID_RE = /^[a-z][a-z0-9_]{1,19}$/;
const intIn = (v, min, max) => {
  const s = String(v ?? "").trim();
  if (!/^\d+$/.test(s)) return null;
  const n = Number(s);
  return Number.isSafeInteger(n) && n >= min && n <= max ? n : null;
};
const text = (v, max = 40) => String(v ?? "").trim().slice(0, max);

async function setting(db, key, fallback) {
  const { rows } = await db.query("SELECT value FROM app_settings WHERE key = $1", [key]);
  const n = Number(rows[0]?.value);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}
async function putSetting(db, key, value) {
  await db.query("INSERT INTO app_settings (key, value, updated_at) VALUES ($1, $2::jsonb, NOW()) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()", [key, JSON.stringify(value)]);
}

/** What the owner's Plans and credits section shows: every plan with its margin at full use, bundles, actions, rates. */
async function ownerOverview(db) {
  const [pl, bundleRows, acts, fx, costUsd, requests, agencies] = await Promise.all([
    plans(db),
    db.query("SELECT id, name_ar, name_en, price_egp, credits, sort, active FROM credit_bundles ORDER BY sort, price_egp").then((r) => r.rows),
    actions(db),
    planningRate(db),
    setting(db, COST_KEY, COST_DEFAULT),
    pendingRequests(db),
    db.query("SELECT id, name FROM agencies ORDER BY name").then((r) => r.rows)
  ]);
  const costOf = (credits) => credits * costUsd * fx;
  const graceAiPct = Number(await require("./billing").getSetting(db, "grace_ai_pct", 15));
  const withMargin = (x) => ({ ...x, cost_egp: Math.round(costOf(x.credits)), margin: marginOf({ priceEgp: x.price_egp, cost: costOf(x.credits) }) });
  return { plans: pl.map(withMargin), bundles: bundleRows.map(withMargin), actions: acts, fx, costUsd, requests, agencies, graceAiPct: Number.isFinite(graceAiPct) ? graceAiPct : 15 };
}

/** The per-period price table as typed: "1:199, 6:1075, 12:1990" (also "1=199" and new lines) → { "1": 199, ... }; null when a pair is invalid. An empty text is {} (not sold). */
function parsePrices(v) {
  const out = {};
  for (const part of String(v ?? "").split(/[,;\n]+/).map((x) => x.trim()).filter(Boolean)) {
    const m = part.match(/^(\d{1,2})\s*[:=]\s*(\d{1,7})$/);
    if (!m) return null;
    const months = Number(m[1]);
    const price = Number(m[2]);
    if (months < 1 || months > 36 || price < 1) return null;
    out[months] = price;
  }
  return out;
}
/** The table as the form shows it. */
const pricesText = (prices) => Object.entries(prices || {}).sort((a, b) => a[0] - b[0]).map(([m, n]) => `${m}:${n}`).join(", ");

class InvalidCreditForm extends Error {
  constructor(error, id) {
    super(error);
    this.result = id === undefined ? { error } : { error, id };
  }
}

async function saveCreditForm(db, write) {
  try {
    return await withTransaction(db, write);
  } catch (err) {
    if (err instanceof InvalidCreditForm) return err.result;
    throw err;
  }
}

/** Saves the plans form (p_<id>_<field>) and an optional new plan (new_*): { ok } | { error }. */
/** The monthly price of a period table: the 1 month price, else the cheapest month of a longer one; null for an empty table. */
function monthlyPrice(prices) {
  if (prices[1] !== undefined) return Number(prices[1]);
  const months = Object.entries(prices).map(([m, n]) => Math.round(Number(n) / Number(m)));
  return months.length ? Math.min(...months) : null;
}

/** Period prices from either separate 1/6/12-month inputs or the legacy comma text field. */
function periodPricesFrom(get, base = {}) {
  const keys = [1, 6, 12];
  const hasSplit = keys.some((m) => get(`price_${m}`) !== undefined);
  if (!hasSplit) return get("prices") === undefined ? undefined : parsePrices(get("prices"));
  const out = {};
  for (const [m, v] of Object.entries(base || {})) if (!keys.includes(Number(m))) out[m] = v;
  for (const m of keys) {
    const raw = get(`price_${m}`);
    if (raw === undefined || String(raw).trim() === "") continue;
    const n = intIn(raw, 1, 10000000);
    if (n === null) return null;
    out[m] = n;
  }
  return out;
}

async function savePlans(db, body = {}) {
  const result = await saveCreditForm(db, async (client) => {
    for (const p of await plans(client)) {
      const k = (f) => body[`p_${p.id}_${f}`];
      let price = k("price") === undefined ? p.price_egp : intIn(k("price"), 0, 1000000);
      const seats = intIn(k("seats"), 1, 1000);
      const units = intIn(k("units"), 1, 1000000);
      const credits = intIn(k("credits"), 0, 10000000);
      const sort = k("sort") === undefined ? p.sort : intIn(k("sort"), 0, 1000);
      const name_ar = text(k("name_ar"));
      const name_en = text(k("name_en"));
      // The period prices: separate 1m/6m/12m boxes or legacy text; free and trial are never sold.
      const prices = p.id === "free" || Plans.isTrialPlan(p.id)
        ? (k("prices") === undefined && k("price_1") === undefined && k("price_6") === undefined && k("price_12") === undefined ? undefined : {})
        : periodPricesFrom(k, p.prices);
      // One price per period: the monthly figure the lists sort and value by comes from the table.
      if (prices) price = monthlyPrice(prices) ?? price;
      if ([price, seats, units, credits, sort].includes(null) || !name_ar || !name_en || prices === null) throw new InvalidCreditForm("plan", p.id);
      await client.query(
        "UPDATE credit_plans SET name_ar = $2, name_en = $3, price_egp = $4, seats = $5, units = $6, credits = $7, active = $8, prices = COALESCE($9::jsonb, prices), sort = $10, updated_at = NOW() WHERE id = $1",
        [p.id, name_ar, name_en, price, seats, units, credits, p.id === "free" ? true : Plans.isTrialPlan(p.id) ? false : k("active") === "on", prices === undefined ? null : JSON.stringify(prices), sort]
      );
    }
    if (text(body.new_id)) {
      const id = text(body.new_id, 20).toLowerCase();
      const typed = body.new_price === undefined ? 0 : intIn(body.new_price, 0, 1000000);
      const seats = intIn(body.new_seats, 1, 1000);
      const units = intIn(body.new_units, 1, 1000000);
      const credits = intIn(body.new_credits, 0, 10000000);
      const name_ar = text(body.new_name_ar);
      const name_en = text(body.new_name_en);
      const rawNewPrices = periodPricesFrom((f) => body[`new_${f}`], {});
      const newPrices = rawNewPrices === undefined ? {} : rawNewPrices;
      const price = typed === null || !newPrices ? typed : monthlyPrice(newPrices) ?? typed;
      if (!ID_RE.test(id) || [price, seats, units, credits].includes(null) || !name_ar || !name_en || newPrices === null) throw new InvalidCreditForm("new_plan");
      const { rows: taken } = await client.query("SELECT 1 FROM credit_plans WHERE id = $1", [id]);
      if (taken.length) throw new InvalidCreditForm("new_plan");
      // Its tier: as typed, or by price just under the first dearer plan (equal orders go by price), so a cheap plan never ranks on top.
      const typedSort = text(body.new_sort) ? intIn(body.new_sort, 0, 1000) : undefined;
      if (typedSort === null) throw new InvalidCreditForm("new_plan");
      const monthly = price || Infinity;
      const paid = (await plans(client)).filter((p) => p.id !== "free" && !Plans.isTrialPlan(p.id));
      const dearer = paid.filter((p) => p.price_egp > monthly).map((p) => p.sort);
      const sort = typedSort ?? (dearer.length ? Math.min(...dearer) : Math.max(0, ...paid.map((p) => p.sort)) + 1);
      await client.query(
        "INSERT INTO credit_plans (id, name_ar, name_en, price_egp, seats, units, credits, sort, prices) VALUES ($1, $2, $3, $4, $5, $6, $7, $9, $8::jsonb)",
        [id, name_ar, name_en, price, seats, units, credits, JSON.stringify(newPrices), sort]
      );
    }
    return { ok: true };
  });
  if (result.ok) await refresh(db);
  return result;
}

/** Saves the bundles form (b_<id>_<field>) and an optional new bundle. */
async function saveBundles(db, body = {}) {
  const result = await saveCreditForm(db, async (client) => {
    const { rows } = await client.query("SELECT id FROM credit_bundles");
    for (const { id } of rows) {
      const k = (f) => body[`b_${id}_${f}`];
      const price = intIn(k("price"), 1, 1000000);
      const credits = intIn(k("credits"), 1, 10000000);
      const name_ar = text(k("name_ar"));
      const name_en = text(k("name_en"));
      if ([price, credits].includes(null) || !name_ar || !name_en) throw new InvalidCreditForm("bundle", id);
      await client.query("UPDATE credit_bundles SET name_ar = $2, name_en = $3, price_egp = $4, credits = $5, active = $6, updated_at = NOW() WHERE id = $1", [id, name_ar, name_en, price, credits, k("active") === "on"]);
    }
    if (text(body.new_bundle_id)) {
      const id = text(body.new_bundle_id, 20).toLowerCase();
      const price = intIn(body.new_bundle_price, 1, 1000000);
      const credits = intIn(body.new_bundle_credits, 1, 10000000);
      const name_ar = text(body.new_bundle_name_ar);
      const name_en = text(body.new_bundle_name_en);
      if (!ID_RE.test(id) || [price, credits].includes(null) || !name_ar || !name_en) throw new InvalidCreditForm("new_bundle");
      const { rows: taken } = await client.query("SELECT 1 FROM credit_bundles WHERE id = $1", [id]);
      if (taken.length) throw new InvalidCreditForm("new_bundle");
      await client.query("INSERT INTO credit_bundles (id, name_ar, name_en, price_egp, credits, sort) VALUES ($1, $2, $3, $4, $5, (SELECT COALESCE(max(sort), 0) + 1 FROM credit_bundles))", [id, name_ar, name_en, price, credits]);
    }
    return { ok: true };
  });
  if (result.ok) await refresh(db);
  return result;
}

/** Saves the credits each action uses (a_<action>) and the planning rates (fx, cost_usd). */
async function saveActionsAndRates(db, body = {}) {
  return saveCreditForm(db, async (client) => {
    for (const a of await actions(client)) {
      const n = intIn(body[`a_${a.action}`], 0, 1000);
      if (n === null) throw new InvalidCreditForm("action", a.action);
      await client.query("UPDATE credit_actions SET credits = $2, updated_at = NOW() WHERE action = $1", [a.action, n]);
    }
    const fx = Number(body.fx);
    const cost = Number(body.cost_usd);
    if (!(fx >= 1 && fx <= 1000) || !(cost > 0 && cost <= 1)) throw new InvalidCreditForm("rates");
    await putSetting(client, FX_KEY, fx);
    await putSetting(client, COST_KEY, cost);
    return { ok: true };
  });
}

let loadedAt = 0;
let refreshPromise = null;
const TTL_MS = 60 * 1000;

/** Loads plans and bundles from the database into domain/plans.js. A database that cannot be read keeps the last values. */
// Credits per action as last loaded, for screens that print them (button labels); the seed values until the first load.
let costs = { text: 1, voice: 3, page: 10, chat_post: 1, assistant: 2 };
const costOf = (action) => costs[action] ?? 0;

function refresh(db) {
  // A post-save refresh must read again after any older refresh finishes.
  const pending = (refreshPromise?.catch(() => {}) ?? Promise.resolve()).then(async () => {
    const [nextCosts, p, b, fx] = await Promise.all([actionMap(db), plans(db), bundles(db), planningRate(db)]);
    Plans.hydrate({ plans: p, bundles: b, fx });
    costs = { ...costs, ...nextCosts };
    loadedAt = Date.now();
  }).finally(() => {
    if (refreshPromise === pending) refreshPromise = null;
  });
  refreshPromise = pending;
  return pending;
}

/** refresh, at most once a minute (the owner page forces one after each save); never throws. */
async function ensureFresh(db) {
  if (refreshPromise || Date.now() - loadedAt < TTL_MS) return;
  loadedAt = Date.now();
  try {
    await refresh(db);
  } catch (err) {
    console.warn("Plans refresh failed, keeping the last values:", err.message);
  }
}

/** Margin in whole percent: the share of the price left after AI cost (cost in EGP at the planning rate). */
function marginOf({ priceEgp, cost }) {
  return priceEgp > 0 ? Math.round((1 - cost / priceEgp) * 100) : null;
}

/**
 * Batched credit usage and pool for every non-test agency, aligned to each agency's subscription anniversary cycle
 * (matching Billing.creditState). Returns [{ id, name, used, total, pct, projectedPct, willRunOut }].
 */
async function usageByAgency(db, { now = new Date(), includeInactive = false } = {}) {
  const Billing = require("./billing");
  const { rows: agencies } = await db.query(
    `SELECT a.id, a.name, a.plan, a.paid_until, a.trial_ends_at, a.pilot, a.approval, a.grace_extra_until,
            a.signed_up_at, a.created_at, a.extra_seats, a.trial_ai_credits
       FROM agencies a WHERE NOT a.is_test${includeInactive ? "" : " AND a.approval = 'approved'"}`
  );
  if (!agencies.length) return [];
  const [allPlans, c] = await Promise.all([plans(db), actionMap(db)]);
  const planMap = new Map(allPlans.map((p) => [p.id, p]));
  const freePlan = planMap.get("free") || { credits: 0 };
  const monthStart = cairoMonthStart(now);
  const nowMs = now.getTime();
  const since30 = new Date(nowMs - 30 * 86400000).toISOString();

  const meta = agencies.map((a) => {
    const eff = Billing.effectivePlan(a, now);
    const isTrial = eff.source === "trial";
    const isPaid = eff.source === "paid";
    const isLapsed = eff.source === "readonly" || eff.source === "blocked";
    const isGrace = eff.source === "grace";
    const plan = planMap.get(eff.plan?.id || a.plan) || freePlan;
    const base = isLapsed ? 0 : isTrial ? Number(a.trial_ai_credits ?? plan.credits ?? 0) : (plan.credits ?? 0) + Plans.EXTRA_SEAT.credits * Number(a.extra_seats || 0);
    const cycleStart = isGrace && eff.end ? new Date(eff.end) : isPaid ? Billing.creditCycleStart(a, now) || monthStart : isTrial ? new Date(a.signed_up_at || a.created_at || monthStart) : monthStart;
    const cycleEnd = isTrial && a.trial_ends_at ? new Date(a.trial_ends_at) : nextCycleMidnight(cycleStart);
    return { id: a.id, name: a.name, base, isTrial, isLapsed, isGrace, cycleStart, cycleEnd };
  }).filter((m) => !m.isLapsed);

  if (!meta.length) return agencies.map((a) => ({ id: a.id, name: a.name, used: 0, total: 0, pct: 0, projectedPct: 0, willRunOut: false }));

  const ids = meta.map((m) => m.id);
  const starts = meta.map((m) => m.cycleStart.toISOString());
  const ends = meta.map((m) => m.cycleEnd.toISOString());
  const [{ rows: usedRows }, { rows: bundleRows }, { rows: grantRows }] = await Promise.all([
    db.query(
      `WITH ag(id, s, e) AS (SELECT * FROM unnest($1::uuid[], $2::timestamptz[], $3::timestamptz[]))
       SELECT ag.id,
              COALESCE((SELECT sum(CASE
                WHEN o.operation_type = 'search_query' THEN 0
                WHEN o.operation_type = ANY($7::text[]) THEN 0
                WHEN o.metadata->>'free' = 'true' THEN 0
                WHEN o.metadata->>'media' = 'audio' THEN $4
                WHEN o.operation_type = 'vision_curation' THEN $6
                WHEN o.operation_type = 'assistant' THEN $8
                ELSE $5 END) FROM operation_logs o
                WHERE o.agency_id = ag.id AND o.status = 'success' AND o.model_used IS NOT NULL AND o.created_at >= ag.s AND o.created_at <= $9::timestamptz), 0)::int AS ai,
              COALESCE((SELECT count(*) FROM price_read_log pr
                WHERE pr.agency_id = ag.id AND pr.created_at >= ag.s AND pr.created_at <= $9::timestamptz), 0)::int AS pages,
              COALESCE((SELECT sum(ha.credits_amount) FROM helper_actions ha
                WHERE ha.agency_id = ag.id AND ha.created_at >= ag.s AND ha.created_at <= $9::timestamptz AND ha.billing_status = 'captured'), 0)::int AS helper
         FROM ag`,
      [ids, starts, ends, c.voice ?? 0, c.text ?? 0, OLD_FLYER_CREDITS, PAGE_OPS, c.assistant ?? 0, now.toISOString()]
    ),
    db.query(
      `SELECT p.agency_id, COALESCE(sum(COALESCE((p.detail->>'credits')::int, b.credits, 0)), 0)::int AS credits
         FROM payments p LEFT JOIN credit_bundles b ON b.id = p.bundle_id
        WHERE p.agency_id = ANY($1::uuid[]) AND p.kind = 'credit_bundle' AND p.status = 'confirmed'
          AND p.confirmed_at >= $2 AND p.confirmed_at <= $3
        GROUP BY p.agency_id`,
      [ids, since30, now.toISOString()]
    ),
    db.query(
      `WITH ag(id, s, e) AS (SELECT * FROM unnest($1::uuid[], $2::timestamptz[], $3::timestamptz[]))
       SELECT ag.id, COALESCE(sum(g.credits), 0)::int AS credits
         FROM ag LEFT JOIN credit_grants g ON g.agency_id = ag.id AND g.created_at >= ag.s AND g.created_at < ag.e
        GROUP BY ag.id`,
      [ids, starts, ends]
    )
  ]);
  const usedMap = new Map(usedRows.map((r) => [r.id, r.ai + r.pages * (c.page ?? 0) + r.helper]));
  const bundleMap = new Map(bundleRows.map((r) => [r.agency_id, r.credits]));
  const grantMap = new Map(grantRows.map((r) => [r.id, r.credits]));
  const byId = new Map(meta.map((m) => {
    const total = m.isGrace ? Math.max(0, m.base) : m.base + (bundleMap.get(m.id) || 0) + (grantMap.get(m.id) || 0);
    const used = usedMap.get(m.id) || 0;
    const share = total > 0 ? Math.round((100 * used) / total) : 0;
    const elapsedDays = Math.max(1, (nowMs - m.cycleStart.getTime()) / 86400000);
    const cycleDays = Math.max(elapsedDays, (m.cycleEnd.getTime() - m.cycleStart.getTime()) / 86400000);
    const projectedPct = total > 0 && used > 0 && elapsedDays >= 2 ? Math.round((100 * ((used / elapsedDays) * cycleDays)) / total) : share;
    const willRunOut = total > 0 && share < 100 && projectedPct >= 100 && elapsedDays >= 2;
    return [m.id, { id: m.id, name: m.name, used, total, pct: share, projectedPct, willRunOut }];
  }));
  return agencies.map((a) => byId.get(a.id) || { id: a.id, name: a.name, used: 0, total: 0, pct: 0, projectedPct: 0, willRunOut: false });
}

/** Agencies (not test ones) that used at least SYSTEM_ALERT_QUOTA_PCT of their current cycle's credits. */
async function nearLimit(db, { now = new Date(), pct = require("./systemAlerts").limits().quotaPct } = {}) {
  const rows = await usageByAgency(db, { now, includeInactive: true });
  return rows.filter((a) => a.total > 0 && a.pct >= pct);
}

module.exports = { nearLimit, usageByAgency, OLD_FLYER_CREDITS, parsePrices, pricesText, costOf, ownerOverview, savePlans, saveBundles, saveActionsAndRates, COST_KEY, COST_DEFAULT, requestMore, requestsOf, pendingRequests, grant, decideRequest, monthKey, refresh, ensureFresh, FX_DEFAULT, FX_KEY, planningRate, plans, planById, bundles, actions, actionMap, creditsFor, usedThisMonth, poolFor, marginOf };
