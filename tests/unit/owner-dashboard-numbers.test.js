// tests/unit/owner-dashboard-numbers.test.js — The owner dashboard's numbers on seeded data: each figure, with a test agency that
// must never count; how the monthly value moved; sign-up months that stay; the nightly and weekly jobs. A fixed clock (Cairo).
"use strict";

jest.mock("../../lib/whatsapp", () => require("../harness/fake-whatsapp"));
jest.mock("../../lib/ai", () => require("../harness/fake-ai"));
jest.mock("../../lib/supabase", () => require("../harness/fake-supabase"));

const { createHarness, closeHarness } = require("../harness/app");
const { resetConfig } = require("../../config");
const Today = require("../../services/ownerToday");
const Insight = require("../../services/ownerInsight");
const Money = require("../../services/ownerMoney");
const Growth = require("../../services/ownerGrowth");
const Quality = require("../../services/ownerQuality");
const Needs = require("../../services/ownerNeeds");
const Overview = require("../../services/ownerOverview");
const Dash = require("../../services/dashboards");
const OwnerAlerts = require("../../lib/ownerAlerts");
const { uptimeJob, uptime } = require("../../lib/uptime");
const { usdToEgp } = require("../../services/adminBoard");
const Migration = require("../../db/migrations/228_owner_dashboard");

jest.setTimeout(120000);

const DAY = 24 * 3600 * 1000;
const NOW = new Date("2026-11-18T10:00:00Z"); // Wednesday noon in Cairo
const ago = (days) => new Date(NOW.getTime() - days * DAY).toISOString();

let h;
let phone;
beforeEach(async () => {
  h = await createHarness();
  await h.seedBroker("admin");
  process.env.OWNER_BROKER_IDS = h.BROKERS.admin.id;
  resetConfig();
  OwnerAlerts.invalidate();
  phone = 1000000;
  // The seeded agencies are test agencies here: everything done to them must stay out of the numbers.
  await h.query("UPDATE agencies SET is_test = true, created_at = $1", [ago(300)]);
});
afterAll(async () => {
  delete process.env.OWNER_BROKER_IDS;
  resetConfig();
  await closeHarness();
});

async function agency(name, { plan = "solo", paidUntil = null, trialEnds = null, signedUp = 200, isTest = false, source = null, brokers = 1 } = {}) {
  const [a] = await h.query("INSERT INTO agencies (name, plan, pilot, approval, paid_until, trial_ends_at, signed_up_at, created_at, is_test, signup_source) VALUES ($1, $2, false, 'approved', $3, $4, $5, $5, $6, $7) RETURNING id", [name, plan, paidUntil, trialEnds, ago(signedUp), isTest, source]);
  const people = [];
  for (let i = 0; i < brokers; i++) people.push((await h.query("INSERT INTO brokers (agency_id, phone_number, name, role, is_active) VALUES ($1, $2, $3, $4, true) RETURNING id", [a.id, `+2010${phone++}0`.slice(0, 13), `${name} ${i}`, i ? "agent" : "owner"]))[0].id);
  return { id: a.id, people };
}
const pay = (a, { kind = "plan", plan = "solo", months = 1, egp = 199, at = 1, status = "confirmed" } = {}) =>
  h.query("INSERT INTO payments (agency_id, kind, plan, months, amount_egp, reference, status, confirmed_at, created_at) VALUES ($1, $2, $3, $4, $5, md5(random()::text), $6, $7, $8)", [a.id, kind, plan, months, egp, status, status === "confirmed" ? ago(at) : null, ago(at)]);
const use = (a, days, { person = 0, event = "active", n = 1 } = {}) =>
  h.query("INSERT INTO usage_events (agency_id, broker_id, channel, event, created_at) SELECT $1, $2, 'web', $3, $4 FROM generate_series(1, $5::int)", [a.id, a.people[person], event, ago(days), n]);
const fail = (a, days, fp = "f1", person = 0) => h.query("INSERT INTO error_events (kind, source, fingerprint, message, agency_id, broker_id, created_at) VALUES ('error', 'web', $1, 'boom', $2, $3, $4)", [fp, a.id, a.people[person], ago(days)]);
const month = (a, m, plan, egp) => h.query("INSERT INTO agency_months (month, agency_id, plan, monthly_egp) VALUES ($1, $2, $3, $4)", [`${m}-01`, a.id, plan, egp]);
const byId = (list) => Object.fromEntries(list.map((x) => [x.id, x]));
const later = (days) => ago(-days);

