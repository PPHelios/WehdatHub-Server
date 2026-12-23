// tests/api/helperBillingAcceptance.test.js — Search Helper billing acceptance cases (plan Phase 5). Each case checks the ledger
// (helper_actions), the provider calls and the mutation/audit counts separately. Drives the same services as POST /assistant/*.
"use strict";

jest.mock("../../lib/whatsapp", () => require("../harness/fake-whatsapp"));
jest.mock("../../lib/telegram", () => require("../harness/fake-telegram"));
jest.mock("../../lib/ai", () => require("../harness/fake-ai"));
jest.mock("../../lib/supabase", () => require("../harness/fake-supabase"));

const crypto = require("crypto");
const { createHarness, closeHarness } = require("../harness/app");
const { seedSharedHelperFixture, CLOCK, IDS } = require("../fixtures/sharedHelperFixture");
const AssistantQuery = require("../../services/assistantQuery");
const HelperActions = require("../../services/helperActions");
const HelperCommands = require("../../services/helperCommands");
const Leads = require("../../services/leads");
const AI = require("../../lib/ai");

jest.setTimeout(120000);

let h;
let fx;
beforeAll(async () => {
  h = await createHarness();
});
beforeEach(async () => {
  fx = await seedSharedHelperFixture(h.pool);
  AI.reset();
});
afterAll(() => closeHarness());

const A = () => fx.ids.AGENCY_A;
const actorOf = async (who) => (await h.query("SELECT * FROM brokers WHERE id = $1", [IDS.ACTORS[who]]))[0];
const hashOf = (text, channel = "text") => HelperActions.hashRequest({ q: text, mode: "auto", channel, previousContext: null, homeContext: null });

/** Credits captured for the agency (the user's charges), and per action id. */
async function charged() {
  const rows = await h.query("SELECT action_id, credits_amount, billing_status FROM helper_actions WHERE agency_id = $1", [A()]);
  return rows.filter((r) => r.billing_status === "captured").reduce((n, r) => n + r.credits_amount, 0);
}
/** Mutations and audit rows a helper command can make for the agency. */
async function writes() {
  const count = async (sql) => Number((await h.query(sql, [A()]))[0].n);
  return {
    events: await count("SELECT count(*)::int AS n FROM lead_events WHERE agency_id = $1"),
    viewings: await count("SELECT count(*)::int AS n FROM viewings WHERE agency_id = $1"),
    nudges: await count("SELECT count(*)::int AS n FROM operation_logs WHERE agency_id = $1 AND operation_type = 'lead_nudge'")
  };
}
const aiCalls = () => AI.calls.length;

/** The route's first half: reserve the action, answer, capture the usable response with its preview. */
async function submit(who, text, { actionId = crypto.randomUUID(), channel = "text", selection = null } = {}) {
  const actor = await actorOf(who);
  const gate = await HelperActions.begin(h.pool, actor, { actionId, channel, requestHash: hashOf(text, channel), selection, now: CLOCK });
  const chosen = gate.status === "awaiting_selection" ? selection : null;
  const out = await AssistantQuery.query(h.pool, { AI, actor, agency: null, text, mode: "auto", selection: chosen, voicePaid: false, freeAi: true, now: CLOCK });
  const { confirmPayload, ...answer } = out;
  await HelperActions.capture(h.pool, actor, { actionId, responseJson: { ...answer, actionId }, previewJson: out.preview || null, confirmPayload: confirmPayload || null, selection: chosen, now: CLOCK });
  return { actionId, out };
}
/** The route's confirm: the executor is the dispatch api/assistant.js uses (stage changes via applyUpdate, helper commands otherwise). */
async function confirm(who, actionId) {
  const actor = await actorOf(who);
  return HelperActions.confirm(h.pool, actor, {
    actionId,
    now: CLOCK,
    executor: (cp) => (cp.kind === "lead_update"
      ? Leads.applyUpdate(h.pool, actor, cp.leadId, { ...cp.changes, version: cp.expectedVersion, requestId: actionId, via: "app_search" }, { now: CLOCK })
      : HelperCommands.execute(h.pool, actor, cp, actionId))
  });
}
const cancel = async (who, actionId) => HelperActions.cancel(h.pool, await actorOf(who), { actionId, now: CLOCK });

