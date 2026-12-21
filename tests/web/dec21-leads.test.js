// tests/web/dec21-leads.test.js — Fix plan of 21 December 2026: merging (2.2, 2.3), closed leads (2.8), finished
// showings (2.9), handover notes (2.10), "tried, no answer" (2.12), dashboard cards (4.4, 4.11), suggested counts
// (4.10) and untyped offers (4.13).
"use strict";

jest.mock("../../lib/whatsapp", () => require("../harness/fake-whatsapp"));
jest.mock("../../lib/ai", () => require("../harness/fake-ai"));
jest.mock("../../lib/supabase", () => require("../harness/fake-supabase"));

const { createHarness, closeHarness } = require("../harness/app");
const { signIn } = require("../harness/web");
const FakeAI = require("../harness/fake-ai");
const Leads = require("../../services/leads");
const LeadMerge = require("../../services/leadMerge");
const Viewings = require("../../services/viewings");
const Reminders = require("../../services/followUpReminders");
const Dashboards = require("../../services/dashboards");
const Shortcuts = require("../../services/searchShortcuts");
const AssistantQuery = require("../../services/assistantQuery");
const Assistant = require("../../services/assistant");
const Stages = require("../../domain/leadStages");

jest.setTimeout(60000);

let h;
beforeEach(async () => {
  h = await createHarness();
});
afterAll(closeHarness);

const HOUR = 3600 * 1000;
const row = async (who) => (await h.query("SELECT * FROM brokers WHERE id = $1", [h.BROKERS[who].id]))[0];
let phone = 0;
const capture = async (actor, extra = {}) => (await Leads.captureLead(h.pool, actor, { phones: [`0101000${String(++phone).padStart(4, "0")}`], name: `Client ${phone}`, ...extra })).lead;
const reload = async (id) => (await h.query("SELECT * FROM leads WHERE id = $1", [id]))[0];
const total = async (actor, filter, now) => (await Leads.listLeads(h.pool, actor, { ...filter, countOnly: true }, now ? { now } : {})).total;

test("2.2: the web form merges two leads with different brokers and follow-ups by the chosen values; old apps still merge", async () => {
  const broker = await row("broker");
  const colleague = await row("colleague");
  const a = await capture(broker);
  const b = await capture(colleague);
  await Leads.setFollowUp(h.pool, broker, a.id, { at: new Date(Date.now() + 24 * HOUR) });
  await Leads.setFollowUp(h.pool, colleague, b.id, { at: new Date(Date.now() + 48 * HOUR) });
  const dropAt = new Date((await reload(b.id)).next_follow_up_at).toISOString();
  const admin = await signIn(h, "admin");
  const page = (await admin.agent.get("/app/leads/L-0001?merge_other=L-0002")).text;
  expect(page).toContain('name="assigneeChoice"');
  expect(page).toContain('name="followUpChoice"');
  expect(page).toContain('name="dropVersion"');
  const form = { _csrf: admin.csrf, other: "L-0002", confirm: "L-0002", version: String((await reload(a.id)).version) };
  // Sent without looking first: nothing is decided for the manager, the two records are shown with the choices.
  const early = await admin.agent.post("/app/leads/L-0001/merge").type("form").send(form);
  expect(early.status).toBe(422);
  expect(early.text).toContain('name="assigneeChoice"');
  const ok = await admin.agent.post("/app/leads/L-0001/merge").type("form")
    .send({ ...form, keepVersion: form.version, dropVersion: String((await reload(b.id)).version), assigneeChoice: "drop", followUpChoice: "drop" });
  expect(ok.headers.location).toContain("done=merged");
  const kept = await reload(a.id);
  expect(kept.assigned_broker_id).toBe(colleague.id);
  expect(new Date(kept.next_follow_up_at).toISOString()).toBe(dropAt);

  // An installed app sends only the other reference and the confirmation: the kept record wins.
  const c = await capture(broker);
  const d = await capture(colleague);
  const merged = await LeadMerge.merge(h.pool, await row("admin"), c.id, d.id, { confirm: `L-${String(d.ref).padStart(4, "0")}` });
  expect(merged.ok).toBe(true);
  expect(merged.lead.assigned_broker_id).toBe(broker.id);
});

test("2.3: merging into a won lead cancels the other record's showing", async () => {
  const broker = await row("broker");
  const a = await capture(broker);
  const b = await capture(broker);
  await Leads.setStage(h.pool, broker, a.id, { stage: "won" });
  expect((await Viewings.schedule(h.pool, broker, b.id, { at: new Date(Date.now() + 24 * HOUR) })).ok).toBe(true);
  expect((await LeadMerge.merge(h.pool, await row("admin"), a.id, b.id, { confirm: `L-${String(b.ref).padStart(4, "0")}` })).ok).toBe(true);
  expect((await h.query("SELECT status FROM viewings WHERE lead_id = $1", [a.id])).map((v) => v.status)).toEqual(["cancelled"]);
});