test("each of the eight numbers counts real agencies only", async () => {
  const solo = await agency("Solo Co", { paidUntil: later(20) });
  const team = await agency("Team Co", { plan: "team", paidUntil: later(3), brokers: 2 });
  const trial = await agency("Trial Co", { plan: "trial", trialEnds: later(10), signedUp: 4 });
  const ended = await agency("Ended Co", { plan: "trial", trialEnds: ago(12), signedUp: 26 });
  const fake = await agency("Fake Co", { plan: "office", paidUntil: later(20), isTest: true, brokers: 2 });
  await pay(solo, { at: 10 });
  await pay(team, { plan: "team", egp: 599, at: 2 });
  await pay(team, { kind: "extra_seats", plan: null, egp: 180, at: 2 }); // money in, not monthly value
  await pay(team, { plan: "team", egp: 599, at: 1, status: "pending" });
  await pay(team, { plan: "team", egp: 599, at: 1, status: "cancelled" });
  await pay(solo, { at: 40 }); // October
  await pay(fake, { plan: "office", egp: 1790, at: 1 });
  await month(solo, "2026-10", "solo", 199);
  await month(fake, "2026-10", "office", 1790);
  await use(solo, 1);
  await use(solo, 9);
  await use(team, 0);
  await use(team, 2, { person: 1 });
  await use(trial, 25);
  await use(fake, 0);
  await use(fake, 0, { person: 1 });
  // The platform owner's own use never counts.
  await h.query("INSERT INTO usage_events (agency_id, broker_id, channel, event, created_at) VALUES ($1, $2, 'web', 'active', $3)", [solo.id, h.BROKERS.admin.id, ago(0)]);
  await fail(team, 1);
  await fail(team, 2);
  await fail(team, 1, "quiet one", 1);
  await h.query("INSERT INTO error_states (fingerprint, state) VALUES ('quiet one', 'ignored')");
  await fail(solo, 9);
  await fail(fake, 1);
  await h.query("INSERT INTO app_settings (key, value) VALUES ('owner_targets', '{\"paying\": 2, \"active_people\": 10, \"at_risk\": 1}') ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value");

  const { kpis } = await Today.snapshot(h.pool, { now: NOW });
  expect(kpis.map((k) => k.id)).toEqual(["monthly_revenue", "paying", "trial_paid", "active_agencies", "active_people", "at_risk", "people_errors", "uptime"]);
  const k = byId(kpis);
  expect(k.monthly_revenue).toMatchObject({ value: 199 + 599, prev: 199, unit: "egp", tone: "good", extra: { collected: 199 + 599 + 180 }, open: { screen: "money" } });
  expect(k.paying).toMatchObject({ value: 2, prev: 1, target: 2, tone: "good", extra: { new: 1, lost: 0 }, open: { screen: "agencies", filter: "paying" } });
  // Ended Co's trial ended unpaid; under 10 trials it is a count.
  expect(k.trial_paid).toMatchObject({ value: 0, unit: "count", tone: "neutral", extra: { trials: 1, paid: 0 } });
  expect(k.active_agencies).toMatchObject({ value: 2, prev: 1, extra: { total: 4 } });
  expect(k.active_people).toMatchObject({ value: 3, prev: 1, target: 10, tone: "bad", extra: { day: 1, month: 4 } });
  // Team Co ends in 3 days with a payment waiting (not at risk); Trial Co is quiet; Ended Co is out of its trial.
  expect(k.at_risk).toMatchObject({ value: 2, target: 1, tone: "bad", extra: { watch: 0 } });
  expect(k.people_errors).toMatchObject({ value: 1, prev: 1, tone: "neutral", extra: { active: 3 } });
  expect(k.uptime).toMatchObject({ value: null, prev: null, extra: { downMinutes: null } });
});

