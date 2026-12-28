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
  expect(prefillOn.body.notes).toBe("في Palm Hills");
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

test("wrong number moves to the alternate number, can be undone, and drops the row when no number is left", async () => {
  const plan = await ColdCalls.planSheet(h.pool, manager, {
    rows: [{ rowNumber: 1, cells: { name: "Two Numbers", phone: "01070707081", phone2: "01070707082" } }]
  }, { defaultAssigneeId: broker.id });
  const { sheet } = await ColdCalls.createSheet(h.pool, manager, plan);
  const token = await tokenFor(broker);
  const api = request(h.app.app);
  const auth = (r) => r.set("Authorization", `Bearer ${token}`);
  const first = (await auth(api.get(`/api/v1/cold-calls/sheets/${sheet.id}/next`))).body.row;
  expect(first).toMatchObject({ call_slot: 1, call_phone: "+201070707081" });

  await h.pool.query("UPDATE cold_call_rows SET status = 'call_back', callback_at = now() + interval '1 day' WHERE id = $1", [first.id]);
  const before = (await auth(api.get(`/api/v1/cold-calls/sheets/${sheet.id}/rows`))).body.rows[0];
  const wrong = await auth(api.post(`/api/v1/cold-calls/rows/${first.id}/status`)).send({ status: "wrong_number", phoneSlot: 1, version: before.version });
  expect(wrong.status).toBe(200);
  expect(wrong.body).toMatchObject({ undoable: true, callbackCancelled: true, row: { status: "unworked", call_slot: 2, call_phone: "+201070707082", callback_at: null } });

  const undone = await auth(api.post(`/api/v1/cold-calls/rows/${first.id}/undo`)).send({ version: wrong.body.row.version });
  expect(undone.status).toBe(200);
  expect(undone.body.row).toMatchObject({ status: "call_back", call_slot: 1, phone1_wrong: false });
  expect(undone.body.row.callback_at).not.toBeNull();
  expect((await auth(api.post(`/api/v1/cold-calls/rows/${first.id}/undo`)).send({ version: undone.body.row.version })).status).toBe(409);

  const w1 = await auth(api.post(`/api/v1/cold-calls/rows/${first.id}/status`)).send({ status: "wrong_number", phoneSlot: 1, version: undone.body.row.version });
  const w2 = await auth(api.post(`/api/v1/cold-calls/rows/${first.id}/status`)).send({ status: "wrong_number", phoneSlot: 2, version: w1.body.row.version });
  expect(w2.body.row).toMatchObject({ status: "wrong_number", call_slot: null, call_phone: null });
  expect((await auth(api.get(`/api/v1/cold-calls/sheets/${sheet.id}/next`))).body).toMatchObject({ row: null, due: 0, dropped: 1 });
  expect((await auth(api.post(`/api/v1/cold-calls/rows/${first.id}/status`)).send({ status: "no_answer", version: w2.body.row.version })).body.error).toBe("cold_call_not_callable");
});

test.each([1, 2])("wrong-number retry never marks the other slot when slot %s becomes blocked", async (phoneSlot) => {
  const plan = await ColdCalls.planSheet(h.pool, manager, {
    rows: [{ rowNumber: 1, cells: { name: "Two Numbers", phone: "01070707081", phone2: "01070707082" } }]
  }, { defaultAssigneeId: broker.id });
  const { sheet } = await ColdCalls.createSheet(h.pool, manager, plan);
  const token = await tokenFor(broker);
  const api = request(h.app.app);
  const auth = (r) => r.set("Authorization", `Bearer ${token}`);
  const before = (await auth(api.get(`/api/v1/cold-calls/sheets/${sheet.id}/next`))).body.row;
  const blocked = phoneSlot === 1 ? "+201070707081" : "+201070707082";
  await h.pool.query("INSERT INTO cold_call_do_not_contact (agency_id, phone_e164) VALUES ($1, $2)", [h.AGENCY_A, blocked]);

  const stale = await auth(api.post(`/api/v1/cold-calls/rows/${before.id}/status`)).send({ status: "wrong_number", phoneSlot, version: before.version });
  expect(stale.status).toBe(409);
  expect(stale.body).toMatchObject({
    error: "cold_call_not_callable",
    row: { version: before.version, phone1_wrong: false, phone2_wrong: false, call_slot: phoneSlot === 1 ? 2 : 1 }
  });
});

