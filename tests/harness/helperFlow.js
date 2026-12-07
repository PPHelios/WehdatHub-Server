// tests/harness/helperFlow.js — The Search Helper round trip for tests: the same services as POST /assistant/query and
// /assistant/confirm (begin → query → capture; confirm → execute). Callers mock the edges (AI, WhatsApp, Telegram, Supabase)
// before requiring this file, as every helper test does.
"use strict";

const crypto = require("crypto");
const AssistantQuery = require("../../services/assistantQuery");
const HelperActions = require("../../services/helperActions");
const HelperCommands = require("../../services/helperCommands");
const Leads = require("../../services/leads");
const AI = require("../../lib/ai");
const { CLOCK, IDS } = require("../fixtures/sharedHelperFixture");

/** Binds the flow to one harness (`h`) and a getter for the current fixture (`fx`, re-seeded before each case). */
function createHelperFlow(h, getFx) {
  const actorOf = async (who) => (await h.query("SELECT * FROM brokers WHERE id = $1", [IDS.ACTORS[who]]))[0];
  const A = () => getFx().ids.AGENCY_A;
  const leadId = (ref) => getFx().leads[ref].id;

  /** One question: reserve the action, answer, store the preview with its confirm payload. `selection` answers a chooser. */
  async function submit(who, text, { actionId = crypto.randomUUID(), selection = null } = {}) {
    const actor = await actorOf(who);
    const requestHash = HelperActions.hashRequest({ q: text, mode: "auto", channel: "text", previousContext: null, homeContext: null });
    const gate = await HelperActions.begin(h.pool, actor, { actionId, channel: "text", requestHash, selection, now: CLOCK });
    const chosen = gate.status === "awaiting_selection" ? selection : null;
    const out = await AssistantQuery.query(h.pool, { AI, actor, agency: null, text, mode: "auto", selection: chosen, voicePaid: false, freeAi: true, now: CLOCK });
    const { confirmPayload, ...answer } = out;
    await HelperActions.capture(h.pool, actor, { actionId, responseJson: { ...answer, actionId }, previewJson: out.preview || null, confirmPayload: confirmPayload || null, selection: chosen, now: CLOCK });
    return { actionId, out };
  }

  /** The app's flow: answer each chooser with the choice the user taps (`pick`) until a preview or a plain reply comes back. */
  async function ask(who, text, pick) {
    let step = await submit(who, text);
    const actionId = step.actionId;
    let hops = 0;
    while (step.out.awaitingSelection) {
      if (++hops > 4) throw new Error(`chooser loop on "${text}"`);
      const choice = pick(step.out.choices);
      if (!choice) return { actionId, out: step.out, stopped: true };
      step = await submit(who, text, { actionId, selection: choice.id });
    }
    return { actionId, out: step.out };
  }

  /** The route's confirm: the executor is the dispatch api/assistant.js uses for helper kinds. */
  // Same branches as POST /assistant/confirm: stage and note updates, then the helper writes.
  function executeLikeRoute(cp, actor, actionId) {
    if (cp.kind === "lead_update") return Leads.applyUpdate(h.pool, actor, cp.leadId, { ...cp.changes, version: cp.expectedVersion, requestId: actionId, via: "app_search" });
    return HelperCommands.execute(h.pool, actor, cp, actionId);
  }

  async function confirm(who, actionId) {
    const actor = await actorOf(who);
    return HelperActions.confirm(h.pool, actor, { actionId, now: CLOCK, executor: (cp) => executeLikeRoute(cp, actor, actionId) });
  }

  async function cancel(who, actionId) {
    return HelperActions.cancel(h.pool, await actorOf(who), { actionId, now: CLOCK });
  }

  /** Every write a helper command can make, for the agency. */
  async function writes() {
    const count = async (sql, params = [A()]) => Number((await h.query(sql, params))[0].n);
    return {
      events: await count("SELECT count(*)::int AS n FROM lead_events WHERE agency_id = $1"),
      openViewings: await count("SELECT count(*)::int AS n FROM viewings WHERE agency_id = $1 AND status IN ('proposed','confirmed','reschedule')"),
      viewings: await count("SELECT count(*)::int AS n FROM viewings WHERE agency_id = $1"),
      nudges: await count("SELECT count(*)::int AS n FROM operation_logs WHERE agency_id = $1 AND operation_type = 'lead_nudge'")
    };
  }
  const delta = (before, after) => Object.fromEntries(Object.keys(before).map((k) => [k, after[k] - before[k]]));
  const eventsOn = async (ref, kind) => Number((await h.query("SELECT count(*)::int AS n FROM lead_events WHERE lead_id = $1 AND kind = $2", [leadId(ref), kind]))[0].n);

  /**
   * One full round trip: preview writes nothing; a cancelled preview can never confirm; confirm writes exactly
   * `expectedDelta`; a second confirm replays and writes nothing. Returns the first action's outcome.
   */
  async function roundTrip(who, text, expectedDelta, pick) {
    const keys = Object.keys(await writes());
    const zero = Object.fromEntries(keys.map((k) => [k, 0]));
    const before = await writes();
    const { actionId, out, stopped } = await ask(who, text, pick);
    if (stopped) throw new Error(`no choice picked for "${text}"`);
    if (!out.confirmPayload) throw new Error(`no preview for "${text}": ${out.headline}`);
    expect(delta(before, await writes())).toEqual(zero);

    const cancelled = await ask(who, text, pick);
    expect((await cancel(who, cancelled.actionId)).ok).toBe(true);
    expect((await confirm(who, cancelled.actionId)).ok).toBe(false);
    expect(delta(before, await writes())).toEqual(zero);

    const first = await confirm(who, actionId);
    expect(first.ok).toBe(true);
    const afterOne = await writes();
    expect(delta(before, afterOne)).toEqual({ ...zero, ...expectedDelta });

    const again = await confirm(who, actionId);
    expect(again.replay).toBe(true);
    expect(await writes()).toEqual(afterOne);
    return { actionId, out };
  }

  /** A refused or unclear phrase: no preview, no confirm payload, no write. */
  async function refused(who, text) {
    const before = await writes();
    const { out } = await submit(who, text);
    expect(out.confirmPayload).toBeUndefined();
    expect(await writes()).toEqual(before);
    return out;
  }

  return { actorOf, submit, ask, confirm, cancel, writes, delta, eventsOn, leadId, roundTrip, refused };
}

module.exports = { createHelperFlow };
