// tests/crm/team-lead-help-calls-request-edit.test.js — Help requests to the team lead, follow-up calls on the calendar,
// cancelling a call, and editing a client's saved request.
"use strict";

jest.mock("../../lib/whatsapp", () => require("../harness/fake-whatsapp"));
jest.mock("../../lib/telegram", () => require("../harness/fake-telegram"));
jest.mock("../../lib/ai", () => require("../harness/fake-ai"));
jest.mock("../../lib/supabase", () => require("../harness/fake-supabase"));

const { createHarness, closeHarness } = require("../harness/app");
const Leads = require("../../services/leads");
const Viewings = require("../../services/viewings");
const LeadRequests = require("../../services/leadRequests");
const SearchLink = require("../../domain/searchLink");
const { signIn } = require("../harness/web");

jest.setTimeout(90000);

let h;
const row = async (who) => (await h.query("SELECT * FROM brokers WHERE id = $1", [h.BROKERS[who].id]))[0];
const NOW = new Date("2026-06-01T08:00:00Z");

beforeEach(async () => {
  h = await createHarness();
  await h.seedBroker("manager");
  await h.seedBroker("colleague");
  await h.query("UPDATE brokers SET role = 'team_lead' WHERE id = $1", [h.BROKERS.colleague.id]);
  await h.query("UPDATE brokers SET team_lead_id = $2 WHERE id = $1", [h.BROKERS.broker.id, h.BROKERS.colleague.id]);
  await Leads.captureLead(h.pool, await row("broker"), { phones: "01012345678", name: "Sara Req" });
});
afterAll(closeHarness);

test("a request to the team lead is theirs to see and mark done, not the manager's", async () => {
  const sent = await Leads.flagForManager(h.pool, await row("broker"), "L-0001", "Help me close", { to: "team_lead" });
  expect(sent.ok).toBe(true);
  const tl = await row("colleague");
  const manager = await row("manager");
  expect((await Leads.openFlags(h.pool, tl)).map((r) => r.to_role)).toEqual(["team_lead"]);
  expect(await Leads.flagCount(h.pool, tl)).toBe(1);
  expect(await Leads.flagCount(h.pool, manager)).toBe(0);
  expect((await Leads.handleFlag(h.pool, tl, "L-0001", "On it")).closed).toBe(1);
  expect(await Leads.flagCount(h.pool, tl)).toBe(0);
});

test("the lead page offers the team lead first, only to a broker who has one", async () => {
  const s = await signIn(h, "broker");
  expect((await s.agent.get("/app/leads/L-0001")).text).toContain('<option value="team_lead" selected>');
  await h.query("UPDATE brokers SET team_lead_id = NULL WHERE id = $1", [h.BROKERS.broker.id]);
  expect((await s.agent.get("/app/leads/L-0001")).text).not.toContain('value="team_lead"');
  const r = await Leads.flagForManager(h.pool, await row("broker"), "L-0001", "x", { to: "team_lead" });
  expect(r.error).toBe("request_recipient");
});

test("the calendar lists a follow-up call beside showings; cancelling it is logged and can be undone", async () => {
  const actor = await row("broker");
  const callAt = new Date("2026-06-01T11:00:00Z");
  await Leads.setFollowUp(h.pool, actor, "L-0001", { at: callAt, kind: "call", now: NOW });
  await Viewings.schedule(h.pool, actor, (await Leads.getLead(h.pool, actor, "L-0001")).id, { at: new Date("2026-06-01T12:00:00Z"), place: "Gate 1", now: NOW });
  const range = { from: NOW, to: new Date("2026-06-02T00:00:00Z") };
  expect((await Viewings.calendarFor(h.pool, actor, range)).map((r) => r.kind)).toEqual(["call", "showing"]);
  expect((await Viewings.calendarFor(h.pool, await row("colleague"), range)).map((r) => r.kind)).toEqual(["call", "showing"]);

  const cancelled = await Leads.cancelFollowUp(h.pool, actor, "L-0001", { now: NOW });
  expect(cancelled.ok).toBe(true);
  expect(cancelled.lead.follow_up_status).toBeNull();
  expect((await Viewings.calendarFor(h.pool, actor, range)).map((r) => r.kind)).toEqual(["showing"]);
  expect(await h.query("SELECT 1 FROM lead_events WHERE kind = 'follow_up_cancelled'")).toHaveLength(1);
  const undone = await Leads.undo(h.pool, actor, cancelled.eventId, { now: NOW });
  expect(undone.ok).toBe(true);
  expect(new Date(undone.lead.next_follow_up_at).getTime()).toBe(callAt.getTime());
});