test("do not contact blocks the number on other sheets and in later imports", async () => {
  const mk = async (title, phone) => {
    const plan = await ColdCalls.planSheet(h.pool, manager, { rows: [{ rowNumber: 1, cells: { name: "Ask Not", phone } }] }, { title, defaultAssigneeId: broker.id, skipExistingLeads: false });
    return (await ColdCalls.createSheet(h.pool, manager, plan)).sheet;
  };
  const a = await mk("DNC A", "01070707091");
  const b = await mk("DNC B", "01070707091");
  const token = await tokenFor(broker);
  const api = request(h.app.app);
  const auth = (r) => r.set("Authorization", `Bearer ${token}`);
  const row = (await auth(api.get(`/api/v1/cold-calls/sheets/${a.id}/next`))).body.row;
  const dnc = await auth(api.post(`/api/v1/cold-calls/rows/${row.id}/status`)).send({ status: "do_not_contact", version: row.version });
  expect(dnc.body.row).toMatchObject({ status: "do_not_contact", call_slot: null });
  expect((await auth(api.get(`/api/v1/cold-calls/sheets/${b.id}/next`))).body).toMatchObject({ row: null, dropped: 1 });

  const plan = await ColdCalls.planSheet(h.pool, manager, { rows: [{ rowNumber: 1, cells: { phone: "01070707091" } }, { rowNumber: 2, cells: { phone: "01070707092" } }] }, {});
  expect(plan.counts).toMatchObject({ do_not_contact: 1, ready: 1 });

  // A number blocked after the preview: the import asks for confirmation, then leaves it out.
  const mToken = await tokenFor(manager);
  const csv = "name,phone\nLate,01070707093\nKeep,01070707094\n";
  const preview = await request(h.app.app).post("/api/v1/cold-calls/import").set("Authorization", `Bearer ${mToken}`)
    .field("title", "Late DNC").attach("file", Buffer.from(csv), { filename: "late.csv", contentType: "text/csv" });
  expect(preview.status).toBe(200);
  await h.pool.query("INSERT INTO cold_call_do_not_contact (agency_id, phone_e164) VALUES ($1, '+201070707093')", [h.AGENCY_A]);
  const apply = (body) => request(h.app.app).post(`/api/v1/cold-calls/import/${preview.body.id}/apply`).set("Authorization", `Bearer ${mToken}`).send(body);
  const changed = await apply({ unassigned: true });
  expect(changed.status).toBe(409);
  expect(changed.body).toMatchObject({ error: "cold_call_import_changed", excluded: 1 });
  const ok = await apply({ unassigned: true, acceptChanges: true });
  expect(ok.status).toBe(200);
  expect((await h.query("SELECT count(*)::int AS n FROM cold_call_rows WHERE sheet_id = $1", [ok.body.sheet.id]))[0].n).toBe(1);
});

