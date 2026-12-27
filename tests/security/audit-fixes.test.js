"use strict";

const RateLimit = require("../../lib/rateLimit");
const ViewGuard = require("../../lib/viewGuard");
const LiveEvents = require("../../lib/liveEvents");

test("the sample office is rate limited without writing to the database", async () => {
  const pool = { query: jest.fn() };
  const results = await ViewGuard.runSample(async () => {
    const out = [];
    for (let i = 0; i < 3; i++) out.push((await RateLimit.hit(pool, "test:sample", { limit: 2, windowSec: 60 })).allowed);
    return out;
  });
  expect(results).toEqual([true, true, false]);
  expect(pool.query).not.toHaveBeenCalled();
});

test("closeAll ends the live streams", () => {
  const res = { end: jest.fn() };
  LiveEvents.trackStream(res);
  LiveEvents.closeAll();
  expect(res.end).toHaveBeenCalled();
});
