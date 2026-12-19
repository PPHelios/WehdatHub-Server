// tests/api/finance-fixes.test.js — Phase 6 (finance and leases): exact EGP numbers, scope and retries for the fixes in qa/findings/phase-6.md.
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
const Leases = require("../../services/leases");
const Commissions = require("../../services/commissions");
const Money = require("../../services/dealMoney");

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

// A developer project with 3% terms and a 4% tier from the 2nd unit of the year.
async function developerProject() {
  const dev = (await h.query("INSERT INTO developers (agency_id, name) VALUES ($1, 'Dev One') RETURNING id", [h.AGENCY_A]))[0];
  const project = (await h.query("INSERT INTO projects (agency_id, developer_id, name, status) VALUES ($1, $2, 'Proj', 'selling') RETURNING id", [h.AGENCY_A, dev.id]))[0];
  await h.query("INSERT INTO commission_terms (project_id, agency_id, mode, pct, tiers) VALUES ($1, $2, 'pct', 3, $3::jsonb)", [project.id, h.AGENCY_A, JSON.stringify([{ min_units: 2, pct: 4 }])]);
  return project.id;
}
async function dealOn(projectId, { status = "pending", price = 10000000, pct = 2 } = {}) {
  n += 1;
  const admin = await row("admin");
  const code = `FIN-${n}`;
  await h.insertListing({ code, market: "primary", project_id: projectId, price_value: price });
  const lead = (await Leads.captureLead(h.pool, admin, { phones: `0109777${String(1000 + n)}`, name: `Client ${n}` })).lead;
  const r = await Deals.createDeal(h.pool, admin, { leadKey: lead.ref, unitCode: code, price, mode: "pct", pct, closingBrokerId: admin.id, status });
  expect(r.ok).toBe(true);
  return r.deal;
}
const commissionOf = async (dealId) => (await h.query("SELECT * FROM commissions WHERE deal_id = $1", [dealId]))[0];

describe("F6-01 lease GET returns a plain date the form can save again", () => {
  test("GET then re-POST works", async () => {
    const broker = await login("broker");
    await h.insertListing({ code: "RENT-1", listing_type: "rent", broker_id: h.BROKERS.broker.id });
    const saved = await request(h.app.app).post("/api/v1/units/RENT-1/lease").set(broker).send({ startDate: "2026-01-01", months: 12, rent: 15000, tenantPhone: "01005556667" });
    expect(saved.status).toBe(200);
    const got = await request(h.app.app).get("/api/v1/units/RENT-1/lease").set(broker);
    expect(got.body.lease.startDate).toBe("2026-01-01");
    const again = await request(h.app.app).post("/api/v1/units/RENT-1/lease").set(broker).send({ ...got.body.lease, startDate: got.body.lease.startDate });
    expect(again.status).toBe(200);
  });
});

describe("leases: reminders, owner of the lease, prompt, dashboard", () => {
  async function leaseFor(code, start) {
    await h.insertListing({ code, listing_type: "rent", broker_id: h.BROKERS.broker.id });
    await h.query("INSERT INTO leases (agency_id, listing_id, broker_id, start_date, months, remind) SELECT agency_id, id, broker_id, $2, 12, true FROM listings WHERE code = $1 AND agency_id = $3", [code, start, h.AGENCY_A]);
  }

  test("F6-09 an owner with no manager hears about lease ends", async () => {
    await h.seedBroker("owner");
    await leaseFor("RENT-2", "2025-12-09"); // ends 2026-12-09, so 2026-09-10 is the 90-day mark
    await Leases.remindDue(h.pool, { now: new Date("2026-09-10T10:00:00Z") });
    const who = (await h.query("SELECT broker_id FROM notifications WHERE dedupe_key LIKE 'lease:%'")).map((r) => r.broker_id);
    expect(who).toEqual(expect.arrayContaining([h.BROKERS.broker.id, h.BROKERS.owner.id]));
  });

  test("F6-10 a manager editing a lease keeps the original broker", async () => {
    await leaseFor("RENT-3", "2026-02-01");
    const listing = (await h.query("SELECT * FROM listings WHERE code = 'RENT-3'"))[0];
    const manager = await row("admin");
    const out = await Leases.save(h.pool, manager, listing, { start_date: "2026-02-01", months: "12", rent: 9000, tenant_phone: "01005556667" });
    expect(out.ok).toBe(true);
    expect((await h.query("SELECT broker_id, rent FROM leases"))[0]).toMatchObject({ broker_id: h.BROKERS.broker.id, rent: 9000 });
  });

  test("F6-11 a handled or ended lease no longer blocks the add-lease prompt", async () => {
    await leaseFor("RENT-4", "2030-01-01");
    const actor = await row("broker");
    const deal = { deal_type: "rent", unit_code: "RENT-4", closing_broker_id: actor.id, closed_at: new Date(), price: 12000 };
    expect(await Leases.promptFor(h.pool, actor, deal)).toBeNull(); // running lease: no prompt
    await h.query("UPDATE leases SET done_at = now(), done_kind = 'renewed'");
    expect(await Leases.promptFor(h.pool, actor, deal)).toMatchObject({ code: "RENT-4", rent: 12000 });
    await h.query("UPDATE leases SET done_at = NULL, start_date = '2020-01-01'");
    expect(await Leases.promptFor(h.pool, actor, deal)).toMatchObject({ code: "RENT-4" });
  });

  test("F6-19 the managers' soon list leaves handled leases out", async () => {
    const start = new Date(Date.now() - 300 * 86400000).toISOString().slice(0, 10);
    await leaseFor("RENT-5", start);
    const manager = await row("admin");
    expect((await Leases.upcoming(h.pool, manager)).map((r) => r.code)).toEqual(["RENT-5"]);
    await h.query("UPDATE leases SET done_at = now(), done_kind = 'leaving'");
    expect(await Leases.upcoming(h.pool, manager)).toEqual([]);
  });
});

