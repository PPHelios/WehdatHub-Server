// tests/web/wa-code.test.js — WhatsApp sign-in and sign-up with a typed code (docs: runbook "WhatsApp sign-in with a code").
// The attack this closes: starting a sign-in with someone else's number and getting their session once they send the message.
"use strict";

jest.mock("../../lib/whatsapp", () => require("../harness/fake-whatsapp"));
jest.mock("../../lib/ai", () => require("../harness/fake-ai"));
jest.mock("../../lib/supabase", () => require("../harness/fake-supabase"));

const request = require("supertest");
const { createHarness, closeHarness } = require("../harness/app");
const { signIn, csrfOf, preOf } = require("../harness/web");
const { resetConfig } = require("../../config");
const Signup = require("../../services/signup");
const WaUsage = require("../../services/waUsage");

jest.setTimeout(90000);

let h;
beforeAll(() => {
  process.env.WHATSAPP_ENABLED = "true";
  process.env.WHATSAPP_BUSINESS_PHONE = "201099990000";
  process.env.TRUST_PROXY_HOPS = "1";
  resetConfig();
});
afterAll(() => {
  for (const k of ["WHATSAPP_ENABLED", "WHATSAPP_BUSINESS_PHONE", "TRUST_PROXY_HOPS", "OWNER_BROKER_IDS"]) delete process.env[k];
  resetConfig();
});
beforeEach(async () => {
  h = await createHarness();
  h.WA.reset();
  await Signup.setOpen(h.pool, true);
  await WaUsage.setSwitch(h.pool, true);
});
afterEach(() => closeHarness(h));

const api = (path, body, ip = "10.0.0.1") => request(h.app.app).post(`/api/v1${path}`).set("X-Forwarded-For", ip).send(body);
const waSend = (from, text) => h.app.handleWebhookBody({ entry: [{ changes: [{ value: { messages: [{ id: "m" + Math.random(), from, type: "text", text: { body: text } }] } }] }] });
const messageOf = (url) => decodeURIComponent(url.split("text=")[1]);
const codes = () => h.WA.outbox.filter((e) => e.type === "authCode" && e.kind !== "welcome").map((e) => e.text.match(/\b\d{6}\b/)[0]);
const wrong = (code) => String((Number(code) + 1) % 1000000).padStart(6, "0");
const start = async (phone, ip) => {
  const r = await api("/auth/whatsapp-login/start", { phone, flow: "code" }, ip);
  expect(r.status).toBe(200);
  return { pollToken: r.body.pollToken, message: messageOf(r.body.loginUrl) };
};

test("attack: the victim sends the attacker's message; the attacker never gets a session and 5 guesses lock the request", async () => {
  const victim = h.BROKERS.broker.phone;
  const attack = await start(victim, "66.6.6.6");
  await waSend(victim, attack.message);
  const [code] = codes();
  expect(h.WA.outbox.map((e) => e.to)).toEqual([victim]); // only the victim is told the code

  const status = await api("/auth/whatsapp-login/status", { pollToken: attack.pollToken }, "66.6.6.6");
  expect(status.body).toEqual({ status: "code_sent" });
  expect(JSON.stringify(status.body)).not.toContain(code);

  for (let i = 0; i < 5; i++) {
    const r = await api("/auth/whatsapp-login/verify", { pollToken: attack.pollToken, code: wrong(code) }, "66.6.6.6");
    expect(r.status).toBe(401);
    expect(r.body.error).toBe(i < 4 ? "invalid_code" : "locked");
    expect(r.body.token).toBeUndefined();
  }
  const late = await api("/auth/whatsapp-login/verify", { pollToken: attack.pollToken, code }, "66.6.6.6");
  expect(late.body.error).toBe("locked");
  expect(late.body.token).toBeUndefined();
  expect((await api("/auth/whatsapp-login/status", { pollToken: attack.pollToken })).body).toEqual({ status: "locked" });
  expect(await h.query("SELECT 1 FROM web_sessions")).toEqual([]);
});

