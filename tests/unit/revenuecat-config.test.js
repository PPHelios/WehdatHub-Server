// tests/unit/revenuecat-config.test.js — RevenueCat optional config, public /api/v1/config exposure, IAP usage events, and error texts.
"use strict";

const request = require("supertest");
const { loadConfig } = require("../../config");
const UsageLog = require("../../lib/usageLog");
const ErrorText = require("../../lib/errorText");
const { createHarness, closeHarness } = require("../harness/app");

jest.setTimeout(60000);

const minimalProdEnv = {
  NODE_ENV: "production",
  DATABASE_URL: "postgres://user:pass@localhost:5432/wehdathub",
  WHATSAPP_APP_SECRET: "s",
  WHATSAPP_VERIFY_TOKEN: "v",
  WHATSAPP_ACCESS_TOKEN: "a",
  WHATSAPP_PHONE_NUMBER_ID: "123",
  GEMINI_API_KEY: "g",
  PUBLIC_BASE_URL: "https://wehdathub.com",
  WEB_PUSH_PUBLIC_KEY: "pub",
  WEB_PUSH_PRIVATE_KEY: "priv",
  LEAD_HASH_KEY: "hash"
};

test("loadConfig succeeds in production with no RevenueCat vars and parses valid public keys only", () => {
  const cfg = loadConfig(minimalProdEnv);
  expect(cfg.revenueCat).toEqual({
    publicKeys: null,
    secretKey: null,
    webhookAuth: null,
    webhookHmacSecret: null,
    entitlementId: "solo_access",
    soloProductIds: ["wehdathub_solo_monthly"],
    apiBaseUrl: "https://api.revenuecat.com",
    syncTimeoutMs: 8000
  });

  expect(loadConfig({ ...minimalProdEnv, REVENUECAT_PUBLIC_KEYS: "not-json" }).revenueCat.publicKeys).toBeNull();
  expect(loadConfig({ ...minimalProdEnv, REVENUECAT_PUBLIC_KEYS: '{"ios":"appl_abc","android":"goog_xyz","extra":"drop"}' }).revenueCat.publicKeys).toEqual({
    ios: "appl_abc",
    android: "goog_xyz"
  });
});

test("GET /api/v1/config exposes only public RevenueCat keys and never secrets", async () => {
  const { resetConfig } = require("../../config");
  const prev = {
    pub: process.env.REVENUECAT_PUBLIC_KEYS,
    sec: process.env.REVENUECAT_SECRET_KEY,
    auth: process.env.REVENUECAT_WEBHOOK_AUTH,
    hmac: process.env.REVENUECAT_WEBHOOK_HMAC_SECRET
  };
  process.env.REVENUECAT_PUBLIC_KEYS = '{"ios":"appl_pub","android":"goog_pub"}';
  process.env.REVENUECAT_SECRET_KEY = "sk_secret";
  process.env.REVENUECAT_WEBHOOK_AUTH = "Bearer secret";
  process.env.REVENUECAT_WEBHOOK_HMAC_SECRET = "hmac_secret";
  resetConfig();
  const h = await createHarness();
  try {
    const res = await request(h.app.app).get("/api/v1/config");
    expect(res.status).toBe(200);
    expect(res.body.revenueCat).toEqual({ ios: "appl_pub", android: "goog_pub" });
    const raw = JSON.stringify(res.body);
    expect(raw).not.toContain("sk_secret");
    expect(raw).not.toContain("Bearer secret");
    expect(raw).not.toContain("hmac_secret");
  } finally {
    if (prev.pub === undefined) delete process.env.REVENUECAT_PUBLIC_KEYS; else process.env.REVENUECAT_PUBLIC_KEYS = prev.pub;
    if (prev.sec === undefined) delete process.env.REVENUECAT_SECRET_KEY; else process.env.REVENUECAT_SECRET_KEY = prev.sec;
    if (prev.auth === undefined) delete process.env.REVENUECAT_WEBHOOK_AUTH; else process.env.REVENUECAT_WEBHOOK_AUTH = prev.auth;
    if (prev.hmac === undefined) delete process.env.REVENUECAT_WEBHOOK_HMAC_SECRET; else process.env.REVENUECAT_WEBHOOK_HMAC_SECRET = prev.hmac;
    resetConfig();
    await closeHarness();
  }
});

test("UsageLog.cleanBatch accepts all 5 iap_* events", () => {
  const events = UsageLog.cleanBatch({
    events: [
      { event: "iap_purchase", ok: true, ms: 420, meta: { result: "activated" } },
      { event: "iap_offer_loaded", ok: true, ms: 100 },
      { event: "iap_restore", ok: true },
      { event: "iap_sync", ok: false, meta: { kind: "retry", reason: "503" } },
      { event: "iap_manage_tap", ok: true, meta: { kind: "app_store" } }
    ]
  });
  expect(events.map((e) => e.event)).toEqual([
    "iap_purchase",
    "iap_offer_loaded",
    "iap_restore",
    "iap_sync",
    "iap_manage_tap"
  ]);
});

test("ErrorText has bilingual localized sentences for IAP error codes without website mentions", () => {
  for (const [code, lang] of [
    ["store_managed", "en"],
    ["store_managed", "ar"],
    ["solo_only", "ar"],
    ["solo_only", "en"],
    ["iap_unavailable", "en"],
    ["iap_unavailable", "ar"],
    ["iap_sync_failed", "ar"],
    ["iap_sync_failed", "en"]
  ]) {
    const msg = ErrorText.of(code, lang);
    expect(typeof msg).toBe("string");
    expect(msg.length).toBeGreaterThan(5);
    expect(msg).not.toBe(code);
    expect(msg).not.toMatch(/website|الموقع/i);
  }
});
