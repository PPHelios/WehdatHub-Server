// tests/api/platform-owner.test.js — The platform owner's dashboard calls: closed to everyone else, the shapes the app reads, the
// problem list (fixed, came back, ignored), the test mark, targets, and where a sign-up came from.
"use strict";

jest.mock("../../lib/whatsapp", () => require("../harness/fake-whatsapp"));
jest.mock("../../lib/ai", () => require("../harness/fake-ai"));
jest.mock("../../lib/supabase", () => require("../harness/fake-supabase"));

const request = require("supertest");
const { createHarness, closeHarness } = require("../harness/app");
const { getConfig, resetConfig } = require("../../config");
const WebAuth = require("../../lib/webAuth");
const ErrorReports = require("../../lib/errorReports");
const UsageLog = require("../../lib/usageLog");
const TrialSignup = require("../../services/trialSignup");
const Signup = require("../../services/signup");

jest.setTimeout(120000);

let h;
let owner;
const call = (method, path, auth, body) => {
  const r = request(h.app.app)[method](`/api/v1/platform${path}`);
  if (auth) r.set(auth);
  return method === "post" ? r.send(body || {}) : r;
};
async function login(who) {
  await h.seedBroker(who);
  const b = h.BROKERS[who];
  const code = await WebAuth.issueLoginCode(h.pool, { id: b.id, agency_id: b.agency_id });
  const res = await request(h.app.app).post("/api/v1/auth/code/verify").send({ phone: b.phone, code });
  return { Authorization: `Bearer ${res.body.token}` };
}
beforeEach(async () => {
  h = await createHarness();
  process.env.OWNER_BROKER_IDS = h.BROKERS.admin.id;
  resetConfig();
  owner = await login("admin");
});
afterAll(async () => {
  delete process.env.OWNER_BROKER_IDS;
  resetConfig();
  await closeHarness();
});

const A = () => h.BROKERS.admin.agency_id;

test("every new call answers 404 to an agency's own owner and manager, and 401 without a session", async () => {
  const id = A();
  const calls = [
    ["get", "/today"], ["get", "/agencies"], ["get", `/agencies/${id}`], ["get", "/money"], ["get", "/growth"], ["get", "/quality"], ["get", "/problems"], ["get", "/settings"],
    ["post", "/targets", { paying: 5 }], ["post", "/whatsapp-auth", { enabled: true }], ["post", "/problems/state", { key: "e:x", state: "fixed" }], ["post", `/agencies/${id}/test`, { on: true }], ["post", `/agencies/${id}/source`, { source: "google" }],
    ["post", `/agencies/${id}/extend`, { months: 1, amount: 199 }], ["get", "/deletions"], ["post", `/deletions/${id}/done`]
  ];
  const others = [await login("owner"), await login("broker")];
  for (const [method, path, body] of calls) {
    for (const auth of others) expect([path, (await call(method, path, auth, body)).status]).toEqual([path, 404]);
    expect([path, (await call(method, path, null, body)).status]).toEqual([path, 401]);
  }
  expect(await h.query("SELECT 1 FROM app_settings WHERE key = 'owner_targets'")).toHaveLength(0);
  expect((await h.query("SELECT is_test, signup_source FROM agencies WHERE id = $1", [id]))[0]).toEqual({ is_test: false, signup_source: null });
});

test("the pages answer in the shapes the app reads", async () => {
  await h.seedBroker("owner");
  const today = await call("get", "/today", owner);
  expect(today.status).toBe(200);
  expect(Object.keys(today.body).sort()).toEqual(["asOf", "kpis", "needs", "trend"]);
  expect(today.body.kpis).toHaveLength(8);
  for (const k of today.body.kpis) expect(Object.keys(k).sort()).toEqual(["extra", "id", "open", "prev", "target", "tone", "unit", "value"]);
  expect(today.body.trend).toHaveLength(12);
  const list = await call("get", "/agencies?filter=nonsense&q=alpha", owner);
  expect(list.body.items).toHaveLength(1);
  expect(list.body.counts.all).toBe(2);
  const one = await call("get", `/agencies/${A()}`, owner);
  expect(one.body.agency.id).toBe(A());
  expect(one.body.insight).toMatchObject({ id: A(), source: "pilot", monthlyEgp: 0, days: expect.any(Array), contact: { name: expect.any(String), phone: expect.stringMatching(/^20\d{10}$/) } });
  expect(one.body.insight.record).toBeUndefined();
  expect((await call("get", "/agencies/00000000-0000-0000-0000-000000000001", owner)).status).toBe(404);
  expect((await call("get", "/money", owner)).body.movement).toMatchObject({ start: 0, end: 0 });
  expect((await call("get", "/growth", owner)).body.staying).toHaveLength(6);
  expect((await call("get", "/quality", owner)).body.peopleTrend).toHaveLength(8);
  expect((await call("get", "/settings", owner)).body).toEqual({
    signupOpen: expect.any(Boolean),
    paymentChannels: { sms: false, telegram: false },
    targets: {},
    whatsapp: {
      month: expect.stringMatching(/^\d{4}-\d{2}-01$/),
      total: 0,
      auth: 0,
      loginCodes: 0,
      signupCodes: 0,
      welcomeMsgs: 0,
      enabled: false,
      allowOverCap: false,
      authCap: 900,
      totalCap: 950,
      free: 1000,
      warnAt: 800
    }
  });
  expect((await call("post", "/whatsapp-auth", owner, { enabled: true })).body).toEqual({ ok: true });
  expect((await call("get", "/settings", owner)).body.whatsapp).toMatchObject({ enabled: true, allowOverCap: false });
  expect((await call("post", "/whatsapp-auth", owner, { allowOverCap: true })).body).toEqual({ ok: true });
  expect((await call("get", "/settings", owner)).body.whatsapp).toMatchObject({ enabled: true, allowOverCap: true });
});

