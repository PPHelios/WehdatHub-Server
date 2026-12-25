// tests/web/platform-actions-api.test.js — the app's owner actions: approvals, credits and extra seats.
"use strict";

jest.mock("../../lib/whatsapp", () => require("../harness/fake-whatsapp"));
jest.mock("../../lib/telegram", () => require("../harness/fake-telegram"));
jest.mock("../../lib/ai", () => require("../harness/fake-ai"));
jest.mock("../../lib/supabase", () => require("../harness/fake-supabase"));

const request = require("supertest");
const { createHarness, closeHarness } = require("../harness/app");
const { resetConfig } = require("../../config");

jest.setTimeout(90000);

let h;
beforeEach(async () => {
  h = await createHarness();
  await h.seedBroker("owner");
  process.env.OWNER_BROKER_IDS = h.BROKERS.admin.id;
  resetConfig();
});
afterAll(async () => {
  delete process.env.OWNER_BROKER_IDS;
  resetConfig();
  await closeHarness();
});

async function as(who) {
  const b = h.BROKERS[who];
  const code = await require("../../lib/webAuth").issueLoginCode(h.pool, { id: b.id, agency_id: b.agency_id });
  const token = (await request(h.app.app).post("/api/v1/auth/code/verify").send({ phone: b.phone, code })).body.token;
  const auth = { Authorization: `Bearer ${token}` };
  return {
    get: (url) => request(h.app.app).get(`/api/v1${url}`).set(auth),
    post: (url, body) => request(h.app.app).post(`/api/v1${url}`).set(auth).send(body)
  };
}

test("approvals list, decide and grant; only the platform owner", async () => {
  const [a] = await h.query("INSERT INTO agencies (name, plan, approval) VALUES ('Waiting Co', 'trial', 'pending') RETURNING id");
  await h.query("INSERT INTO brokers (agency_id, phone_number, name, role, is_active) VALUES ($1, '201099900022', 'Nour', 'owner', false)", [a.id]);
  const [req] = await h.query("INSERT INTO credit_requests (agency_id, broker_id, credits) VALUES ($1, $2, 50) RETURNING id", [h.AGENCY_A, h.BROKERS.owner.id]);
  const other = await as("broker");
  expect((await other.get("/platform/approvals")).status).toBe(404);
  const boss = await as("admin");
  const list = (await boss.get("/platform/approvals")).body;
  expect(list.signups.map((s) => s.name)).toContain("Waiting Co");
  expect(list.creditRequests[0]).toMatchObject({ id: req.id, credits: 50 });
  expect((await boss.post(`/platform/credit-requests/${req.id}/approve`)).status).toBe(200);
  expect((await boss.post(`/platform/credit-requests/${req.id}/approve`)).status).toBe(422);
  expect((await boss.post(`/platform/signups/${a.id}/reject`)).status).toBe(200);
  expect((await boss.post(`/platform/agencies/${h.AGENCY_A}/credits`, { credits: 20 })).status).toBe(200);
  expect((await boss.post(`/platform/agencies/${h.AGENCY_A}/seats`, { seats: 1 })).status).toBe(422);
});
