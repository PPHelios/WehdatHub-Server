"use strict";

const fs = require("fs");
const path = require("path");
const express = require("express");
const request = require("supertest");
const RateLimit = require("../../lib/rateLimit");
const ViewGuard = require("../../lib/viewGuard");
const LiveEvents = require("../../lib/liveEvents");
const TapGuard = require("../../lib/tapGuard");
const TestRole = require("../../lib/testRole");
const WaIntake = require("../../services/waIntake");
const LeadImports = require("../../services/leadImports");
const AiSwitches = require("../../services/aiSwitches");
const UsageLog = require("../../lib/usageLog");
const { mountLegal } = require("../../web/routes/legal");
const { mountApi } = require("../../api/index");
const SearchReview = require("../../web/routes/searchReview");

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

test("privacy policy names Meta once per language without duplicate measurement bullets", async () => {
  const app = express();
  mountLegal(app, { assets: { url: (p) => `/app/static/${p}` } });
  const en = (await request(app).get("/privacy?lang=en").expect(200)).text;
  const ar = (await request(app).get("/privacy?lang=ar").expect(200)).text;
  expect(en.match(/App install and sign-up measurement/g)).toHaveLength(1);
  expect(en).toContain("Meta (Facebook) SDK");
  expect(ar.match(/قياس تنزيل التطبيق والتسجيل/g)).toHaveLength(1);
  expect(ar).toContain("Meta (فيسبوك)");
});

test("waIntake.drain and leadImports.drain resolve cleanly when idle", async () => {
  await expect(WaIntake.drain()).resolves.toBeUndefined();
  await expect(LeadImports.drain()).resolves.toBeUndefined();
});

test("waIntake.drain clears pending timers", async () => {
  const prev = process.env.WHATSAPP_ENABLED;
  process.env.WHATSAPP_ENABLED = "true";
  const { resetConfig } = require("../../config");
  resetConfig();
  const clearSpy = jest.spyOn(global, "clearTimeout");
  try {
    const pool = {
      query: async (sql) => {
        if (sql.includes("FROM app_settings")) return { rows: [{ value: { mode: "all", phones: [] } }] };
        if (sql.includes("INSERT INTO wa_intake")) return { rows: [{ broker_id: "b-drain-timer" }] };
        return { rows: [] };
      }
    };
    const kept = await WaIntake.receive(pool, {
      entry: [{ changes: [{ value: { messages: [{ id: "m1", from: "201012345678", type: "text", text: { body: "apartment 150m" } }] } }] }]
    });
    expect(kept).toBe(1);
    await WaIntake.drain();
    expect(clearSpy).toHaveBeenCalled();
  } finally {
    clearSpy.mockRestore();
    if (prev === undefined) delete process.env.WHATSAPP_ENABLED;
    else process.env.WHATSAPP_ENABLED = prev;
    resetConfig();
  }
});

test("/platform POST fails closed with 503 audit_unavailable when audit write fails", async () => {
  const Audit = require("../../services/audit");
  const WebAuth = require("../../lib/webAuth");
  const Dash = require("../../services/dashboards");
  const Switches = require("../../services/platformSwitches");
  const sessionSpy = jest.spyOn(WebAuth, "getSession").mockResolvedValue({
    broker: { id: "00000000-0000-0000-0000-000000000099", agency_id: "00000000-0000-0000-0000-000000000001", role: "owner", preferred_lang: "en" }
  });
  const ownerSpy = jest.spyOn(Dash, "isOwner").mockReturnValue(true);
  const pauseSpy = jest.spyOn(Switches, "pause").mockImplementation(() => (_req, _res, next) => next());
  const auditSpy = jest.spyOn(Audit, "recordStrict").mockRejectedValue(new Error("audit db down"));
  try {
    const app = express();
    mountApi(app, { pool: { query: jest.fn() }, config: { bodyLimit: "512kb", whatsapp: { enabled: false } } });
    const res = await request(app)
      .post("/api/v1/platform/targets")
      .set("Authorization", "Bearer " + "a".repeat(32))
      .send({ note: "x" })
      .expect(503);
    expect(res.body.error).toBe("audit_unavailable");
    expect(auditSpy).toHaveBeenCalled();
  } finally {
    sessionSpy.mockRestore();
    ownerSpy.mockRestore();
    pauseSpy.mockRestore();
    auditSpy.mockRestore();
  }
});

