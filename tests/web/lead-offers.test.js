// Offers on a lead: only the amount is needed, counters stack, the stage is suggested and never moved, one reminder before the last day.
"use strict";

jest.mock("../../lib/whatsapp", () => require("../harness/fake-whatsapp"));
jest.mock("../../lib/ai", () => require("../harness/fake-ai"));
jest.mock("../../lib/supabase", () => require("../harness/fake-supabase"));

const { createHarness, closeHarness } = require("../harness/app");
const { signIn, csrfOf } = require("../harness/web");
const Leads = require("../../services/leads");
const Offers = require("../../services/leadOffers");
const Stages = require("../../domain/leadStages");

jest.setTimeout(60000);

const NOW = new Date("2026-12-23T10:00:00Z");
let h;
let broker;
let lead;
beforeEach(async () => {
  h = await createHarness();
  broker = (await h.pool.query("SELECT * FROM brokers WHERE id = $1", [h.BROKERS.broker.id])).rows[0];
  lead = (await Leads.captureLead(h.pool, broker, { phones: "01055550002", name: "Mona", kind: "buyer", source: "Phone", lawfulBasis: "consent" })).lead;
});
afterAll(closeHarness);

const add = (input, who = broker) => Offers.add(h.pool, who, lead.id, input, { now: NOW });
const list = async () => Offers.list(h.pool, broker, await Leads.getLead(h.pool, broker, lead.id), { now: NOW });

test("offers stack, are answered once, and only suggest the stage", async () => {
  await h.insertListing({ code: "OFR-1", price_value: 9000000 });
  expect((await add({ amount: "8 مليون", unit: "ofr-1" })).ok).toBe(true);
  expect((await list()).suggestStage).toBe("negotiation");
  expect((await add({ amount: "8,500,000", unit: "OFR-1", by: "owner", deposit: "500000", validUntil: "2026-12-24" })).ok).toBe(true);
  expect((await add({ amount: "3 million" })).ok).toBe(true); // no unit: another negotiation, the first stays open
  let { items } = await list();
  expect(items.map((o) => [o.amount, o.by, o.unit, o.status])).toEqual(expect.arrayContaining([[8000000, "client", "OFR-1", "countered"], [8500000, "owner", "OFR-1", "open"], [3000000, "client", null, "open"]]));
  const open = items.find((o) => o.amount === 8500000);
  expect((await Offers.answer(h.pool, broker, lead.id, open.id, "accepted", { now: NOW })).ok).toBe(true);
  expect((await Offers.answer(h.pool, broker, lead.id, open.id, "declined", { now: NOW })).error).toBe("offer_closed");
  const after = await list();
  expect(after.suggestStage).toBe("reservation");
  expect((await Leads.getLead(h.pool, broker, lead.id)).stage).toBe(lead.stage);
});

test("refusals say what is wrong; another agency sees nothing", async () => {
  expect((await add({ amount: "" })).error).toBe("offer_amount");
  expect((await add({ amount: "5000000", deposit: "6000000" })).error).toBe("offer_deposit");
  expect((await add({ amount: "5000000", validUntil: "2026-12-22" })).error).toBe("offer_date_past");
  expect((await add({ amount: "5000000", unit: "NOPE-9" })).error).toBe("unit_not_found");
  const other = { ...broker, agency_id: "00000000-0000-0000-0000-00000000dead" };
  expect((await add({ amount: "5000000" }, other)).error).toBe("not_found");
  expect((await list()).items).toEqual([]);
});

test("one reminder, to the holder, the day before; none for an answered offer", async () => {
  await add({ amount: "5000000", validUntil: "2026-12-24" });
  await add({ amount: "6000000", validUntil: "2026-12-30", unit: null });
  // The second counters the first (both without a unit), and its day is far: nothing yet.
  expect(await Offers.remindEnding(h.pool, { now: NOW })).toEqual({ reminded: 0 });
  const later = new Date("2026-12-29T10:00:00Z");
  expect(await Offers.remindEnding(h.pool, { now: later })).toEqual({ reminded: 1 });
  expect(await Offers.remindEnding(h.pool, { now: later })).toEqual({ reminded: 0 });
  const rows = (await h.pool.query("SELECT broker_id, title FROM notifications WHERE lead_id = $1 AND dedupe_key LIKE 'offer:%'", [lead.id])).rows;
  expect(rows).toHaveLength(1);
  expect(rows[0].broker_id).toBe(broker.id);
});

test("the lead page and the app record and answer an offer", async () => {
  const { agent: web } = await signIn(h, "broker");
  const url = `/app/leads/L-${String(lead.ref).padStart(4, "0")}`;
  const page = await web.get(url);
  expect(page.text).toContain('id="offers"');
  const csrf = csrfOf(page.text);
  const done = await web.post(`${url}/offers`).type("form").send({ _csrf: csrf, amount: "4,000,000", by: "client", valid_until: Stages.cairoDay() });
  expect(done.status).toBe(303);
  expect((await web.get(url)).text).toContain('data-offer="open"');
  const bad = await web.post(`${url}/offers`).type("form").send({ _csrf: csrf, amount: "" });
  expect(bad.status).toBe(422);
  expect(bad.text).toContain("اكتب مبلغ العرض");
});
