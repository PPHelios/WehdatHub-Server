// tests/web/session-cleanup.test.js — The daily cleanup of old import plans and ended sign-in sessions keeps whatever is still needed.
"use strict";

jest.mock("../../lib/whatsapp", () => require("../harness/fake-whatsapp"));
jest.mock("../../lib/ai", () => require("../harness/fake-ai"));
jest.mock("../../lib/supabase", () => require("../harness/fake-supabase"));

const { createHarness, closeHarness } = require("../harness/app");
const { cleanup } = require("../../services/sessionCleanup");

jest.setTimeout(90000);

let h;
beforeEach(async () => { h = await createHarness(); });
afterAll(closeHarness);

test("expired plans go after a week; an applied import stays while it can be undone", async () => {
  const add = (name, expired, applied) => h.query(
    `INSERT INTO web_imports (agency_id, broker_id, kind, filename, expires_at, applied_at)
     VALUES ($1, $2, 'excel', $3, NOW() - make_interval(days => $4::int), NOW() - make_interval(days => $5::int))`,
    [h.AGENCY_A, h.BROKERS.broker.id, name, expired, applied]);
  await add("open", -1, null);
  await add("just expired", 2, null);
  await add("old", 8, null);
  await add("undoable", 28, 29);
  await add("long applied", 40, 41);
  expect((await cleanup(h.pool)).imports).toBe(2);
  expect((await h.query("SELECT filename FROM web_imports ORDER BY filename")).map((r) => r.filename)).toEqual(["just expired", "open", "undoable"]);
});

test("sessions that ended over 30 days ago go, except each person's newest", async () => {
  await h.query("DELETE FROM web_sessions");
  const add = (id, who, made, ends, revoked = null) => h.query(
    `INSERT INTO web_sessions (id_hash, broker_id, agency_id, csrf_token, created_at, expires_at, revoked_at)
     VALUES ($1, $2, $3, 'x', NOW() - make_interval(days => $4::int), NOW() - make_interval(days => $5::int), NOW() - make_interval(days => $6::int))`,
    [id, h.BROKERS[who].id, h.AGENCY_A, made, ends, revoked]);
  await add("old", "broker", 60, 50);
  await add("signed out long ago", "broker", 45, 25, 40);
  await add("recent", "broker", 20, 10);
  await add("live", "broker", 1, -9);
  await add("only one", "colleague", 90, 80);
  expect((await cleanup(h.pool)).sessions).toBe(2);
  expect((await h.query("SELECT id_hash FROM web_sessions ORDER BY id_hash")).map((r) => r.id_hash)).toEqual(["live", "only one", "recent"]);
});
