// services/systemAlerts.js — Alerts for the CRM owner (the product owner, OWNER_BROKER_IDS) about the app itself: an
// error spike, AI calls failing, an agency near the end of its credits, a payment waiting for a day. Each check runs
// hourly and notifies only the CRM owner, through the notification centre (kind "system_alert": Telegram, push or inbox,
// as chosen in their settings). The same alert is not sent again within a cooldown (the dedupe key carries the window).
// Numbers are settings (SYSTEM_ALERT_* environment variables) with the defaults below.
"use strict";

const Notifications = require("../lib/notifications");
const Credits = require("./credits");
const { getConfig } = require("../config");

const HOUR = 3600 * 1000;
const num = (name, d) => (Number(process.env[name]) > 0 ? Number(process.env[name]) : d);

/** The thresholds, read each run so a changed setting applies without a restart. */
function limits() {
  return {
    errorsPerHour: num("SYSTEM_ALERT_ERRORS_PER_HOUR", 20), // at least this many errors in an hour …
    errorMultiple: num("SYSTEM_ALERT_ERROR_MULTIPLE", 3), // … and this many times the same hour's average of the last 7 days
    aiFailPct: num("SYSTEM_ALERT_AI_FAIL_PCT", 25),
    aiMinCalls: num("SYSTEM_ALERT_AI_MIN_CALLS", 10),
    quotaPct: num("SYSTEM_ALERT_QUOTA_PCT", 90),
    paymentHours: num("SYSTEM_ALERT_PAYMENT_HOURS", 24),
    aiDailyUsd: num("SYSTEM_ALERT_AI_DAILY_USD", 5),
    failedSignIns: num("SYSTEM_ALERT_FAILED_SIGNINS", 10),
    exportsPerDay: num("SYSTEM_ALERT_EXPORTS_PER_DAY", 3),
    deliveryFailures: num("SYSTEM_ALERT_DELIVERY_FAILURES", 5), // at least this many failed sends in 3 hours …
    deliveryFailPct: num("SYSTEM_ALERT_DELIVERY_FAIL_PCT", 20), // … and this share of the sends tried
    digestJobIdleMin: num("SYSTEM_ALERT_DIGEST_JOB_IDLE_MIN", 20), // the 5-minute brief and digest job silent for this long (08:00 to 22:00)
    cooldownHours: num("SYSTEM_ALERT_COOLDOWN_HOURS", 6)
  };
}

