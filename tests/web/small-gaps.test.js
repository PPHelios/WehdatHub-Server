// tests/web/small-gaps.test.js — removed people sign up again, lapsed accounts can still report a transfer,
// a team's unit limit holds on joining, and a guided pilot may buy any plan.
"use strict";

jest.mock("../../lib/whatsapp", () => require("../harness/fake-whatsapp"));
jest.mock("../../lib/telegram", () => require("../harness/fake-telegram"));
jest.mock("../../lib/ai", () => require("../harness/fake-ai"));
jest.mock("../../lib/supabase", () => require("../harness/fake-supabase"));

const { createHarness, closeHarness } = require("../harness/app");
const PlanGuard = require("../../lib/planGuard");
const Signup = require("../../services/signup");
const Billing = require("../../services/billing");
const Team = require("../../services/team");
const TeamJoin = require("../../services/teamJoin");

jest.setTimeout(90000);

let h;
beforeEach(async () => {
  h = await createHarness();
  await h.seedBroker("owner");
});
afterAll(closeHarness);

test("a removed person's number is free again; the old record keeps it as former", async () => {
  await Signup.setOpen(h.pool, true);
  await h.query("UPDATE agencies SET approval = 'approved' WHERE id = $1", [h.AGENCY_A]);
  const { id, phone } = h.BROKERS.broker;
  const phoneOf = async () => (await h.query("SELECT phone_number, former_phone FROM brokers WHERE id = $1", [id]))[0];
  const number = (await phoneOf()).phone_number;
  const submit = () => Signup.submit(h.pool, { agency: "New Co", name: "Again", phone: number || phone });
  expect(await submit()).toEqual({ error: "phone_taken" });
  await h.query("UPDATE brokers SET is_active = false, deactivated_at = NOW() WHERE id = $1", [id]);
  expect((await submit()).error).toBeUndefined();
  expect(await phoneOf()).toEqual({ phone_number: null, former_phone: number });
});

test("read-only and blocked accounts can report or cancel a transfer", () => {
  for (const phase of ["readonly", "blocked"]) {
    for (const path of ["/plan/pay", "/plan/payments/5/proof", "/plan/payments/5/cancel"]) expect(PlanGuard.webDecision(phase, "POST", path)).toBe("ok");
    expect(PlanGuard.webDecision(phase, "POST", "/leave-team")).toBe("ok");
  }
});

test("joining with units respects the team's unit limit", async () => {
  const [a] = await h.query("INSERT INTO agencies (name, plan, trial_ends_at) VALUES ('Solo Co', 'trial', NOW() + interval '10 days') RETURNING id");
  const [me] = await h.query("INSERT INTO brokers (agency_id, phone_number, name, role) VALUES ($1, '201055500011', 'Samir', 'owner') RETURNING id, agency_id, name, role", [a.id]);
  await h.query("INSERT INTO listings (agency_id, broker_id, code, property_type) VALUES ($1, $2, 'SC-A1', 'apartment')", [a.id, me.id]);
  await h.query("UPDATE agencies SET pilot = false, plan = 'team', paid_until = NOW() + interval '20 days', trial_ends_at = NULL WHERE id = $1", [h.AGENCY_A]);
  const { units } = await Billing.allowance(h.pool, h.AGENCY_A);
  await h.query("INSERT INTO listings (agency_id, broker_id, code, property_type) SELECT $1, $2, 'T-' || g, 'apartment' FROM generate_series(1, $3::int) g", [h.AGENCY_A, h.BROKERS.owner.id, units.limit - units.used]);
  const r = await Team.invite(h.pool, h.BROKERS.owner, { name: "Samir", phone: "201055500011", role: "broker" });
  const token = new URL(r.url).searchParams.get("t");
  expect(await TeamJoin.accept(h.pool, token, me, { choice: "move" })).toMatchObject({ error: "units", moving: 1 });
});

test("a guided pilot, inside its first two weeks, may buy any plan", () => {
  const agency = { guided_pilot: true, plan: "team", last_months: 1 };
  const eff = { source: "paid", plan: { id: "team" }, until: new Date(Date.now() + 86400000) };
  expect(Billing.quoteUpgrade({ ...agency, paid_until: eff.until, pilot: false }, "office", new Date())).toEqual({ error: "not_paid" });
});