describe("F6-03 correcting only the commission keeps the external share", () => {
  test("API correct without `external` keeps 100,000 and re-splits exactly", async () => {
    const admin = await login("admin");
    const lead = (await Leads.captureLead(h.pool, await row("admin"), { phones: "01097771234", name: "C" })).lead;
    await h.insertListing({ code: "COR-1", price_value: 10000000 });
    const r = await Deals.createDeal(h.pool, await row("admin"), { leadKey: lead.ref, unitCode: "COR-1", price: 10000000, mode: "amount", amount: 300000, external: { amount: 100000 }, closingBrokerId: h.BROKERS.admin.id, status: "signed" });
    expect(r.ok).toBe(true);
    const ref = `D-${String(r.deal.ref).padStart(4, "0")}`;
    const res = await request(h.app.app).post(`/api/v1/deals/${ref}/correct`).set(admin).send({ commission: "400000", version: r.deal.version });
    expect(res.status).toBe(200);
    const d = (await h.query("SELECT * FROM deals WHERE id = $1", [r.deal.id]))[0];
    expect([Number(d.commission_total), Number(d.external_share)]).toEqual([400000, 100000]);
    expect((await h.query("SELECT amount FROM deal_splits WHERE deal_id = $1", [r.deal.id])).map((s) => Number(s.amount))).toEqual([300000]);
    // a blank external box (web) still clears it
    const cleared = await request(h.app.app).post(`/api/v1/deals/${ref}/correct`).set(admin).send({ commission: "400000", external: "" });
    expect(cleared.status).toBe(200);
    expect(Number((await h.query("SELECT external_share FROM deals WHERE id = $1", [r.deal.id]))[0].external_share)).toBe(0);
  });
});

describe("F6-04 / F6-05 developer commission follows the deal", () => {
  test("price correction refreshes the expected amount; no payments, exact EGP", async () => {
    const project = await developerProject();
    const deal = await dealOn(project, { status: "signed", price: 10000000 });
    expect(Number((await commissionOf(deal.id)).expected_amount)).toBe(300000);
    const r = await Deals.updateDeal(h.pool, await row("admin"), deal.id, { price: 5000000, mode: "pct", pct: 2 });
    expect(r.ok).toBe(true);
    expect(Number((await commissionOf(deal.id)).expected_amount)).toBe(150000);
  });

  test("a commission that already has a payment is left alone", async () => {
    const project = await developerProject();
    const deal = await dealOn(project, { status: "signed", price: 10000000 });
    await h.query("UPDATE commissions SET paid_amount = 1000, status = 'partly_paid' WHERE deal_id = $1", [deal.id]);
    await Deals.updateDeal(h.pool, await row("admin"), deal.id, { price: 5000000, mode: "pct", pct: 2 });
    expect(Number((await commissionOf(deal.id)).expected_amount)).toBe(300000);
  });

  test("second unit saved pending then signed gets the 4% tier (400,000)", async () => {
    const project = await developerProject();
    await dealOn(project, { status: "signed", price: 10000000 });
    const second = await dealOn(project, { status: "pending", price: 10000000 });
    await Deals.updateDeal(h.pool, await row("admin"), second.id, { status: "signed" });
    const c = await commissionOf(second.id);
    expect([Number(c.expected_amount), Number(c.rate_pct)]).toEqual([400000, 4]);
  });
});

