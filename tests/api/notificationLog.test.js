// tests/api/notificationLog.test.js — The manager's notification history for the app: who got which alert, on which channel, why. Managers only; own agency only.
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
  const b = h.BROKERS[who];
  const code = await WebAuth.issueLoginCode(h.pool, { id: b.id, agency_id: b.agency_id });
  const r = await request(h.app.app).post("/api/v1/auth/code/verify").send({ phone: b.phone, code });
  return { Authorization: `Bearer ${r.body.token}` };
}
const get = (a, q = "") => request(h.app.app).get(`/api/v1/notifications/log${q}`).set(a);
const ins = (who, title, reason = "chosen", channel = "telegram") => {
  const b = h.BROKERS[who];
  return h.query("INSERT INTO notifications (agency_id, broker_id, kind, title, body, channel, reason, status, dedupe_key) VALUES ($1, $2, 'match', $3, 'b', $4, $5, 'sent', $6)", [b.agency_id, b.id, title, channel, reason, `t:${b.id}:${title}`]);
};

test("a broker cannot read the log; the admin sees the agency's alerts and not another agency's", async () => {
  await ins("broker", "Hello");
  await ins("rival", "Secret");
  expect((await get(await auth("broker"))).status).toBe(403);
  const r = await get(await auth("admin"));
  expect(r.status).toBe(200);
  expect(r.body.items.map((i) => i.title)).toEqual(["Hello"]);
  expect(r.body.items[0]).toMatchObject({ brokerName: "Broker One", channel: "telegram", reason: "chosen", status: "sent" });
  expect(r.body.people.map((p) => p.name)).toContain("Broker One");
  expect(r.body.people.map((p) => p.name)).not.toContain("Rival Broker");
});

test("filters by person and by day", async () => {
  await ins("broker", "One");
  await ins("colleague", "Two", "quiet_hours", "inbox");
  const a = await auth("admin");
  const only = await get(a, `?person=${h.BROKERS.colleague.id}`);
  expect(only.body.items.map((i) => i.title)).toEqual(["Two"]);
  expect((await get(a, "?from=2999-01-01")).body.items).toEqual([]);
  expect((await get(a, "?from=2000-01-01&to=2999-01-01")).body.items).toHaveLength(2);
});

test("the spring clock change includes only the requested Cairo day in the log", async () => {
  await ins("broker", "End of Thursday");
  await ins("broker", "End of Friday");
  await ins("broker", "Start of Saturday");
  await h.query("UPDATE notifications SET created_at = CASE title WHEN 'End of Thursday' THEN '2026-04-23T21:59:59Z'::timestamptz WHEN 'End of Friday' THEN '2026-04-24T20:59:59Z'::timestamptz ELSE '2026-04-24T21:00:00Z'::timestamptz END");
  const r = await get(await auth("admin"), "?from=2026-04-24&to=2026-04-24");
  expect(r.status).toBe(200);
  expect(r.body.items.map((i) => i.title)).toEqual(["End of Friday"]);
});
