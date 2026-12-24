// tests/unit/slow-requests.test.js — Slow-request log: a slow page is stored in error_events once a minute per route; fast ones are not.
// Every request also counts into ops_daily (route latency), which is not part of this test.
"use strict";

const Slow = require("../../lib/slowRequests");

function run(ms, route = "/x") {
  const pool = { query: jest.fn(() => Promise.resolve({ rows: [] })) };
  let onFinish;
  const res = { statusCode: 200, on: (_e, fn) => (onFinish = fn) };
  const t = jest.spyOn(process.hrtime, "bigint").mockReturnValueOnce(0n).mockReturnValueOnce(BigInt(ms) * 1000000n);
  Slow.middleware(pool)({ method: "GET", baseUrl: "/app", path: route, session: {} }, res, () => {});
  onFinish();
  t.mockRestore();
  return pool.query.mock.calls.filter(([sql]) => /error_events/.test(sql));
}

test("a matched route is counted; an unmatched URL is not", async () => {
  const pool = { query: jest.fn(() => Promise.resolve({ rows: [] })) };
  let onFinish;
  const res = { statusCode: 500, on: (_e, fn) => (onFinish = fn) };
  Slow.middleware(pool)({ method: "POST", baseUrl: "/api/v1", path: "/leads/5", route: { path: "/leads/:id" } }, res, () => {});
  onFinish();
  Slow.middleware(pool)({ method: "GET", baseUrl: "", path: "/static/a.png" }, { statusCode: 200, on: (_e, fn) => (onFinish = fn) }, () => {});
  onFinish();
  await require("../../lib/opsDaily").flush(pool);
  const routeWrites = pool.query.mock.calls.filter(([, p]) => p && p[1] === "route");
  expect(routeWrites).toHaveLength(1);
  expect(routeWrites[0][1]).toEqual(expect.arrayContaining(["POST /api/v1/leads/:id", 1, 1]));
});

test("a slow page is stored once a minute and a fast one is not", () => {
  expect(run(500, "/fast")).toHaveLength(0);
  expect(run(3000, "/slow")).toHaveLength(1);
  expect(run(3000, "/slow")).toHaveLength(0);
});

// The mocked tests above can't see the table's own rules, so this one saves a slow page into a real database.
test("the database accepts a slow page", async () => {
  const h = await require("../harness/app").createHarness();
  try {
    await h.pool.query("INSERT INTO error_events (kind, source, fingerprint, message) VALUES ('slow', 'web', 'slow:GET /x', 'Slow page: 3000 ms')");
    const { rows } = await h.pool.query("SELECT count(*)::int AS n FROM error_events WHERE kind = 'slow'");
    expect(rows[0].n).toBe(1);
  } finally {
    await require("../harness/app").closeHarness();
  }
}, 60000);
