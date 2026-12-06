// tests/api/helperAiFallback.test.js — Search Helper clarify answers when the AI is malformed, failing or agreeing: the fixed
// choices always stay, a valid pick only moves a choice first, and the provider never receives a phone number.
"use strict";

jest.mock("../../lib/whatsapp", () => require("../harness/fake-whatsapp"));
jest.mock("../../lib/telegram", () => require("../harness/fake-telegram"));
jest.mock("../../lib/ai", () => require("../harness/fake-ai"));
jest.mock("../../lib/supabase", () => require("../harness/fake-supabase"));

const { createHarness, closeHarness } = require("../harness/app");
const { seedSharedHelperFixture, CLOCK, IDS } = require("../fixtures/sharedHelperFixture");
const AssistantQuery = require("../../services/assistantQuery");
const AI = require("../../lib/ai");

jest.setTimeout(60000);

let h;
beforeAll(async () => {
  h = await createHarness();
  await seedSharedHelperFixture(h.pool);
});
beforeEach(() => AI.reset());
afterAll(() => closeHarness());

const QUESTION = "what do my leads look like lately";
async function ask(text) {
  const actor = (await h.query("SELECT * FROM brokers WHERE id = $1", [IDS.ACTORS.owner]))[0];
  return AssistantQuery.query(h.pool, { AI, actor, agency: null, text, mode: "auto", freeAi: true, now: CLOCK });
}
const fixedOrder = ["question:funnel", "question:day", "question:followups_late"];

test("a malformed AI reply leaves the fixed choices in their order", async () => {
  AI.respond(() => "I think you mean something else entirely");
  const out = await ask(QUESTION);
  expect(AI.calls.length).toBe(1);
  expect(out).toMatchObject({ intent: "clarify", aiUsed: false });
  expect(out.choices.map((c) => c.id)).toEqual(fixedOrder);
});

test("a valid AI pick moves that choice first and keeps the others", async () => {
  AI.respond(() => "followups_late");
  const out = await ask(QUESTION);
  expect(out).toMatchObject({ intent: "clarify", aiUsed: true });
  expect(out.choices.map((c) => c.id)).toEqual(["question:followups_late", "question:funnel", "question:day"]);
});

test("a provider failure or timeout leaves the fixed choices", async () => {
  AI.respond(() => new Error("503 UNAVAILABLE high demand"));
  const out = await ask(QUESTION);
  expect(out).toMatchObject({ intent: "clarify", aiUsed: false });
  expect(out.choices.map((c) => c.id)).toEqual(fixedOrder);
});

test("a phone number in the question never reaches the provider prompt", async () => {
  AI.respond(() => "funnel");
  await ask(`${QUESTION} 01012345678`);
  expect(AI.calls.length).toBe(1);
  expect(JSON.stringify(AI.calls[0].contents)).not.toMatch(/0101\d{7}|01012345678/);
});
