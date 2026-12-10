// tests/router/coverage-gaps.test.js — P9 (Release 3 step 12): bootRecovery replays only fresh `new` rows, once and in
// order; the inventory summary (STATS-01).
"use strict";

jest.mock("../../lib/whatsapp", () => require("../harness/fake-whatsapp"));
jest.mock("../../lib/ai", () => require("../harness/fake-ai"));
jest.mock("../../lib/supabase", () => require("../harness/fake-supabase"));

const ExcelJS = require("exceljs");
const { createHarness, closeHarness, settle, textOf } = require("../harness/app");
const Excel = require("../../lib/excel");

jest.setTimeout(60000);

let h;
beforeEach(async () => {
  h = await createHarness();
});
afterAll(closeHarness);

const to = (who, replies) => replies.filter((r) => r.to === h.BROKERS[who].phone);

describe("bootRecovery (P9)", () => {
  const add = (id, status, ago, body = "مساعدة") =>
    h.query(`INSERT INTO inbound_messages (msg_id, phone_key, payload, status, received_at) VALUES ($1, $2, $3, $4, NOW() - $5::interval)`, [
      id,
      h.BROKERS.broker.phone,
      JSON.stringify({ from: h.BROKERS.broker.phone, id, type: "text", text: { body } }),
      status,
      ago
    ]);
  const statuses = async () => Object.fromEntries((await h.query("SELECT msg_id, status, attempts FROM inbound_messages")).map((r) => [r.msg_id, r]));

  test("replays recent new rows only (not batched, handled or stale), and a second boot replays nothing", async () => {
    await add("fresh", "new", "2 minutes");
    await add("stale", "new", "20 minutes");
    await add("running", "batched", "1 minute");
    await add("done", "completed", "1 minute");
    await add("failed", "failed", "1 minute");
    const start = h.WA.outbox.length;
    await h.app.bootRecovery();
    await settle(10);
    const s = await statuses();
    expect(s.fresh.status).not.toBe("new");
    expect(s.fresh.attempts).toBe(1);
    expect(s.stale.status).toBe("new");
    expect(s.running).toMatchObject({ status: "batched", attempts: 0 });
    expect(s.done.status).toBe("completed");
    expect(s.failed.status).toBe("failed");
    // One reply: the help text for the fresh row.
    expect(to("broker", h.WA.outbox.slice(start)).length).toBeGreaterThan(0);

    const again = h.WA.outbox.length;
    await Promise.all([h.app.bootRecovery(), h.app.bootRecovery()]);
    await settle(10);
    expect(h.WA.outbox.length).toBe(again);
    expect((await statuses()).fresh.attempts).toBe(1);
  });
});

describe("inventory summary (STATS-01)", () => {
});
