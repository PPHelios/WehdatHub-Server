// tests/web/deal-status-flow.test.js — QA round 2 (item 31) through the deal page and the service: forward is open, going back
// is a manager's choice with a confirmation, and every reopen is in the audit log.
"use strict";

jest.mock("../../lib/whatsapp", () => require("../harness/fake-whatsapp"));
jest.mock("../../lib/ai", () => require("../harness/fake-ai"));
jest.mock("../../lib/supabase", () => require("../harness/fake-supabase"));

const { createHarness, closeHarness } = require("../harness/app");
const { signIn } = require("../harness/web");
const Deals = require("../../services/deals");
const Leads = require("../../services/leads");

jest.setTimeout(90000);

let h;
beforeEach(async () => {
  h = await createHarness();
});
afterAll(closeHarness);

const row = async (who) => (await h.query("SELECT * FROM brokers WHERE id = $1", [h.BROKERS[who].id]))[0];
async function newDeal(status = "pending") {
  const admin = await row("admin");
  const lead = await Leads.captureLead(h.pool, admin, { phones: "01012345678", name: "Deal Client" });
  const r = await Deals.createDeal(h.pool, admin, { leadKey: lead.lead.ref, price: 3000000, mode: "pct", pct: 2, closingBrokerId: h.BROKERS.broker.id, status });
  expect(r.ok).toBe(true);
  return r.deal;
}
const statusOf = async (id) => (await h.query("SELECT status FROM deals WHERE id = $1", [id]))[0].status;

test("new draft leaves the lead and listing alone until signing", async () => {
  const broker = await row("broker");
  const lead = (await Leads.captureLead(h.pool, broker, { phones: "01012345678", name: "Draft Client" })).lead;
  const listing = await h.insertListing({ broker_id: broker.id, code: "DRAFT-1", price_value: 3000000 });
  const created = await Deals.createDeal(h.pool, broker, { leadKey: lead.ref, unitCode: "DRAFT-1", financeDraft: true, markSold: true });
  expect(created).toMatchObject({ ok: true, deal: { finance_draft: true, status: "pending" } });
  const leadStage = async () => (await h.query("SELECT stage FROM leads WHERE id = $1", [lead.id]))[0].stage;
  const listingStatus = async () => (await h.query("SELECT status FROM listings WHERE id = $1", [listing.id]))[0].status;
  expect(await leadStage()).toBe("new");
  expect(await listingStatus()).toBe("active");
  expect(await Deals.updateDeal(h.pool, broker, created.deal.id, { status: "signed" })).toEqual({ error: "commission_missing" });
  const now = new Date("2026-11-29T12:00:00Z");
  const signed = await Deals.updateDeal(h.pool, broker, created.deal.id, { status: "signed", mode: "pct", pct: 2, markSold: true }, { now });
  expect(signed).toMatchObject({ ok: true, deal: { finance_draft: false, status: "signed", closed_at: now } });
  expect(await leadStage()).toBe("won");
  expect(await listingStatus()).toBe("sold");
});

test("web deal collects and pays in its agreed currency through shared money commands", async () => {
  const deal = await newDeal("signed");
  const manager = await signIn(h, "admin");
  const broker = await signIn(h, "broker");
  const path = `/app/deals/${Deals.refLabel(deal.ref)}`;
  const send = (body) => manager.agent.post(path).type("form").send({ _csrf: manager.csrf, ...body });
  expect((await send({ moneyAction: "add_balance", payer: "seller", currency: "USD", amount: "100.25" })).status).toBe(303);
  const [balance] = await h.query("SELECT id FROM deal_money_balances WHERE deal_id = $1", [deal.id]);
  expect((await send({ moneyAction: "collect", balanceId: balance.id, amount: "60.25", idem: "web-receipt-1" })).status).toBe(303);
  const override = { moneyAction: "override_rate", balanceId: balance.id, brokerId: h.BROKERS.broker.id, rate: "50", reason: "Special agreement" };
  expect((await send(override)).status).toBe(303);
  expect((await manager.agent.get(path)).text).toContain("30.12 USD");
  expect((await send({ ...override, rate: "100" })).status).toBe(303);
  expect((await send({ moneyAction: "schedule_payout", balanceId: balance.id, brokerId: h.BROKERS.broker.id, scheduledOn: "2099-01-03" })).status).toBe(303);
  expect((await send({ moneyAction: "pay", balanceId: balance.id, brokerId: h.BROKERS.broker.id, amount: "60.26", idem: "web-payout-1" })).status).toBe(422);
  expect((await send({ moneyAction: "pay", balanceId: balance.id, brokerId: h.BROKERS.broker.id, amount: "60.25", idem: "web-payout-1" })).status).toBe(303);
  expect((await send(override)).status).toBe(422);
  expect((await manager.agent.get(path)).text).toContain("60.25 USD");
  expect((await manager.agent.get("/app/deals?money=1")).text).toContain('id="money-overview"');
  const personal = (await broker.agent.get(path)).text;
  expect(personal).toContain('id="deal-money"');
  expect(personal).toContain("2099-01-03");
  expect(personal).not.toContain('name="moneyAction" value="pay"');
  const entries = await h.query("SELECT id, kind FROM deal_money_entries WHERE balance_id = $1", [balance.id]);
  const receipt = entries.find((entry) => entry.kind === "collection");
  const payout = entries.find((entry) => entry.kind === "broker_payout");
  const remove = (entry) => send({ moneyAction: "void_entry", entryId: entry.id, reason: "Recorded in error" });
  expect((await remove(receipt)).status).toBe(422);
  expect((await remove(payout)).status).toBe(303);
  expect((await remove(receipt)).status).toBe(303);
  expect((await remove(receipt)).status).toBe(303);
  expect((await h.query("SELECT count(*)::int AS n FROM deal_money_entries WHERE balance_id = $1 AND voided_at IS NOT NULL", [balance.id]))[0].n).toBe(2);
});

