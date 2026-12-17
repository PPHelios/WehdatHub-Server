// tests/api/ownersApi.test.js — Capabilities, owner profiles, requests, activity log and team admin through /api/v1.
"use strict";

jest.mock("../../lib/whatsapp", () => require("../harness/fake-whatsapp"));
jest.mock("../../lib/ai", () => require("../harness/fake-ai"));
jest.mock("../../lib/supabase", () => require("../harness/fake-supabase"));

const request = require("supertest");
const { createHarness, closeHarness } = require("../harness/app");
const WebAuth = require("../../lib/webAuth");

jest.setTimeout(90000);

let h;
beforeEach(async () => {
  h = await createHarness();
  await h.seedBroker("manager");
  await h.seedBroker("owner");
});
afterAll(() => closeHarness());

const api = () => request(h.app.app);
async function as(who) {
  const b = h.BROKERS[who];
  const code = await WebAuth.issueLoginCode(h.pool, { id: b.id, agency_id: b.agency_id });
  const t = (await api().post("/api/v1/auth/code/verify").send({ phone: b.phone, code })).body.token;
  return { Authorization: `Bearer ${t}` };
}

test("capabilities follow the role", async () => {
  const br = (await api().get("/api/v1/capabilities").set(await as("broker"))).body;
  const mg = (await api().get("/api/v1/capabilities").set(await as("manager"))).body;
  const ow = (await api().get("/api/v1/capabilities").set(await as("owner"))).body;
  expect(br.can.accessRequests).toBe(false);
  expect(mg.can.accessRequests).toBe(true);
  expect(mg.can.inviteManager).toBe(false);
  expect(ow.can.inviteManager).toBe(true);
  expect(ow.can.markPrivate).toBe(true);
});

test("managers see the request queue and activity log, brokers do not", async () => {
  expect((await api().get("/api/v1/access-requests").set(await as("broker"))).status).toBe(403);
  expect((await api().get("/api/v1/access-requests").set(await as("manager"))).status).toBe(200);
  expect((await api().get("/api/v1/activity-log").set(await as("broker"))).status).toBe(403);
  expect((await api().get("/api/v1/activity-log").set(await as("owner"))).status).toBe(200);
});

test("a manager cannot invite a manager or change roles; the owner can", async () => {
  const body = { name: "New Mgr", phone: "01000000777", role: "manager" };
  expect((await api().post("/api/v1/team/invite").set(await as("manager")).send(body)).status).toBe(403);
  // The test agency may have no free seat (402); what matters is that the owner is not refused for rank.
  expect((await api().post("/api/v1/team/invite").set(await as("owner")).send(body)).status).not.toBe(403);
  expect((await api().post(`/api/v1/team/${h.BROKERS.broker.id}/role`).set(await as("manager")).send({ role: "manager" })).status).toBe(403);
  expect((await api().post(`/api/v1/team/${h.BROKERS.broker.id}/role`).set(await as("owner")).send({ role: "manager" })).status).toBe(200);
});

test("owners list answers, and only the agency owner marks private", async () => {
  expect((await api().get("/api/v1/owners").set(await as("manager"))).status).toBe(200);
  const r = await api().post("/api/v1/portfolio/unit/10000000-0000-0000-0000-0000000000aa").set(await as("manager")).send({ value: true });
  expect(r.status).toBe(403);
});

