"use strict";

const { createTestDb } = require("../harness/db");
const { createTelegramUpdates } = require("../../routes/telegramUpdates");

test("an accepted update survives a restart and only one recovery worker handles it", async () => {
  const db = await createTestDb();
  try {
    const handle = jest.fn();
    const state = { inFlight: 0 };
    const update = { update_id: 123, message: { text: "fixture" } };
    const first = createTelegramUpdates(db.pool, handle, state);
    expect(await first.accept(update)).toMatchObject({ payload: update });
    expect(await first.accept(update)).toBeNull();
    expect(handle).not.toHaveBeenCalled();

    const restarted = createTelegramUpdates(db.pool, handle, state);
    await db.pool.query("UPDATE inbound_messages SET updated_at = NOW() - INTERVAL '11 minutes'");
    const now = new Date();
    await Promise.all([first.job.run({ now }), restarted.job.run({ now })]);
    expect(handle).toHaveBeenCalledTimes(1);
    expect(handle).toHaveBeenCalledWith(update);
    expect(state.inFlight).toBe(0);
    const { rows } = await db.pool.query("SELECT status, payload FROM inbound_messages WHERE msg_id = 'telegram:update:123'");
    expect(rows).toEqual([{ status: "completed", payload: { purged: true } }]);
    expect(await restarted.accept(update)).toBeNull();
  } finally {
    await db.pool.end();
  }
}, 60000);
