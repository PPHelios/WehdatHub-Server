// Date filters reach back several years: a range of up to five years is read, a longer one is refused, "This year" is 1 January to today.
"use strict";
jest.mock("../../lib/whatsapp", () => require("../harness/fake-whatsapp"));
jest.mock("../../lib/ai", () => require("../harness/fake-ai"));
jest.mock("../../lib/supabase", () => require("../harness/fake-supabase"));
const { createHarness, closeHarness } = require("../harness/app");
const Dash = require("../../services/dashboards");
const Router = require("../../domain/assistantRouter");

jest.setTimeout(60000);
let h, manager;
const day = (ago) => new Date(Date.now() - ago * 86400000).toISOString().slice(0, 10);
beforeAll(async () => {
  h = await createHarness();
  manager = await h.seedBroker("manager");
  for (const [ref, ago] of [[7001, 10], [7002, 400], [7003, 800], [7004, 1500]]) {
    await h.pool.query("INSERT INTO leads (agency_id, ref, name, phone_e164, phones, lawful_basis, stage, source, created_at) VALUES ($1,$2,$3,$4,ARRAY[$4],'consent','new','Call', now() - ($5 || ' days')::interval)", [h.AGENCY_A, ref, `Old lead ${ref}`, `+20100000${ref}`, String(ago)]);
  }
});
afterAll(() => closeHarness());

const newLeads = async (from, to) => (await Dash.agencyDashboard(h.pool, manager, { from, to })).leads;

test("each year of history is its own period; a range over five years is refused", async () => {
  const before = await newLeads(day(5), day(0));
  expect(await newLeads(day(5), day(0))).toBe(before);
  const a = await newLeads(day(450), day(350)); // only the lead from 400 days ago
  expect(a).toBe(1);
  expect(await newLeads(day(850), day(750))).toBe(1); // the one from 800 days ago: more than two years back
  expect(await newLeads(day(1600), day(1400))).toBe(1); // 1500 days: over four years back
  const all = await newLeads(day(1700), day(0));
  expect(all).toBeGreaterThanOrEqual(4);
  const tooLong = await Dash.agencyDashboard(h.pool, manager, { from: day(1900), to: day(0) });
  expect(tooLong.error).toBe("range_too_large");
});

test('"This year" runs from 1 January to today', () => {
  const t = Router.thisYear(new Date("2026-12-12T10:00:00Z"));
  expect(t).toEqual({ from: "2026-01-01", to: "2026-12-12" });
  expect(Router.resolveInterval({ ...t, maxDays: Router.MAX_FILTER_DAYS }).error).toBeUndefined();
});
