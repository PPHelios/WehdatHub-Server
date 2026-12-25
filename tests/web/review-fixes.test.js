// tests/web/review-fixes.test.js — a queued smaller plan keeps its start, an earned price lock survives the switch,
// and a removed person's Telegram comes free.
"use strict";

jest.mock("../../lib/whatsapp", () => require("../harness/fake-whatsapp"));
jest.mock("../../lib/telegram", () => require("../harness/fake-telegram"));
jest.mock("../../lib/ai", () => require("../harness/fake-ai"));
jest.mock("../../lib/supabase", () => require("../harness/fake-supabase"));

const { createHarness, closeHarness } = require("../harness/app");
const Billing = require("../../services/billing");
const Signup = require("../../services/signup");
const OwnerAgencies = require("../../services/ownerAgencies");
const { resetConfig } = require("../../config");

jest.setTimeout(90000);

let h;
beforeEach(async () => {
  h = await createHarness();
  process.env.OWNER_BROKER_IDS = h.BROKERS.admin.id;
  resetConfig();
});
afterAll(async () => {
  delete process.env.OWNER_BROKER_IDS;
  resetConfig();
  await closeHarness();
});

const agency = async () => (await h.query("SELECT * FROM agencies WHERE id = $1", [h.AGENCY_A]))[0];

test("paying the queued smaller plan again keeps its start; nothing smaller is sold on top", async () => {
  await h.query("UPDATE agencies SET pilot = false, plan = 'office', next_plan = 'team', next_plan_from = NOW() + interval '10 days', paid_until = NOW() + interval '40 days' WHERE id = $1", [h.AGENCY_A]);
  const before = await agency();
  const [p] = await h.query("INSERT INTO payments (agency_id, kind, plan, months, amount_egp, reference, status) VALUES ($1, 'plan', 'team', 1, 599, 'R1', 'pending') RETURNING id", [h.AGENCY_A]);
  expect(await Billing.confirmPayment(h.pool, p.id)).toMatchObject({ ok: true });
  expect((await agency()).next_plan_from).toEqual(before.next_plan_from);
});

test("turning the lock switch off leaves a lock earned by a long payment", async () => {
  await h.query(`UPDATE agencies SET locked_prices = '{"solo":{"1":100}}'::jsonb, lock_until = NOW() + interval '20 months', price_lock_manual = false WHERE id = $1`, [h.AGENCY_A]);
  await Billing.setPriceLock(h.pool, h.BROKERS.admin, h.AGENCY_A, false);
  expect((await agency()).locked_prices).toEqual({ solo: { 1: 100 } });
  await Billing.setPriceLock(h.pool, h.BROKERS.admin, h.AGENCY_A, true);
  const a = await agency();
  expect(a.locked_prices.solo[1]).toBe(100);
  expect(new Date(a.lock_until) - Date.now()).toBeGreaterThan(550 * 86400000);
});

test("a removed person's Telegram id is released", async () => {
  await h.query("UPDATE agencies SET approval = 'approved' WHERE id = $1", [h.AGENCY_A]);
  const { id } = h.BROKERS.broker;
  await h.query("UPDATE brokers SET telegram_user_id = 7777, is_active = false, deactivated_at = NOW() WHERE id = $1", [id]);
  await Signup.releaseRemoved(h.pool, "201000000000", 7777);
  expect((await h.query("SELECT telegram_user_id FROM brokers WHERE id = $1", [id]))[0].telegram_user_id).toBeNull();
});

const queue = () => h.query("UPDATE agencies SET pilot = false, plan = 'office', next_plan = 'team', next_plan_from = NOW() + interval '10 days', paid_until = NOW() + interval '40 days' WHERE id = $1", [h.AGENCY_A]);
const payment = async (status, extra = {}) => (await h.query("INSERT INTO payments (agency_id, kind, plan, months, amount_egp, reference, status, proof_at, detail) VALUES ($1, 'plan', 'team', 1, 599, $2, $3, $4, $5::jsonb) RETURNING id", [h.AGENCY_A, extra.ref || "R9", status, extra.proofAt || null, extra.detail || null]))[0];

