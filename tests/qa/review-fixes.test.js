// tests/qa/review-fixes.test.js — one check per review fix: closed stages, call outcomes, deals privacy, vocab, indexes.
"use strict";

jest.mock("../../lib/whatsapp", () => require("../harness/fake-whatsapp"));
jest.mock("../../lib/ai", () => require("../harness/fake-ai"));
jest.mock("../../lib/supabase", () => require("../harness/fake-supabase"));

const request = require("supertest");
const { createHarness, closeHarness } = require("../harness/app");
const WebAuth = require("../../lib/webAuth");
const Leads = require("../../services/leads");
const Deals = require("../../services/deals");
const Stages = require("../../domain/leadStages");
const LeadImport = require("../../domain/leadImport");
const LeadUpdate = require("../../domain/leadUpdate");

jest.setTimeout(90000);

let h;
let tokens;
beforeEach(async () => {
  h = await createHarness();
  tokens = {};
});
afterAll(() => closeHarness());

async function token(who) {
  if (tokens[who]) return tokens[who];
  const b = h.BROKERS[who];
  const code = await WebAuth.issueLoginCode(h.pool, { id: b.id, agency_id: b.agency_id });
  tokens[who] = (await request(h.app.app).post("/api/v1/auth/code/verify").send({ phone: b.phone, code })).body.token;
  return tokens[who];
}
const call = async (who, method, path, body) => {
  const r = request(h.app.app)[method](`/api/v1${path}`).set("Authorization", `Bearer ${await token(who)}`);
  return body ? r.send(body) : r;
};
const createLead = async (who, name, phone) => (await call(who, "post", "/leads", { name, phone1: phone, kind: "buyer", lawfulBasis: "client_request" })).body.lead;
const refNo = (lead) => Number(lead.ref.replace(/\D/g, ""));
const setLead = (lead, set) => h.pool.query(`UPDATE leads SET ${set} WHERE ref = $1`, [refNo(lead)]);
const actorOf = async (who) => (await h.query("SELECT * FROM brokers WHERE id = $1", [h.BROKERS[who].id]))[0];

test("closed stages are won, lost, junk: junk leaves every queue, future_opportunity stays", async () => {
  expect(Stages.CLOSED_SQL).toBe("('won', 'lost', 'junk')");
  const junk = await createLead("admin", "Junk Lead", "01011110011");
  const future = await createLead("admin", "Future Lead", "01011110012");
  const due = "next_follow_up_at = now() - interval '1 day', follow_up_status = 'open', follow_up_kind = 'call'";
  await setLead(junk, `stage = 'junk', ${due}`);
  await setLead(future, `stage = 'future_opportunity', ${due}`);
  const refs = async (path) => (await call("admin", "get", path)).body.items.map((x) => x.ref);
  for (const path of ["/leads?queue=unassigned", "/leads?tab=overdue"]) {
    const r = await refs(path);
    expect(r).toContain(future.ref);
    expect(r).not.toContain(junk.ref);
  }
  await setLead(junk, "follow_up_status = NULL, next_follow_up_at = NULL");
  await setLead(future, "follow_up_status = NULL, next_follow_up_at = NULL");
  const noStep = await refs("/leads?tab=no_next_step");
  expect(noStep).toContain(future.ref);
  expect(noStep).not.toContain(junk.ref);
  const counts = (await call("admin", "get", "/leads/counts")).body.counts;
  expect(counts.no_next_step).toBe(noStep.length);
});

test("a broker's deals summary has no commission totals, a manager's does", async () => {
  const broker = await actorOf("broker");
  await h.insertListing({ code: "VIL-08" });
  const lead = (await Leads.captureLead(h.pool, broker, { phones: "01012345679", name: "Fixture" })).lead;
  const r = await Deals.createDeal(h.pool, broker, { leadKey: lead.ref, unitCode: "VIL-08", price: 8500000, mode: "pct", pct: 2 });
  expect(r.ok).toBe(true);
  const mine = (await call("broker", "get", "/deals?summary=1")).body.dealSummary;
  expect(mine.deals).toBe(1);
  expect(JSON.stringify(mine)).not.toContain("commissionTotal");
  const boss = (await call("admin", "get", "/deals?summary=1")).body.dealSummary;
  expect(boss.commissionTotal).toBeGreaterThan(0);
  expect(boss.byMarket.every((m) => "commissionTotal" in m)).toBe(true);
});

