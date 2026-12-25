// tests/web/team-join.test.js — Inviting a number that has its own account: it waits for consent, the person keeps or moves
// their data, leaving reopens the old account, and one trial per number counts team members.
"use strict";

jest.mock("../../lib/whatsapp", () => require("../harness/fake-whatsapp"));
jest.mock("../../lib/telegram", () => require("../harness/fake-telegram"));
jest.mock("../../lib/ai", () => require("../harness/fake-ai"));
jest.mock("../../lib/supabase", () => require("../harness/fake-supabase"));

const { createHarness, closeHarness } = require("../harness/app");
const { signIn } = require("../harness/web");
const Team = require("../../services/team");
const TeamJoin = require("../../services/teamJoin");
const TrialSignup = require("../../services/trialSignup");

jest.setTimeout(90000);

let h;
beforeEach(async () => {
  h = await createHarness();
  await h.seedBroker("owner");
});
afterAll(closeHarness);

const PHONE = "201055500011";
const tokenOf = (url) => new URL(url).searchParams.get("t");

/** A solo broker in an agency of their own with one unit and one client. */
async function solo() {
  const [a] = await h.query("INSERT INTO agencies (name, plan, trial_ends_at) VALUES ('Solo Co', 'trial', NOW() + interval '10 days') RETURNING id");
  const [b] = await h.query("INSERT INTO brokers (agency_id, phone_number, name, role) VALUES ($1, $2, 'Samir', 'owner') RETURNING id, agency_id, name, role", [a.id, PHONE]);
  await h.query("INSERT INTO listings (agency_id, broker_id, code, property_type) VALUES ($1, $2, 'SC-A1', 'apartment')", [a.id, b.id]);
  await h.query("INSERT INTO leads (agency_id, assigned_broker_id, ref, name, phone_e164, phones, lawful_basis) VALUES ($1, $2, 1, 'Client', '+201099900011', ARRAY['+201099900011'], 'client_request')", [a.id, b.id]);
  return b;
}

const invite = () => Team.invite(h.pool, h.BROKERS.owner, { name: "Samir", phone: PHONE, role: "broker" });
const countOf = async (table, agencyId) => (await h.query(`SELECT count(*)::int AS n FROM ${table} WHERE agency_id = $1`, [agencyId]))[0].n;

test("an active number elsewhere gets an invite, and nothing changes until they accept", async () => {
  const me = await solo();
  const r = await invite();
  expect(r).toMatchObject({ ok: true, pending: true });
  expect((await h.query("SELECT agency_id, is_active FROM brokers WHERE id = $1", [me.id]))[0]).toMatchObject({ agency_id: me.agency_id, is_active: true });
  expect(await TeamJoin.situation(h.pool, tokenOf(r.url), h.BROKERS.broker)).toEqual({ error: "wrong_account" });
  const a = await signIn(h, me);
  const page = await a.agent.get(`/app/join?t=${tokenOf(r.url)}`).expect(200);
  expect(page.text).toContain("data-join");
});

test("keeping data separate leaves it behind, and leaving reopens the old account", async () => {
  const me = await solo();
  const token = tokenOf((await invite()).url);
  const out = await TeamJoin.accept(h.pool, token, me, { choice: "keep" });
  expect(out).toMatchObject({ ok: true, moved: null });
  expect(await countOf("listings", me.agency_id)).toBe(1);
  expect(await TeamJoin.accept(h.pool, token, me)).toEqual({ error: "invalid" });
  const left = await TeamJoin.leave(h.pool, { id: out.brokerId });
  expect(left).toMatchObject({ ok: true, restored: true });
  expect((await h.query("SELECT is_active, phone_number FROM brokers WHERE id = $1", [me.id]))[0]).toEqual({ is_active: true, phone_number: PHONE });
});

test("moving brings units and clients to the team under new references", async () => {
  const me = await solo();
  const out = await TeamJoin.accept(h.pool, tokenOf((await invite()).url), me, { choice: "move" });
  expect(out.moved).toEqual({ units: 1, leads: 1, duplicates: 0 });
  expect(await countOf("listings", me.agency_id)).toBe(0);
  expect((await h.query("SELECT agency_id, broker_id FROM listings WHERE code = 'SC-A1'"))[0]).toEqual({ agency_id: h.AGENCY_A, broker_id: out.brokerId });
  expect((await h.query("SELECT agency_id, assigned_broker_id FROM leads WHERE phone_e164 = '+201099900011'"))[0]).toEqual({ agency_id: h.AGENCY_A, assigned_broker_id: out.brokerId });
});

test("closing a trial team removes its members, who then cannot start a trial", async () => {
  const me = await solo();
  const [m] = await h.query("INSERT INTO brokers (agency_id, phone_number, name, role) VALUES ($1, '201055500022', 'Sara', 'broker') RETURNING id", [me.agency_id]);
  const out = await TeamJoin.accept(h.pool, tokenOf((await invite()).url), me);
  expect(out.members).toHaveLength(1);
  expect((await h.query("SELECT is_active FROM brokers WHERE id = $1", [m.id]))[0].is_active).toBe(false);
  expect(await TrialSignup.claimed(h.pool, { phone: "201055500022" })).not.toBeNull();
  expect(await TrialSignup.claimed(h.pool, { phone: PHONE })).not.toBeNull();
});

test("a team member must leave first, and the owner cannot leave", async () => {
  const me = await solo();
  await h.query("UPDATE brokers SET role = 'broker' WHERE id = $1", [me.id]);
  const token = tokenOf((await invite()).url);
  expect(await TeamJoin.accept(h.pool, token, me)).toEqual({ error: "leave_first" });
  expect(await TeamJoin.leave(h.pool, h.BROKERS.owner)).toEqual({ error: "owner" });
});

test("joining a team cancels the old account's waiting payment", async () => {
  const Billing = require("../../services/billing");
  const me = await solo();
  const r = await Billing.requestPayment(h.pool, me, { kind: "plan", plan: "solo", months: 1 });
  expect(r.ok).toBe(true);
  expect(await TeamJoin.accept(h.pool, tokenOf((await invite()).url), me, { choice: "keep" })).toMatchObject({ ok: true });
  expect((await h.query("SELECT status FROM payments WHERE id = $1", [r.payment.id]))[0].status).toBe("cancelled");
  expect(await Billing.isClosed(h.pool, me.agency_id)).toBe(true);
});
