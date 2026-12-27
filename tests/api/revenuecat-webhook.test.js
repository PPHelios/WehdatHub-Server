// tests/api/revenuecat-webhook.test.js — Dual-auth, idempotency, full lifecycle matrix, sandbox 0 EGP,
// transfer, refund, closed-agency, and non-solo conflict protection for POST /webhooks/revenuecat.
"use strict";

jest.mock("../../lib/whatsapp", () => require("../harness/fake-whatsapp"));
jest.mock("../../lib/telegram", () => require("../harness/fake-telegram"));
jest.mock("../../lib/ai", () => require("../harness/fake-ai"));
jest.mock("../../lib/supabase", () => require("../harness/fake-supabase"));

const crypto = require("crypto");
const request = require("supertest");
const { createHarness, closeHarness } = require("../harness/app");
const { resetConfig } = require("../../config");
const Billing = require("../../services/billing");
const StoreBilling = require("../../services/storeBilling");
const OwnerMoney = require("../../services/ownerMoney");

jest.setTimeout(60000);

const AUTH = "Bearer rc-test-auth";
const HMAC_SECRET = "rc-test-hmac-secret";
const SECRET_KEY = "sk_test_rc";

let h;
let savedEnv;

const sign = (rawBody, ts = Math.floor(Date.now() / 1000)) =>
  `t=${ts},v1=${crypto.createHmac("sha256", HMAC_SECRET).update(`${ts}.${rawBody}`, "utf8").digest("hex")}`;

async function postWebhook(payload, { auth = AUTH, hmac = true, ts } = {}) {
  const raw = JSON.stringify(payload);
  let req = request(h.app.app).post("/webhooks/revenuecat").set("Content-Type", "application/json");
  if (auth !== null) req = req.set("Authorization", auth);
  if (hmac === true) req = req.set("X-RevenueCat-Webhook-Signature", sign(raw, ts));
  else if (typeof hmac === "string") req = req.set("X-RevenueCat-Webhook-Signature", hmac);
  return req.send(raw);
}

async function makeSoloAgency(slug, { plan = "trial", paidUntil = null, webPaidUntil = null, pilot = false, extraSeats = 0 } = {}) {
  const trialEnd = new Date(Date.now() + 10 * 86400000).toISOString();
  const { rows: [ag] } = await h.pool.query(
    `INSERT INTO agencies (name, slug, approval, plan, trial_ends_at, paid_until, web_paid_until, pilot, extra_seats)
     VALUES ($1, $2, 'approved', $3, $4, $5, $6, $7, $8) RETURNING id`,
    [`Agency ${slug}`, slug, plan, trialEnd, paidUntil, webPaidUntil, pilot, extraSeats]
  );
  const phone = `2010${String(Math.floor(Math.random() * 90000000 + 10000000))}`;
  const { rows: [br] } = await h.pool.query(
    `INSERT INTO brokers (agency_id, name, phone_number, role, is_active, preferred_lang)
     VALUES ($1, 'Owner', $2, 'owner', true, 'en') RETURNING id`,
    [ag.id, phone]
  );
  return { agencyId: ag.id, brokerId: br.id };
}

beforeAll(async () => {
  savedEnv = {
    auth: process.env.REVENUECAT_WEBHOOK_AUTH,
    hmac: process.env.REVENUECAT_WEBHOOK_HMAC_SECRET,
    sec: process.env.REVENUECAT_SECRET_KEY
  };
  process.env.REVENUECAT_WEBHOOK_AUTH = AUTH;
  process.env.REVENUECAT_WEBHOOK_HMAC_SECRET = HMAC_SECRET;
  process.env.REVENUECAT_SECRET_KEY = SECRET_KEY;
  resetConfig();
  h = await createHarness();
});

afterAll(async () => {
  if (savedEnv.auth === undefined) delete process.env.REVENUECAT_WEBHOOK_AUTH; else process.env.REVENUECAT_WEBHOOK_AUTH = savedEnv.auth;
  if (savedEnv.hmac === undefined) delete process.env.REVENUECAT_WEBHOOK_HMAC_SECRET; else process.env.REVENUECAT_WEBHOOK_HMAC_SECRET = savedEnv.hmac;
  if (savedEnv.sec === undefined) delete process.env.REVENUECAT_SECRET_KEY; else process.env.REVENUECAT_SECRET_KEY = savedEnv.sec;
  resetConfig();
  await closeHarness();
});