/** The alerts that are due now: [{ key, category, title, body, url?, once? }] (key is stable per condition, so a cooldown can dedupe it; once = never repeat the same key). */
async function due(pool, { now = new Date() } = {}) {
  const lim = limits();
  const out = [];
  const since = (ms) => new Date(now.getTime() - ms).toISOString();

  // 1. Error spike: this hour against the average hour of the previous 7 days.
  const [e] = (await pool.query(
    `SELECT count(*) FILTER (WHERE created_at >= $1)::int AS last_hour,
            count(*) FILTER (WHERE created_at < $1 AND created_at >= $2)::int AS before
       FROM error_events WHERE kind = 'error' AND created_at >= $2
        AND NOT EXISTS (SELECT 1 FROM error_states s WHERE s.fingerprint = error_events.fingerprint AND s.state = 'ignored')`,
    [since(HOUR), since(7 * 24 * HOUR)]
  )).rows;
  const avg = e.before / (7 * 24 - 1);
  if (e.last_hour >= lim.errorsPerHour && e.last_hour >= lim.errorMultiple * avg) {
    out.push({
      key: "errors",
      category: "errors",
      title: `🚨 ${e.last_hour} errors in the last hour (usually ${Math.round(avg * 10) / 10} an hour)`,
      body: "Open Problems.",
      url: "/app/owner?tab=problems"
    });
  }

  // Account deletions close to, or past, their 30 days.
  const [d] = (await pool.query("SELECT count(*)::int AS n FROM account_deletion_requests WHERE handled_at IS NULL AND confirmed_at < $1", [since(25 * 24 * HOUR)])).rows;
  if (d.n) out.push({ key: "deletions", category: "security", title: `🗑️ ${d.n} account deletion(s) due within 5 days or overdue`, body: "Open Account deletions.", url: "/app/owner?tab=more&section=deletions" });

  // 2. AI calls failing.
  const [a] = (await pool.query(
    `SELECT count(*)::int AS calls, count(*) FILTER (WHERE status = 'failed')::int AS failed
       FROM operation_logs WHERE created_at >= $1 AND model_used IS NOT NULL`,
    [since(HOUR)]
  )).rows;
  if (a.calls >= lim.aiMinCalls && (100 * a.failed) / a.calls >= lim.aiFailPct) {
    out.push({ key: "ai_failures", category: "ai", title: `🤖 ${a.failed} of ${a.calls} AI calls failed in the last hour`, body: "Open the board's AI tab." });
  }

  // 3. An agency near the end of its monthly credits.
  for (const ag of await Credits.nearLimit(pool, { now, pct: lim.quotaPct })) {
    out.push({ key: `quota:${ag.id}`, category: "credits", title: `📈 ${ag.name} has used ${ag.pct}% of this month's credits`, body: `${ag.used} of ${ag.total}.`, url: `/app/owner/agencies/${ag.id}` });
  }

  // 4. A credit request or a payment waiting for too long.
  const { rows: asks } = await pool.query(
    `SELECT r.id, a.name FROM credit_requests r JOIN agencies a ON a.id = r.agency_id
      WHERE r.status = 'pending' AND NOT a.is_test AND r.created_at < $1 ORDER BY r.created_at LIMIT 10`,
    [since(lim.paymentHours * HOUR)]
  );
  for (const r of asks) out.push({ key: `credit_request:${r.id}`, category: "payments", title: `🔔 A credit request from ${r.name} has waited over ${lim.paymentHours} hours`, body: "Answer it on the Money tab.", url: "/app/owner?tab=money" });
  const { rows: pay } = await pool.query(
    `SELECT p.id, a.name FROM payments p JOIN agencies a ON a.id = p.agency_id
      WHERE p.status = 'pending' AND NOT a.is_test AND p.created_at < $1 ORDER BY p.created_at LIMIT 10`,
    [since(lim.paymentHours * HOUR)]
  );
  for (const p of pay) out.push({ key: `payment:${p.id}`, category: "payments", title: `💳 A payment from ${p.name} has waited over ${lim.paymentHours} hours`, body: "Confirm or cancel it on the Money page.", url: "/app/owner?tab=money" });

  // 5. The AI bill for the last 24 hours (estimated from the logged tokens) is over the daily limit.
  const [spend] = (await pool.query("SELECT COALESCE(sum(estimated_cost_usd), 0)::float AS usd FROM operation_logs WHERE created_at >= $1 AND model_used IS NOT NULL", [since(24 * HOUR)])).rows;
  if (spend.usd >= lim.aiDailyUsd) {
    out.push({ key: `ai_spend:${now.toISOString().slice(0, 10)}`, category: "ai", title: `💸 AI spend is about $${spend.usd.toFixed(2)} in the last 24 hours (limit $${lim.aiDailyUsd})`, body: "Open the board's AI tab." });
  }

  // 5b. The weekly storage check found files nothing points to (a dry run unless deleting is switched on).
  // Once per weekly run: the key carries that run's finish time, and "once" skips the cooldown window in run().
  const [store] = (await pool.query("SELECT watermark, last_finished_at FROM crm_jobs WHERE name = 'storage_check'")).rows;
  const storeRun = store?.last_finished_at ? new Date(store.last_finished_at).toISOString() : "0";
  if (store?.watermark?.orphans > 0 && store.watermark.dry_run) {
    out.push({ key: `storage_orphans:${storeRun}`, category: "storage", once: true, title: `🗑️ ${store.watermark.orphans} unused photo files (${Math.round(store.watermark.bytes / 1048576)} MB) found in storage`, body: store.watermark.suspicious
      ? "More than half of the files looked unused, so nothing was deleted. Check the list by hand before trusting it."
      : `Deletion is OFF (dry run only). Set ${store.watermark.r2 ? "R2_CLEANUP_DELETE" : "STORAGE_CLEANUP_DELETE"} to true in Coolify to remove them.` });
  } else if (store?.watermark?.orphans > 0) {
    const left = store.watermark.orphans - (store.watermark.deleted || 0);
    out.push({ key: `storage_deleted:${storeRun}`, category: "storage", once: true, title: `🗑️ Deleted ${store.watermark.deleted || 0} unused photo files from storage this week`, body: left > 0 ? `${left} more are still unused and will be removed in the next run.` : "No unused photo files are left." });
  }

  // 6. Unusual activity from the audit log: many failed sign-ins in an hour, or one person exporting the inventory again and again.
  const [fails] = (await pool.query("SELECT count(*)::int AS n FROM audit_logs WHERE action LIKE '% failed' AND created_at >= $1", [since(HOUR)])).rows;
  if (fails.n >= lim.failedSignIns) out.push({ key: "failed_signins", category: "security", title: `🔐 ${fails.n} failed sign-in attempts in the last hour`, body: "Check the agencies' activity logs." });
  const { rows: exp } = await pool.query(
    `SELECT a.broker_id, b.name, count(*)::int AS n FROM audit_logs a LEFT JOIN brokers b ON b.id = a.broker_id
      WHERE a.action = 'command_inventory_export' AND a.created_at >= $1 GROUP BY a.broker_id, b.name HAVING count(*) >= $2 LIMIT 10`,
    [since(24 * HOUR), lim.exportsPerDay]
  );
  for (const x of exp) out.push({ key: `exports:${x.broker_id}:${now.toISOString().slice(0, 10)}`, category: "security", title: `📤 ${x.name || "Someone"} exported the inventory ${x.n} times in a day`, body: "Check the agency's activity log." });
  out.push(...(await deliveryAlerts(pool, { now, lim, since })));
  // New places (compound names, areas, sub-zones) waiting for the owner: one alert an hour with the new ones counted together.
  const places = await require("./placeReview").counts(pool, since(HOUR));
  if (places.fresh > 0) {
    out.push({
      key: `places:${now.toISOString().slice(0, 13)}`,
      category: "places",
      title: `🆕 ${places.fresh} new ${places.fresh === 1 ? "place" : "places"} waiting for your approval (${places.total} in all)`,
      body: "Open the owner page, Places waiting.",
      url: "/app/owner#places"
    });
  }
  return out;
}

