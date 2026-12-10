// tests/router/error-reports.test.js — Errors land in error_events and alert the owner on Telegram (once per
// fingerprint per window); brokers report bugs with *bug …* in the bot or the website's "Report a problem" page.
"use strict";

jest.mock("../../lib/whatsapp", () => require("../harness/fake-whatsapp"));
jest.mock("../../lib/ai", () => require("../harness/fake-ai"));
jest.mock("../../lib/supabase", () => require("../harness/fake-supabase"));

process.env.TELEGRAM_BOT_TOKEN = "123:test";
process.env.ALERT_TELEGRAM_CHAT_ID = "999";

const { resetConfig } = require("../../config");
resetConfig();
const { createHarness, closeHarness, textOf } = require("../harness/app");
const { signIn } = require("../harness/web");
const S = require("../../lib/search");
const Notifications = require("../../lib/notifications");
const ErrorReports = require("../../lib/errorReports");
const { createScheduler } = require("../../lib/scheduler");

jest.setTimeout(90000);

const realFetch = global.fetch;
let alerts;
let h;
beforeEach(async () => {
  alerts = [];
  global.fetch = jest.fn(async (url, opts) => {
    if (String(url).startsWith("https://api.telegram.org/")) {
      alerts.push({ url: String(url), ...JSON.parse(opts.body) });
      return { ok: true, json: async () => ({ ok: true }) };
    }
    return realFetch(url, opts);
  });
  h = await createHarness();
});
afterEach(() => {
  jest.restoreAllMocks();
  global.fetch = realFetch;
});
afterAll(async () => {
  delete process.env.TELEGRAM_BOT_TOKEN;
  delete process.env.ALERT_TELEGRAM_CHAT_ID;
  resetConfig();
  await closeHarness();
});

const flush = () => new Promise((r) => setTimeout(r, 30));
const events = (kind) => h.query("SELECT * FROM error_events WHERE kind = $1 ORDER BY id", [kind]);

test("the website: Report a problem, browser script errors, and a crashing page that shows the reference", async () => {
  const { agent, csrf } = await signIn(h, "admin");
  const home = await agent.get("/app/");
  expect(home.text).toContain('href="/app/report"');

  const form = await agent.get("/app/report?from=/app/leads");
  expect(form.status).toBe(200);
  const sent = await agent.post("/app/report").type("form").send({ _csrf: csrf, text: "Search page is blank", from: "/app/leads" });
  expect(sent.status).toBe(200);
  const [rep] = await events("report");
  expect(rep).toMatchObject({ source: "web", path: "/app/leads", broker_id: h.BROKERS.admin.id });
  expect(sent.text).toContain(`#R${rep.id}`);

  const ce = await agent
    .post("/app/client-error")
    .set("X-CSRF-Token", csrf)
    .send({ message: "x is not defined", file: "https://example.test/app/static/app.js?v=abc", line: 12, page: "/app/units?q=1" });
  expect(ce.status).toBe(204);
  const [client] = await events("error");
  expect(client).toMatchObject({ source: "client", path: "/app/units" });
  expect(client.metadata.frame).toBe("/app/static/app.js:12");

  jest.spyOn(Notifications, "listInbox").mockRejectedValue(new Error("boom"));
  const crash = await agent.get("/app/notifications");
  expect(crash.status).toBe(500);
  const web = (await events("error")).find((e) => e.source === "web");
  expect(web.path).toBe("GET /app/notifications");
  expect(crash.text).toContain(`#E${web.id}`);
  expect(crash.text).toContain("/app/report?from=");
});

test("a failing background job is captured through the scheduler's onError", async () => {
  const seen = [];
  const scheduler = createScheduler({
    pool: h.pool,
    jobs: [{ name: "boom", everyMs: 1000, run: async () => { throw new Error("job exploded"); } }],
    log: { error: () => {} },
    onError: (err, job) => ErrorReports.capture(err, { pool: h.pool, source: "job", metadata: { job: job.name } }).then((id) => seen.push(id))
  });
  await scheduler.tick();
  expect(seen).toHaveLength(1);
  const [row] = await events("error");
  expect(row).toMatchObject({ source: "job", message: "Error: job exploded" });
  expect(row.metadata.job).toBe("boom");
});

test("helpers: phones are masked, fingerprints ignore numbers and ids, alerts are off without a chat id", async () => {
  expect(ErrorReports.maskPhones("call +20 101 234 5678 or ٠١٠١٢٣٤٥٦٧٨, price 8500000")).toBe("call •••678 or •••٦٧٨, price 8500000");
  const a = ErrorReports.fingerprint("turn", "Error", "listing 10000000-0000-0000-0000-000000000001 has 3 photos", "lib/x.js:1");
  const b = ErrorReports.fingerprint("turn", "Error", "listing 20000000-0000-0000-0000-000000000009 has 7 photos", "lib/x.js:1");
  expect(a).toBe(b);
  expect(await ErrorReports.alertOwner("hi", { config: { alerts: { telegramToken: "t", telegramChatId: "" } } })).toBe(false);
});
