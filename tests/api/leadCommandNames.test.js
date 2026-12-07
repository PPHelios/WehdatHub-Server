// tests/api/leadCommandNames.test.js — Client commands typed by NAME only (no L-codes): the reader's wordings, the
// preview's write target, the chooser for two leads with one name, and read-only questions. Nothing here writes a lead.
"use strict";

jest.mock("../../lib/whatsapp", () => require("../harness/fake-whatsapp"));
jest.mock("../../lib/telegram", () => require("../harness/fake-telegram"));
jest.mock("../../lib/ai", () => require("../harness/fake-ai"));
jest.mock("../../lib/supabase", () => require("../harness/fake-supabase"));

const { createHarness, closeHarness } = require("../harness/app");
const { seedSharedHelperFixture, IDS } = require("../fixtures/sharedHelperFixture");
const LeadCommand = require("../../services/leadCommand");

jest.setTimeout(120000);

let h;
let fx;
let owner;
beforeAll(async () => {
  h = await createHarness();
  fx = await seedSharedHelperFixture(h.pool);
  // Two open leads with one name (an Arabic spelling pair), and one lead whose name has ة.
  await h.pool.query(
    `INSERT INTO leads (agency_id, ref, assigned_broker_id, created_by_broker_id, name, phone_e164, phones, lawful_basis, stage, created_at)
     VALUES ($1, 201, $2, $2, 'أحمد الشامي', '+201300000201', ARRAY['+201300000201'], 'consent', 'new', now()),
            ($1, 202, $3, $3, 'احمد الشامي', '+201300000202', ARRAY['+201300000202'], 'consent', 'contacted', now()),
            ($1, 203, $2, $2, 'مروة سعيد', '+201300000203', ARRAY['+201300000203'], 'consent', 'new', now()),
            ($1, 204, $2, $2, 'Karim Nabil', '+201300000204', ARRAY['+201300000204'], 'consent', 'new', now()),
            ($1, 205, $3, $3, 'Youssef Hany', '+201300000205', ARRAY['+201300000205'], 'consent', 'contacted', now()),
            ($1, 206, $3, $3, 'Ahmed Hany', '+201300000206', ARRAY['+201300000206'], 'consent', 'new', now())`,
    [IDS.AGENCY_A, IDS.ACTORS.mona, IDS.ACTORS.dina]
  );
  owner = (await h.query("SELECT * FROM brokers WHERE id = $1", [IDS.ACTORS.owner]))[0];
});
afterAll(() => closeHarness());

const preview = (text) => LeadCommand.fixedPreview(h.pool, owner, text, { en: /[a-z]/i.test(text), selection: null });

describe("reader wordings (names only)", () => {
  test.each([
    ["خلي العميل أحمد مهتم", { target: "أحمد", stage: "interested" }],
    ["خلي أحمد مهتم", { target: "أحمد", stage: "interested" }],
    ["Set Mona as negotiation and add note: wants a discount", { target: "Mona", stage: "negotiation", note: "wants a discount" }],
    ["Ahmed is lost because price", { target: "Ahmed", stage: "lost", lostReason: "price" }],
    ["add note to Mona: call her Sunday", { target: "Mona", note: "call her Sunday" }]
  ])("%s", (text, expected) => {
    expect(LeadCommand.readCommand(text)).toEqual(expected);
  });

  test("questions and searches are never a command", () => {
    for (const text of ["مين عندي مهتم؟", "مين مهتم؟", "مين في التفاوض", "Who is interested?", "Ahmed is interested", "كام ليد مفتوح عندنا؟"]) {
      expect([text, LeadCommand.readCommand(text)]).toEqual([text, null]);
    }
  });
});

describe("preview writes only to the one named client", () => {
  test.each([
    ["Add note to Omar Fathy: wants a discount", { note: "wants a discount" }],
    ["Move Omar Fathy to negotiation", { stage: "negotiation" }],
    ["Move Omar Fathy to future opportunity", { stage: "future_opportunity" }],
    ["Move Omar Fathy to eoi", { stage: "reservation" }],
    ["Mark Omar Fathy lost because of price", { stage: "lost", lostReason: "price" }],
    ["Move Omar Fathy to showing", { stage: "viewing" }],
    ["Move Omar Fathy to viewing", { stage: "viewing" }]
  ])("%s resolves the complete client name", async (q, changes) => {
    const result = await preview(q);
    expect(result.confirmPayload).toMatchObject({ leadId: fx.leads["L-0101"].id, changes });
  });
  test("Arabic: خلي العميل Abd El Rahman Hassan مهتم → one target, stage interested", async () => {
    const a = await preview("خلي العميل Abd El Rahman Hassan مهتم");
    expect(a.confirmPayload).toMatchObject({ leadId: fx.leads["L-0102"].id, changes: { stage: "interested" } });
  });

  test("Arabic without the word client: خلي Karim Nabil مهتم", async () => {
    const a = await preview("خلي Karim Nabil مهتم");
    expect(a.confirmPayload).toMatchObject({ leadId: (await h.query("SELECT id FROM leads WHERE name = 'Karim Nabil'"))[0].id, changes: { stage: "interested" } });
  });

  test("English stage with note", async () => {
    const a = await preview("Set Karim Nabil as negotiation and add note: wants a discount");
    expect(a.confirmPayload).toMatchObject({ leadId: (await h.query("SELECT id FROM leads WHERE name = 'Karim Nabil'"))[0].id, changes: { stage: "negotiation", note: "wants a discount" } });
  });

  test("English lost with reason", async () => {
    const a = await preview("Youssef Hany is lost because price");
    expect(a.confirmPayload).toMatchObject({ leadId: (await h.query("SELECT id FROM leads WHERE name = 'Youssef Hany'"))[0].id, changes: { stage: "lost", lostReason: "price" } });
  });

  test("Arabic spelling variant (ة/ه) matches the one lead", async () => {
    const a = await preview("خلي مروه سعيد مهتم");
    expect(a.confirmPayload).toMatchObject({ changes: { stage: "interested" } });
    expect(a.confirmPayload.leadId).toBe((await h.query("SELECT id FROM leads WHERE name = 'مروة سعيد'"))[0].id);
  });

  test("two visible leads with one name (أ/ا) → chooser, no write target", async () => {
    const a = await preview("Set احمد الشامي as interested");
    expect(a.awaitingSelection).toBe(true);
    expect(a.choices).toHaveLength(2);
    expect(a.confirmPayload).toBeUndefined();
  });

  test("a fuzzy name never selects: first name only, misspelt name", async () => {
    const first = await preview("Ahmed is lost because price");
    expect(first.awaitingSelection).toBe(true);
    expect(first.confirmPayload).toBeUndefined();
    for (const text of ["خلي Karim Nabl مهتم", "خلي Karim مهتم"]) {
      const a = await preview(text);
      expect([text, a?.confirmPayload]).toEqual([text, undefined]);
    }
  });

  test("another agency's or hidden lead never becomes the target", async () => {
    const a = await preview("Set Tarek Hamdy as lost because price");
    expect(a.confirmPayload).toBeUndefined();
  });

  test("a question stays read-only", async () => {
    expect(await preview("مين عندي مهتم؟")).toBeNull();
  });
});
