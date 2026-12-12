// tests/web/account-deletion.test.js — Deleting your own account from the website and the app (services/accountDeletion.js):
// a member is deactivated at once and the request is kept; the agency owner's request changes nothing yet; a wrong confirm
// word does nothing; the public /delete-account page is open to everyone.
"use strict";

jest.mock("../../lib/whatsapp", () => require("../harness/fake-whatsapp"));
jest.mock("../../lib/telegram", () => require("../harness/fake-telegram"));
jest.mock("../../lib/ai", () => require("../harness/fake-ai"));
jest.mock("../../lib/supabase", () => require("../harness/fake-supabase"));

const request = require("supertest");
const { createHarness, closeHarness } = require("../harness/app");
const { signIn } = require("../harness/web");
const WebAuth = require("../../lib/webAuth");

jest.setTimeout(60000);

let h;
beforeEach(async () => {
  h = await createHarness();
});
afterAll(closeHarness);

const active = async (who) => (await h.query("SELECT is_active FROM brokers WHERE id = $1", [h.BROKERS[who].id]))[0].is_active;
const requests = async (who) => h.query("SELECT scope, source, handled_at FROM account_deletion_requests WHERE broker_id = $1", [h.BROKERS[who].id]);

test("the public page explains how to delete an account, in both languages, without signing in", async () => {
  const ar = await request(h.app.app).get("/delete-account");
  expect(ar.status).toBe(200);
  expect(ar.text).toContain("data-delete-account-page");
  expect(ar.text).toContain("support@wehdathub.com");
  const en = await request(h.app.app).get("/delete-account?lang=en");
  expect(en.text).toContain("Delete your account");
  expect(en.text).toContain("If you own the agency");
});

test("a broker deletes their account on the website: confirm word first, then deactivated and signed out", async () => {
  const { agent, csrf } = await signIn(h, "broker");
  const settings = await agent.get("/app/settings");
  expect(settings.text).toContain("data-delete-account-link");
  const form = await agent.get("/app/settings/delete-account");
  expect(form.status).toBe(200);
  expect(form.text).toContain('data-delete-account="account"');

  const wrong = await agent.post("/app/settings/delete-account").type("form").send({ _csrf: csrf, confirm: "yes" });
  expect(wrong.status).toBe(400);
  expect(await active("broker")).toBe(true);
  expect(await requests("broker")).toHaveLength(0);

  const ok = await agent.post("/app/settings/delete-account").type("form").send({ _csrf: csrf, confirm: "حذف" });
  expect(ok.status).toBe(303);
  expect(ok.headers.location).toMatch(/^\/delete-account\?lang=ar&done=account$/);
  expect(await active("broker")).toBe(false);
  expect(await requests("broker")).toEqual([expect.objectContaining({ scope: "account", source: "web", handled_at: null })]);
  expect((await agent.get("/app/settings").redirects(0)).status).not.toBe(200);
});

test("the agency owner's request is for the agency and changes nothing until it is confirmed by email", async () => {
  await h.seedBroker("owner");
  const { agent, csrf } = await signIn(h, "owner");
  const form = await agent.get("/app/settings/delete-account");
  expect(form.text).toContain('data-delete-account="agency"');
  const ok = await agent.post("/app/settings/delete-account").type("form").send({ _csrf: csrf, confirm: "DELETE" });
  expect(ok.status).toBe(200);
  expect(await active("owner")).toBe(true);
  expect(await requests("owner")).toEqual([expect.objectContaining({ scope: "agency", source: "web" })]);
  // A second request does not add another row.
  await agent.post("/app/settings/delete-account").type("form").send({ _csrf: csrf, confirm: "delete" });
  expect(await requests("owner")).toHaveLength(1);
});

test("the app's Delete account: POST /api/v1/me/delete needs the confirm word, then the token stops working", async () => {
  const b = h.BROKERS.colleague;
  const code = await WebAuth.issueLoginCode(h.pool, { id: b.id, agency_id: b.agency_id });
  const login = await request(h.app.app).post("/api/v1/auth/code/verify").send({ phone: b.phone, code });
  const auth = `Bearer ${login.body.token}`;
  const bad = await request(h.app.app).post("/api/v1/me/delete").set("Authorization", auth).send({});
  expect(bad.status).toBe(400);
  expect(await active("colleague")).toBe(true);
  const ok = await request(h.app.app).post("/api/v1/me/delete").set("Authorization", auth).send({ confirm: "DELETE" });
  expect(ok.status).toBe(200);
  expect(ok.body).toEqual({ ok: true, scope: "account" });
  expect(await active("colleague")).toBe(false);
  expect(await requests("colleague")).toEqual([expect.objectContaining({ scope: "account", source: "app" })]);
  expect((await request(h.app.app).get("/api/v1/me").set("Authorization", auth)).status).toBe(401);
});
