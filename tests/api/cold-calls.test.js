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
    .send({ version: okSt.body.row.version, kind: "tenant", requestCriteria: { type: "apartment", budget: "25000" } });
  expect(conv.status).toBe(200);
  expect(conv.body.outcome).toBe("converted");
  expect(conv.body.lead.ref).toMatch(/^L-\d{4,}$/);
  const saved = await h.query("SELECT filters, broker_id FROM saved_searches WHERE lead_id = $1", [conv.body.lead.id]);
  expect(saved).toEqual([expect.objectContaining({
    broker_id: broker.id,
    filters: expect.objectContaining({ listing_type: "rent", price_max: 25000, property_types: ["apartment"] })
  })]);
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

test("managers can start, close, and repeat a run without exposing it to callers", async () => {
  const plan = await ColdCalls.planSheet(h.pool, manager, {
    rows: [{ rowNumber: 1, cells: { name: "Run Contact", phone: "01070707071" } }]
  });
  const { sheet } = await ColdCalls.createSheet(h.pool, manager, plan);
  const managerToken = await tokenFor(manager);
  const brokerToken = await tokenFor(broker);
  const api = request(h.app.app);
  const url = `/api/v1/cold-calls/sheets/${sheet.id}/runs`;
  const start = (campaignName) => api.post(url).set("Authorization", `Bearer ${managerToken}`).send({ campaignName });
  expect((await api.get(url).set("Authorization", `Bearer ${brokerToken}`)).status).toBe(403);
  expect((await start(" ")).status).toBe(422);
  const first = await start(" November   Owners ");
  expect(first.status).toBe(201);
  expect(first.body.run.campaign_name).toBe("November Owners");
  const { rows: [contact] } = await h.pool.query("SELECT id, version FROM cold_call_rows WHERE sheet_id = $1", [sheet.id]);
  expect((await api.post(`/api/v1/cold-calls/rows/${contact.id}/status`)
    .set("Authorization", `Bearer ${managerToken}`)
    .send({ status: "no_answer", version: contact.version })).status).toBe(200);
  const { rows: events } = await h.pool.query("SELECT kind, broker_id FROM cold_call_run_events WHERE run_id = $1", [first.body.run.id]);
  expect(events).toEqual([{ kind: "no_answer", broker_id: manager.id }]);
  const conflict = await start("Other campaign");
  expect(conflict.status).toBe(409);
  expect(conflict.body.runId).toBe(first.body.run.id);
  const close = () => api.post(`${url}/${first.body.run.id}/close`).set("Authorization", `Bearer ${managerToken}`);
  const closed = await close();
  expect(closed.status).toBe(200);
  expect(closed.body.run.closed_at).toBeTruthy();
  expect((await close()).body.run.closed_at).toBe(closed.body.run.closed_at);
  const second = await start("november owners");
  expect(second.status).toBe(201);
  expect(second.body.run.campaign_id).toBe(first.body.run.campaign_id);
  expect(second.body.run.id).not.toBe(first.body.run.id);
  const history = await api.get(url).set("Authorization", `Bearer ${managerToken}`);
  expect(history.body.runs.map((run) => run.id)).toEqual([second.body.run.id, first.body.run.id]);
  expect(history.body.runs[1].outcomes).toEqual([{ kind: "no_answer", caller_id: manager.id, caller_name: manager.name, count: 1 }]);
});

test("upload-only data entry cannot assign via the spreadsheet or a stale import plan", async () => {
  const Scope = require("../../services/coldCallScope");
  await Scope.setPermissions(h.pool, manager, { upload: true, assign: false });
  const table = { rows: [{ rowNumber: 1, cells: { name: "Upload Only", phone: "01070707073", assigned: broker.name } }] };
  const unassigned = await ColdCalls.planSheet(h.pool, de, table, { defaultAssigneeId: broker.id });
  expect(unassigned.items[0].assigned_broker_id).toBeNull();
  const saved = await ColdCalls.createSheet(h.pool, de, unassigned);
  expect(saved.sheet.default_assignee_id).toBeNull();
  expect((await ColdCalls.getSheet(h.pool, de, saved.sheet.id)).sheet.canManage).toBe(false);
  await Scope.setPermissions(h.pool, manager, { assign: true });
  const assigned = await ColdCalls.planSheet(h.pool, de, table, { defaultAssigneeId: broker.id });
  expect(assigned.items[0].assigned_broker_id).toBe(broker.id);
  await Scope.setPermissions(h.pool, manager, { assign: false });
  expect(await ColdCalls.createSheet(h.pool, de, assigned)).toEqual({ error: "forbidden" });
  await Scope.setPermissions(h.pool, manager, { upload: false, assign: true });
  expect(await ColdCalls.planSheet(h.pool, de, table)).toEqual({ error: "forbidden" });
  expect((await ColdCalls.assignSheet(h.pool, de, saved.sheet.id, broker.id)).ok).toBe(true);
});

test("CSV upload preview is applied once and can be imported unassigned", async () => {
  const token = await tokenFor(manager);
  const api = request(h.app.app);
  const preview = await api.post("/api/v1/cold-calls/import")
    .set("Authorization", `Bearer ${token}`)
    .field("title", "Uploaded Sheet")
    .attach("file", Buffer.from("Name,Phone\nImport Contact,01070707074\n"), { filename: "calls.csv", contentType: "text/csv" });
  expect(preview.status).toBe(200);
  expect(preview.body.counts.ready).toBe(1);
  const apply = () => api.post(`/api/v1/cold-calls/import/${preview.body.id}/apply`)
    .set("Authorization", `Bearer ${token}`).send({ unassigned: true });
  const first = await apply();
  expect(first.status).toBe(200);
  expect(first.body.sheet.title).toBe("Uploaded Sheet");
  expect((await apply()).body.sheet.id).toBe(first.body.sheet.id);
  const { rows: [stored] } = await h.pool.query("SELECT payload FROM web_imports WHERE id = $1", [preview.body.id]);
  expect(stored.payload).not.toHaveProperty("items");
});

test("calling queue prioritizes due callbacks and advances after a saved outcome", async () => {
  const plan = await ColdCalls.planSheet(h.pool, manager, {
    rows: [
      { rowNumber: 1, cells: { name: "New Contact", phone: "01070707075" } },
      { rowNumber: 2, cells: { name: "Callback Contact", phone: "01070707076" } }
    ]
  }, { defaultAssigneeId: broker.id });
  const { sheet } = await ColdCalls.createSheet(h.pool, manager, plan);
  const { rows: records } = await h.pool.query("SELECT * FROM cold_call_rows WHERE sheet_id = $1 ORDER BY row_num", [sheet.id]);
  await h.pool.query("UPDATE cold_call_rows SET status = 'call_back', callback_at = now() - interval '1 minute', last_called_at = now() WHERE id = $1", [records[1].id]);
  const token = await tokenFor(broker);
  const api = request(h.app.app);
  const next = () => api.get(`/api/v1/cold-calls/sheets/${sheet.id}/next`).set("Authorization", `Bearer ${token}`);
  const first = await next();
  expect(first.status).toBe(200);
  expect(first.body).toMatchObject({ row: { id: records[1].id }, assigned: 2, worked: 1, due: 2 });
  expect((await api.post(`/api/v1/cold-calls/rows/${records[1].id}/status`).set("Authorization", `Bearer ${token}`)
    .send({ status: "not_interested", version: first.body.row.version })).status).toBe(200);
  expect((await next()).body).toMatchObject({ row: { id: records[0].id }, due: 1 });
});