test("no-answer retries start the next Cairo day, stop after three in a run, and reset with a new run", async () => {
  const ColdCallRuns = require("../../services/coldCallRuns");
  const plan = await ColdCalls.planSheet(h.pool, manager, { rows: [{ rowNumber: 1, cells: { name: "Busy", phone: "01070707095" } }] }, { defaultAssigneeId: broker.id });
  const { sheet } = await ColdCalls.createSheet(h.pool, manager, plan);
  const [record] = await h.query("SELECT * FROM cold_call_rows WHERE sheet_id = $1", [sheet.id]);
  // 21:30 UTC on 1 Mar is 23:30 in Cairo; 22:30 UTC is already 2 Mar there.
  const late = new Date("2026-03-01T21:30:00Z");
  const nextCairoDay = new Date("2026-03-01T22:30:00Z");
  let version = record.version;
  for (let i = 0; i < 3; i++) {
    const at = new Date(late.getTime() + i * 86400000);
    const out = await ColdCalls.updateRowStatus(h.pool, broker, record.id, { status: "no_answer", version }, { now: at });
    version = out.row.version;
    expect(await ColdCalls.nextRow(h.pool, broker, sheet.id, { now: new Date(at.getTime() + 10 * 60000) })).toMatchObject({ row: null, retryTomorrow: i < 2 ? 1 : 0 });
    if (i < 2) expect((await ColdCalls.nextRow(h.pool, broker, sheet.id, { now: new Date(nextCairoDay.getTime() + i * 86400000) })).row?.id).toBe(record.id);
  }
  const later = new Date("2026-03-10T10:00:00Z");
  expect(await ColdCalls.nextRow(h.pool, broker, sheet.id, { now: later })).toMatchObject({ row: null, dropped: 1 });
  expect((await ColdCallRuns.startRun(h.pool, manager, sheet.id, "March retry")).run).toBeTruthy();
  expect((await ColdCalls.nextRow(h.pool, broker, sheet.id, { now: later })).row?.id).toBe(record.id);
});

test("a callback logged after its run closed still counts for that run", async () => {
  const ColdCallRuns = require("../../services/coldCallRuns");
  const plan = await ColdCalls.planSheet(h.pool, manager, { rows: [{ rowNumber: 1, cells: { name: "Later", phone: "01070707096" } }] }, { defaultAssigneeId: broker.id });
  const { sheet } = await ColdCalls.createSheet(h.pool, manager, plan);
  const { run } = await ColdCallRuns.startRun(h.pool, manager, sheet.id, "First");
  const [record] = await h.query("SELECT * FROM cold_call_rows WHERE sheet_id = $1", [sheet.id]);
  const cb = await ColdCalls.updateRowStatus(h.pool, broker, record.id, { status: "call_back", callbackAt: new Date(Date.now() + 3600000).toISOString(), version: record.version });
  expect(cb.ok).toBe(true);
  await ColdCallRuns.closeRun(h.pool, manager, sheet.id, run.id);
  const { run: second } = await ColdCallRuns.startRun(h.pool, manager, sheet.id, "Second");
  await ColdCalls.updateRowStatus(h.pool, broker, record.id, { status: "not_interested", version: cb.row.version });
  const events = await h.query("SELECT run_id, kind FROM cold_call_run_events WHERE row_id = $1 ORDER BY occurred_at", [record.id]);
  expect(events).toEqual([{ run_id: run.id, kind: "call_back" }, { run_id: run.id, kind: "not_interested" }]);
  expect(events.some((e) => e.run_id === second.id)).toBe(false);
});

