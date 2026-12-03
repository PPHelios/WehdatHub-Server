// tests/api/settings.test.js — App settings: own choices for anyone, the two switches for the agency owner only.
"use strict";

jest.mock("../../lib/whatsapp", () => require("../harness/fake-whatsapp"));
jest.mock("../../lib/ai", () => require("../harness/fake-ai"));
jest.mock("../../lib/supabase", () => require("../harness/fake-supabase"));

const request = require("supertest");
const { createHarness, closeHarness } = require("../harness/app");
const WebAuth = require("../../lib/webAuth");

jest.setTimeout(90000);

let h;
beforeEach(async () => {
  h = await createHarness();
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

test("a broker saves their own settings but not the owner switches", async () => {
  const a = await auth("broker");
  expect((await api().post("/api/v1/settings").set(a).send({ quietLine: false })).status).toBe(200);
  const got = await api().get("/api/v1/settings").set(a);
  expect(got.body.quietLine).toBe(false);
  expect(got.body.draftStyle).toBeUndefined();
  expect(got.body.switches).toBeNull();
  expect((await api().post("/api/v1/settings").set(a).send({ switches: { brokersMayWrite: false } })).status).toBe(403);
});

test("the agency owner flips the switches", async () => {
  const a = await auth("owner");
  expect((await api().post("/api/v1/settings").set(a).send({ switches: { brokersMayWrite: false, dataEntryOwners: false, dataEntryColdCallManage: false } })).status).toBe(200);
  const got = await api().get("/api/v1/settings").set(a);
  expect(got.body.switches).toEqual({ brokersMayWrite: false, brokersSeeAllLeads: false, dataEntryOwners: false, dataEntryColdCallManage: false, dataEntryColdCallUpload: false, dataEntryColdCallAssign: false });
});

test("logo: the agency owner uploads and removes it from the app; a manager or broker cannot", async () => {
  const sharp = require("sharp");
  const png = await sharp({ create: { width: 40, height: 40, channels: 3, background: "#336699" } }).png().toBuffer();
  const broker = await auth("broker");
  const admin = await auth("owner");
  const up = (auth) => request(h.app.app).post("/api/v1/settings/logo").set(auth).attach("logo", png, { filename: "logo.png", contentType: "image/png" });
  expect((await up(broker)).status).toBe(403);
  expect((await up(await auth("admin"))).status).toBe(403);
  const ok = await up(admin);
  expect(ok.status).toBe(200);
  expect((await h.query("SELECT logo_url FROM agencies WHERE id = $1", [h.BROKERS.admin.agency_id]))[0].logo_url).toBeTruthy();
  expect((await request(h.app.app).post("/api/v1/settings/logo/remove").set(admin).send({})).status).toBe(200);
  expect((await h.query("SELECT logo_url FROM agencies WHERE id = $1", [h.BROKERS.admin.agency_id]))[0].logo_url).toBeNull();
});

test("secret details: only the agency owner reads and switches who sees them", async () => {
  const owner = await auth("owner");
  expect((await api().get("/api/v1/settings").set(owner)).body.secretDetails).toBe("restricted");
  expect((await api().post("/api/v1/settings").set(owner).send({ secretDetails: "all" })).status).toBe(200);
  expect((await api().get("/api/v1/settings").set(owner)).body.secretDetails).toBe("all");
  expect((await api().post("/api/v1/settings").set(owner).send({ secretDetails: "everyone" })).status).toBe(422);
  const manager = await auth("manager");
  expect((await api().get("/api/v1/settings").set(manager)).body.secretDetails).toBeUndefined();
  expect((await api().post("/api/v1/settings").set(manager).send({ secretDetails: "restricted" })).status).toBe(403);
});

test("owner alerts: the platform owner reads and saves them; everyone else is refused", async () => {
  const admin = await auth("admin");
  expect((await api().get("/api/v1/settings/owner-alerts").set(admin)).status).toBe(403);
  const previous = process.env.OWNER_BROKER_IDS;
  process.env.OWNER_BROKER_IDS = h.BROKERS.admin.id;
  require("../../config").resetConfig();
  try {
    const got = await api().get("/api/v1/settings/owner-alerts").set(admin);
    expect(got.status).toBe(200);
    expect(got.body.minSeverity).toBe("low");
    expect(got.body.categories.find((c) => c.id === "errors").on).toBe(true);
    const put = await api().put("/api/v1/settings/owner-alerts").set(admin).send({ minSeverity: "high", categories: { storage: false } });
    expect(put.status).toBe(200);
    expect(put.body.minSeverity).toBe("high");
    expect(put.body.categories.find((c) => c.id === "storage").on).toBe(false);
    expect(put.body.categories.find((c) => c.id === "errors").on).toBe(true);
    expect((await api().get("/api/v1/settings/owner-alerts").set(await auth("broker"))).status).toBe(403);
  } finally {
    if (previous === undefined) delete process.env.OWNER_BROKER_IDS;
    else process.env.OWNER_BROKER_IDS = previous;
    require("../../config").resetConfig();
  }
});
