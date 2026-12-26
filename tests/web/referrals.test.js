// tests/web/referrals.test.js — Release B N9: agency referral program. Managers see their agency's invite code and
// link on /app/plan; sign-up takes the code (prefilled from ?ref=, unknown codes refused); the invited agency's first
// confirmed plan payment adds a free month for it and one for the inviter (on its paid period, or as a credit added
// to its next payment), once; the owner sees referrals and can link an agency that hasn't paid yet.
"use strict";

jest.mock("../../lib/whatsapp", () => require("../harness/fake-whatsapp"));
jest.mock("../../lib/telegram", () => require("../harness/fake-telegram"));
jest.mock("../../lib/ai", () => require("../harness/fake-ai"));
jest.mock("../../lib/supabase", () => require("../harness/fake-supabase"));

const request = require("supertest");
const { createHarness, closeHarness } = require("../harness/app");
const { signIn } = require("../harness/web");
const { resetConfig } = require("../../config");
const Billing = require("../../services/billing");
const Referrals = require("../../services/referrals");

jest.setTimeout(90000);

let h;
beforeAll(() => {
  process.env.TELEGRAM_BOT_USERNAME = "Wehdat_Hub_bot";
  resetConfig();
});
beforeEach(async () => {
  h = await createHarness();
  // The test agency has a team: Solo is given room for it, so the rules under test are met and not the seat check (which has its own tests).
  await h.query("UPDATE credit_plans SET seats = 20 WHERE id = 'solo'");
  await require("../../services/credits").refresh(h.pool);
  process.env.OWNER_BROKER_IDS = h.BROKERS.admin.id;
  resetConfig();
});
afterAll(async () => {
  delete process.env.TELEGRAM_BOT_USERNAME;
  delete process.env.OWNER_BROKER_IDS;
  resetConfig();
  await closeHarness();
});

const DAY = 86400000;
const daysLeft = async (agencyId) => {
  const [a] = await h.query("SELECT paid_until FROM agencies WHERE id = $1", [agencyId]);
  return Math.round((new Date(a.paid_until) - Date.now()) / DAY);
};
const pay = async (manager, months = 1) => {
  const r = await Billing.requestPayment(h.pool, { ...manager, role: "owner" }, { kind: "plan", plan: "solo", months });
  expect(r.ok).toBe(true);
  return r.payment;
};

test("managers get a stable invite code and link on /app/plan; brokers don't", async () => {
  const a = await signIn(h, "admin");
  const page = await a.agent.get("/app/usage?lang=en");
  const code = (page.text.match(/data-referral="([A-Z0-9]{6})"/) || [])[1];
  expect(code).toBeDefined();
  expect(page.text).toContain(`/app/signup?ref=${code}`);
  expect(page.text).toContain("https://wa.me/?text=");
  expect((await a.agent.get("/app/usage?lang=en")).text).toContain(`data-referral="${code}"`);
  expect(await Referrals.codeOf(h.pool, h.AGENCY_A)).toBe(code);
  const b = await signIn(h, "broker");
  expect((await b.agent.get("/app/usage")).text).not.toContain("data-referral=");
});

