// tests/api/market.test.js — Market analytics for the app: managers and the agency owner, only while the owner switched it on; the shape the app reads.
"use strict";

jest.mock("../../lib/whatsapp", () => require("../harness/fake-whatsapp"));
jest.mock("../../lib/ai", () => require("../harness/fake-ai"));
jest.mock("../../lib/supabase", () => require("../harness/fake-supabase"));

const request = require("supertest");
const { createHarness, closeHarness } = require("../harness/app");
const WebAuth = require("../../lib/webAuth");

jest.setTimeout(90000);

let h;
beforeEach(async () => {
  h = await createHarness();
});
afterAll(() => closeHarness());

async function auth(who) {
  if (h.BROKERS[who].lazy) await h.seedBroker(who);
  const b = h.BROKERS[who];
  const code = await WebAuth.issueLoginCode(h.pool, { id: b.id, agency_id: b.agency_id });
  const r = await request(h.app.app).post("/api/v1/auth/code/verify").send({ phone: b.phone, code });
  return { Authorization: `Bearer ${r.body.token}` };
}
const get = (a) => request(h.app.app).get("/api/v1/market").set(a);

test("the page is hidden until the owner switches analytics on for the agency", async () => {
  expect((await get(await auth("admin"))).status).toBe(404);
  await h.query("UPDATE agencies SET analytics_enabled = true WHERE id = $1", [h.AGENCY_A]);
  const r = await get(await auth("admin"));
  expect(r.status).toBe(200);
  expect(r.body).toMatchObject({ placesN: 0, marketFunnel: [], agencyFunnel: [] });
  expect(r.body.reports).toMatchObject({ demand: [], demandBeds: [], prices: [], closing: [], seasonality: [] });
});

test("brokers are refused even when it is on, and another agency stays off", async () => {
  await h.query("UPDATE agencies SET analytics_enabled = true WHERE id = $1", [h.AGENCY_A]);
  expect((await get(await auth("broker"))).status).toBe(404);
  expect((await get(await auth("rival"))).status).toBe(404);
});

test("the agency funnel is the signed-in agency's own rows", async () => {
  await h.query("UPDATE agencies SET analytics_enabled = true WHERE id = $1", [h.AGENCY_A]);
  await h.query("INSERT INTO analytics_funnel_monthly (month, agency_id, leads, contacted, viewings, deals, lost, rates) VALUES ('2026-11-01', $1, 12, 8, 3, 1, 2, '{\"contacted_pct\": 66.7}')", [h.AGENCY_A]);
  await h.query("INSERT INTO analytics_funnel_monthly (month, agency_id, leads, contacted, viewings, deals, lost, rates) VALUES ('2026-11-01', $1, 99, 9, 9, 9, 9, '{}')", [h.BROKERS.rival.agency_id]);
  const r = await get(await auth("admin"));
  expect(r.body.agencyFunnel).toHaveLength(1);
  expect(r.body.agencyFunnel[0]).toMatchObject({ month: "2026-11", leads: 12 });
});
