// tests/web/owner-fixes.test.js — The owner dashboard fixes: a save lands on a page, the last payment can be undone, a yearly
// payer's AI cost is judged, closed accounts are not "at risk", and an alert's count is its list's count.
"use strict";

jest.mock("../../lib/whatsapp", () => require("../harness/fake-whatsapp"));
jest.mock("../../lib/ai", () => require("../harness/fake-ai"));
jest.mock("../../lib/supabase", () => require("../harness/fake-supabase"));

const { createHarness, closeHarness } = require("../harness/app");
const { signIn } = require("../harness/web");
const { resetConfig } = require("../../config");
const Insight = require("../../services/ownerInsight");
const Today = require("../../services/ownerToday");
const OwnerAgencies = require("../../services/ownerAgencies");
const Billing = require("../../services/billing");

jest.setTimeout(120000);
const DAY = 86400000;
const at = (days) => new Date(Date.now() + days * DAY).toISOString();
let h, phone = 7000000;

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

async function agency(name, { plan = "solo", paidUntil = null, trialEnds = null, active = true } = {}) {
  const [a] = await h.query("INSERT INTO agencies (name, plan, pilot, approval, paid_until, trial_ends_at, signed_up_at, created_at) VALUES ($1, $2, false, 'approved', $3, $4, $5, $5) RETURNING id", [name, plan, paidUntil, trialEnds, at(-60)]);
  await h.query("INSERT INTO brokers (agency_id, phone_number, name, role, is_active) VALUES ($1, $2, $3, 'owner', $4)", [a.id, `2010${phone++}`, name, active]);
  return a.id;
}
const paidUntil = async (id) => (await h.query("SELECT paid_until FROM agencies WHERE id = $1", [id]))[0].paid_until;

test("every save lands on a page, and the last payment can be undone", async () => {
  const id = await agency("Undo Co", { paidUntil: at(10) });
  const before = await paidUntil(id);
  const o = await signIn(h, "admin");
  const post = async (url, body) => {
    const r = await o.agent.post(url).type("form").send({ _csrf: o.csrf, ...body });
    expect(r.status).toBe(303);
    expect((await o.agent.get(r.headers.location.split("#")[0])).status).toBe(200);
  };
  await post(`/app/owner/agencies/${id}/extend`, { months: "1", amount: "199" });
  await post(`/app/owner/agencies/${id}/source`, { source: "" });
  await post(`/app/owner/agencies/${id}/leave-reason`, { reason: "price" });
  const undoId = (await Insight.insight(h.pool, id)).undoId;
  expect(undoId).toBeTruthy();
  await post(`/app/owner/payments/${undoId}/undo`, {});
  expect(await paidUntil(id)).toEqual(before);
  expect((await Insight.insight(h.pool, id)).paidEgpAll).toBe(0);
  expect(await OwnerAgencies.undoPayment(h.pool, h.BROKERS.admin, undoId)).toEqual({ error: "not_undoable" });
});

test("a confirmed payment undoes too", async () => {
  const id = await agency("Confirm Co", { paidUntil: at(5) });
  const before = await paidUntil(id);
  const [p] = await h.query("INSERT INTO payments (agency_id, kind, plan, months, amount_egp, reference, status) VALUES ($1, 'plan', 'solo', 1, 199, 'UNDO-1', 'pending') RETURNING id", [id]);
  expect((await Billing.confirmPayment(h.pool, p.id)).ok).toBe(true);
  expect((await Billing.voidPayment(h.pool, p.id)).ok).toBe(true);
  expect(await paidUntil(id)).toEqual(before);
});

