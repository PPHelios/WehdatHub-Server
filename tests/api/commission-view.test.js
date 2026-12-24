// tests/api/commission-view.test.js — The five commission numbers, the deals behind them, and what a solo or no-rate account sees.
"use strict";

jest.mock("../../lib/whatsapp", () => require("../harness/fake-whatsapp"));
jest.mock("../../lib/telegram", () => require("../harness/fake-telegram"));
jest.mock("../../lib/ai", () => require("../harness/fake-ai"));
jest.mock("../../lib/supabase", () => require("../harness/fake-supabase"));

const { createHarness, closeHarness } = require("../harness/app");
const Deals = require("../../services/deals");
const Leads = require("../../services/leads");
const Money = require("../../services/dealMoney");
const View = require("../../services/commissionView");
const Dash = require("../../services/dashboards");
const Digest = require("../../services/dailyDigest");

jest.setTimeout(90000);

const NOW = new Date("2026-12-24T10:00:00Z");
// Payments saved without a date get the real day, so the period has to reach the present.
const PERIOD = { from: "2026-11-30T22:00:00Z", to: new Date(Date.now() + 60000).toISOString(), now: NOW };
let h;
let n = 0;
let owner;
beforeEach(async () => {
  h = await createHarness();
  await h.seedBroker("owner");
  owner = await row("owner");
});
afterAll(() => closeHarness());

const row = async (who) => (await h.query("SELECT * FROM brokers WHERE id = $1", [h.BROKERS[who].id]))[0];
const egp = (n2) => ({ EGP: String(n2 * 100) });

/** A signed resale deal: 60,000 from the buyer and 40,000 from the seller, closed by `who`. */
async function resale(who = "broker", input = {}) {
  n += 1;
  const lead = (await Leads.captureLead(h.pool, owner, { phones: `0109666${1000 + n}`, name: `Client ${n}` })).lead;
  const r = await Deals.createDeal(h.pool, owner, { leadKey: lead.ref, price: 4000000, closingBrokerId: h.BROKERS[who].id, status: "signed",
    sides: { buyer: { mode: "amount", amount: 60000 }, seller: { mode: "amount", amount: 40000 } }, ...input }, { now: new Date("2026-10-05T10:00:00Z") });
  expect(r.ok).toBe(true);
  return r.deal;
}
const sideOf = async (dealId, payer) => (await h.query("SELECT id FROM deal_money_balances WHERE deal_id = $1 AND payer = $2", [dealId, payer]))[0].id;

test("an older deal, a part payment and a late side add up in every number and its deals", async () => {
  await h.query("UPDATE brokers SET commission_rate_pct = 50 WHERE id = $1", [h.BROKERS.broker.id]);
  const deal = await resale();
  await Money.command(h.pool, owner, deal.id, { action: "set_due_date", dueOn: "2026-12-10" }, NOW);
  const dates = await h.query("SELECT due_on::text FROM deal_money_balances WHERE deal_id = $1", [deal.id]);
  expect(dates.map((d) => d.due_on)).toEqual(["2026-12-10", "2026-12-10"]); // one date covers both sides
  const paid = await Money.command(h.pool, owner, deal.id, { action: "collect", balanceId: await sideOf(deal.id, "buyer"), amount: "60000", onDate: "2026-12-12", idem: "view-buyer-1" }, NOW);
  expect(paid.ok).toBe(true);

  const late = await View.view(h.pool, owner, { ...PERIOD, view: "late" });
  expect(late.summary).toEqual({ owed: egp(40000), late: egp(40000), collected: egp(60000), payout: egp(30000), office: egp(30000) });
  expect(late.counts).toEqual({ owed: 1, late: 1, noDate: 0 });
  expect(late.noRate).toEqual([]);
  expect(late.deals).toHaveLength(1);
  expect(late.deals[0]).toMatchObject({ ref: deal.ref, total: egp(40000), daysLate: 14, canReceive: true, parties: [{ payer: "buyer", outstanding_minor: "0" }, { payer: "seller", outstanding_minor: "4000000" }] });
  // Every view shows both sides; only its own amount is the total.
  const collected = await View.view(h.pool, owner, { ...PERIOD, view: "collected" });
  expect(collected.deals[0]).toMatchObject({ total: egp(60000), parties: [{ payer: "buyer" }, { payer: "seller" }] });
  const payout = await View.view(h.pool, owner, { ...PERIOD, view: "payout" });
  expect(payout.deals[0].payees).toMatchObject([{ type: "broker", name: "Broker One", minor: "3000000" }]);

  const dash = await View.dashboard(h.pool, owner, PERIOD);
  expect(dash.late).toMatchObject([{ ref: deal.ref, daysLate: 14 }]);
  expect(dash.lateByBroker.get(h.BROKERS.broker.id)).toBe(40000);
  expect(dash.months).toHaveLength(12);
  expect(dash.months.at(-1)).toMatchObject({ month: "2026-12", collected: 60000, owed: 0 });
  expect(dash.months.find((m) => m.month === "2026-10")).toMatchObject({ collected: 0, owed: 40000 });
});

