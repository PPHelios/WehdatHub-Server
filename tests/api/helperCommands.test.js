// tests/api/helperCommands.test.js — Search Helper writes by client and broker NAME: preview writes nothing, confirm writes
// once, a retry or double confirm adds nothing, cancel writes nothing, same names give a chooser, other agency is refused.
// Drives the same services as POST /assistant/query and /assistant/confirm (begin → query → capture, confirm → execute).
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
const AI = require("../../lib/ai");

jest.setTimeout(120000);

let h;
let fx;
// The fixture is dated 5 December 2026, so the clock is pinned there: only Date is faked, timers stay real.
beforeAll(() => jest.useFakeTimers({ now: new Date("2026-12-05T10:00:00Z"), doNotFake: ["nextTick", "setImmediate", "clearImmediate", "setTimeout", "clearTimeout", "setInterval", "clearInterval", "queueMicrotask", "hrtime", "performance"] }));
afterAll(() => jest.useRealTimers());

beforeAll(async () => {
  h = await createHarness();
});
// Each case starts from the frozen fixture: earlier writes must not change later preview outcomes.
beforeEach(async () => {
  fx = await seedSharedHelperFixture(h.pool);
});
afterAll(() => closeHarness());

const actorOf = async (who) => (await h.query("SELECT * FROM brokers WHERE id = $1", [IDS.ACTORS[who]]))[0];

/** The same sequence as the route: reserve the action, answer the question, store the preview with its confirm payload. */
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

/** The route's confirm: the executor is the same dispatch api/assistant.js uses for helper kinds. */
async function confirm(who, actionId) {
  const actor = await actorOf(who);
  return HelperActions.confirm(h.pool, actor, {
    actionId,
    now: CLOCK,
    executor: (cp) => HelperCommands.execute(h.pool, actor, cp, actionId)
  });
}

async function cancel(who, actionId) {
  return HelperActions.cancel(h.pool, await actorOf(who), { actionId, now: CLOCK });
}

const A = () => fx.ids.AGENCY_A;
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
const leadId = (ref) => fx.leads[ref].id;
const eventsOn = async (ref, kind) => Number((await h.query("SELECT count(*)::int AS n FROM lead_events WHERE lead_id = $1 AND kind = $2", [leadId(ref), kind]))[0].n);

/**
 * One full round trip: preview (no writes), confirm (one write set), double confirm (nothing), and a cancelled
 * second action (nothing). Returns the first action's outcome for further assertions.
 */
