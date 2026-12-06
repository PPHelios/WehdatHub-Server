// tests/api/helperCredits.test.js — Paid AI paths hold their credits before the AI call: two concurrent requests at the last
// credits cannot both reach the AI, and each paid answer is charged exactly once (the AI calls behind it are free).
"use strict";

jest.mock("../../lib/whatsapp", () => require("../harness/fake-whatsapp"));
jest.mock("../../lib/telegram", () => require("../harness/fake-telegram"));
jest.mock("../../lib/ai", () => require("../harness/fake-ai"));
jest.mock("../../lib/supabase", () => require("../harness/fake-supabase"));

const { createHarness, closeHarness } = require("../harness/app");
const FakeAI = require("../harness/fake-ai");
const Assistant = require("../../services/assistant");
const PriceReading = require("../../services/priceReading");
const Credits = require("../../services/credits");

jest.setTimeout(120000);

let h;
const NOW = new Date("2026-12-05T10:00:00Z");

beforeEach(async () => {
  h = await createHarness();
  FakeAI.reset();
  // Free plan: 80 credits a month. Leave `left` of them unspent by holding the rest as a captured, earlier action.
  await h.pool.query("UPDATE agencies SET plan = 'free', trial_ends_at = NULL, paid_until = NULL, pilot = false WHERE id = $1", [h.AGENCY_A]);
});
afterAll(() => closeHarness());

async function spend(credits) {
  await h.pool.query(
    "INSERT INTO helper_actions (agency_id, broker_id, action_id, kind, request_hash, channel, credits_amount, billing_status, expires_at, created_at, captured_at) VALUES ($1, $2, 'act-pre', 'helper', 'h-pre', 'text', $3, 'captured', $4, $4, $4)",
    [h.AGENCY_A, h.BROKERS.broker.id, credits, NOW.toISOString()]
  );
}
const usedNow = () => Credits.usedThisMonth(h.pool, h.AGENCY_A, { now: NOW });
const broker = () => h.pool.query("SELECT * FROM brokers WHERE id = $1", [h.BROKERS.broker.id]).then((r) => r.rows[0]);

test("two asks at the last 2 credits: one reaches the AI, the other is refused, and the answer is charged once", async () => {
  await spend(78); // an assistant question costs 2 credits
  FakeAI.respond(() => ({ answer: "Not in our data.", found: false }));
  const me = await broker();
  const [a, b] = await Promise.all([
    Assistant.ask(h.pool, me, "What is the club membership fee at Badya?", { now: NOW }),
    Assistant.ask(h.pool, me, "Which projects have a club?", { now: NOW })
  ]);
  expect(FakeAI.calls.filter((c) => c.operation === "assistant")).toHaveLength(1);
  expect([a, b].filter((r) => r.error)).toHaveLength(1);
  expect([a, b].filter((r) => r.answer)).toHaveLength(1);
  expect(await usedNow()).toBe(80);
});

test("a failed AI call releases its hold: the credits stay available", async () => {
  await spend(78);
  FakeAI.respond(() => new Error("provider down"));
  const me = await broker();
  await Assistant.ask(h.pool, me, "What is the club membership fee at Badya?", { now: NOW });
  expect(await usedNow()).toBe(78);
  FakeAI.respond(() => ({ answer: "ok", found: false }));
  const again = await Assistant.ask(h.pool, me, "What is the club membership fee at Badya?", { now: NOW });
  expect(again.answer).toBe("ok");
  expect(await usedNow()).toBe(80);
});

test("two page reads at the last page credit: one reads a page, the other is refused, and the page is charged once", async () => {
  await spend(70); // a page costs 10 credits
  FakeAI.respond(() => ({ rows: [{ cells: ["Unit A", "1000000"] }] }));
  const page = (n) => ({ fingerprint: `fp-${n}-${Math.random()}`, label: n, mime: "image/png", data: Buffer.from("x") });
  const parse = (text) => ({ result: JSON.parse(text).rows });
  const me = await broker();
  const read = (n) => PriceReading.readPages(h.pool, me, null, [page(n)], { prompt: "read", parse, operationType: "price_list_read", now: NOW });
  const [a, b] = await Promise.all([read(1), read(2)]);
  expect(FakeAI.calls.filter((c) => c.operation === "price_list_read")).toHaveLength(1);
  expect([a, b].filter((r) => r.error)).toEqual([{ error: "ALLOWANCE", left: 0, needed: 1 }]);
  expect(await usedNow()).toBe(80);
});