test("contact paths clear a stale no_answer, undo restores it, an unknown outcome is refused", async () => {
  const lead = await createLead("broker", "Outcome Lead", "01011110013");
  const missed = await call("broker", "post", `/leads/${lead.ref}/contacted`, { version: lead.version, outcome: "no_answer" });
  expect(missed.body.lead.lastCallOutcome).toBe("no_answer");
  const bad = await call("broker", "post", `/leads/${lead.ref}/contacted`, { version: missed.body.lead.version, outcome: "maybe" });
  expect(bad.status).toBe(422);
  expect(bad.body.error).toBe("invalid_update");
  const broker = await actorOf("broker");
  const upd = await Leads.applyUpdate(h.pool, broker, lead.ref, { contacted: true });
  expect(upd.ok).toBe(true);
  expect(upd.lead.last_call_outcome).toBe("answered");
  const undone = await Leads.undo(h.pool, broker, upd.eventIds[0]);
  expect(undone.ok).toBe(true);
  expect((await h.query("SELECT last_call_outcome FROM leads WHERE ref = $1", [refNo(lead)]))[0].last_call_outcome).toBe("no_answer");
});

test("after_viewing needs an open follow-up; counts equal the list", async () => {
  const open = await createLead("broker", "Open Viewing", "01011110014");
  const done = await createLead("broker", "Done Viewing", "01011110015");
  await setLead(open, "stage = 'viewing', follow_up_status = 'open', next_follow_up_at = now() - interval '2 hours'");
  await setLead(done, "stage = 'viewing', follow_up_status = 'done', next_follow_up_at = now() - interval '2 hours'");
  const list = (await call("broker", "get", "/leads?tab=after_viewing")).body.items.map((x) => x.ref);
  expect(list).toEqual([open.ref]);
  expect((await call("broker", "get", "/leads/counts")).body.counts.after_viewing).toBe(1);
});

test("monthly totals start on the Cairo month start and skip finance drafts", async () => {
  const admin = await actorOf("admin");
  await h.insertListing({ code: "VIL-08" });
  await h.insertListing({ code: "VIL-09" });
  const lead = (await Leads.captureLead(h.pool, admin, { phones: "01012345680", name: "Fixture" })).lead;
  const a = await Deals.createDeal(h.pool, admin, { leadKey: lead.ref, unitCode: "VIL-08", price: 1000000, mode: "pct", pct: 2 });
  const b = await Deals.createDeal(h.pool, admin, { leadKey: lead.ref, unitCode: "VIL-09", price: 2000000, mode: "pct", pct: 2 });
  await h.pool.query("UPDATE deals SET closed_at = '2026-11-01T01:00:00+02:00', status = 'paid', signed_at = '2026-11-01T01:00:00+02:00', collected_at = '2026-11-01T01:00:00+02:00' WHERE id = $1", [a.deal.id]);
  await h.pool.query("UPDATE deals SET closed_at = '2026-11-15T10:00:00+02:00', finance_draft = true WHERE id = $1", [b.deal.id]);
  const rows = await Deals.monthlyTotals(h.pool, admin, { months: 2, now: new Date("2026-12-02T10:00:00Z") });
  expect(rows.map((r) => [r.month, r.deals])).toEqual([["2026-11", 1]]);
});

test("new stage words are understood by import, the bot and drafts", () => {
  expect(LeadImport.stage("حجز")).toBe("reservation");
  expect(LeadImport.stage("EOI")).toBe("reservation");
  expect(LeadImport.stage("فرصة مستقبلية")).toBe("future_opportunity");
  expect(LeadImport.stage("spam")).toBe("junk");
  expect(LeadImport.stage("غير صالح")).toBe("junk");
  expect(LeadUpdate.normalizeUpdate({ stage: "reservation" }).stage).toBe("reservation");
  expect(LeadUpdate.normalizeUpdate({ stage: "future_opportunity" }).stage).toBe("future_opportunity");
  const draft = require("../../domain/followUpDraft").template({ lead: { name: "Ali", stage: "reservation" }, lang: "en" });
  expect(draft).toContain("reservation");
});

test("migration 161 indexes exist on leads", async () => {
  const rows = await h.query("SELECT indexname FROM pg_indexes WHERE tablename = 'leads' AND indexname IN ('idx_leads_agency_stage', 'idx_leads_agency_created')");
  expect(rows).toHaveLength(2);
});