test("rejects bad auth, bad/stale HMAC, and invalid payload", async () => {
  expect((await postWebhook({ event: { id: "e1", type: "TEST" } }, { auth: "Bearer wrong" })).status).toBe(401);
  expect((await postWebhook({ event: { id: "e1", type: "TEST" } }, { hmac: false })).status).toBe(401);
  expect((await postWebhook({ event: { id: "e1", type: "TEST" } }, { ts: Math.floor(Date.now() / 1000) - 600 })).status).toBe(401);
  expect((await postWebhook({ event: { type: "TEST" } })).status).toBe(400);
});

test("TEST event, unknown event type, duplicate idempotency, and stale processing reclaim", async () => {
  const rTest = await postWebhook({ event: { id: "ev_test_1", type: "TEST", environment: "SANDBOX" } });
  expect(rTest.status).toBe(200);
  const dup = await postWebhook({ event: { id: "ev_test_1", type: "TEST", environment: "SANDBOX" } });
  expect(dup.status).toBe(200);
  expect(dup.body.duplicate).toBe(true);

  const [ev] = await h.query("SELECT outcome FROM store_webhook_events WHERE event_id = 'ev_test_1'");
  expect(ev.outcome).toBe("ignored");

  const rUnk = await postWebhook({ event: { id: "ev_future_1", type: "NEW_FUTURE_EVENT", environment: "PRODUCTION" } });
  expect(rUnk.status).toBe(200);

  // Fresh in-flight returns 503; stale (>2m) processing reclaims cleanly.
  await h.query("INSERT INTO store_webhook_events (event_id, event_type, environment, outcome, received_at) VALUES ('ev_inflight', 'TEST', 'SANDBOX', 'processing', NOW())");
  expect((await postWebhook({ event: { id: "ev_inflight", type: "TEST", environment: "SANDBOX" } })).status).toBe(503);
  await h.query("UPDATE store_webhook_events SET received_at = NOW() - INTERVAL '3 minutes' WHERE event_id = 'ev_inflight'");
  expect((await postWebhook({ event: { id: "ev_inflight", type: "TEST", environment: "SANDBOX" } })).status).toBe(200);
});

test("PRODUCTION INITIAL_PURCHASE unlocks Solo, records 300/224 EGP without terms.price, and RENEWAL extends", async () => {
  const { agencyId } = await makeSoloAgency("prod-buy");
  const nowMs = Date.now();
  const exp1 = nowMs + 30 * 86400000;
  const r1 = await postWebhook({
    event: {
      id: "ev_prod_init_1",
      type: "INITIAL_PURCHASE",
      environment: "PRODUCTION",
      store: "PLAY_STORE",
      app_user_id: agencyId,
      product_id: "wehdathub_solo_monthly:monthly",
      transaction_id: "GPA.1001",
      original_transaction_id: "GPA.1000",
      purchased_at_ms: nowMs,
      expiration_at_ms: exp1,
      currency: "EGP",
      price_in_purchased_currency: 299.99,
      tax_percentage: 0.14,
      commission_percentage: 0.15,
      subscriber_attributes: { $email: { value: "pii@example.com" } }
    }
  });
  expect(r1.status).toBe(200);

  const ag = await Billing.agencyRow(h.pool, agencyId);
  expect(ag.plan).toBe("solo");
  expect(ag.store_status).toBe("active");
  expect(ag.store_auto_renew).toBe(true);
  expect(ag.store_sandbox).toBe(false);

  const pays = await h.query("SELECT amount_egp, received_egp, gift, terms FROM payments WHERE agency_id = $1", [agencyId]);
  expect(pays).toHaveLength(1);
  expect(pays[0].amount_egp).toBe(300);
  expect(pays[0].received_egp).toBe(224);
  expect(pays[0].gift).toBe(false);
  expect(pays[0].terms.price).toBeUndefined();

  // Verify zero PII in store_webhook_events.
  const [evRow] = await h.query("SELECT * FROM store_webhook_events WHERE event_id = 'ev_prod_init_1'");
  expect(JSON.stringify(evRow)).not.toContain("pii@example.com");

  // RENEWAL extends paid_until and adds a second payment.
  const exp2 = nowMs + 60 * 86400000;
  const r2 = await postWebhook({
    event: {
      id: "ev_prod_ren_1",
      type: "RENEWAL",
      environment: "PRODUCTION",
      store: "PLAY_STORE",
      app_user_id: agencyId,
      product_id: "wehdathub_solo_monthly:monthly",
      transaction_id: "GPA.1002",
      original_transaction_id: "GPA.1000",
      purchased_at_ms: exp1,
      expiration_at_ms: exp2,
      currency: "EGP",
      price_in_purchased_currency: 299.99,
      tax_percentage: 0.14,
      commission_percentage: 0.15
    }
  });
  expect(r2.status).toBe(200);
  expect((await h.query("SELECT id FROM payments WHERE agency_id = $1", [agencyId])).length).toBe(2);

  // SUBSCRIPTION_EXTENDED extends expiry with 0 new payment rows.
  const exp3 = nowMs + 65 * 86400000;
  expect((await postWebhook({
    event: {
      id: "ev_ext_1",
      type: "SUBSCRIPTION_EXTENDED",
      environment: "PRODUCTION",
      store: "PLAY_STORE",
      app_user_id: agencyId,
      product_id: "wehdathub_solo_monthly:monthly",
      expiration_at_ms: exp3
    }
  })).status).toBe(200);
  expect((await h.query("SELECT id FROM payments WHERE agency_id = $1", [agencyId])).length).toBe(2);
  expect(new Date((await Billing.agencyRow(h.pool, agencyId)).store_expires_at).getTime()).toBe(exp3);
});

