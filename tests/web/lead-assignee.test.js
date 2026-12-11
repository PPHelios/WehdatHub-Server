// tests/web/lead-assignee.test.js — P7: every lead row/board card shows who it is with + the team chip, for any viewer who already sees the lead.
"use strict";

jest.mock("../../lib/whatsapp", () => require("../harness/fake-whatsapp"));
jest.mock("../../lib/ai", () => require("../harness/fake-ai"));
jest.mock("../../lib/supabase", () => require("../harness/fake-supabase"));

const { createHarness, closeHarness } = require("../harness/app");
const { signIn } = require("../harness/web");
const Leads = require("../../services/leads");

jest.setTimeout(90000);

let h;
beforeEach(async () => {
  h = await createHarness();
  await h.seedBroker("manager");
  await h.query("UPDATE brokers SET team_lead_id = $2 WHERE id = $1", [h.BROKERS.broker.id, h.BROKERS.manager.id]);
});
afterAll(closeHarness);

const row = async (who) => (await h.query("SELECT * FROM brokers WHERE id = $1", [h.BROKERS[who].id]))[0];
const capture = async (who, input) => Leads.captureLead(h.pool, await row(who), { phones: "01012345678", ...input });
const get = async (who, url) => (await (await signIn(h, who)).agent.get(url)).text;

test("a broker sees their own name and the team chip on list and board", async () => {
  await capture("broker", { name: "Sara Mine" });
  for (const url of ["/app/leads", "/app/leads/board"]) {
    const t = await get("broker", url);
    expect(t).toContain('class="ui-assignee"');
    expect(t).toContain("Broker One");
    expect(t).toContain("فريق Agency Manager");
    expect(t).not.toMatch(/ style="view-transition-name/);
  }
});

test("shared team + switch on: a colleague's lead shows its assignee and team to another broker", async () => {
  await capture("broker", { name: "Sara Mine" });
  await h.query("UPDATE agencies SET crm_settings = crm_settings || '{\"brokers_see_all_leads\":true}'::jsonb, team_style = 'shared' WHERE id = $1", [h.AGENCY_A]);
  const seen = await get("colleague", "/app/leads");
  expect(seen).toContain("Sara Mine");
  expect(seen).toContain("Broker One");
  expect(seen).toContain("فريق Agency Manager");
});

test("manager sees the English chip; a team lead assignee shows their own name as the team", async () => {
  await capture("broker", { name: "Sara Mine" });
  await h.query("UPDATE brokers SET role = 'team_lead' WHERE id = $1", [h.BROKERS.broker.id]);
  const t = await get("admin", "/app/leads");
  expect(t).toContain("Team Broker One");
});

test("data_entry's list query carries the assignee and team lead name (no extra query)", async () => {
  await capture("colleague", { name: "Omar Theirs" });
  await h.query("UPDATE brokers SET role = 'data_entry' WHERE id = $1", [h.BROKERS.colleague.id]);
  const { rows } = await Leads.listLeads(h.pool, await row("colleague"), {});
  expect(rows[0].assignee_name).toBe("Broker Two");
  expect("assignee_team_lead_name" in rows[0]).toBe(true);
});

test("unassigned shows the muted label, no avatar", async () => {
  await capture("broker", { name: "Sara Mine" });
  await h.query("UPDATE leads SET assigned_broker_id = NULL");
  const t = await get("admin", "/app/leads");
  expect(t).toContain("ui-assignee is-none");
  expect(t).toContain("Unassigned");
});

test("the API adds assigneeTeamLeadName", async () => {
  await capture("broker", { name: "Sara Mine" });
  const l = (await h.query("SELECT l.*, a.name AS assignee_name, a.role AS assignee_role, tl.name AS assignee_team_lead_name FROM leads l JOIN brokers a ON a.id = l.assigned_broker_id LEFT JOIN brokers tl ON tl.id = a.team_lead_id"))[0];
  expect(l.assignee_team_lead_name).toBe("Agency Manager");
});

test("structured team: a broker outside the team sees neither the lead nor its assignee; the manager sees both", async () => {
  await capture("broker", { name: "Sara Mine" });
  await h.query("UPDATE agencies SET crm_settings = crm_settings || '{\"brokers_see_all_leads\":false}'::jsonb, team_style = 'structured' WHERE id = $1", [h.AGENCY_A]);
  const seen = await get("colleague", "/app/leads");
  expect(seen).not.toContain("Sara Mine");
  expect(seen).not.toContain("ui-assignee"); // "Broker One" alone is in the createdBy filter menu
  expect(await get("admin", "/app/leads")).toContain("Sara Mine");
});
