// tests/api/biometricAuth.test.js — Web login code promotion & mobile biometric re-sign-in API.
"use strict";

jest.mock("../../lib/whatsapp", () => require("../harness/fake-whatsapp"));
jest.mock("../../lib/ai", () => require("../harness/fake-ai"));
jest.mock("../../lib/supabase", () => require("../harness/fake-supabase"));

const request = require("supertest");
const { createHarness, closeHarness } = require("../harness/app");
const WebAuth = require("../../lib/webAuth");
const MobileBiometric = require("../../services/mobileBiometric");
const { resetConfig } = require("../../config");

jest.setTimeout(90000);

let h;
beforeEach(async () => {
  h = await createHarness();
});
afterEach(() => {
  delete process.env.TELEGRAM_BOT_USERNAME;
  resetConfig();
});
afterAll(() => closeHarness());

const api = () => request(h.app.app);
const auth = (t) => ({ Authorization: `Bearer ${t}` });

async function login(who) {
  const b = h.BROKERS[who];
  const code = await WebAuth.issueLoginCode(h.pool, { id: b.id, agency_id: b.agency_id });
  return (await api().post("/api/v1/auth/code/verify").send({ phone: b.phone, code })).body.token;
}

test("web login promotes Telegram code as primary button and moves link under More ways", async () => {
  process.env.TELEGRAM_BOT_USERNAME = "wehdathub_test_bot";
  resetConfig();
  const res = await api().get("/app/login?lang=en");
  expect(res.status).toBe(200);
  const html = res.text;
  const codeIdx = html.indexOf('value="code"');
  const linkIdx = html.indexOf('value="link"');
  const moreIdx = html.indexOf("data-more-ways");
  expect(codeIdx).toBeGreaterThan(-1);
  expect(linkIdx).toBeGreaterThan(-1);
  expect(moreIdx).toBeGreaterThan(-1);
  // Code comes before "More ways" (primary); link sits inside "More ways".
  expect(codeIdx).toBeLessThan(moreIdx);
  expect(linkIdx).toBeGreaterThan(moreIdx);
  expect(html).toContain("Send me a Telegram code");
  expect(html).toContain("Send me a Telegram link");
});

test("biometric register requires auth", async () => {
  const res = await api().post("/api/v1/auth/biometric/register").send({ deviceLabel: "Pixel" });
  expect(res.status).toBe(401);
});

test("biometric register -> login -> revoke lifecycle", async () => {
  const tok = await login("broker");
  const reg = await api()
    .post("/api/v1/auth/biometric/register")
    .set(auth(tok))
    .send({ deviceLabel: "Test Phone" });
  expect(reg.status).toBe(200);
  expect(reg.body.ok).toBe(true);
  expect(typeof reg.body.biometricToken).toBe("string");
  expect(reg.body.brokerName).toBe(h.BROKERS.broker.name);

  // Raw token is never stored in DB.
  const rows = (await h.pool.query("SELECT token_hash FROM mobile_biometric_keys")).rows;
  expect(rows).toHaveLength(1);
  expect(rows[0].token_hash).not.toBe(reg.body.biometricToken);
  expect(rows[0].token_hash).toBe(WebAuth.sha256(reg.body.biometricToken));

  // Unauthenticated biometric login opens a fresh session.
  const bioLogin = await api()
    .post("/api/v1/auth/biometric/login")
    .send({ biometricToken: reg.body.biometricToken });
  expect(bioLogin.status).toBe(200);
  expect(bioLogin.body.status).toBe("verified");
  expect(bioLogin.body.token).toBeTruthy();
  expect((await api().get("/api/v1/me").set(auth(bioLogin.body.token))).status).toBe(200);

  // Malformed token fails cleanly.
  const bad = await api().post("/api/v1/auth/biometric/login").send({ biometricToken: "short" });
  expect(bad.status).toBe(401);
  expect(bad.body.error).toBe("biometric_invalid");

  // Revoke works even without an active session.
  const rev = await api()
    .post("/api/v1/auth/biometric/revoke")
    .send({ biometricToken: reg.body.biometricToken });
  expect(rev.status).toBe(200);
  expect(rev.body.ok).toBe(true);

  const afterRevoke = await api()
    .post("/api/v1/auth/biometric/login")
    .send({ biometricToken: reg.body.biometricToken });
  expect(afterRevoke.status).toBe(401);
  expect(afterRevoke.body.error).toBe("biometric_invalid");
});

test("inactive broker cannot sign in with biometric key", async () => {
  const tok = await login("broker");
  const reg = await api().post("/api/v1/auth/biometric/register").set(auth(tok)).send({});
  await h.pool.query("UPDATE brokers SET is_active = false WHERE id = $1", [h.BROKERS.broker.id]);

  const res = await api()
    .post("/api/v1/auth/biometric/login")
    .send({ biometricToken: reg.body.biometricToken });
  expect(res.status).toBe(401);
  expect(res.body.error).toBe("biometric_invalid");
});

test("logout-all revokes all biometric keys", async () => {
  const tok = await login("broker");
  const reg1 = await api().post("/api/v1/auth/biometric/register").set(auth(tok)).send({});
  const reg2 = await api().post("/api/v1/auth/biometric/register").set(auth(tok)).send({});

  const out = await api().post("/api/v1/auth/logout-all").set(auth(tok));
  expect(out.status).toBe(200);

  for (const bt of [reg1.body.biometricToken, reg2.body.biometricToken]) {
    const r = await api().post("/api/v1/auth/biometric/login").send({ biometricToken: bt });
    expect(r.status).toBe(401);
    expect(r.body.error).toBe("biometric_invalid");
  }
});

test("enrolling more than MAX_KEYS_PER_BROKER revokes the oldest key", async () => {
  const tok = await login("broker");
  const tokens = [];
  for (let i = 0; i < MobileBiometric.MAX_KEYS_PER_BROKER + 1; i++) {
    const r = await api()
      .post("/api/v1/auth/biometric/register")
      .set(auth(tok))
      .send({ deviceLabel: `Phone ${i}` });
    tokens.push(r.body.biometricToken);
  }
  const active = (await h.pool.query("SELECT 1 FROM mobile_biometric_keys WHERE revoked_at IS NULL")).rows;
  expect(active).toHaveLength(MobileBiometric.MAX_KEYS_PER_BROKER);

  const oldest = await api().post("/api/v1/auth/biometric/login").send({ biometricToken: tokens[0] });
  expect(oldest.status).toBe(401);
  const newest = await api().post("/api/v1/auth/biometric/login").send({ biometricToken: tokens[tokens.length - 1] });
  expect(newest.status).toBe(200);
});
