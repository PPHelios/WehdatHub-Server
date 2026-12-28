// tests/web/owner-charts.test.js — P15 owner charts: the SVG helpers in web/views/charts.js (columns, segbar, hbars), the
// owner's builders in web/views/ownerCharts.js, and the owner page: charts sit beside the old tables, the tables stay in
// <details>, and no element carries a style attribute (CSP).
"use strict";

jest.mock("../../lib/whatsapp", () => require("../harness/fake-whatsapp"));
jest.mock("../../lib/ai", () => require("../harness/fake-ai"));
jest.mock("../../lib/supabase", () => require("../harness/fake-supabase"));

const { createHarness, closeHarness } = require("../harness/app");
const { signIn } = require("../harness/web");
const { resetConfig } = require("../../config");
const Charts = require("../../web/views/charts");
const OwnerCharts = require("../../web/views/ownerCharts");

jest.setTimeout(90000);

const weeks = [
  { week: "2026-11-09", brokers: 1, leads: 2, deals: 0, errors: 0 },
  { week: "2026-11-16", brokers: 3, leads: 0, deals: 1, errors: 4 }
];

describe("charts.js helpers", () => {
  test("each helper returns nothing below two points, so only the table shows", () => {
    expect(Charts.columns([weeks[0]], "brokers", { xKey: "week" })).toBe("");
    expect(Charts.segbar([{ label: "Solo", value: 3, cls: "s1" }, { label: "Team", value: 0, cls: "s2" }])).toBe("");
    expect(Charts.hbars([{ label: "A", value: 1 }])).toBe("");
  });

  test("columns: one bar per row with data-i, the value list in the role=img label, and the values in a details table", () => {
    const out = Charts.columns(weeks, "brokers", { xKey: "week", title: "Active brokers", name: "week-brokers", heads: ["Week", "Active brokers"], lang: "en" }).text;
    expect(out).toContain('<figure class="ui-chart wide" data-chart="week-brokers">');
    expect(out).toContain('role="img" aria-label="Active brokers: 11-09 1, 11-16 3"');
    expect(out.match(/class="bar( last)?" data-i="\d"/g)).toEqual(['class="bar" data-i="0"', 'class="bar last" data-i="1"']);
    expect(out).toContain("<details data-chart-values><summary>Values</summary>");
    expect(out).toContain('<th scope="row" dir="auto">11-16</th><td dir="ltr">3</td>');
    expect(out).not.toMatch(/\sstyle=/);
  });

  test("columns: a zero value draws no bar but keeps its number", () => {
    const out = Charts.columns(weeks, "deals", { xKey: "week", title: "Deals", lang: "ar" }).text;
    expect(out).toContain('height="0"');
    expect(out).toContain("الأرقام");
  });

  test("segbar: zero parts are dropped and the legend gives the share of each part", () => {
    const out = Charts.segbar([
      { label: "Solo", value: 3, cls: "s1" },
      { label: "Office", value: 0, cls: "s2" },
      { label: "Agency", value: 1, cls: "s3" }
    ], { title: "Plans", name: "plan-mix", lang: "en" }).text;
    expect(out).toContain('data-chart="plan-mix"');
    expect(out).toContain('aria-label="Plans: Solo 3, Agency 1"');
    expect(out).not.toContain("Office");
    expect(out).toContain('<rect class="hbar s1" data-i="0"');
    expect(out).toContain('<li><i class="s1"></i><span>Solo</span><b>3</b><span class="pct">75%</span></li>');
  });

  test("hbars: at most max rows, scaled to the top row, text shown as given", () => {
    const rows = Array.from({ length: 10 }, (_, i) => ({ label: `A${i}`, value: 10 - i, text: `$${10 - i}` }));
    const out = Charts.hbars(rows, { title: "AI cost", name: "ai-cost", max: 8, lang: "en" }).text;
    expect(out.match(/<li class="ui-prog">/g)).toHaveLength(8);
    expect(out).toContain('<progress max="10" value="10"');
    expect(out).toContain('role="img" aria-label="AI cost: A0 $10, A1 $9');
    expect(out).toContain("<b dir=\"ltr\">$3</b>");
    expect(out).not.toContain("A8");
  });
});

