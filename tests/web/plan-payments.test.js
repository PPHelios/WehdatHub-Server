// tests/web/plan-payments.test.js — Stage 3: the payer reports or takes back a transfer, the owner records what arrived, rejects with
// a reason and reopens an expired request; upgrades are confirmed before renewals.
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

jest.setTimeout(90000);
const DAY = 86400000;
let h;

beforeEach(async () => {
  h = await createHarness();
  await h.query("UPDATE credit_plans SET seats = 20 WHERE id IN ('solo', 'team', 'office')");
  await Credits.refresh(h.pool);
  await h.query("UPDATE agencies SET pilot = false, plan = 'team', paid_until = $2, trial_ends_at = NULL WHERE id = $1", [h.AGENCY_A, new Date(Date.now() + 90 * DAY).toISOString()]);
  await h.query("DELETE FROM payments WHERE agency_id = $1", [h.AGENCY_A]);
  await h.seedBroker("owner");
  process.env.OWNER_BROKER_IDS = h.BROKERS.admin.id;
  resetConfig();
});
afterAll(async () => {
  delete process.env.OWNER_BROKER_IDS;
  resetConfig();
  await closeHarness();
});

const request = (input) => Billing.requestPayment(h.pool, h.BROKERS.owner, input);
const one = async (id) => (await h.query("SELECT * FROM payments WHERE id = $1", [id]))[0];

test("the payer reports a transfer with a screenshot from the web page; the owner sees it and records the amount", async () => {
  const { payment } = await request({ kind: "plan", plan: "team", months: 1 });
  const o = await signIn(h, "owner");
  // Invalid proof file type redirects back inside the app with a styled error banner.
  const badRes = await o.agent.post(`/app/plan/payments/${payment.id}/proof`).field("_csrf", o.csrf).field("from", "billing").attach("proof", Buffer.from("not-an-image"), { filename: "proof.txt", contentType: "text/plain" }).redirects(0);
  expect(badRes.status).toBe(303);
  expect(badRes.headers.location).toBe("/app/billing?err=proof_type#plan");
  expect((await o.agent.get("/app/billing?err=proof_type")).text).toContain('data-plan-error="proof_type"');
  // Valid proof upload succeeds, then confirm checks short_amount.
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
  const res = await o.agent.post(`/app/plan/payments/${payment.id}/proof`).field("_csrf", o.csrf).field("reference", "TX1").attach("proof", png, { filename: "t.png", contentType: "image/png" }).redirects(0);
  expect(res.status).toBe(303);
  expect((await one(payment.id)).proof_ref).toBe("TX1");
  expect((await Billing.proofOf(h.pool, payment.id)).mime).toBe("image/png");
  expect(await Billing.confirmPayment(h.pool, payment.id, { received: "100" })).toMatchObject({ error: "short_amount" });
  const r = await Billing.confirmPayment(h.pool, payment.id, { received: "100", allowShort: true });
  expect(r.payment.received_egp).toBe(100);
});

test("submitProof rejects fake bytes spoofed as image/png", async () => {
  const { payment } = await request({ kind: "plan", plan: "team", months: 1 });
  expect(await Billing.submitProof(h.pool, h.BROKERS.owner, payment.id, { file: { mimetype: "image/png", buffer: Buffer.from("not-really-a-png") } })).toEqual({ error: "proof_type" });
  expect(await Billing.proofOf(h.pool, payment.id)).toBeNull();
});

test("submitProof re-encodes screenshots larger than 200 KB to WebP", async () => {
  const crypto = require("node:crypto");
  const sharp = require("sharp");
  const raw = crypto.randomBytes(600 * 600 * 3);
  const bigPng = await sharp(raw, { raw: { width: 600, height: 600, channels: 3 } }).png().toBuffer();
  expect(bigPng.length).toBeGreaterThan(200 * 1024);
  const { payment } = await request({ kind: "plan", plan: "team", months: 1 });
  const r = await Billing.submitProof(h.pool, h.BROKERS.owner, payment.id, { file: { mimetype: "image/png", buffer: bigPng } });
  expect(r.ok).toBe(true);
  const proof = await Billing.proofOf(h.pool, payment.id);
  expect(proof.mime).toBe("image/webp");
  expect(proof.bytes.length).toBeLessThan(bigPng.length);
});

