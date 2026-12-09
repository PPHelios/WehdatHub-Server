// tests/api/clientRequests.test.js — The client requests page: add (standalone or linked by code or phone), Pending and Fulfilled tabs, fulfil, delete.
"use strict";

jest.mock("../../lib/whatsapp", () => require("../harness/fake-whatsapp"));
jest.mock("../../lib/ai", () => require("../harness/fake-ai"));
jest.mock("../../lib/supabase", () => require("../harness/fake-supabase"));

const request = require("supertest");
const { createHarness, closeHarness } = require("../harness/app");
const WebAuth = require("../../lib/webAuth");
const Leads = require("../../services/leads");
const Card = require("../../domain/leadCard");

jest.setTimeout(90000);

let h;
let tok;
beforeAll(async () => {
  h = await createHarness();
  const b = h.BROKERS.broker;
  const code = await WebAuth.issueLoginCode(h.pool, { id: b.id, agency_id: b.agency_id });
  tok = (await request(h.app.app).post("/api/v1/auth/code/verify").send({ phone: b.phone, code })).body.token;
});
afterAll(() => closeHarness());

const get = (p) => request(h.app.app).get(`/api/v1${p}`).set("Authorization", `Bearer ${tok}`);
const post = (p) => request(h.app.app).post(`/api/v1${p}`).set("Authorization", `Bearer ${tok}`);

test("add standalone and linked (by code and by phone), tabs, fulfil, delete", async () => {
  const broker = (await h.query("SELECT * FROM brokers WHERE id = $1", [h.BROKERS.broker.id]))[0];
  const lead = (await Leads.captureLead(h.pool, broker, { phones: ["01077778888"], name: "Req Client" })).lead;
  const ref = Card.refLabel(lead.ref);

  expect((await post("/client-requests").send({ q: "" })).status).toBe(422);
  const solo = await post("/client-requests").send({ q: "شقة 3 غرف في التجمع لحد 5 مليون" });
  expect(solo.status).toBe(200);
  expect(solo.body.lead).toBeNull();
  const byCode = await post("/client-requests").send({ q: "villa in sheikh zayed", lead: ref });
  expect(byCode.status).toBe(200);
  expect(byCode.body.lead.ref).toBe(ref);
  const byPhone = await post("/client-requests").send({ q: "شقة في الشيخ زايد", lead: "01077778888" });
  expect(byPhone.status).toBe(200);
  expect((await post("/client-requests").send({ q: "شقة في التجمع", lead: "L-9999" })).body.error).toBe("lead_not_found");

  const pending = await get("/client-requests?tab=pending");
  expect([pending.status, pending.body.error]).toEqual([200, undefined]);
  expect(pending.body.pending).toBe(3);
  expect(pending.body.items.filter((i) => i.lead && i.lead.ref === ref)).toHaveLength(2);

  expect((await post(`/client-requests/${solo.body.id}/fulfil`)).body.ok).toBe(true);
  const done = await get("/client-requests?tab=fulfilled");
  expect(done.body.items.map((i) => i.id)).toEqual([solo.body.id]);
  expect((await get("/client-requests")).body.pending).toBe(2);
  expect((await h.query("SELECT alerts_enabled FROM saved_searches WHERE id = $1", [solo.body.id]))[0].alerts_enabled).toBe(false);

  expect((await post(`/client-requests/${byCode.body.id}/delete`)).body.ok).toBe(true);
  expect((await post(`/client-requests/${byCode.body.id}/delete`)).status).toBe(404);
  expect((await get("/client-requests")).body.pending).toBe(1);
});

test("the web page: add, pending and fulfilled tabs, mark fulfilled, delete", async () => {
  const { signIn } = require("../harness/web");
  const { agent, csrf } = await signIn(h, "broker");
  const add = await agent.post("/app/requests").type("form").send({ _csrf: csrf, q: "شقة في الشيخ زايد لحد 6 مليون" });
  expect(add.status).toBe(303);
  const bad = await agent.post("/app/requests").type("form").send({ _csrf: csrf, q: "شقة في التجمع", lead: "L-9999" });
  expect(bad.headers.location).toContain("error=lead_not_found");
  const page = await agent.get("/app/requests");
  expect(page.status).toBe(200);
  expect(page.text).toContain("data-request=");
  const id = (page.text.match(/data-request="([0-9a-f-]{36})"/) || [])[1];
  expect((await agent.post(`/app/requests/${id}/fulfil`).type("form").send({ _csrf: csrf })).status).toBe(303);
  expect((await agent.get("/app/requests?tab=fulfilled")).text).toContain(`data-request="${id}"`);
  expect((await agent.post(`/app/requests/${id}/delete`).type("form").send({ _csrf: csrf })).status).toBe(303);
  expect((await agent.get("/app/requests?tab=fulfilled")).text).not.toContain(`data-request="${id}"`);
});

