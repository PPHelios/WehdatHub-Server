// tests/web/signup-guide-tracking.test.js — Non-blocking signup funnel & guide usage logging + owner dashboard analytics.
"use strict";

jest.mock("../../lib/whatsapp", () => require("../harness/fake-whatsapp"));
jest.mock("../../lib/telegram", () => require("../harness/fake-telegram"));
jest.mock("../../lib/ai", () => require("../harness/fake-ai"));
jest.mock("../../lib/supabase", () => require("../harness/fake-supabase"));

const request = require("supertest");
const { createHarness, closeHarness } = require("../harness/app");
const { resetConfig } = require("../../config");
const Signup = require("../../services/signup");
const UsageLog = require("../../lib/usageLog");
const OwnerGrowth = require("../../services/ownerGrowth");
const OwnerQuality = require("../../services/ownerQuality");

jest.setTimeout(90000);

let h;
beforeAll(async () => {
  process.env.TELEGRAM_BOT_USERNAME = "Wehdat_Hub_bot";
  resetConfig();
  h = await createHarness();
  await Signup.setOpen(h.pool, true);
});
afterAll(async () => {
  delete process.env.TELEGRAM_BOT_USERNAME;
  resetConfig();
  await closeHarness();
});

const flush = () => new Promise((r) => setTimeout(r, 40));

test("recordQuiet never throws when database fails synchronously or asynchronously and strips unknown meta keys", () => {
  const seen = [];
  const capture = { query: (_sql, args) => { seen.push(args); return Promise.resolve(); } };
  UsageLog.recordQuiet(capture, { agencyId: null, brokerId: null, channel: "web", events: [{ event: "guide_view", ok: true, ms: null, meta: { part: "start", secret: "drop-me" } }] });
  expect(JSON.parse(seen[0][6])).toEqual({ part: "start" });

  const syncBoom = { query: () => { throw new Error("sync boom"); } };
  const asyncBoom = { query: () => Promise.reject(new Error("async boom")) };
  const payload = { agencyId: null, brokerId: null, channel: "web", events: [{ event: "guide_view", ok: true, ms: null, meta: { part: "start" } }] };
  expect(() => UsageLog.recordQuiet(syncBoom, payload)).not.toThrow();
  expect(() => UsageLog.recordQuiet(asyncBoom, payload)).not.toThrow();
});

test("allowBeacon enforces per-IP cap and keeps active entries", () => {
  const cap = new Map();
  expect(UsageLog.allowBeacon(cap, "1.2.3.4", 2)).toBe(true);
  expect(UsageLog.allowBeacon(cap, "1.2.3.4", 2)).toBe(true);
  expect(UsageLog.allowBeacon(cap, "1.2.3.4", 2)).toBe(false);
  expect(UsageLog.allowBeacon(cap, "5.6.7.8", 2)).toBe(true);
});

test("signup page view and store button click are recorded without blocking", async () => {
  const r1 = await request(h.app.app).get("/app/signup?lang=en").set("User-Agent", "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0)");
  expect(r1.status).toBe(200);
  const r2 = await request(h.app.app).post("/app/signup/click").send({ platform: "ios" });
  expect(r2.status).toBe(204);
  const r3 = await request(h.app.app).post("/app/signup/click").send({ platform: "invalid" });
  expect(r3.status).toBe(204);
  const r4 = await request(h.app.app).post("/api/v1/auth/signup/start").set("X-App-Platform", "android");
  expect(r4.status).toBe(204);
  await flush();

  const track = await OwnerGrowth.signupTrack(h.pool, new Date());
  const byId = Object.fromEntries(track.steps.map((s) => [s.id, s.n]));
  expect(byId.signup_page_view).toBeGreaterThanOrEqual(1);
  expect(byId.signup_install_click).toBeGreaterThanOrEqual(1);
  expect(byId.signup_started).toBeGreaterThanOrEqual(1);
});

test("guide views log topic and distinguish guests from signed-in users, and show unused topics", async () => {
  const g1 = await request(h.app.app).get("/app/guide?tab=questions");
  expect(g1.status).toBe(200);
  const g2 = await request(h.app.app).get("/app/guide?page=search-units");
  expect(g2.status).toBe(200);
  await flush();

  const guide = await OwnerQuality.guideUsage(h.pool, new Date());
  expect(guide.total).toBeGreaterThanOrEqual(2);
  expect(guide.guests).toBeGreaterThanOrEqual(2);
  const parts = guide.top.map((t) => t.part);
  expect(parts).toContain("questions");
  expect(parts).toContain("search-units");
  expect(guide.unused.map((u) => u.part)).toContain("bot");
});

test("signupTrack captures failure reasons cleanly", async () => {
  await UsageLog.record(h.pool, {
    agencyId: null,
    brokerId: null,
    channel: "app",
    events: [
      { event: "signup_submitted", ok: false, ms: null, meta: { reason: "phone_taken", kind: "solo" } },
      { event: "signup_verified", ok: true, ms: null, meta: { platform: "android" } }
    ]
  });
  const track = await OwnerGrowth.signupTrack(h.pool, new Date());
  expect(track.failures).toEqual(expect.arrayContaining([{ reason: "phone_taken", n: 1 }]));
  expect(track.steps.find((s) => s.id === "signup_verified").n).toBeGreaterThanOrEqual(1);
});
