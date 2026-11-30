// tests/api/leads-attribution-filters.test.js — Task 5: Lead attribution (createdById/createdByName) and Web/API filter parity (source + createdBy)
"use strict";

jest.mock("../../lib/whatsapp", () => require("../harness/fake-whatsapp"));
jest.mock("../../lib/ai", () => require("../harness/fake-ai"));
jest.mock("../../lib/supabase", () => require("../harness/fake-supabase"));

const request = require("supertest");
const { createHarness, closeHarness } = require("../harness/app");
const { signIn } = require("../harness/web");
const WebAuth = require("../../lib/webAuth");
const ColdCalls = require("../../services/coldCalls");
const ColdCallScope = require("../../services/coldCallScope");
const Leads = require("../../services/leads");

jest.setTimeout(60000);

async function apiToken(h, broker) {
  const b = typeof broker === "string" ? h.BROKERS[broker] : broker;
  const phone = b.phone || b.phone_number;
  const code = await WebAuth.issueLoginCode(h.pool, { id: b.id, agency_id: b.agency_id });
  const r = await request(h.app.app).post("/api/v1/auth/code/verify").send({ phone, code });
  return r.body.token;
}

let h;
let owner;
let manager;
let broker;
let de;

beforeEach(async () => {
  h = await createHarness();
  owner = await h.seedBroker("owner");
  manager = await h.seedBroker("manager");
  broker = (await h.query("SELECT * FROM brokers WHERE id = $1", [h.BROKERS.broker.id]))[0];
  await h.pool.query(
    "INSERT INTO brokers (id, agency_id, phone_number, name, role, is_active, preferred_lang, notify_prefs) VALUES ($1, $2, '201000000088', 'Nada DE', 'data_entry', true, 'en', '{\"quiet\":{\"enabled\":false}}')",
    ["10000000-0000-0000-0000-000000000088", h.AGENCY_A]
  );
  de = (await h.query("SELECT * FROM brokers WHERE id = $1", ["10000000-0000-0000-0000-000000000088"]))[0];
});
afterAll(closeHarness);

test("surfaces Added by + custom sheet source and filters identically across Web and /api/v1/leads", async () => {
  await ColdCallScope.setDataEntryManage(h.pool, owner, true);
  const plan = await ColdCalls.planSheet(
    h.pool,
    de,
    { rows: [{ rowNumber: 1, cells: { name: "Palm Client", phone: "01022223333" } }] },
    { title: "Palm Oct Sheet", sourceLabel: "Palm Hills Oct", defaultAssigneeId: de.id }
  );
  const { sheet } = await ColdCalls.createSheet(h.pool, de, plan);
  const row = (await ColdCalls.getSheet(h.pool, de, sheet.id)).rows[0];
  await ColdCalls.convertRowToLead(h.pool, de, row.id, { version: row.version });

  // Second lead from a different source & creator
  await Leads.captureLead(h.pool, broker, { phone: "01099990000", name: "Facebook Client", source: "Facebook" });

  // API parity: GET /api/v1/leads + /counts + attribution fields
  const mgrTok = await apiToken(h, manager);
  const apiAll = await request(h.app.app).get("/api/v1/leads?source=Palm+Hills+Oct&createdBy=" + de.id).set("Authorization", `Bearer ${mgrTok}`);
  expect(apiAll.status).toBe(200);
  expect(apiAll.body.items).toHaveLength(1);
  expect(apiAll.body.items[0]).toMatchObject({
    name: "Palm Client",
    source: "Palm Hills Oct",
    createdById: de.id,
    createdByName: "Nada DE"
  });

  const apiCounts = await request(h.app.app).get("/api/v1/leads/counts?source=Palm+Hills+Oct&createdBy=" + de.id).set("Authorization", `Bearer ${mgrTok}`);
  expect(apiCounts.status).toBe(200);
  expect(apiCounts.body.counts.all).toBe(1);

  // Filter options endpoint includes custom sheet source + creators
  const apiFilters = await request(h.app.app).get("/api/v1/leads/filters").set("Authorization", `Bearer ${mgrTok}`);
  expect(apiFilters.status).toBe(200);
  expect(apiFilters.body.sources).toContain("Palm Hills Oct");
  expect(apiFilters.body.sources).toContain("Cold Call");
  expect(apiFilters.body.creators.some((c) => c.id === de.id)).toBe(true);

  // Web parity: /app/leads?source=...&createdBy=...
  const webMgr = await signIn(h, "manager");
  const webRes = await webMgr.agent.get(`/app/leads?source=${encodeURIComponent("Palm Hills Oct")}&createdBy=${de.id}`);
  expect(webRes.status).toBe(200);
  expect(webRes.text).toContain("Palm Client");
  expect(webRes.text).toContain("Nada DE");
  expect(webRes.text).toContain("Palm Hills Oct");
  expect(webRes.text).not.toContain("Facebook Client");

  // data_entry stays blocked from CRM leads
  const deTok = await apiToken(h, de);
  expect((await request(h.app.app).get("/api/v1/leads").set("Authorization", `Bearer ${deTok}`)).status).toBe(403);
});
