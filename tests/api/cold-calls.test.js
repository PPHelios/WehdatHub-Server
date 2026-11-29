// tests/api/cold-calls.test.js — Task 6: /api/v1/cold-calls endpoints, 409 payload, entitlements, and data_entry isolation
"use strict";

jest.mock("../../lib/whatsapp", () => require("../harness/fake-whatsapp"));
jest.mock("../../lib/ai", () => require("../harness/fake-ai"));
jest.mock("../../lib/supabase", () => require("../harness/fake-supabase"));

const request = require("supertest");
const { createHarness, closeHarness } = require("../harness/app");
const WebAuth = require("../../lib/webAuth");
const ColdCalls = require("../../services/coldCalls");
const ColdCallScope = require("../../services/coldCallScope");

jest.setTimeout(60000);

let h;
let owner;
let manager;
let broker;
let de;

async function tokenFor(b) {
  const phone = b.phone || b.phone_number;
  const code = await WebAuth.issueLoginCode(h.pool, { id: b.id, agency_id: b.agency_id });
  const r = await request(h.app.app).post("/api/v1/auth/code/verify").send({ phone, code });
  return r.body.token;
}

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

test("API cold-calls list, rows, status 409 conflict with bilingual message, and conversion", async () => {
  const plan = await ColdCalls.planSheet(h.pool, manager, { rows: [{ rowNumber: 1, cells: { name: "API Lead", phone: "01070707070" } }] }, { title: "API Sheet", defaultAssigneeId: broker.id });
  const { sheet } = await ColdCalls.createSheet(h.pool, manager, plan);

  const brTok = await tokenFor(broker);
  const sheetsRes = await request(h.app.app).get("/api/v1/cold-calls/sheets").set("Authorization", `Bearer ${brTok}`);
  expect(sheetsRes.status).toBe(200);
  expect(sheetsRes.body.sheets).toHaveLength(1);

  const rowsRes = await request(h.app.app).get(`/api/v1/cold-calls/sheets/${sheet.id}/rows`).set("Authorization", `Bearer ${brTok}`);
  expect(rowsRes.status).toBe(200);
  const row = rowsRes.body.rows[0];

  const badCb = await request(h.app.app)
    .post(`/api/v1/cold-calls/rows/${row.id}/status`)
    .set("Authorization", `Bearer ${brTok}`)
    .send({ status: "call_back", callbackAt: "bad-date", version: row.version });
  expect(badCb.status).toBe(422);
  expect(badCb.body.error).toBe("cold_call_invalid_callback");
  expect(badCb.body.message).toBeTruthy();

  const okSt = await request(h.app.app)
    .post(`/api/v1/cold-calls/rows/${row.id}/status`)
    .set("Authorization", `Bearer ${brTok}`)
    .send({ status: "no_answer", version: row.version });
  expect(okSt.status).toBe(200);
  expect(okSt.body.row.version).toBe(row.version + 1);

  const conflict = await request(h.app.app)
    .post(`/api/v1/cold-calls/rows/${row.id}/status`)
    .set("Authorization", `Bearer ${brTok}`)
    .send({ status: "not_interested", version: row.version });
  expect(conflict.status).toBe(409);
  expect(conflict.body.error).toBe("conflict");
  expect(conflict.body.message).toBeTruthy();
  expect(conflict.body.row.version).toBe(row.version + 1);

  const conv = await request(h.app.app)
    .post(`/api/v1/cold-calls/rows/${row.id}/convert`)
    .set("Authorization", `Bearer ${brTok}`)
    .send({ version: okSt.body.row.version });
  expect(conv.status).toBe(200);
  expect(conv.body.outcome).toBe("converted");
  expect(conv.body.lead.ref).toMatch(/^L-\d{4,}$/);
});

