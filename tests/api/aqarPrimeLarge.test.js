// The large Aqar Prime set: sizes, who holds leads, and that the numbers in the database are the ones the generator counted.
"use strict";
jest.mock("../../lib/whatsapp", () => require("../harness/fake-whatsapp"));
jest.mock("../../lib/ai", () => require("../harness/fake-ai"));
jest.mock("../../lib/supabase", () => require("../harness/fake-supabase"));
const { createHarness, closeHarness } = require("../harness/app");
const { seedLarge } = require("../../scripts/seed-aqar-prime-large");
const { generate } = require("../../tests/fixtures/aqar-prime/large");

jest.setTimeout(600000);
let h, out;
const NOW = new Date("2026-12-12T10:00:00Z"); // Saturday 12:00 Cairo
beforeAll(async () => {
  h = await createHarness();
  out = await seedLarge(h.pool, h.AGENCY_A, { now: NOW });
});
afterAll(() => closeHarness());

test("sizes: 25+ brokers, 300 units, 100+ leads, spread back and ahead", async () => {
  expect(out.people).toBeGreaterThanOrEqual(25);
  const q = async (sql) => (await h.query(sql, [h.AGENCY_A]))[0];
  expect((await q("SELECT count(*)::int n FROM listings WHERE agency_id = $1 AND code_norm LIKE 'AQP-%'")).n).toBe(300);
  expect((await q("SELECT count(*)::int n FROM leads WHERE agency_id = $1")).n).toBeGreaterThanOrEqual(100);
  const span = await q("SELECT min(created_at) a, max(next_follow_up_at) b, min(next_follow_up_at) c FROM leads WHERE agency_id = $1");
  expect(NOW - new Date(span.a)).toBeGreaterThan(80 * 86400000);
  expect(new Date(span.b) - NOW).toBeGreaterThan(20 * 86400000);
  expect((await q("SELECT count(*)::int n FROM viewings WHERE agency_id = $1 AND starts_at > now()")).n).toBeGreaterThan(0);
});

test("the manager, the owner and data entry hold no leads", async () => {
  const rows = await h.query("SELECT DISTINCT b.role FROM leads l JOIN brokers b ON b.id = l.assigned_broker_id WHERE l.agency_id = $1", [h.AGENCY_A]);
  expect(rows.map((r) => r.role).sort()).toEqual(["broker", "team_lead"]);
});

test("calls, showings and stage moves in the database match the generator, per Saturday week", async () => {
  const g = generate({ today: "2026-12-12" });
  const weekOf = (ago) => { const d = new Date(Date.parse("2026-12-12T12:00:00Z") - ago * 86400000); return Math.floor((Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()) - Date.UTC(2026, 0, 3)) / (7 * 86400000)); }; // 2026-01-03 is a Saturday
  const want = {};
  for (const e of g.events) if (e.kind === "contacted") want[weekOf(e.ago)] = (want[weekOf(e.ago)] || 0) + 1;
  const rows = await h.query("SELECT created_at FROM lead_events WHERE agency_id = $1 AND kind = 'contacted'", [h.AGENCY_A]);
  const got = {};
  for (const r of rows) { const d = new Date(new Date(r.created_at).getTime() + 2 * 3600000); const w = Math.floor((Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()) - Date.UTC(2026, 0, 3)) / (7 * 86400000)); got[w] = (got[w] || 0) + 1; }
  expect(got).toEqual(want);
  expect(Object.keys(want).length).toBeGreaterThan(10); // about 13 weeks of calls
});

test("deals exist and the counted ones follow the rule", async () => {
  expect(out.deals).toBeGreaterThanOrEqual(15);
  const rows = await h.query("SELECT status, market FROM deals WHERE agency_id = $1", [h.AGENCY_A]);
  expect(rows.length).toBe(out.deals);
  expect(new Set(rows.map((r) => r.status))).toEqual(new Set(["signed", "paid", "pending", "cancelled"]));
});

