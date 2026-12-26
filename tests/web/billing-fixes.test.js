// tests/web/billing-fixes.test.js — Focused regression tests for subscription/payment/credits fixes on staging.
"use strict";

jest.mock("../../lib/whatsapp", () => require("../harness/fake-whatsapp"));
jest.mock("../../lib/ai", () => require("../harness/fake-ai"));
jest.mock("../../lib/supabase", () => ({
  ...require("../harness/fake-supabase"),
  imageType: jest.requireActual("../../lib/supabase").imageType
}));

const { createHarness, closeHarness } = require("../harness/app");
const { signIn } = require("../harness/web");
const { resetConfig } = require("../../config");
const Billing = require("../../services/billing");
const Credits = require("../../services/credits");
const OwnerAgencies = require("../../services/ownerAgencies");

jest.setTimeout(90000);

const DAY = 86400000;
let h;

beforeEach(async () => {
  h = await createHarness();
  await h.query("UPDATE credit_plans SET seats = 20 WHERE id IN ('solo', 'team', 'office')");
  await Credits.refresh(h.pool);
  await h.seedBroker("owner");
  process.env.OWNER_BROKER_IDS = h.BROKERS.admin.id;
  resetConfig();
});

afterAll(async () => {
  delete process.env.OWNER_BROKER_IDS;
  resetConfig();
  await closeHarness();
});

describe("creditCycleStart (subscription anniversary)", () => {
  test("ties monthly reset to paid_until Cairo day-of-month and clamps short months", () => {
    const a15 = { pilot: false, plan: "team", paid_until: "2026-08-15T12:00:00Z" };
    // Before the 15th: cycle started on the 15th of the previous month.
    expect(Billing.creditCycleStart(a15, new Date("2026-07-10T10:00:00Z")).toISOString()).toBe("2026-06-14T21:00:00.000Z"); // 2026-06-15 00:00 Cairo (UTC+3)
    // On/after the 15th: cycle started on the 15th of the current month.
    expect(Billing.creditCycleStart(a15, new Date("2026-07-16T10:00:00Z")).toISOString()).toBe("2026-07-14T21:00:00.000Z"); // 2026-07-15 00:00 Cairo (UTC+3)
    // On the expiry day itself (before paid_until): stays in the ending cycle.
    expect(Billing.creditCycleStart(a15, new Date("2026-08-15T09:00:00Z")).toISOString()).toBe("2026-07-14T21:00:00.000Z");
    // Month-end clamping: anchor 31 in Feb 2026 (28 days, UTC+2 winter).
    const a31 = { pilot: false, plan: "team", paid_until: "2026-03-31T12:00:00Z" };
    expect(Billing.creditCycleStart(a31, new Date("2026-03-10T10:00:00Z")).toISOString()).toBe("2026-02-27T22:00:00.000Z"); // 2026-02-28 00:00 Cairo (UTC+2)
    // Non-paid returns null.
    expect(Billing.creditCycleStart({ pilot: true, plan: "office" }, new Date("2026-07-10T10:00:00Z"))).toBeNull();
  });
});