test("a wrong number spreads to other sheets, tells managers, and one undo puts every row back", async () => {
  const mk = async (title, cells) => {
    const plan = await ColdCalls.planSheet(h.pool, manager, { rows: [{ rowNumber: 1, cells }] }, { title, defaultAssigneeId: broker.id, skipExistingLeads: false });
    const { sheet } = await ColdCalls.createSheet(h.pool, manager, plan);
    return (await ColdCalls.getSheet(h.pool, broker, sheet.id)).rows[0];
  };
  const a = await mk("Spread A", { name: "Spread", phone: "01070707101" });
  const only = await mk("Spread B", { phone: "01070707101" });
  const alt = await mk("Spread C", { phone: "01070707102", phone2: "01070707101" });
  await h.pool.query("UPDATE cold_call_rows SET status = 'call_back', callback_at = now() + interval '1 day' WHERE id = $1", [only.id]);

  const out = await ColdCalls.updateRowStatus(h.pool, broker, a.id, { status: "wrong_number", phoneSlot: 1, version: a.version });
  expect(out).toMatchObject({ undoable: true, otherSheets: 2 });
  const rows = async () => Object.fromEntries((await h.query("SELECT id, status, phone1_wrong, phone2_wrong, callback_at FROM cold_call_rows WHERE id = ANY($1::uuid[])", [[only.id, alt.id]])).map((r) => [r.id, r]));
  let now = await rows();
  expect(now[only.id]).toMatchObject({ status: "wrong_number", phone1_wrong: true, callback_at: null });
  expect(now[alt.id]).toMatchObject({ status: "unworked", phone1_wrong: false, phone2_wrong: true });

  const alerts = await h.query("SELECT broker_id, kind, title, body FROM notifications WHERE dedupe_key LIKE 'cc_wrong_spread:%'");
  expect(alerts.map((n) => n.broker_id)).toContain(manager.id);
  expect(alerts.every((n) => n.kind === "manager_alert" && !/0107070710/.test(n.title + n.body))).toBe(true);
  expect((await h.query("SELECT payload FROM audit_logs WHERE action = 'cold_call_wrong_number_spread'"))[0].payload).toEqual({ rows: 2, sheets: 2 });

  // A spread row someone changed since keeps that change after the undo.
  await h.pool.query("UPDATE cold_call_rows SET notes = 'edited', version = version + 1 WHERE id = $1", [alt.id]);
  await ColdCalls.undoLastMark(h.pool, broker, a.id, { version: out.row.version });
  now = await rows();
  expect(now[only.id]).toMatchObject({ status: "call_back", phone1_wrong: false });
  expect(now[only.id].callback_at).not.toBeNull();
  expect(now[alt.id]).toMatchObject({ phone2_wrong: true });
});

test("undoing one do-not-contact keeps the block another caller set on the same number", async () => {
  const mk = async (title) => {
    const plan = await ColdCalls.planSheet(h.pool, manager, { rows: [{ rowNumber: 1, cells: { phone: "01070707151" } }] }, { title, defaultAssigneeId: broker.id, skipExistingLeads: false });
    return (await ColdCalls.getSheet(h.pool, broker, (await ColdCalls.createSheet(h.pool, manager, plan)).sheet.id)).rows[0];
  };
  const a = await mk("Block A");
  const b = await mk("Block B");
  const first = await ColdCalls.updateRowStatus(h.pool, broker, a.id, { status: "do_not_contact", version: a.version });
  // B is already uncallable; a manager marks it too.
  await h.pool.query("UPDATE cold_call_rows SET status = 'do_not_contact' WHERE id = $1", [b.id]);
  await ColdCalls.undoLastMark(h.pool, broker, a.id, { version: first.row.version });
  expect((await h.query("SELECT count(*)::int AS n FROM cold_call_do_not_contact"))[0].n).toBe(1);
  expect((await ColdCalls.getRow(h.pool, broker, b.id)).call_slot).toBeNull();
});