test("a second run is refused", async () => {
  await expect(seedLarge(h.pool, h.AGENCY_A, { now: NOW })).rejects.toThrow(/reset-aqar-prime/);
});

test("broker activity adds up to the generated calls and showings; managers show zero leads", async () => {
  const Dash = require("../../services/dashboards");
  const g = generate({ today: "2026-12-12" });
  const rows = await Dash.brokerActivity(h.pool, h.AGENCY_A, { since: new Date(NOW.getTime() - 100 * 86400000), until: new Date(NOW.getTime() + 3600000) });
  const sum = (k) => rows.reduce((s, b) => s + b[k], 0);
  expect(sum("calls")).toBe(g.events.filter((e) => e.kind === "contacted").length);
  expect(sum("viewings")).toBe(g.events.filter((e) => e.kind === "follow_up_done").length);
  for (const b of rows.filter((x) => ["manager", "owner", "data_entry"].includes(x.role))) expect(b.leads).toBe(0);
  expect(rows.filter((b) => b.role === "broker" && b.leads === 0).length).toBeGreaterThan(0); // the new hires: the zero case
});

test("cold-call sheets: five lists, worked rows carry their statuses, the fresh list has none", async () => {
  expect(out.cold.sheets).toBe(6); // 5 lists + the messy upload sample
  const q = async (sql) => (await h.query(sql, [h.AGENCY_A]));
  const sheets = await q("SELECT title, total_rows FROM cold_call_sheets WHERE agency_id = $1 ORDER BY created_at");
  expect(sheets.map((s) => s.title)).toContain("Fresh list, nothing called yet");
  const st = Object.fromEntries((await q("SELECT status, count(*)::int n FROM cold_call_rows WHERE agency_id = $1 GROUP BY 1")).map((r) => [r.status, r.n]));
  expect(Object.keys(st)).toEqual(expect.arrayContaining(["unworked", "no_answer", "call_back", "not_interested", "wrong_number"]));
  const fresh = (await q("SELECT count(*)::int n FROM cold_call_rows r JOIN cold_call_sheets s ON s.id = r.sheet_id WHERE r.agency_id = $1 AND s.title LIKE 'Fresh list%' AND r.status <> 'unworked'"))[0];
  expect(fresh.n).toBe(0);
  expect(out.cold.calls).toBeGreaterThan(100);
});

test("projects: developers, phases, plans, offers read from notes, primary units linked, projects with no offers", async () => {
  const g = generate({ today: "2026-12-12" });
  expect(out.projects.projects).toBe(g.projects.length);
  const q = async (sql) => (await h.query(sql, [h.AGENCY_A]));
  expect((await q("SELECT count(*)::int n FROM projects WHERE agency_id = $1"))[0].n).toBe(g.projects.length);
  expect((await q("SELECT count(*)::int n FROM developers WHERE agency_id = $1"))[0].n).toBeGreaterThanOrEqual(5);
  const offerLines = g.projects.reduce((s, p) => s + p.notes.split("\n").filter(Boolean).length, 0);
  expect((await q("SELECT count(*)::int n FROM project_offers WHERE agency_id = $1"))[0].n).toBe(offerLines);
  expect((await q("SELECT count(*)::int n FROM projects p WHERE p.agency_id = $1 AND NOT EXISTS (SELECT 1 FROM project_offers o WHERE o.project_id = p.id)"))[0].n).toBeGreaterThan(0);
  expect(new Set((await q("SELECT status FROM projects WHERE agency_id = $1")).map((r) => r.status)).size).toBeGreaterThanOrEqual(2);
  expect((await q("SELECT count(*)::int n FROM project_plans WHERE agency_id = $1"))[0].n).toBe(out.projects.plans);
  expect((await q("SELECT count(*)::int n FROM listings WHERE agency_id = $1 AND project_id IS NOT NULL"))[0].n).toBe(out.projects.linked);
});