const Plans = require("../../domain/plans");
const solo = { effective: { plan: Plans.planById("solo") } }; // the plan in force now (list() adds it), not the stored column

describe("ownerCharts builders", () => {
  test("planMix counts every agency by plan name, the biggest first", () => {
    const out = OwnerCharts.planMix([solo, solo, { effective: { plan: Plans.planById("team") } }, {}], "en").text;
    expect(out).toContain('data-chart="plan-mix"');
    expect(out).toContain('aria-label="Plans: Freelancer 2, Team 1, No plan 1"');
  });

  test("planMix with one row draws no chart, and a test agency is not in it", () => {
    expect(OwnerCharts.planMix([solo], "en")).toBe("");
    expect(String(OwnerCharts.planMix([solo, solo, { ...solo, effective: { plan: Plans.planById("team") } }, { ...solo, is_test: true }], "en"))).toContain('aria-label="Plans: Freelancer 2, Team 1"');
  });

  test("deliveryFailures plots oldest first from the newest-first rows", () => {
    const out = OwnerCharts.deliveryFailures([{ day: "2026-12-10", failed: 5 }, { day: "2026-12-09", failed: 1 }], "en").text;
    expect(out).toContain('aria-label="Failed sends per day: 12-09 1, 12-10 5"');
  });

  test("pair draws one column chart per series and none from a single row", () => {
    const rows = [{ week: "a", people: 1, agencies: 1 }, { week: "b", people: 3, agencies: 2 }];
    const out = String(OwnerCharts.pair(rows, [["people", "People"], ["agencies", "Agencies"]], { xKey: "week", head: "Week", lang: "en" }));
    for (const k of ["owner-people", "owner-agencies"]) expect(out).toContain(`data-chart="${k}"`);
    expect(OwnerCharts.pair(rows.slice(0, 1), [["people", "People"]], { xKey: "week", head: "Week", lang: "en" })).toBe("");
  });
});

describe("owner page", () => {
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
  afterAll(async () => {
    await closeHarness();
  });

  test("Today and Quality show charts, their values and delivery tables stay in details, with no inline style", async () => {
    await h.query(
      `INSERT INTO notifications (agency_id, broker_id, kind, title, body, channel, status, dedupe_key, attempts, created_at)
       VALUES ($1, $2, 'match', 't', 'b', 'inbox', 'failed', 'p15-a', 1, now() - interval '1 day'), ($1, $2, 'match', 't', 'b', 'inbox', 'failed', 'p15-b', 1, now())`,
      [h.AGENCY_A, h.BROKERS.broker.id]
    );
    await h.query("UPDATE agencies SET is_test = false");
    await h.query("INSERT INTO payments (agency_id, kind, plan, months, amount_egp, reference, status, confirmed_at) VALUES ($1, 'plan', 'solo', 1, 199, 'P15', 'confirmed', now()), ($1, 'plan', 'solo', 1, 199, 'P16', 'confirmed', now() - interval '40 days')", [h.AGENCY_A]);
    const crm = await signIn(h, "admin");
    const today = (await crm.agent.get("/app/owner?lang=en")).text;
    expect(today).toContain('data-chart="owner-collected"');
    expect(today).toContain("data-chart-values");
    const quality = (await crm.agent.get("/app/owner?tab=quality&lang=en")).text;
    expect(quality).toContain('data-chart="delivery-failed"');
    expect(quality).toContain("<details><summary>Table</summary>");
    expect(quality).toMatch(/<tr data-delivery-day="\d{4}-\d{2}-\d{2}">/);
    for (const text of [today, quality]) expect(text).not.toMatch(/\sstyle="/);
  });
});