test("dashboard and win-loss are for managers; prices and reports for everyone", async () => {
  expect((await api().get("/api/v1/dashboard").set(await as("broker"))).status).toBe(403);
  expect((await api().get("/api/v1/dashboard").set(await as("manager"))).status).toBe(200);
  const scope = "?strictScope=1&broker=";
  const allowed = await api().get("/api/v1/dashboard" + scope + h.BROKERS.broker.id).set(await as("manager"));
  expect(allowed.status).toBe(200);
  expect(allowed.body.brokerId).toBe(h.BROKERS.broker.id);
  expect(allowed.body.weeklyRanges).toHaveLength(8);
  expect(allowed.body.weeklyRanges[0]).toEqual(expect.objectContaining({ from: expect.any(String), to: expect.any(String), label: expect.any(String) }));
  expect(allowed.body.unassignedScope).toBe("agency");
  expect((await api().get("/api/v1/dashboard" + scope + h.BROKERS.rival.id).set(await as("manager"))).status).toBe(422);
  expect((await api().get("/api/v1/insights/winloss").set(await as("broker"))).status).toBe(403);
  expect((await api().get("/api/v1/insights/prices").set(await as("broker"))).status).toBe(200);
  expect((await api().post("/api/v1/report").set(await as("broker")).send({ text: "ab" })).status).toBe(422);
});

test("deals, commissions and sources follow the role", async () => {
  const br = await as("broker");
  const mg = await as("manager");
  expect((await api().get("/api/v1/deals").set(br)).status).toBe(200);
  expect((await api().get("/api/v1/commissions").set(br)).status).toBe(200);
  expect((await api().get("/api/v1/sources").set(br)).status).toBe(403);
  expect((await api().get("/api/v1/sources").set(mg)).status).toBe(200);
  expect((await api().get("/api/v1/portal-enquiries").set(br)).status).toBe(403);
  expect((await api().get("/api/v1/portal-enquiries").set(mg)).status).toBe(200);
  expect((await api().get("/api/v1/links").set(br)).status).toBe(200);
  expect((await api().get("/api/v1/commissions/00000000-0000-0000-0000-000000000000").set(br)).status).toBe(403);
});

test("catalogue, plan and platform follow the role", async () => {
  const br = await as("broker");
  const ow = await as("owner");
  expect((await api().get("/api/v1/catalogue").set(br)).status).toBe(200);
  expect((await api().get("/api/v1/plan").set(br)).status).toBe(403); // the plan and its payments are for managers and the agency owner
  expect((await api().get("/api/v1/plan").set(ow)).status).toBe(200);
  expect((await api().get("/api/v1/usage").set(br)).status).toBe(200);
  expect((await api().get("/api/v1/library").set(br)).status).toBe(403);
  expect((await api().post("/api/v1/plan/pay").set(br).send({})).status).toBe(403);
  expect((await api().get("/api/v1/platform").set(ow)).status).toBe(404);
  expect((await api().post("/api/v1/platform/signup").set(br).send({ open: true })).status).toBe(404);
});

test("Search returns agency credit balance only to owners and managers", async () => {
  await h.query("UPDATE agencies SET ai_usage_mode = 'per_user', ai_user_default_credits = 25 WHERE id = $1", [h.AGENCY_A]);
  const balance = (who) => as(who).then((headers) => api().get("/api/v1/search/credits").set(headers));
  const broker = await balance("broker");
  expect(broker.status).toBe(200);
  expect(broker.body).toEqual({ personal: { used: 0, limit: 25, remaining: 25 } });
  const manager = await balance("manager");
  expect(manager.body.personal).toEqual(broker.body.personal);
  expect(manager.body.agency).toEqual(expect.objectContaining({ remaining: expect.any(Number) }));
  const owner = await balance("owner");
  expect(owner.body.agency).toEqual(manager.body.agency);
  await h.query("UPDATE agencies SET ai_usage_mode = 'pool' WHERE id = $1", [h.AGENCY_A]);
  expect((await balance("broker")).body).toEqual({ personal: { used: 0, limit: null, remaining: null } });
});

