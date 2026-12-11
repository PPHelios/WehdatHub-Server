// tests/unit/opsDaily.test.js — Latency buckets and p95 for the daily counters (lib/opsDaily.js).
"use strict";

const Ops = require("../../lib/opsDaily");

test("a run lands in the bucket for its time; 10 s and up is the last bucket", () => {
  expect(Ops.bucketOf(0)).toBe(0);
  expect(Ops.bucketOf(99)).toBe(0);
  expect(Ops.bucketOf(100)).toBe(1);
  expect(Ops.bucketOf(9999)).toBe(6);
  expect(Ops.bucketOf(10000)).toBe(7);
  expect(Ops.bucketOf(64000)).toBe(7);
});

test("p95 is the bucket where 95% of runs end; no runs gives null", () => {
  expect(Ops.percentileMs([0, 0, 0, 0, 0, 0, 0, 0], 0.95)).toBeNull();
  expect(Ops.percentileMs([95, 0, 0, 0, 0, 0, 0, 5], 0.95)).toBe(100);
  expect(Ops.percentileMs([0, 0, 0, 0, 0, 0, 0, 1], 0.95)).toBe(10000);
});

test("counted route runs are written together on flush", async () => {
  const pool = { query: jest.fn(() => Promise.resolve({ rows: [] })) };
  Ops.count(pool, { kind: "route", name: "GET /flush-test", ms: 300, ok: true });
  Ops.count(pool, { kind: "route", name: "GET /flush-test", ms: 3000, ok: false });
  expect(pool.query).not.toHaveBeenCalled();
  await Ops.flush(pool);
  const mine = pool.query.mock.calls.filter(([, p]) => p[2] === "GET /flush-test");
  expect(mine).toHaveLength(1);
  expect(mine[0][1].slice(0, 7)).toEqual([expect.any(String), "route", "GET /flush-test", 2, 1, 3300, 3000]);
});

test("record adds one run to today's row and never throws", async () => {
  const pool = { query: jest.fn(() => Promise.reject(new Error("db down"))) };
  await expect(Ops.record(pool, { kind: "route", name: "GET /x", ms: 300, ok: false })).resolves.toBeUndefined();
  const [sql, params] = pool.query.mock.calls[0];
  expect(sql).toMatch(/ON CONFLICT \(day, kind, name\)/);
  expect(params[0]).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  expect(params.slice(1, 7)).toEqual(["route", "GET /x", 1, 1, 300, 300]);
  expect(params.slice(7)).toEqual([0, 0, 1, 0, 0, 0, 0, 0]);
});