test("alerts: counts match their lists, closed accounts are not at risk, a yearly payer's AI cost is seen", async () => {
  await agency("Ending Co", { plan: "trial", trialEnds: at(2) });
  await agency("Later Co", { plan: "trial", trialEnds: at(10) });
  const closed = await agency("Closed Co", { paidUntil: at(20), active: false });
  const yearly = await agency("Yearly Co", { plan: "team", paidUntil: at(300) });
  await h.query("INSERT INTO payments (agency_id, kind, plan, months, amount_egp, reference, status, confirmed_at, period_start, period_end) VALUES ($1, 'plan', 'team', 12, 5990, 'YEAR-1', 'confirmed', $2, $2, $3)", [yearly, at(-65), at(300)]);
  await h.query("INSERT INTO operation_logs (agency_id, operation_type, status, model_used, estimated_cost_usd) VALUES ($1, 'search', 'success', 'm', 20)", [yearly]);
  const rows = await Insight.rows(h.pool);
  expect(rows.find((r) => r.id === closed).health).toBe("none");
  const needs = Object.fromEntries((await Today.needs(h.pool, rows)).map((n) => [n.id, n]));
  const { counts } = await Insight.list(h.pool, { data: rows });
  expect(needs.endingSoon.count).toBe(counts.ending);
  expect(needs.endingSoon.target.filter).toBe("ending");
  expect(needs.dormant?.count || 0).toBe(counts.quiet);
  expect(needs.aiHigh.count).toBeGreaterThanOrEqual(1);
});

test("months typed on a plan are calendar months", () => {
  expect(OwnerAgencies.addMonths(new Date("2027-01-31T10:00:00Z"), 1).toISOString()).toBe("2027-02-28T10:00:00.000Z");
  expect(OwnerAgencies.addMonths(new Date("2027-01-15T10:00:00Z"), 12).toISOString()).toBe("2028-01-15T10:00:00.000Z");
});

test("maintenance pauses everyone but the owner, and one agency can be messaged", async () => {
  const request = require("supertest");
  const Switches = require("../../services/platformSwitches");
  const broker = await signIn(h, "broker");
  const owner = await signIn(h, "admin");
  const sent = await owner.agent.post(`/app/owner/agencies/${h.AGENCY_A}/message`).type("form").send({ _csrf: owner.csrf, title: "Hello" });
  expect(sent.status).toBe(200);
  expect((await Switches.save(h.pool, { maintenance: true, message: "Back soon", minAppVersion: "9.0.0" })).ok).toBe(true);
  const paused = await broker.agent.get("/app/");
  expect([paused.status, paused.text.includes("Back soon")]).toEqual([503, true]);
  expect((await owner.agent.get("/app/owner?tab=more&section=settings")).status).toBe(200);
  expect((await request(h.app.app).get("/api/v1/config")).body.minAppVersion).toBe("9.0.0");
  await Switches.save(h.pool, {});
  expect((await broker.agent.get("/app/")).status).not.toBe(503);
});

test("the last backup is the newest file in the bucket", async () => {
  const { lastBackup } = require("../../services/backupStatus");
  const env = { BACKUP_R2_ENDPOINT: "https://x.test", BACKUP_R2_BUCKET: "b", BACKUP_R2_ACCESS_KEY_ID: "k", BACKUP_R2_SECRET_ACCESS_KEY: "s" };
  const xml = "<Contents><LastModified>2027-01-01T03:00:00Z</LastModified><Size>5</Size></Contents><Contents><LastModified>2027-01-02T03:00:00Z</LastModified><Size>7</Size></Contents>";
  const r = await lastBackup({ env, fetcher: async () => ({ ok: true, text: async () => xml }), now: new Date("2027-01-02T10:00:00Z") });
  expect(r).toEqual({ setUp: true, ok: true, at: "2027-01-02T03:00:00.000Z", size: 7, stale: false });
  expect(await lastBackup({ env: {} })).toEqual({ setUp: false });
});

