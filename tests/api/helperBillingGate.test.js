// tests/api/helperBillingGate.test.js — Mandatory Phase 1 Server Gate: concurrent last-credit races, lost-reply & double-confirm idempotency.
"use strict";

jest.mock("../../lib/whatsapp", () => require("../harness/fake-whatsapp"));
jest.mock("../../lib/telegram", () => require("../harness/fake-telegram"));
jest.mock("../../lib/ai", () => require("../harness/fake-ai"));
jest.mock("../../lib/supabase", () => require("../harness/fake-supabase"));

const { createHarness, closeHarness } = require("../harness/app");
const { seedSharedHelperFixture, CLOCK } = require("../fixtures/sharedHelperFixture");
const HelperActions = require("../../services/helperActions");
const Credits = require("../../services/credits");
const Leads = require("../../services/leads");
const LeadCommand = require("../../services/leadCommand");

jest.setTimeout(90000);

let h;
beforeEach(async () => {
  h = await createHarness();
});
afterAll(() => closeHarness());

async function setRemainingCredits(pool, agencyId, brokerId, remaining, now = CLOCK) {
  await pool.query("UPDATE agencies SET plan = 'free', trial_ends_at = NULL, paid_until = NULL, pilot = false WHERE id = $1", [agencyId]);
  // Free plan = 80 credits.
  const preUsed = 80 - remaining;
  if (preUsed > 0) {
    await pool.query(
      `INSERT INTO helper_actions (agency_id, broker_id, action_id, request_hash, channel, credits_amount, billing_status, expires_at, created_at, captured_at)
       VALUES ($1, $2, 'pre-seed', 'h-pre', 'text', $3, 'captured', $4, $4, $4)`,
      [agencyId, brokerId, preUsed, now.toISOString()]
    );
  }
}

test("Server Gate 1a: two concurrent text helper requests competing for last 1 credit cannot overspend", async () => {
  const fx = await seedSharedHelperFixture(h.pool);
  const mona = (await h.query("SELECT * FROM brokers WHERE id = $1", [fx.ids.ACTORS.mona]))[0];
  await setRemainingCredits(h.pool, fx.ids.AGENCY_A, mona.id, 1);

  const [r1, r2] = await Promise.allSettled([
    HelperActions.begin(h.pool, mona, { actionId: "race-t1", channel: "text", requestHash: "ht1", now: CLOCK }),
    HelperActions.begin(h.pool, mona, { actionId: "race-t2", channel: "text", requestHash: "ht2", now: CLOCK })
  ]);

  const ok = [r1, r2].filter((r) => r.status === "fulfilled");
  const rejected = [r1, r2].filter((r) => r.status === "rejected");
  expect(ok).toHaveLength(1);
  expect(rejected).toHaveLength(1);
  expect(rejected[0].reason.code).toBe("PLAN_QUOTA_EXCEEDED");

  await HelperActions.capture(h.pool, mona, { actionId: ok[0].value.row.action_id, responseJson: { headline: "ok" }, now: CLOCK });
  expect(await Credits.usedThisMonth(h.pool, fx.ids.AGENCY_A, { now: CLOCK, includeReserved: true })).toBe(80);
});

test("Server Gate 1b: two concurrent voice helper requests competing for last 3 credits cannot overspend", async () => {
  const fx = await seedSharedHelperFixture(h.pool);
  const mona = (await h.query("SELECT * FROM brokers WHERE id = $1", [fx.ids.ACTORS.mona]))[0];
  await setRemainingCredits(h.pool, fx.ids.AGENCY_A, mona.id, 3);

  const [r1, r2] = await Promise.allSettled([
    HelperActions.begin(h.pool, mona, { actionId: "race-v1", channel: "voice", requestHash: "hv1", now: CLOCK }),
    HelperActions.begin(h.pool, mona, { actionId: "race-v2", channel: "voice", requestHash: "hv2", now: CLOCK })
  ]);

  const ok = [r1, r2].filter((r) => r.status === "fulfilled");
  const rejected = [r1, r2].filter((r) => r.status === "rejected");
  expect(ok).toHaveLength(1);
  expect(rejected).toHaveLength(1);
  expect(rejected[0].reason.code).toBe("PLAN_QUOTA_EXCEEDED");

  await HelperActions.capture(h.pool, mona, { actionId: ok[0].value.row.action_id, responseJson: { headline: "ok" }, now: CLOCK });
  expect(await Credits.usedThisMonth(h.pool, fx.ids.AGENCY_A, { now: CLOCK, includeReserved: true })).toBe(80);
});

