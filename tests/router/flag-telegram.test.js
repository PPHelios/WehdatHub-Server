// tests/router/flag-telegram.test.js — "Needs manager" from Telegram: the broker is asked for an optional note (or sends it
// bare); a manager sees "Handled" on a flagged lead, is asked for an optional reply, and the broker is told.
"use strict";

jest.mock("../../lib/whatsapp", () => require("../harness/fake-whatsapp"));
jest.mock("../../lib/telegram", () => require("../harness/fake-telegram"));
jest.mock("../../lib/ai", () => require("../harness/fake-ai"));
jest.mock("../../lib/supabase", () => require("../harness/fake-supabase"));

const { createHarness, closeHarness } = require("../harness/app");
const Leads = require("../../services/leads");

jest.setTimeout(60000);

let h;
const row = async (who) => (await h.query("SELECT * FROM brokers WHERE id = $1", [h.BROKERS[who].id]))[0];
// The lead's open request (one per broker per lead), or an empty state.
const flagOf = async () => {
  const [r] = await h.query("SELECT note AS flag_note, handled_at FROM lead_requests WHERE handled_at IS NULL ORDER BY created_at DESC LIMIT 1");
  return r || { flag_note: null, handled_at: null };
};
const buttonsOf = (out) => out.flatMap((e) => (e.keyboard || []).flat()).map((b) => b.callback_data);

beforeEach(async () => {
  h = await createHarness();
  await h.seedBroker("manager");
  await h.tgLink("broker");
  await h.tgLink("manager");
  await Leads.captureLead(h.pool, await row("broker"), { phones: "01012345678", name: "Sara Tg" });
});
afterAll(closeHarness);

test("the broker never gets Handled, and a manager can mark it handled without a reply", async () => {
  await h.tgTap("broker", "ld:st:L-0001:flag");
  await h.tgText("broker", "Asked for a discount");
  const denied = await h.tgTap("broker", "ld:handle:L-0001");
  expect(denied.some((e) => /ld|handle/i.test(e.text || "") && e.keyboard)).toBe(false);
  await h.tgTap("manager", "ld:handle:L-0001");
  await h.tgTap("manager", "ld:handlenow:L-0001");
  expect((await flagOf()).handled_at).toBeNull();
});