test("Phase 5 commissions return claimable vs overdue split & byDeveloper, and sources return adBurn", async () => {
  const mg = await as("manager");
  const br = await as("broker");
  const devComm = await api().get("/api/v1/commissions?kind=developers").set(mg);
  expect(devComm.status).toBe(200);
  expect(devComm.body.totals).toHaveProperty("claimable");
  expect(devComm.body.totals).toHaveProperty("overdueAmount");
  expect(Array.isArray(devComm.body.byDeveloper)).toBe(true);
  const brComm = await api().get("/api/v1/commissions?kind=developers").set(br);
  expect(brComm.status).toBe(200);
  expect(brComm.body.byDeveloper).toEqual([]);
  expect(brComm.body.totals).toBeNull();
  expect(brComm.body.period).toBe("all");

  // Prior-month overdue developer commission still appears in default developer commissions + drill-through filters
  const Catalogue = require("../../services/catalogue");
  const CommissionsSvc = require("../../services/commissions");
  const LeadsSvc = require("../../services/leads");
  const DealsSvc = require("../../services/deals");
  const adminRow = (await h.query("SELECT * FROM brokers WHERE id = $1", [h.BROKERS.manager.id]))[0];
  const brokerRow = (await h.query("SELECT * FROM brokers WHERE id = $1", [h.BROKERS.broker.id]))[0];
  const devObj = (await Catalogue.saveDeveloper(h.pool, adminRow, { name: "Sodic" })).developer;
  const projObj = (await Catalogue.saveProject(h.pool, adminRow, { name: "Villette", developer_id: devObj.id })).project;
  await CommissionsSvc.saveTerms(h.pool, adminRow, projObj.id, { mode: "pct", pct: "3", payment_days: "30" });
  await h.insertListing({ broker_id: null, market: "primary", details: { catalogue: true }, project_id: projObj.id, code: "VL-1", price_value: 5000000 });
  const leadOld = (await LeadsSvc.captureLead(h.pool, brokerRow, { phones: "01099988871", name: "Old Client" })).lead;
  const dealOld = (await DealsSvc.createDeal(h.pool, adminRow, { leadKey: leadOld.ref, unitCode: "VL-1", mode: "pct", pct: 2, closingBrokerId: brokerRow.id, status: "signed" })).deal;
  const oldClosed = new Date(Date.now() - 45 * 24 * 3600 * 1000).toISOString();
  const pastDue = new Date(Date.now() - 10 * 24 * 3600 * 1000).toISOString().slice(0, 10);
  await h.query("UPDATE deals SET closed_at = $2 WHERE id = $1", [dealOld.id, oldClosed]);
  await h.query("UPDATE commissions SET status = 'claimed', due_on = $2 WHERE deal_id = $1", [dealOld.id, pastDue]);

  const overdueList = await api().get(`/api/v1/commissions?kind=developers&developer=${devObj.id}&overdue=1`).set(mg);
  expect(overdueList.status).toBe(200);
  expect(overdueList.body.items.length).toBe(1);
  expect(overdueList.body.totals.overdueAmount).toBe(150000);
  expect(overdueList.body.byDeveloper.find((d) => d.developerId === devObj.id)?.overdueCount).toBe(1);
  const Money = require("../../services/dealMoney");
  const developerCommission = overdueList.body.items[0];
  expect(await Money.addBalance(h.pool, adminRow, dealOld.id, { payer: "developer", currency: "EGP", amount: "150000" }))
    .toEqual({ error: "use_developer_tracker" });
  const postponed = await api().post(`/api/v1/commissions/${developerCommission.id}`).set(mg)
    .send({ action: "postpone", remind_on: "2099-01-01", version: developerCommission.version });
  expect(postponed.status).toBe(200);
  const [reminder] = await h.query("SELECT due_on::text, remind_on::text FROM commissions WHERE id = $1", [developerCommission.id]);
  expect(reminder).toEqual({ due_on: pastDue, remind_on: "2099-01-01" });
  const developerReceipt = await api().post(`/api/v1/commissions/${developerCommission.id}`).set(mg)
    .send({ action: "payment", amount: "5000", version: developerCommission.version + 1 });
  expect(developerReceipt.status).toBe(200);

  const brokerPrimary = await api().get("/api/v1/commissions?kind=developers").set(br);
  expect(brokerPrimary.body.totals).toBeNull();
  expect(brokerPrimary.body.items.find((row) => row.deal_id === dealOld.id)).toMatchObject({ my_share: 100000 });

  // A deal marked Collected before money was tracked: this test records its money by hand below, so the agreed amount
  // made at signing (services/dealSides.js) is dropped and the status set the old way.
  const resaleDeal = (await DealsSvc.createDeal(h.pool, brokerRow, {
    leadKey: leadOld.ref, price: 1000000, mode: "pct", pct: 2, status: "signed"
  })).deal;
  await require("../../services/dealSides").clearSideBalances(h.pool, adminRow.agency_id, resaleDeal.id);
  await h.query("UPDATE deals SET status = 'paid', collected_at = now() WHERE id = $1", [resaleDeal.id]);
  const brokerResale = await api().get("/api/v1/commissions?kind=resale&period=all").set(br);
  expect(brokerResale.body.items.map((row) => row.id)).not.toContain(dealOld.id);
  const resaleRow = brokerResale.body.items.find((row) => row.id === resaleDeal.id);
  expect(resaleRow).toMatchObject({ amount: 20000 });
  expect(resaleRow).not.toHaveProperty("commission_total");
  expect(resaleRow).not.toHaveProperty("external_share");


  const { balance } = await Money.addBalance(h.pool, adminRow, resaleDeal.id, { payer: "seller", currency: "USD", amount: "100.50" });
  expect(balance.agreed_minor).toBe("10050");
  const input = { amount: "75.25", idem: "test-payment-1" };
  const entry = await Money.recordCollection(h.pool, brokerRow, resaleDeal.id, balance.id, input);
  expect(entry).toMatchObject({ ok: true, duplicate: false });
  expect((await api().get("/api/v1/today").set(mg)).body.cards.moneyHandovers).toContain(DealsSvc.refLabel(resaleDeal.ref));
  expect((await api().get("/api/v1/today").set(br)).body.cards.moneyHandovers).toEqual([]);
  expect(await Money.recordCollection(h.pool, brokerRow, resaleDeal.id, balance.id, input)).toEqual({ ...entry, duplicate: true });
  const alerts = await h.query("SELECT broker_id, status FROM notifications WHERE dedupe_key = $1", [`money:handover_pending:${entry.id}`]);
  expect(alerts.filter((row) => row.broker_id === adminRow.id)).toEqual([{ broker_id: adminRow.id, status: "held" }]);
  expect(alerts.some((row) => row.broker_id === brokerRow.id)).toBe(false);
  const cashHeld = await api().get("/api/v1/deals/money-summary").set(mg);
  expect(cashHeld.body.with_brokers.amounts).toEqual({ USD: "7525" });
  expect(await Money.recordCollection(h.pool, adminRow, resaleDeal.id, balance.id, {
    amount: "25.26", idem: "test-payment-2"
  })).toEqual({ error: "over_balance" });
  const [stored] = await h.query("SELECT confirmed_at, amount_minor::text FROM deal_money_entries WHERE id = $1", [entry.id]);
  expect(stored).toEqual({ confirmed_at: null, amount_minor: "7525" });
  expect(await Money.confirmCollection(h.pool, brokerRow, resaleDeal.id, entry.id)).toEqual({ error: "forbidden" });
  expect(await Money.confirmCollection(h.pool, adminRow, dealOld.id, entry.id)).toEqual({ error: "not_found" });
  const partial = { amount: "60.00", idem: "test-handover-1" };
  expect(await Money.confirmCollection(h.pool, adminRow, resaleDeal.id, entry.id, partial)).toMatchObject({ ok: true, duplicate: false });
  expect(await Money.confirmCollection(h.pool, adminRow, resaleDeal.id, entry.id, partial)).toMatchObject({ ok: true, duplicate: true });
  expect((await Money.listBalances(h.pool, adminRow, resaleDeal.id)).balances).toMatchObject([
    { currency: "USD", collected_minor: "6000", with_brokers_minor: "1525", outstanding_minor: "4050" }
  ]);
  expect(await Money.confirmCollection(h.pool, adminRow, resaleDeal.id, entry.id, {
    amount: "15.26", idem: "test-handover-2"
  })).toEqual({ error: "over_balance" });
  expect(await Money.confirmCollection(h.pool, adminRow, resaleDeal.id, entry.id)).toEqual({ ok: true, id: entry.id, duplicate: false });
  expect(await Money.confirmCollection(h.pool, adminRow, resaleDeal.id, entry.id)).toEqual({ ok: true, id: entry.id, duplicate: true });
  const handovers = await h.query("SELECT amount_minor::text FROM deal_money_handovers WHERE entry_id = $1 ORDER BY amount_minor", [entry.id]);
  expect(handovers.map((row) => row.amount_minor)).toEqual(["1525", "6000"]);
  expect((await api().get("/api/v1/today").set(mg)).body.cards.moneyHandovers).not.toContain(DealsSvc.refLabel(resaleDeal.ref));
  expect((await Money.listBalances(h.pool, adminRow, resaleDeal.id)).balances).toMatchObject([
    { currency: "USD", collected_minor: "7525", with_brokers_minor: "0", outstanding_minor: "2525" }
  ]);
  const payout = { brokerId: brokerRow.id, amount: "75.25", idem: "test-payout-1" };
  expect(await Money.recordPayout(h.pool, brokerRow, resaleDeal.id, balance.id, payout)).toEqual({ error: "forbidden" });
  expect(await Money.recordPayout(h.pool, adminRow, resaleDeal.id, balance.id, {
    ...payout, amount: "75.26"
  })).toEqual({ error: "over_balance" });
  const paid = await Money.recordPayout(h.pool, adminRow, resaleDeal.id, balance.id, payout);
  expect(paid).toMatchObject({ ok: true, duplicate: false });
  expect(await Money.recordPayout(h.pool, adminRow, resaleDeal.id, balance.id, payout)).toEqual({ ...paid, duplicate: true });
  const moneyPath = `/api/v1/deals/${DealsSvc.refLabel(resaleDeal.ref)}/money`;
  const managerBalances = await api().get(moneyPath).set(mg);
  expect(managerBalances.status).toBe(200);
  expect(managerBalances.body.balances).toMatchObject([{ id: balance.id, currency: "USD", collected_minor: "7525" }]);
  const brokerBalances = await api().get(moneyPath).set(br);
  expect(brokerBalances.status).toBe(200);
  expect(brokerBalances.body.balances).toEqual([]);
  expect(brokerBalances.body.personal).toMatchObject([{ id: balance.id, paid_minor: "7525", eligible_minor: "0" }]);
  expect(brokerBalances.body.personal[0]).not.toHaveProperty("agreed_minor");
  expect((await api().post(moneyPath).set(br).send({ action: "pay", balanceId: balance.id, ...payout })).status).toBe(403);
  const postpone = { action: "postpone", balanceId: balance.id, remindOn: "2099-02-01" };
  expect((await api().post(moneyPath).set(mg).send({ ...postpone, remindOn: "2099-02-30" })).status).toBe(422);
  expect((await api().post(moneyPath).set(mg).send(postpone)).status).toBe(200);
  expect((await api().get(moneyPath).set(mg)).body.balances).toMatchObject([{ due_on: null, remind_on: "2099-02-01" }]);
  const Fx = require("../../services/fx");
  expect(await Fx.saveRates(h.pool, adminRow, { USD: "50", referenceCurrency: "JPY", referenceRate: "0.305" })).toMatchObject({ ok: true });
  expect(await Fx.saveRates(h.pool, adminRow, { USD: "50", EUR: "55" })).toMatchObject({ ok: true });
  const [storedRates] = await h.query("SELECT crm_settings->'fx' AS rates FROM agencies WHERE id = $1", [h.AGENCY_A]);
  expect(storedRates.rates).toMatchObject({ USD: 50, EUR: 55, JPY: "0.305" });
  const summary = await api().get("/api/v1/deals/money-summary").set(mg);
  expect(summary.body).toMatchObject({ scope: "agency", received: { amounts: { EGP: "500000", USD: "7525" }, egp: { display: "8762.50 EGP" } }, paid: { amounts: { USD: "7525" } } });
  const personalSummary = await api().get("/api/v1/deals/money-summary").set(br);
  expect(personalSummary.body).toMatchObject({ scope: "personal", paid: { amounts: { USD: "7525" } } });
  expect(personalSummary.body).not.toHaveProperty("received");
  const today = await api().get("/api/v1/today").set(br);
  expect(today.body.cards.money).toMatchObject({ scope: "personal", paid: { original: ["75.25 USD"] } });
  const answer = await require("../../services/assistantQuery").query(h.pool, {
    actor: { ...brokerRow, preferred_lang: "en" }, text: "How much was I paid this month?"
  });
  expect(answer.cards[0].items).toMatchObject([{ label: "Paid to you", value: expect.stringContaining("75.25 USD") }]);
  expect(answer.cards[1]).toMatchObject({ kind: "bar_breakdown", rows: [{ valueLabel: "75.25 USD" }] });
  expect((await api().post(moneyPath).set(mg).send({
    action: "schedule_payout", balanceId: balance.id, brokerId: brokerRow.id, scheduledOn: "2099-02-03"
  })).status).toBe(200);
  const upcoming = await require("../../services/assistantQuery").query(h.pool, {
    actor: { ...brokerRow, preferred_lang: "en" }, text: "When will I get paid?"
  });
  expect(upcoming.cards[0].items).toMatchObject([{ value: "Eligible 0.00 USD · 2099-02-03" }]);
  const developerDealMoney = `/api/v1/deals/${DealsSvc.refLabel(dealOld.ref)}/money`;
  const linked = await api().post(developerDealMoney).set(mg).send({ action: "link_developer" });
  expect(linked.status).toBe(200);
  expect(linked.body.balance).toMatchObject({ currency: "EGP", commission_id: developerCommission.id, agreed_minor: "15000000" });
  expect((await api().get(developerDealMoney).set(mg)).body.balances).toMatchObject([
    { id: linked.body.balance.id, collected_minor: "500000", outstanding_minor: "14500000" }
  ]);
  const developerPayout = { action: "pay", brokerId: brokerRow.id, balanceId: linked.body.balance.id, idem: "developer-payout-1" };
  expect((await api().get("/api/v1/today").set(mg)).body.cards.moneyPayouts).toContain(DealsSvc.refLabel(dealOld.ref));
  expect((await api().post(developerDealMoney).set(mg).send({ ...developerPayout, amount: "5000.01" })).status).toBe(422);
  expect((await api().post(developerDealMoney).set(mg).send({ ...developerPayout, amount: "5000" })).status).toBe(200);
  expect((await api().get("/api/v1/today").set(mg)).body.cards.moneyPayouts).not.toContain(DealsSvc.refLabel(dealOld.ref));
  expect((await api().get("/api/v1/deals/money-summary").set(mg)).body.received.amounts).toEqual({ EGP: "500000", USD: "7525" });
  const owner = await as("owner");
  const accountant = await as("colleague");
  const accessPath = `/api/v1/team/${h.BROKERS.colleague.id}/money-permission`;
  expect((await api().post(accessPath).set(mg).send({ enabled: true })).status).toBe(403);
  expect((await api().post(accessPath).set(owner).send({ enabled: true })).status).toBe(200);
  expect((await api().get(developerDealMoney).set(accountant)).body).toMatchObject({
    canConfigure: false, balances: [{ id: linked.body.balance.id }]
  });
  expect((await api().get(developerDealMoney.replace(/\/money$/, "")).set(accountant)).status).toBe(404);
  expect((await api().post(developerDealMoney).set(accountant).send({ action: "link_developer" })).status).toBe(403);
  expect((await api().post(accessPath).set(owner).send({ enabled: false })).status).toBe(200);
  expect((await api().get(developerDealMoney).set(accountant)).status).toBe(404);

  const srcRes = await api().get("/api/v1/sources").set(mg);
  expect(srcRes.status).toBe(200);
  expect(srcRes.body.rows.find((r) => r.source === "Facebook")).toBeDefined();
});

