// tests/api/helperPhrases.test.js — Every Search Helper verb and spelling variant (Egyptian Arabic, Arabic, English), each as a
// full journey: preview writes nothing, a cancelled preview never confirms, confirm writes exactly the expected rows, a retry
// replays. Choosers are answered the way the app answers them (tap a choice, then continue).
"use strict";

jest.mock("../../lib/whatsapp", () => require("../harness/fake-whatsapp"));
jest.mock("../../lib/telegram", () => require("../harness/fake-telegram"));
jest.mock("../../lib/ai", () => require("../harness/fake-ai"));
jest.mock("../../lib/supabase", () => require("../harness/fake-supabase"));

const { createHarness, closeHarness } = require("../harness/app");
const { seedSharedHelperFixture, CLOCK, IDS } = require("../fixtures/sharedHelperFixture");
const { createHelperFlow } = require("../harness/helperFlow");
const HelperCommands = require("../../services/helperCommands");

jest.setTimeout(180000);

let h;
let fx;
let flow;
beforeAll(() => jest.useFakeTimers({ now: new Date("2026-12-05T10:00:00Z"), doNotFake: ["nextTick", "setImmediate", "clearImmediate", "setTimeout", "clearTimeout", "setInterval", "clearInterval", "queueMicrotask", "hrtime", "performance"] }));
afterAll(() => jest.useRealTimers());
beforeAll(async () => {
  h = await createHarness();
  flow = createHelperFlow(h, () => fx);
});
beforeEach(async () => {
  fx = await seedSharedHelperFixture(h.pool);
});
afterAll(() => closeHarness());

const first = (choices, pattern) => choices.find((c) => pattern.test(c.label));
const leadOf = async (ref) => (await h.query("SELECT * FROM leads WHERE id = $1", [fx.leads[ref].id]))[0];
const assignedTo = async (ref) => (await leadOf(ref)).assigned_broker_id;

describe("call outcome: every spelling logs one contact event with the right outcome", () => {
  test.each([
    ["كلمت Omar Fathy ومردش", "no_answer"],
    ["كلمت Omar Fathy بس ما ردش", "no_answer"],
    ["كلمت Omar Fathy ماردش", "no_answer"],
    ["اتصلت ب Omar Fathy ومفيش رد", "no_answer"],
    ["كلمت Omar Fathy ورد", "answered"],
    ["كلمت Omar Fathy واتكلمنا", "answered"],
    ["I called Omar Fathy and got no answer", "no_answer"],
    ["I called Omar Fathy but they did not answer", "no_answer"],
    ["I called Omar Fathy and they answered", "answered"],
    ["log call to Omar Fathy, no answer", "no_answer"],
    ["كلمت Omar Fathy ومفيش ردّ عليا", "no_answer"],
    ["كلمت Omar Fathy ومحدش ردّ", "no_answer"],
    ["كلمت Omar Fathy ومردتش", "no_answer"],
    ["اتصلت بـ Omar Fathy ومرضيش يرد", "no_answer"],
    ["call Omar Fathy no answer", "no_answer"],
    ["I called Omar Fathy and no one answered", "no_answer"],
    ["I called Omar Fathy but they did not answer", "no_answer"],
    ["I called Omar Fathy and they answered", "answered"]
  ])("%s → %s", async (text, outcome) => {
    const { actionId } = await flow.roundTrip("mona", text, { events: 1 });
    const [ev] = await h.query("SELECT data FROM lead_events WHERE lead_id = $1 AND kind = 'contacted' AND data->>'request_id' = $2", [fx.leads["L-0101"].id, actionId]);
    expect(ev.data.outcome).toBe(outcome);
  });
});