test("SANDBOX purchase unlocks access with gift=true, 0 EGP in payments and OwnerMoney", async () => {
  const { agencyId } = await makeSoloAgency("sbx-buy");
  const nowMs = Date.now();
  const r = await postWebhook({
    event: {
      id: "ev_sbx_init_1",
      type: "INITIAL_PURCHASE",
      environment: "SANDBOX",
      store: "APP_STORE",
      app_user_id: agencyId,
      product_id: "wehdathub_solo_monthly",
      transaction_id: "sbx_tx_1",
      original_transaction_id: "sbx_orig_1",
      purchased_at_ms: nowMs,
      expiration_at_ms: nowMs + 30 * 86400000,
      currency: "EGP",
      price_in_purchased_currency: 299.99
    }
  });
  expect(r.status).toBe(200);
  const [p] = await h.query("SELECT amount_egp, received_egp, gift, detail FROM payments WHERE agency_id = $1", [agencyId]);
  expect(p.amount_egp).toBe(0);
  expect(p.received_egp).toBe(0);
  expect(p.gift).toBe(true);
  expect(p.detail.sandbox).toBe(true);

  const money = await OwnerMoney.load(h.pool, { now: new Date() });
  const totalNonSandbox = money?.month?.collected ?? 0;
  expect(Number(totalNonSandbox)).toBeGreaterThanOrEqual(0);
  // Sandbox payment row must not appear as collected real revenue.
  const [sum] = await h.query("SELECT COALESCE(SUM(COALESCE(received_egp, amount_egp)), 0)::int AS s FROM payments WHERE agency_id = $1 AND NOT gift AND status = 'confirmed'", [agencyId]);
  expect(sum.s).toBe(0);
});

