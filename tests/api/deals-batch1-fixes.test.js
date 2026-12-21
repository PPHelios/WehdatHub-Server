// tests/api/deals-batch1-fixes.test.js — Regressions for deals & commissions: partial collections cash/outstanding
// (EGP + foreign currency), all-time outstanding across periods, team lead read-only drill-down (detail + money),
// positive & negative status-control permissions, and delegated recordMoney grant/revocation.
"use strict";

jest.mock("../../lib/whatsapp", () => require("../harness/fake-whatsapp"));
jest.mock("../../lib/telegram", () => require("../harness/fake-telegram"));
jest.mock("../../lib/ai", () => require("../harness/fake-ai"));
jest.mock("../../lib/supabase", () => require("../harness/fake-supabase"));

const request = require("supertest");
const { createHarness, closeHarness } = require("../harness/app");
const WebAuth = require("../../lib/webAuth");
const Deals = require("../../services/deals");
const Leads = require("../../services/leads");
const Money = require("../../services/dealMoney");
const P = require("../../domain/commissionPeriod");

jest.setTimeout(90000);

let h;
let n = 0;
beforeEach(async () => {
  h = await createHarness();
});
afterAll(() => closeHarness());

const row = async (who) => (await h.query("SELECT * FROM brokers WHERE id = $1", [h.BROKERS[who].id]))[0];
async function login(who) {
  await h.seedBroker(who);
  const b = h.BROKERS[who];
  const code = await WebAuth.issueLoginCode(h.pool, { id: b.id, agency_id: b.agency_id });
  const res = await request(h.app.app).post("/api/v1/auth/code/verify").send({ phone: b.phone, code });
  return { Authorization: `Bearer ${res.body.token}` };
}

async function createResaleDeal(actor, { amount = 100000, status = "signed", splits = [], signedAt = null } = {}) {
  n += 1;
  const lead = (await Leads.captureLead(h.pool, actor, { phones: `0109555${1000 + n}`, name: `Client ${n}` })).lead;
  const res = await Deals.createDeal(h.pool, actor, {
    leadKey: lead.ref, price: 4000000, mode: "amount", amount,
    market: "resale", status, closingBrokerId: actor.id, splits
  });
  expect(res.ok).toBe(true);
  if (signedAt) {
    await h.query("UPDATE deals SET signed_at = $2, closed_at = $2 WHERE id = $1", [res.deal.id, signedAt]);
  }
  return res.deal;
}

