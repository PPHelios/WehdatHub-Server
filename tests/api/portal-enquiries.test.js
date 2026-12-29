// tests/api/portal-enquiries.test.js — The app's portal enquiry screen: read (saves nothing), paste (the website's rules: phone needed, broker optional), repeat, managers only, and /leads/extract's portal flag.
"use strict";

jest.mock("../../lib/whatsapp", () => require("../harness/fake-whatsapp"));
jest.mock("../../lib/ai", () => require("../harness/fake-ai"));
jest.mock("../../lib/supabase", () => require("../harness/fake-supabase"));

const request = require("supertest");
const { createHarness, closeHarness } = require("../harness/app");
const WebAuth = require("../../lib/webAuth");

jest.setTimeout(90000);

let h;
let tokens;
beforeEach(async () => {
  h = await createHarness();
  tokens = {};
});
afterAll(() => closeHarness());

async function token(who) {
  if (tokens[who]) return tokens[who];
  const b = h.BROKERS[who];
  const code = await WebAuth.issueLoginCode(h.pool, { id: b.id, agency_id: b.agency_id });
  tokens[who] = (await request(h.app.app).post("/api/v1/auth/code/verify").send({ phone: b.phone, code })).body.token;
  return tokens[who];
}
const call = async (who, method, path, body) => {
  const r = request(h.app.app)[method](`/api/v1${path}`).set("Authorization", `Bearer ${await token(who)}`);
  return body ? r.send(body) : r;
};
const sample = (portal = "Dubizzle", name = "Khaled El-Sawy", no = "503956661") =>
  `Hi Kenzy Emad,\nYou have received a new enquiry on ${portal}.\nEnquirer Details:\nName: ${name}\nProperty Link: https://www.${portal.toLowerCase()}.eg/pm/${no}/2662e7a7-7689-4a1c-9803-42d7977cf71a`;
const count = async () => (await h.query("SELECT count(*)::int AS n FROM portal_enquiries"))[0].n;

test("read parses the message and saves nothing; other text is 422", async () => {
  const r = await call("admin", "post", "/portal-enquiries/read", { message: sample() });
  expect(r.status).toBe(200);
  expect(r.body).toMatchObject({ ok: true, portal: "Dubizzle", name: "Khaled El-Sawy", listingNo: "503956661" });
  expect(r.body.link).toMatch(/^https:\/\/www\.dubizzle\.eg/);
  expect(await count()).toBe(0);
  const no = await call("admin", "post", "/portal-enquiries/read", { message: "عايز شقة" });
  expect(no.status).toBe(422);
  expect(no.body.ok).toBe(false);
});

test("a broker (not a manager) gets 403 everywhere", async () => {
  expect((await call("broker", "post", "/portal-enquiries/read", { message: sample() })).status).toBe(403);
  expect((await call("broker", "post", "/portal-enquiries", { message: sample() })).status).toBe(403);
  expect((await call("broker", "get", "/portal-enquiries")).status).toBe(403);
  expect(await count()).toBe(0);
});

test("capture with phone and broker creates the lead; the same enquiry twice is deduped", async () => {
  const broker = h.BROKERS.broker;
  const first = await call("admin", "post", "/portal-enquiries", { message: sample(), phone: "01012345678", brokerId: broker.id });
  expect(first.status).toBe(201);
  expect(first.body).toMatchObject({ deduped: false, assigned: true });
  expect(first.body.leadRef).toMatch(/^L-/);
  const lead = (await h.query("SELECT * FROM leads WHERE phone_e164 = '+201012345678'"))[0];
  expect(lead).toMatchObject({ source: "Dubizzle", assigned_broker_id: broker.id });
  const again = await call("admin", "post", "/portal-enquiries", { message: sample(), phone: "01012345678", brokerId: broker.id });
  expect(again.status).toBe(422);
  expect(again.body).toMatchObject({ deduped: true, id: first.body.id, assigned: false, error: "already_assigned" });
  expect(await count()).toBe(1);
});