describe("follow-up: set by any verb, day and time variant", () => {
  test.each([
    "فكرني أكلم Abd El Rahman Hassan بكرة الساعة 3 العصر",
    "فكرني أكلم Abd El Rahman Hassan بكرة 3 العصر",
    "حط متابعة لـ Abd El Rahman Hassan بكرة 3 العصر",
    "خلي المتابعة لـ Abd El Rahman Hassan بكرة الساعة 3 العصر",
    "remind me to call Abd El Rahman Hassan tomorrow at 3 pm",
    "schedule a follow-up for Abd El Rahman Hassan tomorrow at 3 pm"
  ])("%s", async (text) => {
    await flow.roundTrip("mona", text, { events: 1 });
    const lead = await leadOf("L-0102");
    expect(new Date(lead.next_follow_up_at).toISOString()).toBe("2026-12-06T13:00:00.000Z");
    expect(lead.follow_up_status).toBe("open");
    expect(lead.follow_up_kind).toBe("call");
  });

  test.each([
    ["فكرني أكلم عمر فتحي", /النهارده ولا بكرة/],
    ["remind me to call Abd El Rahman Hassan tomorrow", /time|الساعة/i]
  ])("missing day or time is asked, never guessed: %s", async (text, asks) => {
    const out = await flow.refused("mona", text);
    expect(out.headline).toMatch(asks);
  });
});

describe("viewing: set", () => {
  test.each([
    "حدد معاينة لـ Abd El Rahman Hassan بكرة 3 العصر",
    "احجز معاينة لـ Abd El Rahman Hassan بكرة الساعة 3 العصر",
    "schedule a viewing for Abd El Rahman Hassan tomorrow at 3 pm",
    "schedule a showing for Abd El Rahman Hassan tomorrow at 3 pm",
    "book a viewing for Abd El Rahman Hassan tomorrow at 3 pm",
    "خلي معاينة لـ Abd El Rahman Hassan بكرة 3 العصر",
    "حط معاينة Abd El Rahman Hassan بكرة الساعة 3 العصر"
  ])("%s", async (text) => {
    await flow.roundTrip("mona", text, { viewings: 1, openViewings: 1, events: 1 });
  });
});

describe("viewing: move (أجل / اجل / غير / reschedule / move)", () => {
  test.each([
    "أجل معاينة Mostafa Atef بكرة الساعة 3 العصر",
    "اجل معاينة Mostafa Atef بكرة 3 العصر",
    "غير معاينة Mostafa Atef بكرة الساعة 3 العصر",
    "غيّر المعاينة لـ Mostafa Atef بكرة 3 العصر",
    "reschedule the viewing for Mostafa Atef tomorrow at 3 pm",
    "move the showing for Mostafa Atef tomorrow at 3 pm"
  ])("%s keeps the unit and place", async (text) => {
    await h.query("UPDATE viewings SET listing_id=$2, place='البوابة الرئيسية' WHERE id=$1", [fx.viewings["V-04"].id, fx.units["U-0101"].id]);
    await flow.roundTrip("owner", text, { events: 1, viewings: 1 });
    const [current] = await h.query("SELECT listing_id, place FROM viewings WHERE lead_id=$1 AND status='proposed'", [fx.leads["L-0110"].id]);
    expect(current).toMatchObject({ listing_id: fx.units["U-0101"].id, place: "البوابة الرئيسية" });
  });
});

describe("viewing: cancel", () => {
  test.each([
    "الغي معاينة Sameer Ali",
    "الغى معاينة Sameer Ali",
    "cancel the viewing for Sameer Ali",
    "cancel the showing of Sameer Ali"
  ])("%s", async (text) => {
    await flow.roundTrip("mona", text, { openViewings: -1, events: 1 });
    const [v] = await h.query("SELECT status FROM viewings WHERE id = $1", [fx.viewings["V-01"].id]);
    expect(v.status).toBe("cancelled");
    expect(await flow.eventsOn("L-0103", "follow_up_done")).toBe(0);
  });
});