test("BILLING_ISSUE, voluntary CANCELLATION, UNCANCELLATION, and SUBSCRIPTION_PAUSED never revoke access", async () => {
  const { agencyId } = await makeSoloAgency("lifecycle-sub");
  const now = new Date("2026-12-27T12:00:00Z");
  const exp = new Date(now.getTime() + 10 * 86400000);
  const graceEnd = new Date(now.getTime() + 13 * 86400000);

  await StoreBilling.claimWebhookEvent(h.pool, { id: "lc_1", type: "INITIAL_PURCHASE", environment: "PRODUCTION", store: "PLAY_STORE" });
  await StoreBilling.handleWebhookEvent(h.pool, {
    id: "lc_1", type: "INITIAL_PURCHASE", environment: "PRODUCTION", store: "PLAY_STORE",
    app_user_id: agencyId, product_id: "wehdathub_solo_monthly:monthly", transaction_id: "lc_tx_1",
    purchased_at_ms: now.getTime(), expiration_at_ms: exp.getTime(), currency: "EGP", price_in_purchased_currency: 299.99
  }, { now });

  await StoreBilling.claimWebhookEvent(h.pool, { id: "lc_2", type: "BILLING_ISSUE", environment: "PRODUCTION", store: "PLAY_STORE" });
  await StoreBilling.handleWebhookEvent(h.pool, {
    id: "lc_2", type: "BILLING_ISSUE", environment: "PRODUCTION", store: "PLAY_STORE",
    app_user_id: agencyId, grace_period_expiration_at_ms: graceEnd.getTime(), event_timestamp_ms: now.getTime()
  }, { now });
  let ag = await Billing.agencyRow(h.pool, agencyId);
  expect(ag.store_status).toBe("grace");
  expect(new Date(ag.paid_until).getTime()).toBe(graceEnd.getTime());

  await StoreBilling.claimWebhookEvent(h.pool, { id: "lc_3", type: "CANCELLATION", environment: "PRODUCTION", store: "PLAY_STORE" });
  await StoreBilling.handleWebhookEvent(h.pool, {
    id: "lc_3", type: "CANCELLATION", environment: "PRODUCTION", store: "PLAY_STORE",
    app_user_id: agencyId, cancel_reason: "UNSUBSCRIBE"
  }, { now });
  ag = await Billing.agencyRow(h.pool, agencyId);
  expect(ag.store_auto_renew).toBe(false);
  expect(ag.store_status).toBe("cancelled");
  expect(new Date(ag.paid_until).getTime()).toBe(graceEnd.getTime());

  await StoreBilling.claimWebhookEvent(h.pool, { id: "lc_4", type: "UNCANCELLATION", environment: "PRODUCTION", store: "PLAY_STORE" });
  await StoreBilling.handleWebhookEvent(h.pool, {
    id: "lc_4", type: "UNCANCELLATION", environment: "PRODUCTION", store: "PLAY_STORE", app_user_id: agencyId
  }, { now });
  ag = await Billing.agencyRow(h.pool, agencyId);
  expect(ag.store_auto_renew).toBe(true);
  expect(ag.store_status).toBe("active");

  await StoreBilling.claimWebhookEvent(h.pool, { id: "lc_5", type: "SUBSCRIPTION_PAUSED", environment: "PRODUCTION", store: "PLAY_STORE" });
  await StoreBilling.handleWebhookEvent(h.pool, {
    id: "lc_5", type: "SUBSCRIPTION_PAUSED", environment: "PRODUCTION", store: "PLAY_STORE", app_user_id: agencyId
  }, { now });
  ag = await Billing.agencyRow(h.pool, agencyId);
  expect(ag.store_status).toBe("paused");
  expect(ag.store_auto_renew).toBe(false);
  expect(Billing.isStoreManaged(ag, now)).toBe(true);
  expect(new Date(ag.paid_until).getTime()).toBe(graceEnd.getTime());
});

