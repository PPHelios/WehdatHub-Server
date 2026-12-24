// lib/opsDaily.js — Daily counters per scheduler job ('job') and per web route ('route'): runs, errors, time, latency buckets.
// Jobs write at once (they run rarely). Routes are counted in memory and written once a minute per route and day, so a busy
// route does not queue on one database row. Monitoring only: a failed write drops those counts and never throws.
"use strict";

const EDGES = [100, 250, 500, 1000, 2000, 5000, 10000]; // bucket upper bounds in ms; the last bucket is 10 s and up
const BUCKETS = EDGES.length + 1;
const FLUSH_MS = 60000;

const pending = new Map(); // day|kind|name → counts not written yet
let timer = null;
let heldPool = null;

function bucketOf(ms) {
  const i = EDGES.findIndex((e) => ms < e);
  return i < 0 ? BUCKETS - 1 : i;
}

/** Upper bound (ms) of the bucket where the p-th share (0–1) of runs ends; 10000 means "10 s and up". null when no runs. */
function percentileMs(counts, p) {
  const total = counts.reduce((a, b) => a + b, 0);
  if (!total) return null;
  let acc = 0;
  for (let i = 0; i < counts.length; i++) {
    acc += counts[i];
    if (acc >= p * total) return EDGES[Math.min(i, EDGES.length - 1)];
  }
  return EDGES[EDGES.length - 1];
}

const CAIRO_DAY = new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Cairo", year: "numeric", month: "2-digit", day: "2-digit" });

/** Today's day in Cairo, as YYYY-MM-DD. */
function cairoDay(now = new Date()) {
  return CAIRO_DAY.format(now);
}

function addRun(entry, { ms, ok }) {
  const t = Math.max(0, Math.round(Number(ms) || 0));
  entry.runs += 1;
  entry.errors += ok ? 0 : 1;
  entry.sum += t;
  entry.max = Math.max(entry.max, t);
  entry.bins[bucketOf(t)] += 1;
  return entry;
}

const emptyEntry = (day, kind, name) => ({ day, kind, name: String(name).slice(0, 200), runs: 0, errors: 0, sum: 0, max: 0, bins: Array(BUCKETS).fill(0) });

async function upsert(pool, e) {
  const cols = e.bins.map((_, i) => `b${i}`);
  const sets = cols.map((c) => `${c} = ops_daily.${c} + EXCLUDED.${c}`).join(", ");
  await pool.query(
    `INSERT INTO ops_daily (day, kind, name, runs, errors, sum_ms, max_ms, ${cols.join(", ")})
     VALUES ($1::date, $2, $3, $4, $5, $6, $7, ${e.bins.map((_, i) => `$${8 + i}`).join(", ")})
     ON CONFLICT (day, kind, name) DO UPDATE SET runs = ops_daily.runs + EXCLUDED.runs, errors = ops_daily.errors + EXCLUDED.errors,
       sum_ms = ops_daily.sum_ms + EXCLUDED.sum_ms, max_ms = GREATEST(ops_daily.max_ms, EXCLUDED.max_ms), ${sets}`,
    [e.day, e.kind, e.name, e.runs, e.errors, e.sum, e.max, ...e.bins]
  );
}

/** Writes one run now (scheduler jobs, and the once-a-minute uptime mark). opts.now is for tests and catch-up. */
async function record(pool, opts) {
  try {
    await upsert(pool, addRun(emptyEntry(cairoDay(opts.now), opts.kind, opts.name), opts));
  } catch {
    // monitoring only
  }
}

/** Counts one run in memory; flush() writes it (every minute from the timer). */
function count(pool, opts) {
  heldPool = pool;
  const day = cairoDay();
  const key = `${day}|${opts.kind}|${opts.name}`;
  if (!pending.has(key)) pending.set(key, emptyEntry(day, opts.kind, opts.name));
  addRun(pending.get(key), opts);
  if (!timer) {
    timer = setInterval(() => flush(), FLUSH_MS);
    timer.unref();
  }
}

/** Writes every counted route run now. Called by the timer and on shutdown. */
async function flush(pool = heldPool) {
  if (!pool || !pending.size) return;
  const batch = [...pending.values()];
  pending.clear();
  for (const e of batch) {
    try {
      await upsert(pool, e);
    } catch {
      // monitoring only
    }
  }
}

/** Per route or job over the period, from ops_daily: runs, errors, average and p95, max. */
async function table(pool, kind, since) {
  const sums = Array.from({ length: BUCKETS }, (_, i) => `sum(b${i})::int AS b${i}`).join(", ");
  const { rows } = await pool.query(
    `SELECT name, sum(runs)::int AS runs, sum(errors)::int AS errors,
       round(sum(sum_ms)::numeric / nullif(sum(runs), 0))::int AS avg_ms, max(max_ms) AS max_ms, ${sums}
     FROM ops_daily WHERE kind = $1 AND day >= ($2::timestamptz AT TIME ZONE 'Africa/Cairo')::date
     GROUP BY name ORDER BY runs DESC LIMIT 25`,
    [kind, since]
  );
  return rows.map((r) => ({
    name: r.name, runs: r.runs, errors: r.errors, avgMs: r.avg_ms, maxMs: r.max_ms,
    p95Ms: percentileMs(Array.from({ length: BUCKETS }, (_, i) => r[`b${i}`]), 0.95)
  }));
}

module.exports = { cairoDay, bucketOf, percentileMs, record, count, flush, table };
