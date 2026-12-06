// tests/api/viewings-atomic.test.js — Scheduling a viewing is one transaction: the follow-up and the viewing row commit
// together or not at all, and a retry with the same requestId writes nothing more.
"use strict";

jest.mock("../../lib/whatsapp", () => require("../harness/fake-whatsapp"));
jest.mock("../../lib/telegram", () => require("../harness/fake-telegram"));
jest.mock("../../lib/ai", () => require("../harness/fake-ai"));
jest.mock("../../lib/supabase", () => require("../harness/fake-supabase"));

const { createHarness, closeHarness } = require("../harness/app");
const { seedSharedHelperFixture, CLOCK, IDS } = require("../fixtures/sharedHelperFixture");
const Viewings = require("../../services/viewings");

jest.setTimeout(120000);

let h;
beforeAll(async () => {
  h = await createHarness();
});
beforeEach(async () => {
  await seedSharedHelperFixture(h.pool);
});
afterAll(() => closeHarness());

const mona = async () => (await h.query("SELECT * FROM brokers WHERE id = $1", [IDS.ACTORS.mona]))[0];
const clientTwo = async () => (await h.query("SELECT * FROM leads WHERE agency_id = $1 AND name = 'Abd El Rahman Hassan'", [IDS.AGENCY_A]))[0];
const viewingsOf = (leadId) => h.query("SELECT id, status FROM viewings WHERE lead_id = $1 ORDER BY created_at", [leadId]);
const AT = new Date("2026-12-07T13:00:00Z");

/** A pool whose transactions fail on the statements matching `pattern`, after the follow-up has been written. */
function failingOn(pattern) {
  return {
    query: (...args) => h.pool.query(...args),
    connect: async () => {
      const client = await h.pool.connect();
      const query = client.query.bind(client);
      client.query = (text, ...rest) => (pattern.test(String(text)) ? Promise.reject(new Error("injected failure")) : query(text, ...rest));
      return client;
    }
  };
}

test("a failure after the follow-up is written rolls the follow-up back with it", async () => {
  const before = await clientTwo();
  await expect(Viewings.schedule(failingOn(/INSERT INTO viewings/), await mona(), before.id, { at: AT, version: before.version, now: CLOCK })).rejects.toThrow("injected failure");
  const after = await clientTwo();
  expect(after.follow_up_kind).toBe(before.follow_up_kind);
  expect(after.next_follow_up_at).toEqual(before.next_follow_up_at);
  expect(after.version).toBe(before.version);
  expect(await viewingsOf(before.id)).toEqual([]);
});

test("a scheduled viewing is one follow-up and one open viewing; a retry with the same requestId writes nothing", async () => {
  const lead = await clientTwo();
  const actor = await mona();
  const first = await Viewings.schedule(h.pool, actor, lead.id, { at: AT, version: lead.version, now: CLOCK, requestId: "act-1" });
  expect(first).toMatchObject({ ok: true });
  expect(first.url).toMatch(/\//);
  const events = await h.query("SELECT count(*)::int AS n FROM lead_events WHERE lead_id = $1 AND kind = 'follow_up_set'", [lead.id]);
  const retry = await Viewings.schedule(h.pool, actor, lead.id, { at: AT, version: lead.version, now: CLOCK, requestId: "act-1" });
  expect(retry).toMatchObject({ ok: true, replay: true });
  expect(await viewingsOf(lead.id)).toHaveLength(1);
  expect((await h.query("SELECT count(*)::int AS n FROM lead_events WHERE lead_id = $1 AND kind = 'follow_up_set'", [lead.id]))[0].n).toBe(events[0].n);
});
