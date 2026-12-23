// tests/unit/helper-actions.test.js — Verifies helper_actions reserve/capture/release, request_hash binding, authz re-check on replay, and expiry.
"use strict";

jest.mock("../../lib/whatsapp", () => require("../harness/fake-whatsapp"));
jest.mock("../../lib/telegram", () => require("../harness/fake-telegram"));
jest.mock("../../lib/ai", () => require("../harness/fake-ai"));
jest.mock("../../lib/supabase", () => require("../harness/fake-supabase"));

const { createHarness, closeHarness } = require("../harness/app");
const HelperActions = require("../../services/helperActions");
const Credits = require("../../services/credits");

jest.setTimeout(90000);

let h;
beforeEach(async () => {
  h = await createHarness();
});
afterAll(() => closeHarness());

test("begin rejects same actionId with a different requestHash (action_id_mismatch)", async () => {
  const actor = h.BROKERS.broker;
  const first = await HelperActions.begin(h.pool, actor, {
    actionId: "act-mismatch-1",
    channel: "text",
    requestHash: HelperActions.hashRequest({ q: "الفانل عامل إيه؟", mode: "auto", channel: "text" }),
    correlationId: "corr-1"
  });
  expect(first.status).toBe("reserved");

  await expect(
    HelperActions.begin(h.pool, actor, {
      actionId: "act-mismatch-1",
      channel: "text",
      requestHash: HelperActions.hashRequest({ q: "مين مهتم؟", mode: "auto", channel: "text" }),
      correlationId: "corr-2"
    })
  ).rejects.toMatchObject({ code: "ACTION_ID_MISMATCH" });
});

test("capture rejects an expired reservation (late AI reply) with 0 credits charged", async () => {
  const actor = h.BROKERS.broker;
  const t0 = new Date("2026-12-05T10:00:00Z");
  await HelperActions.begin(h.pool, actor, {
    actionId: "act-expire-1",
    channel: "text",
    requestHash: "hash-exp",
    correlationId: "corr-exp",
    ttlMs: 1000,
    now: t0
  });

  const late = await HelperActions.capture(h.pool, actor, {
    actionId: "act-expire-1",
    responseJson: { headline: "late" },
    now: new Date(t0.getTime() + 5000)
  });
  expect(late.ok).toBe(false);
  expect(late.expired).toBe(true);
  expect(await Credits.usedThisMonth(h.pool, h.AGENCY_A, { now: t0 })).toBe(0);
});

test("replay rechecks current actor authorization and denies if broker was deactivated", async () => {
  const actor = h.BROKERS.broker;
  const hash = HelperActions.hashRequest({ q: "الفانل عامل إيه؟", mode: "auto", channel: "text" });
  const t0 = new Date("2026-12-05T10:00:00Z");
  await HelperActions.begin(h.pool, actor, { actionId: "act-authz-1", channel: "text", requestHash: hash, correlationId: "c1", now: t0 });
  await HelperActions.capture(h.pool, actor, { actionId: "act-authz-1", responseJson: { headline: "ok" }, now: t0 });

  // Deactivate broker before replay
  await h.pool.query("UPDATE brokers SET is_active = false WHERE id = $1", [actor.id]);

  await expect(
    HelperActions.begin(h.pool, actor, { actionId: "act-authz-1", channel: "text", requestHash: hash, correlationId: "c2", now: t0 })
  ).rejects.toMatchObject({ code: "REPLAY_FORBIDDEN" });
});

test("cancel keeps original captured charge and prevents subsequent confirm execution", async () => {
  const actor = h.BROKERS.broker;
  const hash = HelperActions.hashRequest({ q: "انقل L-0101 للتفاوض", mode: "auto", channel: "text" });
  const t0 = new Date("2026-12-05T10:00:00Z");
  await HelperActions.begin(h.pool, actor, { actionId: "act-cancel-1", channel: "text", requestHash: hash, correlationId: "c3", now: t0 });
  await HelperActions.capture(h.pool, actor, {
    actionId: "act-cancel-1",
    responseJson: { headline: "preview" },
    previewJson: { kind: "stage", targetRef: "L-0101" },
    confirmPayload: { kind: "stage", leadId: "00000000-0000-0000-0000-000000000001", stage: "negotiation", expectedVersion: 1 },
    now: t0
  });

  const cancelled = await HelperActions.cancel(h.pool, actor, { actionId: "act-cancel-1", now: t0 });
  expect(cancelled.confirmStatus).toBe("cancelled");
  expect(await Credits.usedThisMonth(h.pool, h.AGENCY_A, { now: t0 })).toBe(1);

  let executed = 0;
  const afterCancel = await HelperActions.confirm(h.pool, actor, {
    actionId: "act-cancel-1",
    executor: async () => {
      executed += 1;
      return { ok: true };
    },
    now: t0
  });
  expect(afterCancel.ok).toBe(false);
  expect(afterCancel.status).toBe("cancelled");
  expect(executed).toBe(0);
});

test("once the AI call started, a cancel or an expiry keeps the charge and the late answer is still saved", async () => {
  const actor = h.BROKERS.broker;
  const t0 = new Date();
  const later = new Date(t0.getTime() + 5000);
  const start = async (actionId) => {
    await HelperActions.begin(h.pool, actor, { actionId, channel: "text", requestHash: "hs", ttlMs: 1000, now: t0 });
    await HelperActions.markAiStarted(h.pool, { agencyId: actor.agency_id, actionId });
  };
  await start("act-started-1");
  await HelperActions.cancel(h.pool, actor, { actionId: "act-started-1", now: t0 });
  await start("act-started-2");
  await HelperActions.expireAbandoned(h.pool, { now: later });
  expect(await Credits.usedThisMonth(h.pool, h.AGENCY_A)).toBe(2);
  const late = await HelperActions.capture(h.pool, actor, { actionId: "act-started-2", responseJson: { headline: "late" }, now: later });
  expect(late.ok).toBe(true);
  expect(late.row.response_json.headline).toBe("late");
  expect(await Credits.usedThisMonth(h.pool, h.AGENCY_A)).toBe(2);
});