/**
 * Notification delivery health (Telegram, website push, app push): sends that fail, rows stuck before they went out, and
 * the morning brief or evening digest not finished when its window is nearly over (or the job not running at all).
 */
async function deliveryAlerts(pool, { now, lim, since }) {
  const out = [];
  const Digest = require("./dailyDigest");

  // Sends that failed after their retries, in the last 3 hours, and their share of everything that was tried.
  const [f] = (await pool.query(
    `SELECT count(*) FILTER (WHERE status = 'failed')::int AS failed, count(*) FILTER (WHERE status IN ('sent', 'failed'))::int AS tried,
            (array_agg(last_error ORDER BY created_at DESC) FILTER (WHERE status = 'failed'))[1] AS last_error
       FROM notifications WHERE created_at >= $1`,
    [since(3 * HOUR)]
  )).rows;
  if (f.failed >= lim.deliveryFailures && (100 * f.failed) / Math.max(f.tried, 1) >= lim.deliveryFailPct) {
    out.push({ key: "delivery_failures", category: "delivery", title: `📭 ${f.failed} of ${f.tried} notifications failed to send in the last 3 hours`, body: `Last error: ${f.last_error || "unknown"}. Telegram, website push or app push may be down.` });
  }

  // Saved but not sent (the sweep picks these up after 5 minutes), or waiting for a retry that never came.
  const [s] = (await pool.query(
    `SELECT count(*)::int AS n FROM notifications
      WHERE (status = 'pending' AND created_at < $1) OR (status IN ('held', 'queued') AND deliver_after < $2)`,
    [since(15 * 60 * 1000), since(30 * 60 * 1000)]
  )).rows;
  if (s.n > 0) out.push({ key: "delivery_stuck", category: "delivery", title: `⏳ ${s.n} notifications are stuck and not going out`, body: "The notifications job may not be running. Check Background jobs on the owner dashboard." });

  // The daily brief and digest: not finished near the end of their window, or their job has stopped.
  const { date, hour } = Digest.cairoDay(now);
  const [job] = (await pool.query("SELECT watermark, last_started_at, last_finished_at FROM crm_jobs WHERE name = 'daily_digest'")).rows;
  if (!job) return out; // the job has never been claimed on this server (scheduler off, or a fresh database)
  const mark = job.watermark || {};
  const [lateBrief, lateDigest] = [Digest.BRIEF_HOURS[1] - 1, Digest.DIGEST_HOURS[1] - 1].map((h) => hour >= h);
  if (lateBrief && hour < Digest.DIGEST_HOURS[0] && mark.brief !== date) {
    out.push({ key: `brief_late:${date}`, category: "delivery", once: true, title: "☀️ Today's morning brief did not finish going out", body: "Some brokers may not have received it. The window closes at noon (Cairo)." });
  }
  if (lateDigest && mark.digest !== date) {
    out.push({ key: `digest_late:${date}`, category: "delivery", once: true, title: "🌙 Today's evening digest did not finish going out", body: "Some managers may not have received it. The window closes at 10 pm (Cairo)." });
  }
  const awake = hour >= Digest.BRIEF_HOURS[0] && hour < Digest.DIGEST_HOURS[1];
  const idle = now.getTime() - new Date(job.last_finished_at || job.last_started_at || now).getTime();
  if (awake && idle > lim.digestJobIdleMin * 60 * 1000) {
    out.push({ key: `daily_job_idle:${date}:${hour}`, category: "delivery", once: true, title: "⏰ The daily brief and digest job has not run in a while", body: `Last finished: ${job.last_finished_at ? new Date(job.last_finished_at).toISOString() : "never"}. The server may be down or asleep.` });
  }
  return out;
}

