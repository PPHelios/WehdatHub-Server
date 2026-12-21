// tests/web/lead-merge.test.js — Release B N8: a manager merges a duplicate record into another. Numbers join (up to
// 3, extras kept in a note), history, requests, viewings and deals move over, the further stage and the open
// follow-up are kept, a "merged" event is added and the other record is gone. Confirmation by the other reference;
// brokers can't merge.
"use strict";

jest.mock("../../lib/whatsapp", () => require("../harness/fake-whatsapp"));
jest.mock("../../lib/ai", () => require("../harness/fake-ai"));
jest.mock("../../lib/supabase", () => require("../harness/fake-supabase"));

const { createHarness, closeHarness } = require("../harness/app");
const { signIn } = require("../harness/web");
const Leads = require("../../services/leads");
const LeadRequests = require("../../services/leadRequests");
const LeadMerge = require("../../services/leadMerge");

jest.setTimeout(60000);

let h;
beforeEach(async () => {
  h = await createHarness();
});
afterAll(closeHarness);

const row = async (who) => (await h.query("SELECT * FROM brokers WHERE id = $1", [h.BROKERS[who].id]))[0];

test("merge: numbers, history, requests, stage and follow-up move; the other record is gone", async () => {
  const broker = await row("broker");
  const a = (await Leads.captureLead(h.pool, broker, { phones: ["01011112222"], name: "Sara" })).lead;
  const b = (await Leads.captureLead(h.pool, broker, { phones: ["01033334444", "01055556666", "01077778888"], name: "Sara Ali", source: "facebook" })).lead;
  await Leads.addNote(h.pool, broker, b.id, "wants a garden");
  await Leads.setStage(h.pool, broker, b.id, { stage: "interested" });
  await Leads.setFollowUp(h.pool, broker, b.id, { at: new Date(Date.now() + 86400000), kind: "call" });
  await LeadRequests.saveRequest(h.pool, broker, b.id, { listing_type: "sale", property_types: ["apartment"], price_max: 9000000 });

  expect((await LeadMerge.merge(h.pool, broker, a.id, "L-0002", { confirm: "L-0002" })).error).toBe("forbidden");
  const admin = await row("admin");
  expect((await LeadMerge.merge(h.pool, admin, a.id, "L-0002", { confirm: "L-0001" })).error).toBe("confirm");
  expect((await LeadMerge.merge(h.pool, admin, a.id, "L-0001", { confirm: "L-0001" })).error).toBe("same");

  const r = await LeadMerge.merge(h.pool, admin, a.id, "L-0002", { confirm: "l-0002" });
  expect(r.ok).toBe(true);
  expect(r.lead).toMatchObject({ name: "Sara", source: "facebook", stage: "interested", follow_up_status: "open" });
  expect(r.lead.phones).toEqual(["+201011112222", "+201033334444", "+201055556666"]);
  expect((await h.query("SELECT count(*)::int AS n FROM leads WHERE id = $1", [b.id]))[0].n).toBe(0);
  const events = await h.query("SELECT kind, data FROM lead_events WHERE lead_id = $1 ORDER BY id", [a.id]);
  expect(events.some((e) => e.kind === "note" && e.data.text === "wants a garden")).toBe(true);
  expect(events.some((e) => e.kind === "note" && e.data.text.includes("+201077778888"))).toBe(true);
  expect(events.find((e) => e.kind === "merged").data).toMatchObject({ from_ref: 2, from_name: "Sara Ali", phones_added: 2 });
  expect((await LeadRequests.listRequests(h.pool, admin, r.lead))).toHaveLength(1);
  // The moved number now finds the kept lead.
  expect((await Leads.findByPhone(h.pool, admin, "01033334444")).lead.id).toBe(a.id);
});

test("lead page: managers see the merge card and confirm by reference", async () => {
  const broker = await row("broker");
  await Leads.captureLead(h.pool, broker, { phones: ["01011112222"], name: "Sara" });
  await Leads.captureLead(h.pool, broker, { phones: ["01033334444"], name: "Sara 2" });
  const admin = await signIn(h, "admin");
  expect((await admin.agent.get("/app/leads/L-0001")).text).toContain('id="merge"');
  const bad = await admin.agent.post("/app/leads/L-0001/merge").type("form").send({ _csrf: admin.csrf, other: "L-0002", confirm: "L-0003" });
  expect(bad.status).toBe(422);
  const ok = await admin.agent.post("/app/leads/L-0001/merge").type("form").send({ _csrf: admin.csrf, other: "L-0002", confirm: "L-0002" });
  expect(ok.headers.location).toContain("done=merged");
  expect((await admin.agent.get("/app/leads/L-0001")).text).toMatch(/Merged with L-0002|اتدمج معاه L-0002/);
  const b = await signIn(h, "broker");
  expect((await b.agent.get("/app/leads/L-0001")).text).not.toContain('id="merge"');
});