test("a confirmed agency deletion erases its data and keeps it closed; the money paid stays", async () => {
  const Deletion = require("../../services/accountDeletion");
  const id = await agency("Erase Co", { paidUntil: at(20) });
  const [b] = await h.query("SELECT id FROM brokers WHERE agency_id = $1", [id]);
  await h.query("INSERT INTO payments (agency_id, kind, plan, months, amount_egp, reference, status, confirmed_at) VALUES ($1, 'plan', 'solo', 1, 199, 'ERASE-1', 'confirmed', now())", [id]);
  await h.query("INSERT INTO operation_logs (agency_id, broker_id, operation_type, status) VALUES ($1, $2, 'search', 'success')", [id, b.id]);
  const [r] = await h.query("INSERT INTO account_deletion_requests (agency_id, broker_id, scope, source, confirmed_at) VALUES ($1, $2, 'agency', 'web', now()) RETURNING id", [id, b.id]);
  expect(await Deletion.markHandled(h.pool, h.BROKERS.admin, r.id)).toEqual({ ok: true, erased: true });
  expect((await h.query("SELECT count(*)::int AS n FROM brokers WHERE agency_id = $1", [id]))[0].n).toBe(0);
  expect((await h.query("SELECT count(*)::int AS n FROM payments WHERE agency_id = $1", [id]))[0].n).toBe(1);
  const rows = await require("../../services/ownerAgencies").list(h.pool);
  expect(rows.find((a) => a.id === id)).toMatchObject({ name: "Deleted agency", closed: true });
});

test("support: search by phone, sign out, change a number, refund, sheet, receipt and a one-press credit grant", async () => {
  const Support = require("../../services/ownerSupport");
  const Credits = require("../../services/credits");
  const id = await agency("Support Co", { paidUntil: at(20) });
  const [b] = await h.query("SELECT id, phone_number FROM brokers WHERE agency_id = $1", [id]);
  const found = await Insight.list(h.pool, { q: `0${b.phone_number.slice(2)}` });
  expect(found.items.map((r) => r.id)).toEqual([id]);
  const [p] = await h.query("INSERT INTO payments (agency_id, kind, plan, months, amount_egp, reference, status, confirmed_at) VALUES ($1, 'plan', 'solo', 1, 199, 'REF-1', 'confirmed', now()) RETURNING id", [id]);
  const o = await signIn(h, "admin");
  for (const url of [`/app/owner/payments/${p.id}/receipt`, "/app/owner/payments.csv", `/app/owner/agencies/${id}`]) expect([url, (await o.agent.get(url)).status]).toEqual([url, 200]);
  const post = (url, body = {}) => o.agent.post(url).type("form").send({ _csrf: o.csrf, ...body });
  expect((await post(`/app/owner/agencies/${id}/people/${b.id}/phone`, { phone: "01066677788" })).status).toBe(303);
  expect((await post(`/app/owner/agencies/${id}/people/${b.id}/sign-out`)).status).toBe(303);
  expect((await post(`/app/owner/payments/${p.id}/refund`)).status).toBe(303);
  expect(await Support.receipt(h.pool, p.id)).toBeNull();
  await Credits.grant(h.pool, id, 25);
  expect(await Credits.grant(h.pool, id, 25)).toEqual({ ok: true, duplicate: true });
});

test("Today warns about maintenance and an old credit request; the menu puts each page under its tab", async () => {
  const id = await agency("Waiting Co", { paidUntil: at(20) });
  await h.query("INSERT INTO credit_requests (agency_id, credits, status, created_at) VALUES ($1, 50, 'pending', $2)", [id, at(-3)]);
  expect((await require("../../services/systemAlerts").due(h.pool, { now: new Date() })).some((a) => a.key.startsWith("credit_request:"))).toBe(true);
  await require("../../services/platformSwitches").save(h.pool, { maintenance: true });
  const o = await signIn(h, "admin");
  const today = (await o.agent.get("/app/owner?lang=en")).text;
  expect(today).toContain('data-need="maintenance"');
  expect(today).toContain("oldest waiting 3 days");
  expect(today).not.toContain('data-owner-tab="quality"');
  expect((await o.agent.get("/app/owner?tab=money")).text).toContain('data-tab-tools="money"');
  expect((await o.agent.get("/app/owner?tab=quality")).text).toContain('data-owner-tab="quality"');
  expect((await o.agent.get("/app/owner?tab=agencies&filter=low_credits")).status).toBe(200);
  await require("../../services/platformSwitches").save(h.pool, {});
});
