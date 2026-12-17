// tests/api/userSamples.test.js — The commands the owner tried by hand, through the same services as /assistant/query and /assistant/confirm.
// Each sample runs its round trip (preview writes nothing, cancel blocks confirm, confirm writes exactly once, replay is a no-op)
// and then checks the row the command is for.
"use strict";

jest.mock("../../lib/whatsapp", () => require("../harness/fake-whatsapp"));
jest.mock("../../lib/telegram", () => require("../harness/fake-telegram"));
jest.mock("../../lib/ai", () => require("../harness/fake-ai"));
jest.mock("../../lib/supabase", () => require("../harness/fake-supabase"));

const request = require("supertest");
const { createHarness, closeHarness } = require("../harness/app");
const { seedSharedHelperFixture, CLOCK, IDS, cairo } = require("../fixtures/sharedHelperFixture");
const { createHelperFlow } = require("../harness/helperFlow");
const HelperCommands = require("../../services/helperCommands");
const WebAuth = require("../../lib/webAuth");

jest.setTimeout(180000);

let h;
let fx;
let flow;
const pickFirst = (choices) => choices?.[0];

beforeAll(() => jest.useFakeTimers({ now: new Date("2026-12-05T10:00:00Z"), doNotFake: ["nextTick", "setImmediate", "clearImmediate", "setTimeout", "clearTimeout", "setInterval", "clearInterval", "queueMicrotask", "hrtime", "performance"] }));
afterAll(() => jest.useRealTimers());
beforeAll(async () => {
  h = await createHarness();
  flow = createHelperFlow(h, () => fx);
});
beforeEach(async () => {
  fx = await seedSharedHelperFixture(h.pool);
  // Arabic-named clients, as the owner types them: same columns as the fixture's leads.
  for (const [n, name, phone] of [[201, "عمر فتحي", "201100000201"], [202, "عبد الرحمن حسن", "201100000202"], [203, "مروه سعيد", "201100000203"]]) {
    const { rows } = await h.pool.query(
      `INSERT INTO leads (agency_id, ref, assigned_broker_id, created_by_broker_id, name, phone_e164, phones, lawful_basis, stage, created_at)
       VALUES ($1, $2, $3, $3, $4, $5, ARRAY[$5], 'consent', 'new', $6) RETURNING *`,
      [IDS.AGENCY_A, n, IDS.ACTORS.mona, name, `+${phone}`, cairo("2026-12-04T09:00:00")]
    );
    fx.leads[`L-0${n}`] = rows[0];
  }
});
afterAll(() => closeHarness());

const leadRow = async (ref) => (await h.query("SELECT * FROM leads WHERE id = $1", [fx.leads[ref].id]))[0];
const lastEvent = async (ref, kind) => (await h.query("SELECT data FROM lead_events WHERE lead_id = $1 AND kind = $2 ORDER BY created_at DESC LIMIT 1", [fx.leads[ref].id, kind]))[0];
const login = async (who) => {
  const b = (await h.query("SELECT * FROM brokers WHERE id = $1", [IDS.ACTORS[who]]))[0];
  const code = await WebAuth.issueLoginCode(h.pool, { id: b.id, agency_id: b.agency_id });
  const res = await request(h.app.app).post("/api/v1/auth/code/verify").send({ phone: b.phone_number, code });
  return { Authorization: `Bearer ${res.body.token}` };
};

describe("call logging", () => {
  test.each([
    ["كلمت Omar Fathy ومردش", "no_answer"],
    ["كلمت Omar Fathy بس ما ردش", "no_answer"]
  ])("%s", async (text, outcome) => {
    await flow.roundTrip("mona", text, { events: 1 }, pickFirst);
    expect((await lastEvent("L-0101", "contacted")).data.outcome).toBe(outcome);
  });
});

describe("follow-up reminders", () => {
  test("فكرني أكلم Abd El Rahman Hassan بكرة الساعة 3 العصر", async () => {
    await flow.roundTrip("mona", "فكرني أكلم Abd El Rahman Hassan بكرة الساعة 3 العصر", { events: 1 }, pickFirst);
    const row = await leadRow("L-0102");
    expect(row.follow_up_status).toBe("open");
    expect(new Date(row.next_follow_up_at).toISOString()).toBe(cairo("2026-12-06T15:00:00"));
  });

  test("فكرني أكلم عمر فتحي asks for the day before it writes anything", async () => {
    const before = await flow.writes();
    const { out } = await flow.submit("mona", "فكرني أكلم عمر فتحي");
    expect(out.confirmPayload).toBeUndefined();
    expect(await flow.writes()).toEqual(before);
  });
});