test("data_entry accesses /api/v1/cold-calls while staying 403 on /api/v1/leads, and owner toggles switch via /api/v1/settings", async () => {
  const ownerTok = await tokenFor(owner);
  const sw = await request(h.app.app)
    .post("/api/v1/settings")
    .set("Authorization", `Bearer ${ownerTok}`)
    .send({ switches: { dataEntryColdCallManage: true } });
  expect(sw.status).toBe(200);
  expect(await ColdCallScope.dataEntryManageOn(h.pool, h.AGENCY_A)).toBe(true);

  const plan = await ColdCalls.planSheet(h.pool, de, { rows: [{ rowNumber: 1, cells: { name: "DE API Lead", phone: "01080808080" } }] }, { title: "DE API Sheet", defaultAssigneeId: de.id });
  const { sheet } = await ColdCalls.createSheet(h.pool, de, plan);
  const row = (await ColdCalls.getSheet(h.pool, de, sheet.id)).rows[0];

  const deTok = await tokenFor(de);
  expect((await request(h.app.app).get("/api/v1/leads").set("Authorization", `Bearer ${deTok}`)).status).toBe(403);

  const conv = await request(h.app.app)
    .post(`/api/v1/cold-calls/rows/${row.id}/convert`)
    .set("Authorization", `Bearer ${deTok}`)
    .send({ version: row.version });
  expect(conv.status).toBe(200);
  expect(conv.body.outcome).toBe("converted");
  expect(conv.body.lead).toBeUndefined();
  expect(conv.body.row.converted_lead_id).toBeUndefined();
});

test("API cold-calls owner conversion, unit-prefill (includeNotes 1/0), inline notes, and /api/v1/owners?coldCallUnitless=1", async () => {
  const plan = await ColdCalls.planSheet(
    h.pool,
    manager,
    { rows: [{ rowNumber: 1, cells: { name: "Nabil", phone: "01012340000", area_or_compound: "Palm Hills", notes: "01012340000 Nabil 4BR Palm Hills 12M" } }] },
    { title: "API Owners", sheetKind: "owners", defaultAssigneeId: broker.id }
  );
  const { sheet } = await ColdCalls.createSheet(h.pool, manager, plan);
  expect(sheet.sheet_kind).toBe("owners");

  const brTok = await tokenFor(broker);
  const rowsRes = await request(h.app.app).get(`/api/v1/cold-calls/sheets/${sheet.id}/rows`).set("Authorization", `Bearer ${brTok}`);
  const row = rowsRes.body.rows[0];

  const noteRes = await request(h.app.app)
    .post(`/api/v1/cold-calls/rows/${row.id}/notes`)
    .set("Authorization", `Bearer ${brTok}`)
    .send({ notes: "01012340000 Nabil 4BR Palm Hills 13M", version: row.version });
  expect(noteRes.status).toBe(200);
  expect(noteRes.body.row.notes).toContain("13M");

  const conv = await request(h.app.app)
    .post(`/api/v1/cold-calls/rows/${row.id}/convert-owner`)
    .set("Authorization", `Bearer ${brTok}`)
    .send({ version: noteRes.body.row.version });
  expect(conv.status).toBe(200);
  expect(conv.body.outcome).toBe("created");
  expect(conv.body.row.status).toBe("need_unit");
  expect(conv.body.owner.id).toBeTruthy();

  const prefillOn = await request(h.app.app)
    .get(`/api/v1/cold-calls/rows/${row.id}/unit-prefill?includeNotes=1`)
    .set("Authorization", `Bearer ${brTok}`);
  expect(prefillOn.status).toBe(200);
  expect(prefillOn.body.notes).toBe("4BR Palm Hills 13M");
  expect(prefillOn.body.compound).toBe("Palm Hills");

  const prefillOff = await request(h.app.app)
    .get(`/api/v1/cold-calls/rows/${row.id}/unit-prefill?includeNotes=0`)
    .set("Authorization", `Bearer ${brTok}`);
  expect(prefillOff.status).toBe(200);
  expect(prefillOff.body.notes).toBeNull();

  const ownersRes = await request(h.app.app)
    .get("/api/v1/owners?coldCallUnitless=1")
    .set("Authorization", `Bearer ${brTok}`);
  expect(ownersRes.status).toBe(200);
  expect(ownersRes.body.items.map((o) => o.id)).toContain(conv.body.owner.id);
});
