// tests/web/ai-charge.test.js — One price per user action (services/aiCharge.js) and the app's client commands.
"use strict";

jest.mock("../../lib/whatsapp", () => require("../harness/fake-whatsapp"));
jest.mock("../../lib/ai", () => require("../harness/fake-ai"));
jest.mock("../../lib/supabase", () => require("../harness/fake-supabase"));

const crypto = require("crypto");
const request = require("supertest");
const AI = require("../../lib/ai");
const Credits = require("../../services/credits");
const Charge = require("../../services/aiCharge");
const AiLog = require("../../services/aiUsageLog");
const Leads = require("../../services/leads");
const { createHarness, closeHarness } = require("../harness/app");

jest.setTimeout(90000);

const SEARCH = { intent: "search", language: "ar", filters: { property_types: ["apartment"], bedrooms_min: 3 } };
const UPDATE = { lead_name: "أحمد", stage: "negotiation", note: "عايز خصم" };

let h;
let me;
let token;
afterAll(closeHarness);
beforeEach(async () => {
  h = await createHarness();
  me = h.BROKERS.broker;
  token = await apiToken(me);
  AI.reset();
  AI.respond((c) => (c.operation === "lead_update" ? UPDATE : c.operation === "transcribe" ? "شقة 3 غرف" : SEARCH));
});

async function apiToken(b) {
  const code = await require("../../lib/webAuth").issueLoginCode(h.pool, { id: b.id, agency_id: b.agency_id });
  return (await request(h.app.app).post("/api/v1/auth/code/verify").send({ phone: b.phone, code })).body.token;
}
const get = (url) => request(h.app.app).get(`/api/v1${url}`).set("Authorization", `Bearer ${token}`);
const post = (url, body) => request(h.app.app).post(`/api/v1${url}`).set("Authorization", `Bearer ${token}`).send(body);
const used = () => Credits.usedThisMonth(h.pool, me.agency_id);
const search = (q, extra = "") => get(`/search?q=${encodeURIComponent(q)}${extra}`);

async function newLead(name, owner = me) {
  const r = await Leads.captureLead(h.pool, owner, { phones: [`010${crypto.randomInt(10000000, 99999999)}`], name, kind: "buyer", source: "test", lawfulBasis: "client_request" });
  return r.lead;
}

test("a typed search is 1 credit; paging, status, order and 'without them' are free", async () => {
  expect((await search("شقة 3 غرف في هايد بارك")).status).toBe(200);
  expect(await used()).toBe(1);
  for (const extra of ["&offset=20", "&status=sold", "&sort=price_asc", "&drop=1", "&market=resale"]) await search("شقة 3 غرف في هايد بارك", extra);
  expect(await used()).toBe(1);
  await search("فيلا في التجمع");
  expect(await used()).toBe(2);
  const log = await AiLog.list(h.pool, me.agency_id);
  expect(log.rows.map((r) => [r.feature, r.credits])).toEqual([["search_action", 1], ["search_action", 1]]);
});

test("a follow-up of a voice note is free only with its own token and text", async () => {
  const q = "شقة 3 غرف";
  await search(q, `&voiceToken=${Charge.voiceToken(me.id, q)}`);
  await search(q, "&offset=20");
  expect(await used()).toBe(0);
  const other = "فيلا 4 غرف";
  await search(other, `&voiceToken=${Charge.voiceToken(me.id, q)}&voice=1`);
  expect(await used()).toBe(1);
  expect(Charge.voicePaid(Charge.voiceToken(me.id, q), h.BROKERS.colleague.id, q)).toBe(false);
  expect(Charge.voicePaid(Charge.voiceToken(me.id, q, Date.now() - 6 * 60 * 1000), me.id, q)).toBe(false);
});

test("without credits the search still works, free", async () => {
  const spy = jest.spyOn(require("../../services/billing"), "checkAllowance").mockRejectedValue(Object.assign(new Error("none"), { code: "PLAN_QUOTA_EXCEEDED" }));
  const res = await search("شقة غرفتين");
  spy.mockRestore();
  expect(res.status).toBe(200);
  expect(await used()).toBe(0);
  expect(AI.calls).toHaveLength(0);
});

test("a voice upload returns a token; a long note is refused", async () => {
  const send = (bytes) => post("/search/voice").attach("voice", Buffer.alloc(bytes, 1), { filename: "n.m4a", contentType: "audio/mp4" });
  const ok = await send(1000);
  expect(ok.body.q).toBe("شقة 3 غرف");
  expect(Charge.voicePaid(ok.body.voiceToken, me.id, ok.body.q)).toBe(true);
  const long = await send(3 * 1024 * 1024 + 1);
  expect(long.status).toBe(413);
  expect(long.body.error).toBe("voice_too_long");
});