test("a broker with no rate is named; an owner's own share stays with the office", async () => {
  const theirs = await resale();
  const mine = await resale("owner");
  for (const [deal, idem] of [[theirs, "norate-1"], [mine, "norate-2"]]) {
    expect((await Money.command(h.pool, owner, deal.id, { action: "receive_all", idem: `${idem}-all` }, NOW)).ok).toBe(true);
  }
  const out = await View.view(h.pool, owner, { ...PERIOD, view: "payout" });
  expect(out.noRate).toEqual([{ brokerId: h.BROKERS.broker.id, name: "Broker One" }]);
  expect(out.summary).toMatchObject({ collected: egp(200000), payout: egp(100000), office: egp(100000), owed: {} });
  expect(out.deals.map((d) => d.ref)).toEqual([theirs.ref]);
});

test("another office's share is owed to it, and only the agency owner sees what the office keeps", async () => {
  await h.query("UPDATE agencies SET default_broker_rate_pct = 0 WHERE id = $1", [h.AGENCY_A]);
  const deal = await resale("broker", { external: { amount: 30000, name: "Office B" } });
  expect((await Money.command(h.pool, owner, deal.id, { action: "receive_all", idem: "external-all" }, NOW)).ok).toBe(true);
  const out = await View.view(h.pool, owner, { ...PERIOD, view: "payout" });
  expect(out.summary).toMatchObject({ payout: egp(30000), office: egp(70000) });
  expect(out.deals[0].payees.every((p) => p.type === "external" && p.name === "Office B")).toBe(true);
  const manager = await View.view(h.pool, await row("admin"), { ...PERIOD, view: "office" });
  expect(manager.view).toBe("owed");
  expect(manager.summary.office).toBeNull();
});

test("a developer commission counts as owed and late, and a broker may not open the numbers", async () => {
  const deal = await resale("broker", { sides: undefined, mode: "amount", amount: 100000 });
  await h.query("DELETE FROM deal_money_allocations");
  await h.query("DELETE FROM deal_money_balances");
  await h.query("INSERT INTO commissions (agency_id, deal_id, expected_amount, paid_amount, payments, status, due_on) VALUES ($1, $2, 100000, 25000, $3::jsonb, 'partly_paid', '2026-12-20')",
    [h.AGENCY_A, deal.id, JSON.stringify([{ amount: 25000, on: "2026-12-05" }])]);
  const out = await View.view(h.pool, owner, { ...PERIOD, view: "late" });
  expect(out.summary).toMatchObject({ owed: egp(75000), late: egp(75000), collected: egp(25000) });
  expect(out.deals[0]).toMatchObject({ daysLate: 4, canReceive: false, parties: [{ payer: "developer" }] });
  expect(await View.view(h.pool, await row("broker"), PERIOD)).toEqual({ error: "forbidden" });
});

test("late commission reaches the dashboard, its attention list and the owner's morning brief, with the name, the amount and the days", async () => {
  const deal = await resale("broker", { external: { amount: 20000, name: "Office B" } });
  await Money.command(h.pool, owner, deal.id, { action: "set_due_date", dueOn: "2026-12-10" }, NOW);
  const dash = await Dash.agencyDashboard(h.pool, owner, { webTrends: true, days: 90, now: NOW });
  expect(dash.deals.expected).toBe(100000); // still owed, however old the deal is
  expect(dash.commission).toMatchObject({ estimates: { owed: 100000, late: 100000, collected: 0 }, counts: { late: 1 }, teams: [], ads: { spend: 0 } });
  expect(dash.board.find((b) => b.id === h.BROKERS.broker.id).late).toBe(100000);
  const attention = await require("../../services/smartAttention").build(h.pool, owner, { dashboard: dash, now: NOW, lang: "en" });
  expect(attention.items[0]).toMatchObject({ id: "late_commission", title: "1 deal with late commission · 100,000 EGP", detail: `\u2068${deal.client_name}\u2069 100,000 EGP, 14 days late.` });

  // Day 14 is between the weekly reminders: the brief says nothing about it. Day 15 names it again.
  expect(await Digest.lateCommission(h.pool, owner, NOW)).toEqual([]);
  const morning = new Date("2026-12-25T07:30:00Z");
  expect(await Digest.lateCommission(h.pool, owner, morning)).toMatchObject([{ ref: deal.ref, daysLate: 15 }]);
  expect(Digest.briefMessage(owner, { viewings: [], calls: [], overdue: [], matches: [], hot: [], uncontacted: 0, lateCommission: await Digest.lateCommission(h.pool, owner, morning), moneyFollowUps: [Deals.refLabel(deal.ref)] }).body)
    .not.toContain("Commission collection follow-up");
  expect((await Digest.sendBriefs(h.pool, { now: morning, agencyId: h.AGENCY_A, gapMs: 0 })).errors).toBe(0);
  const sent = await h.query("SELECT body FROM notifications WHERE broker_id = $1 AND kind = 'daily_brief'", [owner.id]);
  expect(sent[0].body).toContain("100,000 EGP");
  const other = await h.query("SELECT body FROM notifications WHERE broker_id = $1 AND kind = 'daily_brief'", [h.BROKERS.colleague.id]);
  expect(other.filter((x) => /100,000/.test(x.body))).toEqual([]);
});

