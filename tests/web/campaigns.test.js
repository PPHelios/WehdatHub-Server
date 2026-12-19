// tests/web/campaigns.test.js — the campaigns pages: add, list with filters and charts, edit, delete, lead form picker, permissions
"use strict";

jest.mock("../../lib/whatsapp", () => require("../harness/fake-whatsapp"));
jest.mock("../../lib/ai", () => require("../harness/fake-ai"));
jest.mock("../../lib/supabase", () => require("../harness/fake-supabase"));

const { createHarness, closeHarness } = require("../harness/app");
const { signIn } = require("../harness/web");
const Leads = require("../../services/leads");
const Campaigns = require("../../services/campaigns");
const Stages = require("../../domain/leadStages");

jest.setTimeout(60000);

let h;
beforeEach(async () => {
  h = await createHarness();
});
afterAll(closeHarness);

const row = async (who) => (await h.query("SELECT * FROM brokers WHERE id = $1", [h.BROKERS[who].id]))[0];
const daysAgo = (n) => new Date(Date.now() - n * 86400000).toISOString().slice(0, 10);
const today = () => Stages.cairoDay(new Date());
const form = (o = {}) => ({ name: "Zayed launch", platform: "Facebook", start_date: daysAgo(9), end_date: today(), cost: "10,000", note: "", ...o });

test("a manager adds a campaign, sees it with numbers and charts, edits and deletes it", async () => {
  const { agent, csrf } = await signIn(h, "admin");
  const add = await agent.post("/app/campaigns").set("X-CSRF-Token", csrf).type("form").send(form());
  expect(add.status).toBe(303);
  const id = add.headers.location.match(/campaigns\/([0-9a-f-]{36})/)[1];
  const broker = await row("broker");
  for (const [i, p] of ["01011111111", "01011111112", "01011111113"].entries()) await Leads.captureLead(h.pool, broker, { phones: p, source: i < 2 ? "Facebook" : "Google" }, { quiet: true });
  const admin = await row("admin");
  await Campaigns.create(h.pool, admin, { name: "Google test", platform: "Google", startDate: daysAgo(9), endDate: today(), cost: "5000" });

  const page = await agent.get("/app/campaigns");
  expect(page.status).toBe(200);
  expect(page.text).toContain('class="report-workspace"');
  expect(page.text).toMatch(new RegExp(`data-campaign="${id}"`));
  expect(page.text).toContain("data-kpis");
  expect(page.text).toMatch(/data-chart="platform-spend"/);
  expect(page.text).toMatch(/data-chart="campaign-time"/);
  expect(page.text).not.toMatch(/0101111/);
  // filters: only Google
  const g = await agent.get("/app/campaigns").query({ platform: "Google", from: daysAgo(9), to: today() });
  expect(g.text).toMatch(/Google test/);
  expect(g.text).toContain('id="chart-platform"');
  expect(g.text).not.toMatch(new RegExp(`data-campaign="${id}"`));

  const detail = await agent.get(`/app/campaigns/${id}`);
  expect(detail.status).toBe(200);
  expect(detail.text).toMatch(/data-lead="L-/);
  const edit = await agent.post(`/app/campaigns/${id}`).set("X-CSRF-Token", csrf).type("form").send(form({ name: "Zayed v2", cost: "20000" }));
  expect(edit.status).toBe(303);
  expect((await h.query("SELECT name, cost_egp FROM campaigns WHERE id = $1", [id]))[0]).toMatchObject({ name: "Zayed v2" });
  expect((await agent.post(`/app/campaigns/${id}`).set("X-CSRF-Token", csrf).type("form").send(form({ cost: "abc" }))).status).toBe(400);
  const del = await agent.post(`/app/campaigns/${id}/delete`).set("X-CSRF-Token", csrf).type("form").send({});
  expect(del.status).toBe(303);
  expect(await h.query("SELECT 1 FROM campaigns WHERE id = $1", [id])).toHaveLength(0);
});

test("bad input re-shows the form with a message; brokers get 403", async () => {
  const { agent, csrf } = await signIn(h, "admin");
  const bad = await agent.post("/app/campaigns").set("X-CSRF-Token", csrf).type("form").send(form({ platform: "Myspace" }));
  expect(bad.status).toBe(400);
  expect(bad.text).toMatch(/data-campaign-form/);
  const b = await signIn(h, "broker");
  expect((await b.agent.get("/app/campaigns")).status).toBe(403);
  expect((await b.agent.post("/app/campaigns").set("X-CSRF-Token", b.csrf).type("form").send(form())).status).toBe(403);
});

test("the lead form offers running campaigns and saves the pick; no cost is shown to brokers", async () => {
  const admin = await row("admin");
  const c = (await Campaigns.create(h.pool, admin, { name: "Spring push", platform: "Instagram", startDate: daysAgo(3), endDate: today(), cost: "7777" })).campaign;
  const { agent, csrf } = await signIn(h, "broker");
  const page = await agent.get("/app/leads/new");
  expect(page.text).toMatch(/name="campaign_id"/);
  expect(page.text).toContain("Spring push");
  expect(page.text).not.toContain("7777");
  const res = await agent.post("/app/leads/new").set("X-CSRF-Token", csrf).type("form").send({ phone1: "01011111111", source: "Instagram", kind: "buyer", lawful_basis: "client_request", campaign_id: c.id });
  expect([200, 302, 303]).toContain(res.status);
  expect((await h.query("SELECT campaign_id FROM leads"))[0].campaign_id).toBe(c.id);
});
