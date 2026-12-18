// The picker's booked times, the "pick a time" link, the broker's own day, and free no-answer replies.
"use strict";

jest.mock("../../lib/whatsapp", () => require("../harness/fake-whatsapp"));
jest.mock("../../lib/telegram", () => require("../harness/fake-telegram"));
jest.mock("../../lib/ai", () => require("../harness/fake-ai"));
jest.mock("../../lib/supabase", () => require("../harness/fake-supabase"));

const request = require("supertest");
const { createHarness, closeHarness } = require("../harness/app");
const WebAuth = require("../../lib/webAuth");
const Leads = require("../../services/leads");

jest.setTimeout(90000);

let h;
beforeAll(async () => { h = await createHarness(); });
afterAll(() => closeHarness());

const api = () => request(h.app.app);
async function auth(who) {
  const b = h.BROKERS[who];
  const code = await WebAuth.issueLoginCode(h.pool, { id: b.id, agency_id: b.agency_id });
  return { Authorization: `Bearer ${(await api().post("/api/v1/auth/code/verify").send({ phone: b.phone, code })).body.token}` };
}
const row = async (who) => (await h.query("SELECT * FROM brokers WHERE id = $1", [h.BROKERS[who].id]))[0];
const ask = async (hdr, body) => (await api().post("/api/v1/assistant/query").set(hdr).send({ mode: "auto", ...body })).body;
const spent = async (actionId) => (await h.query("SELECT credits_amount FROM helper_actions WHERE action_id = $1", [actionId]))[0].credits_amount;

test("slots are the asker's own showings and calls, with the client's name", async () => {
  const mine = await auth("broker");
  const day = 86_400_000;
  const showing = (await Leads.captureLead(h.pool, await row("broker"), { phones: "01011110001", name: "Own Showing" })).lead;
  const call = (await Leads.captureLead(h.pool, await row("broker"), { phones: "01011110002", name: "Own Call" })).lead;
  const other = (await Leads.captureLead(h.pool, await row("colleague"), { phones: "01011110003", name: "Colleague Client" })).lead;
  const at = new Date(Date.now() + 2 * day).toISOString();
  for (const [hdr, lead, path] of [[mine, showing, "viewing"], [mine, call, "follow-up"], [await auth("colleague"), other, "viewing"]]) {
    const res = await api().post(`/api/v1/leads/L-${String(lead.ref).padStart(4, "0")}/${path}`).set(hdr).send({ at, version: undefined });
    expect(res.status).toBeLessThan(300);
  }
  const res = await api().get("/api/v1/slots").set(mine).query({ from: new Date().toISOString(), to: new Date(Date.now() + 14 * day).toISOString() });
  expect(res.status).toBe(200);
  expect(res.body.items.map((i) => `${i.kind}:${i.leadName}`).sort()).toEqual(["call:Own Call", "showing:Own Showing"]);
});

test.each([["remind me to call Picker Client", "call"], ["book a showing for Picker Client", "viewing"]])("%s without a time links to the picker", async (q, schedule) => {
  await Leads.captureLead(h.pool, await row("broker"), { phones: "01011110009", name: "Picker Client" });
  const r = await ask(await auth("broker"), { q, lang: "en" });
  expect(r.links).toEqual([expect.objectContaining({ screen: "Lead", params: { ref: expect.stringMatching(/^L-\d{4}$/), schedule } })]);
});

test("a broker gets their own day, with follow-ups, but not monthly stats", async () => {
  const hdr = await auth("broker");
  const today = await ask(hdr, { q: "today's summary", lang: "en" });
  expect(today.notForRole).toBeFalsy();
  expect(today.headline).toBe("Your activity");
  expect(today.cards[0].items.map((i) => i.label)).toEqual(expect.arrayContaining(["Calls", "Showings booked", "Follow-ups still open", "New leads"]));
  expect((await ask(hdr, { q: "my stats this month", lang: "en" })).notForRole).toBe(true);
});

test("no answer and no AI is free; an answer costs 1", async () => {
  const hdr = await auth("admin");
  await ask(hdr, { q: "zzz qqq", actionId: "free-gibberish" });
  await ask(hdr, { q: "what did Zzyx do this week", actionId: "free-unknown-name" });
  await ask(hdr, { q: "unassigned leads", actionId: "paid-answer" });
  expect(await spent("free-gibberish")).toBe(0);
  expect(await spent("free-unknown-name")).toBe(0);
  expect(await spent("paid-answer")).toBe(1);
  await ask(await auth("broker"), { q: "best lead source", actionId: "free-refused" });
  expect(await spent("free-refused")).toBe(0);
});
