// tests/web/onboarding.test.js — A new broker's first week: the first steps list (per role, ticked from
// their data, closed or finished once, back from Settings), the "?" tip of each main
// screen, the bot's one-time hints, the day 1/3/7 nudges (first missing step), "talk to a person" and the owner's stuck list.
"use strict";

jest.mock("../../lib/whatsapp", () => require("../harness/fake-whatsapp"));
jest.mock("../../lib/telegram", () => require("../harness/fake-telegram"));
jest.mock("../../lib/ai", () => require("../harness/fake-ai"));
jest.mock("../../lib/supabase", () => require("../harness/fake-supabase"));

const { createHarness, closeHarness } = require("../harness/app");
const { signIn } = require("../harness/web");
const Onboarding = require("../../services/onboarding");
const Leads = require("../../services/leads");
const O = require("../../domain/onboarding");
const Checklist = require("../../domain/checklist");

jest.setTimeout(60000);

let h;
beforeEach(async () => {
  h = await createHarness();
});
afterAll(closeHarness);

const row = async (who) => (await h.query("SELECT * FROM brokers WHERE id = $1", [h.BROKERS[who].id]))[0];
const DAY = 86400000;

test("rules: each kind of account has its own list; a step whose first step is missing opens that one", () => {
  const kind = (role, mode) => Checklist.kindOf({ role, workspace: { mode } });
  expect([kind("owner", "solo"), kind("owner", "team"), kind("manager", "agency"), kind("team_lead", "agency"), kind("broker", "team"), kind("data_entry", "team")])
    .toEqual(["solo", "owner", "manager", "manager", "broker", "data_entry"]);
  const solo = Checklist.build({ kind: "solo", done: {}, telegram: true }, "en");
  expect(solo.steps.map((s) => [s.id, s.target])).toEqual([["unit", "unit_new"], ["lead", "lead_new"], ["share", "unit_new"], ["showing", "lead_new"], ["logo", "agency_logo"], ["notifications", "notifications_setup"], ["telegram", "telegram"]]);
  expect(solo).toMatchObject({ done: 0, total: 4, next: "unit", finished: false });
  const finished = Checklist.build({ kind: "solo", done: { unit: true, lead: true, share: true, showing: true, logo: true, notifications: true }, telegram: true });
  expect(finished).toMatchObject({ done: 4, finished: true, next: "telegram" });
  const teamOwner = Checklist.build({ kind: "owner", mode: "team", done: {} }, "en");
  expect(teamOwner.steps.map((s) => s.id)).toEqual(["invite", "team_style", "plan_permissions", "unit", "lead", "assign", "logo", "profile_photo", "notifications", "lead_routing", "vip_owners", "ai_credits"]);
  const agencyOwner = Checklist.build({ kind: "owner", mode: "agency", done: {} }, "en");
  expect(agencyOwner.steps.map((s) => s.id)).toEqual(["invite", "permissions", "plan_permissions", "unit", "lead", "assign", "logo", "profile_photo", "notifications", "lead_routing", "vip_owners", "ai_credits"]);
  for (const s of Object.values(Checklist.STEPS)) expect(Checklist.HREFS[s.target]).toBeTruthy();
});

test("rules: the first missing step is nudged; day 7 with everything done sends a tip", () => {
  const list = (done) => Checklist.build({ kind: "solo", done }, "en");
  expect(O.nudge(1, list({}), "en")).toMatchObject({ title: "👣 Your next step: Add your first unit", url: "/app/units/new" });
  expect(O.nudge(3, list({ unit: true }), "en").url).toBe("/app/leads/new");
  const all = list({ unit: true, lead: true, share: true, showing: true, logo: true, notifications: true });
  expect(O.nudge(3, all)).toBeNull();
  expect(O.nudge(7, all).url).toBe("/app/ask");
  expect(O.nudge(7, all, "ar", { canAsk: false })).toBeNull();
  expect(O.tip("add", "ar")).toHaveLength(4);
  expect(O.tip("nope")).toBeNull();
});

test("first steps on Home: the role's own steps, hidden for good, and back from Settings", async () => {
  const { agent, csrf } = await signIn(h, "admin");
  expect((await agent.get("/app/?lang=en")).text).toContain('data-step="team"');
  const broker = await (await signIn(h, "broker")).agent.get("/app/?lang=en");
  expect(broker.text).toContain('data-step="lead_open"');
  expect(broker.text).not.toContain('data-step="team"');
  await h.query("UPDATE brokers SET role = 'data_entry' WHERE id = $1", [h.BROKERS.broker.id]);
  expect((await (await signIn(h, "broker")).agent.get("/app/units?lang=en")).text).toContain('data-step="details"');
  expect((await agent.post("/app/onboarding/welcome").type("form").send({ _csrf: csrf })).status).toBe(303);
  expect((await agent.get("/app/")).text).not.toContain("data-first-steps");
  expect((await agent.get("/app/settings")).text).toContain('href="/app/onboarding/steps"');
  expect((await agent.get("/app/onboarding/steps")).status).toBe(303);
  expect((await agent.get("/app/")).text).toContain("data-first-steps");
});