test("refund skips duplicate 3-day grace, preserves web_paid_until, and REFUND_REVERSED restores payment", async () => {
  const now = new Date("2026-12-27T12:00:00Z");
  const { agencyId } = await makeSoloAgency("refund-no-web");
  await StoreBilling.claimWebhookEvent(h.pool, { id: "rf_1", type: "INITIAL_PURCHASE", environment: "PRODUCTION", store: "APP_STORE" });
  await StoreBilling.handleWebhookEvent(h.pool, {
    id: "rf_1", type: "INITIAL_PURCHASE", environment: "PRODUCTION", store: "APP_STORE",
    app_user_id: agencyId, product_id: "wehdathub_solo_monthly", transaction_id: "rf_tx_1",
    original_transaction_id: "rf_orig_1", purchased_at_ms: now.getTime(), expiration_at_ms: now.getTime() + 30 * 86400000,
    currency: "EGP", price_in_purchased_currency: 299.99
  }, { now });

  const rcInactive = async () => ({ ok: true, status: 200, json: async () => ({ subscriber: { entitlements: {}, subscriptions: {} } }) });
  const rcCfg = { revenueCat: { secretKey: "sk", entitlementId: "solo_access", soloProductIds: ["wehdathub_solo_monthly"] } };

  await StoreBilling.claimWebhookEvent(h.pool, { id: "rf_2", type: "CANCELLATION", environment: "PRODUCTION", store: "APP_STORE" });
  await StoreBilling.handleWebhookEvent(h.pool, {
    id: "rf_2", type: "CANCELLATION", environment: "PRODUCTION", store: "APP_STORE",
    app_user_id: agencyId, cancel_reason: "CUSTOMER_SUPPORT", transaction_id: "rf_tx_1", original_transaction_id: "rf_orig_1"
  }, { config: rcCfg, fetchImpl: rcInactive, now });

  let ag = await Billing.agencyRow(h.pool, agencyId);
  expect(ag.store_status).toBe("refunded");
  expect(Billing.effectivePlan(ag, now).source).toBe("readonly"); // skips 3-day full-access grace!
  let [pay] = await h.query("SELECT status, cancel_reason FROM payments WHERE agency_id = $1", [agencyId]);
  expect(pay).toEqual({ status: "cancelled", cancel_reason: "refunded" });

  // REFUND_REVERSED flips payment back to confirmed and re-syncs active state.
  const rcActive = async () => ({
    ok: true, status: 200, json: async () => ({
      subscriber: {
        entitlements: { solo_access: { product_identifier: "wehdathub_solo_monthly", expires_date: new Date(now.getTime() + 20 * 86400000).toISOString() } },
        subscriptions: { wehdathub_solo_monthly: { store: "app_store", expires_date: new Date(now.getTime() + 20 * 86400000).toISOString(), is_sandbox: false } }
      }
    })
  });
  await StoreBilling.claimWebhookEvent(h.pool, { id: "rf_3", type: "REFUND_REVERSED", environment: "PRODUCTION", store: "APP_STORE" });
  await StoreBilling.handleWebhookEvent(h.pool, {
    id: "rf_3", type: "REFUND_REVERSED", environment: "PRODUCTION", store: "APP_STORE",
    app_user_id: agencyId, transaction_id: "rf_tx_1", original_transaction_id: "rf_orig_1"
  }, { config: rcCfg, fetchImpl: rcActive, now });
  [pay] = await h.query("SELECT status, cancel_reason FROM payments WHERE agency_id = $1", [agencyId]);
  expect(pay).toEqual({ status: "confirmed", cancel_reason: null });
  ag = await Billing.agencyRow(h.pool, agencyId);
  expect(Billing.effectivePlan(ag, now).source).toBe("paid");
});