test("cancelling after proof upload succeeds and marks hadProof for owner notification", async () => {
  const { payment } = await request({ kind: "plan", plan: "team", months: 1 });
  const o = await signIn(h, "owner");
  await Billing.submitProof(h.pool, h.BROKERS.owner, payment.id, { reference: "TX-CANCEL" });
  const cancelRes = await o.agent.post(`/app/plan/payments/${payment.id}/cancel`).type("form").send({ _csrf: o.csrf, from: "billing" }).redirects(0);
  expect(cancelRes.status).toBe(303);
  expect(cancelRes.headers.location).toBe("/app/billing?ok=cancelled#plan");
  const row = await one(payment.id);
  expect(row.status).toBe("cancelled");
  expect(row.cancel_reason).toBe("payer");
  expect(row.proof_at).toBeTruthy();
});

test("API POST /plan/payments/:id/cancel after proof notifies owner via billingNotices.paymentCancelled", async () => {
  const http = require("supertest");
  const WebAuth = require("../../lib/webAuth");
  const Notices = require("../../services/billingNotices");
  const spy = jest.spyOn(Notices, "paymentCancelled").mockImplementation(() => {});
  try {
    const { payment } = await request({ kind: "plan", plan: "team", months: 1 });
    await Billing.submitProof(h.pool, h.BROKERS.owner, payment.id, { reference: "TX-API-CANCEL" });
    const b = h.BROKERS.owner;
    const code = await WebAuth.issueLoginCode(h.pool, { id: b.id, agency_id: b.agency_id });
    const tok = (await http(h.app.app).post("/api/v1/auth/code/verify").send({ phone: b.phone, code })).body.token;
    const res = await http(h.app.app).post(`/api/v1/plan/payments/${payment.id}/cancel`).set("Authorization", `Bearer ${tok}`);
    expect(res.status).toBe(200);
    expect(spy).toHaveBeenCalledTimes(1);
  } finally {
    spy.mockRestore();
  }
});

test("reporting needs a reference or an image, and only the own agency's waiting payment", async () => {
  const { payment } = await request({ kind: "plan", plan: "team", months: 1 });
  expect(await Billing.submitProof(h.pool, h.BROKERS.owner, payment.id, {})).toEqual({ error: "proof_missing" });
  expect(await Billing.submitProof(h.pool, h.BROKERS.owner, payment.id + 999, { reference: "x" })).toEqual({ error: "not_pending" });
  expect(await Billing.cancelOwn(h.pool, h.BROKERS.owner, payment.id)).toMatchObject({ ok: true });
  expect((await one(payment.id)).cancel_reason).toBe("payer");
  expect(await Billing.submitProof(h.pool, h.BROKERS.owner, payment.id, { reference: "LATE" })).toEqual({ error: "not_pending" });
  expect((await one(payment.id)).proof_at).toBeNull();
});

test("reject needs a reason; an unanswered request expires after 7 days and can be reopened", async () => {
  const { payment } = await request({ kind: "plan", plan: "team", months: 1 });
  expect(await Billing.rejectPayment(h.pool, payment.id, " ")).toEqual({ error: "reason_missing" });
  expect(await Billing.rejectPayment(h.pool, payment.id, "no money")).toMatchObject({ ok: true, payment: { status: "cancelled", cancel_reason: "rejected" } });
  const second = (await request({ kind: "plan", plan: "team", months: 1 })).payment;
  expect(await Billing.expirePayments(h.pool, { now: new Date(Date.now() + 8 * DAY) })).toBe(1);
  const boss = await signIn(h, "admin");
  expect((await boss.agent.get("/app/owner?tab=money")).text).toContain(`data-expired="${second.id}"`);
  expect(await Billing.reopenPayment(h.pool, second.id)).toMatchObject({ ok: true, payment: { status: "pending" } });
  expect(await Billing.reopenPayment(h.pool, payment.id)).toEqual({ error: "not_expired" });
});

test("a renewal and an upgrade may wait together; the upgrade is confirmed first", async () => {
  await h.query("UPDATE agencies SET paid_until = $2 WHERE id = $1", [h.AGENCY_A, new Date(Date.now() + 20 * DAY).toISOString()]);
  const up = (await request({ kind: "upgrade", plan: "office" })).payment;
  const renew = await request({ kind: "plan", plan: "team", months: 1 });
  expect(renew).toMatchObject({ ok: true });
  expect(await Billing.confirmPayment(h.pool, renew.payment.id)).toMatchObject({ error: "upgrade_first" });
  expect(await Billing.confirmPayment(h.pool, up.id)).toMatchObject({ ok: true });
  expect(await Billing.confirmPayment(h.pool, renew.payment.id)).toMatchObject({ ok: true });
  expect((await h.query("SELECT plan, next_plan FROM agencies WHERE id = $1", [h.AGENCY_A]))[0]).toEqual({ plan: "office", next_plan: "team" });
});