test("targets: saved one by one, removed with null, and a bad one changes nothing", async () => {
  expect((await call("post", "/targets", owner, { paying: 20, uptime: 99.5 })).body).toEqual({ ok: true, targets: { paying: 20, uptime: 99.5 } });
  expect((await call("post", "/targets", owner, { paying: null, at_risk: 3 })).body.targets).toEqual({ uptime: 99.5, at_risk: 3 });
  for (const bad of [{ nope: 1 }, { paying: -1 }, { paying: "5" }, { uptime: 101 }, {}, { constructor: 1 }]) expect((await call("post", "/targets", owner, bad)).status).toBe(422);
  expect((await call("get", "/settings", owner)).body.targets).toEqual({ uptime: 99.5, at_risk: 3 });
  const paying = (await call("get", "/today", owner)).body.kpis.find((k) => k.id === "at_risk");
  expect(paying.target).toBe(3);
});

test("the test mark and the source of an agency", async () => {
  expect((await call("post", `/agencies/${A()}/test`, owner, { on: true })).body).toEqual({ ok: true });
  const listed = await call("get", "/agencies?filter=test", owner);
  expect(listed.body.items.map((r) => r.id)).toEqual([A()]);
  expect((await call("get", "/today", owner)).body.kpis.find((k) => k.id === "active_agencies").extra.total).toBe(1);
  expect((await call("post", `/agencies/${A()}/test`, owner, { on: "yes" })).status).toBe(422);
  expect((await call("post", `/agencies/${A()}/source`, owner, { source: "google" })).status).toBe(200);
  expect((await call("post", `/agencies/${A()}/source`, owner, { source: "tv" })).status).toBe(422);
  expect((await h.query("SELECT signup_source FROM agencies WHERE id = $1", [A()]))[0].signup_source).toBe("google");
  expect((await call("post", `/agencies/${A()}/source`, owner, { source: null })).status).toBe(200);
  expect((await call("post", "/agencies/00000000-0000-0000-0000-000000000001/test", owner, { on: true })).status).toBe(404);
  expect((await h.query("SELECT operation_type FROM operation_logs WHERE operation_type IN ('owner_test_mark', 'owner_signup_source') ORDER BY id")).length).toBe(3);
});

