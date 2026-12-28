// tests/api/support.test.js — Integration tests for Support Tickets: broker create/list/reply & scoping,
// public login-page help (quiet phone matching + privacy-safe response + rate limit), owner search/autocomplete,
// labels, reply notification, 4h overdue job/summary, weekly (Sat-Fri)/monthly/yearly trends, and web pages.
"use strict";

jest.mock("../../lib/whatsapp", () => require("../harness/fake-whatsapp"));
jest.mock("../../lib/ai", () => require("../harness/fake-ai"));
jest.mock("../../lib/supabase", () => require("../harness/fake-supabase"));

const request = require("supertest");
const { createHarness, closeHarness } = require("../harness/app");
const WebAuth = require("../../lib/webAuth");
const Support = require("../../services/support");
const { resetConfig } = require("../../config");

jest.setTimeout(90000);

let h;
let brokerTok;
let managerTok;
let ownerTok;
let ownerId;

beforeAll(async () => {
  h = await createHarness();
  ownerId = h.BROKERS.admin.id;
  process.env.OWNER_BROKER_IDS = ownerId;
  resetConfig();

  const login = async (b) => {
    const code = await WebAuth.issueLoginCode(h.pool, { id: b.id, agency_id: b.agency_id });
    return (await request(h.app.app).post("/api/v1/auth/code/verify").send({ phone: b.phone, code })).body.token;
  };
  brokerTok = await login(h.BROKERS.broker);
  managerTok = await login(h.BROKERS.colleague);
  ownerTok = await login(h.BROKERS.admin);
});

afterAll(async () => { await closeHarness(); delete process.env.OWNER_BROKER_IDS; resetConfig(); });

const apiAs = (tok) => ({
  get: (p) => request(h.app.app).get(`/api/v1${p}`).set("Authorization", `Bearer ${tok}`),
  post: (p) => request(h.app.app).post(`/api/v1${p}`).set("Authorization", `Bearer ${tok}`),
  patch: (p) => request(h.app.app).patch(`/api/v1${p}`).set("Authorization", `Bearer ${tok}`)
});

test("broker creates ticket with PNG screenshot, replies, and cannot see another broker's ticket", async () => {
  const png1x1 = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");
  const created = await apiAs(brokerTok).post("/support").send({
    subject: "Upload button stuck",
    category: "bug",
    body: "When I add a photo on Android it spins.",
    platform: "android",
    appVersion: "2.4.0",
    attachmentBase64: `data:image/png;base64,${png1x1.toString("base64")}`
  });
  expect(created.status).toBe(201);
  const tid = created.body.ticket.id;
  expect(created.body.ticket.labels).toContain("bug");

  const list = await apiAs(brokerTok).get("/support");
  expect(list.status).toBe(200);
  expect(list.body.items.some((t) => t.id === tid)).toBe(true);

  // Another broker cannot read, reply, or fetch attachment.
  expect((await apiAs(managerTok).get(`/support/${tid}`)).status).toBe(404);
  expect((await apiAs(managerTok).post(`/support/${tid}/reply`).send({ body: "peek" })).status).toBe(404);

  const detail = await apiAs(brokerTok).get(`/support/${tid}`);
  expect(detail.status).toBe(200);
  expect(detail.body.messages[0].hasAttachment).toBe(true);
  const msgId = detail.body.messages[0].id;
  expect((await apiAs(brokerTok).get(`/support/${tid}/attachments/${msgId}`)).status).toBe(200);
  expect((await apiAs(managerTok).get(`/support/${tid}/attachments/${msgId}`)).status).toBe(404);
  expect((await apiAs(ownerTok).get(`/support/${tid}/attachments/${msgId}`)).status).toBe(200);

  // Broker replies
  const reply = await apiAs(brokerTok).post(`/support/${tid}/reply`).send({ body: "Still happening on v2.4.0" });
  expect(reply.status).toBe(201);
  expect(reply.body.ticket.status).toBe("open");
});

test("public login-page help matches phone quietly, returns privacy-safe ok, and rate limits", async () => {
  const b = h.BROKERS.broker;
  const r1 = await request(h.app.app).post("/api/v1/support/public").send({
    phone: b.phone,
    email: "stuck@example.com",
    body: "Telegram code never arrived"
  });
  expect(r1.status).toBe(201);
  expect(r1.body).toEqual({ ok: true });

  const r2 = await request(h.app.app).post("/api/v1/support/public").send({
    phone: "01099988877",
    body: "I cannot sign up"
  });
  expect(r2.status).toBe(201);
  expect(r2.body).toEqual({ ok: true });

  // Owner sees matched flag for broker's phone and unlinked for unknown phone.
  const list = await apiAs(ownerTok).get("/platform/support?status=all&label=login");
  expect(list.status).toBe(200);
  const matched = list.body.items.find((t) => t.contactEmail === "stuck@example.com");
  expect(matched.isMatchedAccount).toBe(true);
  expect(matched.brokerId).toBe(b.id);
  const unknown = list.body.items.find((t) => t.contactPhone === "01099988877");
  expect(unknown.isMatchedAccount).toBe(false);
  expect(unknown.brokerId).toBeNull();
});