test("manager mobile finance settings share the broker rate and target rules", async () => {
  const manager = await as("manager");
  const broker = await as("broker");
  const path = `/api/v1/team/${h.BROKERS.broker.id}`;
  expect((await api().get(path + "/commission-rate").set(broker)).status).toBe(403);
  expect((await api().post(path + "/commission-rate").set(manager).send({ rate: "100.01" })).status).toBe(422);
  expect((await api().post(path + "/commission-rate").set(manager).send({ rate: "37.25" })).status).toBe(200);
  expect((await api().post(path + "/target").set(manager).send({ deals: "4", commission: "20000" })).status).toBe(200);
  expect((await api().get(path + "/commission-rate").set(manager)).body)
    .toMatchObject({ rate: "37.25", deals: 4, commission: "20000" });
  const group = "/api/v1/deals/money-summary?scope=group";
  expect((await api().get(group).set(manager)).body.target).toMatchObject({ scope: "agency", target_deals: 4 });
  expect((await api().get(group).set(broker)).body.target).toMatchObject({ scope: "personal", target_deals: 4 });
  const actor = (await h.query("SELECT * FROM brokers WHERE id = $1", [h.BROKERS.broker.id]))[0];
  const reply = await require("../../services/assistantQuery").query(h.pool, {
    actor: { ...actor, preferred_lang: "en" }, text: "How far am I from my target?"
  });
  expect(reply).toMatchObject({ headline: "Your targets", cards: [{ items: [expect.objectContaining({ value: "0 / 4" }), expect.any(Object), expect.any(Object)] }, { kind: "bar_breakdown" }, { kind: "bar_breakdown" }] });
});