test("only the code with the starting device's token signs in, once; a repeated webhook sends one code; a stranger's start does not cancel it", async () => {
  const phone = h.BROKERS.broker.phone;
  const mine = await start(phone);
  const other = await start(phone, "66.6.6.6");
  await waSend("201288887777", mine.message); // wrong sender: no reply
  expect(h.WA.outbox).toEqual([]);
  expect((await api("/auth/whatsapp-login/status", { pollToken: mine.pollToken })).body).toEqual({ status: "mismatch" });

  await Promise.all([waSend(phone, mine.message), waSend(phone, mine.message)]);
  await waSend(phone, mine.message);
  expect(codes()).toHaveLength(1);
  const [code] = codes();

  expect((await api("/auth/whatsapp-login/verify", { pollToken: other.pollToken, code })).body.token).toBeUndefined();
  const ok = await api("/auth/whatsapp-login/verify", { pollToken: mine.pollToken, code: code.replace(/\d/g, (d) => "٠١٢٣٤٥٦٧٨٩"[d]) });
  expect(ok.status).toBe(200);
  expect(ok.body.broker.id).toBe(h.BROKERS.broker.id);
  expect(ok.body.token).toBeTruthy();
  const again = await api("/auth/whatsapp-login/verify", { pollToken: mine.pollToken, code });
  expect(again.body.token).toBeUndefined();
});

test("an expired code, an unknown number, the daily limit and a failed send open nothing", async () => {
  const phone = h.BROKERS.broker.phone;
  const a = await start(phone);
  await waSend(phone, a.message);
  const [code] = codes();
  await h.query("UPDATE wa_login_requests SET code_expires_at = NOW() - INTERVAL '1 second'");
  expect((await api("/auth/whatsapp-login/verify", { pollToken: a.pollToken, code })).status).toBe(410);
  await h.query("UPDATE wa_login_requests SET code_expires_at = NOW() + INTERVAL '5 minutes'");
  await WaUsage.setSwitch(h.pool, false);
  // Switched off after the code was sent: no new request starts, but that code still signs in.
  expect((await api("/auth/whatsapp-login/start", { phone, flow: "code" })).status).toBe(503);
  expect((await api("/auth/whatsapp-login/verify", { pollToken: a.pollToken, code })).status).toBe(200);
  await WaUsage.setSwitch(h.pool, true);

  const unknown = await start("201055556666");
  await waSend("201055556666", unknown.message);
  expect((await api("/auth/whatsapp-login/status", { pollToken: unknown.pollToken })).body).toEqual({ status: "not_found" });

  h.WA.failNext("authCode", "send_failed");
  const b = await start(phone);
  await waSend(phone, b.message);
  expect((await api("/auth/whatsapp-login/status", { pollToken: b.pollToken })).body).toEqual({ status: "send_failed" });

  await h.query("DELETE FROM web_rate_limits");
  let last;
  for (let i = 0; i < 6; i++) {
    last = await start(phone, `10.1.0.${i}`);
    await waSend(phone, last.message);
  }
  expect(codes()).toHaveLength(6); // the first one above, then 5 today
  expect((await api("/auth/whatsapp-login/status", { pollToken: last.pollToken })).body).toEqual({ status: "too_many" });
});