test("a command is read without writing, then applied once: 1 credit in total, retries included", async () => {
  const lead = await newLead("أحمد سمير");
  await newLead("أحمد مش بتاعي", h.BROKERS.colleague);
  await newLead("منى");
  const read = await post("/leads/command", { text: "أحمد عايز خصم" });
  expect(read.body).toMatchObject({ kind: "command", change: { stage: "negotiation", note: "عايز خصم" }, name: "أحمد" });
  expect(read.body.candidates.map((c) => c.name)).toEqual(["أحمد سمير"]);
  expect(await used()).toBe(1);
  expect((await h.query("SELECT stage FROM leads WHERE id = $1", [lead.id]))[0].stage).toBe(lead.stage);

  const body = { version: lead.version, requestId: crypto.randomUUID(), stage: "negotiation", note: "عايز خصم", readToken: read.body.readToken };
  const first = await post(`/leads/L-${lead.ref}/update`, body);
  expect(first.status).toBe(200);
  const again = await post(`/leads/L-${lead.ref}/update`, body);
  expect(again.status).toBe(200);
  expect(again.body.lead.version).toBe(first.body.lead.version);
  expect((await h.query("SELECT count(*)::int AS n FROM lead_events WHERE lead_id = $1 AND kind = 'note'", [lead.id]))[0].n).toBe(1);
  expect(await used()).toBe(1);

  // The same readToken does not pay a second command.
  await post(`/leads/L-${lead.ref}/update`, { version: first.body.lead.version, requestId: crypto.randomUUID(), note: "تاني", readToken: read.body.readToken });
  expect(await used()).toBe(2);
});

test("a pattern command costs 1 at apply; voice covers it; old builds are not charged", async () => {
  const lead = await newLead("سارة");
  const url = `/leads/L-${lead.ref}/update`;
  const a = await post(url, { version: lead.version, requestId: crypto.randomUUID(), contacted: true });
  expect(a.status).toBe(200);
  expect(await used()).toBe(1);
  const text = "كلمت سارة";
  const b = await post(url, { version: a.body.lead.version, requestId: crypto.randomUUID(), note: "x", text, voiceToken: Charge.voiceToken(me.id, text) });
  const c = await post(url, { version: b.body.lead.version, note: "old app" });
  expect(c.status).toBe(200);
  expect(await used()).toBe(1);
});

test("a follow-up: past and unknown unit are refused", async () => {
  const lead = await newLead("هدى");
  const url = `/leads/L-${lead.ref}/update`;
  const base = { version: lead.version, requestId: crypto.randomUUID() };
  expect((await post(url, { ...base, followUp: { at: "2020-01-01T10:00:00Z", kind: "call" } })).body.error).toBe("follow_up_past");
  expect((await post(url, { ...base, followUp: { at: "2099-01-01T10:00:00Z", kind: "viewing", unitCode: "NOPE-1" } })).body.error).toBe("unit_not_found");
  expect((await post(url, { ...base, followUp: { at: "2099-01-01T10:00:00Z", kind: "call" } })).status).toBe(200);
});

test("a search sent to the command reader is free there; problems and AI failures are said", async () => {
  AI.respond(() => ({ is_search: true }));
  expect((await post("/leads/command", { text: "عايز شقة في زايد" })).body).toEqual({ kind: "search" });
  AI.respond(() => ({ lead_name: "منى", more_clients: true, stage: "interested" }));
  expect((await post("/leads/command", { text: "منى وسارة مهتمين" })).body.problem).toBe("multiple_clients");
  await h.query("DELETE FROM operation_logs");
  AI.respond(() => new Error("down"));
  const down = await post("/leads/command", { text: "كلمت منى" });
  expect([down.status, down.body.error]).toEqual([503, "ai_unavailable"]);
  expect(await used()).toBe(0);
});

test("2027 Gemini prices apply from 1 January 2027", () => {
  const { estimateCostUsd, getConfig } = require("../../config");
  const cost = (at) => estimateCostUsd("gemini-3.6-flash", 1e6, 0, getConfig().ai.prices, new Date(at));
  expect(cost("2026-12-31T23:59:59Z")).toBeCloseTo(0.75);
  expect(cost("2027-01-01T00:00:00Z")).toBeCloseTo(1.5);
});

test("flyers have no price; old photo-ordering rows keep theirs", async () => {
  expect(await Credits.creditsFor(h.pool, "flyer")).toBe(0);
  await h.query("INSERT INTO operation_logs (agency_id, broker_id, operation_type, status, model_used, metadata, created_at) VALUES ($1, $2, 'vision_curation', 'success', 'm', '{}', NOW())", [me.agency_id, me.id]);
  expect(await used()).toBe(3);
  expect((await AiLog.list(h.pool, me.agency_id)).rows[0].credits).toBe(3);
});

test("a voice note's words add nothing on assistant, ask and project results, with or without its token's own endpoint", async () => {
  AI.respond((c) => (c.operation === "assistant" ? { answer: "تمام", found: true } : SEARCH));
  const q = "مشاريع في التجمع";
  const voiceToken = Charge.voiceToken(me.id, q);
  const spy = jest.spyOn(require("../../services/billing"), "checkAllowance");
  expect((await post("/assistant/query", { q, voiceToken })).status).toBe(200);
  expect((await post("/ask", { question: q, voiceToken })).status).toBe(200);
  expect((await get(`/ask/results?q=${encodeURIComponent(q)}&voiceToken=${voiceToken}`)).status).toBe(200);
  expect((await post("/assistant/query", { q: "شقة 3 غرف في التجمع", mode: "resale", voiceToken: Charge.voiceToken(me.id, "شقة 3 غرف في التجمع") })).status).toBe(200);
  expect(spy).not.toHaveBeenCalled();
  spy.mockRestore();
  expect(await used()).toBe(0);
});

test("typed project results alone cost 1", async () => {
  await get(`/ask/results?q=${encodeURIComponent("مشاريع في زايد")}`);
  await get(`/ask/results?q=${encodeURIComponent("مشاريع في زايد")}&page=2`);
  expect(await used()).toBe(1);
});