describe("multi-bundle carry-over and trial isolation", () => {
  test("carries unused prior-cycle bundle credits and adds current-cycle bundle in full", async () => {
    const agency = h.AGENCY_A;
    await h.query("UPDATE agencies SET pilot = false, plan = 'solo', paid_until = '2027-01-15T12:00:00Z' WHERE id = $1", [agency]);
    // Bundle 1 (1000) bought on Oct 26 (before Nov 15? Wait: cycleStart at Nov 20 is Nov 15 Cairo).
    await h.query("INSERT INTO payments (agency_id, kind, months, amount_egp, reference, status, bundle_id, confirmed_at, detail) VALUES ($1, 'credit_bundle', 1, 399, 'WH-B1', 'confirmed', 'large', '2026-10-26T10:00:00Z', '{\"credits\":1000}'::jsonb)", [agency]);
    // Bundle 2 (500) bought on Nov 18 (current cycle starting Nov 15).
    await h.query("INSERT INTO payments (agency_id, kind, months, amount_egp, reference, status, bundle_id, confirmed_at, detail) VALUES ($1, 'credit_bundle', 1, 229, 'WH-B2', 'confirmed', 'medium', '2026-11-18T10:00:00Z', '{\"credits\":500}'::jsonb)", [agency]);
    // Prior cycle (Oct 15..Nov 15): used 450 on Solo (400) -> eats 50 from Bundle 1, leaving 950 + 500 = 1450.
    for (let i = 0; i < 450; i++) {
      await h.query("INSERT INTO operation_logs (agency_id, operation_type, status, model_used, created_at) VALUES ($1, 'listing_extraction', 'success', 'm', '2026-10-28T10:00:00Z')", [agency]);
    }
    const pool = await Credits.poolFor(h.pool, agency, "solo", {
      now: new Date("2026-11-20T10:00:00Z"),
      cycleStart: new Date("2026-11-14T22:00:00Z"),
      prevCycleStart: new Date("2026-10-14T21:00:00Z")
    });
    expect(pool).toMatchObject({ plan: 400, bundles: 1450, total: 1850 });
  });

  test("never double-deducts bundle credits during a trial spanning a month boundary", async () => {
    const agency = h.AGENCY_A;
    await h.query("UPDATE agencies SET pilot = false, plan = 'trial', paid_until = NULL, trial_ends_at = '2026-11-10T10:00:00Z', signed_up_at = '2026-10-27T10:00:00Z' WHERE id = $1", [agency]);
    await h.query("INSERT INTO payments (agency_id, kind, months, amount_egp, reference, status, bundle_id, confirmed_at, detail) VALUES ($1, 'credit_bundle', 1, 99, 'WH-TB1', 'confirmed', 'small', '2026-10-28T10:00:00Z', '{\"credits\":200}'::jsonb)", [agency]);
    for (let i = 0; i < 120; i++) {
      await h.query("INSERT INTO operation_logs (agency_id, operation_type, status, model_used, created_at) VALUES ($1, 'listing_extraction', 'success', 'm', '2026-10-29T10:00:00Z')", [agency]);
    }
    const pool = await Credits.poolFor(h.pool, agency, "trial", { now: new Date("2026-11-05T10:00:00Z"), baseCredits: 80, isTrial: true });
    expect(pool.bundles).toBe(200);
  });
});

describe("strict integer parsing, free credit request cap, and owner decision notice", () => {
  test("rejects 1e3, negatives, and decimals in savePlans / saveBundles", async () => {
    const body = {};
    for (const b of await Credits.bundles(h.pool)) {
      Object.assign(body, { [`b_${b.id}_name_ar`]: b.name_ar, [`b_${b.id}_name_en`]: b.name_en, [`b_${b.id}_price`]: b.price_egp, [`b_${b.id}_credits`]: b.credits, [`b_${b.id}_active`]: "on" });
    }
    expect(await Credits.saveBundles(h.pool, { ...body, b_small_price: "1e3" })).toMatchObject({ error: "bundle", id: "small" });
    expect(await Credits.saveBundles(h.pool, { ...body, b_small_price: "-50" })).toMatchObject({ error: "bundle", id: "small" });
    expect(await Credits.saveBundles(h.pool, { ...body, b_small_price: "99.5" })).toMatchObject({ error: "bundle", id: "small" });
  });

  test("caps free credit requests at 1 open and 10,000 credits, and notifies managers when decided", async () => {
    const owner = h.BROKERS.owner;
    expect(await Credits.requestMore(h.pool, owner, { credits: 10001 })).toEqual({ error: "credits" });
    const first = await Credits.requestMore(h.pool, owner, { credits: 500, note: "campaign" });
    expect(first.ok).toBe(true);
    expect(await Credits.requestMore(h.pool, owner, { credits: 200 })).toEqual({ error: "too_many" });

    const boss = await signIn(h, "admin");
    const res = await boss.agent.post(`/app/owner/credit-requests/${first.request.id}`).type("form").send({ _csrf: boss.csrf, decision: "approve", credits: "300" });
    expect(res.status).toBe(200);
    const notices = await h.query("SELECT title FROM notifications WHERE agency_id = $1 AND kind = 'manager_alert' AND title LIKE '%300%'", [h.AGENCY_A]);
    expect(notices.length).toBeGreaterThan(0);
  });
});

