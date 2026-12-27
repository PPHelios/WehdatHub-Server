// tests/unit/store-billing-helpers.test.js — RevenueCat auth verification, pricing math, product/ref helpers, and REST client.
"use strict";

const crypto = require("crypto");
const {
  normalizeProductId,
  normalizeStore,
  storeReference,
  verifyWebhookAuth,
  extractCandidateAgencyIds,
  computeAmountsEgp,
  fetchSubscriber
} = require("../../services/storeBilling");

test("normalizeProductId strips Google Play basePlan suffix and normalizeStore maps identifiers", () => {
  expect(normalizeProductId("wehdathub_solo_monthly:monthly")).toBe("wehdathub_solo_monthly");
  expect(normalizeProductId("wehdathub_solo_monthly")).toBe("wehdathub_solo_monthly");
  expect(normalizeStore("APP_STORE")).toBe("app_store");
  expect(normalizeStore("play_store")).toBe("play_store");
  expect(normalizeStore("stripe")).toBeNull();
});

test("storeReference is deterministic and matches RC-<14 upper hex>", () => {
  const r1 = storeReference("app_store", "tx_123");
  const r2 = storeReference("app_store", "tx_123");
  const r3 = storeReference("play_store", "tx_123");
  expect(r1).toBe(r2);
  expect(r1).not.toBe(r3);
  expect(r1).toMatch(/^RC-[0-9A-F]{14}$/);
  expect(r1).toHaveLength(17);
});

test("verifyWebhookAuth enforces fail-closed dual-layer auth and raw-body HMAC with 300s replay window", () => {
  const nowSec = Math.floor(1766840000);
  const nowMs = nowSec * 1000;
  const rawBody = Buffer.from('{ "event": { "id": "ev1" } }', "utf8");
  const secret = "hmac_test_secret";
  const sign = (t, buf = rawBody) =>
    `t=${t},v1=${crypto.createHmac("sha256", secret).update(`${t}.${buf.toString("utf8")}`).digest("hex")}`;
  const req = (headers = {}, buf = rawBody) => ({
    headers,
    get: (k) => headers[k.toLowerCase()],
    rawBody: buf
  });

  // Disabled (neither configured)
  expect(verifyWebhookAuth(req(), { revenueCat: {} }, nowMs)).toEqual({ ok: false, status: 503, reason: "disabled" });

  // Auth only
  const authCfg = { revenueCat: { webhookAuth: "Bearer tok" } };
  expect(verifyWebhookAuth(req(), authCfg, nowMs).status).toBe(401);
  expect(verifyWebhookAuth(req({ authorization: "Bearer wrong" }), authCfg, nowMs).status).toBe(401);
  expect(verifyWebhookAuth(req({ authorization: "Bearer tok" }), authCfg, nowMs)).toEqual({ ok: true });

  // HMAC only
  const hmacCfg = { revenueCat: { webhookHmacSecret: secret } };
  expect(verifyWebhookAuth(req(), hmacCfg, nowMs).status).toBe(401);
  expect(verifyWebhookAuth(req({ "x-revenuecat-webhook-signature": sign(nowSec - 301) }), hmacCfg, nowMs).reason).toBe("stale_sig");
  expect(verifyWebhookAuth(req({ "x-revenuecat-webhook-signature": sign(nowSec) }, Buffer.from('{"event":{"id":"ev1"}}')), hmacCfg, nowMs).reason).toBe("bad_sig");
  expect(verifyWebhookAuth(req({ "x-revenuecat-webhook-signature": sign(nowSec) }), hmacCfg, nowMs)).toEqual({ ok: true });

  // Both auth + HMAC
  const bothCfg = { revenueCat: { webhookAuth: "Bearer tok", webhookHmacSecret: secret } };
  expect(verifyWebhookAuth(req({ authorization: "Bearer tok" }), bothCfg, nowMs).status).toBe(401);
  expect(verifyWebhookAuth(req({ "x-revenuecat-webhook-signature": sign(nowSec) }), bothCfg, nowMs).status).toBe(401);
  expect(verifyWebhookAuth(req({ authorization: "Bearer tok", "x-revenuecat-webhook-signature": sign(nowSec) }), bothCfg, nowMs)).toEqual({ ok: true });
});

test("extractCandidateAgencyIds strips anonymous IDs and deduplicates valid UUIDs", () => {
  const id = "11111111-1111-1111-1111-111111111111";
  const id2 = "22222222-2222-2222-2222-222222222222";
  expect(extractCandidateAgencyIds({
    app_user_id: "$RCAnonymousID:abc",
    original_app_user_id: id.toUpperCase(),
    aliases: [id, "not-a-uuid", id2]
  })).toEqual([id, id2]);
});

test("computeAmountsEgp handles sandbox, EGP VAT/commission, USD FX, and fallback", () => {
  expect(computeAmountsEgp({ environment: "SANDBOX", currency: "EGP", price_in_purchased_currency: 299.99 })).toMatchObject({
    amountEgp: 0, receivedEgp: 0, estimated: false
  });
  expect(computeAmountsEgp({
    environment: "PRODUCTION",
    currency: "EGP",
    price_in_purchased_currency: 299.99,
    tax_percentage: 0.14,
    commission_percentage: 0.15
  })).toMatchObject({ amountEgp: 300, receivedEgp: 224, estimated: false });
  expect(computeAmountsEgp({ environment: "PRODUCTION", currency: "USD", price: 6.0 }, 60)).toMatchObject({
    amountEgp: 360, estimated: false
  });
  expect(computeAmountsEgp({ environment: "PRODUCTION" })).toMatchObject({ amountEgp: 299, estimated: true });
});

test("fetchSubscriber handles 200, 404, 429, 500, and timeout", async () => {
  const cfg = { revenueCat: { secretKey: "sk_test", apiBaseUrl: "https://api.rc.test", syncTimeoutMs: 1000 } };
  expect(await fetchSubscriber("a", cfg, { fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({ subscriber: { entitlements: {} } }) }) }))
    .toEqual({ ok: true, found: true, subscriber: { entitlements: {} } });
  expect(await fetchSubscriber("a", cfg, { fetchImpl: async () => ({ ok: false, status: 404 }) }))
    .toEqual({ ok: true, found: false, subscriber: null });
  expect(await fetchSubscriber("a", cfg, { fetchImpl: async () => ({ ok: false, status: 429 }) }))
    .toEqual({ ok: false, status: 429, error: "http_429" });
  expect(await fetchSubscriber("a", cfg, { fetchImpl: async () => ({ ok: false, status: 500 }) }))
    .toEqual({ ok: false, status: 500, error: "http_500" });
  expect(await fetchSubscriber("a", cfg, { fetchImpl: async () => { const e = new Error("aborted"); e.name = "TimeoutError"; throw e; } }))
    .toEqual({ ok: false, status: 503, error: "timeout" });
});