describe("problems", () => {
  let alerts;
  const config = () => ({ ...getConfig(), alerts: { telegramToken: "t", telegramChatId: "1", everyMin: 60 } });
  const hit = async (who = "broker") => {
    const err = new Error("boom in the list");
    err.stack = `Error: boom in the list\n    at show (${process.cwd()}/web/routes/x.js:1:1)`;
    await ErrorReports.capture(err, { pool: h.pool, source: "web", broker: h.BROKERS[who], path: "/app/units", config: config(), fetchImpl: async (_url, o) => (alerts.push(JSON.parse(o.body).text), { ok: true }) });
    await new Promise((r) => setTimeout(r, 30));
  };
  const open = async (q = "") => (await call("get", `/problems?state=open${q}`, owner)).body;
  const closed = async () => (await call("get", "/problems?state=closed", owner)).body;
  const set = (key, state) => call("post", "/problems/state", owner, { key, state });
  beforeEach(async () => {
    alerts = [];
    await h.seedBroker("broker");
    await h.seedBroker("owner");
  });

  test("a fixed error closes, comes back open with a new alert, and can be opened again by hand", async () => {
    await hit();
    await hit("owner");
    expect(alerts).toHaveLength(1);
    expect(alerts[0]).toMatch(/https?:\/\/\S+\/app\/owner\?tab=problems$/);
    const [p] = (await open()).items;
    expect(p).toMatchObject({ kind: "error", n: 2, people: 2, state: "open", cameBack: false, isTest: false, agencies: [{ id: A(), name: expect.any(String) }], reporter: null });
    expect(typeof p.lastId).toBe("string");
    expect((await set(p.key, "fixed")).body).toEqual({ ok: true });
    expect(await open()).toEqual({ items: [], counts: { errors: 0, reports: 0, slow: 0 } });
    expect((await closed()).items[0]).toMatchObject({ key: p.key, state: "fixed", cameBack: false });

    await hit();
    expect(alerts).toHaveLength(2); // within the hour, but its return is news
    expect(alerts[1]).toContain("came back");
    expect((await open()).items).toEqual([expect.objectContaining({ key: p.key, state: "open", cameBack: true, n: 1 })]);
    expect((await closed()).items).toEqual([]);

    await set(p.key, "open");
    expect((await open()).items[0]).toMatchObject({ cameBack: false, n: 3 });
  });

  test("an ignored error stays closed and silent when it happens again", async () => {
    await hit();
    const [p] = (await open()).items;
    await set(p.key, "ignored");
    await hit();
    await hit("owner");
    expect(alerts).toHaveLength(1);
    expect((await open()).items).toEqual([]);
    expect((await closed()).items[0]).toMatchObject({ key: p.key, state: "ignored", n: 3 });
    expect((await h.query("SELECT count(*)::int AS n FROM error_events WHERE resolved_at IS NULL"))[0].n).toBe(0);
    expect((await call("get", "/today", owner)).body.kpis.find((k) => k.id === "people_errors").value).toBe(0);
    await set(p.key, "open");
    expect((await open()).items[0]).toMatchObject({ state: "open", n: 3 });
  });

  test("each report is its own item; kinds, bad keys and test agencies", async () => {
    for (const text of ["first", "second"]) await h.query("INSERT INTO error_events (kind, source, fingerprint, message, agency_id, broker_id) VALUES ('report', 'app', 'report', $1, $2, $3)", [text, A(), h.BROKERS.broker.id]);
    await hit();
    expect((await open()).counts).toEqual({ errors: 1, reports: 2, slow: 0 });
    const { items } = await open("&kind=report");
    expect(items.map((p) => p.kind)).toEqual(["report", "report"]);
    expect(items[0].reporter).toEqual({ name: expect.any(String), agency: expect.any(String) });
    await set(items[0].key, "ignored");
    expect((await open("&kind=report")).items.map((p) => p.key)).toEqual([items[1].key]);
    expect((await closed()).items).toEqual([expect.objectContaining({ key: items[0].key, state: "ignored" })]);
    expect((await set("r:999999", "fixed")).status).toBe(404);
    expect((await set("e:unknown", "fixed")).status).toBe(404);
    expect((await set("r:abc", "fixed")).status).toBe(422);
    expect((await set(items[1].key, "gone")).status).toBe(422);
    await call("post", `/agencies/${A()}/test`, owner, { on: true });
    expect((await open("&kind=error")).items[0]).toMatchObject({ isTest: true, people: 1 });
  });
});

test("where a sign-up came from is kept through to the agency; an unknown answer is ignored", async () => {
  await Signup.setOpen(h.pool, true);
  const start = (phone, extra) => TrialSignup.start(h.pool, { agency: "New Co", name: "Nora", phone, ...extra }, { username: "test_bot" });
  expect((await start("01022223333", { source: "instagram" })).ok).toBe(true);
  expect((await start("01022223334", { source: "tv" })).ok).toBe(true);
  const rows = await h.query("SELECT source FROM trial_signups ORDER BY id");
  expect(rows.map((r) => r.source)).toEqual(["instagram", null]);
});

test("the first page of the day is counted once as use (the row was never written before)", async () => {
  const b = { id: h.BROKERS.admin.id, agency_id: A() };
  await h.query("DELETE FROM usage_events");
  const day = new Date(Date.now() + 5 * 24 * 3600 * 1000);
  await UsageLog.markActive(h.pool, b, "web", day);
  await UsageLog.markActive(h.pool, b, "web", day);
  expect(await h.query("SELECT event, channel FROM usage_events")).toEqual([{ event: "active", channel: "web" }]);
});

test("the app extends an agency's paid time and closes a deletion request, with the same rules as the website", async () => {
  const id = h.AGENCY_B;
  await h.query("UPDATE agencies SET pilot = false, plan = 'solo', paid_until = now() + interval '10 days' WHERE id = $1", [id]);
  expect((await call("post", `/agencies/${id}/extend`, owner, { months: 1 })).body).toMatchObject({ error: "invalid", field: "amount" });
  const ok = await call("post", `/agencies/${id}/extend`, owner, { months: 1, amount: 199 });
  expect(ok.body).toMatchObject({ ok: true, payment: { amount_egp: 199, months: 1, gift: false } });
  expect((await call("post", `/agencies/${id}/plan`, owner, { plan: "team", months: 0 })).body).toMatchObject({ error: "shortens_paid_time", message: expect.any(String) });
  await require("../../services/accountDeletion").requestDeletion(h.pool, h.BROKERS.colleague, { source: "app", confirm: "DELETE" });
  const { items } = (await call("get", "/deletions", owner)).body;
  expect(items).toEqual([expect.objectContaining({ scope: "account", person: "Broker Two", dueAt: expect.any(String) })]);
  expect((await call("post", `/deletions/${items[0].id}/done`, owner)).body).toEqual({ ok: true });
  expect((await call("get", "/deletions", owner)).body).toEqual({ items: [] });
});
