// tests/unit/credits-reservation.test.js — Verifies held vs. spent credit accounting, Cairo month-end boundary, and agency-serialized reservation.
"use strict";

jest.mock("../../lib/whatsapp", () => require("../harness/fake-whatsapp"));
jest.mock("../../lib/telegram", () => require("../harness/fake-telegram"));
jest.mock("../../lib/ai", () => require("../harness/fake-ai"));
jest.mock("../../lib/supabase", () => require("../harness/fake-supabase"));

const { createHarness, closeHarness } = require("../harness/app");
const Credits = require("../../services/credits");
const Billing = require("../../services/billing");

jest.setTimeout(90000);

let h;
beforeEach(async () => {
  h = await createHarness();
});
afterAll(() => closeHarness());

test("usedThisMonth excludes reserved rows by default and includes unexpired reserved rows when includeReserved=true", async () => {
  const now = new Date("2026-12-05T10:00:00Z"); // 12:00 Africa/Cairo
  const brokerId = h.BROKERS.broker.id;
  await h.pool.query(
    `INSERT INTO helper_actions (agency_id, broker_id, action_id, request_hash, channel, credits_amount, billing_status, expires_at, created_at, captured_at)
     VALUES
       ($1, $2, 'act-cap', 'h1', 'text', 1, 'captured', $3, $4, $4),
       ($1, $2, 'act-res-live', 'h2', 'voice', 3, 'reserved', $5, $4, NULL),
       ($1, $2, 'act-res-exp', 'h3', 'voice', 3, 'reserved', $6, $4, NULL),
       ($1, $2, 'act-rel', 'h4', 'text', 1, 'released', $5, $4, NULL)`,
    [
      h.AGENCY_A,
      brokerId,
      new Date(now.getTime() + 60000).toISOString(),
      now.toISOString(),
      new Date(now.getTime() + 60000).toISOString(),
      new Date(now.getTime() - 1000).toISOString()
    ]
  );

  expect(await Credits.usedThisMonth(h.pool, h.AGENCY_A, { now })).toBe(1);
  expect(await Credits.usedThisMonth(h.pool, h.AGENCY_A, { now, includeReserved: true })).toBe(4);
  expect(await Credits.usedThisMonth(h.pool, h.AGENCY_A, { now, brokerId })).toBe(1);
  expect(await Credits.usedThisMonth(h.pool, h.AGENCY_A, { now, brokerId, includeReserved: true })).toBe(4);
  expect(await Credits.usedThisMonth(h.pool, h.AGENCY_A, { now, brokerId: h.BROKERS.colleague.id, includeReserved: true })).toBe(0);
});

test("reservation spanning Cairo month-end stays attributed to created_at month", async () => {
  // 2026-11-30 23:59:59 Africa/Cairo = 2026-11-30T21:59:59Z
  const novEnd = new Date("2026-11-30T21:59:59Z");
  // 2026-12-01 00:00:02 Africa/Cairo = 2026-11-30T22:00:02Z
  const decStart = new Date("2026-11-30T22:00:02Z");
  const brokerId = h.BROKERS.broker.id;

  await h.pool.query(
    `INSERT INTO helper_actions (agency_id, broker_id, action_id, request_hash, channel, credits_amount, billing_status, expires_at, created_at, captured_at)
     VALUES ($1, $2, 'act-month-edge', 'h-edge', 'text', 1, 'captured', $3, $4, $5)`,
    [h.AGENCY_A, brokerId, new Date(novEnd.getTime() + 60000).toISOString(), novEnd.toISOString(), decStart.toISOString()]
  );

  expect(await Credits.usedThisMonth(h.pool, h.AGENCY_A, { now: novEnd })).toBe(1);
  expect(await Credits.usedThisMonth(h.pool, h.AGENCY_A, { now: decStart })).toBe(0);
});

test("Billing.reserveAgencyCredits blocks when needed > remaining pool", async () => {
  const now = new Date("2026-12-05T10:00:00Z");
  await h.pool.query("UPDATE agencies SET plan = 'free', trial_ends_at = NULL, paid_until = NULL, pilot = false WHERE id = $1", [h.AGENCY_A]);
  // Free plan has 80 credits. Pre-fill 78 captured.
  await h.pool.query(
    `INSERT INTO helper_actions (agency_id, broker_id, action_id, request_hash, channel, credits_amount, billing_status, expires_at, created_at, captured_at)
     VALUES ($1, $2, 'act-pre', 'h-pre', 'text', 78, 'captured', $3, $4, $4)`,
    [h.AGENCY_A, h.BROKERS.broker.id, now.toISOString(), now.toISOString()]
  );

  // Voice (3 credits) needs 3, only 2 left -> must reject.
  await expect(
    Billing.reserveAgencyCredits(h.pool, {
      agencyId: h.AGENCY_A,
      brokerId: h.BROKERS.broker.id,
      credits: 3,
      now,
      runner: async () => "should-not-run"
    })
  ).rejects.toMatchObject({ code: "PLAN_QUOTA_EXCEEDED" });

  // Text (1 credit) fits -> succeeds.
  const ok = await Billing.reserveAgencyCredits(h.pool, {
    agencyId: h.AGENCY_A,
    brokerId: h.BROKERS.broker.id,
    credits: 1,
    now,
    runner: async () => "reserved-ok"
  });
  expect(ok).toBe("reserved-ok");
});