describe("Batch 1 deals & commissions fixes", () => {
  test("partial collection reports real confirmed cash and remaining balance", async () => {
    const admin = await row("admin");
    const deal = await createResaleDeal(admin, { amount: 100000, status: "signed" });
    const bal = await Money.listBalances(h.pool, admin, deal.id);
    expect(bal.ok).toBe(true);
    const collect = await Money.command(h.pool, admin, deal.id, {
      action: "collect", balanceId: bal.balances[0].id, amount: "40000", idem: "partial-40k"
    });
    expect(collect.ok).toBe(true);

    const range = P.periodRange("month");
    const out = await Deals.resaleCommissions(h.pool, admin, { from: range.from, to: range.to });
    expect(out.totals.collected).toBe(40000);
    expect(out.totals.expected).toBe(60000);
    expect(out.totals.outstandingAll).toBe(60000);
  });

  test("foreign currency collection converts via FX rates instead of treating 1 USD as 1 EGP", async () => {
    const admin = await row("admin");
    await h.query("UPDATE agencies SET crm_settings = crm_settings || '{\"fx\":{\"USD\":\"50\"}}'::jsonb WHERE id = $1", [h.AGENCY_A]);
    const deal = await createResaleDeal(admin, { amount: 100000, status: "signed" });
    const added = await Money.command(h.pool, admin, deal.id, {
      action: "add_balance", payer: "other", currency: "USD", amount: "2000", idem: "idem-usd-bal-001"
    });
    expect(added.ok).toBe(true);
    const bal = await Money.listBalances(h.pool, admin, deal.id);
    const usdBal = bal.balances.find((b) => b.currency === "USD");
    const collect = await Money.command(h.pool, admin, deal.id, {
      action: "collect", balanceId: usdBal.id, amount: "500", idem: "idem-usd-500-001"
    });
    expect(collect.ok).toBe(true);

    const range = P.periodRange("month");
    const out = await Deals.resaleCommissions(h.pool, admin, { from: range.from, to: range.to });
    expect(out.totals.collectedByCurrency).toEqual({ USD: "50000" });
    expect(out.totals.outstandingAllByCurrency).toEqual({ USD: "150000" });
    expect(out.totals.collected).toBe(25000);
    expect(out.totals.outstandingAll).toBe(75000);
  });

  test("prior-period unpaid signed deal stays in outstandingAll for current month", async () => {
    const admin = await row("admin");
    const lastMonth = new Date(Date.now() - 40 * 86400 * 1000).toISOString();
    await createResaleDeal(admin, { amount: 75000, status: "signed", signedAt: lastMonth });

    const range = P.periodRange("month");
    const out = await Deals.resaleCommissions(h.pool, admin, { from: range.from, to: range.to });
    expect(out.totals.expected).toBe(0);
    expect(out.totals.outstandingAll).toBe(75000);
  });

  test("team lead gets read-only restricted summary on both deal detail and money endpoints", async () => {
    await h.seedBroker("broker");
    const podBroker = await row("broker");
    const leadId = (await h.query(
      "INSERT INTO brokers (agency_id, name, phone_number, role, is_active) VALUES ($1, 'Lead', '201099988877', 'team_lead', true) RETURNING id",
      [h.AGENCY_A]
    ))[0].id;
    await h.query("UPDATE brokers SET team_lead_id = $2 WHERE id = $1", [podBroker.id, leadId]);
    const deal = await createResaleDeal(podBroker, { amount: 50000, status: "signed" });
    const code = await WebAuth.issueLoginCode(h.pool, { id: leadId, agency_id: h.AGENCY_A });
    const loginRes = await request(h.app.app).post("/api/v1/auth/code/verify").send({ phone: "201099988877", code });
    const headers = { Authorization: `Bearer ${loginRes.body.token}` };
    const ref = Deals.refLabel(deal.ref);

    const detail = await request(h.app.app).get(`/api/v1/deals/${ref}`).set(headers);
    expect(detail.status).toBe(200);
    expect(detail.body.readOnly).toBe(true);
    expect(detail.body.editable).toBe(false);
    expect(detail.body.deal.teamSummary).toBe(true);
    expect(detail.body.deal.client_name).toBeUndefined();
    expect(detail.body.deal.commission_total).toBeUndefined();

    const money = await request(h.app.app).get(`/api/v1/deals/${ref}/money`).set(headers);
    expect(money.status).toBe(200);
    expect(money.body.balances).toEqual([]);
    expect(money.body.teamSummary.teamSummary).toBe(true);

    // Owner-private lead deal must return 404 on both detail and money endpoints.
    const privDeal = await createResaleDeal(podBroker, { amount: 60000, status: "signed" });
    await h.query("UPDATE leads SET is_private = true WHERE id = $1", [privDeal.lead_id]);
    const privRef = Deals.refLabel(privDeal.ref);
    expect((await request(h.app.app).get(`/api/v1/deals/${privRef}`).set(headers)).status).toBe(404);
    expect((await request(h.app.app).get(`/api/v1/deals/${privRef}/money`).set(headers)).status).toBe(404);
  });

  test("status controls: manager and closing broker keep allowed statuses; participant gets []", async () => {
    const admin = await row("admin");
    await h.seedBroker("broker");
    const participant = await row("broker");
    await createResaleDeal(admin, {
      amount: 100000, status: "signed",
      splits: [{ brokerId: participant.id, pct: 30 }]
    });
    const adminRes = await request(h.app.app).get("/api/v1/deals").set(await login("admin"));
    expect(adminRes.status).toBe(200);
    expect(adminRes.body.items[0].allowed).toEqual(expect.arrayContaining(["pending", "signed", "cancelled"]));

    const closerDeal = await createResaleDeal(participant, { amount: 80000, status: "pending" });
    const brokerRes = await request(h.app.app).get("/api/v1/deals").set(await login("broker"));
    expect(brokerRes.status).toBe(200);
    const ownItem = brokerRes.body.items.find((d) => d.ref === closerDeal.ref);
    const splitItem = brokerRes.body.items.find((d) => d.ref !== closerDeal.ref);
    expect(ownItem.allowed).toEqual(expect.arrayContaining(["pending", "signed", "cancelled"]));
    expect(splitItem.allowed).toEqual([]);
  });

  test("delegated recordMoney permission reflects grant and revocation on /api/v1/me", async () => {
    await h.seedBroker("admin");
    await h.seedBroker("broker");
    await h.query("UPDATE brokers SET role = 'owner' WHERE id = $1", [h.BROKERS.admin.id]);
    const owner = await row("admin");
    const broker = await row("broker");
    const headers = await login("broker");

    const before = await request(h.app.app).get("/api/v1/me").set(headers);
    expect(before.body.rights.recordMoney).toBe(false);

    const grant = await Money.setMoneyPermission(h.pool, owner, broker.id, true);
    if (grant.ok) {
      const during = await request(h.app.app).get("/api/v1/me").set(headers);
      expect(during.body.rights.recordMoney).toBe(true);
      expect((await Money.setMoneyPermission(h.pool, owner, broker.id, false)).ok).toBe(true);
      const after = await request(h.app.app).get("/api/v1/me").set(headers);
      expect(after.body.rights.recordMoney).toBe(false);
    } else {
      expect(grant.error).toBe("plan_feature");
    }
  });
});
