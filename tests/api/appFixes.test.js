// tests/api/appFixes.test.js — Quick app fixes: off until the platform owner opens them, for the phones they chose; the update
// server answers phones only while open, and takes uploads only with the token.
"use strict";

jest.mock("../../lib/whatsapp", () => require("../harness/fake-whatsapp"));
jest.mock("../../lib/ai", () => require("../harness/fake-ai"));

const request = require("supertest");
const { createHarness, closeHarness } = require("../harness/app");
const { signIn, csrfOf } = require("../harness/web");
const WebAuth = require("../../lib/webAuth");
const { resetConfig } = require("../../config");

const TOKEN = "t".repeat(40);
let h;
beforeAll(async () => { h = await createHarness(); });
afterAll(async () => { await closeHarness(); delete process.env.APP_FIXES_TOKEN; delete process.env.OWNER_BROKER_IDS; resetConfig(); });

const env = (vars) => { Object.assign(process.env, vars); resetConfig(); };
const tokenOf = async (key) => (await WebAuth.createSession(h.pool, { id: h.BROKERS[key].id, agency_id: h.BROKERS[key].agency_id })).sid;
const open = async (key) => {
  const r = request(h.app.app).get("/api/v1/app-fixes");
  if (key) r.set("Authorization", `Bearer ${await tokenOf(key)}`);
  return (await r.expect(200)).body.open;
};
const admin = (path) => request(h.app.app).get(`/app-fixes/admin${path}`);

test("off at first: no phone looks for a fix and the update server is closed", async () => {
  expect(await open("broker")).toBe(false);
  expect(await open(null)).toBe(false);
  await request(h.app.app).get("/app-fixes/version").expect(404);
});

test("uploads need the token; without one set, the door is not there", async () => {
  await admin("/version").set("Authorization", "Bearer undefined").expect(404);
  env({ APP_FIXES_TOKEN: "short" });
  await admin("/version").set("Authorization", "Bearer short").expect(404);
  env({ APP_FIXES_TOKEN: TOKEN });
  await admin("/version").expect(401);
  await admin("/version").set("Authorization", `Bearer ${TOKEN}x`).expect(401);
  const channels = await admin("/channels").set("Authorization", `Bearer ${TOKEN}`);
  expect(channels.status).toBe(200); // the tables of migration 211 are the ones this version of the library expects
});

test("only the platform owner turns it on: chosen phones, then everyone, then off again", async () => {
  env({ OWNER_BROKER_IDS: h.BROKERS.admin.id });
  const { agent } = await signIn(h, "admin");
  const page = (await agent.get("/app/owner?lang=en&tab=more&section=settings")).text;
  const card = page.slice(page.indexOf('id="app-fixes"'));
  expect(card).toMatch(/name="mode" value="off" checked/);
  const _csrf = csrfOf(page);
  const set = (mode, phones = "") => agent.post("/app/owner/app-fixes").type("form").send({ _csrf, mode, phones });
  expect((await set("list")).status).toBe(422);
  expect((await set("list", `+${h.BROKERS.broker.phone}`)).status).toBe(200);
  expect([await open("broker"), await open("colleague"), await open(null)]).toEqual([true, false, false]);
  // Pilot mode: the update server itself answers chosen phones only.
  await request(h.app.app).get("/app-fixes/version").expect(404);
  await request(h.app.app).get("/app-fixes/version").set("Authorization", `Bearer ${await tokenOf("colleague")}`).expect(404);
  const pilotVersion = await request(h.app.app).get("/app-fixes/version").set("Authorization", `Bearer ${await tokenOf("broker")}`).expect(200);
  expect(pilotVersion.body.version).toBe("1.2.12");
  expect(String(pilotVersion.headers.vary || "")).toMatch(/Authorization/i);
  await request(h.app.app).get("/app-fixes/artifacts/v2/missing/from/builtin").expect(404);
  await request(h.app.app).get("/app-fixes/artifacts/v2/missing/from/builtin").set("Authorization", `Bearer ${await tokenOf("colleague")}`).expect(404);
  const pilotArt = await request(h.app.app).get("/app-fixes/artifacts/v2/missing/from/builtin").set("Authorization", `Bearer ${await tokenOf("broker")}`);
  expect(pilotArt.headers["cache-control"]).toBe("private, no-store");
  expect(String(pilotArt.headers.vary || "")).toMatch(/Authorization/i);
  await set("all");
  expect([await open("colleague"), await open(null)]).toEqual([true, true]);
  const RateLimit = require("../../lib/rateLimit");
  const origApiGate = RateLimit.apiGate;
  const gateSpy = jest.spyOn(RateLimit, "apiGate").mockImplementationOnce((p, res, bucket, lim) => {
    expect(bucket).toMatch(/^app_fixes:ip:/);
    expect(lim).toEqual(RateLimit.LIMITS.appFixesIp);
    return origApiGate(p, res, bucket, { limit: 0, windowSec: 60 });
  });
  const limited = await request(h.app.app).get("/app-fixes/version").expect(429);
  expect(Number(limited.headers["retry-after"])).toBeGreaterThanOrEqual(1);
  expect(gateSpy).toHaveBeenCalledTimes(1);
  gateSpy.mockRestore();
  await set("off");
  expect(await open("broker")).toBe(false);
  await request(h.app.app).get("/app-fixes/version").expect(404);
  env({ OWNER_BROKER_IDS: h.BROKERS.colleague.id });
  expect((await set("all")).status).toBe(404);
  expect(await open("broker")).toBe(false);
});