test("trial to paid counts each trial once, and becomes a percent from 10 trials", () => {
  const t = (end, paid) => ({ trial_ends_at: ago(end), first_paid_at: paid === null ? null : ago(paid) });
  const from = NOW.getTime() - 30 * DAY;
  // Ended unpaid; ended long ago and paid now; paid last month before the trial ended this month (counted then); still running.
  expect(Today.trialResult([t(5, null), t(50, 3), t(25, 35), t(-4, null), t(-2, 1)], from, NOW.getTime())).toEqual({ trials: 3, paid: 2 });
  expect(Today.toneOf({ value: 80, prev: null, target: 100 })).toBe("warn");
  expect(Today.toneOf({ value: 79, prev: null, target: 100 })).toBe("bad");
  expect(Today.toneOf({ value: 1, prev: 3, target: null, less: true })).toBe("good");
  expect(Today.toneOf({ value: 1, prev: 0, target: null, less: true })).toBe("bad");
});

test("health and its reasons", () => {
  const base = { approval: "approved", is_test: false, signed_up_at: ago(100), effective: { source: "paid", until: new Date(later(20)) } };
  const fresh = { lastSeen: ago(0), week: 12, prevWeek: 12, errors: 0 };
  const judge = (a, u) => Insight.judge({ ...base, ...a }, { ...fresh, ...u }, NOW);
  expect(judge()).toEqual({ health: "good", reasons: [] });
  expect(judge({}, { lastSeen: ago(8) })).toEqual({ health: "risk", reasons: [{ id: "quiet", days: 8 }] });
  expect(judge({ signed_up_at: ago(10) }, { lastSeen: null }).health).toBe("good"); // a paid agency under 14 days
  expect(judge({ effective: { source: "paid", until: new Date(later(7)) } }).reasons).toEqual([{ id: "plan_ending", days: 7 }]);
  expect(judge({ effective: { source: "paid", until: new Date(later(7)) }, pending_plan_at: ago(1) }).health).toBe("good");
  expect(judge({ signed_up_at: ago(12), effective: { source: "trial", until: new Date(later(2)) } }).reasons).toEqual([{ id: "trial_ending", days: 2 }]);
  expect(judge({ signed_up_at: ago(4), effective: { source: "trial", until: new Date(later(10)) } }, { lastSeen: null }).reasons).toEqual([{ id: "quiet", days: null }]);
  expect(judge({ effective: { source: "readonly", until: null, kind: "paid", end: new Date(ago(14)) } }).reasons).toEqual([{ id: "lapsed", days: 14, was: "paid" }]);
  expect(judge({ effective: { source: "readonly", until: null, kind: "paid", end: new Date(ago(15)) } }).health).toBe("none");
  expect(judge({}, { week: 5, prevWeek: 10, errors: 5 })).toEqual({ health: "watch", reasons: [{ id: "usage_drop", week: 5, prevWeek: 10 }, { id: "errors", n: 5 }] });
  expect(judge({}, { week: 0, prevWeek: 9 }).health).toBe("good");
  expect(judge({ signed_up_at: ago(2), effective: { source: "trial", until: new Date(later(12)) } }).health).toBe("new");
  expect(judge({ is_test: true }, { lastSeen: null }).health).toBe("none");
  expect(judge({ suspended_at: ago(1) }, { lastSeen: null }).health).toBe("none");
});