describe("money tab short payment, extend idempotency, and upgrade form isolation", () => {
  test("short_amount 422 preserves typed received amount in pendingCard and exposes data-confirm-amount", async () => {
    await h.query("UPDATE agencies SET pilot = false, plan = 'solo', paid_until = $2 WHERE id = $1", [h.AGENCY_A, new Date(Date.now() + 20 * DAY).toISOString()]);
    const { payment } = await Billing.requestPayment(h.pool, h.BROKERS.owner, { kind: "plan", plan: "solo", months: 1 });
    const boss = await signIn(h, "admin");
    const res = await boss.agent.post(`/app/owner/payments/${payment.id}/confirm`).type("form").send({ _csrf: boss.csrf, received: "150" });
    expect(res.status).toBe(422);
    expect(res.text).toContain('name="received" type="number" min="1" value="150"');
    expect(res.text).toContain(`data-confirm-amount="${payment.amount_egp.toLocaleString("en-US")}"`);
    const okRes = await boss.agent.post(`/app/owner/payments/${payment.id}/confirm`).type("form").send({ _csrf: boss.csrf, received: "150", short: "1" });
    expect(okRes.status).toBe(200);
    expect((await h.query("SELECT received_egp FROM payments WHERE id = $1", [payment.id]))[0].received_egp).toBe(150);
  });

  test("extendPaid redirects 303 and deduplicates identical extension within 30 seconds", async () => {
    await h.query("UPDATE agencies SET pilot = false, plan = 'solo', paid_until = '2026-07-01T00:00:00Z' WHERE id = $1", [h.AGENCY_A]);
    const boss = await signIn(h, "admin");
    const res = await boss.agent.post(`/app/owner/agencies/${h.AGENCY_A}/extend`).type("form").send({ _csrf: boss.csrf, months: "2", amount: "400" }).redirects(0);
    expect(res.status).toBe(303);
    const r1 = await OwnerAgencies.extend(h.pool, h.BROKERS.admin, h.AGENCY_A, { months: 1, amount: 200 });
    const r2 = await OwnerAgencies.extend(h.pool, h.BROKERS.admin, h.AGENCY_A, { months: 1, amount: 200 });
    expect(r1.ok).toBe(true);
    expect(r2.duplicate).toBe(true);
    expect(r2.payment.id).toBe(r1.payment.id);
  });

  test("billing page renders proof-sent notice with update form and cancel button, plus polish checks", async () => {
    await h.query("UPDATE agencies SET pilot = false, plan = 'solo', paid_until = $2 WHERE id = $1", [h.AGENCY_A, new Date(Date.now() + 20 * DAY).toISOString()]);
    const { payment } = await Billing.requestPayment(h.pool, h.BROKERS.owner, { kind: "plan", plan: "solo", months: 1 });
    await Billing.submitProof(h.pool, h.BROKERS.owner, payment.id, { reference: "INSTA-99" });
    const o = await signIn(h, "owner");
    await h.query("UPDATE credit_plans SET seats = 1 WHERE id = 'solo'");
    await Credits.refresh(h.pool);
    const page = await o.agent.get("/app/billing?lang=en");
    expect(page.text).toContain("data-proof-sent");
    expect(page.text).toContain("<details><summary>Update transfer reference or screenshot</summary>");
    expect(page.text).toContain(`/app/plan/payments/${payment.id}/cancel`);
    expect(page.text).toContain("1 user</li>");
    expect(page.text).toContain('data-label="Credit top-up"');
    expect(page.text).not.toContain("data-credit-request");
  });
});

