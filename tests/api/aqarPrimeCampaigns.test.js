// The Aqar Prime campaign seed: five campaigns with leads tied to them; the report shows spend, leads and a stop verdict. Run twice is refused.
"use strict";
jest.mock("../../lib/whatsapp", () => require("../harness/fake-whatsapp"));
jest.mock("../../lib/ai", () => require("../harness/fake-ai"));
jest.mock("../../lib/supabase", () => require("../harness/fake-supabase"));
const { createHarness, closeHarness } = require("../harness/app");
const { seedAqarPrime, seedCampaigns } = require("../../scripts/seed-aqar-prime");
const Campaigns = require("../../services/campaigns");

jest.setTimeout(180000);
let h;
beforeAll(async () => { h = await createHarness(); });
afterAll(() => closeHarness());

test("seeds campaigns and linked leads; the report adds up; a second run is refused", async () => {
  await seedAqarPrime(h.pool, h.AGENCY_A);
  const out = await seedCampaigns(h.pool, h.AGENCY_A);
  expect(out).toEqual({ campaigns: 5, leads: 42 });
  const mgr = (await h.query("SELECT id, agency_id, role FROM brokers WHERE agency_id = $1 AND role IN ('manager','admin') LIMIT 1", [h.AGENCY_A]))[0];
  const r = await Campaigns.report(h.pool, mgr, { from: new Date(Date.now() - 89 * 86400000).toISOString().slice(0, 10) });
  expect(r.totals.spend).toBe(93000);
  expect(r.campaigns).toHaveLength(5);
  expect(r.campaigns.find((c) => c.name === "TikTok test").verdict).toBe("stop");
  await expect(seedCampaigns(h.pool, h.AGENCY_A)).rejects.toThrow(/already has campaigns/);
});
