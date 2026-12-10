// tests/api/ai-limits-fx.test.js — /api/v1 AI limits and FX rates: role matrix, agency scope, validation.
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

async function login(who, role) {
  const b = await h.seedBroker(who);
  if (role) await h.query("UPDATE brokers SET role = $2 WHERE id = $1", [b.id, role]);
  const code = await WebAuth.issueLoginCode(h.pool, { id: b.id, agency_id: b.agency_id });
  const res = await request(h.app.app).post("/api/v1/auth/code/verify").send({ phone: b.phone, code });
  return { Authorization: `Bearer ${res.body.token}` };
}
const api = () => request(h.app.app);
const calls = (a) => [
  api().post("/api/v1/usage/ai-limits").set(a).send({ mode: "per_user", defaultCredits: 5 }),
  api().post("/api/v1/usage/ai-limits/managers").set(a).send({ allowed: true }),
  api().get("/api/v1/fx").set(a),
  api().post("/api/v1/fx").set(a).send({ USD: "50", EUR: "55" })
];

test("broker, team_lead and data_entry get 403 on all four routes", async () => {
  for (const [who, role] of [["broker", null], ["colleague", "team_lead"], ["admin", "data_entry"]]) {
    const a = await login(who, role);
    for (const r of calls(a)) expect((await r).status).toBe(403);
  }
});

test("manager: fx allowed, ai-limits 403 until the owner allows, managers switch owner-only", async () => {
  const m = await login("manager");
  const o = await login("owner");
  expect((await api().get("/api/v1/fx").set(m)).status).toBe(200);
  expect((await api().post("/api/v1/usage/ai-limits").set(m).send({ mode: "per_user" })).status).toBe(403);
  expect((await api().post("/api/v1/usage/ai-limits/managers").set(m).send({ allowed: true })).status).toBe(403);
  const on = await api().post("/api/v1/usage/ai-limits/managers").set(o).send({ allowed: true });
  expect(on.status).toBe(200);
  expect(on.body.ai.managerCanEdit).toBe(true);
  expect((await api().post("/api/v1/usage/ai-limits").set(m).send({ mode: "per_user", defaultCredits: 7 })).status).toBe(200);
});

test("owner saves limits and fx; bad input is 422", async () => {
  const o = await login("owner");
  const ok = await api().post("/api/v1/usage/ai-limits").set(o).send({ mode: "per_user", defaultCredits: 9, overrides: { [h.BROKERS.broker.id]: 3 } });
  expect(ok.status).toBe(200);
  expect(ok.body.ai).toMatchObject({ mode: "per_user", defaultCredits: 9, canEdit: true });
  expect(ok.body.ai.people.find((p) => p.id === h.BROKERS.broker.id).override).toBe(3);
  expect((await api().post("/api/v1/usage/ai-limits").set(o).send({ mode: "nope" })).status).toBe(422);
  const fx = await api().post("/api/v1/fx").set(o).send({ USD: "48.5", EUR: "52" });
  expect(fx.status).toBe(200);
  expect(fx.body.rates).toMatchObject({ USD: 48.5, EUR: 52 });
  expect((await api().get("/api/v1/fx").set(o)).body.rates).toMatchObject({ USD: 48.5, EUR: 52 });
  expect((await api().post("/api/v1/fx").set(o).send({ USD: "abc", EUR: "52" })).status).toBe(422);
});

test("agency isolation: another agency's broker id is not changed, and fx is per agency", async () => {
  const o = await login("owner");
  const rival = h.BROKERS.rival;
  await api().post("/api/v1/usage/ai-limits").set(o).send({ overrides: { [rival.id]: 1 } });
  expect((await h.query("SELECT ai_user_credits FROM brokers WHERE id = $1", [rival.id]))[0].ai_user_credits).toBeNull();
  await api().post("/api/v1/fx").set(o).send({ USD: "61", EUR: "62" });
  const b = await login("rival", "owner");
  const got = await api().get("/api/v1/fx").set(b);
  expect(got.status).toBe(200);
  expect(JSON.stringify(got.body.rates)).not.toMatch(/61|62/);
});

test("concurrent fx saves end consistent; failed save rolls back", async () => {
  const Fx = require("../../services/fx");
  const ow = await h.seedBroker("owner");
  const [a, b] = await Promise.all([
    Fx.saveRates(h.pool, ow, { USD: "50", EUR: "60" }),
    Fx.saveRates(h.pool, ow, { USD: "51", EUR: "61" })
  ]);
  expect(a.ok && b.ok).toBe(true);
  const [row] = await h.query("SELECT crm_settings->'fx' AS fx, jsonb_array_length(crm_settings->'fx_log') AS n FROM agencies WHERE id = $1", [ow.agency_id]);
  expect(row.n).toBe(2); // no lost log entry
  expect([[50, 60], [51, 61]]).toContainEqual([Number(row.fx.USD), Number(row.fx.EUR)]); // one whole write wins, not a mix
  // rollback: a failing UPDATE leaves nothing behind
  const before = JSON.stringify((await h.query("SELECT crm_settings FROM agencies WHERE id = $1", [ow.agency_id]))[0]);
  const real = h.pool.connect.bind(h.pool);
  const spy = jest.spyOn(h.pool, "connect").mockImplementation(async () => {
    const c = await real();
    const q = c.query.bind(c);
    c.query = (sql, ...r) => (/^UPDATE agencies SET crm_settings/.test(String(sql)) ? Promise.reject(new Error("boom")) : q(sql, ...r));
    return c;
  });
  await expect(Fx.saveRates(h.pool, ow, { USD: "70", EUR: "71" })).rejects.toThrow("boom");
  spy.mockRestore();
  expect(JSON.stringify((await h.query("SELECT crm_settings FROM agencies WHERE id = $1", [ow.agency_id]))[0])).toBe(before);
});

test("ai-limits rejects JSON booleans/arrays as credits and logs without PII", async () => {
  const o = await login("owner");
  for (const bad of [true, [5], {}, -1, 1e9, "0x10"]) {
    expect((await api().post("/api/v1/usage/ai-limits").set(o).send({ defaultCredits: bad })).status).toBe(422);
  }
  expect((await api().post("/api/v1/usage/ai-limits/managers").set(o).send({ allowed: "true" })).body.ai.managerCanEdit).toBe(false);
  await api().post("/api/v1/fx").set(o).send({ USD: "48", EUR: "52" });
  const logs = await h.query("SELECT metadata FROM operation_logs WHERE operation_type = 'fx_rates_saved'");
  expect(logs.length).toBe(1);
  expect(JSON.stringify(logs[0].metadata)).not.toMatch(/\d{9,}/);
  for (const v of ["-5", "0", "NaN", "Infinity", "1e999", "99999999999"]) expect((await api().post("/api/v1/fx").set(o).send({ USD: v, EUR: "52" })).status).toBe(422);
});