test("turning alerts off keeps standalone and linked requests visible and manageable", async () => {
  const [broker] = await h.query("SELECT * FROM brokers WHERE id = $1", [h.BROKERS.broker.id]);
  const { lead } = await Leads.captureLead(h.pool, broker, { phones: ["01077778889"], name: "Quiet Request Client" });
  const q = "شقة في الشيخ زايد لحد 6 مليون";
  const standalone = await post("/client-requests").send({ q, alerts: false });
  const linked = await post("/client-requests").send({ q, lead: Card.refLabel(lead.ref), alerts: false });
  expect([standalone.status, linked.status]).toEqual([200, 200]);
  const pending = await get("/client-requests");
  for (const id of [standalone.body.id, linked.body.id]) {
    expect(pending.body.items.find((item) => item.id === id)).toMatchObject({ alerts: false });
  }
  expect((await post(`/client-requests/${standalone.body.id}/fulfil`)).status).toBe(200);
  expect((await get("/client-requests?tab=fulfilled")).body.items).toEqual(expect.arrayContaining([
    expect.objectContaining({ id: standalone.body.id, alerts: false })
  ]));
});

test("a request follows the lead's current broker; one on the owner's private lead is not listed to managers", async () => {
  const ClientRequests = require("../../services/clientRequests");
  const A = h.BROKERS.broker.agency_id;
  const row = async (b) => (await h.query("SELECT * FROM brokers WHERE id = $1", [b.id]))[0];
  const first = await row(h.BROKERS.broker);
  const second = await row(h.BROKERS.colleague);
  const admin = await row(h.BROKERS.admin);
  const lead = (await Leads.captureLead(h.pool, first, { phones: ["01055550001"], name: "Moved Client" })).lead;
  await h.query("INSERT INTO saved_searches (agency_id, broker_id, lead_id, name, filters, alerts_enabled) VALUES ($1, $2, $3, 'moved-req', '{\"bedrooms\":3}'::jsonb, true)", [A, first.id, lead.id]);
  const names = async (actor) => (await ClientRequests.list(h.pool, actor, {})).items.filter((i) => i.lead?.name === "Moved Client").length;
  expect(await names(first)).toBe(1);
  await h.query("UPDATE leads SET assigned_broker_id = $1 WHERE id = $2", [second.id, lead.id]);
  expect(await names(first)).toBe(0);
  expect(await names(second)).toBe(1);

  const vip = (await Leads.captureLead(h.pool, first, { phones: ["01055550002"], name: "Vip Client" })).lead;
  await h.query("UPDATE leads SET is_private = true WHERE id = $1", [vip.id]);
  await h.query("INSERT INTO saved_searches (agency_id, broker_id, lead_id, name, filters, alerts_enabled) VALUES ($1, $2, $3, 'vip-req', '{\"bedrooms\":4}'::jsonb, true)", [A, first.id, vip.id]);
  const all = await ClientRequests.list(h.pool, admin, {});
  expect(all.items.every((i) => i.lead === null || /^L-\d+$/.test(i.lead.ref))).toBe(true);
  expect(all.items.some((i) => i.lead?.name === "Vip Client")).toBe(false);
  expect(all.total).toBe(all.items.length);
});

test("data-entry accounts are refused on every client-request route", async () => {
  const b = h.BROKERS.colleague;
  await h.query("UPDATE brokers SET role = 'data_entry' WHERE id = $1", [b.id]);
  const code = await WebAuth.issueLoginCode(h.pool, b);
  const client = request(h.app.app);
  const auth = await client.post("/api/v1/auth/code/verify").send({ phone: b.phone, code });
  expect(auth.status).toBe(200);
  const headers = { Authorization: `Bearer ${auth.body.token}` };
  expect((await client.get("/api/v1/client-requests").set(headers)).status).toBe(403);
  expect((await client.get("/api/v1/CLIENT-REQUESTS").set(headers)).status).toBe(403);
  expect((await client.post("/api/v1/client-requests").set(headers).send({ q: "villa in sheikh zayed" })).status).toBe(403);
  for (const action of ["fulfil", "delete"]) {
    expect((await client.post(`/api/v1/client-requests/00000000-0000-0000-0000-000000000001/${action}`).set(headers)).status).toBe(403);
  }
});
