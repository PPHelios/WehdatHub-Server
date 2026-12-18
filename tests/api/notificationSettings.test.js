// tests/api/notificationSettings.test.js — The app's notification choices match the website's Settings.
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

const api = () => request(h.app.app);
async function login(who) {
  const b = h.BROKERS[who];
  const code = await WebAuth.issueLoginCode(h.pool, { id: b.id, agency_id: b.agency_id });
  return (await api().post("/api/v1/auth/code/verify").send({ phone: b.phone, code })).body.token;
}
const auth = (t) => ({ Authorization: `Bearer ${t}` });

test("the settings need a sign-in", async () => {
  expect((await api().get("/api/v1/notification-settings")).status).toBe(401);
});

test("a broker sees only the alert kinds for their role, and saves channel, quiet hours and reminders", async () => {
  const t = await login("broker");
  const before = await api().get("/api/v1/notification-settings").set(auth(t));
  expect(before.status).toBe(200);
  expect(Object.keys(before.body.kinds)).toContain("follow_up");
  expect(Object.keys(before.body.kinds)).not.toContain("manager_alert");

  const saved = await api()
    .put("/api/v1/notification-settings")
    .set(auth(t))
    .send({ kinds: { follow_up: { channel: "app", on: true } }, quiet: { enabled: false, start: 22, end: 8 }, reminderMinutes: [30, 120] });
  expect(saved.status).toBe(200);
  expect(saved.body.kinds.follow_up.channel).toBe("app");
  expect(saved.body.kinds.follow_up.on).toBe(true);
  expect(saved.body.kinds.follow_up.label.en).toBe("Follow-ups and showings");
  expect(saved.body.quiet.enabled).toBe(false);
  expect(saved.body.reminderMinutes).toEqual([30, 120]);
});

test("values outside the allowed lists are ignored", async () => {
  const t = await login("broker");
  const off = await api().put("/api/v1/notification-settings").set(auth(t)).send({ kinds: { match: { on: false } } });
  expect(off.body.kinds.match.on).toBe(false);
  const r = await api().put("/api/v1/notification-settings").set(auth(t)).send({ kinds: { follow_up: { channel: "fax", frequency: "weekly" } } });
  expect(r.status).toBe(200);
  expect(r.body.kinds.follow_up.channel).not.toBe("fax");
  expect(r.body.kinds.follow_up.frequency).not.toBe("weekly");
});

test("the unit check switch belongs to data entry only: brokers, managers and owners never see or change it", async () => {
  await h.seedBroker("owner");
  await h.query("UPDATE brokers SET role = 'data_entry' WHERE id = $1", [h.BROKERS.colleague.id]);
  const de = auth(await login("colleague"));
  const path = "/api/v1/notification-settings";
  expect((await api().get(path).set(de)).body.agencyUnitChecks).toEqual({ enabled: true, locked: false });
  for (const who of ["broker", "admin", "owner"]) {
    const t = auth(await login(who));
    expect((await api().get(path).set(t)).body.agencyUnitChecks).toBeUndefined();
    expect((await api().put(path).set(t).send({ agencyUnitChecks: false })).status).toBe(403);
  }
  const disabled = await api().put(path).set(de).send({ agencyUnitChecks: false });
  expect(disabled.status).toBe(200);
  expect(disabled.body.agencyUnitChecks).toEqual({ enabled: false, locked: false });
  await h.query("UPDATE agencies SET notify_policy = notify_policy || $2::jsonb WHERE id = $1", [h.AGENCY_A, JSON.stringify({ unit_check: { lock: "owner", on: false } })]);
  expect((await api().get(path).set(de)).body.agencyUnitChecks).toEqual({ enabled: false, locked: true });
  expect((await api().put(path).set(de).send({ agencyUnitChecks: true })).status).toBe(403);
});

test("a choice the office fixed is not saved from the app, as on the website", async () => {
  await h.query("UPDATE agencies SET notify_policy = $2::jsonb WHERE id = $1", [h.AGENCY_A, JSON.stringify({ match: { lock: "owner", channel: "web" } })]);
  const t = await login("broker");
  const r = await api().put("/api/v1/notification-settings").set(auth(t)).send({ kinds: { match: { channel: "app", on: false } } });
  expect(r.status).toBe(200);
  expect(r.body.kinds.match.channel).toBe("web");
  expect(r.body.kinds.match.locked).toBe("owner");
  // The field the office left open still saves.
  expect(r.body.kinds.match.on).toBe(false);
  const stored = (await h.query("SELECT notify_prefs FROM brokers WHERE id = $1", [h.BROKERS.broker.id]))[0].notify_prefs;
  expect(stored.channels?.match).not.toBe("app");
  // Telegram is refused while it isn't linked, as on the website.
  const tg = await api().put("/api/v1/notification-settings").set(auth(t)).send({ kinds: { follow_up: { channel: "telegram" } } });
  expect(tg.body.kinds.follow_up.channel).not.toBe("telegram");
});
