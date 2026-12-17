// tests/api/dealCounted.test.js — ONE rule for "a deal counts" (lib/dealCounted.js): primary = signed; resale and rent =
// fully collected (status paid). Pending, finance drafts and cancelled never count. The dashboard, the deals list, the
// assistant and the monthly target must show the same number for the same period.
"use strict";

jest.mock("../../lib/whatsapp", () => require("../harness/fake-whatsapp"));
jest.mock("../../lib/telegram", () => require("../harness/fake-telegram"));
jest.mock("../../lib/ai", () => require("../harness/fake-ai"));
jest.mock("../../lib/supabase", () => require("../harness/fake-supabase"));

const request = require("supertest");
const { createHarness, closeHarness } = require("../harness/app");
const WebAuth = require("../../lib/webAuth");
const AI = require("../../lib/ai");
const AssistantQuery = require("../../services/assistantQuery");
const Dash = require("../../services/dashboards");
const Deals = require("../../services/deals");
const DealMoney = require("../../services/dealMoney");
const Leads = require("../../services/leads");
const Targets = require("../../services/targets");
const { cairoDay } = require("../../domain/leadStages");

jest.setTimeout(90000);

let h;
let n;
beforeEach(async () => {
  h = await createHarness();
  AI.reset();
  n = 0;
});
afterAll(() => closeHarness());

const row = async (who) => (await h.query("SELECT * FROM brokers WHERE id = $1", [h.BROKERS[who].id]))[0];
const dealRow = async (id) => (await h.query("SELECT * FROM deals WHERE id = $1", [id]))[0];

// One deal on a fresh unit of the given market/type, closed by `closer` (optionally 40% to the colleague).
async function mk({ market = "resale", type = "sale", status = "pending", closer = "broker", split = false } = {}) {
  n += 1;
  const admin = await row("admin");
  const closerRow = await row(closer);
  const code = `DC-${n}`;
  await h.insertListing({ code, market, listing_type: type, price_value: 5000000 });
  const lead = (await Leads.captureLead(h.pool, closerRow, { phones: `0109888${String(1000 + n)}`, name: `Client ${n}` })).lead;
  const r = await Deals.createDeal(h.pool, admin, {
    leadKey: lead.ref, unitCode: code, mode: "amount", amount: 100000, closingBrokerId: closerRow.id, status,
    ...(split ? { splits: [{ brokerId: h.BROKERS.colleague.id, pct: 40 }] } : {})
  });
  expect(r.ok).toBe(true);
  return r.deal;
}
const move = async (deal, status) => {
  const r = await Deals.updateDeal(h.pool, await row("admin"), deal.ref, { status, confirmReopen: true });
  expect(r.ok).toBe(true);
  return dealRow(deal.id);
};

// Count in the agency dashboard's headline for today.
async function dashboardCount() {
  const d = await Dash.agencyDashboard(h.pool, await row("admin"), { days: 7, now: new Date(Date.now() + 60_000) });
  return d.deals.n;
}

test("primary: pending 0, signed 1 (on signed_at), signed then cancelled 0", async () => {
  const deal = await mk({ market: "primary" });
  expect(await dashboardCount()).toBe(0);
  const signed = await move(deal, "signed");
  expect(signed.signed_at).not.toBeNull();
  expect(signed.collected_at).toBeNull();
  expect(await dashboardCount()).toBe(1);
  // Signed deal sits in the period of its signing, not of its recording.
  await h.query("UPDATE deals SET signed_at = now() - interval '90 days' WHERE id = $1", [deal.id]);
  expect(await dashboardCount()).toBe(0);
  await h.query("UPDATE deals SET signed_at = now() WHERE id = $1", [deal.id]);
  const cancelled = await move(deal, "cancelled");
  expect(cancelled.signed_at).toBeNull();
  expect(await dashboardCount()).toBe(0);
});