/** The brokers who are the CRM owner (OWNER_BROKER_IDS) and still active. */
async function recipients(pool) {
  const ids = getConfig().owner.brokerIds;
  if (!ids.length) return [];
  const { rows } = await pool.query(
    "SELECT id, agency_id, name, role, is_active, preferred_lang, phone_number, phone_normalized, notify_prefs, telegram_chat_id FROM brokers WHERE id = ANY($1::uuid[]) AND is_active",
    [ids]
  );
  return rows;
}

/** Runs the checks and notifies the CRM owner once per condition per cooldown window. → { alerts, sent } */
async function run(pool, { now = new Date() } = {}) {
  const list = await recipients(pool);
  if (!list.length) return { alerts: 0, sent: 0 };
  const OwnerAlerts = require("../lib/ownerAlerts");
  const alerts = [];
  for (const a of await due(pool, { now })) if (await OwnerAlerts.allowed(pool, a.category)) alerts.push(a);
  const lim = limits();
  const window = Math.floor(now.getTime() / (lim.cooldownHours * HOUR));
  let sent = 0;
  for (const alert of alerts) {
    for (const owner of list) {
      const r = await Notifications.notifyBroker(pool, owner, {
        kind: "system_alert",
        dedupeKey: alert.once ? `system:${alert.key}` : `system:${alert.key}:${window}`,
        title: alert.title,
        body: alert.body,
        url: alert.url || "/app/owner",
        now
      }).catch((err) => {
        console.warn("System alert failed:", err.message);
        return null;
      });
      if (r && !r.duplicate) sent += 1;
    }
  }
  return { alerts: alerts.length, sent };
}

const alertJob = () => ({ name: "system_alerts", everyMs: HOUR, run: ({ pool, now }) => run(pool, { now }).then((counts) => ({ counts })) });

module.exports = { limits, due, recipients, run, alertJob };
