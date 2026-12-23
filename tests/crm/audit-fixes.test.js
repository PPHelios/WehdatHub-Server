// tests/crm/audit-fixes.test.js — One case per fix from the December 2026 audit.
"use strict";

jest.mock("../../lib/whatsapp", () => require("../harness/fake-whatsapp"));
jest.mock("../../lib/ai", () => require("../harness/fake-ai"));
jest.mock("../../lib/supabase", () => require("../harness/fake-supabase"));

const request = require("supertest");
const { randomUUID } = require("crypto");
const { createHarness, closeHarness, BROKERS, AGENCY_A } = require("../harness/app");
const Leads = require("../../services/leads");
const { rowToLead } = require("../../domain/leadImport");

jest.setTimeout(90000);

let h;
beforeAll(async () => {
  h = await createHarness();
  await h.seedBroker("manager");
});
afterAll(closeHarness);

const manager = async () => (await h.query("SELECT * FROM brokers WHERE id = $1", [BROKERS.manager.id]))[0];

test("a long name from a form or a file does not lose the lead", async () => {
  const lead = rowToLead({ name: "Mohamed Abdelrahman ".repeat(5), phone: "01012345678" });
  const r = await Leads.captureLead(h.pool, await manager(), { phones: lead.phones, name: lead.name });
  expect(r.outcome).toBe("created");
});

test("a broken cookie does not break the page", async () => {
  expect((await request(h.app.app).get("/app/login").set("Cookie", "x=%")).status).toBe(200);
});

test("a cancelled deal with a part-paid commission can be reopened", async () => {
  const Deals = require("../../services/deals");
  const Com = require("../../services/commissions");
  const m = await manager();
  const [dev] = await h.query("INSERT INTO developers (agency_id, name) VALUES ($1, 'Dev') RETURNING id", [AGENCY_A]);
  const [pr] = await h.query("INSERT INTO projects (agency_id, developer_id, name) VALUES ($1, $2, 'P') RETURNING id", [AGENCY_A, dev.id]);
  const unit = await h.insertListing({ code: "FIX-1", project_id: pr.id, market: "primary", details: { catalogue: "true" } });
  const { lead } = await Leads.captureLead(h.pool, m, { phones: "01055555555", name: "Buyer" });
  const [deal] = await h.query(
    "INSERT INTO deals (agency_id, ref, listing_id, unit_code, lead_id, deal_type, price, commission_mode, commission_total, external_share, status, closing_broker_id, closed_at, market) VALUES ($1, 901, $2, $3, $4, 'sale', 5000000, 'amount', 0, 0, 'signed', $5, now(), 'primary') RETURNING *",
    [AGENCY_A, unit.id, unit.code, lead.id, BROKERS.broker.id]
  );
  await h.query("INSERT INTO commissions (agency_id, deal_id, project_id, expected_amount, status, claimed_at) VALUES ($1, $2, $3, 100000, 'claimed', now())", [AGENCY_A, deal.id, pr.id]);
  const commission = async () => (await h.query("SELECT id, status FROM commissions WHERE deal_id = $1", [deal.id]))[0];
  const { id } = await commission();
  await Com.move(h.pool, m, id, "payment", { amount: 40000 });
  await Com.move(h.pool, m, id, "cancel", {});
  await Deals.updateDeal(h.pool, m, deal.id, { status: "cancelled" });
  await Deals.updateDeal(h.pool, m, deal.id, { status: "signed", confirmReopen: true, confirmRestoreCommission: true });
  expect((await commission()).status).toBe("partly_paid");
});

