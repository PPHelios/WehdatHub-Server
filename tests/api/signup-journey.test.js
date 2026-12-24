// tests/api/signup-journey.test.js - Self signup end to end through the public API: options, signup (solo/team, Telegram/WhatsApp),
// activation, first login, first Home, one trial per phone, rate limits (real client IP behind the proxy), closed switch, bad tokens.
"use strict";

jest.mock("../../lib/whatsapp", () => require("../harness/fake-whatsapp"));
jest.mock("../../lib/telegram", () => require("../harness/fake-telegram"));
jest.mock("../../lib/ai", () => require("../harness/fake-ai"));
jest.mock("../../lib/supabase", () => require("../harness/fake-supabase"));

const request = require("supertest");
const { createHarness, closeHarness } = require("../harness/app");
const { resetConfig } = require("../../config");
const { signIn } = require("../harness/web");
const Signup = require("../../services/signup");
const TrialSignup = require("../../services/trialSignup");

jest.setTimeout(90000);

let h;
let api;
beforeAll(() => {
  process.env.TELEGRAM_BOT_USERNAME = "Wehdat_Hub_bot";
  process.env.TELEGRAM_BOT_TOKEN = "123:test";
  process.env.WHATSAPP_BUSINESS_PHONE = "201099990000";
  process.env.TRUST_PROXY_HOPS = "1";
  resetConfig();
});
afterAll(() => {
  for (const k of ["TELEGRAM_BOT_USERNAME", "TELEGRAM_BOT_TOKEN", "WHATSAPP_BUSINESS_PHONE", "TRUST_PROXY_HOPS"]) delete process.env[k];
  resetConfig();
});
beforeEach(async () => {
  h = await createHarness();
  h.TG.reset();
  h.WA.reset();
  await Signup.setOpen(h.pool, true);
  await require("../../services/waUsage").setSwitch(h.pool, true);
  api = (method, path) => request(h.app.app)[method](`/api/v1${path}`);
});
afterEach(() => closeHarness(h));

const signup = (body, ip = "10.0.0.1") => api("post", "/auth/signup").set("X-Forwarded-For", ip).send(body);
const tokenOf = (url) => (url.match(/(su_[A-Za-z0-9_-]+)/) || [])[1];
const waVerify = (from, token, verb = "VERIFY") =>
  h.app.handleWebhookBody({ entry: [{ changes: [{ value: { messages: [{ id: "m" + Math.random(), from, type: "text", text: { body: `${verb} ${token}` } }] } }] }] });
const contact = (phone, userId) => ({ contact: { phone_number: phone, first_name: "X", user_id: userId } });
const code6 = (text) => (String(text).match(/\b(\d{6})\b/) || [])[1];
const waCode = () => code6(h.WA.outbox.filter((e) => e.type === "authCode").pop()?.text);

async function loginAndHome(phone, code) {
  const v = await api("post", "/auth/code/verify").send({ phone, code });
  expect(v.status).toBe(200);
  const home = await api("get", "/today/home").set("Authorization", `Bearer ${v.body.token}`);
  expect(home.status).toBe(200);
  return { session: v.body, home: home.body };
}

test("trial-options, Telegram solo signup, start link + contact, agency/owner/plan/dates, code login, empty Home", async () => {
  expect((await api("get", "/auth/trial-options")).body.waAvailable).toBe(false);
  const opts = await api("get", "/auth/trial-options?waCode=1");
  expect(opts.body).toMatchObject({ enabled: true, waAvailable: true });
  const r = await signup({ name: "Nora", phone: "01022223333", tier: "solo", channel: "telegram", source: "friend" });
  expect(r.status).toBe(200);
  const token = tokenOf(r.body.verifyUrl);
  await h.tgText(9001, `/start ${token}`);
  const out = await h.tg(9001, contact("+201022223333", 9001));
  expect(out.map((e) => e.text).join("\n")).toMatch(/\/app\/login\/confirm\?t=/);

  const [a] = await h.query("SELECT id, name, plan, approval, pilot, trial_ends_at, signup_source FROM agencies WHERE name = 'Nora'");
  expect(a).toMatchObject({ signup_source: "friend", plan: "trial", approval: "approved", pilot: false });
  expect(Math.round((new Date(a.trial_ends_at) - Date.now()) / 86400000)).toBe(14);
  const brokers = await h.query("SELECT role, is_active, phone_normalized FROM brokers WHERE agency_id = $1", [a.id]);
  expect(brokers).toEqual([{ role: "owner", is_active: true, phone_normalized: "201022223333" }]);

  h.TG.reset();
  expect((await api("post", "/auth/code/request").send({ phone: "01022223333" })).status).toBe(200);
  const sent = h.TG.outbox.map((e) => e.text || "").join("\n");
  const { session, home } = await loginAndHome("01022223333", code6(sent));
  expect(session.agency.name).toBe("Nora");
  expect(JSON.stringify(home)).not.toMatch(/:-\d|NaN/);
});