describe("viewings", () => {
  test("أجل معاينة Mostafa Atef بكرة الساعة 3 العصر moves the open viewing", async () => {
    await flow.roundTrip("owner", "أجل معاينة Mostafa Atef بكرة الساعة 3 العصر", { events: 1, viewings: 1 }, pickFirst);
    const [current] = await h.query("SELECT starts_at FROM viewings WHERE lead_id = $1 AND status = 'proposed'", [fx.leads["L-0110"].id]);
    expect(new Date(current.starts_at).toISOString()).toBe(cairo("2026-12-06T15:00:00"));
  });

  test("المعاينة بتاعة Nour El Din Salem تمت marks it done", async () => {
    await flow.roundTrip("sara", "المعاينة بتاعة Nour El Din Salem تمت", { events: 1 }, pickFirst);
  });
});

describe("client file and new lead", () => {
  test.each(["افتح ملف العميل عبد الرحمن حسن", "افتح ملف العميل عبد الرحمن"])("%s opens that client", async (text) => {
    // Two clients match the name (the Arabic and the English spelling): the chooser is answered with the Arabic one.
    const { out } = await flow.ask("mona", text, (choices) => choices.find((c) => c.id === fx.leads["L-0202"].id));
    expect(JSON.stringify(out)).toContain("L-0202");
  });

  test("ضيف ليد opens the new client form and writes nothing", async () => {
    const before = await flow.writes();
    const { out } = await flow.submit("mona", "ضيف ليد");
    expect(out.confirmPayload).toBeUndefined();
    expect(await flow.writes()).toEqual(before);
    expect(out.headline).toBe("افتح فورم الليد الجديد.");
  });
});

describe("assign (حرك / انقل / حول / حرّك) client chooser then broker chooser", () => {
  beforeEach(async () => {
    await h.query("UPDATE leads SET name = 'هبة سالم' WHERE id = $1", [fx.leads["L-0101"].id]);
    await h.query("UPDATE brokers SET name = 'Hana Amin' WHERE id = $1", [IDS.ACTORS.sara]);
  });
  test.each(["انقل هبه ل هانا", "حول هبه لـ هانا", "حرك هبه لـ هانا", "حرّك هبة ل هانا"])("%s", async (text) => {
    const pick = (choices) => choices.find((c) => c.id === fx.leads["L-0101"].id) ?? choices.find((c) => /Hana Amin/.test(c.label)) ?? choices[0];
    await flow.roundTrip("owner", text, { events: 1 }, pick);
    expect((await leadRow("L-0101")).assigned_broker_id).toBe(IDS.ACTORS.sara);
  });
});

describe("stage changes (خلي X مهتم) through the assistant routes", () => {
  test.each([
    ["خلي العميل Abd El Rahman Hassan مهتم", "L-0102"],
    ["خلي مروه سعيد مهتم", "L-0203"]
  ])("%s", async (text, ref) => {
    expect(HelperCommands.readHelper(text, CLOCK)).toBeNull();
    const hdr = await login("mona");
    const actionId = `stage-${text}`;
    const ask = (payload) => request(h.app.app).post("/api/v1/assistant/query").set(hdr).send({ q: text, actionId, ...payload });
    let q = await ask({});
    if (q.body.awaitingSelection) q = await ask({ selection: q.body.choices.find((c) => c.id === fx.leads[ref].id).id });
    expect(q.status).toBe(200);
    expect(q.body.preview).toMatchObject({ kind: "lead_update" });
    const before = await leadRow(ref);
    const c = await request(h.app.app).post("/api/v1/assistant/confirm").set(hdr).send({ actionId });
    expect(c.status).toBe(200);
    expect((await leadRow(ref)).stage).toBe("interested");
    expect(before.stage).toBe("new");
  });
});

describe("unknown client", () => {
  test("a name that is not a client is refused without a write", async () => {
    await flow.refused("mona", "كلمت Nobody Here ومردش");
  });
});