describe("viewing: mark done", () => {
  test.each([
    "المعاينة بتاعة Nour El Din Salem تمت",
    "المعاينة بتاعة Nour El Din Salem خلصت",
    "mark the viewing for Nour El Din Salem done",
    "mark the showing for Nour El Din Salem as completed"
  ])("%s", async (text) => {
    await flow.roundTrip("owner", text, { events: 1 });
    const lead = await leadOf("L-0106");
    expect(lead.follow_up_status).toBe("done");
  });
});

describe("follow-up: mark done", () => {
  test.each([
    "خلصت متابعة Mariam Farouk",
    "خلص متابعة Mariam Farouk",
    "mark the follow-up for Mariam Farouk done",
    "mark the follow up of Mariam Farouk as done"
  ])("%s", async (text) => {
    await flow.roundTrip("mona", text, { events: 1 });
    expect((await leadOf("L-0109")).follow_up_status).toBe("done");
  });
});

describe("assign: every verb, one client, one broker (no chooser)", () => {
  test.each([
    "انقل Abd El Rahman Hassan لـ Sara",
    "انقل Abd El Rahman Hassan ل Sara",
    "أنقل Abd El Rahman Hassan لـ Sara",
    "حول Abd El Rahman Hassan لـ Sara",
    "حوّل Abd El Rahman Hassan ل Sara",
    "حرك Abd El Rahman Hassan لـ Sara",
    "حرّك Abd El Rahman Hassan ل Sara",
    "عين Abd El Rahman Hassan لـ Sara",
    "عيّن Abd El Rahman Hassan ل Sara",
    "خلي Abd El Rahman Hassan مع Sara",
    "خلّي Abd El Rahman Hassan عند Sara",
    "move Abd El Rahman Hassan to Sara",
    "assign Abd El Rahman Hassan to Sara",
    "reassign Abd El Rahman Hassan to Sara"
  ])("%s", async (text) => {
    await flow.roundTrip("owner", text, { events: 1 });
    expect(await assignedTo("L-0102")).toBe(IDS.ACTORS.sara);
  });
});

describe("assign: broker chooser (shared name word) is answered and then previewed", () => {
  test.each([
    "انقل Abd El Rahman Hassan لـ El Sayed",
    "حول Abd El Rahman Hassan لـ El Sayed",
    "حرك Abd El Rahman Hassan لـ El Sayed",
    "move Abd El Rahman Hassan to El Sayed"
  ])("%s", async (text) => {
    await flow.roundTrip("owner", text, { events: 1 }, (choices) => first(choices, /Mahmoud El Sayed/));
    expect(await assignedTo("L-0102")).toBe(IDS.ACTORS.manager);
  });

  test("the chooser lists both brokers and writes nothing until one is tapped", async () => {
    const before = await flow.writes();
    const { out } = await flow.submit("owner", "حرك Abd El Rahman Hassan لـ El Sayed");
    expect(out.awaitingSelection).toBe(true);
    expect(out.choices.map((c) => c.label)).toEqual(expect.arrayContaining([expect.stringContaining("Ahmed El Sayed"), expect.stringContaining("Mahmoud El Sayed")]));
    expect(await flow.writes()).toEqual(before);
  });
});

describe("assign: client chooser then broker chooser (Egyptian Arabic)", () => {
  beforeEach(async () => {
    await h.query("UPDATE leads SET name = 'هبة سالم' WHERE id = ANY($1::uuid[])", [[fx.leads["L-0101"].id, fx.leads["L-0102"].id]]);
    await h.query("UPDATE brokers SET name = 'Hana Amin' WHERE id = $1", [IDS.ACTORS.sara]);
  });

  test.each(["انقل هبه ل هانا", "حول هبه لـ هانا", "حرك هبه لـ هانا", "حرّك هبة ل هانا"])("%s", async (text) => {
    const before = await flow.writes();
    const pick = (choices) => choices.find((c) => c.id === fx.leads["L-0101"].id) ?? first(choices, /Hana Amin/) ?? choices[0];
    const { out, actionId } = await flow.ask("owner", text, pick);
    expect(out.confirmPayload).toBeTruthy();
    expect(await flow.writes()).toEqual(before);
    expect((await flow.confirm("owner", actionId)).ok).toBe(true);
    expect(await assignedTo("L-0101")).toBe(IDS.ACTORS.sara);
  });
});

