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
    expect(out).toContain('aria-label="Plans: Solo 2, Team 1, No plan 1"');
  });

  test("aiCost: agencies with no cost are left out; the system row is labelled; biggest first", () => {
    const out = OwnerCharts.aiCost([
      { name: "Nile", usd: 0.5, calls: 3 },
      { name: "Zero", usd: 0 },
      { id: null, system: true, usd: 2 }
    ], "en").text;
    expect(out).toContain('data-chart="ai-cost"');
    expect(out.indexOf("No agency (system / owner)")).toBeLessThan(out.indexOf("Nile"));
    expect(out).not.toContain("Zero");
    expect(out).toContain("$2.00");
  });

  test("aiCost and planMix with one row draw no chart", () => {
    expect(OwnerCharts.aiCost([{ name: "Nile", usd: 0.5 }], "en")).toBe("");
    expect(OwnerCharts.planMix([solo], "en")).toBe("");
  });

  test("deliveryFailures plots oldest first from the newest-first rows", () => {
    const out = OwnerCharts.deliveryFailures([{ day: "2026-12-10", failed: 5 }, { day: "2026-12-09", failed: 1 }], "en").text;
    expect(out).toContain('aria-label="Failed sends per day: 12-09 1, 12-10 5"');
  });

  test("weekly makes four column charts from the weekly rows and skips a single week", () => {
    const four = OwnerCharts.weekly(weeks, "en").text;
    for (const k of ["week-brokers", "week-leads", "week-deals", "week-errors"]) expect(four).toContain(`data-chart="${k}"`);
    expect(OwnerCharts.weekly([weeks[0]], "en")).toBe("");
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

  test("Overview, Money and Health show charts; the weekly, AI and delivery tables stay in details", async () => {
    await h.query(
      `INSERT INTO operation_logs (agency_id, broker_id, operation_type, status, model_used, estimated_cost_usd, created_at)
       VALUES ($1, $2, 'listing_extraction', 'success', 'gemini-3.5-flash-lite', 0.0022, NOW()), ($3, $4, 'audio_transcription', 'success', 'gemini-3.6-flash', 0.004, NOW())`,
      [h.AGENCY_A, h.BROKERS.broker.id, h.AGENCY_B, h.BROKERS.rival.id]
    );
    await h.query(
      `INSERT INTO notifications (agency_id, broker_id, kind, title, body, channel, status, dedupe_key, attempts, created_at)
       VALUES ($1, $2, 'match', 't', 'b', 'inbox', 'failed', 'p15-a', 1, now() - interval '1 day'), ($1, $2, 'match', 't', 'b', 'inbox', 'failed', 'p15-b', 1, now())`,
      [h.AGENCY_A, h.BROKERS.broker.id]
    );
    const crm = await signIn(h, "admin");
    const page = await crm.agent.get("/app/owner?lang=en");
    expect(page.status).toBe(200);
    const text = page.text;
    for (const k of ["week-brokers", "week-leads", "week-deals", "week-errors"]) expect(text).toContain(`data-chart="${k}"`);
    expect(text).toContain('data-chart="ai-cost"');
    expect(text).toContain('data-chart="delivery-failed"');
    expect(text).toContain('<details><summary>Table</summary>');
    expect(text).toMatch(/<tr data-week="\d{4}-\d{2}-\d{2}">/);
    expect(text).toMatch(/<tr data-delivery-day="\d{4}-\d{2}-\d{2}">/);
    expect(text).not.toMatch(/\sstyle="/);
  });
});
