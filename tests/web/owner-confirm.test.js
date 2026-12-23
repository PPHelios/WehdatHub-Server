// "Ask the owner": the private link, the owner's answer, and the agency's approval.
"use strict";

jest.mock("../../lib/whatsapp", () => require("../harness/fake-whatsapp"));
jest.mock("../../lib/ai", () => require("../harness/fake-ai"));
jest.mock("../../lib/supabase", () => require("../harness/fake-supabase"));

const request = require("supertest");
const { createHarness, closeHarness } = require("../harness/app");
const OwnerConfirm = require("../../services/ownerConfirm");

jest.setTimeout(60000);

let h;
beforeEach(async () => {
  h = await createHarness();
});
afterAll(closeHarness);

const unit = async (code) => (await h.pool.query("SELECT * FROM listings WHERE code = $1", [code])).rows[0];
const brokerRow = async () => (await h.pool.query("SELECT * FROM brokers WHERE id = $1", [h.BROKERS.broker.id])).rows[0];

async function ask(showPrice = false) {
  await h.insertListing({ code: "O-1", compound: "Palm Hills", price_value: 5000000, price_display: "5M", confirmed_at: "2026-01-01" });
  const broker = await brokerRow();
  const out = await OwnerConfirm.create(h.pool, broker, await unit("O-1"), { showPrice });
  const path = new URL(out.url).pathname;
  const post = (body) => request(h.app.app).post(path).set("Origin", "http://localhost:3000").type("form").send(body);
  return { broker, out, path, post };
}

test("the owner sees the unit and agency only, the price only when chosen", async () => {
  const { path } = await ask(false);
  const page = await request(h.app.app).get(path);
  expect(page.status).toBe(200);
  expect(page.text).toContain("O-1");
  expect(page.text).not.toContain("data-owner-price");
});

test("still available confirms at once; a new link kills the old one", async () => {
  const { broker, path, post } = await ask();
  expect((await post({ answer: "available" })).status).toBe(303);
  expect(new Date((await unit("O-1")).confirmed_at).getUTCFullYear()).toBeGreaterThan(2025);
  await OwnerConfirm.create(h.pool, broker, await unit("O-1"));
  expect((await request(h.app.app).get(path)).status).toBe(200);
  const second = await OwnerConfirm.create(h.pool, broker, await unit("O-1"));
  const third = await OwnerConfirm.create(h.pool, broker, await unit("O-1"));
  expect((await request(h.app.app).get(new URL(second.url).pathname)).status).toBe(404);
  expect((await request(h.app.app).get(new URL(third.url).pathname)).status).toBe(200);
});

test("a new price waits for approval, and is refused after an edit", async () => {
  const { broker, post } = await ask();
  await post({ answer: "price", price: "6,000,000" });
  expect(Number((await unit("O-1")).price_value)).toBe(5000000);
  const pending = await OwnerConfirm.pendingFor(h.pool, await unit("O-1"));
  expect(Number(pending.new_price)).toBe(6000000);
  expect((await OwnerConfirm.listFor(h.pool, broker)).answered).toHaveLength(1);
  await h.pool.query("UPDATE listings SET version = version + 1 WHERE code = 'O-1'");
  expect(await OwnerConfirm.decide(h.pool, broker, await unit("O-1"), pending.id, true)).toEqual({ error: "stale" });
  await h.pool.query("UPDATE listings SET version = version - 1 WHERE code = 'O-1'");
  expect(await OwnerConfirm.decide(h.pool, broker, await unit("O-1"), pending.id, true)).toEqual({ ok: true });
  expect(Number((await unit("O-1")).price_value)).toBe(6000000);
});

test("developer units and another broker's unit get no link", async () => {
  await h.insertListing({ code: "O-2", is_primary_developer: true });
  const broker = await brokerRow();
  expect(await OwnerConfirm.create(h.pool, broker, await unit("O-2"))).toEqual({ error: "not_allowed" });
  expect(await OwnerConfirm.mayAsk(h.pool, { ...broker, id: "00000000-0000-0000-0000-000000000001" }, await unit("O-2"))).toBe(false);
});
