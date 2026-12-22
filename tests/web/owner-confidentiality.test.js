// tests/web/owner-confidentiality.test.js — VIP details stay off units; broker edits and history respect access.
"use strict";

jest.mock("../../lib/whatsapp", () => require("../harness/fake-whatsapp"));
jest.mock("../../lib/ai", () => require("../harness/fake-ai"));
jest.mock("../../lib/supabase", () => require("../harness/fake-supabase"));

const { createHarness, closeHarness } = require("../harness/app");
const Vis = require("../../lib/visibility");
const Owners = require("../../services/unitOwners");

jest.setTimeout(60000);

let h;
beforeEach(async () => {
  h = await createHarness();
});
afterAll(closeHarness);

const manager = () => ({ ...h.BROKERS.colleague, role: "manager" });
const broker = () => h.BROKERS.broker;
const as = (viewer, fn) => Vis.run(viewer, fn);
const makeOwner = async (phone, isPrivate = false) => (await h.query("INSERT INTO unit_owners (agency_id, name, phones, is_private) VALUES ($1, 'Secret', ARRAY[$2]::text[], $3) RETURNING id", [h.AGENCY_A, phone, isPrivate]))[0].id;
const details = async (code) => (await h.query("SELECT details FROM listings WHERE code = $1", [code]))[0].details;

test("editing or receiving a VIP owner never writes name or phone to units", async () => {
  const id = await makeOwner("201066610001", true);
  await h.insertListing({ code: "VC-1", broker_id: broker().id, owner_id: id });
  const admin = { ...manager(), role: "owner" };
  expect((await as(admin, () => Owners.edit(h.pool, admin, id, { name: "Secret Two", phone: "201066610002" }))).ok).toBe(true);
  expect((await details("VC-1")).owner_phone).toBeUndefined();

  await h.insertListing({ code: "VC-2", broker_id: broker().id });
  const [unit] = await h.query("SELECT * FROM listings WHERE code = 'VC-2'", []);
  expect((await as(manager(), () => Owners.reassign(h.pool, manager(), unit, { ownerId: id }))).ok).toBe(true);
  const after = await details("VC-2");
  expect([after.owner_name, after.owner_phone]).toEqual([undefined, undefined]);
});

test("a broker's phone change waits for approval; approval updates the owner and units", async () => {
  const id = await makeOwner("201066620001");
  await h.insertListing({ code: "BP-1", broker_id: broker().id, owner_id: id });
  const r = await as(broker(), () => Owners.edit(h.pool, broker(), id, { name: "Secret", phone: "201066620002", notes: "call later" }));
  expect(r).toMatchObject({ ok: true, name_requested: true });
  const [row] = await h.query("SELECT phones, notes FROM unit_owners WHERE id = $1", [id]);
  expect([row.phones[0], row.notes]).toEqual(["201066620001", "call later"]);
  const [req] = await h.query("SELECT id, kind FROM owner_change_requests WHERE owner_id = $1", [id]);
  expect(req.kind).toBe("phone");
  expect((await as(manager(), () => Owners.decideRequest(h.pool, manager(), req.id, true))).ok).toBe(true);
  expect((await details("BP-1")).owner_phone).toBe("+201066620002");
});

test("an invalid phone creates no rename request", async () => {
  const id = await makeOwner("201066630001");
  await h.insertListing({ code: "IP-1", broker_id: broker().id, owner_id: id });
  expect((await as(broker(), () => Owners.edit(h.pool, broker(), id, { name: "Other", phone: "12" }))).error).toBe("bad_phone");
  expect(await h.query("SELECT 1 FROM owner_change_requests WHERE owner_id = $1", [id])).toHaveLength(0);
});

test("a duplicate number does not name an owner the broker cannot open", async () => {
  const mine = await makeOwner("201066640001");
  await makeOwner("201066640002", true);
  await h.insertListing({ code: "DP-1", broker_id: broker().id, owner_id: mine });
  const r = await as(broker(), () => Owners.edit(h.pool, broker(), mine, { name: "Secret", phone: "201066640002" }));
  expect(r).toEqual({ error: "duplicate" });
});

test("history hides other brokers' units and old numbers", async () => {
  const id = await makeOwner("201066650001");
  await h.insertListing({ code: "HI-1", broker_id: broker().id, owner_id: id });
  await h.insertListing({ code: "HI-2", broker_id: h.BROKERS.colleague.id, owner_id: id });
  for (const [kind, data] of [["unit_linked", { code: "HI-1" }], ["unit_linked", { code: "HI-2" }], ["edited", { phone_from: "201000000001", phone_to: "201066650001" }]]) {
    await h.query("INSERT INTO unit_owner_events (agency_id, owner_id, kind, data) VALUES ($1, $2, $3, $4::jsonb)", [h.AGENCY_A, id, kind, JSON.stringify(data)]);
  }
  const events = await as(broker(), () => Owners.history(h.pool, broker(), id));
  expect(events.map((e) => e.data.code).filter(Boolean)).toEqual(["HI-1"]);
  expect(JSON.stringify(events)).not.toContain("201000000001");
});

test("the viewer's own lead is found even when an older lead with the number belongs to someone else", async () => {
  for (const [ref, who, at] of [[9001, h.BROKERS.colleague.id, "2026-01-01"], [9002, broker().id, "2026-02-01"]]) {
    await h.query("INSERT INTO leads (agency_id, ref, name, lawful_basis, phone_e164, phones, assigned_broker_id, created_at) VALUES ($1, $2, 'L', 'client_request', $5, ARRAY[$5, '+201066660001']::text[], $3, $4)", [h.AGENCY_A, ref, who, at, `+20106666${ref}`]);
  }
  const lead = await as(broker(), () => Owners.leadFor(h.pool, broker(), { phones: ["201066660001"] }));
  expect(Number(lead?.ref)).toBe(9002);
});

test("Create lead from an owner fills the form without putting the number in the address", async () => {
  const id = await makeOwner("201066670001");
  await h.insertListing({ code: "CL-1", broker_id: broker().id, owner_id: id });
  const { agent } = await require("../harness/web").signIn(h, "broker");
  const page = await agent.get(`/app/owners/${id}`);
  expect(page.text).toContain(`/app/leads/new?owner=${id}`);
  const form = await agent.get(`/app/leads/new?owner=${id}`);
  expect(form.text).toContain("Secret");
});

test("only a real conversation sets the last contact date, and only an editor may log one", async () => {
  const id = await makeOwner("201066680001");
  await h.insertListing({ code: "LC-1", broker_id: broker().id, owner_id: id });
  const get = () => as(broker(), () => Owners.getFor(h.pool, broker(), id));
  expect((await as(broker(), () => Owners.logContact(h.pool, broker(), id, { type: "no_answer" }))).ok).toBe(true);
  expect((await get()).last_contacted_at).toBeNull();
  await as(broker(), () => Owners.logContact(h.pool, broker(), id, { type: "answered", note: "wants to sell" }));
  expect((await get()).last_contacted_at).not.toBeNull();
  const other = h.BROKERS.colleague;
  expect((await as(other, () => Owners.logContact(h.pool, other, id, { type: "answered" }))).error).toBe("not_found");
});
