// tests/web/owner-polish.test.js — Regression tests for owner dashboard polish fixes and new metrics.
"use strict";

jest.mock("../../lib/whatsapp", () => require("../harness/fake-whatsapp"));
jest.mock("../../lib/ai", () => require("../harness/fake-ai"));
jest.mock("../../lib/supabase", () => require("../harness/fake-supabase"));

const { createHarness, closeHarness } = require("../harness/app");
const { signIn } = require("../harness/web");
const { resetConfig } = require("../../config");
const Credits = require("../../services/credits");
const Support = require("../../services/ownerSupport");
const OwnerAgencies = require("../../services/ownerAgencies");
const OwnerMoney = require("../../services/ownerMoney");
const OwnerGrowth = require("../../services/ownerGrowth");
const AdminBoard = require("../../services/adminBoard");
const apiLogin = require("supertest");

jest.setTimeout(120000);
const DAY = 86400000;
const at = (days) => new Date(Date.now() + days * DAY).toISOString();
let h, phone = 8100000;

beforeAll(async () => {
  h = await createHarness();
  process.env.OWNER_BROKER_IDS = h.BROKERS.admin.id;
  resetConfig();
});
afterAll(async () => {
  delete process.env.OWNER_BROKER_IDS;
  resetConfig();
  await closeHarness();
});

async function agency(name, { plan = "solo", paidUntil = null, trialEnds = null, leaveReason = null } = {}) {
  const [a] = await h.query(
    "INSERT INTO agencies (name, plan, pilot, approval, paid_until, trial_ends_at, leave_reason, signed_up_at, created_at) VALUES ($1, $2, false, 'approved', $3, $4, $5, $6, $6) RETURNING id",
    [name, plan, paidUntil, trialEnds, leaveReason, at(-20)]
  );
  await h.query("INSERT INTO brokers (agency_id, phone_number, name, role, is_active) VALUES ($1, $2, $3, 'owner', true)", [a.id, `2010${phone++}`, name]);
  return a.id;
}

test("plans table has 11 matching headers/cells, real margins (not x100), and split period prices", async () => {
  const o = await signIn(h, "admin");
  const html = (await o.agent.get("/app/owner?tab=more&section=plans&lang=en")).text;
  const planSection = html.slice(html.indexOf('id="credit-plans"'), html.indexOf('</form>', html.indexOf('id="credit-plans"')));
  const thCount = (planSection.match(/<th scope="col"/g) || []).length;
  const firstRow = planSection.match(/<tr data-credit-plan="[^"]+">[\s\S]*?<\/tr>/)[0];
  const tdCount = (firstRow.match(/<td[\s>]/g) || []).length;
  expect(thCount).toBe(11);
  expect(tdCount).toBe(11);
  expect(planSection).not.toContain('name="new_price"');
  expect(planSection).toContain('name="p_solo_price_1"');
  expect(planSection).toContain('name="p_solo_price_6"');
  expect(planSection).toContain('name="p_solo_price_12"');
  // Margins should never be multiplied by 100 twice (e.g. 6800%).
  const bundleSection = html.slice(html.indexOf('id="credit-bundles"'), html.indexOf('</form>', html.indexOf('id="credit-bundles"')));
  expect(bundleSection).not.toMatch(/\d{4}%/);

  const plans = await Credits.plans(h.pool);
  const form = { _csrf: o.csrf };
  for (const p of plans) {
    form[`p_${p.id}_name_ar`] = p.name_ar;
    form[`p_${p.id}_name_en`] = p.name_en;
    form[`p_${p.id}_seats`] = String(p.seats);
    form[`p_${p.id}_units`] = String(p.units);
    form[`p_${p.id}_credits`] = String(p.credits);
    form[`p_${p.id}_sort`] = String(p.sort);
    if (p.active) form[`p_${p.id}_active`] = "on";
    if (p.id === "solo") {
      form.p_solo_price_1 = "250";
      form.p_solo_price_6 = "1350";
      form.p_solo_price_12 = "2500";
    }
  }
  const res = await o.agent.post("/app/owner/credit-plans").type("form").send(form);
  expect(res.status).toBe(200);
  const solo = await Credits.planById(h.pool, "solo");
  expect(solo.prices).toEqual({ 1: 250, 6: 1350, 12: 2500 });

  const badNew = await o.agent.post("/app/owner/credit-plans").type("form").send({
    ...form,
    new_id: "badp",
    new_name_ar: "تيست",
    new_name_en: "Test",
    new_seats: "1",
    new_units: "100",
    new_credits: "50",
    new_price_1: "0"
  });
  expect(badNew.status).toBe(400);
});

