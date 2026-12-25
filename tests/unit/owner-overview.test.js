// tests/unit/owner-overview.test.js — The owner's shared pure rules: dormant agencies, estimated monthly value by plan and overdue jobs.
"use strict";

const O = require("../../services/ownerOverview");

const NOW = new Date("2026-12-11T12:00:00Z");
const DAY = 86400000;
const ago = (d) => new Date(NOW.getTime() - d * DAY).toISOString();

describe("dormant", () => {
  const agency = (over) => ({ id: over.id || "x", name: "A", approval: "approved", created_at: ago(60), effective: { source: "paid", until: null }, ...over });

  test("a paid agency quiet for 7 days is dormant; an active one is not", () => {
    const quiet = agency({ id: "q" }), active = agency({ id: "a" }), never = agency({ id: "n" });
    const d = O.dormant([quiet, active, never], NOW, new Map([["q", ago(8)], ["a", ago(2)]]));
    expect(d.count).toBe(2);
    expect(d.agencies.map((a) => a.id)).toEqual(["q", "n"]);
  });

  test("a trial ending within 14 days and quiet counts; a trial ending later does not", () => {
    const soon = agency({ id: "s", effective: { source: "trial", until: new Date(NOW.getTime() + 5 * DAY).toISOString() } });
    const later = agency({ id: "l", effective: { source: "trial", until: new Date(NOW.getTime() + 30 * DAY).toISOString() } });
    expect(O.dormant([soon, later], NOW, new Map([["s", ago(9)], ["l", ago(9)]])).agencies.map((a) => a.id)).toEqual(["s"]);
  });

  test("agencies under 14 days old are never dormant, they count as fresh", () => {
    const young = agency({ id: "y", created_at: ago(5) });
    expect(O.dormant([young], NOW)).toEqual({ count: 0, agencies: [], fresh: 1 });
  });

  test("unapproved and free agencies are left out", () => {
    const pending = agency({ id: "p", approval: "pending" });
    const free = agency({ id: "f", effective: { source: "free", until: null } });
    expect(O.dormant([pending, free], NOW).count).toBe(0);
  });
});

describe("monthlyValue", () => {
  const paid = (id, planId, egp, months, over = {}) => ({ id, effective: { source: "paid", plan: require("../../domain/plans").planById(planId) }, paid_egp: egp, paid_months: months, ...over });

  test("uses the amount paid divided into months, grouped by plan", () => {
    const v = O.monthlyValue([paid("a", "team", 3235, 6), paid("b", "team", 599, 1), paid("c", "office", 17900, 12)]);
    expect(v.enough).toBe(true);
    expect(v.paying).toBe(3);
    // team 6 months: 3235 / 6 = 539; team 1 month: 599; office 12 months: 17900 / 12 = 1492
    expect(v.totalEgp).toBe(539 + 599 + 1492);
    expect(v.byPlan.map((p) => [p.id, p.count])).toEqual([["office", 1], ["team", 2]]);
  });

  test("an old price stays what was paid, and an upgrade adds its monthly difference", () => {
    expect(O.agencyValue(paid("a", "solo", 150, 1))).toBe(150); // the list says 199 now
    expect(O.agencyValue(paid("a", "team", 199, 1, { upgrade_egp: 400 }))).toBe(599);
  });

  test("gifts, plans set by hand, pilots, trials, suspended and test agencies are not counted", () => {
    const office = require("../../domain/plans").planById("office");
    const v = O.monthlyValue([
      paid("a", "solo", 199, 1), paid("gift", "solo", 0, 1), paid("hand", "solo", null, null), paid("off", "solo", 199, 1, { suspended_at: "2026-12-01" }), paid("test", "solo", 199, 1, { is_test: true }),
      paid("guided", "office", 199, 1, { guided_pilot: true }), { id: "p", effective: { source: "pilot", plan: office }, paid_egp: 199, paid_months: 1 }, { id: "t", effective: { source: "trial" } }
    ]);
    expect(v).toMatchObject({ enough: true, paying: 1, totalEgp: 199 });
  });

  test("no paying agency: not enough data, zero value", () => {
    expect(O.monthlyValue([])).toEqual({ enough: false, paying: 0, totalEgp: 0, byPlan: [] });
  });
});

describe("overdueJobs", () => {
  const every = { fast: 60000, daily: DAY };
  test("a failed job, or one not finished for twice its interval, needs a look", () => {
    const jobs = [
      { name: "fast", last_status: "ok", last_finished_at: new Date(NOW.getTime() - 60000).toISOString() },
      { name: "fast", last_status: "ok", last_finished_at: new Date(NOW.getTime() - 5 * 60000).toISOString() },
      { name: "daily", last_status: "failed", last_finished_at: new Date(NOW.getTime() - 1000).toISOString() },
      { name: "daily", last_status: "ok", last_finished_at: new Date(NOW.getTime() - 3 * DAY).toISOString() }
    ];
    const o = O.overdueJobs(jobs, NOW, { ...every, daily: DAY });
    expect(o.total).toBe(4);
    expect(o.count).toBe(3);
    expect(o.jobs.map((j) => j.failed)).toEqual([false, true, false]);
  });

  test("a job that never finished yet is on its first run, not late", () => {
    expect(O.overdueJobs([{ name: "fast", last_status: "running", last_finished_at: null }], NOW, every).count).toBe(0);
  });

  test("a job without a known interval is judged only by its failure", () => {
    const o = O.overdueJobs([{ name: "unknown", last_status: "ok", last_finished_at: null }], NOW, {});
    expect(o.count).toBe(0);
  });
});