test("text nudge: preview charges 1, confirm adds 0 and queues one nudge, cancel queues nothing and keeps the charge, double confirm adds nothing", async () => {
  const text = "Nudge Mona about Omar Fathy";
  const c0 = await charged();
  const w0 = await writes();
  const first = await submit("owner", text);
  expect(first.out.confirmPayload ?? first.out.preview).toBeTruthy();
  expect(await charged() - c0).toBe(1);
  expect(await writes()).toEqual(w0);

  // A second, identical submission is a new action at normal price; cancelling it queues nothing and keeps its charge.
  const second = await submit("owner", text);
  expect(second.actionId).not.toBe(first.actionId);
  expect((await cancel("owner", second.actionId)).ok).toBe(true);
  expect(await charged() - c0).toBe(2);
  expect((await confirm("owner", second.actionId)).ok).toBe(false);
  expect(await writes()).toEqual(w0);

  expect((await confirm("owner", first.actionId)).ok).toBe(true);
  expect(await charged() - c0).toBe(2);
  expect(await writes()).toEqual({ ...w0, nudges: w0.nudges + 1 });

  expect((await confirm("owner", first.actionId)).replay).toBe(true);
  expect(await charged() - c0).toBe(2);
  expect(await writes()).toEqual({ ...w0, nudges: w0.nudges + 1 });
  expect(aiCalls()).toBe(0);
});

test("voice stage command: preview charges 3, confirm adds 0 and saves once; a failed write after the preview adds no charge", async () => {
  const c0 = await charged();
  const w0 = await writes();
  const first = await submit("mona", "انقل L-0101 للتفاوض", { channel: "voice" });
  expect(await charged() - c0).toBe(3);
  expect((await confirm("mona", first.actionId)).ok).toBe(true);
  expect(await charged() - c0).toBe(3);
  expect(await writes()).toEqual({ ...w0, events: w0.events + 1 });

  // The lead changes after the preview: the write is refused as stale and the original response charge stays.
  const second = await submit("mona", "انقل L-0101 للتفاوض", { channel: "voice" });
  expect(await charged() - c0).toBe(6);
  await h.pool.query("UPDATE leads SET version = version + 1 WHERE id = $1", [fx.leads["L-0101"].id]);
  const stale = await confirm("mona", second.actionId);
  expect(stale.ok).toBe(false);
  expect(await charged() - c0).toBe(6);
  expect(await writes()).toEqual({ ...w0, events: w0.events + 1 });
  expect(aiCalls()).toBe(0);
});

test("name chooser captures the fixed price once; selection, preview and completion add 0; an identical new submission is charged normally", async () => {
  const text = "I called Sameer Ali and got no answer";
  const c0 = await charged();
  const w0 = await writes();
  const chooser = await submit("owner", text);
  expect(chooser.out.awaitingSelection).toBe(true);
  expect(await charged() - c0).toBe(1);

  const picked = chooser.out.choices.find((c) => c.label.includes("L-0107"));
  await submit("owner", text, { actionId: chooser.actionId, selection: picked.id });
  expect(await charged() - c0).toBe(1);
  expect((await confirm("owner", chooser.actionId)).ok).toBe(true);
  expect(await charged() - c0).toBe(1);
  expect(await writes()).toEqual({ ...w0, events: w0.events + 1 });

  const again = await submit("owner", text);
  expect(again.actionId).not.toBe(chooser.actionId);
  expect(await charged() - c0).toBe(2);
});

test("a service error without a usable response captures 0; a lost reply replays the saved response with one charge", async () => {
  const mona = await actorOf("mona");
  const c0 = await charged();

  // The route releases the reservation when the answer fails before any usable response.
  const failedId = crypto.randomUUID();
  await HelperActions.begin(h.pool, mona, { actionId: failedId, channel: "text", requestHash: hashOf("الفانل عامل إيه؟"), now: CLOCK });
  await HelperActions.release(h.pool, { agencyId: A(), actionId: failedId });
  expect(await charged() - c0).toBe(0);

  // A usable answer is saved with its charge. A retry of the same action replays the saved answer and adds nothing.
  const text = "الفانل عامل إيه؟";
  const { actionId, out } = await submit("mona", text);
  expect(await charged() - c0).toBe(1);
  const replay = await HelperActions.begin(h.pool, mona, { actionId, channel: "text", requestHash: hashOf(text), now: CLOCK });
  expect(replay.status).toBe("replay");
  expect(replay.response.headline).toBe(out.headline);
  expect(await charged() - c0).toBe(1);
});

test("simultaneous retries of one action reserve once and capture once", async () => {
  const mona = await actorOf("mona");
  const c0 = await charged();
  const actionId = crypto.randomUUID();
  const hash = hashOf("الفانل عامل إيه؟");
  const [a, b] = await Promise.all([
    HelperActions.begin(h.pool, mona, { actionId, channel: "text", requestHash: hash, now: CLOCK }),
    HelperActions.begin(h.pool, mona, { actionId, channel: "text", requestHash: hash, now: CLOCK })
  ]);
  expect([a.status, b.status].sort()).toEqual(["in_progress", "reserved"]); // only one of them may run the AI
  await HelperActions.capture(h.pool, mona, { actionId, responseJson: { headline: "x" }, now: CLOCK });
  await HelperActions.capture(h.pool, mona, { actionId, responseJson: { headline: "x" }, now: CLOCK });
  expect(await charged() - c0).toBe(1);
  expect(Number((await h.query("SELECT count(*)::int AS n FROM helper_actions WHERE action_id = $1", [actionId]))[0].n)).toBe(1);
});