test("money: what moved since last month, and only confirmed plan money makes the monthly value", async () => {
  const kept = await agency("Same", { paidUntil: later(20) });
  const up = await agency("Up", { plan: "team", paidUntil: later(20) });
  const down = await agency("Down", { paidUntil: later(20) });
  const gone = await agency("Gone", { paidUntil: ago(9) });
  const fresh = await agency("Fresh", { plan: "office", paidUntil: later(150) });
  const fake = await agency("Fake", { plan: "office", paidUntil: later(20), isTest: true });
  await pay(kept, { at: 5 });
  await pay(up, { at: 45 });
  await pay(up, { kind: "upgrade", plan: "team", egp: 210, at: 3 }); // a pro-rated upgrade: 599 a month, not 210
  await h.query("UPDATE payments SET detail = '{\"fromPerMonth\": 199, \"toPerMonth\": 599}' WHERE agency_id = $1 AND kind = 'upgrade'", [up.id]); // services/billing.js quoteUpgrade keeps the basis
  await pay(down, { at: 4 });
  await pay(gone, { at: 40 });
  await pay(fresh, { plan: "office", months: 6, egp: 9666, at: 2 });
  await pay(fresh, { kind: "credit_bundle", plan: null, egp: 99, at: 1 });
  await pay(kept, { plan: "solo", at: 1, status: "pending" });
  await pay(fake, { plan: "office", egp: 1790, at: 1 });
  for (const [a, plan, egp] of [[kept, "solo", 199], [up, "solo", 199], [down, "team", 599], [gone, "solo", 199], [fake, "office", 1790]]) await month(a, "2026-10", plan, egp);
  await h.query("INSERT INTO operation_logs (agency_id, operation_type, status, model_used, estimated_cost_usd, created_at) VALUES ($1, 'x', 'success', 'm', 2, $3), ($2, 'x', 'success', 'm', 50, $3), ($1, 'x', 'success', 'm', 1, $4)", [kept.id, fake.id, ago(3), ago(25)]);
  await h.query("INSERT INTO fixed_costs (month, label, amount_egp) VALUES ('2026-11-01', 'server', 500), ('2026-10-01', 'server', 900)");

  const m = await Money.load(h.pool, { now: NOW });
  const office = Math.round(9666 / 6);
  expect(m.month).toBe("2026-11");
  expect(m.collected).toBe(199 + 210 + 199 + 9666 + 99);
  expect(m.monthly).toBe(199 + 599 + 199 + office);
  const move = (egp, a, name) => ({ egp, items: [{ id: a.id, name, egp }] });
  expect(m.movement).toEqual({ start: 199 + 199 + 599 + 199, new: move(office, fresh, "Fresh"), upgraded: move(400, up, "Up"), downgraded: move(400, down, "Down"), lost: move(199, gone, "Gone"), end: m.monthly });
  expect(m.movement.start + office + 400 - 400 - 199).toBe(m.movement.end);
  expect(m.aiEgp).toBe(2 * usdToEgp());
  expect(m.fixedEgp).toBe(500);
  expect(m.profit).toBe(m.collected - m.aiEgp - 500);
  expect(m.costs).toEqual([{ id: kept.id, name: "Same", aiEgp: 3 * usdToEgp(), paidEgp: 199, netEgp: 199 - 3 * usdToEgp(), monthlyEgp: 199 }]);
  expect(m.pending.map((p) => [p.agencyName, p.amountEgp, typeof p.id])).toEqual([["Same", 199, "string"]]);
  expect(m.trend).toHaveLength(12);
  expect(m.trend.at(-2)).toEqual({ month: "2026-10", collected: 199 + 199, monthly: 1196 });
  expect(m.trend.at(-1)).toEqual({ month: "2026-11", collected: m.collected, monthly: m.monthly });
  expect(m.byPlan.find((p) => p.id === "solo")).toEqual({ id: "solo", name: { ar: "فريلانسر", en: "Freelancer" }, count: 2, egp: 398 });

  const g = await Growth.load(h.pool, { now: NOW });
  expect(g.lost).toEqual([{ id: gone.id, name: "Gone", month: "2026-11", egp: 199, lastSeen: null, reason: null }]);
});

test("the monthly job keeps who pays now, in Cairo's month, and drops who stopped", async () => {
  const a = await agency("Payer", { plan: "team", paidUntil: "2026-12-20T00:00:00Z" });
  await pay(a, { plan: "team", egp: 599, at: 2 });
  await month(a, "2026-11", "solo", 1);
  const gone = await agency("Gone", { paidUntil: ago(1) });
  await month(gone, "2026-11", "solo", 199);
  await Money.monthsJob().run({ pool: h.pool, now: NOW });
  // 23:00 UTC on 30 November is already December in Cairo.
  await Money.monthsJob().run({ pool: h.pool, now: new Date("2026-11-30T23:00:00Z") });
  const rows = await h.query("SELECT to_char(month, 'YYYY-MM') AS m, agency_id AS id, plan, monthly_egp AS egp FROM agency_months ORDER BY 1");
  expect(rows).toEqual([{ m: "2026-11", id: a.id, plan: "team", egp: 599 }, { m: "2026-12", id: a.id, plan: "team", egp: 599 }]);
});

