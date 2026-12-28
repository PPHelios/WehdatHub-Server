// tests/web/account-deletion.test.js — Deleting your own account from the website and the app (services/accountDeletion.js):
// a member or a one-person account closes at once; the owner of an agency with a team confirms with a code; a wrong confirm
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
afterEach(() => {
  delete process.env.TELEGRAM_BOT_TOKEN;
  require("../../config").resetConfig();
});
afterAll(closeHarness);

const active = async (who) => (await h.query("SELECT is_active FROM brokers WHERE id = $1", [h.BROKERS[who].id]))[0].is_active;
const requests = async (who) => h.query("SELECT scope, source, handled_at, confirmed_at IS NOT NULL AS confirmed FROM account_deletion_requests WHERE broker_id = $1", [h.BROKERS[who].id]);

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

test("the owner of an agency with a team confirms with a code: nothing closes, the request is confirmed", async () => {
  await h.seedBroker("owner");
  await h.query("UPDATE brokers SET telegram_user_id = 990011, telegram_chat_id = 990011 WHERE id = $1", [h.BROKERS.owner.id]);
  process.env.TELEGRAM_BOT_TOKEN = "test-token"; // the faked Telegram is used only when a bot is configured
  require("../../config").resetConfig();
  const Tg = require("../../lib/telegram");
  const { agent, csrf } = await signIn(h, "owner");
  const url = "/app/settings/delete-account";
  const form = await agent.get(url);
  expect(form.text).toContain('data-delete-account="agency"');
  expect(form.text).not.toContain('name="code"');
  const step = await agent.post(url).type("form").send({ _csrf: csrf, step: "code" });
  const requestId = step.text.match(/name="requestId" value="([^"]+)"/)[1];
  const code = Tg.outbox.map((m) => String(m.text || "").match(/\b(\d{6})\b/)).filter(Boolean).pop()[1];
  const wrong = await agent.post(url).type("form").send({ _csrf: csrf, confirm: "DELETE", requestId, code: code === "000000" ? "111111" : "000000" });
  expect(wrong.status).toBe(422);
  expect(await requests("owner")).toHaveLength(0);
  const ok = await agent.post(url).type("form").send({ _csrf: csrf, confirm: "DELETE", requestId, code });
  expect(ok.status).toBe(200);
  expect(await active("owner")).toBe(true);
  expect(await requests("owner")).toEqual([expect.objectContaining({ scope: "agency", source: "web", confirmed: true })]);
});

test("a one-person account closes at once, in the app and with no code", async () => {
  await h.seedBroker("owner");
  const o = h.BROKERS.owner;
  await h.query("UPDATE brokers SET is_active = false WHERE agency_id = $1 AND id <> $2", [o.agency_id, o.id]);
  const code = await WebAuth.issueLoginCode(h.pool, { id: o.id, agency_id: o.agency_id });
  const login = await request(h.app.app).post("/api/v1/auth/code/verify").send({ phone: o.phone, code });
  const auth = `Bearer ${login.body.token}`;
  const info = await request(h.app.app).get("/api/v1/me/delete").set("Authorization", auth);
  expect(info.body).toEqual({ scope: "solo", codeRequired: false, hasActiveStoreSubscription: false, storeProvider: null });
  const ok = await request(h.app.app).post("/api/v1/me/delete").set("Authorization", auth).send({ confirm: "DELETE" });
  expect(ok.body).toEqual({ ok: true, scope: "account" });
  expect(await active("owner")).toBe(false);
  expect(await requests("owner")).toEqual([expect.objectContaining({ scope: "agency", source: "app", confirmed: true })]);
  expect((await request(h.app.app).get("/api/v1/me").set("Authorization", auth)).status).toBe(401);
});

