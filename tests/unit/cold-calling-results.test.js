// tests/unit/cold-calling-results.test.js — Phase 3: run Results (coverage, reach, outcomes, callers, late),
// equivalent-period comparison, outcome drill-down and the Home cards.
"use strict";

jest.mock("../../lib/whatsapp", () => require("../harness/fake-whatsapp"));
jest.mock("../../lib/ai", () => require("../harness/fake-ai"));
jest.mock("../../lib/supabase", () => require("../harness/fake-supabase"));

const { createHarness, closeHarness } = require("../harness/app");
const ColdCalls = require("../../services/coldCalls");
const Runs = require("../../services/coldCallRuns");
const Results = require("../../services/coldCallResults");

jest.setTimeout(60000);

let h;
let manager;
let broker;

beforeEach(async () => {
  h = await createHarness();
  manager = await h.seedBroker("manager");
  broker = (await h.query("SELECT * FROM brokers WHERE id = $1", [h.BROKERS.broker.id]))[0];
});
afterAll(closeHarness);

async function sheetWith(n, title = "Results") {
  const rows = Array.from({ length: n }, (_, i) => ({ rowNumber: i + 1, cells: { name: `P${i}`, phone: `0107080${String(9000 + i)}` } }));
  const plan = await ColdCalls.planSheet(h.pool, manager, { rows }, { title, defaultAssigneeId: broker.id, skipExistingLeads: false });
  const { sheet } = await ColdCalls.createSheet(h.pool, manager, plan);
  return { sheet, rows: (await ColdCalls.getSheet(h.pool, broker, sheet.id)).rows };
}
const mark = async (row, status, extra = {}) => (await ColdCalls.updateRowStatus(h.pool, broker, row.id, { status, version: (await ColdCalls.getRow(h.pool, broker, row.id)).version, ...extra })).row;

test("results count coverage against the run's cohort, reach with declines as answered, callers, and late outcomes", async () => {
  const { sheet, rows } = await sheetWith(4);
  const { run } = await Runs.startRun(h.pool, manager, sheet.id, "Spring");
  expect(run.eligible_rows).toBe(4);
  await mark(rows[0], "no_answer");
  await mark(rows[0], "not_interested");
  await mark(rows[1], "wrong_number");
  await mark(rows[2], "call_back", { callbackAt: new Date(Date.now() + 3600000).toISOString() });

  const live = await Results.results(h.pool, manager, sheet.id, { runId: run.id });
  expect(live).toMatchObject({ eligible: 4, attempts: 4, attempted: 3, reached: 2, reachRate: 66.7, coverage: 75, activeCallbacks: 1 });
  expect(live.outcomes).toMatchObject({ no_answer: 1, not_interested: 1, wrong_number: 1, call_back: 1 });
  expect(live.callers[0]).toMatchObject({ id: broker.id, attempts: 4, reached: 2 });
  expect(live.trend).toHaveLength(1);
  expect(JSON.stringify(live)).not.toContain("1070809000");

  await Runs.closeRun(h.pool, manager, sheet.id, run.id);
  await mark(rows[2], "not_interested"); // the callback, logged after close, credits the closed run
  const closed = await Results.results(h.pool, manager, sheet.id, { runId: run.id });
  expect(closed.atClose).toMatchObject({ attempts: 4, attempted: 3, reached: 2 });
  expect(closed.late).toMatchObject({ attempts: 1, reached: 1 });
  expect(closed.attempts).toBe(5);

  expect((await Results.results(h.pool, broker, sheet.id)).error).toBe("forbidden");
  const none = await Results.results(h.pool, manager, (await sheetWith(1, "Empty")).sheet.id);
  expect(none).toMatchObject({ attempts: 0, reachRate: null });
});

test("comparison uses equal periods, the drill-down lists who logged each outcome, and Home shows due calls and campaign cards", async () => {
  const { sheet, rows } = await sheetWith(3, "Compare");
  const { run: first } = await Runs.startRun(h.pool, manager, sheet.id, "Round");
  await mark(rows[0], "not_interested");
  await Runs.closeRun(h.pool, manager, sheet.id, first.id);
  const { run: second } = await Runs.startRun(h.pool, manager, sheet.id, "Round");
  await mark(rows[1], "no_answer");

  const cmp = await Results.compareRuns(h.pool, manager, sheet.id);
  expect(cmp.days).toBeGreaterThanOrEqual(1);
  expect(cmp.runs.map((r) => r.id)).toEqual([second.id, first.id]);
  expect(cmp.runs.find((r) => r.id === first.id)).toMatchObject({ attempted: 1, reached: 1 });

  const drill = await Results.outcomeRows(h.pool, manager, sheet.id, { kind: "not_interested" });
  expect(drill.rows).toHaveLength(1);
  expect(drill.rows[0]).toMatchObject({ row_id: rows[0].id, logged_by: broker.name });
  expect(drill.callers).toEqual([{ name: broker.name, count: 1 }]);
  expect((await Results.outcomeRows(h.pool, manager, sheet.id, { kind: "nope" })).error).toBe("status");

  const due = await Results.dueCallsFor(h.pool, broker);
  expect(due).toMatchObject({ due: 1, sheetId: sheet.id }); // rows[2] unworked; rows[1] retries tomorrow
  const cards = await Results.campaignCards(h.pool, manager);
  expect(cards).toHaveLength(1);
  expect(cards[0]).toMatchObject({ runId: second.id, campaign: "Round", attempted: 1, eligible: 3, stalled: false });
  expect(await Results.campaignCards(h.pool, broker)).toBeNull();
});