test("migration: past months come from confirmed plan payments, renewals follow on, and upgrades change the plan", async () => {
  const p = (at, plan, months, kind = "plan") => ({ kind, plan, months, confirmed_at: at });
  const got = Migration.paidMonths([p("2026-06-10T10:00:00Z", "solo", 1), p("2026-07-08T10:00:00Z", "solo", 1), p("2026-10-05T10:00:00Z", "team", 1)], NOW).map((x) => `${x.month.slice(0, 7)} ${x.plan}`);
  expect(got).toEqual(["2026-06 solo", "2026-07 solo", "2026-10 team"]);
  const a = await agency("Paid Co");
  await h.query("INSERT INTO payments (agency_id, kind, plan, months, amount_egp, reference, status, confirmed_at) VALUES ($1,'plan','solo',6,1075,'BF1','confirmed','2026-08-10T10:00:00Z'), ($1,'upgrade','team',6,900,'BF2','confirmed','2026-10-02T10:00:00Z'), ($1,'plan','solo',1,199,'BF3','cancelled','2026-02-10T10:00:00Z')", [a.id]);
  await Migration.backfill(h.pool, NOW);
  const rows = await h.query("SELECT to_char(month, 'YYYY-MM') AS m, plan, monthly_egp AS egp FROM agency_months ORDER BY 1");
  const [solo, team] = [Math.round(1075 / 6), Math.round(3235 / 6)];
  expect(rows).toEqual([{ m: "2026-08", plan: "solo", egp: solo }, { m: "2026-09", plan: "solo", egp: solo }, { m: "2026-10", plan: "team", egp: team }, { m: "2026-11", plan: "team", egp: team }]);
});

test("the agency list: filters, counts, order, and a test agency only under all and test", async () => {
  await pay(await agency("Zed Risky", { paidUntil: later(3) }), { at: 27 });
  const ok = await agency("Alpha Fine", { paidUntil: later(20), source: "google" });
  await pay(ok, { egp: 150, at: 10 }); // what it paid, not today's list price
  await use(ok, 0, { event: "did_search", n: 3 });
  const lost = await agency("Lost Co", { paidUntil: ago(60) });
  await pay(lost, { at: 90 });
  const all = await Insight.list(h.pool, { now: NOW });
  expect(all.items.map((r) => r.name)).toEqual(["Zed Risky", "Agency Alpha", "Agency Beta", "Alpha Fine", "Lost Co"]);
  expect(all.items.find((r) => r.id === ok.id)).toEqual({
    id: ok.id, name: "Alpha Fine", plan: "solo", source: "paid", until: new Date(later(20)).toISOString(), monthlyEgp: 150, brokers: 1, activeWeek: 1, units: 0, leads30: 0,
    lastSeen: ago(0), health: "good", reasons: [], canExtend: true, nextPlan: null, nextPlanFrom: null, isTest: false, suspended: false, signupSource: "google"
  });
  expect(all.counts).toEqual({ all: 5, paying: 2, trial: 0, ending: 0, risk: 1, quiet: 1, new: 0, lost: 1, lapsed: 1, test: 2, suspended: 0, people_errors: 0, active: 1 });
  expect((await Insight.list(h.pool, { filter: "lost", now: NOW })).items.map((r) => r.name)).toEqual(["Lost Co"]);
  expect((await Insight.list(h.pool, { filter: "test", now: NOW })).items.every((r) => r.isTest && r.health === "none")).toBe(true);
  expect((await Insight.list(h.pool, { q: "alpha f", now: NOW })).items.map((r) => r.name)).toEqual(["Alpha Fine"]);
});

test("the agency list asks the same number of questions for one agency and for many", async () => {
  const count = async () => {
    let n = 0;
    await Insight.list({ query: (...a) => (n++, h.pool.query(...a)) }, { now: NOW });
    return n;
  };
  const before = await count();
  for (let i = 0; i < 4; i++) await agency(`More ${i}`);
  expect(await count()).toBe(before);
  expect(before).toBeLessThan(10);
});