test("Server Gate 1c: helper request vs existing paid route (LeadCommand.chargeApply) competing for last 1 credit", async () => {
  const fx = await seedSharedHelperFixture(h.pool);
  const mona = (await h.query("SELECT * FROM brokers WHERE id = $1", [fx.ids.ACTORS.mona]))[0];
  await setRemainingCredits(h.pool, fx.ids.AGENCY_A, mona.id, 1);

  const [helperRes] = await Promise.allSettled([
    HelperActions.begin(h.pool, mona, { actionId: "race-mix-1", channel: "text", requestHash: "hm1", now: CLOCK }),
    LeadCommand.chargeApply(h.pool, mona, { text: "خلي L-0101 مهتم", now: CLOCK })
  ]);
  if (helperRes.status === "fulfilled") {
    await HelperActions.capture(h.pool, mona, { actionId: "race-mix-1", responseJson: { headline: "ok" }, now: CLOCK });
  }
  const totalUsed = await Credits.usedThisMonth(h.pool, fx.ids.AGENCY_A, { now: CLOCK, includeReserved: true });
  expect(totalUsed).toBeLessThanOrEqual(80);
});

test("Server Gate 2: lost reply and double confirmation produce 1 charge and at most 1 mutation + audit event (text & voice)", async () => {
  const fx = await seedSharedHelperFixture(h.pool);
  const mona = (await h.query("SELECT * FROM brokers WHERE id = $1", [fx.ids.ACTORS.mona]))[0];
  const lead = fx.leads["L-0101"];

  for (const [channel, expectedCost, actionId] of [["text", 1, "cmd-text-1"], ["voice", 3, "cmd-voice-1"]]) {
    const reqHash = HelperActions.hashRequest({ q: `انقل L-0101 للتفاوض ${channel}`, mode: "auto", channel });
    await HelperActions.begin(h.pool, mona, { actionId, channel, requestHash: reqHash, now: CLOCK });
    const latestLead = (await h.query("SELECT * FROM leads WHERE id = $1", [lead.id]))[0];
    await HelperActions.capture(h.pool, mona, {
      actionId,
      responseJson: { headline: "preview", awaitingConfirm: true },
      previewJson: { stage: channel === "text" ? "interested" : "negotiation" },
      confirmPayload: {
        kind: "lead_update",
        leadId: lead.id,
        expectedVersion: latestLead.version,
        changes: { stage: channel === "text" ? "interested" : "negotiation" }
      },
      now: CLOCK
    });

    // Lost reply replay of preview: 0 extra credits
    const replayPreview = await HelperActions.begin(h.pool, mona, { actionId, channel, requestHash: reqHash, now: CLOCK });
    expect(replayPreview.status).toBe("replay");

    // Double / concurrent confirmation
    const exec = (cp) => Leads.applyUpdate(h.pool, mona, cp.leadId, { ...cp.changes, version: cp.expectedVersion, requestId: actionId, via: "app_search" }, { now: CLOCK });
    const [c1, c2] = await Promise.all([
      HelperActions.confirm(h.pool, mona, { actionId, executor: exec, now: CLOCK }),
      HelperActions.confirm(h.pool, mona, { actionId, executor: exec, now: CLOCK })
    ]);
    expect(c1.ok).toBe(true);
    expect(c2.ok).toBe(true);
    expect(c1.replay || c2.replay).toBe(true);

    // Exactly 1 lead_events row with request_id = actionId
    const evs = await h.query("SELECT id FROM lead_events WHERE agency_id = $1 AND lead_id = $2 AND data->>'request_id' = $3", [fx.ids.AGENCY_A, lead.id, actionId]);
    expect(evs).toHaveLength(1);
    expect(await Credits.usedThisMonth(h.pool, fx.ids.AGENCY_A, { now: CLOCK })).toBe(channel === "text" ? 1 : 4);
  }
});

test("Server Gate 4: a double send of one actionId reserves once; a prepaid voice note reserves 0", async () => {
  const fx = await seedSharedHelperFixture(h.pool);
  const mona = (await h.query("SELECT * FROM brokers WHERE id = $1", [fx.ids.ACTORS.mona]))[0];
  await setRemainingCredits(h.pool, fx.ids.AGENCY_A, mona.id, 1);

  const send = () => HelperActions.begin(h.pool, mona, { actionId: "double-1", channel: "text", requestHash: "hd", now: CLOCK });
  const both = await Promise.all([send(), send()]);
  expect(both.map((r) => r.status).sort()).toEqual(["in_progress", "reserved"]);
  expect(await Credits.usedThisMonth(h.pool, fx.ids.AGENCY_A, { now: CLOCK, includeReserved: true })).toBe(80);

  await h.query("UPDATE helper_actions SET billing_status = 'released' WHERE action_id = 'double-1'");
  const paid = await HelperActions.begin(h.pool, mona, { actionId: "paid-voice", channel: "voice", requestHash: "hp", prepaid: true, now: CLOCK });
  expect(paid.row.credits_amount).toBe(0);
});