test("a broker moves their deal forward but cannot move it back", async () => {
  const deal = await newDeal();
  const broker = await row("broker");
  expect((await Deals.updateDeal(h.pool, broker, deal.id, { status: "signed" })).ok).toBe(true);
  // Collected follows the money: a broker who does not record money cannot set it.
  expect((await Deals.updateDeal(h.pool, broker, deal.id, { status: "paid" })).error).toBe("status_from_money");
  const back = await Deals.updateDeal(h.pool, broker, deal.id, { status: "pending" });
  expect(back.error).toBe("status_backwards");
  expect(await statusOf(deal.id)).toBe("signed");
});

test("a collected deal keeps its money; a manager reopening a signed deal needs the confirmation, then it is done and audited", async () => {
  const collected = await newDeal("paid");
  const admin = await row("admin");
  expect(await statusOf(collected.id)).toBe("paid");
  expect((await Deals.updateDeal(h.pool, admin, collected.id, { status: "pending", confirmReopen: true })).error).toBe("money_balance_locked");
  const deal = await newDeal("signed");
  const noTick = await Deals.updateDeal(h.pool, admin, deal.id, { status: "pending" });
  expect(noTick.error).toBe("confirm_reopen");
  expect(await statusOf(deal.id)).toBe("signed");
  const ok = await Deals.updateDeal(h.pool, admin, deal.id, { status: "pending", confirmReopen: true });
  expect(ok.ok).toBe(true);
  expect(await statusOf(deal.id)).toBe("pending");
  const audit = await h.query("SELECT payload FROM audit_logs WHERE action = 'deal_status_reopen'");
  expect(audit).toHaveLength(1);
  expect(audit[0].payload).toMatchObject({ from: "signed", to: "pending" });
});

test("the deal page asks for the tick and shows the sentence when it is missing", async () => {
  const deal = await newDeal("signed");
  const a = await signIn(h, "admin");
  const ref = `D-${String(deal.ref).padStart(4, "0")}`;
  const res = await a.agent.post(`/app/deals/${ref}`).type("form").send({ _csrf: a.csrf, status: "pending", version: deal.version });
  expect(res.status).toBe(422);
  expect(res.text).toMatch(/This moves the deal back|هيرجّع الصفقة لورا/);
  expect(res.text).toMatch(/name="confirm_reopen"/);
  expect(await statusOf(deal.id)).toBe("signed");
  const done = await a.agent.post(`/app/deals/${ref}`).type("form").send({ _csrf: a.csrf, status: "pending", confirm_reopen: "1", version: deal.version });
  expect(done.status).toBe(303);
  expect(await statusOf(deal.id)).toBe("pending");
});

test("QA round 4 #32: the saved message names the status the deal has now", async () => {
  const deal = await newDeal();
  const a = await signIn(h, "admin");
  await h.query("UPDATE brokers SET preferred_lang = 'en' WHERE id = $1", [h.BROKERS.admin.id]);
  const ref = `D-${String(deal.ref).padStart(4, "0")}`;
  const post = await a.agent.post(`/app/deals/${ref}`).type("form").send({ _csrf: a.csrf, status: "signed", version: deal.version });
  expect(post.status).toBe(303);
  expect((await a.agent.get(post.headers.location)).text).toMatch(/Saved\. The deal status is: [^<]*Signed/);
  const created = await a.agent.get(`/app/deals/${ref}?saved=1`);
  expect(created.text).toMatch(/Deal saved\. Its status is now: [^<]*Signed/);
});