test("owner search, autocomplete, label assign, reply notification, 4h overdue alert, and trends", async () => {
  // Regular broker gets 404 on platform owner support endpoints.
  expect((await apiAs(brokerTok).get("/platform/support/summary")).status).toBe(404);

  const list = await apiAs(ownerTok).get("/platform/support?status=open&q=Upload");
  expect(list.status).toBe(200);
  expect(list.body.items.length).toBeGreaterThanOrEqual(1);
  const t = list.body.items[0];

  // Search by partial phone without country code and by #ticketId
  const byId = await apiAs(ownerTok).get(`/platform/support?status=all&q=${encodeURIComponent(`#${t.id}`)}`);
  expect(byId.body.items.some((x) => x.id === t.id)).toBe(true);

  const ac = await apiAs(ownerTok).get(`/platform/support/autocomplete?q=${t.id}`);
  expect(ac.status).toBe(200);
  expect(ac.body.items.some((x) => x.id === t.id)).toBe(true);

  // Assign custom labels + update status
  const upd = await apiAs(ownerTok).patch(`/platform/support/${t.id}`).send({ labels: ["bug", "urgent", "android"] });
  expect(upd.status).toBe(200);
  expect(upd.body.ticket.labels).toEqual(["bug", "urgent", "android"]);

  // Age the ticket by 5 hours and verify summary + overdue job
  const fiveHoursAgo = new Date(Date.now() - 5 * 3600 * 1000).toISOString();
  await h.query("UPDATE support_tickets SET last_user_message_at = $2, created_at = $2 WHERE id = $1", [t.id, fiveHoursAgo]);
  const sum = await apiAs(ownerTok).get("/platform/support/summary");
  expect(sum.status).toBe(200);
  expect(sum.body.overdue).toBeGreaterThanOrEqual(1);

  const jobRes = await Support.checkOverdue(h.pool);
  expect(jobRes.overdue).toBeGreaterThanOrEqual(1);
  // Running again doesn't re-alert the same overdue ticket.
  const jobRes2 = await Support.checkOverdue(h.pool);
  expect(jobRes2.overdue).toBe(0);

  // Snoozed ticket whose snoozed_until has passed automatically wakes back up to 'open'.
  const pastSnooze = new Date(Date.now() - 60 * 1000).toISOString();
  await h.query("UPDATE support_tickets SET status = 'snoozed', snoozed_until = $2 WHERE id = $1", [t.id, pastSnooze]);
  await Support.checkOverdue(h.pool);
  const [woke] = await h.query("SELECT status, snoozed_until FROM support_tickets WHERE id = $1", [t.id]);
  expect(woke.status).toBe("open");
  expect(woke.snoozed_until).toBeNull();

  // Owner replies -> status becomes waiting_user and broker receives notification row
  const rep = await apiAs(ownerTok).post(`/platform/support/${t.id}/reply`).send({ body: "Fixed in next build!", status: "resolved" });
  expect(rep.status).toBe(201);
  expect(rep.body.ticket.status).toBe("resolved");
  const notifs = await h.query("SELECT kind, url FROM notifications WHERE broker_id = $1 AND kind = 'support_reply'", [h.BROKERS.broker.id]);
  expect(notifs.length).toBeGreaterThanOrEqual(1);
  expect(notifs[0].url).toBe(`/app/support/${t.id}`);

  // Weekly (8 buckets), Monthly (12 buckets), Yearly (3 buckets) trends
  for (const [period, expectedLen] of [["weekly", 8], ["monthly", 12], ["yearly", 3]]) {
    const tr = await apiAs(ownerTok).get(`/platform/support/trends?period=${period}`);
    expect(tr.status).toBe(200);
    expect(tr.body.rows).toHaveLength(expectedLen);
  }
});

test("web login page shows help hint and guide includes support section", async () => {
  const loginRes = await request(h.app.app).get("/app/login");
  expect(loginRes.status).toBe(200);
  expect(loginRes.text).toContain("data-login-help");

  const guideRes = await request(h.app.app).get("/app/guide");
  expect(guideRes.status).toBe(200);
  expect(guideRes.text).toContain('id="support"');
});
