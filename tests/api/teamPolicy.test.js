// tests/api/teamPolicy.test.js — The agency's notification policy from the app: owner and managers only; a manager cannot change what the owner locked.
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
const api = () => request(h.app.app);
const row = (body, kind) => body.kinds.find((k) => k.kind === kind);

test("a broker cannot read or change the policy", async () => {
  const a = await auth("broker");
  expect((await api().get("/api/v1/team/notification-policy").set(a)).status).toBe(403);
  expect((await api().put("/api/v1/team/notification-policy").set(a).send({ kinds: {} })).status).toBe(403);
});

test("the owner sets and locks a kind; a manager then cannot change it", async () => {
  const owner = await auth("owner");
  const put = await api().put("/api/v1/team/notification-policy").set(owner).send({ kinds: { match: { on: false, lock: true } } });
  expect(put.status).toBe(200);
  expect(row(put.body, "match")).toMatchObject({ on: false, lock: "owner", mayChange: true });
  expect(row(put.body, "assignment").urgent).toBe(true);

  const manager = await auth("manager");
  const seen = await api().get("/api/v1/team/notification-policy").set(manager);
  expect(row(seen.body, "match")).toMatchObject({ lock: "owner", mayChange: false });
  // A manager's form leaves the owner's locked row alone: it is skipped, not overwritten.
  const mput = await api().put("/api/v1/team/notification-policy").set(manager).send({ kinds: { match: { on: true }, share_opened: { frequency: "daily" } } });
  expect(mput.status).toBe(200);
  expect(row(mput.body, "match")).toMatchObject({ on: false, lock: "owner" });
  expect(row(mput.body, "share_opened").frequency).toBe("daily");
});

test("a null row clears the entry", async () => {
  const owner = await auth("owner");
  await api().put("/api/v1/team/notification-policy").set(owner).send({ kinds: { match: { on: false } } });
  const cleared = await api().put("/api/v1/team/notification-policy").set(owner).send({ kinds: { match: null } });
  expect(row(cleared.body, "match")).toMatchObject({ on: null, lock: null });
});
