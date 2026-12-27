// tests/web/owner-agencies.test.js — The owner's agency controls: list, one agency's page, plan change, suspend and
// resume (the same brokers come back), announcements to managers, and the owner's action log.
"use strict";

jest.mock("../../lib/whatsapp", () => require("../harness/fake-whatsapp"));
jest.mock("../../lib/ai", () => require("../harness/fake-ai"));
jest.mock("../../lib/supabase", () => require("../harness/fake-supabase"));

const { createHarness, closeHarness } = require("../harness/app");
const { signIn } = require("../harness/web");
const { resetConfig } = require("../../config");

jest.setTimeout(90000);

let h;
beforeEach(async () => {
  h = await createHarness();
  process.env.OWNER_BROKER_IDS = h.BROKERS.admin.id;
  resetConfig();
});
afterEach(() => {
  delete process.env.OWNER_BROKER_IDS;
  resetConfig();
});
afterAll(closeHarness);

test("only the owner sees and uses the agency controls", async () => {
  const b = await signIn(h, "broker");
  expect((await b.agent.get(`/app/owner/agencies/${h.AGENCY_B}`)).status).toBe(404);
  expect((await b.agent.post(`/app/owner/agencies/${h.AGENCY_B}/suspend`).type("form").send({ _csrf: b.csrf })).status).toBe(404);
  const { agent, csrf } = await signIn(h, "admin");
  expect((await agent.get("/app/owner?tab=agencies")).text).toContain(`/app/owner/agencies/${h.AGENCY_B}`);
  expect((await agent.get("/app/owner?tab=more&section=announce")).text).toContain('id="announce"');

  // Plan: Agency plan for 3 months, logged.
  const plan = await agent.post(`/app/owner/agencies/${h.AGENCY_B}/plan`).type("form").send({ _csrf: csrf, plan: "agency", months: "3" });
  expect(plan.status).toBe(200);
  const [a] = await h.query("SELECT plan, paid_until > now() + interval '80 days' AS long FROM agencies WHERE id = $1", [h.AGENCY_B]);
  expect(a).toEqual({ plan: "agency", long: true });
  expect((await agent.post(`/app/owner/agencies/${h.AGENCY_B}/plan`).type("form").send({ _csrf: csrf, plan: "gold" })).status).toBe(422);

  // Suspend: the rival broker stops; resume brings them back.
  await agent.post(`/app/owner/agencies/${h.AGENCY_B}/suspend`).type("form").send({ _csrf: csrf });
  expect((await h.query("SELECT is_active FROM brokers WHERE id = $1", [h.BROKERS.rival.id]))[0].is_active).toBe(false);
  expect((await agent.get(`/app/owner/agencies/${h.AGENCY_B}`)).text).toContain(`/app/owner/agencies/${h.AGENCY_B}/resume`);
  await agent.post(`/app/owner/agencies/${h.AGENCY_B}/resume`).type("form").send({ _csrf: csrf });
  expect((await h.query("SELECT is_active FROM brokers WHERE id = $1", [h.BROKERS.rival.id]))[0].is_active).toBe(true);

  // Announcement reaches every manager; the log lists the owner's actions.
  await h.seedBroker("manager"); // the CRM owner (admin) gets no agency alerts, so a real agency manager receives it
  const sent = await agent.post("/app/owner/announce").type("form").send({ _csrf: csrf, title: "New feature" });
  expect(sent.text).toMatch(/Sent to \d+ managers/);
  expect((await h.query("SELECT count(*)::int AS n FROM notifications WHERE title LIKE '%New feature%'"))[0].n).toBeGreaterThan(0);
  const log = await h.query("SELECT operation_type FROM operation_logs WHERE operation_type LIKE 'owner_%' ORDER BY created_at");
  expect(log.map((l) => l.operation_type)).toEqual(["owner_plan", "owner_suspend", "owner_resume", "owner_announcement"]);
});

const agencyB = async () => (await h.query("SELECT plan, paid_until, pilot FROM agencies WHERE id = $1", [h.AGENCY_B]))[0];
const setB = (sql) => h.query(`UPDATE agencies SET pilot = false, plan = 'solo', ${sql} WHERE id = $1`, [h.AGENCY_B]);
const DAY = 86400000;