test("WhatsApp team signup: VERIFY from the same number sends a code, and the code activates the Team trial", async () => {
  const r = await signup({ name: "Omar", agency: "Delta", phone: "01055556666", tier: "team", channel: "whatsapp", flow: "code" });
  expect(r.status).toBe(200);
  expect(r.body.verifyUrl).toContain("https://wa.me/201099990000?text=");
  expect(r.body.pollToken).toBeTruthy();
  await waVerify("201055556666", tokenOf(decodeURIComponent(r.body.verifyUrl)));
  const polled = await api("post", "/auth/signup/verify").send({ pollToken: r.body.pollToken, code: waCode() });
  expect(polled.status).toBe(200);
  const [a] = await h.query("SELECT plan, approval FROM agencies WHERE name = 'Delta'");
  expect(a).toMatchObject({ plan: "trial_team", approval: "approved" });
  expect(polled.body.status).toBe("verified");
  expect(polled.body.broker.role).toBe("owner");
  const again = await signup({ name: "Omar", phone: "+20 105 555 6666", tier: "solo" }, "10.0.0.2");
  expect(again.status).toBe(409);
});

test("WhatsApp VERIFY: other number, expired, reused and made-up tokens activate nothing; non-owner chat stays ignored", async () => {
  const r = await signup({ name: "Sara", phone: "01033334444", tier: "solo", channel: "whatsapp", flow: "code" });
  const token = tokenOf(decodeURIComponent(r.body.verifyUrl));
  await waVerify("201288887777", token);
  expect(await h.query("SELECT 1 FROM agencies WHERE name = 'Sara'")).toEqual([]);
  await h.query("UPDATE trial_signups SET expires_at = NOW() - INTERVAL '1 minute'");
  expect((await TrialSignup.verifyWhatsApp(h.pool, token, "201033334444")).error).toBe("expired");
  await h.query("UPDATE trial_signups SET expires_at = NOW() + INTERVAL '10 minutes'");
  expect((await TrialSignup.verifyWhatsApp(h.pool, token, "201033334444")).ok).toBe(true);
  expect((await TrialSignup.confirmSignup(h.pool, r.body.pollToken, waCode())).ok).toBe(true);
  expect((await TrialSignup.verifyWhatsApp(h.pool, token, "201033334444")).error).toBe("invalid");
  expect((await TrialSignup.verifyWhatsApp(h.pool, "su_" + "a".repeat(32), "201033334444")).error).toBe("invalid");
  h.WA.reset();
  process.env.WHATSAPP_OWNER_ONLY = "true"; // the harness turns it off; production default is on
  resetConfig();
  await h.app.handleWebhookBody({ entry: [{ changes: [{ value: { messages: [{ id: "x1", from: "201288887777", type: "text", text: { body: "login" } }] } }] }] });
  expect(h.WA.outbox).toEqual([]);
  process.env.WHATSAPP_OWNER_ONLY = "false";
  resetConfig();
});

test("an existing broker number cannot be signed up", async () => {
  const [{ phone_normalized: existing }] = await h.query("SELECT phone_normalized FROM brokers LIMIT 1");
  const r = await signup({ name: "Mallory", phone: existing, tier: "solo", channel: "whatsapp", flow: "code" });
  expect([409, 422]).toContain(r.status);
  expect(await h.query("SELECT 1 FROM trial_signups")).toEqual([]);
});

