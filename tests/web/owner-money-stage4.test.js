// tests/web/owner-money-stage4.test.js — Stage 4: renewals coming with their money and sheet, the old → new change log, the lapsed list.
"use strict";

jest.mock("../../lib/whatsapp", () => require("../harness/fake-whatsapp"));
jest.mock("../../lib/ai", () => require("../harness/fake-ai"));
jest.mock("../../lib/supabase", () => require("../harness/fake-supabase"));

const { createHarness, closeHarness } = require("../harness/app");
const { signIn } = require("../harness/web");
const { resetConfig } = require("../../config");
const Billing = require("../../services/billing");
const Credits = require("../../services/credits");
const OwnerAgencies = require("../../services/ownerAgencies");

jest.setTimeout(90000);
const DAY = 86400000;
let h;

beforeAll(async () => {
  h = await createHarness();
  await Credits.refresh(h.pool);
  await h.query("UPDATE agencies SET pilot = false, plan = 'team', paid_until = $2, trial_ends_at = NULL WHERE id = $1", [h.AGENCY_A, new Date(Date.now() + 20 * DAY).toISOString()]);
  process.env.OWNER_BROKER_IDS = h.BROKERS.admin.id;
  resetConfig();
});
afterAll(async () => {
  delete process.env.OWNER_BROKER_IDS;
  resetConfig();
  await closeHarness();
});

test("renewals coming are listed with their money, and download as a sheet", async () => {
  const list = await Billing.renewalsDue(h.pool);
  expect(list).toEqual([expect.objectContaining({ id: h.AGENCY_A, plan: "team", egp: 599 })]);
  const o = await signIn(h, "admin");
  const res = await o.agent.get("/app/owner/renewals.csv");
  expect(res.status).toBe(200);
  expect(res.text).toContain("agency,plan,months,ends,egp");
});

test("a price change is logged old → new", async () => {
  const before = await Credits.plans(h.pool);
  await h.query("UPDATE credit_plans SET credits = credits + 1 WHERE id = 'team'");
  await OwnerAgencies.logChanges(h.pool, h.BROKERS.admin, "owner_prices", before, await Credits.plans(h.pool));
  const [row] = await OwnerAgencies.auditLog(h.pool);
  expect(row.operation_type).toBe("owner_prices");
  expect(row.metadata.changes[0]).toMatch(/^credits: \d+ → \d+$/);
});
