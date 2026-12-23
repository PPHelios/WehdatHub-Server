// Client shortlist: a link of up to 5 units for a lead; the client's answers reach the lead and the sender.
"use strict";

jest.mock("../../lib/whatsapp", () => require("../harness/fake-whatsapp"));
jest.mock("../../lib/ai", () => require("../harness/fake-ai"));
jest.mock("../../lib/supabase", () => require("../harness/fake-supabase"));

const { createHarness, closeHarness } = require("../harness/app");
const Compare = require("../../lib/compareLinks");
const Leads = require("../../services/leads");

jest.setTimeout(60000);

let h;
beforeEach(async () => {
  h = await createHarness();
});
afterAll(closeHarness);

async function setup() {
  for (const code of ["S-1", "S-2", "S-3", "S-4", "S-5", "S-6"]) await h.insertListing({ code });
  const broker = (await h.pool.query("SELECT * FROM brokers WHERE id = $1", [h.BROKERS.broker.id])).rows[0];
  const { lead } = await Leads.captureLead(h.pool, broker, { phones: "01055550001", name: "Ahmed", kind: "buyer", source: "Phone", lawfulBasis: "consent" });
  return { broker, lead };
}
const resolve = async (token) => {
  const slug = (await h.pool.query("SELECT slug FROM agencies WHERE id = $1", [h.AGENCY_A])).rows[0].slug;
  return Compare.resolveCompareLink(h.pool, slug, token);
};

test("five units, not six", async () => {
  const { broker } = await setup();
  expect((await Compare.createCompareLink(h.pool, broker, ["S-1", "S-2", "S-3", "S-4", "S-5"])).ok).toBe(true);
  expect((await Compare.createCompareLink(h.pool, broker, ["S-1", "S-2", "S-3", "S-4", "S-5", "S-6"])).error).toBe("count");
});

test("an answer is kept, can change, and is written on the lead once per change", async () => {
  const { broker, lead } = await setup();
  const out = await Compare.createCompareLink(h.pool, broker, ["S-1", "S-2"], { lead: lead.id });
  const link = await resolve(out.token);
  await Compare.saveAnswer(h.pool, link, "S-1", "no", "installment");
  await Compare.saveAnswer(h.pool, link, "S-1", "no", "installment");
  await Compare.saveAnswer(h.pool, link, "S-1", "viewing");
  expect(Object.values(await Compare.answersOf(h.pool, link.link.token_hash))).toEqual([{ answer: "viewing", reason: null }]);
  const notes = await h.pool.query("SELECT data->>'note' AS note FROM lead_events WHERE lead_id = $1 AND kind = 'note' AND data->>'note' LIKE 'S-1:%'", [lead.id]);
  expect(notes.rows).toHaveLength(2);
  expect((await Compare.linksOf(h.pool, broker))[0].answers).toEqual([{ code: "S-1", answer: "viewing", reason: null }]);
});

test("a unit that is no longer available takes no answer", async () => {
  const { broker } = await setup();
  const out = await Compare.createCompareLink(h.pool, broker, ["S-1", "S-2"]);
  await h.pool.query("UPDATE listings SET status = 'sold' WHERE code = 'S-2'");
  expect((await Compare.saveAnswer(h.pool, await resolve(out.token), "S-2", "like")).error).toBe("unit");
});

test("the public page takes the client's answer from a browser, not from a preview bot", async () => {
  const request = require("supertest");
  const { broker } = await setup();
  const out = await Compare.createCompareLink(h.pool, broker, ["S-1", "S-2"]);
  const path = new URL(out.url).pathname;
  const post = (ua, body) => request(h.app.app).post(path).set("User-Agent", ua).set("Origin", "http://localhost:3000").type("form").send(body);
  await post("WhatsApp/2.24 A", { code: "S-1", answer: "like" });
  expect(Object.keys(await Compare.answersOf(h.pool, (await resolve(out.token)).link.token_hash))).toHaveLength(0);
  const res = await post("Mozilla/5.0 (iPhone)", { code: "S-1", answer: "like" });
  expect(res.status).toBe(303);
  const page = await request(h.app.app).get(path).set("User-Agent", "Mozilla/5.0 (iPhone)");
  expect(page.text).toContain('data-answer="S-1"');
  expect(page.text).toContain("data-first-year=");
  expect(page.text).toMatch(/Your answer|ردك/);
});

test("the broker writes down an answer heard by phone, only on their own link", async () => {
  const { broker, lead } = await setup();
  const out = await Compare.createCompareLink(h.pool, broker, ["S-1", "S-2"], { lead: lead.id });
  const { link } = await resolve(out.token);
  expect(await Compare.recordByBroker(h.pool, broker, link.token_hash, "S-1", "like")).toEqual({ ok: true });
  expect((await Compare.linksOf(h.pool, broker))[0].answers).toEqual([{ code: "S-1", answer: "like", reason: null }]);
  expect((await Compare.recordByBroker(h.pool, { ...broker, id: "00000000-0000-0000-0000-000000000001" }, link.token_hash, "S-2", "like")).error).toBe("not_found");
});

test("a match says what the client refused before, and the last word on a unit wins", async () => {
  const LeadRequests = require("../../services/leadRequests");
  const Refusals = require("../../services/refusals");
  const { signIn } = require("../harness/web");
  const { broker, lead } = await setup();
  await h.query("UPDATE listings SET price_value = 7000000 WHERE code = 'S-2'");
  await LeadRequests.saveRequest(h.pool, broker, lead.id, { listing_type: "sale", property_types: ["apartment"], price_max: 9000000 });
  const out = await Compare.createCompareLink(h.pool, broker, ["S-1", "S-3"], { lead: lead.id });
  const link = await resolve(out.token);
  await Compare.saveAnswer(h.pool, link, "S-1", "no", "price");
  expect(await Refusals.forLead(h.pool, h.AGENCY_A, lead.id)).toEqual([expect.objectContaining({ reason: "price", unit: expect.objectContaining({ code: "S-1" }) })]);
  const { agent } = await signIn(h, "broker");
  expect((await agent.get(`/app/leads/${lead.ref}`)).text).toContain("أرخص من اللي رفضها (S-1)");
  await Compare.saveAnswer(h.pool, link, "S-1", "like");
  expect(await Refusals.forLead(h.pool, h.AGENCY_A, lead.id)).toEqual([]);
});