test("steps tick from the person's work or by opening the page; finishing says so once, then closes", async () => {
  const who = { ...(await row("broker")), workspace: { mode: "agency" } };
  const steps = async () => Object.fromEntries((await Onboarding.checklistFor(h.pool, who)).steps.map((s) => [s.id, s.done]));
  await h.query("DELETE FROM lead_events WHERE broker_id = $1", [who.id]);
  await h.query("DELETE FROM share_links WHERE broker_id = $1", [who.id]);
  expect(await steps()).toMatchObject({ lead_open: false, call: false, search: false, share: false });
  const { agent } = await signIn(h, "broker");
  expect((await agent.get("/app/onboarding/step/lead_open")).headers.location).toBe("/app/leads");
  expect((await agent.get("/app/onboarding/step/call")).status).toBe(404);
  expect(await steps()).toMatchObject({ lead_open: true, call: false });

  const { lead } = await Leads.captureLead(h.pool, who, { name: "منى السيد", phones: "01000000901", kind: "buyer", lawfulBasis: "consent" });
  await h.query("INSERT INTO lead_events (agency_id, lead_id, broker_id, kind) VALUES ($1, $2, $3, 'contacted')", [who.agency_id, lead.id, who.id]);
  expect((await agent.get("/app/search").query({ q: "شقة 3 غرف في التجمع" })).status).toBe(200);
  expect(await steps()).toMatchObject({ call: true, search: true, share: false });
  const [unit] = await h.query("SELECT id FROM listings WHERE agency_id = $1 LIMIT 1", [who.agency_id]);
  const listing = unit || (await h.query("INSERT INTO listings (agency_id, broker_id, code) VALUES ($1, $2, 'ZZ901') RETURNING id", [who.agency_id, who.id]))[0];
  await h.query("INSERT INTO share_links (token_hash, agency_id, listing_id, broker_id, channel) VALUES ('t901', $1, $2, $3, 'web')", [who.agency_id, listing.id, who.id]);
  expect(await Onboarding.checklistFor(h.pool, who)).toMatchObject({ open: false, finished: true, done: 4 });
  expect(await Onboarding.checklistFor(h.pool, who)).toEqual({ open: false });
});

test("each main screen has its '?' tip, and the footer offers a person when support is set", async () => {
  const { agent } = await signIn(h, "broker");
  const search = await agent.get("/app/search?lang=en");
  expect(search.text).toContain('data-tip="search"');
  expect(search.text).not.toContain("data-support");
  process.env.SUPPORT_TELEGRAM = "@wehdat_support";
  require("../../config").resetConfig();
  try {
    const page = await agent.get("/app/leads?lang=en");
    expect(page.text).toContain('data-tip="leads"');
    expect(page.text).toContain('href="https://t.me/wehdat_support"');
    expect(page.text).not.toMatch(/wa\.me|api\.whatsapp/);
  } finally {
    delete process.env.SUPPORT_TELEGRAM;
    require("../../config").resetConfig();
  }
});

test("bot hints come once per kind", async () => {
  const broker = await row("broker");
  expect(await Onboarding.firstHint(h.pool, broker, "unit")).toContain("أول وحدة اتحفظت");
  expect(await Onboarding.firstHint(h.pool, await row("broker"), "unit")).toBeNull();
  expect(await Onboarding.firstHint(h.pool, broker, "lead")).toContain("أول ليد");
  expect(await Onboarding.firstHint(h.pool, broker, "nope")).toBeNull();
});

test("nudges: day 1, 3, 7 once each, about the first missing step; stuck list for the owner", async () => {
  const t0 = new Date("2026-11-10T09:00:00Z");
  await h.query("UPDATE brokers SET created_at = $2 WHERE id = $1", [h.BROKERS.broker.id, new Date(t0.getTime() - DAY).toISOString()]);
  const r1 = await Onboarding.nudgeDue(h.pool, { now: t0 });
  expect(r1.counts.nudges).toBeGreaterThanOrEqual(1);
  const notes = await h.query("SELECT title, kind, dedupe_key FROM notifications WHERE broker_id = $1 AND kind = 'onboarding'", [h.BROKERS.broker.id]);
  expect(notes).toHaveLength(1);
  expect(notes[0].dedupe_key).toBe("onboarding:d1");
  // Not twice.
  await Onboarding.nudgeDue(h.pool, { now: new Date(t0.getTime() + 3600000) });
  expect(await h.query("SELECT 1 FROM notifications WHERE broker_id = $1 AND kind = 'onboarding'", [h.BROKERS.broker.id])).toHaveLength(1);
  // Two days on, day 3 is due.
  await h.query("UPDATE brokers SET created_at = $2 WHERE id = $1", [h.BROKERS.broker.id, new Date(t0.getTime() - 3 * DAY).toISOString()]);
  await Onboarding.nudgeDue(h.pool, { now: t0 });
  expect((await h.query("SELECT dedupe_key FROM notifications WHERE broker_id = $1 AND kind = 'onboarding' ORDER BY dedupe_key", [h.BROKERS.broker.id])).map((n) => n.dedupe_key)).toEqual(["onboarding:d1", "onboarding:d3"]);

  const stuck = await Onboarding.stuckList(h.pool, { now: t0 });
  const mine = stuck.find((s) => s.id === h.BROKERS.broker.id);
  expect(mine.reasons).toEqual(expect.arrayContaining(["nothing_added", "no_telegram"]));

  process.env.OWNER_BROKER_IDS = h.BROKERS.admin.id;
  require("../../config").resetConfig();
  try {
    const { agent } = await signIn(h, "admin");
    const owner = await agent.get("/app/owner?tab=more&section=stuck");
    expect(owner.status).toBe(200);
    expect(owner.text).toContain('id="stuck"');
  } finally {
    delete process.env.OWNER_BROKER_IDS;
    require("../../config").resetConfig();
  }
});
