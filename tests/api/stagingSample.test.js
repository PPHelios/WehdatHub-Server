// Staging sample data (lib/staging.js): every screen it promises has rows, names never say "test", a second refresh works,
// the fixed code signs in only a test phone, and nothing of it runs on live.
"use strict";
jest.mock("../../lib/whatsapp", () => require("../harness/fake-whatsapp"));
jest.mock("../../lib/ai", () => require("../harness/fake-ai"));
jest.mock("../../lib/supabase", () => require("../harness/fake-supabase"));
const { createHarness, closeHarness } = require("../harness/app");
const Staging = require("../../lib/staging");
const Links = require("../../lib/links");

jest.setTimeout(600000);
const env = { STAGING: "true", TEST_SWITCH_PHONE: "01099900011", STAGING_LOGIN_CODE: "246810" };
const NOW = new Date("2026-12-12T10:00:00Z");
let h;
beforeAll(async () => {
  h = await createHarness();
  await Staging.ensureSample(h.pool, env);
  await Staging.refresh(h.pool, env, { now: NOW });
});
afterAll(() => closeHarness());

const count = async (sql) => (await h.query(sql, [Staging.AGENCY_ID]))[0].n;

test.each([
  "listings", "leads", "lead_events", "viewings", "deals", "campaigns", "projects", "cold_call_rows", "saved_searches", "notifications",
  "share_links", "compare_links", "shortlist_answers", "leases", "portal_enquiries", "review_items", "lead_requests", "unit_access_requests", "price_sheets", "usage_events"
])("%s has sample rows", async (table) => {
  expect(await count(`SELECT count(*)::int n FROM ${table} WHERE agency_id = $1`)).toBeGreaterThan(0);
});

test("the test account has its own work today", async () => {
  const me = (await h.query("SELECT id FROM brokers WHERE phone_normalized = '201099900011'"))[0];
  const own = async (sql) => (await h.query(sql, [me.id]))[0].n;
  expect(await own("SELECT count(*)::int n FROM leads WHERE assigned_broker_id = $1")).toBeGreaterThan(0);
  expect(await own("SELECT count(*)::int n FROM viewings WHERE broker_id = $1 AND starts_at::date = date '2026-12-12'")).toBeGreaterThan(0);
});

test("no person or unit title says test", async () => {
  expect(await count("SELECT (SELECT count(*) FROM listings WHERE agency_id = $1 AND title ~* '\\mtest\\M')::int + (SELECT count(*) FROM leads WHERE agency_id = $1 AND name ~* '\\mtest\\M')::int + (SELECT count(*) FROM brokers WHERE agency_id = $1 AND name ~* '\\mtest\\M')::int AS n")).toBe(0);
});

test("the fixed code is for a test phone on staging only", () => {
  const me = { phone_normalized: "201099900011" };
  expect(Staging.codeAccepted(me, "246810", env)).toBe(true);
  expect(Staging.codeAccepted({ phone_normalized: "201000000000" }, "246810", env)).toBe(false);
  expect(Staging.codeAccepted(me, "246810", { ...env, STAGING: "" })).toBe(false);
});

test("a second refresh works for every role of the test account", async () => {
  for (const role of ["manager", "owner"]) {
    await h.pool.query("UPDATE brokers SET role = $1 WHERE phone_normalized = '201099900011'", [role]);
    await Staging.refresh(h.pool, env, { now: NOW });
    expect(await Staging.refreshedAt(h.pool)).toBe(NOW.toISOString());
  }
});

test("staging refuses a database with other agencies", async () => {
  await expect(Staging.assertOwnDatabase(h.pool, env)).rejects.toThrow("other agencies");
  expect(() => require("../../config").loadConfig({ ...env, PUBLIC_BASE_URL: "https://example.com" })).toThrow("PUBLIC_BASE_URL=https://staging.");
});

test("live never refreshes", async () => {
  await expect(Staging.refresh(h.pool, {})).rejects.toThrow("not_staging");
});

test("each site links to the other", () => {
  expect(Links.otherSiteUrl({ STAGING: "true", PUBLIC_BASE_URL: "https://staging.example.com" })).toBe("https://example.com");
  expect(Links.otherSiteUrl({})).toBeNull();
});

test("staging offers a way to sign in with no bot and no WhatsApp", async () => {
  const before = process.env.STAGING;
  process.env.STAGING = "true";
  try {
    const config = { whatsapp: { enabled: false }, telegram: { botUsername: "" } };
    await expect(require("../../services/signinChannels").channels(h.pool, { config })).resolves.toMatchObject({ telegram: true, any: true });
  } finally {
    if (before === undefined) delete process.env.STAGING;
    else process.env.STAGING = before;
  }
});