test("an older app sends no code for an agency: the request waits, nothing is confirmed", async () => {
  await h.seedBroker("owner");
  const o = h.BROKERS.owner;
  const code = await WebAuth.issueLoginCode(h.pool, { id: o.id, agency_id: o.agency_id });
  const login = await request(h.app.app).post("/api/v1/auth/code/verify").send({ phone: o.phone, code });
  const send = () => request(h.app.app).post("/api/v1/me/delete").set("Authorization", `Bearer ${login.body.token}`).send({ confirm: "DELETE" });
  expect((await send()).body).toEqual({ ok: true, scope: "agency", confirmed: false, codeRequired: true });
  await send();
  expect(await requests("owner")).toEqual([expect.objectContaining({ scope: "agency", confirmed: false })]);
  expect(await active("owner")).toBe(true);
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

const pendingOf = async (agencyId) => (await h.query("SELECT status FROM payments WHERE agency_id = $1", [agencyId])).map((p) => p.status);

test("closing a one-person account cancels its waiting payments, and a closed account takes no money", async () => {
  const Billing = require("../../services/billing");
  const AccountDeletion = require("../../services/accountDeletion");
  const o = await h.seedBroker("owner");
  await h.query("UPDATE brokers SET is_active = false WHERE agency_id = $1 AND id <> $2", [o.agency_id, o.id]);
  const { payment } = await Billing.requestPayment(h.pool, o, { kind: "plan", plan: "solo", months: 1 });
  expect(await AccountDeletion.requestDeletion(h.pool, o, { source: "web", confirm: "DELETE" })).toMatchObject({ ok: true, scope: "solo" });
  expect(await pendingOf(o.agency_id)).toEqual(["cancelled"]);
  await h.query("UPDATE payments SET status = 'pending' WHERE id = $1", [payment.id]); // one that slipped in
  expect(await Billing.confirmPayment(h.pool, payment.id)).toMatchObject({ error: "account_closed" });
});

test("the CRM owner sees each request with its due date and closes it when the data is erased", async () => {
  const AccountDeletion = require("../../services/accountDeletion");
  process.env.OWNER_BROKER_IDS = h.BROKERS.admin.id;
  require("../../config").resetConfig();
  try {
    await AccountDeletion.requestDeletion(h.pool, h.BROKERS.colleague, { source: "app", confirm: "DELETE", now: new Date("2026-12-01T10:00:00Z") });
    const { agent, csrf } = await signIn(h, "admin");
    const page = await agent.get("/app/owner?tab=more&section=deletions&lang=en");
    const id = page.text.match(/data-deletion="([^"]+)"/)[1];
    expect(page.text).toContain("Broker Two");
    expect(page.text).toContain("Due 2026-12-31");
    expect((await agent.get("/app/owner?lang=en")).text).toContain('data-need="deletions"');
    const b = await signIn(h, "broker");
    expect((await b.agent.post(`/app/owner/deletions/${id}/done`).type("form").send({ _csrf: b.csrf })).status).toBe(404);
    expect((await agent.post(`/app/owner/deletions/${id}/done`).type("form").send({ _csrf: csrf })).status).toBe(200);
    expect((await requests("colleague"))[0].handled_at).not.toBeNull();
    expect(await AccountDeletion.openRequests(h.pool)).toEqual([]);
    expect((await agent.post(`/app/owner/deletions/${id}/done`).type("form").send({ _csrf: csrf })).status).toBe(404);
  } finally {
    delete process.env.OWNER_BROKER_IDS;
  }
});

test("erasing a confirmed agency deletion removes its logo, broker avatars, and listing images from storage", async () => {
  const AccountDeletion = require("../../services/accountDeletion");
  const Supabase = require("../../lib/supabase");
  const spy = jest.spyOn(Supabase, "deleteStorageFiles");
  try {
    const o = await h.seedBroker("owner");
    const logo = `logos/${o.agency_id}/brand.png`;
    const avatar = `avatars/${o.id}.jpg`;
    const listingImg = `listings/${o.agency_id}/u1.jpg`;
    await h.query("UPDATE agencies SET logo_url = $2 WHERE id = $1", [o.agency_id, logo]);
    await h.query("UPDATE brokers SET is_active = false WHERE agency_id = $1 AND id <> $2", [o.agency_id, o.id]);
    await h.query("UPDATE brokers SET avatar_path = $2 WHERE id = $1", [o.id, avatar]);
    const listing = await h.insertListing({ agency_id: o.agency_id, broker_id: o.id, code: "DEL-1" });
    await h.query("INSERT INTO listing_images (listing_id, agency_id, position, url) VALUES ($1, $2, 0, $3)", [listing.id, o.agency_id, listingImg]);

    await AccountDeletion.requestDeletion(h.pool, o, { source: "web", confirm: "DELETE" });
    const [reqRow] = await h.query("SELECT id FROM account_deletion_requests WHERE broker_id = $1", [o.id]);
    const out = await AccountDeletion.markHandled(h.pool, h.BROKERS.rival, reqRow.id);
    expect(out).toEqual({ ok: true, erased: true });
    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy.mock.calls[0][0]).toEqual(expect.arrayContaining([logo, avatar, listingImg]));
  } finally {
    spy.mockRestore();
  }
});

test("erasing a confirmed member deletion removes their avatar from storage", async () => {
  const AccountDeletion = require("../../services/accountDeletion");
  const Supabase = require("../../lib/supabase");
  const spy = jest.spyOn(Supabase, "deleteStorageFiles");
  try {
    const avatar = `avatars/${h.BROKERS.colleague.id}.jpg`;
    await h.query("UPDATE brokers SET avatar_path = $2 WHERE id = $1", [h.BROKERS.colleague.id, avatar]);
    await AccountDeletion.requestDeletion(h.pool, h.BROKERS.colleague, { source: "app", confirm: "DELETE" });
    const [reqRow] = await h.query("SELECT id FROM account_deletion_requests WHERE broker_id = $1", [h.BROKERS.colleague.id]);
    const out = await AccountDeletion.markHandled(h.pool, h.BROKERS.rival, reqRow.id);
    expect(out).toEqual({ ok: true, erased: true });
    expect(spy).toHaveBeenCalledWith([avatar]);
    const [b] = await h.query("SELECT avatar_path FROM brokers WHERE id = $1", [h.BROKERS.colleague.id]);
    expect(b.avatar_path).toBeNull();
  } finally {
    spy.mockRestore();
  }
});

test("web delete-account page warns about an active auto-renewing store subscription only when one is active", async () => {
  const { agent } = await signIn(h, "broker");
  const plain = await agent.get("/app/settings/delete-account?lang=en");
  expect(plain.status).toBe(200);
  expect(plain.text).not.toContain("Google Play subscription");

  const future = new Date(Date.now() + 7 * 86400000).toISOString();
  await h.query(
    "UPDATE agencies SET store_provider = 'play_store', store_status = 'active', store_auto_renew = true, store_expires_at = $2 WHERE id = $1",
    [h.BROKERS.broker.agency_id, future]
  );
  const en = await agent.get("/app/settings/delete-account?lang=en");
  expect(en.status).toBe(200);
  expect(en.text).toContain("Google Play");
  expect(en.text).toContain("does not cancel it automatically");

  const ar = await agent.get("/app/settings/delete-account?lang=ar");
  expect(ar.status).toBe(200);
  expect(ar.text).toContain("Google Play");
  expect(ar.text).toContain("مش هيلغي الاشتراك تلقائيًا");
});