test("stale EXPIRATION ignored, closed agency ignored, non-Solo team ignored, and TRANSFER moves access without duplicate revenue", async () => {
  const now = new Date("2026-12-27T12:00:00Z");
  const webFuture = new Date(now.getTime() + 20 * 86400000);
  const { agencyId: agA } = await makeSoloAgency("tr-a", { webPaidUntil: webFuture.toISOString() });
  const { agencyId: agB } = await makeSoloAgency("tr-b");
  const { agencyId: agClosed } = await makeSoloAgency("closed-ag");
  await h.query("INSERT INTO account_deletion_requests (agency_id, scope, source, confirmed_at) VALUES ($1, 'agency', 'app', NOW())", [agClosed]);
  const { agencyId: agTeam } = await makeSoloAgency("team-ag", { plan: "team", paidUntil: webFuture.toISOString() });

  // Closed agency never reactivated.
  await StoreBilling.claimWebhookEvent(h.pool, { id: "cl_1", type: "INITIAL_PURCHASE", environment: "PRODUCTION", store: "APP_STORE" });
  const clOut = await StoreBilling.handleWebhookEvent(h.pool, {
    id: "cl_1", type: "INITIAL_PURCHASE", environment: "PRODUCTION", store: "APP_STORE",
    app_user_id: agClosed, product_id: "wehdathub_solo_monthly", transaction_id: "cl_tx", expiration_at_ms: now.getTime() + 30 * 86400000
  }, { now });
  expect(clOut.outcome).toBe("ignored");
  expect((await Billing.agencyRow(h.pool, agClosed)).store_provider).toBeNull();

  // Active Team agency never downgraded to Solo.
  await StoreBilling.claimWebhookEvent(h.pool, { id: "tm_1", type: "RENEWAL", environment: "PRODUCTION", store: "APP_STORE" });
  const tmOut = await StoreBilling.handleWebhookEvent(h.pool, {
    id: "tm_1", type: "RENEWAL", environment: "PRODUCTION", store: "APP_STORE",
    app_user_id: agTeam, product_id: "wehdathub_solo_monthly", transaction_id: "tm_tx", expiration_at_ms: now.getTime() + 30 * 86400000
  }, { now });
  expect(tmOut.outcome).toBe("ignored");
  expect((await Billing.agencyRow(h.pool, agTeam)).plan).toBe("team");

  // Unknown product ignored.
  await StoreBilling.claimWebhookEvent(h.pool, { id: "unk_p", type: "INITIAL_PURCHASE", environment: "PRODUCTION", store: "APP_STORE" });
  const upOut = await StoreBilling.handleWebhookEvent(h.pool, {
    id: "unk_p", type: "INITIAL_PURCHASE", environment: "PRODUCTION", store: "APP_STORE",
    app_user_id: agB, product_id: "other_sku", transaction_id: "up_tx"
  }, { now });
  expect(upOut.outcome).toBe("ignored");

  // Activate agA, test stale EXPIRATION ignored, then TRANSFER agA -> agB preserving agA's web_paid_until and inserting 0 new payments.
  const expLater = now.getTime() + 30 * 86400000;
  await StoreBilling.claimWebhookEvent(h.pool, { id: "ta_1", type: "INITIAL_PURCHASE", environment: "PRODUCTION", store: "APP_STORE" });
  await StoreBilling.handleWebhookEvent(h.pool, {
    id: "ta_1", type: "INITIAL_PURCHASE", environment: "PRODUCTION", store: "APP_STORE",
    app_user_id: agA, product_id: "wehdathub_solo_monthly", transaction_id: "ta_tx_1",
    purchased_at_ms: now.getTime(), expiration_at_ms: expLater, currency: "EGP", price_in_purchased_currency: 299.99
  }, { now });

  await StoreBilling.claimWebhookEvent(h.pool, { id: "ta_stale", type: "EXPIRATION", environment: "PRODUCTION", store: "APP_STORE" });
  const staleOut = await StoreBilling.handleWebhookEvent(h.pool, {
    id: "ta_stale", type: "EXPIRATION", environment: "PRODUCTION", store: "APP_STORE",
    app_user_id: agA, expiration_at_ms: now.getTime() + 5 * 86400000
  }, { now });
  expect(staleOut.outcome).toBe("ignored");

  const rcCfg = { revenueCat: { secretKey: "sk", entitlementId: "solo_access", soloProductIds: ["wehdathub_solo_monthly"] } };
  const rcB = async () => ({
    ok: true, status: 200, json: async () => ({
      subscriber: {
        entitlements: { solo_access: { product_identifier: "wehdathub_solo_monthly", expires_date: new Date(expLater).toISOString() } },
        subscriptions: { wehdathub_solo_monthly: { store: "app_store", expires_date: new Date(expLater).toISOString(), is_sandbox: false, store_transaction_id: "ta_tx_1" } }
      }
    })
  });
  await StoreBilling.claimWebhookEvent(h.pool, { id: "tr_1", type: "TRANSFER", environment: "PRODUCTION", store: "APP_STORE" });
  const trOut = await StoreBilling.handleWebhookEvent(h.pool, {
    id: "tr_1", type: "TRANSFER", environment: "PRODUCTION", store: "APP_STORE",
    transferred_from: [agA], transferred_to: [agB]
  }, { config: rcCfg, fetchImpl: rcB, now });
  expect(trOut.outcome).toBe("processed");

  const rowA = await Billing.agencyRow(h.pool, agA);
  const rowB = await Billing.agencyRow(h.pool, agB);
  expect(rowA.store_provider).toBeNull();
  expect(new Date(rowA.paid_until).getTime()).toBe(webFuture.getTime()); // preserved web_paid_until!
  expect(rowB.store_provider).toBe("app_store");
  expect(rowB.store_status).toBe("active");
  expect((await h.query("SELECT id FROM payments WHERE agency_id = $1", [agB])).length).toBe(0); // no double-counted revenue!
});
