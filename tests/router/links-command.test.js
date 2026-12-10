// tests/router/links-command.test.js — The bot's "links" command: a short summary of the broker's client links (sent, opened,
// never opened, opened more than once) with the link to the full page. The summary follows the same visibility as the page.
"use strict";

jest.mock("../../lib/whatsapp", () => require("../harness/fake-whatsapp"));
jest.mock("../../lib/telegram", () => require("../harness/fake-telegram"));
jest.mock("../../lib/ai", () => require("../harness/fake-ai"));
jest.mock("../../lib/supabase", () => require("../harness/fake-supabase"));

const { createHarness, closeHarness, textOf } = require("../harness/app");
const Share = require("../../lib/shareLinks");

jest.setTimeout(90000);

let h;
beforeEach(async () => {
  h = await createHarness();
});
afterAll(closeHarness);

const brokerRow = async (who) => (await h.query("SELECT * FROM brokers WHERE id = $1", [h.BROKERS[who].id]))[0];

test("data entry gets no link summary", async () => {
  await h.pool.query("UPDATE brokers SET role = 'data_entry' WHERE id = $1", [h.BROKERS.colleague.id]);
  const text = textOf(await h.text("colleague", "links"));
  expect(text).not.toMatch(/Sent unit links|لينكات الوحدات المرسلة/);
});