test("editing a request keeps its alerts state and the filters the short form does not show", async () => {
  const actor = await row("broker");
  const first = SearchLink.filtersFromForm({ place: "التجمع", type: "apartment", price_max: "5000000", bedrooms_min: "3" });
  const saved = await LeadRequests.saveRequest(h.pool, actor, "L-0001", first, { alerts: false });
  const old = (await LeadRequests.listRequests(h.pool, actor, saved.lead))[0];
  const criteria = { ...LeadRequests.editableCriteria(old.filters, "ar"), budget: "6000000" };
  const r = await LeadRequests.editRequest(h.pool, actor, "L-0001", old.id, (f) => LeadRequests.editFromCriteria(f, criteria, "buyer"));
  expect(r.ok).toBe(true);
  expect(r.request.alerts_enabled).toBe(false);
  expect(r.request.filters).toMatchObject({ price_max: 6000000, bedrooms_min: 3 });
  expect(r.request.filters.places).toEqual(old.filters.places);
  expect(await h.query("SELECT 1 FROM saved_searches WHERE lead_id IS NOT NULL")).toHaveLength(1);

  const web = await signIn(h, "broker");
  const page = (await web.agent.get("/app/leads/L-0001")).text;
  expect(page).toContain(`name="request" value="${old.id}"`);
  const posted = await web.agent.post("/app/leads/L-0001/requests/edit").set("X-CSRF-Token", web.csrf).type("form").send({ request: old.id, place: "التجمع", type: "villa", price_max: "7000000", bedrooms_min: "3", listing_type: "sale" });
  expect(posted.status).toBe(303);
  const rows = await h.query("SELECT filters FROM saved_searches WHERE lead_id IS NOT NULL");
  expect(rows).toHaveLength(1);
  expect(rows[0].filters).toMatchObject({ price_max: 7000000, property_types: expect.arrayContaining(["villa"]) });

});

test("a team-lead request falls to the managers when the asker has no team lead any more", async () => {
  const sent = await Leads.flagForManager(h.pool, await row("broker"), "L-0001", "Help", { to: "team_lead" });
  expect(sent.ok).toBe(true);
  const note = await h.query("SELECT kind FROM notifications WHERE broker_id = $1 AND dedupe_key LIKE 'flag:%'", [h.BROKERS.colleague.id]);
  expect((note.rows || note).map((n) => n.kind)).toEqual(["manager_alert"]);
  const Digest = require("../../services/dailyDigest");
  const agency = (await row("manager")).agency_id;
  expect((await Digest.digestData(h.pool, agency, new Date())).flagged).toBe(0);
  expect((await Digest.digestData(h.pool, agency, new Date(), h.BROKERS.colleague.id)).flagged).toBe(1);
  await h.query("UPDATE brokers SET role = 'broker' WHERE id = $1", [h.BROKERS.colleague.id]);
  const manager = await row("manager");
  expect(await Leads.flagCount(h.pool, manager)).toBe(1);
  expect((await Digest.digestData(h.pool, agency, new Date())).flagged).toBe(1);
  const lead = await Leads.getLead(h.pool, manager, "L-0001");
  expect((await Leads.openRequestsOn(h.pool, manager, lead.id)).length).toBe(1);
  expect((await Leads.handleFlag(h.pool, manager, "L-0001", "Done")).closed).toBe(1);
});

test("the app's short edit keeps rent, and the currency of the money filters that stay", () => {
  const old = SearchLink.sanitizeFilters({ listing_type: "rent", currency: "USD", price_min: 1000, price_max: 2000, property_types: ["apartment"] });
  const form = LeadRequests.editableCriteria(old, "en");
  const out = LeadRequests.editFromCriteria(old, { ...form, budget: "", currency: "EGP", lang: "en" }, "buyer").filters;
  expect(out).toMatchObject({ listing_type: "rent", currency: "USD", price_min: 1000 });
  expect(out.price_max).toBeFalsy();
});