test("one agency in depth, a test agency too", async () => {
  const a = await agency("Deep Co", { paidUntil: later(20), brokers: 2, isTest: true });
  await use(a, 1, { event: "did_add_lead", n: 2 });
  await use(a, 8, { event: "did_add_lead" });
  await fail(a, 1);
  await pay(a, { at: 3 });
  await pay(a, { at: 60 });
  await pay(a, { at: 1, status: "pending" });
  const d = await Insight.insight(h.pool, a.id, { now: NOW });
  expect(d).toMatchObject({ name: "Deep Co", isTest: true, activeWeek: 1, paidEgp30: 199, paidEgpAll: 398, aiEgp30: 0 });
  expect(d.actions.find((x) => x.id === "add_lead")).toEqual({ id: "add_lead", week: 2, prevWeek: 1 });
  expect(d.days).toHaveLength(14);
  expect(d.days.slice(-2)).toEqual([{ day: "2026-11-17", n: 2 }, { day: "2026-11-18", n: 0 }]);
  expect(d.people.map((p) => [p.name, p.lastActive])).toEqual(expect.arrayContaining([["Deep Co 0", ago(1)], ["Deep Co 1", null]]));
  expect(d.errors).toHaveLength(1);
  expect(d.errors[0]).toMatchObject({ key: "e:f1", isTest: true, people: 1 });
  expect(d.pending).toHaveLength(1);
  expect(d.payments).toHaveLength(3);
  expect(d.contact).toMatchObject({ name: "Deep Co 0", phone: expect.stringMatching(/^20\d+$/) });
  expect(await Insight.insight(h.pool, "00000000-0000-0000-0000-000000000001", { now: NOW })).toBeNull();
});

test("staying: counted from detail and from the daily totals, and unknown until every agency is that old", async () => {
  const at = (d) => Math.round((NOW.getTime() - Date.parse(d)) / DAY);
  // July: one agency kept using the app into its third month (older days live in the daily totals), one left after the first.
  const stay = await agency("Stay", { signedUp: at("2026-07-05T10:00:00Z") });
  const left = await agency("Left", { signedUp: at("2026-07-06T10:00:00Z") });
  await agency("Fake July", { signedUp: at("2026-07-06T10:00:00Z"), isTest: true });
  const daily = (a, day) => h.query("INSERT INTO log_daily_summary (day, agency_id, source, name, n) VALUES ($1, $2, 'usage_events', 'did_search', 1)", [day, a.id]);
  await daily(stay, "2026-07-30");
  await daily(left, "2026-08-01");
  await use(stay, at("2026-09-01T10:00:00Z"));
  await h.query("INSERT INTO operation_logs (agency_id, broker_id, operation_type, status, created_at) VALUES ($1, $2, 'web_unit_create', 'success', '2026-09-28T10:00:00Z')", [stay.id, stay.people[0]]);
  // October: the month is over but its last agency is not 30 days old yet.
  const oct = await agency("Oct", { signedUp: at("2026-10-25T10:00:00Z") });
  await use(oct, 1);
  const rows = await Growth.staying(h.pool, NOW);
  expect(rows.map((r) => r.month)).toEqual(["2026-06", "2026-07", "2026-08", "2026-09", "2026-10", "2026-11"]);
  expect(rows[0]).toEqual({ month: "2026-06", size: 0, m1: null, m2: null, m3: null });
  expect(rows[1]).toEqual({ month: "2026-07", size: 2, m1: 2, m2: 1, m3: 1 });
  expect(rows[4]).toEqual({ month: "2026-10", size: 1, m1: null, m2: null, m3: null });
});

test("sources count sign-ups and who paid, without test agencies", async () => {
  const a = await agency("G1", { signedUp: 20, source: "google" });
  await agency("G2", { signedUp: 30, source: "google" });
  await agency("No answer", { signedUp: 5 });
  await agency("Old", { signedUp: 100, source: "facebook" });
  await agency("Fake", { signedUp: 5, source: "facebook", isTest: true });
  await pay(a, { at: 2 });
  expect(await Growth.sources(h.pool, NOW)).toEqual([{ id: "google", signups: 2, paid: 1 }, { id: "unknown", signups: 1, paid: 0 }]);
  expect((await Growth.funnel(h.pool, NOW)).map((s) => s.id)).toEqual(["started", "verified", "activated", "week", "paid"]);
});

