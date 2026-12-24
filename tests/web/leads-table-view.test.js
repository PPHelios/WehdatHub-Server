// tests/web/leads-table-view.test.js — /app/leads?view=table (the table twin of the card list) and the /app/owners entity cards:
// same data, same actions, same privacy; the toggle is a link group; cards stay the default.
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
});
afterAll(closeHarness);

const row = async (who) => (await h.query("SELECT * FROM brokers WHERE id = $1", [h.BROKERS[who].id]))[0];
const capture = async (who, input) => Leads.captureLead(h.pool, await row(who), { phones: "01012345678", ...input });

describe("leads table view", () => {
  async function seed() {
    for (let i = 0; i < 22; i++) await capture("broker", { phones: `0101234${String(5000 + i)}`, name: `Client ${i}` });
    await h.query("UPDATE leads SET follow_up_status = 'open', next_follow_up_at = now() - interval '2 days', assigned_broker_id = $1 WHERE ref = 22 AND agency_id = $2", [h.BROKERS.broker.id, h.AGENCY_A]);
  }

  test("table rows carry the same hooks and actions as the cards, with a text status", async () => {
    await seed();
    const { agent } = await signIn(h, "admin");
    const t = (await agent.get("/app/leads?view=table&lang=en")).text;
    expect(t).toMatch(/<table class="ui-table" data-leads-table>/);
    expect((t.match(/<th scope="col"/g) || []).length).toBe(5);
    expect(t).toMatch(/<tr data-lead="L-0022" class="is-overdue">/);
    expect(t).toMatch(/class="ui-dot [^"]*">[^<]*New/); // dot plus its word, never colour alone
    expect(t).toContain("ui-assignee");
    expect(t).toMatch(/class="pick" form="lead-bulk" type="checkbox"/);
    expect(t).toContain("/contacted");
    expect(t).toContain("Remind");
    expect(t).toContain("/nudge");
    expect(t).toMatch(/href="tel:\+201012345\d+"/);
    expect(t).not.toContain('class="results"');
    expect(t).not.toMatch(/more-avatar|lead-avatar|ui-avatar[^"]*"[^>]*>[^<]*Client/); // no avatar for clients
  });

  test("toggle is a link group; paging and search keep view=table; cards are the default", async () => {
    await seed();
    const { agent } = await signIn(h, "admin");
    const t = (await agent.get("/app/leads?view=table&lang=en")).text;
    expect(t).toMatch(/<nav class="ui-seg" aria-label="View"><a href="\/app\/leads"><span|<nav class="ui-seg" aria-label="View"><a href="\/app\/leads">Cards<\/a><a href="\/app\/leads\?view=table" aria-current="page">Table<\/a>/);
    expect(t).toMatch(/href="\/app\/leads\?[^"]*page=1[^"]*view=table|href="\/app\/leads\?[^"]*view=table[^"]*page=1/);
    expect(t).toMatch(/name="view" value="table"/);
    expect(t).toMatch(/hx-get="\/app\/leads"[^>]*hx-include="closest form"/);
    const cards = (await agent.get("/app/leads?lang=en")).text;
    expect(cards).toContain('class="results"');
    expect(cards).not.toContain("data-leads-table");
    expect(cards).not.toMatch(/name="view" value="table"/);
    expect(cards).toMatch(/<a href="\/app\/leads\?view=table">Table<\/a>/);
    const bad = (await agent.get("/app/leads?view=%3Cx%3E&lang=en")).text;
    expect(bad).toContain('class="results"');
    expect(bad).not.toContain("<x>");
  });

  test("a broker sees only their own leads in the table, with no overdue reminder button", async () => {
    await capture("broker", { name: "Sara Mine" });
    await capture("colleague", { phones: "01112345678", name: "Omar Theirs" });
    await capture("rival", { phones: "01212345678", name: "Rival Client" });
    const { agent } = await signIn(h, "broker");
    const t = (await agent.get("/app/leads?view=table")).text;
    expect(t).toContain("Sara Mine");
    expect(t).not.toContain("Omar Theirs");
    expect(t).not.toContain("Rival Client");
    expect(t).not.toContain("/nudge");
  });
});

describe("owners entity cards", () => {
  async function seedOwners() {
    await h.seedBroker("owner");
    await h.seedBroker("manager");
    for (let i = 0; i < 55; i++) await h.query("INSERT INTO unit_owners (agency_id, name, phones) VALUES ($1, $2, ARRAY[$3])", [h.AGENCY_A, `Bulk ${i}`, `20111000${String(1000 + i)}`]);
    await h.query("INSERT INTO unit_owners (agency_id, name, phones, is_private, code) VALUES ($1, 'Public Owner', ARRAY['201011111111'], false, 'O-1')", [h.AGENCY_A]);
    await h.query("INSERT INTO unit_owners (agency_id, name, phones, is_private, flag) VALUES ($1, 'Secret Owner', ARRAY['201022222222'], true, 'Slow payer')", [h.AGENCY_A]);
  }

  test("cards show masked phones only, VIP and flag pills, create-unit links, paging, and no avatars", async () => {
    await seedOwners();
    const owner = await signIn(h, "owner");
    const t = (await owner.agent.get("/app/owners?lang=en")).text;
    expect(t).toMatch(/<ul class="ui-cards" data-owners>/);
    expect(t).toMatch(/<li class="ui-card ui-entity" data-owner="[^"]+">/);
    expect(t).toContain("Public Owner");
    expect(t).not.toContain("201011111111");
    expect(t).not.toContain("01011111111");
    expect(t).not.toContain("201022222222");
    expect(t).toMatch(/ui-pill info"><svg[\s\S]*?<\/svg>VIP/);
    expect(t).toMatch(/ui-pill warn"><svg[\s\S]*?#i-warn[\s\S]*?<\/svg> Slow payer/);
    expect(t).toMatch(/href="\/app\/units\/new\?ownerId=[^"]+"/);
    expect(t).toMatch(/href="\/app\/owners\?page=1"/);
    expect(t).not.toMatch(/avatar/);
  });

  test("VIP owners stay hidden from everyone except the agency owner", async () => {
    await seedOwners();
    for (const who of ["broker", "manager"]) {
      const s = await signIn(h, who);
      const t = (await s.agent.get("/app/owners")).text;
      expect(t).not.toContain("Secret Owner");
      expect(t).not.toContain("Slow payer");
    }
  });
});