test("rate limits per IP, phone and global answer 429 with Retry-After; forged X-Forwarded-For prefixes do not help", async () => {
  for (let i = 0; i < 5; i++) {
    const r = await signup({ name: "A", phone: `0102000000${i}`, tier: "solo" }, `${100 + i}.1.1.1, 7.7.7.7`);
    expect(r.status).not.toBe(429);
  }
  const blocked = await signup({ name: "A", phone: "01020000009", tier: "solo" }, "200.1.1.1, 7.7.7.7");
  expect(blocked.status).toBe(429);
  expect(Number(blocked.headers["retry-after"])).toBeGreaterThan(0);
  expect((await signup({ name: "A", phone: "01020000009", tier: "solo" }, "8.8.8.8")).status).not.toBe(429);

  for (let i = 0; i < 3; i++) await signup({ name: "B", phone: "01030000000", tier: "solo" }, `9.9.9.${i}`);
  const phoneBlocked = await signup({ name: "B", phone: "01030000000", tier: "solo" }, "9.9.9.9");
  expect(phoneBlocked.status).toBe(429);
  expect(phoneBlocked.headers["retry-after"]).toBeTruthy();

  const saved = TrialSignup.LIMITS.global.limit;
  TrialSignup.LIMITS.global.limit = 1;
  try {
    expect((await signup({ name: "C", phone: "01040000000", tier: "solo" }, "11.1.1.1")).status).toBe(429);
  } finally {
    TrialSignup.LIMITS.global.limit = saved;
  }
});

test("closed switch gives 403; bad input and unknown referral give 422", async () => {
  expect((await signup({ name: "A", phone: "01022223333", tier: "solo", referral: "NOPE12" })).status).toBe(422);
  expect((await signup({ name: "", phone: "01022223333", tier: "solo" })).status).toBe(422);
  await Signup.setOpen(h.pool, false);
  const r = await signup({ name: "A", phone: "01022223333", tier: "solo" }, "10.0.0.5");
  expect(r.status).toBe(403);
  expect(r.body.error).toBe("closed");
});

test("markup in agency names is stored as typed and escaped where it is rendered", async () => {
  const res = await signup({ agency: "<b>X</b>", name: "Hana", phone: "01077778888", tier: "solo" });
  expect(res.status).toBe(200);
  await h.tgText(9002, `/start ${tokenOf(res.body.verifyUrl)}`);
  await h.tg(9002, contact("+201077778888", 9002));
  expect(await h.query("SELECT name FROM agencies WHERE name = '<b>X</b>'")).toHaveLength(1);
  process.env.OWNER_BROKER_IDS = h.BROKERS.admin.id;
  resetConfig();
  try {
    const a = await signIn(h, "admin");
    const board = (await a.agent.get("/app/owner?lang=en&tab=more&section=signups")).text;
    expect(board).toContain("&lt;b&gt;X&lt;/b&gt;");
    expect(board).not.toContain("<b>X</b>");
  } finally {
    delete process.env.OWNER_BROKER_IDS;
    resetConfig();
  }
});

test("WhatsApp login works with signup closed and reports an unknown number only after its own message", async () => {
  await Signup.setOpen(h.pool, false);
  for (const [phone, expected] of [[h.BROKERS.broker.phone, "code_sent"], ["201055556666", "not_found"]]) {
    const start = await api("post", "/auth/whatsapp-login/start").send({ phone, flow: "code" }).expect(200);
    const poll = () => api("post", "/auth/whatsapp-login/status").send({ pollToken: start.body.pollToken });
    expect((await poll()).body).toEqual({ status: "pending" });
    const token = new URL(start.body.loginUrl).searchParams.get("text").split(" ")[1];
    await waVerify(phone, token, "LOGIN");
    expect((await poll()).body).toEqual({ status: expected });
    if (expected === "code_sent") {
      const done = await api("post", "/auth/whatsapp-login/verify").send({ pollToken: start.body.pollToken, code: waCode() }).expect(200);
      expect(done.body.broker.id).toBe(h.BROKERS.broker.id);
      expect((await poll()).body.status).toBe("expired");
    }
  }
});

test("a configured number cannot enable verification when the webhook is disabled", async () => {
  const config = require("../../config").getConfig();
  const { app } = require("../../server").createApp({ pool: h.pool, config: { ...config, whatsapp: { ...config.whatsapp, enabled: false } } });
  const client = request(app);
  expect((await client.get("/api/v1/auth/trial-options?waCode=1")).body.waAvailable).toBe(false);
  const body = { name: "Nora", phone: "01055556666", channel: "whatsapp", flow: "code" };
  await client.post("/api/v1/auth/signup").send(body).expect(503);
  await client.post("/api/v1/auth/whatsapp-login/start").send(body).expect(503);
});
