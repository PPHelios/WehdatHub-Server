// lib/uptime.js — Is the server up: a job marks each clock minute once in ops_daily (kind "uptime", name "server"). Uptime is the
// minutes seen out of the minutes passed since the first mark. The day table's other readers ask for their own kind.
"use strict";

const OpsDaily = require("./opsDaily");
const Stages = require("../domain/leadStages");

const MINUTE = 60 * 1000;
const DAY_MINUTES = 24 * 60;
const KIND = "uptime";
const NAME = "server";
const minuteOf = (at) => Math.floor(new Date(at).getTime() / MINUTE);

/** Runs every scheduler tick; the watermark keeps the last minute marked and the first one ever (the scheduler lets one instance run it). */
const uptimeJob = () => ({
  name: "uptime",
  everyMs: 50 * 1000, // under a minute: a tick a few ms early must not skip its minute
  run: async ({ pool, now, watermark }) => {
    const minute = minuteOf(now);
    if (watermark?.minute >= minute) return { counts: { marked: 0 } };
    await OpsDaily.record(pool, { kind: KIND, name: NAME, ms: 0, ok: true, now });
    return { counts: { marked: 1 }, watermark: { first: watermark?.first ?? minute, minute } };
  }
});

/**
 * Uptime over the Cairo days from `back` days ago up to today (days = how many): { pct, downMinutes }, both null with under a day of
 * marks. `offset` moves the window back (30 = the 30 days before).
 */
async function uptime(pool, { days = 30, offset = 0, now = new Date() } = {}) {
  const from = Stages.cairoDayAt(now, 1 - days - offset, 0);
  const to = offset ? Stages.cairoDayAt(now, 1 - offset, 0) : now;
  const { rows: [r] } = await pool.query(
    `SELECT (SELECT (watermark->>'first')::bigint FROM crm_jobs WHERE name = 'uptime') AS first,
            (SELECT coalesce(sum(runs), 0)::int FROM ops_daily WHERE kind = '${KIND}' AND name = '${NAME}' AND day >= $1::date AND day < $2::date) AS seen`,
    [Stages.cairoDay(from), Stages.cairoDay(Stages.cairoDayAt(now, 1 - offset, 12))]
  );
  const passed = r.first === null ? 0 : minuteOf(to) - Math.max(minuteOf(from), Number(r.first));
  if (passed < DAY_MINUTES) return { pct: null, downMinutes: null };
  const downMinutes = Math.max(0, passed - r.seen);
  return { pct: Math.floor((1000 * (passed - downMinutes)) / passed) / 10, downMinutes };
}

module.exports = { uptimeJob, uptime };