test("sign-up: the message creates nothing, the right code creates one agency, and a used trial says so", async () => {
  const signup = (name) => api("/auth/signup", { name, phone: "01055556666", tier: "solo", channel: "whatsapp", flow: "code" });
  const r = await signup("Nora");
  expect(r.status).toBe(200);
  await waSend("201055556666", messageOf(r.body.verifyUrl));
  expect(await h.query("SELECT 1 FROM agencies WHERE name = 'Nora'")).toEqual([]);
  expect(await h.query("SELECT 1 FROM trial_claims")).toEqual([]);
  expect((await api("/auth/signup/status", { pollToken: r.body.pollToken })).body).toEqual({ status: "code_sent" });

  const [code] = codes();
  expect((await api("/auth/signup/verify", { pollToken: r.body.pollToken, code: wrong(code) })).status).toBe(401);
  await h.query("INSERT INTO trial_claims (phone_e164) VALUES ('+201055556666')");
  const used = await api("/auth/signup/verify", { pollToken: r.body.pollToken, code });
  expect(used.status).toBe(409);
  expect(used.body.error).toBe("trial_used");
  expect((await api("/auth/signup/status", { pollToken: r.body.pollToken })).body).toEqual({ status: "trial_used" });

  await h.query("DELETE FROM trial_claims");
  const ok = await api("/auth/signup/verify", { pollToken: r.body.pollToken, code });
  expect(ok.status).toBe(200);
  expect(ok.body.broker.role).toBe("owner");
  expect(await h.query("SELECT 1 FROM agencies WHERE name = 'Nora'")).toHaveLength(1);
  expect(await h.query("SELECT 1 FROM trial_claims")).toHaveLength(1);
  const welcome = h.WA.outbox.filter((e) => e.type === "authCode" && e.kind === "welcome");
  expect(welcome).toHaveLength(1);
  expect(welcome[0].to).toBe("201055556666");
  expect(welcome[0].text).toContain("199");
  expect(welcome[0].text).toContain("/app/billing");
  const signupCode = h.WA.outbox.find((e) => e.type === "authCode" && e.kind === "signup_code");
  expect(signupCode).toBeTruthy();
});

test("sign-up: turning off the WhatsApp switch mid-signup still completes signup but skips the WhatsApp welcome message", async () => {
  const r = await api("/auth/signup", { name: "Karim", phone: "01066667777", tier: "solo", channel: "whatsapp", flow: "code" });
  expect(r.status).toBe(200);
  await waSend("201066667777", messageOf(r.body.verifyUrl));
  const [code] = codes();
  expect(code).toBeTruthy();

  await WaUsage.setSwitch(h.pool, false);
  const ok = await api("/auth/signup/verify", { pollToken: r.body.pollToken, code });
  expect(ok.status).toBe(200);
  expect(ok.body.broker.role).toBe("owner");
  expect(await h.query("SELECT 1 FROM agencies WHERE name = 'Karim'")).toHaveLength(1);
  expect(h.WA.outbox.filter((e) => e.type === "authCode" && e.kind === "welcome")).toHaveLength(0);
});

test("old apps: no WhatsApp button and 503; two devices on one IP can both poll for 15 minutes", async () => {
  const options = (q) => request(h.app.app).get(`/api/v1/auth/trial-options${q}`);
  expect((await options("?waPoll=1")).body.waAvailable).toBe(false);
  expect((await options("?waCode=1")).body.waAvailable).toBe(true);
  await api("/auth/whatsapp-login/start", { phone: h.BROKERS.broker.phone }).expect(503);
  await api("/auth/signup", { name: "N", phone: "01055556666", channel: "whatsapp" }).expect(503);
  const tokens = [(await start(h.BROKERS.broker.phone)).pollToken, (await start(h.BROKERS.colleague.phone)).pollToken];
  for (let i = 0; i < 180; i++) for (const pollToken of tokens) expect((await api("/auth/whatsapp-login/status", { pollToken })).status).toBe(200);
});