describe("F6-06 remove an agreed amount typed by mistake", () => {
  async function signedDeal() {
    const admin = await row("admin");
    const lead = (await Leads.captureLead(h.pool, admin, { phones: "01097775555", name: "M" })).lead;
    await h.insertListing({ code: "MON-1", price_value: 10000000 });
    const r = await Deals.createDeal(h.pool, admin, { leadKey: lead.ref, unitCode: "MON-1", price: 10000000, mode: "amount", amount: 300000, closingBrokerId: admin.id, status: "signed" });
    return r.deal;
  }

  test("manager removes a balance with no entries; it is audited; price correction unlocks", async () => {
    const deal = await signedDeal();
    const admin = await row("admin");
    const added = await Money.command(h.pool, admin, deal.id, { action: "add_balance", payer: "buyer", currency: "EGP", amount: "3,00,000", idem: "idem-add-0001" });
    expect(added.error).toBe("invalid"); // bad grouping stays refused
    const ok = await Money.command(h.pool, admin, deal.id, { action: "add_balance", payer: "buyer", currency: "EGP", amount: "٣٠٠٬٠٠٠", idem: "idem-add-0002" });
    expect(ok.ok).toBe(true);
    expect(ok.balance.agreed_minor).toBe("30000000"); // 300,000 EGP in piasters, Arabic digits and thousands mark read
    expect((await Deals.updateDeal(h.pool, admin, deal.id, { price: 9000000, mode: "pct", pct: 3 })).error).toBe("money_balance_locked");
    const noReason = await Money.command(h.pool, admin, deal.id, { action: "void_balance", balanceId: ok.balance.id, reason: "" });
    expect(noReason.error).toBe("invalid");
    const broker = await row("broker");
    expect((await Money.command(h.pool, broker, deal.id, { action: "void_balance", balanceId: ok.balance.id, reason: "typo" })).error).toBe("forbidden");
    const voided = await Money.command(h.pool, admin, deal.id, { action: "void_balance", balanceId: ok.balance.id, reason: "typo" });
    expect(voided.ok).toBe(true);
    expect(await h.query("SELECT 1 FROM deal_money_balances")).toHaveLength(0);
    const audit = await h.query("SELECT action, payload FROM audit_logs WHERE action = 'deal_money_balance_void'");
    expect(audit).toHaveLength(1);
    expect(JSON.stringify(audit[0].payload)).toContain("30000000");
    expect((await Deals.updateDeal(h.pool, admin, deal.id, { price: 9000000, mode: "pct", pct: 3 })).ok).toBe(true);
  });

  test("a balance that has a collection cannot be removed; another agency cannot touch it", async () => {
    const deal = await signedDeal();
    const admin = await row("admin");
    const { balance } = await Money.command(h.pool, admin, deal.id, { action: "add_balance", payer: "buyer", currency: "EGP", amount: "300000", idem: "idem-add-0003" });
    const c = await Money.command(h.pool, admin, deal.id, { action: "collect", balanceId: balance.id, amount: "1,000", idem: "idem-col-0001" });
    expect(c.ok).toBe(true);
    expect((await Money.command(h.pool, admin, deal.id, { action: "void_balance", balanceId: balance.id, reason: "x" })).error).toBe("state");
    await h.seedBroker("rival");
    const rival = { ...h.BROKERS.rival, agency_id: h.AGENCY_B, role: "manager" };
    expect((await Money.command(h.pool, rival, deal.id, { action: "void_balance", balanceId: balance.id, reason: "x" })).error).toBe("not_found");
    // The deal's own commission balance (made when it was signed) and this one; the one with a receipt is still there.
    expect(await h.query("SELECT 1 FROM deal_money_balances WHERE id = $1", [balance.id])).toHaveLength(1);
  });

  test("F6-20 collection amounts read 1,000 and Arabic digits; a retry with the same key records once", async () => {
    const deal = await signedDeal();
    const admin = await row("admin");
    const { balance } = await Money.command(h.pool, admin, deal.id, { action: "add_balance", payer: "buyer", currency: "EGP", amount: "300000", idem: "idem-add-0004" });
    const first = await Money.command(h.pool, admin, deal.id, { action: "collect", balanceId: balance.id, amount: "١٬٠٠٠", onDate: "٢٠٢٦-٠١-٠٥", idem: "idem-col-0002" });
    expect(first.ok).toBe(true);
    const retry = await Money.command(h.pool, admin, deal.id, { action: "collect", balanceId: balance.id, amount: "1000", onDate: "2026-01-05", idem: "idem-col-0002" });
    expect(retry.ok).toBe(true);
    const entries = await h.query("SELECT amount_minor, on_date::text AS d FROM deal_money_entries");
    expect(entries).toHaveLength(1);
    expect([String(entries[0].amount_minor), entries[0].d]).toEqual(["100000", "2026-01-05"]);
  });
});