test("saving the plan form unchanged keeps the waiting plan; changing it asks first", async () => {
  await queue();
  const until = new Date((await agency()).paid_until).toISOString().slice(0, 10);
  expect((await OwnerAgencies.setPlan(h.pool, h.BROKERS.admin, h.AGENCY_A, { plan: "office", until })).ok).toBe(true);
  expect((await agency()).next_plan).toBe("team");
  expect(await OwnerAgencies.setPlan(h.pool, h.BROKERS.admin, h.AGENCY_A, { plan: "solo", until })).toEqual({ error: "shortens_paid_time" });
});

test("while a smaller plan waits, people are added only up to its seats", async () => {
  await queue();
  await h.query("INSERT INTO brokers (agency_id, phone_number, name, role) SELECT $1, '2010000111' || g, 'P' || g, 'broker' FROM generate_series(10, 16) g", [h.AGENCY_A]);
  expect(await Billing.seatAvailable(h.pool, h.AGENCY_A)).toBe(false);
});

test("a reported transfer outlives the account closing; an old locked request is not reopened", async () => {
  const reported = await payment("pending", { proofAt: new Date().toISOString() });
  await Billing.cancelPending(h.pool, h.AGENCY_A);
  expect((await h.query("SELECT status FROM payments WHERE id = $1", [reported.id]))[0].status).toBe("pending");
  const locked = await payment("cancelled", { ref: "R10", detail: '{"locked":true}' });
  await h.query("UPDATE payments SET cancel_reason = 'expired' WHERE id = $1", [locked.id]);
  expect(await Billing.reopenPayment(h.pool, locked.id)).toEqual({ error: "lock_gone" });
});

test("an upgrade priced before time was added can't be confirmed", async () => {
  await h.query("UPDATE agencies SET pilot = false, plan = 'team', paid_until = NOW() + interval '5 days' WHERE id = $1", [h.AGENCY_A]);
  const [p] = await h.query("INSERT INTO payments (agency_id, kind, plan, months, amount_egp, reference, status, proof_at, detail) VALUES ($1, 'upgrade', 'office', 1, 200, 'U1', 'pending', NOW(), $2::jsonb) RETURNING id", [h.AGENCY_A, JSON.stringify({ paidUntil: new Date().toISOString() })]);
  expect(await Billing.confirmPayment(h.pool, p.id)).toMatchObject({ error: "upgrade_stale" });
});

test("one locked price is used once, and a closed account is not coming money", async () => {
  await h.query("UPDATE agencies SET pilot = false, plan = 'team', paid_until = NOW() + interval '5 days' WHERE id = $1", [h.AGENCY_A]);
  const locked = await payment("pending", { detail: '{"locked":true}' });
  expect(await Billing.confirmPayment(h.pool, locked.id)).toEqual({ error: "lock_gone" });
  const due = async () => (await Billing.renewalsDue(h.pool)).map((r) => r.id);
  expect(await due()).toContain(h.AGENCY_A);
  await h.query("UPDATE brokers SET is_active = false WHERE agency_id = $1", [h.AGENCY_A]);
  expect(await due()).not.toContain(h.AGENCY_A);
});

test("an earned lock counts again when the manual one runs out, and Extend waits for a pending upgrade", async () => {
  const day = 86400000;
  const agency = { price_lock_manual: true, locked_prices: { team: { 1: 9 } }, lock_until: new Date(Date.now() - day), lock_before: { prices: { team: { 1: 5 } }, until: new Date(Date.now() + day).toISOString() } };
  expect(Billing.priceAt(agency, "team", 1)).toEqual({ amount: 5, locked: true });
  await h.query("UPDATE agencies SET pilot = false, plan = 'team', paid_until = NOW() + interval '5 days' WHERE id = $1", [h.AGENCY_A]);
  await h.query("INSERT INTO payments (agency_id, kind, plan, months, amount_egp, reference, status) VALUES ($1, 'upgrade', 'office', 1, 200, 'U2', 'pending')", [h.AGENCY_A]);
  process.env.OWNER_BROKER_IDS = h.BROKERS.admin.id;
  require("../../config").resetConfig();
  expect(await Billing.extendPaid(h.pool, { id: h.BROKERS.admin.id, is_active: true }, h.AGENCY_A, { months: 1, amount: 100 })).toEqual({ error: "upgrade_first" });
  delete process.env.OWNER_BROKER_IDS;
  require("../../config").resetConfig();
});
