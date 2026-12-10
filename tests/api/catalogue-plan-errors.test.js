// tests/api/catalogue-plan-errors.test.js — A payment plan the app cannot save says which part is wrong, in the person's language.
"use strict";

jest.mock("../../lib/whatsapp", () => require("../harness/fake-whatsapp"));
jest.mock("../../lib/ai", () => require("../harness/fake-ai"));
jest.mock("../../lib/supabase", () => require("../harness/fake-supabase"));

const request = require("supertest");
const { createHarness, closeHarness } = require("../harness/app");
const WebAuth = require("../../lib/webAuth");
const Catalogue = require("../../services/catalogue");

jest.setTimeout(90000);

let h, project, tok;
beforeAll(async () => {
  h = await createHarness();
  const admin = (await h.query("SELECT * FROM brokers WHERE id = $1", [h.BROKERS.admin.id]))[0];
  project = (await Catalogue.saveProject(h.pool, admin, { name: "Plan Errors" })).project;
  const b = h.BROKERS.admin;
  const code = await WebAuth.issueLoginCode(h.pool, { id: b.id, agency_id: b.agency_id });
  tok = (await request(h.app.app).post("/api/v1/auth/code/verify").send({ phone: b.phone, code })).body.token;
});
afterAll(() => closeHarness());

const save = (body) => request(h.app.app).post(`/api/v1/catalogue/projects/${project.id}/plans`).set("Authorization", `Bearer ${tok}`).send(body);

test("a fee with a name but no amount: 422 with the field and a sentence that names the fees", async () => {
  const r = await save({ name: "P", down_payment_pct: "10", fee_label: ["Club"], fee_amount: [""] });
  expect(r.status).toBe(422);
  expect(r.body).toMatchObject({ error: "invalid", field: "extra_fees" });
  expect(r.body.message).toMatch(/extra fees/);
});

test("a milestone with a label but no percent is refused, not dropped", async () => {
  const r = await save({ name: "P", down_payment_pct: "10", milestone_pct: [""], milestone_label: ["Year 1"] });
  expect(r.status).toBe(422);
  expect(r.body).toMatchObject({ field: "milestones" });
});

test("fully blank rows are skipped and the plan saves", async () => {
  const r = await save({ name: "P", down_payment_pct: "10", milestone_pct: [""], milestone_months: [""], milestone_label: [""], fee_label: [""], fee_amount: [""] });
  expect(r.status).toBe(200);
});
