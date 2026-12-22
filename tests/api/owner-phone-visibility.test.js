// A typed phone reveals a saved owner only to someone who may open that profile.
"use strict";

jest.mock("../../lib/whatsapp", () => require("../harness/fake-whatsapp"));
jest.mock("../../lib/ai", () => require("../harness/fake-ai"));
jest.mock("../../lib/supabase", () => require("../harness/fake-supabase"));

const { createHarness, closeHarness } = require("../harness/app");
const Owners = require("../../services/unitOwners");

jest.setTimeout(120000);

let h;
beforeEach(async () => {
  h = await createHarness();
});
afterAll(closeHarness);

test("another broker's owner stays unnamed", async () => {
  const owner = await Owners.findOrCreate(h.pool, h.AGENCY_A, { phone: "01044444444", name: "Saved Name" });
  const unit = await h.insertListing({ code: "OTHER-1", broker_id: h.BROKERS.colleague.id });
  await h.query("UPDATE listings SET owner_id = $2 WHERE id = $1", [unit.id, owner.id]);
  const row = async (who) => (await h.query("SELECT * FROM brokers WHERE id = $1", [h.BROKERS[who].id]))[0];
  expect(await Owners.findVisibleByPhone(h.pool, await row("broker"), "01044444444")).toBeNull();
  expect(await Owners.findVisibleByPhone(h.pool, await row("colleague"), "01044444444")).toMatchObject({ name: "Saved Name" });
});