describe("billing readiness fixes (BILL-01..04, BILL-07)", () => {
  test("confirmPayment rejects non-numeric/missing id cleanly and checks short_amount inside the transaction", async () => {
    expect(await Billing.confirmPayment(h.pool, "not-a-number")).toEqual({ error: "not_found" });
    expect(await Billing.confirmPayment(h.pool, 999999)).toEqual({ error: "not_found" });
    await h.query("UPDATE agencies SET pilot = false, plan = 'solo', paid_until = $2 WHERE id = $1", [h.AGENCY_A, new Date(Date.now() + 20 * DAY).toISOString()]);
    const { payment } = await Billing.requestPayment(h.pool, h.BROKERS.owner, { kind: "plan", plan: "solo", months: 1 });
    const res = await Billing.confirmPayment(h.pool, payment.id, { received: "50" });
    expect(res).toMatchObject({ error: "short_amount", payment: { id: payment.id } });
    expect((await h.query("SELECT status FROM payments WHERE id = $1", [payment.id]))[0].status).toBe("pending");
  });

  test("OwnerAgencies.list reports received_egp for short-confirmed payments", async () => {
    await h.query("UPDATE agencies SET pilot = false, plan = 'solo', paid_until = $2 WHERE id = $1", [h.AGENCY_A, new Date(Date.now() + 20 * DAY).toISOString()]);
    const { payment } = await Billing.requestPayment(h.pool, h.BROKERS.owner, { kind: "plan", plan: "solo", months: 1 });
    await Billing.confirmPayment(h.pool, payment.id, { received: "123", allowShort: true });
    const row = (await OwnerAgencies.list(h.pool)).find((a) => a.id === h.AGENCY_A);
    expect(row.paid_egp).toBe(123);
  });

  test("credit_grants follow the subscription cycle anniversary instead of calendar month", async () => {
    const agency = h.AGENCY_A;
    await h.query("UPDATE agencies SET pilot = false, plan = 'solo', paid_until = '2026-12-15T12:00:00Z' WHERE id = $1", [agency]);
    await h.query("INSERT INTO credit_grants (agency_id, month, credits, note, created_at) VALUES ($1, '2026-11', 200, 'mid-cycle', '2026-11-28T10:00:00Z')", [agency]);
    // Dec 5 (still inside Nov 15 - Dec 15 cycle): grant is counted.
    const dec5 = new Date("2026-12-05T10:00:00Z");
    const cycleNov = Billing.creditCycleStart({ pilot: false, plan: "solo", paid_until: "2026-12-15T12:00:00Z" }, dec5);
    expect((await Credits.poolFor(h.pool, agency, "solo", { now: dec5, cycleStart: cycleNov })).grants).toBe(200);
    // Dec 15 (new cycle Dec 15 - Jan 15): grant drops cleanly.
    const dec15 = new Date("2026-12-15T13:00:00Z");
    const cycleDec = Billing.creditCycleStart({ pilot: false, plan: "solo", paid_until: "2027-01-15T12:00:00Z" }, dec15);
    expect((await Credits.poolFor(h.pool, agency, "solo", { now: dec15, cycleStart: cycleDec })).grants).toBe(0);
  });

  test("GET /api/v1/platform/payments/:id/proof guards access and sends nosniff + no-store", async () => {
    const http = require("supertest");
    const WebAuth = require("../../lib/webAuth");
    const tokenFor = async (who) => {
      const b = h.BROKERS[who];
      const code = await WebAuth.issueLoginCode(h.pool, { id: b.id, agency_id: b.agency_id });
      const res = await http(h.app.app).post("/api/v1/auth/code/verify").send({ phone: b.phone, code });
      return res.body.token;
    };
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
    await h.query("UPDATE agencies SET pilot = false, plan = 'solo', paid_until = $2 WHERE id = $1", [h.AGENCY_A, new Date(Date.now() + 20 * DAY).toISOString()]);
    const { payment } = await Billing.requestPayment(h.pool, h.BROKERS.owner, { kind: "plan", plan: "solo", months: 1 });
    await Billing.submitProof(h.pool, h.BROKERS.owner, payment.id, { file: { mimetype: "image/png", buffer: png } });
    // Unauthenticated -> 401
    expect((await http(h.app.app).get(`/api/v1/platform/payments/${payment.id}/proof`)).status).toBe(401);
    // Non-platform-owner -> 404 (matches platform middleware)
    const brokerTok = await tokenFor("broker");
    expect((await http(h.app.app).get(`/api/v1/platform/payments/${payment.id}/proof`).set("Authorization", `Bearer ${brokerTok}`)).status).toBe(404);
    // Platform owner -> 200 with nosniff and private, no-store
    const ownerTok = await tokenFor("admin");
    const ok = await http(h.app.app).get(`/api/v1/platform/payments/${payment.id}/proof`).set("Authorization", `Bearer ${ownerTok}`);
    expect(ok.status).toBe(200);
    expect(ok.headers["x-content-type-options"]).toBe("nosniff");
    expect(ok.headers["cache-control"]).toBe("private, no-store");
    expect(ok.headers["content-type"]).toContain("image/png");
    expect(Buffer.from(ok.body)).toEqual(png);
  });

  test("BILL-10: reopenPayment rejects invalid ids and blocks a second pending plan payment", async () => {
    await h.query("UPDATE agencies SET pilot = false, plan = 'solo', paid_until = $2 WHERE id = $1", [h.AGENCY_A, new Date(Date.now() + 20 * DAY).toISOString()]);
    expect(await Billing.reopenPayment(h.pool, "bad-id")).toEqual({ error: "not_expired" });
    const first = (await Billing.requestPayment(h.pool, h.BROKERS.owner, { kind: "plan", plan: "solo", months: 1 })).payment;
    await Billing.expirePayments(h.pool, { agencyId: h.AGENCY_A, now: new Date(Date.now() + 8 * DAY) });
    const second = (await Billing.requestPayment(h.pool, h.BROKERS.owner, { kind: "plan", plan: "solo", months: 1 })).payment;
    expect(await Billing.reopenPayment(h.pool, first.id)).toEqual({ error: "plan_pending" });
    await Billing.cancelPayment(h.pool, second.id);
    expect(await Billing.reopenPayment(h.pool, first.id)).toMatchObject({ ok: true, payment: { status: "pending" } });
  });

  test("BILL-11: Referrals.link rejects circular referrals", async () => {
    const Referrals = require("../../services/referrals");
    const codeA = await Referrals.codeOf(h.pool, h.AGENCY_A);
    const codeB = await Referrals.codeOf(h.pool, h.AGENCY_B);
    await h.query("UPDATE agencies SET pilot = false WHERE id IN ($1, $2)", [h.AGENCY_A, h.AGENCY_B]);
    expect(await Referrals.link(h.pool, h.AGENCY_B, codeA)).toMatchObject({ ok: true });
    expect(await Referrals.link(h.pool, h.AGENCY_A, codeB)).toEqual({ error: "self" });
  });

  test("BILL-12 & T3-09: confirmPayment rejects expired lock_until and caps Founding Partner manual lock_before to first 12m payment", async () => {
    const now = new Date();
    await h.query(
      "UPDATE agencies SET pilot = false, plan = 'team', paid_until = $2, founding_partner = true, locked_prices = $3::jsonb, lock_until = $4 WHERE id = $1",
      [h.AGENCY_A, new Date(now.getTime() + 10 * DAY).toISOString(), JSON.stringify({ team: { 1: 400 } }), new Date(now.getTime() - DAY).toISOString()]
    );
    const { rows: [expiredLockPay] } = await h.pool.query(
      "INSERT INTO payments (agency_id, kind, plan, months, amount_egp, reference, detail) VALUES ($1, 'plan', 'team', 1, 400, 'WH-LOCKEX', '{\"locked\":true}'::jsonb) RETURNING id",
      [h.AGENCY_A]
    );
    expect(await Billing.confirmPayment(h.pool, expiredLockPay.id, { now })).toEqual({ error: "lock_gone" });
    await h.query("DELETE FROM payments WHERE id = $1", [expiredLockPay.id]);

    // First 12-month payment under active manual lock -> lock_before is 24 months.
    await h.query("UPDATE agencies SET paid_until = $2, locked_prices = $3::jsonb, lock_until = $4, price_lock_manual = true WHERE id = $1", [
      h.AGENCY_A,
      new Date(now.getTime() + 10 * DAY).toISOString(),
      JSON.stringify({ team: { 12: 4000 } }),
      new Date(now.getTime() + 180 * DAY).toISOString()
    ]);
    await Billing.setPriceLock(h.pool, h.BROKERS.admin, h.AGENCY_A, true, { now });
    const p1 = (await Billing.requestPayment(h.pool, h.BROKERS.owner, { kind: "plan", plan: "team", months: 12 }, { now })).payment;
    await Billing.confirmPayment(h.pool, p1.id, { now });
    const [a1] = await h.query("SELECT paid_until, lock_before FROM agencies WHERE id = $1", [h.AGENCY_A]);
    const months1 = Math.round((new Date(a1.lock_before.until) - new Date(now.getTime() + 10 * DAY)) / (30.4375 * DAY));
    expect(months1).toBeGreaterThanOrEqual(23);
    expect(months1).toBeLessThanOrEqual(25);

    // Second 12-month payment under active manual lock -> lock_before is 12 months (not 24).
    const later = new Date(new Date(a1.paid_until).getTime() - 5 * DAY);
    await h.query("UPDATE agencies SET lock_until = $2, price_lock_manual = true WHERE id = $1", [h.AGENCY_A, new Date(later.getTime() + 180 * DAY).toISOString()]);
    const p2 = (await Billing.requestPayment(h.pool, h.BROKERS.owner, { kind: "plan", plan: "team", months: 12 }, { now: later })).payment;
    await Billing.confirmPayment(h.pool, p2.id, { now: later });
    const [a2] = await h.query("SELECT lock_before FROM agencies WHERE id = $1", [h.AGENCY_A]);
    const months2 = Math.round((new Date(a2.lock_before.until) - new Date(a1.paid_until)) / (30.4375 * DAY));
    expect(months2).toBeGreaterThanOrEqual(11);
    expect(months2).toBeLessThanOrEqual(13);
  });
});