test("resale: signed 0, paid 1 (on collected_at); rent paid 1; going back clears the dates", async () => {
  const resale = await mk({ market: "resale" });
  const rent = await mk({ market: "resale", type: "rent" });
  expect(await dashboardCount()).toBe(0);
  const signed = await move(resale, "signed");
  expect(signed.signed_at).not.toBeNull();
  expect(await dashboardCount()).toBe(0); // signed, money not fully in
  const paid = await move(resale, "paid");
  expect(paid.collected_at).not.toBeNull();
  expect(await dashboardCount()).toBe(1);
  await h.query("UPDATE deals SET collected_at = now() - interval '90 days' WHERE id = $1", [resale.id]);
  expect(await dashboardCount()).toBe(0);
  await h.query("UPDATE deals SET collected_at = now() WHERE id = $1", [resale.id]);
  await move(rent, "paid");
  expect(await dashboardCount()).toBe(2);
  // Collected follows the money: it cannot be picked back to Signed; voiding the receipt takes it back.
  const refused = await Deals.updateDeal(h.pool, await row("admin"), rent.ref, { status: "signed", confirmReopen: true });
  expect(refused.error).toBe("status_from_money");
  const [entry] = await h.query(
    "SELECT e.id FROM deal_money_entries e JOIN deal_money_balances b ON b.id = e.balance_id WHERE b.deal_id = $1 AND e.kind = 'collection'", [rent.id]);
  const voided = await DealMoney.command(h.pool, await row("admin"), rent.id, { action: "void_entry", entryId: entry.id, reason: "typed by mistake", idem: "dc-void" });
  expect(voided.ok).toBe(true);
  const back = await dealRow(rent.id);
  expect(back.status).toBe("signed");
  expect(back.collected_at).toBeNull();
  expect(await dashboardCount()).toBe(1);
});

test("a split deal counts once, for the closing broker; the commission is split by share", async () => {
  await mk({ market: "resale", status: "paid", closer: "broker", split: true });
  const rows = await Dash.brokerActivity(h.pool, h.AGENCY_A, { since: new Date(Date.now() - 86400000), until: new Date(Date.now() + 60_000) });
  const by = (who) => rows.find((r) => r.id === h.BROKERS[who].id);
  expect(by("broker").deals).toBe(1);
  expect(by("colleague").deals).toBe(0);
  expect(by("broker").commission).toBe(60000);
  expect(by("colleague").commission).toBe(40000);
});

test("dashboard tile == GET /deals?closedOnly list == assistant answer == target progress", async () => {
  const admin = await row("admin");
  await mk({ market: "primary", status: "signed", split: true });
  await mk({ market: "resale", status: "paid", closer: "colleague" });
  await mk({ market: "resale", type: "rent", status: "paid" });
  // Noise: none of these count.
  await mk({ market: "primary", status: "pending" });
  await mk({ market: "resale", status: "signed" });
  await mk({ market: "resale", status: "pending" });
  const gone = await mk({ market: "primary", status: "signed" });
  await move(gone, "cancelled");

  const tile = await dashboardCount();
  expect(tile).toBe(3);

  const code = await WebAuth.issueLoginCode(h.pool, { id: admin.id, agency_id: admin.agency_id });
  const login = await request(h.app.app).post("/api/v1/auth/code/verify").send({ phone: h.BROKERS.admin.phone, code });
  const from = cairoDay(new Date(Date.now() - 86400000));
  const to = cairoDay(new Date(Date.now() + 86400000));
  const list = await request(h.app.app).get(`/api/v1/deals?closedOnly=1&from=${from}&to=${to}`).set("Authorization", `Bearer ${login.body.token}`);
  expect(list.status).toBe(200);
  expect(list.body.items).toHaveLength(tile);
  expect(list.body.dealSummary.deals).toBe(tile);
  expect(list.body.items.every((d) => d.counted_at)).toBe(true);

  const answer = await AssistantQuery.query(h.pool, { AI, actor: admin, text: "who closed the most deals?", mode: "auto", lang: "en" });
  const board = answer.cards.find((c) => c.kind === "bar_breakdown");
  expect(board.rows.reduce((sum, r) => sum + r.count, 0)).toBe(tile);

  for (const who of ["broker", "colleague"]) await Targets.setTarget(h.pool, admin, h.BROKERS[who].id, { deals: "5" });
  const progress = await Targets.progress(h.pool, h.AGENCY_A);
  expect([...progress.values()].reduce((sum, p) => sum + p.deals, 0)).toBe(tile);
});