test("do not contact can be undone once, a manager can lift it later, and blocked rows cannot become leads", async () => {
  const plan = await ColdCalls.planSheet(h.pool, manager, { rows: [{ rowNumber: 1, cells: { name: "Block Me", phone: "01070707111", phone2: "01070707112" } }] }, { defaultAssigneeId: broker.id });
  const { sheet } = await ColdCalls.createSheet(h.pool, manager, plan);
  const [row] = (await ColdCalls.getSheet(h.pool, broker, sheet.id)).rows;
  const token = await tokenFor(broker);
  const api = request(h.app.app);
  const auth = (r, t = token) => r.set("Authorization", `Bearer ${t}`);

  const dnc = await auth(api.post(`/api/v1/cold-calls/rows/${row.id}/status`)).send({ status: "do_not_contact", version: row.version });
  expect(dnc.body).toMatchObject({ undoable: true, undoKind: "dnc", row: { status: "do_not_contact", call_slot: null } });
  const undone = await auth(api.post(`/api/v1/cold-calls/rows/${row.id}/undo`)).send({ version: dnc.body.row.version });
  expect(undone.body.row).toMatchObject({ status: "unworked", call_slot: 1 });
  expect((await h.query("SELECT count(*)::int AS n FROM cold_call_do_not_contact"))[0].n).toBe(0);

  const again = await auth(api.post(`/api/v1/cold-calls/rows/${row.id}/status`)).send({ status: "do_not_contact", version: undone.body.row.version });
  const conv = await auth(api.post(`/api/v1/cold-calls/rows/${row.id}/convert`)).send({ version: again.body.row.version });
  expect(conv.status).toBe(409);
  expect(conv.body.error).toBe("cold_call_do_not_contact");
  expect((await auth(api.post(`/api/v1/cold-calls/rows/${row.id}/unblock`)).send({})).status).toBe(403);
  const mToken = await tokenFor(manager);
  const lifted = await auth(api.post(`/api/v1/cold-calls/rows/${row.id}/unblock`), mToken).send({});
  expect(lifted.status).toBe(200);
  expect(lifted.body.row).toMatchObject({ status: "unworked", call_slot: 1 });
  expect((await h.query("SELECT count(*)::int AS n FROM cold_call_do_not_contact"))[0].n).toBe(0);
});

test("add as lead copies only good numbers", async () => {
  const plan = await ColdCalls.planSheet(h.pool, manager, { rows: [{ rowNumber: 1, cells: { name: "Two", phone: "01070707121", phone2: "01070707122" } }] }, { defaultAssigneeId: broker.id });
  const { sheet } = await ColdCalls.createSheet(h.pool, manager, plan);
  const [row] = (await ColdCalls.getSheet(h.pool, broker, sheet.id)).rows;
  const w = await ColdCalls.updateRowStatus(h.pool, broker, row.id, { status: "wrong_number", phoneSlot: 1, version: row.version });
  const conv = await ColdCalls.convertRowToLead(h.pool, broker, row.id, { version: w.row.version });
  expect(conv).toMatchObject({ outcome: "converted" });
  const [lead] = await h.query("SELECT phone_e164, phones FROM leads WHERE id = (SELECT converted_lead_id FROM cold_call_rows WHERE id = $1)", [row.id]);
  expect(JSON.stringify(lead)).not.toContain("1070707121");
  expect(JSON.stringify(lead)).toContain("1070707122");
});

test("a callback on an archived sheet does not hide the number from the queue, and the badge matches the second number", async () => {
  const mk = async (title, cells) => {
    const plan = await ColdCalls.planSheet(h.pool, manager, { rows: [{ rowNumber: 1, cells }] }, { title, defaultAssigneeId: broker.id, skipExistingLeads: false });
    return (await ColdCalls.createSheet(h.pool, manager, plan)).sheet;
  };
  const old = await mk("Old", { phone: "01070707131" });
  const fresh = await mk("Fresh", { phone: "01070707132", phone2: "01070707131" });
  await h.pool.query("UPDATE cold_call_rows SET status = 'call_back', callback_at = now() + interval '1 day' WHERE sheet_id = $1", [old.id]);
  expect((await ColdCalls.nextRow(h.pool, broker, fresh.id)).row).toBeNull();
  expect((await ColdCalls.getSheet(h.pool, broker, fresh.id)).rows[0].crossSheet).toMatchObject({ count: 1 });
  await h.pool.query("UPDATE cold_call_sheets SET status = 'archived' WHERE id = $1", [old.id]);
  expect((await ColdCalls.nextRow(h.pool, broker, fresh.id)).row).not.toBeNull();
});

test("import refuses a file over the row limit with a clear message", async () => {
  const mToken = await tokenFor(manager);
  const csv = "name,phone\n" + Array.from({ length: 5002 }, (_, i) => `N${i},010${String(70000000 + i).padStart(8, "0")}`).join("\n");
  const r = await request(h.app.app).post("/api/v1/cold-calls/import").set("Authorization", `Bearer ${mToken}`)
    .field("title", "Huge").attach("file", Buffer.from(csv), { filename: "huge.csv", contentType: "text/csv" });
  expect(r.status).toBe(422);
  expect(r.body.error).toBe("cold_call_too_many_rows");
});