test("quality: screens, versions, weeks and reports leave the test agency out", async () => {
  const a = await agency("Q", { paidUntil: later(20), brokers: 2 });
  const fake = await agency("QF", { isTest: true });
  const load = (x, person, version, days, ms) => h.query("INSERT INTO usage_events (agency_id, broker_id, channel, event, ms, meta, created_at) VALUES ($1, $2, 'app', 'screen_load', $3, $4, $5)", [x.id, x.people[person], ms, JSON.stringify({ screen: "Units", platform: "android", app_version: version }), ago(days)]);
  await load(a, 0, "1.0", 3, 900);
  await load(a, 0, "1.1", 1, 4000);
  await load(a, 1, "1.1", 2, 900);
  await load(fake, 0, "9.9", 1, 9000);
  await use(a, 0);
  await use(a, 9);
  await use(a, 9, { person: 1 });
  await use(fake, 0);
  const report = (x, days) => h.query("INSERT INTO error_events (kind, source, fingerprint, message, agency_id, broker_id, created_at) VALUES ('report', 'app', 'report', 'help', $1, $2, $3)", [x.id, x.people[0], ago(days)]);
  await report(a, 4);
  await report(fake, 9);
  const q = await Quality.load(h.pool, { now: NOW });
  expect(q.slowScreens).toEqual([{ screen: "Units", channel: "app", p50: 900, p95: 900, n: 21 }]);
  expect(q.versions).toEqual([{ platform: "android", version: "1.1", people: 2 }]);
  expect(q.peopleTrend).toHaveLength(8);
  expect(q.peopleTrend.slice(-2)).toEqual([{ week: "2026-11-07", people: 2, agencies: 1 }, { week: "2026-11-14", people: 1, agencies: 1 }]);
  expect(q.reports).toEqual({ open: 1, oldestAt: ago(4) });
  expect(q.crashUrl).toBeNull();
  expect(q.features.every((f) => f.uses === 0)).toBe(true);
});

test("the inbox and the older owner numbers leave the test agency out", async () => {
  const real = await agency("Real", { paidUntil: later(20) });
  const fake = await agency("Fake", { isTest: true, paidUntil: later(20) });
  for (const a of [real, fake]) {
    await pay(a, { at: 5 });
    await pay(a, { at: 1, status: "pending" });
    await fail(a, 0.5, `fp-${a.id}`);
    await h.query("INSERT INTO operation_logs (agency_id, broker_id, operation_type, status, created_at) VALUES ($1, $2, 'web_unit_create', 'success', $3)", [a.id, a.people[0], ago(1)]);
  }
  const { rows } = await Today.snapshot(h.pool, { now: NOW });
  const inbox = await Today.needs(h.pool, rows, { now: NOW });
  expect(inbox.find((n) => n.id === "payments")).toEqual({ id: "payments", count: 1, target: { screen: "money" }, oldestAt: expect.any(String) });
  expect(inbox.find((n) => n.id === "newErrors")).toEqual({ id: "newErrors", count: 1, target: { screen: "problems", filter: "error" } });
  expect(Object.keys(Today.NEED_TARGETS)).toEqual(Needs.ORDER);
  expect(Overview.monthlyValue(rows.map((r) => r.record)).paying).toBe(1);
  const per = { from: ago(7), to: NOW.toISOString(), prevFrom: ago(14), prevTo: ago(7) };
  expect((await Dash.ownerPeriod(h.pool, h.BROKERS.admin, per)).now).toMatchObject({ agencies: 1, brokers: 1, errors: 1 });
  const d = await Dash.ownerDashboard(h.pool, h.BROKERS.admin, { now: NOW });
  expect(d.weeks.at(-1)).toMatchObject({ agencies: 1, brokers: 1, errors: 1 });
  expect(d.agencies.map((a) => a.name)).toEqual(["Real"]);
});

test("uptime: one mark a minute, unknown for the first day, then minutes seen of minutes passed", async () => {
  const start = new Date("2026-11-16T10:00:00Z");
  const run = (at, watermark) => uptimeJob().run({ pool: h.pool, now: at, watermark });
  const first = await run(start, {});
  expect((await run(new Date(start.getTime() + 30000), first.watermark)).counts.marked).toBe(0);
  const second = await run(new Date(start.getTime() + 60000), first.watermark);
  await h.query("INSERT INTO crm_jobs (name, watermark) VALUES ('uptime', $1)", [JSON.stringify(second.watermark)]);
  expect((await h.query("SELECT sum(runs)::int AS n FROM ops_daily WHERE kind = 'uptime'"))[0].n).toBe(2);
  expect(await uptime(h.pool, { now: new Date(start.getTime() + 3600000) })).toEqual({ pct: null, downMinutes: null });
  // Two days passed (2,880 minutes), 20 of them without a mark.
  await h.query("UPDATE ops_daily SET runs = 2860 WHERE kind = 'uptime'");
  expect(await uptime(h.pool, { now: NOW })).toEqual({ pct: 99.3, downMinutes: 20 });
  expect(await uptime(h.pool, { now: NOW, offset: 30 })).toEqual({ pct: null, downMinutes: null });
});