test("Ask answers campaign progress, compares runs, asks which campaign when unclear, and leaves ad questions alone", async () => {
  const AssistantQuery = require("../../services/assistantQuery");
  const AI = require("../../lib/ai");
  const ask = (actor, text) => AssistantQuery.query(h.pool, { AI, actor, text });
  const { sheet, rows } = await sheetWith(2, "Mivida Oct");
  const { run } = await Runs.startRun(h.pool, manager, sheet.id, "Autumn push");
  await mark(rows[0], "not_interested");

  const progress = await ask(manager, "how is the Autumn push campaign going?");
  expect(progress).toMatchObject({ intent: "crm_cold_calls", headline: "Autumn push · Mivida Oct" });
  expect(JSON.stringify(progress.cards)).toContain("1 / 2");
  expect(progress.links[0].url).toBe(`/app/cold-calls/${sheet.id}/results?run=${run.id}`);
  expect(JSON.stringify(progress)).not.toContain("1070809000");

  expect((await ask(manager, "الحملة وصلت لفين؟")).intent).toBe("crm_cold_calls"); // the only open run
  expect((await ask(manager, "compare campaigns for Mivida Oct")).windowLabel).toMatch(/(First|أول) \d+/);

  const other = await sheetWith(1, "Zayed Nov");
  await Runs.startRun(h.pool, manager, other.sheet.id, "Zayed calls");
  const which = await ask(manager, "how are the campaigns doing?");
  expect(which.intent).toBe("disambiguate");
  expect(which.links).toHaveLength(2);

  expect((await ask(broker, "campaign progress")).intent).toBe("clarify");
  expect((await ask(manager, "how is my facebook ads campaign")).intent).not.toBe("crm_cold_calls");
});

test("results follow leads from a run to viewings and signed deals, counting each deal once", async () => {
  const { sheet, rows } = await sheetWith(2, "Downstream");
  const { run } = await Runs.startRun(h.pool, manager, sheet.id, "Deals run");
  const fresh = await ColdCalls.getRow(h.pool, broker, rows[0].id);
  const conv = await ColdCalls.convertRowToLead(h.pool, broker, fresh.id, { version: fresh.version });
  const leadId = conv.row.converted_lead_id;
  expect(leadId).toBeTruthy();
  const later = new Date(Date.now() + 60000).toISOString();
  for (const i of [1, 2]) {
    await h.pool.query(
      "INSERT INTO viewings (agency_id, lead_id, broker_id, starts_at, token_hash, status, created_at) VALUES ($1, $2, $3, $4, $5, 'confirmed', $4)",
      [h.AGENCY_A, leadId, broker.id, later, `tok-${i}`]
    );
  }
  const { withTransaction } = require("../../lib/db");
  // A collected (paid) deal, and one for the same lead that is not collected yet (it does not count). Each carries its broker share.
  for (const [ref, total, external, status] of [[9901, 100000, 20000, "paid"], [9902, 10, 0, "pending"]]) {
    await withTransaction(h.pool, async (tx) => {
      const { rows: [deal] } = await tx.query(
        "INSERT INTO deals (agency_id, ref, lead_id, closing_broker_id, deal_type, price, commission_mode, commission_total, external_share, status, closed_at, signed_at, collected_at) VALUES ($1, $2, $3, $4, 'sale', 5000000, 'amount', $5, $6, $7::text, $8, CASE WHEN $7::text = 'paid' THEN $8::timestamptz END, CASE WHEN $7::text = 'paid' THEN $8::timestamptz END) RETURNING id",
        [h.AGENCY_A, ref, leadId, broker.id, total, external, status, later]
      );
      await tx.query("INSERT INTO deal_splits (deal_id, agency_id, broker_id, pct, amount) VALUES ($1, $2, $3, 100, $4)", [deal.id, h.AGENCY_A, broker.id, total - external]);
    });
  }
  const out = await Results.results(h.pool, manager, sheet.id, { runId: run.id });
  expect(out.downstream).toEqual({ leads: 1, leadsWithViewing: 1, viewings: 2, deals: 1, commission: 80000 });
});