test("2.8: a closed lead takes no follow-up and no showing", async () => {
  const broker = await row("broker");
  const l = await capture(broker);
  await Leads.setStage(h.pool, broker, l.id, { stage: "lost", lostReason: "price" });
  const before = await reload(l.id);
  const at = new Date(Date.now() + 24 * HOUR);
  expect((await Leads.setFollowUp(h.pool, broker, l.id, { at })).error).toBe("lead_closed");
  expect((await Viewings.schedule(h.pool, broker, l.id, { at })).error).toBe("lead_closed");
  expect((await reload(l.id)).version).toBe(before.version);
  expect(await h.query("SELECT id FROM viewings WHERE lead_id = $1", [l.id])).toEqual([]);
});

test("2.9: no reminder for a showing already marked done", async () => {
  const broker = await row("broker");
  const l = await capture(broker);
  const at = new Date(Date.now() + HOUR / 2);
  expect((await Viewings.schedule(h.pool, broker, l.id, { at })).ok).toBe(true);
  expect((await Leads.completeFollowUp(h.pool, broker, l.id)).ok).toBe(true);
  await h.query("DELETE FROM notifications");
  await Reminders.remindDue(h.pool, { now: new Date() });
  expect(await h.query("SELECT id FROM notifications WHERE broker_id = $1", [broker.id])).toEqual([]);
});

test("2.10: an assignment with a note can be undone, and the lead page shows the note", async () => {
  const admin = await row("admin");
  const l = await capture(admin);
  const r = await Leads.assignLead(h.pool, admin, l.id, h.BROKERS.colleague.id, { note: "call after 6 only" });
  expect(r.ok).toBe(true);
  expect(await h.query("SELECT id FROM lead_events WHERE lead_id = $1 AND kind = 'note'", [l.id])).toEqual([]);
  const s = await signIn(h, "admin");
  const page = (await s.agent.get(`/app/leads/L-${String(l.ref).padStart(4, "0")}`)).text;
  expect(page.split("data-handover-note")).toHaveLength(2);
  expect((await Leads.undo(h.pool, admin, r.eventId)).ok).toBe(true);
  expect((await reload(l.id)).assigned_broker_id).not.toBe(h.BROKERS.colleague.id);
});

test("2.12: three no-answers is 'tried', not 'uncontacted' and not 'contacted'; each count is its list", async () => {
  const broker = await row("broker");
  const admin = await row("admin");
  const tried = await capture(broker);
  const busy = await capture(broker);
  const fresh = await capture(broker);
  for (let i = 0; i < 3; i++) await Leads.markContacted(h.pool, broker, tried.id, { outcome: "no_answer" });
  await Leads.markContacted(h.pool, broker, busy.id, { outcome: "busy" });
  await h.query("UPDATE leads SET created_at = now() - interval '2 days' WHERE id = ANY($1::uuid[])", [[tried.id, busy.id, fresh.id]]);

  const d = await Dashboards.agencyDashboard(h.pool, admin, {});
  expect(d.uncontacted).toBe(1);
  expect(d.waitingOver1h).toBe(1);
  expect(d.noAnswer).toBe(2);
  expect(d.uncontacted).toBe(await total(admin, { queue: "uncontacted" }));
  expect(d.waitingOver1h).toBe(await total(admin, { queue: "waiting-over-1h" }));
  expect(await total(admin, { queue: "delayed-first-contact" })).toBe(1);
  expect(d.noAnswer).toBe(await total(admin, { noAnswer: true }));
  expect((await reload(tried.id)).last_contact_at).toBeNull();
  const s = await signIn(h, "admin");
  expect((await s.agent.get("/app/dashboard")).text).toContain("/app/leads?tab=no_answer");
  expect(Stages.neverTried(await reload(tried.id))).toBe(false);
});

test("4.4: a past period still shows this week's new leads on the weekly chart", async () => {
  const admin = await row("admin");
  const now = new Date("2026-12-21T10:00:00Z");
  const l = await capture(admin);
  await h.query("UPDATE leads SET created_at = '2026-12-20T09:00:00Z' WHERE id = $1", [l.id]);
  const d = await Dashboards.agencyDashboard(h.pool, admin, { webTrends: true, from: "2026-11-01", to: "2026-11-30", now });
  const week = d.weeklyRanges[7];
  const opens = await total(admin, { created: { since: Stages.cairoMidnight(week.from), until: now } }, now);
  expect(opens).toBe(1);
  expect(d.weekly[7]).toBe(opens);
  expect(d.trends.leads[7]).toBe(opens);
});