test("cap: at 899 only one of 20 parallel code reservations passes, other messages stop at 950, sign-in closes at 900", async () => {
  const month = WaUsage.monthOf();
  await h.query("INSERT INTO wa_usage (month, total, auth) VALUES ($1, 899, 0) ON CONFLICT (month) DO UPDATE SET total = 899, auth = 0", [month]);
  const got = await Promise.all(Array.from({ length: 20 }, () => WaUsage.reserve(h.pool, { auth: true })));
  expect(got.filter(Boolean)).toHaveLength(1);
  await api("/auth/whatsapp-login/start", { phone: h.BROKERS.broker.phone, flow: "code" }).expect(503);
  expect((await request(h.app.app).get("/api/v1/auth/trial-options?waCode=1")).body.waAvailable).toBe(false);
  await h.query("UPDATE wa_usage SET total = 949 WHERE month = $1", [month]);
  expect(await WaUsage.reserve(h.pool)).toBe(true);
  expect(await WaUsage.reserve(h.pool)).toBe(false);

  // Per-type counters and allowOverCap override past 900/950.
  await WaUsage.setSwitch(h.pool, true, "owner-1", { allowOverCap: true });
  expect(await WaUsage.authAvailable(h.pool)).toBe(true);
  expect(await WaUsage.reserve(h.pool, { kind: "login_code" })).toBe(true);
  expect(await WaUsage.reserve(h.pool, { kind: "signup_code" })).toBe(true);
  expect(await WaUsage.reserve(h.pool, { kind: "welcome" })).toBe(true);
  const u = await WaUsage.usage(h.pool);
  expect(u.loginCodes).toBe(1);
  expect(u.signupCodes).toBe(1);
  expect(u.welcomeMsgs).toBe(1);
  expect(u.total).toBe(953);
});

test("owner dashboard: the switch is off by default and works at once; an agency owner is refused", async () => {
  await h.query("DELETE FROM app_settings WHERE key = 'whatsapp_auth'");
  process.env.OWNER_BROKER_IDS = h.BROKERS.admin.id;
  resetConfig();
  const button = async () => (await request(h.app.app).get("/app/login?lang=en")).text.includes("data-wa-login-btn");
  expect(await button()).toBe(false);

  const { agent } = await signIn(h, "admin");
  const page = (await agent.get("/app/owner?lang=en&tab=more&section=settings")).text;
  expect(page).toContain('id="whatsapp-auth"');
  const csrf = csrfOf(page) || preOf(page);
  const set = (enabled, overCap = false) => agent.post("/app/owner/signup/whatsapp").type("form").send({ _csrf: csrf, ...(enabled ? { enabled: "1" } : {}), ...(overCap ? { allow_over_cap: "1" } : {}) });
  expect((await set(true, true)).status).toBe(200);
  expect(await button()).toBe(true);
  const [row] = await h.query("SELECT value FROM app_settings WHERE key = 'whatsapp_auth'");
  expect(row.value).toMatchObject({ enabled: true, allowOverCap: true, by: h.BROKERS.admin.id });
  await set(false, false);
  expect(await button()).toBe(false);
  expect(await WaUsage.allowOverCap(h.pool)).toBe(false);

  // Store pricing form on Plans tab: Solo Monthly formula + optional manual override.
  const plansPage = (await agent.get("/app/owner?lang=en&tab=more&section=plans")).text;
  expect(plansPage).toContain('id="store-pricing"');
  expect(plansPage).toContain('data-store-period="1"');
  expect(plansPage).not.toContain('data-store-period="6"');
  expect(plansPage).not.toContain('data-store-period="12"');
  const plansCsrf = csrfOf(plansPage) || preOf(plansPage);
  const spRes = await agent.post("/app/owner/store-pricing").type("form").send({
    _csrf: plansCsrf, commission_pct: "15", tax_pct: "14", extra_pct: "0", round_to: "5", override_1: "299"
  });
  expect(spRes.status).toBe(200);
  const sp = await require("../../services/storePricing").soloStorePrices(h.pool);
  expect(sp.store[1]).toBe(299);
  expect(sp.isOverride[1]).toBe(true);
  expect(sp.store[12]).toBeUndefined();

  await h.seedBroker("owner");
  const other = await signIn(h, "owner");
  const otherCsrf = csrfOf((await other.agent.get("/app/settings")).text);
  expect((await other.agent.post("/app/owner/signup/whatsapp").type("form").send({ _csrf: otherCsrf, enabled: "1" })).status).toBe(404);
  expect(await WaUsage.switchOn(h.pool)).toBe(false);
});
