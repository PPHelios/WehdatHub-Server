// tests/web/owner-overview.test.js — The platform owner's Overview rows (P20 + P22): markup for small and big samples, one Search
// review link on Overview and none extra on Leads & market, no style= attributes, and the owner page carries the rows.
"use strict";

jest.mock("../../lib/whatsapp", () => require("../harness/fake-whatsapp"));
jest.mock("../../lib/ai", () => require("../harness/fake-ai"));
jest.mock("../../lib/supabase", () => require("../harness/fake-supabase"));

const { createHarness, closeHarness } = require("../harness/app");
const { signIn } = require("../harness/web");
const { resetConfig } = require("../../config");
const View = require("../../web/views/ownerOverview");
const { MIN } = require("../../services/ownerOverview");

jest.setTimeout(90000);

const ov = (over = {}) => ({
  funnel: { verified: 2, min: MIN.cohort, enough: false, steps: [{ key: "unit", part: 1, whole: 2, enough: false, pct: null }, { key: "lead", part: 0, whole: 2, enough: false, pct: null }, { key: "deal", part: 0, whole: 2, enough: false, pct: null }] },
  dormant: { count: 1, agencies: [{ id: "a1", name: "Nile Homes" }], fresh: 2 },
  value: { enough: true, paying: 1, totalEgp: 539, byPlan: [{ id: "team", name: ["فريق", "Team"], count: 1, egp: 539 }] },
  errors: { fingerprints: 2, newFingerprints: 1, recurringFingerprints: 1, newEvents: 3, events: 13 },
  jobs: { total: 4, count: 0, jobs: [] },
  search: { open: { words: 2, reports: 1, audit: 0 }, zero: { part: 1, whole: 4, enough: false, pct: null }, searches: 4, lastChecked: null, topWords: [{ word: "كمباوند", n: 7 }] },
  ...over
});

describe("owner overview rows (markup)", () => {
  test("Overview shows every row; Leads & market shows adoption and search; neither adds a Search review link", () => {
    const overview = String(View.rows("en", ov(), "overview"));
    const market = String(View.rows("en", ov(), "market"));
    expect(overview).toContain('data-owner-overview="overview"');
    for (const id of ["owner-adoption", "owner-dormant", "owner-value", "owner-errors", "owner-jobs", "owner-search"]) expect(overview).toContain(`id="${id}"`);
    expect(overview).not.toContain('href="/app/owner/searches"');
    expect(market).toContain('data-owner-overview="market"');
    expect(market).toContain('id="owner-adoption"');
    expect(market).toContain('id="owner-search"');
    expect(market).not.toContain('href="/app/owner/searches"');
  });

  test("small samples show counts and 'Not enough data yet', never a %", () => {
    const out = String(View.rows("en", ov(), "overview"));
    expect(out).toContain("Not enough data yet");
    expect(out).not.toMatch(/\d+%/);
    expect(out).toContain("1 / 4");
  });

  test("a big enough sample shows the % of each step", () => {
    const big = ov({ funnel: { verified: 20, min: MIN.cohort, enough: true, steps: [{ key: "unit", part: 5, whole: 20, enough: true, pct: 25 }, { key: "lead", part: 2, whole: 20, enough: true, pct: 10 }, { key: "deal", part: 0, whole: 20, enough: true, pct: 0 }] } });
    const adoption = String(View.rows("en", big, "market")).split('id="owner-search"')[0];
    expect(adoption).toContain("25%");
    expect(adoption).not.toContain("Not enough data yet");
  });

  test("Arabic copy and no inline style attributes", () => {
    const out = String(View.rows("ar", ov(), "overview"));
    expect(out).toContain("التفعيل");
    expect(out).toContain("مش كفاية البيانات لسه");
    expect(out).not.toMatch(/\sstyle=/);
  });

  test("no money is shown as a percentage, and the value is labelled as an estimate", () => {
    const out = String(View.rows("en", ov(), "overview"));
    expect(out).toContain("539 EGP");
    expect(out).toContain("An estimate, not revenue");
  });
});

describe("owner page carries the overview rows", () => {
  let h;
  beforeEach(async () => {
    h = await createHarness();
    process.env.OWNER_BROKER_IDS = h.BROKERS.admin.id;
    resetConfig();
  });
  afterEach(() => {
    delete process.env.OWNER_BROKER_IDS;
    resetConfig();
  });
  afterAll(closeHarness);

  test("the platform owner's Overview and Leads & market render the rows; other brokers get nothing", async () => {
    const { agent } = await signIn(h, "admin");
    const page = await agent.get("/app/owner?lang=en");
    expect(page.status).toBe(200);
    expect(page.text).toContain('data-owner-overview="overview"');
    expect(page.text).toContain('data-owner-overview="market"');
    expect(page.text).toContain("Not enough data yet");
    const b = await signIn(h, "broker");
    expect((await b.agent.get("/app/owner?lang=en")).status).toBe(404);
  });
});
