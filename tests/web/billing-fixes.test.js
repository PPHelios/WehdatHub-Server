// tests/web/billing-fixes.test.js — Focused regression tests for subscription/payment/credits fixes on staging.
"use strict";

jest.mock("../../lib/whatsapp", () => require("../harness/fake-whatsapp"));
jest.mock("../../lib/ai", () => require("../harness/fake-ai"));
jest.mock("../../lib/supabase", () => require("../harness/fake-supabase"));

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
    expect(res.text).toContain('name="received" type="number" min="0" value="150"');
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
