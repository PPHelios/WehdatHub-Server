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
