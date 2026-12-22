// tests/api/assistantMarket.test.js — No answer mixes Resale and Primary units.
"use strict";

jest.mock("../../lib/whatsapp", () => require("../harness/fake-whatsapp"));
jest.mock("../../lib/telegram", () => require("../harness/fake-telegram"));
jest.mock("../../lib/ai", () => require("../harness/fake-ai"));
jest.mock("../../lib/supabase", () => require("../harness/fake-supabase"));

const request = require("supertest");
const { createHarness, closeHarness } = require("../harness/app");
const WebAuth = require("../../lib/webAuth");
const AI = require("../../lib/ai");
const PlanGuard = require("../../lib/planGuard");
const Workspace = require("../../lib/workspace");

jest.setTimeout(90000);

let h;
beforeEach(async () => {
  h = await createHarness();
  AI.reset();
  PlanGuard.forget(h.AGENCY_A);
  Workspace.forgetAll();
  const units = [["MK-101", "resale", 8000000], ["MK-102", "resale", 10000000], ["MK-103", "resale", 12000000], ["MK-201", "primary", 7000000], ["MK-202", "primary", 9000000]];
  for (const [code, market, price] of units) {
    await h.query(
      `INSERT INTO listings (agency_id, broker_id, code, status, listing_type, property_type, market, price_value, area_value, compound, details)
       VALUES ($1, $2, $3, 'active', 'sale', 'apartment', $4, $5, 100, 'Market Gardens', '{}'::jsonb)`,
      [h.AGENCY_A, h.BROKERS.admin.id, code, market, price]
    );
  }
});
afterAll(() => closeHarness());

const api = () => request(h.app.app);
async function ask(body) {
  const b = h.BROKERS.admin;
  const code = await WebAuth.issueLoginCode(h.pool, { id: b.id, agency_id: b.agency_id });
  const token = (await api().post("/api/v1/auth/code/verify").send({ phone: b.phone, code })).body.token;
  const res = await api().post("/api/v1/assistant/query").set({ Authorization: `Bearer ${token}` }).send(body);
  expect(res.status).toBe(200);
  return res.body;
}
const codes = (body) => body.units.items.map((u) => u.code).sort();

test("Auto without a market word answers Resale only and says so", async () => {
  const body = await ask({ q: "apartments", mode: "auto", lang: "en" });
  expect(codes(body)).toEqual(["MK-101", "MK-102", "MK-103"]);
  expect(body.headline).toContain("Resale");
  expect(body.nextContext).toMatchObject({ market: "resale", mode: "auto" });
});

test("Primary-marked units are searched only when Primary is asked for", async () => {
  const body = await ask({ q: "units: apartments", mode: "primary", lang: "en" });
  expect(codes(body)).toEqual(["MK-201", "MK-202"]);
});

test("a Resale result is not compared or continued from Primary", async () => {
  const first = await ask({ q: "apartments", mode: "resale", lang: "en" });
  const after = await ask({ q: "compare the first two", mode: "primary", lang: "en", previousContext: first.nextContext });
  expect(after.intent).toBe("clarify");
});