test("workspace commission defaults are editable only by the owner and suggested to brokers", async () => {
  const path = "/api/v1/deals/finance-defaults";
  const owner = await as("owner");
  const manager = await as("manager");
  const broker = await as("broker");
  expect((await api().post(path).set(manager).send({ resale: "2%" })).status).toBe(403);
  expect((await api().post(path).set(owner).send({ resale: "200%" })).status).toBe(422);
  expect((await api().post(path).set(owner).send({ resale: "2.5%", rental: "15000", defaultRate: "40" })).status).toBe(200);
  expect((await api().get(path).set(broker)).body).toMatchObject({ presets: { resale: "2.5%", rental: "15000" } });
  expect((await api().get(path).set(broker)).body).not.toHaveProperty("defaultRate");
  expect((await api().get(path).set(owner)).body.defaultRate).toBe("40.00");
  const brokerRow = (await h.query("SELECT * FROM brokers WHERE id = $1", [h.BROKERS.broker.id]))[0];
  const ownerRow = (await h.query("SELECT * FROM brokers WHERE id = $1", [h.BROKERS.owner.id]))[0];
  const Fx = require("../../services/fx");
  await Fx.saveRates(h.pool, ownerRow, { USD: "50" });
  const lead = (await require("../../services/leads").captureLead(h.pool, brokerRow, { phones: "01099887772", name: "FX snapshot" })).lead;
  const { deal } = await require("../../services/deals").createDeal(h.pool, brokerRow, { leadKey: lead.ref, price: 1000000, mode: "pct", pct: 2, status: "signed" });
  await Fx.saveRates(h.pool, ownerRow, { USD: "60" });
  await require("../../services/dealMoney").brokerRate(h.pool, ownerRow, brokerRow.id, { rate: "70" });
  const { balance } = await require("../../services/dealMoney").addBalance(h.pool, ownerRow, deal.id, { payer: "seller", currency: "USD", amount: "100" });
  const [allocation] = await h.query("SELECT rate_pct::text, credit_egp_minor::text, credit_egp_rate FROM deal_money_allocations WHERE balance_id = $1", [balance.id]);
  expect(allocation).toEqual({ rate_pct: "40.00", credit_egp_minor: "500000", credit_egp_rate: "50" });
});
