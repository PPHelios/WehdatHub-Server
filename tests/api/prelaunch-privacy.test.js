// VIP owner details stay off units, duplicate phones reveal nothing, and private units close already-sent links.
"use strict";

jest.mock("../../lib/whatsapp", () => require("../harness/fake-whatsapp"));
jest.mock("../../lib/ai", () => require("../harness/fake-ai"));
jest.mock("../../lib/supabase", () => require("../harness/fake-supabase"));

const request = require("supertest");
const { createHarness, closeHarness } = require("../harness/app");
const Owners = require("../../services/unitOwners");
const Share = require("../../lib/shareLinks");
const Compare = require("../../lib/compareLinks");
const Vis = require("../../lib/visibility");

jest.setTimeout(120000);

let h;
beforeEach(async () => {
  h = await createHarness();
  await h.seedBroker("manager");
  await h.seedBroker("owner");
});
afterAll(closeHarness);

const row = async (who) => (await h.query("SELECT * FROM brokers WHERE id = $1", [h.BROKERS[who].id]))[0];
const details = async (id) => (await h.query("SELECT details FROM listings WHERE id = $1", [id]))[0].details;

/** An owner with one active unit of this broker. */
async function ownerWithUnit(code, phone, { vip = false, broker = "broker" } = {}) {
  const owner = await Owners.findOrCreate(h.pool, h.AGENCY_A, { phone, name: `Name ${code}` });
  if (vip) await h.query("UPDATE unit_owners SET is_private = true WHERE id = $1", [owner.id]);
  const unit = await h.insertListing({ code, broker_id: h.BROKERS[broker].id });
  await h.query("UPDATE listings SET owner_id = $2 WHERE id = $1", [unit.id, owner.id]);
  return { owner: { ...owner, is_private: vip }, unit };
}

test("editing or moving to a VIP owner never writes name or phone on a unit", async () => {
  const vip = await ownerWithUnit("VIP-1", "01011111111", { vip: true });
  const boss = await row("owner");
  const r = await Vis.run(boss, () => Owners.edit(h.pool, boss, vip.owner.id, { name: "New Name", phone: "01022222222" }));
  expect(r.ok).toBe(true);
  expect(await details(vip.unit.id)).not.toHaveProperty("owner_phone");

  const other = await ownerWithUnit("PUB-1", "01033333333");
  const unit = (await h.query("SELECT * FROM listings WHERE id = $1", [other.unit.id]))[0];
  expect((await Owners.reassign(h.pool, await row("manager"), unit, { phone: "01022222222", name: "x" })).ok).toBe(true);
  const d = await details(unit.id);
  expect(d).not.toHaveProperty("owner_name");
  expect(d).not.toHaveProperty("owner_phone");

  await Owners.requestRename(h.pool, await row("broker"), vip.owner, "Typed", { listing: unit });
  expect(await details(unit.id)).not.toHaveProperty("owner_name");
});

test("a duplicate or saved phone reveals nothing to a broker who may not open that owner", async () => {
  await ownerWithUnit("OTHER-1", "01044444444", { broker: "colleague" });
  const mine = await ownerWithUnit("MINE-1", "01055555555");
  const broker = await row("broker");
  expect(await Owners.edit(h.pool, broker, mine.owner.id, { name: "Changed", phone: "01044444444" })).toEqual({ error: "duplicate" });
  // The refused edit left no approval request behind.
  expect(await h.query("SELECT 1 FROM owner_change_requests")).toHaveLength(0);
  expect(await Owners.findVisibleByPhone(h.pool, broker, "01044444444")).toBeNull();
  expect(await Owners.findVisibleByPhone(h.pool, broker, "01055555555")).toMatchObject({ name: "Name MINE-1" });
});

test("a unit made private closes its sent page and comparison", async () => {
  await h.insertListing({ code: "LNK-1", broker_id: h.BROKERS.broker.id, price_value: 1e6 });
  await h.insertListing({ code: "LNK-2", broker_id: h.BROKERS.broker.id, price_value: 2e6 });
  const broker = await row("broker");
  const [unit] = await h.query("SELECT * FROM listings WHERE code = 'LNK-1'");
  const share = await Share.createShareLink(h.pool, broker, unit, { channel: "web", lang: "en" });
  const compare = await Compare.createCompareLink(h.pool, broker, ["LNK-1", "LNK-2"], { lang: "en" });
  await h.query("UPDATE listings SET is_private = true WHERE code = 'LNK-1'");

  const path = (url) => new URL(url).pathname + new URL(url).search;
  const page = await request(h.app.app).get(path(share.url));
  expect(page.status).toBe(410);
  expect(page.text).toContain("no longer available");
  const slug = new URL(compare.url).pathname.split("/")[1];
  const resolved = await Compare.resolveCompareLink(h.pool, slug, compare.token);
  expect(resolved.listings.map((l) => l.status).sort()).toEqual(["active", "held_back"]);
});
