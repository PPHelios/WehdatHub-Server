// lib/scheduler.js — In-process job scheduler (P5): one tick a minute in two lanes, each job run by one instance
"use strict";

const crypto = require("crypto");
const OpsDaily = require("./opsDaily");
const ERROR_ROW_EVERY_MS = 10 * 60 * 1000;

/**
 * Jobs: { name, everyMs, run({ pool, now, watermark, log }) → { counts?, watermark? } }.
 *
 * Every instance ticks; a job runs on exactly one of them. The claim is one short transaction:
 * pg_try_advisory_xact_lock on the job's key, then the crm_jobs row is checked (due? not already
 * running?) and stamped with the start time before anything runs. A second instance, or a second
 * tick in the same instance, finds the row stamped and skips. The job itself runs outside that
 * transaction and records its outcome, watermark and a `crm_job_<name>` telemetry row (counts only).
 *
 * Jobs read their watermark and catch up on everything since, so a sleeping instance (Render Free)
 * runs late after waking, never twice and never skipping work.
 */

// A row left 'running' longer than this (crashed instance) may be claimed again.
const STALE_RUNNING_MS = 10 * 60 * 1000;
const JOB_TIMEOUT_MS = 5 * 60 * 1000; // a job that runs longer is marked failed so it cannot hold up the jobs after it
// Jobs due this often (reminders, alerts, late replies) tick on their own, so a long hourly job never delays them.
const QUICK_MS = 60 * 1000;

/** Stable 48-bit advisory lock key per job name. */
function lockKey(name) {
  const h = crypto.createHash("sha1").update(`crm_job:${name}`).digest();
  return Number(h.readUIntBE(0, 6));
}

const toMs = (v) => (v ? new Date(v).getTime() : 0);

