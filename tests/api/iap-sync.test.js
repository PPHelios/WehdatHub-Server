// tests/api/iap-sync.test.js — POST /api/v1/plan/iap-sync auth, blocked lone trial_team unlock,
// Play <6h renewal-pending soft-check, and hourly store_reconcile job.
"use strict";

jest.mock("../../lib/whatsapp", () => require("../harness/fake-whatsapp"));
jest.mock("../../lib/telegram", () => require("../harness/fake-telegram"));
jest.mock("../../lib/ai", () => require("../harness/fake-ai"));
jest.mock("../../lib/supabase", () => require("../harness/fake-supabase"));
jest.mock("../../lib/rateLimit", () => ({ ...jest.requireActual("../../lib/rateLimit"), apiGate: async () => true }));

const request = require("supertest");
const { createHarness, closeHarness } = require("../harness/app");
const WebAuth = require("../../lib/webAuth");
const { resetConfig } = require("../../config");
const StoreBilling = require("../../services/storeBilling");
const Billing = require("../../services/billing");

jest.setTimeout(60000);

let h;
let savedSecret;
let origFetch;

async function tokenFor(brokerId) {
  const [row] = await h.query("SELECT * FROM brokers WHERE id = $1", [brokerId]);
  const code = await WebAuth.issueLoginCode(h.pool, { id: row.id, agency_id: row.agency_id });
  const res = await request(h.app.app).post("/api/v1/auth/code/verify").send({ phone: row.phone_number, code });
  return res.body.token;
}

async function seedOwner(slug, { plan = "trial_team", trialDaysAgo = 30, paidUntil = null, pilot = false, extraBroker = false } = {}) {
  const trialEnd = new Date(Date.now() - trialDaysAgo * 86400000).toISOString();
  const { rows: [ag] } = await h.pool.query(
    `INSERT INTO agencies (name, slug, approval, plan, trial_ends_at, paid_until, pilot)
     VALUES ($1, $2, 'approved', $3, $4, $5, $6) RETURNING id`,
    [`Sync ${slug}`, slug, plan, trialEnd, paidUntil, pilot]
  );
  const phone = `2010${String(Math.floor(Math.random() * 90000000 + 10000000))}`;
  const { rows: [owner] } = await h.pool.query(
    `INSERT INTO brokers (agency_id, name, phone_number, role, is_active, preferred_lang)
     VALUES ($1, 'Owner', $2, 'owner', true, 'en') RETURNING id`,
    [ag.id, phone]
  );
  let memberId = null;
  if (extraBroker) {
    const p2 = `2011${String(Math.floor(Math.random() * 90000000 + 10000000))}`;
    const { rows: [m] } = await h.pool.query(
      `INSERT INTO brokers (agency_id, name, phone_number, role, is_active, preferred_lang)
       VALUES ($1, 'Broker', $2, 'broker', true, 'en') RETURNING id`,
      [ag.id, p2]
    );
    memberId = m.id;
  }
  return { agencyId: ag.id, ownerId: owner.id, memberId, token: await tokenFor(owner.id) };
}

beforeAll(async () => {
  origFetch = globalThis.fetch;
  savedSecret = process.env.REVENUECAT_SECRET_KEY;
  process.env.REVENUECAT_SECRET_KEY = "sk_sync_test";
  resetConfig();
  h = await createHarness();
});

afterAll(async () => {
  globalThis.fetch = origFetch;
  if (savedSecret === undefined) delete process.env.REVENUECAT_SECRET_KEY; else process.env.REVENUECAT_SECRET_KEY = savedSecret;
  resetConfig();
  await closeHarness();
});

afterEach(() => {
  globalThis.fetch = origFetch;
});

test("rejects signed-out (401), non-owner (403), unconfigured (503), closed (409), and multi-seat/pilot (409)", async () => {
  expect((await request(h.app.app).post("/api/v1/plan/iap-sync").send({})).status).toBe(401);

  const multi = await seedOwner("multi", { extraBroker: true });
  const mTok = await tokenFor(multi.memberId);
  expect((await request(h.app.app).post("/api/v1/plan/iap-sync").set("Authorization", `Bearer ${mTok}`).send({})).status).toBe(403);
  expect((await request(h.app.app).post("/api/v1/plan/iap-sync").set("Authorization", `Bearer ${multi.token}`).send({})).status).toBe(409);

  const pilot = await seedOwner("pilot-sync", { pilot: true });
  expect((await request(h.app.app).post("/api/v1/plan/iap-sync").set("Authorization", `Bearer ${pilot.token}`).send({})).status).toBe(409);

  const closed = await seedOwner("closed-sync");
  await h.query("INSERT INTO account_deletion_requests (agency_id, scope, source, confirmed_at) VALUES ($1, 'agency', 'app', NOW())", [closed.agencyId]);
  expect((await request(h.app.app).post("/api/v1/plan/iap-sync").set("Authorization", `Bearer ${closed.token}`).send({})).status).toBe(409);

  // Unconfigured secretKey -> 503 iap_unavailable
  const lone = await seedOwner("unconf");
  delete process.env.REVENUECAT_SECRET_KEY;
  resetConfig();
  const r503 = await request(h.app.app).post("/api/v1/plan/iap-sync").set("Authorization", `Bearer ${lone.token}`).send({});
  expect(r503.status).toBe(503);
  expect(r503.body.error).toBe("iap_unavailable");
  process.env.REVENUECAT_SECRET_KEY = "sk_sync_test";
  resetConfig();
});

