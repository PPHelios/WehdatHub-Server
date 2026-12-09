// tests/api/error-lang.test.js — an unauthenticated API error speaks the language the caller sent
"use strict";

jest.mock("../../lib/whatsapp", () => require("../harness/fake-whatsapp"));
jest.mock("../../lib/ai", () => require("../harness/fake-ai"));
jest.mock("../../lib/supabase", () => require("../harness/fake-supabase"));

const request = require("supertest");
const { createHarness, closeHarness } = require("../harness/app");

jest.setTimeout(60000);
let h;
beforeAll(async () => { h = await createHarness(); });
afterAll(closeHarness);

test("QA phase 1 (G9): a wrong sign-in code in English has no Arabic text", async () => {
  const r = await request(h.app.app).post("/api/v1/auth/code/verify").send({ phone: "01000000000", code: "000000", lang: "en" });
  expect(r.status).toBe(401);
  expect(r.body.message).toBeTruthy();
  expect(r.body.message).not.toMatch(/[؀-ۿ]/);
});