test("gift payments cannot be refunded and receipts show Gift label + print button", async () => {
  const id = await agency("Gift Co", { paidUntil: at(30) });
  const [g] = await h.query(
    "INSERT INTO payments (agency_id, kind, plan, months, amount_egp, gift, reference, status, confirmed_at) VALUES ($1, 'plan', 'solo', 1, 0, true, 'GIFT-1', 'confirmed', now()) RETURNING id",
    [id]
  );
  const r = await Support.refund(h.pool, h.BROKERS.admin, g.id);
  expect(r).toEqual({ error: "gift" });

  const o = await signIn(h, "admin");
  const agPage = (await o.agent.get(`/app/owner/agencies/${id}?lang=en`)).text;
  expect(agPage).not.toContain(`/app/owner/payments/${g.id}/refund`);
  const receipt = (await o.agent.get(`/app/owner/payments/${g.id}/receipt?lang=en`)).text;
  expect(receipt).toContain("Free gift");
  expect(receipt).toContain("data-print");
  expect(receipt).toContain("Back to agency");
});

test("POST /api/v1/platform/* redacts phone numbers from audit log", async () => {
  const id = await agency("Redact Co", { paidUntil: at(20) });
  const [b] = await h.query("SELECT id FROM brokers WHERE agency_id = $1", [id]);
  const WebAuth = require("../../lib/webAuth");
  const code = await WebAuth.issueLoginCode(h.pool, { id: h.BROKERS.admin.id, agency_id: h.BROKERS.admin.agency_id });
  const authRes = await apiLogin(h.app.app).post("/api/v1/auth/code/verify").send({ phone: h.BROKERS.admin.phone, code });
  const token = authRes.body.token;
  await apiLogin(h.app.app).post(`/api/v1/platform/agencies/${id}/people/${b.id}/phone`).set("Authorization", `Bearer ${token}`).send({ phone: "01099887766" });
  const rows = await h.query("SELECT payload FROM audit_logs WHERE action LIKE 'app.platform%' ORDER BY created_at DESC LIMIT 1");
  expect(rows.length).toBe(1);
  expect(JSON.stringify(rows[0].payload)).not.toContain("01099887766");
  expect(JSON.stringify(rows[0].payload)).toContain("[redacted]");
});

test("leave_reason is logged in OwnerAgencies.ACTIONS and surfaced in growth churnReasons", async () => {
  const id = await agency("Churn Co", { paidUntil: at(-5) });
  await OwnerAgencies.setLeaveReason(h.pool, h.BROKERS.admin, id, "price");
  expect(OwnerAgencies.ACTIONS).toEqual(expect.arrayContaining(["owner_sign_out", "owner_phone", "owner_refund", "owner_leave_reason"]));
  const log = await OwnerAgencies.auditLog(h.pool, { limit: 10 });
  expect(log.some((l) => l.operation_type === "owner_leave_reason")).toBe(true);

  const g = await OwnerGrowth.load(h.pool);
  expect(g.churnReasons.some((r) => r.reason === "price" && r.count >= 1)).toBe(true);
  expect(g.dropoff).toHaveProperty("noUnitPct");
  expect(g.trialByPlan).toBeInstanceOf(Array);
});

test("OwnerMoney returns paymentStats and netEgp; AdminBoard prorates fixed costs under 28 days", async () => {
  const month = new Date().toISOString().slice(0, 7);
  await h.query("DELETE FROM fixed_costs WHERE month = $1::date", [`${month}-01`]);
  await h.query("INSERT INTO fixed_costs (month, label, amount_egp) VALUES ($1::date, 'Hosting', 3000)", [`${month}-01`]);
  const money = await OwnerMoney.load(h.pool);
  expect(money.paymentStats).toHaveProperty("expiredPct");
  expect(money.paymentStats).toHaveProperty("rejectedPct");

  const now = new Date();
  await AdminBoard.computeTab(h.pool, "money", now);
  const snap7 = (await h.query("SELECT payload FROM admin_board_snapshots WHERE tab = 'money' AND period_days = 7"))[0].payload.data;
  const snap30 = (await h.query("SELECT payload FROM admin_board_snapshots WHERE tab = 'money' AND period_days = 30"))[0].payload.data;
  expect(snap7.fixedEgp).toBeLessThan(1500);
  expect(snap30.fixedEgp).toBe(3000);
});

test("Credits.usageByAgency runs batched without errors and returns burn forecast fields", async () => {
  await agency("Burn Co", { paidUntil: at(15) });
  const rows = await Credits.usageByAgency(h.pool);
  expect(rows.length).toBeGreaterThan(0);
  for (const r of rows) {
    expect(r).toHaveProperty("projectedPct");
    expect(r).toHaveProperty("willRunOut");
  }
});

test("failures and searchReview highlight active owner bar tab; growth is in bottom bar", async () => {
  const o = await signIn(h, "admin");
  const failures = (await o.agent.get("/app/failures?lang=en")).text;
  expect(failures).toMatch(/aria-current="page"[^>]*data-owner-tab="problems"/);
  const searches = (await o.agent.get("/app/owner/searches?lang=en")).text;
  expect(searches).toMatch(/aria-current="page"[^>]*data-owner-tab="more"/);
  const today = (await o.agent.get("/app/owner?lang=en")).text;
  expect(today).toContain('data-tab="growth"');
  expect(today).toContain("Inbox");
});