async function roundTrip(who, text, expectedDelta) {
  const zero = Object.fromEntries(Object.keys(await writes()).map((k) => [k, 0]));
  const before = await writes();
  const { actionId, out } = await submit(who, text);
  expect(out.confirmPayload).toBeTruthy();
  expect(delta(before, await writes())).toEqual(zero);

  // Cancel on its own preview, before anything is confirmed: the cancelled action can never write.
  const { actionId: cancelled } = await submit(who, text);
  expect((await cancel(who, cancelled)).ok).toBe(true);
  expect((await confirm(who, cancelled)).ok).toBe(false);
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

describe("Search Helper commands by name", () => {
  test("log call outcome: Omar Fathy, no answer (Mona)", async () => {
    const before = await eventsOn("L-0101", "contacted");
    const { actionId, out } = await roundTrip("mona", "كلمت Omar Fathy ومردش", { events: 1 });
    expect(out.headline).toContain("Omar Fathy");
    expect(out.headline).toContain("مردش");
    expect(await eventsOn("L-0101", "contacted")).toBe(before + 1);
    const [ev] = await h.query("SELECT data FROM lead_events WHERE lead_id = $1 AND kind = 'contacted' AND data->>'request_id' = $2", [leadId("L-0101"), actionId]);
    expect(ev.data.outcome).toBe("no_answer");
  });

  test("log call outcome in English: answered (Mona)", async () => {
    const { actionId } = await roundTrip("mona", "I called Abd El Rahman Hassan and got answered", { events: 1 });
    const [ev] = await h.query("SELECT data FROM lead_events WHERE lead_id = $1 AND data->>'request_id' = $2", [leadId("L-0102"), actionId]);
    expect(ev.data.outcome).toBe("answered");
  });

  test("schedule follow-up tomorrow 3 pm Cairo (Mona, Abd El Rahman Hassan)", async () => {
    const { actionId } = await roundTrip("mona", "فكرني أكلم Abd El Rahman Hassan بكرة الساعة 3 العصر", { events: 1 });
    const [lead] = await h.query("SELECT next_follow_up_at, follow_up_status FROM leads WHERE id = $1", [leadId("L-0102")]);
    expect(new Date(lead.next_follow_up_at).toISOString()).toBe("2026-12-06T13:00:00.000Z");
    expect(lead.follow_up_status).toBe("open");
    expect(actionId).toBeTruthy();
  });

  test("complete follow-up (Mona, Mariam Farouk)", async () => {
    await roundTrip("mona", "mark the follow-up for Mariam Farouk done", { events: 1 });
    const [lead] = await h.query("SELECT follow_up_status FROM leads WHERE id = $1", [leadId("L-0109")]);
    expect(lead.follow_up_status).toBe("done");
  });

  test.each(["viewing", "showing"])("schedule %s tomorrow 3 pm: one showing and one follow-up event", async (term) => {
    const before = await writes();
    await roundTrip("mona", `schedule a ${term} for Abd El Rahman Hassan tomorrow at 3 pm`, { viewings: 1, openViewings: 1, events: 1 });
    expect((await writes()).viewings).toBe(before.viewings + 1);
  });

  test("cancel viewing for Sameer Ali (Mona): V-01 cancelled, row kept, off the agenda, audit note, not a completed follow-up", async () => {
    const { actionId } = await roundTrip("mona", "cancel the viewing for Sameer Ali", { openViewings: -1, events: 1 });
    const [v] = await h.query("SELECT status FROM viewings WHERE id = $1", [fx.viewings["V-01"].id]);
    expect(v.status).toBe("cancelled");
    const [lead] = await h.query("SELECT follow_up_kind, follow_up_status, next_follow_up_at FROM leads WHERE id = $1", [leadId("L-0103")]);
    expect(lead).toEqual({ follow_up_kind: null, follow_up_status: null, next_follow_up_at: null });
    expect(await eventsOn("L-0103", "follow_up_done")).toBe(0);
    const [ev] = await h.query("SELECT kind, data FROM lead_events WHERE lead_id = $1 AND data->>'request_id' = $2", [leadId("L-0103"), actionId]);
    expect(ev.kind).toBe("note");
    expect(ev.data.kind).toBe("viewing_cancelled");
    expect(ev.data.viewing_id).toBe(fx.viewings["V-01"].id);
  });

  test("viewing cancel: a stale preview is rejected and writes nothing", async () => {
    const { actionId } = await submit("mona", "cancel the viewing for Sameer Ali");
    const before = await writes();
    // Another change moves the lead's version after the preview.
    await h.pool.query("UPDATE leads SET version = version + 1 WHERE id = $1", [leadId("L-0103")]);
    const stale = await confirm("mona", actionId);
    expect(stale.status).toBe("stale_rejected");
    expect(delta(before, await writes())).toEqual({ events: 0, openViewings: 0, viewings: 0, nudges: 0 });
    const [v] = await h.query("SELECT status FROM viewings WHERE id = $1", [fx.viewings["V-01"].id]);
    expect(v.status).toBe("confirmed");
  });

  test("viewing cancel: a retry with the same request id after success returns replay and writes nothing", async () => {
    const actor = await actorOf("mona");
    const [v] = await h.query("SELECT id FROM viewings WHERE lead_id = $1 AND status = 'confirmed'", [leadId("L-0103")]);
    const requestId = "cancel-retry-1";
    const first = await require("../../services/viewings").cancel(h.pool, actor, v.id, { requestId });
    expect(first.ok).toBe(true);
    const afterOne = await writes();
    const second = await require("../../services/viewings").cancel(h.pool, actor, v.id, { requestId });
    expect(second.replay).toBe(true);
    expect(await writes()).toEqual(afterOne);
  });

  test("assign Abd El Rahman Hassan to Sara (owner): one assignment event", async () => {
    await roundTrip("owner", "assign Abd El Rahman Hassan to Sara", { events: 1 });
    const [lead] = await h.query("SELECT assigned_broker_id FROM leads WHERE id = $1", [leadId("L-0102")]);
    expect(lead.assigned_broker_id).toBe(IDS.ACTORS.sara);
  });

  test("nudge Mona about Omar Fathy (owner): one nudge, no lead event", async () => {
    await roundTrip("owner", "Nudge Mona about Omar Fathy", { nudges: 1 });
  });

  test("retried service call with the same request id writes nothing more", async () => {
    const actor = await actorOf("mona");
    const before = await writes();
    const cp = { kind: "helper_call", leadId: leadId("L-0101"), expectedVersion: null, outcome: "answered" };
    const first = await HelperCommands.execute(h.pool, actor, { ...cp, expectedVersion: (await h.query("SELECT version FROM leads WHERE id = $1", [leadId("L-0101")]))[0].version }, "lost-reply-1");
    const second = await HelperCommands.execute(h.pool, actor, { ...cp, expectedVersion: 0 }, "lost-reply-1");
    expect(first.ok).toBe(true);
    expect(second.replay).toBe(true);
    expect(delta(before, await writes()).events).toBe(1);
  });
});

describe("Name resolution and boundaries", () => {
  test.each(["عبد الرحمن حسن", "عبدالرحمن حسن", "Abdelrahman Hassan", "Abd Al Rahman Hassan"])(
    "opening %s finds the same Egyptian client saved in English", async (name) => {
      const { out } = await submit("owner", `افتح ملف العميل ${name}`);
      expect(out.links).toMatchObject([{ screen: "Lead", params: { ref: "L-0102" } }]);
    }
  );

  test("English searches find Arabic names and bilingual duplicates remain separate", async () => {
    await h.query("UPDATE leads SET name = 'عبد الرحمن حسن' WHERE id = $1", [leadId("L-0104")]);
    const duplicate = await submit("owner", "Open client Abd El Rahman Hassan");
    expect(duplicate.out.choices.map((c) => c.id)).toEqual(expect.arrayContaining([leadId("L-0102"), leadId("L-0104")]));
    await h.query("UPDATE leads SET name = 'عبد الرحمن السيد عبد العزيز' WHERE id = $1", [leadId("L-0104")]);
    const complex = await submit("owner", "Open client Abdelrahman El Sayed Abd El Aziz");
    expect(complex.out.links).toMatchObject([{ screen: "Lead", params: { ref: "L-0104" } }]);
    const bare = await submit("owner", "Abdelrahman El Sayed Abd El Aziz");
    expect(bare.out.links).toMatchObject([{ screen: "Lead", params: { ref: "L-0104" } }]);
  });

  test("missing day, named intake and bulk wording do not create a write", async () => {
    const before = await writes();
    const reminder = await submit("owner", "فكرني أكلم عمر فتحي");
    expect(reminder.out.headline).toMatch(/النهارده ولا بكرة/);
    const intake = await submit("owner", "Add a new lead named Salma Hassan");
    expect(intake.out.links).toMatchObject([{ screen: "NewLead", params: { name: "Salma Hassan" } }]);
    const bulk = await submit("owner", "Assign Omar Fathy and Youssef Kamal to Sara");
    expect(bulk.out.headline).toMatch(/عميل واحد/);
    expect(bulk.out.confirmPayload).toBeUndefined();
    expect(await writes()).toEqual(before);
  });

  test("reschedule by name preserves the showing place and unit", async () => {
    await h.query("UPDATE viewings SET listing_id=$2, place='البوابة الرئيسية' WHERE id=$1", [fx.viewings["V-04"].id, fx.units["U-0101"].id]);
    await roundTrip("owner", "أجل معاينة Mostafa Atef بكرة الساعة 3 العصر", { events: 1, viewings: 1 });
    const [current] = await h.query("SELECT listing_id, place FROM viewings WHERE lead_id=$1 AND status='proposed'", [leadId("L-0110")]);
    expect(current).toMatchObject({ listing_id: fx.units["U-0101"].id, place: "البوابة الرئيسية" });
  });

  test("completing a showing never completes a call by mistake", async () => {
    await roundTrip("owner", "المعاينة بتاعة Nour El Din Salem تمت", { events: 1 });
    const call = await submit("owner", "Mark the showing for Omar Fathy complete");
    expect(call.out.confirmPayload).toBeUndefined();
  });

  test.each(["I called Omar Fathy but they did not answer", "كلمت Omar Fathy بس ما ردش"])(
    "logs a no-answer preview for %s", async (phrase) => {
      const command = await submit("owner", phrase);
      expect(command.out.confirmPayload).toMatchObject({ leadId: leadId("L-0101"), outcome: "no_answer" });
    }
  );

  test("same name twice for the owner gives a chooser and writes nothing", async () => {
    const before = await writes();
    const { actionId, out } = await submit("owner", "I called Sameer Ali and got no answer");
    expect(out.awaitingSelection).toBe(true);
    expect(out.choices).toHaveLength(2);
    expect(await writes()).toEqual(before);

    const picked = out.choices.find((c) => c.label.includes("L-0107"));
    const second = await submit("owner", "I called Sameer Ali and got no answer", { actionId, selection: picked.id });
    expect(second.out.preview.kind).toBe("helper_call");
    expect(await writes()).toEqual(before);
    expect((await confirm("owner", actionId)).ok).toBe(true);
    expect(await eventsOn("L-0107", "contacted")).toBe(1);
    expect(await eventsOn("L-0103", "contacted")).toBe(0);
  });

  test("same name for Mona: only her own client, no chooser", async () => {
    const { out } = await submit("mona", "I called Sameer Ali and got no answer");
    expect(out.awaitingSelection).toBeUndefined();
    expect(out.headline).toContain("Sameer Ali (L-0103)");
  });

  test("a shared broker name word gives a broker chooser, never a pick", async () => {
    const before = await writes();
    const { actionId, out } = await submit("owner", "assign Abd El Rahman Hassan to El Sayed");
    expect(out.awaitingSelection).toBe(true);
    expect(out.choices.map((c) => c.label)).toEqual(expect.arrayContaining([expect.stringContaining("Ahmed El Sayed"), expect.stringContaining("Mahmoud El Sayed")]));
    expect(await writes()).toEqual(before);

    const picked = out.choices.find((c) => c.label.includes("Mahmoud El Sayed"));
    const second = await submit("owner", "assign Abd El Rahman Hassan to El Sayed", { actionId, selection: picked.id });
    expect(second.out.preview.kind).toBe("helper_assign");
    expect(await writes()).toEqual(before);
    expect((await confirm("owner", actionId)).ok).toBe(true);
    const [lead] = await h.query("SELECT assigned_broker_id FROM leads WHERE id = $1", [leadId("L-0102")]);
    expect(lead.assigned_broker_id).toBe(IDS.ACTORS.manager);
  });

  test("Egyptian Arabic assignment resolves two name choices and preserves stage commands", async () => {
    await h.query("UPDATE leads SET name = 'هبة سالم' WHERE id = ANY($1::uuid[])", [[leadId("L-0101"), leadId("L-0102")]]);
    await h.query("UPDATE brokers SET name = 'Hana Amin' WHERE id = $1", [IDS.ACTORS.sara]);
    const before = await writes();
    const phrase = "انقل هبه ل هانا";
    const first = await submit("owner", phrase);
    expect(first.out.choices.map((choice) => choice.id)).toEqual(expect.arrayContaining([leadId("L-0101"), leadId("L-0102")]));
    const second = await submit("owner", phrase, { actionId: first.actionId, selection: leadId("L-0101") });
    // One broker matches "هانا": no second chooser, straight to the preview.
    expect(second.out.choices).toBeUndefined();
    expect(second.out.preview.kind).toBe("helper_assign");
    expect(await writes()).toEqual(before);
    expect((await confirm("owner", first.actionId)).ok).toBe(true);
    expect((await h.query("SELECT assigned_broker_id FROM leads WHERE id = $1", [leadId("L-0101")]))[0].assigned_broker_id).toBe(IDS.ACTORS.sara);
    expect(HelperCommands.readHelper("انقل هبة سالم للتفاوض", CLOCK)).toBeNull();
  });

  test("other agency's client is refused with no write", async () => {
    const before = await writes();
    const { out } = await submit("owner", "I called Tarek Hamdy and got no answer");
    expect(out.confirmPayload).toBeUndefined();
    expect(out.choices).toBeUndefined();
    expect(await writes()).toEqual(before);
  });

  test("nudge needs the named broker to hold the client", async () => {
    const before = await writes();
    const { out } = await submit("owner", "Nudge Sara about Omar Fathy");
    expect(out.confirmPayload).toBeUndefined();
    expect(await writes()).toEqual(before);
  });

  test("a missing time is asked, never invented", async () => {
    const before = await writes();
    const { out } = await submit("mona", "remind me to call Abd El Rahman Hassan tomorrow");
    expect(out.confirmPayload).toBeUndefined();
    expect(await writes()).toEqual(before);
  });

  test("delete and merge stay refused", async () => {
    const before = await writes();
    const { out } = await submit("owner", "delete Omar Fathy");
    expect(out.intent).toBe("clarify");
    expect(await writes()).toEqual(before);
  });
});

describe("A note on a name shared with a closed client", () => {
  test("asks which one instead of picking the open client, and writes nothing", async () => {
    const before = await writes();
    const { out } = await submit("owner", "add note to Sameer Ali: wants garden");
    expect(out.awaitingSelection).toBe(true);
    expect(out.choices).toHaveLength(2);
    expect(await writes()).toEqual(before);
  });
});

describe("«مردش» and the confirm card", () => {
  test("no answer is a try: the client stays new, and the card offers a call-back that reads as a reminder", async () => {
    await h.query("UPDATE leads SET stage = 'new', last_contact_at = NULL WHERE id = $1", [leadId("L-0101")]);
    const { actionId, out } = await submit("owner", "كلمت L-0101 ومردش");
    expect(JSON.stringify(out.preview.rows)).not.toMatch(/\p{Extended_Pictographic}|🆕/u);
    expect(out.preview).toMatchObject({ title: expect.any(String), ref: "L-0101", confirm: expect.any(String), done: expect.any(String) });
    expect((await confirm("owner", actionId)).ok).toBe(true);
    const [lead] = await h.query("SELECT stage, last_call_outcome FROM leads WHERE id = $1", [leadId("L-0101")]);
    expect(lead).toEqual({ stage: "new", last_call_outcome: "no_answer" });
    const next = await submit("owner", out.preview.next.q);
    expect(next.out.preview.kind).toBe("helper_followup_set");
    expect(JSON.stringify(next.out.preview.rows)).not.toMatch(/[٠-٩]/);
  });
});
