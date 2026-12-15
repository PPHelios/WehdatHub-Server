// A misspelled name gets buttons for the closest real people; tapping one answers for that person.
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
beforeAll(async () => {
  h = await createHarness();
  await h.query("UPDATE brokers SET name = 'جوزيف عادل' WHERE id = $1", [h.BROKERS.colleague.id]);
});
afterAll(() => closeHarness());

const api = () => request(h.app.app);
async function auth(who) {
  const b = h.BROKERS[who];
  const code = await WebAuth.issueLoginCode(h.pool, { id: b.id, agency_id: b.agency_id });
  return { Authorization: `Bearer ${(await api().post("/api/v1/auth/code/verify").send({ phone: b.phone, code })).body.token}` };
}
const ask = async (hdr, body) => (await api().post("/api/v1/assistant/query").set(hdr).send({ mode: "auto", ...body })).body;
const names = (r) => [...(r.choices || []), ...(r.cards?.[0]?.options || [])].map((c) => c.label);

test.each(["what did Joseph do last week", "does Joseph have showings today", "how many calls did Joseph make today", "deals closed by Joseph this month"])("%s: offers the real name, then answers", async (q) => {
  const hdr = await auth("admin");
  const actionId = `dym-${q}`.slice(0, 80);
  const first = await ask(hdr, { q, actionId });
  expect(first.intent).toBe("disambiguate");
  expect(names(first).join()).toContain("جوزيف عادل");
  const pick = first.choices?.[0];
  const next = await ask(hdr, pick ? { q, actionId, selection: pick.id } : { q: first.cards[0].options[0].query });
  expect(next.intent).not.toBe("disambiguate");
  expect(JSON.stringify(next)).toContain("جوزيف عادل");
});

test("a broker asking about a colleague is still refused, with no names offered", async () => {
  const r = await ask(await auth("broker"), { q: "what did Joseph do last week" });
  expect(r.notForRole).toBe(true);
  expect(names(r)).toEqual([]);
});

test("a command with a misspelled client offers that client and writes nothing", async () => {
  const [me] = await h.query("SELECT * FROM brokers WHERE id = $1", [h.BROKERS.broker.id]);
  await Leads.captureLead(h.pool, me, { phones: "01077776666", name: "جاسمين فؤاد" });
  const r = await ask(await auth("broker"), { q: "called Jasmine, no answer" });
  expect((r.choices || []).map((c) => c.label).join()).toContain("جاسمين فؤاد");
  expect(r.confirmPayload || r.preview).toBeFalsy();
});
