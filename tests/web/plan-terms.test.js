// tests/web/plan-terms.test.js — Stage 2: a paid period keeps the plan it bought, a smaller plan starts at the next period, unused
// trial days are kept, the owner's price lock, one locked request at a time and the new price notice.
"use strict";

jest.mock("../../lib/whatsapp", () => require("../harness/fake-whatsapp"));
jest.mock("../../lib/ai", () => require("../harness/fake-ai"));
jest.mock("../../lib/supabase", () => require("../harness/fake-supabase"));

const { createHarness, closeHarness } = require("../harness/app");
const { resetConfig } = require("../../config");
const Billing = require("../../services/billing");
const Credits = require("../../services/credits");

jest.setTimeout(90000);

const DAY = 86400000;
const NOW = new Date("2026-06-01T12:00:00Z");
const days = (n) => new Date(NOW.getTime() + n * DAY);
let h;

beforeEach(async () => {
  h = await createHarness();
  await h.query("UPDATE credit_plans SET seats = 20, units = 1000 WHERE id IN ('solo', 'team')");
  await h.query("UPDATE credit_plans SET prices = '{\"1\": 599, \"6\": 3235, \"12\": 5990}'::jsonb WHERE id = 'team'");
  await Credits.refresh(h.pool);
  await h.query("UPDATE agencies SET pilot = false, plan = 'team', paid_until = NULL, trial_ends_at = NULL, locked_prices = NULL, lock_until = NULL, price_lock_manual = false, next_plan = NULL, next_plan_from = NULL WHERE id = $1", [h.AGENCY_A]);
  await h.query("DELETE FROM payments WHERE agency_id = $1", [h.AGENCY_A]);
  await h.seedBroker("owner");
  process.env.OWNER_BROKER_IDS = h.BROKERS.admin.id;
  resetConfig();
});
afterAll(async () => {
  delete process.env.OWNER_BROKER_IDS;
  resetConfig();
  await closeHarness();
});

const row = () => Billing.agencyRow(h.pool, h.AGENCY_A);
const pay = async (input, now = NOW) => {
  const r = await Billing.requestPayment(h.pool, h.BROKERS.owner, input, { now });
  if (r.error) return r;
  return Billing.confirmPayment(h.pool, r.payment.id, { now });
};

test("editing a plan leaves a running paid period as it was bought", async () => {
  await pay({ kind: "plan", plan: "team", months: 6 });
  await h.query("UPDATE credit_plans SET seats = 3, units = 10, credits = 5 WHERE id = 'team'");
  await Credits.refresh(h.pool);
  expect(Billing.effectivePlan(await row(), days(1)).plan).toMatchObject({ seats: 20, units: 1000 });
});

test("an upgrade is priced from what the period cost, not from a later price", async () => {
  await pay({ kind: "plan", plan: "team", months: 1 });
  const before = Billing.quoteUpgrade(await row(), "office", NOW).amount;
  await h.query("UPDATE credit_plans SET prices = '{\"1\": 999}'::jsonb WHERE id = 'team'");
  await Credits.refresh(h.pool);
  expect(Billing.quoteUpgrade(await row(), "office", NOW).amount).toBe(before);
});

test("a smaller plan paid while the current one runs starts with the next period", async () => {
  await pay({ kind: "plan", plan: "team", months: 6 });
  const first = (await row()).paid_until;
  expect(await pay({ kind: "plan", plan: "solo", months: 1 })).toMatchObject({ ok: true });
  const a = await row();
  expect(a).toMatchObject({ plan: "team", next_plan: "solo" });
  expect(Billing.effectivePlan(a, days(1)).plan.id).toBe("team");
  const after = new Date(new Date(first).getTime() + DAY);
  expect(Billing.effectivePlan(a, after).plan.id).toBe("solo");
  expect(await Billing.applyPlanChanges(h.pool, { now: after })).toBe(1);
  expect(await row()).toMatchObject({ plan: "solo", next_plan: null });
});

test("days left of a trial are added when paying early", async () => {
  await h.query("UPDATE agencies SET plan = 'trial', trial_ends_at = $2 WHERE id = $1", [h.AGENCY_A, days(10).toISOString()]);
  const r = await pay({ kind: "plan", plan: "team", months: 1 });
  expect(new Date(r.agency.paid_until).toISOString().slice(0, 10)).toBe("2026-07-11");
});

test("the owner's lock stays across payments and only one locked request waits at a time", async () => {
  expect(await Billing.setPriceLock(h.pool, h.BROKERS.admin, h.AGENCY_A, true, { now: NOW })).toMatchObject({ ok: true });
  await h.query("UPDATE credit_plans SET prices = '{\"1\": 799, \"6\": 4000, \"12\": 7000}'::jsonb WHERE id = 'team'");
  await Credits.refresh(h.pool);
  const first = await Billing.requestPayment(h.pool, h.BROKERS.owner, { kind: "plan", plan: "team", months: 1 }, { now: NOW });
  expect(first.payment.amount_egp).toBe(599);
  expect(await Billing.requestPayment(h.pool, h.BROKERS.owner, { kind: "plan", plan: "team", months: 1 }, { now: NOW })).toEqual({ error: "lock_pending" });
  await Billing.confirmPayment(h.pool, first.payment.id, { now: NOW });
  expect((await row()).price_lock_manual).toBe(true);
  expect((await Billing.priceChange(h.pool, h.AGENCY_A, { now: NOW }))).toBeNull();
});

test("a changed renewal price is found", async () => {
  await pay({ kind: "plan", plan: "team", months: 1 });
  await h.query("UPDATE credit_plans SET prices = '{\"1\": 699}'::jsonb WHERE id = 'team'");
  await Credits.refresh(h.pool);
  expect(await Billing.priceChange(h.pool, h.AGENCY_A, { now: NOW })).toEqual({ from: 599, to: 699, months: 1 });
});

test("one price field per period: the monthly figure comes from the table", async () => {
  const body = {};
  for (const p of await Credits.plans(h.pool)) {
    Object.assign(body, { [`p_${p.id}_name_ar`]: p.name_ar, [`p_${p.id}_name_en`]: p.name_en, [`p_${p.id}_seats`]: String(p.seats), [`p_${p.id}_units`]: String(p.units), [`p_${p.id}_credits`]: String(p.credits) });
    if (p.active) body[`p_${p.id}_active`] = "on";
  }
  body.p_team_prices = "6:3000";
  expect(await Credits.savePlans(h.pool, body)).toEqual({ ok: true });
  expect((await Credits.planById(h.pool, "team")).price_egp).toBe(500);
});