test("changing a plan never drops paid time by an empty or an earlier date", async () => {
  const { agent, csrf } = await signIn(h, "admin");
  const save = (body) => agent.post(`/app/owner/agencies/${h.AGENCY_B}/plan`).type("form").send({ _csrf: csrf, plan: "team", ...body });
  await setB("paid_until = now() + interval '100 days'");
  const before = await agencyB();
  expect((await save({})).status).toBe(422);
  expect((await save({ until: "", months: "" })).status).toBe(422);
  const short = await save({ months: "1" });
  expect(short.status).toBe(422);
  expect(short.text).toContain("Shorten the time");
  expect(await agencyB()).toEqual(before);
  // The date the form opened with keeps the exact end.
  expect((await save({ until: new Date(before.paid_until).toISOString().slice(0, 10) })).status).toBe(200);
  expect(await agencyB()).toEqual({ ...before, plan: "team" });
  expect((await save({ months: "1", shorten: "1" })).status).toBe(200);
  // One calendar month from today.
  expect(Math.round((new Date((await agencyB()).paid_until) - Date.now()) / DAY)).toBeGreaterThanOrEqual(28);
  // A pilot has no end: switching it on needs no date and keeps the paid time.
  const kept = (await agencyB()).paid_until;
  expect((await save({ pilot: "1" })).status).toBe(200);
  expect(await agencyB()).toMatchObject({ pilot: true, paid_until: kept });
});

test("Extend adds months to the end (or to today when it lapsed) and records the money, or a gift that is no revenue", async () => {
  const OwnerAgencies = require("../../services/ownerAgencies");
  const Overview = require("../../services/ownerOverview");
  const { agent, csrf } = await signIn(h, "admin");
  const extend = (body) => agent.post(`/app/owner/agencies/${h.AGENCY_B}/extend`).type("form").send({ _csrf: csrf, ...body });
  const value = async () => Overview.agencyValue((await OwnerAgencies.list(h.pool)).find((a) => a.id === h.AGENCY_B));
  expect((await extend({ months: "2", amount: "398" })).status).toBe(422); // a pilot
  await setB("paid_until = now() + interval '10 days'");
  for (const bad of [{}, { months: "2" }, { amount: "300" }, { months: "0", amount: "300" }, { months: "2", amount: "0" }, { months: "2", amount: "-5" }, { months: "2", amount: "300", gift: "1" }]) expect([bad, (await extend(bad)).status]).toEqual([bad, 422]);
  expect(await h.query("SELECT 1 FROM payments WHERE agency_id = $1", [h.AGENCY_B])).toEqual([]);
  expect(await value()).toBeNull();
  const old = new Date((await agencyB()).paid_until);
  const ok = await extend({ months: "2", amount: "300" });
  expect(ok.status).toBe(303);
  expect(ok.headers.location).toContain(`/app/owner/agencies/${h.AGENCY_B}?saved=1&extended=`);
  const [end] = await h.query("SELECT $1::timestamptz + interval '2 months' AS at", [old.toISOString()]);
  expect(new Date((await agencyB()).paid_until)).toEqual(new Date(end.at));
  expect((await h.query("SELECT kind, status, months, amount_egp, gift, period_start FROM payments WHERE agency_id = $1", [h.AGENCY_B]))[0]).toEqual({ kind: "plan", status: "confirmed", months: 2, amount_egp: 300, gift: false, period_start: old });
  expect(await value()).toBe(150);
  // Lapsed: from today. A gift is recorded as 0 and is not revenue, and it does not change the length the agency renews for.
  await h.query("DELETE FROM payments WHERE agency_id = $1", [h.AGENCY_B]);
  await setB("paid_until = now() - interval '30 days'");
  expect((await extend({ months: "1", gift: "1" })).status).toBe(303);
  const days = (new Date((await agencyB()).paid_until) - Date.now()) / DAY;
  expect(days).toBeGreaterThan(27);
  expect(days).toBeLessThan(32);
  expect((await h.query("SELECT amount_egp, gift FROM payments WHERE agency_id = $1", [h.AGENCY_B]))[0]).toEqual({ amount_egp: 0, gift: true });
  expect(await value()).toBeNull();
  expect((await require("../../services/billing").agencyRow(h.pool, h.AGENCY_B)).last_months).toBeNull();
  // A closed account is not extended; only the platform owner may.
  await h.query("UPDATE brokers SET is_active = false WHERE agency_id = $1", [h.AGENCY_B]);
  expect((await extend({ months: "1", gift: "1" })).status).toBe(422);
  const b = await signIn(h, "broker");
  expect((await b.agent.post(`/app/owner/agencies/${h.AGENCY_B}/extend`).type("form").send({ _csrf: b.csrf, months: "1", gift: "1" })).status).toBe(404);
});

test("the platform owner cannot suspend their own agency", async () => {
  const { agent, csrf } = await signIn(h, "admin");
  const res = await agent.post(`/app/owner/agencies/${h.AGENCY_A}/suspend`).type("form").send({ _csrf: csrf });
  expect(res.status).toBe(422);
  expect((await h.query("SELECT is_active FROM brokers WHERE id = $1", [h.BROKERS.admin.id]))[0].is_active).toBe(true);
  expect((await agent.get("/app/owner?tab=agencies")).status).toBe(200);
});
