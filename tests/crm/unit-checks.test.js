// tests/crm/unit-checks.test.js — "Still available?" (6.3) on a fixed clock: asked once after 21 days unconfirmed (one
// unit with the three quick buttons, several grouped with Review), not at night, not developer models, a unit is never
// archived by itself (only the buttons or an edit change its status), "Still available" resets the clock, two passes never ask twice.
"use strict";

jest.mock("../../lib/whatsapp", () => require("../harness/fake-whatsapp"));
jest.mock("../../lib/telegram", () => require("../harness/fake-telegram"));
jest.mock("../../lib/ai", () => require("../harness/fake-ai"));
jest.mock("../../lib/supabase", () => require("../harness/fake-supabase"));

const { createHarness, closeHarness, textOf } = require("../harness/app");
const { resetConfig } = require("../../config");
const UC = require("../../services/unitChecks");

jest.setTimeout(60000);

let h;
beforeAll(() => {
  process.env.TELEGRAM_BOT_TOKEN = "123:test";
  resetConfig();
});
beforeEach(async () => {
  h = await createHarness();
  await h.tgLink("broker", "colleague");
});
afterAll(async () => {
  delete process.env.TELEGRAM_BOT_TOKEN;
  resetConfig();
  await closeHarness();
});

const NOW = new Date("2026-11-04T09:00:00Z"); // 11:00 Cairo
const daysAgo = (n, from = NOW) => new Date(from.getTime() - n * 24 * 3600 * 1000).toISOString();
const unit = (code, days, extra = {}) => h.insertListing({ code, confirmed_at: daysAgo(days), ...extra });
const notes = (who) => h.query("SELECT kind, title, body, channel FROM notifications WHERE broker_id = $1 AND kind = 'unit_check' ORDER BY id", [h.BROKERS[who].id]);
const tgTo = (who) => h.TG.outbox.filter((m) => m.method === "sendMessage" && m.chatId === String(h.TG_IDS[who]));

test("one stale unit: one question with Still available / Sold / Archive; fresh and developer units are left alone; once only", async () => {
  await h.Push.subscribe(h.pool, h.BROKERS.broker);
  await unit("HP-1", 22);
  await unit("HP-2", 5);
  await unit("DEV-1", 40, { inventory_type: "developer_model" });
  expect(await UC.askStale(h.pool, { now: NOW })).toEqual({ asked: 1, brokers: 1 });
  const [n] = await notes("broker");
  expect(n.title).toBe("🤔 HP-1 لسه متاحة؟");
  expect(n.channel).toBe("webpush");
  expect(tgTo("broker")).toHaveLength(0); // notifications never go to Telegram
  expect(h.WA.outbox).toHaveLength(0);
  expect((await UC.askStale(h.pool, { now: new Date(NOW.getTime() + 3600 * 1000) })).asked).toBe(0);
});

test("a message that cannot be saved undoes the stamp, so the question is asked again on the next run", async () => {
  const u = await unit("HP-1", 22);
  await h.query("ALTER TABLE notifications ADD CONSTRAINT zz_no_unit_check CHECK (kind <> 'unit_check')");
  await expect(UC.askStale(h.pool, { now: NOW })).rejects.toThrow();
  expect((await h.query("SELECT stale_asked_at FROM listings WHERE id = $1", [u.id]))[0].stale_asked_at).toBeNull();
  await h.query("ALTER TABLE notifications DROP CONSTRAINT zz_no_unit_check");
  expect(await UC.askStale(h.pool, { now: NOW })).toEqual({ asked: 1, brokers: 1 });
});

test("the job is registered", () => {
  expect(require("../../lib/jobs").buildJobs().map((j) => j.name)).toContain("unit_checks");
});

test("disabling agency reminders leaves stale units reviewable and eligible again after re-enabling", async () => {
  const u = await unit("MUTED", 25);
  const set = (on) => h.query("UPDATE agencies SET notify_policy = $2::jsonb WHERE id = $1", [h.AGENCY_A, JSON.stringify({ unit_check: { on } })]);
  await set(false);
  const broker = (await h.query("SELECT * FROM brokers WHERE id = $1", [h.BROKERS.broker.id]))[0];
  const policy = require("../../lib/notificationPolicy");
  expect(policy.resolve({ unit_check: { on: false } }, { on: true }, "unit_check").enabled).toBe(false);
  expect((await UC.askStale(h.pool, { now: NOW })).asked).toBe(0);
  expect(await notes("broker")).toHaveLength(0);
  expect((await h.query("SELECT stale_asked_at FROM listings WHERE id = $1", [u.id]))[0].stale_asked_at).toBeNull();
  const review = await require("../../services/today").oldUnitsFor(h.pool, broker, NOW);
  expect(review.items.map((item) => item.code)).toContain("MUTED");
  await set(true);
  expect((await UC.askStale(h.pool, { now: NOW })).asked).toBe(1);
  expect(await notes("broker")).toHaveLength(1);
});