test("merge: an open 'needs help' flag on the dropped lead moves to the kept lead", async () => {
  const broker = await row("broker");
  const admin = await row("admin");
  const a = (await Leads.captureLead(h.pool, broker, { phones: ["01011112222"], name: "Sara" })).lead;
  const b = (await Leads.captureLead(h.pool, broker, { phones: ["01033334444"], name: "Sara 2" })).lead;
  await h.query("INSERT INTO lead_requests (agency_id, lead_id, broker_id, note) VALUES ($1, $2, $3, 'please help')", [broker.agency_id, b.id, broker.id]);
  expect((await LeadMerge.merge(h.pool, admin, a.id, "L-0002", { confirm: "L-0002" })).ok).toBe(true);
  expect((await h.query("SELECT note FROM lead_requests WHERE lead_id = $1", [a.id])).map((r) => r.note)).toEqual(["please help"]);
});

test("a broker adding the number of the owner's private lead is told it is with a colleague; nothing leaks, no second lead", async () => {
  await h.seedBroker("owner");
  const broker = await row("broker");
  const vip = (await Leads.captureLead(h.pool, await row("owner"), { phones: ["01011112222"], name: "VIP" })).lead;
  await h.query("UPDATE leads SET is_private = true WHERE id = $1", [vip.id]);
  const alerts = async () => (await h.query("SELECT count(*)::int AS n FROM notifications WHERE kind = 'manager_alert'"))[0].n;
  const before = await alerts();
  const r = await Leads.captureLead(h.pool, broker, { phones: ["01011112222"], name: "Same person" });
  expect(r.outcome).toBe("colleague");
  expect(r.colleagueLead).toBeNull();
  expect((await h.query("SELECT count(*)::int AS n FROM leads"))[0].n).toBe(1);
  expect(await alerts()).toBe(before);
  expect((await h.query("SELECT count(*)::int AS n FROM lead_events WHERE lead_id = $1 AND kind = 'inquiry'", [vip.id]))[0].n).toBe(1);
});

test("merge stage ranking never lets junk or future_opportunity downgrade an active lead", () => {
  const cases = [
    ["negotiation", "junk", "negotiation"],
    ["reservation", "future_opportunity", "reservation"],
    ["interested", "lost", "interested"],
    ["won", "junk", "won"],
    ["future_opportunity", "lost", "future_opportunity"],
    ["lost", "junk", "lost"]
  ];
  for (const [keepStage, dropStage, want] of cases) {
    expect(LeadMerge.mergedFields({ stage: keepStage }, { stage: dropStage }).stage).toBe(want);
    expect(LeadMerge.mergedFields({ stage: dropStage }, { stage: keepStage }).stage).toBe(want);
  }
  // A closed merged stage clears keep's open follow-up and never adopts drop's.
  const closed = LeadMerge.mergedFields(
    { stage: "interested", follow_up_status: "open" },
    { stage: "won", follow_up_status: "open", next_follow_up_at: new Date().toISOString() }
  );
  expect(closed.stage).toBe("won");
  expect(closed.follow_up).toBeNull();
  expect(closed.clearFollowUp).toBe(true);
});

test("merge preview reports stage, assignee, follow_up, and phone overflow conflicts", async () => {
  const broker = await row("broker");
  const colleague = await row("colleague");
  const admin = await row("admin");
  const a = (await Leads.captureLead(h.pool, broker, { phones: ["01011112222", "01022223333"], name: "Sara A" })).lead;
  const b = (await Leads.captureLead(h.pool, colleague, { phones: ["01033334444", "01044445555"], name: "Sara B" })).lead;
  await Leads.setStage(h.pool, broker, a.id, { stage: "negotiation" });
  await Leads.setStage(h.pool, colleague, b.id, { stage: "contacted" });
  await Leads.setFollowUp(h.pool, broker, a.id, { at: new Date(Date.now() + 86400000), kind: "call" });
  await Leads.setFollowUp(h.pool, colleague, b.id, { at: new Date(Date.now() + 2 * 86400000), kind: "call" });

  expect((await LeadMerge.preview(h.pool, broker, a.id, "L-0002")).error).toBe("forbidden");
  const p = await LeadMerge.preview(h.pool, admin, a.id, "L-0002");
  expect(p.ok).toBe(true);
  expect(p.conflicts).toEqual(expect.arrayContaining(["stage", "assignee", "follow_up", "phones_overflow"]));
  expect(p.result.stage).toBe("negotiation");
  const merge = options => LeadMerge.merge(h.pool, admin, a.id, b.id, { confirm: p.drop.ref, ...options });
  const versions = { keepVersion: p.keep.version, dropVersion: p.drop.version };
  expect((await merge({ assigneeChoice: "keep", followUpChoice: "keep" })).error).toBe("stale");
  expect((await merge(versions)).error).toBe("assignee_choice_required");
  expect((await merge({ ...versions, assigneeChoice: "keep" })).error).toBe("follow_up_choice_required");
  const choices = { ...versions, assigneeChoice: "keep", followUpChoice: "drop" };
  expect((await merge({ ...choices, dropVersion: p.drop.version - 1 })).error).toBe("stale");
  const result = await merge(choices);
  expect(result.lead.assigned_broker_id).toBe(broker.id);
  expect(new Date(result.lead.next_follow_up_at).toISOString()).toBe(p.drop.nextFollowUpAt);
});