test("4.11: the recovery card follows the broker filter and dates a lost lead by when it was lost", async () => {
  const admin = await row("admin");
  const broker = await row("broker");
  const colleague = await row("colleague");
  const mine = await capture(broker);
  const theirs = await capture(colleague);
  await Leads.setStage(h.pool, broker, mine.id, { stage: "lost", lostReason: "price" });
  await Leads.setStage(h.pool, colleague, theirs.id, { stage: "lost", lostReason: "place" });
  const period = { since: new Date(Date.now() - 24 * HOUR), until: new Date(Date.now() + 24 * HOUR) };
  expect((await Dashboards.recoverySummary(h.pool, admin, period)).lostTotal).toBe(2);
  const one = await Dashboards.recoverySummary(h.pool, admin, { ...period, brokerId: broker.id });
  expect(one.lostTotal).toBe(1);
  expect(one.lostReasons).toEqual([{ reason: "price", count: 1 }]);
  // Lost last month, edited today: it stays in last month.
  await h.query("UPDATE lead_events SET created_at = now() - interval '40 days' WHERE lead_id = $1 AND kind = 'stage'", [mine.id]);
  await h.query("UPDATE leads SET updated_at = now() WHERE id = $1", [mine.id]);
  expect((await Dashboards.recoverySummary(h.pool, admin, { ...period, brokerId: broker.id })).lostTotal).toBe(0);
});

test("4.10: each suggested count equals the list its answer opens", async () => {
  const broker = await row("broker");
  const late = new Date(Date.now() - 2 * HOUR);
  const overdue = await capture(broker);
  const afterViewing = await capture(broker); // counted under "After showing", not under overdue calls
  const junk = await capture(broker);
  await capture(broker); // never tried
  const tried = await capture(broker);
  const booked = await capture(broker); // a calendar booking only
  for (const l of [overdue, afterViewing]) {
    await h.query("UPDATE leads SET follow_up_status = 'open', follow_up_kind = 'call', next_follow_up_at = $2 WHERE id = $1", [l.id, late]);
  }
  await h.query("UPDATE leads SET stage = 'viewing' WHERE id = $1", [afterViewing.id]);
  await h.query("UPDATE leads SET stage = 'junk' WHERE id = $1", [junk.id]);
  await Leads.markContacted(h.pool, broker, tried.id, { outcome: "no_answer" });
  await h.query(
    "INSERT INTO viewings (agency_id, lead_id, broker_id, starts_at, lang, token_hash, created_at, updated_at) VALUES ($1, $2, $3, $4, 'ar', 'x', now(), now())",
    [h.AGENCY_A, booked.id, broker.id, new Date(Math.min(Date.now() + HOUR, Stages.cairoDayAt(new Date(), 1, 0).getTime() - 60000))]
  );
  // A showing planned as a follow-up only, with no calendar booking.
  const planned = await capture(broker);
  await h.query("UPDATE leads SET stage = 'contacted', follow_up_status = 'open', follow_up_kind = 'viewing', next_follow_up_at = $2 WHERE id = $1", [planned.id, new Date(Math.min(Date.now() + HOUR, Stages.cairoDayAt(new Date(), 1, 0).getTime() - 60000))]);
  const { suggested } = await Shortcuts.forActor(h.pool, broker);
  const counts = Object.fromEntries(suggested.map((x) => [x.id, x.count]));
  expect(counts).toEqual({ overdue: 1, uncontacted: 3, showings: 2 }); // never tried: `overdue`, `booked` and the plain one
  for (const s of suggested) {
    const answer = await AssistantQuery.query(h.pool, { actor: broker, text: s.query.ar, mode: "auto", lang: "ar" });
    expect([s.id, Number(/\d+/.exec(answer.headline)?.[0])]).toEqual([s.id, s.count]);
  }
});

test("4.13: an offer with no unit type is found past 15 cheaper typed offers", async () => {
  const p = (await h.query("INSERT INTO projects (agency_id, name, name_en, district, city, status) VALUES ($1, 'ميڤيدا', 'Mivida', 'New Cairo', 'Cairo', 'selling') RETURNING id", [h.AGENCY_A]))[0];
  const apartments = Array.from({ length: 15 }, (_, i) => `شقة ${100 + i} م سعرها = ${3000000 + i * 100000}`);
  await h.query("UPDATE projects SET notes = $2 WHERE id = $1", [p.id, [...apartments, "يونت 300 م سعرها = 9000000"].join("\n")]);
  let prompt = "";
  FakeAI.respond((call) => {
    prompt = String(call.contents);
    return { answer: "ok", found: true };
  });
  await Assistant.ask(h.pool, await row("broker"), "فيلا للبيع تحت 10 مليون");
  expect(prompt).toContain("type not specified");
  expect(prompt).toContain("يونت 300");
});
