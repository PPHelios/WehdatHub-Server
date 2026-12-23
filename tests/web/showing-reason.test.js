// One tap after a showing: kept on the showing, on the timeline and in the report; undone with it.
"use strict";

jest.mock("../../lib/whatsapp", () => require("../harness/fake-whatsapp"));
jest.mock("../../lib/ai", () => require("../harness/fake-ai"));
jest.mock("../../lib/supabase", () => require("../harness/fake-supabase"));

const { createHarness, closeHarness } = require("../harness/app");
const Leads = require("../../services/leads");
const ShowingReason = require("../../services/showingReason");

jest.setTimeout(60000);

let h;
beforeEach(async () => {
  h = await createHarness();
});
afterAll(closeHarness);

test("asked once after the client came; an offer suggests negotiation without moving", async () => {
  const broker = (await h.pool.query("SELECT * FROM brokers WHERE id = $1", [h.BROKERS.broker.id])).rows[0];
  const { lead } = await Leads.captureLead(h.pool, broker, { phones: "01055550002", name: "Mona", kind: "buyer", source: "Phone", lawfulBasis: "consent" });
  expect(await ShowingReason.pending(h.pool, broker, lead)).toBeNull();
  await h.pool.query("INSERT INTO lead_events (agency_id, lead_id, broker_id, kind, data) VALUES ($1, $2, $3, 'follow_up_done', '{\"kind\":\"viewing\"}')", [broker.agency_id, lead.id, broker.id]);
  const ask = await ShowingReason.pending(h.pool, broker, lead);
  expect(ask.eventId).toBeGreaterThan(0);
  const out = await ShowingReason.save(h.pool, broker, lead.id, ask.eventId, "offer");
  expect(out.suggestStage).toBe("negotiation");
  expect((await Leads.getLead(h.pool, broker, lead.id)).stage).toBe(lead.stage);
  expect(await ShowingReason.pending(h.pool, broker, lead)).toBeNull();
  const count = () => ShowingReason.counts(h.pool, broker.agency_id, "2000-01-01", "2100-01-01");
  expect(await count()).toEqual([{ key: "offer", n: 1 }]);
  await h.pool.query("UPDATE lead_events SET undone_at = NOW() WHERE id = $1", [ask.eventId]);
  expect(await count()).toEqual([]);
});