test("a cancelled developer commission is not owed or late; money already in still counts", async () => {
  const deal = await resale("broker", { sides: undefined, mode: "amount", amount: 100000 });
  const [c] = await h.query("INSERT INTO commissions (agency_id, deal_id, expected_amount, paid_amount, payments, status, due_on) VALUES ($1, $2, 100000, 25000, $3::jsonb, 'cancelled', '2026-12-01') RETURNING id",
    [h.AGENCY_A, deal.id, JSON.stringify([{ amount: 25000, on: "2026-12-05" }])]);
  await h.query("DELETE FROM deal_money_allocations");
  await h.query("DELETE FROM deal_money_balances");
  await h.query("INSERT INTO deal_money_balances (agency_id, deal_id, commission_id, payer, currency, agreed_minor, external_minor, idem_key) VALUES ($1, $2, $3, 'developer', 'EGP', 10000000, 0, 'dev-linked')",
    [h.AGENCY_A, deal.id, c.id]);
  const out = await View.view(h.pool, owner, { ...PERIOD, view: "collected" });
  expect(out.summary).toMatchObject({ owed: {}, late: {}, collected: egp(25000) });
  expect(out.deals[0]).toMatchObject({ daysLate: 0, canReceive: false, parties: [{ outstanding_minor: "0", agreed_minor: "2500000" }] });
});

test("a developer commission kept only in the tracker never waits for a payout, and shares still come off what the office keeps", async () => {
  await h.query("UPDATE brokers SET commission_rate_pct = 50 WHERE id = $1", [h.BROKERS.broker.id]);
  const deal = await resale("broker", { sides: undefined, mode: "amount", amount: 100000 });
  await h.query("DELETE FROM deal_money_allocations");
  await h.query("DELETE FROM deal_money_balances");
  await h.query("INSERT INTO commissions (agency_id, deal_id, expected_amount, paid_amount, payments, status) VALUES ($1, $2, 100000, 100000, $3::jsonb, 'paid')",
    [h.AGENCY_A, deal.id, JSON.stringify([{ amount: 100000, on: "2026-12-05" }])]);
  const out = await View.view(h.pool, owner, { ...PERIOD, view: "payout" });
  expect(out.summary).toMatchObject({ payout: {}, office: egp(50000) });
  expect(out.deals).toEqual([]);
});

test("money a broker holds is told apart, and receiving all of it marks it handed over", async () => {
  const deal = await resale();
  const buyer = await sideOf(deal.id, "buyer");
  await h.query("INSERT INTO deal_money_entries (agency_id, balance_id, kind, amount_minor, on_date, created_by, idem_key) VALUES ($1, $2, 'collection', 6000000, '2026-12-20', $3, 'held-buyer-1')",
    [h.AGENCY_A, buyer, h.BROKERS.broker.id]);
  const out = await View.view(h.pool, owner, PERIOD);
  expect(out.summary.owed).toEqual(egp(100000));
  expect(out.deals[0].parties).toMatchObject([{ payer: "buyer", outstanding_minor: "6000000", with_brokers_minor: "6000000" }, { payer: "seller", with_brokers_minor: "0" }]);
  expect((await Money.command(h.pool, owner, deal.id, { action: "receive_all", idem: "held-all-1" }, NOW)).ok).toBe(true);
  expect((await View.view(h.pool, owner, { ...PERIOD, view: "collected" })).summary).toMatchObject({ owed: {}, collected: egp(100000) });
});

test("two teams are compared side by side, with late collections and the lead's own work", async () => {
  await h.query("UPDATE brokers SET role = 'team_lead' WHERE id = ANY($1::uuid[])", [[h.BROKERS.colleague.id, h.BROKERS.admin.id]]);
  await h.query("UPDATE brokers SET team_lead_id = $1 WHERE id = $2", [h.BROKERS.colleague.id, h.BROKERS.broker.id]);
  const deal = await resale();
  await Money.command(h.pool, owner, deal.id, { action: "set_due_date", dueOn: "2026-12-10" }, NOW);
  await Money.command(h.pool, owner, deal.id, { action: "receive_all", idem: "teams-all-1" }, NOW);
  const late = await resale();
  await Money.command(h.pool, owner, late.id, { action: "set_due_date", dueOn: "2026-12-10" }, NOW);
  // Deals are stamped with the database's real time, so read the dashboard just after the present.
  const { commission } = await Dash.agencyDashboard(h.pool, owner, { webTrends: true, days: 30, now: new Date(Date.now() + 60000) });
  expect(commission.teams).toMatchObject([
    { id: h.BROKERS.colleague.id, members: 2, deals: 1, commission: 100000, late: 100000 },
    { id: h.BROKERS.admin.id, members: 1, deals: 0, commission: 0, late: 0 }
  ]);
});