test("request removal pauses the number, review approves or rejects, and approval keeps the other number", async () => {
  const Removals = require("../../services/coldCallRemovals");
  const plan = await ColdCalls.planSheet(h.pool, manager, { rows: [
    { rowNumber: 1, cells: { name: "Two", phone: "01070707161", phone2: "01070707162" } },
    { rowNumber: 2, cells: { name: "One", phone: "01070707163" } }
  ] }, { defaultAssigneeId: broker.id });
  const { sheet } = await ColdCalls.createSheet(h.pool, manager, plan);
  const [two, one] = (await ColdCalls.getSheet(h.pool, broker, sheet.id)).rows;
  const token = await tokenFor(broker);
  const mToken = await tokenFor(manager);
  const api = request(h.app.app);
  const auth = (r, t = token) => r.set("Authorization", `Bearer ${t}`);

  const req1 = await auth(api.post(`/api/v1/cold-calls/rows/${two.id}/removal`)).send({ phoneSlot: 1, reason: "Asked us" });
  expect(req1.status).toBe(200);
  expect(req1.body.row).toMatchObject({ call_slot: 2 }); // paused: the queue dials the other number
  expect((await auth(api.post(`/api/v1/cold-calls/rows/${two.id}/removal`)).send({ phoneSlot: 1 })).body.duplicate).toBe(true);
  const req2 = await auth(api.post(`/api/v1/cold-calls/rows/${one.id}/removal`)).send({ phoneSlot: 1 });
  expect(req2.body.row.call_slot).toBeNull();

  expect((await auth(api.get(`/api/v1/cold-calls/sheets/${sheet.id}/removals`))).status).toBe(403);
  const list = (await auth(api.get(`/api/v1/cold-calls/sheets/${sheet.id}/removals`), mToken)).body.requests;
  expect(list).toHaveLength(2);
  const reqTwo = list.find((q) => q.row_id === two.id);
  const reqOne = list.find((q) => q.row_id === one.id);
  expect(reqTwo).toMatchObject({ status: "pending", has_alternate: true, phone: "+201070707161" });

  const ok = await auth(api.post(`/api/v1/cold-calls/removals/${reqTwo.id}/approve`), mToken).send({});
  expect(ok.body.row).toMatchObject({ phone_e164: "+201070707162", phone2_e164: null, call_slot: 1, status: "unworked" });
  expect((await auth(api.post(`/api/v1/cold-calls/removals/${reqTwo.id}/approve`), mToken).send({})).status).toBe(409);
  const rej = await auth(api.post(`/api/v1/cold-calls/removals/${reqOne.id}/reject`), mToken).send({});
  expect(rej.body.row).toMatchObject({ call_slot: 1, status: "unworked" });

  // Removing the only number takes the row out of calling, keeps its history and never logs the number.
  const again = await Removals.requestRemoval(h.pool, broker, one.id, { phoneSlot: 1 });
  const [{ id: qid }] = await h.query("SELECT id FROM cold_call_removal_requests WHERE row_id = $1 AND status = 'pending'", [one.id]);
  const gone = await Removals.decideRemoval(h.pool, manager, qid, true);
  expect(again.ok && gone.row).toMatchObject({ status: "removed", phone_e164: null, call_slot: null });
  const history = (await Removals.listRemovals(h.pool, manager, sheet.id)).requests;
  expect(history.every((q) => q.phone === null)).toBe(true);
  const audit = await h.query("SELECT payload::text AS p FROM audit_logs WHERE action LIKE 'cold_call_removal%'");
  expect(audit.length).toBeGreaterThanOrEqual(4);
  expect(audit.some((a) => a.p.includes("70707163"))).toBe(false);
  expect((await ColdCalls.nextRow(h.pool, broker, sheet.id)).dropped).toBe(1);
});