test("createTapGuard caps busy and recent entries", () => {
  let now = 1000;
  const guard = TapGuard.createTapGuard({ windowMs: 3000, now: () => now, maxEntries: 3 });
  const c1 = guard.claim("b1", "btn");
  const c2 = guard.claim("b2", "btn");
  const c3 = guard.claim("b3", "btn");
  const c4 = guard.claim("b4", "btn"); // evicts b1
  expect([c1.ok, c2.ok, c3.ok, c4.ok]).toEqual([true, true, true, true]);
  expect(guard.claim("b1", "btn").ok).toBe(true); // b1 was evicted from busy
  c2.release();
  c3.release();
  c4.release();
  now += 100;
  const c5 = guard.claim("b5", "btn");
  c5.release(); // evicts/clears recent so b2 is no longer tracked
  expect(guard.claim("b2", "btn").ok).toBe(true);
});

test("testRole setViewing and setActing stay bounded", () => {
  for (let i = 0; i < 1005; i++) {
    TestRole.setViewing(`v-${i}`, true);
    TestRole.setActing(`a-${i}`, `b-${i}`);
  }
  expect(TestRole.isViewing("v-0")).toBe(false);
  expect(TestRole.isViewing("v-1004")).toBe(true);
  expect(TestRole.isActing("a-0")).toBe(false);
  expect(TestRole.isActing("a-1004")).toBe(true);
  for (let i = 0; i < 1005; i++) {
    TestRole.setViewing(`v-${i}`, false);
    TestRole.setActing(`a-${i}`, null);
  }
});

test("aiSwitches cache and usageLog seenToday stay bounded", async () => {
  const aiDb = { query: jest.fn().mockResolvedValue({ rows: [{ crm_settings: {} }] }) };
  for (let i = 0; i < 5005; i++) await AiSwitches.isOn(aiDb, `ag-${i}`, "ask");
  // Entry ag-0 was evicted once CACHE_MAX (5000) was reached, so re-reading it queries the DB again.
  const callsBefore = aiDb.query.mock.calls.length;
  await AiSwitches.isOn(aiDb, "ag-0", "ask");
  expect(aiDb.query.mock.calls.length).toBe(callsBefore + 1);
  AiSwitches.clearCache();

  const usageDb = { query: jest.fn().mockResolvedValue({ rows: [] }) };
  const day = new Date("2026-12-27T10:00:00Z");
  for (let i = 0; i < 10005; i++) await UsageLog.markActive(usageDb, { id: `u-${i}`, agency_id: "ag" }, "app", day);
  const uCallsBefore = usageDb.query.mock.calls.length;
  await UsageLog.markActive(usageDb, { id: "u-0", agency_id: "ag" }, "app", day);
  expect(usageDb.query.mock.calls.length).toBe(uCallsBefore + 1);
});

test("searchReview form helper uses html escaping and escapes special characters", async () => {
  const src = fs.readFileSync(path.join(__dirname, "../../web/routes/searchReview.js"), "utf8");
  const formLine = src.split("\n").find((l) => l.includes("const form =")) + "\n" + src.split("\n")[src.split("\n").findIndex((l) => l.includes("const form =")) + 1];
  expect(formLine).not.toContain("raw(");

  const Dash = require("../../services/dashboards");
  const Review = require("../../services/searchReview");
  const ownerSpy = jest.spyOn(Dash, "isOwner").mockReturnValue(true);
  const sumSpy = jest.spyOn(Review, "summary").mockResolvedValue({
    lastChecked: null,
    open: { reports: 1, audit: 0, words: 0 },
    now: { searches: 1, zero: 0, reports: 1, flagged: 0, ask: 0, ask_zero: 0, ask_differ: 0, ask_parser: 0, ask_used: 0, ask_refined: 0 },
    before: { searches: 0, zero: 0, reports: 0, flagged: 0, ask: 0, ask_zero: 0, ask_differ: 0, ask_parser: 0, ask_used: 0, ask_refined: 0 }
  });
  const payload = `<script>"'&`;
  const queueSpy = jest.spyOn(Review, "queue").mockResolvedValue({
    total: 1,
    rows: [{ query_text: payload, open_n: 1, reports: 1, findings: 0, total: 0 }]
  });
  try {
    const app = express();
    app.use((req, _res, next) => {
      req.session = { broker: { id: "o1", preferred_lang: "en" }, csrf: "tok" };
      next();
    });
    SearchReview.register(app, { pool: {}, page: (_req, res, { body }) => res.status(200).type("html").send(String(body)) });
    const html = (await request(app).get("/owner/searches").expect(200)).text;
    expect(html).not.toContain("<script>");
    expect(html).toContain(`value="&lt;script&gt;&quot;&#39;&amp;"`);
  } finally {
    ownerSpy.mockRestore();
    sumSpy.mockRestore();
    queueSpy.mockRestore();
  }
});
