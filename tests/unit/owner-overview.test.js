// tests/unit/owner-overview.test.js — The owner Overview's pure rules: activation funnel, dormant agencies, estimated monthly
// value by plan, new vs recurring errors, overdue jobs and the search summary. Small samples show counts, never a %.
"use strict";

const O = require("../../services/ownerOverview");
const { rate } = O;

const NOW = new Date("2026-12-11T12:00:00Z");
const DAY = 86400000;
const ago = (d) => new Date(NOW.getTime() - d * DAY).toISOString();

describe("rate", () => {
  test("shows a % only from the minimum sample", () => {
    expect(rate(1, 3)).toEqual({ part: 1, whole: 3, enough: false, pct: null });
    expect(rate(5, 20)).toEqual({ part: 5, whole: 20, enough: true, pct: 25 });
    expect(rate(0, 0)).toEqual({ part: 0, whole: 0, enough: false, pct: null });
  });
});

describe("funnel", () => {
  test("counts each step after verification, small cohort gets no %", () => {
    const rows = [
      { verified_at: ago(10), first_unit: ago(9), first_lead: null, first_deal: null },
      { verified_at: ago(10), first_unit: ago(12), first_lead: ago(8), first_deal: null }, // unit before verify: not counted
      { verified_at: null, first_unit: ago(1), first_lead: null, first_deal: null } // never verified: not in the cohort
    ];
    const f = O.funnel(rows);
    expect(f.verified).toBe(2);
    expect(f.enough).toBe(false);
    expect(f.steps.map((s) => [s.key, s.part, s.pct])).toEqual([["unit", 1, null], ["lead", 1, null], ["deal", 0, null]]);
  });

  test("a % from 10 verified agencies", () => {
    const rows = Array.from({ length: 10 }, (_, i) => ({ verified_at: ago(20), first_unit: i < 4 ? ago(15) : null, first_lead: null, first_deal: null }));
    const f = O.funnel(rows);
    expect(f.enough).toBe(true);
    expect(f.steps[0]).toMatchObject({ part: 4, whole: 10, pct: 40 });
  });
});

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
  const paid = (id, planId, months, plan) => ({ id, effective: { source: "paid", plan: plan || require("../../domain/plans").planById(planId) }, last_months: months });

  test("uses the period's price divided into months, grouped by plan", () => {
    const v = O.monthlyValue([paid("a", "team", 6), paid("b", "team", 1), paid("c", "office", 12)]);
    expect(v.enough).toBe(true);
    expect(v.paying).toBe(3);
    // team 6 months: 3235 / 6 = 539; team 1 month: 599; office 12 months: 17900 / 12 = 1492
    expect(v.totalEgp).toBe(539 + 599 + 1492);
    expect(v.byPlan.map((p) => [p.id, p.count])).toEqual([["office", 1], ["team", 2]]);
  });

  test("unknown period falls back to the shortest sold period; pilots and trials are not counted", () => {
    const v = O.monthlyValue([paid("a", "solo", 0), { id: "p", effective: { source: "pilot", plan: require("../../domain/plans").planById("office") }, last_months: 1 }, { id: "t", effective: { source: "trial" }, last_months: null }]);
    expect(v).toMatchObject({ enough: true, paying: 1, totalEgp: 199 });
  });

  test("no paying agency: not enough data, zero value", () => {
    expect(O.monthlyValue([])).toEqual({ enough: false, paying: 0, totalEgp: 0, byPlan: [] });
  });
});

describe("newVsRecurring", () => {
  test("a fingerprint first seen in the last 24 hours is new; the rest recur", () => {
    const r = O.newVsRecurring([
      { fingerprint: "a", first_at: ago(0.5), n: 3 },
      { fingerprint: "b", first_at: ago(3), n: 10 }
    ], NOW);
    expect(r).toEqual({ fingerprints: 2, newFingerprints: 1, recurringFingerprints: 1, newEvents: 3, events: 13 });
  });

  test("no errors: all zero", () => {
    expect(O.newVsRecurring([], NOW)).toEqual({ fingerprints: 0, newFingerprints: 0, recurringFingerprints: 0, newEvents: 0, events: 0 });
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

describe("searchInsights", () => {
  test("counts the open queues, the nightly check time and the top words", () => {
    const s = O.searchInsights({
      summary: { now: { searches: 4, zero: 1 }, open: { words: 2, reports: 1, audit: 0 }, lastChecked: "2026-12-10T23:00:00Z" },
      words: [{ w: "كمباوند", n: 7 }, { w: "x", n: 1 }]
    });
    expect(s.open).toEqual({ words: 2, reports: 1, audit: 0 });
    expect(s.zero).toMatchObject({ part: 1, whole: 4, enough: false, pct: null });
    expect(s.lastChecked).toBe("2026-12-10T23:00:00.000Z");
    expect(s.topWords).toEqual([{ word: "كمباوند", n: 7 }, { word: "x", n: 1 }]);
  });

  test("no searches and no check yet", () => {
    const s = O.searchInsights({ summary: { now: {}, open: {}, lastChecked: null } });
    expect(s).toMatchObject({ searches: 0, lastChecked: null, topWords: [] });
    expect(s.zero.pct).toBeNull();
  });
});
