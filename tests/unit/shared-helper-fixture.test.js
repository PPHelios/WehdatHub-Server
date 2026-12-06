// tests/unit/shared-helper-fixture.test.js — Verifies the frozen 2026-12-05 12:00 Africa/Cairo fixture & manifest invariants.
"use strict";

jest.mock("../../lib/whatsapp", () => require("../harness/fake-whatsapp"));
jest.mock("../../lib/telegram", () => require("../harness/fake-telegram"));
jest.mock("../../lib/ai", () => require("../harness/fake-ai"));
jest.mock("../../lib/supabase", () => require("../harness/fake-supabase"));

const { createHarness, closeHarness } = require("../harness/app");
const { seedSharedHelperFixture, CLOCK } = require("../fixtures/sharedHelperFixture");
const manifest = require("../fixtures/sharedHelperManifest.json");
const Leads = require("../../services/leads");
const Stages = require("../../domain/leadStages");
const AssistantQuery = require("../../services/assistantQuery");

jest.setTimeout(90000);

let h;
beforeEach(async () => {
  h = await createHarness();
});
afterAll(() => closeHarness());

test("frozen fixture matches manifest counts, Cairo boundaries, role visibility, and pagination", async () => {
  const fx = await seedSharedHelperFixture(h.pool);
  const ownerRow = (await h.pool.query("SELECT * FROM brokers WHERE id = $1", [fx.ids.ACTORS.owner])).rows[0];
  const dinaRow = (await h.pool.query("SELECT * FROM brokers WHERE id = $1", [fx.ids.ACTORS.dina])).rows[0];
  const monaRow = (await h.pool.query("SELECT * FROM brokers WHERE id = $1", [fx.ids.ACTORS.mona])).rows[0];

  const refOf = (r) => `L-${String(r.ref).padStart(4, "0")}`;

  // Owner overall status = 11 (Agency B L-0901 excluded)
  const allOwner = await Leads.listLeads(h.pool, ownerRow, { limit: 50 }, { now: CLOCK });
  expect(allOwner.total).toBe(manifest.scenarios.owner_overall_status.total);
  expect(allOwner.rows.map(refOf)).not.toContain("L-0901");

  // Mona overall status = 5
  const allMona = await Leads.listLeads(h.pool, monaRow, { limit: 50 }, { now: CLOCK });
  expect(allMona.rows.map(refOf).sort()).toEqual(manifest.scenarios.mona_overall_status.leads);

  // Dina team overall status = 8
  const allDina = await Leads.listLeads(h.pool, dinaRow, { limit: 50 }, { now: CLOCK });
  expect(allDina.rows.map(refOf).sort()).toEqual(manifest.scenarios.dina_team_overall_status.leads);

  // Cairo midnight cutoff: arrivals today = 4 (L-0101 at 00:00 included, L-0102 at 23:59 yesterday excluded)
  const todayStart = new Date(Stages.cairoDayAt(CLOCK, 0, 0));
  const todayArrivals = await Leads.listLeads(h.pool, ownerRow, { created: { since: todayStart, until: CLOCK }, limit: 50 }, { now: CLOCK });
  expect(todayArrivals.rows.map(refOf).sort()).toEqual(manifest.scenarios.owner_arrivals.today);

  // Pagination check (pageSize = 2)
  const page1 = await Leads.listLeads(h.pool, ownerRow, { created: { since: todayStart, until: CLOCK }, limit: 2, offset: 0 }, { now: CLOCK });
  const page2 = await Leads.listLeads(h.pool, ownerRow, { created: { since: todayStart, until: CLOCK }, limit: 2, offset: 2 }, { now: CLOCK });
  expect(page1.rows).toHaveLength(2);
  expect(page2.rows).toHaveLength(2);
  expect([...page1.rows, ...page2.rows].map(refOf).sort()).toEqual(manifest.scenarios.owner_arrivals.today);

  const ask = (text) => AssistantQuery.query(h.pool, { actor: ownerRow, text, now: CLOCK, freeAi: true });
  const funnel = await ask("عندنا كام ليد في الفانل؟");
  const stages = funnel.cards[0].rows;
  expect(stages.reduce((total, stage) => total + stage.count, 0)).toBe(8);
  const stageMembers = await Promise.all(stages.map(async ({ count, link }) => {
    const list = await Leads.listLeads(h.pool, ownerRow, { stage: link.params.tab }, { now: CLOCK });
    expect(list.total).toBe(count);
    return list.rows.map(refOf);
  }));
  expect(stageMembers.flat().sort()).toEqual(["L-0101", "L-0102", "L-0103", "L-0105", "L-0106", "L-0108", "L-0109", "L-0110"]);
  const arrivals = await ask("جالنا كام ليد النهارده؟");
  const { from, to } = arrivals.links[0].params.period;
  const linked = await Leads.listLeads(h.pool, ownerRow, { created: { since: new Date(from), until: new Date(to) } }, { now: CLOCK });
  expect(arrivals.headline).toMatch(/4$/);
  expect(linked.rows.map(refOf).sort()).toEqual(manifest.scenarios.owner_arrivals.today);
});