describe("nudge", () => {
  test.each([
    "Nudge Mona about Omar Fathy",
    "nudge Mona on Omar Fathy",
    "فكر Mona تتابع Omar Fathy",
    "نبه Mona تتابع Omar Fathy"
  ])("%s", async (text) => {
    await flow.roundTrip("owner", text, { nudges: 1 });
  });
});

describe("follow-up keeps a note said after the time", () => {
  test("the note is saved with the follow-up", async () => {
    await flow.roundTrip("mona", "فكرني أكلم Abd El Rahman Hassan بكرة 3 العصر ملاحظة: عايز خصم", { events: 1 });
    const lead = await leadOf("L-0102");
    expect(new Date(lead.next_follow_up_at).toISOString()).toBe("2026-12-06T13:00:00.000Z");
    expect(lead.follow_up_note).toBe("عايز خصم");
  });
});

describe("bare 'client لbroker' (no verb): one Yes/No preview, nothing written until confirmed", () => {
  test("an exact client and broker previews an assign; confirm writes it once", async () => {
    const before = await flow.writes();
    const { actionId, out } = await flow.submit("owner", "Abd El Rahman Hassan لSara");
    expect(out.confirmPayload?.kind).toBe("helper_assign");
    expect(await flow.writes()).toEqual(before);
    expect(await assignedTo("L-0102")).not.toBe(IDS.ACTORS.sara);
    await flow.confirm("owner", actionId);
    expect(await assignedTo("L-0102")).toBe(IDS.ACTORS.sara);
  });

  test("a search that only ends in 'ل<word>' writes nothing and is not taken as a command", async () => {
    const before = await flow.writes();
    const { out } = await flow.submit("owner", "شقة 3 أوض لSara");
    expect(out.confirmPayload).toBeUndefined();
    expect(await flow.writes()).toEqual(before);
  });
});

describe("refused: nothing is written", () => {
  test.each([
    ["owner", "حرك Abd El Rahman Hassan"],
    ["owner", "انقل Tarek Hamdy لـ Sara"],
    ["owner", "انقل Abd El Rahman Hassan لـ Khaled Sobhy"],
    ["mona", "انقل Abd El Rahman Hassan لـ Sara"],
    ["dataEntry", "I called Omar Fathy and got no answer"],
    ["owner", "delete Omar Fathy"]
  ])("%s: %s", async (who, text) => {
    await flow.refused(who, text);
  });

  test("a stage phrase with a verb is not a helper write", async () => {
    expect(HelperCommands.readHelper("خلي العميل Abd El Rahman Hassan مهتم", CLOCK)).toBeNull();
    expect(HelperCommands.readHelper("انقل هبة سالم للتفاوض", CLOCK)).toBeNull();
  });
});

describe("stage by name with \"is\" (English): a two-word name is a stage change, one word is not", () => {
  test("Omar Fathy is interested moves the client to interested", async () => {
    await flow.roundTrip("owner", "Omar Fathy is interested", { events: 1 });
    expect((await leadOf("L-0101")).stage).toBe("interested");
  });

  test("a single word with is is not read as a client", () => {
    expect(HelperCommands.readHelper("Omar is interested", CLOCK)).toBeNull();
  });
});

describe("confirm guards", () => {
  test("a stale preview is rejected and writes nothing", async () => {
    const { actionId } = await flow.submit("mona", "I called Omar Fathy and got no answer");
    const before = await flow.writes();
    await h.pool.query("UPDATE leads SET version = version + 1 WHERE id = $1", [fx.leads["L-0101"].id]);
    const stale = await flow.confirm("mona", actionId);
    expect(stale.status).toBe("stale_rejected");
    expect(await flow.writes()).toEqual(before);
  });
});