test("sign-up with an invite code; the first payment gives both agencies a free month, once; credits wait for the next payment", async () => {
  await h.seedBroker("manager"); // the CRM owner (admin) gets no agency alerts, so a real agency manager receives them
  const code = await Referrals.codeOf(h.pool, h.AGENCY_A);
  const a = await signIn(h, "admin");
  await a.agent.post("/app/owner/signup").type("form").send({ _csrf: a.csrf, open: "1" });
  const anon = request.agent(h.app.app);
  const install = await anon.get(`/app/signup?lang=en&ref=${code.toLowerCase()}`);
  expect(install.text).toContain(`data-copy-src>${code}</b>`);
  expect((await anon.post("/api/v1/auth/signup").send({ agency: "Nile Homes", name: "Mona", phone: "01055556666", referral: "NOPE99" })).status).toBe(422);
  const started = await anon.post("/api/v1/auth/signup").send({ agency: "Nile Homes", name: "Mona", phone: "01055556666", lang: "en", referral: code });
  expect(started.status).toBe(200);
  const token = started.body.verifyUrl.match(/start=(su_[A-Za-z0-9_-]+)/)[1];
  await h.tgText(8901, `/start ${token}`);
  await h.tg(8901, { contact: { phone_number: "+201055556666", first_name: "Mona", user_id: 8901 } });
  const [nile] = await h.query("SELECT id, referred_by, approval FROM agencies WHERE name = 'Nile Homes'");
  expect(nile.referred_by).toBe(h.AGENCY_A);
  expect(nile.approval).toBe("approved");
  const [mona] = await h.query("SELECT * FROM brokers WHERE agency_id = $1", [nile.id]);

  // Agency A is a pilot (not paying), so its month waits as a credit.
  const first = await pay(mona, 1);
  expect((await a.agent.post(`/app/owner/payments/${first.id}/confirm`).type("form").send({ _csrf: a.csrf })).status).toBe(200);
  expect(await daysLeft(nile.id)).toBeGreaterThanOrEqual(59);
  // The inviter's reward waits for the owner's approval.
  expect((await h.query("SELECT referral_credit_months FROM agencies WHERE id = $1", [h.AGENCY_A]))[0].referral_credit_months).toBe(0);
  const [waiting] = await h.query("SELECT id FROM referral_rewards WHERE agency_id = $1 AND status = 'waiting'", [nile.id]);
  const approve = () => a.agent.post(`/app/owner/referrals/${waiting.id}/approve`).type("form").send({ _csrf: a.csrf });
  expect((await approve()).status).toBe(200);
  expect((await approve()).status).toBe(400);
  expect((await h.query("SELECT referral_credit_months FROM agencies WHERE id = $1", [h.AGENCY_A]))[0].referral_credit_months).toBe(1);
  expect(await h.query("SELECT 1 FROM notifications WHERE dedupe_key = $1", [`referral_ok:${nile.id}`])).not.toEqual([]);
  expect(await h.query("SELECT 1 FROM notifications WHERE title LIKE '%free month%' AND title LIKE $1", [`%${first.reference}%`])).not.toEqual([]);
  const plan = await a.agent.get("/app/usage?lang=en");
  expect(plan.text).toContain("1 free month(s) that will be added");
  expect(plan.text).toContain("Nile Homes");
  expect(plan.text).toContain("Paid first subscription");
  const owner = await a.agent.get("/app/owner?tab=more&section=referrals&lang=en");
  expect(owner.text).toContain(`data-referral-row="${nile.id}"`);
  expect(owner.text).toContain("First payment received");

  // A second payment by the invited agency (once its period advances into the 1-month renewal window) earns nothing more.
  await h.query("UPDATE agencies SET paid_until = NOW() + interval '15 days' WHERE id = $1", [nile.id]);
  const before = await daysLeft(nile.id);
  const second = await pay(mona, 1);
  await Billing.confirmPayment(h.pool, second.id);
  const after = await daysLeft(nile.id);
  expect(after - before).toBeGreaterThanOrEqual(28);
  expect(after - before).toBeLessThanOrEqual(31);
  expect((await h.query("SELECT referral_credit_months FROM agencies WHERE id = $1", [h.AGENCY_A]))[0].referral_credit_months).toBe(1);

  // The inviter's next payment uses up its credit: 1 month paid + 1 free.
  const own = await pay(h.BROKERS.admin, 1);
  const r = await Billing.confirmPayment(h.pool, own.id);
  expect(r.referral.bonus).toBe(1);
  expect(await daysLeft(h.AGENCY_A)).toBeGreaterThanOrEqual(59);
  expect((await h.query("SELECT referral_credit_months FROM agencies WHERE id = $1", [h.AGENCY_A]))[0].referral_credit_months).toBe(0);
});