test("the phone is needed and the broker is optional, as on the website; bad text saves nothing", async () => {
  const noPhone = await call("admin", "post", "/portal-enquiries", { message: sample("Nawy") });
  expect(noPhone.status).toBe(422);
  expect(noPhone.body.error).toBe("phone_invalid");
  expect(noPhone.body.message).toBeTruthy();
  expect((await call("admin", "post", "/portal-enquiries", { message: sample("Nawy"), phone: "bad" })).status).toBe(422);
  expect((await call("admin", "post", "/portal-enquiries", { message: "hello", phone: "01012345678" })).status).toBe(422);
  expect(await count()).toBe(0);
  const later = await call("admin", "post", "/portal-enquiries", { message: sample("Nawy"), phone: "01012345679" });
  expect(later.status).toBe(201);
  expect(later.body).toMatchObject({ assigned: true, deduped: false });
  expect(later.body.leadRef).toMatch(/^L-/);
  expect(await count()).toBe(1);
});

test("a broker from another agency is refused on assign", async () => {
  const r = await call("admin", "post", "/portal-enquiries", { message: sample(), phone: "01012345678", brokerId: "00000000-0000-4000-8000-000000000000" });
  expect(r.status).toBe(422);
  expect(r.body).toMatchObject({ assigned: false, error: "assignee" });
});

test("/leads/extract flags a portal enquiry for managers without the AI; other text keeps the old shape", async () => {
  for (const portal of ["Dubizzle", "Nawy"]) {
    const r = await call("admin", "post", "/leads/extract", { message: sample(portal) });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ portal: true, enquiry: { portal, name: "Khaled El-Sawy", listingNo: "503956661" } });
    expect(r.body.phones).toBeUndefined();
  }
  const plain = await call("admin", "post", "/leads/extract", { message: "عايز شقة في التجمع 01012345678" });
  expect(plain.body.portal).toBeUndefined();
  expect(plain.body).toHaveProperty("phones");
  expect(plain.body).toHaveProperty("kind");
  // Non-managers keep the normal lead form, pre-filled from the portal message without AI.
  const brokerRes = await call("broker", "post", "/leads/extract", { message: sample() });
  expect(brokerRes.body.portal).toBeUndefined();
  expect(brokerRes.body.aiFailed).toBeUndefined();
  expect(brokerRes.body).toMatchObject({ phones: [], kind: "buyer", source: "Dubizzle" });
  expect(brokerRes.body.note).toContain("Dubizzle");
  expect(await count()).toBe(0);
});

test("two enquiries without a parsed name on the same listing are not called repeats", async () => {
  const noName = "Hi Kenzy Emad,\nYou have received a new enquiry on Dubizzle.\nProperty Link: https://www.dubizzle.eg/pm/503956661/2662e7a7-7689-4a1c-9803-42d7977cf71a";
  const a = await call("admin", "post", "/portal-enquiries", { message: noName, phone: "01012345671" });
  const b = await call("admin", "post", "/portal-enquiries", { message: noName, phone: "01012345672" });
  expect([a.status, b.status]).toEqual([201, 201]);
  expect(await count()).toBe(2);
});

test("the agency owner's portal alerts switch: the same service as the website's Settings; others are refused", async () => {
  await h.seedBroker("owner");
  expect((await call("owner", "get", "/settings/portal-alerts")).body).toEqual({ on: true });
  expect((await call("owner", "put", "/settings/portal-alerts", { on: false })).body).toEqual({ on: false });
  expect((await h.query("SELECT notify_prefs->'portal_muted' AS m FROM brokers WHERE id = $1", [h.BROKERS.owner.id]))[0].m).toBe(true);
  expect((await call("owner", "get", "/settings/portal-alerts")).body).toEqual({ on: false });
  expect((await call("owner", "put", "/settings/portal-alerts", { on: "no" })).status).toBe(422);
  expect((await call("admin", "put", "/settings/portal-alerts", { on: true })).status).toBe(403);
  expect((await call("admin", "get", "/settings/portal-alerts")).status).toBe(403);
});

test("assigning a pending portal enquiry supports round_robin", async () => {
  const Enquiries = require("../../services/portalEnquiries");
  const cap = await Enquiries.capture(h.pool, h.BROKERS.admin, sample("Property Finder", "Omar Ali", "77889900"));
  expect(cap.outcome).toBe("created");
  const r = await call("admin", "post", `/portal-enquiries/${cap.enquiry.id}/assign`, { phone: "01012345680", brokerId: "round_robin" });
  expect(r.status).toBe(200);
  expect(r.body).toMatchObject({ ok: true, outcome: "created" });
  const lead = (await h.query("SELECT assigned_broker_id, source FROM leads WHERE phone_e164 = '+201012345680'"))[0];
  expect(lead.source).toBe("Property Finder");
  expect(lead.assigned_broker_id).toBeTruthy();
});