test("the weekly summary goes out once, on Sunday from 09:00 Cairo, late after a restart, and not when switched off", async () => {
  await agency("Risky Co", { paidUntil: later(1) });
  await agency("Fake Risk", { paidUntil: later(1), isTest: true });
  const sent = () => h.query("SELECT title, body, url, dedupe_key FROM notifications WHERE dedupe_key LIKE 'system:weekly_summary:%' ORDER BY id");
  const run = (at, watermark) => Today.summaryJob().run({ pool: h.pool, now: new Date(at), watermark });
  // First run in the middle of a week: only takes note.
  const start = await run(NOW, {});
  expect(start).toEqual({ counts: { sent: 0 }, watermark: { week: "2026-11-15" } });
  // Sunday 22 November: 08:59 is too early, 09:00 is not, and the next runs do nothing.
  expect((await run("2026-11-22T06:59:00Z", start.watermark)).counts.sent).toBe(0);
  const done = await run("2026-11-22T07:00:00Z", start.watermark);
  expect(done).toEqual({ counts: { sent: 1 }, watermark: { week: "2026-11-22" } });
  expect((await run("2026-11-22T07:10:00Z", done.watermark)).counts.sent).toBe(0);
  expect((await run("2026-11-22T07:10:00Z", start.watermark)).counts.sent).toBe(0); // a repeated run after a crash
  // The server was down on Sunday the 29th: Monday sends it.
  expect((await run("2026-11-30T12:00:00Z", done.watermark)).counts.sent).toBe(1);
  const rows = await sent();
  expect(rows.map((r) => r.dedupe_key)).toEqual(["system:weekly_summary:2026-11-22", "system:weekly_summary:2026-11-29"]);
  expect(rows[0].url).toBe("/app/owner");
  expect(rows[0].body.split("\n").length).toBeGreaterThanOrEqual(9);
  expect(rows[0].body).toContain("Risky Co");
  expect(rows[0].body).not.toContain("Fake Risk");
  await OwnerAlerts.save(h.pool, { off: ["weekly_summary"] });
  expect(await run("2026-12-06T08:00:00Z", { week: "2026-11-29" })).toEqual({ counts: { sent: 0 }, watermark: { week: "2026-12-06" } });
  expect(await sent()).toHaveLength(2);
});

test("the monthly value reads the payment behind the running period: a gift is not revenue, and a queued one does not count yet", async () => {
  const a = await agency("Gift later", { paidUntil: later(60) });
  const b = await agency("Gift now", { paidUntil: later(60) });
  const off = await agency("Suspended", { paidUntil: later(60) });
  const period = (x, egp, from, to) => h.query("INSERT INTO payments (agency_id, kind, plan, months, amount_egp, gift, reference, status, confirmed_at, period_start, period_end) VALUES ($1, 'plan', 'solo', 1, $2, $3, md5(random()::text), 'confirmed', $4, $4, $5)", [x.id, egp, egp === 0, from, to]);
  await period(a, 199, ago(10), later(20));
  await period(a, 0, later(20), later(60));
  await period(b, 0, ago(5), later(30));
  await period(off, 199, ago(10), later(20));
  await h.query("UPDATE agencies SET crm_settings = crm_settings || '{\"suspended_at\": \"2026-11-01\"}'::jsonb WHERE id = $1", [off.id]);
  const by = byId(await Insight.rows(h.pool, { now: NOW }));
  expect([a, b, off].map((x) => by[x.id].monthlyEgp)).toEqual([199, 0, 0]);
  await expect(h.query("INSERT INTO payments (agency_id, kind, plan, months, amount_egp, reference) VALUES ($1, 'plan', 'solo', 1, 0, 'ZERO')", [a.id])).rejects.toThrow(); // 0 only as a gift
});
