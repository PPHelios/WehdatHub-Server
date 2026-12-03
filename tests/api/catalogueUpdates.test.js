// tests/api/catalogueUpdates.test.js — The app's smart catalogue updates (read into a card, apply, undo, discard) and the review of a
// price sheet (list, preview, apply, discard). Managers only; one agency only.
"use strict";

jest.mock("../../lib/whatsapp", () => require("../harness/fake-whatsapp"));
jest.mock("../../lib/ai", () => require("../harness/fake-ai"));
jest.mock("../../lib/supabase", () => require("../harness/fake-supabase"));

const request = require("supertest");
const { createHarness, closeHarness } = require("../harness/app");
const WebAuth = require("../../lib/webAuth");
const Catalogue = require("../../services/catalogue");
const PriceSheets = require("../../services/priceSheets");

jest.setTimeout(90000);

let h;
beforeEach(async () => {
  h = await createHarness();
  h.AI.reset();
  await h.approvePlaces([["badya", "Badya", null]]);
});
afterAll(() => closeHarness());

async function auth(who) {
  if (h.BROKERS[who].lazy) await h.seedBroker(who);
  const b = h.BROKERS[who];
  const code = await WebAuth.issueLoginCode(h.pool, { id: b.id, agency_id: b.agency_id });
  const r = await request(h.app.app).post("/api/v1/auth/code/verify").send({ phone: b.phone, code });
  return { Authorization: `Bearer ${r.body.token}` };
}
const api = () => request(h.app.app);
const row = async (who) => (await h.query("SELECT * FROM brokers WHERE id = $1", [h.BROKERS[who].id]))[0];
const unit = async (code) => (await h.query("SELECT * FROM listings WHERE code = $1", [code]))[0];

async function seed() {
  const admin = await row("admin");
  const project = (await Catalogue.saveProject(h.pool, admin, { name: "Badya", delivery_year: "2028" })).project;
  const cat = { broker_id: null, market: "primary", details: { catalogue: true }, project_id: project.id, inventory_type: "primary_unit", compound: "Badya" };
  await h.insertListing({ ...cat, code: "BD-1", developer_unit_code: "B12-304", price_value: 9200000 });
  return { admin, project };
}

test("a broker cannot use catalogue updates or sheets", async () => {
  const { project } = await seed();
  const a = await auth("broker");
  expect((await api().get("/api/v1/catalogue/updates").set(a)).status).toBe(403);
  expect((await api().post("/api/v1/catalogue/updates").set(a).send({ text: "B12-304 sold" })).status).toBe(403);
  expect((await api().get(`/api/v1/catalogue/projects/${project.id}/sheets`).set(a)).status).toBe(403);
});

test("a sentence becomes a card, applies, lists, and undoes", async () => {
  await seed();
  const a = await auth("admin");
  const read = await api().post("/api/v1/catalogue/updates").set(a).send({ text: "B12-304 اتباعت" });
  expect(read.status).toBe(201);
  expect(read.body.update).toMatchObject({ status: "preview", action: "status", units: 1, canUndo: false });
  expect((await unit("BD-1")).status).toBe("active");

  const applied = await api().post(`/api/v1/catalogue/updates/${read.body.update.id}/apply`).set(a);
  expect(applied.status).toBe(200);
  expect(applied.body).toMatchObject({ changed: 1, update: { status: "applied", canUndo: true } });
  expect((await unit("BD-1")).status).toBe("sold");

  const list = await api().get("/api/v1/catalogue/updates").set(a);
  expect(list.body.items.map((u) => u.id)).toEqual([read.body.update.id]);

  const undone = await api().post(`/api/v1/catalogue/updates/${read.body.update.id}/undo`).set(a);
  expect(undone.body).toMatchObject({ ok: true, restored: 1 });
  expect((await unit("BD-1")).status).toBe("active");
});

test("an empty or unknown update is refused with a readable message, and a preview can be discarded", async () => {
  await seed();
  const a = await auth("admin");
  const empty = await api().post("/api/v1/catalogue/updates").set(a).send({ text: "  " });
  expect(empty.status).toBe(422);
  expect(empty.body).toMatchObject({ error: "empty" });
  expect(empty.body.message).toBeTruthy();
  const read = await api().post("/api/v1/catalogue/updates").set(a).send({ text: "B12-304 sold" });
  expect((await api().post(`/api/v1/catalogue/updates/${read.body.update.id}/discard`).set(a)).status).toBe(200);
  expect((await api().get(`/api/v1/catalogue/updates/${read.body.update.id}`).set(a)).body.update.status).toBe("discarded");
  expect((await api().get("/api/v1/catalogue/updates/00000000-0000-0000-0000-000000000000").set(a)).status).toBe(404);
});

test("a price sheet: list, preview, apply once", async () => {
  const { admin, project } = await seed();
  const a = await auth("admin");
  const csv = Buffer.from("Unit Code,Type,Area,Bedrooms,Price,Owner Phone\nB12-304,Apartment,165,3,9500000,01012345678\nB12-999,Apartment,150,2,8000000,01012345678", "utf8");
  const up = await PriceSheets.upload(h.pool, admin, project.id, csv, { fileName: "badya.csv" });
  expect(up.ok).toBe(true);

  const list = await api().get(`/api/v1/catalogue/projects/${project.id}/sheets`).set(a);
  expect(list.body.freshness).toBe("none");
  expect(list.body.sheets).toHaveLength(1);
  expect(list.body.sheets[0]).toMatchObject({ id: up.sheet.id, fileName: "badya.csv", status: "preview" });

  const one = await api().get(`/api/v1/catalogue/projects/${project.id}/sheets/${up.sheet.id}`).set(a);
  expect(one.status).toBe(200);
  expect(one.body.sheet.entries.find((e) => e.action === "changed")).toMatchObject({ code: "BD-1", oldPrice: 9200000, price: 9500000 });
  expect(one.body.sheet.entries.find((e) => e.action === "new")).toMatchObject({ devCode: "B12-999", price: 8000000 });

  const applied = await api().post(`/api/v1/catalogue/projects/${project.id}/sheets/${up.sheet.id}/apply`).set(a).send({});
  expect(applied.body).toMatchObject({ ok: true, created: 1, updated: 1 });
  expect(Number((await unit("BD-1")).price_value)).toBe(9500000);
  expect((await api().post(`/api/v1/catalogue/projects/${project.id}/sheets/${up.sheet.id}/apply`).set(a).send({})).status).toBe(409);
});

test("discarding a sheet and another agency's project", async () => {
  const { admin, project } = await seed();
  const a = await auth("admin");
  const csv = Buffer.from("Unit Code,Type,Area,Price,Owner Phone\nB12-304,Apartment,165,9500000,01012345678", "utf8");
  const up = await PriceSheets.upload(h.pool, admin, project.id, csv, { fileName: "x.csv" });
  expect((await api().post(`/api/v1/catalogue/projects/${project.id}/sheets/${up.sheet.id}/discard`).set(a)).status).toBe(200);
  expect((await api().post(`/api/v1/catalogue/projects/${project.id}/sheets/${up.sheet.id}/discard`).set(a)).status).toBe(404);
  const rival = await auth("rival");
  expect((await api().get(`/api/v1/catalogue/projects/${project.id}/sheets`).set(rival)).status).toBe(403);
});