test("retrying a payment whose status step failed still marks the deal collected", async () => {
  const Money = require("../../services/dealMoney");
  const Sides = require("../../services/dealSides");
  const m = await manager();
  const unit = await h.insertListing({ code: "FIX-2" });
  const client = await h.pool.connect();
  await client.query("BEGIN");
  const { rows: [deal] } = await client.query(
    "INSERT INTO deals (agency_id, ref, listing_id, unit_code, deal_type, price, commission_mode, commission_total, external_share, status, closing_broker_id, closed_at) VALUES ($1, 902, $2, $3, 'sale', 5000000, 'amount', 100000, 0, 'signed', $4, now()) RETURNING id",
    [AGENCY_A, unit.id, unit.code, BROKERS.broker.id]
  );
  await client.query("INSERT INTO deal_splits (agency_id, deal_id, broker_id, pct, amount) VALUES ($1, $2, $3, 100, 100000)", [AGENCY_A, deal.id, BROKERS.broker.id]);
  await client.query("COMMIT");
  client.release();
  await Money.command(h.pool, m, deal.id, { action: "add_balance", payer: "buyer", amount: 100000, currency: "EGP", idem: randomUUID() });
  const [balance] = await h.query("SELECT id FROM deal_money_balances WHERE deal_id = $1", [deal.id]);
  const today = new Date().toISOString().slice(0, 10);
  const input = { action: "collect", balanceId: balance.id, amount: 100000, onDate: today, receivedOn: today, method: "cash", idem: randomUUID(), confirmed: true };
  const spy = jest.spyOn(Sides, "syncStatus").mockRejectedValueOnce(new Error("connection lost"));
  await expect(Money.command(h.pool, m, deal.id, input)).rejects.toThrow("connection lost");
  spy.mockRestore();
  expect(await Money.command(h.pool, m, deal.id, input)).toMatchObject({ ok: true, duplicate: true });
  expect((await h.query("SELECT status FROM deals WHERE id = $1", [deal.id]))[0].status).toBe("paid");
});

test("the 18-month erase keeps a tenant until the lease ends", async () => {
  const Privacy = require("../../services/privacy");
  const m = await manager();
  const add = async (code, phone, months) => {
    const unit = await h.insertListing({ code, listing_type: "rent" });
    const { lead } = await Leads.captureLead(h.pool, m, { phones: phone, name: code });
    await h.query("INSERT INTO leases (agency_id, listing_id, tenant_lead_id, tenant_name, start_date, months) VALUES ($1, $2, $3, $4, now() - interval '19 months', $5)", [AGENCY_A, unit.id, lead.id, code, months]);
    await h.query("UPDATE leads SET last_activity_at = now() - interval '19 months' WHERE id = $1", [lead.id]);
  };
  await add("RUNNING", "01098765432", 24);
  await add("ENDED", "01098765433", 12);
  expect((await Privacy.retentionSweep(h.pool)).erased).toBe(1);
  expect((await h.query("SELECT tenant_name FROM leases WHERE tenant_name IS NOT NULL")).map((r) => r.tenant_name)).toEqual(["RUNNING"]);
});

test("the AI credit warning goes out on the pool, not on the credit transaction", async () => {
  const Billing = require("../../services/billing");
  const Credits = require("../../services/credits");
  const N = require("../../lib/notifications");
  let done;
  const sentOn = new Promise((resolve) => (done = resolve));
  const warn = jest.spyOn(N, "aiCreditWarning").mockImplementation(async (db) => done(db));
  const used = jest.spyOn(Credits, "usedThisMonth").mockResolvedValue(1e9);
  await expect(Billing.reserveAgencyCredits(h.pool, { agencyId: AGENCY_A, runner: async () => 1 })).rejects.toMatchObject({ code: "PLAN_QUOTA_EXCEEDED" });
  expect(await sentOn).toBe(h.pool);
  warn.mockRestore();
  used.mockRestore();
});

test("one stranger's code requests do not use up a broker's own", async () => {
  h.app.app.set("trust proxy", true); // so each request can come from its own address
  const phone = (await manager()).phone_normalized;
  const ask = (ip) => request(h.app.app).post("/api/v1/auth/code/request").set("X-Forwarded-For", ip).send({ phone });
  for (let i = 0; i < 5; i++) await ask("203.0.113.9");
  expect((await ask("203.0.113.9")).status).toBe(429);
  expect((await ask("198.51.100.7")).status).toBe(200);
});
