// The main actions are counted the same way on the website and the app, only when they worked, with no content kept.
"use strict";

jest.mock("../../lib/whatsapp", () => require("../harness/fake-whatsapp"));
jest.mock("../../lib/ai", () => require("../harness/fake-ai"));
jest.mock("../../lib/supabase", () => require("../harness/fake-supabase"));

const request = require("supertest");
const { createHarness, closeHarness } = require("../harness/app");
const { signIn } = require("../harness/web");
const WebAuth = require("../../lib/webAuth");
const UsageLog = require("../../lib/usageLog");

jest.setTimeout(60000);

let h;
beforeEach(async () => {
  h = await createHarness();
});
afterAll(closeHarness);

const settled = async (want) => {
  for (let i = 0; i < 50; i += 1) {
    const got = (await UsageLog.actionCounts(h.pool)).filter((a) => a.web + a.app > 0).map((a) => [a.key, a.web, a.app, a.people, a.first]);
    if (JSON.stringify(got) === JSON.stringify(want)) return got;
    await new Promise((r) => setTimeout(r, 20));
  }
  return (await UsageLog.actionCounts(h.pool)).filter((a) => a.web + a.app > 0).map((a) => [a.key, a.web, a.app, a.people, a.first]);
};

test("web and app count the same action; a refused save counts nothing", async () => {
  await h.insertListing({ code: "USE-1" });
  const { agent, csrf } = await signIn(h, "broker");
  await agent.get("/app/units/USE-1");
  await agent.get("/app/search");
  expect((await agent.post("/app/leads/new").type("form").send({ _csrf: csrf, name: "x" })).status).toBe(422);
  const b = h.BROKERS.broker;
  const code = await WebAuth.issueLoginCode(h.pool, { id: b.id, agency_id: b.agency_id });
  const token = (await request(h.app.app).post("/api/v1/auth/code/verify").send({ phone: b.phone, code })).body.token;
  await request(h.app.app).get("/api/v1/units/USE-1").set("Authorization", `Bearer ${token}`);
  const lead = await request(h.app.app).post("/api/v1/leads").set("Authorization", `Bearer ${token}`).send({ phone1: "01055550003", name: "Mona", kind: "buyer", lawfulBasis: "client_request" });
  expect(lead.status).toBeLessThan(300);
  const want = [["open_unit", 1, 1, 1, 1], ["add_lead", 0, 1, 1, 1]];
  expect(await settled(want)).toEqual(want);
  expect((await h.pool.query("SELECT meta FROM usage_events WHERE event LIKE 'did_%' AND meta IS NOT NULL")).rows).toEqual([]);
});