test("an inviter that is paying gets its month on its paid period; the owner links agencies, with refusals", async () => {
  const code = await Referrals.codeOf(h.pool, h.AGENCY_A);
  await h.query("UPDATE agencies SET pilot = false, plan = 'office', paid_until = NOW() + interval '10 days' WHERE id = $1", [h.AGENCY_A]);
  await h.query("UPDATE agencies SET pilot = false WHERE id = $1", [h.AGENCY_B]);
  await h.query("UPDATE brokers SET role = 'admin' WHERE id = $1", [h.BROKERS.rival.id]);
  const a = await signIn(h, "admin");
  const link = (agency, c) => a.agent.post("/app/owner/referrals").type("form").send({ _csrf: a.csrf, agency, code: c });
  expect((await link(h.AGENCY_B, "WRONG1")).status).toBe(400);
  expect((await link(h.AGENCY_A, code)).status).toBe(400);
  const ok = await link(h.AGENCY_B, code.toLowerCase());
  expect(ok.status).toBe(200);
  expect(ok.text).toContain("Linked to");
  expect((await link(h.AGENCY_B, code)).status).toBe(400);
  expect(await Referrals.link(h.pool, h.AGENCY_B, code)).toEqual({ error: "already" });

  const p = await pay({ ...h.BROKERS.rival, role: "admin" }, 1);
  await Billing.confirmPayment(h.pool, p.id);
  const [waiting] = await h.query("SELECT id FROM referral_rewards WHERE agency_id = $1 AND status = 'waiting'", [h.AGENCY_B]);
  expect(await daysLeft(h.AGENCY_A)).toBe(10);
  const r = await Referrals.approveReward(h.pool, waiting.id);
  // The inviter is on Office: its reward is worth what the invited agency paid (199 EGP), not a whole Office month.
  const days = Referrals.rewardDays(p.amount_egp, 1790);
  expect(days).toBe(3);
  expect(r).toMatchObject({ ok: true, referrer: { id: h.AGENCY_A, credited: false, days } });
  expect(await daysLeft(h.AGENCY_A)).toBe(10 + days);
  expect((await h.query("SELECT referral_credit_months FROM agencies WHERE id = $1", [h.AGENCY_A]))[0].referral_credit_months).toBe(0);
  // An agency that has already paid can't be linked any more.
  await h.query("UPDATE agencies SET referred_by = NULL, referral_rewarded_at = NULL WHERE id = $1", [h.AGENCY_B]);
  expect(await Referrals.link(h.pool, h.AGENCY_B, code)).toEqual({ error: "paid" });
});

test("the reward is capped by what was paid, and stops after 6 invites in a year; repeats are flagged for the owner", async () => {
  expect([Referrals.rewardDays(199, 199), Referrals.rewardDays(1075, 199), Referrals.rewardDays(199, 599), Referrals.rewardDays(0, 199)]).toEqual([30, 30, 9, 0]);
  await h.query("UPDATE agencies SET pilot = false, referred_by = $2 WHERE id = $1", [h.AGENCY_B, h.AGENCY_A]);
  for (let i = 0; i < Referrals.YEAR_LIMIT; i++) await h.query("INSERT INTO referral_rewards (referrer_id, amount_egp, status) VALUES ($1, 199, 'applied')", [h.AGENCY_A]);
  const p = await pay({ ...h.BROKERS.rival, role: "owner" }, 1);
  const r = await Billing.confirmPayment(h.pool, p.id);
  expect(r.referral).toMatchObject({ bonus: 1, referrer: null, flag: { count: 7, over: true } });
  expect((await h.query("SELECT referral_credit_months FROM agencies WHERE id = $1", [h.AGENCY_A]))[0].referral_credit_months).toBe(0);
  expect(await h.query("SELECT status FROM referral_rewards WHERE agency_id = $1", [h.AGENCY_B])).toEqual([{ status: "over_limit" }]);
});