describe("F6-08 developer payments are capped and can be undone", () => {
  test("over expected is refused unless confirmed; remove last payment restores the status and is audited", async () => {
    const project = await developerProject();
    const deal = await dealOn(project, { status: "signed", price: 10000000 });
    const admin = await row("admin");
    let c = await commissionOf(deal.id);
    const over = await Commissions.move(h.pool, admin, c.id, "payment", { amount: "40000000" });
    expect(over).toMatchObject({ error: "over_expected", expected: 300000 });
    expect(Number((await commissionOf(deal.id)).paid_amount)).toBe(0);
    const half = await Commissions.move(h.pool, admin, c.id, "payment", { amount: 100000, version: c.version });
    expect(half.ok).toBe(true);
    c = await commissionOf(deal.id);
    expect([Number(c.paid_amount), c.status]).toEqual([100000, "partly_paid"]);
    // the same page re-sent with the old version does not record twice
    expect((await Commissions.move(h.pool, admin, c.id, "payment", { amount: 100000, version: c.version - 1 })).error).toBe("conflict");
    const exact = await Commissions.move(h.pool, admin, c.id, "payment", { amount: 200000 });
    expect(exact.ok).toBe(true);
    c = await commissionOf(deal.id);
    expect([Number(c.paid_amount), c.status]).toEqual([300000, "paid"]);
    const big = await Commissions.move(h.pool, admin, c.id, "payment", { amount: 5 });
    expect(big.error).toBe("state"); // already paid
    const noReason = await Commissions.move(h.pool, admin, c.id, "remove_payment", {});
    expect(noReason).toMatchObject({ error: "invalid", field: "reason" });
    const broker = await row("broker");
    expect((await Commissions.move(h.pool, broker, c.id, "remove_payment", { reason: "x" })).error).toBe("forbidden");
    const removed = await Commissions.move(h.pool, admin, c.id, "remove_payment", { reason: "typed twice" });
    expect(removed.ok).toBe(true);
    c = await commissionOf(deal.id);
    expect([Number(c.paid_amount), c.status, c.paid_at]).toEqual([100000, "partly_paid", null]);
    expect(c.payments).toHaveLength(1);
    const audit = await h.query("SELECT payload FROM audit_logs WHERE action = 'commission_payment_removed'");
    expect(audit).toHaveLength(1);
    expect(JSON.stringify(audit[0].payload)).toContain("200000");
    // confirmed over-payment is allowed and visible
    const forced = await Commissions.move(h.pool, admin, c.id, "payment", { amount: 250000, confirm_over: "1" });
    expect(forced.ok).toBe(true);
  });
});

describe("F6-16 / F6-18 developer figures", () => {
  test("per-developer sums use the same signed-only rule as the tiles", async () => {
    const project = await developerProject();
    const signed = await dealOn(project, { status: "signed" });
    await dealOn(project, { status: "pending" });
    const admin = await row("admin");
    const all = await Commissions.pageCommissions(h.pool, admin, { trackedOnly: true });
    expect(all.totals.expected).toBe(300000);
    expect(all.byDeveloper.map((d) => d.outstanding)).toEqual([300000]);
    expect(signed.id).toBeTruthy();
  });

  test("syncAgency ignores resale units on project-linked listings", async () => {
    const project = await developerProject();
    const admin = await row("admin");
    for (let i = 0; i < 3; i++) {
      const lead = (await Leads.captureLead(h.pool, admin, { phones: `0109666${1000 + i}`, name: "R" })).lead;
      await h.insertListing({ code: `RES-${i}`, market: "resale", project_id: project });
      await Deals.createDeal(h.pool, admin, { leadKey: lead.ref, unitCode: `RES-${i}`, price: 1000000, mode: "amount", amount: 20000, closingBrokerId: admin.id, status: "signed" });
    }
    expect(await Commissions.syncAgency(h.pool, h.AGENCY_A)).toBe(0);
  });
});
