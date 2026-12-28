// services/ownerQuality.js — How well the app works, for the platform owner's Quality page: slow screens, notifications, searches,
// app versions, features and people per week. It reads the same counters as the nightly board; test agencies are left out.
"use strict";

const AdminBoard = require("./adminBoard");
const Dash = require("./dashboards");
const Review = require("./searchReview");
const Period = require("../lib/period");
const UsageLog = require("../lib/usageLog");
const Stages = require("../domain/leadStages");
const { getConfig } = require("../config");
const { notTest } = require("../lib/testAgencies");

const DAY = 24 * 3600 * 1000;
const WEEKS = 8;

/** People and agencies that used the app in each of the last weeks (Saturday to Friday, Cairo), oldest first. */
async function peopleTrend(pool, now) {
  const thisWeek = Stages.cairoDay(Dash.weekStart(now));
  const weeks = Array.from({ length: WEEKS }, (_, i) => new Date(Date.parse(`${thisWeek}T00:00:00Z`) - (WEEKS - 1 - i) * 7 * DAY).toISOString().slice(0, 10));
  const { rows } = await pool.query(
    `SELECT ${Dash.weekBucket("created_at")} AS week, count(DISTINCT broker_id)::int AS people, count(DISTINCT agency_id)::int AS agencies FROM (${AdminBoard.activitySql()}) x WHERE created_at <= $3 GROUP BY 1`,
    [Stages.cairoMidnight(weeks[0]).toISOString(), Dash.ownerIds(), now.toISOString()]
  );
  const by = new Map(rows.map((r) => [r.week, r]));
  return weeks.map((week) => ({ week, people: by.get(week)?.people || 0, agencies: by.get(week)?.agencies || 0 }));
}

/** Guide views and section adoption (last 30 days): total, signed-in vs guest, top sections, and unused known sections. */
async function guideUsage(pool, now) {
  const Manual = require("../web/manualPages");
  const since = new Date(now.getTime() - 30 * DAY).toISOString();
  const { rows } = await pool.query(
    `SELECT coalesce(nullif(meta->>'part', ''), 'start') AS part,
            count(*)::int AS views,
            count(*) FILTER (WHERE broker_id IS NULL)::int AS guests,
            count(DISTINCT broker_id) FILTER (WHERE broker_id IS NOT NULL)::int AS users
       FROM usage_events
      WHERE created_at >= $1 AND event = $2 AND ${notTest("usage_events.agency_id")}
        AND (broker_id IS NULL OR NOT (broker_id = ANY($3::uuid[])))
      GROUP BY 1
      ORDER BY views DESC, part`,
    [since, UsageLog.GUIDE_EVENT, Dash.ownerIds()]
  );
  const total = rows.reduce((n, r) => n + r.views, 0);
  const guests = rows.reduce((n, r) => n + r.guests, 0);
  const seen = new Set(rows.map((r) => r.part));
  const known = ["start", "questions", "subscription", "bot", ...Manual.PAGES.map((p) => p.slug)];
  const labels = new Map([
    ["start", ["ابدأ من هنا", "Start here"]],
    ["questions", ["أسئلة البحث", "Search questions"]],
    ["subscription", ["الاشتراك والرصيد", "Subscription & credits"]],
    ["bot", ["تيليجرام (الدخول)", "Telegram (sign-in)"]],
    ...Manual.PAGES.map((p) => [p.slug, [p.label_ar, p.label_en]])
  ]);
  const labelOf = (part) => labels.get(part) || [part, part];
  const top = rows.slice(0, 10).map((r) => ({ part: r.part, label: labelOf(r.part), views: r.views, users: r.users }));
  const unused = known.filter((k) => !seen.has(k)).map((part) => ({ part, label: labelOf(part) }));
  return { total, guests, signedInViews: total - guests, top, unused };
}

async function load(pool, { now = new Date() } = {}) {
  const since7 = new Date(now.getTime() - 7 * DAY).toISOString();
  const [screens, delivery, search, { rows: versions }, features, trend, { rows: [reports] }, guide] = await Promise.all([
    AdminBoard.screenSpeed(pool, since7),
    Dash.deliveryHealth(pool, now),
    Review.summary(pool, Period.parse("7d", now)),
    // Each person's newest version on each kind of phone.
    pool.query(
      `SELECT platform, version, count(*)::int AS people FROM (
         SELECT DISTINCT ON (broker_id, meta->>'platform') coalesce(meta->>'platform', '') AS platform, meta->>'app_version' AS version FROM usage_events
          WHERE channel = 'app' AND created_at >= $1 AND broker_id IS NOT NULL AND meta->>'app_version' <> '' AND NOT (broker_id = ANY($2::uuid[])) AND ${notTest("usage_events.agency_id")}
          ORDER BY broker_id, meta->>'platform', created_at DESC, id DESC) x GROUP BY 1, 2 ORDER BY people DESC, version DESC`,
      [since7, Dash.ownerIds()]
    ),
    UsageLog.actionCounts(pool, { now }),
    peopleTrend(pool, now),
    pool.query(`SELECT count(*)::int AS open, min(created_at) AS oldest FROM error_events WHERE kind = 'report' AND resolved_at IS NULL AND ${notTest("error_events.agency_id")}`),
    guideUsage(pool, now)
  ]);
  const sum = (key) => delivery.days.reduce((n, d) => n + d[key], 0);
  return {
    slowScreens: screens.map((s) => ({ screen: s.screen, channel: s.channel, p50: s.p50_ms, p95: s.p95_ms, n: s.sent })).sort((a, b) => b.p95 - a.p95).slice(0, 10),
    notifications: { sent: sum("sent"), failed: sum("failed"), stuck: delivery.stuck },
    searches: { total: search.now.searches || 0, zero: search.now.zero || 0 },
    versions,
    features: features.map((f) => ({ id: f.key, people: f.people, uses: f.web + f.app })),
    peopleTrend: trend,
    reports: { open: reports.open, oldestAt: reports.oldest ? new Date(reports.oldest).toISOString() : null },
    crashUrl: getConfig().owner.crashUrl || null,
    guide
  };
}

module.exports = { peopleTrend, guideUsage, load };
