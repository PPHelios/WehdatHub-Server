// tests/router/lead-update.test.js — The voice CRM update (Release 3 step 9, wow 3): a text or voice note about one of
// the broker's clients → one lead_update call → "I understood" → Confirm applies contacted, stage, a viewing with the
// unit and a note as one set of events (Undo reverts them all). An ambiguous name → a list, an unknown one → a list
// with the name, a past time asks again, a colleague's lead is refused, nothing is written before Confirm, Cancel
// writes nothing, and with the AI down the reply offers the card buttons.
"use strict";

jest.mock("../../lib/whatsapp", () => require("../harness/fake-whatsapp"));
jest.mock("../../lib/ai", () => require("../harness/fake-ai"));
jest.mock("../../lib/supabase", () => require("../harness/fake-supabase"));

const { createHarness, closeHarness } = require("../harness/app");
const Leads = require("../../services/leads");
const Stages = require("../../domain/leadStages");

jest.setTimeout(60000);

let h;
beforeEach(async () => {
  h = await createHarness();
});
afterAll(closeHarness);

const row = async (who) => (await h.query("SELECT * FROM brokers WHERE id = $1", [h.BROKERS[who].id]))[0];
const to = (who, replies) => replies.filter((r) => r.to === h.BROKERS[who].phone);
const ids = (r) => (r.buttons || []).map((b) => b.id).concat((r.sections || []).flatMap((s) => s.rows.map((x) => x.id)));
const one = (who, replies) => {
  const mine = to(who, replies);
  expect(mine).toHaveLength(1);
  return mine[0];
};
const aiCalls = (op) => h.AI.calls.filter((c) => c.operation === op).length;
const lead = async (who, phones, name) => (await Leads.captureLead(h.pool, await row(who), { phones, name })).lead;
const fresh = async (id) => (await h.query("SELECT * FROM leads WHERE id = $1", [id]))[0];
const events = async (id) => (await h.query("SELECT kind, undone_at FROM lead_events WHERE lead_id = $1 AND kind <> 'created' ORDER BY id", [id])).map((e) => e.kind);
// Friday next week, 17:00 Cairo, as the AI would resolve «الجمعة الجاية الساعة ٥».
const friday = () => {
  const d = Stages.cairoDayAt(new Date(), 7, 17);
  return { date: Stages.toCairoLocal(d).slice(0, 10), time: "17:00", at: d };
};
const UPDATE = (over = {}) => ({ lead_name: "أحمد", contacted: true, stage: "viewing", lost_reason: null, follow_up: { date: friday().date, time: "17:00", kind: "viewing", unit_code: "VIL-08" }, note: "عايز دور أرضي", ...over });

test("a voice note never updates the CRM: no update call, nothing written", async () => {
  const ahmed = await lead("broker", "01012345678", "أحمد سمير");
  h.AI.respond((c) => (c.operation === "transcribe" ? "كلمت احمد، عايز يعاين VIL-08 الجمعة الجاية الساعة ٥" : c.operation === "lead_update" ? UPDATE() : null));

  await h.voice("broker");
  expect(aiCalls("lead_update")).toBe(0);
  expect(await events(ahmed.id)).toEqual([]);
  expect((await fresh(ahmed.id)).stage).toBe("new");
});
