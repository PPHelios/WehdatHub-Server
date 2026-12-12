// tests/api/dealAvatarCurrency.test.js — the deals list shows the closer's photo as a link only (no stored path, no role),
// and a new agreed commission can only be in EGP, USD or EUR.
"use strict";

jest.mock("../../lib/whatsapp", () => require("../harness/fake-whatsapp"));
jest.mock("../../lib/telegram", () => require("../harness/fake-telegram"));
jest.mock("../../lib/ai", () => require("../harness/fake-ai"));
jest.mock("../../lib/supabase", () => require("../harness/fake-supabase"));

const request = require("supertest");
const { createHarness, closeHarness } = require("../harness/app");
const { createSession } = require("../../lib/webAuth");
const DealMoney = require("../../services/dealMoney");
const D = require("../harness/assistantDataset");

jest.setTimeout(90000);

test("the deals list gives the closer's photo link and never the stored path or role", async () => {
  const h = await createHarness();
  try {
    await D.seed(h);
    const closer = (await h.query("SELECT closing_broker_id AS id FROM deals WHERE agency_id = $1 AND closing_broker_id IS NOT NULL LIMIT 1", [h.AGENCY_A]))[0];
    await h.query("UPDATE brokers SET avatar_path = 'avatars/x.jpg' WHERE id = $1", [closer.id]);
    const owner = (await createSession(h.pool, (await h.query("SELECT * FROM brokers WHERE id = $1", [h.BROKERS.owner.id]))[0])).sid;
    const res = await request(h.app.app).get("/api/v1/deals").set("Authorization", `Bearer ${owner}`).expect(200);
    const row = res.body.items.find((i) => i.closing_broker_id === closer.id || i.closingBrokerAvatarUrl);
    expect(row).toBeTruthy();
    expect(row.closingBrokerAvatarUrl).toContain("avatars/x.jpg");
    for (const i of res.body.items) {
      expect(i).not.toHaveProperty("closing_broker_avatar_path");
      expect(i).not.toHaveProperty("closing_broker_role");
    }
  } finally { await closeHarness(); }
});

test("a new agreed commission refuses a currency other than EGP, USD or EUR", async () => {
  const h = await createHarness();
  try {
    await D.seed(h);
    const deal = (await h.query("SELECT id FROM deals WHERE agency_id = $1 LIMIT 1", [h.AGENCY_A]))[0];
    const owner = (await h.query("SELECT * FROM brokers WHERE id = $1", [h.BROKERS.owner.id]))[0];
    expect(await DealMoney.addBalance(h.pool, owner, deal.id, { payer: "client", currency: "GBP", amount: "1000" })).toEqual({ error: "invalid", field: "currency" });
  } finally { await closeHarness(); }
});