test("approving a removal keeps the alternate paused and rejects requests from a stale version", async () => {
  const plan = await ColdCalls.planSheet(h.pool, manager, { rows: [
    { rowNumber: 1, cells: { name: "Two removals", phone: "01070707171", phone2: "01070707172" } }
  ] }, { defaultAssigneeId: broker.id });
  const { sheet } = await ColdCalls.createSheet(h.pool, manager, plan);
  const [row] = (await ColdCalls.getSheet(h.pool, broker, sheet.id)).rows;
  const [token, mToken] = await Promise.all([tokenFor(broker), tokenFor(manager)]);
  const api = request(h.app.app);
  const remove = (phoneSlot) => api.post(`/api/v1/cold-calls/rows/${row.id}/removal`)
    .set("Authorization", `Bearer ${token}`).send({ phoneSlot, version: row.version });
  const review = () => api.get(`/api/v1/cold-calls/sheets/${sheet.id}/removals`).set("Authorization", `Bearer ${mToken}`);
  expect((await remove(1)).status).toBe(200);
  expect((await remove(2)).status).toBe(200);
  const { id } = (await review()).body.requests.find((q) => q.slot === 1);
  const approved = await api.post(`/api/v1/cold-calls/removals/${id}/approve`).set("Authorization", `Bearer ${mToken}`);
  expect(approved.status).toBe(200);
  expect(approved.body.row).toMatchObject({ phone_e164: "+201070707172", call_slot: null });
  expect((await review()).body.requests.find((q) => q.status === "pending")).toMatchObject({ slot: 1, phone: "+201070707172" });
  const stale = await remove(1);
  expect(stale.status).toBe(409);
  expect(stale.body.row).toMatchObject({ phone_e164: "+201070707172", call_slot: null });
});

test("the personal queue counts eligible rows across sheets and advances to the next sheet", async () => {
  const sheets = [];
  for (const phone of ["01070707911", "01070707912"]) {
    const plan = await ColdCalls.planSheet(h.pool, manager, {
      rows: [{ rowNumber: 1, cells: { name: "Queue Contact", phone } }]
    }, { defaultAssigneeId: broker.id });
    const { sheet } = await ColdCalls.createSheet(h.pool, manager, plan);
    sheets.push(sheet.id);
  }
  const token = await tokenFor(broker);
  const api = request(h.app.app);
  const next = () => api.get("/api/v1/cold-calls/next").set("Authorization", "Bearer " + token);
  const first = await next();
  expect(first.status).toBe(200);
  expect(first.body.due).toBe(2);
  expect(sheets).toContain(first.body.row.sheet_id);
  const result = await api.post("/api/v1/cold-calls/rows/" + first.body.row.id + "/status")
    .set("Authorization", "Bearer " + token).send({ status: "not_interested", version: first.body.row.version });
  expect(result.status).toBe(200);
  const after = await next();
  expect(after.body.due).toBe(1);
  expect(after.body.row.sheet_id).toBe(sheets.find((id) => id !== first.body.row.sheet_id));
});

test("nextRow includes unassigned rows only in solo mode", async () => {
  const plan = await ColdCalls.planSheet(h.pool, manager, {
    rows: [{ rowNumber: 1, cells: { name: "Unassigned Solo Contact", phone: "01070707955" } }]
  });
  const { sheet } = await ColdCalls.createSheet(h.pool, manager, plan);
  const teamQueue = await ColdCalls.nextRow(h.pool, { ...manager, workspace: { mode: "team" } }, sheet.id);
  expect(teamQueue.due).toBe(0);
  expect(teamQueue.row).toBeNull();
  const soloQueue = await ColdCalls.nextRow(h.pool, { ...manager, workspace: { mode: "solo" } }, sheet.id);
  expect(soloQueue.due).toBe(1);
  expect(soloQueue.row).toMatchObject({ name: "Unassigned Solo Contact", assigned_broker_id: null });
});