function createScheduler({ pool, jobs = [], tickMs = 60000, enabled = false, log = console, onError = null, jobTimeoutMs = JOB_TIMEOUT_MS } = {}) {
  let timer = null;
  let first = null; // the first tick, shortly after start
  const current = [null, null]; // the tick in progress in each lane: quick, slow
  const failedAt = new Map(); // job name → time its last error row was written
  const working = new Map(); // job name → start time of a run that has not ended, even after it timed out

  /** Claims a due job; returns its crm_jobs row, or null when it isn't this instance's to run. */
  async function claim(job, now) {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const lock = await client.query("SELECT pg_try_advisory_xact_lock($1) AS ok", [lockKey(job.name)]);
      if (!lock.rows[0].ok) {
        await client.query("ROLLBACK");
        return null;
      }
      await client.query("INSERT INTO crm_jobs (name) VALUES ($1) ON CONFLICT (name) DO NOTHING", [job.name]);
      const { rows } = await client.query("SELECT * FROM crm_jobs WHERE name = $1 FOR UPDATE", [job.name]);
      const row = rows[0];
      const sinceStart = now - toMs(row.last_started_at);
      const unfinished = row.last_status === "running" || (row.last_status === "failed" && !row.last_finished_at);
      const busy = unfinished && sinceStart < Math.max(job.everyMs, STALE_RUNNING_MS);
      if (busy || (row.last_started_at && sinceStart < job.everyMs)) {
        await client.query("ROLLBACK");
        return null;
      }
      await client.query(
        `UPDATE crm_jobs SET last_started_at = $2, last_status = 'running', run_count = run_count + 1 WHERE name = $1`,
        [job.name, new Date(now).toISOString()]
      );
      await client.query("COMMIT");
      return row;
    } catch (err) {
      await client.query("ROLLBACK").catch(() => {});
      throw err;
    } finally {
      client.release();
    }
  }

  async function finish(job, { status, error, err, watermark, counts, ms, now, unfinished = false }) {
    await pool.query(
      `UPDATE crm_jobs SET last_finished_at = $6, last_status = $3, last_error = $4,
              watermark = COALESCE($5::jsonb, watermark)
        WHERE name = $1 AND last_started_at = $2`,
      [job.name, new Date(now).toISOString(), status, error, watermark ? JSON.stringify(watermark) : null, unfinished ? null : new Date(now).toISOString()]
    );
    // Every run is counted per day in ops_daily (runs, errors, time). A failed run also goes to error_events (through onError
    // when there is one, which alerts too), so the error history stays.
    await OpsDaily.record(pool, { kind: "job", name: job.name, ms, ok: status === "success" });
    // A job that fails every run writes one error row per 10 minutes, not one per run.
    if (status !== "success" && (!failedAt.has(job.name) || now - failedAt.get(job.name) >= ERROR_ROW_EVERY_MS)) {
      failedAt.set(job.name, now);
      if (onError && err) await Promise.resolve(onError(err, job)).catch(() => {});
      else await pool
        .query(
          "INSERT INTO error_events (kind, source, fingerprint, message, path, metadata) VALUES ('error', 'job', $1, $2, $3, $4::jsonb)",
          [`job:${job.name}`, String(error || "job failed").slice(0, 500), `job:${job.name}`, JSON.stringify({ ms, status, counts: counts || {} })]
        )
        .catch(() => {});
    }
  }

  async function runJob(job, now) {
    // A timed-out run cannot be cancelled: do not start a second one beside it. After STALE_RUNNING_MS it counts as hung.
    if (working.has(job.name) && now - working.get(job.name) < STALE_RUNNING_MS) return { name: job.name, ran: false };
    const row = await claim(job, now);
    if (!row) return { name: job.name, ran: false };
    const t0 = Date.now();
    let run;
    let timedOut = false;
    try {
      let timer;
      const timeoutMs = job.timeoutMs || jobTimeoutMs;
      const limit = new Promise((_, reject) => {
        timer = setTimeout(() => {
          timedOut = true;
          reject(new Error(`job timed out after ${timeoutMs} ms`));
        }, timeoutMs);
      });
      working.set(job.name, now);
      run = Promise.resolve().then(() => job.run({ pool, now: new Date(now), watermark: row.watermark || {}, log }));
      const ended = () => { if (working.get(job.name) === now) working.delete(job.name); };
      run.then(ended, ended);
      const out = (await Promise.race([run, limit]).finally(() => clearTimeout(timer))) || {};
      await finish(job, { status: "success", error: null, watermark: out.watermark, counts: out.counts, ms: Date.now() - t0, now });
      return { name: job.name, ran: true, status: "success", counts: out.counts || {} };
    } catch (err) {
      // Error text only: jobs must never put personal data into errors (P3).
      const error = String(err && err.message ? err.message : err).slice(0, 300);
      log.error?.(`[SCHEDULER] job ${job.name} failed: ${error}`);
      await finish(job, { status: "failed", error, err, ms: Date.now() - t0, now, unfinished: timedOut }).catch(() => {});
      if (timedOut) {
        const ended = () => pool.query(`UPDATE crm_jobs SET last_finished_at = NOW()
          WHERE name = $1 AND last_started_at = $2 AND last_status = 'failed' AND last_finished_at IS NULL`,
        [job.name, new Date(now).toISOString()]).catch(() => {});
        run.then(ended, ended);
      }
      return { name: job.name, ran: true, status: "failed", error };
    }
  }

  /** Runs every due job once, in order; a failing job doesn't stop the others. */
  async function tick({ now = Date.now(), only = jobs } = {}) {
    const at = now instanceof Date ? now.getTime() : now;
    const results = [];
    for (const job of only) {
      try {
        results.push(await runJob(job, at));
      } catch (err) {
        log.error?.(`[SCHEDULER] claim for ${job.name} failed: ${err.message}`);
        results.push({ name: job.name, ran: false, error: err.message });
      }
    }
    return results;
  }

  function start() {
    if (!enabled || timer || !jobs.length) return false;
    const lanes = [jobs.filter((j) => j.everyMs <= QUICK_MS), jobs.filter((j) => j.everyMs > QUICK_MS)];
    const loop = () => lanes.forEach((only, i) => {
      if (current[i] || !only.length) return; // that lane's previous tick is still running
      current[i] = tick({ only }).finally(() => (current[i] = null));
    });
    timer = setInterval(loop, tickMs);
    timer.unref?.();
    first = setTimeout(loop, 5000);
    first.unref?.();
    return true;
  }

  /** Stops ticking and waits for the ticks in progress (called first on drain). */
  async function stop() {
    if (timer) clearInterval(timer);
    if (first) clearTimeout(first);
    timer = first = null;
    await Promise.allSettled(current);
  }

  return { tick, start, stop, jobs };
}

module.exports = { createScheduler, lockKey, STALE_RUNNING_MS };