test("blocked lone trial_team owner passes planGuard.api, unlocks via RC snapshot, and ignores forged body", async () => {
  const lone = await seedOwner("blocked-lone-team", { plan: "trial_team", trialDaysAgo: 30 });
  const before = Billing.effectivePlan(await Billing.agencyRow(h.pool, lone.agencyId));
  expect(before.source).toBe("blocked");

  const exp = new Date(Date.now() + 30 * 86400000).toISOString();
  globalThis.fetch = async () => ({
    ok: true, status: 200, json: async () => ({
      subscriber: {
        entitlements: { solo_access: { product_identifier: "wehdathub_solo_monthly", expires_date: exp, purchase_date: new Date().toISOString() } },
        subscriptions: { wehdathub_solo_monthly: { store: "app_store", expires_date: exp, purchase_date: new Date().toISOString(), store_transaction_id: "sync_tx_1", is_sandbox: true } }
      }
    })
  });

  const res = await request(h.app.app)
    .post("/api/v1/plan/iap-sync")
    .set("Authorization", `Bearer ${lone.token}`)
    .send({ active: false });
  expect(res.status).toBe(200);
  expect(res.body.ok).toBe(true);
  expect(res.body.synced).toBe(true);
  expect(res.body.active).toBe(true);
  expect(res.body.sandbox).toBe(true);
  expect(res.body.allowance.source).toBe("paid");

  const ops = await h.query("SELECT operation_type, status FROM operation_logs WHERE agency_id = $1 AND operation_type = 'iap_sync'", [lone.agencyId]);
  expect(ops.length).toBeGreaterThanOrEqual(1);
});

test("handles RC 404, 503 upstream failure, Play <6h renewal-pending soft-check, and reconcileJob rate limit", async () => {
  const lone = await seedOwner("sync-edge", { plan: "trial", trialDaysAgo: 1 });

  globalThis.fetch = async () => ({ ok: false, status: 404 });
  const r404 = await request(h.app.app).post("/api/v1/plan/iap-sync").set("Authorization", `Bearer ${lone.token}`).send({});
  expect(r404.status).toBe(200);
  expect(r404.body).toMatchObject({ ok: true, synced: true, active: false, status: null });

  globalThis.fetch = async () => ({ ok: false, status: 503 });
  const r503 = await request(h.app.app).post("/api/v1/plan/iap-sync").set("Authorization", `Bearer ${lone.token}`).send({});
  expect(r503.status).toBe(503);
  expect(r503.body.error).toBe("iap_sync_failed");

  // Play <6h renewal-pending leaves paid_until/store_status unchanged.
  const now = new Date("2026-12-27T12:00:00Z");
  const twoHrsAgo = new Date(now.getTime() - 2 * 3600 * 1000);
  await h.query(
    `UPDATE agencies SET plan = 'solo', paid_until = $2, store_provider = 'play_store', store_status = 'active', store_auto_renew = true, store_expires_at = $2 WHERE id = $1`,
    [lone.agencyId, twoHrsAgo.toISOString()]
  );
  const rcCfg = { revenueCat: { secretKey: "sk", entitlementId: "solo_access", soloProductIds: ["wehdathub_solo_monthly"] } };
  const inactiveFetch = async () => ({ ok: true, status: 200, json: async () => ({ subscriber: { entitlements: {}, subscriptions: {} } }) });
  const pendingRes = await StoreBilling.syncAgencyFromRevenueCat(h.pool, lone.agencyId, { reason: "reconcile", config: rcCfg, fetchImpl: inactiveFetch, now });
  expect(pendingRes.status).toBe("active");

  // reconcileJob stops on 429 cleanly.
  let calls = 0;
  const r429 = async () => { calls++; return { ok: false, status: 429 }; };
  const jobOut = await StoreBilling.reconcileJob({ config: rcCfg, fetchImpl: r429 }).run({ pool: h.pool, now });
  expect(jobOut.counts.errors).toBe(1);
  expect(calls).toBe(1);
});
